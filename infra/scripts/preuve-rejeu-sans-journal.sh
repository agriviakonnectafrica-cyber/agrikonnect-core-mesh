#!/usr/bin/env bash
# Preuve FAIL-CLOSED des exécuteurs de migrations (Phase 1, mission V1-COREMESH).
#
# Pour CHAQUE exécuteur des trois bases (OBS ; DB_01 : MDM-01, MDM-02, PAY-01,
# PAY-02 ; DB_02 : EVT-01, EVT-02, OFFLINE-SYNC, CORE-COMMUNICATION), sur des bases
# JETABLES (jamais les bases du banc) :
#   1. provisionnement à neuf                                    → code 0 ;
#   2. CONFORME : journal vidé, structure intacte, rejeu          → code 0 (rattrapé
#      ou refus explicite pour les exécuteurs qui rejouent fichier par fichier :
#      voir colonne « attendu ») ;
#   3. CORROMPU : journal vidé puis un index supprimé, rejeu      → code ≠ 0 et
#      aucune ligne écrite au journal.
# Les mots de passe sont lus dans $TEST_ROOT/secrets et transmis par l'environnement,
# jamais affichés. Les bases jetables sont supprimées à la fin.
set -uo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${TEST_ROOT:=/tmp/agrikonnect-core-mesh-test}"
case "$PGHOST:$PGPORT" in
  127.0.0.1:55433|localhost:55433) ;;
  *) echo "Refus : banc local uniquement (127.0.0.1:55433)." >&2; exit 2 ;;
esac
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RACINE="$(cd "$ICI/../.." && pwd)"
cd "$RACINE"
P=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -At)
ok=0; ko=0
pass(){ echo "PASS $*"; ok=$((ok+1)); }
fail(){ echo "FAIL $*"; ko=$((ko+1)); }
sec() { python3 -c "import json,sys;print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$TEST_ROOT/secrets/$1" "$2"; }
pw()  { cat "$TEST_ROOT/secrets/$1"; }
mkdir -p /tmp/coremesh-banc "$TEST_ROOT/logs"

# Paramètre non secret de MDM-01, relu dans la configuration du rôle sur le banc.
PROFONDEUR=$("${P[@]}" -d postgres -c "SELECT split_part(c, '=', 2) FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole, unnest(s.setconfig) c WHERE r.rolname='core_mdm_01_runtime' AND c LIKE 'app.mdm_hierarchy_max_depth=%' LIMIT 1")

# Lance un exécuteur sur une base jetable, avec SON environnement.
lancer() { # clé, base
  local k=$1 b=$2 log=/tmp/coremesh-banc/rejeu-$1.log
  case "$k" in
    obs)     env OBS_RUNTIME_PASSWORD="$(sec db-passwords.json runtime)" OBS_MIGRATOR_PASSWORD="$(sec db-passwords.json migrator)" \
               DB_NAME="$b" MIGRATIONS_DIR=core-mesh-etape-d/migrations/obs-01 bash infra/scripts/provision-test-postgres.sh ;;
    mdm-01)  env MDM_RUNTIME_PASSWORD="$(sec mdm-01-db-passwords.json runtime)" MDM_MIGRATOR_PASSWORD="$(sec mdm-01-db-passwords.json migrator)" \
               MDM_HIERARCHY_MAX_DEPTH="$PROFONDEUR" TEST_ROOT="$TEST_ROOT" DB_NAME="$b" MIGRATIONS_DIR=infra/sql/mdm-01 bash infra/scripts/provision-test-postgres-mdm-01.sh ;;
    mdm-02)  env MDM2_RUNTIME_PASSWORD="$(sec mdm-02-db-passwords.json runtime)" MDM2_MIGRATOR_PASSWORD="$(sec mdm-02-db-passwords.json migrator)" \
               TEST_ROOT="$TEST_ROOT" DB_NAME="$b" MIGRATIONS_DIR=infra/sql/mdm-02 bash infra/scripts/provision-test-postgres-mdm-02.sh ;;
    evt-01)  env EVT1_RUNTIME_PASSWORD="$(sec evt-01-db-passwords.json runtime)" EVT1_MIGRATOR_PASSWORD="$(sec evt-01-db-passwords.json migrator)" \
               TEST_ROOT="$TEST_ROOT" DB_NAME="$b" MIGRATIONS_DIR=infra/sql/evt-01 bash infra/scripts/provision-test-postgres-evt-01.sh ;;
    evt-02)  env EVT2_RUNTIME_PASSWORD="$(sec evt-02-db-passwords.json runtime)" EVT2_MIGRATOR_PASSWORD="$(sec evt-02-db-passwords.json migrator)" \
               TEST_ROOT="$TEST_ROOT" DB_NAME="$b" MIGRATIONS_DIR=infra/sql/evt-02 bash infra/scripts/provision-test-postgres-evt-02.sh ;;
    pay-01)  env PAY1_RUNTIME_PASSWORD="$(sec pay-01-db-passwords.json runtime)" PAY1_MIGRATOR_PASSWORD="$(sec pay-01-db-passwords.json migrator)" \
               DB_NAME="$b" MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-01 bash infra/scripts/provision-test-postgres-pay-01.sh ;;
    pay-02)  env PAY2_RUNTIME_PASSWORD="$(sec pay-02-db-passwords.json runtime)" PAY2_MIGRATOR_PASSWORD="$(sec pay-02-db-passwords.json migrator)" \
               DB_NAME="$b" MIGRATIONS_DIR=core-mesh-etape-d/migrations/pay-02 bash infra/scripts/provision-test-postgres-pay-02.sh ;;
    offline) env OFFSYNC_RUNTIME_PASSWORD="$(pw offsync-runtime.pw)" OFFSYNC_MIGRATOR_PASSWORD="$(pw offsync-migrator.pw)" \
               DB_NAME="$b" MIGRATIONS_DIR=core-mesh-etape-d/migrations/offline-sync bash infra/scripts/provision-test-postgres-offline-sync.sh ;;
    comm)    env COMM_RUNTIME_PASSWORD="$(pw comm-runtime.pw)" COMM_MIGRATOR_PASSWORD="$(pw comm-migrator.pw)" \
               DB_NAME="$b" PRISMA_MIGRATIONS_DIR=apps/core-com-01/backend/prisma/migrations bash infra/scripts/provision-test-postgres-core-communication.sh ;;
  esac >"$log" 2>&1
}
schema_de() { case "$1" in obs) echo core_audit_event;; mdm-01) echo core_reference_data;; mdm-02) echo core_identifier_mapping;;
  evt-01) echo core_event_registry;; evt-02) echo core_event_relay;; pay-01) echo core_payment_connector;;
  pay-02) echo core_payment_webhook;; offline) echo core_offline_sync;; comm) echo core_communication;; esac; }
