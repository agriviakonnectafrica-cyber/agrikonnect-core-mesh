/**
 * Contrôleurs REST CORE-PAY-01.
 *
 * Les QUATORZE opérations de l'OpenAPI `core-pay-01` v1.0 sont exposées, sans
 * ajout ni retrait (B2 : aucun endpoint d'annulation/remboursement).
 *
 *  1. GET    /api/v1/payment-operations
 *  2. POST   /api/v1/payment-operations
 *  3. GET    /api/v1/payment-operations/{id}
 *  4. GET    /api/v1/payment-operations/{id}/interactions
 *  5. POST   /api/v1/payment-operations/{id}/reconciliation
 *  6. GET    /api/v1/payment-provider-configurations
 *  7. POST   /api/v1/payment-provider-configurations
 *  8. GET    /api/v1/payment-provider-configurations/{id}
 *  9. PATCH  /api/v1/payment-provider-configurations/{id}
 * 10. GET    /api/v1/payment-provider-interactions/{id}
 * 11. GET    /api/v1/payment-providers
 * 12. POST   /api/v1/payment-providers
 * 13. GET    /api/v1/payment-providers/{id}
 * 14. PATCH  /api/v1/payment-providers/{id}
 */
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AuthenticatedIdentity,
  DatabaseService,
  DomainError,
  RequireScopes,
  decodeCursor,
  d08Error,
  encodeCursor,
  normalizeLimit,
  uuidV7
} from '@agrikonnect/core-common';
import {
  ListConfigurationsQueryDto,
  ListInteractionsQueryDto,
  ListOperationsQueryDto,
  ListProvidersQueryDto,
  PaymentConnectorConfigurationCreateDto,
  PaymentConnectorConfigurationUpdateDto,
  PaymentProviderCreateDto,
  PaymentProviderOperationCreateDto,
  PaymentProviderUpdateDto,
  ReconciliationActionDto
} from './payment.dtos';
import {
  presentConfiguration,
  presentInteraction,
  presentOperation,
  presentProvider
} from './payment.presenter';
import { PaymentOperationService } from '../domain/operation.service';
import { PaymentOperationRepository } from '../persistence/operation.repository';
import { InteractionRepository } from '../persistence/interaction.repository';
import { ProviderCatalogService } from '../domain/provider-catalog.service';
import { PaymentAuditTrail } from '../audit/payment-audit-trail';

type AuthenticatedRequest = Request & { identity?: AuthenticatedIdentity };

/** En-tête `Idempotency-Key` — exigé sur les créations (convention du contrat). */
function requireIdempotencyKey(value: string | undefined): string {
  const key = value?.trim();
  if (!key) throw d08Error(400, 'IDEMPOTENCY_KEY_REQUIRED', 'L’en-tête Idempotency-Key est obligatoire sur cette opération.');
  if (key.length > 255) throw d08Error(400, 'VALIDATION_FAILED', 'Idempotency-Key dépasse 255 caractères.');
  return key;
}

function traceparentOf(req: Request): string {
  const header = req.header('traceparent');
  return typeof header === 'string' && header.length > 0 ? header : `00-${uuidV7().replace(/-/g, '')}-${uuidV7().replace(/-/g, '').slice(0, 16)}-01`;
}

function identityOf(req: AuthenticatedRequest): string {
  return req.identity?.subject ?? 'unknown';
}

@Controller('api/v1')
export class PaymentController {
  constructor(
    @Inject(PaymentOperationService) private readonly operations: PaymentOperationService,
    @Inject(PaymentOperationRepository) private readonly operationRepository: PaymentOperationRepository,
    @Inject(InteractionRepository) private readonly interactions: InteractionRepository,
    @Inject(ProviderCatalogService) private readonly catalog: ProviderCatalogService,
    @Inject(PaymentAuditTrail) private readonly audit: PaymentAuditTrail,
    @Inject(DatabaseService) private readonly database: DatabaseService
  ) {}

  // ───────────────────────── 1. Liste des opérations ─────────────────────────
  @Get('payment-operations')
  @RequireScopes('core_pay_01.read')
  async listOperations(@Query() query: ListOperationsQueryDto): Promise<unknown> {
    const limit = normalizeLimit(query.limit, this.defaultLimit(), this.maxLimit());
    const cursor = query.cursor ? decodeCursor<{ requestedAt: string; id: string }>(query.cursor) : null;
    const rows = await this.operationRepository.list({
      limit,
      cursor,
      filters: { ...(query.providerId ? { providerId: query.providerId } : {}), ...(query.operationStatus ? { status: query.operationStatus } : {}) }
    });
    const page = this.buildPage(rows.length, limit, rows.at(-1));
    return {
      items: rows.slice(0, limit).map(presentOperation),
      page
    };
  }

