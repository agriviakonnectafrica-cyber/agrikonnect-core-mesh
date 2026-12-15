import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '@agrikonnect/core-common';
import { AuditContextResponse, AuditContextRow, AuditIntegrityCheckResponse, AuditIntegrityCheckRow, AuditRecordResponse, AuditRecordRow, ChainStateRow } from './audit.types';
import { CanonicalAuditEnvelope } from './audit.types';

export const AUDIT_RECORD_COLUMNS = `id,audit_event_code,event_version,source_service_code,source_system_code,actor_type,actor_reference,
  action_code,resource_type,resource_reference,result,reason_code,correlation_id,causation_id,event_data,
  to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
  to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at,
  integrity_hash,chain_partition,chain_sequence,previous_integrity_hash,integrity_algorithm,canonicalization_version,
  integrity_key_reference,integrity_key_version,
  CASE WHEN anchored_at IS NULL THEN NULL ELSE to_char(anchored_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS anchored_at`;

export const INTEGRITY_CHECK_COLUMNS = `id,check_scope_type,audit_record_id,scope_reference,check_type,check_status,
  expected_integrity_reference,actual_integrity_reference,failure_reason,
  to_char(checked_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checked_at,
  checker_reference,correlation_id,proof_reference,integrity_key_version,record_count,from_sequence,to_sequence,
  manifest_sha256,anchor_reference,previous_batch_id,algorithm,batch_root_hmac`;

export function envelopeForRow(row: AuditRecordRow): CanonicalAuditEnvelope {
  if (row.chain_partition === null || row.chain_sequence === null || row.integrity_key_reference === null || row.integrity_key_version === null) {
    throw new Error('Trace sans métadonnées de chaînage.');
  }
  return {
    domain: 'AGRIKONNECT_CORE_AUDIT_RECORD_HMAC_SHA256_V1',
    canonicalization: 'AGRIKONNECT-AUDIT-JCS-1',
    chain: {
      partition: row.chain_partition,
      sequence: Number(row.chain_sequence),
      previousHmac: row.previous_integrity_hash,
      keyReference: row.integrity_key_reference,
      keyVersion: row.integrity_key_version,
      algorithm: 'HMAC-SHA256'
    },
    record: {
      id: row.id,
      auditEventCode: row.audit_event_code,
      eventVersion: row.event_version,
      sourceServiceCode: row.source_service_code,
      sourceSystemCode: row.source_system_code,
      actorType: row.actor_type,
      actorReference: row.actor_reference,
      actionCode: row.action_code,
      resourceType: row.resource_type,
      resourceReference: row.resource_reference,
      result: row.result,
      reasonCode: row.reason_code,
      correlationId: row.correlation_id,
      causationId: row.causation_id,
      eventData: row.event_data,
      occurredAt: row.occurred_at,
      recordedAt: row.recorded_at
    }
  };
}

export function toAuditRecordResponse(row: AuditRecordRow, includeEventData = false): AuditRecordResponse {
  const response: AuditRecordResponse = {
    id: row.id,
    auditEventCode: row.audit_event_code,
    eventVersion: row.event_version,
    sourceServiceCode: row.source_service_code,
    sourceSystemCode: row.source_system_code,
    actorType: row.actor_type,
    actorReference: row.actor_reference,
    actionCode: row.action_code,
    resourceType: row.resource_type,
    resourceReference: row.resource_reference,
    result: row.result,
    reasonCode: row.reason_code,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    integrityHash: row.integrity_hash
  };
  if (includeEventData) response.eventData = row.event_data;
  return response;
}

export function toAuditContextResponse(row: AuditContextRow, includeContextData = false): AuditContextResponse {
  const response: AuditContextResponse = {
    id: row.id,
    auditRecordId: row.audit_record_id,
    contextType: row.context_type,
    contextReference: row.context_reference,
    createdAt: row.created_at
  };
  if (includeContextData) response.contextData = row.context_data;
  return response;
}

