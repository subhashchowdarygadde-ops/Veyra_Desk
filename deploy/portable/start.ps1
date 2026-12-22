# Starts an installed Veyra in the background and waits until it answers on its port.
param([string]$HomeDir = '', [int]$Port = 0)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'common.psm1') -Force
Assert-VeyraNode | Out-Null
$toolArgs = @('start'); if ($HomeDir) { $toolArgs += @("--home", $HomeDir) }; if ($Port -gt 0) { $toolArgs += @('--port', "$Port") }
Invoke-Portable -Arguments $toolArgs
