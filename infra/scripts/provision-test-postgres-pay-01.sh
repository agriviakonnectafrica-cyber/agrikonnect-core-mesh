#!/usr/bin/env bash
# =============================================================================
# Provisioning PostgreSQL de test pour CORE-PAY-01 — schéma core_payment_connector.
#
# CONTEXTE (RCA, réserve R6 du PV-LOT6-001) : le script de provisioning de
# PAY-01 a été perdu avec l'historique git du Lot 6. Sans lui, le service ne
# démarre pas sur :13010 et la suite d'intégration se met en « skip explicite »
# (40 tests verts mais NON exécutés). Ce script le reconstruit sur le modèle
# exact de provision-test-postgres-pay-02.sh.
#
# Il fait, dans AGRIKONNECT_DB_01 uniquement :
#   1. les rôles owner / migrator / runtime / readonly (idempotent) ;
#   2. le schéma et les privilèges de connexion ;
#   3. les migrations Étape D V001..V004 SCELLÉES (aucune modification),
#      puis toute migration additive V005+ présente dans MIGRATIONS_DIR ;
#   4. le journal de migration avec les SHA-256 réels ;
#   5. les données de référence de test (fournisseur TESTPSP, configuration
#      TESTPSP-TN-TEST) aux identifiants attendus par la suite d'intégration.
#
# Aucun secret ici : les mots de passe arrivent par l'environnement, la
# référence de credentials est un CHEMIN Vault, jamais une valeur.
# =============================================================================
set -euo pipefail
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${DB_NAME:=AGRIKONNECT_DB_01}"
: "${SCHEMA_NAME:=core_payment_connector}"
: "${PAY1_RUNTIME_PASSWORD:?PAY1_RUNTIME_PASSWORD obligatoire}"
: "${PAY1_MIGRATOR_PASSWORD:?PAY1_MIGRATOR_PASSWORD obligatoire}"
: "${MIGRATIONS_DIR:?MIGRATIONS_DIR obligatoire}"
mkdir -p "${TEST_ROOT}/logs"

psql_base=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X)

# 1. Rôles (idempotent) — mêmes attributs que les autres services CORE.
"${psql_base[@]}" -d postgres <<SQL
DO \$do\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_01_owner') THEN CREATE ROLE core_pay_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_01_migrator') THEN CREATE ROLE core_pay_01_migrator LOGIN PASSWORD '${PAY1_MIGRATOR_PASSWORD}'; ELSE ALTER ROLE core_pay_01_migrator LOGIN PASSWORD '${PAY1_MIGRATOR_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_01_runtime') THEN CREATE ROLE core_pay_01_runtime LOGIN PASSWORD '${PAY1_RUNTIME_PASSWORD}'; ELSE ALTER ROLE core_pay_01_runtime LOGIN PASSWORD '${PAY1_RUNTIME_PASSWORD}'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_pay_01_readonly') THEN CREATE ROLE core_pay_01_readonly NOLOGIN; END IF;
END \$do\$;
ALTER ROLE core_pay_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_pay_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
-- Le migrator endosse le rôle propriétaire (repères SET ROLE des migrations Étape D).
GRANT core_pay_01_owner TO core_pay_01_migrator;
SQL

# 2. Schéma et privilèges de connexion (le schéma est créé ici, V001 en prend la propriété).
"${psql_base[@]}" -d "$DB_NAME" <<SQL
GRANT CONNECT ON DATABASE "${DB_NAME}" TO core_pay_01_migrator, core_pay_01_runtime;
CREATE SCHEMA IF NOT EXISTS ${SCHEMA_NAME} AUTHORIZATION core_pay_01_owner;
ALTER SCHEMA ${SCHEMA_NAME} OWNER TO core_pay_01_owner;
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA_NAME} TO core_pay_01_migrator;
ALTER ROLE core_pay_01_migrator IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_pay_01_runtime IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
ALTER ROLE core_pay_01_readonly IN DATABASE "${DB_NAME}" SET search_path = ${SCHEMA_NAME}, pg_catalog;
SQL

# 3. Migrations : V001..V004 scellées, puis les additives V005+ (ordre lexical).
#    Chaque fichier n'est appliqué qu'une fois : le journal fait foi.
journal_existe() {
  "${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.technical_schema_migration') IS NOT NULL" 2>/dev/null || echo f
}
deja_appliquee() {
  # $1 = nom de fichier ; vrai si une ligne de succès existe pour cette version.
  [ "$(journal_existe)" = "t" ] || return 1
  [ "$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT count(*) FROM ${SCHEMA_NAME}.technical_schema_migration WHERE version IN ('$1','${1:0:4}') AND success")" != "0" ]
}
# Cas particulier : schéma déjà en place sans journal V001..V004 (rejeu ancien banc).
socle_en_place=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.payment_provider_operation') IS NOT NULL")