  // ─────────────────── 2. Initiation d'une opération de paiement ───────────────────
  @Post('payment-operations')
  @HttpCode(201)
  @RequireScopes('core_pay_01.operate')
  async createOperation(
    @Body() body: PaymentProviderOperationCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response
  ): Promise<unknown> {
    const key = requireIdempotencyKey(idempotencyKey);
    const configuration = await this.catalog.requireConfiguration(body.connectorConfigurationId, body.providerId);

    const result = await this.operations.initiate(
      {
        providerId: body.providerId,
        connectorConfigurationId: body.connectorConfigurationId,
        operationReference: body.operationReference,
        externalReference: body.externalReference ?? null,
        operationType: body.operationType,
        amount: body.amount ?? null,
        currency: body.currency ?? null,
        idempotencyKey: key,
        requestingService: body.requestingService,
        correlationId: body.correlationId,
        traceparent: traceparentOf(req)
      },
      configuration
    );

    if (result.replayed) {
      // Rejeu idempotent : même statut HTTP 201, en-tête explicite, aucun débit.
      res.setHeader('idempotent-replay', 'true');
    }
    const auditResult = await this.audit.record({
      actionCode: result.replayed ? 'PAYMENT_OPERATION_REPLAYED' : 'PAYMENT_OPERATION_INITIATED',
      resourceType: 'PAYMENT_OPERATION',
      resourceReference: result.operation.id,
      correlationId: result.operation.correlation_id,
      identitySubject: identityOf(req),
      idempotencyKey: `audit:initiate:${result.operation.id}`,
      payload: {
        operationStatus: result.operation.operation_status,
        providerId: result.operation.provider_id,
        operationType: result.operation.operation_type,
        replayed: result.replayed
      }
    });
    res.setHeader('x-audit-delivered', String(auditResult.delivered));
    return presentOperation(result.operation);
  }

