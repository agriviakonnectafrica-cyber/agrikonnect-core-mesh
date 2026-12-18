#!/usr/bin/env bash
# Preuve d'isolation SQL CORE-MESH (Phase 1, mission V1-COREMESH), sur base RÉELLE.
#
# Trois familles de contrôles, chacun PASS/FAIL :
#   A. Contrôles POSITIFS : chaque rôle se connecte à SA base et lit SON schéma
#      (sans eux, un refus pourrait venir d'une connexion cassée : faux vert).
#   B. Tests NÉGATIFS : connexion à une autre base, lecture/écriture d'un autre
#      schéma, DDL, tables temporaires → l'erreur DOIT contenir « permission denied »
#      ou « must be owner ».
#   C. Catalogue : zéro clé étrangère inter-schémas, aucun rôle applicatif
#      privilégié, droits de connexion = matrice infra/config/acces-bases.json,
#      aucun schéma d'audit hors de AGRIKONNECT_DB_OBS.
# Sortie : une ligne par contrôle, puis un bilan ; code 1 au moindre FAIL.
#
# Authentification (porte Q20-C) : le banc est en scram-sha-256. Chaque rôle se
# connecte avec SON mot de passe, lu dans les fichiers du banc (`$TEST_ROOT/secrets`)
# et rangé dans un fichier libpq DÉRIVÉ (mode 600, jamais versionné, jamais affiché).
# `-w` : jamais de saisie interactive (un mot de passe manquant échoue, il ne bloque pas).
# Les refus prouvés ici restent des refus d'AUTORISATION (privilèges) : la connexion
# du rôle est d'abord prouvée par les contrôles positifs (famille A).
set -uo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${ACCES_BASES:=$ICI/../config/acces-bases.json}"
ok=0; ko=0
# Fichier libpq dérivé : superutilisateur + rôles runtime (helper partagé du banc).
. "$ICI/secrets-banc-pg.sh"
PGPASS_ROLES="${TEST_ROOT}/secrets/pgpass-isolation"
pgpass_avec_runtimes "${PGPASS_ROLES}"
export PGPASSFILE="${PGPASS_ROLES}"
trap 'rm -f "${PGPASS_ROLES}"' EXIT
pass(){ echo "PASS $*"; ok=$((ok+1)); }
fail(){ echo "FAIL $*"; ko=$((ko+1)); }

# Exécute une requête sous un rôle donné ; renvoie le texte d'erreur éventuel.
sous() { "$PSQL" -w -h "$PGHOST" -p "$PGPORT" -U "$1" -d "$2" -X -q -At -v ON_ERROR_STOP=1 -c "$3" 2>&1 >/dev/null; }
admin() { "$PSQL" -w -h "$PGHOST" -p "$PGPORT" -U postgres -d "$1" -X -q -At -c "$2"; }

attendu_ok() {   # libellé rôle base requête
  local e; e=$(sous "$2" "$3" "$4"); [ -z "$e" ] && pass "$1" || fail "$1 : ${e%%$'\n'*}"
}
attendu_refus() { # libellé rôle base requête
  local e; e=$(sous "$2" "$3" "$4")
  if echo "$e" | grep -qiE "permission denied|must be owner"; then pass "$1 (refusé : ${e##*ERROR:  })"
  elif [ -z "$e" ]; then fail "$1 : ACCEPTÉ"
  else fail "$1 : erreur inattendue ${e%%$'\n'*}"; fi
}

DB1=AGRIKONNECT_DB_01; DB2=AGRIKONNECT_DB_02; OBS=AGRIKONNECT_DB_OBS
COMM=core_communication_runtime; OFF=core_offline_sync_runtime; OBSR=core_obs_01_runtime
PAY=core_pay_01_runtime; MDM=core_mdm_01_runtime; INT=core_int_01_runtime

echo "== A. Contrôles positifs (chaque rôle chez lui)"
attendu_ok "COMM lit core_communication.messages"            $COMM $DB2 "SELECT count(*) FROM core_communication.messages"
# Le runtime hors ligne n'a AUCUN droit direct sur les tables : il passe par des fonctions
# (SECURITY DEFINER) ; le contrôle positif porte donc sur l'usage de son schéma.
attendu_ok "OFFLINE voit son schéma core_offline_sync (USAGE)" $OFF $DB2 "SELECT 1 WHERE has_schema_privilege('core_offline_sync','USAGE')"
attendu_refus "OFFLINE lit directement sync_operation_receipt (fonctions seules)" $OFF $DB2 "SELECT 1 FROM core_offline_sync.sync_operation_receipt LIMIT 1"
attendu_ok "OBS se connecte à DB_OBS et voit son schéma"      $OBSR $OBS "SELECT count(*) FROM pg_namespace WHERE nspname='core_audit_event'"
attendu_ok "PAY-01 se connecte à DB_01"                       $PAY $DB1 "SELECT 1"
attendu_ok "INT-01 se connecte à DB_02"                       $INT $DB2 "SELECT 1"

