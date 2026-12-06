param([switch]$ClaudeProbe)
$ErrorActionPreference = 'Stop'
$encoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $encoding
[Console]::OutputEncoding = $encoding
$serial = $null
$rules = @()

# Keep the pipe writer even when the dedicated terminal probe attaches to a console.
$replyWriter = [Console]::Out
function Write-Reply($value) {
    $replyWriter.WriteLine((ConvertTo-Json -InputObject $value -Depth 10 -Compress))
}

Add-Type -AssemblyName System.Web.Extensions
$wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$references = @('System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll')
$references += 'UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll' | ForEach-Object { Join-Path $wpf $_ }
Add-Type -Path "$PSScriptRoot/Display.cs","$PSScriptRoot/Foreground.cs" -ReferencedAssemblies $references
$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()

$buffer = [byte[]]::new(32768)
# Console.In's synchronized reader blocks even on ReadLineAsync in Windows PowerShell.
# Keep polling the UART while the host has no commands to send.
$inputReader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $encoding)
$pending = $inputReader.ReadLineAsync()
while ($true) {
    if ($pending.IsCompleted) {
        $line = $pending.GetAwaiter().GetResult()
        if ($null -eq $line) { break }
        $request = $null
        try {
            $request = $json.DeserializeObject($line)
            if ($ClaudeProbe -and $request.command -ne 'claude-binding') { throw 'Not a probe command.' }
            $data = switch ($request.command) {
                'claude-binding' {
                    if (-not $ClaudeProbe) { throw 'Console detection requires the separate probe.' }
                    [Foreground]::ClaudeBinding([long]$request.window, [string]$request.tabTitle, [string]$request.terminalKey)
                }
                'setup' {
                    $rules = $request.rules
                    $true
                }
                'open' {
                    if ($null -ne $serial) { $serial.Dispose() }
                    $serial = [IO.Ports.SerialPort]::new($request.port, 921600)
                    try {
                        $serial.ReadBufferSize = 65536
                        $serial.WriteTimeout = 1500
                        $serial.Open()
                    } catch {
                        $serial.Dispose()
                        $serial = $null
                        throw
                    }
                    $true
                }
                'front' { [Foreground]::Snapshot($rules) }
                'submit' { [Foreground]::Submit($rules, $request.target, $request.text) }
                'copy' { [Foreground]::Copy($rules, $request.target, $request.text) }
                'frame' { [Convert]::ToBase64String([Display]::Draw($request.view, $request.preview)) }
                'wire' {
                    if ($null -ne $serial -and $serial.IsOpen) {
                        $bytes = [Convert]::FromBase64String($request.bytes)
                        try { $serial.Write($bytes, 0, $bytes.Length) }
                        catch {
                            $serial.Dispose()
                            $serial = $null
                            Write-Reply @{ disconnected = $_.Exception.Message }
                            throw
                        }
                    }
                    $true
                }
                default { throw 'Unknown PC bridge command.' }
            }
            Write-Reply @{ id = $request.id; data = $data }
        } catch {
            Write-Reply @{ id = $request.id; error = $_.Exception.Message }
        }
        $pending = $inputReader.ReadLineAsync()
    }
    if ($null -ne $serial -and $serial.IsOpen) {
        try {
            $n = [Math]::Min($buffer.Length, $serial.BytesToRead)
            if ($n -gt 0) {
                $n = $serial.Read($buffer, 0, $n)
                Write-Reply @{ wire = [Convert]::ToBase64String($buffer, 0, $n) }
            }
        } catch {
            Write-Reply @{ disconnected = $_.Exception.Message }
            $serial.Dispose()
            $serial = $null
        }
    }
    Start-Sleep -Milliseconds 15
}
if ($null -ne $serial) { $serial.Dispose() }
