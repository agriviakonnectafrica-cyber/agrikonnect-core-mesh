-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-INT-01 — core_external_integration
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_02 ; schéma : core_external_integration
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_int_01_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_int_01_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_int_01_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_int_01_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_int_01_owner TO core_int_01_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_int_01_owner;
CREATE SCHEMA core_external_integration AUTHORIZATION core_int_01_owner;
SET search_path TO core_external_integration, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- INTEGRATION_DEFINITION — ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3
CREATE TABLE core_external_integration.integration_definition (
    id uuid NOT NULL,
    integration_code text NOT NULL,
    integration_name text NOT NULL,
    integration_type text NOT NULL,
    external_system text NOT NULL,
    direction text NOT NULL,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_integration_definition PRIMARY KEY (id),
    CONSTRAINT uq_integration_definition_integration_code UNIQUE (integration_code),
    CONSTRAINT ck_integration_definition_direction CHECK (direction IN ('INBOUND','OUTBOUND','BIDIRECTIONAL'))
);

-- CONNECTOR_CONFIGURATION — ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3
CREATE TABLE core_external_integration.connector_configuration (
    id uuid NOT NULL,
    integration_definition_id uuid NOT NULL,
    configuration_code text NOT NULL,
    configuration_version integer NOT NULL DEFAULT 1,
    environment text NOT NULL,
    endpoint_reference text NOT NULL,
    credentials_reference text NOT NULL,
    configuration_parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_connector_configuration PRIMARY KEY (id),
    CONSTRAINT uq_connector_configuration_version UNIQUE (integration_definition_id, configuration_code, environment, configuration_version),
    CONSTRAINT uq_connector_configuration_id_definition UNIQUE (id, integration_definition_id),
    CONSTRAINT fk_connector_configuration_integration_definition FOREIGN KEY (integration_definition_id) REFERENCES core_external_integration.integration_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_connector_configuration_version_positive CHECK (configuration_version > 0),
    CONSTRAINT ck_connector_configuration_no_inline_secret CHECK (NOT (configuration_parameters ?| ARRAY['password','secret','token','private_key','client_secret']))
);

-- TRANSFORMATION_DEFINITION — ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3
CREATE TABLE core_external_integration.transformation_definition (
    id uuid NOT NULL,
    integration_definition_id uuid NOT NULL,
    transformation_code text NOT NULL,
    transformation_version text NOT NULL,
    source_format text NOT NULL,
    target_format text NOT NULL,
    transformation_rules jsonb NOT NULL,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_transformation_definition PRIMARY KEY (id),
    CONSTRAINT uq_transformation_definition_code_version UNIQUE (integration_definition_id, transformation_code, transformation_version),
    CONSTRAINT uq_transformation_definition_id_integration UNIQUE (id, integration_definition_id),
    CONSTRAINT fk_transformation_definition_integration_definition FOREIGN KEY (integration_definition_id) REFERENCES core_external_integration.integration_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_transformation_definition_rules_object CHECK (jsonb_typeof(transformation_rules) = 'object')
);

