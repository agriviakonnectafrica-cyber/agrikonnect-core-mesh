-- CORE-INT-01 · Communication — annuaire de communication, outbox et audit PROPRES.
--
-- Migration ADDITIVE (Expand) : cinq tables `comm_*`, aucune modification ni
-- suppression d'une table existante, aucune clé étrangère vers V1.
--  - comm_directory_users / _organizations / _memberships : projection
--    minimale de l'IdentityContext (remplace toute lecture SQL de profiles,
--    organizations, memberships) ;
--  - comm_outbox_events : Outbox transactionnelle propre (remplace
--    l'écriture dans domain_events, l'Outbox de V1) — Lot 0 / CORE-EVT-02 ;
--  - comm_audit_events : audit technique append-only (remplace l'écriture
--    dans audit_logs, l'AuditLog de V1) — cible CORE-OBS-01.
-- NON appliquée automatiquement : `npm run test:db:prepare` la rejoue dans le
-- schéma isolé `comm_offline_test` ; toute autre application suit la
-- procédure de déploiement contrôlée (charte § 7.2).

-- CreateTable
CREATE TABLE "comm_directory_users" (
    "user_id" UUID NOT NULL,
    "first_name" TEXT NOT NULL DEFAULT '',
    "last_name" TEXT NOT NULL DEFAULT '',
    "phone" TEXT,
    "phone_verified_at" TIMESTAMP(3),
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT NOT NULL DEFAULT 'fr',
    "avatar_url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "source" TEXT NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_directory_users_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "comm_directory_organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "slug" TEXT,
    "country_code" TEXT,
    "public_profile" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_directory_organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comm_directory_memberships" (
    "user_id" UUID NOT NULL,
    "organization_id" TEXT NOT NULL,
    "roles" TEXT[],
    "permissions" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_directory_memberships_pkey" PRIMARY KEY ("user_id","organization_id")
);

-- CreateTable
CREATE TABLE "comm_outbox_events" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "type" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" TEXT NOT NULL,
    "organization_id" TEXT,
    "actor_id" UUID,
    "envelope" JSONB NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "relayed_at" TIMESTAMP(3),

    CONSTRAINT "comm_outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comm_audit_events" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "acting_for" UUID,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "resource_id" TEXT,
    "ip" TEXT,
    "device" TEXT,
    "old_value" JSONB,
    "new_value" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comm_directory_users_status_idx" ON "comm_directory_users"("status");

-- CreateIndex
CREATE INDEX "comm_directory_organizations_country_code_public_profile_idx" ON "comm_directory_organizations"("country_code", "public_profile");

-- CreateIndex
CREATE INDEX "comm_directory_memberships_organization_id_status_idx" ON "comm_directory_memberships"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "comm_outbox_events_sequence_key" ON "comm_outbox_events"("sequence");

-- CreateIndex
CREATE INDEX "comm_outbox_events_type_sequence_idx" ON "comm_outbox_events"("type", "sequence");

-- CreateIndex
CREATE INDEX "comm_outbox_events_aggregate_type_aggregate_id_idx" ON "comm_outbox_events"("aggregate_type", "aggregate_id");

-- CreateIndex
CREATE INDEX "comm_outbox_events_relayed_at_sequence_idx" ON "comm_outbox_events"("relayed_at", "sequence");

-- CreateIndex
CREATE INDEX "comm_audit_events_resource_resource_id_created_at_idx" ON "comm_audit_events"("resource", "resource_id", "created_at");

-- CreateIndex
CREATE INDEX "comm_audit_events_actor_id_created_at_idx" ON "comm_audit_events"("actor_id", "created_at");

-- AddForeignKey
ALTER TABLE "comm_directory_memberships" ADD CONSTRAINT "comm_directory_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "comm_directory_users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comm_directory_memberships" ADD CONSTRAINT "comm_directory_memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "comm_directory_organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tables techniques : RLS activée SANS politique.
ALTER TABLE "comm_directory_users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_directory_organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_directory_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_outbox_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comm_audit_events" ENABLE ROW LEVEL SECURITY;

-- Aucun privilège pour les rôles d'API publics de Supabase (accès par l'API seulement).
DO $commannuaire$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE "comm_directory_users", "comm_directory_organizations", "comm_directory_memberships", "comm_outbox_events", "comm_audit_events" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE "comm_directory_users", "comm_directory_organizations", "comm_directory_memberships", "comm_outbox_events", "comm_audit_events" FROM authenticated';
  END IF;
END
$commannuaire$;
