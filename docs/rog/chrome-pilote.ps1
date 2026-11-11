<#
.SYNOPSIS
  "Chrome pilote" on rog: a Chrome with a DEDICATED profile that the orchestrator
  on stephane drives through an SSH tunnel. Never touches the personal Chrome.

.DESCRIPTION
  -Install    creates the desktop shortcut "Chrome pilote (orchestrateur)"
  -Start      starts the driven Chrome (same as the shortcut)
  -Check      shows whether it runs, and that DevTools listens on loopback only
  -Stop       closes ONLY the driven Chrome (the process tree whose command line
              carries the dedicated --user-data-dir). Permanent rule: never close
              all Chrome windows, never kill chrome.exe by image name.
  -Uninstall  removes the shortcut (and the profile with -DeleteProfile)

  Chrome rules this relies on (checked 2026-11-11):
  - Chrome 136+: --remote-debugging-port is ignored on the default profile; a
    non-default --user-data-dir is mandatory
    (https://developer.chrome.com/blog/remote-debugging-port).
  - Without --remote-debugging-address, Chrome binds DevTools to 127.0.0.1 (or
    ::1) only (chrome/browser/devtools/remote_debugging_server.cc). We never pass
    that switch, so DevTools is never reachable from the network.
  - --remote-allow-origins is NOT passed: Chrome rejects WebSocket upgrades that
    carry a foreign Origin header (403); Playwright and the chrome-devtools MCP
    send none, so they work, while a web page in any browser of rog cannot
    drive this Chrome (content/browser/devtools/devtools_http_handler.cc).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\chrome-pilote.ps1 -Check
#>
[CmdletBinding()]
param(
  [switch] $Install,
  [switch] $Start,
  [switch] $Check,
  [switch] $Stop,
  [switch] $Uninstall,
  [switch] $DeleteProfile,
  [int] $Port = 9333,
  [string] $ProfileDir = (Join-Path $env:LOCALAPPDATA 'OrchestrateurChrome\profile')
)
$ErrorActionPreference = 'Stop'
$ShortcutName = 'Chrome pilote (orchestrateur).lnk'

function Find-Chrome {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )
  foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return $c } }
  throw 'chrome.exe introuvable : installe Google Chrome sur rog.'
}

function Get-PiloteArgs {
  # No --remote-debugging-address (loopback by default), no --remote-allow-origins.
  return "--user-data-dir=`"$ProfileDir`" --remote-debugging-port=$Port --no-first-run --no-default-browser-check"
}

# Main browser process of the driven Chrome only: chrome.exe, our profile, no --type= (not a child).
function Get-PiloteBrowser {
  $needle = $ProfileDir.ToLowerInvariant()
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($needle) -and ($_.CommandLine -notmatch '--type=')
  }
}

function Get-ShortcutPath { Join-Path ([Environment]::GetFolderPath('Desktop')) $ShortcutName }

if ($Install) {
  $chrome = Find-Chrome
  New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut((Get-ShortcutPath))
  $lnk.TargetPath = $chrome
  $lnk.Arguments = Get-PiloteArgs
  $lnk.WorkingDirectory = Split-Path $chrome
  $lnk.Description = "Chrome pilote par l'orchestrateur de stephane (profil dedie, port $Port sur 127.0.0.1)"
  $lnk.Save()
  Write-Host "Raccourci cree : $(Get-ShortcutPath)"
  Write-Host "Profil dedie   : $ProfileDir"
}

if ($Start) {
  if (Get-PiloteBrowser) { Write-Host 'Le Chrome pilote tourne deja.' }
  else { Start-Process -FilePath (Find-Chrome) -ArgumentList (Get-PiloteArgs); Write-Host 'Chrome pilote lance.' }
}

if ($Stop) {
  $procs = @(Get-PiloteBrowser)
  if ($procs.Count -eq 0) { Write-Host "Aucun Chrome pilote en cours (les autres Chrome ne sont jamais touches)." }
  foreach ($p in $procs) {
    # /T = this browser process and its own children only.
    & taskkill.exe /PID $p.ProcessId /T /F | Out-Null
    Write-Host "Chrome pilote arrete (pid $($p.ProcessId)). Les autres Chrome ne sont pas touches."
  }
}

if ($Check) {
  $procs = @(Get-PiloteBrowser)
  Write-Host ("Chrome pilote      : " + $(if ($procs.Count) { "en cours (pid $($procs[0].ProcessId))" } else { 'arrete' }))
  $listen = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
  if ($listen.Count -eq 0) { Write-Host "Port DevTools $Port : personne n'ecoute" }
  foreach ($l in $listen) {
    $okAddr = ($l.LocalAddress -eq '127.0.0.1' -or $l.LocalAddress -eq '::1')
    $owner = (Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    Write-Host ("Port DevTools $Port : $($l.LocalAddress) ($owner) " + $(if ($okAddr) { 'OK (boucle locale seulement)' } else { 'A VOIR : expose hors de la boucle locale !' }))
  }
  try {
    $v = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 3
    Write-Host "DevTools repond    : $($v.Browser)"
  } catch { Write-Host 'DevTools repond    : non' }
  Write-Host ("Raccourci          : " + $(if (Test-Path (Get-ShortcutPath)) { Get-ShortcutPath } else { 'absent' }))
}

if ($Uninstall) {
  $sc = Get-ShortcutPath
  if (Test-Path $sc) { Remove-Item -LiteralPath $sc -Force; Write-Host "Raccourci retire : $sc" }
  if ($DeleteProfile) {
    if (@(Get-PiloteBrowser).Count) { throw 'Le Chrome pilote tourne encore : lance d abord -Stop.' }
    $root = Split-Path $ProfileDir
    if ((Test-Path $root) -and ((Split-Path $root -Leaf) -eq 'OrchestrateurChrome')) {
      Remove-Item -LiteralPath $root -Recurse -Force
      Write-Host "Profil dedie supprime : $root"
    }
  }
}
