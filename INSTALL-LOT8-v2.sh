#!/usr/bin/env bash
# INSTALL-LOT8-v2.sh — installation du Lot 8 (CORE-INT-01) en SURCOUCHE.
#
# Correctif v2 : la sauvegarde EXCLUT node_modules/ et dist/ (gain de temps et
# d'espace ; ces répertoires se reconstruisent par `npm ci` / `npm run build`).
#
# ⚠️  SURCOUCHE : ajoute et remplace des fichiers, ne supprime JAMAIS rien.
#
# USAGE
#   bash INSTALL-LOT8-v2.sh /chemin/vers/projet-reel
#   CIBLE=/chemin bash INSTALL-LOT8-v2.sh
#
set -uo pipefail

# ── Cible : argument 1, variable d'env, sinon valeur par défaut du poste client ──
CIBLE="${1:-${CIBLE:-/d/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/CORE PROPRE/agrikonnect-core-mesh-lots0-4-validated}}"
ARCHIVE="${ARCHIVE:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -z "${ARCHIVE}" ]; then
  ARCHIVE="$(ls -1t "${SCRIPT_DIR}"/agrikonnect-core-mesh-lot8-*.zip 2>/dev/null | head -1)"
fi

echo "== INSTALL-LOT8 v2 (surcouche) =="
echo "Cible   : ${CIBLE}"
echo "Archive : ${ARCHIVE:-<introuvable>}"

[ -d "${CIBLE}" ] || { echo "ERREUR : cible introuvable : ${CIBLE}"; exit 1; }
[ -n "${ARCHIVE}" ] && [ -f "${ARCHIVE}" ] || { echo "ERREUR : archive introuvable"; exit 1; }

# Contrôle d'empreinte de l'archive (si le .sha256 est à côté)
if [ -f "${ARCHIVE}.sha256" ]; then
  ATTENDU="$(cut -d' ' -f1 < "${ARCHIVE}.sha256")"
  if command -v sha256sum >/dev/null 2>&1; then
    REEL="$(sha256sum "${ARCHIVE}" | cut -d' ' -f1)"
  elif command -v shasum >/dev/null 2>&1; then
    REEL="$(shasum -a 256 "${ARCHIVE}" | cut -d' ' -f1)"
  else
    REEL="$(python3 -c "import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "${ARCHIVE}")"
  fi
  if [ "${REEL}" = "${ATTENDU}" ]; then
    echo "SHA-256 : OK"
  else
    echo "ERREUR : empreinte de l'archive incorrecte — ARRÊT."
    echo "  attendu : ${ATTENDU}"
    echo "  réel    : ${REEL}"
    exit 1
  fi
fi

# ─── 1. Sauvegarde horodatée, SANS node_modules ni dist ───
HORO="$(date +%Y%m%d-%H%M%S)"
SAUVEGARDE="${CIBLE%/}-BACKUP-LOT8-${HORO}"
echo
echo "== 1/6  Sauvegarde : ${SAUVEGARDE}"
mkdir -p "${SAUVEGARDE}"
if command -v tar >/dev/null 2>&1; then
  ( cd "${CIBLE}" && tar -cf - \
      --exclude=./node_modules --exclude=./dist \
      --exclude='./*/node_modules' --exclude='./*/dist' \
      --exclude='./*/*/node_modules' --exclude='./*/*/dist' \
      . ) | ( cd "${SAUVEGARDE}" && tar -xf - )
  [ $? -eq 0 ] && echo "   OK (tar, sans node_modules/dist)" || { echo "ERREUR sauvegarde — ARRÊT"; exit 1; }
else
  cp -a "${CIBLE}/." "${SAUVEGARDE}/" && echo "   OK (cp)" || { echo "ERREUR sauvegarde — ARRÊT"; exit 1; }
fi
echo "   restauration : rm -rf \"${CIBLE}\" && cp -a \"${SAUVEGARDE}/.\" \"${CIBLE}/\""

# ─── 2. Extraction ───
TRAVAIL="$(mktemp -d 2>/dev/null || echo "/tmp/lot8-${HORO}")"
mkdir -p "${TRAVAIL}"
echo
echo "== 2/6  Extraction"
if command -v unzip >/dev/null 2>&1; then
  unzip -q -o "${ARCHIVE}" -d "${TRAVAIL}"
elif tar -xf "${ARCHIVE}" -C "${TRAVAIL}" 2>/dev/null; then
  :
else
  python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "${ARCHIVE}" "${TRAVAIL}"
