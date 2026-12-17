#!/usr/bin/env bash
# Bench de test CORE-INT-01 — reconstruction complète et IDEMPOTENTE.
#
# Provisionne : PostgreSQL 17 (:55433, AGRIKONNECT_DB_OBS pour OBS — base d'audit dédiée,
# arbitrage fondateur 2026-12-16 —, DB_02 pour INT-01),
# Redis (:56380), Vault (:18200, KV v2 + Transit), Keycloak (:18080) et
# les migrations Étape D (V001→V005 pour INT-01, V001→V004 pour OBS).
#
# Aucun secret n'est écrit dans le dépôt : tout va sous TEST_ROOT (/tmp),
# qui est un répertoire de banc non versionné.
set -uo pipefail

TEST_ROOT="${TEST_ROOT:-/tmp/agrikonnect-core-mesh-test}"
# Racine du dépôt : RACINE, sinon COREMESH_ROOT, sinon déduite de l'emplacement du
# script (services/core-int-01/test/helpers/ → quatre niveaux au-dessus).
RACINE="${RACINE:-${COREMESH_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)}}"
PGBIN="${PGBIN:-/usr/lib/postgresql/17/bin}"
PGDATA="${PGDATA:-/home/user/bench/pgdata}"
VAULT_BIN="${VAULT_BIN:-/tmp/vault}"
KEYCLOAK_HOME="${KEYCLOAK_HOME:-/home/user/bench/keycloak-26.0.7}"

mkdir -p "${TEST_ROOT}"/{logs,secrets,data,config,evidence/audit,evidence/audit-obs}

log() { echo "[bench] $*"; }

# Porte Q20-C : source UNIQUE des mots de passe PostgreSQL du banc (générés, mode 600,
# jamais dans le dépôt) et PGPASSFILE exporté pour psql. Voir infra/scripts/secrets-banc-pg.sh.
# shellcheck source=../../../../infra/scripts/secrets-banc-pg.sh
. "${RACINE}/infra/scripts/secrets-banc-pg.sh"

# Pose un mot de passe de rôle (empreinte SCRAM) sans qu'il apparaisse dans la ligne de
# commande ni dans un journal : l'ordre SQL passe par l'entrée standard de psql.
# Usage : poser_mdp_role <role> <fichier-json> <cle>
poser_mdp_role() {
  local mdp; mdp="$(lire_mdp "$2" "$3")"
  # Alphanumérique seulement (hex de secrets-banc-pg.sh ou provisionnement OBS) :
  # aucun caractère ne peut sortir du littéral SQL. Au moins 24 caractères.
  case "${mdp}" in *[!0-9A-Za-z]*|'') log "mot de passe illisible pour $1"; return 1;; esac
  [ "${#mdp}" -ge 24 ] || { log "mot de passe trop court pour $1"; return 1; }
  printf "SET password_encryption = 'scram-sha-256';\nALTER ROLE %s LOGIN PASSWORD '%s';\n" "$1" "${mdp}" \
    | "${PSQL[@]}" -d postgres >/dev/null
}

# Authentification SCRAM-SHA-256 partout (porte Q20-C). Un cluster hérité en `trust`
# reçoit d'abord le mot de passe du superutilisateur (encore en trust), puis ses
# règles sont réécrites et rechargées. Idempotent ; aucune donnée touchée.
exiger_scram() {
  local hba="${PGDATA}/pg_hba.conf"
  [ -f "${hba}" ] || { log "pg_hba.conf introuvable (${hba}) : SCRAM non vérifiable"; return 1; }
  if grep -Eq '^[^#]*[[:space:]](trust|md5|password)[[:space:]]*$' "${hba}"; then
    log "cluster en trust/md5 : bascule en scram-sha-256"
    printf "SET password_encryption = 'scram-sha-256';\nALTER ROLE postgres PASSWORD '%s';\nALTER SYSTEM SET password_encryption = 'scram-sha-256';\n" \
      "$(cat "${BANC_PG_SUPERUTILISATEUR_FICHIER}")" | "${PSQL[@]}" -d postgres >/dev/null || return 1
    cp "${hba}" "${hba}.avant-scram"
    cat > "${hba}" <<'HBA'
# Banc CORE-MESH — porte Q20-C : authentification SCRAM-SHA-256 uniquement.
# TYPE  DATABASE  USER  ADDRESS         METHOD
local   all       all                   scram-sha-256
host    all       all   127.0.0.1/32    scram-sha-256
host    all       all   ::1/128         scram-sha-256
HBA
    "${PGBIN}/pg_ctl" -D "${PGDATA}" reload >/dev/null 2>&1
    sleep 1
  fi
  # Preuve : sans mot de passe, la connexion est REFUSÉE ; avec PGPASSFILE, acceptée.
  if PGPASSFILE=/dev/null PGPASSWORD='' "${PGBIN}/psql" -h 127.0.0.1 -p 55433 -U postgres -w -XAtc 'select 1' >/dev/null 2>&1; then
    log "ÉCHEC SCRAM : connexion acceptée sans mot de passe"; return 1
  fi
  log "authentification scram-sha-256 vérifiée (refus sans mot de passe)"
}

