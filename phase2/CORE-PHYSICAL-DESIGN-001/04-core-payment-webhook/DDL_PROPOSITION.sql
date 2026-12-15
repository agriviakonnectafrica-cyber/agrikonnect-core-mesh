-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-PAY-02 — core_payment_webhook
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_01 ; schéma : core_payment_webhook
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_pay_02_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_02_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_02_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_02_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_pay_02_owner TO core_pay_02_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_pay_02_owner;
CREATE SCHEMA core_payment_webhook AUTHORIZATION core_pay_02_owner;
SET search_path TO core_payment_webhook, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- PAYMENT_WEBHOOK_RECEIPT — ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3
CREATE TABLE core_payment_webhook.payment_webhook_receipt (
    id uuid NOT NULL,
    provider_code text NOT NULL,
    provider_environment text NOT NULL,
    external_notification_id text,
    notification_type text NOT NULL,
    payload_hash text NOT NULL,
    payload_reference text NOT NULL,
    signature_validation_status text NOT NULL,
    receipt_status text NOT NULL,
    received_at timestamptz NOT NULL,
    verified_at timestamptz,
    CONSTRAINT pk_payment_webhook_receipt PRIMARY KEY (id),
    CONSTRAINT ck_payment_webhook_receipt_status CHECK (receipt_status IN ('RECEIVED','VERIFIED','INVALID_SIGNATURE','DUPLICATE','REJECTED')),
    CONSTRAINT ck_payment_webhook_receipt_verification CHECK (verified_at IS NULL OR verified_at >= received_at)
);