lignes_journal() { "${P[@]}" -d "$1" -c "SELECT count(*) FROM $2.technical_schema_migration" 2>/dev/null || echo "?"; }
vider_journal() { "${P[@]}" -d "$1" -c "SET session_replication_role = replica; DELETE FROM $2.technical_schema_migration;" 2>/dev/null; }
empreinte() { "${PSQL%/psql}/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$1" --schema-only --no-comments -n "$2" 2>/dev/null \
  | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -c1-16; }
nouvelle_base() { "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)"; "${P[@]}" -d postgres -c "CREATE DATABASE \"$1\" OWNER postgres"; }

for k in obs mdm-01 mdm-02 pay-01 pay-02 evt-01 evt-02 offline comm; do
  s=$(schema_de "$k"); b="AGRIKONNECT_PREUVE_SOCLE_${k//-/_}"
  b=${b^^}
  # 1. À neuf.
  nouvelle_base "$b"; lancer "$k" "$b"; c=$?
  f0=$(empreinte "$b" "$s")
  [ "$c" = "0" ] && pass "$k : provisionnement à neuf (code 0, journal $(lignes_journal "$b" "$s"))" \
    || { fail "$k : provisionnement à neuf en échec (code $c, voir /tmp/coremesh-banc/rejeu-$k.log)"; "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$b\" WITH (FORCE)"; continue; }
  # 2. Conforme sans journal : jamais d'échec silencieux ni d'écriture non vérifiée.
  vider_journal "$b" "$s"; lancer "$k" "$b"; c=$?; n=$(lignes_journal "$b" "$s")
  if [ "$c" = "0" ]; then pass "$k : socle conforme sans journal accepté après comparaison de structure (code 0, journal $n)"
  else
    # Exécuteurs « fichier par fichier » (offline, comm) : la réapplication échoue
    # sur les objets existants, transaction annulée, journal inchangé = fail-closed.
    [ "$n" = "0" ] && pass "$k : socle sans journal refusé sans écriture (code $c, journal $n)" \
      || fail "$k : socle sans journal, code $c mais journal $n"
  fi
  # 3. Corrompu : un index secondaire supprimé, journal vidé.
  vider_journal "$b" "$s"
  idx=$("${P[@]}" -d "$b" -c "SELECT indexname FROM pg_indexes WHERE schemaname='$s' AND indexname NOT IN (SELECT conname FROM pg_constraint) ORDER BY 1 LIMIT 1")
  if [ -z "$idx" ]; then fail "$k : aucun index secondaire à supprimer pour simuler la corruption"
  else
    "${P[@]}" -d "$b" -c "DROP INDEX $s.\"$idx\""
    lancer "$k" "$b"; c=$?; n=$(lignes_journal "$b" "$s"); f3=$(empreinte "$b" "$s")
    # Deux issues sûres : refus sans écriture, OU réparation réelle (migration
    # rejouable « IF NOT EXISTS ») prouvée par une structure identique à l'installation neuve.
    if [ "$c" != "0" ] && [ "$n" = "0" ]; then pass "$k : socle corrompu (index $idx supprimé) refusé (code $c, journal $n)"
    elif [ "$c" = "0" ] && [ "$f3" = "$f0" ]; then pass "$k : socle corrompu (index $idx supprimé) RÉPARÉ par rejeu, structure = installation neuve ($f0)"
    else fail "$k : socle corrompu ACCEPTÉ sans réparation (code $c, journal $n, structure $f3 ≠ $f0)"; fi
  fi
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$b\" WITH (FORCE)"
done
echo "== Bilan rejeu sans journal : $ok PASS, $ko FAIL"
[ "$ko" -eq 0 ]
