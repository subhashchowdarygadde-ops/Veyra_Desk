# Restores the packaged database into an empty data folder. Does nothing if a database already exists there.
param([string]$HomeDir = '')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'common.psm1') -Force
Assert-VeyraNode | Out-Null
$toolArgs = @('restore'); if ($HomeDir) { $toolArgs += @("--home", $HomeDir) }
Invoke-Portable -Arguments $toolArgs
