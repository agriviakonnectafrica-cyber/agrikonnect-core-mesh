#!/usr/bin/env bash
# INSTALL-LOT8.sh — installation du Lot 8 (CORE-INT-01) en SURCOUCHE.
#
# ⚠️  SURCOUCHE : ce script AJOUTE et REMPLACE des fichiers, il ne supprime
#     JAMAIS rien et ne déplace AUCUN répertoire. Les artefacts des Lots 0→7
#     restent en place (contracts/, core-mesh-etape-d/ des autres services,
#     services/core-pay-01..02, core-obs-01, mdm, evt, evidence/, etc.).
#
# Compatible Git Bash / UCRT64 sous Windows : ni `unzip` ni `sha256sum` requis.
# L'extraction est déléguée à tar (présent partout) ou à un repli Python.
#
# USAGE
#   1) Décommenter et renseigner CIBLE ci-dessous ;
#   2) bash INSTALL-LOT8.sh
#
set -uo pipefail

# ───────────────────────── À RENSEIGNER ─────────────────────────
# Cible réelle du client (dépôt multi-lots déjà installé) :
CIBLE="${CIBLE:-/d/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/CORE PROPRE/agrikonnect-core-mesh-lots0-4-validated}"
# Archive du Lot 8 (laisser vide pour chercher la plus récente à côté du script)
ARCHIVE="${ARCHIVE:-}"
# ────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -z "${ARCHIVE}" ]; then
  ARCHIVE="$(ls -1t "${SCRIPT_DIR}"/agrikonnect-core-mesh-lot8-*.zip 2>/dev/null | head -1)"
fi

echo "== INSTALL-LOT8 (surcouche) =="
echo "Cible   : ${CIBLE}"
echo "Archive : ${ARCHIVE:-<introuvable>}"

if [ ! -d "${CIBLE}" ]; then
  echo "ERREUR : la cible n'existe pas : ${CIBLE}"
  echo "         Renseigner CIBLE=... en tête de script."
  exit 1
fi
if [ -z "${ARCHIVE}" ] || [ ! -f "${ARCHIVE}" ]; then
  echo "ERREUR : archive introuvable. La placer à côté de ce script ou renseigner ARCHIVE=..."
  exit 1
fi

# ─── 1. Sauvegarde horodatée (jamais de suppression) ───
HORO="$(date +%Y%m%d-%H%M%S)"
SAUVEGARDE="${CIBLE%/}-BACKUP-LOT8-${HORO}"
echo
echo "== 1/5  Sauvegarde de la cible vers : ${SAUVEGARDE}"
if cp -a "${CIBLE}" "${SAUVEGARDE}"; then
  echo "   OK — restauration : rm -rf \"${CIBLE}\" && mv \"${SAUVEGARDE}\" \"${CIBLE}\""
else
  echo "   ERREUR : sauvegarde impossible — ARRÊT (aucune modification effectuée)."
  exit 1
fi

# ─── 2. Extraction dans un répertoire de travail ───
TRAVAIL="$(mktemp -d 2>/dev/null || echo "/tmp/lot8-${HORO}")"
mkdir -p "${TRAVAIL}"
echo
echo "== 2/5  Extraction de l'archive"
if command -v unzip >/dev/null 2>&1; then
  unzip -q -o "${ARCHIVE}" -d "${TRAVAIL}" && echo "   unzip OK"
elif command -v tar >/dev/null 2>&1 && tar -xf "${ARCHIVE}" -C "${TRAVAIL}" 2>/dev/null; then
  echo "   tar OK"
else
  python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "${ARCHIVE}" "${TRAVAIL}" \
    && echo "   python OK"
fi
[ -d "${TRAVAIL}" ] || { echo "ERREUR : extraction échouée"; exit 1; }

# ─── 3. Surcouche : copie SANS suppression, SANS mv de répertoire ───
echo
echo "== 3/5  Surcouche dans la cible (fusion, aucune suppression)"
AJOUTES=0; REMPLACES=0; IDENTIQUES=0
while IFS= read -r -d '' src; do
  rel="${src#${TRAVAIL}/}"
  dst="${CIBLE}/${rel}"
  mkdir -p "$(dirname "${dst}")"
  if [ -f "${dst}" ]; then
    if cmp -s "${src}" "${dst}"; then
      IDENTIQUES=$((IDENTIQUES+1))
    else
      cp -f "${src}" "${dst}"; REMPLACES=$((REMPLACES+1))
    fi
  else
    cp -f "${src}" "${dst}"; AJOUTES=$((AJOUTES+1))
  fi
done < <(find "${TRAVAIL}" -type f -print0)
echo "   ${AJOUTES} ajoutés / ${REMPLACES} remplacés / ${IDENTIQUES} identiques"

# ─── 4. Vérification d'intégrité ───
echo
echo "== 4/5  Vérification du manifeste"
MANIFESTE=""
for cand in "${CIBLE}/MANIFEST-LOT8.sha256" "${TRAVAIL}/MANIFEST-LOT8.sha256"; do
  [ -f "${cand}" ] && MANIFESTE="${cand}" && break
done
if [ -n "${MANIFESTE}" ]; then
  ECHECS=0; TOTAL=0
  while read -r hash rel; do
    [ -z "${hash}" ] && continue
    fichier="${CIBLE}/${rel}"
    TOTAL=$((TOTAL+1))
    if [ ! -f "${fichier}" ]; then
      echo "   MANQUANT : ${rel}"; ECHECS=$((ECHECS+1)); continue
    fi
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
else
  echo "   AVERTISSEMENT : manifeste absent, vérification ignorée"
fi

# ─── 5. Contrôles de non-régression ───
echo
echo "== 5/5  Contrôles de non-régression sur la cible"
for attendu in \
  "contracts/CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml" \
  "contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json" \
  "services/core-pay-02/src/main.ts" \
  "services/core-int-01/src/main.ts" \
  "core-mesh-etape-d/migrations/int-01/V005__expand_execution_lease_and_retry.sql" \
  "core-mesh-etape-d/migrations/pay-02/V001__expand_baseline.sql"; do
  [ -f "${CIBLE}/${attendu}" ] && echo "   OK   ${attendu}" || echo "   ABSENT ${attendu}"
done

echo
echo "== TERMINÉ =="
echo "Prochaines étapes manuelles :"
echo "  cd \"${CIBLE}\""
echo "  npm install --package-lock-only --no-audit --no-fund   # régénère le verrou (9 workspaces)"
echo "  npm ci --no-audit --no-fund"
echo "  npm run build && npm run lint && npm run lint:tests"
echo "  npm run test:unit"
echo
echo "Rollback complet si nécessaire :"
echo "  rm -rf \"${CIBLE}\" && mv \"${SAUVEGARDE}\" \"${CIBLE}\""