# ─────────────────────────── PostgreSQL ───────────────────────────
if ! "${PGBIN}/psql" -h 127.0.0.1 -p 55433 -U postgres -Atc 'select 1' >/dev/null 2>&1; then
  log "démarrage PostgreSQL :55433"
  if [ ! -f "${PGDATA}/PG_VERSION" ]; then
    mkdir -p "${PGDATA}"; chmod 700 "${PGDATA}"
    # Cluster neuf : SCRAM dès la création, mot de passe du superutilisateur pris à la source unique.
    "${PGBIN}/initdb" -D "${PGDATA}" -U postgres --auth=scram-sha-256 \
      --pwfile="${BANC_PG_SUPERUTILISATEUR_FICHIER}" -E UTF8 >"${TEST_ROOT}/logs/initdb.log" 2>&1
  fi
  mkdir -p /tmp/bench
  "${PGBIN}/pg_ctl" -D "${PGDATA}" \
    -o "-p 55433 -k /tmp/bench -c listen_addresses=127.0.0.1" \
    -l /tmp/bench/pg.log start >/dev/null 2>&1
  for _ in $(seq 1 30); do
    "${PGBIN}/psql" -h 127.0.0.1 -p 55433 -U postgres -Atc 'select 1' >/dev/null 2>&1 && break
    sleep 1
  done
fi
PSQL=("${PGBIN}/psql" -h 127.0.0.1 -p 55433 -U postgres -v ON_ERROR_STOP=1 -X)
exiger_scram || { log "authentification du banc non conforme (Q20-C)"; exit 1; }

# ─────────────────────────── rôles et bases ───────────────────────
"${PSQL[@]}" -d postgres <<'SQL' >"${TEST_ROOT}/logs/roles.log" 2>&1
DO $do$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_owner') THEN CREATE ROLE core_int_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_migrator') THEN CREATE ROLE core_int_01_migrator LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_runtime') THEN CREATE ROLE core_int_01_runtime LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_int_01_readonly') THEN CREATE ROLE core_int_01_readonly NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_owner') THEN CREATE ROLE core_obs_01_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_migrator') THEN CREATE ROLE core_obs_01_migrator LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_runtime') THEN CREATE ROLE core_obs_01_runtime LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='core_obs_01_readonly') THEN CREATE ROLE core_obs_01_readonly NOLOGIN; END IF;
END $do$;
ALTER ROLE core_int_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_int_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
ALTER ROLE core_obs_01_readonly NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT core_int_01_owner TO core_int_01_migrator;
GRANT core_obs_01_owner TO core_obs_01_migrator;
SQL
# Mots de passe des rôles : source unique (int-01-db-passwords.json, db-passwords.json).
poser_mdp_role core_int_01_migrator int-01-db-passwords.json migrator \
  && poser_mdp_role core_int_01_runtime int-01-db-passwords.json runtime \
  && poser_mdp_role core_obs_01_migrator db-passwords.json migrator \
  && poser_mdp_role core_obs_01_runtime db-passwords.json runtime \
  || { log "ÉCHEC pose des mots de passe des rôles"; exit 1; }

for db in AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
  "${PSQL[@]}" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${db}'" | grep -q 1 \
    || "${PSQL[@]}" -d postgres -c "CREATE DATABASE \"${db}\"" >>"${TEST_ROOT}/logs/roles.log" 2>&1
done

