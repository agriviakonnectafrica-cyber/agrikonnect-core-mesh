-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-OBS-01 — core_audit_event
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_01 ; schéma : core_audit_event
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_obs_01_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_obs_01_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_obs_01_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_obs_01_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_obs_01_owner TO core_obs_01_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_obs_01_owner;
CREATE SCHEMA core_audit_event AUTHORIZATION core_obs_01_owner;
SET search_path TO core_audit_event, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- AUDIT_RECORD — ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6
CREATE TABLE core_audit_event.audit_record (
    id uuid NOT NULL,
    audit_event_code text NOT NULL,
    event_version text NOT NULL,
    source_service_code text NOT NULL,
    source_system_code text NOT NULL,
    actor_type text NOT NULL,
    actor_reference text NOT NULL,
    action_code text NOT NULL,
    resource_type text NOT NULL,
    resource_reference text NOT NULL,
    result text NOT NULL,
    reason_code text,
    correlation_id uuid NOT NULL,
    causation_id uuid,
    event_data jsonb,
    occurred_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    integrity_hash text,
    CONSTRAINT pk_audit_record PRIMARY KEY (id),
    CONSTRAINT ck_audit_record_recorded_after_occurrence CHECK (recorded_at >= occurred_at),
    CONSTRAINT ck_audit_record_event_data_object CHECK (event_data IS NULL OR jsonb_typeof(event_data) = 'object')
);

