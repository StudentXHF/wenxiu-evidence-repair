$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($PSScriptRoot)
$listener = Get-NetTCPConnection -LocalPort 38330 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $processId = $listener[0].OwningProcess
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
  if ($owner.CommandLine -notlike "*$root\src\server.mjs*") { throw 'Port 38330 belongs to another application; refusing to stop it.' }
  $runs = Invoke-RestMethod -Uri 'http://127.0.0.1:38330/api/runs' -TimeoutSec 10
  if ($runs | Where-Object { $_.status -in @('queued','running') }) { throw 'A run is active. Wait for it to finish before restarting.' }
  Stop-ScheduledTask -TaskName 'Codex-Wenxiu-Workbench-20261022' -ErrorAction SilentlyContinue
  if (Get-Process -Id $processId -ErrorAction SilentlyContinue) { Stop-Process -Id $processId }
}
& (Join-Path $root 'start.ps1')
