#!/usr/bin/env bash
#
# INSTALL-LOT7.sh — installation de la livraison Lot 7 (CORE-PAY-02) chez le client.
#
# STRATÉGIE : SURCOUCHE DE FICHIERS, aucun déplacement de dossier.
#
#   Les versions précédentes déplaçaient/remplaçaient le dossier du projet. Sur
#   Windows, renommer un répertoire contenant des fichiers ouverts (IDE, antivirus,
#   indexeur, serveur de dev) échoue en « Device or resource busy ». Cette version
#   n'effectue AUCUNE opération sur les répertoires du projet : elle écrit des
#   fichiers, un par un, et ne supprime jamais rien.
#
#  1. l'archive est extraite et vérifiée dans une zone temporaire ;
#  2. chaque fichier de l'archive est comparé au fichier existant ;
#  3. les fichiers qui vont être écrasés sont d'abord SAUVEGARDÉS ;
#  4. les fichiers sont copiés par-dessus ; les autres restent intacts.
#
#   Conséquence : phase2/, etape-d-evidence/, OUTILS-VERIFICATION/,
#   MANIFEST-LOT6.sha256, .git/ et node_modules/ du client sont préservés —
#   node_modules n'est même pas parcouru.
#
# Usage :
#   ./INSTALL-LOT7.sh <archive.zip> [dossier_cible]
#
# PORTABILITÉ (Git Bash, MSYS2/UCRT64, Linux, macOS) :
#   - extraction : unzip → PowerShell → python3/python → tar (bsdtar) ;
#   - empreinte : sha256sum → shasum → python3/python ;
#   - aucune extension .zip supposée (les navigateurs la retirent parfois).
#
set -euo pipefail

ARCHIVE="${1:-}"
CIBLE="${2:-$(pwd)}"

if [ -z "$ARCHIVE" ]; then
  echo "usage : $0 <archive.zip> [dossier_cible]" >&2
  exit 2
fi
[ -f "$ARCHIVE" ] || { echo "ERREUR : archive introuvable : $ARCHIVE" >&2; exit 1; }
[ -d "$CIBLE" ]   || { echo "ERREUR : dossier cible introuvable : $CIBLE" >&2; exit 1; }

CIBLE_ABS="$(cd "$CIBLE" && pwd)"
case "$CIBLE_ABS" in
  "/"|"$HOME"|"$(dirname "$HOME")")
    echo "ERREUR : « $CIBLE_ABS » n'est pas un dossier de projet valide." >&2
    echo "         Précisez explicitement le dossier du dépôt client." >&2
    exit 1
    ;;
esac

# ── Helpers de portabilité ────────────────────────────────────────────────────

empreinte_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
  elif command -v python >/dev/null 2>&1; then
    python -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
  else
    echo "ERREUR : aucun outil SHA-256 disponible." >&2
    return 1
  fi
}

chemin_natif() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

extraire_zip() {
  local archive="$1" destination="$2"
  local py=""
  command -v python3 >/dev/null 2>&1 && py="python3"
  [ -z "$py" ] && command -v python >/dev/null 2>&1 && py="python"
  local source="$archive"
  if [ "${archive: -4}" != ".zip" ]; then
    source="$TRAVAIL/archive.zip"
    cp "$archive" "$source"
  fi
  if command -v unzip >/dev/null 2>&1; then
    unzip -q "$source" -d "$destination" && return 0
  fi
  if command -v powershell.exe >/dev/null 2>&1; then
    local a d
    a="$(chemin_natif "$source")"
    d="$(chemin_natif "$destination")"
    powershell.exe -NoProfile -NonInteractive -Command \
      "Expand-Archive -LiteralPath '$a' -DestinationPath '$d' -Force" >/dev/null && return 0
  fi
  if [ -n "$py" ]; then
    "$py" -c 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$source" "$destination" && return 0
  fi
  if command -v tar >/dev/null 2>&1; then
    tar -xf "$source" -C "$destination" && return 0
  fi
  echo "ERREUR : aucun outil d'extraction ZIP disponible (unzip/PowerShell/python/tar)." >&2
  return 1
}

# ── Zone de travail (hors du projet) ──────────────────────────────────────────
TRAVAIL="$(mktemp -d "${TMPDIR:-/tmp}/agrikonnect-lot7.XXXXXX")"
EXTRAIT="$TRAVAIL/extraite"
mkdir -p "$EXTRAIT"
nettoyer() { rm -rf "$TRAVAIL"; }
trap nettoyer EXIT