echo "== B1. Connexion à une base qui n'est pas la sienne"
attendu_refus "COMM → DB_OBS"    $COMM $OBS "SELECT 1"
attendu_refus "COMM → DB_01"     $COMM $DB1 "SELECT 1"
attendu_refus "OFFLINE → DB_OBS" $OFF  $OBS "SELECT 1"
attendu_refus "OBS → DB_02"      $OBSR $DB2 "SELECT 1"
attendu_refus "OBS → DB_01"      $OBSR $DB1 "SELECT 1"
attendu_refus "PAY-01 → DB_02"   $PAY  $DB2 "SELECT 1"
attendu_refus "PAY-01 → DB_OBS"  $PAY  $OBS "SELECT 1"
attendu_refus "MDM-01 → DB_OBS"  $MDM  $OBS "SELECT 1"

echo "== B2. Autre schéma dans la même base"
attendu_refus "COMM lit core_offline_sync"            $COMM $DB2 "SELECT 1 FROM core_offline_sync.sync_operation_receipt LIMIT 1"
attendu_refus "COMM écrit dans core_offline_sync"     $COMM $DB2 "DELETE FROM core_offline_sync.sync_operation_receipt"
attendu_refus "OFFLINE lit core_communication"        $OFF  $DB2 "SELECT 1 FROM core_communication.messages LIMIT 1"
attendu_refus "OFFLINE écrit dans core_communication" $OFF  $DB2 "DELETE FROM core_communication.messages"
attendu_refus "COMM lit core_external_integration"    $COMM $DB2 "SELECT 1 FROM core_external_integration.integration_definition LIMIT 1"
attendu_refus "COMM lit l'état du relais EVT-02"      $COMM $DB2 "SELECT 1 FROM core_event_relay.event_relay_job LIMIT 1"
attendu_refus "INT-01 lit core_communication"         $INT  $DB2 "SELECT 1 FROM core_communication.messages LIMIT 1"
attendu_refus "PAY-01 lit core_reference_data (MDM)"  $PAY  $DB1 "SELECT 1 FROM core_reference_data.technical_outbox_event LIMIT 1"
attendu_refus "MDM-01 lit core_payment_connector"     $MDM  $DB1 "SELECT 1 FROM core_payment_connector.technical_outbox_event LIMIT 1"

echo "== B3. DDL et tables temporaires"
attendu_refus "COMM crée une table dans son schéma (runtime)"  $COMM $DB2 "CREATE TABLE core_communication.intrus (x int)"
attendu_refus "COMM supprime messages (non propriétaire)"     $COMM $DB2 "DROP TABLE core_communication.messages"
attendu_refus "COMM crée une table temporaire"                $COMM $DB2 "CREATE TEMP TABLE t_intrus (x int)"
attendu_refus "OFFLINE crée une table dans core_communication" $OFF $DB2 "CREATE TABLE core_communication.intrus (x int)"
attendu_refus "COMM crée un objet dans public"                $COMM $DB2 "CREATE TABLE public.intrus (x int)"

echo "== B4. Objets dans public (chaque rôle d'exécution, dans sa base)"
for paire in "$OFF $DB2" "$INT $DB2" "core_evt_01_runtime $DB2" "core_evt_02_runtime $DB2" "$PAY $DB1" "$MDM $DB1" "core_pay_02_runtime $DB1" "core_mdm_02_runtime $DB1" "$OBSR $OBS"; do
  set -- $paire
  attendu_refus "$1 crée un objet dans public ($2)" "$1" "$2" "CREATE TABLE public.intrus (x int)"
done

