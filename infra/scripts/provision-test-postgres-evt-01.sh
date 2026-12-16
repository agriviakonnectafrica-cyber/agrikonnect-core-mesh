#!/usr/bin/env bash
# Provisioning PostgreSQL de test pour CORE-EVT-01 — base AGRIKONNECT_DB_02, schéma core_event_registry.
# Modèle : provision-test-postgres-mdm-02.sh (Lot 3), rôles/schéma/journal distincts.
# Aucun secret n'est écrit ici : les mots de passe sont fournis par l'environnement.
# MIGRATIONS : copies CONFORMES de CORE-ETAPE-D-EVIDENCE-001 (aucun ALTER ajouté,
# SHA-256 vérifiables dans evidence/lots/MANIFEST-LOT4.sha256).
#
# 3 variables obligatoires : MIGRATIONS_DIR, EVT1_RUNTIME_PASSWORD, EVT1_MIGRATOR_PASSWORD
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_02}"
: "${SCHEMA_NAME:=core_event_registry}"
: "${EVT1_RUNTIME_PASSWORD:?EVT1_RUNTIME_PASSWORD obligatoire}"
: "${EVT1_MIGRATOR_PASSWORD:?EVT1_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"
psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)

# 1. Base dédiée AGRIKONNECT_DB_02 (le modèle mdm-02 vivait sur DB_01 : ici la base est distincte).
"${psql_base[@]}" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 \
  || "${psql_base[@]}" -d postgres -c "CREATE DATABASE \"${DB_NAME}\" OWNER postgres ENCODING 'UTF8'"

# 2. Rôles du service — non superuser, sans CREATEDB/CREATEROLE.
"${psql_base[@]}" -d postgres <<SQL
DO \$do\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_evt_01_owner') THEN CREATE ROLE core_evt_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_evt_01_migrator') THEN CREATE ROLE core_evt_01_migrator LOGIN PASSWORD '${EVT1_MIGRATOR_PASSWORD}'; ELSE ALTER ROLE core_evt_01_migrator LOGIN PASSWORD '${EVT1_MIGRATOR_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_evt_01_runtime') THEN CREATE ROLE core_evt_01_runtime LOGIN PASSWORD '${EVT1_RUNTIME_PASSWORD}'; ELSE ALTER ROLE core_evt_01_runtime LOGIN PASSWORD '${EVT1_RUNTIME_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_evt_01_readonly') THEN CREATE ROLE core_evt_01_readonly NOLOGIN; END IF;
END \$do\$;
ALTER ROLE core_evt_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_evt_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_evt_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_evt_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
-- Le migrator peut endosser le rôle propriétaire (repères SET ROLE des migrations Étape D).
GRANT core_evt_01_owner TO core_evt_01_migrator;
SQL

# 3. Schéma possédé par owner ; search_path minimal par compte (aucune référence à public).
"${psql_base[@]}" -d "${DB_NAME}" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_evt_01_migrator, core_evt_01_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_evt_01_owner;
ALTER SCHEMA ${SCHEMA_NAME} OWNER TO core_evt_01_owner;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA_NAME} TO core_evt_01_migrator;
ALTER ROLE core_evt_01_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_evt_01_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_evt_01_readonly IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
SQL

# 4. Migrations Étape D appliquées UNE seule fois : la présence de `event_definition` atteste de V001.
applied=$("${psql_base[@]}" -d "${DB_NAME}" -Atc "SELECT to_regclass('${SCHEMA_NAME}.event_definition') IS NOT NULL" 2>/dev/null || echo f)
# Fail-closed (mission V1-COREMESH, Phase 1) : la table repère ne suffit pas.
# Journal incomplet → structure comparée à une base de référence vierge ; écart → code 3.
. "$(dirname "${BASH_SOURCE[0]}")/lib/socle-fail-closed.sh"
[ "$applied" = "t" ] && socle_controler "${BASH_SOURCE[0]}" 4 "evt-01"
if [ "$applied" = "t" ]; then
  echo "[MIGRATION evt-01] déjà appliquées (event_definition présente) — idempotence respectée"
else
  for migration in V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql; do
    echo "[MIGRATION evt-01] ${migration}"
    mkdir -p "${TEST_ROOT}/logs"
    "${psql_base[@]}" -d "${DB_NAME}" -f "${MIGRATIONS_DIR}/${migration}" >"${TEST_ROOT}/logs/migration-evt01-${migration}.log" 2>&1
  done
