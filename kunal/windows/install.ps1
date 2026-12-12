# Sets up kunal-cmux on Windows: cmux's terminal version in WSL 2, plus a
# Windows Terminal profile with the airplane icon.
$ErrorActionPreference = 'Stop'

& wsl.exe -e true 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'WSL is not ready. Run "wsl --install" in an admin terminal, restart, then run this again.'
    exit 1
}

$here = $PSScriptRoot.Replace('\', '/')
$linuxHere = (& wsl.exe -e wslpath -a "$here").Trim()
& wsl.exe -e bash -li "$linuxHere/install-linux.sh"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$dir = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows Terminal\Fragments\kunal-cmux'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$icon = Join-Path $dir 'icon.png'
Copy-Item (Join-Path $PSScriptRoot '..\icon\icon.png') $icon -Force

$fragment = @{
    profiles = @(@{
        name        = 'kunal-cmux'
        commandline = 'wsl.exe --cd ~ -e bash -lic cmux'
        icon        = $icon
    })
} | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $dir 'kunal-cmux.json'), $fragment)

Write-Host 'Done. Restart Windows Terminal and open the "kunal-cmux" profile.'
