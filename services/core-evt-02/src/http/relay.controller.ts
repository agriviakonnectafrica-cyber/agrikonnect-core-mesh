import {
  Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res, UseGuards
} from '@nestjs/common';
import { Response } from 'express';
import {
  DatabaseService, ExternalConfigService, OidcAuthGuard, RequireScopes, currentCorrelation,
  decodeCursor, d08Error, encodeCursor, normalizeLimit
} from '@agrikonnect/core-common';
// `ExternalConfigService` est fourni par `CoreConfigModule` (service async chargé
// depuis Vault) : il s'injecte par type, sans jeton personnalisé.
import { RelayAuditTrail } from '../audit/relay-audit-trail';
import { isCancellable, isReplayable } from '../domain/job-state-machine';
import { RelayJobRow } from '../domain/relay.types';
import { RelayRepository } from '../relay/relay.repository';
import {
  CancelJobDto, ListAttemptsQuery, ListCheckpointsQuery, ListJobsQuery, RetryJobDto, requireUuid
} from './relay.dtos';
import {
  toAttemptResponse, toCheckpointResponse, toJobResponse
} from './relay.presenter';

/**
 * API de supervision et d'exploitation du relais — 8 opérations conformes à
 * `core-evt-02.openapi.yaml` v1.0. Aucun endpoint supplémentaire n'est exposé.
 *
 * Autorisation : `core_evt_02.read` pour les lectures, `core_evt_02.operate`
 * pour les actes (rejeu, annulation). Un client porteur du seul scope `read`
 * obtient 403 — preuve négative rejouée par la suite d'intégration.
 */
@Controller('api/v1')
@UseGuards(OidcAuthGuard)
export class RelayController {
  constructor(
    private readonly repository: RelayRepository,
    private readonly audit: RelayAuditTrail,
    private readonly config: ExternalConfigService,
    private readonly database: DatabaseService
  ) {}

  private limit(raw: number | undefined): number {
    return normalizeLimit(
      raw === undefined ? undefined : String(raw),
      this.config.getInt('core.pagination.default_limit'),
      this.config.getInt('core.pagination.max_limit')
    );
  }

  private pageInfo(nextCursor: string | null): { nextCursor: string | null; hasMore: boolean } {
    return { nextCursor, hasMore: nextCursor !== null };
  }

  /** 1/8 — GET /api/v1/event-relay-jobs */
  @Get('event-relay-jobs')
  @RequireScopes('core_evt_02.read')
  async listJobs(@Query() query: ListJobsQuery): Promise<Record<string, unknown>> {
    const limit = this.limit(query.limit);
    const cursor = query.cursor
      ? decodeCursor<{ createdAt: string; id: string }>(query.cursor)
      : undefined;
    const { rows, hasMore } = await this.repository.listJobs({
      ...(query.deliveryStatus ? { deliveryStatus: query.deliveryStatus } : {}),
      ...(query.destinationService ? { destinationService: query.destinationService } : {}),
      ...(query.eventCode ? { eventCode: query.eventCode } : {}),
      ...(query.correlationId ? { correlationId: query.correlationId } : {}),
      limit,
      ...(cursor ? { cursor } : {})
    });
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last
      ? encodeCursor({ createdAt: last.created_at.toISOString(), id: last.id })
      : null;
    return { items: rows.map(toJobResponse), page: { nextCursor, hasMore } };
  }

  /** 2/8 — GET /api/v1/event-relay-jobs/{id} */
  @Get('event-relay-jobs/:id')
  @RequireScopes('core_evt_02.read')
  async getJob(@Param('id') id: string): Promise<ReturnType<typeof toJobResponse>> {
    const job = await this.repository.findJob(requireUuid(id, 'id'));
    if (!job) throw d08Error(404, 'NOT_FOUND', 'Job de relais introuvable.');
    return toJobResponse(job);
  }

  /** 3/8 — GET /api/v1/event-relay-jobs/{id}/delivery-attempts */
  @Get('event-relay-jobs/:id/delivery-attempts')
  @RequireScopes('core_evt_02.read')
  async listAttempts(
    @Param('id') id: string,
    @Query() query: ListAttemptsQuery
  ): Promise<Record<string, unknown>> {
    const jobId = requireUuid(id, 'id');
    const job = await this.repository.findJob(jobId);
    if (!job) throw d08Error(404, 'NOT_FOUND', 'Job de relais introuvable.');
    const attempts = await this.repository.listAttempts(jobId, query.attemptStatus);
    const limit = this.limit(undefined);
    const items = attempts.slice(0, limit).map(toAttemptResponse);
    return { items, page: this.pageInfo(null) };
  }

