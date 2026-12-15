-- CORE-INT-01 · Communication — BASELINE du schéma propre de communication.
--
-- Remplace, dans cet atelier, les 35 migrations héritées de V1 (copies
-- identiques de V1/agrikonnect-africa-final/backend/prisma/migrations, qui
-- reste leur dépôt propriétaire). Cette baseline crée UNIQUEMENT les tables de
-- communication, sans clé étrangère vers les tables V1 (profiles,
-- organizations) : les identifiants d'utilisateur et d'organisation sont des
-- références logiques fournies par l'IdentityContext.
--
-- Base NEUVE (CORE-MESH) : appliquée normalement.
-- Base EXISTANTE déjà dotée de ces tables (base partagée avec V1) : NE PAS
-- l'exécuter ; la marquer appliquée après vérification
--   npx prisma migrate resolve --applied 20261208000000_comm_baseline
-- (procédure de baselining Prisma ; aucune écriture de table). Les clés
-- étrangères historiques de ces tables vers `profiles` / `organizations`
-- restent en place dans une telle base : leur retrait est une étape
-- « contract » qui exige une autorisation explicite (charte § 7.2).

-- CreateEnum
CREATE TYPE "CallKind" AS ENUM ('DIRECT', 'GROUP');

-- CreateEnum
CREATE TYPE "CallParticipantStatus" AS ENUM ('INVITED', 'ACCEPTED', 'DECLINED', 'JOINED', 'LEFT', 'MISSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('RINGING', 'ACTIVE', 'ENDED', 'CANCELLED', 'DECLINED', 'MISSED');

-- CreateEnum
CREATE TYPE "ConversationStatus" AS ENUM ('OPEN', 'ARCHIVED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "DataMode" AS ENUM ('REAL', 'CONFIGURATION', 'SIMULATED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'EMAIL', 'PUSH', 'SMS');

-- CreateEnum
CREATE TYPE "PushProvider" AS ENUM ('FCM', 'APNS', 'APNS_VOIP');

-- CreateEnum
CREATE TYPE "SmsConsentStatus" AS ENUM ('GRANTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "SmsDeliveryStatus" AS ENUM ('QUEUED_LOCALLY', 'QUEUED', 'SENT', 'DELIVERED', 'UNDELIVERED', 'FAILED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "conversations" (
    "id" TEXT NOT NULL,
    "subject_type" TEXT,
    "subject_id" TEXT,
    "participant_org_ids" TEXT[],
    "status" "ConversationStatus" NOT NULL DEFAULT 'OPEN',
    "initiator_user_id" UUID,
    "target_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "sender_org_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "attachments" TEXT[],
    "read_by" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_blocks" (
    "id" UUID NOT NULL,
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_sessions" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "kind" "CallKind" NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'RINGING',
    "room_name" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "caller_organization_id" TEXT NOT NULL,
    "ring_expires_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_participants" (
    "id" TEXT NOT NULL,
    "call_id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" TEXT NOT NULL,
    "is_host" BOOLEAN NOT NULL DEFAULT false,
    "status" "CallParticipantStatus" NOT NULL,
    "invited_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responded_at" TIMESTAMP(3),
    "joined_at" TIMESTAMP(3),
    "left_at" TIMESTAMP(3),

    CONSTRAINT "call_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_events" (
    "id" TEXT NOT NULL,
    "call_id" TEXT,
    "source" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "external_id" TEXT,
    "actor_id" UUID,
    "from_status" TEXT,
    "to_status" TEXT,
    "details" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "call_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_devices" (
    "id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "PushProvider" NOT NULL,
    "token" TEXT NOT NULL,
    "installation_id" TEXT NOT NULL,
    "app_version" TEXT,
    "locale" TEXT,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "channel" "NotificationChannel" NOT NULL DEFAULT 'IN_APP',
    "payload" JSONB,
    "dedupe_key" TEXT,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_messages" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT,
    "phone" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'ALERT',
    "provider" TEXT NOT NULL DEFAULT 'twilio',
    "provider_message_id" TEXT,
    "status" "SmsDeliveryStatus" NOT NULL DEFAULT 'QUEUED_LOCALLY',
    "raw_status" TEXT,
    "segments" INTEGER NOT NULL DEFAULT 1,
    "encoding" TEXT,
    "character_count" INTEGER,
    "batch_id" TEXT,
    "alert_id" TEXT,
    "consent_snapshot" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "status_history" JSONB,
    "sent_at" TIMESTAMP(3),
    "last_status_at" TIMESTAMP(3),
    "mode" "DataMode" NOT NULL DEFAULT 'REAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "sms_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_consents" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "status" "SmsConsentStatus" NOT NULL DEFAULT 'GRANTED',
    "method" TEXT NOT NULL DEFAULT 'IN_APP',
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMP(3),
    "notice_version" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sms_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_batch_logs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "candidates" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "skipped_by_reason" JSONB,
    "total_segments" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "mode" "DataMode" NOT NULL DEFAULT 'REAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_batch_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "userId" TEXT,
    "requestHash" TEXT,
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_hits" (
    "key" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "reset_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limit_hits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "conversations_status_updated_at_idx" ON "conversations"("status", "updated_at");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "user_blocks_blocked_id_idx" ON "user_blocks"("blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_blocks_blocker_id_blocked_id_key" ON "user_blocks"("blocker_id", "blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "call_sessions_room_name_key" ON "call_sessions"("room_name");

-- CreateIndex
CREATE INDEX "call_sessions_conversation_id_created_at_idx" ON "call_sessions"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "call_sessions_status_ring_expires_at_idx" ON "call_sessions"("status", "ring_expires_at");

-- CreateIndex
CREATE INDEX "call_sessions_created_by_status_idx" ON "call_sessions"("created_by", "status");

-- CreateIndex
CREATE INDEX "call_participants_user_id_status_idx" ON "call_participants"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "call_participants_call_id_user_id_key" ON "call_participants"("call_id", "user_id");

-- CreateIndex
CREATE INDEX "call_events_call_id_created_at_idx" ON "call_events"("call_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "call_events_source_external_id_key" ON "call_events"("source", "external_id");

-- CreateIndex
CREATE INDEX "push_devices_user_id_revoked_at_idx" ON "push_devices"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "push_devices_installation_id_idx" ON "push_devices"("installation_id");

-- CreateIndex
CREATE UNIQUE INDEX "push_devices_provider_token_key" ON "push_devices"("provider", "token");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_user_id_type_channel_key" ON "notification_preferences"("user_id", "type", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "sms_messages_provider_message_id_key" ON "sms_messages"("provider_message_id");

-- CreateIndex
CREATE INDEX "sms_messages_organization_id_user_id_purpose_created_at_idx" ON "sms_messages"("organization_id", "user_id", "purpose", "created_at");

-- CreateIndex
CREATE INDEX "sms_messages_organization_id_batch_id_idx" ON "sms_messages"("organization_id", "batch_id");

-- CreateIndex
CREATE INDEX "sms_messages_organization_id_status_idx" ON "sms_messages"("organization_id", "status");

-- CreateIndex
CREATE INDEX "sms_consents_organization_id_status_idx" ON "sms_consents"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sms_consents_organization_id_user_id_purpose_key" ON "sms_consents"("organization_id", "user_id", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "sms_batch_logs_batch_id_key" ON "sms_batch_logs"("batch_id");

-- CreateIndex
CREATE INDEX "sms_batch_logs_organization_id_started_at_idx" ON "sms_batch_logs"("organization_id", "started_at");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_key_scope_key" ON "idempotency_keys"("key", "scope");

-- CreateIndex
CREATE INDEX "rate_limit_hits_reset_at_idx" ON "rate_limit_hits"("reset_at");

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "call_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "call_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tables techniques : RLS activée SANS politique (accès par le rôle propriétaire de l'API uniquement).
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "call_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "call_participants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "call_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "push_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sms_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sms_consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sms_batch_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_limit_hits" ENABLE ROW LEVEL SECURITY;

-- Aucun privilège pour les rôles d'API publics de Supabase (accès par l'API seulement).
DO $commbase$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE "conversations", "messages", "user_blocks", "call_sessions", "call_participants", "call_events", "push_devices", "notifications", "notification_preferences", "sms_messages", "sms_consents", "sms_batch_logs", "idempotency_keys", "rate_limit_hits" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE "conversations", "messages", "user_blocks", "call_sessions", "call_participants", "call_events", "push_devices", "notifications", "notification_preferences", "sms_messages", "sms_consents", "sms_batch_logs", "idempotency_keys", "rate_limit_hits" FROM authenticated';
  END IF;
END
$commbase$;
