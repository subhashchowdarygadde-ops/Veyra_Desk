<#
  Starts Veyra in the background and waits until it answers /api/health.
  Reads config\veyra.env. Writes the process id to run\veyra.pid and logs to logs\.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Import-Module (Join-Path $root 'veyra-common.psm1') -Force
Assert-NodeVersion | Out-Null

$envFile = Join-Path $root 'config\veyra.env'
if (-not (Test-Path $envFile)) { throw 'config\veyra.env is missing. Run install.ps1 first.' }
$config = Read-VeyraEnv -Path $envFile
if (-not $config.DATA_DIR -or -not (Test-Path (Join-Path $config.DATA_DIR 'tracker.db'))) {
  throw "No database at $($config.DATA_DIR). Run install.ps1 first."
}
$pidFile = Join-Path $root 'run\veyra.pid'
if (Test-Path $pidFile) {
  $existing = Get-Process -Id ([int](Get-Content $pidFile)) -ErrorAction SilentlyContinue
  if ($existing) { Write-Host "Veyra is already running (process $($existing.Id))."; exit 0 }
  Remove-Item $pidFile -Force
}

$port = if ($config.PORT) { $config.PORT } else { '3000' }
$hostName = if ($config.HOST) { $config.HOST } else { '127.0.0.1' }
$log = Join-Path $root 'logs\server.log'
$err = Join-Path $root 'logs\server.err.log'
# Child processes inherit the environment, so the settings are applied for the start and then restored.
$names = $config.Keys
$saved = @{}
foreach ($k in $names) { $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process'); [Environment]::SetEnvironmentVariable($k, $config[$k], 'Process') }
try {
  $proc = Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
} finally {
  foreach ($k in $names) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
}
Set-Content -Path $pidFile -Value $proc.Id -Encoding ASCII

$url = "http://${hostName}:$port/api/health"
$healthy = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  if ($proc.HasExited) { break }
  try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { $healthy = $true; break } } catch { }
}
if (-not $healthy) {
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  throw "Veyra did not become healthy. See $err"
}
Write-Host "Veyra is running at http://${hostName}:$port (process $($proc.Id)). Log: $log"
