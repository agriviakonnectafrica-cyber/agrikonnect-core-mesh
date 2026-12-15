#!/usr/bin/env bash
# Vérification du manifeste du Lot 2 — CORE-MDM-01.
# Usage : bash evidence/lots/VERIFY-LOT2.sh   (depuis AGRIKONNECT/CORE-MESH)
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
manifest=evidence/lots/MANIFEST-LOT2.sha256
total=0; ok=0; ko=0
while IFS= read -r line; do
  case "$line" in ''|'#'*) continue;; esac
  expected=${line%% *}; file=${line#* }
  total=$((total+1))
  if [ ! -f "$file" ]; then echo "MISSING $file"; ko=$((ko+1)); continue; fi
  actual=$(sha256sum "$file" | cut -d' ' -f1)
  if [ "$actual" = "$expected" ]; then ok=$((ok+1)); else echo "TAMPERED $file"; ko=$((ko+1)); fi
done < "$manifest"
echo "MANIFEST-LOT2 : ${ok}/${total} OK, ${ko} anomalie(s)"
[ "$ko" -eq 0 ] || exit 1
