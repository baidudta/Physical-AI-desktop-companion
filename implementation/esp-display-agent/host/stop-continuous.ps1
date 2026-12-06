$ErrorActionPreference = 'Stop'
$controlFolder = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../.data/continuous-walk'))
$statePath = Join-Path $controlFolder 'state.json'
if (-not (Test-Path -LiteralPath $statePath)) { Write-Host 'No continuous controller state.'; exit 0 }
$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
if ($state.status -in @('stopped','fault')) { Write-Host ('Controller: ' + $state.status); exit 0 }
$stopTarget = [IO.Path]::GetFullPath($state.stopFile)
if (-not $stopTarget.StartsWith($controlFolder + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Stop path is outside the controller folder.'
}
Set-Content -LiteralPath $stopTarget -Value 'operator requested stop'
Write-Host 'Stop requested; waiting for centering and PWM off.'