echo "== B5. Journaux de migrations : aucun rôle d'exécution ne les modifie"
# Rôle d'exécution, base, schéma dont il est le « propriétaire fonctionnel ».
for triplet in "$COMM $DB2 core_communication" "$OFF $DB2 core_offline_sync" "$INT $DB2 core_external_integration" \
               "core_evt_01_runtime $DB2 core_event_registry" "core_evt_02_runtime $DB2 core_event_relay" \
               "$PAY $DB1 core_payment_connector" "core_pay_02_runtime $DB1 core_payment_webhook" \
               "$MDM $DB1 core_reference_data" "core_mdm_02_runtime $DB1 core_identifier_mapping" "$OBSR $OBS core_audit_event"; do
  set -- $triplet
  attendu_refus "$1 supprime le journal $3"  "$1" "$2" "DELETE FROM $3.technical_schema_migration"
  # Colonnes communes à tous les journaux (le journal COMP-05 n'a que version,
  # checksum_sha256, applied_at, applied_by) : la requête doit échouer sur le DROIT,
  # pas sur une colonne inconnue, sinon le contrôle ne prouverait rien.
  attendu_refus "$1 modifie le journal $3"   "$1" "$2" "UPDATE $3.technical_schema_migration SET applied_by = 'intrus'"
  attendu_refus "$1 insère dans le journal $3" "$1" "$2" "INSERT INTO $3.technical_schema_migration (version) VALUES ('intrus')"
  attendu_refus "$1 vide le journal $3"      "$1" "$2" "TRUNCATE $3.technical_schema_migration"
done

echo "== C. Catalogue"
# La base de test AGRIKONNECT_COMM_TEST ne doit apparaître que dans des scripts de banc
# LOCAL (dossier verification/) : jamais dans une application, une config ou l'infra.
RACINE="$(cd "$ICI/../.." && pwd)"
hors_test=$(cd "$RACINE" && git grep -l "AGRIKONNECT_COMM_TEST" -- . ':!verification/' ':!infra/scripts/preuve-isolation-sql.sh' 2>/dev/null)
[ -z "$hors_test" ] && pass "AGRIKONNECT_COMM_TEST absente de tout fichier hors banc local (verification/)" \
  || fail "AGRIKONNECT_COMM_TEST référencée hors banc local : $hors_test"
for db in $DB1 $DB2 $OBS; do
  n=$(admin $db "SELECT count(*) FROM pg_constraint c JOIN pg_class s ON s.oid=c.conrelid JOIN pg_class d ON d.oid=c.confrelid
                 WHERE c.contype='f' AND s.relnamespace <> d.relnamespace")
  [ "$n" = "0" ] && pass "$db : 0 clé étrangère inter-schémas" || fail "$db : $n clé(s) étrangère(s) inter-schémas"
done
priv=$(admin postgres "SELECT string_agg(rolname, ',') FROM pg_roles WHERE rolname LIKE 'core\_%'
                        AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)")
[ -z "$priv" ] && pass "aucun rôle core_* superutilisateur, BYPASSRLS, CREATEROLE, CREATEDB ni REPLICATION" || fail "rôles privilégiés : $priv"
for db in $DB1 $DB2 $OBS; do
  pub=$(admin postgres "SELECT count(*) FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname='$db' AND a.grantee=0")
  [ "$pub" = "0" ] && pass "$db : PUBLIC sans CONNECT ni TEMPORARY" || fail "$db : PUBLIC garde $pub privilège(s)"
  # Tri fait côté shell (LC_ALL=C, comme sorted() de Python) pour comparer à l'identique.
  reel=$(admin postgres "SELECT a.grantee::regrole::text FROM pg_database d, aclexplode(d.datacl) a
                          WHERE d.datname='$db' AND a.privilege_type='CONNECT' AND a.grantee<>0
                            AND NOT (SELECT rolsuper FROM pg_roles WHERE oid=a.grantee)" | LC_ALL=C sort | xargs)
  attendu=$(python3 -c "import json,sys;print(' '.join(sorted(json.load(open(sys.argv[1]))['bases'][sys.argv[2]])))" "$ACCES_BASES" "$db")
  [ "$reel" = "$attendu" ] && pass "$db : droits de connexion = matrice ($(echo $reel | wc -w) rôles)" || fail "$db : connexion réelle [$reel] ≠ matrice [$attendu]"
done
for db in $DB1 $DB2; do
  n=$(admin $db "SELECT count(*) FROM pg_namespace WHERE nspname='core_audit_event'")
  [ "$n" = "0" ] && pass "$db : aucun schéma d'audit (audit uniquement dans DB_OBS)" || fail "$db : schéma core_audit_event présent hors DB_OBS"
done

echo "== Bilan isolation SQL : $ok PASS, $ko FAIL"
[ "$ko" -eq 0 ]