# Schémas INT-01 (DB_02)
"${PSQL[@]}" -d AGRIKONNECT_DB_02 <<'SQL' >>"${TEST_ROOT}/logs/roles.log" 2>&1
GRANT CONNECT ON DATABASE "AGRIKONNECT_DB_02" TO core_int_01_migrator, core_int_01_runtime;
CREATE SCHEMA IF NOT EXISTS core_external_integration AUTHORIZATION core_int_01_owner;
ALTER SCHEMA core_external_integration OWNER TO core_int_01_owner;
GRANT USAGE, CREATE ON SCHEMA core_external_integration TO core_int_01_migrator;
ALTER ROLE core_int_01_migrator IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_runtime IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
ALTER ROLE core_int_01_readonly IN DATABASE "AGRIKONNECT_DB_02" SET search_path = core_external_integration, pg_catalog;
SQL

# Schéma OBS : base d'audit DÉDIÉE AGRIKONNECT_DB_OBS, jamais DB_01 (isolation COMP-01).
"${PSQL[@]}" -d AGRIKONNECT_DB_OBS <<'SQL' >>"${TEST_ROOT}/logs/roles.log" 2>&1
GRANT CONNECT ON DATABASE "AGRIKONNECT_DB_OBS" TO core_obs_01_migrator, core_obs_01_runtime;
CREATE SCHEMA IF NOT EXISTS core_audit_event AUTHORIZATION core_obs_01_owner;
ALTER SCHEMA core_audit_event OWNER TO core_obs_01_owner;
GRANT USAGE, CREATE ON SCHEMA core_audit_event TO core_obs_01_migrator;
ALTER ROLE core_obs_01_migrator IN DATABASE "AGRIKONNECT_DB_OBS" SET search_path = core_audit_event, pg_catalog;
ALTER ROLE core_obs_01_runtime IN DATABASE "AGRIKONNECT_DB_OBS" SET search_path = core_audit_event, pg_catalog;
ALTER ROLE core_obs_01_readonly IN DATABASE "AGRIKONNECT_DB_OBS" SET search_path = core_audit_event, pg_catalog;
SQL

# ─────────────────────────── migrations ───────────────────────────
if ! "${PSQL[@]}" -d AGRIKONNECT_DB_02 -Atc "SELECT to_regclass('core_external_integration.integration_definition') IS NOT NULL" 2>/dev/null | grep -q t; then
  for m in V001__expand_baseline V002__expand_addenda V003__expand_validation_and_migration_journal \
           V004__expand_replay_indexes_and_statistics V005__expand_execution_lease_and_retry; do
    log "migration INT-01 ${m}"
    "${PSQL[@]}" -d AGRIKONNECT_DB_02 -f "${RACINE}/core-mesh-etape-d/migrations/int-01/${m}.sql" \
      >"${TEST_ROOT}/logs/mig-int01-${m}.log" 2>&1 || { log "ÉCHEC ${m}"; exit 1; }
  done
fi
if ! "${PSQL[@]}" -d AGRIKONNECT_DB_OBS -Atc "SELECT to_regclass('core_audit_event.audit_record') IS NOT NULL" 2>/dev/null | grep -q t; then
  for m in V001__expand_baseline V002__expand_addenda V003__expand_validation_and_migration_journal \
           V004__expand_replay_indexes_and_statistics; do
    log "migration OBS ${m}"
    "${PSQL[@]}" -d AGRIKONNECT_DB_OBS -f "${RACINE}/core-mesh-etape-d/migrations/obs-01/${m}.sql" \
      >"${TEST_ROOT}/logs/mig-obs-${m}.log" 2>&1 || { log "ÉCHEC ${m}"; exit 1; }
  done
fi

# ─────────────────────────── Redis ───────────────────────────
if ! redis-cli -p 56380 ping >/dev/null 2>&1; then
  log "démarrage Redis :56380"
  redis-server --port 56380 --daemonize yes --dir "${TEST_ROOT}/data" --save '' --appendonly no >/dev/null 2>&1
  sleep 1
fi

# ─────────────────────────── Vault ───────────────────────────
if ! curl -s -o /dev/null --max-time 2 http://127.0.0.1:18200/v1/sys/health; then
  log "démarrage Vault :18200"
  if [ ! -x "${VAULT_BIN}" ]; then
    ( cd /tmp && curl -sSL -o vault.zip https://releases.hashicorp.com/vault/1.15.6/vault_1.15.6_linux_amd64.zip \
      && python3 -c "import zipfile;zipfile.ZipFile('/tmp/vault.zip').extractall('/tmp')" && chmod +x /tmp/vault )
  fi
  cat > /tmp/bench/vault.hcl <<HCL
