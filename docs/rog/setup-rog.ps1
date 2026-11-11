<#
.SYNOPSIS
  Prepares rog so that the orchestrator on stephane can drive a dedicated Chrome
  through SSH. Run by the user, on rog, in an ELEVATED PowerShell. Idempotent.

.DESCRIPTION
  What it does (and nothing else; every change is recorded in
  C:\ProgramData\orchestrateur-rog\state.json so that remove-rog.ps1 undoes it):
   1. installs and enables OpenSSH Server (Windows optional feature);
   2. sshd listens ONLY on rog's Tailscale address; a firewall rule allows the
      SSH port only from 100.64.0.0/10 (Tailscale) and the broad default rule
      "OpenSSH-Server-In-TCP" is disabled (re-enabled by the removal);
   3. key only: PasswordAuthentication no, AuthenticationMethods publickey,
      AllowUsers limited to the orchestrator account;
   4. installs stephane's public key, RESTRICTED by default to one thing:
      forwarding to 127.0.0.1:<ChromePort> (no shell, no other port);
   5. creates the "Chrome pilote (orchestrateur)" shortcut (chrome-pilote.ps1).
  Ends with a check that prints the effective settings.

  Account (-Mode):
   - Dedicated (default, recommended): a local NON-administrator account
     "orchestrateur", hidden from the sign-in screen, random password nobody
     knows, key in C:\ProgramData\ssh\orchestrateur_authorized_keys.
     + a stolen key cannot administer rog, even with -AllowShell;
     + separate from your own account: revoked by deleting it;
     - it can only reach what any local process can: the Chrome DevTools port on
       127.0.0.1 (enough: Chrome runs in YOUR session, the tunnel just reaches it);
     - it cannot start or stop the driven Chrome in your session (you do it with
       the shortcut).
   - Admin: your own administrator account (-AdminUser). The key goes to
     C:\ProgramData\ssh\administrators_authorized_keys (Windows ignores the
     per-user file for administrators). With -AllowShell, whoever holds the key is
     administrator of rog. Only if you need remote administration later.

  Sources (checked 2026-11-11):
   - https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse
   - https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement
   - https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh-server-configuration
     (AllowUsers names in lower case; administrators_authorized_keys ACL:
      Administrators and SYSTEM only)

.PARAMETER PublicKey
  stephane's public key: the "ssh-ed25519 AAAA... orchestrateur@stephane" line,
  or the path of the .pub file.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup-rog.ps1 -PublicKey .\id_ed25519.pub
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [string] $PublicKey,
  [ValidateSet('Dedicated', 'Admin')] [string] $Mode = 'Dedicated',
  [string] $AdminUser,
  [string] $DedicatedUser = 'orchestrateur',
  [int] $SshPort = 22,
  [int] $ChromePort = 9333,
  [string] $TailscaleIp,
  [switch] $AllowShell,
  [switch] $NoShortcut
)
$ErrorActionPreference = 'Stop'
# Microsoft limits: New-LocalUser -Description 48 chars, -Name 20 chars (_test_rog_scripts.mjs checks them).
if ($DedicatedUser.Length -gt 20) { throw '-DedicatedUser : 20 caracteres au plus (limite des comptes locaux Windows).' }

$StateDir = Join-Path $env:ProgramData 'orchestrateur-rog'
$StateFile = Join-Path $StateDir 'state.json'
$SshDir = Join-Path $env:ProgramData 'ssh'
$SshdConfig = Join-Path $SshDir 'sshd_config'
$SshdExe = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'
$RuleName = 'Orchestrateur-rog-SSH-Tailscale'
$DefaultRule = 'OpenSSH-Server-In-TCP'
$BlockTop = '# >>> orchestrateur-rog (setup-rog.ps1; remove-rog.ps1 deletes this block)'
$BlockTopEnd = '# <<< orchestrateur-rog'
$BlockMatch = '# >>> orchestrateur-rog-match (setup-rog.ps1; remove-rog.ps1 deletes this block)'
$BlockMatchEnd = '# <<< orchestrateur-rog-match'

function Say($t) { Write-Host "[setup-rog] $t" }

