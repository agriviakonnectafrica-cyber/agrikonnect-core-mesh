-- ============================================================================
-- CORE-ERD-001-ADD-COM-01 — CORE-INT-01 — schéma core_communication
-- Migration Flyway V002 : statuts éphémères 24 h et profil de communication.
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE — Expand pur, aucun DROP.
-- Source de portage : prisma/migrations/20261209000000_comm_status_profile.
-- Invariants portés PAR LA BASE (le code ne peut pas les contourner) :
--   * expires_at = created_at + 24 h exactement (ck_comm_statuses_expires_24h) ;
--   * cohérence du contenu : TEXT sans média, IMAGE/AUDIO avec média,
--     note vocale de 1 ms à 60 s, aucun type MIME vidéo ;
--   * heures silencieuses au format HH:MM.
-- ============================================================================

SET ROLE core_int_01_owner;
SET search_path TO core_communication, pg_catalog;

-- COMM_PROFILES — profil de communication, DISTINCT de l'identité légale V1.
-- Une ligne par personne ; clé = identifiant V1 (référence logique, sans FK).
CREATE TABLE core_communication.comm_profiles (
    user_id uuid NOT NULL,
    display_name text,
    avatar_key text,
    mood text,
    last_seen_visibility text NOT NULL DEFAULT 'CONTACTS',
    read_receipts boolean NOT NULL DEFAULT true,
    status_privacy text NOT NULL DEFAULT 'ALL_CONTACTS',
    status_audience_org_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
    quiet_hours_enabled boolean NOT NULL DEFAULT false,
    quiet_hours_start text,
    quiet_hours_end text,
    timezone text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_profiles PRIMARY KEY (user_id),
    CONSTRAINT ck_comm_profiles_display_name_length CHECK (display_name IS NULL OR char_length(display_name) <= 60),
    CONSTRAINT ck_comm_profiles_mood_length CHECK (mood IS NULL OR char_length(mood) <= 80),
    CONSTRAINT ck_comm_profiles_last_seen CHECK (last_seen_visibility IN ('EVERYONE','CONTACTS','NOBODY')),
    CONSTRAINT ck_comm_profiles_status_privacy CHECK (status_privacy IN ('ALL_CONTACTS','SELECTED')),
    CONSTRAINT ck_comm_profiles_audience_max CHECK (cardinality(status_audience_org_ids) <= 256),
    CONSTRAINT ck_comm_profiles_quiet_start CHECK (quiet_hours_start IS NULL OR quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    CONSTRAINT ck_comm_profiles_quiet_end CHECK (quiet_hours_end IS NULL OR quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    CONSTRAINT ck_comm_profiles_quiet_complete CHECK (NOT quiet_hours_enabled OR (quiet_hours_start IS NOT NULL AND quiet_hours_end IS NOT NULL)),
    CONSTRAINT ck_comm_profiles_timezone_length CHECK (timezone IS NULL OR char_length(timezone) BETWEEN 3 AND 64)
);

-- COMM_STATUSES — statut éphémère texte, image ou note vocale (jamais vidéo).
CREATE TABLE core_communication.comm_statuses (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    organization_id text,
    kind text NOT NULL,
    text text,
    background_color text,
    font text,
    media_key text,
    media_mime_type text,
    duration_ms integer,
    caption text,
    privacy text NOT NULL DEFAULT 'ALL_CONTACTS',
    audience_org_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
    local_temp_id text,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_statuses PRIMARY KEY (id),
    CONSTRAINT ck_comm_statuses_kind CHECK (kind IN ('TEXT','IMAGE','AUDIO')),
    CONSTRAINT ck_comm_statuses_privacy CHECK (privacy IN ('ALL_CONTACTS','SELECTED')),
    CONSTRAINT ck_comm_statuses_expires_24h CHECK (expires_at = created_at + INTERVAL '24 hours'),
    CONSTRAINT ck_comm_statuses_text_content CHECK (kind <> 'TEXT' OR (text IS NOT NULL AND char_length(text) BETWEEN 1 AND 700 AND media_key IS NULL)),
    CONSTRAINT ck_comm_statuses_media_content CHECK (kind = 'TEXT' OR media_key IS NOT NULL),
    CONSTRAINT ck_comm_statuses_audio_duration CHECK (kind <> 'AUDIO' OR (duration_ms IS NOT NULL AND duration_ms BETWEEN 1 AND 60000)),
    CONSTRAINT ck_comm_statuses_no_video CHECK (media_mime_type IS NULL OR media_mime_type !~* '^video/'),
    CONSTRAINT ck_comm_statuses_caption_length CHECK (caption IS NULL OR char_length(caption) <= 300),
    CONSTRAINT ck_comm_statuses_background CHECK (background_color IS NULL OR background_color ~ '^#[0-9A-Fa-f]{6}$'),
    CONSTRAINT ck_comm_statuses_font CHECK (font IS NULL OR font IN ('SANS','SERIF','MONO','MANUSCRITE')),
    CONSTRAINT ck_comm_statuses_audience CHECK (privacy = 'SELECTED' OR cardinality(audience_org_ids) = 0),
    CONSTRAINT ck_comm_statuses_audience_max CHECK (cardinality(audience_org_ids) <= 256),
    CONSTRAINT ck_comm_statuses_local_temp_id CHECK (local_temp_id IS NULL OR local_temp_id ~ '^[A-Za-z0-9_-]{20,40}$')
);

-- COMM_STATUS_VIEWS — vues idempotentes : (statut, spectateur) unique.
CREATE TABLE core_communication.comm_status_views (
    status_id uuid NOT NULL,
    viewer_id uuid NOT NULL,
    viewer_org_id text,
    viewed_at timestamptz NOT NULL,
    CONSTRAINT pk_comm_status_views PRIMARY KEY (status_id, viewer_id),
    CONSTRAINT fk_comm_status_views_status FOREIGN KEY (status_id) REFERENCES core_communication.comm_statuses (id) ON UPDATE RESTRICT ON DELETE CASCADE
);

-- Index : purge des expirés, fil des contacts, rejeu offline.
CREATE INDEX idx_comm_statuses_expiry ON core_communication.comm_statuses USING btree (expires_at);
CREATE INDEX idx_comm_statuses_user_expiry ON core_communication.comm_statuses USING btree (user_id, expires_at);
CREATE INDEX idx_comm_statuses_org_expiry ON core_communication.comm_statuses USING btree (organization_id, expires_at);
CREATE UNIQUE INDEX uq_comm_statuses_user_local_temp_id ON core_communication.comm_statuses (user_id, local_temp_id) WHERE local_temp_id IS NOT NULL;
CREATE INDEX idx_comm_status_views_viewer ON core_communication.comm_status_views USING btree (viewer_id);

-- Privilèges. DELETE runtime sur comm_statuses : suppression par l'auteur et
-- purge planifiée des statuts expirés (job StatusModule).
REVOKE ALL ON core_communication.comm_profiles, core_communication.comm_statuses, core_communication.comm_status_views FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON core_communication.comm_profiles TO core_int_01_runtime;
GRANT SELECT, INSERT, DELETE ON core_communication.comm_statuses TO core_int_01_runtime;
GRANT SELECT, INSERT ON core_communication.comm_status_views TO core_int_01_runtime;
GRANT SELECT ON core_communication.comm_profiles, core_communication.comm_statuses, core_communication.comm_status_views TO core_int_01_readonly;

RESET ROLE;
