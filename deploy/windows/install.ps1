<#
  Installs or upgrades Veyra on Windows.

  install.ps1 -InstallDir <app folder> -DataDir <data folder> [-BackupDir <folder>]

  - The data folder must be outside the source folder and outside the install folder.
  - Fresh install: creates an empty database in DataDir and config\veyra.env. No demo or pilot data is loaded.
  - Upgrade (DataDir already has tracker.db): takes a consistent backup into BackupDir first, then copies the new
    application files and applies the additive schema migration. The database is never replaced or reset.
  - Run start.ps1 afterwards. Create the first administrator with: node scripts\create-admin.js (see WINDOWS_SETUP.md).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$DataDir,
  [string]$BackupDir
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'veyra-common.psm1') -Force

$source = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not (Test-Path (Join-Path $source 'server\index.js'))) { throw 'install.ps1 must be run from the deploy\windows folder of the Veyra source.' }
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$DataDir = [IO.Path]::GetFullPath($DataDir)

function Test-Inside($child, $parent) {
  $c = $child.TrimEnd('\') + '\'
  $p = $parent.TrimEnd('\') + '\'
  return $c.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)
}
if (Test-Inside $DataDir $source) { throw 'The data folder must not be inside the source folder.' }
if (Test-Inside $DataDir $InstallDir) { throw 'The data folder must not be inside the install folder.' }
if (Test-Inside $InstallDir $DataDir) { throw 'The install folder must not be inside the data folder.' }

$version = Assert-NodeVersion
Write-Host "Node.js $version"

New-Item -ItemType Directory -Force -Path $InstallDir, $DataDir | Out-Null
$dbFile = Join-Path $DataDir 'tracker.db'
$upgrade = Test-Path $dbFile
$envFile = Join-Path $InstallDir 'config\veyra.env'
$runtime = @{ DATA_DIR = $DataDir }

if ($upgrade) {
  if (-not $BackupDir) { $BackupDir = Join-Path (Split-Path -Parent $DataDir) ('veyra-backups\' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
  $BackupDir = [IO.Path]::GetFullPath($BackupDir)
  Write-Host "Existing database found. Taking a backup first into $BackupDir"
  Invoke-NodeScript -Root $source -Script 'scripts\backup.js' -Arguments @($BackupDir) -Environment $runtime
} else {
  Write-Host 'No existing database: installing a fresh, empty one.'
}

# Copy application files. Data, history, tests and local archives are not copied. /E keeps existing files (no mirror).
$excludeDirs = @('data', '.git', 'tests', 'node_modules', 'deploy')
$null = robocopy $source $InstallDir /E /XD $excludeDirs /XF '*.zip' '.env*' '*.log' '*.db' '*.db-wal' '*.db-shm' /NFL /NDL /NJH /NJS /NP
if ($LASTEXITCODE -ge 8) { throw "Copying the application failed (robocopy exit $LASTEXITCODE)." }
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'config'), (Join-Path $InstallDir 'logs'), (Join-Path $InstallDir 'run') | Out-Null
# Operating scripts go to the install folder. install.ps1 itself stays with the source, for upgrades.
Copy-Item (Join-Path $source 'deploy\windows\start.ps1'), (Join-Path $source 'deploy\windows\stop.ps1'), (Join-Path $source 'deploy\windows\veyra-common.psm1') -Destination $InstallDir -Force

if (-not (Test-Path $envFile)) {
  $template = Get-Content -LiteralPath (Join-Path $source 'deploy\windows\veyra.env.example') -Raw
  $template = $template -replace '(?m)^DATA_DIR=.*$', ("DATA_DIR=" + $DataDir)
  Set-Content -LiteralPath $envFile -Value $template -Encoding ASCII
  Write-Host "Created $envFile. Review PORT, HOST and PUBLIC_URL before starting."
} else {
  Write-Host "Kept existing $envFile."
}

# Schema migration: additive, and it never seeds data. Output lists the table row counts.
Invoke-NodeScript -Root $InstallDir -Script 'scripts\migrate.js' -Environment $runtime
Write-Host ''
Write-Host "Installed to $InstallDir. Data is in $DataDir."
if ($upgrade) { Write-Host "Backup of the previous database: $BackupDir" }
Write-Host 'Next: .\start.ps1 . The first administrator: node scripts\create-admin.js (see docs\WINDOWS_SETUP.md).'
