# Application du Lot 6 (CORE-PAY-01) — commandes Windows

Archive : `agrikonnect-core-mesh-lot6-validated.zip`
Empreinte SHA-256 : `a6ba89787ea91270f33f21126139d7db0664a37d09d300fca89091cae6a9ee61`
Taille : 338 entrées — arborescence **complète** (pas un delta).

---

## Option A — Script automatique (recommandé)

Le script fait tout : contrôle du ZIP, extraction, vérification du manifeste,
sauvegarde de l'ancienne arborescence, bascule, et non-régression des Lots 0 à 5.
En cas d'échec, l'ancienne arborescence est automatiquement restaurée.

```powershell
# 1. Récupérer le script depuis le ZIP téléchargé
$ZIP = "$env:USERPROFILE\Downloads\agrikonnect-core-mesh-lot6-validated.zip"
$TMP = "$env:TEMP\lot6-script"
Remove-Item $TMP -Recurse -Force -ErrorAction SilentlyContinue
Expand-Archive -LiteralPath $ZIP -DestinationPath $TMP -Force

# 2. Lancer (adapter -Projet à votre racine réelle)
& "$TMP\evidence\delivery\APPLIQUER-LOT6.ps1" `
    -ZipPath $ZIP `
    -Projet  "C:\AGRIKONNECT"
```

Si PowerShell bloque le script (politique d'exécution) :

```powershell
powershell -ExecutionPolicy Bypass -File "$TMP\evidence\delivery\APPLIQUER-LOT6.ps1" -ZipPath $ZIP -Projet "C:\AGRIKONNECT"
```

---

## Option B — Commandes manuelles

⚠️ **Ne pas extraire par-dessus l'ancienne arborescence** : les fichiers supprimés
entre deux lots resteraient en place. On extrait dans un dossier propre, puis on remplace.

```powershell
# --- Variables -------------------------------------------------------------
$ZIP       = "$env:USERPROFILE\Downloads\agrikonnect-core-mesh-lot6-validated.zip"
$PROJET    = "C:\AGRIKONNECT"
$ATTENDU   = "a6ba89787ea91270f33f21126139d7db0664a37d09d300fca89091cae6a9ee61"

# --- [1] Contrôler l'archive ----------------------------------------------
(Get-FileHash -LiteralPath $ZIP -Algorithm SHA256).Hash.ToLower()
# doit afficher : a6ba89787ea91270f33f21126139d7db0664a37d09d300fca89091cae6a9ee61

# --- [2] Extraire dans un dossier neuf ------------------------------------
$NEW = "$PROJET\core-mesh-NOUVEAU"
Remove-Item $NEW -Recurse -Force -ErrorAction SilentlyContinue
# tar (Windows 10/11) lit les ZIP et est bien plus rapide qu'Expand-Archive
tar -xf $ZIP -C $PROJET --force-local 2>$null
Rename-Item "$PROJET\core-mesh" $NEW -ErrorAction SilentlyContinue
# si le ZIP s'est extrait à la racine du projet, le dossier s'appelle déjà core-mesh

# --- [3] Vérifier le manifeste --------------------------------------------
cd $NEW
Get-Content MANIFEST-LOT6.sha256 |
  Where-Object { $_ -notmatch '^\s*#' -and $_ -notmatch '<CONTRACTS>' } |
  ForEach-Object {
    $h, $f = $_ -split '\s+', 2
    $a = (Get-FileHash -LiteralPath $f.Trim() -Algorithm SHA256).Hash.ToLower()
    if ($a -ne $h) { Write-Host "FAILED : $f" -ForegroundColor Red }
  }
Write-Host "Manifeste vérifié (aucune ligne FAILED = OK)" -ForegroundColor Green

# --- [4] Sauvegarder l'ancienne, puis basculer ----------------------------
cd $PROJET
$BACKUP = "core-mesh.backup-lot5-$(Get-Date -Format yyyyMMdd-HHmmss)"
Move-Item "core-mesh" $BACKUP          # jamais de suppression
Move-Item "core-mesh-NOUVEAU" "core-mesh"

# --- [5] Reconstruire -----------------------------------------------------
cd "$PROJET\core-mesh"
npm install
npm run build
npm run lint
npm run lint:tests
```

---

## Option C — Bash / WSL / Linux / macOS

```bash
ZIP=~/Téléchargements/agrikonnect-core-mesh-lot6-validated.zip
PROJET=~/AGRIKONNECT

# [1] Contrôle
sha256sum "$ZIP"
# → a6ba89787ea91270f33f21126139d7db0664a37d09d300fca89091cae6a9ee61

# [2] Extraction dans un dossier neuf
rm -rf "$PROJET/core-mesh-NOUVEAU"
mkdir -p "$PROJET/core-mesh-NOUVEAU"
unzip -q "$ZIP" -d "$PROJET/core-mesh-NOUVEAU"

# [3] Manifeste
cd "$PROJET/core-mesh-NOUVEAU"
grep -v '^#' MANIFEST-LOT6.sha256 | grep -v '<CONTRACTS>' | sha256sum -c --quiet \
  && echo "MANIFEST-LOT6 : PASS"

# [4] Bascule
cd "$PROJET"
mv core-mesh "core-mesh.backup-lot5-$(date +%Y%m%d-%H%M%S)"
mv core-mesh-NOUVEAU core-mesh

# [5] Build + tests
cd core-mesh
npm install && npm run build && npm run lint && npm run lint:tests
```

---

## Après application

```powershell
cd C:\AGRIKONNECT\core-mesh
npm run test:unit                        # 368 tests attendus
npm run test:integration                 # 197 tests — exige PostgreSQL/Vault/Redis/Keycloak
npm run test                             # 565 tests au total
python infra\scripts\scan-secrets.py     # doit afficher : VIERGE
```

Les suites d'**intégration** requièrent l'infrastructure (PostgreSQL `:55433`,
Vault `:18200`, Redis `:56380`, Keycloak `:18080`, CORE-OBS-01 `:13001`) et les
fichiers runtime sous `/tmp/agrikonnect-core-mesh-test/`. Sans elle, seuls les
tests unitaires (368) s'exécutent.

---

## Ce que contient l'archive

| Élément | Détail |
|---|---|
| Racine | `package.json`, `tsconfig.json`, `package-lock.json` |
| `services/` | 7 workspaces dont **`core-pay-01`** (nouveau) |
| `packages/` | `core-common` |
| `infra/` | `config/`, `scripts/` (dont `scan-secrets.py`) |
| `evidence/lots/` | manifestes scellés Lots 0-1 → 5 (intacts) |
| `evidence/lot6/` | 6 journaux de gate (build, lint, tests) |
| `evidence/delivery/` | `APPLIQUER-LOT6.ps1` + archives Lots 0-5 |
| `MANIFEST-LOT6.sha256` | 339 entrées vérifiables |
| `CORE-LOT6-PROGRESS-001.md` | rapport de lot complet |

**Non inclus** (à reconstruire) : `node_modules/`, `dist/`.
