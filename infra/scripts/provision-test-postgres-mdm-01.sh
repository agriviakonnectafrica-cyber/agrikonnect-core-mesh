#!/usr/bin/env bash
# Provisioning PostgreSQL de test pour CORE-MDM-01 — schéma core_reference_data.
# Modèle : provision-test-postgres.sh (CORE-OBS-01), rôles et schéma distincts.
# Aucun secret n'est écrit ici : les mots de passe sont fournis par l'environnement.
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_01}"
: "${SCHEMA_NAME:=core_reference_data}"
: "${MDM_RUNTIME_PASSWORD:?MDM_RUNTIME_PASSWORD obligatoire}"
: "${MDM_MIGRATOR_PASSWORD:?MDM_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"
psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)
"${psql_base[@]}" -d postgres <<SQL
DO \$do\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_mdm_01_owner') THEN CREATE ROLE core_mdm_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_mdm_01_migrator') THEN CREATE ROLE core_mdm_01_migrator LOGIN PASSWORD '${MDM_MIGRATOR_PASSWORD}'; ELSE ALTER ROLE core_mdm_01_migrator LOGIN PASSWORD '${MDM_MIGRATOR_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_mdm_01_runtime') THEN CREATE ROLE core_mdm_01_runtime LOGIN PASSWORD '${MDM_RUNTIME_PASSWORD}'; ELSE ALTER ROLE core_mdm_01_runtime LOGIN PASSWORD '${MDM_RUNTIME_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_mdm_01_readonly') THEN CREATE ROLE core_mdm_01_readonly NOLOGIN; END IF;
END \$do\$;
ALTER ROLE core_mdm_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_mdm_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_mdm_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_mdm_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
-- Le migrator peut endosser le rôle propriétaire (les migrations font SET ROLE core_mdm_01_owner).
GRANT core_mdm_01_owner TO core_mdm_01_migrator;
SQL
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_mdm_01_migrator, core_mdm_01_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_mdm_01_owner;
ALTER SCHEMA ${SCHEMA_NAME} OWNER TO core_mdm_01_owner;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA_NAME} TO core_mdm_01_migrator;
-- ALTER ROLE ... IN DATABASE est un attribut global : réservé au superutilisateur de provisioning.
ALTER ROLE core_mdm_01_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_mdm_01_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_mdm_01_readonly IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
-- Paramètre de session lu par fn_reference_item_hierarchy_guard : valeur issue
-- du paramètre externe core.mdm.hierarchy_max_depth, jamais écrite dans le SQL.
ALTER ROLE core_mdm_01_runtime IN DATABASE "${DB_NAME}" SET app.mdm_hierarchy_max_depth = '${MDM_HIERARCHY_MAX_DEPTH:?MDM_HIERARCHY_MAX_DEPTH obligatoire}';
ALTER ROLE core_mdm_01_migrator IN DATABASE "${DB_NAME}" SET app.mdm_hierarchy_max_depth = '${MDM_HIERARCHY_MAX_DEPTH}';
SQL
# Les migrations Flyway sont appliquées UNE seule fois : la présence de la table
# socle `reference_domain` atteste du passage de V001 (schéma immuable, append-only).
applied=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.reference_domain') IS NOT NULL" 2>/dev/null || echo f)
# Fail-closed (mission V1-COREMESH, Phase 1) : la table repère ne suffit pas.
# Journal incomplet → structure comparée à une base de référence vierge ; écart → code 3.
. "$(dirname "${BASH_SOURCE[0]}")/lib/socle-fail-closed.sh"
[ "$applied" = "t" ] && socle_controler "${BASH_SOURCE[0]}" 4 "mdm-01"
if [ "$applied" = "t" ]; then
  echo "[MIGRATION mdm-01] déjà appliquées (reference_domain présente) — idempotence respectée"
else
  for migration in V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql; do
    echo "[MIGRATION mdm-01] ${migration}"
    "${psql_base[@]}" -d "$DB_NAME" -f "${MIGRATIONS_DIR}/${migration}" >"${TEST_ROOT}/logs/migration-mdm01-${migration}.log" 2>&1
  done
fi
"${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA_NAME}'; SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE 'core_mdm_01_%' ORDER BY rolname;"
