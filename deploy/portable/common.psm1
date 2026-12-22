# Shared checks for the portable Veyra scripts. ASCII only, so Windows PowerShell 5.1 reads it correctly.
function Assert-VeyraNode {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    throw 'Node.js was not found. Install Node.js 22.13 or later (LTS from nodejs.org), open a new PowerShell window and run this script again.'
  }
  $raw = (& node --version) -replace '^v', ''
  if ([version]$raw -lt [version]'22.13.0') {
    throw "Node.js $raw is too old. Veyra needs 22.13.0 or later. Install a newer LTS and try again."
  }
  return $raw
}
function Invoke-Portable {
  param([Parameter(Mandatory = $true)][string[]]$Arguments)
  $tool = Join-Path $PSScriptRoot 'veyra-portable.js'
  & node $tool @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Veyra command failed (exit code $LASTEXITCODE). Read the message above." }
}
