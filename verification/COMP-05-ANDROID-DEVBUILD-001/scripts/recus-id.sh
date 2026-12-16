#!/usr/bin/env bash
# Tous les reçus de l'opération rejouée + absence de contenu dans le journal
P="psql -h 127.0.0.1 -p 55433 -U postgres -d AGRIKONNECT_DB_02 -At -F | "
echo "reçus pour a08e510e… (statut | raison | empreinte[0..12] | reçu à) :"
$P -c "SELECT status, coalesce(reason,'-'), left(payload_sha256,12), to_char(received_at,'HH24:MI:SS') FROM core_offline_sync.sync_operation_receipt WHERE client_op_id='a08e510e-9ea3-4cd7-947c-66605543d9d2' ORDER BY received_at"
echo "messages avec id a08e510e… : $($P -c "SELECT count(*) FROM core_communication.messages WHERE id='a08e510e-9ea3-4cd7-947c-66605543d9d2'")"
echo "colonnes texte du journal contenant 'Hors-ligne' : $($P -c "SELECT count(*) FROM core_offline_sync.sync_operation_receipt r WHERE r::text ILIKE '%Hors-ligne%' OR r::text ILIKE '%Contenu modifie%'")"
