-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-EVT-01 — core_event_registry
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_02 ; schéma : core_event_registry
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_evt_01_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_01_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_01_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_evt_01_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_evt_01_owner TO core_evt_01_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_evt_01_owner;
CREATE SCHEMA core_event_registry AUTHORIZATION core_evt_01_owner;
SET search_path TO core_event_registry, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- EVENT_DEFINITION — ERD v1.1 §5.1 ; DICT-001 §4.1 ; GATE-A §3
CREATE TABLE core_event_registry.event_definition (
    id uuid NOT NULL,
    event_code text NOT NULL,
    event_name text NOT NULL,
    description text,
    owning_service text NOT NULL,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_event_definition PRIMARY KEY (id),
    CONSTRAINT uq_event_definition_event_code UNIQUE (event_code),
    CONSTRAINT ck_event_definition_event_code_not_blank CHECK (btrim(event_code) <> ''),
    CONSTRAINT ck_event_definition_status CHECK (status IN ('DRAFT','VALIDATED','PUBLISHED','DEPRECATED','RETIRED'))
);

-- EVENT_SCHEMA_VERSION — ERD v1.1 §5.1 ; DICT-001 §4.1 ; GATE-A §3
CREATE TABLE core_event_registry.event_schema_version (
    id uuid NOT NULL,
    event_definition_id uuid NOT NULL,
    version text NOT NULL,
    schema_format text NOT NULL,
    schema_definition jsonb NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    version_status text NOT NULL DEFAULT 'DRAFT',
    published_at timestamptz,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_event_schema_version PRIMARY KEY (id),
    CONSTRAINT uq_event_schema_version_definition_version UNIQUE (event_definition_id, version),
    CONSTRAINT fk_event_schema_version_event_definition FOREIGN KEY (event_definition_id) REFERENCES core_event_registry.event_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_event_schema_version_version_not_blank CHECK (btrim(version) <> ''),
    CONSTRAINT ck_event_schema_version_status CHECK (version_status IN ('DRAFT','VALIDATED','PUBLISHED','DEPRECATED','RETIRED')),
    CONSTRAINT ck_event_schema_version_publication_instant CHECK ((version_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (version_status <> 'PUBLISHED'))
);

-- EVENT_PRODUCER_REGISTRATION — ERD v1.1 §5.1 ; DICT-001 §4.1 ; GATE-A §3
CREATE TABLE core_event_registry.event_producer_registration (
    id uuid NOT NULL,
    event_definition_id uuid NOT NULL,
    producer_service text NOT NULL,
    status text NOT NULL,
    registered_at timestamptz NOT NULL,
    revoked_at timestamptz,
    CONSTRAINT pk_event_producer_registration PRIMARY KEY (id),
    CONSTRAINT fk_event_producer_registration_event_definition FOREIGN KEY (event_definition_id) REFERENCES core_event_registry.event_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_event_producer_registration_revocation CHECK (revoked_at IS NULL OR revoked_at >= registered_at)
);

-- EVENT_CONSUMER_REGISTRATION — ERD v1.1 §5.1 ; DICT-001 §4.1 ; GATE-A §3
CREATE TABLE core_event_registry.event_consumer_registration (
    id uuid NOT NULL,
    event_definition_id uuid NOT NULL,
    consumer_service text NOT NULL,
    subscription_mode text NOT NULL,
    status text NOT NULL,
    registered_at timestamptz NOT NULL,
    revoked_at timestamptz,
    CONSTRAINT pk_event_consumer_registration PRIMARY KEY (id),
    CONSTRAINT fk_event_consumer_registration_event_definition FOREIGN KEY (event_definition_id) REFERENCES core_event_registry.event_definition (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_event_consumer_registration_revocation CHECK (revoked_at IS NULL OR revoked_at >= registered_at)
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_event_registry.technical_outbox_event (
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
CREATE TABLE core_event_registry.technical_schema_migration (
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
CREATE INDEX idx_event_definition_status ON core_event_registry.event_definition USING btree (status);
CREATE INDEX idx_event_definition_owning_service ON core_event_registry.event_definition USING btree (owning_service);
CREATE INDEX idx_event_schema_version_active ON core_event_registry.event_schema_version USING btree (event_definition_id, is_active);
CREATE INDEX idx_event_schema_version_definition_jsonb ON core_event_registry.event_schema_version USING gin (schema_definition);
CREATE UNIQUE INDEX uq_event_producer_registration_active ON core_event_registry.event_producer_registration (event_definition_id, producer_service) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX uq_event_consumer_registration_active ON core_event_registry.event_consumer_registration (event_definition_id, consumer_service, subscription_mode) WHERE revoked_at IS NULL;
CREATE INDEX idx_technical_outbox_event_ready ON core_event_registry.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_event_registry.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_event_registry.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_event_registry.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_event_registry.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_event_registry.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_event_registry.fn_event_schema_version_published_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.version_status IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
            RAISE EXCEPTION 'Suppression interdite après publication sur %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
                USING ERRCODE = '55000';
        END IF;
        RETURN OLD;
    END IF;
    IF OLD.version_status IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
        IF (to_jsonb(OLD) - ARRAY['is_active','version_status']::text[]) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['is_active','version_status']::text[]) THEN
            RAISE EXCEPTION 'Contenu publié immuable sur %.% ; seules les colonnes de cycle autorisées peuvent changer', TG_TABLE_SCHEMA, TG_TABLE_NAME
                USING ERRCODE = '55000';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_event_schema_version_published_guard BEFORE UPDATE OR DELETE ON core_event_registry.event_schema_version FOR EACH ROW EXECUTE FUNCTION core_event_registry.fn_event_schema_version_published_guard();
CREATE FUNCTION core_event_registry.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_event_registry.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_event_registry.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_event_registry FROM PUBLIC;
GRANT USAGE ON SCHEMA core_event_registry TO core_evt_01_runtime, core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.event_definition FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.event_definition TO core_evt_01_runtime;
GRANT SELECT ON TABLE core_event_registry.event_definition TO core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.event_schema_version FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.event_schema_version TO core_evt_01_runtime;
GRANT SELECT ON TABLE core_event_registry.event_schema_version TO core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.event_producer_registration FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.event_producer_registration TO core_evt_01_runtime;
GRANT SELECT ON TABLE core_event_registry.event_producer_registration TO core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.event_consumer_registration FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.event_consumer_registration TO core_evt_01_runtime;
GRANT SELECT ON TABLE core_event_registry.event_consumer_registration TO core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_event_registry.technical_outbox_event TO core_evt_01_runtime;
GRANT SELECT ON TABLE core_event_registry.technical_outbox_event TO core_evt_01_readonly;
REVOKE ALL ON TABLE core_event_registry.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_event_registry.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_event_registry.technical_schema_migration TO core_evt_01_readonly;
REVOKE ALL ON FUNCTION core_event_registry.fn_event_schema_version_published_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_event_registry.fn_event_schema_version_published_guard() TO core_evt_01_runtime, core_evt_01_migrator;
REVOKE ALL ON FUNCTION core_event_registry.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_event_registry.fn_technical_schema_migration_append_only() TO core_evt_01_runtime, core_evt_01_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_evt_01_migrator IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_registry, pg_catalog;
ALTER ROLE core_evt_01_runtime IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_registry, pg_catalog;
ALTER ROLE core_evt_01_readonly IN DATABASE AGRIKONNECT_DB_02 SET search_path = core_event_registry, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
