<#
.SYNOPSIS
    Applique le delta Lot 5 (CORE-EVT-02) sur une arborescence déjà extraite
    de agrikonnect-core-mesh-lots0-4-validated.zip, puis reconstruit et vérifie
    les manifestes 0 → 5.

.DESCRIPTION
    PowerShell n'a pas d'équivalent natif de « sha256sum -c » : ce script
    recalcule lui-même chaque empreinte listée dans les fichiers .sha256.

.PARAMETER Cible
    Dossier qui CONTIENT `core-mesh/` (racine de l'archive Lots 0-4),
    pas `core-mesh/` lui-même.

.EXAMPLE
    .\COMMANDE-APPLICATION.ps1 -Cible C:\AGRIKONNECT\agrikonnect-core-mesh-lots0-4-validated

.NOTES
    Prérequis : PowerShell 5.1+, Node >= 20, npm. `Expand-Archive` est lent sur
    de gros ZIP ; `tar -xf` (Windows 10+) est utilisé quand disponible.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Cible
)

$ErrorActionPreference = 'Stop'

function Test-Sha256Manifest {
    param(
        [Parameter(Mandatory = $true)][string]$ManifestPath,
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [switch]$Quiet
    )
    if (-not (Test-Path -LiteralPath $ManifestPath)) {
        throw "Manifeste introuvable : $ManifestPath"
    }
    $ok = 0; $ko = @()
    foreach ($line in Get-Content -LiteralPath $ManifestPath) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line.TrimStart().StartsWith('#')) { continue }
        $parts = $line -split '\s+', 2
        if ($parts.Count -ne 2) { continue }
        $expected = $parts[0].ToLowerInvariant()
        $rel = $parts[1].Trim()
        $target = Join-Path $BaseDir $rel
        if (-not (Test-Path -LiteralPath $target)) {
            $ko += "$rel : ABSENT"
            continue
        }
        $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -eq $expected) {
            $ok++
            if (-not $Quiet) { Write-Host "    $rel : OK" }
        }
        else {
            $ko += "$rel : FAILED"
        }
    }
    return [pscustomobject]@{ Ok = $ok; Ko = $ko }
}

# --- [0/6] Empreinte de l'archive delta -------------------------------------
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$zipL5 = Join-Path $scriptDir 'agrikonnect-core-mesh-lot5-validated.zip'
$shaL5 = "$zipL5.sha256"
if (-not (Test-Path -LiteralPath $zipL5)) { throw "Archive delta introuvable : $zipL5" }

Write-Host "==> [0/6] Contrôle de l'empreinte de l'archive delta"
$attendu = ((Get-Content -LiteralPath $shaL5) -split '\s+')[0].ToLowerInvariant()
$obtenu = (Get-FileHash -LiteralPath $zipL5 -Algorithm SHA256).Hash.ToLowerInvariant()
if ($obtenu -ne $attendu) { throw "Empreinte de l'archive invalide.`n  attendu : $attendu`n  obtenu  : $obtenu" }
Write-Host "    agrikonnect-core-mesh-lot5-validated.zip : OK"

$meshDir = Join-Path $Cible 'core-mesh'
if (-not (Test-Path -LiteralPath $meshDir)) {
    throw "core-mesh introuvable sous '$Cible'. Indiquez le dossier qui CONTIENT core-mesh/."
}

