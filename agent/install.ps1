param([string]$Python = "python")
$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$venvRoot = Join-Path $projectRoot '.venv'
$venvPython = Join-Path $venvRoot 'Scripts\python.exe'

& $Python -c "import sys; assert (3,11) <= sys.version_info[:2] < (3,14), 'Python 3.11-3.13 required'"
if ($LASTEXITCODE -ne 0) { throw 'Please select a Python 3.11-3.13 interpreter with -Python.' }

if (-not (Test-Path -LiteralPath $venvPython)) {
    & $Python -m venv $venvRoot
    if ($LASTEXITCODE -ne 0) { throw 'Virtual environment creation failed.' }
}

& $venvPython -m pip install -r (Join-Path $PSScriptRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
& $venvPython -m unittest discover -s $PSScriptRoot -p test_bridge.py -v
if ($LASTEXITCODE -ne 0) { throw 'Bridge boundary checks failed.' }
Write-Output 'Bridge dependencies and boundary checks are ready. Configure model environment variables before live inference.'
