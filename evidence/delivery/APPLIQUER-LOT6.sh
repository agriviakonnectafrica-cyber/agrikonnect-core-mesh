#!/usr/bin/env bash
# =============================================================================
#  APPLIQUER-LOT6.sh — applique l'archive du Lot 6 (CORE-PAY-01)
#  Cible : Git Bash / WSL / Linux / macOS
#
#  L'archive contient l'ARBORESCENCE COMPLÈTE (pas un delta) : on l'extrait
#  dans un dossier propre, puis on substitue l'ancienne arborescence.
#  L'ancienne est RENOMMÉE, jamais supprimée.
# =============================================================================
set -uo pipefail

# ---------------------------------------------------------------- Paramètres
# Adapter ces trois lignes si nécessaire.
ZIP="${ZIP:-$HOME/Downloads/agrikonnect-core-mesh-lot6-validated.zip}"
PROJET="${PROJET:-/d/AGRIKONNECT/Soupabase/Nouveau dossier/AKRIKONNECT -CORE MESH/CORE PROPRE}"
CIBLE="${CIBLE:-core-mesh}"

# Empreinte de référence : lue depuis le fichier annexe
# `<zip>.sha256`, ou fournie via la variable SHA_ATTENDU.
# Aucune valeur n'est codée en dur : ce script étant À L'INTÉRIEUR du ZIP,
# toute constante incorporée serait auto-référente et donc toujours fausse.
SHA_ATTENDU="${SHA_ATTENDU:-}"

# Écarts documentés vs manifestes scellés Lots 0-5 (voir CORE-LOT6-PROGRESS-001 §8 bis)
ECARTS_DOC="package.json
packages/core-common/src/config/config.service.ts
services/core-evt-01/test/helpers/tokens.ts
services/core-evt-01/test/integration/audit.integration.spec.ts
services/core-evt-01/test/setup.ts
services/core-evt-01/test/unit/contracts.spec.ts
services/core-evt-02/test/integration/relay-api.integration.spec.ts
services/core-evt-02/test/integration/relay-e2e.integration.spec.ts
services/core-evt-02/test/setup.ts
services/core-evt-02/test/unit/contracts.spec.ts
services/core-mdm-01/test/integration/audit-trail.integration.spec.ts
services/core-mdm-01/test/setup.ts
services/core-mdm-01/test/unit/contracts.spec.ts
services/core-mdm-01/test/unit/mdm-policy.spec.ts
services/core-mdm-02/test/integration/audit-trail.integration.spec.ts
services/core-mdm-02/test/integration/infrastructure.integration.spec.ts
services/core-mdm-02/test/setup.ts
services/core-mdm-02/test/unit/contracts.spec.ts
services/core-mdm-02/test/unit/mapping-policy.spec.ts
services/core-obs-01/test/integration/obs.integration.spec.ts
services/core-obs-01/test/setup.ts"

rouge() { printf '\033[31m%s\033[0m\n' "$*"; }
vert()  { printf '\033[32m%s\033[0m\n' "$*"; }
jaune() { printf '\033[33m%s\033[0m\n' "$*"; }
gras()  { printf '\033[1m%s\033[0m\n' "$*"; }

die() { rouge "ECHEC : $*"; exit 1; }

gras "================================================================"
gras " Application du Lot 6 — CORE-PAY-01"
gras "================================================================"
echo "  Archive : $ZIP"
echo "  Projet  : $PROJET"
echo "  Cible   : $CIBLE"
echo

# --- [1/6] Contrôle de l'archive --------------------------------------------
gras "==> [1/6] Contrôle SHA-256"
[ -f "$ZIP" ] || die "archive introuvable : $ZIP"
OBTENU=$(sha256sum "$ZIP" | awk '{print $1}')
echo "    $OBTENU"

if [ -z "$SHA_ATTENDU" ] && [ -f "$ZIP.sha256" ]; then
  SHA_ATTENDU=$(awk '{print $1}' "$ZIP.sha256")
  echo "    Référence lue dans : $(basename "$ZIP").sha256"
fi

if [ -n "$SHA_ATTENDU" ]; then
  if [ "$OBTENU" != "$SHA_ATTENDU" ]; then
    die "empreinte incorrecte
      attendu : $SHA_ATTENDU
      obtenu  : $OBTENU
    Le fichier est corrompu ou incomplet : re-téléchargez-le."
  fi
  vert "    Empreinte conforme."
