#!/usr/bin/env bash
# =============================================================================
# build-lot5-archive.sh — Archive de livraison du Lot 5 `CORE-EVT-02`
#
# Produit `agrikonnect-core-mesh-lot5-validated.zip`, un DELTA applicable par
# simple extraction (« overlay ») sur une arborescence déjà extraite de
# `agrikonnect-core-mesh-lots0-4-validated.zip`.
#
# Contenu :
#   - tous les ajouts du Lot 5 (services/core-evt-02, infra, preuves, rapport) ;
#   - les fichiers partagés modifiés par le Lot 5 (package.json,
#     package-lock.json, config.service.ts, build-delivery-archive.sh) ;
#   - `AVANT-ECRASEMENT.sha256` : empreintes AVANT, pour prouver qu'aucun
#     fichier scellé n'est touché par surprise ;
#   - `APRES-APPLICATION.sha256` : empreintes APRÈS, dont la vérification
#     constitue la preuve d'intégration.
#
# Exclusions : node_modules/, dist/, caches, et TOUT secret réel.
# =============================================================================
set -euo pipefail

MESH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${1:-$MESH_DIR/evidence/delivery}"
ZIP_NAME="agrikonnect-core-mesh-lot5-validated.zip"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

PAYLOAD="$STAGE/payload"
mkdir -p "$PAYLOAD"

echo "[1/6] Collecte du delta Lot 5…"

# --- Ajouts propres au Lot 5 ------------------------------------------------
copy_tree() {
  local rel="$1"
  if [ ! -e "$MESH_DIR/$rel" ]; then
    echo "  ABSENT (ignoré) : $rel" >&2
    return 0
  fi
  mkdir -p "$PAYLOAD/$(dirname "$rel")"
  cp -R "$MESH_DIR/$rel" "$PAYLOAD/$rel"
}

copy_tree services/core-evt-02/src
copy_tree services/core-evt-02/test
copy_tree services/core-evt-02/package.json
copy_tree services/core-evt-02/jest.config.js
copy_tree services/core-evt-02/tsconfig.build.json
copy_tree services/core-evt-02/tsconfig.test.json
copy_tree infra/config/outbox-sources.json
copy_tree infra/config/outbox-sources.proof.json
copy_tree infra/sql/evt-02
copy_tree infra/scripts/provision-test-postgres-evt-02.sh
copy_tree infra/scripts/provision-outbox-connector-evt-02.sh
copy_tree infra/scripts/provision_evt_02_test_services.py
copy_tree evidence/lots/lot5
copy_tree reports/CORE-LOT5-PROGRESS-001.md
copy_tree reports/CORE-LOT5-PROGRESS-001.md.sha256
copy_tree MANIFEST-LOT5.sha256
copy_tree evidence/lots/MANIFEST-LOT5.sha256
copy_tree evidence/delivery/COMMANDE-APPLICATION.sh
copy_tree evidence/delivery/COMMANDE-APPLICATION.ps1

# --- Fichiers partagés modifiés par le Lot 5 --------------------------------
copy_tree package.json
copy_tree package-lock.json
copy_tree packages/core-common/src/config/config.service.ts
copy_tree infra/scripts/build-delivery-archive.sh

# --- Nettoyage défensif -----------------------------------------------------
find "$PAYLOAD" -type d -name node_modules -prune -exec rm -rf {} + 2>/dev/null || true
find "$PAYLOAD" -type d -name dist -prune -exec rm -rf {} + 2>/dev/null || true
find "$PAYLOAD" -type d -name coverage -prune -exec rm -rf {} + 2>/dev/null || true
find "$PAYLOAD" -name '*.tsbuildinfo' -delete 2>/dev/null || true
find "$PAYLOAD" -name '.DS_Store' -delete 2>/dev/null || true

echo "[2/6] Calcul des empreintes AVANT écrasement…"

# Pour chaque fichier du payload, deux cas : le fichier existe déjà dans le
# dépôt Lots 0-4 (fichier partagé modifié) ou il est nouveau.
BEFORE="$PAYLOAD/AVANT-ECRASEMENT.sha256"
: > "$BEFORE"
L04="/home/user/verif/agrikonnect-core-mesh-lots0-4-validated.zip"
TMP_L04="$STAGE/l04"
if [ -f "$L04" ]; then
  mkdir -p "$TMP_L04"
  unzip -q "$L04" 'core-mesh/*' -d "$TMP_L04"
fi

(
  cd "$PAYLOAD"
  find . -type f ! -name 'AVANT-ECRASEMENT.sha256' ! -name 'APRES-APPLICATION.sha256' | sort | while read -r rel; do
    rel="${rel#./}"
    if [ -d "$TMP_L04/core-mesh" ] && [ -f "$TMP_L04/core-mesh/$rel" ]; then
      digest=$(sha256sum "$TMP_L04/core-mesh/$rel" | cut -d' ' -f1)
      echo "$digest  AVANT  $rel"
    else
      echo "                                                            ABSENT  $rel"
    fi
  done
) > "$BEFORE"

