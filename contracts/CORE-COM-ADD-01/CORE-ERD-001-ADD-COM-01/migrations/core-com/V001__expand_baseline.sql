-- ============================================================================
-- CORE-ERD-001-ADD-COM-01 — CORE-INT-01 — schéma core_communication
-- Migration Flyway V001 : baseline des 14 tables historiques de communication.
-- STATUT : PROPOSED / PROPOSITION NON APPROUVÉE
-- DDL NON EXÉCUTÉ EN ENVIRONNEMENT PARTAGÉ — AUCUN CODE DE PRODUCTION
-- Cible documentaire : AGRIKONNECT_DB_02 ; schéma : core_communication
-- (aux côtés de core_external_integration, sans aucune clé étrangère entre
-- les deux schémas ni vers une table V1).
-- Ne pas exécuter avant la revue architecte de l'addendum, puis l'ouverture
-- du Lot 8 (CORE-INT-01). Expand pur : aucun DROP, aucun ALTER destructif.
-- Source de portage : atelier « message-appel-ofline, push »,
-- prisma/migrations/20261208000000_comm_baseline (Prisma, schéma public).
-- Transformations appliquées au portage (voir l'addendum, § 4) :
--   * identifiants en uuid générés côté application (UUIDv7, sans DEFAULT) ;
--   * timestamptz UTC au lieu de TIMESTAMP(3) sans fuseau ;
--   * énumérations Prisma remplacées par text + CHECK nommé ck_ (D02) ;
--   * colonnes camelCase de idempotency_keys renommées en snake_case ;
--   * références d'identité (utilisateur, organisation) = valeurs logiques,
--     JAMAIS de clé étrangère hors du schéma ;
--   * invariant « audio seul » porté par la base (call_sessions.media).
-- Aucun secret dans ce fichier : les credentials des rôles LOGIN viennent de
-- HashiCorp Vault (KV v2), provisionnés par le DBA hors migration.
-- ============================================================================

-- 1. Propriété du schéma (créé par Flyway pour porter son journal propre).
ALTER SCHEMA core_communication OWNER TO core_int_01_owner;
SET ROLE core_int_01_owner;
GRANT USAGE, CREATE ON SCHEMA core_communication TO core_int_01_migrator;
SET search_path TO core_communication, pg_catalog;

-- 2. Messagerie -------------------------------------------------------------

-- CONVERSATIONS — fil direct, groupe ou sujet métier inter-blocs V1..V10.
-- subject_type : DIRECT, GROUP ou « V<n>.<SUJET> » (ex. V2.ORDER) ; le métier
-- décide, la communication transporte.
CREATE TABLE core_communication.conversations (
    id uuid NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    participant_org_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
    status text NOT NULL DEFAULT 'OPEN',
    initiator_user_id uuid,
    target_user_id uuid,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_conversations PRIMARY KEY (id),
    CONSTRAINT ck_conversations_subject_type CHECK (subject_type ~ '^(DIRECT|GROUP|V(10|[1-9])\.[A-Z][A-Z0-9_]{1,39})$'),
    CONSTRAINT ck_conversations_subject_id_length CHECK (char_length(subject_id) BETWEEN 1 AND 128),
    CONSTRAINT ck_conversations_participants_max CHECK (cardinality(participant_org_ids) <= 30),
    CONSTRAINT ck_conversations_status CHECK (status IN ('OPEN','ARCHIVED','BLOCKED')),
    CONSTRAINT ck_conversations_version_positive CHECK (version > 0),
    CONSTRAINT ck_conversations_chronology CHECK (updated_at >= created_at)
);

-- MESSAGES — l'identifiant serveur est un UUIDv7 ; le localTempId du client
-- hors ligne est conservé à part et rend le renvoi idempotent (rejeu).
CREATE TABLE core_communication.messages (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    sender_user_id uuid NOT NULL,
    sender_org_id text,
    body text NOT NULL,
    attachments text[] NOT NULL DEFAULT ARRAY[]::text[],
    read_by uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
    local_temp_id text,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_messages PRIMARY KEY (id),
    CONSTRAINT fk_messages_conversation FOREIGN KEY (conversation_id) REFERENCES core_communication.conversations (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT ck_messages_body_length CHECK (char_length(body) BETWEEN 1 AND 3000),
    CONSTRAINT ck_messages_attachments_max CHECK (cardinality(attachments) <= 5),
    CONSTRAINT ck_messages_local_temp_id CHECK (local_temp_id IS NULL OR local_temp_id ~ '^[A-Za-z0-9_-]{20,40}$')
);

-- USER_BLOCKS — blocage entre personnes (coupe aussi les sonneries en cours).
CREATE TABLE core_communication.user_blocks (
    id uuid NOT NULL,
    blocker_id uuid NOT NULL,
    blocked_id uuid NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_user_blocks PRIMARY KEY (id),
    CONSTRAINT uq_user_blocks_pair UNIQUE (blocker_id, blocked_id),
    CONSTRAINT ck_user_blocks_not_self CHECK (blocker_id <> blocked_id)
);

-- 3. Appels audio -----------------------------------------------------------

-- CALL_SESSIONS — appel AUDIO uniquement : la colonne media n'admet que AUDIO,
-- la base refuse donc toute session vidéo même si le code régressait.
CREATE TABLE core_communication.call_sessions (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    kind text NOT NULL,
    media text NOT NULL DEFAULT 'AUDIO',
    status text NOT NULL DEFAULT 'RINGING',
    room_name text NOT NULL,
    created_by uuid NOT NULL,
    caller_organization_id text,
    ring_expires_at timestamptz NOT NULL,
    started_at timestamptz,
    ended_at timestamptz,
    end_reason text,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_call_sessions PRIMARY KEY (id),
    CONSTRAINT uq_call_sessions_room_name UNIQUE (room_name),
    CONSTRAINT fk_call_sessions_conversation FOREIGN KEY (conversation_id) REFERENCES core_communication.conversations (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT ck_call_sessions_kind CHECK (kind IN ('DIRECT','GROUP')),
    CONSTRAINT ck_call_sessions_media_audio_only CHECK (media = 'AUDIO'),
    CONSTRAINT ck_call_sessions_status CHECK (status IN ('RINGING','ACTIVE','ENDED','CANCELLED','DECLINED','MISSED')),
    CONSTRAINT ck_call_sessions_version_positive CHECK (version > 0),
    CONSTRAINT ck_call_sessions_end_after_start CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at),
    CONSTRAINT ck_call_sessions_end_reason_length CHECK (end_reason IS NULL OR char_length(end_reason) <= 80)
);

-- CALL_PARTICIPANTS — une ligne par invité ; hôte unique par appel.
CREATE TABLE core_communication.call_participants (
    id uuid NOT NULL,
    call_id uuid NOT NULL,
    user_id uuid NOT NULL,
    organization_id text,
    is_host boolean NOT NULL DEFAULT false,
    status text NOT NULL,
    invited_at timestamptz NOT NULL,
    responded_at timestamptz,
    joined_at timestamptz,
    left_at timestamptz,
    CONSTRAINT pk_call_participants PRIMARY KEY (id),
    CONSTRAINT uq_call_participants_call_user UNIQUE (call_id, user_id),
    CONSTRAINT fk_call_participants_call FOREIGN KEY (call_id) REFERENCES core_communication.call_sessions (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT ck_call_participants_status CHECK (status IN ('INVITED','ACCEPTED','DECLINED','JOINED','LEFT','MISSED','CANCELLED'))
);

-- CALL_EVENTS — journal des transitions (serveur, client, webhooks LiveKit).
-- (source, external_id) unique : un webhook LiveKit rejoué n'est appliqué
-- qu'une fois.
CREATE TABLE core_communication.call_events (
    id uuid NOT NULL,
    call_id uuid,
    source text NOT NULL,
    type text NOT NULL,
    external_id text,
    actor_id uuid,
    from_status text,
    to_status text,
    details jsonb,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_call_events PRIMARY KEY (id),
    CONSTRAINT uq_call_events_source_external UNIQUE (source, external_id),
    CONSTRAINT fk_call_events_call FOREIGN KEY (call_id) REFERENCES core_communication.call_sessions (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT ck_call_events_source CHECK (source ~ '^[a-z][a-z0-9_]{1,31}$'),
    CONSTRAINT ck_call_events_details_no_secret CHECK (details IS NULL OR NOT (details ?| ARRAY['token','jwt','secret','api_key','apiSecret']))
);

-- 4. Push et notifications --------------------------------------------------

-- PUSH_DEVICES — jeton FCM/APNs : donnée CONFIDENTIELLE. L'unicité porte sur
-- l'empreinte SHA-256 (index court, comparaison sans relire le jeton).
-- Chiffrement applicatif du jeton via Vault Transit : réserve RES-COM-05.
CREATE TABLE core_communication.push_devices (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    provider text NOT NULL,
    token text NOT NULL,
    token_sha256 text NOT NULL,
    installation_id text NOT NULL,
    app_version text,
    locale text,
    last_seen_at timestamptz NOT NULL,
    revoked_at timestamptz,
    revoked_reason text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_push_devices PRIMARY KEY (id),
    CONSTRAINT uq_push_devices_provider_token UNIQUE (provider, token_sha256),
    CONSTRAINT ck_push_devices_provider CHECK (provider IN ('FCM','APNS','APNS_VOIP')),
    CONSTRAINT ck_push_devices_token_length CHECK (char_length(token) BETWEEN 32 AND 4096),
    CONSTRAINT ck_push_devices_token_sha256 CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_push_devices_installation_id CHECK (installation_id ~ '^[A-Za-z0-9._:-]{8,128}$'),
    CONSTRAINT ck_push_devices_locale CHECK (locale IS NULL OR locale IN ('fr','en')),
    CONSTRAINT ck_push_devices_revocation CHECK ((revoked_at IS NULL AND revoked_reason IS NULL) OR revoked_at IS NOT NULL)
);

-- NOTIFICATIONS — boîte in-app ; dedupe_key rend une demande rejouée idempotente.
CREATE TABLE core_communication.notifications (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text,
    channel text NOT NULL DEFAULT 'IN_APP',
    payload jsonb,
    dedupe_key text,
    read_at timestamptz,
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_notifications PRIMARY KEY (id),
    CONSTRAINT uq_notifications_dedupe_key UNIQUE (dedupe_key),
    CONSTRAINT ck_notifications_channel CHECK (channel IN ('IN_APP','EMAIL','PUSH','SMS')),
    CONSTRAINT ck_notifications_title_length CHECK (char_length(title) BETWEEN 1 AND 160),
    CONSTRAINT ck_notifications_body_length CHECK (body IS NULL OR char_length(body) <= 1000),
    CONSTRAINT ck_notifications_payload_no_secret CHECK (payload IS NULL OR NOT (payload ?| ARRAY['token','password','secret']))
);

-- NOTIFICATION_PREFERENCES — granularité (type, canal) par personne.
CREATE TABLE core_communication.notification_preferences (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    channel text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    CONSTRAINT pk_notification_preferences PRIMARY KEY (id),
    CONSTRAINT uq_notification_preferences_user_type_channel UNIQUE (user_id, type, channel),
    CONSTRAINT ck_notification_preferences_channel CHECK (channel IN ('IN_APP','EMAIL','PUSH','SMS')),
    CONSTRAINT ck_notification_preferences_type_length CHECK (char_length(type) BETWEEN 2 AND 80)
);

-- 5. SMS ---------------------------------------------------------------------

-- SMS_MESSAGES — chaque envoi, son statut de remise Twilio et son historique.
-- Le numéro vient de l'annuaire, jamais de la charge utile d'un service.
CREATE TABLE core_communication.sms_messages (
    id uuid NOT NULL,
    organization_id text NOT NULL,
    user_id uuid,
    phone text NOT NULL,
    body text NOT NULL,
    sender_id text NOT NULL,
    purpose text NOT NULL DEFAULT 'ALERT',
    provider text NOT NULL DEFAULT 'twilio',
    provider_message_id text,
    status text NOT NULL DEFAULT 'QUEUED_LOCALLY',
    raw_status text,
    segments integer NOT NULL DEFAULT 1,
    encoding text,
    character_count integer,
    batch_id text,
    alert_id text,
    consent_snapshot jsonb,
    error_code text,
    error_message text,
    status_history jsonb,
    sent_at timestamptz,
    last_status_at timestamptz,
    mode text NOT NULL DEFAULT 'REAL',
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    deleted_at timestamptz,
    version integer NOT NULL DEFAULT 1,
    CONSTRAINT pk_sms_messages PRIMARY KEY (id),
    CONSTRAINT uq_sms_messages_provider_message_id UNIQUE (provider_message_id),
    CONSTRAINT ck_sms_messages_phone_e164 CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
    CONSTRAINT ck_sms_messages_body_length CHECK (char_length(body) BETWEEN 1 AND 480),
    CONSTRAINT ck_sms_messages_status CHECK (status IN ('QUEUED_LOCALLY','QUEUED','SENT','DELIVERED','UNDELIVERED','FAILED','UNKNOWN')),
    CONSTRAINT ck_sms_messages_mode CHECK (mode IN ('REAL','CONFIGURATION','SIMULATED')),
    CONSTRAINT ck_sms_messages_segments_positive CHECK (segments > 0),
    CONSTRAINT ck_sms_messages_version_positive CHECK (version > 0)
);

-- SMS_CONSENTS — opt-in explicite par (organisation, personne, usage).
CREATE TABLE core_communication.sms_consents (
    id uuid NOT NULL,
    organization_id text NOT NULL,
    user_id uuid NOT NULL,
    purpose text NOT NULL,
    status text NOT NULL DEFAULT 'GRANTED',
    method text NOT NULL DEFAULT 'IN_APP',
    granted_at timestamptz NOT NULL,
    withdrawn_at timestamptz,
    notice_version text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT pk_sms_consents PRIMARY KEY (id),
    CONSTRAINT uq_sms_consents_org_user_purpose UNIQUE (organization_id, user_id, purpose),
    CONSTRAINT ck_sms_consents_status CHECK (status IN ('GRANTED','WITHDRAWN')),
    CONSTRAINT ck_sms_consents_withdrawal CHECK ((status = 'WITHDRAWN' AND withdrawn_at IS NOT NULL) OR (status = 'GRANTED' AND withdrawn_at IS NULL))
);

-- SMS_BATCH_LOGS — bilan d'un envoi groupé (plafonds, motifs d'exclusion).
CREATE TABLE core_communication.sms_batch_logs (
    id uuid NOT NULL,
    organization_id text NOT NULL,
    batch_id text NOT NULL,
    candidates integer NOT NULL DEFAULT 0,
    sent integer NOT NULL DEFAULT 0,
    skipped integer NOT NULL DEFAULT 0,
    failed integer NOT NULL DEFAULT 0,
    skipped_by_reason jsonb,
    total_segments integer NOT NULL DEFAULT 0,
    started_at timestamptz NOT NULL,
    finished_at timestamptz,
    mode text NOT NULL DEFAULT 'REAL',
    created_at timestamptz NOT NULL,
    CONSTRAINT pk_sms_batch_logs PRIMARY KEY (id),
    CONSTRAINT uq_sms_batch_logs_batch_id UNIQUE (batch_id),
    CONSTRAINT ck_sms_batch_logs_counters CHECK (candidates >= 0 AND sent >= 0 AND skipped >= 0 AND failed >= 0 AND total_segments >= 0),
    CONSTRAINT ck_sms_batch_logs_mode CHECK (mode IN ('REAL','CONFIGURATION','SIMULATED'))
);

-- 6. Socle technique : idempotence HTTP et limitation de débit ----------------

-- IDEMPOTENCY_KEYS — rejeu d'une réponse pour une même (clé, portée).
CREATE TABLE core_communication.idempotency_keys (
    id uuid NOT NULL,
    key text NOT NULL,
    scope text NOT NULL,
    user_id text,
    request_hash text,
    response_status integer,
    response_body jsonb,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT pk_idempotency_keys PRIMARY KEY (id),
    CONSTRAINT uq_idempotency_keys_key_scope UNIQUE (key, scope),
    CONSTRAINT ck_idempotency_keys_key_length CHECK (char_length(key) BETWEEN 8 AND 255),
    CONSTRAINT ck_idempotency_keys_request_hash CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_idempotency_keys_expiry CHECK (expires_at > created_at)
);

-- RATE_LIMIT_HITS — repli PostgreSQL du limiteur (la cible charte § 7.5 est Redis).
CREATE TABLE core_communication.rate_limit_hits (
    key text NOT NULL,
    hits integer NOT NULL DEFAULT 0,
    reset_at timestamptz NOT NULL,
    CONSTRAINT pk_rate_limit_hits PRIMARY KEY (key),
    CONSTRAINT ck_rate_limit_hits_non_negative CHECK (hits >= 0)
);

-- 7. Index (lecture des fils, sonneries à expirer, files SMS) -----------------
CREATE INDEX idx_conversations_status_updated ON core_communication.conversations USING btree (status, updated_at);
CREATE INDEX idx_conversations_participants ON core_communication.conversations USING gin (participant_org_ids);
-- Un sujet métier V<n>.* n'ouvre qu'UNE conversation (ouverture idempotente, sans course).
CREATE UNIQUE INDEX uq_conversations_business_subject ON core_communication.conversations (subject_type, subject_id) WHERE subject_type ~ '^V(10|[1-9])\.';
CREATE INDEX idx_messages_conversation_created ON core_communication.messages USING btree (conversation_id, created_at);
-- Rejeu offline : un même (expéditeur, localTempId) ne crée qu'un message.
CREATE UNIQUE INDEX uq_messages_sender_local_temp_id ON core_communication.messages (sender_user_id, local_temp_id) WHERE local_temp_id IS NOT NULL;
CREATE INDEX idx_user_blocks_blocked ON core_communication.user_blocks USING btree (blocked_id);
CREATE INDEX idx_call_sessions_conversation_created ON core_communication.call_sessions USING btree (conversation_id, created_at);
CREATE INDEX idx_call_sessions_ringing ON core_communication.call_sessions USING btree (status, ring_expires_at);
CREATE INDEX idx_call_sessions_creator_status ON core_communication.call_sessions USING btree (created_by, status);
CREATE INDEX idx_call_participants_user_status ON core_communication.call_participants USING btree (user_id, status);
CREATE INDEX idx_call_events_call_created ON core_communication.call_events USING btree (call_id, created_at);
CREATE INDEX idx_push_devices_user_active ON core_communication.push_devices USING btree (user_id, revoked_at);
CREATE INDEX idx_push_devices_installation ON core_communication.push_devices USING btree (installation_id);
CREATE INDEX idx_notifications_user_unread ON core_communication.notifications USING btree (user_id, read_at, created_at);
CREATE INDEX idx_sms_messages_org_user_purpose ON core_communication.sms_messages USING btree (organization_id, user_id, purpose, created_at);
CREATE INDEX idx_sms_messages_org_batch ON core_communication.sms_messages USING btree (organization_id, batch_id);
CREATE INDEX idx_sms_messages_org_status ON core_communication.sms_messages USING btree (organization_id, status);
CREATE INDEX idx_sms_consents_org_status ON core_communication.sms_consents USING btree (organization_id, status);
CREATE INDEX idx_sms_batch_logs_org_started ON core_communication.sms_batch_logs USING btree (organization_id, started_at);
CREATE INDEX idx_idempotency_keys_expiry ON core_communication.idempotency_keys USING btree (expires_at);
CREATE INDEX idx_rate_limit_hits_reset ON core_communication.rate_limit_hits USING btree (reset_at);

-- 8. Privilèges : rien pour PUBLIC ; runtime en lecture-écriture ciblée ;
-- readonly en lecture seule. Aucun DELETE runtime sauf purge explicite.
REVOKE ALL ON SCHEMA core_communication FROM PUBLIC;
GRANT USAGE ON SCHEMA core_communication TO core_int_01_runtime, core_int_01_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA core_communication FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON core_communication.conversations, core_communication.messages, core_communication.call_sessions, core_communication.call_participants, core_communication.push_devices, core_communication.notifications, core_communication.notification_preferences, core_communication.sms_messages, core_communication.sms_consents, core_communication.sms_batch_logs, core_communication.rate_limit_hits TO core_int_01_runtime;
-- Déblocage et purge : DELETE limité aux tables où la suppression est métier.
GRANT SELECT, INSERT, DELETE ON core_communication.user_blocks TO core_int_01_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON core_communication.idempotency_keys TO core_int_01_runtime;
-- Journal d'appel : ajout seulement.
GRANT SELECT, INSERT ON core_communication.call_events TO core_int_01_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA core_communication TO core_int_01_readonly;

RESET ROLE;