# --- 0. preconditions ----------------------------------------------------------
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Lance ce script dans un PowerShell ouvert "en tant qu administrateur".'
}
if (Test-Path -LiteralPath $PublicKey) { $PublicKey = (Get-Content -LiteralPath $PublicKey -Raw) }
$PublicKey = $PublicKey.Trim()
if ($PublicKey -notmatch '^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [A-Za-z0-9+/=]{40,}( [^\r\n]*)?$') {
  throw 'Cle publique invalide : attendu une seule ligne "ssh-ed25519 AAAA... commentaire".'
}
if ($PublicKey -match 'PRIVATE KEY') { throw 'Ceci est une cle PRIVEE : ne la copie jamais sur rog.' }
$keyBlob = ($PublicKey -split ' ')[1]
if ($Mode -eq 'Admin' -and -not $AdminUser) { throw '-Mode Admin demande -AdminUser <ton compte>.' }
$sshUser = $(if ($Mode -eq 'Admin') { $AdminUser } else { $DedicatedUser }).ToLowerInvariant()

if (-not $TailscaleIp) {
  $ts = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path $ts) { $TailscaleIp = (& $ts ip -4 2>$null | Select-Object -First 1) }
  if (-not $TailscaleIp) {
    $TailscaleIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -match '^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.' } |
      Select-Object -First 1).IPAddress
  }
}
if (-not $TailscaleIp) { throw 'Adresse Tailscale de rog introuvable : Tailscale est-il connecte ? (ou passe -TailscaleIp)' }
$TailscaleIp = "$TailscaleIp".Trim()
Say "Adresse Tailscale de rog : $TailscaleIp"

New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
$state = @{}
if (Test-Path $StateFile) {
  (Get-Content $StateFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $state[$_.Name] = $_.Value }
}
function Save-State { $state | ConvertTo-Json | Set-Content -Path $StateFile -Encoding UTF8 }

# --- 1. OpenSSH Server ----------------------------------------------------------
$cap = Get-WindowsCapability -Online | Where-Object Name -like 'OpenSSH.Server*'
if ($cap.State -ne 'Installed') {
  Say 'Installation de OpenSSH Server...'
  Add-WindowsCapability -Online -Name $cap.Name | Out-Null
  if (-not $state.ContainsKey('installedServer')) { $state.installedServer = $true }
} elseif (-not $state.ContainsKey('installedServer')) { $state.installedServer = $false }
$svc = Get-Service sshd
if (-not $state.ContainsKey('previousStartType')) { $state.previousStartType = "$($svc.StartType)" }
Save-State
if (-not (Test-Path $SshdConfig)) {
  # First start generates sshd_config and the host keys.
  Start-Service sshd; Start-Sleep -Seconds 2; Stop-Service sshd
}

# --- 2. account -----------------------------------------------------------------
if ($Mode -eq 'Dedicated') {
  if (-not (Get-LocalUser -Name $DedicatedUser -ErrorAction SilentlyContinue)) {
    $bytes = New-Object byte[] 48
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pw = ConvertTo-SecureString ([Convert]::ToBase64String($bytes) + 'a1!') -AsPlainText -Force
    New-LocalUser -Name $DedicatedUser -Password $pw -PasswordNeverExpires -UserMayNotChangePassword `
      -AccountNeverExpires -Description 'Tunnel SSH de stephane vers le Chrome pilote' | Out-Null
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $DedicatedUser   # Users, needed to log on
    $state.createdUser = $DedicatedUser
    Say "Compte dedie cree : $DedicatedUser (non administrateur, mot de passe aleatoire inconnu)"
  } else { Say "Compte dedie deja present : $DedicatedUser" }
  $hide = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'
  New-Item -Path $hide -Force | Out-Null
  New-ItemProperty -Path $hide -Name $DedicatedUser -Value 0 -PropertyType DWord -Force | Out-Null
  $state.hiddenUser = $DedicatedUser
  $keysFile = Join-Path $SshDir 'orchestrateur_authorized_keys'
} else {
  $keysFile = Join-Path $SshDir 'administrators_authorized_keys'
}
$state.mode = $Mode; $state.sshUser = $sshUser; $state.keysFile = $keysFile
Save-State

# --- 3. public key (one line per key, replaced if already there) --------------
# "restrict" does not stop command execution (seen on rog 2026-11-11: whoami ran), hence command=.
$options = $(if ($AllowShell) { '' } else { "restrict,port-forwarding,permitopen=`"127.0.0.1:$ChromePort`",command=`"exit 1`" " })
$line = "$options$PublicKey"
$existing = @()
if (Test-Path $keysFile) { $existing = @(Get-Content $keysFile | Where-Object { $_ -and -not $_.Contains($keyBlob) }) }
Set-Content -Path $keysFile -Value (@($existing) + $line) -Encoding ascii
$grants = @('/inheritance:r', '/grant', '*S-1-5-32-544:F', '/grant', '*S-1-5-18:F')
if ($Mode -eq 'Dedicated') { $grants += @('/grant', "${DedicatedUser}:R") }
& icacls.exe $keysFile @grants | Out-Null
$state.keyBlob = $keyBlob
Save-State
Say ("Cle de stephane installee dans $keysFile" + $(if ($AllowShell) { ' (sans restriction : shell permis)' } else { " (limitee au tunnel vers 127.0.0.1:$ChromePort)" }))

