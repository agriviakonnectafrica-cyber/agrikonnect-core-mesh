-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-PAY-01 — core_payment_connector
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_01 ; schéma : core_payment_connector
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_pay_01_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_01_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_01_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_pay_01_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_pay_01_owner TO core_pay_01_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_pay_01_owner;
CREATE SCHEMA core_payment_connector AUTHORIZATION core_pay_01_owner;
SET search_path TO core_payment_connector, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- PAYMENT_PROVIDER — ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3
CREATE TABLE core_payment_connector.payment_provider (
    id uuid NOT NULL,
    provider_code text NOT NULL,
    provider_name text NOT NULL,
    provider_type text NOT NULL,
    country_code text,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_payment_provider PRIMARY KEY (id),
    CONSTRAINT uq_payment_provider_provider_code UNIQUE (provider_code),
    CONSTRAINT ck_payment_provider_country_code CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$')
);

-- PAYMENT_CONNECTOR_CONFIGURATION — ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3
CREATE TABLE core_payment_connector.payment_connector_configuration (
    id uuid NOT NULL,
    provider_id uuid NOT NULL,
    configuration_code text NOT NULL,
    configuration_version integer NOT NULL DEFAULT 1,
    environment text NOT NULL,
    endpoint_reference text NOT NULL,
    credentials_reference text NOT NULL,
    configuration_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_payment_connector_configuration PRIMARY KEY (id),
    CONSTRAINT uq_payment_connector_configuration_version UNIQUE (provider_id, configuration_code, environment, configuration_version),
    CONSTRAINT uq_payment_connector_configuration_id_provider UNIQUE (id, provider_id),
    CONSTRAINT fk_payment_connector_configuration_provider FOREIGN KEY (provider_id) REFERENCES core_payment_connector.payment_provider (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_payment_connector_configuration_version_positive CHECK (configuration_version > 0),
    CONSTRAINT ck_payment_connector_configuration_no_inline_secret CHECK (NOT (configuration_parameters ?| ARRAY['password','secret','token','private_key','client_secret']))
);

-- PAYMENT_PROVIDER_OPERATION — ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3
CREATE TABLE core_payment_connector.payment_provider_operation (
    id uuid NOT NULL,
    provider_id uuid NOT NULL,
    connector_configuration_id uuid NOT NULL,
    operation_reference text NOT NULL,
    external_reference text,
    operation_type text NOT NULL,
    operation_status text NOT NULL,
    amount numeric(19,4),
    currency text,
    idempotency_key text NOT NULL,
    requesting_service text NOT NULL,
    correlation_id uuid NOT NULL,
    configuration_snapshot jsonb NOT NULL,
    requested_at timestamptz NOT NULL,
    completed_at timestamptz,
    CONSTRAINT pk_payment_provider_operation PRIMARY KEY (id),
    CONSTRAINT uq_payment_provider_operation_reference UNIQUE (operation_reference),
    CONSTRAINT uq_payment_provider_operation_idempotency_scope UNIQUE (provider_id, requesting_service, operation_type, idempotency_key),
    CONSTRAINT fk_payment_provider_operation_provider FOREIGN KEY (provider_id) REFERENCES core_payment_connector.payment_provider (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_payment_provider_operation_configuration_provider FOREIGN KEY (connector_configuration_id, provider_id) REFERENCES core_payment_connector.payment_connector_configuration (id, provider_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_payment_provider_operation_amount_pair CHECK ((amount IS NULL AND currency IS NULL) OR (amount IS NOT NULL AND currency IS NOT NULL AND amount >= 0)),
    CONSTRAINT ck_payment_provider_operation_currency CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
    CONSTRAINT ck_payment_provider_operation_completion CHECK (completed_at IS NULL OR completed_at >= requested_at),
    CONSTRAINT ck_payment_provider_operation_snapshot_no_inline_secret CHECK (NOT (configuration_snapshot ?| ARRAY['password','secret','token','private_key','client_secret']))
);

-- PAYMENT_PROVIDER_INTERACTION — ERD v1.1 §5.3 ; DICT-001 §4.3 ; GATE-A §3
CREATE TABLE core_payment_connector.payment_provider_interaction (
    id uuid NOT NULL,
    provider_operation_id uuid NOT NULL,
    interaction_number integer NOT NULL,
    interaction_type text NOT NULL,
    request_reference text,
    response_reference text,
    response_code text,
    interaction_status text NOT NULL,
    error_code text,
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    CONSTRAINT pk_payment_provider_interaction PRIMARY KEY (id),
    CONSTRAINT uq_payment_provider_interaction_operation_number UNIQUE (provider_operation_id, interaction_number),
    CONSTRAINT fk_payment_provider_interaction_operation FOREIGN KEY (provider_operation_id) REFERENCES core_payment_connector.payment_provider_operation (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_payment_provider_interaction_number_positive CHECK (interaction_number > 0),
    CONSTRAINT ck_payment_provider_interaction_completion CHECK (completed_at IS NULL OR completed_at >= started_at)
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_payment_connector.technical_outbox_event (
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
CREATE TABLE core_payment_connector.technical_schema_migration (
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
CREATE INDEX idx_payment_provider_operation_external_reference ON core_payment_connector.payment_provider_operation USING btree (provider_id, external_reference);
CREATE INDEX idx_payment_provider_operation_status_requested ON core_payment_connector.payment_provider_operation USING btree (operation_status, requested_at);
CREATE INDEX idx_payment_provider_operation_correlation ON core_payment_connector.payment_provider_operation USING btree (correlation_id);
CREATE INDEX idx_payment_provider_operation_snapshot_jsonb ON core_payment_connector.payment_provider_operation USING gin (configuration_snapshot);
CREATE INDEX idx_payment_provider_operation_connector_configuration__b69c9a8 ON core_payment_connector.payment_provider_operation USING btree (connector_configuration_id, provider_id);
CREATE INDEX idx_technical_outbox_event_ready ON core_payment_connector.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_payment_connector.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_payment_connector.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_payment_connector.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_payment_connector.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_payment_connector.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_payment_connector.fn_payment_provider_interaction_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_payment_provider_interaction_append_only BEFORE UPDATE OR DELETE ON core_payment_connector.payment_provider_interaction FOR EACH ROW EXECUTE FUNCTION core_payment_connector.fn_payment_provider_interaction_append_only();
CREATE FUNCTION core_payment_connector.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_payment_connector.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_payment_connector.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_payment_connector FROM PUBLIC;
GRANT USAGE ON SCHEMA core_payment_connector TO core_pay_01_runtime, core_pay_01_readonly;
REVOKE ALL ON TABLE core_payment_connector.payment_provider FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_connector.payment_provider TO core_pay_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_connector.payment_connector_configuration FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_connector.payment_connector_configuration TO core_pay_01_runtime;
-- Lecture Secret non accordée par défaut à core_pay_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_connector.payment_provider_operation FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_connector.payment_provider_operation TO core_pay_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_connector.payment_provider_interaction FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_payment_connector.payment_provider_interaction TO core_pay_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_connector.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_payment_connector.technical_outbox_event TO core_pay_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_pay_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_payment_connector.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_payment_connector.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_payment_connector.technical_schema_migration TO core_pay_01_readonly;
REVOKE ALL ON FUNCTION core_payment_connector.fn_payment_provider_interaction_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_payment_connector.fn_payment_provider_interaction_append_only() TO core_pay_01_runtime, core_pay_01_migrator;
REVOKE ALL ON FUNCTION core_payment_connector.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_payment_connector.fn_technical_schema_migration_append_only() TO core_pay_01_runtime, core_pay_01_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_pay_01_migrator IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_connector, pg_catalog;
ALTER ROLE core_pay_01_runtime IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_connector, pg_catalog;
ALTER ROLE core_pay_01_readonly IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_payment_connector, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
