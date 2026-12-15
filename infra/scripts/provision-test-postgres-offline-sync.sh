#!/usr/bin/env bash
# =============================================================================
# Provisioning PostgreSQL de BANC pour le mécanisme hors-ligne COMP-05 :
# schéma core_offline_sync dans AGRIKONNECT_DB_02 (décision du fondateur).
#
# Modèle : provision-test-postgres-mdm-02.sh (rôles owner / migrator /
# runtime / readonly, schéma appartenant à l'owner).
# Aucun secret n'est écrit ici : les mots de passe viennent de l'environnement.
# Les migrations V*.sql sont appliquées dans l'ordre lexical, UNE fois chacune,
# puis journalisées avec leur SHA-256 réel (sha256sum).
# =============================================================================
set -euo pipefail

: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_02}"
: "${SCHEMA_NAME:=core_offline_sync}"
: "${OFFSYNC_RUNTIME_PASSWORD:?OFFSYNC_RUNTIME_PASSWORD obligatoire}"
: "${OFFSYNC_MIGRATOR_PASSWORD:?OFFSYNC_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"

psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -q)

# --- 1. Rôles (cluster) : moindre privilège, aucun superutilisateur. ----------
"${psql_base[@]}" -d postgres \
  -v runtime_pw="$OFFSYNC_RUNTIME_PASSWORD" -v migrator_pw="$OFFSYNC_MIGRATOR_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE core_offline_sync_owner NOLOGIN')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_offline_sync_owner') \gexec
SELECT format('CREATE ROLE core_offline_sync_migrator LOGIN')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_offline_sync_migrator') \gexec
SELECT format('CREATE ROLE core_offline_sync_runtime LOGIN')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_offline_sync_runtime') \gexec
SELECT format('CREATE ROLE core_offline_sync_readonly NOLOGIN')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'core_offline_sync_readonly') \gexec
-- Mots de passe passés en variables psql (jamais interpolés par le shell).
ALTER ROLE core_offline_sync_migrator PASSWORD :'migrator_pw';
ALTER ROLE core_offline_sync_runtime PASSWORD :'runtime_pw';
ALTER ROLE core_offline_sync_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_offline_sync_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_offline_sync_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_offline_sync_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_offline_sync_owner TO core_offline_sync_migrator;
SQL

# --- 2. Schéma dans DB_02 (et nulle part ailleurs). ---------------------------
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_offline_sync_migrator, core_offline_sync_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_offline_sync_owner;
ALTER SCHEMA ${SCHEMA_NAME} OWNER TO core_offline_sync_owner;
-- pgcrypto (gen_random_uuid) est natif depuis PostgreSQL 13 : rien à installer.
REVOKE ALL ON SCHEMA ${SCHEMA_NAME} FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA_NAME} TO core_offline_sync_migrator;
ALTER ROLE core_offline_sync_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_offline_sync_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
SQL

# --- 3. Migrations, une fois chacune, journalisées avec leur SHA-256 réel. ----
# Glob en tableau : sûr avec des espaces dans le chemin ; ordre lexical garanti.
shopt -s nullglob
migrations=("$MIGRATIONS_DIR"/V*.sql)
[ "${#migrations[@]}" -gt 0 ] || { echo "aucune migration dans $MIGRATIONS_DIR" >&2; exit 1; }
for fichier in "${migrations[@]}"; do
  nom="$(basename "$fichier")"
  # Deux requêtes distinctes : PostgreSQL analyse toute la requête, même une
  # branche CASE non prise, et la table du journal n'existe pas avant V001.
  journal=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.technical_schema_migration') IS NOT NULL")
  deja=f
  if [ "$journal" = "t" ]; then
    deja=$("${psql_base[@]}" -d "$DB_NAME" -Atc \
      "SELECT EXISTS (SELECT 1 FROM ${SCHEMA_NAME}.technical_schema_migration WHERE version = '${nom}' AND success)")
  fi
  if [ "$deja" = "t" ]; then
    echo "[MIGRATION offline-sync] ${nom} déjà appliquée"
    continue
  fi
  echo "[MIGRATION offline-sync] ${nom}"
  "${psql_base[@]}" -d "$DB_NAME" -f "$fichier"
  sha="$(sha256sum "$fichier" | cut -d' ' -f1)"
  "${psql_base[@]}" -d "$DB_NAME" -v nom="$nom" -v sha="$sha" <<'SQL'
SET ROLE core_offline_sync_owner;
INSERT INTO core_offline_sync.technical_schema_migration
  (id, version, checksum_sha256, description, success, applied_by)
VALUES (gen_random_uuid(), :'nom', :'sha', 'migration additive core_offline_sync', true, 'core_offline_sync_migrator');
RESET ROLE;
SQL
done

"${psql_base[@]}" -d "$DB_NAME" -Atc \
  "SELECT 'core_offline_sync : '||count(*)||' migration(s) journalisée(s)' FROM ${SCHEMA_NAME}.technical_schema_migration WHERE success"