  /** 4/8 — POST /api/v1/event-relay-jobs/{id}/retry (202) */
  @Post('event-relay-jobs/:id/retry')
  @HttpCode(202)
  @RequireScopes('core_evt_02.operate')
  async retryJob(
    @Param('id') id: string,
    @Body() body: RetryJobDto,
    @Headers('x-correlation-id') correlationId: string | undefined,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReturnType<typeof toJobResponse>> {
    const jobId = requireUuid(id, 'id');
    if (!body.reason || body.reason.trim().length === 0) {
      throw d08Error(400, 'VALIDATION_FAILED', 'reason est obligatoire.');
    }
    const job = await this.repository.findJob(jobId);
    if (!job) throw d08Error(404, 'NOT_FOUND', 'Job de relais introuvable.');
    if (!isReplayable(job.delivery_status)) {
      throw d08Error(409, 'STATE_CONFLICT', `Rejeu impossible depuis l'état ${job.delivery_status}.`);
    }
    const requeued = await this.repository.requeueDeadLetter(jobId);
    if (!requeued) throw d08Error(409, 'STATE_CONFLICT', 'Le job a changé d’état ; rejeu refusé.');
    if (body.notBefore) {
      const notBefore = new Date(body.notBefore);
      if (Number.isNaN(notBefore.getTime())) {
        throw d08Error(400, 'VALIDATION_FAILED', 'notBefore invalide.');
      }
      await this.database.query(
        `UPDATE ${this.repository.schema}.event_relay_job SET available_at = $2 WHERE id = $1`,
        [jobId, notBefore]
      );
    }
    const correlation = correlationId ?? currentCorrelation()?.correlationId ?? job.correlation_id;
    const audit = await this.audit.record({
      actionCode: 'EVENT_RELAY_JOB_RETRY',
      resourceType: 'EVENT_RELAY_JOB',
      resourceReference: jobId,
      correlationId: correlation,
      identitySubject: 'core-evt-02-operator',
      idempotencyKey: `retry:${jobId}:${job.delivery_status}:${Date.now()}`,
      payload: { reason: body.reason, previousStatus: job.delivery_status, notBefore: body.notBefore ?? null }
    });
    response.setHeader('x-audit-delivered', String(audit.delivered));
    const updated = await this.repository.findJob(jobId);
    return toJobResponse(updated as RelayJobRow);
  }

  /** 5/8 — POST /api/v1/event-relay-jobs/{id}/cancellation (200) */
  @Post('event-relay-jobs/:id/cancellation')
  @HttpCode(200)
  @RequireScopes('core_evt_02.operate')
  async cancelJob(
    @Param('id') id: string,
    @Body() body: CancelJobDto,
    @Headers('x-correlation-id') correlationId: string | undefined,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReturnType<typeof toJobResponse>> {
    const jobId = requireUuid(id, 'id');
    if (!body.reason || body.reason.trim().length === 0) {
      throw d08Error(400, 'VALIDATION_FAILED', 'reason est obligatoire.');
    }
    const job = await this.repository.findJob(jobId);
    if (!job) throw d08Error(404, 'NOT_FOUND', 'Job de relais introuvable.');
    if (!isCancellable(job.delivery_status)) {
      throw d08Error(409, 'STATE_CONFLICT', `Annulation impossible depuis l'état ${job.delivery_status}.`);
    }
    const cancelled = await this.repository.cancelJob(jobId);
    if (!cancelled) throw d08Error(409, 'STATE_CONFLICT', 'Le job a changé d’état ; annulation refusée.');
    const correlation = correlationId ?? currentCorrelation()?.correlationId ?? job.correlation_id;
    const audit = await this.audit.record({
      actionCode: 'EVENT_RELAY_JOB_CANCEL',
      resourceType: 'EVENT_RELAY_JOB',
      resourceReference: jobId,
      correlationId: correlation,
      identitySubject: 'core-evt-02-operator',
      idempotencyKey: `cancel:${jobId}:${Date.now()}`,
      payload: { reason: body.reason, previousStatus: job.delivery_status }
    });
    response.setHeader('x-audit-delivered', String(audit.delivered));
    const updated = await this.repository.findJob(jobId);
    return toJobResponse(updated as RelayJobRow);
  }

  /** 6/8 — GET /api/v1/event-delivery-attempts/{id} */
  @Get('event-delivery-attempts/:id')
  @RequireScopes('core_evt_02.read')
  async getAttempt(@Param('id') id: string): Promise<ReturnType<typeof toAttemptResponse>> {
    const attempt = await this.repository.findAttempt(requireUuid(id, 'id'));
    if (!attempt) throw d08Error(404, 'NOT_FOUND', 'Tentative de livraison introuvable.');
    return toAttemptResponse(attempt);
  }

  /** 7/8 — GET /api/v1/event-relay-checkpoints */
  @Get('event-relay-checkpoints')
  @RequireScopes('core_evt_02.read')
  async listCheckpoints(@Query() query: ListCheckpointsQuery): Promise<Record<string, unknown>> {
    const limit = this.limit(query.limit);
    const cursor = query.cursor
      ? decodeCursor<{ sourceService: string; sourceName: string; partitionKey: string }>(query.cursor)
      : undefined;
    const { rows, hasMore } = await this.repository.listCheckpoints({
      ...(query.sourceService ? { sourceService: query.sourceService } : {}),
      ...(query.sourceName ? { sourceName: query.sourceName } : {}),
      ...(query.partitionKey ? { partitionKey: query.partitionKey } : {}),
      limit,
      ...(cursor ? { cursor } : {})
    });
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last
      ? encodeCursor({
        sourceService: last.source_service,
        sourceName: last.source_name,
        partitionKey: last.partition_key
      })
      : null;
    return { items: rows.map(toCheckpointResponse), page: { nextCursor, hasMore } };
  }

  /** 8/8 — GET /api/v1/event-relay-checkpoints/{id} */
  @Get('event-relay-checkpoints/:id')
  @RequireScopes('core_evt_02.read')
  async getCheckpoint(@Param('id') id: string): Promise<ReturnType<typeof toCheckpointResponse>> {
    const checkpoint = await this.repository.findCheckpoint(requireUuid(id, 'id'));
    if (!checkpoint) throw d08Error(404, 'NOT_FOUND', 'Checkpoint de relais introuvable.');
    return toCheckpointResponse(checkpoint);
  }
}
