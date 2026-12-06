# Windows PowerShell 5.1: keyboard controller for DOG_USB_V1 only.
$ErrorActionPreference = 'Stop'
$names = @([System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object)
if (-not $names) { Write-Host 'No COM ports. Check the USB data cable, board and driver.'; exit 1 }
Write-Host ('Ports: ' + ($names -join ', '))
$name = (Read-Host 'Enter the board port (e.g. COM5), or press Enter to quit').Trim().ToUpperInvariant()
if (!$name) {exit 0}
if ($names -notcontains $name) {Write-Host 'Not a listed port.';exit 1}
$port = New-Object System.IO.Ports.SerialPort $name,115200,'None',8,'One'
$port.NewLine="`n"; $port.DtrEnable=$false; $port.RtsEnable=$false; $port.WriteTimeout=300
$ok=$false
try {
  $port.Open(); Start-Sleep -Milliseconds 1600; $port.DiscardInBuffer(); $port.WriteLine('HELLO')
  $reply=''; $wait=[Diagnostics.Stopwatch]::StartNew()
  while ($wait.ElapsedMilliseconds -lt 3000) {
    $reply += $port.ReadExisting()
    if ($reply -match '(?m)^DOG_USB_V1\r?$') {$ok=$true;break}
    Start-Sleep -Milliseconds 25
  }
  if (!$ok) {throw 'No DOG_USB_V1 handshake. No movement command was sent. Check board, port, firmware or USB CDC settings.'}
  $legs=@('FL','FR','RL','RR'); $leg='FL'; $port.WriteLine('STATUS')
  Write-Host "Connected. Selected leg: FL`n1..4=select FL/FR/RL/RR  S=status  A=arm once (5s)  C=center  P=plus  M=minus`nW=one short walk  SPACE=STOP  Q=STOP and quit"
  while ($true) {
    $rx=$port.ReadExisting();if ($rx) {[Console]::Write($rx)}
    if (![Console]::KeyAvailable){Start-Sleep -Milliseconds 20;continue}
    $key=[Console]::ReadKey($true).KeyChar.ToString().ToUpperInvariant()
    if ($key -match '^[1-4]$') {$leg=$legs[([int]::Parse($key)-1)];Write-Host "Selected leg: $leg";continue}
    if ($key -eq 'Q') {break}
    $cmd=switch ($key) {'A' {'ARM'} 'S' {'STATUS'} 'C' {"CENTER $leg"} 'P' {"PLUS $leg"} 'M' {"MINUS $leg"} 'W' {'WALK'} ' ' {'STOP'}}
    if ($cmd) {$port.WriteLine($cmd);Write-Host "> $cmd"}
  }
} catch {Write-Host $_.Exception.Message;exit 1}
finally {if ($port.IsOpen) {if ($ok){try {$port.WriteLine('STOP')} catch {}}; $port.Close()};$port.Dispose()}