-- AUDIT_CONTEXT — ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6
CREATE TABLE core_audit_event.audit_context (
    id uuid NOT NULL,
    audit_record_id uuid NOT NULL,
    context_type text NOT NULL,
    context_data jsonb NOT NULL,
    context_reference text,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_audit_context PRIMARY KEY (id),
    CONSTRAINT fk_audit_context_audit_record FOREIGN KEY (audit_record_id) REFERENCES core_audit_event.audit_record (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_audit_context_data_object CHECK (jsonb_typeof(context_data) = 'object')
);

-- AUDIT_INTEGRITY_CHECK — ERD v1.1 §5.8 ; DICT-001 §4.8 ; GATE-A §3.4/§3.6
CREATE TABLE core_audit_event.audit_integrity_check (
    id uuid NOT NULL,
    check_scope_type text NOT NULL,
    audit_record_id uuid,
    scope_reference text,
    check_type text NOT NULL,
    check_status text NOT NULL,
    expected_integrity_reference text,
    actual_integrity_reference text,
    failure_reason text,
    checked_at timestamptz NOT NULL,
    checker_reference text NOT NULL,
    correlation_id uuid NOT NULL,
    CONSTRAINT pk_audit_integrity_check PRIMARY KEY (id),
    CONSTRAINT fk_audit_integrity_check_audit_record FOREIGN KEY (audit_record_id) REFERENCES core_audit_event.audit_record (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_audit_integrity_check_scope CHECK ((check_scope_type = 'RECORD' AND audit_record_id IS NOT NULL) OR (check_scope_type = 'BATCH' AND scope_reference IS NOT NULL))
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_audit_event.technical_outbox_event (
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
CREATE TABLE core_audit_event.technical_schema_migration (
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
CREATE INDEX idx_audit_record_occurred ON core_audit_event.audit_record USING btree (occurred_at);
CREATE INDEX idx_audit_record_recorded ON core_audit_event.audit_record USING btree (recorded_at);
CREATE INDEX idx_audit_record_source_action ON core_audit_event.audit_record USING btree (source_service_code, action_code, occurred_at);
CREATE INDEX idx_audit_record_resource ON core_audit_event.audit_record USING btree (resource_type, resource_reference, occurred_at);
CREATE INDEX idx_audit_record_actor ON core_audit_event.audit_record USING btree (actor_type, actor_reference, occurred_at);
CREATE INDEX idx_audit_record_correlation ON core_audit_event.audit_record USING btree (correlation_id);
CREATE INDEX idx_audit_record_causation ON core_audit_event.audit_record USING btree (causation_id);
CREATE INDEX idx_audit_record_event_data_jsonb ON core_audit_event.audit_record USING gin (event_data);
CREATE INDEX idx_audit_context_record_created ON core_audit_event.audit_context USING btree (audit_record_id, created_at);
CREATE INDEX idx_audit_context_type ON core_audit_event.audit_context USING btree (context_type, created_at);
CREATE INDEX idx_audit_context_data_jsonb ON core_audit_event.audit_context USING gin (context_data);
CREATE INDEX idx_audit_integrity_check_record ON core_audit_event.audit_integrity_check USING btree (audit_record_id, checked_at);
CREATE INDEX idx_audit_integrity_check_scope ON core_audit_event.audit_integrity_check USING btree (check_scope_type, scope_reference, checked_at);
CREATE INDEX idx_audit_integrity_check_status ON core_audit_event.audit_integrity_check USING btree (check_status, checked_at);
CREATE INDEX idx_audit_integrity_check_correlation ON core_audit_event.audit_integrity_check USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_ready ON core_audit_event.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_audit_event.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_audit_event.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_audit_event.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_audit_event.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_audit_event.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_audit_event.fn_audit_record_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_audit_record_append_only BEFORE UPDATE OR DELETE ON core_audit_event.audit_record FOR EACH ROW EXECUTE FUNCTION core_audit_event.fn_audit_record_append_only();
CREATE FUNCTION core_audit_event.fn_audit_context_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_audit_context_append_only BEFORE UPDATE OR DELETE ON core_audit_event.audit_context FOR EACH ROW EXECUTE FUNCTION core_audit_event.fn_audit_context_append_only();
CREATE FUNCTION core_audit_event.fn_audit_integrity_check_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_audit_integrity_check_append_only BEFORE UPDATE OR DELETE ON core_audit_event.audit_integrity_check FOR EACH ROW EXECUTE FUNCTION core_audit_event.fn_audit_integrity_check_append_only();
CREATE FUNCTION core_audit_event.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_audit_event.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_audit_event.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_audit_event FROM PUBLIC;
GRANT USAGE ON SCHEMA core_audit_event TO core_obs_01_runtime, core_obs_01_readonly;
REVOKE ALL ON TABLE core_audit_event.audit_record FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_audit_event.audit_record TO core_obs_01_runtime;
-- Lecture Secret non accordée par défaut à core_obs_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_audit_event.audit_context FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_audit_event.audit_context TO core_obs_01_runtime;
-- Lecture Secret non accordée par défaut à core_obs_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_audit_event.audit_integrity_check FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_audit_event.audit_integrity_check TO core_obs_01_runtime;
-- Lecture Secret non accordée par défaut à core_obs_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_audit_event.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_audit_event.technical_outbox_event TO core_obs_01_runtime;
-- Lecture Secret non accordée par défaut à core_obs_01_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_audit_event.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_audit_event.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_audit_event.technical_schema_migration TO core_obs_01_readonly;
REVOKE ALL ON FUNCTION core_audit_event.fn_audit_record_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_audit_event.fn_audit_record_append_only() TO core_obs_01_runtime, core_obs_01_migrator;
REVOKE ALL ON FUNCTION core_audit_event.fn_audit_context_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_audit_event.fn_audit_context_append_only() TO core_obs_01_runtime, core_obs_01_migrator;
REVOKE ALL ON FUNCTION core_audit_event.fn_audit_integrity_check_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_audit_event.fn_audit_integrity_check_append_only() TO core_obs_01_runtime, core_obs_01_migrator;
REVOKE ALL ON FUNCTION core_audit_event.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_audit_event.fn_technical_schema_migration_append_only() TO core_obs_01_runtime, core_obs_01_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_obs_01_migrator IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_audit_event, pg_catalog;
ALTER ROLE core_obs_01_runtime IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_audit_event, pg_catalog;
ALTER ROLE core_obs_01_readonly IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_audit_event, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
