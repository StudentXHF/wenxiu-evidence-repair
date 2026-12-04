param([int]$Port=38330)
$ErrorActionPreference='Stop'
if($Port -lt 1024 -or $Port -gt 65535){throw 'Port must be 1024..65535'}
if(-not(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\playwright-core\package.json'))){throw 'Run npm ci first.'}
$env:WENXIU_BROWSER_BACKEND='playwright'
$env:WENXIU_PORT=[string]$Port
Write-Host "Starting Wenxiu at http://127.0.0.1:$Port ; use Ctrl+C to stop."
& (Join-Path $PSScriptRoot 'run-server.ps1')
