param(
  [Parameter(Mandatory=$true)][ValidateSet('free','provided','local')][string]$CostMode,
  [Parameter(Mandatory=$true)][string]$BaseUrl,
  [Parameter(Mandatory=$true)][string]$Model,
  [ValidateRange(1,8192)][int]$MaxTokens=2000,
  [ValidateRange(1,300)][int]$TimeoutSeconds=120,
  [ValidateRange(1,100)][int]$AttemptLimit=5,
  [ValidateRange(0,2)][double]$Temperature=0,
  [ValidateSet('edits','javascript')][string]$OutputFormat='edits',
  [ValidateScript({ -not [double]::IsNaN($_) -and -not [double]::IsInfinity($_) -and $_ -gt 0 -and $_ -le 1 })][double]$TopP=1,
  [bool]$DisableThinking=$true
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This credential helper requires Windows DPAPI.' }
$uri = [uri]$BaseUrl
if (-not $uri.IsAbsoluteUri -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'Use an API base URL without embedded credentials, query or fragment.' }
if ($CostMode -eq 'free') {
  if ($uri.Scheme -ne 'https') { throw 'A remote free service must use HTTPS.' }
  $confirmed = Read-Host 'Confirm the service is free and stops at quota exhaustion (type FREE)'
  if ($confirmed -cne 'FREE') { throw 'Configuration cancelled. No model requests were sent.' }
} elseif ($CostMode -eq 'provided') {
  $octets = $uri.Host.Split('.')
  $validIp = $uri.Host -match '^\d+\.\d+\.\d+\.\d+$' -and $octets.Count -eq 4
  if ($validIp) { $validIp = @($octets | Where-Object { [int]$_ -lt 0 -or [int]$_ -gt 255 }).Count -eq 0 }
  $privateIp = $validIp -and ([int]$octets[0] -eq 10 -or ([int]$octets[0] -eq 172 -and [int]$octets[1] -ge 16 -and [int]$octets[1] -le 31) -or ([int]$octets[0] -eq 192 -and [int]$octets[1] -eq 168))
  if (-not $privateIp -or $uri.Scheme -notin @('http','https')) { throw 'Institution-provided mode requires a configured private IPv4 endpoint.' }
} elseif ($uri.Scheme -notin @('http','https') -or $uri.Host -notin @('127.0.0.1','localhost','[::1]','::1')) {
  throw 'Local mode only permits loopback model endpoints.'
}
if (-not $Model.Trim()) { throw 'Model name is required.' }
if ($CostMode -eq 'local') {
  $secret = Read-Host 'Local API key (press Enter if no authentication is required)' -AsSecureString
  if ($secret.Length -eq 0) { $secret = ConvertTo-SecureString 'local-no-key' -AsPlainText -Force }
} else {
  $secret = Read-Host 'API key (hidden input; never paste it into chat)' -AsSecureString
  if ($secret.Length -eq 0) { throw 'A remote API key is required.' }
}
$directory = Join-Path $PSScriptRoot '.local'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$credential = New-Object System.Management.Automation.PSCredential ('wenxiu', $secret)
$credential | Export-Clixml -LiteralPath (Join-Path $directory 'model-secret.xml')
@{costMode=$CostMode;baseUrl=$uri.AbsoluteUri.TrimEnd('/');model=$Model.Trim();maxTokens=$MaxTokens;timeoutSeconds=$TimeoutSeconds;disableThinking=$DisableThinking;attemptLimit=$AttemptLimit;temperature=$Temperature;topP=$TopP;outputFormat=$OutputFormat} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $directory 'model.json') -Encoding UTF8
Write-Output 'Saved encrypted credentials for this Windows user. No model request has been sent. Stop the current server with Ctrl+C, then run powershell -File .\start-demo.ps1 to load this configuration with the independent browser backend.'
