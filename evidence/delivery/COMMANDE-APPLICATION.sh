#!/usr/bin/env bash
# =============================================================================
# COMMANDE-APPLICATION.sh — applique le delta Lot 5 sur une arborescence
# déjà extraite de `agrikonnect-core-mesh-lots0-4-validated.zip`, puis
# reconstruit et vérifie les manifestes 0 → 5.
#
# Usage :
#   bash COMMANDE-APPLICATION.sh /chemin/vers/le/dossier/extrait
#
# Le dossier cible est celui qui CONTIENT `core-mesh/` (racine de l'archive
# Lots 0-4), pas `core-mesh/` lui-même.
#
# Prérequis : bash, unzip, sha256sum, node >= 20, npm.
# =============================================================================
set -euo pipefail

CIBLE="${1:-}"
if [ -z "$CIBLE" ]; then
  echo "usage: bash COMMANDE-APPLICATION.sh /chemin/vers/dossier-extrait-lots0-4" >&2
  exit 2
fi
if [ ! -d "$CIBLE/core-mesh" ]; then
  echo "ERREUR : $CIBLE/core-mesh introuvable." >&2
  echo "         Indiquez le dossier qui CONTIENT core-mesh/ (racine de l'archive Lots 0-4)." >&2
  exit 2
fi

ZIP_L5="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/agrikonnect-core-mesh-lot5-validated.zip"
[ -f "$ZIP_L5" ] || { echo "ERREUR : $ZIP_L5 introuvable." >&2; exit 2; }

echo "==> [0/6] Contrôle de l'empreinte de l'archive delta"
sha256sum -c "${ZIP_L5}.sha256"

echo
echo "==> [1/6] Application du delta Lot 5 (overlay, sans écraser les Lots 2-4)"
cd "$CIBLE/core-mesh"
unzip -o -q "$ZIP_L5"

echo
echo "==> [2/6] Vérification des empreintes APRÈS application"
sha256sum -c APRES-APPLICATION.sha256

echo
echo "==> [3/6] Preuve qu'aucun fichier scellé des Lots 2-4 n'a été altéré"
FAILED=0
for m in MANIFEST-LOT2 MANIFEST-LOT3 MANIFEST-LOT4 MANIFEST-LOT5; do
  if sha256sum -c --quiet "evidence/lots/$m.sha256" 2>/dev/null; then
    n=$(grep -vE '^\s*(#|$)' "evidence/lots/$m.sha256" | wc -l)
    printf '    %-16s %s\n' "$m" "PASS ($n entrées)"
  else
    printf '    %-16s %s\n' "$m" "ECHEC"
    FAILED=1
  fi
done

echo
echo "==> [4/6] MANIFEST-LOT0-1 : contrôle des évolutions documentées"
# Trois fichiers sont sciemment modifiés par les Lots 2/4/5 et tracés dans
# SCELLEMENT-LOTS.md. Tout AUTRE écart serait une altération.
sha256sum -c "evidence/lots/MANIFEST-LOT0-1.sha256" 2>/dev/null \
  | grep -v ': OK$' | sed 's/^/    /' || true
ATTENDUS="package.json|packages/core-common/src/config/config.service.ts|services/core-obs-01/test/integration/obs.integration.spec.ts"
INATTENDUS=$(sha256sum -c --quiet "evidence/lots/MANIFEST-LOT0-1.sha256" 2>&1 \
  | sed -n 's/^\(.*\): FAILED$/\1/p' | grep -vE "^($ATTENDUS)$" || true)
if [ -n "$INATTENDUS" ]; then
  echo "    ECHEC — écart non documenté :" >&2
  echo "$INATTENDUS" | sed 's/^/      /' >&2
  FAILED=1
elif [ "$FAILED" -eq 0 ]; then
  echo "    PASS — seuls les 3 écarts documentés sont présents"
fi

echo
echo "==> [5/6] Installation, build et lint du workspace racine"
npm install
npm run build
npm run lint
npm run lint:tests

echo
echo "==> [6/6] Tests du seul workspace Lot 5"
RUNTIME="/tmp/agrikonnect-core-mesh-test/runtime-core-evt-02.json"
if [ -f "$RUNTIME" ]; then
  npm test --workspace=@agrikonnect/core-evt-02
else
  echo "    IGNORÉ — infrastructure de test absente."
  echo "    Les suites d'intégration exigent PostgreSQL AGRIKONNECT_DB_02, Vault, Redis,"
  echo "    Keycloak et CORE-OBS-01, ainsi que le fichier runtime :"
  echo "      $RUNTIME"
  echo "    Provisionnement : voir infra/scripts/provision_evt_02_test_services.py"
fi

echo
if [ "$FAILED" -eq 0 ]; then
  echo "================================================================"
  echo " Lot 5 appliqué et vérifié — manifestes Lots 2 à 5 : OK"
  echo "================================================================"
else
  echo "ECHEC : au moins un contrôle d'intégrité a échoué." >&2
  exit 1
fi