storage "file" { path = "${TEST_ROOT}/data/vault" }
listener "tcp" { address = "127.0.0.1:18200" tls_disable = 1 }
disable_mlock = true
ui = false
HCL
  setsid nohup "${VAULT_BIN}" server -config=/tmp/bench/vault.hcl >"${TEST_ROOT}/logs/vault.log" 2>&1 </dev/null &
  disown
  sleep 4
fi
export VAULT_ADDR=http://127.0.0.1:18200
if ! "${VAULT_BIN}" status 2>/dev/null | grep -q 'Initialized.*true'; then
  "${VAULT_BIN}" operator init -key-shares=1 -key-threshold=1 -format=json >"${TEST_ROOT}/secrets/vault-init.json" 2>&1
  python3 - <<PY
import json
d=json.load(open('${TEST_ROOT}/secrets/vault-init.json'))
open('${TEST_ROOT}/secrets/vault-unseal.key','w').write(d['unseal_keys_b64'][0])
open('${TEST_ROOT}/secrets/vault-root.token','w').write(d['root_token'])
PY
fi
# Correctif banc (RCA 2026-12-15) : un Vault à stockage fichier redémarré revient
# SCELLÉ ; on le descelle à chaque passage, pas seulement à l'initialisation.
if "${VAULT_BIN}" status 2>/dev/null | grep -q 'Sealed.*true'; then
  "${VAULT_BIN}" operator unseal "$(cat "${TEST_ROOT}/secrets/vault-unseal.key")" >/dev/null 2>&1
fi
# Correctif banc (RCA 2026-12-15) : le jeton DOIT être exporté AVANT l'activation
# des montages. Auparavant `secrets enable` s'exécutait sans jeton (403 muet), les
# montages KV v2 et Transit manquaient, et le service ne chargeait aucun paramètre.
export VAULT_TOKEN="$(cat "${TEST_ROOT}/secrets/vault-root.token")"
"${VAULT_BIN}" secrets list 2>/dev/null | grep -q '^secret/' \
  || "${VAULT_BIN}" secrets enable -path=secret -version=2 kv >/dev/null 2>&1
"${VAULT_BIN}" secrets list 2>/dev/null | grep -q '^transit/' \
  || "${VAULT_BIN}" secrets enable transit >/dev/null 2>&1
cp "${TEST_ROOT}/secrets/vault-root.token" "${TEST_ROOT}/secrets/int01-vault.token"
chmod 600 "${TEST_ROOT}/secrets/"*.token "${TEST_ROOT}/secrets/vault-unseal.key" 2>/dev/null  # jetons : propriétaire seul
for key in int01-audit-integrity obs01-audit-integrity; do
  "${VAULT_BIN}" read "transit/keys/${key}" >/dev/null 2>&1 || "${VAULT_BIN}" write -f "transit/keys/${key}" >/dev/null 2>&1
done

# Secrets de banc INT-01 (Keycloak M2M + connecteur simulé) : GÉNÉRÉS au premier
# banc (aléatoires, 192 bits), conservés hors dépôt en mode 600, réutilisés
# ensuite. Plus aucune valeur littérale dans le dépôt (Phase 4, point 2.7).
SECRETS_INT01="${TEST_ROOT}/secrets/int01-banc.json"
python3 - "${SECRETS_INT01}" <<'PY'
import json, os, secrets, sys
chemin = sys.argv[1]
if not os.path.exists(chemin):
    valeurs = {cle: secrets.token_hex(24) for cle in ('service', 'audit', 'erp')}
    descripteur = os.open(chemin, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descripteur, 'w') as f:
        json.dump(valeurs, f)
os.chmod(chemin, 0o600)  # propriétaire seul
print('[bench] secrets INT-01 : prêts (valeurs non affichées)')
PY

