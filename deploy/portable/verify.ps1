# Checks the running Veyra: health, sign-in protection, database integrity, foreign keys and attachment files.
# To also test a sign-in, set VEYRA_VERIFY_USERNAME and VEYRA_VERIFY_PASSWORD in this window first (not stored).
param([string]$HomeDir = '', [int]$Port = 0)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'common.psm1') -Force
Assert-VeyraNode | Out-Null
$toolArgs = @('verify'); if ($HomeDir) { $toolArgs += @("--home", $HomeDir) }; if ($Port -gt 0) { $toolArgs += @('--port', "$Port") }
Invoke-Portable -Arguments $toolArgs
