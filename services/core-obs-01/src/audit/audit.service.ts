import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  AuditRecordResponse, AuditContextResponse, AuditIntegrityCheckResponse
} from './audit.types';
import { AuditContextCreateDto, AuditIntegrityCheckCreateDto, AuditRecordCreateDto } from './audit.dto';
import {
  AuditRepository, envelopeForRow, toAuditContextResponse, toAuditIntegrityCheckResponse, toAuditRecordResponse
} from './audit.repository';
import {
  CorrelationContext, DatabaseService, ExternalConfigService, IdempotencyService, TransactionalOutbox,
  VaultClient, RUNTIME_SETTINGS, RuntimeSettings, assertNfc, currentCorrelation, d08Error, decodeCursor,
  encodeCursor, formatUtcMicros, isUuid, isUuidV7, jcsBytes, normalizeLimit, nowUtcMicros, parseRfc3339Utc, uuidV7
} from '@agrikonnect/core-common';
import { timingSafeEqual } from 'node:crypto';

/**
 * Services CORE-MESH autorisés à écrire dans l'audit central.
 * COMP-05 (CORE-COM-01) ajouté le 2026-12-15 : sa chaîne HMAC est une
 * partition distincte, comme pour chaque service émetteur.
 */
export const SOURCE_CORE_MESH = /^CORE-(?:OBS|MDM|EVT|PAY|COM|INT)-\d{2}$/;

