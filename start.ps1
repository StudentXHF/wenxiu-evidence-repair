$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$name = 'Codex-Wenxiu-Workbench-20261022'
$listener = Get-NetTCPConnection -LocalPort 38330 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener[0].OwningProcess)"
  if ($owner.CommandLine -notlike "*$root*") { throw 'Port 38330 belongs to another process' }
  Write-Output 'Already running: http://127.0.0.1:38330'
  exit
}
$args = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $root 'run-server.ps1') + '"'
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($task) {
  if ($task.Actions.Arguments -ne $args) { throw 'Existing task configuration differs' }
} else {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $args -WorkingDirectory $root
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([timespan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $name -Action $action -Settings $settings -Principal $principal | Out-Null
}
Start-ScheduledTask -TaskName $name