# Secrets et paramètres KV v2 (valeurs de BANC uniquement).
python3 - <<PY
import json, urllib.request
tok = open('${TEST_ROOT}/secrets/vault-root.token').read().strip()
banc = json.load(open('${SECRETS_INT01}'))
def put(path, data):
    req = urllib.request.Request(f"http://127.0.0.1:18200/v1/secret/data/{path}",
        data=json.dumps({"data": data}).encode(), method='POST',
        headers={'X-Vault-Token': tok, 'Content-Type': 'application/json'})
    urllib.request.urlopen(req).read()
put('core/int-01/connectors/erp-legacy/credentials', {'username': 'erp-svc', 'password': banc['erp']})
put('core/int-01/audit/client-credentials', {'clientId': 'core-int-01-audit', 'clientSecret': banc['audit']})
params = json.load(open('${RACINE}/infra/config/81-parameters.json'))
liste = params['parameters'] if isinstance(params, dict) else params
data = {}
for p in liste:
    v = p.get('value') if p.get('value') is not None else p.get('default')
    if v is not None: data[p['key']] = v
put('core/config/parameters', data)
print('[bench] paramètres Vault :', len(data))
PY

# ─────────────────────────── Keycloak ───────────────────────────
if ! curl -s -o /dev/null --max-time 3 http://127.0.0.1:18080/realms/master; then
  log "démarrage Keycloak :18080"
  if [ ! -d "${KEYCLOAK_HOME}" ]; then
    mkdir -p /home/user/bench
    ( cd /home/user/bench && curl -sSL -o kc.tar.gz \
        https://github.com/keycloak/keycloak/releases/download/26.0.7/keycloak-26.0.7.tar.gz \
      && tar xzf kc.tar.gz && rm kc.tar.gz )
  fi
  # Écoute sur la boucle locale SEULEMENT (Keycloak de banc, admin de banc) : comme
  # Vault (127.0.0.1:18200) et PostgreSQL (127.0.0.1:55433), jamais sur le réseau.
  ( cd "${KEYCLOAK_HOME}" && JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 PATH=/usr/lib/jvm/java-21-openjdk-amd64/bin:$PATH \
    KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD=admin-test-only \
    JAVA_OPTS="${KC_JAVA_OPTS:--Xms24m -Xmx192m -XX:MaxMetaspaceSize=128m -XX:+UseSerialGC -XX:MaxDirectMemorySize=16m -XX:ReservedCodeCacheSize=32m}" \
    setsid nohup ./bin/kc.sh start-dev --http-port=18080 --hostname-strict=false --http-host=127.0.0.1 \
    >"${TEST_ROOT}/logs/keycloak.log" 2>&1 </dev/null & )
  for _ in $(seq 1 60); do
    curl -s -o /dev/null --max-time 3 http://127.0.0.1:18080/realms/master && break
    sleep 3
  done
fi

# Realm, scopes et clients M2M.
python3 - <<'PY'
import json, urllib.request, urllib.parse, urllib.error
KC='http://127.0.0.1:18080'
def req(method, path, data=None, token=None):
    h={'Content-Type':'application/json'}
    if token: h['Authorization']='Bearer '+token
    r=urllib.request.Request(KC+path, data=json.dumps(data).encode() if data is not None else None, method=method, headers=h)
    try:
        with urllib.request.urlopen(r) as resp:
            b=resp.read().decode(); return resp.status, (json.loads(b) if b.strip() else None)
    except urllib.error.HTTPError as e:
        return e.code, None
d=urllib.parse.urlencode({'grant_type':'password','client_id':'admin-cli','username':'admin','password':'admin-test-only'}).encode()
tok=json.load(urllib.request.urlopen(urllib.request.Request(KC+'/realms/master/protocol/openid-connect/token',data=d,
    headers={'Content-Type':'application/x-www-form-urlencoded'})))['access_token']
req('POST','/admin/realms',{'realm':'agrikonnect-test','enabled':True,'sslRequired':'none'},tok)
existants={x['name']:x for x in (req('GET','/admin/realms/agrikonnect-test/client-scopes',token=tok)[1] or [])}
for nom in ['core_int_01.read','core_int_01.write','core_int_01.operate','core_obs_01.ingest']:
    if nom not in existants:
        s,_=req('POST','/admin/realms/agrikonnect-test/client-scopes',
                {'name':nom,'protocol':'openid-connect','attributes':{'include.in.token.scope':'true','display.on.consent.screen':'false'}},tok)
        print('[bench] scope',nom,s)
