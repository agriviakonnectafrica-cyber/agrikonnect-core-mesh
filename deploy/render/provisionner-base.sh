#!/usr/bin/env bash
# =============================================================================
# Palier 1 Render (option B, 2026-12-18) : préparation de la base `coremesh-pg`.
#
# Exécuté depuis le banc WSL, en TLS, sur l'adresse EXTERNE de la base, ouverte
# temporairement à la seule IP du banc (render-coremesh.py ouvrir / fermer).
#
# Réutilise TELS QUELS les scripts validés du banc (infra/scripts/…) et les
# migrations scellées ; les seules adaptations à Render sont faites ici :
#   1. bases créées par l'administrateur Render (pas de rôle `postgres`) ;
#   2. `createrole_self_grant = 'set, inherit'` : l'administrateur peut agir sous
#      les rôles propriétaires qu'il crée (CREATE SCHEMA … AUTHORIZATION, SET ROLE) ;
#   3. si le serveur refuse NOSUPERUSER / NOREPLICATION / NOBYPASSRLS à un
#      non-superutilisateur (PostgreSQL 16+), un intermédiaire `psql` retire ces
#      seuls mots-clés NÉGATIFS (sans effet : un rôle créé par un non-superutilisateur
#      ne peut pas avoir ces attributs ; la preuve d'isolement le vérifie au catalogue) ;
#   4. durcissement et preuve d'isolement avec une matrice DÉRIVÉE qui ajoute
#      l'administrateur Render (équivalent du superutilisateur `postgres` du banc)
#      et les bases `keycloak` et `vault_storage`.
#
# Mots de passe : générés UNE fois (format du banc) dans $ETAT/secrets (mode 700/600),
# jamais affichés. Au serveur, on envoie l'EMPREINTE SCRAM-SHA-256 calculée ici, jamais
# le mot de passe en clair (sauf le lecteur d'outbox COMP-05, dont le script prouve
# la connexion ; il dépend de l'arbitrage Prisma et n'est pas lancé au palier 1).
#
# Entrées : $ETAT/admin.env (hôte, port, base, utilisateur) et $ETAT/pgpass-admin,
# écrits par render-coremesh.py connexion. Sortie : une ligne OK/ÉCHEC par étape.
# Rejouable : chaque script du banc est idempotent.
# =============================================================================
set -euo pipefail
ETAT="${ETAT:-$HOME/.coremesh-render}"
RACINE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$RACINE"
chmod 700 "$ETAT"; mkdir -p "$ETAT/secrets" "$ETAT/bin" "$ETAT/logs"; chmod 700 "$ETAT/secrets"
cp "$ETAT/pgpass-admin" "$ETAT/secrets/pgpass-admin.lnx" && chmod 600 "$ETAT/secrets/pgpass-admin.lnx"
set -a; . "$ETAT/admin.env"; set +a
export PGPASSFILE="$ETAT/secrets/pgpass-admin.lnx" PGSSLMODE=require TEST_ROOT="$ETAT"
PSQL_REEL=/usr/lib/postgresql/17/bin/psql
ADMIN_PG="$PGUSER"
q() { "$PSQL_REEL" -w -X -v ON_ERROR_STOP=1 -q -At "$@"; }
etape() { echo "[$(date -u +%H:%M:%S)] $*"; }

# --- 0. Contrôles préalables (lecture seule) ----------------------------------
etape "serveur : $(q -d postgres -c 'SHOW server_version')"
chiffrement="$(q -d postgres -c 'SHOW password_encryption')"
etape "password_encryption = $chiffrement"
[ "$chiffrement" = "scram-sha-256" ] || { etape "ÉCHEC : scram-sha-256 exigé"; exit 3; }
droits="$(q -d postgres -c "SELECT rolsuper||' '||rolcreaterole||' '||rolcreatedb FROM pg_roles WHERE rolname=current_user")"
etape "administrateur $ADMIN_PG : superutilisateur/createrole/createdb = $droits"
case "$droits" in *" true true") : ;; *) etape "ÉCHEC : CREATEROLE et CREATEDB exigés (isolement par rôles non négociable)"; exit 3 ;; esac
etape "log_statement = $(q -d postgres -c 'SHOW log_statement')"

