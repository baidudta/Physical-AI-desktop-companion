param([string]$Python = 'python')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$expected = 'FBC2A30080C3C557093B5DDFC334698132EB341044CCEE322CCF8BCF3607CDE1'
if ((Get-FileHash -LiteralPath 'models/hand_landmarker.task' -Algorithm SHA256).Hash -ne $expected) {
    throw 'Hand model checksum mismatch.'
}
& $Python -m venv .venv-dog
if ($LASTEXITCODE -ne 0) { throw 'Python 3.10 to 3.12 is required.' }
& '.venv-dog/Scripts/python.exe' -m pip install -r requirements-dog.txt
if ($LASTEXITCODE -ne 0) { throw 'Hand tracking dependency installation failed.' }
if (-not (Test-Path -LiteralPath 'dog.json')) { Copy-Item dog.example.json dog.json }
& '.venv-dog/Scripts/python.exe' host/hand_tracker.py --model models/hand_landmarker.task --self-test
if ($LASTEXITCODE -ne 0) { throw 'Hand model self-test failed.' }