# ── 1. Intégrité ──────────────────────────────────────────────────────────────
echo "[1/7] Vérification d'intégrité (SHA-256)…"
if [ -f "$ARCHIVE.sha256" ]; then
  ATTENDU="$(cut -d' ' -f1 < "$ARCHIVE.sha256")"
  OBTENU="$(empreinte_sha256 "$ARCHIVE")"
  [ "$ATTENDU" = "$OBTENU" ] || {
    echo "ERREUR : empreinte divergente." >&2
    echo "  attendu : $ATTENDU" >&2
    echo "  obtenu  : $OBTENU"  >&2
    exit 1
  }
  echo "       empreinte conforme : ${OBTENU:0:16}…"
else
  echo "       AVERTISSEMENT : $ARCHIVE.sha256 absent — intégrité NON vérifiée." >&2
fi

# ── 2. Extraction ─────────────────────────────────────────────────────────────
echo "[2/7] Extraction vers une zone temporaire…"
extraire_zip "$ARCHIVE" "$EXTRAIT"

# ── 3. Adéquation ─────────────────────────────────────────────────────────────
echo "[3/7] Contrôles d'adéquation du dépôt…"
manquants=0
for chemin in \
  core-mesh/package.json \
  core-mesh/services/core-pay-02/src/main.ts \
  core-mesh/services/core-pay-02/test/chemins.ts \
  core-mesh/packages/core-common/src/index.ts \
  core-mesh/infra/scripts/provision-test-postgres-pay-02.sh \
  contracts/CORE-API-CONTRACTS-001/openapi/core-pay-02.openapi.yaml \
  contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json \
  core-mesh-etape-d/migrations/pay-02/V001__expand_baseline.sql \
  MANIFEST-LOT7.sha256 \
  CORE-LOT7-PROGRESS-001.md
do
  [ -e "$EXTRAIT/$chemin" ] || { echo "       MANQUANT : $chemin" >&2; manquants=$((manquants + 1)); }
done
[ "$manquants" -eq 0 ] || { echo "ERREUR : $manquants fichier(s) attendu(s) absent(s)." >&2; exit 1; }
echo "       10/10 fichiers critiques présents."

# Garde de version : une archive dépourvue du marqueur « overlay » est une
# livraison ANTÉRIEURE (script qui déplaçait le dossier du projet). On refuse
# net, plutôt que d'appliquer une version dangereuse sur le dépôt du client.
MARQUEUR="$EXTRAIT/VERSION-LOT7.txt"
if [ ! -f "$MARQUEUR" ] || ! grep -q '^install_mode=overlay$' "$MARQUEUR"; then
  echo >&2
  echo "ERREUR : ARCHIVE PÉRIMÉE." >&2
  echo "         Cette archive ne porte pas le marqueur « install_mode=overlay »." >&2
  echo "         Elle a été produite par une version antérieure du script, qui" >&2
  echo "         remplaçait le dossier du projet au lieu de le compléter." >&2
  echo >&2
  echo "         Téléchargez l'archive lot7 la PLUS RÉCENTE depuis le workspace," >&2
  echo "         puis relancez avec son nom exact." >&2
  exit 1
fi
echo "       marqueur de version : $(grep '^build=' "$MARQUEUR" | cut -d= -f2) (mode overlay)."

if grep -rl "/home/user" "$EXTRAIT/core-mesh/services/core-pay-02" \
      --include="*.ts" --include="*.json" --include="*.sh" 2>/dev/null | grep -q .; then
  echo "ERREUR : chemin /home/user codé en dur détecté dans CORE-PAY-02." >&2
  exit 1
fi
echo "       aucun chemin absolu de développement détecté."

for interdit in node_modules dist; do
  if find "$EXTRAIT" -type d -name "$interdit" 2>/dev/null | grep -q .; then
    echo "ERREUR : $interdit présent dans l'archive (interdit)." >&2
    exit 1
  fi
done
[ -d "$EXTRAIT/core-mesh-etape-d/runtime" ] && { echo "ERREUR : runtime/ (secrets) présent." >&2; exit 1; }
echo "       aucun artefact de build ni secret embarqué."

# ── 4. Manifeste ──────────────────────────────────────────────────────────────
echo "[4/7] Vérification du manifeste MANIFEST-LOT7.sha256…"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$EXTRAIT" && sha256sum -c MANIFEST-LOT7.sha256 --quiet ) \
    && echo "       manifeste conforme." \
    || { echo "ERREUR : manifeste non conforme." >&2; exit 1; }