# --- 1. Agir sous les rôles créés (PostgreSQL 16+) -----------------------------
q -d postgres -c "ALTER ROLE CURRENT_USER SET createrole_self_grant = 'set, inherit'"
etape "OK createrole_self_grant"

# --- 2. Intermédiaire psql si NOSUPERUSER est refusé ---------------------------
if q -d postgres -c "BEGIN; CREATE ROLE coremesh_sonde_attributs NOLOGIN; ALTER ROLE coremesh_sonde_attributs NOSUPERUSER NOREPLICATION NOBYPASSRLS; ROLLBACK;" 2>/dev/null; then
  PSQL="$PSQL_REEL"; etape "attributs négatifs acceptés : psql d'origine"
else
  cat > "$ETAT/bin/psql" <<'SHIM'
#!/usr/bin/env bash
# Intermédiaire psql (palier 1 Render) : retire NOSUPERUSER, NOREPLICATION et
# NOBYPASSRLS des textes SQL (-c, -f, entrée standard), puis appelle le vrai psql.
reel=/usr/lib/postgresql/17/bin/psql
filtre() {
  # « OWNER postgres » (base de référence vierge du contrôle socle fail-closed) : sur Render,
  # le rôle postgres n'est pas accessible ; la base jetable appartient à l'administrateur.
  sed -E -e 's/\b(NOSUPERUSER|NOREPLICATION|NOBYPASSRLS)\b//g' -e "s/\bOWNER postgres\b/OWNER \"${PGUSER}\"/g" | {
    # RENDER_SANS_PARAM_APP=1 (MDM-01 seulement) : Render refuse à un non-superutilisateur
    # toute pose PERMANENTE d'un paramètre personnalisé (ALTER ROLE/DATABASE … SET app.…).
    # Ces seules lignes sont retirées ; la valeur est fournie à la connexion (arbitrage).
    if [ "${RENDER_SANS_PARAM_APP:-}" = 1 ]; then sed -E '/^ALTER ROLE .* SET app\.[a-z_]+ *=/d'; else cat; fi
  }
}
args=(); entree=1; tmp=()
while [ $# -gt 0 ]; do
  case "$1" in
    -c) args+=(-c "$(printf '%s' "$2" | filtre)"); entree=0; shift 2 ;;
    # Options groupées terminées par c (-qc, -Atc…) : même filtrage.
    -[A-Za-z]*c) args+=("${1%c}" -c "$(printf '%s' "$2" | filtre)"); entree=0; shift 2 ;;
    -f) t="$(mktemp)"; tmp+=("$t"); filtre < "$2" > "$t"; args+=(-f "$t"); entree=0; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
if [ $entree = 1 ] && [ ! -t 0 ]; then filtre | "$reel" "${args[@]}"; rc=${PIPESTATUS[1]}
else "$reel" "${args[@]}"; rc=$?; fi
rm -f "${tmp[@]}"; exit $rc
SHIM
  chmod 700 "$ETAT/bin/psql"
  ln -sf /usr/lib/postgresql/17/bin/pg_dump "$ETAT/bin/pg_dump"
  PSQL="$ETAT/bin/psql"; etape "attributs négatifs refusés : intermédiaire psql activé"
fi
export PSQL

# --- 3. Bases (propriétaire : l'administrateur Render) -------------------------
for b in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS keycloak vault_storage; do
  [ "$(q -d postgres -c "SELECT 1 FROM pg_database WHERE datname='$b'")" = "1" ] \
    || q -d postgres -c "CREATE DATABASE \"$b\" ENCODING 'UTF8'"
done
etape "OK bases : $(q -d postgres -c "SELECT string_agg(datname, ', ' ORDER BY datname) FROM pg_database WHERE datname IN ('AGRIKONNECT_DB_01','AGRIKONNECT_DB_02','AGRIKONNECT_DB_OBS','keycloak','vault_storage')")"

