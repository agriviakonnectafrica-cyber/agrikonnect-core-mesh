#!/usr/bin/env bash
# Preuves de migration CORE-MESH (Phase 1, mission V1-COREMESH).
#
# Sous-commandes :
#   empreinte          Empreinte SHA-256 du schéma (pg_dump --schema-only, sans
#                      commentaires de date) et du nombre de migrations journalisées,
#                      pour DB_01, DB_02 et DB_OBS. Sert à prouver le REJEU IDEMPOTENT :
#                      même empreinte avant et après un second provisionnement.
#   scellement [REF]   Aucune migration existante modifiée ni supprimée depuis REF
#                      (défaut 4e2582f) : seules des AJOUTS sont admis (expand-and-contract).
#                      Liste aussi les migrations nouvelles (montée de version à rejouer).
# Code 1 si le scellement est rompu.
set -uo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGBIN:=/usr/lib/postgresql/17/bin}"
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPOT="$(cd "$ICI/../.." && pwd)"

empreinte() {
  for db in AGRIKONNECT_DB_01 AGRIKONNECT_DB_02 AGRIKONNECT_DB_OBS; do
    # Schéma seul ; lignes de version/horodatage retirées pour une comparaison stable.
    h=$("$PGBIN/pg_dump" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$db" --schema-only --no-comments 2>/dev/null \
        | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -c1-16)
    # Nombre de migrations journalisées, toutes tables de journal confondues.
    n=$("$PGBIN/psql" -h "$PGHOST" -p "$PGPORT" -U postgres -d "$db" -X -At -c "
        SELECT coalesce(sum(n),0) FROM (
          SELECT (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS n
            FROM information_schema.tables WHERE table_name IN ('technical_schema_migration','_prisma_migrations')) t")
    echo "$db schema=$h migrations=$n"
  done
}

scellement() {
  local ref="${1:-4e2582f}"
  local modifs ajouts
  modifs=$(git -C "$DEPOT" diff --name-status "$ref" -- '*migrations/*' | awk '$1!="A"')
  ajouts=$(git -C "$DEPOT" diff --name-status "$ref" -- '*migrations/*' | awk '$1=="A"{print $2}')
  if [ -z "$modifs" ]; then echo "PASS scellement : aucune migration modifiée ni supprimée depuis $ref"
  else echo "FAIL scellement : migrations modifiées/supprimées depuis $ref :"; echo "$modifs"; return 1; fi
  if [ -z "$ajouts" ]; then echo "INFO montée de version : aucune nouvelle migration depuis $ref (montée triviale)"
  else echo "INFO montée de version : $(echo "$ajouts" | wc -l) migration(s) ajoutée(s) :"; echo "$ajouts" | sed 's/^/  + /'; fi
}

case "${1:-}" in
  empreinte) empreinte ;;
  scellement) shift; scellement "$@" ;;
  *) echo "usage : $0 empreinte | scellement [REF]" >&2; exit 2 ;;
esac
