export interface AuditRecordResponse {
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
  occurredAt: string;
  recordedAt: string;
  integrityHash: string | null;
  eventData?: Record<string, unknown> | null;
}

export interface AuditContextResponse {
  id: string;
  auditRecordId: string;
  contextType: string;
  contextData?: Record<string, unknown>;
  contextReference: string | null;
  createdAt: string;
}

export interface AuditIntegrityCheckResponse {
  id: string;
  checkScopeType: string;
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
}

export interface AuditRecordRow {
  id: string;
  audit_event_code: string;
  event_version: string;
  source_service_code: string;
  source_system_code: string;
  actor_type: string;
  actor_reference: string;
  action_code: string;
  resource_type: string;
  resource_reference: string;
  result: string;
  reason_code: string | null;
  correlation_id: string;
  causation_id: string | null;
  event_data: Record<string, unknown> | null;
  occurred_at: string;
  recorded_at: string;
  integrity_hash: string | null;
  chain_partition: string | null;
  chain_sequence: string | number | null;
  previous_integrity_hash: string | null;
  integrity_algorithm: string | null;
  canonicalization_version: string | null;
  integrity_key_reference: string | null;
  integrity_key_version: number | null;
  anchored_at: string | null;
}

export interface AuditContextRow {
  id: string;
  audit_record_id: string;
  context_type: string;
  context_data: Record<string, unknown>;
  context_reference: string | null;
  created_at: string;
}

export interface AuditIntegrityCheckRow {
  id: string;
  check_scope_type: string;
  audit_record_id: string | null;
  scope_reference: string | null;
  check_type: string;
  check_status: string;
  expected_integrity_reference: string | null;
  actual_integrity_reference: string | null;
  failure_reason: string | null;
  checked_at: string;
  checker_reference: string;
  correlation_id: string;
  proof_reference?: string | null;
  integrity_key_version?: number | null;
  record_count?: string | number | null;
  from_sequence?: string | number | null;
  to_sequence?: string | number | null;
  manifest_sha256?: string | null;
  anchor_reference?: string | null;
  previous_batch_id?: string | null;
  algorithm?: string | null;
  batch_root_hmac?: string | null;
}

export interface ChainStateRow {
  chain_partition: string;
  last_sequence: string | number;
  last_integrity_hash: string | null;
  active_key_reference: string;
  active_key_version: number;
  updated_at: string;
  state_version: string | number;
}

export interface CanonicalAuditEnvelope {
  domain: 'AGRIKONNECT_CORE_AUDIT_RECORD_HMAC_SHA256_V1';
  canonicalization: 'AGRIKONNECT-AUDIT-JCS-1';
  chain: {
    partition: string;
    sequence: number;
    previousHmac: string | null;
    keyReference: string;
    keyVersion: number;
    algorithm: 'HMAC-SHA256';
  };
  record: {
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
  };
}