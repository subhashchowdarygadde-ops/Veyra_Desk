<#
  Stops Veyra. Only the process recorded in run\veyra.pid is stopped, and only if its command line is the Veyra server.
  Node on Windows cannot receive a graceful shutdown signal from a background process, so after a short wait the
  process is ended. SQLite commits are durable: every committed change is kept and an interrupted write is rolled back
  when the database next opens. If Veyra was started in a console window, Ctrl+C there is the graceful stop.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$pidFile = Join-Path $root 'run\veyra.pid'
if (-not (Test-Path $pidFile)) { Write-Host 'Veyra is not running (no pid file).'; exit 0 }
$pidValue = [int](Get-Content $pidFile)
$proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
if (-not $proc) { Remove-Item $pidFile -Force; Write-Host 'Veyra is not running (stale pid file removed).'; exit 0 }
$cim = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue"
if (-not $cim -or $cim.CommandLine -notmatch 'server[\\/]index\.js') {
  throw "Process $pidValue is not the Veyra server. Nothing was stopped; check run\veyra.pid."
}
$null = & taskkill.exe /PID $pidValue 2>$null
for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Seconds 1; if (-not (Get-Process -Id $pidValue -ErrorAction SilentlyContinue)) { break } }
if (Get-Process -Id $pidValue -ErrorAction SilentlyContinue) {
  Write-Warning 'Veyra did not close on request. Ending the process.'
  Stop-Process -Id $pidValue -Force
}
Remove-Item $pidFile -Force
Write-Host 'Veyra stopped.'
