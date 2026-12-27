# Spiceify Stats + Spiceify Crossfade - installer for Windows (PowerShell 5.1+ / PowerShell 7+).
#
# Copies the background listener extension, the Custom App dashboard and the
# standalone Crossfade extension into your Spicetify config folder, registers
# them in the Spicetify config and applies the changes.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -StatsOnly
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -CrossfadeOnly
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -ConfigDir "D:\spicetify"
#
# Config dir resolution (matches Spicetify CLI):
#   1. -ConfigDir parameter
#   2. $env:SPICETIFY_CONFIG
#   3. %APPDATA%\spicetify

param(
  [string]$ConfigDir = "",
  [switch]$StatsOnly,
  [switch]$CrossfadeOnly
)

$ErrorActionPreference = "Stop"

if ($StatsOnly -and $CrossfadeOnly) {
  Write-Host "error: use either -StatsOnly or -CrossfadeOnly, not both." -ForegroundColor Red
  exit 2
}
$InstallStats = -not $CrossfadeOnly
$InstallCrossfade = -not $StatsOnly

$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $ConfigDir -or $ConfigDir.Trim() -eq "") {
  if ($env:SPICETIFY_CONFIG) {
    $ConfigDir = $env:SPICETIFY_CONFIG
  } else {
    $ConfigDir = Join-Path $env:APPDATA "spicetify"
  }
}

$StatsExtSrc = Join-Path $RepoDir "extension\spiceify-stats.js"
$AppSrc = Join-Path $RepoDir "custom-app"
$CrossfadeSrc = Join-Path $RepoDir "crossfade\spiceify-crossfade.js"
$ExtDst = Join-Path $ConfigDir "Extensions"
$AppDst = Join-Path $ConfigDir "CustomApps\spiceify-stats"

if ($InstallStats -and (-not (Test-Path $StatsExtSrc) -or -not (Test-Path $AppSrc))) {
  Write-Host "error: could not find extension\spiceify-stats.js and custom-app\ next to this script." -ForegroundColor Red
  Write-Host "       Run the script from a clone/download of the spiceify-stats repo."
  exit 1
}
if ($InstallCrossfade -and -not (Test-Path $CrossfadeSrc)) {
  Write-Host "error: could not find crossfade\spiceify-crossfade.js next to this script." -ForegroundColor Red
  Write-Host "       Run the script from a clone/download of the spiceify-stats repo."
  exit 1
}

if (-not (Get-Command spicetify -ErrorAction SilentlyContinue)) {
  Write-Host "error: the Spicetify CLI was not found in PATH." -ForegroundColor Red
  Write-Host "       Install Spicetify first: https://spicetify.app/docs/getting-started"
  exit 1
}

function Invoke-Spicetify {
  param([string[]]$SpiceArgs)
  & spicetify @SpiceArgs
  if ($LASTEXITCODE -ne 0) {
    throw "spicetify $($SpiceArgs -join ' ') failed with exit code $LASTEXITCODE"
  }
}

Write-Host "==> Installing into $ConfigDir"
New-Item -ItemType Directory -Force -Path $ExtDst | Out-Null

if ($InstallStats) {
  New-Item -ItemType Directory -Force -Path $AppDst | Out-Null
  Copy-Item -Force $StatsExtSrc (Join-Path $ExtDst "spiceify-stats.js")
  foreach ($f in @("index.js", "UI.js", "Tabs.js", "App.js", "manifest.json", "style.css")) {
    Copy-Item -Force (Join-Path $AppSrc $f) (Join-Path $AppDst $f)
  }
  Write-Host "==> Registering Spiceify Stats (listener extension + custom app)"
  Invoke-Spicetify @("config", "extensions", "spiceify-stats.js")
  Invoke-Spicetify @("config", "custom_apps", "spiceify-stats")
}

if ($InstallCrossfade) {
  Copy-Item -Force $CrossfadeSrc (Join-Path $ExtDst "spiceify-crossfade.js")
  Write-Host "==> Registering Spiceify Crossfade (extension)"
  Invoke-Spicetify @("config", "extensions", "spiceify-crossfade.js")
}

Write-Host "==> Applying Spicetify changes"
Invoke-Spicetify @("apply")

Write-Host ""
Write-Host "Done. Installed:" -ForegroundColor Green
if ($InstallStats) {
  Write-Host "  - Spiceify Stats: click 'Spiceify Stats' in the left sidebar; plays count automatically after 30s (or 50% of short tracks)."
}
if ($InstallCrossfade) {
  Write-Host "  - Spiceify Crossfade: click the crossfade button in the playbar (right side) to turn Spotify's native crossfade on/off and set its 1–12 s length."
}
Write-Host "  - If Spotify was already open, quit and reopen it to load the changes."
Write-Host ""
Write-Host "Uninstall:"
if ($InstallStats) {
  Write-Host "  spicetify config extensions spiceify-stats.js-"
  Write-Host "  spicetify config custom_apps spiceify-stats-"
}
if ($InstallCrossfade) {
  Write-Host "  spicetify config extensions spiceify-crossfade.js-"
}
Write-Host "  spicetify apply"
if ($InstallStats) {
  Write-Host "  Remove-Item -Force (Join-Path '$ExtDst' 'spiceify-stats.js')"
  Write-Host "  Remove-Item -Recurse -Force (Join-Path '$AppDst')"
}
if ($InstallCrossfade) {
  Write-Host "  Remove-Item -Force (Join-Path '$ExtDst' 'spiceify-crossfade.js')"
}