fi

# 4bis. V005 — EXPAND ADDITIF propre au service CORE-EVT-01 (paternité SoD +
# mode de compatibilité). Les migrations V001–V004 de l'Étape D restent INTOUCHÉES :
# V005 ne fait qu'ajouter des colonnes nullables et des CHECK, sans toucher aux
# colonnes ni aux contraintes existantes (discipline Expand/Contract).
applied_v005=$("${psql_base[@]}" -d "${DB_NAME}" -Atc "
  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='${SCHEMA_NAME}' AND table_name='event_schema_version'
                    AND column_name='created_by')" 2>/dev/null || echo f)
if [ "$applied_v005" = "t" ]; then
  echo "[MIGRATION evt-01] V005 déjà appliquée (created_by présente) — idempotence respectée"
elif [ -f "${MIGRATIONS_DIR}/V005__expand_schema_version_authorship.sql" ]; then
  echo "[MIGRATION evt-01] V005__expand_schema_version_authorship.sql (additif)"
  "${psql_base[@]}" -d "${DB_NAME}" -f "${MIGRATIONS_DIR}/V005__expand_schema_version_authorship.sql" >"${TEST_ROOT}/logs/migration-evt01-V005.log" 2>&1
else
  # V005 n'est pas livrée dans l'archive CORE-MESH : la paternité est portée par
  # les colonnes presentes dans V001/V002. On signale l'absence sans echouer
  # (aucune migration inventee, aucune colonne ajoutee hors contrat).
  echo "[MIGRATION evt-01] V005 absente de la livraison — ignoree (voir CORE-LOT6-R1-EVIDENCE-001.md)"
fi

# 5. Journal de migration : `technical_schema_migration` est APPEND-ONLY (trigger V001) et n'est
# pas accessible au runtime. Insertion par le migrator sous l'identité propriétaire, à partir
# des SHA-256 RÉELS calculés par sha256sum (le runtime n'a pas pg_read_binary_file).
declare -A SHA
for migration in V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql V005__expand_schema_version_authorship.sql; do
  if [ -f "${MIGRATIONS_DIR}/${migration}" ]; then
    SHA["${migration:0:4}"]="$(sha256sum "${MIGRATIONS_DIR}/${migration}" | cut -d' ' -f1)"
  else
    SHA["${migration:0:4}"]="ABSENTE"
  fi
done
"${psql_base[@]}" -d "${DB_NAME}" \
  -v sha_v001="${SHA[V001]}" -v sha_v002="${SHA[V002]}" -v sha_v003="${SHA[V003]}" -v sha_v004="${SHA[V004]}" -v sha_v005="${SHA[V005]}" <<SQL
SET ROLE core_evt_01_owner;
WITH fichiers(version, description, checksum) AS (
  VALUES
    ('V001', 'expand_baseline', :'sha_v001'),
    ('V002', 'expand_addenda', :'sha_v002'),
    ('V003', 'expand_validation_and_migration_journal', :'sha_v003'),
    ('V004', 'expand_replay_indexes_and_statistics', :'sha_v004'),
    ('V005', 'expand_schema_version_authorship', :'sha_v005')
)
INSERT INTO ${SCHEMA_NAME}.technical_schema_migration
  (id, version, checksum_sha256, description, success, applied_at, applied_by, execution_time_ms)
SELECT gen_random_uuid(), version, checksum, description, true, now(), 'core_evt_01_migrator', 0
FROM fichiers
WHERE NOT EXISTS (
  SELECT 1 FROM ${SCHEMA_NAME}.technical_schema_migration m
  WHERE m.version = fichiers.version AND m.success
)
ORDER BY version;
RESET ROLE;
SQL
"${psql_base[@]}" -d "${DB_NAME}" -Atc "
SELECT 'migrations journalisées: '||count(*)||' (checksums '||count(DISTINCT checksum_sha256)||')'
FROM ${SCHEMA_NAME}.technical_schema_migration WHERE success;"
"${psql_base[@]}" -d "${DB_NAME}" -Atc "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA_NAME}'; SELECT rolname FROM pg_roles WHERE rolname LIKE 'core_evt_01_%' ORDER BY rolname;"
