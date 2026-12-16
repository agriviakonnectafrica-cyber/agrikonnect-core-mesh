#!/usr/bin/env bash
# Tous les enregistrements d'audit COMP-01 venant de CORE-COM-01 + événements de domaine des messages
O="psql -h 127.0.0.1 -p 55433 -U postgres -d AGRIKONNECT_DB_OBS -At -F | "
echo "COMP-01 core_audit_event.audit_record (CORE-COM-01) : action | sourceBloc | sourceVersion | clé | signature présente | reçu à | algo chaîne | séquence"
$O -c "SELECT action_code, event_data->>'sourceBloc', event_data->>'sourceVersion', event_data->>'auditKeyId', (event_data ? 'auditSignature'), to_char(recorded_at,'YYYY-MM-DD HH24:MI:SS'), integrity_algorithm, chain_sequence FROM core_audit_event.audit_record WHERE source_service_code='CORE-COM-01' ORDER BY recorded_at" 2>&1
D="psql -h 127.0.0.1 -p 55433 -U postgres -d AGRIKONNECT_DB_02 -At -F | "
echo "core_communication.comm_outbox_events par type (type | total | relayés) :"
$D -c "SELECT type, count(*), count(relayed_at) FROM core_communication.comm_outbox_events GROUP BY type ORDER BY 1" 2>&1
echo "clés étrangères entre schémas core_communication <-> core_offline_sync :"
$D -c "SELECT count(*) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class f ON f.oid=c.confrelid JOIN pg_namespace nf ON nf.oid=f.relnamespace WHERE c.contype='f' AND n.nspname<>nf.nspname AND (n.nspname IN ('core_communication','core_offline_sync') OR nf.nspname IN ('core_communication','core_offline_sync'))"
echo "droits croisés (runtime messagerie sur core_offline_sync / runtime journal sur core_communication) :"
$D -c "SELECT has_schema_privilege('core_communication_runtime','core_offline_sync','USAGE'), has_schema_privilege('core_offline_sync_runtime','core_communication','USAGE')"