# --- 4. sshd_config (managed blocks only) ---------------------------------------
if (-not (Test-Path "$SshdConfig.orchestrateur-bak")) { Copy-Item $SshdConfig "$SshdConfig.orchestrateur-bak" }
$state.sshdBackup = "$SshdConfig.orchestrateur-bak"
$lines = @(Get-Content $SshdConfig)
function Strip-Block($ls, $start, $end) {
  $out = @(); $skip = $false
  foreach ($l in $ls) {
    if ($l -eq $start) { $skip = $true; continue }
    if ($skip -and $l -eq $end) { $skip = $false; continue }
    if (-not $skip) { $out += $l }
  }
  return $out
}
$lines = Strip-Block (Strip-Block $lines $BlockTop $BlockTopEnd) $BlockMatch $BlockMatchEnd
# Settings outside our blocks that also allow access are reported, never changed.
$others = @($lines | Where-Object { $_ -match '^\s*(Port|ListenAddress|AllowUsers|AllowGroups|PasswordAuthentication)\s' })
# Global settings must come before the first Match block: sshd keeps the first value.
$top = @(
  $BlockTop,
  "ListenAddress ${TailscaleIp}:$SshPort",
  'PubkeyAuthentication yes',
  'PasswordAuthentication no',
  'PermitEmptyPasswords no',
  'AuthenticationMethods publickey',
  "AllowUsers $sshUser",
  'AllowAgentForwarding no',
  'GatewayPorts no',
  $BlockTopEnd
)
$match = @($BlockMatch, "Match User $sshUser")
if ($Mode -eq 'Dedicated') { $match += '    AuthorizedKeysFile __PROGRAMDATA__/ssh/orchestrateur_authorized_keys' }
if (-not $AllowShell) {
  # ForceCommand also covers exec and subsystems (sftp); the tunnel (ssh -N) opens no session.
  $match += @('    AllowTcpForwarding local', "    PermitOpen 127.0.0.1:$ChromePort", '    PermitTTY no', '    X11Forwarding no',
    '    ForceCommand exit 1')
}
$match += $BlockMatchEnd
$new = @($top) + @($lines) + @('') + @($match)
$tmp = "$SshdConfig.orchestrateur-tmp"
Set-Content -Path $tmp -Value $new -Encoding ascii
& $SshdExe -t -f $tmp
if ($LASTEXITCODE -ne 0) { Remove-Item $tmp; throw 'sshd refuse la configuration : rien n a ete change (voir le message ci-dessus).' }
Move-Item -Force $tmp $SshdConfig
$state.sshdConfigured = $true
Save-State
Say "sshd_config : ecoute sur ${TailscaleIp}:$SshPort seulement, cle seulement, AllowUsers $sshUser"