-- INTEGRATION_EXECUTION — ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3
CREATE TABLE core_external_integration.integration_execution (
    id uuid NOT NULL,
    integration_definition_id uuid NOT NULL,
    connector_configuration_id uuid NOT NULL,
    transformation_definition_id uuid,
    execution_reference text NOT NULL,
    execution_status text NOT NULL,
    correlation_id uuid NOT NULL,
    requesting_service text NOT NULL,
    configuration_snapshot jsonb NOT NULL,
    transformation_rules_snapshot jsonb,
    result_summary jsonb,
    queued_at timestamptz NOT NULL,
    started_at timestamptz,
    completed_at timestamptz,
    CONSTRAINT pk_integration_execution PRIMARY KEY (id),
    CONSTRAINT uq_integration_execution_reference UNIQUE (execution_reference),
    CONSTRAINT fk_integration_execution_definition FOREIGN KEY (integration_definition_id) REFERENCES core_external_integration.integration_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_integration_execution_configuration_definition FOREIGN KEY (connector_configuration_id, integration_definition_id) REFERENCES core_external_integration.connector_configuration (id, integration_definition_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_integration_execution_transformation_definition FOREIGN KEY (transformation_definition_id, integration_definition_id) REFERENCES core_external_integration.transformation_definition (id, integration_definition_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_integration_execution_status CHECK (execution_status IN ('QUEUED','RUNNING','SUCCEEDED','PARTIALLY_SUCCEEDED','FAILED','CANCELLED','RETRY_SCHEDULED')),
    CONSTRAINT ck_integration_execution_transformation_pair CHECK ((transformation_definition_id IS NULL AND transformation_rules_snapshot IS NULL) OR (transformation_definition_id IS NOT NULL AND transformation_rules_snapshot IS NOT NULL)),
    CONSTRAINT ck_integration_execution_times CHECK ((started_at IS NULL OR started_at >= queued_at) AND (completed_at IS NULL OR started_at IS NOT NULL AND completed_at >= started_at)),
    CONSTRAINT ck_integration_execution_snapshot_no_inline_secret CHECK (NOT (configuration_snapshot ?| ARRAY['password','secret','token','private_key','client_secret']))
);

-- INTEGRATION_ERROR — ERD v1.1 §5.7 ; DICT-001 §4.7 ; GATE-A §3
CREATE TABLE core_external_integration.integration_error (
    id uuid NOT NULL,
    integration_execution_id uuid NOT NULL,
    error_code text NOT NULL,
    error_category text NOT NULL,
    error_message text NOT NULL,
    retryable boolean NOT NULL DEFAULT false,
    occurred_at timestamptz NOT NULL,
    CONSTRAINT pk_integration_error PRIMARY KEY (id),
    CONSTRAINT fk_integration_error_execution FOREIGN KEY (integration_execution_id) REFERENCES core_external_integration.integration_execution (id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_external_integration.technical_outbox_event (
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
CREATE TABLE core_external_integration.technical_schema_migration (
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
CREATE INDEX idx_transformation_definition_rules_jsonb ON core_external_integration.transformation_definition USING gin (transformation_rules);
CREATE INDEX idx_integration_execution_status_queued ON core_external_integration.integration_execution USING btree (execution_status, queued_at);
CREATE INDEX idx_integration_execution_correlation ON core_external_integration.integration_execution USING btree (correlation_id);
CREATE INDEX idx_integration_execution_definition ON core_external_integration.integration_execution USING btree (integration_definition_id, queued_at);
CREATE INDEX idx_integration_execution_configuration ON core_external_integration.integration_execution USING btree (connector_configuration_id);
CREATE INDEX idx_integration_execution_transformation ON core_external_integration.integration_execution USING btree (transformation_definition_id);
CREATE INDEX idx_integration_execution_result_jsonb ON core_external_integration.integration_execution USING gin (result_summary);
CREATE INDEX idx_integration_execution_connector_configuration_id_in_8cf5a2b ON core_external_integration.integration_execution USING btree (connector_configuration_id, integration_definition_id);
CREATE INDEX idx_integration_execution_transformation_definition_id__212d322 ON core_external_integration.integration_execution USING btree (transformation_definition_id, integration_definition_id);
CREATE INDEX idx_integration_error_execution_occurred ON core_external_integration.integration_error USING btree (integration_execution_id, occurred_at);
CREATE INDEX idx_integration_error_retryable ON core_external_integration.integration_error USING btree (retryable, occurred_at);
CREATE INDEX idx_technical_outbox_event_ready ON core_external_integration.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_external_integration.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_external_integration.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_external_integration.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_external_integration.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_external_integration.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_external_integration.fn_integration_error_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_integration_error_append_only BEFORE UPDATE OR DELETE ON core_external_integration.integration_error FOR EACH ROW EXECUTE FUNCTION core_external_integration.fn_integration_error_append_only();
CREATE FUNCTION core_external_integration.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_external_integration.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_external_integration.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_external_integration FROM PUBLIC;
GRANT USAGE ON SCHEMA core_external_integration TO core_int_01_runtime, core_int_01_readonly;
REVOKE ALL ON TABLE core_external_integration.integration_definition FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_external_integration.integration_definition TO core_int_01_runtime;
GRANT SELECT ON TABLE core_external_integration.integration_definition TO core_int_01_readonly;
REVOKE ALL ON TABLE core_external_integration.connector_configuration FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_external_integration.connector_configuration TO core_int_01_runtime;
-- Lecture Secret non accordée par défaut à core_int_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_external_integration.transformation_definition FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_external_integration.transformation_definition TO core_int_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_int_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_external_integration.integration_execution FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_external_integration.integration_execution TO core_int_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_int_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_external_integration.integration_error FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_external_integration.integration_error TO core_int_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_int_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_external_integration.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_external_integration.technical_outbox_event TO core_int_01_runtime;
-- Lecture Confidentiel non accordée par défaut à core_int_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_external_integration.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_external_integration.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_external_integration.technical_schema_migration TO core_int_01_readonly;
REVOKE ALL ON FUNCTION core_external_integration.fn_integration_error_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_external_integration.fn_integration_error_append_only() TO core_int_01_runtime, core_int_01_migrator;
REVOKE ALL ON FUNCTION core_external_integration.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_external_integration.fn_technical_schema_migration_append_only() TO core_int_01_runtime, core_int_01_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_int_01_migrator IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_runtime IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_readonly IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_external_integration, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
