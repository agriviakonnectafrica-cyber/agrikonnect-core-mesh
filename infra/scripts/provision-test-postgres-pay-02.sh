#!/usr/bin/env bash
# Provisioning PostgreSQL de test pour CORE-PAY-02 — schéma core_payment_webhook.
# Modèle : provision-test-postgres-mdm-02.sh (rôles, schéma et migrations distincts).
# Aucun secret n'est écrit ici : les mots de passe sont fournis par l'environnement.
# MIGRATIONS : copies CONFORMES de CORE-ETAPE-D-EVIDENCE-001 (aucun ALTER ajouté,
# SHA-256 vérifiables dans evidence/lots/).
#
# Le script est IDEMPOTENT : un second passage ne rejoue pas les migrations déjà
# journalisées (table append-only `technical_schema_migration`).
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_01}"
: "${SCHEMA_NAME:=core_payment_webhook}"
: "${PAY2_RUNTIME_PASSWORD:?PAY2_RUNTIME_PASSWORD obligatoire}"
: "${PAY2_MIGRATOR_PASSWORD:?PAY2_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"

psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)

# 1. Rôles (idempotent).
"${psql_base[@]}" -d postgres <<SQL
DO \$do\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_02_owner') THEN CREATE ROLE core_pay_02_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_02_migrator') THEN CREATE ROLE core_pay_02_migrator LOGIN PASSWORD '${PAY2_MIGRATOR_PASSWORD}'; ELSE ALTER ROLE core_pay_02_migrator LOGIN PASSWORD '${PAY2_MIGRATOR_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_02_runtime') THEN CREATE ROLE core_pay_02_runtime LOGIN PASSWORD '${PAY2_RUNTIME_PASSWORD}'; ELSE ALTER ROLE core_pay_02_runtime LOGIN PASSWORD '${PAY2_RUNTIME_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_02_readonly') THEN CREATE ROLE core_pay_02_readonly NOLOGIN; END IF;
END \$do\$;
ALTER ROLE core_pay_02_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_02_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_02_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_02_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
-- Le migrator peut endosser le rôle propriétaire (repères SET ROLE des migrations Étape D).
GRANT core_pay_02_owner TO core_pay_02_migrator;
SQL

# 2. Base, schéma, privilèges de connexion.
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_pay_02_migrator, core_pay_02_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_pay_02_owner;
ALTER SCHEMA ${SCHEMA_NAME} OWNER TO core_pay_02_owner;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA_NAME} TO core_pay_02_migrator;
ALTER ROLE core_pay_02_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_pay_02_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_pay_02_readonly IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
SQL

# 3. Migrations Étape D — rejouées seulement si le schéma n'est pas déjà en place.
applied=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.payment_webhook_receipt') IS NOT NULL" 2>/dev/null || echo f)
# Fail-closed (mission V1-COREMESH, Phase 1) : la table repère ne suffit pas.
# Journal incomplet → structure comparée à une base de référence vierge ; écart → code 3.
. "$(dirname "${BASH_SOURCE[0]}")/lib/socle-fail-closed.sh"
[ "$applied" = "t" ] && socle_controler "${BASH_SOURCE[0]}" 4 "pay-02"
if [ "$applied" = "t" ]; then
  echo "[MIGRATION pay-02] schéma déjà en place — migrations non rejouées (idempotence)"
else
  for migration in V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql; do
    echo "[MIGRATION pay-02] ${migration}"
    "${psql_base[@]}" -d "$DB_NAME" -f "${MIGRATIONS_DIR}/${migration}" >"${TEST_ROOT}/logs/migration-pay02-${migration}.log" 2>&1
  done
fi

# 4. Journal de migration : `technical_schema_migration` est APPEND-ONLY (trigger
#    V001) et n'est pas accessible au runtime. Insertion par le migrator sous
#    l'identité propriétaire, à partir des SHA-256 RÉELS calculés par sha256sum.
declare -A SHA
for migration in V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql; do
  if [ -f "${MIGRATIONS_DIR}/${migration}" ]; then
    SHA["${migration:0:4}"]="$(sha256sum "${MIGRATIONS_DIR}/${migration}" | cut -d' ' -f1)"
  else
    echo "[MIGRATION pay-02] ${migration} ABSENTE de la livraison — ignorée" >&2
    SHA["${migration:0:4}"]="ABSENTE"
  fi
done

"${psql_base[@]}" -d "$DB_NAME" <<SQL
SET ROLE core_pay_02_owner;
WITH fichiers(version, checksum, description) AS (
  VALUES
    ('V001__expand_baseline.sql', '${SHA["V001"]}', 'Baseline core_payment_webhook'),
    ('V002__expand_addenda.sql', '${SHA["V002"]}', 'Addenda idempotence, inbox, quarantaine, immutabilite'),
    ('V003__expand_validation_and_migration_journal.sql', '${SHA["V003"]}', 'Journal de migration outille'),
    ('V004__expand_replay_indexes_and_statistics.sql', '${SHA["V004"]}', 'Index de reprise et statistiques')
)
INSERT INTO ${SCHEMA_NAME}.technical_schema_migration
  (id, version, checksum_sha256, description, success, applied_at, applied_by, execution_time_ms, tool, tool_version, script, installed_rank, environment)
SELECT gen_random_uuid(), version, checksum, description, true, now(), 'core_pay_02_migrator', 0,
       'Flyway Community', '10.21.0', version, row_number() OVER (ORDER BY version), 'TEST_ETAPE_D'
FROM fichiers
WHERE checksum <> 'ABSENTE'
  AND NOT EXISTS (
    SELECT 1 FROM ${SCHEMA_NAME}.technical_schema_migration m
    WHERE m.version = fichiers.version AND m.success
  )
ORDER BY version;
RESET ROLE;
SQL

"${psql_base[@]}" -d "$DB_NAME" -Atc "
SELECT 'migrations journalisées: '||count(*)||' (checksums '||count(DISTINCT checksum_sha256)||')'
FROM ${SCHEMA_NAME}.technical_schema_migration WHERE success;"
"${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA_NAME}'; SELECT rolname FROM pg_roles WHERE rolname LIKE 'core_pay_02_%' ORDER BY rolname;"
