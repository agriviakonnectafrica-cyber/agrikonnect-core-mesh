-- =============================================================================
-- COMP-05 (CORE-COM) — accès du rôle runtime dédié sous RLS (migration ADDITIVE).
--
-- Décision du fondateur (2026-12-15) : les tables de messagerie vivent dans
-- AGRIKONNECT_DB_02, schéma `core_communication`, isolé de `core_offline_sync`
-- (rôles distincts, aucune clé étrangère ni jointure entre schémas).
--
-- Les tables ont la RLS activée SANS politique : aucun rôle client (anon,
-- authenticated) n'y accède. Le serveur CORE-COM se connecte avec le rôle
-- `core_communication_runtime` ; sans politique il ne verrait AUCUNE ligne.
-- Une politique permissive est donc accordée à CE rôle seul : le cloisonnement
-- par organisation reste appliqué par le serveur (req.tenant, espaces
-- vérifiés), comme avant.
--
-- Le bloc est conditionnel : dans un schéma de test sans ce rôle (ou sur une
-- base qui ne l'a pas provisionné), il ne fait rien.
-- =============================================================================
DO $$
DECLARE
  t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'core_communication_runtime') THEN
    RAISE NOTICE 'core_communication_runtime absent : aucune politique créée';
    RETURN;
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'conversations', 'messages', 'user_blocks', 'call_sessions', 'call_participants', 'call_events',
    'push_devices', 'notifications', 'notification_preferences', 'sms_messages', 'sms_consents',
    'sms_batch_logs', 'idempotency_keys', 'rate_limit_hits', 'comm_profiles', 'comm_statuses',
    'comm_status_views', 'comm_directory_users', 'comm_directory_organizations',
    'comm_directory_memberships', 'comm_outbox_events', 'comm_audit_events'
  ] LOOP
    IF to_regclass(format('%I', t)) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                        WHERE schemaname = current_schema() AND tablename = t
                          AND policyname = 'core_communication_runtime_all') THEN
      EXECUTE format(
        'CREATE POLICY core_communication_runtime_all ON %I FOR ALL TO core_communication_runtime USING (true) WITH CHECK (true)', t);
    END IF;
  END LOOP;
END $$;
