#!/usr/bin/env bash
# Vérification du manifeste du Lot 3 — CORE-MDM-02.
# Usage : bash evidence/lots/VERIFY-LOT3.sh   (depuis AGRIKONNECT/CORE-MESH)
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
manifest=evidence/lots/MANIFEST-LOT3.sha256
total=0; ok=0; ko=0
while IFS= read -r line; do
  case "$line" in ''|'#'*) continue;; esac
  # `sha256sum` sépare par DEUX espaces : `read` normalise les blancs.
  read -r expected file <<< "$line"
  file=${file# }
  expected=${expected%% *}
  total=$((total+1))
  if [ ! -f "$file" ]; then echo "MISSING $file"; ko=$((ko+1)); continue; fi
  actual=$(sha256sum "$file" | cut -d' ' -f1)
  if [ "$actual" = "$expected" ]; then ok=$((ok+1)); else echo "TAMPERED $file"; ko=$((ko+1)); fi
done < "$manifest"
echo "MANIFEST-LOT3 : ${ok}/${total} OK, ${ko} anomalie(s)"
[ "$ko" -eq 0 ] || exit 1
