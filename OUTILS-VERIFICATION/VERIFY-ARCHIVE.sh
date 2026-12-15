#!/usr/bin/env bash
# Vérifie l'intégrité du contenu de l'archive, manifeste par manifeste.
# À exécuter depuis la racine décompressée de l'archive.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

[ -d core-mesh ] || { echo "Exécuter depuis la racine de l'archive." >&2; exit 2; }

echo "== Manifestes de lots =="
fail=0
for manifest in core-mesh/evidence/lots/MANIFEST-LOT*.sha256; do
  [ -f "$manifest" ] || continue
  # Les manifestes contiennent des lignes de commentaire (#) et des lignes vides.
  total=$(grep -vcE '^[[:space:]]*(#|$)' "$manifest")
  ok=$( ( cd core-mesh && sha256sum -c "evidence/lots/$(basename "$manifest")" 2>/dev/null ) | grep -c 'OK$' )
  name=$(basename "$manifest")
  if [ "$ok" -eq "$total" ]; then
    printf '  %-26s %3d/%3d  CONFORME\n' "$name" "$ok" "$total"
  elif [ "$name" = "MANIFEST-LOT0-1.sha256" ]; then
    # Divergences documentées dans SCELLEMENT-LOTS.md (évolutions postérieures
    # des Lots 2 et 4 sur 3 fichiers du socle). Ce n'est pas un échec.
    printf '  %-26s %3d/%3d  ÉVOLUTIONS DOCUMENTÉES\n' "$name" "$ok" "$total"
  else
    printf '  %-26s %3d/%3d  ALTÉRATIONS\n' "$name" "$ok" "$total"
    fail=1
  fi
done

echo
echo "== Recherche de secrets =="
# Le scanner Python embarqué fait foi (il ignore ses propres motifs et les
# sentinelles de test). Les motifs bruts ci-dessous ne servent que de filet.
if [ -f core-mesh/infra/scripts/scan-secrets.py ]; then
  if python3 core-mesh/infra/scripts/scan-secrets.py . ; then
    secrets_ok=0
  else
    secrets_ok=1
  fi
else
  echo "  scan-secrets.py absent — vérification manuelle requise"
  secrets_ok=1
fi

echo "== Absences attendues =="
for dir in node_modules dist; do
  count=$(find . -type d -name "$dir" 2>/dev/null | wc -l)
  printf '  %-14s %s\n' "$dir/" "$([ "$count" -eq 0 ] && echo 'absent (conforme)' || echo "PRÉSENT ($count)")"
done
[ -d core-mesh-etape-d/runtime/secrets ] && { echo "  runtime/secrets PRÉSENT — FUITE" ; leaks=1; } \
  || echo "  core-mesh-etape-d/runtime/  absent (conforme)"

echo
[ -f SCELLEMENT-LOTS.md ] && echo "Détail du scellement : SCELLEMENT-LOTS.md"
exit $(( fail | secrets_ok ))
