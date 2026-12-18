#!/usr/bin/env bash
# =============================================================================
# Palier 1 Render : preuve d'isolation SQL sur `coremesh-pg`.
#
# Rejoue À L'IDENTIQUE les contrôles de infra/scripts/preuve-isolation-sql.sh (familles
# A, B1 à B5, C) contre la base Render, sans modifier le script du banc : une copie
# dérivée, jetable, est produite dans $ETAT avec deux seules substitutions :
#   1. `-U postgres` → l'administrateur Render (aucun superutilisateur sur Render) ;
#   2. ACCES_BASES → la matrice dérivée $ETAT/acces-bases-render.json (matrice du banc
#      + administrateur Render, keycloak et vault_storage), écrite par provisionner-base.sh.
# Les mots de passe des rôles d'exécution sont lus dans $ETAT/secrets par l'aide
# partagée du banc (secrets-banc-pg.sh) et passent par un fichier libpq 600, supprimé
# en sortie. Aucune valeur n'est affichée.
#
# Usage (WSL, depuis la racine du dépôt) : bash deploy/render/preuve-isolation-render.sh
# Prérequis : accès externe de coremesh-pg ouvert à l'adresse du banc (render-coremesh.py ouvrir).
# =============================================================================
set -uo pipefail
ETAT="${ETAT:-$HOME/.coremesh-render}"
RACINE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
set -a; . "$ETAT/admin.env"; set +a
[ -n "${PGHOST:-}" ] && [ -n "${PGUSER:-}" ] || { echo "admin.env incomplet" >&2; exit 2; }
export PGSSLMODE=require TEST_ROOT="$ETAT" BANC_PG_HOTE="$PGHOST" BANC_PG_PORT="${PGPORT:-5432}" \
       BANC_PG_ETAT="$ETAT/banc-etat" ACCES_BASES="$ETAT/acces-bases-render.json" PGPORT="${PGPORT:-5432}"
[ -s "$ACCES_BASES" ] || { echo "matrice dérivée absente : lancer provisionner-base.sh d'abord" >&2; exit 2; }
# Copie dérivée : ICI pointe sur infra/scripts du dépôt (aide partagée, recherche git du
# contrôle C), l'utilisateur administrateur change, et la ligne libpq de l'administrateur
# Render est ajoutée au fichier dérivé (l'aide du banc n'y met que le superutilisateur local).
derive="$ETAT/preuve-isolation-sql.render.sh"
sed -e "s#^ICI=.*#ICI=\"$RACINE/infra/scripts\"#" \
    -e "s#-U postgres #-U \"\$PGUSER\" #" \
    -e "s#^pgpass_avec_runtimes \"\${PGPASS_ROLES}\"\$#&; cat \"$ETAT/secrets/pgpass-admin.lnx\" >> \"\${PGPASS_ROLES}\"#" \
    "$RACINE/infra/scripts/preuve-isolation-sql.sh" > "$derive"
# Garde-fou : exactement une substitution de chaque sorte, sinon le script du banc a changé.
[ "$(grep -c '^ICI="' "$derive")" = 1 ] && [ "$(grep -c -- '-U "\$PGUSER" ' "$derive")" = 1 ] \
  && [ "$(grep -c 'pgpass-admin.lnx' "$derive")" = 1 ] && ! grep -q -- '-U postgres' "$derive" \
  || { echo "dérivation inattendue du script du banc" >&2; rm -f "$derive"; exit 2; }
cd "$RACINE" && bash "$derive"; rc=$?
# Nettoyage : copie dérivée, et fichiers propres au banc local que l'aide partagée crée
# (superutilisateur `postgres` local aléatoire, sans usage sur Render).
rm -f "$derive" "$ETAT/secrets/pgpass"; rm -rf "$ETAT/banc-etat"
exit $rc