@Injectable()
export class AuditService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditRepository) private readonly repository: AuditRepository,
    @Inject(VaultClient) private readonly vault: VaultClient,
    private readonly config: ExternalConfigService,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: TransactionalOutbox
  ) {}

  get keyReference(): string {
    return this.settings.audit.keyReference.replace('<env>', this.settings.environment);
  }

  async createRecord(dto: AuditRecordCreateDto, idempotencyKey: string, clientId: string): Promise<{ response: AuditRecordResponse; replayed: boolean }> {
    this.assertCanonicalInput(dto);
    const occurred = parseInstant(dto.occurredAt);
    const now = nowUtcMicros();
    const recorded = now > occurred.epochMicros ? now : occurred.epochMicros + 1n;
    const recordedAt = formatUtcMicros(recorded);
    const normalizedDto = { ...dto, occurredAt: occurred.canonicalUtc };
    const result = await this.idempotency.execute({
      clientId,
      operationCode: 'createAuditRecord',
      idempotencyKey,
      request: normalizedDto,
      work: async (client) => this.insertRecord(client, normalizedDto, recordedAt)
    });
    return { response: result.value, replayed: result.replayed };
  }

  private async insertRecord(client: PoolClient, dto: AuditRecordCreateDto & { occurredAt: string }, recordedAt: string): Promise<AuditRecordResponse> {
    // Périmètre CORE-MESH : COMP-01 OBS, 02 MDM, 03 EVT, 04 PAY, 05 COM, 06 INT.
    if (!SOURCE_CORE_MESH.test(dto.sourceServiceCode)) {
      throw d08Error(422, 'UNPROCESSABLE_ENTITY', 'sourceServiceCode hors périmètre CORE-MESH.');
    }
    const partition = dto.sourceServiceCode;
    const now = formatUtcMicros(nowUtcMicros());
    const latestKeyVersion = await this.vault.latestTransitKeyVersion(this.settings.audit.transitKeyName);
    await this.repository.ensureChainState(client, partition, this.keyReference, latestKeyVersion, now);
    const chain = await this.repository.lockChainState(client, partition);
    const sequence = Number(chain.last_sequence) + 1;
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw d08Error(500, 'CHAIN_STATE_INVALID', 'État de chaîne invalide.');
    if (chain.active_key_reference !== this.keyReference) throw d08Error(409, 'KEY_REFERENCE_MISMATCH', 'Référence de clé active divergente.');
    const id = uuidV7();
    const record = {
      id,
      auditEventCode: dto.auditEventCode,
      eventVersion: dto.eventVersion,
      sourceServiceCode: dto.sourceServiceCode,
      sourceSystemCode: dto.sourceSystemCode,
      actorType: dto.actorType,
      actorReference: dto.actorReference,
      actionCode: dto.actionCode,
      resourceType: dto.resourceType,
      resourceReference: dto.resourceReference,
      result: dto.result,
      reasonCode: dto.reasonCode ?? null,
      correlationId: dto.correlationId.toLowerCase(),
      causationId: dto.causationId ? dto.causationId.toLowerCase() : null,
      eventData: dto.eventData ?? null,
      occurredAt: dto.occurredAt,
      recordedAt
    };
    const envelope = {
      domain: 'AGRIKONNECT_CORE_AUDIT_RECORD_HMAC_SHA256_V1' as const,
      canonicalization: 'AGRIKONNECT-AUDIT-JCS-1' as const,
      chain: {
        partition,
        sequence,
        previousHmac: chain.last_integrity_hash,
        keyReference: chain.active_key_reference,
        keyVersion: chain.active_key_version,
        algorithm: 'HMAC-SHA256' as const
      },
      record
    };
    const hmac = await this.vault.transitHmac(this.settings.audit.transitKeyName, jcsBytes(envelope), chain.active_key_version);
    if (hmac.keyVersion !== chain.active_key_version) throw d08Error(503, 'KEY_VERSION_MISMATCH', 'Version de clé Vault inattendue.', true);
    await this.repository.insertRecord(client, record, {
      hash: hmac.base64Url,
      partition,
      sequence,
      previousHmac: chain.last_integrity_hash,
      keyReference: chain.active_key_reference,
      keyVersion: chain.active_key_version
    });
    const correlation = currentCorrelation();
    await this.outbox.append(client, {
      eventType: 'core.audit.recorded.v1',
      eventVersion: 1,
      aggregateType: 'AUDIT_RECORD',
      aggregateId: id,
      payload: { auditRecordId: id },
      correlationId: record.correlationId,
      causationId: record.causationId,
      idempotencyKey: `audit-record-${id}`,
      occurredAt: record.occurredAt,
      schemaVersion: record.eventVersion,
      partitionKey: partition,
      dataClassification: 'SECRET',
      producerInstance: `${this.settings.serviceName}-${process.pid}`,
      traceparent: correlation?.traceparent ?? `00-${'0'.repeat(32)}-${'0'.repeat(16)}-00`
    });
    await this.repository.advanceChainState(client, partition, sequence, hmac.base64Url, chain.active_key_version, now);
    return toAuditRecordResponse({
      id: record.id,
      audit_event_code: record.auditEventCode,
      event_version: record.eventVersion,
      source_service_code: record.sourceServiceCode,
      source_system_code: record.sourceSystemCode,
      actor_type: record.actorType,
      actor_reference: record.actorReference,
      action_code: record.actionCode,
      resource_type: record.resourceType,
      resource_reference: record.resourceReference,
      result: record.result,
      reason_code: record.reasonCode,
      correlation_id: record.correlationId,
      causation_id: record.causationId,
      event_data: record.eventData,
      occurred_at: record.occurredAt,
      recorded_at: record.recordedAt,
      integrity_hash: hmac.base64Url,
      chain_partition: partition,
      chain_sequence: sequence,
      previous_integrity_hash: chain.last_integrity_hash,
      integrity_algorithm: 'HMAC-SHA256',
      canonicalization_version: 'AGRIKONNECT-AUDIT-JCS-1',
      integrity_key_reference: chain.active_key_reference,
      integrity_key_version: chain.active_key_version,
      anchored_at: null
    });
  }

  async getRecord(id: string): Promise<AuditRecordResponse> {
    const row = await this.repository.getRecord(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Trace introuvable.');
    return toAuditRecordResponse(row);
  }

  async listRecords(query: Record<string, string | undefined>): Promise<{ items: AuditRecordResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    const limit = normalizeLimit(query.limit, this.config.getInt('core.pagination.default_limit'), this.config.getInt('core.pagination.max_limit'));
    let cursor: { occurredAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ occurredAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.occurredAt !== 'string' || typeof decoded.id !== 'string' || !isUuidV7(decoded.id)) throw d08Error(400, 'VALIDATION_FAILED', 'Curseur invalide.');
      cursor = { occurredAt: parseInstant(decoded.occurredAt).canonicalUtc, id: decoded.id };
    }
    for (const [key, value] of Object.entries({ correlationId: query.correlationId })) {
      if (value !== undefined && !isUuid(value)) throw d08Error(400, 'VALIDATION_FAILED', `${key} invalide.`);
    }
    const result = await this.repository.listRecords({
      limit,
      cursor,
      sourceServiceCode: query.sourceServiceCode,
      actionCode: query.actionCode,
      resourceType: query.resourceType,
      result: query.result,
      correlationId: query.correlationId,
      occurredAfter: query.occurredAfter ? parseInstant(query.occurredAfter).canonicalUtc : undefined,
      occurredBefore: query.occurredBefore ? parseInstant(query.occurredBefore).canonicalUtc : undefined
    });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map((row) => toAuditRecordResponse(row)),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ occurredAt: last.occurred_at, id: last.id }) : null
      }
    };
  }

  async createContext(auditRecordId: string, dto: AuditContextCreateDto, idempotencyKey: string, clientId: string): Promise<{ response: AuditContextResponse; replayed: boolean }> {
    this.assertCanonicalInput(dto);
    const result = await this.idempotency.execute({
      clientId,
      operationCode: 'createAuditContext',
      idempotencyKey,
      request: { auditRecordId, ...dto },
      work: async (client) => {
        const parent = await this.repository.getRecord(auditRecordId, client);
        if (!parent) throw d08Error(404, 'NOT_FOUND', 'Trace parente introuvable.');
        const id = uuidV7();
        const createdAt = formatUtcMicros(nowUtcMicros());
        await this.repository.insertContext(client, {
          id, auditRecordId, contextType: dto.contextType, contextData: dto.contextData,
          contextReference: dto.contextReference ?? null, createdAt
        });
        return toAuditContextResponse({ id, audit_record_id: auditRecordId, context_type: dto.contextType, context_data: dto.contextData, context_reference: dto.contextReference ?? null, created_at: createdAt });
      }
    });
    return { response: result.value, replayed: result.replayed };
  }

  async getContext(id: string): Promise<AuditContextResponse> {
    const row = await this.repository.getContext(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Contexte introuvable.');
    return toAuditContextResponse(row);
  }

  async listContexts(auditRecordId: string, query: Record<string, string | undefined>): Promise<{ items: AuditContextResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    const parent = await this.repository.getRecord(auditRecordId);
    if (!parent) throw d08Error(404, 'NOT_FOUND', 'Trace parente introuvable.');
    const limit = normalizeLimit(query.limit, this.config.getInt('core.pagination.default_limit'), this.config.getInt('core.pagination.max_limit'));
    let cursor: { createdAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ createdAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.createdAt !== 'string' || typeof decoded.id !== 'string' || !isUuidV7(decoded.id)) throw d08Error(400, 'VALIDATION_FAILED', 'Curseur invalide.');
      cursor = { createdAt: parseInstant(decoded.createdAt).canonicalUtc, id: decoded.id };
    }
    const result = await this.repository.listContexts(auditRecordId, limit, cursor);
    const last = result.rows.at(-1);
    return {
      items: result.rows.map((row) => toAuditContextResponse(row)),
      page: { hasMore: result.hasMore, nextCursor: result.hasMore && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null }
    };
  }

  private assertCanonicalInput(value: unknown): void {
    try {
      assertNfc(value);
    } catch {
      throw d08Error(400, 'VALIDATION_FAILED', 'Les chaînes doivent être normalisées en NFC.');
    }
  }
}

