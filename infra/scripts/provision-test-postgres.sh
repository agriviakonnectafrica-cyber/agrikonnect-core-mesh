#!/usr/bin/env bash
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_01}"
: "${SCHEMA_NAME:=core_audit_event}"
: "${OBS_RUNTIME_PASSWORD:?OBS_RUNTIME_PASSWORD obligatoire}"
: "${OBS_MIGRATOR_PASSWORD:?OBS_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"
export PGPASSWORD="${PGPASSWORD:-}"
psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)
"${psql_base[@]}" -d postgres <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_owner') THEN CREATE ROLE core_obs_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_migrator') THEN CREATE ROLE core_obs_01_migrator LOGIN PASSWORD '${OBS_MIGRATOR_PASSWORD}'; ELSE ALTER ROLE core_obs_01_migrator LOGIN PASSWORD '${OBS_MIGRATOR_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_runtime') THEN CREATE ROLE core_obs_01_runtime LOGIN PASSWORD '${OBS_RUNTIME_PASSWORD}'; ELSE ALTER ROLE core_obs_01_runtime LOGIN PASSWORD '${OBS_RUNTIME_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_readonly') THEN CREATE ROLE core_obs_01_readonly NOLOGIN; END IF;
END \$\$;
ALTER ROLE core_obs_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_obs_01_owner TO core_obs_01_migrator;
SQL
if ! "${psql_base[@]}" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  "${psql_base[@]}" -d postgres -c "CREATE DATABASE \"${DB_NAME}\" OWNER postgres"
fi
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_obs_01_migrator, core_obs_01_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_obs_01_owner;
ALTER ROLE core_obs_01_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_obs_01_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_obs_01_readonly IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
SQL
# Rejeu IDEMPOTENT (Phase 1, mission V1-COREMESH) : chaque migration n'est appliquée
# qu'une fois, puis inscrite au journal technical_schema_migration (version + SHA-256).
# Avant ce correctif, un second passage réappliquait V001 et échouait
# (« relation audit_record already exists ») et le journal restait vide.
MIGRATIONS_OBS=(V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql)
journal_existe() { "${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.technical_schema_migration') IS NOT NULL"; }
deja_appliquee() {
  [ "$(journal_existe)" = "t" ] || return 1
  [ "$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT count(*) FROM ${SCHEMA_NAME}.technical_schema_migration WHERE version='$1' AND success")" != "0" ]
}
journaliser() { # $1 = migration, $2 = description
  local sha; sha="$(sha256sum "${MIGRATIONS_DIR}/$1" | cut -d' ' -f1)"
  "${psql_base[@]}" -d "$DB_NAME" -qc "INSERT INTO ${SCHEMA_NAME}.technical_schema_migration
    (id, version, checksum_sha256, description, success, applied_at, applied_by, execution_time_ms)
    VALUES (gen_random_uuid(), '$1', '${sha}', '$2', true, now(), 'core_obs_01_migrator', 0)"
}
# Empreinte de STRUCTURE du schéma (définitions seules, sans données ni commentaires).
empreinte_schema() {
  "${PSQL%/psql}/pg_dump" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$1" --schema-only --no-comments -n "${SCHEMA_NAME}" 2>/dev/null \
    | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -d' ' -f1
}
# Socle déjà en place SANS journal (ancien banc). FAIL-CLOSED : on ne tamponne le
# journal QUE si la structure est strictement identique à celle que produisent
# V001..V004 appliquées sur une base de référence vierge. Un socle partiel, modifié
# ou corrompu fait échouer le provisionnement (code 3) : aucune écriture au journal.
if [ "$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.audit_record') IS NOT NULL")" = "t" ]; then
  journal_ok=$(journal_existe)
  n_journal=0; [ "$journal_ok" = "t" ] && n_journal=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT count(*) FROM ${SCHEMA_NAME}.technical_schema_migration")
  if [ "$n_journal" = "0" ]; then
    REF="${DB_NAME}_REFERENCE_SOCLE"
    "${psql_base[@]}" -d postgres -qc "DROP DATABASE IF EXISTS \"${REF}\" WITH (FORCE)"
    "${psql_base[@]}" -d postgres -qc "CREATE DATABASE \"${REF}\" OWNER postgres"
    "${psql_base[@]}" -d "$REF" -qc "CREATE SCHEMA ${SCHEMA_NAME} AUTHORIZATION core_obs_01_owner"
    for migration in "${MIGRATIONS_OBS[@]}"; do
      "${psql_base[@]}" -d "$REF" -q -f "${MIGRATIONS_DIR}/${migration}" >/dev/null
    done
    attendue=$(empreinte_schema "$REF"); constatee=$(empreinte_schema "$DB_NAME")
    "${psql_base[@]}" -d postgres -qc "DROP DATABASE IF EXISTS \"${REF}\" WITH (FORCE)"
    if [ "$attendue" != "$constatee" ]; then
      echo "[MIGRATION] REFUS : socle OBS sans journal dont la structure diffère de V001..V004 (${constatee:0:16} ≠ ${attendue:0:16}). Aucune écriture au journal : réparation manuelle requise." >&2
      exit 3
    fi
    for migration in "${MIGRATIONS_OBS[@]}"; do journaliser "$migration" "Socle constaté conforme (empreinte ${attendue:0:16}), journal rattrapé"; done
    echo "[MIGRATION] socle OBS conforme à V001..V004 (empreinte ${attendue:0:16}) : journal rattrapé, aucune réapplication"
  fi
fi
for migration in "${MIGRATIONS_OBS[@]}"; do
  if deja_appliquee "$migration"; then echo "[MIGRATION] ${migration} déjà appliquée"; continue; fi
  echo "[MIGRATION] ${migration}"
  "${psql_base[@]}" -d "$DB_NAME" -f "${MIGRATIONS_DIR}/${migration}" >/tmp/agrikonnect-core-mesh-test/logs/migration-${migration}.log
  journaliser "$migration" "Migration Étape D ${migration:0:4} (banc de test)"
done
"${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA_NAME}'; SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE 'core_obs_01_%';"