# Fail-closed (mission V1-COREMESH, Phase 1) : un socle sans journal n'est plus
# « journalisé seul » à l'aveugle. Sa structure doit être identique à V001..V004
# appliquées sur une base de référence vierge (SOCLE_REFERENCE_MAX=V005), sinon code 3.
. "$(dirname "${BASH_SOURCE[0]}")/lib/socle-fail-closed.sh"
if [ "$socle_en_place" = "t" ] && [ "${SOCLE_REFERENCE:-0}" != "1" ] && ! deja_appliquee V001__expand_baseline.sql; then
  SOCLE_REFERENCE_MAX=V005 socle_controler "${BASH_SOURCE[0]}" 99 "pay-01"
fi

declare -a APPLIQUEES=()
for chemin in $(ls "${MIGRATIONS_DIR}"/V*.sql | sort); do
  migration="$(basename "$chemin")"
  version="${migration:0:4}"
  # Base de référence du contrôle fail-closed : on s'arrête avant SOCLE_REFERENCE_MAX.
  if [ -n "${SOCLE_REFERENCE_MAX:-}" ] && [[ ! "$version" < "$SOCLE_REFERENCE_MAX" ]]; then continue; fi
  if deja_appliquee "$migration"; then
    echo "[MIGRATION pay-01] ${migration} déjà journalisée — non rejouée"
    continue
  fi
  if [ "$socle_en_place" = "t" ] && [[ "$version" < "V005" ]]; then
    echo "[MIGRATION pay-01] ${migration} : socle déjà en place — journalisation seule"
  else
    echo "[MIGRATION pay-01] ${migration}"
    "${psql_base[@]}" -d "$DB_NAME" -f "$chemin" >"${TEST_ROOT}/logs/migration-pay01-${migration}.log" 2>&1
  fi
  APPLIQUEES+=("$migration")
done

# 4. Journal : la table est APPEND-ONLY (trigger V001). Les migrations V005+ se
#    journalisent elles-mêmes ; on n'insère ici que celles qui ne l'ont pas fait,
#    avec le SHA-256 réel du fichier.
for migration in "${APPLIQUEES[@]}"; do
  if deja_appliquee "$migration"; then continue; fi
  sha="$(sha256sum "${MIGRATIONS_DIR}/${migration}" | cut -d' ' -f1)"
  "${psql_base[@]}" -d "$DB_NAME" <<SQL
SET ROLE core_pay_01_owner;
INSERT INTO ${SCHEMA_NAME}.technical_schema_migration
  (id, version, checksum_sha256, description, success, applied_at, applied_by, execution_time_ms, tool, tool_version, script, installed_rank, environment)
SELECT gen_random_uuid(), '${migration}', '${sha}', 'Migration Étape D ${migration:0:4} (banc de test)', true, now(), 'core_pay_01_migrator', 0,
       'Flyway Community', '10.21.0', '${migration}',
       (SELECT coalesce(max(installed_rank), 0) + 1 FROM ${SCHEMA_NAME}.technical_schema_migration), 'TEST_ETAPE_D';
RESET ROLE;
SQL
done

# 5. Données de référence de test — identifiants FIXES attendus par
#    services/core-pay-01/test/helpers/integration-env.ts (PROVIDER_ID, CONFIG_ID).
#    Écriture sous l'identité propriétaire (donnée d'environnement, pas de code).
"${psql_base[@]}" -d "$DB_NAME" <<SQL
SET ROLE core_pay_01_owner;
INSERT INTO ${SCHEMA_NAME}.payment_provider
  (id, provider_code, provider_name, provider_type, country_code, status, created_at, updated_at)
VALUES ('01a26201-cacf-7536-8fb4-ab8bb882716a', 'TESTPSP', 'Fournisseur de test contrôlé', 'MOBILE_MONEY', 'CD', 'ACTIVE', now(), now())
ON CONFLICT (id) DO NOTHING;
INSERT INTO ${SCHEMA_NAME}.payment_connector_configuration
  (id, provider_id, configuration_code, configuration_version, environment, endpoint_reference,
   credentials_reference, configuration_parameters, status, created_at, updated_at)
VALUES ('01a26201-cbd1-764f-8521-ddafbbd7fdb5', '01a26201-cacf-7536-8fb4-ab8bb882716a', 'TESTPSP-TN-TEST', 1, 'TEST',
        'https://sandbox.invalid/payments', 'agrikonnect/test/pay/testpsp#api_key',
        '{"timeoutMs": 2000}'::jsonb, 'ACTIVE', now(), now())
ON CONFLICT (id) DO NOTHING;
RESET ROLE;
SQL

"${psql_base[@]}" -d "$DB_NAME" -Atc "
SELECT 'migrations journalisées: '||count(*) FROM ${SCHEMA_NAME}.technical_schema_migration WHERE success;
SELECT 'tables: '||count(*) FROM information_schema.tables WHERE table_schema='${SCHEMA_NAME}';"
