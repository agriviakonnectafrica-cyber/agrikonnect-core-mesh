#!/usr/bin/env bash
# =============================================================================
# Provisioning PostgreSQL de BANC — tables de messagerie COMP-05 (CORE-COM).
#
# Décision du fondateur (2026-12-15) : schéma `core_communication` dans
# AGRIKONNECT_DB_02, STRICTEMENT isolé de `core_offline_sync` :
#   - rôles distincts (owner / migrator / runtime / readonly) ;
#   - aucun droit croisé : le runtime de l'un ne voit rien de l'autre ;
#   - aucune clé étrangère ni jointure entre schémas (prouvé par les tests).
#
# Les migrations sont celles de Prisma (apps/core-com-01/backend/prisma/
# migrations/*/migration.sql) : écrites sans nom de schéma, elles sont
# appliquées ici sous l'identité propriétaire avec search_path forcé sur
# `core_communication`. Chaque migration est appliquée UNE fois et
# journalisée avec son SHA-256 réel.
# Aucun secret ici : les mots de passe viennent de l'environnement.
# =============================================================================
set -euo pipefail

: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_02}"
: "${COMM_RUNTIME_PASSWORD:?COMM_RUNTIME_PASSWORD obligatoire}"
: "${COMM_MIGRATOR_PASSWORD:?COMM_MIGRATOR_PASSWORD obligatoire}"
: "${PRISMA_MIGRATIONS_DIR:?PRISMA_MIGRATIONS_DIR obligatoire}"

SCHEMA=core_communication
psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -q)

# --- 1. Rôles : moindre privilège, aucun superutilisateur. ---------------------
"${psql_base[@]}" -d postgres -v rpw="$COMM_RUNTIME_PASSWORD" -v mpw="$COMM_MIGRATOR_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE core_communication_owner NOLOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_communication_owner') \gexec
SELECT 'CREATE ROLE core_communication_migrator LOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_communication_migrator') \gexec
SELECT 'CREATE ROLE core_communication_runtime LOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_communication_runtime') \gexec
SELECT 'CREATE ROLE core_communication_readonly NOLOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_communication_readonly') \gexec
ALTER ROLE core_communication_migrator PASSWORD :'mpw';
ALTER ROLE core_communication_runtime PASSWORD :'rpw';
ALTER ROLE core_communication_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE core_communication_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE core_communication_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE core_communication_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
GRANT core_communication_owner TO core_communication_migrator;
SQL

# --- 2. Schéma dans DB_02, fermé au public. ------------------------------------
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_communication_migrator, core_communication_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA} AUTHORIZATION core_communication_owner;
ALTER SCHEMA ${SCHEMA} OWNER TO core_communication_owner;
REVOKE ALL ON SCHEMA ${SCHEMA} FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO core_communication_migrator;
ALTER ROLE core_communication_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA}, pg_catalog;
ALTER ROLE core_communication_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA}, pg_catalog;
SET ROLE core_communication_owner;
CREATE TABLE IF NOT EXISTS ${SCHEMA}.technical_schema_migration (
  version text PRIMARY KEY,
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now(),
  applied_by text NOT NULL
);
-- Journal sous RLS sans politique : invisible pour tout rôle autre que son propriétaire.
ALTER TABLE ${SCHEMA}.technical_schema_migration ENABLE ROW LEVEL SECURITY;
RESET ROLE;
SQL

# --- 3. Migrations Prisma, une fois chacune, sous l'identité propriétaire. -----
shopt -s nullglob
migrations=("$PRISMA_MIGRATIONS_DIR"/*/migration.sql)
[ "${#migrations[@]}" -gt 0 ] || { echo "aucune migration dans $PRISMA_MIGRATIONS_DIR" >&2; exit 1; }
for fichier in "${migrations[@]}"; do
  version="$(basename "$(dirname "$fichier")")"
  deja=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT EXISTS (SELECT 1 FROM ${SCHEMA}.technical_schema_migration WHERE version = '${version}')")
  if [ "$deja" = "t" ]; then
    echo "[MIGRATION core_communication] ${version} déjà appliquée"
    continue
  fi
  echo "[MIGRATION core_communication] ${version}"
  # Transaction unique : la migration et son entrée de journal passent ensemble ou pas du tout.
  sha="$(sha256sum "$fichier" | cut -d' ' -f1)"
  {
    echo "BEGIN;"
    echo "SET LOCAL ROLE core_communication_owner;"
    echo "SET LOCAL search_path TO ${SCHEMA};"
    cat "$fichier"
    echo ";"
    echo "INSERT INTO ${SCHEMA}.technical_schema_migration (version, checksum_sha256, applied_by) VALUES ('${version}', '${sha}', 'core_communication_migrator');"
    echo "COMMIT;"
  } | "${psql_base[@]}" -d "$DB_NAME"
done

# --- 4. Droits : runtime = DML sur SES tables ; readonly = lecture ; rien d'autre.
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT USAGE ON SCHEMA ${SCHEMA} TO core_communication_runtime, core_communication_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO core_communication_runtime;
REVOKE ALL ON ${SCHEMA}.technical_schema_migration FROM core_communication_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA ${SCHEMA} TO core_communication_readonly;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${SCHEMA} TO core_communication_runtime;
SQL

"${psql_base[@]}" -d "$DB_NAME" -Atc \
  "SELECT 'core_communication : '||count(*)||' migration(s), '||(SELECT count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA}')||' table(s)' FROM ${SCHEMA}.technical_schema_migration"