else
  PYV=""
  command -v python3 >/dev/null 2>&1 && PYV="python3"
  [ -z "$PYV" ] && command -v python >/dev/null 2>&1 && PYV="python"
  [ -n "$PYV" ] || { echo "ERREUR : aucun outil de vérification disponible." >&2; exit 1; }
  "$PYV" - "$EXTRAIT" <<'PYVERIF' || { echo "ERREUR : manifeste non conforme." >&2; exit 1; }
import hashlib, os, sys
base = sys.argv[1]
mauvais = 0
with open(os.path.join(base, 'MANIFEST-LOT7.sha256'), encoding='utf-8') as m:
    for ligne in m:
        ligne = ligne.rstrip('\n')
        if not ligne:
            continue
        attendu, chemin = ligne.split('  ', 1)
        complet = os.path.join(base, chemin)
        if not os.path.isfile(complet):
            print(f'       MANQUANT : {chemin}', file=sys.stderr); mauvais += 1; continue
        if hashlib.sha256(open(complet, 'rb').read()).hexdigest() != attendu:
            print(f'       DIVERGENT : {chemin}', file=sys.stderr); mauvais += 1
sys.exit(1 if mauvais else 0)
PYVERIF
  echo "       manifeste conforme ($(wc -l < "$EXTRAIT/MANIFEST-LOT7.sha256") fichiers)."
fi

# ── 5. SURCOUCHE : sauvegarde sélective puis copie fichier par fichier ────────
echo "[5/7] Surcouche dans le dépôt (aucun dossier déplacé, rien supprimé)…"
HORODATAGE="$(date +%Y%m%d-%H%M%S)"
SAUVEGARDE="$(dirname "$CIBLE_ABS")/$(basename "$CIBLE_ABS").lot7-sauvegarde-$HORODATAGE"
nouveaux=0
remplaces=0
inchanges=0

cd "$EXTRAIT"
while IFS= read -r rel; do
  rel="${rel#./}"
  src="$EXTRAIT/$rel"
  dst="$CIBLE_ABS/$rel"
  if [ -f "$dst" ]; then
    if cmp -s "$src" "$dst"; then
      inchanges=$((inchanges + 1))
      continue
    fi
    mkdir -p "$SAUVEGARDE/$(dirname "$rel")"
    cp -p "$dst" "$SAUVEGARDE/$rel"
    remplaces=$((remplaces + 1))
  else
    nouveaux=$((nouveaux + 1))
  fi
  mkdir -p "$(dirname "$dst")"
  cp -p "$src" "$dst"
done <<EOF
$(find . -type f | sort)
EOF
cd - >/dev/null

echo "       $nouveaux fichier(s) ajouté(s), $remplaces remplacé(s), $inchanges identique(s)."
if [ "$remplaces" -gt 0 ]; then
  echo "       sauvegarde des fichiers écrasés : $SAUVEGARDE"
fi

# ── 6. Contrôle de non-régression ─────────────────────────────────────────────
echo "[6/7] Contrôle de non-régression du dépôt…"
perdus=0
for ancien in phase2 etape-d-evidence OUTILS-VERIFICATION MANIFEST-LOT6.sha256 .git .gitignore node_modules; do
  [ -e "$CIBLE_ABS/$ancien" ] && echo "       présent : $ancien" || {
    case "$ancien" in
      .git|node_modules) : ;;
      *) echo "       ABSENT : $ancien" >&2; perdus=$((perdus + 1)) ;;
    esac
  }
done
[ "$perdus" -eq 0 ] || echo "       AVERTISSEMENT : certains livrables antérieurs sont absents (ils l'étaient déjà)." >&2

# ── 7. Bilan ──────────────────────────────────────────────────────────────────
echo "[7/7] Installation terminée."
echo
echo "  Dépôt      : $CIBLE_ABS"
echo "  Fichiers   : $((nouveaux + remplaces)) écrits, $inchanges inchangés"
[ "$remplaces" -gt 0 ] && echo "  Sauvegarde : $SAUVEGARDE"
echo
cat <<ROLLBACK

  RETOUR ARRIÈRE (si nécessaire) — recopie les fichiers d'origine :
    cp -a "$SAUVEGARDE/." "$CIBLE_ABS/"

  PROCHAINES ÉTAPES :
    cd "$CIBLE_ABS/core-mesh"
    npm ci
    npm run build
    npm run lint && npm run lint:tests
    npm run test:unit

ROLLBACK