# --- [1/6] Application du delta ---------------------------------------------
Write-Host ""
Write-Host "==> [1/6] Application du delta Lot 5 (overlay, sans écraser les Lots 2-4)"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("lot5-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

# Trois voies, dans l'ordre de robustesse :
#   1. bsdtar (Windows 10+/11) — gère ZIP et TAR, et le reconnaît tout seul ;
#   2. Expand-Archive — toujours disponible, mais lent sur un gros ZIP ;
#   3. tar de Git-for-Windows / MSYS — uniquement si le fichier EST un TAR.
$extrait = $false
if ($IsWindows -and (Get-Command tar -ErrorAction SilentlyContinue)) {
    tar -xf $zipL5 -C $tmp
    if ($LASTEXITCODE -eq 0) { $extrait = $true }
}
if (-not $extrait) {
    try {
        Expand-Archive -LiteralPath $zipL5 -DestinationPath $tmp -Force
        $extrait = $true
    }
    catch {
        throw "Extraction impossible (ni bsdtar ni Expand-Archive). Détail : $_"
    }
}
if (-not $extrait) { throw "Extraction du delta impossible." }

Copy-Item -Path (Join-Path $tmp '*') -Destination $meshDir -Recurse -Force
Remove-Item -LiteralPath $tmp -Recurse -Force

# --- [2/6] Empreintes après application -------------------------------------
Write-Host ""
Write-Host "==> [2/6] Vérification des empreintes APRÈS application"
$res = Test-Sha256Manifest -ManifestPath (Join-Path $meshDir 'APRES-APPLICATION.sha256') -BaseDir $meshDir -Quiet
if ($res.Ko.Count -gt 0) {
    $res.Ko | ForEach-Object { Write-Host "    $_" }
    throw "Échec : $($res.Ko.Count) fichier(s) non conforme(s)."
}
Write-Host "    $($res.Ok)/$($res.Ok) empreintes conformes"

# --- [3/6] Lots 2 à 5 -------------------------------------------------------
Write-Host ""
Write-Host "==> [3/6] Preuve qu'aucun fichier scellé des Lots 2-4 n'a été altéré"
$failed = $false
foreach ($m in @('MANIFEST-LOT2', 'MANIFEST-LOT3', 'MANIFEST-LOT4', 'MANIFEST-LOT5')) {
    $manifestPath = Join-Path $meshDir "evidence/lots/$m.sha256"
    $r = Test-Sha256Manifest -ManifestPath $manifestPath -BaseDir $meshDir -Quiet
    if ($r.Ko.Count -eq 0) {
        Write-Host ("    {0,-16} PASS ({1} entrées)" -f $m, $r.Ok)
    }
    else {
        Write-Host ("    {0,-16} ECHEC" -f $m)
        $r.Ko | ForEach-Object { Write-Host "        $_" }
        $failed = $true
    }
}

# --- [4/6] Évolutions documentées de MANIFEST-LOT0-1 ------------------------
Write-Host ""
Write-Host "==> [4/6] MANIFEST-LOT0-1 : contrôle des évolutions documentées"
$attendus = @(
    'package.json'
    'packages/core-common/src/config/config.service.ts'
    'services/core-obs-01/test/integration/obs.integration.spec.ts'
)
$r01 = Test-Sha256Manifest -ManifestPath (Join-Path $meshDir 'evidence/lots/MANIFEST-LOT0-1.sha256') -BaseDir $meshDir -Quiet
$inattendus = @()
foreach ($ligne in $r01.Ko) {
    $rel = ($ligne -split ' : ')[0]
    Write-Host "    $ligne"
    if ($attendus -notcontains $rel) { $inattendus += $rel }
}
if ($inattendus.Count -gt 0) {
    $inattendus | ForEach-Object { Write-Host "    ÉCART NON DOCUMENTÉ : $_" }
    $failed = $true
}
else {
    Write-Host "    PASS — seuls les 3 écarts documentés sont présents"
}

# --- [5/6] Installation, build, lint ---------------------------------------
Write-Host ""
Write-Host "==> [5/6] Installation, build et lint du workspace racine"
Push-Location $meshDir
try {
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install a échoué." }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build a échoué." }
    npm run lint
    if ($LASTEXITCODE -ne 0) { throw "npm run lint a échoué." }
    npm run lint:tests
    if ($LASTEXITCODE -ne 0) { throw "npm run lint:tests a échoué." }

    # --- [6/6] Tests du workspace Lot 5 -----------------------------------
    Write-Host ""
    Write-Host "==> [6/6] Tests du seul workspace Lot 5"
    $runtime = '/tmp/agrikonnect-core-mesh-test/runtime-core-evt-02.json'
    if ($env:CORE_RUNTIME_FILE -or (Test-Path -LiteralPath $runtime)) {
        npm test --workspace=@agrikonnect/core-evt-02
        if ($LASTEXITCODE -ne 0) { throw "Les tests du Lot 5 ont échoué." }
    }
    else {
        Write-Host "    IGNORÉ — infrastructure de test absente."
        Write-Host "    Les suites d'intégration exigent PostgreSQL AGRIKONNECT_DB_02, Vault,"
        Write-Host "    Redis, Keycloak et CORE-OBS-01, ainsi que le fichier runtime."
        Write-Host "    Provisionnement : infra/scripts/provision_evt_02_test_services.py"
    }
}
finally {
    Pop-Location
}

Write-Host ""
if ($failed) {
    throw "ECHEC : au moins un contrôle d'intégrité a échoué."
}
Write-Host "================================================================"
Write-Host " Lot 5 appliqué et vérifié — manifestes Lots 2 à 5 : OK"
Write-Host "================================================================"
