# Installs Veyra from this backup folder, starts it on http://localhost:3000 and runs the checks.
# Usage:  .\deployment\install.ps1                 (installs to %LOCALAPPDATA%\Veyra)
#         .\deployment\install.ps1 -HomeDir D:\Veyra -Port 3000
# It never overwrites an existing installation or an existing database.
param([string]$HomeDir = '', [int]$Port = 0)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'common.psm1') -Force
$version = Assert-VeyraNode
Write-Host "Node.js $version found."
$toolArgs = @('install')
if ($HomeDir) { $toolArgs += @("--home", $HomeDir) }
if ($Port -gt 0) { $toolArgs += @('--port', "$Port") }
Invoke-Portable -Arguments $toolArgs
$toolVerifyArgs = @('verify')
if ($HomeDir) { $toolVerifyArgs += @("--home", $HomeDir) }
if ($Port -gt 0) { $toolVerifyArgs += @('--port', "$Port") }
Invoke-Portable -Arguments $toolVerifyArgs
