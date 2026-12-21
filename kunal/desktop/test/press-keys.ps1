# Presses a key combination through Windows itself, as a keyboard would.
# Usage: press-keys.ps1 <window handle> ctrl+shift+w [noscan]
# With noscan the keys carry no scan code, as key remappers, remote desktop and
# some virtual machines send them.
param([string]$Hwnd, [string]$Keys, [string]$Mode = '')
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Keys {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@
$codes = @{ ctrl = 0x11; shift = 0x10; alt = 0x12 }
$vks = foreach ($p in $Keys.ToLower().Split('+')) { if ($codes.ContainsKey($p)) { $codes[$p] } else { [byte][char]$p.ToUpper() } }
$scan = { param($vk) if ($Mode -eq 'noscan') { 0 } else { [byte][Keys]::MapVirtualKey($vk, 0) } }
# Windows lets a process take the foreground right after a key press of its own.
[Keys]::keybd_event(0x12, (& $scan 0x12), 0, [UIntPtr]::Zero); [Keys]::keybd_event(0x12, (& $scan 0x12), 2, [UIntPtr]::Zero)
[void][Keys]::SetForegroundWindow([IntPtr][Int64]$Hwnd)
Start-Sleep -Milliseconds 300
foreach ($vk in $vks) { [Keys]::keybd_event([byte]$vk, (& $scan $vk), 0, [UIntPtr]::Zero) }
Start-Sleep -Milliseconds 50
[array]::Reverse($vks)
foreach ($vk in $vks) { [Keys]::keybd_event([byte]$vk, (& $scan $vk), 2, [UIntPtr]::Zero) }
