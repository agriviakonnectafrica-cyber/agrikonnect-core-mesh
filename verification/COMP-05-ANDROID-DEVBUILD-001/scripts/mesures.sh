#!/usr/bin/env bash
# Comptages SQL de la vérification Android COMP-05 (avant / après chaque scénario).
# Aucun contenu de message n'est affiché : seulement des comptes, des états,
# des identifiants d'opération et des préfixes d'empreinte.
# Usage : mesures.sh <étiquette> [id_conversation]
set -uo pipefail
ETQ=${1:-mesure}; CONV=${2:-01M9XQ5K12M6KRMC4MFDG8M9B7}
AWA=00000000-0000-4000-8000-00000000000a; JEAN=00000000-0000-4000-8000-00000000000b
P="/usr/lib/postgresql/17/bin/psql -h 127.0.0.1 -p 55433 -U postgres -Atq -F |"
echo "===== $ETQ — $(date '+%Y-%m-%d %H:%M:%S %Z')"
echo "core_communication.messages (fil)        : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication.messages WHERE conversation_id='$CONV'")"
echo "core_communication.messages (total)      : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication.messages")"
echo "core_offline_sync.sync_operation_receipt : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_offline_sync.sync_operation_receipt")"
echo "  par statut : $($P -d AGRIKONNECT_DB_02 -c "SELECT coalesce(string_agg(status||'='||n, ', '),'aucun') FROM (SELECT status, count(*) n FROM core_offline_sync.sync_operation_receipt GROUP BY status) s")"
echo "  5 derniers reçus (client_op_id | entité | statut | raison | empreinte[0..12] | server_version) :"
$P -d AGRIKONNECT_DB_02 -c "SELECT client_op_id, entity, status, coalesce(reason,'-'), left(payload_sha256,12), coalesce(server_version::text,'-') FROM core_offline_sync.sync_operation_receipt ORDER BY received_at DESC LIMIT 5" | sed 's/^/    /'
echo "core_communication.notifications (Jean)  : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication.notifications WHERE user_id='$JEAN'")"
echo "core_communication.notifications (Awa)   : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication.notifications WHERE user_id='$AWA'")"
echo "core_communication.push_devices actifs   : $($P -d AGRIKONNECT_DB_02 -c "SELECT coalesce(string_agg(user_id||'/'||provider, ', '),'aucun') FROM core_communication.push_devices WHERE revoked_at IS NULL")"
echo "core_communication.comm_audit_events     : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication.comm_audit_events")"
echo "comm_audit_obs_relay livrés / total      : $($P -d AGRIKONNECT_DB_02 -c "SELECT count(*) FILTER (WHERE delivered_at IS NOT NULL)||' / '||count(*) FROM core_communication.comm_audit_obs_relay")"
echo "COMP-01 audit_record (CORE-COM-01)       : $($P -d AGRIKONNECT_DB_OBS -c "SELECT count(*) FROM core_audit_event.audit_record WHERE source_service_code='CORE-COM-01'")"
echo "  3 derniers (action | sourceBloc | sourceVersion | clé d'intégrité | signature HMAC présente) :"
$P -d AGRIKONNECT_DB_OBS -c "SELECT action_code, event_data->>'sourceBloc', event_data->>'sourceVersion', event_data->>'auditKeyId', (event_data ? 'auditSignature')::text FROM core_audit_event.audit_record WHERE source_service_code='CORE-COM-01' ORDER BY recorded_at DESC LIMIT 3" | sed 's/^/    /'
