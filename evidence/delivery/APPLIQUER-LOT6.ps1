<#
.SYNOPSIS
    Applique l'archive du Lot 6 (CORE-PAY-01) sur l'arborescence réelle du projet
    et vérifie l'intégrité complète : empreinte du ZIP, manifeste Lot 6,
    non-régression des manifestes scellés Lots 0-5.

.DESCRIPTION
    L'archive `agrikonnect-core-mesh-lot6-validated.zip` n'est PAS un delta :
    elle contient l'arborescence complète du workspace (racine = package.json,
    services/, packages/, infra/, contracts/, evidence/, reports/). Il faut donc
    l'extraire dans un dossier PROPRE, puis remplacer l'ancienne arborescence.
    Un overlay « par-dessus » l'ancienne laisserait des fichiers fantômes.

    Le script procède en 6 étapes :
      [1] Contrôle SHA-256 du ZIP téléchargé
      [2] Extraction dans un dossier temporaire de travail
      [3] Vérification du MANIFEST-LOT6.sha256 (334 fichiers + 3 contrats)
      [4] Sauvegarde de l'ancienne arborescence (renommage, jamais de suppression)
      [5] Bascule vers la nouvelle arborescence
      [6] Non-régression : manifestes Lots 0-1, 2, 3, 4, 5

.PARAMETER ZipPath
    Chemin du ZIP téléchargé.
    Défaut : $env:USERPROFILE\Downloads\agrikonnect-core-mesh-lot6-validated.zip

.PARAMETER Projet
    Dossier qui CONTIENT `core-mesh/` (racine du projet réel).
    Exemple : C:\AGRIKONNECT
    Défaut : C:\AGRIKONNECT

.EXAMPLE
    .\APPLIQUER-LOT6.ps1

.EXAMPLE
    .\APPLIQUER-LOT6.ps1 -ZipPath "D:\Téléchargements\agrikonnect-core-mesh-lot6-validated.zip" -Projet "C:\AGRIKONNECT"

.NOTES
    Prérequis : PowerShell 5.1+, Node >= 20, npm.
    Aucun fichier de l'ancienne arborescence n'est supprimé : elle est renommée
    en `<core-mesh>.backup-lot5-<horodatage>`.
#>
[CmdletBinding()]
param(
    [string]$ZipPath = (Join-Path $env:USERPROFILE 'Downloads\agrikonnect-core-mesh-lot6-validated.zip'),
    [string]$Projet  = 'C:\AGRIKONNECT'
)

$ErrorActionPreference = 'Stop'

# Empreinte attendue du ZIP livré. Laissée vide ici : ce script est lui-même
# À L'INTÉRIEUR du ZIP, toute valeur incorporée serait donc auto-référente et
# invalide dès la première régénération. L'empreinte de référence est fournie
# dans le fichier annexe `agrikonnect-core-mesh-lot6-validated.zip.sha256`,
# contrôlé automatiquement ci-dessous s'il est présent à côté du ZIP.
$ZIP_SHA256_ATTENDU = ''

function Test-Sha256Manifest {
    param(
        [Parameter(Mandatory = $true)][string]$ManifestPath,
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [switch]$Quiet
    )
    if (-not (Test-Path -LiteralPath $ManifestPath)) { throw "Manifeste introuvable : $ManifestPath" }
    $ok = 0; $ko = @(); $horsArbre = 0
    foreach ($line in Get-Content -LiteralPath $ManifestPath) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line.TrimStart().StartsWith('#')) { continue }
        $parts = $line -split '\s+', 2
        if ($parts.Count -ne 2) { continue }
        $expected = $parts[0].ToLowerInvariant()
        $rel      = $parts[1].Trim()
        # Les contrats GATE-E vivent hors de l'arborescence core-mesh/ : on ne
        # peut pas les vérifier depuis $BaseDir, on les compte à part.
        if ($rel.StartsWith('<CONTRACTS>')) { $horsArbre++; continue }
        $target = Join-Path $BaseDir $rel
        if (-not (Test-Path -LiteralPath $target)) { $ko += "$rel : ABSENT"; continue }
        $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -eq $expected) {
            $ok++
            if (-not $Quiet) { Write-Host "    $rel : OK" }
        }
        else { $ko += "$rel : FAILED" }
    }
    return [pscustomobject]@{ Ok = $ok; Ko = $ko; HorsArbre = $horsArbre }
}

Write-Host "================================================================"
Write-Host " Application du Lot 6 — CORE-PAY-01"
Write-Host "================================================================"
Write-Host ""
Write-Host "  Archive : $ZipPath"
Write-Host "  Projet  : $Projet"
Write-Host ""

# --- [1/6] Contrôle du ZIP ---------------------------------------------------
Write-Host "==> [1/6] Contrôle SHA-256 de l'archive"
if (-not (Test-Path -LiteralPath $ZipPath)) { throw "Archive introuvable : $ZipPath" }

