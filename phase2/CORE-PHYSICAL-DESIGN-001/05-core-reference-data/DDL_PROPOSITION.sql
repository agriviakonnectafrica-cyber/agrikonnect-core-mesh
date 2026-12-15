-- ============================================================================
-- CORE-PHYSICAL-DESIGN-001 — CORE-MDM-01 — core_reference_data
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ — MIGRATION NON EXÉCUTÉE — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_01 ; schéma : core_reference_data
-- Ne pas exécuter avant GATE-C puis GATE-D. Implémentation soumise à GATE-F.
-- UUIDv7 générés côté application ; aucune valeur de secret dans ce fichier.
-- ============================================================================

-- 1. Bootstrap des rôles par le DBA (hors migration applicative).
CREATE ROLE core_mdm_01_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_01_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_01_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE core_mdm_01_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_mdm_01_owner TO core_mdm_01_migrator;
-- Les credentials des rôles LOGIN sont injectés depuis HashiCorp Vault, jamais dans ce SQL.

SET ROLE core_mdm_01_owner;
CREATE SCHEMA core_reference_data AUTHORIZATION core_mdm_01_owner;
SET search_path TO core_reference_data, pg_catalog;

-- 2. Tables logiques et techniques (30 entités logiques au global + propositions techniques).

-- REFERENCE_DOMAIN — ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3
CREATE TABLE core_reference_data.reference_domain (
    id uuid NOT NULL,
    domain_code text NOT NULL,
    domain_name text NOT NULL,
    description text,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_domain PRIMARY KEY (id),
    CONSTRAINT uq_reference_domain_domain_code UNIQUE (domain_code)
);

-- REFERENCE_VERSION — ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3
CREATE TABLE core_reference_data.reference_version (
    id uuid NOT NULL,
    domain_id uuid NOT NULL,
    version_number integer NOT NULL,
    version_status text NOT NULL,
    effective_from date,
    effective_until date,
    published_at timestamptz,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_version PRIMARY KEY (id),
    CONSTRAINT uq_reference_version_domain_number UNIQUE (domain_id, version_number),
    CONSTRAINT uq_reference_version_id_domain UNIQUE (id, domain_id),
    CONSTRAINT fk_reference_version_domain FOREIGN KEY (domain_id) REFERENCES core_reference_data.reference_domain (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_reference_version_number_positive CHECK (version_number > 0),
    CONSTRAINT ck_reference_version_status CHECK (version_status IN ('DRAFT','VALIDATED','PUBLISHED','DEPRECATED','RETIRED')),
    CONSTRAINT ck_reference_version_effective_period CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from),
    CONSTRAINT ck_reference_version_publication_instant CHECK ((version_status = 'PUBLISHED' AND published_at IS NOT NULL) OR (version_status <> 'PUBLISHED'))
);

