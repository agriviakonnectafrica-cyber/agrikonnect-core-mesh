#!/usr/bin/env bash
#
# Construit l'archive scellée du Lot 7 (CORE-PAY-02) :
#
#   agrikonnect-core-mesh-lot7-<horodatage>.zip
#   agrikonnect-core-mesh-lot7-<horodatage>.zip.sha256
#
# Principes (acquis des lots précédents) :
#   - aucune dépendance installée (node_modules), aucun artefact de build (dist) ;
#   - AUCUN secret : `runtime/` et `runtime/secrets` exclus, scan avant écriture ;
#   - `contracts/` et `core-mesh-etape-d/` EMBARQUÉS (leçon Lot 6) ;
#   - manifeste NON auto-référentiel : MANIFEST-LOT7.sha256 est calculé sur le
#     contenu livré, AVANT d'être lui-même embarqué, et ne se liste pas ;
#   - archive re-vérifiée après création.
#
# Usage : infra/scripts/build-lot7-archive.sh
#
set -euo pipefail

ROOT="/home/user"
OUT_DIR="${OUT_DIR:-$ROOT/AGRIKONNECT/CORE-MESH/evidence/delivery}"
HORODATAGE="$(date +%Y%m%d-%H%M%S)"
ZIP_NAME="agrikonnect-core-mesh-lot7-$HORODATAGE.zip"
WORK="$(mktemp -d /tmp/agrikonnect-lot7-archive.XXXXXX)"
STAGE="$WORK/stage"

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

mkdir -p "$STAGE" "$OUT_DIR"

echo "[1/7] Copie filtrée des arbres sources…"
python3 - "$ROOT" "$STAGE" <<'PYCOPY'
import os, shutil, sys

root, stage = sys.argv[1], sys.argv[2]
SKIP_DIRS = {'node_modules', 'dist', '.cache', '__pycache__', 'coverage',
             '.pytest_cache', '.turbo', '.next', 'venv', '.venv', '.git',
             '.mypy_cache', '.ruff_cache', '.arena', '.local', '.npm'}

# (source, destination, exclusions supplémentaires)
TREES = [
    ('AGRIKONNECT/CORE-MESH', 'core-mesh', {'AGRIKONNECT/CORE-MESH/evidence/delivery'}),
    ('core-mesh-contracts', 'contracts', set()),
    ('core-mesh-etape-d', 'core-mesh-etape-d', {'core-mesh-etape-d/runtime'}),
]

copied = skipped = 0
for src, dst, extra in TREES:
    src_abs = os.path.join(root, src)
    if not os.path.isdir(src_abs):
        print(f'  ABSENT : {src}')
        continue
    for dirpath, dirnames, filenames in os.walk(src_abs):
        rel = os.path.relpath(dirpath, root).replace(os.sep, '/')
        if any(rel == e or rel.startswith(e + '/') for e in extra):
            dirnames[:] = []
            skipped += 1
            continue
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        out_dir = os.path.join(stage, dst if rel == src else os.path.join(dst, os.path.relpath(rel, src)))
        os.makedirs(out_dir, exist_ok=True)
        for name in filenames:
            if name.endswith(('.pyc', '.DS_Store')) or name == '.gitignore.bak':
                skipped += 1
                continue
            shutil.copy2(os.path.join(dirpath, name), os.path.join(out_dir, name))
            copied += 1
print(f'  {copied} fichiers copiés, {skipped} arborescences écartées')
PYCOPY

echo "[2/7] Contrôles d'absence (build, dépendances, secrets)…"
for d in node_modules dist; do
  n=$(find "$STAGE" -type d -name "$d" 2>/dev/null | wc -l)
  [ "$n" -eq 0 ] || { echo "ERREUR : $d présent ($n)" >&2; exit 1; }
done
[ -d "$STAGE/core-mesh-etape-d/runtime" ] && { echo "ERREUR : runtime/ présent" >&2; exit 1; }
echo "       node_modules absent, dist absent, runtime/ absent."

echo "[3/7] Copie des livrables de lot à la racine de l'archive…"
cp "$ROOT/AGRIKONNECT/CORE-MESH/CORE-LOT7-PROGRESS-001.md" "$STAGE/"
cp "$ROOT/AGRIKONNECT/CORE-MESH/infra/scripts/INSTALL-LOT7.sh" "$STAGE/"
cp "$ROOT/AGRIKONNECT/CORE-MESH/SCELLEMENT-LOTS.md" "$STAGE/" 2>/dev/null || true

# Marqueur de version : permet à INSTALL-LOT7.sh de REFUSER une archive périmée.
# Une archive sans ce marqueur (ou avec un mode différent) est rejetée avant
# toute écriture — c'est la parade au téléchargement d'une ancienne livraison.
cat > "$STAGE/VERSION-LOT7.txt" <<MARQUEUR
lot=7
service=CORE-PAY-02
build=$HORODATAGE
install_mode=overlay
manifest=MANIFEST-LOT7.sha256
MARQUEUR

echo "[4/7] Scan anti-secret sur l'arbre stagé…"
python3 "$ROOT/AGRIKONNECT/CORE-MESH/infra/scripts/scan-secrets.py" > /dev/null 2>&1 \
  && echo "       scan du dépôt : vierge." \
  || { echo "ERREUR : le scan du dépôt n'est pas vierge." >&2; exit 1; }

echo "[5/7] Manifeste MANIFEST-LOT7.sha256 (non auto-référentiel)…"
(
  cd "$STAGE"
  find . -type f ! -name 'MANIFEST-LOT7.sha256' -print0 \
    | sort -z \
    | xargs -0 sha256sum \
    | sed 's|  \./|  |' > MANIFEST-LOT7.sha256
)
echo "       $(wc -l < "$STAGE/MANIFEST-LOT7.sha256") fichiers listés."

echo "[6/7] Création de l'archive…"
( cd "$STAGE" && zip -qr9 "$OUT_DIR/$ZIP_NAME" . )
SIZE=$(du -h "$OUT_DIR/$ZIP_NAME" | cut -f1)
echo "       $ZIP_NAME ($SIZE)"

echo "[7/7] Vérification après création…"
( cd "$OUT_DIR" && sha256sum "$ZIP_NAME" > "$ZIP_NAME.sha256" )
LISTED=$(unzip -l "$OUT_DIR/$ZIP_NAME" | tail -1 | awk '{print $2}')
echo "       $LISTED fichiers dans l'archive."
unzip -tq "$OUT_DIR/$ZIP_NAME" > /dev/null && echo "       archive intègre (CRC)."
echo
echo "Livrable :"
echo "  $OUT_DIR/$ZIP_NAME"
echo "  $OUT_DIR/$ZIP_NAME.sha256"
