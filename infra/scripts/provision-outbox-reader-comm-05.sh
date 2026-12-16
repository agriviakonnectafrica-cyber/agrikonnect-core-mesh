#!/usr/bin/env bash
# Lecteur d'outbox COMP-05 (CORE-COM-01) pour le futur relais CORE-EVT-02.
#
# OBJET : préparer, SANS L'ACTIVER, la collecte de `core_communication.comm_outbox_events`
# (AGRIKONNECT_DB_02). La source est déclarée dans `infra/config/outbox-sources.json`
# sous `declaredSources` : le chargeur d'EVT-02 ne la lit pas, aucun flux n'existe,
# rien ne part vers V1.
#
# Différence voulue avec le connecteur des Lots 3-4 (provision-outbox-connector-evt-02.sh) :
#   - rôle DÉDIÉ `core_evt_02_comm_outbox_reader`, distinct du connecteur existant ;
#   - SELECT UNIQUEMENT, sur UNE table : aucun INSERT, UPDATE, DELETE, TRUNCATE ;
#   - aucun marquage dans la table productrice (le futur état de publication vivra
#     dans `core_event_relay`, chez le relais) ;
#   - la table a la RLS active : une politique FOR SELECT est accordée à ce rôle
#     seul, sinon il ne verrait aucune ligne.
#
# Le script se termine par une PREUVE exécutée sous l'identité du rôle : lecture
# acceptée, écritures refusées, autres tables et `core_offline_sync` inaccessibles.
# Toute violation fait échouer le script (code 1).
#
# Variables : READER_PASSWORD (obligatoire), PGHOST, PGPORT, PGUSER, PSQL, DB_NAME
set -euo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_02}"
: "${READER_PASSWORD:?READER_PASSWORD obligatoire}"
LECTEUR=core_evt_02_comm_outbox_reader
SCHEMA=core_communication
TABLE=comm_outbox_events
admin=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -q)

# 1. Rôle de connexion non privilégié, sans héritage ni contournement de la RLS.
"${admin[@]}" -d postgres -v pw="$READER_PASSWORD" <<SQL
SELECT format('CREATE ROLE %I LOGIN', '${LECTEUR}')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${LECTEUR}') \gexec
ALTER ROLE ${LECTEUR} LOGIN PASSWORD :'pw';
ALTER ROLE ${LECTEUR} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SQL

# 2. Périmètre : USAGE sur le schéma, SELECT sur la seule table d'outbox, politique RLS en lecture.
"${admin[@]}" -d "$DB_NAME" <<SQL
REVOKE ALL ON SCHEMA ${SCHEMA} FROM ${LECTEUR};
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${LECTEUR};
REVOKE ALL ON ALL TABLES IN SCHEMA ${SCHEMA} FROM ${LECTEUR};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${SCHEMA} FROM ${LECTEUR};
GRANT SELECT ON TABLE ${SCHEMA}.${TABLE} TO ${LECTEUR};
DROP POLICY IF EXISTS core_evt_02_comm_outbox_reader_select ON ${SCHEMA}.${TABLE};
CREATE POLICY core_evt_02_comm_outbox_reader_select ON ${SCHEMA}.${TABLE}
  FOR SELECT TO ${LECTEUR} USING (true);
SQL
echo "[LECTEUR COMP-05] ${DB_NAME} -> ${SCHEMA}.${TABLE} : USAGE + SELECT seul (politique RLS FOR SELECT)"

# 3. Preuve sous l'identité du rôle. `essai` renvoie 0 si la commande passe, 1 sinon.
lecteur=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$LECTEUR" -d "$DB_NAME" -X -q -At -v ON_ERROR_STOP=1)
essai() { PGPASSWORD="$READER_PASSWORD" "${lecteur[@]}" -c "$1" >/dev/null 2>&1; }
echecs=0
attendu_ok()    { if essai "$2"; then echo "PASS $1"; else echo "FAIL $1"; echecs=$((echecs+1)); fi; }
attendu_refus() { if essai "$2"; then echo "FAIL $1 (accepté)"; echecs=$((echecs+1)); else echo "PASS $1 (refusé)"; fi; }

attendu_ok    "lecture de ${TABLE}"                "SELECT count(*) FROM ${SCHEMA}.${TABLE}"
attendu_refus "INSERT dans ${TABLE}"               "INSERT INTO ${SCHEMA}.${TABLE} (id, type, aggregate_type, aggregate_id, envelope, occurred_at) VALUES (gen_random_uuid(), 't', 'a', 'b', '{}', now())"
attendu_refus "UPDATE de ${TABLE}.relayed_at"      "UPDATE ${SCHEMA}.${TABLE} SET relayed_at = now()"
attendu_refus "DELETE dans ${TABLE}"               "DELETE FROM ${SCHEMA}.${TABLE}"
attendu_refus "TRUNCATE de ${TABLE}"               "TRUNCATE ${SCHEMA}.${TABLE}"
attendu_refus "lecture de ${SCHEMA}.messages"      "SELECT 1 FROM ${SCHEMA}.messages LIMIT 1"
attendu_refus "lecture de ${SCHEMA}.comm_audit_events" "SELECT 1 FROM ${SCHEMA}.comm_audit_events LIMIT 1"
attendu_refus "accès au schéma core_offline_sync"  "SELECT 1 FROM core_offline_sync.sync_operation_receipt LIMIT 1"
attendu_refus "création d'objet dans ${SCHEMA}"    "CREATE TABLE ${SCHEMA}.intrus (x int)"

# 4. Inventaire des privilèges réellement détenus : SELECT sur une seule table, rien d'autre.
privs=$("${admin[@]}" -d "$DB_NAME" -At -c "SELECT table_schema||'.'||table_name||':'||string_agg(privilege_type, ',' ORDER BY privilege_type)
  FROM information_schema.table_privileges WHERE grantee = '${LECTEUR}' GROUP BY table_schema, table_name")
if [ "$privs" = "${SCHEMA}.${TABLE}:SELECT" ]; then
  echo "PASS inventaire des privilèges : ${privs}"
else
  echo "FAIL inventaire des privilèges : ${privs:-aucun}"; echecs=$((echecs+1))
fi

if [ "$echecs" -ne 0 ]; then echo "[LECTEUR COMP-05] ${echecs} violation(s)"; exit 1; fi
echo "[LECTEUR COMP-05] preuve complète : lecture seule, zéro droit d'écriture, collecte non activée"