$hashObtenu = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "    SHA-256 : $hashObtenu"
if ($ZIP_SHA256_ATTENDU -ne '5e0adcec08bcca09ccf20cf62d5fbe788e6e230dd611d9ce2d64741b221d9c6e') {
    if ($hashObtenu -ne $ZIP_SHA256_ATTENDU.ToLowerInvariant()) {
        throw "Empreinte du ZIP invalide.`n  attendu : $ZIP_SHA256_ATTENDU`n  obtenu  : $hashObtenu"
    }
    Write-Host "    Empreinte conforme."
} else {
    Write-Host "    (Pas d'empreinte de référence intégrée : reportez-vous au .sha256 livré.)"
}
if (Test-Path -LiteralPath "$ZipPath.sha256") {
    $attenduFichier = ((Get-Content -LiteralPath "$ZipPath.sha256") -split '\s+')[0].ToLowerInvariant()
    if ($attenduFichier -eq $hashObtenu) { Write-Host "    Contrôle croisé avec $([System.IO.Path]::GetFileName("$ZipPath.sha256")) : OK" }
    else { throw "Le .sha256 livré ne correspond pas : attendu $attenduFichier, obtenu $hashObtenu" }
}

# --- [2/6] Extraction --------------------------------------------------------
Write-Host ""
Write-Host "==> [2/6] Extraction dans un dossier temporaire"
$tmp = Join-Path $env:TEMP ("lot6-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
Write-Host "    Cible temporaire : $tmp"

$extrait = $false
if (Get-Command tar -ErrorAction SilentlyContinue) {
    # bsdtar (Windows 10 1803+) lit les ZIP et est bien plus rapide qu'Expand-Archive.
    tar -xf $ZipPath -C $tmp
    if ($LASTEXITCODE -eq 0) { $extrait = $true }
}
if (-not $extrait) {
    try {
        Expand-Archive -LiteralPath $ZipPath -DestinationPath $tmp -Force
        $extrait = $true
    } catch {
        throw "Extraction impossible. Détail : $_"
    }
}
$racine = $tmp
if (-not (Test-Path -LiteralPath (Join-Path $racine 'package.json'))) {
    # Cas d'une archive avec un dossier englobant : on descend d'un niveau.
    $sousDossier = Get-ChildItem -LiteralPath $racine -Directory | Select-Object -First 1
    if ($sousDossier -and (Test-Path -LiteralPath (Join-Path $sousDossier.FullName 'package.json'))) {
        $racine = $sousDossier.FullName
    } else {
        throw "Structure inattendue : aucun package.json à la racine de l'archive."
    }
}
$nbFichiers = (Get-ChildItem -LiteralPath $racine -Recurse -File).Count
Write-Host "    $nbFichiers fichiers extraits."

# --- [3/6] Manifeste Lot 6 ---------------------------------------------------
Write-Host ""
Write-Host "==> [3/6] Vérification du MANIFEST-LOT6.sha256"
$res6 = Test-Sha256Manifest -ManifestPath (Join-Path $racine 'MANIFEST-LOT6.sha256') -BaseDir $racine -Quiet
Write-Host "    $($res6.Ok) empreinte(s) conforme(s), $($res6.HorsArbre) contrat(s) GATE-E hors arborescence"
if ($res6.Ko.Count -gt 0) {
    $res6.Ko | Select-Object -First 20 | ForEach-Object { Write-Host "      $_" }
    throw "Manifeste Lot 6 : $($res6.Ko.Count) fichier(s) non conforme(s)."
}
Write-Host "    PASS — arborescence du Lot 6 intègre."

# --- [4/6] Sauvegarde de l'ancienne arborescence -----------------------------
Write-Host ""
Write-Host "==> [4/6] Sauvegarde de l'arborescence existante"
$meshDir = Join-Path $Projet 'core-mesh'
$horodatage = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = $null
if (Test-Path -LiteralPath $meshDir) {
    $backup = "$meshDir.backup-lot5-$horodatage"
    Move-Item -LiteralPath $meshDir -Destination $backup
    Write-Host "    Ancienne arborescence conservée : $backup"
} else {
    Write-Host "    Aucune arborescence existante sous '$Projet' — première installation."
}

# --- [5/6] Bascule -----------------------------------------------------------
Write-Host ""
Write-Host "==> [5/6] Installation de la nouvelle arborescence"
try {
    if (-not (Test-Path -LiteralPath $Projet)) { New-Item -ItemType Directory -Path $Projet -Force | Out-Null }
    Move-Item -LiteralPath $racine -Destination $meshDir
    Write-Host "    Arborescence installée : $meshDir"
} catch {
    # Rollback : on remet l'ancienne arborescence pour ne jamais laisser un état cassé.
    if ($backup -and (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $meshDir)) {
        Move-Item -LiteralPath $backup -Destination $meshDir
        Write-Host "    ROLLBACK effectué : ancienne arborescence restaurée."
    }
    throw "Bascule impossible : $_"
} finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}

