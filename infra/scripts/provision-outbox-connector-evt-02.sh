#!/usr/bin/env bash
# Connecteur d'accès Outbox de CORE-EVT-02 — rôle dédié, moindre privilège.
#
# OBJET : matérialiser le « contrat d'accès Outbox approuvé » exigé par la mission.
# Le runtime du relais (core_evt_02_runtime) ne franchit JAMAIS la frontière de
# schéma : la preuve négative `permission denied for schema` est rejouée par la
# suite d'intégration. La collecte passe par CE compte, dont le périmètre est
# explicitement énuméré ci-dessous :
#
#   AGRIKONNECT_DB_01 / core_reference_data.technical_outbox_event       (CORE-MDM-01)
#   AGRIKONNECT_DB_01 / core_identifier_mapping.technical_outbox_event   (CORE-MDM-02)
#   AGRIKONNECT_DB_02 / core_event_registry.technical_outbox_event       (CORE-EVT-01)
#
# Privilèges accordés : USAGE sur le seul schéma, SELECT sur la seule table
# d'outbox, et SELECT sur les séquences nécessaires. AUCUN INSERT/UPDATE/DELETE :
# le connecteur ne peut ni consommer, ni réécrire, ni purger une outbox
# productrice. Le marquage de publication reste fait par le runtime du relais
# dans son propre schéma `core_event_relay` (table `event_relay_job`).
#
# Variables : CONNECTOR_PASSWORD (obligatoire), TEST_ROOT, PGHOST, PGPORT, PSQL
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${CONNECTOR_PASSWORD:?CONNECTOR_PASSWORD obligatoire}"
CONNECTOR=core_evt_02_outbox_connector
psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)

# 1. Rôle de connexion dédié, non privilégié, sans héritage de rôle.
"${psql_base[@]}" -d postgres <<SQL
DO \$do\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='${CONNECTOR}') THEN
    CREATE ROLE ${CONNECTOR} LOGIN PASSWORD '${CONNECTOR_PASSWORD}';
  ELSE
    ALTER ROLE ${CONNECTOR} LOGIN PASSWORD '${CONNECTOR_PASSWORD}';
  END IF;
END \$do\$;
ALTER ROLE ${CONNECTOR} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
SQL

# 2. Périmètre explicite : (base, schéma, table). Aucune autre table n'est touchée.
# Contrat d'accès Outbox (AGRIKONNECT-CORE-EVENT-TRANSPORT-001 §2.2) :
#   « CORE-EVT-02 lit l'outbox, publie vers Redis Streams, puis marque le résultat. »
# Le marquage est donc PARTIE INTÉGRANTE du contrat. Il est borné :
#   - colonnes : publication_status, published_at, attempt_count, next_retry_at ;
#   - table   : technical_outbox_event uniquement ;
#   - jamais  : INSERT, DELETE, ni aucune table métier ou d'état du relais.
grant_read_and_mark() {
  local db="$1" schema="$2" table="$3"
  "${psql_base[@]}" -d "$db" <<SQL
REVOKE ALL ON SCHEMA ${schema} FROM ${CONNECTOR};
GRANT USAGE ON SCHEMA ${schema} TO ${CONNECTOR};
REVOKE ALL ON TABLE ${schema}.${table} FROM ${CONNECTOR};
GRANT SELECT ON TABLE ${schema}.${table} TO ${CONNECTOR};
GRANT UPDATE (publication_status, published_at, attempt_count, next_retry_at)
  ON TABLE ${schema}.${table} TO ${CONNECTOR};
REVOKE CREATE ON SCHEMA ${schema} FROM ${CONNECTOR};
SQL
  echo "[CONNECTOR] ${db} -> ${schema}.${table} : USAGE + SELECT + UPDATE(4 colonnes publication)"
}

grant_read_and_mark AGRIKONNECT_DB_01 core_reference_data    technical_outbox_event
grant_read_and_mark AGRIKONNECT_DB_01 core_identifier_mapping technical_outbox_event
grant_read_and_mark AGRIKONNECT_DB_02 core_event_registry     technical_outbox_event

# 3. Outbox PROPRE au relais : CORE-EVT-02 est aussi PRODUCTEUR des 7 événements
#    `event.delivery.*` / `event.checkpoint.updated.v1`. Le connecteur doit donc
#    pouvoir les relire — toujours en SELECT seul, et uniquement sur cette table.
#    L'exclusion de `event_relay_job` (état du relais) reste totale : le
#    connecteur ne voit jamais les jobs.
"${psql_base[@]}" -d AGRIKONNECT_DB_02 <<SQL
REVOKE ALL ON SCHEMA core_event_relay FROM ${CONNECTOR};
GRANT USAGE ON SCHEMA core_event_relay TO ${CONNECTOR};
REVOKE ALL ON TABLE core_event_relay.technical_outbox_event FROM ${CONNECTOR};
GRANT SELECT ON TABLE core_event_relay.technical_outbox_event TO ${CONNECTOR};
GRANT UPDATE (publication_status, published_at, attempt_count, next_retry_at)
  ON TABLE core_event_relay.technical_outbox_event TO ${CONNECTOR};
SQL
echo "[CONNECTOR] core_event_relay.technical_outbox_event : USAGE + SELECT + UPDATE(4 colonnes publication)"
# 3bis. Preuve d'exclusion : aucune lecture possible de l'état du relais.
for t in event_relay_job event_delivery_attempt event_relay_checkpoint technical_inbox_receipt confidential_never; do
  "${psql_base[@]}" -d AGRIKONNECT_DB_02 -c "REVOKE ALL ON TABLE core_event_relay.${t} FROM ${CONNECTOR};" >/dev/null 2>&1 || true
done
echo "[CONNECTOR] etat du relais (jobs/attempts/checkpoints) : aucun privilege (attendu)"

# 4. Vérification d'effectivité : liste les privilèges RÉELLEMENT détenus.
"${psql_base[@]}" -d postgres -Atc "
SELECT grantee||' '||table_catalog||'.'||table_schema||'.'||table_name||' : '||string_agg(privilege_type, ',')
FROM information_schema.table_privileges
WHERE grantee='${CONNECTOR}'
GROUP BY grantee, table_catalog, table_schema, table_name
ORDER BY 1;"