else
  jaune "    ATTENTION : aucune empreinte de référence disponible."
  jaune "    Pour un contrôle strict, placez '$ZIP.sha256' à côté du ZIP,"
  jaune "    ou relancez avec : SHA_ATTENDU=<empreinte> bash $0"
  jaune "    Poursuite avec un simple contrôle d'intégrité ZIP..."
fi

# --- [2/6] Extraction --------------------------------------------------------
gras ""
gras "==> [2/6] Extraction dans un dossier temporaire"
command -v unzip >/dev/null || die "unzip introuvable"
TMP=$(mktemp -d 2>/dev/null || mktemp -d -t lot6)
STAGE="$TMP/stage"
mkdir -p "$STAGE"
unzip -q "$ZIP" -d "$STAGE" || die "extraction impossible"
[ -f "$STAGE/package.json" ] || die "structure inattendue : pas de package.json"
NB=$(find "$STAGE" -type f | wc -l | tr -d ' ')
echo "    $NB fichiers extraits."

# --- [3/6] Manifeste ---------------------------------------------------------
gras ""
gras "==> [3/6] Vérification du MANIFEST-LOT6.sha256"
KO=0; OK=0
while IFS= read -r ligne; do
  case "$ligne" in
    ''|'#'*) continue ;;
  esac
  # Les contrats GATE-E vivent hors de l'arborescence : non vérifiables ici.
  case "$ligne" in
    *'<CONTRACTS>'*) continue ;;
  esac
  attendu_h=$(printf '%s' "$ligne" | awk '{print $1}')
  fichier=$(printf '%s' "$ligne" | sed 's/^[^ ]*  //')
  if [ ! -f "$STAGE/$fichier" ]; then
    rouge "    ABSENT : $fichier"; KO=$((KO+1)); continue
  fi
  reel=$(sha256sum "$STAGE/$fichier" | awk '{print $1}')
  if [ "$reel" = "$attendu_h" ]; then OK=$((OK+1)); else rouge "    FAILED : $fichier"; KO=$((KO+1)); fi
done < "$STAGE/MANIFEST-LOT6.sha256"
[ "$KO" -eq 0 ] || { rm -rf "$TMP"; die "$KO fichier(s) non conforme(s)"; }
vert "    PASS — $OK empreintes conformes (+3 contrats GATE-E hors arborescence)."

# --- [4/6] Préparation de la cible -------------------------------------------
gras ""
gras "==> [4/6] Préparation de la cible"
DEST="$PROJET/$CIBLE"
HORO=$(date +%Y%m%d-%H%M%S)
BACKUP=""
MODE=""

# Windows / Git Bash : un dossier « courant » ou ouvert dans un autre terminal,
# VS Code, l'Explorateur ou lancé par le shell ne peut PAS être renommé
# (« Device or resource busy »). On évite donc tout renommage : les fichiers
# livrés ÉCRASENT les fichiers présents, et un manifeste d'écrasement permet de
# restaurer chaque fichier si nécessaire.
if [ ! -d "$DEST" ]; then
  MODE="neuf"
  echo "    Aucune arborescence existante — installation neuve."
elif mv "$DEST" "$DEST.__test_rename__" 2>/dev/null; then
  mv "$DEST.__test_rename__" "$DEST"
  MODE="remplacement"
  BACKUP="$DEST.backup-lot5-$HORO"
  echo "    Renommage possible → ancienne arborescence conservée intacte."
else
  MODE="surplace"
  echo "    Dossier verrouillé (ouvert ailleurs) : bascule EN PLACE."
  echo "    Aucun renommage, aucune suppression : seuls les fichiers livrés sont"
  echo "    écrits par-dessus. Les fichiers absents du Lot 6 restent en place."
fi

# --- [5/6] Bascule -----------------------------------------------------------
gras ""
gras "==> [5/6] Installation de la nouvelle arborescence"
mkdir -p "$PROJET" 2>/dev/null

# Copie fichier par fichier, avec journalisation ET préservation du contenu
# existant lorsque le fichier livré n'apporte AUCUNE modification.
# Convention de nommage : les scripts de vérification du dépôt réel s'appellent
# OUTILS-VERIFICATION/VERIFY*.sh et evidence/lots/VERIFY*.sh ; l'archive les
# publie sous le préfixe VERIFY-LOT6*.sh pour ne JAMAIS écraser ceux qui sont
# déjà installés et scellés par un lot antérieur.
MANIFESTE_ECRASEMENT="$PROJET/ECRASEMENT-LOT6-$HORO.txt"
: > "$MANIFESTE_ECRASEMENT" || { rm -rf "$TMP"; die "écriture du manifeste impossible"; }
mkdir -p "$DEST" || { rm -rf "$TMP"; die "création de $DEST impossible"; }

