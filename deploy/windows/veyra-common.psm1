# Shared helpers for the Windows scripts. ASCII only, so Windows PowerShell 5.1 reads it correctly.

function Read-VeyraEnv {
  param([Parameter(Mandatory = $true)][string]$Path)
  $values = @{}
  foreach ($line in Get-Content -LiteralPath $Path) {
    $t = $line.Trim()
    if ($t -eq '' -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    if ($i -lt 1) { continue }
    $values[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim()
  }
  return $values
}

function Get-NodeVersion {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js was not found on PATH. Install Node.js 22.13 or later (LTS) and open a new terminal.' }
  $raw = (& node --version) -replace '^v', ''
  return [version]($raw)
}

function Assert-NodeVersion {
  $v = Get-NodeVersion
  if ($v -lt [version]'22.13.0') { throw "Node.js $v is too old. Veyra needs 22.13.0 or later." }
  return $v
}

# Runs a node script with the given environment, and throws on a non-zero exit code.
function Invoke-NodeScript {
  param([string]$Root, [string]$Script, [string[]]$Arguments = @(), [hashtable]$Environment = @{})
  $saved = @{}
  foreach ($k in $Environment.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process'); [Environment]::SetEnvironmentVariable($k, [string]$Environment[$k], 'Process') }
  try {
    Push-Location $Root
    & node $Script @Arguments
    if ($LASTEXITCODE -ne 0) { throw "node $Script failed with exit code $LASTEXITCODE." }
  } finally {
    Pop-Location
    foreach ($k in $Environment.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
  }
}

Export-ModuleMember -Function Read-VeyraEnv, Get-NodeVersion, Assert-NodeVersion, Invoke-NodeScript