existants={x['name']:x for x in (req('GET','/admin/realms/agrikonnect-test/client-scopes',token=tok)[1] or [])}
clients={}
banc=json.load(open('/tmp/agrikonnect-core-mesh-test/secrets/int01-banc.json'))
for cid, secret in [('core-int-01-service',banc['service']),('core-int-01-audit',banc['audit'])]:
    s,_=req('POST','/admin/realms/agrikonnect-test/clients',
            {'clientId':cid,'enabled':True,'serviceAccountsEnabled':True,'publicClient':False,
             'standardFlowEnabled':False,'directAccessGrantsEnabled':False,'secret':secret,
             'attributes':{'access.token.lifespan':'300'}},tok)
    lst=req('GET',f'/admin/realms/agrikonnect-test/clients?clientId={cid}',token=tok)[1]
    clients[cid]=lst[0]['id']
    # Client déjà présent (Keycloak conservé entre deux bancs) : secret réaligné.
    rep=req('GET',f"/admin/realms/agrikonnect-test/clients/{clients[cid]}",token=tok)[1]
    rep['secret']=secret
    req('PUT',f"/admin/realms/agrikonnect-test/clients/{clients[cid]}",rep,tok)
    print('[bench] client',cid,s)
for nom in ['core_int_01.read','core_int_01.write','core_int_01.operate']:
    req('PUT',f"/admin/realms/agrikonnect-test/clients/{clients['core-int-01-service']}/default-client-scopes/{existants[nom]['id']}",token=tok)
req('PUT',f"/admin/realms/agrikonnect-test/clients/{clients['core-int-01-audit']}/default-client-scopes/{existants['core_obs_01.ingest']['id']}",token=tok)
# Zéro confiance (2026-12-15) : chaque jeton porte l'audience de SON destinataire.
# Auparavant les deux clients n'avaient que l'audience générique `account`, que
# l'OBS commune (audience core-obs-01, comme pour les 7 autres services) refuse.
for cid, aud in [('core-int-01-service','core-int-01'),('core-int-01-audit','core-obs-01')]:
    s,_=req('POST',f"/admin/realms/agrikonnect-test/clients/{clients[cid]}/protocol-mappers/models",
            {'name':f'audience-{aud}','protocol':'openid-connect','protocolMapper':'oidc-audience-mapper',
             'config':{'included.custom.audience':aud,'id.token.claim':'false','access.token.claim':'true'}},tok)
    print('[bench] audience',cid,'->',aud,s)
json.dump({'core-int-01-service':banc['service'],'core-int-01-audit':banc['audit']},
          open('/tmp/agrikonnect-core-mesh-test/secrets/int01-m2m-client.json','w'))
import os
os.chmod('/tmp/agrikonnect-core-mesh-test/secrets/int01-m2m-client.json', 0o600)  # secrets clients : propriétaire seul
print('[bench] Keycloak prêt')
PY

# ─────────────────────────── runtimes ───────────────────────────
python3 - <<PY
import json
TR='${TEST_ROOT}'
# Mots de passe lus à la source unique (Q20-C), jamais écrits en dur.
MDP_INT01 = json.load(open(f'{TR}/secrets/int-01-db-passwords.json'))
MDP_OBS = json.load(open(f'{TR}/secrets/db-passwords.json'))
commun = {
  "environment":"TEST_ETAPE_D","serviceVersion":"1.0.0","logLevel":"INFO","dataClassification":"CONFIDENTIEL",
  "vault":{"address":"http://127.0.0.1:18200","tokenFile":f"{TR}/secrets/int01-vault.token","kvMount":"secret",
           "configSecretPath":"core/config/parameters","requestTimeoutMs":5000},
  "redis":{"host":"127.0.0.1","port":56380,"stream":"core-mesh.integration.execution.v1"},
  "otel":{"samplingRatio":0.0}
}
oidc = {"issuer":"http://127.0.0.1:18080/realms/agrikonnect-test",
        "jwksUri":"http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/certs",
        "audience":"core-int-01","allowedClientIds":["core-int-01-service"],
        "allowedAlgorithms":["RS256"],"allowedTokenTypes":["Bearer"],
        "clockToleranceSeconds":30,"jwksCacheMaxAgeMs":300000}