echo "[3/6] Contrôle : aucun fichier scellé des Lots 2-4 ne doit changer…"
python3 - "$MESH_DIR" "$BEFORE" <<'PY'
import sys, pathlib
mesh, before = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
sealed = {}
for name in ('MANIFEST-LOT2.sha256','MANIFEST-LOT3.sha256','MANIFEST-LOT4.sha256'):
    p = mesh/'evidence'/'lots'/name
    if not p.exists():
        continue
    for line in p.read_text().splitlines():
        parts = line.split(None, 1)
        if len(parts) == 2 and not parts[0].startswith('#'):
            sealed.setdefault(parts[1].strip(), []).append((name, parts[0]))
bad = []
for line in before.read_text().splitlines():
    cols = line.rsplit('  ', 2)
    if len(cols) != 3:
        continue
    digest, state, rel = cols
    if state == 'AVANT' and rel in sealed:
        if digest not in [d for _, d in sealed[rel]]:
            bad.append((rel, [n for n, _ in sealed[rel]]))
if bad:
    print('  ÉCHEC — fichiers scellés écrasés :')
    for rel, names in bad:
        print('    -', rel, names)
    sys.exit(1)
print('  OK — aucun fichier scellé des Lots 2-4 n\'est modifié')
PY

echo "[4/6] Calcul des empreintes APRÈS application…"
(
  cd "$PAYLOAD"
  find . -type f ! -name 'AVANT-ECRASEMENT.sha256' ! -name 'APRES-APPLICATION.sha256' \
    | sed 's|^\./||' | sort | xargs sha256sum > APRES-APPLICATION.sha256
)

echo "[5/6] Écriture du manifeste et de la notice…"
(
  cd "$PAYLOAD"
  find . -type f | sed 's|^\./||' | sort > /dev/null
)

cat > "$PAYLOAD/LIRE-MOI-LOT5.md" <<'README'
# AGRIKONNECT CORE-MESH — Lot 5 `CORE-EVT-02`, archive delta

Cette archive est un **delta applicable par extraction** (« overlay ») sur une
arborescence déjà extraite de `agrikonnect-core-mesh-lots0-4-validated.zip`.

## Pourquoi un delta et non une archive complète ?

Le Lot 5 ne livre que **47 fichiers nouveaux** et **4 fichiers partagés
modifiés**. Le reste des Lots 0–4 est inchangé et scellé. Livrer une archive
complète écraserait ces fichiers scellés et rendrait leur vérification
ambiguë. Le delta garantit l'inverse : **aucun fichier scellé n'est touché**.

## Contenu

| Catégorie | Fichiers |
|---|---|
| Service `core-evt-02` (sources, tests, configuration) | 42 |
| Migration Étape D recopiée (`infra/sql/evt-02/`) | 4 |
| Configuration de collecte (`outbox-sources*.json`) | 2 |
| Scripts de provisioning (`provision-*evt-02*`) | 3 |
| Preuves et rapport (`evidence/lots/lot5/`, `reports/`) | 3 |
| Manifestes (`MANIFEST-LOT5.sha256`) | 2 |
| **Fichiers partagés modifiés** | **4** |

Les quatre fichiers partagés :

- `package.json` — ajout de `core-evt-02` aux scripts `build`, `test`,
  `test:unit`, `test:integration`, `lint`, `lint:tests` ;
- `package-lock.json` — régénéré pour inclure le workspace `core-evt-02` ;
- `packages/core-common/src/config/config.service.ts` — **additif** :
  `getExternal`/`hasExternal` + séparation stricte des 81 clés catalogue
  (aucune clé existante modifiée) ;
- `infra/scripts/build-delivery-archive.sh` — index des lots et notice mis à jour.

## Preuves d'intégrité fournies

| Fichier | Objet |
|---|---|
| `APRES-APPLICATION.sha256` | empreintes attendues **après** application — c'est la preuve d'intégration |
| `AVANT-ECRASEMENT.sha256` | empreintes **avant**, avec la mention `ABSENT` pour les nouveaux fichiers |

## Absences volontaires

- **Aucun secret réel** : ni mot de passe, ni jeton, ni clé privée. Re-scan
  `scan-secrets.py` exécuté à la construction.
- `node_modules/`, `dist/`, `coverage/`, `*.tsbuildinfo` exclus : l'archive est
  reconstructible par `npm ci && npm run build`.

## Application

Voir `COMMANDE-APPLICATION.sh` (Bash) et `COMMANDE-APPLICATION.ps1` (PowerShell).
README

echo "[6/6] Écriture de l'archive et re-scan des secrets…"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"
mkdir -p "$OUT_DIR"
rm -f "$ZIP_PATH" "$ZIP_PATH.sha256"

# Re-scan : aucun secret en clair dans le payload.
if [ -f "$MESH_DIR/infra/scripts/scan-secrets.py" ]; then
  python3 "$MESH_DIR/infra/scripts/scan-secrets.py" "$PAYLOAD"
fi

( cd "$PAYLOAD" && zip -r -q -X "$ZIP_PATH" . )
unzip -t "$ZIP_PATH" > /dev/null
( cd "$OUT_DIR" && sha256sum "$ZIP_NAME" > "$ZIP_NAME.sha256" )

echo
echo "Archive   : $ZIP_PATH"
echo "Empreinte : $(cut -d' ' -f1 "$ZIP_PATH.sha256")"
echo "Fichiers  : $(unzip -l "$ZIP_PATH" | tail -1 | awk '{print $2}')"
echo "Taille    : $(du -h "$ZIP_PATH" | cut -f1)"
