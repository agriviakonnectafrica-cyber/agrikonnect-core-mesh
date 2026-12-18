#!/usr/bin/env bash
# Répétition de la procédure de sauvegarde / restauration pré-bascule, sur le BANC LOCAL.
# Ne vise JAMAIS la production (hôte et port du banc par défaut, refus sinon).
#
# Pour chaque base CORE-MESH :
#   1. sauvegarde au format personnalisé (pg_dump -Fc), empreinte SHA-256 du fichier ;
#   2. restauration dans une base jetable <base>_RESTAURATION ;
#   3. comparaison : empreinte du schéma et nombre de lignes de chaque table ;
#      la base source doit être NON VIDE (sinon la preuve ne prouve rien) ;
#   4. relance de durcir-acces-bases.sh sur la copie (les droits de CONNEXION d'une
#      base ne sont pas dans un dump), puis comparaison des droits : connexion à la
#      base, PUBLIC, droits sur tables/séquences/fonctions/schémas, et contrôle
#      réel d'un rôle autorisé (accepté) et d'un rôle étranger (refusé) ;
#   5. suppression de la base jetable. Les fichiers de sauvegarde restent sous
#      $SAUVEGARDES (hors dépôt, mode 0700) pour inspection.
# Code 1 au moindre écart.
set -uo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGBIN:=/usr/lib/postgresql/17/bin}"
: "${SAUVEGARDES:=/tmp/coremesh-banc/sauvegardes}"
case "$PGHOST:$PGPORT" in
  127.0.0.1:55433|localhost:55433) ;;
  *) echo "Refus : ce script de répétition ne s'exécute que sur le banc local (127.0.0.1:55433)." >&2; exit 2 ;;
esac
umask 077; mkdir -p "$SAUVEGARDES"
# Authentification scram-sha-256 (porte Q20-C) : superutilisateur + rôles runtime
# (contrôle réel autorisé/étranger) via un fichier libpq dérivé, supprimé à la sortie.
# `-w` : un mot de passe manquant échoue au lieu de bloquer sur une saisie.
ICI_SR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ICI_SR/secrets-banc-pg.sh"
PGPASS_SR="${TEST_ROOT}/secrets/pgpass-sauvegarde"
pgpass_avec_runtimes "${PGPASS_SR}"
export PGPASSFILE="${PGPASS_SR}"
trap 'rm -f "${PGPASS_SR}"' EXIT
P=("$PGBIN/psql" -w -h "$PGHOST" -p "$PGPORT" -U postgres -X -q -At)
ko=0; okn=0

schema_h() { "$PGBIN/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$1" --schema-only --no-comments 2>/dev/null \
  | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -c1-16; }
# Nombre de lignes de chaque table applicative (hors catalogues), trié.
lignes() { "${P[@]}" -d "$1" -c "
  SELECT n.nspname||'.'||c.relname||'='||(xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
   ORDER BY 1" | sha256sum | cut -c1-16; }

ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${ACCES_BASES:=$ICI/../config/acces-bases.json}"
total_lignes() { "${P[@]}" -d "$1" -c "
  SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint),0)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'"; }
lignes_schema() { "${P[@]}" -d "$1" -c "
  SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint),0)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p') AND n.nspname='$2' AND c.relname <> 'technical_schema_migration'"; }