int01 = {**commun, "serviceName":"core-int-01","httpPort":13030,
  "database":{"host":"127.0.0.1","port":55433,"database":"AGRIKONNECT_DB_02","schema":"core_external_integration",
              "user":"core_int_01_runtime","password":MDP_INT01["runtime"],"poolMin":1,"poolMax":6,
              "connectionTimeoutMs":5000,"statementTimeoutMs":15000,"applicationName":"core-int-01"},
  "oidc":oidc,
  "audit":{"transitKeyName":"int01-audit-integrity","keyReference":"transit/keys/int01-audit-integrity",
           "checkerReference":"transit/keys/int01-audit-integrity","proofDirectory":f"{TR}/evidence/audit",
           "anchorCopyDirectories":[],"batchPeriodParameter":"core.audit.batch_period"},
  "auditSigningKey":"int01-audit-integrity",
  "auditEndpoint":"http://127.0.0.1:13001",
  "auditClient":{"clientId":"core-int-01-audit","scope":"core_obs_01.ingest",
                 "credentialPath":"core/int-01/audit/client-credentials"}}
obs = {**commun, "serviceName":"core-obs-01","httpPort":13001,
  "database":{"host":"127.0.0.1","port":55433,"database":"AGRIKONNECT_DB_OBS","schema":"core_audit_event",
              "user":"core_obs_01_runtime","password":MDP_OBS["runtime"],"poolMin":1,"poolMax":5,
              "connectionTimeoutMs":5000,"statementTimeoutMs":15000,"applicationName":"core-obs-01"},
  # OBS isolée (banc INT-01 seul) : audience de l OBS, client d audit INT-01 uniquement.
  "oidc":{**oidc,"audience":"core-obs-01","allowedClientIds":["core-int-01-audit"]},
  "audit":{"transitKeyName":"obs01-audit-integrity","keyReference":"transit/keys/obs01-audit-integrity",
           "checkerReference":"transit/keys/obs01-audit-integrity","proofDirectory":f"{TR}/evidence/audit-obs",
           "anchorCopyDirectories":[],"batchPeriodParameter":"core.audit.batch_period"}}
import os
for chemin, contenu in ((f'{TR}/runtime-core-int-01.json', int01), (f'{TR}/runtime-core-obs-01.json', obs)):
    json.dump(contenu, open(chemin, 'w'), indent=2)
    os.chmod(chemin, 0o600)  # contient un mot de passe de rôle
print('[bench] runtimes écrits')

# Unification CORE-MESH (2026-12-15) : si le runtime OBS de référence existe
# (banc complet, base AGRIKONNECT_DB_OBS), on y déclare le client d'audit
# d'INT-01. Une seule instance CORE-OBS-01 sert alors les huit services.
import os
ref = f'{TR}/runtime-settings.json'
if os.path.exists(ref):
    r = json.load(open(ref))
    admis = r['oidc']['allowedClientIds']
    if 'core-int-01-audit' not in admis:
        admis.append('core-int-01-audit')
        json.dump(r, open(ref, 'w'), indent=2)
    os.chmod(ref, 0o600)
    print('[bench] client core-int-01-audit déclaré dans l’OBS commune')
PY

# ─────────────────────────── services ───────────────────────────
if ! curl -s -o /dev/null --max-time 3 http://127.0.0.1:13001/health/live; then
  log "démarrage CORE-OBS-01 :13001"
  ( cd "${RACINE}/services/core-obs-01" && \
    CORE_RUNTIME_FILE="${TEST_ROOT}/runtime-core-obs-01.json" \
    CORE_KEY_USAGES_FILE="${RACINE}/infra/config/33-key-usages.json" \
    setsid nohup node dist/main.js >"${TEST_ROOT}/logs/obs01.log" 2>&1 </dev/null & )
  for _ in $(seq 1 40); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:13001/health/live && break; sleep 2; done
fi

log "banc prêt"
"${PSQL[@]}" -d AGRIKONNECT_DB_02 -Atc "select 'DB_02 tables: '||count(*) from pg_tables where schemaname='core_external_integration'"
"${PSQL[@]}" -d AGRIKONNECT_DB_02 -Atc "select 'migrations: '||count(*) from core_external_integration.technical_schema_migration"
curl -s --max-time 3 http://127.0.0.1:13001/health/live -w ' OBS:%{http_code}\n' || true
