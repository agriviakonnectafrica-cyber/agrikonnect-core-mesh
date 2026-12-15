-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-EVT-02 — core_event_relay
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_02 ; schéma : core_event_relay
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_evt_02_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_02_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_02_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_02_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_evt_02_owner TO core_evt_02_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_evt_02_owner;
CREATE SCHEMA core_event_relay AUTHORIZATION core_evt_02_owner;
SET search_path TO core_event_relay, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- EVENT_RELAY_JOB — ERD v1.1 §5.2 ; DICT-001 §4.2 ; GATE-A §3
CREATE TABLE core_event_relay.event_relay_job (
    id uuid NOT NULL,
    event_id uuid NOT NULL,
    event_code text NOT NULL,
    schema_version text NOT NULL,
    producer_service text NOT NULL,
    destination_service text NOT NULL,
    delivery_key text NOT NULL,
    idempotency_key text NOT NULL,
    event_payload jsonb,
    payload_reference text,
    routing_context jsonb,
    delivery_status text NOT NULL,
    correlation_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    available_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    delivered_at timestamptz,
    CONSTRAINT pk_event_relay_job PRIMARY KEY (id),
    CONSTRAINT uq_event_relay_job_delivery_key UNIQUE (delivery_key),
    CONSTRAINT ck_event_relay_job_delivery_status CHECK (delivery_status IN ('PENDING','PROCESSING','RETRY_SCHEDULED','DELIVERED','DEAD_LETTER','CANCELLED')),
    CONSTRAINT ck_event_relay_job_payload_choice CHECK ((event_payload IS NOT NULL AND payload_reference IS NULL) OR (event_payload IS NULL AND payload_reference IS NOT NULL)),
    CONSTRAINT ck_event_relay_job_delivery_instant CHECK ((delivery_status = 'DELIVERED' AND delivered_at IS NOT NULL) OR (delivery_status <> 'DELIVERED'))
);

-- EVENT_DELIVERY_ATTEMPT — ERD v1.1 §5.2 ; DICT-001 §4.2 ; GATE-A §3
CREATE TABLE core_event_relay.event_delivery_attempt (
    id uuid NOT NULL,
    relay_job_id uuid NOT NULL,
    attempt_number integer NOT NULL,
    attempt_status text NOT NULL,
    response_code text,
    error_code text,
    error_message text,
    started_at timestamptz NOT NULL,
    completed_at timestamptz,
    next_retry_at timestamptz,
    CONSTRAINT pk_event_delivery_attempt PRIMARY KEY (id),
    CONSTRAINT uq_event_delivery_attempt_job_number UNIQUE (relay_job_id, attempt_number),
    CONSTRAINT fk_event_delivery_attempt_relay_job FOREIGN KEY (relay_job_id) REFERENCES core_event_relay.event_relay_job (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_event_delivery_attempt_number_positive CHECK (attempt_number > 0),
    CONSTRAINT ck_event_delivery_attempt_completion CHECK (completed_at IS NULL OR completed_at >= started_at)
);

-- EVENT_RELAY_CHECKPOINT — ERD v1.1 §5.2 ; DICT-001 §4.2 ; GATE-A §3
CREATE TABLE core_event_relay.event_relay_checkpoint (
    id uuid NOT NULL,
    source_service text NOT NULL,
    source_name text NOT NULL,
    partition_key text NOT NULL DEFAULT '',
    checkpoint_value text NOT NULL,
    checkpoint_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_event_relay_checkpoint PRIMARY KEY (id),
    CONSTRAINT uq_event_relay_checkpoint_source_partition UNIQUE (source_service, source_name, partition_key)
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_event_relay.technical_outbox_event (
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
CREATE TABLE core_event_relay.technical_schema_migration (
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
CREATE INDEX idx_event_relay_job_ready ON core_event_relay.event_relay_job USING btree (delivery_status, available_at, occurred_at) WHERE delivered_at IS NULL;
CREATE INDEX idx_event_relay_job_event_reference ON core_event_relay.event_relay_job USING btree (event_id, schema_version);
CREATE INDEX idx_event_relay_job_destination ON core_event_relay.event_relay_job USING btree (destination_service, delivery_status);
CREATE INDEX idx_event_relay_job_correlation ON core_event_relay.event_relay_job USING btree (correlation_id);
CREATE INDEX idx_event_relay_job_payload_jsonb ON core_event_relay.event_relay_job USING gin (event_payload);
CREATE INDEX idx_event_delivery_attempt_retry ON core_event_relay.event_delivery_attempt USING btree (next_retry_at) WHERE next_retry_at IS NOT NULL;
CREATE INDEX idx_technical_outbox_event_ready ON core_event_relay.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_event_relay.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_event_relay.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_event_relay.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_event_relay.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_event_relay.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_event_relay.fn_event_delivery_attempt_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_event_delivery_attempt_append_only BEFORE UPDATE OR DELETE ON core_event_relay.event_delivery_attempt FOR EACH ROW EXECUTE FUNCTION core_event_relay.fn_event_delivery_attempt_append_only();
CREATE FUNCTION core_event_relay.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_event_relay.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_event_relay.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_event_relay FROM PUBLIC;
GRANT USAGE ON SCHEMA core_event_relay TO core_evt_02_runtime, core_evt_02_readonly;
REVOKE ALL ON TABLE core_event_relay.event_relay_job FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_relay.event_relay_job TO core_evt_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_evt_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_event_relay.event_delivery_attempt FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_event_relay.event_delivery_attempt TO core_evt_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_evt_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_event_relay.event_relay_checkpoint FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_relay.event_relay_checkpoint TO core_evt_02_runtime;
GRANT SELECT ON TABLE core_event_relay.event_relay_checkpoint TO core_evt_02_readonly;
REVOKE ALL ON TABLE core_event_relay.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_relay.technical_outbox_event TO core_evt_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_evt_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_event_relay.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_event_relay.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_event_relay.technical_schema_migration TO core_evt_02_readonly;
REVOKE ALL ON FUNCTION core_event_relay.fn_event_delivery_attempt_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_event_relay.fn_event_delivery_attempt_append_only() TO core_evt_02_runtime, core_evt_02_migrator;
REVOKE ALL ON FUNCTION core_event_relay.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_event_relay.fn_technical_schema_migration_append_only() TO core_evt_02_runtime, core_evt_02_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_evt_02_migrator IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_relay, pg_catalog;
ALTER ROLE core_evt_02_runtime IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_relay, pg_catalog;
ALTER ROLE core_evt_02_readonly IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_relay, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
