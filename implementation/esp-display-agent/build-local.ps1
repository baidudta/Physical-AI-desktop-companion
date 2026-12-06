param([switch]$FinishOnly)
$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$env:CMAKE_NINJA_FORCE_RESPONSE_FILE = '1'
$agentPath = $PSScriptRoot
$mount = 'Q:'
$exitCode = 1
$status = Join-Path $agentPath '.data/build-status.json'
New-Item -ItemType Directory -Force (Join-Path $agentPath '.data') | Out-Null
if ([IO.DriveInfo]::GetDrives().Name -contains 'Q:\') { throw 'Q: is already in use' }
subst.exe $mount $agentPath
if ($LASTEXITCODE -ne 0) { throw 'Cannot map build path' }
try {
    $env:IDF_TOOLS_PATH = 'Q:\.toolchain'
    $env:IDF_PATH = 'Q:\.toolchain\esp-idf'
    $env:IDF_PYTHON_ENV_PATH = 'Q:\.toolchain\python_env\idf5.5_py3.12_env'
    $python = "$env:IDF_PYTHON_ENV_PATH\Scripts\python.exe"
    $compiler = 'Q:\.toolchain\tools\xtensa-esp-elf\esp-14.2.0_20260121\xtensa-esp-elf\bin'
    $ulp = ''
    if (-not $FinishOnly) {
        $ulp = (Get-ChildItem 'Q:\.toolchain\tools\esp32ulp-elf' -Recurse -Filter esp32ulp-elf-as.exe | Select-Object -First 1).DirectoryName
    }
    $env:ESP_ROM_ELF_DIR = 'Q:\.toolchain\tools\esp-rom-elfs\20241011'
    $env:Path = "$env:IDF_PYTHON_ENV_PATH\Scripts;$compiler;$ulp;$env:IDF_PATH\tools;$env:Path"
    @{ status = 'running'; startedAt = [DateTimeOffset]::Now.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $status -Encoding UTF8
    Set-Location 'Q:\upstream\application\edge_agent'
    if ($FinishOnly) {
        Set-Location 'Q:\upstream\application\edge_agent\build-pc-companion'
        $link = (& ninja -t commands edge_agent.elf | Select-Object -Last 1)
        if ($LASTEXITCODE -ne 0 -or $link -notmatch 'edge_agent.elf.rsp') { throw 'Cannot find generated linker command' }
        & $env:ComSpec /d /s /c $link
        if ($LASTEXITCODE -ne 0) { throw 'Final link failed' }
        & $python -m esptool --chip esp32s3 elf2image --flash_mode dio --flash_freq 80m --flash_size 16MB --elf-sha256-offset 0xb0 --min-rev-full 0 --max-rev-full 99 -o edge_agent.bin edge_agent.elf
        if ($LASTEXITCODE -ne 0) { throw 'Image conversion failed' }
        & $python "$env:IDF_PATH\components\partition_table\check_sizes.py" --offset 0x9000 partition --type app partition_table/partition-table.bin edge_agent.bin
    } else {
        & $python "$env:IDF_PATH\tools\idf.py" -B build-pc-companion -D CMAKE_NINJA_FORCE_RESPONSE_FILE=ON -D 'SDKCONFIG_DEFAULTS=sdkconfig.defaults;components/gen_bmgr_codes/board_manager.defaults' build
    }
    $exitCode = $LASTEXITCODE
} finally {
    Set-Location $agentPath
    subst.exe $mount /d
    @{ status = $(if ($exitCode -eq 0) { 'completed' } else { 'failed' }); exitCode = $exitCode; endedAt = [DateTimeOffset]::Now.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $status -Encoding UTF8
}
exit $exitCode