export function toAuditIntegrityCheckResponse(row: AuditIntegrityCheckRow): AuditIntegrityCheckResponse {
  return {
    id: row.id,
    checkScopeType: row.check_scope_type,
    auditRecordId: row.audit_record_id,
    scopeReference: row.scope_reference,
    checkType: row.check_type,
    checkStatus: row.check_status,
    expectedIntegrityReference: row.expected_integrity_reference,
    actualIntegrityReference: row.actual_integrity_reference,
    failureReason: row.failure_reason,
    checkedAt: row.checked_at,
    checkerReference: row.checker_reference,
    correlationId: row.correlation_id
  };
}

export interface NewAuditRecord {
  id: string;
  auditEventCode: string;
  eventVersion: string;
  sourceServiceCode: string;
  sourceSystemCode: string;
  actorType: string;
  actorReference: string;
  actionCode: string;
  resourceType: string;
  resourceReference: string;
  result: string;
  reasonCode: string | null;
  correlationId: string;
  causationId: string | null;
  eventData: Record<string, unknown> | null;
  occurredAt: string;
  recordedAt: string;
}

export interface NewIntegrityCheck {
  id: string;
  checkScopeType: 'RECORD' | 'BATCH';
  auditRecordId: string | null;
  scopeReference: string | null;
  checkType: string;
  checkStatus: string;
  expectedIntegrityReference: string | null;
  actualIntegrityReference: string | null;
  failureReason: string | null;
  checkedAt: string;
  checkerReference: string;
  correlationId: string;
  proofReference?: string | null;
  integrityKeyVersion?: number | null;
  recordCount?: number | null;
  fromSequence?: number | null;
  toSequence?: number | null;
  manifestSha256?: string | null;
  anchorReference?: string | null;
  previousBatchId?: string | null;
  algorithm?: string | null;
  batchRootHmac?: string | null;
}