# --- 4. Mots de passe (format du banc), générés une seule fois ----------------
python3 - "$ETAT/secrets" <<'PY'
import json, os, secrets, sys
d = sys.argv[1]; os.umask(0o077)
for f in ['db-passwords.json', 'int-01-db-passwords.json', 'pay-01-db-passwords.json', 'pay-02-db-passwords.json',
          'mdm-01-db-passwords.json', 'mdm-02-db-passwords.json', 'evt-01-db-passwords.json', 'evt-02-db-passwords.json']:
    p = os.path.join(d, f)
    if not os.path.exists(p):
        json.dump({'runtime': secrets.token_hex(24), 'migrator': secrets.token_hex(24)}, open(p, 'w'), indent=2)
for f in ['comm-runtime.pw', 'comm-migrator.pw', 'offsync-runtime.pw', 'offsync-migrator.pw', 'comm-outbox-reader.pw',
          'evt-02-connector-password.txt', 'keycloak.pw', 'vault-storage.pw']:
    p = os.path.join(d, f)
    if not os.path.exists(p):
        open(p, 'w').write(secrets.token_hex(24) + '\n')
PY
chmod 600 "$ETAT/secrets"/*
# Empreinte SCRAM-SHA-256 (RFC 5802/7677, format PostgreSQL) d'un mot de passe lu en fichier.
# Usage : scram <fichier> [clé JSON]
scram() {
  python3 - "$@" <<'PY'
import base64, hashlib, hmac, json, os, sys
f = sys.argv[1]
mdp = json.load(open(f))[sys.argv[2]] if len(sys.argv) > 2 else open(f).read().strip()
sel, it = os.urandom(16), 4096
salted = hashlib.pbkdf2_hmac('sha256', mdp.encode(), sel, it)
cle_client = hmac.new(salted, b'Client Key', 'sha256').digest()
cle_serveur = hmac.new(salted, b'Server Key', 'sha256').digest()
b = lambda x: base64.b64encode(x).decode()
print(f'SCRAM-SHA-256${it}:{b(sel)}${b(hashlib.sha256(cle_client).digest())}:{b(cle_serveur)}')
PY
}
S="$ETAT/secrets"
lancer() { # $1 = libellé ; reste = commande. Journal complet dans $ETAT/logs (aucun mot de passe : seulement des empreintes).
  local lib="$1"; shift
  if "$@" > "$ETAT/logs/$lib.log" 2>&1; then etape "OK $lib"; else etape "ÉCHEC $lib (voir logs/$lib.log)"; return 1; fi
}

# --- 5. Schémas et migrations scellées, dans l'ordre du banc ------------------
export PGUSER
MAX_PROF="$(python3 -c "import json;print({e['key']: e['value'] for e in json.load(open('infra/config/81-parameters.json'))['parameters']}['core.mdm.hierarchy_max_depth'])")"
[ -n "$MAX_PROF" ] || { etape "ÉCHEC : core.mdm.hierarchy_max_depth introuvable"; exit 3; }
lancer mdm-01 env RENDER_SANS_PARAM_APP=1 MDM_RUNTIME_PASSWORD="$(scram $S/mdm-01-db-passwords.json runtime)" MDM_MIGRATOR_PASSWORD="$(scram $S/mdm-01-db-passwords.json migrator)" \
  MDM_HIERARCHY_MAX_DEPTH="$MAX_PROF" MIGRATIONS_DIR=infra/sql/mdm-01 bash infra/scripts/provision-test-postgres-mdm-01.sh
lancer mdm-02 env MDM2_RUNTIME_PASSWORD="$(scram $S/mdm-02-db-passwords.json runtime)" MDM2_MIGRATOR_PASSWORD="$(scram $S/mdm-02-db-passwords.json migrator)" \
  MIGRATIONS_DIR=infra/sql/mdm-02 bash infra/scripts/provision-test-postgres-mdm-02.sh
lancer evt-01 env EVT1_RUNTIME_PASSWORD="$(scram $S/evt-01-db-passwords.json runtime)" EVT1_MIGRATOR_PASSWORD="$(scram $S/evt-01-db-passwords.json migrator)" \
  MIGRATIONS_DIR=infra/sql/evt-01 bash infra/scripts/provision-test-postgres-evt-01.sh
lancer evt-02 env EVT2_RUNTIME_PASSWORD="$(scram $S/evt-02-db-passwords.json runtime)" EVT2_MIGRATOR_PASSWORD="$(scram $S/evt-02-db-passwords.json migrator)" \
  MIGRATIONS_DIR=infra/sql/evt-02 bash infra/scripts/provision-test-postgres-evt-02.sh
lancer obs-01 env OBS_RUNTIME_PASSWORD="$(scram $S/db-passwords.json runtime)" OBS_MIGRATOR_PASSWORD="$(scram $S/db-passwords.json migrator)" \
  DB_NAME=AGRIKONNECT_DB_OBS MIGRATIONS_DIR=core-mesh-etape-d/migrations/obs-01 bash infra/scripts/provision-test-postgres.sh
lancer pay-01 env PAY1_RUNTIME_PASSWORD="$(scram $S/pay-01-db-passwords.json runtime)" PAY1_MIGRATOR_PASSWORD="$(scram $S/pay-01-db-passwords.json migrator)" \
  MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-01 bash infra/scripts/provision-test-postgres-pay-01.sh
lancer pay-02 env PAY2_RUNTIME_PASSWORD="$(scram $S/pay-02-db-passwords.json runtime)" PAY2_MIGRATOR_PASSWORD="$(scram $S/pay-02-db-passwords.json migrator)" \
  MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-02 bash infra/scripts/provision-test-postgres-pay-02.sh
lancer offline-sync env OFFSYNC_RUNTIME_PASSWORD="$(scram $S/offsync-runtime.pw)" OFFSYNC_MIGRATOR_PASSWORD="$(scram $S/offsync-migrator.pw)" \
  MIGRATIONS_DIR=core-mesh-etape-d/migrations/offline-sync DB_NAME=AGRIKONNECT_DB_02 bash infra/scripts/provision-test-postgres-offline-sync.sh
lancer connecteur-evt-02 env CONNECTOR_PASSWORD="$(scram $S/evt-02-connector-password.txt)" bash infra/scripts/provision-outbox-connector-evt-02.sh

# COMP-05 (option C validée le 2026-12-18) : schéma core_communication créé par le script
# validé du banc (journal technical_schema_migration, SET LOCAL ROLE propriétaire)…
lancer core-communication env COMM_RUNTIME_PASSWORD="$(scram $S/comm-runtime.pw)" COMM_MIGRATOR_PASSWORD="$(scram $S/comm-migrator.pw)" \
  PRISMA_MIGRATIONS_DIR=apps/core-com-01/backend/prisma/migrations DB_NAME=AGRIKONNECT_DB_02 \
  bash infra/scripts/provision-test-postgres-core-communication.sh
# …lecteur d'outbox COMP-05 : le script se connecte lui-même en lecteur pour prouver son
# périmètre, il reçoit donc le mot de passe en clair (variable d'environnement seulement).
# Après un premier durcissement (CONNECT retiré à PUBLIC), le rôle doit déjà détenir le CONNECT
# que la matrice infra/config/acces-bases.json lui attribue sur AGRIKONNECT_DB_02.
lecteur_comm05() {
  q -d postgres -c "SELECT format('CREATE ROLE %I NOLOGIN', 'core_evt_02_comm_outbox_reader') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_evt_02_comm_outbox_reader')" \
    | { read -r ordre || true; [ -z "${ordre:-}" ] || q -d postgres -c "$ordre"; } || return 1
  q -d postgres -c 'GRANT CONNECT ON DATABASE "AGRIKONNECT_DB_02" TO core_evt_02_comm_outbox_reader' || return 1
  READER_PASSWORD="$(cat "$S/comm-outbox-reader.pw")" bash infra/scripts/provision-outbox-reader-comm-05.sh
}
lancer lecteur-comm-05 lecteur_comm05

# …puis enregistrement des 5 migrations Prisma comme déjà appliquées (`migrate resolve
# --applied`), pour que `prisma migrate deploy` du Blueprint (f2de5d5 inchangé) ne rejoue rien.
# Connexion en rôle migrateur, URL construite en mémoire et jamais affichée.
prisma_resolu() {
  local outil="$ETAT/outils/prisma" schema="$PWD/apps/core-com-01/backend/prisma/schema.prisma"
  [ -x "$outil/node_modules/.bin/prisma" ] || { mkdir -p "$outil" && (cd "$outil" && npm init -y >/dev/null && npm i --no-fund --no-audit prisma@5.22.0 >/dev/null) || return 1; }
  local url
  url="$(python3 - "$S/comm-migrator.pw" "$PGHOST" "$PGPORT" <<'PY'
import sys, urllib.parse
mdp = urllib.parse.quote(open(sys.argv[1]).read().strip(), safe='')
print(f'postgresql://core_communication_migrator:{mdp}@{sys.argv[2]}:{sys.argv[3]}/AGRIKONNECT_DB_02?schema=core_communication&sslmode=require')
PY
)" || return 1
  local m nom fait
  for m in apps/core-com-01/backend/prisma/migrations/*/migration.sql; do
    nom="$(basename "$(dirname "$m")")"
    fait="$(q -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM pg_tables WHERE schemaname='core_communication' AND tablename='_prisma_migrations'")"
    [ "$fait" = 1 ] && fait="$(q -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication._prisma_migrations WHERE migration_name='$nom' AND finished_at IS NOT NULL AND rolled_back_at IS NULL")"
    if [ "$fait" = 1 ]; then echo "déjà enregistrée : $nom"; continue; fi
    DATABASE_URL="$url" COMM_MIGRATION_DATABASE_URL="$url" "$outil/node_modules/.bin/prisma" migrate resolve --applied "$nom" --schema "$schema" 2>&1 \
      | grep -v -i 'postgresql://' || true
    [ "$(q -d AGRIKONNECT_DB_02 -c "SELECT count(*) FROM core_communication._prisma_migrations WHERE migration_name='$nom' AND finished_at IS NOT NULL")" = 1 ] || return 1
  done
  # Contrôle final (lecture seule) : `migrate status` doit dire qu'il n'y a rien à appliquer.
  local etat
  etat="$(DATABASE_URL="$url" COMM_MIGRATION_DATABASE_URL="$url" "$outil/node_modules/.bin/prisma" migrate status --schema "$schema" 2>&1 | grep -v -i 'postgresql://')"
  echo "$etat"
  grep -q 'Database schema is up to date' <<<"$etat"
}
lancer prisma-resolu prisma_resolu

