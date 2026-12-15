#!/usr/bin/env bash
# Vérification du manifeste des Lots 0 et 1. Usage : bash evidence/lots/VERIFY.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
sha256sum -c evidence/lots/MANIFEST-LOT0-1.sha256
echo "MANIFESTE-LOT0-1: $(sha256sum evidence/lots/MANIFEST-LOT0-1.sha256 | cut -d' ' -f1)"
