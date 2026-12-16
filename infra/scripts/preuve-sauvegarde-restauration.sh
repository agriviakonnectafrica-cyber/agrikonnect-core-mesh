#!/usr/bin/env bash
# Répétition de la procédure de sauvegarde / restauration pré-bascule, sur le BANC LOCAL.
# Ne vise JAMAIS la production (hôte et port du banc par défaut, refus sinon).
#
# Pour chaque base CORE-MESH :
#   1. sauvegarde au format personnalisé (pg_dump -Fc), empreinte SHA-256 du fichier ;
#   2. restauration dans une base jetable <base>_RESTAURATION ;
#   3. comparaison : empreinte du schéma et nombre de lignes de chaque table ;
#   4. suppression de la base jetable. Les fichiers de sauvegarde restent sous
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
P=("$PGBIN/psql" -h "$PGHOST" -p "$PGPORT" -U postgres -X -q -At)
ko=0; okn=0

schema_h() { "$PGBIN/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$1" --schema-only --no-comments 2>/dev/null \
  | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -c1-16; }
# Nombre de lignes de chaque table applicative (hors catalogues), trié.
lignes() { "${P[@]}" -d "$1" -c "
  SELECT n.nspname||'.'||c.relname||'='||(xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
   ORDER BY 1" | sha256sum | cut -c1-16; }

for db in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
  f="$SAUVEGARDES/$db.dump"; cible="${db}_RESTAURATION"
  t0=$(date +%s)
  "$PGBIN/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$db" -Fc -f "$f" || { echo "FAIL $db : sauvegarde"; ko=$((ko+1)); continue; }
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$cible\"" && "${P[@]}" -d postgres -c "CREATE DATABASE \"$cible\""
  "$PGBIN/pg_restore" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$cible" --exit-on-error "$f" 2>/tmp/coremesh-banc/restore-$db.log \
    || echo "INFO $db : restauration en erreur ($(head -1 /tmp/coremesh-banc/restore-$db.log)), comparaison ci-dessous"
  a_s=$(schema_h "$db"); b_s=$(schema_h "$cible"); a_l=$(lignes "$db"); b_l=$(lignes "$cible")
  duree=$(( $(date +%s) - t0 ))
  if [ "$a_s" = "$b_s" ] && [ "$a_l" = "$b_l" ]; then
    echo "PASS $db : sauvegarde $(du -h "$f" | cut -f1) sha256=$(sha256sum "$f" | cut -c1-16), schéma et lignes identiques après restauration (${duree}s)"; okn=$((okn+1))
  else
    echo "FAIL $db : écart après restauration (schéma $a_s/$b_s, lignes $a_l/$b_l)"; ko=$((ko+1))
  fi
  "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$cible\" WITH (FORCE)"
done
echo "== Bilan sauvegarde/restauration : $okn PASS, $ko FAIL"
[ "$ko" -eq 0 ]