# INT-01 : partie base de services/core-int-01/test/helpers/bench-up.sh, à l'identique
# (rôles, schéma, migrations V001 à V005 appliquées par l'administrateur).
int01() {
  "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -d postgres \
    -v mpw="$(scram $S/int-01-db-passwords.json migrator)" -v rpw="$(scram $S/int-01-db-passwords.json runtime)" <<'SQL' || return 1
DO $do$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_owner') THEN CREATE ROLE core_int_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_migrator') THEN CREATE ROLE core_int_01_migrator LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_runtime') THEN CREATE ROLE core_int_01_runtime LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_readonly') THEN CREATE ROLE core_int_01_readonly NOLOGIN; END IF;
END $do$;
ALTER ROLE core_int_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_int_01_owner TO core_int_01_migrator;
ALTER ROLE core_int_01_migrator PASSWORD :'mpw';
ALTER ROLE core_int_01_runtime PASSWORD :'rpw';
SQL
  "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -d AGRIKONNECT_DB_02 <<'SQL' || return 1
GRANT CONNECT ON DATABASE "AGRIKONNECT_DB_02" TO core_int_01_migrator, core_int_01_runtime;
CREATE SCHEMA IF NOT EXISTS core_external_integration AUTHORIZATION core_int_01_owner;
ALTER SCHEMA core_external_integration OWNER TO core_int_01_owner;
GRANT USAGE, CREATE ON SCHEMA core_external_integration TO core_int_01_migrator;
ALTER ROLE core_int_01_migrator IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_runtime IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_readonly IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
SQL
  if [ "$(q -d AGRIKONNECT_DB_02 -c "SELECT to_regclass('core_external_integration.integration_definition') IS NOT NULL")" != "t" ]; then
    for m in V001__expand_baseline V002__expand_addenda V003__expand_validation_and_migration_journal \
             V004__expand_replay_indexes_and_statistics V005__expand_execution_lease_and_retry; do
      echo "migration INT-01 $m"
      "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -q -d AGRIKONNECT_DB_02 -f "core-mesh-etape-d/migrations/int-01/$m.sql" || return 1
    done
  fi
}
lancer int-01 int01

