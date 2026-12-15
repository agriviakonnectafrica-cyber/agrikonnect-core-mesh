/**
 * Contrôleur HTTP `/api/v1` — les NEUF opérations de l'OpenAPI `core-pay-02` v1.0.
 *
 *   POST /api/v1/payment-webhooks/{providerCode}/{environment}       receivePaymentWebhook
 *   GET  /api/v1/payment-webhook-receipts/{id}                       getPaymentWebhookReceipt
 *   GET  /api/v1/payment-webhook-receipts/{id}/event-references      listPaymentWebhookEventReference
 *   GET  /api/v1/payment-webhook-receipts/{id}/processing-attempts   listPaymentWebhookProcessing
 *   POST /api/v1/payment-webhook-receipts/{id}/reprocessing          reprocessPaymentWebhook
 *   GET  /api/v1/payment-webhook-processing/{id}                     getPaymentWebhookProcessing
 *   GET  /api/v1/payment-webhook-event-references/{id}               getPaymentWebhookEventReference
 *   POST /api/v1/payment-webhook-event-references/{id}/publication   publishPaymentWebhookReference
 *   GET  /api/v1/payment-webhook-receipts                            listPaymentWebhookReceipt
 *
 * SÉCURITÉ : toutes les lectures exigent un jeton OIDC porteur du scope
 * `core_pay_02.read`. La RÉCEPTION (`POST /payment-webhooks/...`) est protégée
 * par la SIGNATURE FOURNISSEUR (`providerSignature`), pas par OAuth : le
 * contrat le déclare explicitement (`security: - providerSignature: []`).
 */
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  AuthenticatedIdentity,
  DatabaseService,
  ExternalConfigService,
  Public,
  RequireScopes,
  RUNTIME_SETTINGS,
  RuntimeSettings,
  d08Error,
  decodeCursor,
  encodeCursor,
  normalizeLimit,
  uuidV7,
  writeStructuredLog
} from '@agrikonnect/core-common';
import { WebhookReceiptService } from '../domain/webhook-receipt.service';
import { WebhookRepository } from '../persistence/webhook.repository';
import {
  CursorQueryDto,
  ENVIRONMENT_PATTERN,
  EventReferenceQueryDto,
  ProcessingQueryDto,
  PROVIDER_CODE_PATTERN,
  ReprocessingActionDto
} from './webhook.dtos';
import { presentEventReference, presentProcessing, presentReceipt } from './webhook.presenter';
import { WebhookAuditTrail } from '../audit/webhook-audit-trail';
import { WebhookMetrics } from '../telemetry/webhook.metrics';

interface CorrelationRequest extends Request {
  correlationId?: string;
  identity?: AuthenticatedIdentity;
  /** Octets exacts reçus, posés par le `verify` du parseur JSON global. */
  rawBody?: Buffer;
}

@Controller('api/v1')
export class WebhookController {
  constructor(
    @Inject(WebhookReceiptService) private readonly service: WebhookReceiptService,
    @Inject(WebhookRepository) private readonly repository: WebhookRepository,
    @Inject(WebhookAuditTrail) private readonly audit: WebhookAuditTrail,
    @Inject(WebhookMetrics) private readonly metrics: WebhookMetrics,
    @Inject(ExternalConfigService) private readonly config: ExternalConfigService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings
  ) {}

  // ═════════════════════════════ réception ═════════════════════════════

  /**
   * `POST /api/v1/payment-webhooks/{providerCode}/{environment}`
   *
   * 202 — notification nouvellement persistée ;
   * 200 — notification déjà connue, reçu retourné SANS double traitement
   *       (`Idempotency-Replayed: true`).
   *
   * Le corps est lu en OCTETS BRUTS (`rawBody`) : la vérification de signature
   * porte sur ce que le fournisseur a réellement envoyé, pas sur une
   * re-sérialisation JSON (qui changerait l'ordre des clés et invaliderait le
   * sceau de façon intermittente).
   */
  @Post('payment-webhooks/:providerCode/:environment')
  @Public()
  async receive(
    @Param('providerCode') providerCode: string,
    @Param('environment') environment: string,
    @Headers('x-provider-signature') signature: string | undefined,
    @Headers('x-provider-timestamp') timestamp: string | undefined,
    @Headers('x-provider-notification-id') notificationId: string | undefined,
    @Req() request: CorrelationRequest,
    @Res({ passthrough: true }) response: Response
  ): Promise<Record<string, unknown>> {
    // Le corps signé est celui RÉELLEMENT reçu. On préfère `request.rawBody`
    // (octets exacts) ; à défaut, on re-sérialise l'objet parsé — cas de repli
    // qui n'arrive pas en exploitation (parser configuré dans main.ts).
    const rawBody = request.rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');
    if (!PROVIDER_CODE_PATTERN.test(providerCode)) {
      throw d08Error(400, 'VALIDATION_FAILED', '`providerCode` mal formé.');
    }
    if (!ENVIRONMENT_PATTERN.test(environment)) {
      throw d08Error(400, 'VALIDATION_FAILED', '`environment` mal formé.');
    }
    const maxBytes = this.config.getInt('core.event.inline_payload_max_bytes');
    if (rawBody.length > maxBytes) {
      throw d08Error(413, 'PAYLOAD_TOO_LARGE', `Corps supérieur à ${maxBytes} octets.`);
    }

    const correlationId = request.correlationId ?? uuidV7();
    const result = await this.service.receive({
      providerCode,
      environment,
      rawBody,
      providerSignature: signature ?? null,
      providerTimestamp: timestamp ?? null,
      providerNotificationId: notificationId ?? null,
      correlationId,
      causationId: null,
      traceparent: (request.headers.traceparent as string | undefined) ?? null,
      producerInstance: `${this.settings.serviceName}-${process.pid}`
    });

    this.metrics.observeReceipt(result);
    response.status(result.replayed ? 200 : 202);
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    response.setHeader('X-Correlation-Id', correlationId);

    // Audit signé HMAC — effet secondaire, jamais bloquant pour la réception.
    await this.audit.record({
      actionCode: result.replayed ? 'PAYMENT_WEBHOOK_REPLAYED' : 'PAYMENT_WEBHOOK_RECEIVED',
      resourceType: 'PAYMENT_WEBHOOK_RECEIPT',
      resourceReference: result.receipt.id,
      correlationId,
      actorReference: `provider:${providerCode}/${environment}`,
      payload: this.service.auditPayloadFor(result)
    });

    return presentReceipt(result.receipt);
  }

