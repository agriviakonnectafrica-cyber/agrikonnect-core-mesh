-- Addenda approuvés en append
SET ROLE core_obs_01_owner;

-- ADD-PHY-03 : enveloppe contractuelle, idempotence REST et inbox durable.
ALTER TABLE core_audit_event.technical_outbox_event
    ADD COLUMN schema_version text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN producer_instance text,
    ADD COLUMN traceparent text;
ALTER TABLE core_audit_event.technical_outbox_event
    ADD CONSTRAINT ck_outbox_data_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET')),
    ADD CONSTRAINT ck_outbox_traceparent CHECK (traceparent IS NULL OR traceparent ~ '^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

CREATE TABLE core_audit_event.technical_idempotency_record (
    id uuid NOT NULL,
    client_id text NOT NULL,
    operation_code text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    record_state text NOT NULL,
    response_status integer,
    response_body jsonb,
    response_headers jsonb,
    locked_until timestamptz,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    completed_at timestamptz,
    CONSTRAINT pk_technical_idempotency_record PRIMARY KEY (id),
    CONSTRAINT uq_technical_idempotency_record_scope UNIQUE (client_id, operation_code, idempotency_key),
    CONSTRAINT ck_technical_idempotency_record_hash CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_technical_idempotency_record_state CHECK (record_state IN ('IN_PROGRESS','SUCCEEDED','FAILED')),
    CONSTRAINT ck_technical_idempotency_record_response CHECK (response_status IS NULL OR response_status BETWEEN 100 AND 599),
    CONSTRAINT ck_technical_idempotency_record_terminal CHECK ((record_state = 'IN_PROGRESS' AND completed_at IS NULL) OR (record_state <> 'IN_PROGRESS' AND completed_at IS NOT NULL)),
    CONSTRAINT ck_technical_idempotency_record_expiry CHECK (expires_at > created_at)
);
CREATE INDEX idx_technical_idempotency_record_expiry ON core_audit_event.technical_idempotency_record (expires_at);
CREATE INDEX idx_technical_idempotency_record_lock ON core_audit_event.technical_idempotency_record (record_state, locked_until);

CREATE TABLE core_audit_event.technical_inbox_receipt (
    id uuid NOT NULL,
    consumer_service text NOT NULL,
    idempotency_key text NOT NULL,
    message_id uuid NOT NULL,
    payload_hash text NOT NULL,
    receipt_status text NOT NULL,
    received_at timestamptz NOT NULL,
    applied_at timestamptz,
    failure_code text,
    CONSTRAINT pk_technical_inbox_receipt PRIMARY KEY (id),
    CONSTRAINT uq_technical_inbox_receipt_scope UNIQUE (consumer_service, idempotency_key),
    CONSTRAINT uq_technical_inbox_receipt_message UNIQUE (consumer_service, message_id),
    CONSTRAINT ck_technical_inbox_receipt_hash CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_technical_inbox_receipt_status CHECK (receipt_status IN ('PROCESSING','APPLIED','FAILED')),
    CONSTRAINT ck_technical_inbox_receipt_application CHECK ((receipt_status = 'APPLIED' AND applied_at IS NOT NULL) OR (receipt_status <> 'APPLIED')),
    CONSTRAINT ck_technical_inbox_receipt_completion CHECK (applied_at IS NULL OR applied_at >= received_at)
);
CREATE INDEX idx_technical_inbox_receipt_received ON core_audit_event.technical_inbox_receipt (received_at);

REVOKE ALL ON TABLE core_audit_event.technical_idempotency_record FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_audit_event.technical_idempotency_record TO core_obs_01_runtime;
GRANT SELECT ON TABLE core_audit_event.technical_idempotency_record TO core_obs_01_readonly;
REVOKE ALL ON TABLE core_audit_event.technical_inbox_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_audit_event.technical_inbox_receipt TO core_obs_01_runtime;
GRANT SELECT ON TABLE core_audit_event.technical_inbox_receipt TO core_obs_01_readonly;

-- ADD-PHY-02 : chaînage RES-22 et relation 1:N conditionnelle.
ALTER TABLE core_audit_event.audit_record
    ADD COLUMN chain_partition text,
    ADD COLUMN chain_sequence bigint,
    ADD COLUMN previous_integrity_hash text,
    ADD COLUMN integrity_algorithm text,
    ADD COLUMN canonicalization_version text,
    ADD COLUMN integrity_key_reference text,
    ADD COLUMN integrity_key_version integer,
    ADD COLUMN anchored_at timestamptz;
ALTER TABLE core_audit_event.audit_record
    ADD CONSTRAINT ck_audit_record_chain_sequence CHECK (chain_sequence IS NULL OR chain_sequence > 0),
    ADD CONSTRAINT ck_audit_record_key_version CHECK (integrity_key_version IS NULL OR integrity_key_version > 0),
    ADD CONSTRAINT ck_audit_record_chain_algorithm CHECK (integrity_algorithm IS NULL OR integrity_algorithm = 'HMAC-SHA256'),
    ADD CONSTRAINT ck_audit_record_canonicalization CHECK (canonicalization_version IS NULL OR canonicalization_version = 'AGRIKONNECT-AUDIT-JCS-1');
CREATE UNIQUE INDEX uq_audit_record_chain_position ON core_audit_event.audit_record (chain_partition, chain_sequence) WHERE chain_partition IS NOT NULL AND chain_sequence IS NOT NULL;

ALTER TABLE core_audit_event.audit_integrity_check
    ADD COLUMN proof_reference text,
    ADD COLUMN integrity_key_version integer,
    ADD COLUMN record_count bigint,
    ADD COLUMN from_sequence bigint,
    ADD COLUMN to_sequence bigint,
    ADD COLUMN manifest_sha256 text,
    ADD COLUMN anchor_reference text,
    ADD COLUMN previous_batch_id uuid,
    ADD COLUMN algorithm text,
    ADD COLUMN batch_root_hmac text;
ALTER TABLE core_audit_event.audit_integrity_check DROP CONSTRAINT ck_audit_integrity_check_scope;
ALTER TABLE core_audit_event.audit_integrity_check
    ADD CONSTRAINT ck_audit_integrity_check_scope_strict CHECK (
        (check_scope_type = 'RECORD' AND audit_record_id IS NOT NULL)
        OR (check_scope_type = 'BATCH' AND audit_record_id IS NULL AND scope_reference IS NOT NULL)
    ),
    ADD CONSTRAINT ck_audit_integrity_record_count CHECK (record_count IS NULL OR record_count >= 0),
    ADD CONSTRAINT ck_audit_integrity_sequences CHECK ((from_sequence IS NULL AND to_sequence IS NULL) OR (from_sequence > 0 AND to_sequence >= from_sequence)),
    ADD CONSTRAINT ck_audit_integrity_manifest_hash CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT ck_audit_integrity_key_version CHECK (integrity_key_version IS NULL OR integrity_key_version > 0),
    ADD CONSTRAINT ck_audit_integrity_algorithm CHECK (algorithm IS NULL OR algorithm = 'HMAC-SHA256');

CREATE TABLE core_audit_event.technical_audit_chain_state (
    chain_partition text NOT NULL,
    last_sequence bigint NOT NULL,
    last_integrity_hash text,
    active_key_reference text NOT NULL,
    active_key_version integer NOT NULL,
    updated_at timestamptz NOT NULL,
    state_version bigint NOT NULL,
    CONSTRAINT pk_technical_audit_chain_state PRIMARY KEY (chain_partition),
    CONSTRAINT ck_technical_audit_chain_state_sequence CHECK (last_sequence >= 0),
    CONSTRAINT ck_technical_audit_chain_state_key_version CHECK (active_key_version > 0),
    CONSTRAINT ck_technical_audit_chain_state_version CHECK (state_version >= 0),
    CONSTRAINT ck_technical_audit_chain_state_head CHECK ((last_sequence = 0 AND last_integrity_hash IS NULL) OR (last_sequence > 0 AND last_integrity_hash IS NOT NULL))
);
REVOKE ALL ON TABLE core_audit_event.technical_audit_chain_state FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_audit_event.technical_audit_chain_state TO core_obs_01_runtime;
GRANT SELECT ON TABLE core_audit_event.technical_audit_chain_state TO core_obs_01_readonly;

RESET ROLE;
