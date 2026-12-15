-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-MDM-02 — core_identifier_mapping
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_01 ; schéma : core_identifier_mapping
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_mdm_02_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_02_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_02_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_02_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_mdm_02_owner TO core_mdm_02_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_mdm_02_owner;
CREATE SCHEMA core_identifier_mapping AUTHORIZATION core_mdm_02_owner;
SET search_path TO core_identifier_mapping, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- IDENTIFIER_NAMESPACE — ERD v1.1 §5.6 ; DICT-001 §4.6 ; GATE-A §3
CREATE TABLE core_identifier_mapping.identifier_namespace (
    id uuid NOT NULL,
    namespace_code text NOT NULL,
    namespace_name text NOT NULL,
    system_owner text NOT NULL,
    identifier_type text NOT NULL,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_identifier_namespace PRIMARY KEY (id),
    CONSTRAINT uq_identifier_namespace_namespace_code UNIQUE (namespace_code)
);

-- IDENTIFIER_MAPPING — ERD v1.1 §5.6 ; DICT-001 §4.6 ; GATE-A §3
CREATE TABLE core_identifier_mapping.identifier_mapping (
    id uuid NOT NULL,
    source_namespace_id uuid NOT NULL,
    target_namespace_id uuid NOT NULL,
    source_identifier text NOT NULL,
    target_identifier text NOT NULL,
    mapping_status text NOT NULL,
    mapping_method text NOT NULL,
    confidence_score numeric(5,4),
    created_by text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_identifier_mapping PRIMARY KEY (id),
    CONSTRAINT fk_identifier_mapping_source_namespace FOREIGN KEY (source_namespace_id) REFERENCES core_identifier_mapping.identifier_namespace (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_identifier_mapping_target_namespace FOREIGN KEY (target_namespace_id) REFERENCES core_identifier_mapping.identifier_namespace (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_identifier_mapping_confidence_range CHECK (confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 1))
);

-- IDENTIFIER_MAPPING_HISTORY — ERD v1.1 §5.6 ; DICT-001 §4.6 ; GATE-A §3
CREATE TABLE core_identifier_mapping.identifier_mapping_history (
    id uuid NOT NULL,
    mapping_id uuid NOT NULL,
    action_type text NOT NULL,
    previous_state jsonb,
    new_state jsonb,
    actor_reference text NOT NULL,
    changed_at timestamptz NOT NULL,
    CONSTRAINT pk_identifier_mapping_history PRIMARY KEY (id),
    CONSTRAINT fk_identifier_mapping_history_mapping FOREIGN KEY (mapping_id) REFERENCES core_identifier_mapping.identifier_mapping (id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- IDENTIFIER_MAPPING_VALIDATION — ERD v1.1 §5.6 ; DICT-001 §4.6 ; GATE-A §3
CREATE TABLE core_identifier_mapping.identifier_mapping_validation (
    id uuid NOT NULL,
    mapping_id uuid NOT NULL,
    validation_type text NOT NULL,
    validation_status text NOT NULL,
    validation_result jsonb,
    validated_by text,
    validated_at timestamptz,
    CONSTRAINT pk_identifier_mapping_validation PRIMARY KEY (id),
    CONSTRAINT fk_identifier_mapping_validation_mapping FOREIGN KEY (mapping_id) REFERENCES core_identifier_mapping.identifier_mapping (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_identifier_mapping_validation_completion CHECK ((validated_at IS NULL AND validated_by IS NULL) OR (validated_at IS NOT NULL AND validated_by IS NOT NULL))
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_identifier_mapping.technical_outbox_event (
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
CREATE TABLE core_identifier_mapping.technical_schema_migration (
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
CREATE INDEX idx_identifier_mapping_source_lookup ON core_identifier_mapping.identifier_mapping USING btree (source_namespace_id, source_identifier, mapping_status);
CREATE INDEX idx_identifier_mapping_target_lookup ON core_identifier_mapping.identifier_mapping USING btree (target_namespace_id, target_identifier, mapping_status);
CREATE INDEX idx_identifier_mapping_status_updated ON core_identifier_mapping.identifier_mapping USING btree (mapping_status, updated_at);
CREATE INDEX idx_identifier_mapping_history_mapping_changed ON core_identifier_mapping.identifier_mapping_history USING btree (mapping_id, changed_at);
CREATE INDEX idx_identifier_mapping_history_actor ON core_identifier_mapping.identifier_mapping_history USING btree (actor_reference, changed_at);
CREATE INDEX idx_identifier_mapping_validation_mapping ON core_identifier_mapping.identifier_mapping_validation USING btree (mapping_id, validated_at);
CREATE INDEX idx_identifier_mapping_validation_status ON core_identifier_mapping.identifier_mapping_validation USING btree (validation_status, validated_at);
CREATE INDEX idx_technical_outbox_event_ready ON core_identifier_mapping.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_identifier_mapping.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_identifier_mapping.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_identifier_mapping.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_identifier_mapping.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_identifier_mapping.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_identifier_mapping.fn_identifier_mapping_history_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_identifier_mapping_history_append_only BEFORE UPDATE OR DELETE ON core_identifier_mapping.identifier_mapping_history FOR EACH ROW EXECUTE FUNCTION core_identifier_mapping.fn_identifier_mapping_history_append_only();
CREATE FUNCTION core_identifier_mapping.fn_identifier_mapping_validation_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_identifier_mapping_validation_append_only BEFORE UPDATE OR DELETE ON core_identifier_mapping.identifier_mapping_validation FOR EACH ROW EXECUTE FUNCTION core_identifier_mapping.fn_identifier_mapping_validation_append_only();
CREATE FUNCTION core_identifier_mapping.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_identifier_mapping.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_identifier_mapping.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_identifier_mapping FROM PUBLIC;
GRANT USAGE ON SCHEMA core_identifier_mapping TO core_mdm_02_runtime, core_mdm_02_readonly;
REVOKE ALL ON TABLE core_identifier_mapping.identifier_namespace FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_identifier_mapping.identifier_namespace TO core_mdm_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_mdm_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_identifier_mapping.identifier_mapping FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_identifier_mapping.identifier_mapping TO core_mdm_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_mdm_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_identifier_mapping.identifier_mapping_history FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_identifier_mapping.identifier_mapping_history TO core_mdm_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_mdm_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_identifier_mapping.identifier_mapping_validation FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_identifier_mapping.identifier_mapping_validation TO core_mdm_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_mdm_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_identifier_mapping.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_identifier_mapping.technical_outbox_event TO core_mdm_02_runtime;
-- Lecture Confidentiel non accordée par défaut à core_mdm_02_readonly ; habilitation spécifique requise.
REVOKE ALL ON TABLE core_identifier_mapping.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_identifier_mapping.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_identifier_mapping.technical_schema_migration TO core_mdm_02_readonly;
REVOKE ALL ON FUNCTION core_identifier_mapping.fn_identifier_mapping_history_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_identifier_mapping.fn_identifier_mapping_history_append_only() TO core_mdm_02_runtime, core_mdm_02_migrator;
REVOKE ALL ON FUNCTION core_identifier_mapping.fn_identifier_mapping_validation_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_identifier_mapping.fn_identifier_mapping_validation_append_only() TO core_mdm_02_runtime, core_mdm_02_migrator;
REVOKE ALL ON FUNCTION core_identifier_mapping.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_identifier_mapping.fn_technical_schema_migration_append_only() TO core_mdm_02_runtime, core_mdm_02_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_mdm_02_migrator IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_identifier_mapping, pg_catalog;
ALTER ROLE core_mdm_02_runtime IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_identifier_mapping, pg_catalog;
ALTER ROLE core_mdm_02_readonly IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_identifier_mapping, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