  // ═════════════════════════════ reçus ═════════════════════════════

  @Get('payment-webhook-receipts/:id')
  @RequireScopes('core_pay_02.read')
  async getReceipt(@Param('id') id: string, @Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const row = await this.requireReceipt(id);
    response.setHeader('ETag', `"${row.id}"`);
    return presentReceipt(row);
  }

  /**
   * `GET /api/v1/payment-webhook-receipts`
   * Opération du contrat (`listPaymentWebhookReceipt`) — l'OpenAPI prévoit la
   * liste paginée des reçus, filtrable par statut.
   */
  @Get('payment-webhook-receipts')
  @RequireScopes('core_pay_02.read')
  async listReceipts(@Query() query: CursorQueryDto & { receiptStatus?: string; providerCode?: string }): Promise<Record<string, unknown>> {
    const limit = normalizeLimit(undefined, query.limit ?? 50, 200);
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (query.receiptStatus) {
      values.push(query.receiptStatus);
      conditions.push(`receipt_status = $${values.length}`);
    }
    if (query.providerCode) {
      values.push(query.providerCode);
      conditions.push(`provider_code = $${values.length}`);
    }
    if (query.cursor) {
      const decoded = decodeCursor<{ receivedAt: string; id: string }>(query.cursor);
      values.push(new Date(decoded.receivedAt), decoded.id);
      conditions.push(`(received_at, id) < ($${values.length - 1}, $${values.length})`);
    }
    values.push(limit + 1);
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT * FROM ${this.database.schema}.payment_webhook_receipt
       ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY received_at DESC, id DESC LIMIT $${values.length}`,
      values
    );
    const rows = result.rows as unknown as Array<Parameters<typeof presentReceipt>[0]>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(presentReceipt),
      page: {
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ receivedAt: last.received_at.toISOString(), id: last.id }) : null
      }
    };
  }

  // ═════════════════════ références d'événement ═════════════════════

  @Get('payment-webhook-receipts/:id/event-references')
  @RequireScopes('core_pay_02.read')
  async listEventReferences(@Param('id') id: string, @Query() query: EventReferenceQueryDto): Promise<Record<string, unknown>> {
    await this.requireReceipt(id);
    const limit = normalizeLimit(undefined, query.limit ?? 50, 200);
    const cursor = query.cursor ? decodeCursor<{ createdAt: string; id: string }>(query.cursor) : undefined;
    const rows = await this.repository.listEventReferences(
      id, limit + 1,
      {
        ...(query.referenceStatus !== undefined ? { referenceStatus: query.referenceStatus } : {}),
        ...(query.eventType !== undefined ? { eventType: query.eventType } : {})
      },
      cursor ? { createdAt: new Date(cursor.createdAt), id: cursor.id } : undefined
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(presentEventReference),
      page: {
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.created_at.toISOString(), id: last.id }) : null
      }
    };
  }

  @Get('payment-webhook-event-references/:id')
  @RequireScopes('core_pay_02.read')
  async getEventReference(@Param('id') id: string, @Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const row = await this.repository.findEventReferenceById(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Référence d’événement introuvable.');
    response.setHeader('ETag', `"${row.id}"`);
    return presentEventReference(row);
  }

  /**
   * `POST /api/v1/payment-webhook-event-references/{id}/publication`
   *
   * Republie une référence : réémet l'événement `payment.webhook.reconciled.v1`
   * et repousse `publishedAt`. L'opération est idempotente par la clé
   * `eventReferenceId` du catalogue — une republication du même référencement
   * ne crée pas un second événement Outbox.
   */
  @Post('payment-webhook-event-references/:id/publication')
  @RequireScopes('core_pay_02.operate')
  @HttpCode(200)
  async publishEventReference(
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: CorrelationRequest
  ): Promise<Record<string, unknown>> {
    if (!idempotencyKey) throw d08Error(400, 'VALIDATION_FAILED', 'En-tête `Idempotency-Key` obligatoire.');
    const existing = await this.repository.findEventReferenceById(id);
    if (!existing) throw d08Error(404, 'NOT_FOUND', 'Référence d’événement introuvable.');
    const correlationId = request.correlationId ?? uuidV7();
    const result = await this.service.publishReferenceById(id, correlationId);
    await this.audit.record({
      actionCode: 'PAYMENT_WEBHOOK_REFERENCE_PUBLISHED',
      resourceType: 'PAYMENT_WEBHOOK_EVENT_REFERENCE',
      resourceReference: id,
      correlationId,
      actorReference: request.identity?.clientId ?? 'technical',
      payload: { referenceStatus: result.reference_status }
    });
    return presentEventReference(result);
  }

  // ═════════════════════ traitement / retraitement ═════════════════════

  @Get('payment-webhook-receipts/:id/processing-attempts')
  @RequireScopes('core_pay_02.read')
  async listProcessing(@Param('id') id: string, @Query() query: ProcessingQueryDto): Promise<Record<string, unknown>> {
    await this.requireReceipt(id);
    const limit = normalizeLimit(undefined, query.limit ?? 50, 200);
    const cursor = query.cursor ? decodeCursor<{ attempt: number }>(query.cursor) : undefined;
    let rows = await this.repository.listProcessing(id, limit + 1, cursor);
    if (query.processingStatus) {
      rows = rows.filter((row) => row.processing_status === query.processingStatus);
    }
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(presentProcessing),
      page: {
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ attempt: last.processing_attempt }) : null
      }
    };
  }

  @Get('payment-webhook-processing/:id')
  @RequireScopes('core_pay_02.read')
  async getProcessing(@Param('id') id: string, @Res({ passthrough: true }) response: Response): Promise<Record<string, unknown>> {
    const row = await this.repository.findProcessingById(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Traitement introuvable.');
    response.setHeader('ETag', `"${row.id}"`);
    return presentProcessing(row);
  }

  /**
   * `POST /api/v1/payment-webhook-receipts/{id}/reprocessing`
   *
   * « Retraiter un reçu persisté SANS modifier sa preuve initiale » : le reçu
   * (immuable) n'est pas touché ; une NOUVELLE tentative de traitement est
   * créée avec `processingAttempt + 1`. Une référence déjà publiée n'est pas
   * retraitée (409) : le contrat prévoit `Conflict`.
   */
  @Post('payment-webhook-receipts/:id/reprocessing')
  @RequireScopes('core_pay_02.reprocess')
  @HttpCode(202)
  async reprocess(
    @Param('id') id: string,
    @Body() action: ReprocessingActionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: CorrelationRequest
  ): Promise<Record<string, unknown>> {
    if (!idempotencyKey) throw d08Error(400, 'VALIDATION_FAILED', 'En-tête `Idempotency-Key` obligatoire.');
    const receipt = await this.requireReceipt(id);
    if (receipt.receipt_status === 'INVALID_SIGNATURE' || receipt.receipt_status === 'REJECTED') {
      throw d08Error(409, 'RECEIPT_NOT_REPROCESSABLE', 'Un reçu non vérifié ne peut pas être retraité.');
    }
    const correlationId = request.correlationId ?? uuidV7();
    const created = await this.service.startReprocessing(
      receipt.id,
      action.reason,
      correlationId,
      `${this.settings.serviceName}-${process.pid}`
    );
    await this.audit.record({
      actionCode: 'PAYMENT_WEBHOOK_REPROCESS_REQUESTED',
      resourceType: 'PAYMENT_WEBHOOK_RECEIPT',
      resourceReference: receipt.id,
      correlationId,
      actorReference: request.identity?.clientId ?? 'technical',
      payload: { reason: action.reason.slice(0, 200), processingAttempt: created.processing_attempt }
    });
    return presentReceipt(receipt);
  }

  // ═════════════════════════════ helpers ═════════════════════════════

  private async requireReceipt(id: string): Promise<Parameters<typeof presentReceipt>[0]> {
    const row = await this.repository.findReceiptById(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Reçu introuvable.');
    return row;
  }

  /** Trace d'exploitation : une requête refusée est journalisée sans contenu sensible. */
  traceRejection(operation: string, code: string, correlationId: string): void {
    writeStructuredLog({
      level: 'WARN',
      service: this.settings.serviceName,
      environment: this.settings.environment,
      instance: `${this.settings.serviceName}-${process.pid}`,
      operation,
      outcome: 'DENIED',
      message: code,
      errorCode: code,
      attributes: { correlationId }
    });
  }
}