# --- 6. Keycloak et stockage Vault : rôle propriétaire de SA base -------------
infra_pilote() {
  "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -d postgres \
    -v kpw="$(scram $S/keycloak.pw)" -v vpw="$(scram $S/vault-storage.pw)" <<'SQL' || return 1
DO $do$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='keycloak') THEN CREATE ROLE keycloak LOGIN NOCREATEDB NOCREATEROLE; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='vault_storage') THEN CREATE ROLE vault_storage LOGIN NOCREATEDB NOCREATEROLE; END IF;
END $do$;
ALTER ROLE keycloak PASSWORD :'kpw';
ALTER ROLE vault_storage PASSWORD :'vpw';
ALTER DATABASE keycloak OWNER TO keycloak;
ALTER DATABASE vault_storage OWNER TO vault_storage;
SQL
  "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -d keycloak -c "ALTER SCHEMA public OWNER TO keycloak" || return 1
  # Table de stockage Vault (documentation du backend `postgresql`), propriété de vault_storage.
  "$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -d vault_storage <<'SQL' || return 1
ALTER SCHEMA public OWNER TO vault_storage;
SET ROLE vault_storage;
CREATE TABLE IF NOT EXISTS vault_kv_store (
  parent_path TEXT COLLATE "C" NOT NULL,
  path        TEXT COLLATE "C",
  key         TEXT COLLATE "C",
  value       BYTEA,
  CONSTRAINT pkey PRIMARY KEY (path, key)
);
CREATE INDEX IF NOT EXISTS parent_path_idx ON vault_kv_store (parent_path);
RESET ROLE;
SQL
}
lancer keycloak-vault infra_pilote

