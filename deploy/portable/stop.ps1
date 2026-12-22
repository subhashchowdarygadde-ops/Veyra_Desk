# Stops the Veyra server started by start.ps1. Asks it to close first; forces only a verified Veyra process.
param([string]$HomeDir = '')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'common.psm1') -Force
Assert-VeyraNode | Out-Null
$toolArgs = @('stop'); if ($HomeDir) { $toolArgs += @("--home", $HomeDir) }
Invoke-Portable -Arguments $toolArgs