  // ───────────────────────── 3. Lecture d'une opération ─────────────────────────
  @Get('payment-operations/:id')
  @RequireScopes('core_pay_01.read')
  async getOperation(@Param('id') id: string): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.operationRepository.findById(id);
    if (!row) throw d08Error(404, 'OPERATION_NOT_FOUND', 'Opération de paiement introuvable.');
    return presentOperation(row);
  }

  // ─────────────────── 4. Interactions d'une opération ───────────────────
  @Get('payment-operations/:id/interactions')
  @RequireScopes('core_pay_01.read')
  async listOperationInteractions(@Param('id') id: string, @Query() query: ListInteractionsQueryDto): Promise<unknown> {
    this.requireUuid(id);
    const limit = normalizeLimit(query.limit, this.defaultLimit(), this.maxLimit());
    const cursor = query.cursor ? decodeCursor<{ interactionNumber: number }>(query.cursor) : null;
    const rows = await this.interactions.listByOperation(id, limit, cursor);
    const last = rows.length > limit ? rows[limit - 1]! : rows.at(-1);
    return {
      items: rows.slice(0, limit).map(presentInteraction),
      page: this.buildPage(rows.length, limit, last ? { interaction_number: last.interaction_number } : undefined, (row) => ({ interactionNumber: row.interaction_number }))
    };
  }

  // ─────────────────── 5. Rapprochement ───────────────────
  @Post('payment-operations/:id/reconciliation')
  @HttpCode(200)
  @RequireScopes('core_pay_01.operate')
  async reconcile(
    @Param('id') id: string,
    @Body() body: ReconciliationActionDto,
    @Req() req: AuthenticatedRequest
  ): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.operations.reconcile(
      id,
      {
        outcome: body.outcome,
        externalOperationReference: body.externalOperationReference ?? null,
        evidenceReference: body.evidenceReference ?? null,
        note: body.note ?? null
      },
      traceparentOf(req)
    );
    await this.audit.record({
      actionCode: 'PAYMENT_OPERATION_RECONCILED',
      resourceType: 'PAYMENT_OPERATION',
      resourceReference: id,
      correlationId: row.correlation_id,
      identitySubject: identityOf(req),
      idempotencyKey: `audit:reconcile:${id}:${body.outcome}`,
      payload: { outcome: body.outcome, operationStatus: row.operation_status }
    });
    return presentOperation(row);
  }

  // ─────────────────── 6-9. Configurations ───────────────────
  @Get('payment-provider-configurations')
  @RequireScopes('core_pay_01.read')
  async listConfigurations(@Query() query: ListConfigurationsQueryDto): Promise<unknown> {
    const limit = normalizeLimit(query.limit, this.defaultLimit(), this.maxLimit());
    const rows = await this.catalog.listConfigurations({
      limit,
      cursor: query.cursor ? decodeCursor<{ id: string }>(query.cursor) : null,
      providerId: query.providerId ?? null,
      environment: query.environment ?? null
    });
    return { items: rows.slice(0, limit).map(presentConfiguration), page: this.buildPage(rows.length, limit, rows[limit - 1] ?? rows.at(-1), (r) => ({ id: r.id })) };
  }

  @Post('payment-provider-configurations')
  @HttpCode(201)
  @RequireScopes('core_pay_01.operate')
  async createConfiguration(@Body() body: PaymentConnectorConfigurationCreateDto, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const row = await this.catalog.createConfiguration(body);
    await this.audit.record({
      actionCode: 'PROVIDER_CONFIGURATION_CREATED',
      resourceType: 'PAYMENT_CONNECTOR_CONFIGURATION',
      resourceReference: String(row.id),
      correlationId: uuidV7(),
      identitySubject: identityOf(req),
      idempotencyKey: `audit:config:create:${row.id}`,
      payload: { environment: body.environment, providerId: body.providerId, hasSecretReference: Boolean(body.credentialsReference) }
    });
    return presentConfiguration(row);
  }

  @Get('payment-provider-configurations/:id')
  @RequireScopes('core_pay_01.read')
  async getConfiguration(@Param('id') id: string): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.catalog.findConfiguration(id);
    if (!row) throw d08Error(404, 'CONFIGURATION_NOT_FOUND', 'Configuration fournisseur introuvable.');
    return presentConfiguration(row);
  }

  @Patch('payment-provider-configurations/:id')
  @RequireScopes('core_pay_01.operate')
  async updateConfiguration(
    @Param('id') id: string,
    @Body() body: PaymentConnectorConfigurationUpdateDto,
    @Req() req: AuthenticatedRequest
  ): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.catalog.updateConfiguration(id, body);
    await this.audit.record({
      actionCode: 'PROVIDER_CONFIGURATION_UPDATED',
      resourceType: 'PAYMENT_CONNECTOR_CONFIGURATION',
      resourceReference: id,
      correlationId: uuidV7(),
      identitySubject: identityOf(req),
      idempotencyKey: `audit:config:update:${id}:${Date.now()}`,
      payload: { status: row.status }
    });
    return presentConfiguration(row);
  }

  // ─────────────────── 10. Interaction ───────────────────
  @Get('payment-provider-interactions/:id')
  @RequireScopes('core_pay_01.read')
  async getInteraction(@Param('id') id: string): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.interactions.findById(id);
    if (!row) throw d08Error(404, 'INTERACTION_NOT_FOUND', 'Interaction fournisseur introuvable.');
    return presentInteraction(row);
  }

  // ─────────────────── 11-14. Fournisseurs ───────────────────
  @Get('payment-providers')
  @RequireScopes('core_pay_01.read')
  async listProviders(@Query() query: ListProvidersQueryDto): Promise<unknown> {
    const limit = normalizeLimit(query.limit, this.defaultLimit(), this.maxLimit());
    const rows = await this.catalog.listProviders({ limit, cursor: query.cursor ? decodeCursor<{ id: string }>(query.cursor) : null });
    return { items: rows.slice(0, limit).map(presentProvider), page: this.buildPage(rows.length, limit, rows[limit - 1] ?? rows.at(-1), (r) => ({ id: r.id })) };
  }

  @Post('payment-providers')
  @HttpCode(201)
  @RequireScopes('core_pay_01.operate')
  async createProvider(@Body() body: PaymentProviderCreateDto, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const row = await this.catalog.createProvider(body);
    await this.audit.record({
      actionCode: 'PAYMENT_PROVIDER_CREATED',
      resourceType: 'PAYMENT_PROVIDER',
      resourceReference: String(row.id),
      correlationId: uuidV7(),
      identitySubject: identityOf(req),
      idempotencyKey: `audit:provider:create:${row.id}`,
      payload: { providerType: body.providerType, status: body.status }
    });
    return presentProvider(row);
  }

  @Get('payment-providers/:id')
  @RequireScopes('core_pay_01.read')
  async getProvider(@Param('id') id: string): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.catalog.findProvider(id);
    if (!row) throw d08Error(404, 'PROVIDER_NOT_FOUND', 'Fournisseur de paiement introuvable.');
    return presentProvider(row);
  }

  @Patch('payment-providers/:id')
  @RequireScopes('core_pay_01.operate')
  async updateProvider(@Param('id') id: string, @Body() body: PaymentProviderUpdateDto, @Req() req: AuthenticatedRequest): Promise<unknown> {
    this.requireUuid(id);
    const row = await this.catalog.updateProvider(id, body);
    await this.audit.record({
      actionCode: 'PAYMENT_PROVIDER_UPDATED',
      resourceType: 'PAYMENT_PROVIDER',
      resourceReference: id,
      correlationId: uuidV7(),
      identitySubject: identityOf(req),
      idempotencyKey: `audit:provider:update:${id}:${Date.now()}`,
      payload: { status: row.status }
    });
    return presentProvider(row);
  }

  // ───────────────────────── utilitaires ─────────────────────────

  private requireUuid(id: string): void {
    if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)) {
      throw d08Error(400, 'VALIDATION_FAILED', 'Identifiant invalide : UUID attendu.');
    }
  }

  private buildPage<T>(
    fetched: number,
    limit: number,
    last: T | undefined,
    mapper: (row: T) => Record<string, unknown> = (row) => (row as unknown as Record<string, unknown>)
  ): { nextCursor: string | null; hasMore: boolean } {
    const hasMore = fetched > limit;
    if (!last || !hasMore) return { nextCursor: null, hasMore: false };
    return { nextCursor: encodeCursor(mapper(last)), hasMore: true };
  }

  private defaultLimit(): number {
    return 50;
  }

  private maxLimit(): number {
    return 200;
  }
}
