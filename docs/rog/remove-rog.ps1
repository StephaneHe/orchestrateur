<#
.SYNOPSIS
  Undoes everything setup-rog.ps1 did on rog, from its record
  C:\ProgramData\orchestrateur-rog\state.json. Run in an ELEVATED PowerShell.

.DESCRIPTION
  - stops the driven Chrome only (never the other Chrome windows), removes its
    shortcut and deletes its dedicated profile (-KeepChromeProfile keeps it);
  - removes stephane's key line (other keys of the file are kept);
  - removes the managed blocks of sshd_config (the rest of the file is kept);
  - removes the firewall rule, re-enables "OpenSSH-Server-In-TCP" if it was;
  - deletes the dedicated account if setup-rog.ps1 created it;
  - restores the sshd start type; uninstalls OpenSSH Server only if
    setup-rog.ps1 installed it (-KeepOpenSsh keeps it).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\remove-rog.ps1
#>
[CmdletBinding()]
param(
  [switch] $KeepChromeProfile,
  [switch] $KeepOpenSsh
)
$ErrorActionPreference = 'Stop'
$StateDir = Join-Path $env:ProgramData 'orchestrateur-rog'
$StateFile = Join-Path $StateDir 'state.json'
$SshdConfig = Join-Path $env:ProgramData 'ssh\sshd_config'
$SshdExe = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'
function Say($t) { Write-Host "[remove-rog] $t" }

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Lance ce script dans un PowerShell ouvert "en tant qu administrateur".'
}
if (-not (Test-Path $StateFile)) { Say "Aucun etat ($StateFile) : rien a retirer."; return }
$state = Get-Content $StateFile -Raw | ConvertFrom-Json

# 1. driven Chrome: stop it, remove the shortcut, delete the profile.
$cp = Join-Path $PSScriptRoot 'chrome-pilote.ps1'
if (Test-Path $cp) {
  & $cp -Stop
  if ($KeepChromeProfile) { & $cp -Uninstall } else { & $cp -Uninstall -DeleteProfile }
}

# 2. key line.
if ($state.keysFile -and (Test-Path $state.keysFile)) {
  $rest = @(Get-Content $state.keysFile | Where-Object { $_ -and -not $_.Contains($state.keyBlob) })
  if ($rest.Count -eq 0 -and ($state.keysFile -like '*orchestrateur_authorized_keys')) { Remove-Item $state.keysFile -Force }
  else { Set-Content -Path $state.keysFile -Value $rest -Encoding ascii }
  Say "Cle de stephane retiree de $($state.keysFile)"
}

# 3. sshd_config managed blocks.
if (Test-Path $SshdConfig) {
  $out = @(); $skip = $false
  foreach ($l in (Get-Content $SshdConfig)) {
    if ($l -like '# >>> orchestrateur-rog*') { $skip = $true; continue }
    if ($skip -and $l -like '# <<< orchestrateur-rog*') { $skip = $false; continue }
    if (-not $skip) { $out += $l }
  }
  while ($out.Count -and $out[-1] -eq '') { $out = $out[0..($out.Count - 2)] }
  $tmp = "$SshdConfig.orchestrateur-tmp"
  Set-Content -Path $tmp -Value $out -Encoding ascii
  & $SshdExe -t -f $tmp
  if ($LASTEXITCODE -eq 0) { Move-Item -Force $tmp $SshdConfig; Say 'Blocs orchestrateur retires de sshd_config' }
  else { Remove-Item $tmp; Say "sshd refuse le fichier nettoye : sshd_config laisse tel quel (copie d origine : $($state.sshdBackup))" }
}

# 4. firewall.
if ($state.firewallRule -and (Get-NetFirewallRule -Name $state.firewallRule -ErrorAction SilentlyContinue)) {
  Remove-NetFirewallRule -Name $state.firewallRule
  Say "Regle de pare-feu retiree : $($state.firewallRule)"
}
if ($state.defaultRuleWasEnabled -eq $true -and (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
  Enable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP'
  Say 'Regle par defaut OpenSSH-Server-In-TCP reactivee'
}

# 5. dedicated account.
if ($state.createdUser -and (Get-LocalUser -Name $state.createdUser -ErrorAction SilentlyContinue)) {
  Remove-LocalUser -Name $state.createdUser
  $prof = Get-CimInstance Win32_UserProfile | Where-Object { $_.LocalPath -like "*\$($state.createdUser)" }
  if ($prof) { $prof | Remove-CimInstance }
  Say "Compte dedie supprime : $($state.createdUser)"
}
if ($state.hiddenUser) {
  Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList' -Name $state.hiddenUser -ErrorAction SilentlyContinue
}

# 6. service and feature.
$svc = Get-Service sshd -ErrorAction SilentlyContinue
if ($svc) {
  if ($state.installedServer -eq $true -and -not $KeepOpenSsh) {
    Stop-Service sshd -ErrorAction SilentlyContinue
    $cap = Get-WindowsCapability -Online | Where-Object Name -like 'OpenSSH.Server*'
    Remove-WindowsCapability -Online -Name $cap.Name | Out-Null
    Say 'OpenSSH Server desinstalle (il avait ete installe par setup-rog.ps1)'
  } else {
    & sc.exe failure sshd reset= 0 actions= '""' | Out-Null
    $start = $(if ($state.previousStartType) { "$($state.previousStartType)" } else { 'Manual' })
    Set-Service sshd -StartupType $start
    if ($start -eq 'Disabled' -or $start -eq 'Manual') { Stop-Service sshd -ErrorAction SilentlyContinue } else { Restart-Service sshd }
    Say "Service sshd remis en demarrage $start"
  }
}

Remove-Item -LiteralPath $StateDir -Recurse -Force
Say 'Termine : tout ce que setup-rog.ps1 avait fait est defait.'
