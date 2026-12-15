-- ============================================================================
-- CORE-ERD-001-ADD-COM-01 — CORE-INT-01 — schéma core_communication
-- Migration Flyway V003 : annuaire de communication, Outbox et audit PROPRES.
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE — Expand pur, aucun DROP.
-- Source de portage : prisma/migrations/20261210000000_comm_directory_outbox_audit.
--   * comm_directory_* : projection minimale de l'identité V1, alimentée par
--     POST /api/v1/integration/directory et l'IdentityContext. Remplace TOUTE
--     lecture SQL de profiles / organizations / memberships (zéro SQL croisé).
--   * comm_outbox_events : Outbox transactionnelle, enveloppe canonique
--     CORE-EVT (camelCase, UUIDv7, sans tenantId), relayée par CORE-EVT-02.
--     Garde-fou base : aucune clé de donnée personnelle dans le payload.
--   * comm_audit_events : audit technique append-only, scellé HMAC
--     (clé dans Vault), émis vers CORE-OBS-01.
-- ============================================================================

SET ROLE core_int_01_owner;
SET search_path TO core_communication, pg_catalog;

-- COMM_DIRECTORY_USERS — fiche minimale d'une personne (pas d'e-mail).
CREATE TABLE core_communication.comm_directory_users (
    user_id uuid NOT NULL,
    first_name text NOT NULL DEFAULT '',
    last_name text NOT NULL DEFAULT '',
    phone text,
    phone_verified_at timestamptz,
    email_verified boolean NOT NULL DEFAULT false,
    locale text NOT NULL DEFAULT 'fr',
    avatar_url text,
    status text NOT NULL DEFAULT 'ACTIVE',
    source text NOT NULL,
    synced_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_directory_users PRIMARY KEY (user_id),
    CONSTRAINT ck_comm_directory_users_phone_e164 CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{6,14}$'),
    CONSTRAINT ck_comm_directory_users_phone_verified CHECK (phone_verified_at IS NULL OR phone IS NOT NULL),
    CONSTRAINT ck_comm_directory_users_status CHECK (status IN ('ACTIVE','SUSPENDED','DELETED')),
    CONSTRAINT ck_comm_directory_users_source CHECK (source IN ('IDENTITY_CONTEXT','INTEGRATION_DIRECTORY','IDENTITY_EVENT','DEV_LOCAL')),
    CONSTRAINT ck_comm_directory_users_names_length CHECK (char_length(first_name) <= 100 AND char_length(last_name) <= 100),
    CONSTRAINT ck_comm_directory_users_locale CHECK (char_length(locale) BETWEEN 2 AND 10)
);

-- COMM_DIRECTORY_ORGANIZATIONS — organisation listable (public_profile).
CREATE TABLE core_communication.comm_directory_organizations (
    id text NOT NULL,
    name text NOT NULL,
    type text,
    slug text,
    country_code text,
    public_profile boolean NOT NULL DEFAULT false,
    active boolean NOT NULL DEFAULT true,
    source text NOT NULL,
    synced_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_directory_organizations PRIMARY KEY (id),
    CONSTRAINT ck_comm_directory_organizations_id_length CHECK (char_length(id) BETWEEN 1 AND 128),
    CONSTRAINT ck_comm_directory_organizations_name_length CHECK (char_length(name) BETWEEN 1 AND 200),
    CONSTRAINT ck_comm_directory_organizations_country CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
    CONSTRAINT ck_comm_directory_organizations_source CHECK (source IN ('IDENTITY_CONTEXT','INTEGRATION_DIRECTORY','IDENTITY_EVENT','DEV_LOCAL'))
);