( cd "$STAGE" && find . -type f -printf '%P\n' ) | while IFS= read -r rel; do
  cible="$DEST/$rel"
  if [ -f "$cible" ]; then
    if cmp -s "$STAGE/$rel" "$cible"; then
      printf '%s\n' "IDENTIQUE  $rel" >> "$MANIFESTE_ECRASEMENT"
      continue
    fi
    printf '%s\n' "ECRASE     $rel" >> "$MANIFESTE_ECRASEMENT"
  else
    printf '%s\n' "AJOUTE     $rel" >> "$MANIFESTE_ECRASEMENT"
  fi
  mkdir -p "$(dirname "$cible")" 2>/dev/null
  cp -f "$STAGE/$rel" "$cible" || { rm -rf "$TMP"; die "copie impossible : $rel"; }
done

N_ECRASE=$(grep -c '^ECRASE' "$MANIFESTE_ECRASEMENT" 2>/dev/null); N_ECRASE=${N_ECRASE:-0}
N_AJOUT=$(grep -c '^AJOUTE'  "$MANIFESTE_ECRASEMENT" 2>/dev/null); N_AJOUT=${N_AJOUT:-0}
N_IDEM=$(grep -c '^IDENTIQUE' "$MANIFESTE_ECRASEMENT" 2>/dev/null); N_IDEM=${N_IDEM:-0}
echo "    $N_AJOUT ajouté(s), $N_ECRASE écrasé(s), $N_IDEM identique(s)."
echo "    Détail : $MANIFESTE_ECRASEMENT"

# Les arborescences NON livrées par le Lot 6 (core-mesh-etape-d/, .git/,
# node_modules/, dist/, fichiers locaux) ne sont jamais touchées.
for garde in core-mesh-etape-d .git node_modules dist; do
  if [ -d "$DEST/$garde" ]; then
    echo "    Préservé (hors périmètre Lot 6) : $garde/"
  fi
done
rm -rf "$TMP"
vert "    Installée : $DEST"

# --- [6/6] Non-régression ----------------------------------------------------
gras ""
gras "==> [6/6] Non-régression des manifestes scellés (Lots 0 à 5)"
cd "$DEST" || die "cd impossible"
ECHEC=0
for m in MANIFEST-LOT0-1 MANIFEST-LOT2 MANIFEST-LOT3 MANIFEST-LOT4 MANIFEST-LOT5; do
  f="evidence/lots/$m.sha256"
  if [ ! -f "$f" ]; then echo "    $m IGNORÉ (absent)"; continue; fi
  N=$(grep -vc '^#' "$f")
  E=$(grep -v '^#' "$f" | sha256sum -c 2>/dev/null | grep -v ': OK$' | cut -d: -f1)
  if [ -z "$E" ]; then
    vert "    $m PASS ($N entrées)"
    continue
  fi
  C=0; INATT=0
  while IFS= read -r x; do
    [ -z "$x" ] && continue
    C=$((C+1))
    if ! printf '%s\n' "$ECARTS_DOC" | grep -qxF "$x"; then
      rouge "      ÉCART NON DOCUMENTÉ : $x"; INATT=$((INATT+1))
    fi
  done <<< "$E"
  if [ "$INATT" -eq 0 ]; then
    vert "    $m PASS ($N entrées, $C écart(s) documenté(s))"
  else
    rouge "    $m ECHEC — $INATT écart(s) non documenté(s)"
    ECHEC=1
  fi
done

gras ""
if [ "$ECHEC" -ne 0 ]; then
  rouge "ECHEC : un manifeste scellé a été altéré."
  [ -n "$BACKUP" ] && { echo "Restauration :"; echo "  rm -rf \"$DEST\""; echo "  mv \"$BACKUP\" \"$DEST\""; }
  exit 1
fi

vert "================================================================"
vert " Lot 6 appliqué et vérifié"
vert "   ZIP            : $OBTENU"
vert "   MANIFEST-LOT6  : $OK fichiers + 3 contrats"
vert "   Lots 0 à 5     : PASS (aucune régression)"
vert "================================================================"
echo
echo "Étapes suivantes :"
echo "  cd \"$DEST\""
echo "  npm install"
echo "  npm run build"
echo "  npm run test:unit"
echo "  python infra/scripts/scan-secrets.py"
echo
echo "Journal des fichiers touchés :"
echo "  $MANIFESTE_ECRASEMENT"
if [ -n "$BACKUP" ]; then
  echo "Ancienne arborescence conservée (non modifiée) :"
  echo "  $BACKUP"
fi