-- PAYMENT_WEBHOOK_PROCESSING — ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3
CREATE TABLE core_payment_webhook.payment_webhook_processing (
    id uuid NOT NULL,
    webhook_receipt_id uuid NOT NULL,
    processing_attempt integer NOT NULL,
    processing_status text NOT NULL,
    processing_result_code text,
    error_summary text,
    correlation_id uuid NOT NULL,
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    next_retry_at timestamptz,
    CONSTRAINT pk_payment_webhook_processing PRIMARY KEY (id),
    CONSTRAINT uq_payment_webhook_processing_receipt_attempt UNIQUE (webhook_receipt_id, processing_attempt),
    CONSTRAINT fk_payment_webhook_processing_receipt FOREIGN KEY (webhook_receipt_id) REFERENCES core_payment_webhook.payment_webhook_receipt (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_payment_webhook_processing_attempt_positive CHECK (processing_attempt > 0),
    CONSTRAINT ck_payment_webhook_processing_status CHECK (processing_status IN ('PENDING','PROCESSING','SUCCEEDED','RETRY_SCHEDULED','FAILED')),
    CONSTRAINT ck_payment_webhook_processing_completion CHECK (completed_at IS NULL OR completed_at >= started_at)
);

-- PAYMENT_WEBHOOK_EVENT_REFERENCE — ERD v1.1 §5.4 ; DICT-001 §4.4 ; GATE-A §3.1/§3.2/§3.3
CREATE TABLE core_payment_webhook.payment_webhook_event_reference (
    id uuid NOT NULL,
    webhook_receipt_id uuid NOT NULL,
    event_type text NOT NULL,
    external_operation_reference text,
    internal_operation_reference text,
    destination_service text,
    reference_status text NOT NULL,
    created_at timestamptz NOT NULL,
    published_at timestamptz,
    CONSTRAINT pk_payment_webhook_event_reference PRIMARY KEY (id),
    CONSTRAINT fk_payment_webhook_event_reference_receipt FOREIGN KEY (webhook_receipt_id) REFERENCES core_payment_webhook.payment_webhook_receipt (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_payment_webhook_event_reference_operation CHECK (external_operation_reference IS NOT NULL OR internal_operation_reference IS NOT NULL),
    CONSTRAINT ck_payment_webhook_event_reference_publication CHECK (published_at IS NULL OR published_at >= created_at)
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_payment_webhook.technical_outbox_event (
    id uuid NOT NULL,
    event_type text NOT NULL,
    event_version integer NOT NULL,
    aggregate_type text NOT NULL,
    aggregate_id uuid NOT NULL,
    payload jsonb,
    payload_reference text,
    correlation_id uuid NOT NULL,
    causation_id uuid,
    idempotency_key text NOT NULL,
    publication_status text NOT NULL DEFAULT 'PENDING',
    attempt_count integer NOT NULL DEFAULT 0,
    occurred_at timestamptz NOT NULL,
    available_at timestamptz NOT NULL,
    next_retry_at timestamptz,
    published_at timestamptz,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_technical_outbox_event PRIMARY KEY (id),
    CONSTRAINT uq_technical_outbox_event_idempotency UNIQUE (idempotency_key),
    CONSTRAINT ck_technical_outbox_event_version_positive CHECK (event_version > 0),
    CONSTRAINT ck_technical_outbox_event_payload_choice CHECK ((payload IS NOT NULL AND payload_reference IS NULL) OR (payload IS NULL AND payload_reference IS NOT NULL)),
    CONSTRAINT ck_technical_outbox_event_status CHECK (publication_status IN ('PENDING','PROCESSING','RETRY_SCHEDULED','PUBLISHED','DEAD_LETTER')),
    CONSTRAINT ck_technical_outbox_event_attempt_count CHECK (attempt_count >= 0),
    CONSTRAINT ck_technical_outbox_event_publication CHECK ((publication_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (publication_status <> 'PUBLISHED'))
);

-- TECHNICAL_SCHEMA_MIGRATION — Proposition technique D11 — hors 30 entités logiques
CREATE TABLE core_payment_webhook.technical_schema_migration (
    id uuid NOT NULL,
    version text NOT NULL,
    checksum_sha256 text NOT NULL,
    description text NOT NULL,
    success boolean NOT NULL,
    applied_at timestamptz NOT NULL,
    applied_by text NOT NULL,
    execution_time_ms bigint NOT NULL,
    CONSTRAINT pk_technical_schema_migration PRIMARY KEY (id),
    CONSTRAINT ck_technical_schema_migration_checksum CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_technical_schema_migration_execution_time CHECK (execution_time_ms >= 0)
);

-- 3. Index uniques partiels et index de lecture.
CREATE UNIQUE INDEX uq_payment_webhook_receipt_provider_notification ON core_payment_webhook.payment_webhook_receipt (provider_code, provider_environment, external_notification_id) WHERE external_notification_id IS NOT NULL;
CREATE INDEX idx_payment_webhook_receipt_payload_hash ON core_payment_webhook.payment_webhook_receipt USING btree (payload_hash);
CREATE INDEX idx_payment_webhook_receipt_status_received ON core_payment_webhook.payment_webhook_receipt USING btree (receipt_status, received_at);
CREATE INDEX idx_payment_webhook_receipt_provider_type ON core_payment_webhook.payment_webhook_receipt USING btree (provider_code, provider_environment, notification_type);
CREATE INDEX idx_payment_webhook_processing_retry ON core_payment_webhook.payment_webhook_processing USING btree (next_retry_at) WHERE next_retry_at IS NOT NULL;
CREATE INDEX idx_payment_webhook_processing_correlation ON core_payment_webhook.payment_webhook_processing USING btree (correlation_id);
CREATE INDEX idx_payment_webhook_event_reference_external ON core_payment_webhook.payment_webhook_event_reference USING btree (external_operation_reference);
CREATE INDEX idx_payment_webhook_event_reference_internal ON core_payment_webhook.payment_webhook_event_reference USING btree (internal_operation_reference);
CREATE INDEX idx_payment_webhook_event_reference_status ON core_payment_webhook.payment_webhook_event_reference USING btree (reference_status, created_at);
CREATE INDEX idx_payment_webhook_event_reference_webhook_receipt_id ON core_payment_webhook.payment_webhook_event_reference USING btree (webhook_receipt_id);
CREATE INDEX idx_technical_outbox_event_ready ON core_payment_webhook.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_payment_webhook.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_payment_webhook.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_payment_webhook.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_payment_webhook.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_payment_webhook.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_payment_webhook.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_payment_webhook.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_payment_webhook.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_payment_webhook FROM PUBLIC;
GRANT USAGE ON SCHEMA core_payment_webhook TO core_pay_02_runtime, core_pay_02_readonly;
REVOKE ALL ON TABLE core_payment_webhook.payment_webhook_receipt FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.payment_webhook_receipt TO core_pay_02_runtime;
-- Lecture Secret non accordée par défaut à core_pay_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_webhook.payment_webhook_processing FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.payment_webhook_processing TO core_pay_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_webhook.payment_webhook_event_reference FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.payment_webhook_event_reference TO core_pay_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_webhook.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_webhook.technical_outbox_event TO core_pay_02_runtime;
-- Lecture Secret non accordée par défaut à core_pay_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_webhook.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_payment_webhook.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_payment_webhook.technical_schema_migration TO core_pay_02_readonly;
REVOKE ALL ON FUNCTION core_payment_webhook.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_payment_webhook.fn_technical_schema_migration_append_only() TO core_pay_02_runtime, core_pay_02_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_pay_02_migrator IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_webhook, pg_catalog;
ALTER ROLE core_pay_02_runtime IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_webhook, pg_catalog;
ALTER ROLE core_pay_02_readonly IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_webhook, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
