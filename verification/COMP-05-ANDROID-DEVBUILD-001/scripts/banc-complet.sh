#!/usr/bin/env bash
# =============================================================================
# Banc réel complet CORE-MESH — orchestration de la procédure documentée
# (CORE-LOT6-R1-EVIDENCE-001 §8) étendue aux Lots 6 (PAY-01), 7 (PAY-02) et 8 (INT-01).
# Aucun mock : PostgreSQL 17, Vault KV v2 + Transit, Redis, Keycloak, CORE-OBS-01.
# Les secrets de banc restent sous TEST_ROOT (/tmp), jamais dans le dépôt.
# Usage : bash banc-complet.sh [services...]   (défaut : les 8)
# =============================================================================
set -uo pipefail
export TEST_ROOT=/tmp/agrikonnect-core-mesh-test
RUN="$HOME/coremesh-run"
LOG=/mnt/c/Users/ASUS/AppData/Local/Temp/claude/s/334714143819/scratchpad/banc-complet.log
PSQL=(/usr/lib/postgresql/17/bin/psql -h 127.0.0.1 -p 55433 -U postgres -X -q)
# Hôte WSL de 5 Go : Keycloak reçoit une mémoire réaliste (les défauts visaient 2 Go
# et épuisaient Metaspace en fin de série — RCA 2026-12-15).
export KC_JAVA_OPTS="-Xms64m -Xmx512m -XX:MaxMetaspaceSize=256m -XX:+UseSerialGC -XX:MaxDirectMemorySize=32m -XX:ReservedCodeCacheSize=64m"
: > "$LOG"
log(){ echo "[$(date +%T)] $*" | tee -a "$LOG"; }
# Arrête le processus qui écoute sur un port donné (OBS, PAY-01…), quel que soit son nom.
liberer_port(){ local pid; pid=$(ss -ltnpH "sport = :$1" 2>/dev/null | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2); [ -n "$pid" ] && kill "$pid" 2>/dev/null; sleep 1; }
lire_secret(){ python3 -c "import json;print(json.load(open('$TEST_ROOT/secrets/$1'))['$2'])"; }
cd "$RUN" && git pull -q 2>/dev/null; log "commit $(git log --oneline -1)"
# Porte Q20-C : source UNIQUE des mots de passe PostgreSQL (scram-sha-256), PGPASSFILE
# exporté pour psql et les scripts de provisionnement ; URL avec mot de passe pour Prisma.
. infra/scripts/secrets-banc-pg.sh

# 0. Infrastructure (PostgreSQL, Redis, Vault, Keycloak) via le banc INT-01 idempotent.
#    Keycloak est relancé pour prendre la mémoire KC_JAVA_OPTS.
pkill -f "keycloak-26.0.7" 2>/dev/null; sleep 3
bash services/core-int-01/test/helpers/bench-up.sh >>"$LOG" 2>&1 || log "bench-up a signalé une erreur"
export VAULT_ADDR=http://127.0.0.1:18200
export VAULT_TOKEN="$(cat $TEST_ROOT/secrets/vault-root.token)"
# Les scripts de provisionnement lisent VAULT_ROOT_TOKEN (défaut = jeton de dev) : on leur passe le vrai jeton du banc
export VAULT_ROOT_TOKEN="$VAULT_TOKEN"

# 1. Bases neuves (procédure §8) — services arrêtés avant
for port in 13001 13010 13020 13030; do liberer_port $port; done
for db in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
  "${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)" >/dev/null
  "${PSQL[@]}" -d postgres -c "CREATE DATABASE \"$db\"" >/dev/null
done
log "bases neuves créées"

# 2. Provisioning (Vault, Keycloak, rôles et migrations PG) — PAY-01 reconstruit inclus
for p in provision_test_services provision_mdm_01_test_services provision_mdm_02_test_services provision_evt_01_test_services provision_evt_02_test_services provision_pay_01_test_services provision_pay_02_test_services; do
  python3 infra/scripts/$p.py >>"$LOG" 2>&1 && log "OK $p" || log "ÉCHEC $p"
done
# 3a. Migrations OBS (DB_OBS)
OBS_RUNTIME_PASSWORD=$(lire_secret db-passwords.json runtime) OBS_MIGRATOR_PASSWORD=$(lire_secret db-passwords.json migrator) \
DB_NAME=AGRIKONNECT_DB_OBS MIGRATIONS_DIR=core-mesh-etape-d/migrations/obs-01 \
  bash infra/scripts/provision-test-postgres.sh >>"$LOG" 2>&1 && log "OK migrations OBS" || log "ÉCHEC migrations OBS"
# 3b. Migrations + données de référence PAY-01 (DB_01)
PAY1_RUNTIME_PASSWORD=$(lire_secret pay-01-db-passwords.json runtime) PAY1_MIGRATOR_PASSWORD=$(lire_secret pay-01-db-passwords.json migrator) \
MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-01 \
  bash infra/scripts/provision-test-postgres-pay-01.sh >>"$LOG" 2>&1 && log "OK migrations PAY-01" || log "ÉCHEC migrations PAY-01"
