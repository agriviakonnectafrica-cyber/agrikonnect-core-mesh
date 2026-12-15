import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ExternalConfigService } from '../config/config.service';
import { DatabaseService } from '../database/database.module';
import { DomainError, d08Error } from '../errors/d08.filter';
import { formatUtcMicros, nowUtcMicros } from '../time/instant';
import { jcsBytes } from '../time/jcs';
import { sha256Hex, uuidV7 } from '../time/uuid';

export interface OutboxEventInput {
  id?: string;
  eventType: string;
  eventVersion: number;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown> | null;
  payloadReference?: string | null;
  correlationId: string;
  causationId?: string | null;
  idempotencyKey: string;
  occurredAt: string;
  availableAt?: string;
  schemaVersion: string;
  partitionKey: string;
  dataClassification: 'PUBLIC' | 'INTERNE' | 'CONFIDENTIEL' | 'SECRET';
  producerInstance: string;
  traceparent: string;
}

export interface OutboxRow {
  id: string;
  event_type: string;
  event_version: number;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown> | null;
  payload_reference: string | null;
  correlation_id: string;
  causation_id: string | null;
  idempotency_key: string;
  publication_status: string;
  attempt_count: number;
  occurred_at: Date;
  available_at: Date;
  published_at: Date | null;
  created_at: Date;
  schema_version: string | null;
  partition_key: string | null;
  data_classification: string | null;
  producer_instance: string | null;
  traceparent: string | null;
}

@Injectable()
export class TransactionalOutbox {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async append(client: PoolClient, input: OutboxEventInput): Promise<string> {
    if (!/^domain\.[a-z0-9_]+\.[a-z0-9_]+\.v\d+$/.test(input.eventType) && !/^[a-z0-9_.]+\.v\d+$/.test(input.eventType)) {
      throw new Error('Type d’événement hors convention.');
    }
    if (!Number.isInteger(input.eventVersion) || input.eventVersion < 1) throw new Error('Version d’événement invalide.');
    if ((input.payload === null) === (input.payloadReference === null || input.payloadReference === undefined)) {
      throw new Error('Outbox : payload ou payloadReference exclusif.');
    }
    if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 512) throw new Error('Clé d’idempotence Outbox invalide.');
    const id = input.id ?? uuidV7();
    const now = formatUtcMicros(nowUtcMicros());
    await this.database.transactionQuery(client, `INSERT INTO ${this.database.schema}.technical_outbox_event
      (id,event_type,event_version,aggregate_type,aggregate_id,payload,payload_reference,correlation_id,causation_id,
       idempotency_key,publication_status,attempt_count,occurred_at,available_at,published_at,created_at,schema_version,
       partition_key,data_classification,producer_instance,traceparent)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',0,$11,$12,NULL,$13,$14,$15,$16,$17,$18)`, [
      id, input.eventType, input.eventVersion, input.aggregateType, input.aggregateId,
      input.payload === null ? null : JSON.stringify(input.payload), input.payloadReference ?? null,
      input.correlationId, input.causationId ?? null, input.idempotencyKey, input.occurredAt,
      input.availableAt ?? now, now, input.schemaVersion, input.partitionKey, input.dataClassification,
      input.producerInstance, input.traceparent
    ]);
    return id;
  }
}

export interface IdempotentExecutionInput<T> {
  clientId: string;
  operationCode: string;
  idempotencyKey: string;
  request: unknown;
  work: (client: PoolClient) => Promise<T>;
  responseStatus?: number;
  responseHeaders?: Record<string, unknown>;
}

export interface IdempotentExecutionResult<T> {
  value: T;
  replayed: boolean;
  status: number;
}

@Injectable()
export class IdempotencyService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    private readonly config: ExternalConfigService
  ) {}

  async execute<T>(input: IdempotentExecutionInput<T>): Promise<IdempotentExecutionResult<T>> {
    if (!input.idempotencyKey || input.idempotencyKey.length > 255) throw d08Error(400, 'VALIDATION_FAILED', 'Idempotency-Key invalide.');
    const requestHash = sha256Hex(jcsBytes({ clientId: input.clientId, operationCode: input.operationCode, request: input.request }));
    const ttlMs = this.config.getDurationMs('core.retention.rest_idempotency');
    const now = nowUtcMicros();
    const nowIso = formatUtcMicros(now);
    const expiresIso = formatUtcMicros(now + BigInt(ttlMs) * 1000n);
    const id = uuidV7();
    return this.database.transaction(async (client) => {
      const inserted = await this.database.transactionQuery(client, `INSERT INTO ${this.database.schema}.technical_idempotency_record
        (id,client_id,operation_code,idempotency_key,request_hash,record_state,response_status,response_body,response_headers,
         locked_until,expires_at,created_at,completed_at)
        VALUES ($1,$2,$3,$4,$5,'IN_PROGRESS',NULL,NULL,NULL,NULL,$6,$7,NULL)
        ON CONFLICT (client_id,operation_code,idempotency_key) DO NOTHING
        RETURNING id`, [id, input.clientId, input.operationCode, input.idempotencyKey, requestHash, expiresIso, nowIso]);
      if (inserted.rowCount === 0) {
        const existing = await this.database.transactionQuery<{ request_hash: string; record_state: string; response_status: number | null; response_body: T | null }>(
          client,
          `SELECT request_hash,record_state,response_status,response_body FROM ${this.database.schema}.technical_idempotency_record
           WHERE client_id=$1 AND operation_code=$2 AND idempotency_key=$3 FOR UPDATE`,
          [input.clientId, input.operationCode, input.idempotencyKey]
        );
        const row = existing.rows[0];
        if (!row) throw d08Error(409, 'IDEMPOTENCY_CONFLICT', 'État d’idempotence indisponible.', true);
        if (row.request_hash !== requestHash) throw d08Error(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key déjà utilisée avec un contenu différent.');
        if (row.record_state === 'SUCCEEDED' && row.response_body !== null) {
          return { value: row.response_body, replayed: true, status: row.response_status ?? 200 };
        }
        throw d08Error(409, 'IDEMPOTENCY_IN_PROGRESS', 'Une requête identique est déjà en cours.', true);
      }
      const value = await input.work(client);
      const status = input.responseStatus ?? 201;
      await this.database.transactionQuery(client, `UPDATE ${this.database.schema}.technical_idempotency_record
        SET record_state='SUCCEEDED',response_status=$2,response_body=$3,response_headers=$4,completed_at=$5
        WHERE id=$1`, [id, status, JSON.stringify(value), JSON.stringify(input.responseHeaders ?? {}), nowIso]);
      return { value, replayed: false, status };
    });
  }
}

export function idempotencyConflict(error: unknown): DomainError | null {
  const candidate = error as { code?: string; constraint?: string };
  if (candidate?.code === '23505' && candidate.constraint?.includes('idempotency')) {
    return d08Error(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key déjà utilisée.');
  }
  return null;
}