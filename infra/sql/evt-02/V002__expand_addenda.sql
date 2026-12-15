-- Addenda approuvés en append
SET ROLE core_evt_02_owner;

-- ADD-PHY-03 : enveloppe contractuelle, idempotence REST et inbox durable.
ALTER TABLE core_event_relay.technical_outbox_event
    ADD COLUMN schema_version text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN producer_instance text,
    ADD COLUMN traceparent text;
ALTER TABLE core_event_relay.technical_outbox_event
    ADD CONSTRAINT ck_outbox_data_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET')),
    ADD CONSTRAINT ck_outbox_traceparent CHECK (traceparent IS NULL OR traceparent ~ '^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

CREATE TABLE core_event_relay.technical_idempotency_record (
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
CREATE INDEX idx_technical_idempotency_record_expiry ON core_event_relay.technical_idempotency_record (expires_at);
CREATE INDEX idx_technical_idempotency_record_lock ON core_event_relay.technical_idempotency_record (record_state, locked_until);

CREATE TABLE core_event_relay.technical_inbox_receipt (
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
CREATE INDEX idx_technical_inbox_receipt_received ON core_event_relay.technical_inbox_receipt (received_at);

REVOKE ALL ON TABLE core_event_relay.technical_idempotency_record FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_relay.technical_idempotency_record TO core_evt_02_runtime;
GRANT SELECT ON TABLE core_event_relay.technical_idempotency_record TO core_evt_02_readonly;
REVOKE ALL ON TABLE core_event_relay.technical_inbox_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_relay.technical_inbox_receipt TO core_evt_02_runtime;
GRANT SELECT ON TABLE core_event_relay.technical_inbox_receipt TO core_evt_02_readonly;

-- ADD-PHY-03 : enveloppe de transport du relayeur.
ALTER TABLE core_event_relay.event_relay_job
    ADD COLUMN event_type text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN causation_id uuid,
    ADD COLUMN producer_instance text;
ALTER TABLE core_event_relay.event_relay_job
    ADD CONSTRAINT ck_event_relay_job_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET'));

RESET ROLE;