# 3c. Migrations PAY-02 (DB_01)
PAY2_RUNTIME_PASSWORD=$(lire_secret pay-02-db-passwords.json runtime) PAY2_MIGRATOR_PASSWORD=$(lire_secret pay-02-db-passwords.json migrator) \
MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-02 \
  bash infra/scripts/provision-test-postgres-pay-02.sh >>"$LOG" 2>&1 && log "OK migrations PAY-02" || log "ÉCHEC migrations PAY-02"
# 3d. Mécanisme hors-ligne COMP-05 : schéma core_offline_sync dans DB_02
umask 077
for n in offsync-runtime offsync-migrator; do [ -s "$TEST_ROOT/secrets/$n.pw" ] || openssl rand -hex 24 > "$TEST_ROOT/secrets/$n.pw"; done
umask 022
OFFSYNC_RUNTIME_PASSWORD="$(cat $TEST_ROOT/secrets/offsync-runtime.pw)" OFFSYNC_MIGRATOR_PASSWORD="$(cat $TEST_ROOT/secrets/offsync-migrator.pw)" \
MIGRATIONS_DIR=core-mesh-etape-d/migrations/offline-sync DB_NAME=AGRIKONNECT_DB_02 \
  bash infra/scripts/provision-test-postgres-offline-sync.sh >>"$LOG" 2>&1 && log "OK migrations OFFLINE-SYNC" || log "ÉCHEC migrations OFFLINE-SYNC"
# 3e. Messagerie COMP-05 : schéma core_communication dans DB_02 (rôles distincts de core_offline_sync)
umask 077
for n in comm-runtime comm-migrator; do [ -s "$TEST_ROOT/secrets/$n.pw" ] || openssl rand -hex 24 > "$TEST_ROOT/secrets/$n.pw"; done
umask 022
COMM_RUNTIME_PASSWORD="$(cat $TEST_ROOT/secrets/comm-runtime.pw)" COMM_MIGRATOR_PASSWORD="$(cat $TEST_ROOT/secrets/comm-migrator.pw)" \
PRISMA_MIGRATIONS_DIR=apps/core-com-01/backend/prisma/migrations \
  bash infra/scripts/provision-test-postgres-core-communication.sh >>"$LOG" 2>&1 && log "OK migrations CORE-COMMUNICATION" || log "ÉCHEC migrations CORE-COMMUNICATION"
# 4. Connecteur Outbox EVT-02 : le script ne produit pas le fichier lu par la suite
#    (écart de la procédure §8) — on génère, on écrit en 0600, puis on provisionne.
umask 077; openssl rand -hex 24 > "$TEST_ROOT/secrets/evt-02-connector-password.txt"; umask 022
CONNECTOR_PASSWORD="$(cat $TEST_ROOT/secrets/evt-02-connector-password.txt)" \
  bash infra/scripts/provision-outbox-connector-evt-02.sh >>"$LOG" 2>&1 && log "OK connecteur EVT-02" || log "ÉCHEC connecteur EVT-02"
# 4b. Infra INT-01 sur bases neuves (rejoue ses migrations DB_02, déclare son client d'audit dans l'OBS commune)
bash services/core-int-01/test/helpers/bench-up.sh >>"$LOG" 2>&1 && log "OK banc INT-01" || log "ÉCHEC banc INT-01"
liberer_port 13001   # le bench-up a pu lancer sa propre OBS : une seule instance doit servir
# 4c. Liens serveur COMP-05 : clé Transit, jeton Vault minimal, KV runtime, client d'audit admis dans OBS
python3 infra/scripts/provision_com_01_test_services.py >>"$LOG" 2>&1 && log "OK provisioning COM-01" || log "ÉCHEC provisioning COM-01"

# 5. CORE-OBS-01 UNIQUE (runtime-settings.json, base DB_OBS, clients d'audit des 8 services)
CORE_RUNTIME_FILE=$TEST_ROOT/runtime-settings.json CORE_KEY_USAGES_FILE=$PWD/infra/config/33-key-usages.json \
  setsid nohup node services/core-obs-01/dist/main.js >"$TEST_ROOT/logs/obs-run.log" 2>&1 </dev/null &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:13001/health/live && break; sleep 1; done
curl -s -o /dev/null -w "OBS live %{http_code}\n" http://127.0.0.1:13001/health/live | tee -a "$LOG"

# 5b. CORE-PAY-01 (processus HTTP réel attendu sur :13010 par sa suite d'intégration)
CORE_RUNTIME_FILE=$TEST_ROOT/runtime-core-pay-01.json CORE_KEY_USAGES_FILE=$PWD/infra/config/33-key-usages.json \
  setsid nohup node services/core-pay-01/dist/main.js >"$TEST_ROOT/logs/pay01-run.log" 2>&1 </dev/null &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:13010/health/ready && break; sleep 1; done