# --- 5. firewall ----------------------------------------------------------------
$def = Get-NetFirewallRule -Name $DefaultRule -ErrorAction SilentlyContinue
if ($def) {
  if (-not $state.ContainsKey('defaultRuleWasEnabled')) { $state.defaultRuleWasEnabled = ("$($def.Enabled)" -eq 'True') }
  Disable-NetFirewallRule -Name $DefaultRule
}
if (Get-NetFirewallRule -Name $RuleName -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name $RuleName }
New-NetFirewallRule -Name $RuleName -DisplayName 'Orchestrateur : SSH depuis Tailscale seulement' -Direction Inbound `
  -Protocol TCP -LocalPort $SshPort -LocalAddress $TailscaleIp -RemoteAddress '100.64.0.0/10' -Action Allow -Profile Any | Out-Null
$state.firewallRule = $RuleName
Save-State
Say "Pare-feu : port $SshPort ouvert depuis 100.64.0.0/10 seulement ; regle par defaut $DefaultRule desactivee"

# --- 6. service: delayed start (Tailscale must be up), restart on failure ---------
& sc.exe config sshd start= delayed-auto | Out-Null
& sc.exe failure sshd reset= 86400 actions= restart/30000/restart/60000/restart/120000 | Out-Null
Restart-Service sshd
$state.serviceConfigured = $true
Save-State

# --- 7. Chrome pilote shortcut ---------------------------------------------------
if (-not $NoShortcut) {
  $cp = Join-Path $PSScriptRoot 'chrome-pilote.ps1'
  & $cp -Install -Port $ChromePort
  $state.shortcut = $true
  Save-State
}

# --- 8. final check ---------------------------------------------------------------
Write-Host ''
Write-Host '================ CONTROLE FINAL ================'
$svc = Get-Service sshd
Write-Host "Service sshd           : $($svc.Status) ($((Get-CimInstance Win32_Service -Filter "Name='sshd'").StartMode))"
$sshdPid = (Get-CimInstance Win32_Service -Filter "Name='sshd'").ProcessId
Get-NetTCPConnection -State Listen -OwningProcess $sshdPid -ErrorAction SilentlyContinue | ForEach-Object {
  Write-Host "sshd ecoute sur        : $($_.LocalAddress):$($_.LocalPort)"
}
# Per-user view (-C) fails outside SYSTEM on Windows: the default "Match Group administrators"
# needs a token of the user (seen on rog: "ga_init, unable to resolve user orchestrateur",
# no output). Then show the global settings and our Match block as written; the real
# connection from stephane is the proof.
$eff = @(& $SshdExe -T -C "user=$sshUser,host=stephane,addr=100.100.100.100" 2>$null)
$perUser = ($LASTEXITCODE -eq 0) -and ($eff | Where-Object { $_ -like 'allowusers *' })
if (-not $perUser) {
  Write-Host "Vue par compte (sshd -T -C) : impossible hors SYSTEM (Match Group administrators) ; reglages globaux :"
  $eff = @(& $SshdExe -T 2>$null)
}
foreach ($k in 'listenaddress', 'port', 'passwordauthentication', 'authenticationmethods', 'allowusers', 'permitopen', 'allowtcpforwarding', 'forcecommand', 'authorizedkeysfile') {
  $v = ($eff | Where-Object { $_ -like "$k *" }) -join ' ; '
  if (-not $v) { $v = '(non affiche)' }
  Write-Host ("{0,-22} : {1}" -f $k, $v)
}
if (-not $perUser) {
  Write-Host "Bloc Match User $sshUser (tel qu ecrit) :"
  $in = $false
  foreach ($l in Get-Content $SshdConfig) {
    if ($l -eq $BlockMatch) { $in = $true; continue }
    if ($l -eq $BlockMatchEnd) { $in = $false }
    if ($in) { Write-Host "    $l" }
  }
}
$r = Get-NetFirewallRule -Name $RuleName
$a = $r | Get-NetFirewallAddressFilter
Write-Host "Pare-feu               : $($r.DisplayName) - depuis $($a.RemoteAddress) vers $($a.LocalAddress)"
Write-Host "Regle par defaut       : $DefaultRule active=$((Get-NetFirewallRule -Name $DefaultRule -ErrorAction SilentlyContinue).Enabled)"
Write-Host "Cle installee          : $keysFile"
$hk = Join-Path $SshDir 'ssh_host_ed25519_key.pub'
if (Test-Path $hk) { Write-Host "Empreinte de rog       : $(& (Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe') -lf $hk)" }
if ($others.Count) {
  Write-Host ''
  Write-Host 'A SAVOIR : sshd_config contient aussi ces reglages, laisses tels quels :'
  $others | ForEach-Object { Write-Host "    $_" }
  Write-Host '  (AllowUsers s ajoute aux notres ; PasswordAuthentication : le notre, en tete, prime ;'
  Write-Host '   Port : sans effet, notre ListenAddress porte son port ; une autre ListenAddress, elle, ouvrirait une ecoute de plus.'
  Write-Host '   L ecoute reelle est celle de la ligne "sshd ecoute sur" ci-dessus.)'
}
Write-Host ''
Write-Host "Etape suivante : double-clique sur le raccourci 'Chrome pilote (orchestrateur)' du bureau, puis lance sur stephane :"
Write-Host "    node scripts/remote-browser.mjs open rog"
Write-Host "Etat enregistre pour le retrait : $StateFile"
