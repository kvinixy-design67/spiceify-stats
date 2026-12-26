# Spiceify Stats - installer for Windows (PowerShell 5.1+ / PowerShell 7+).
#
# Copies the background listener extension and the Custom App into your
# Spicetify config folder, registers both in the Spicetify config and applies
# the changes.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -ConfigDir "D:\spicetify"
#
# Config dir resolution (matches Spicetify CLI):
#   1. -ConfigDir parameter
#   2. $env:SPICETIFY_CONFIG
#   3. %APPDATA%\spicetify

param(
  [string]$ConfigDir = ""
)

$ErrorActionPreference = "Stop"

$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $ConfigDir -or $ConfigDir.Trim() -eq "") {
  if ($env:SPICETIFY_CONFIG) {
    $ConfigDir = $env:SPICETIFY_CONFIG
  } else {
    $ConfigDir = Join-Path $env:APPDATA "spicetify"
  }
}

$ExtSrc = Join-Path $RepoDir "extension\spiceify-stats.js"
$AppSrc = Join-Path $RepoDir "custom-app"
$ExtDst = Join-Path $ConfigDir "Extensions"
$AppDst = Join-Path $ConfigDir "CustomApps\spiceify-stats"

if (-not (Test-Path $ExtSrc) -or -not (Test-Path $AppSrc)) {
  Write-Host "error: could not find the extension\ and custom-app\ folders next to this script." -ForegroundColor Red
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

Write-Host "==> Installing Spiceify Stats into $ConfigDir"

New-Item -ItemType Directory -Force -Path $ExtDst | Out-Null
New-Item -ItemType Directory -Force -Path $AppDst | Out-Null
Copy-Item -Force $ExtSrc (Join-Path $ExtDst "spiceify-stats.js")

foreach ($f in @("index.js", "UI.js", "Tabs.js", "App.js", "manifest.json", "style.css")) {
  Copy-Item -Force (Join-Path $AppSrc $f) (Join-Path $AppDst $f)
}

Write-Host "==> Registering extension + custom app"
Invoke-Spicetify @("config", "extensions", "spiceify-stats.js")
Invoke-Spicetify @("config", "custom_apps", "spiceify-stats")

Write-Host "==> Applying Spicetify changes"
Invoke-Spicetify @("apply")

Write-Host ""
Write-Host "Spiceify Stats is installed." -ForegroundColor Green
Write-Host "  - If Spotify was already open, quit and reopen it, then click 'Spiceify Stats' in the left sidebar."
Write-Host "  - Play music for 30+ seconds per track; plays are counted automatically."
Write-Host "  - Right-click any track/album/artist -> 'Spicetify Stats: how many times have I listened?'"
Write-Host ""
Write-Host "Uninstall:"
Write-Host "  spicetify config extensions spiceify-stats.js- custom_apps spiceify-stats-"
Write-Host "  spicetify apply"
Write-Host "  Remove-Item -Recurse -Force (Join-Path '$ConfigDir' 'Extensions\spiceify-stats.js'), (Join-Path '$ConfigDir' 'CustomApps\spiceify-stats')"