-- REFERENCE_ITEM — ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3
CREATE TABLE core_reference_data.reference_item (
    id uuid NOT NULL,
    domain_id uuid NOT NULL,
    reference_version_id uuid NOT NULL,
    parent_item_id uuid,
    item_code text NOT NULL,
    item_label text NOT NULL,
    description text,
    attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_item PRIMARY KEY (id),
    CONSTRAINT uq_reference_item_version_code UNIQUE (reference_version_id, item_code),
    CONSTRAINT uq_reference_item_id_version UNIQUE (id, reference_version_id),
    CONSTRAINT fk_reference_item_version_domain FOREIGN KEY (reference_version_id, domain_id) REFERENCES core_reference_data.reference_version (id, domain_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_reference_item_parent_same_version FOREIGN KEY (parent_item_id, reference_version_id) REFERENCES core_reference_data.reference_item (id, reference_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_reference_item_domain FOREIGN KEY (domain_id) REFERENCES core_reference_data.reference_domain (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_reference_item_not_own_parent CHECK (parent_item_id IS NULL OR parent_item_id <> id),
    CONSTRAINT ck_reference_item_attributes_is_object CHECK (jsonb_typeof(attributes) = 'object')
);

-- REFERENCE_CHANGE_HISTORY — ERD v1.1 §5.5 ; DICT-001 §4.5 ; GATE-A §3
CREATE TABLE core_reference_data.reference_change_history (
    id uuid NOT NULL,
    domain_id uuid NOT NULL,
    reference_item_id uuid,
    reference_version_id uuid,
    change_type text NOT NULL,
    previous_value jsonb,
    new_value jsonb,
    changed_by text NOT NULL,
    changed_at timestamptz NOT NULL,
    CONSTRAINT pk_reference_change_history PRIMARY KEY (id),
    CONSTRAINT fk_reference_change_history_domain FOREIGN KEY (domain_id) REFERENCES core_reference_data.reference_domain (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_reference_change_history_version_domain FOREIGN KEY (reference_version_id, domain_id) REFERENCES core_reference_data.reference_version (id, domain_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_reference_change_history_item_version FOREIGN KEY (reference_item_id, reference_version_id) REFERENCES core_reference_data.reference_item (id, reference_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_reference_change_history_item_requires_version CHECK (reference_item_id IS NULL OR reference_version_id IS NOT NULL)
);

-- TECHNICAL_OUTBOX_EVENT — Proposition technique D09/D08 — hors 30 entités logiques
CREATE TABLE core_reference_data.technical_outbox_event (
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
CREATE TABLE core_reference_data.technical_schema_migration (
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
CREATE INDEX idx_reference_version_status_effective ON core_reference_data.reference_version USING btree (version_status, effective_from, effective_until);
CREATE INDEX idx_reference_item_parent ON core_reference_data.reference_item USING btree (parent_item_id, reference_version_id);
CREATE INDEX idx_reference_item_attributes_jsonb ON core_reference_data.reference_item USING gin (attributes);
CREATE INDEX idx_reference_item_reference_version_id_domain_id ON core_reference_data.reference_item USING btree (reference_version_id, domain_id);
CREATE INDEX idx_reference_item_domain_id ON core_reference_data.reference_item USING btree (domain_id);
CREATE INDEX idx_reference_change_history_domain_changed ON core_reference_data.reference_change_history USING btree (domain_id, changed_at);
CREATE INDEX idx_reference_change_history_item_changed ON core_reference_data.reference_change_history USING btree (reference_item_id, changed_at);
CREATE INDEX idx_reference_change_history_version_changed ON core_reference_data.reference_change_history USING btree (reference_version_id, changed_at);
CREATE INDEX idx_reference_change_history_reference_version_id_domain_id ON core_reference_data.reference_change_history USING btree (reference_version_id, domain_id);
CREATE INDEX idx_reference_change_history_reference_item_id_referenc_0299a44 ON core_reference_data.reference_change_history USING btree (reference_item_id, reference_version_id);
CREATE INDEX idx_technical_outbox_event_ready ON core_reference_data.technical_outbox_event USING btree (publication_status, available_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX idx_technical_outbox_event_aggregate ON core_reference_data.technical_outbox_event USING btree (aggregate_type, aggregate_id, occurred_at);
CREATE INDEX idx_technical_outbox_event_correlation ON core_reference_data.technical_outbox_event USING btree (correlation_id);
CREATE INDEX idx_technical_outbox_event_payload_jsonb ON core_reference_data.technical_outbox_event USING gin (payload);
CREATE UNIQUE INDEX uq_technical_schema_migration_version_success ON core_reference_data.technical_schema_migration (version) WHERE success;
CREATE INDEX idx_technical_schema_migration_applied ON core_reference_data.technical_schema_migration USING btree (applied_at);

-- 4. Protections append-only et immutabilité après publication (PROPOSED).
CREATE FUNCTION core_reference_data.fn_reference_version_published_guard()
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
        IF (to_jsonb(OLD) - ARRAY['version_status']::text[]) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['version_status']::text[]) THEN
            RAISE EXCEPTION 'Contenu publié immuable sur %.% ; seules les colonnes de cycle autorisées peuvent changer', TG_TABLE_SCHEMA, TG_TABLE_NAME
                USING ERRCODE = '55000';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_version_published_guard BEFORE UPDATE OR DELETE ON core_reference_data.reference_version FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_version_published_guard();
CREATE FUNCTION core_reference_data.fn_reference_item_published_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
DECLARE
    old_status text;
    new_status text;
BEGIN
    IF TG_OP IN ('UPDATE','DELETE') THEN
        SELECT version_status INTO old_status FROM core_reference_data.reference_version WHERE id = OLD.reference_version_id;
    END IF;
    IF TG_OP IN ('INSERT','UPDATE') THEN
        SELECT version_status INTO new_status FROM core_reference_data.reference_version WHERE id = NEW.reference_version_id;
    END IF;
    IF old_status IN ('PUBLISHED','DEPRECATED','RETIRED') OR new_status IN ('PUBLISHED','DEPRECATED','RETIRED') THEN
        RAISE EXCEPTION 'Items immuables dès que leur version est publiée'
            USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER trg_reference_item_published_guard BEFORE INSERT OR UPDATE OR DELETE ON core_reference_data.reference_item FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_item_published_guard();
CREATE FUNCTION core_reference_data.fn_reference_change_history_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_reference_change_history_append_only BEFORE UPDATE OR DELETE ON core_reference_data.reference_change_history FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_reference_change_history_append_only();
CREATE FUNCTION core_reference_data.fn_technical_schema_migration_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
    RAISE EXCEPTION 'Mutation interdite sur la table append-only %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$function$;
CREATE TRIGGER trg_technical_schema_migration_append_only BEFORE UPDATE OR DELETE ON core_reference_data.technical_schema_migration FOR EACH ROW EXECUTE FUNCTION core_reference_data.fn_technical_schema_migration_append_only();

-- 5. Privilèges : aucun accès croisé, aucun DELETE runtime, aucune RLS.
REVOKE ALL ON SCHEMA core_reference_data FROM PUBLIC;
GRANT USAGE ON SCHEMA core_reference_data TO core_mdm_01_runtime, core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.reference_domain FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.reference_domain TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.reference_domain TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.reference_version FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.reference_version TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.reference_version TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.reference_item FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.reference_item TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.reference_item TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.reference_change_history FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE core_reference_data.reference_change_history TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.reference_change_history TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.technical_outbox_event FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE core_reference_data.technical_outbox_event TO core_mdm_01_runtime;
GRANT SELECT ON TABLE core_reference_data.technical_outbox_event TO core_mdm_01_readonly;
REVOKE ALL ON TABLE core_reference_data.technical_schema_migration FROM PUBLIC;
-- Aucun privilège runtime sur core_reference_data.technical_schema_migration ; réservé au propriétaire/migrator.
GRANT SELECT ON TABLE core_reference_data.technical_schema_migration TO core_mdm_01_readonly;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_version_published_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_version_published_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_item_published_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_item_published_guard() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION core_reference_data.fn_reference_change_history_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_reference_change_history_append_only() TO core_mdm_01_runtime, core_mdm_01_migrator;
REVOKE ALL ON FUNCTION core_reference_data.fn_technical_schema_migration_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core_reference_data.fn_technical_schema_migration_append_only() TO core_mdm_01_runtime, core_mdm_01_migrator;
RESET ROLE;

-- 6. search_path minimal par compte ; aucune référence à public ou à un autre schéma.
ALTER ROLE core_mdm_01_migrator IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_reference_data, pg_catalog;
ALTER ROLE core_mdm_01_runtime IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_reference_data, pg_catalog;
ALTER ROLE core_mdm_01_readonly IN DATABASE AGRIKONNECT_DB_01 SET search_path = core_reference_data, pg_catalog;

-- FIN DE PROPOSITION — AUCUNE EXÉCUTION AUTORISÉE À CE STADE.
