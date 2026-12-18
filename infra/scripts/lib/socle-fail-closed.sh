#!/usr/bin/env bash
# Contrôle FAIL-CLOSED d'un socle de migrations déjà en place (Phase 1, mission V1-COREMESH).
#
# À « sourcer » par un exécuteur de migrations (provision-test-postgres-*.sh) qui
# décide « déjà appliqué » sur la seule présence d'une table repère. Sans ce
# contrôle, un schéma PARTIEL ou CORROMPU (table repère présente, reste absent ou
# modifié) était déclaré conforme et jamais réparé.
#
# Règle :
#   - journal des migrations COMPLET (une ligne de succès par fichier V*.sql attendu)
#     → rejeu normal, rien à faire ;
#   - journal incomplet ou absent → l'exécuteur est relancé sur une base VIERGE de
#     référence (même environnement, variable SOCLE_REFERENCE=1), puis l'empreinte
#     de STRUCTURE du schéma (pg_dump --schema-only, sans données, commentaires ni
#     privilèges) est comparée à celle du socle. Écart → arrêt code 3, aucune écriture.
#
# Pourquoi sans privilèges (--no-privileges) : les droits d'un schéma évoluent
# LÉGITIMEMENT après sa création (ex. le connecteur EVT-02 reçoit SELECT et UPDATE
# de colonnes sur l'outbox MDM-01). Les inclure provoquait un faux refus au rejeu
# (Phase 5). Les privilèges restent prouvés par ailleurs : preuve-isolation-sql.sh
# (contrôles positifs et négatifs par rôle) et la comparaison des ACL après
# restauration (preuve-sauvegarde-restauration.sh). Le propriétaire des objets,
# lui, reste dans l'empreinte.
#
# Variables attendues de l'appelant : psql_base (tableau), DB_NAME, SCHEMA_NAME,
# PGHOST, PGPORT, PGUSER, PSQL. Aucune valeur secrète n'est affichée.

# Empreinte de structure d'un schéma dans une base.
socle_empreinte() { # base, schéma
  "${PSQL%/psql}/pg_dump" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$1" --schema-only --no-comments --no-privileges -n "$2" 2>/dev/null \
    | grep -vE '^-- (Dumped|Started|Completed)|^\\restrict|^\\unrestrict' | sha256sum | cut -d' ' -f1
}

# Nombre de lignes de succès au journal (0 si la table n'existe pas).
socle_lignes_journal() {
  local existe
  existe=$("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT to_regclass('${SCHEMA_NAME}.technical_schema_migration') IS NOT NULL" 2>/dev/null || echo f)
  [ "$existe" = "t" ] || { echo 0; return; }
  "${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT count(*) FROM ${SCHEMA_NAME}.technical_schema_migration WHERE success IS NOT FALSE" 2>/dev/null \
    || "${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT count(*) FROM ${SCHEMA_NAME}.technical_schema_migration"
}

# socle_controler <script exécuteur> <nombre de fichiers attendus> <libellé>
# Renvoie 0 si le socle est prouvé conforme (ou journal complet) ; quitte en code 3 sinon.
socle_controler() {
  local script=$1 attendus=$2 libelle=$3
  # Dans la base de référence elle-même : jamais de contrôle (pas de récursion).
  [ "${SOCLE_REFERENCE:-0}" = "1" ] && return 0
  local n; n=$(socle_lignes_journal)
  if [ "${n:-0}" -ge "$attendus" ]; then
    echo "[SOCLE ${libelle}] journal complet (${n}/${attendus}) : rejeu normal"
    return 0
  fi
  local ref="${DB_NAME}_REF_${SCHEMA_NAME}"
  ref="${ref:0:63}"
  echo "[SOCLE ${libelle}] journal incomplet (${n}/${attendus}) : comparaison avec une base de référence vierge"
  "${psql_base[@]}" -d postgres -qc "DROP DATABASE IF EXISTS \"${ref}\" WITH (FORCE)"
  "${psql_base[@]}" -d postgres -qc "CREATE DATABASE \"${ref}\" OWNER postgres"
  # Extensions présentes dans la base d'origine (créées en amont par le provisionnement python).
  local ext
  for ext in $("${psql_base[@]}" -d "$DB_NAME" -Atc "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql'"); do
    "${psql_base[@]}" -d "$ref" -qc "CREATE EXTENSION IF NOT EXISTS \"${ext}\""
  done
  if ! SOCLE_REFERENCE=1 DB_NAME="$ref" bash "$script" >/tmp/socle-reference-${SCHEMA_NAME}.log 2>&1; then
    "${psql_base[@]}" -d postgres -qc "DROP DATABASE IF EXISTS \"${ref}\" WITH (FORCE)"
    echo "[SOCLE ${libelle}] REFUS : base de référence impossible à construire (voir /tmp/socle-reference-${SCHEMA_NAME}.log)" >&2
    exit 3
  fi
  local attendue constatee
  attendue=$(socle_empreinte "$ref" "$SCHEMA_NAME"); constatee=$(socle_empreinte "$DB_NAME" "$SCHEMA_NAME")
  "${psql_base[@]}" -d postgres -qc "DROP DATABASE IF EXISTS \"${ref}\" WITH (FORCE)"
  if [ "$attendue" != "$constatee" ]; then
    echo "[SOCLE ${libelle}] REFUS : structure ${constatee:0:16} ≠ référence ${attendue:0:16}. Socle partiel ou modifié : aucune écriture, réparation manuelle requise." >&2
    exit 3
  fi
  echo "[SOCLE ${libelle}] structure conforme à la référence (${attendue:0:16})"
}
