-- CORE-INT-01 · Communication — statuts éphémères 24 h et profil de communication.
-- Migration ADDITIVE : trois tables `comm_*` propres à l'application de
-- communication, aucune modification d'une table V1, aucune clé étrangère vers
-- `profiles` / `organizations` (identité via IdentityContextPort).
-- Tables techniques : écrites uniquement par l'API (rôle propriétaire), RLS
-- activée SANS politique, aucun privilège pour anon/authenticated.
-- NON appliquée automatiquement : `npm run test:db:prepare` la reproduit dans le
-- schéma isolé `comm_offline_test` ; toute application ailleurs suit la
-- procédure de déploiement contrôlée (charte § 7.2).

-- CreateEnum
CREATE TYPE "CommStatusKind" AS ENUM ('TEXT', 'IMAGE', 'AUDIO');

-- CreateEnum
CREATE TYPE "CommStatusPrivacy" AS ENUM ('ALL_CONTACTS', 'SELECTED');

-- CreateEnum
CREATE TYPE "CommLastSeenVisibility" AS ENUM ('EVERYONE', 'CONTACTS', 'NOBODY');

-- CreateTable
CREATE TABLE "comm_profiles" (
    "user_id" UUID NOT NULL,
    "display_name" TEXT,
    "avatar_key" TEXT,
    "mood" TEXT,
    "last_seen_visibility" "CommLastSeenVisibility" NOT NULL DEFAULT 'CONTACTS',
    "read_receipts" BOOLEAN NOT NULL DEFAULT true,
    "status_privacy" "CommStatusPrivacy" NOT NULL DEFAULT 'ALL_CONTACTS',
    "status_audience_org_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "quiet_hours_enabled" BOOLEAN NOT NULL DEFAULT false,
    "quiet_hours_start" TEXT,
    "quiet_hours_end" TEXT,
    "timezone" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comm_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "comm_statuses" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" TEXT NOT NULL,
    "kind" "CommStatusKind" NOT NULL,
    "text" TEXT,
    "background_color" TEXT,
    "font" TEXT,
    "media_key" TEXT,
    "media_mime_type" TEXT,
    "duration_ms" INTEGER,
    "caption" TEXT,
    "privacy" "CommStatusPrivacy" NOT NULL DEFAULT 'ALL_CONTACTS',
    "audience_org_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "local_temp_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comm_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comm_status_views" (
    "status_id" UUID NOT NULL,
    "viewer_id" UUID NOT NULL,
    "viewer_org_id" TEXT NOT NULL,
    "viewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_status_views_pkey" PRIMARY KEY ("status_id","viewer_id")
);

-- CreateIndex
CREATE INDEX "comm_statuses_expires_at_idx" ON "comm_statuses"("expires_at");

-- CreateIndex
CREATE INDEX "comm_statuses_user_id_expires_at_idx" ON "comm_statuses"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "comm_statuses_organization_id_expires_at_idx" ON "comm_statuses"("organization_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "comm_statuses_user_id_local_temp_id_key" ON "comm_statuses"("user_id", "local_temp_id");

-- CreateIndex
CREATE INDEX "comm_status_views_viewer_id_idx" ON "comm_status_views"("viewer_id");

-- AddForeignKey
ALTER TABLE "comm_status_views" ADD CONSTRAINT "comm_status_views_status_id_fkey" FOREIGN KEY ("status_id") REFERENCES "comm_statuses"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CHECK : un statut expire exactement 24 h après sa création.
ALTER TABLE "comm_statuses"
  ADD CONSTRAINT "comm_statuses_expires_24h_check" CHECK ("expires_at" = "created_at" + INTERVAL '24 hours');

ALTER TABLE "comm_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_statuses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_status_views" ENABLE ROW LEVEL SECURITY;

DO $commstatus$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE "comm_profiles", "comm_statuses", "comm_status_views" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE "comm_profiles", "comm_statuses", "comm_status_views" FROM authenticated';
  END IF;
END
$commstatus$;