fi
NB_EXTR="$(find "${TRAVAIL}" -type f | wc -l | tr -d ' ')"
[ "${NB_EXTR}" -ge 41 ] && echo "   ${NB_EXTR} fichiers extraits" || { echo "ERREUR extraction (${NB_EXTR}) — ARRÊT"; exit 1; }

# ─── 3. Surcouche ───
echo
echo "== 3/6  Surcouche (fusion, aucune suppression)"
AJOUTES=0; REMPLACES=0; IDENTIQUES=0
while IFS= read -r -d '' src; do
  rel="${src#${TRAVAIL}/}"
  dst="${CIBLE}/${rel}"
  mkdir -p "$(dirname "${dst}")"
  if [ -f "${dst}" ]; then
    if cmp -s "${src}" "${dst}"; then
      IDENTIQUES=$((IDENTIQUES+1))
    else
      cp -f "${src}" "${dst}"; REMPLACES=$((REMPLACES+1)); echo "   remplacé : ${rel}"
    fi
  else
    cp -f "${src}" "${dst}"; AJOUTES=$((AJOUTES+1))
  fi
done < <(find "${TRAVAIL}" -type f -print0)
echo "   ${AJOUTES} ajoutés / ${REMPLACES} remplacés / ${IDENTIQUES} identiques"

# ─── 4. Vérification du manifeste ───
echo
echo "== 4/6  Vérification du manifeste (40 empreintes)"
MANIFESTE="${CIBLE}/MANIFEST-LOT8.sha256"
if [ -f "${MANIFESTE}" ]; then
  ECHECS=0; TOTAL=0
  while read -r hash rel; do
    [ -z "${hash}" ] && continue
    fichier="${CIBLE}/${rel}"
    TOTAL=$((TOTAL+1))
    if [ ! -f "${fichier}" ]; then echo "   MANQUANT : ${rel}"; ECHECS=$((ECHECS+1)); continue; fi
    if command -v sha256sum >/dev/null 2>&1; then
      reel="$(sha256sum "${fichier}" | cut -d' ' -f1)"
    elif command -v shasum >/dev/null 2>&1; then
      reel="$(shasum -a 256 "${fichier}" | cut -d' ' -f1)"
    else
      reel="$(python3 -c "import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "${fichier}")"
    fi
    [ "${reel}" != "${hash}" ] && { echo "   ÉCART : ${rel}"; ECHECS=$((ECHECS+1)); }
  done < "${MANIFESTE}"
  echo "   ${TOTAL} fichiers vérifiés — ${ECHECS} écart(s)"
  [ "${ECHECS}" -eq 0 ] || echo "   ⚠️ écarts détectés : NE PAS CONTINUER sans analyse."
else
  echo "   AVERTISSEMENT : manifeste absent"
fi

# ─── 5. Non-régression ───
echo
echo "== 5/6  Contrôles de non-régression"
MANQUANT=0
for attendu in \
  "contracts/CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml" \
  "contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json" \
  "services/core-pay-02/src/main.ts" \
  "services/core-int-01/src/main.ts" \
  "core-mesh-etape-d/migrations/int-01/V005__expand_execution_lease_and_retry.sql" \
  "core-mesh-etape-d/migrations/pay-02/V001__expand_baseline.sql"; do
  if [ -f "${CIBLE}/${attendu}" ]; then echo "   OK     ${attendu}"; else echo "   ABSENT ${attendu}"; MANQUANT=$((MANQUANT+1)); fi
done
[ "${MANQUANT}" -eq 0 ] && echo "   → Lots antérieurs préservés." || echo "   ⚠️ ${MANQUANT} absence(s) — vérifier avant de continuer."

# ─── 6. Suite ───
echo
echo "== 6/6  TERMINÉ =="
cat <<EOF
Prochaines étapes (à exécuter dans la cible) :
  cd "${CIBLE}"
  npm install --package-lock-only --no-audit --no-fund
  npm ci --no-audit --no-fund
  npm run build && npm run lint && npm run lint:tests
  npm run test:unit

Attendu : build/lint/lint:tests EXIT=0 sur 9 workspaces, test:unit 621/621.

Rollback complet :
  rm -rf "${CIBLE}" && cp -a "${SAUVEGARDE}/." "${CIBLE}/"
  (puis npm ci pour reconstruire node_modules)

Rappel : la migration V005 doit être appliquée en base par le processus habilité
(cf. PROCEDURE-APPLICATION-LOT8.md §7). La production reste BLOQUÉE.
EOF
