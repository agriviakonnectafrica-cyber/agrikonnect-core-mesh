#!/usr/bin/env bash
# Preuve FAIL-CLOSED du rattrapage de journal OBS (Phase 1, mission V1-COREMESH).
#
# Le provisionnement OBS (infra/scripts/provision-test-postgres.sh) peut trouver un
# socle déjà migré SANS journal (ancien banc). Il ne doit tamponner le journal que si
# la structure est STRICTEMENT celle de V001..V004. Trois bases jetables :
#   1. CONFORME : V001..V004 appliquées, journal vidé  → code 0, journal = 4 lignes ;
#   2. PARTIEL  : seule V001 appliquée                 → code 3, journal = 0 ligne ;
#   3. CORROMPU : V001..V004 puis un index supprimé    → code 3, journal = 0 ligne.
# Les bases jetables sont supprimées à la fin. Banc local uniquement.
#
# Variables : OBS_RUNTIME_PASSWORD, OBS_MIGRATOR_PASSWORD (transmises au provisionnement,
# jamais affichées), PGHOST, PGPORT, PSQL.
set -uo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
: "${OBS_RUNTIME_PASSWORD:?OBS_RUNTIME_PASSWORD obligatoire}"
: "${OBS_MIGRATOR_PASSWORD:?OBS_MIGRATOR_PASSWORD obligatoire}"
case "$PGHOST:$PGPORT" in
  127.0.0.1:55433|localhost:55433) ;;
  *) echo "Refus : banc local uniquement (127.0.0.1:55433)." >&2; exit 2 ;;
esac
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RACINE="$(cd "$ICI/../.." && pwd)"
MIG="$RACINE/core-mesh-etape-d/migrations/obs-01"
SCH=core_audit_event
P=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -At)
ok=0; ko=0
pass(){ echo "PASS $*"; ok=$((ok+1)); }
fail(){ echo "FAIL $*"; ko=$((ko+1)); }

# Prépare une base jetable avec le schéma OBS et les migrations demandées (sans journal).
preparer() { # base, migrations…
  local b=$1; shift
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$b\" WITH (FORCE)"
  "${P[@]}" -d postgres -c "CREATE DATABASE \"$b\" OWNER postgres"
  "${P[@]}" -d "$b" -c "CREATE SCHEMA $SCH AUTHORIZATION core_obs_01_owner"
  for m in "$@"; do "${P[@]}" -d "$b" -f "$MIG/$m" >/dev/null; done
  # Journal vidé (le déclencheur append-only est contourné par l'administrateur du banc,
  # uniquement sur cette base jetable) pour simuler un socle « sans journal ».
  if [ "$("${P[@]}" -d "$b" -c "SELECT to_regclass('$SCH.technical_schema_migration') IS NOT NULL")" = "t" ]; then
    "${P[@]}" -d "$b" -c "SET session_replication_role = replica; DELETE FROM $SCH.technical_schema_migration;"
  fi
}
# Lance le provisionnement réel sur la base jetable ; renvoie « code journal ».
provisionner() {
  DB_NAME="$1" MIGRATIONS_DIR="$MIG" bash "$ICI/provision-test-postgres.sh" >/tmp/coremesh-banc/rejeu-sans-journal-$1.log 2>&1
  local c=$?
  local n; n=$("${P[@]}" -d "$1" -c "SELECT count(*) FROM $SCH.technical_schema_migration" 2>/dev/null || echo "?")
  echo "$c $n"
}

mkdir -p /tmp/coremesh-banc
V=(V001__expand_baseline.sql V002__expand_addenda.sql V003__expand_validation_and_migration_journal.sql V004__expand_replay_indexes_and_statistics.sql)

B1=AGRIKONNECT_PREUVE_SOCLE_CONFORME; preparer "$B1" "${V[@]}"
read -r c n < <(provisionner "$B1")
[ "$c" = "0" ] && [ "$n" = "4" ] && pass "socle conforme sans journal : rattrapé (code $c, journal $n)" \
  || fail "socle conforme sans journal : code $c, journal $n (attendu 0 / 4)"

B2=AGRIKONNECT_PREUVE_SOCLE_PARTIEL; preparer "$B2" "${V[0]}"
read -r c n < <(provisionner "$B2")
[ "$c" = "3" ] && [ "$n" = "0" ] && pass "socle partiel (V001 seule) : refusé (code $c, journal $n)" \
  || fail "socle partiel : code $c, journal $n (attendu 3 / 0)"

B3=AGRIKONNECT_PREUVE_SOCLE_CORROMPU; preparer "$B3" "${V[@]}"
idx=$("${P[@]}" -d "$B3" -c "SELECT indexname FROM pg_indexes WHERE schemaname='$SCH' AND indexname NOT LIKE 'pk_%' AND indexname NOT LIKE 'uq_%' ORDER BY 1 LIMIT 1")
"${P[@]}" -d "$B3" -c "DROP INDEX $SCH.$idx"
read -r c n < <(provisionner "$B3")
[ "$c" = "3" ] && [ "$n" = "0" ] && pass "socle corrompu (index $idx supprimé) : refusé (code $c, journal $n)" \
  || fail "socle corrompu : code $c, journal $n (attendu 3 / 0)"

for b in "$B1" "$B2" "$B3"; do "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$b\" WITH (FORCE)"; done
echo "== Bilan rejeu sans journal : $ok PASS, $ko FAIL"
[ "$ko" -eq 0 ]