export function verifyHmacEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'base64url');
  const b = Buffer.from(actual, 'base64url');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function verifyRecordWithVault(vault: VaultClient, transitKeyName: string, row: Parameters<typeof envelopeForRow>[0], expectedKeyReference: string): Promise<{ valid: boolean; reason: string | null }> {
  if (row.integrity_algorithm !== 'HMAC-SHA256' || row.canonicalization_version !== 'AGRIKONNECT-AUDIT-JCS-1') return { valid: false, reason: 'ALGORITHM_OR_CANONICALIZATION_MISMATCH' };
  if (row.integrity_key_reference !== expectedKeyReference || row.integrity_hash === null || row.integrity_key_version === null) return { valid: false, reason: 'KEY_OR_HASH_MISSING' };
  const computed = await vault.transitHmac(transitKeyName, jcsBytes(envelopeForRow(row)), row.integrity_key_version);
  return verifyHmacEqual(computed.base64Url, row.integrity_hash) ? { valid: true, reason: null } : { valid: false, reason: 'HMAC_MISMATCH' };
}

export type { CorrelationContext, AuditIntegrityCheckCreateDto, AuditIntegrityCheckResponse };
function parseInstant(value: string): ReturnType<typeof parseRfc3339Utc> {
  try {
    return parseRfc3339Utc(value);
  } catch {
    throw d08Error(400, 'VALIDATION_FAILED', 'Instant RFC 3339 invalide ou hors bornes.');
  }
}
