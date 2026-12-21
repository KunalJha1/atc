# Presses a key combination through Windows itself, as a keyboard would.
# Usage: press-keys.ps1 <window handle> ctrl+shift+w
param([string]$Hwnd, [string]$Keys)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Keys {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@
$codes = @{ ctrl = 0x11; shift = 0x10; alt = 0x12 }
$parts = $Keys.ToLower().Split('+')
$vks = foreach ($p in $parts) { if ($codes.ContainsKey($p)) { $codes[$p] } else { [byte][char]$p.ToUpper() } }
# Windows lets a process take the foreground right after a key press of its own.
[Keys]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Keys]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][Keys]::SetForegroundWindow([IntPtr][Int64]$Hwnd)
Start-Sleep -Milliseconds 300
foreach ($vk in $vks) { [Keys]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero) }
Start-Sleep -Milliseconds 50
[array]::Reverse($vks)
foreach ($vk in $vks) { [Keys]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero) }