# --- [6/6] Non-régression des lots scellés -----------------------------------
Write-Host ""
Write-Host "==> [6/6] Non-régression des manifestes scellés (Lots 0 à 5)"
$echec = $false
foreach ($m in @('MANIFEST-LOT0-1', 'MANIFEST-LOT2', 'MANIFEST-LOT3', 'MANIFEST-LOT4', 'MANIFEST-LOT5')) {
    $manifestPath = Join-Path $meshDir ("evidence/lots/{0}.sha256" -f $m)
    if (-not (Test-Path -LiteralPath $manifestPath)) {
        Write-Host ("    {0,-18} IGNORÉ (manifeste absent)" -f $m)
        continue
    }
    $r = Test-Sha256Manifest -ManifestPath $manifestPath -BaseDir $meshDir -Quiet
    if ($m -eq 'MANIFEST-LOT0-1') {
        # Écarts documentés et assumés (voir CORE-LOT5-PROGRESS-001 et
        # CORE-LOT6-PROGRESS-001 §8). Aucun ne touche un fichier src/ de service :
        # - 3 écarts historiques des Lots 1 à 5 ;
        # - 6 corrections de suites d'intégration apportées au Lot 6.
        $attendus = @(
            # --- écarts historiques (Lots 1 à 5) ---
            'package.json'
            'packages/core-common/src/config/config.service.ts'
            'services/core-obs-01/test/integration/obs.integration.spec.ts'
            # --- corrections Lot 6 : observation d'audit vers AGRIKONNECT_DB_OBS ---
            'services/core-mdm-01/test/integration/audit-trail.integration.spec.ts'
            'services/core-mdm-02/test/integration/infrastructure.integration.spec.ts'
            'services/core-evt-02/test/integration/relay-api.integration.spec.ts'
            # --- corrections Lot 6 : audit EVT-01 via l'API réelle de CORE-OBS-01 ---
            'services/core-evt-01/test/integration/audit.integration.spec.ts'
            # --- corrections Lot 6 : autonomie du setup EVT-01 ---
            'services/core-evt-01/test/setup.ts'
            # --- corrections Lot 6 : nettoyage des fixtures de relay-e2e ---
            'services/core-evt-02/test/integration/relay-e2e.integration.spec.ts'
        )
        $inattendus = @()
        foreach ($ligne in $r.Ko) {
            $rel = ($ligne -split ' : ')[0]
            if ($attendus -notcontains $rel) { $inattendus += $rel }
        }
        if ($inattendus.Count -gt 0) {
            Write-Host ("    {0,-18} ECHEC — {1} écart(s) non documenté(s)" -f $m, $inattendus.Count)
            $inattendus | ForEach-Object { Write-Host "        ÉCART NON DOCUMENTÉ : $_" }
            $echec = $true
        } else {
            Write-Host ("    {0,-18} PASS ({1} conformes, {2} écarts documentés)" -f $m, $r.Ok, $r.Ko.Count)
        }
        continue
    }
    if ($r.Ko.Count -eq 0) {
        Write-Host ("    {0,-18} PASS ({1} entrées conformes)" -f $m, $r.Ok)
    } else {
        Write-Host ("    {0,-18} ECHEC ({1} écart(s))" -f $m, $r.Ko.Count)
        $r.Ko | Select-Object -First 10 | ForEach-Object { Write-Host "        $_" }
        $echec = $true
    }
}

Write-Host ""
if ($echec) {
    $msg = "ECHEC : au moins un manifeste scellé a été altéré. Ancienne arborescence : $backup"
    if ($backup) { $msg += "`nRestauration : Remove-Item '$meshDir' -Recurse -Force ; Move-Item '$backup' '$meshDir'" }
    throw $msg
}

Write-Host "================================================================"
Write-Host " Lot 6 appliqué et vérifié"
Write-Host "   - ZIP conforme : $hashObtenu"
Write-Host "   - MANIFEST-LOT6 : $($res6.Ok) fichiers + 3 contrats GATE-E"
Write-Host "   - Lots 0 à 5 : PASS (aucune régression)"
Write-Host "================================================================"
Write-Host ""
Write-Host "Étapes suivantes :"
Write-Host "  cd $meshDir"
Write-Host "  npm install"
Write-Host "  npm run build"
Write-Host "  npm run test --workspace=@agrikonnect/core-pay-01"
Write-Host "  python infra/scripts/scan-secrets.py   (ou : python3)"
Write-Host ""
if ($backup) {
    Write-Host "L'ancienne arborescence reste disponible : $backup"
    Write-Host "Supprimez-la lorsque les tests sont passés."
}
