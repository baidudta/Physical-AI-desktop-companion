$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = Join-Path $PSScriptRoot ('.data/teammate-release-' + $stamp)
$app = Join-Path $stage 'esp-display-agent'
foreach ($dir in @('host','assets','models','dist','firmware')) {
    New-Item -ItemType Directory -Force (Join-Path $app $dir) | Out-Null
}
New-Item -ItemType Directory -Force (Join-Path $stage 'src') | Out-Null
foreach ($name in @('codex-rpc.mjs','chat-sync.mjs','transcription.mjs')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot ('../src/' + $name)) -Destination (Join-Path $stage 'src')
}
foreach ($name in @('start.cmd','start-dog.cmd','check-camera.cmd','setup-dog.ps1','requirements-dog.txt',
    'config.example.json','dog.example.json','.env.example','README.md','机器狗跟随说明.txt','preview.png','dog-preview.png')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $app
}
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'host') -File) {
    if ($file.Extension -in @('.mjs','.cs','.ps1','.py') -and $file.Name -notlike '*.test.mjs') {
        Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $app 'host')
    }
}
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'firmware') -File) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $app 'firmware')
}
foreach ($name in @('hand_landmarker.task','README.txt')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot ('models/' + $name)) -Destination (Join-Path $app 'models')
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'assets/finish.wav') -Destination (Join-Path $app 'assets')
foreach ($name in @('esp-agent-esp32s3-16mb-320x240.bin','esp-agent-esp32s3-16mb-320x240.bin.sha256','烧录说明.txt')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot ('dist/' + $name)) -Destination (Join-Path $app 'dist')
}
$guide = Get-Content -LiteralPath (Join-Path $PSScriptRoot '.data/队友使用说明.txt') -Encoding UTF8 -Raw
$dogGuide = Get-Content -LiteralPath (Join-Path $PSScriptRoot '机器狗跟随说明.txt') -Encoding UTF8 -Raw
$guide += "`r`n`r`n七、本次新增：机器狗手部跟随`r`n`r`n" + $dogGuide
[IO.File]::WriteAllText((Join-Path $stage '使用说明.txt'), $guide, [Text.UTF8Encoding]::new($true))
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'dist/队友使用说明.txt'), $guide, [Text.UTF8Encoding]::new($true))
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'upstream/LICENSE') -Destination (Join-Path $stage 'ESP-Claw-LICENSE.txt')
$zipPath = Join-Path $PSScriptRoot 'dist/ESP-小屏助手-队友交付包-20261205.zip'
if (Test-Path -LiteralPath $zipPath) {
    Move-Item -LiteralPath $zipPath -Destination (Join-Path $PSScriptRoot ('.data/previous-delivery-' + $stamp + '.zip'))
}
$output = [IO.File]::Create($zipPath)
$archive = [IO.Compression.ZipArchive]::new($output, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in Get-ChildItem -LiteralPath $stage -Recurse -File) {
        $relative = $file.FullName.Substring($stage.Length + 1).Replace('\','/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $relative, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
} finally { $archive.Dispose(); $output.Dispose() }
$zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName -match '(^|/)(\.env|config\.json|dog\.json|\.data|\.venv-dog|\.toolchain)(/|$)') {
            throw ('Unexpected private path in release: ' + $entry.FullName)
        }
    }
    foreach ($required in @('src/transcription.mjs','esp-display-agent/start-dog.cmd',
        'esp-display-agent/host/hand_tracker.py','esp-display-agent/models/hand_landmarker.task',
        'esp-display-agent/dog.example.json','esp-display-agent/.env.example')) {
        if (-not $zip.GetEntry($required)) { throw ('Missing release file: ' + $required) }
    }
    $stream = $zip.GetEntry('esp-display-agent/dist/esp-agent-esp32s3-16mb-320x240.bin').Open()
    try { $actual = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
    finally { $stream.Dispose() }
    $expected = ((Get-Content -LiteralPath 'dist/esp-agent-esp32s3-16mb-320x240.bin.sha256' -Raw) -split '\s+')[0]
    if ($actual -ne $expected) { throw 'Packaged firmware checksum mismatch' }
    [ordered]@{package=$zipPath; entries=$zip.Entries.Count; bytes=(Get-Item -LiteralPath $zipPath).Length; firmwareSHA256=$actual;
        camera='CAM1-720P-V2 rear J1 inspected; loose-wire pinout and actual UVC enumeration pending vendor confirmation'; hardwareTested=$false } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'dist/交付验证.json') -Encoding UTF8
} finally { $zip.Dispose() }
Write-Output $zipPath