curl -s -o /dev/null -w "PAY-01 ready %{http_code}\n" http://127.0.0.1:13010/health/ready | tee -a "$LOG"

# 6. Tests d'intégration, service par service
SERVICES=("$@"); [ ${#SERVICES[@]} -eq 0 ] && SERVICES=(core-obs-01 core-mdm-01 core-mdm-02 core-evt-01 core-evt-02 core-pay-01 core-pay-02 core-int-01 coremesh-sdk offline-core core-com-links)
for s in "${SERVICES[@]}"; do
  npm run test:integration --workspace=@agrikonnect/$s >"/tmp/integ-$s.log" 2>&1; c=$?
  # Jest écrit « Tests: », node:test écrit « # pass N » / « # fail N ».
  r=$(grep -E "^Tests:" "/tmp/integ-$s.log" | tail -1)
  [ -z "$r" ] && r=$(grep -E "^# (pass|fail) " "/tmp/integ-$s.log" | tr '\n' ' ')
  # Garde-fou anti faux vert : PAY-01 signale « NON exécutée » quand l'infra manque.
  grep -q "suite d’intégration NON exécutée" "/tmp/integ-$s.log" && r="$r [SKIP : infra absente]"
  log "INTEG $s exit=$c ${r:-aucun résultat}"
done
# 7. COMP-05 CORE-COM (application Express/Prisma, dépendances propres) — depuis le clone versionné.
(
  cd apps/core-com-01/backend || exit 1
  [ -d node_modules/.prisma ] || npm ci --no-audit --no-fund >/tmp/comm-npm.log 2>&1 || { echo "ÉCHEC npm ci CORE-COM"; exit 1; }
  # Client Prisma régénéré à chaque passage : le schéma évolue (migrations additives).
  npx prisma generate >/tmp/comm-prisma-generate.log 2>&1 || { echo "ÉCHEC prisma generate CORE-COM"; exit 1; }
  PSQL=/usr/lib/postgresql/17/bin/psql
  $PSQL -h 127.0.0.1 -p 55433 -U postgres -Atqc "SELECT 1 FROM pg_database WHERE datname='AGRIKONNECT_COMM_TEST'" | grep -q 1 \
    || $PSQL -h 127.0.0.1 -p 55433 -U postgres -qc 'CREATE DATABASE "AGRIKONNECT_COMM_TEST"'
  TEST_DATABASE_URL="$(url_superutilisateur AGRIKONNECT_COMM_TEST '?schema=comm_offline_test')"; export TEST_DATABASE_URL
  export DATABASE_URL="$TEST_DATABASE_URL" DIRECT_URL="$TEST_DATABASE_URL"
  export SUPABASE_URL='http://127.0.0.1:9' SUPABASE_ANON_KEY='cle-anon-de-banc-sans-valeur'
  OFFPW="$(cat $TEST_ROOT/secrets/offsync-runtime.pw)"
  export OFFLINE_SYNC_TEST_URL="postgresql://core_offline_sync_runtime:${OFFPW}@127.0.0.1:55433/AGRIKONNECT_DB_02"
  OFFLINE_SYNC_ADMIN_URL="$(url_superutilisateur AGRIKONNECT_DB_02)"; export OFFLINE_SYNC_ADMIN_URL
  # Liens COMP-05 → COMP-01 : réglages (sans secret) et lecture des preuves OBS.
  export CORE_COM_LINKS_RUNTIME="$TEST_ROOT/runtime-core-com-01.json"
  OBS_ADMIN_URL="$(url_superutilisateur AGRIKONNECT_DB_OBS)"; export OBS_ADMIN_URL
  for etape in check check:contracts test test:e2e test:db:prepare test:db; do
    npm run "$etape" >"/tmp/comm-$etape.log" 2>&1; c=$?
    r=$(grep -E "^# (pass|fail) " "/tmp/comm-$etape.log" | tr '\n' ' ')
    echo "[$(date +%H:%M:%S)] COMM $etape exit=$c $r"
  done
  # Seconde cible : schéma réel core_communication, rôle runtime dédié.
  CPW="$(cat $TEST_ROOT/secrets/comm-runtime.pw)"
  URLC="postgresql://core_communication_runtime:${CPW}@127.0.0.1:55433/AGRIKONNECT_DB_02?schema=core_communication"
  COMM_TEST_TARGET=core_communication TEST_DATABASE_URL="$URLC" DATABASE_URL="$URLC" npm run test:db >/tmp/comm-test-db-core.log 2>&1; c=$?
  echo "[$(date +%H:%M:%S)] COMM test:db[core_communication] exit=$c $(grep -E "^# (pass|fail) " /tmp/comm-test-db-core.log | tr '\n' ' ')"
) 2>&1 | tee -a "$LOG"
log FIN