# --- 7. Durcissement (matrice dérivée) ----------------------------------------
python3 - "$ADMIN_PG" "$ETAT/acces-bases-render.json" <<'PY'
import json, sys
admin, cible = sys.argv[1:3]
d = json.load(open('infra/config/acces-bases.json'))
for base, roles in d['bases'].items():
    if admin not in roles: roles.append(admin)
d['bases']['keycloak'] = ['keycloak', admin]
d['bases']['vault_storage'] = ['vault_storage', admin]
d['_comment_render'] = "Dérivée pour Render : l'administrateur Render remplace le superutilisateur postgres du banc."
json.dump(d, open(cible, 'w'), indent=2, ensure_ascii=False)
PY
lancer durcissement env ACCES_BASES="$ETAT/acces-bases-render.json" bash infra/scripts/durcir-acces-bases.sh

# --- 8. Bilan par schéma -------------------------------------------------------
for paire in AGRIKONNECT_DB_01:core_reference_data AGRIKONNECT_DB_01:core_identifier_mapping AGRIKONNECT_DB_01:core_payment_connector \
             AGRIKONNECT_DB_01:core_payment_webhook AGRIKONNECT_DB_02:core_event_registry AGRIKONNECT_DB_02:core_event_relay \
             AGRIKONNECT_DB_02:core_external_integration AGRIKONNECT_DB_02:core_offline_sync AGRIKONNECT_DB_02:core_communication AGRIKONNECT_DB_OBS:core_audit_event; do
  b="${paire%%:*}"; sc="${paire#*:}"
  etape "bilan $b.$sc : $(q -d "$b" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='$sc'") table(s), propriétaire $(q -d "$b" -c "SELECT nspowner::regrole FROM pg_namespace WHERE nspname='$sc'")"
done
etape "rôles applicatifs privilégiés : $(q -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'core\_%' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)")"
