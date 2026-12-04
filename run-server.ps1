$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$configFile = Join-Path $root '.local\model.json'
if (Test-Path -LiteralPath $configFile) {
  $config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($config.costMode -notin @('free', 'provided', 'local')) { throw 'Only a free, institution-provided or local model is allowed.' }
  $credential = Import-Clixml -LiteralPath (Join-Path $root '.local\model-secret.xml')
  if ($credential -isnot [System.Management.Automation.PSCredential]) { throw 'Invalid encrypted model credential.' }
  $env:WENXIU_MODEL_BASE_URL = $config.baseUrl
  $env:WENXIU_MODEL_NAME = $config.model
  $env:WENXIU_MODEL_COST_MODE = $config.costMode
  $env:WENXIU_MODEL_API_KEY = $credential.GetNetworkCredential().Password
  if ($config.maxTokens) { $env:WENXIU_MODEL_MAX_TOKENS = [string]$config.maxTokens }
  if ($config.timeoutSeconds) { $env:WENXIU_MODEL_TIMEOUT_SECONDS = [string]$config.timeoutSeconds }
  if ($null -ne $config.disableThinking) { $env:WENXIU_MODEL_DISABLE_THINKING = ([string]$config.disableThinking).ToLowerInvariant() }
  if ($null -ne $config.temperature) { $env:WENXIU_MODEL_TEMPERATURE = ([double]$config.temperature).ToString([Globalization.CultureInfo]::InvariantCulture) }
  if ($null -ne $config.topP) { $env:WENXIU_MODEL_TOP_P = ([double]$config.topP).ToString([Globalization.CultureInfo]::InvariantCulture) }
  if ($null -ne $config.outputFormat) { $env:WENXIU_MODEL_OUTPUT_FORMAT = [string]$config.outputFormat }
  if ($config.localDiagnostics -eq $true) { $env:WENXIU_LOCAL_DIAGNOSTICS = '1' }
  if ($null -ne $config.attemptLimit) {
    $attemptLimitText = [string]$config.attemptLimit
    if ($attemptLimitText -notmatch '^\d{1,3}$' -or [int]$attemptLimitText -lt 1 -or [int]$attemptLimitText -gt 100) { throw 'Model attempt limit must be an integer from 1 to 100.' }
    $env:WENXIU_MODEL_ATTEMPT_LIMIT = $attemptLimitText
  }
}
New-Item -ItemType Directory -Path (Join-Path $root 'runs') -Force | Out-Null
$arguments = '"' + (Join-Path $root 'src\server.mjs') + '"'
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
Start-Process -FilePath $nodePath -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden -Wait -RedirectStandardOutput (Join-Path $root 'runs\server.stdout.log') -RedirectStandardError (Join-Path $root 'runs\server.stderr.log')
