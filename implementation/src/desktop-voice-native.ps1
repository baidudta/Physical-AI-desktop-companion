$ErrorActionPreference = 'Stop'
$encoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $encoding
[Console]::OutputEncoding = $encoding
Add-Type -AssemblyName System.Web.Extensions
$base = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../agent_new/ESP0.1.1/ESP0.1.1/esp-display-agent'))
$wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$refs = @('System.dll','System.Core.dll','System.Windows.Forms.dll')
$refs += 'UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll' | ForEach-Object { Join-Path $wpf $_ }
Add-Type -Path (Join-Path $base 'host/Foreground.cs') -ReferencedAssemblies $refs
Add-Type @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class VoiceWindow {
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int value);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  public static string Stamp(string window) {
    uint pid; GetWindowThreadProcessId(new IntPtr(long.Parse(window)), out pid);
    if (pid == 0) return "";
    using (var p = Process.GetProcessById((int)pid)) return pid + ":" + p.StartTime.ToUniversalTime().Ticks;
  }
  public static bool Focus(string window, string stamp) {
    if (Stamp(window) != stamp) return false;
    var hwnd = new IntPtr(long.Parse(window));
    uint pid;
    uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint currentThread = GetCurrentThreadId();
    bool attached = foregroundThread != 0 && foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
    try {
      if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
      return SetForegroundWindow(hwnd);
    } finally { if (attached) AttachThreadInput(currentThread, foregroundThread, false); }
  }
}
'@
$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
$config = $json.DeserializeObject([IO.File]::ReadAllText((Join-Path $base 'config.json'), $encoding))
$rules = $config['rules']
while ($null -ne ($line = [Console]::ReadLine())) {
  $request = $null
  try {
    $request = $json.DeserializeObject($line)
    $data = switch ($request.command) {
      'front' {
        $target = [Foreground]::Snapshot($rules)
        if ($target['window']) { $target['windowStamp'] = [VoiceWindow]::Stamp($target['window']) }
        $target
      }
      'focus' { [VoiceWindow]::Focus($request.target.window, $request.target.windowStamp) }
      'submit' { [Foreground]::Submit($rules, $request.target, $request.text) }
      default { throw 'Unsupported voice bridge operation' }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject @{id=$request.id;data=$data} -Depth 10 -Compress))
  } catch {
    [Console]::WriteLine((ConvertTo-Json -InputObject @{id=$request.id;error=$_.Exception.Message} -Depth 5 -Compress))
  }
}