@Injectable()
export class AuditRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  get schema(): string { return this.db.schema; }

  async insertRecord(client: PoolClient, record: NewAuditRecord, integrity: {
    hash: string; partition: string; sequence: number; previousHmac: string | null;
    keyReference: string; keyVersion: number;
  }): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.audit_record
      (id,audit_event_code,event_version,source_service_code,source_system_code,actor_type,actor_reference,
       action_code,resource_type,resource_reference,result,reason_code,correlation_id,causation_id,event_data,
       occurred_at,recorded_at,integrity_hash,chain_partition,chain_sequence,previous_integrity_hash,
       integrity_algorithm,canonicalization_version,integrity_key_reference,integrity_key_version)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'HMAC-SHA256','AGRIKONNECT-AUDIT-JCS-1',$22,$23)`, [
      record.id, record.auditEventCode, record.eventVersion, record.sourceServiceCode, record.sourceSystemCode,
      record.actorType, record.actorReference, record.actionCode, record.resourceType, record.resourceReference,
      record.result, record.reasonCode, record.correlationId, record.causationId,
      record.eventData === null ? null : JSON.stringify(record.eventData), record.occurredAt, record.recordedAt,
      integrity.hash, integrity.partition, integrity.sequence, integrity.previousHmac,
      integrity.keyReference, integrity.keyVersion
    ]);
  }

  async getRecord(id: string, client?: PoolClient): Promise<AuditRecordRow | null> {
    const sql = `SELECT ${AUDIT_RECORD_COLUMNS} FROM ${this.schema}.audit_record WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<AuditRecordRow>(client, sql, [id]) : await this.db.query<AuditRecordRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  /**
   * Lecture groupée par identifiants, pour les vérifications de paquet de preuve.
   * Un aller-retour SQL par identifiant transforme une vérification de 75 traces
   * en 75 requêtes pool : sous charge, cela dépasse tout délai d'API. Un seul
   * `WHERE id = ANY($1)` garde la même sémantique avec une seule requête.
   */
  async getRecordsByIds(ids: readonly string[], client?: PoolClient): Promise<Map<string, AuditRecordRow>> {
    if (ids.length === 0) return new Map();
    const sql = `SELECT ${AUDIT_RECORD_COLUMNS} FROM ${this.schema}.audit_record WHERE id = ANY($1::uuid[])`;
    const result = client ? await this.db.transactionQuery<AuditRecordRow>(client, sql, [ids]) : await this.db.query<AuditRecordRow>(sql, [ids]);
    return new Map(result.rows.map((row) => [row.id, row]));
  }

  async listRecords(filters: {
    limit: number; cursor?: { occurredAt: string; id: string } | undefined;
    sourceServiceCode?: string | undefined; actionCode?: string | undefined;
    resourceType?: string | undefined; result?: string | undefined;
    correlationId?: string | undefined; occurredAfter?: string | undefined; occurredBefore?: string | undefined;
  }): Promise<{ rows: AuditRecordRow[]; hasMore: boolean }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => { values.push(value); conditions.push(sql.replace('?', `$${values.length}`)); };
    if (filters.sourceServiceCode) add('source_service_code = ?', filters.sourceServiceCode);
    if (filters.actionCode) add('action_code = ?', filters.actionCode);
    if (filters.resourceType) add('resource_type = ?', filters.resourceType);
    if (filters.result) add('result = ?', filters.result);
    if (filters.correlationId) add('correlation_id = ?', filters.correlationId);
    if (filters.occurredAfter) add('occurred_at >= ?::timestamptz', filters.occurredAfter);
    if (filters.occurredBefore) add('occurred_at < ?::timestamptz', filters.occurredBefore);
    if (filters.cursor) {
      values.push(filters.cursor.occurredAt, filters.cursor.id);
      conditions.push(`(occurred_at,id) < ($${values.length - 1}::timestamptz,$${values.length}::uuid)`);
    }
    values.push(filters.limit + 1);
    const sql = `SELECT ${AUDIT_RECORD_COLUMNS} FROM ${this.schema}.audit_record
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      ORDER BY occurred_at DESC, id DESC LIMIT $${values.length}`;
    const result = await this.db.query<AuditRecordRow>(sql, values);
    return { rows: result.rows.slice(0, filters.limit), hasMore: result.rows.length > filters.limit };
  }

  async insertContext(client: PoolClient, context: { id: string; auditRecordId: string; contextType: string; contextData: Record<string, unknown>; contextReference: string | null; createdAt: string }): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.audit_context
      (id,audit_record_id,context_type,context_data,context_reference,created_at)
      VALUES ($1,$2,$3,$4,$5,$6)`, [
      context.id, context.auditRecordId, context.contextType, JSON.stringify(context.contextData), context.contextReference, context.createdAt
    ]);
  }

  async getContext(id: string): Promise<AuditContextRow | null> {
    const result = await this.db.query<AuditContextRow>(`SELECT id,audit_record_id,context_type,context_data,context_reference,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM ${this.schema}.audit_context WHERE id=$1`, [id]);
    return result.rows[0] ?? null;
  }

  async listContexts(auditRecordId: string, limit: number, cursor?: { createdAt: string; id: string }): Promise<{ rows: AuditContextRow[]; hasMore: boolean }> {
    const values: unknown[] = [auditRecordId];
    let cursorSql = '';
    if (cursor) {
      values.push(cursor.createdAt, cursor.id);
      cursorSql = `AND (created_at,id) < ($2::timestamptz,$3::uuid)`;
    }
    values.push(limit + 1);
    const result = await this.db.query<AuditContextRow>(`SELECT id,audit_record_id,context_type,context_data,context_reference,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
      FROM ${this.schema}.audit_context WHERE audit_record_id=$1 ${cursorSql}
      ORDER BY created_at DESC,id DESC LIMIT $${values.length}`, values);
    return { rows: result.rows.slice(0, limit), hasMore: result.rows.length > limit };
  }

  async ensureChainState(client: PoolClient, partition: string, keyReference: string, keyVersion: number, now: string): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.technical_audit_chain_state
      (chain_partition,last_sequence,last_integrity_hash,active_key_reference,active_key_version,updated_at,state_version)
      VALUES ($1,0,NULL,$2,$3,$4,0) ON CONFLICT (chain_partition) DO NOTHING`, [partition, keyReference, keyVersion, now]);
  }

  async lockChainState(client: PoolClient, partition: string): Promise<ChainStateRow> {
    const result = await this.db.transactionQuery<ChainStateRow>(client,
      `SELECT chain_partition,last_sequence,last_integrity_hash,active_key_reference,active_key_version,
              to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,state_version
       FROM ${this.schema}.technical_audit_chain_state WHERE chain_partition=$1 FOR UPDATE`, [partition]);
    const row = result.rows[0];
    if (!row) throw new Error('Partition de chaîne non initialisée.');
    return row;
  }

  async advanceChainState(client: PoolClient, partition: string, sequence: number, hash: string, keyVersion: number, now: string): Promise<void> {
    await this.db.transactionQuery(client, `UPDATE ${this.schema}.technical_audit_chain_state
      SET last_sequence=$2,last_integrity_hash=$3,active_key_version=$4,updated_at=$5,state_version=state_version+1
      WHERE chain_partition=$1`, [partition, sequence, hash, keyVersion, now]);
  }

  async listChainStates(client?: PoolClient): Promise<ChainStateRow[]> {
    const sql = `SELECT chain_partition,last_sequence,last_integrity_hash,active_key_reference,active_key_version,
       to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,state_version
       FROM ${this.schema}.technical_audit_chain_state ORDER BY chain_partition`;
    const result = client ? await this.db.transactionQuery<ChainStateRow>(client, sql) : await this.db.query<ChainStateRow>(sql);
    return result.rows;
  }

  async listRecordsByPartition(partition: string, client?: PoolClient): Promise<AuditRecordRow[]> {
    const sql = `SELECT ${AUDIT_RECORD_COLUMNS} FROM ${this.schema}.audit_record WHERE chain_partition=$1 ORDER BY chain_sequence`;
    const result = client ? await this.db.transactionQuery<AuditRecordRow>(client, sql, [partition]) : await this.db.query<AuditRecordRow>(sql, [partition]);
    return result.rows;
  }

  async listRecordsForPeriod(start: string, end: string, client?: PoolClient): Promise<AuditRecordRow[]> {
    const sql = `SELECT ${AUDIT_RECORD_COLUMNS} FROM ${this.schema}.audit_record
      WHERE occurred_at >= $1::timestamptz AND occurred_at < $2::timestamptz ORDER BY chain_partition,chain_sequence`;
    const result = client ? await this.db.transactionQuery<AuditRecordRow>(client, sql, [start, end]) : await this.db.query<AuditRecordRow>(sql, [start, end]);
    return result.rows;
  }

  async insertIntegrityCheck(client: PoolClient, check: NewIntegrityCheck): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.audit_integrity_check
      (id,check_scope_type,audit_record_id,scope_reference,check_type,check_status,expected_integrity_reference,
       actual_integrity_reference,failure_reason,checked_at,checker_reference,correlation_id,proof_reference,
       integrity_key_version,record_count,from_sequence,to_sequence,manifest_sha256,anchor_reference,previous_batch_id,
       algorithm,batch_root_hmac)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`, [
      check.id, check.checkScopeType, check.auditRecordId, check.scopeReference, check.checkType, check.checkStatus,
      check.expectedIntegrityReference, check.actualIntegrityReference, check.failureReason, check.checkedAt,
      check.checkerReference, check.correlationId, check.proofReference ?? null, check.integrityKeyVersion ?? null,
      check.recordCount ?? null, check.fromSequence ?? null, check.toSequence ?? null, check.manifestSha256 ?? null,
      check.anchorReference ?? null, check.previousBatchId ?? null, check.algorithm ?? null, check.batchRootHmac ?? null
    ]);
  }

  async getIntegrityCheck(id: string): Promise<AuditIntegrityCheckRow | null> {
    const result = await this.db.query<AuditIntegrityCheckRow>(`SELECT ${INTEGRITY_CHECK_COLUMNS} FROM ${this.schema}.audit_integrity_check WHERE id=$1`, [id]);
    return result.rows[0] ?? null;
  }

  async listIntegrityChecks(filters: { limit: number; cursor: { checkedAt: string; id: string } | undefined; checkStatus?: string | undefined; checkScopeType?: string | undefined; checkType?: string | undefined }): Promise<{ rows: AuditIntegrityCheckRow[]; hasMore: boolean }> {
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => { values.push(value); conditions.push(sql.replace('?', `$${values.length}`)); };
    if (filters.checkStatus) add('check_status=?', filters.checkStatus);
    if (filters.checkScopeType) add('check_scope_type=?', filters.checkScopeType);
    if (filters.checkType) add('check_type=?', filters.checkType);
    if (filters.cursor) {
      values.push(filters.cursor.checkedAt, filters.cursor.id);
      conditions.push(`(checked_at,id) < ($${values.length - 1}::timestamptz,$${values.length}::uuid)`);
    }
    values.push(filters.limit + 1);
    const result = await this.db.query<AuditIntegrityCheckRow>(`SELECT ${INTEGRITY_CHECK_COLUMNS} FROM ${this.schema}.audit_integrity_check
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY checked_at DESC,id DESC LIMIT $${values.length}`, values);
    return { rows: result.rows.slice(0, filters.limit), hasMore: result.rows.length > filters.limit };
  }

  async latestSuccessfulBatch(client?: PoolClient): Promise<AuditIntegrityCheckRow | null> {
    const sql = `SELECT ${INTEGRITY_CHECK_COLUMNS} FROM ${this.schema}.audit_integrity_check
      WHERE check_scope_type='BATCH' AND check_type='HMAC_SHA256_CHAIN_BATCH_V1' AND check_status='PASS'
      ORDER BY checked_at DESC,id DESC LIMIT 1`;
    const result = client ? await this.db.transactionQuery<AuditIntegrityCheckRow>(client, sql) : await this.db.query<AuditIntegrityCheckRow>(sql);
    return result.rows[0] ?? null;
  }

  async latestAnchoredCheck(client?: PoolClient): Promise<AuditIntegrityCheckRow | null> {
    const sql = `SELECT ${INTEGRITY_CHECK_COLUMNS} FROM ${this.schema}.audit_integrity_check
      WHERE check_type='OFFLINE_ANCHOR_EXPORT_V1' AND check_status='ANCHORED'
      ORDER BY checked_at DESC,id DESC LIMIT 1`;
    const result = client ? await this.db.transactionQuery<AuditIntegrityCheckRow>(client, sql) : await this.db.query<AuditIntegrityCheckRow>(sql);
    return result.rows[0] ?? null;
  }

  async advisoryBatchLock(client: PoolClient): Promise<void> {
    await this.db.transactionQuery(client, "SELECT pg_advisory_xact_lock(hashtext('core-obs-01-audit-batch'))");
  }

  async updateActiveKeyVersion(client: PoolClient, partition: string, keyReference: string, keyVersion: number, now: string): Promise<void> {
    await this.db.transactionQuery(client, `UPDATE ${this.schema}.technical_audit_chain_state
      SET active_key_reference=$2,active_key_version=$3,updated_at=$4,state_version=state_version+1
      WHERE chain_partition=$1`, [partition, keyReference, keyVersion, now]);
  }
}