# Droits de connexion d'une base (hors superutilisateurs), triés ; PUBLIC noté « PUBLIC ».
acl_base() { "${P[@]}" -d postgres -c "
  SELECT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END||':'||a.privilege_type
    FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
   WHERE d.datname='$1' AND (a.grantee=0 OR NOT (SELECT rolsuper FROM pg_roles WHERE oid=a.grantee))" | LC_ALL=C sort | xargs; }
# Empreinte des droits sur objets (schémas, tables, séquences, fonctions).
acl_objets() { "${P[@]}" -d "$1" -c "
  SELECT 'n:'||nspname||'='||coalesce(nspacl::text,'') FROM pg_namespace WHERE nspname LIKE 'core\_%'
  UNION ALL SELECT 'c:'||n.nspname||'.'||c.relname||'='||coalesce(c.relacl::text,'') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname LIKE 'core\_%' AND c.relkind IN ('r','p','S','v','m')
  UNION ALL SELECT 'f:'||n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')='||coalesce(p.proacl::text,'') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname LIKE 'core\_%'
  ORDER BY 1" | sha256sum | cut -c1-16; }
# Un rôle autorisé et un rôle étranger par base, pour le contrôle réel.
declare -A AUTORISE=([AGRIKONNECT_DB_01]=core_pay_01_runtime [AGRIKONNECT_DB_02]=core_communication_runtime [AGRIKONNECT_DB_OBS]=core_obs_01_runtime)
declare -A ETRANGER=([AGRIKONNECT_DB_01]=core_communication_runtime [AGRIKONNECT_DB_02]=core_pay_01_runtime [AGRIKONNECT_DB_OBS]=core_communication_runtime)
verifier_droits() { # source, copie restaurée
  local src=$1 cp=$2 m
  # Matrice temporaire : mêmes rôles, nom de base remplacé par celui de la copie.
  m=$(mktemp); python3 -c "
import json,sys
d=json.load(open(sys.argv[1])); r=d['bases'][sys.argv[2]]
json.dump({'bases':{sys.argv[3]:r}}, open(sys.argv[4],'w'))" "$ACCES_BASES" "$src" "$cp" "$m"
  ACCES_BASES="$m" bash "$ICI/durcir-acces-bases.sh" >/dev/null; rm -f "$m"
  local a b; a=$(acl_base "$src"); b=$(acl_base "$cp")
  [ "$a" = "$b" ] && echo "PASS $src : droits de connexion de la copie = source ($(echo "$a" | wc -w) entrées, PUBLIC absent)" && okn=$((okn+1)) \
    || { echo "FAIL $src : droits de connexion copie [$b] ≠ source [$a]"; ko=$((ko+1)); }
  a=$(acl_objets "$src"); b=$(acl_objets "$cp")
  [ "$a" = "$b" ] && echo "PASS $src : droits sur objets identiques après restauration ($a)" && okn=$((okn+1)) \
    || { echo "FAIL $src : droits sur objets $a ≠ $b"; ko=$((ko+1)); }
  local e
  e=$("$PGBIN/psql" -w -h "$PGHOST" -p "$PGPORT" -U "${AUTORISE[$src]}" -d "$cp" -X -q -At -c "SELECT 1" 2>&1 >/dev/null)
  [ -z "$e" ] && echo "PASS $src : ${AUTORISE[$src]} se connecte à la copie" && okn=$((okn+1)) \
    || { echo "FAIL $src : ${AUTORISE[$src]} refusé sur la copie (${e%%$'\n'*})"; ko=$((ko+1)); }
  e=$("$PGBIN/psql" -w -h "$PGHOST" -p "$PGPORT" -U "${ETRANGER[$src]}" -d "$cp" -X -q -At -c "SELECT 1" 2>&1 >/dev/null)
  echo "$e" | grep -q "permission denied" && echo "PASS $src : ${ETRANGER[$src]} refusé sur la copie" && okn=$((okn+1)) \
    || { echo "FAIL $src : ${ETRANGER[$src]} accepté sur la copie"; ko=$((ko+1)); }
}

for db in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
  f="$SAUVEGARDES/$db.dump"; cible="${db}_RESTAURATION"
  t0=$(date +%s)
  "$PGBIN/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$db" -Fc -f "$f" || { echo "FAIL $db : sauvegarde"; ko=$((ko+1)); continue; }
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$cible\"" && "${P[@]}" -d postgres -c "CREATE DATABASE \"$cible\""
  "$PGBIN/pg_restore" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$cible" --exit-on-error "$f" 2>/tmp/coremesh-banc/restore-$db.log \
    || echo "INFO $db : restauration en erreur ($(head -1 /tmp/coremesh-banc/restore-$db.log)), comparaison ci-dessous"
  a_s=$(schema_h "$db"); b_s=$(schema_h "$cible"); a_l=$(lignes "$db"); b_l=$(lignes "$cible")
  total=$(total_lignes "$db")
  [ "${total:-0}" -gt 0 ] || { echo "FAIL $db : base source VIDE, preuve sans valeur"; ko=$((ko+1)); }
  # DB_02 : les schémas de COMP-05 doivent porter des données réelles (hors journal),
  # identiques dans la copie restaurée.
  if [ "$db" = AGRIKONNECT_DB_02 ]; then
    for sch in core_communication core_offline_sync; do
      ns=$(lignes_schema "$db" "$sch"); nc=$(lignes_schema "$cible" "$sch")
      [ "${ns:-0}" -gt 0 ] && [ "$ns" = "$nc" ] && { echo "PASS $db : $sch non vide et identique après restauration ($ns lignes hors journal)"; okn=$((okn+1)); } \
        || { echo "FAIL $db : $sch source $ns / copie $nc lignes (non vide et identique exigé)"; ko=$((ko+1)); }
    done
  fi
  verifier_droits "$db" "$cible"
  duree=$(( $(date +%s) - t0 ))
  if [ "$a_s" = "$b_s" ] && [ "$a_l" = "$b_l" ]; then
    echo "PASS $db : sauvegarde $(du -h "$f" | cut -f1) sha256=$(sha256sum "$f" | cut -c1-16), schéma et lignes identiques après restauration, ${total} lignes (${duree}s)"; okn=$((okn+1))
  else
    echo "FAIL $db : écart après restauration (schéma $a_s/$b_s, lignes $a_l/$b_l)"; ko=$((ko+1))
  fi
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$cible\" WITH (FORCE)"
done
echo "== Bilan sauvegarde/restauration : $okn PASS, $ko FAIL"
[ "$ko" -eq 0 ]