-- COMM_DIRECTORY_MEMBERSHIPS — adhésions actives (rôles, permissions).
-- Les FK restent INTERNES au schéma core_communication.
CREATE TABLE core_communication.comm_directory_memberships (
    user_id uuid NOT NULL,
    organization_id text NOT NULL,
    roles text[] NOT NULL DEFAULT ARRAY[]::text[],
    permissions text[] NOT NULL DEFAULT ARRAY[]::text[],
    status text NOT NULL DEFAULT 'ACTIVE',
    joined_at timestamptz NOT NULL,
    synced_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_directory_memberships PRIMARY KEY (user_id, organization_id),
    CONSTRAINT fk_comm_directory_memberships_user FOREIGN KEY (user_id) REFERENCES core_communication.comm_directory_users (user_id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT fk_comm_directory_memberships_organization FOREIGN KEY (organization_id) REFERENCES core_communication.comm_directory_organizations (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT ck_comm_directory_memberships_status CHECK (status IN ('ACTIVE','SUSPENDED','REMOVED')),
    CONSTRAINT ck_comm_directory_memberships_roles_max CHECK (cardinality(roles) <= 30 AND cardinality(permissions) <= 30)
);

-- COMM_OUTBOX_EVENTS — Outbox transactionnelle de la communication.
-- Écrite DANS la transaction métier ; lue par CORE-EVT-02 par sequence
-- croissante WHERE relayed_at IS NULL, livraison au moins une fois
-- (Idempotency-Key = event_id). Payload sans donnée personnelle (garde-fou).
CREATE TABLE core_communication.comm_outbox_events (
    id uuid NOT NULL,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    event_type text NOT NULL,
    event_version integer NOT NULL,
    schema_version text NOT NULL,
    aggregate_type text NOT NULL,
    aggregate_id text NOT NULL,
    partition_key text NOT NULL,
    idempotency_key text NOT NULL,
    correlation_id uuid NOT NULL,
    causation_id uuid,
    data_classification text NOT NULL DEFAULT 'interne',
    envelope jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    relayed_at timestamptz,
    relay_attempts integer NOT NULL DEFAULT 0,
    CONSTRAINT pk_comm_outbox_events PRIMARY KEY (id),
    CONSTRAINT uq_comm_outbox_events_sequence UNIQUE (sequence),
    CONSTRAINT uq_comm_outbox_events_idempotency UNIQUE (idempotency_key),
    CONSTRAINT ck_comm_outbox_events_type CHECK (event_type ~ '^comm\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9][0-9]*$'),
    CONSTRAINT ck_comm_outbox_events_version_positive CHECK (event_version > 0),
    CONSTRAINT ck_comm_outbox_events_schema_version CHECK (schema_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
    CONSTRAINT ck_comm_outbox_events_classification CHECK (data_classification IN ('public','interne','confidentiel')),
    CONSTRAINT ck_comm_outbox_events_envelope_type CHECK (envelope->>'eventType' = event_type AND envelope->>'eventId' = id::text),
    CONSTRAINT ck_comm_outbox_events_no_tenant CHECK (NOT (envelope ?| ARRAY['tenantId','tenant_id','tenant'])),
    CONSTRAINT ck_comm_outbox_events_no_pii CHECK (NOT (coalesce(envelope->'payload','{}'::jsonb) ?| ARRAY['phone','email','firstName','lastName','displayName','body','text','caption','title','token','mediaKey','avatarUrl'])),
    CONSTRAINT ck_comm_outbox_events_relay CHECK (relay_attempts >= 0 AND (relayed_at IS NULL OR relayed_at >= created_at))
);

-- COMM_AUDIT_EVENTS — audit technique de la communication, append-only.
-- integrity_hmac = HMAC-SHA-256 de la ligne canonique (clé Vault, version
-- key_version) ; obs_relayed_at = émission confirmée vers CORE-OBS-01.
CREATE TABLE core_communication.comm_audit_events (
    id uuid NOT NULL,
    actor_id uuid,
    acting_for uuid,
    action text NOT NULL,
    resource text NOT NULL,
    resource_id text,
    ip text,
    device text,
    old_value jsonb,
    new_value jsonb,
    correlation_id uuid,
    integrity_hmac text,
    key_version integer,
    created_at timestamptz NOT NULL,
    obs_relayed_at timestamptz,
    CONSTRAINT pk_comm_audit_events PRIMARY KEY (id),
    CONSTRAINT ck_comm_audit_events_hmac CHECK (integrity_hmac IS NULL OR (integrity_hmac ~ '^[0-9a-f]{64}$' AND key_version IS NOT NULL AND key_version > 0)),
    CONSTRAINT ck_comm_audit_events_values_no_secret CHECK (NOT (coalesce(old_value,'{}'::jsonb) ?| ARRAY['token','password','secret']) AND NOT (coalesce(new_value,'{}'::jsonb) ?| ARRAY['token','password','secret']))
);

CREATE INDEX idx_comm_directory_users_status ON core_communication.comm_directory_users USING btree (status);
CREATE INDEX idx_comm_directory_organizations_country_public ON core_communication.comm_directory_organizations USING btree (country_code, public_profile);
CREATE INDEX idx_comm_directory_memberships_org_status ON core_communication.comm_directory_memberships USING btree (organization_id, status);
-- Lecture du relais : seulement les lignes non relayées, dans l'ordre.
CREATE INDEX idx_comm_outbox_events_pending ON core_communication.comm_outbox_events USING btree (sequence) WHERE relayed_at IS NULL;
CREATE INDEX idx_comm_outbox_events_type_sequence ON core_communication.comm_outbox_events USING btree (event_type, sequence);
CREATE INDEX idx_comm_outbox_events_aggregate ON core_communication.comm_outbox_events USING btree (aggregate_type, aggregate_id);
CREATE INDEX idx_comm_audit_events_resource ON core_communication.comm_audit_events USING btree (resource, resource_id, created_at);
CREATE INDEX idx_comm_audit_events_actor ON core_communication.comm_audit_events USING btree (actor_id, created_at);
CREATE INDEX idx_comm_audit_events_obs_pending ON core_communication.comm_audit_events USING btree (created_at) WHERE obs_relayed_at IS NULL;

-- Append-only de l'audit : seule la confirmation d'émission vers CORE-OBS-01
-- (obs_relayed_at, une seule fois) est admise ; le reste est figé, DELETE refusé.
CREATE FUNCTION core_communication.fn_comm_audit_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'comm_audit_events est append-only : DELETE refusé' USING ERRCODE = '42501';
    END IF;
    IF OLD.obs_relayed_at IS NOT NULL
       OR (to_jsonb(NEW) - 'obs_relayed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'obs_relayed_at') THEN
        RAISE EXCEPTION 'comm_audit_events est append-only : seule la confirmation obs_relayed_at est admise' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$fn$;
CREATE TRIGGER trg_comm_audit_events_append_only BEFORE UPDATE OR DELETE ON core_communication.comm_audit_events FOR EACH ROW EXECUTE FUNCTION core_communication.fn_comm_audit_events_append_only();

-- Privilèges.
REVOKE ALL ON core_communication.comm_directory_users, core_communication.comm_directory_organizations, core_communication.comm_directory_memberships, core_communication.comm_outbox_events, core_communication.comm_audit_events FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON core_communication.comm_directory_users, core_communication.comm_directory_organizations, core_communication.comm_directory_memberships TO core_int_01_runtime;
GRANT SELECT, INSERT, UPDATE ON core_communication.comm_outbox_events TO core_int_01_runtime;
GRANT SELECT, INSERT, UPDATE ON core_communication.comm_audit_events TO core_int_01_runtime;
REVOKE EXECUTE ON FUNCTION core_communication.fn_comm_audit_events_append_only() FROM PUBLIC;
GRANT SELECT ON core_communication.comm_directory_users, core_communication.comm_directory_organizations, core_communication.comm_directory_memberships, core_communication.comm_outbox_events, core_communication.comm_audit_events TO core_int_01_readonly;

RESET ROLE;
