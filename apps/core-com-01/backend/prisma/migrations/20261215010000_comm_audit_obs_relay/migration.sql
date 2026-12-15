-- =============================================================================
-- COMP-05 (CORE-COM) — relais de l'audit local vers COMP-01 (CORE-OBS-01).
-- Migration ADDITIVE uniquement (aucun DROP, aucune modification destructive).
--
-- 1. `comm_audit_events` reçoit l'origine de l'appel (Bloc, version) déclarée
--    par le client et validée par la topologie CORE-MESH. Colonnes facultatives :
--    les actes antérieurs restent valides (origine = défaut de l'instance).
-- 2. `comm_audit_obs_relay` mémorise l'état de relais de chaque acte. L'acte
--    local reste immuable : son relais est suivi À CÔTÉ, jamais en le modifiant.
--    Le relais ne lit que des actes COMMITÉS (la table locale sert d'outbox) :
--    une transaction annulée ne produit jamais d'acte dans OBS.
-- =============================================================================

-- AlterTable
ALTER TABLE "comm_audit_events" ADD COLUMN "source_bloc" TEXT,
ADD COLUMN "source_version" TEXT;

-- CreateTable
CREATE TABLE "comm_audit_obs_relay" (
    "audit_event_id" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "delivered_at" TIMESTAMP(3),
    "obs_audit_record_id" TEXT,
    "audit_key_id" TEXT,
    "last_reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "comm_audit_obs_relay_pkey" PRIMARY KEY ("audit_event_id")
);

-- CreateIndex
CREATE INDEX "comm_audit_obs_relay_delivered_at_idx" ON "comm_audit_obs_relay"("delivered_at");

-- AddForeignKey
ALTER TABLE "comm_audit_obs_relay" ADD CONSTRAINT "comm_audit_obs_relay_audit_event_id_fkey" FOREIGN KEY ("audit_event_id") REFERENCES "comm_audit_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Garde-fous (non représentés dans Prisma) : valeurs de topologie et compteur.
ALTER TABLE "comm_audit_events" ADD CONSTRAINT "comm_audit_events_source_bloc_check"
  CHECK ("source_bloc" IS NULL OR "source_bloc" IN ('BLOC1', 'BLOC2', 'BLOC3'));
ALTER TABLE "comm_audit_events" ADD CONSTRAINT "comm_audit_events_source_version_check"
  CHECK ("source_version" IS NULL OR "source_version" ~ '^V([1-9]|10)$');
ALTER TABLE "comm_audit_events" ADD CONSTRAINT "comm_audit_events_source_pair_check"
  CHECK (("source_bloc" IS NULL) = ("source_version" IS NULL));
ALTER TABLE "comm_audit_obs_relay" ADD CONSTRAINT "comm_audit_obs_relay_attempts_check"
  CHECK ("attempts" >= 0);

-- Même régime que les autres tables : RLS active, accès par le service seulement.
ALTER TABLE "comm_audit_obs_relay" ENABLE ROW LEVEL SECURITY;

-- Rôle runtime dédié de core_communication (si provisionné) : même politique
-- que les 22 autres tables (migration 20261215000000).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'core_communication_runtime')
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                      WHERE schemaname = current_schema() AND tablename = 'comm_audit_obs_relay'
                        AND policyname = 'core_communication_runtime_all') THEN
    CREATE POLICY core_communication_runtime_all ON "comm_audit_obs_relay"
      FOR ALL TO core_communication_runtime USING (true) WITH CHECK (true);
  END IF;
END $$;
