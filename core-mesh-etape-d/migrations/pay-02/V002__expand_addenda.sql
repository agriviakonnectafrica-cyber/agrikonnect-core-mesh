-- Addenda approuvés en append
SET ROLE core_pay_02_owner;

-- ADD-PHY-03 : enveloppe contractuelle, idempotence REST et inbox durable.
ALTER TABLE core_payment_webhook.technical_outbox_event
    ADD COLUMN schema_version text,
    ADD COLUMN partition_key text,
    ADD COLUMN data_classification text,
    ADD COLUMN producer_instance text,
    ADD COLUMN traceparent text;
ALTER TABLE core_payment_webhook.technical_outbox_event
    ADD CONSTRAINT ck_outbox_data_classification CHECK (data_classification IS NULL OR data_classification IN ('PUBLIC','INTERNE','CONFIDENTIEL','SECRET')),
    ADD CONSTRAINT ck_outbox_traceparent CHECK (traceparent IS NULL OR traceparent ~ '^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

CREATE TABLE core_payment_webhook.technical_idempotency_record (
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
CREATE INDEX idx_technical_idempotency_record_expiry ON core_payment_webhook.technical_idempotency_record (expires_at);
CREATE INDEX idx_technical_idempotency_record_lock ON core_payment_webhook.technical_idempotency_record (record_state, locked_until);

CREATE TABLE core_payment_webhook.technical_inbox_receipt (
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
CREATE INDEX idx_technical_inbox_receipt_received ON core_payment_webhook.technical_inbox_receipt (received_at);

REVOKE ALL ON TABLE core_payment_webhook.technical_idempotency_record FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.technical_idempotency_record TO core_pay_02_runtime;
GRANT SELECT ON TABLE core_payment_webhook.technical_idempotency_record TO core_pay_02_readonly;
REVOKE ALL ON TABLE core_payment_webhook.technical_inbox_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.technical_inbox_receipt TO core_pay_02_runtime;
GRANT SELECT ON TABLE core_payment_webhook.technical_inbox_receipt TO core_pay_02_readonly;

-- ADD-PHY-04 : quarantaine et retraitement historisé.
ALTER TABLE core_payment_webhook.payment_webhook_processing
    ADD COLUMN quarantine_reason text,
    ADD COLUMN quarantined_at timestamptz,
    ADD COLUMN released_at timestamptz,
    ADD COLUMN reviewed_by text,
    ADD COLUMN review_decision text;
ALTER TABLE core_payment_webhook.payment_webhook_processing DROP CONSTRAINT ck_payment_webhook_processing_status;
ALTER TABLE core_payment_webhook.payment_webhook_processing
    ADD CONSTRAINT ck_payment_webhook_processing_status CHECK (processing_status IN ('PENDING','PROCESSING','SUCCEEDED','RETRY_SCHEDULED','FAILED','QUARANTINED')),
    ADD CONSTRAINT ck_payment_webhook_processing_quarantine CHECK (processing_status <> 'QUARANTINED' OR (quarantine_reason IS NOT NULL AND quarantined_at IS NOT NULL)),
    ADD CONSTRAINT ck_payment_webhook_processing_release CHECK (released_at IS NULL OR (quarantined_at IS NOT NULL AND released_at >= quarantined_at AND reviewed_by IS NOT NULL AND review_decision IS NOT NULL));
CREATE INDEX idx_payment_webhook_processing_quarantine ON core_payment_webhook.payment_webhook_processing (processing_status, quarantined_at) WHERE processing_status = 'QUARANTINED';
CREATE FUNCTION core_payment_webhook.fn_payment_webhook_receipt_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $function$
BEGIN
    RAISE EXCEPTION 'Reçu webhook original immuable' USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_payment_webhook_receipt_immutable BEFORE UPDATE OR DELETE ON core_payment_webhook.payment_webhook_receipt
FOR EACH ROW EXECUTE FUNCTION core_payment_webhook.fn_payment_webhook_receipt_immutable();
REVOKE ALL ON FUNCTION core_payment_webhook.fn_payment_webhook_receipt_immutable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_payment_webhook.fn_payment_webhook_receipt_immutable() TO core_pay_02_runtime, core_pay_02_migrator;

RESET ROLE;
