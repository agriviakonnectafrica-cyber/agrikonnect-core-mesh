#!/usr/bin/env bash
# Durcissement de l'accès aux bases CORE-MESH (Phase 1, mission V1-COREMESH).
#
# PROBLÈME CORRIGÉ : à la création, PostgreSQL accorde à PUBLIC le droit de se
# connecter (CONNECT) et de créer des tables temporaires (TEMPORARY) sur chaque
# base. N'importe quel rôle applicatif pouvait donc ouvrir une session sur une
# base qui n'est pas la sienne (lecture des schémas refusée, mais connexion
# acceptée et tables temporaires possibles).
#
# EFFET : idempotent et additif (aucune donnée touchée, aucun objet supprimé).
#   1. REVOKE CONNECT, TEMPORARY ON DATABASE … FROM PUBLIC ;
#   2. CONNECT accordé aux seuls rôles listés dans infra/config/acces-bases.json ;
#   3. CONNECT retiré à tout autre rôle non superutilisateur.
# En production, à exécuter par le propriétaire des bases (runbook de bascule).
#
# Variables : PGHOST, PGPORT, PGUSER, PSQL, ACCES_BASES (chemin du JSON).
set -euo pipefail
: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55433}"
: "${PGUSER:=postgres}"
: "${PSQL:=/usr/lib/postgresql/17/bin/psql}"
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${ACCES_BASES:=$ICI/../config/acces-bases.json}"
admin=("$PSQL" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -v ON_ERROR_STOP=1 -X -q -At)

# Lecture de la matrice : une ligne « base rôle » par connexion autorisée.
paires=$(python3 -c "
import json,sys
d=json.load(open(sys.argv[1]))['bases']
for base,roles in d.items():
    for r in roles: print(base, r)" "$ACCES_BASES")

for base in $(echo "$paires" | cut -d' ' -f1 | sort -u); do
  # Base absente (banc partiel) : signalée, pas créée ici.
  if [ "$("${admin[@]}" -d postgres -c "SELECT 1 FROM pg_database WHERE datname='${base}'")" != "1" ]; then
    echo "[DURCISSEMENT] ${base} absente : ignorée"; continue
  fi
  "${admin[@]}" -d postgres -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"${base}\" FROM PUBLIC"
  autorises=$(echo "$paires" | awk -v b="$base" '$1==b {print $2}')
  for role in $autorises; do
    if [ "$("${admin[@]}" -d postgres -c "SELECT 1 FROM pg_roles WHERE rolname='${role}'")" = "1" ]; then
      "${admin[@]}" -d postgres -c "GRANT CONNECT ON DATABASE \"${base}\" TO ${role}"
    fi
  done
  # Retrait des CONNECT accordés à des rôles hors matrice (héritage d'anciens bancs).
  for role in $("${admin[@]}" -d postgres -c "
      SELECT a.grantee::regrole::text FROM pg_database d, aclexplode(d.datacl) a
       WHERE d.datname='${base}' AND a.privilege_type='CONNECT' AND a.grantee <> 0
         AND NOT (SELECT rolsuper FROM pg_roles WHERE oid=a.grantee)"); do
    echo "$autorises" | grep -qx "$role" || {
      "${admin[@]}" -d postgres -c "REVOKE CONNECT ON DATABASE \"${base}\" FROM ${role}"
      echo "[DURCISSEMENT] ${base} : CONNECT retiré à ${role} (hors matrice)"
    }
  done
  echo "[DURCISSEMENT] ${base} : PUBLIC sans CONNECT/TEMPORARY, $(echo "$autorises" | wc -l) rôle(s) autorisé(s)"
done
