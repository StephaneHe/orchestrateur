#!/usr/bin/env node
// ============================================================================
// scripts/_test_remote_browser.mjs — drive rog's Chrome from stephane (0.176.0)
// ============================================================================
//
// User request (2026-11-11): « Je voudrais réfléchir à donner la possibilité à
// l'orchestrateur qui est sur stephane de contrôler ROG » ; « Par exemple, que
// l'orchestrateur depuis stephane puisse controler une session chrome sur rog » ;
// « Lances la préparation ».
//
// Everything runs on this machine: a fake DevTools server plays rog's driven
// Chrome, a TCP listener plays rog's sshd, tests/fake_ssh plays the ssh client
// (the real argv of sshArgs()). Checked:
//   - tunnel: open, idempotent re-open, check, close (process gone, port freed);
//   - failures, each with a clear message and its exit code, nothing left
//     behind: rog off or out of Tailscale (2), driven Chrome not started (3),
//     key refused (4), local port taken (5), key missing (64);
//   - close never kills a process that is not the recorded tunnel;
//   - which Chrome a task uses: task > project > fleet default > local, by the
//     real CLI too (ORCH_TURN_PROJECT, --browser, ORCH_BROWSER);
//   - the private key's content never appears in a state file, a log or an output;
//   - the tunnel argv: local forward only, both ends on loopback, own ssh config;
//   - rog scripts (docs/rog): parse in PowerShell; never close every Chrome;
//     DevTools never bound outside loopback nor open to every origin; dedicated
//     profile; sshd key only, Tailscale only; the removal undoes each change;
//   - no private key is tracked by git.
//
//   node scripts/_test_remote_browser.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as RB from './remote-browser.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO, 'scripts', 'remote-browser.mjs');
const FAKE_SSH = path.join(REPO, 'tests', 'fake_ssh', 'fake_ssh.mjs');
const ROG = path.join(REPO, 'docs', 'rog');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-browser-'));
const KEY_MARK = 'FAKE-PRIVATE-KEY-CONTENT-7f3a9c';
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(d).slice(0, 1500)}` : ''}`); };
const section = (s) => console.log(`\n${s}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const listen = (srv) => new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)));

// rog's driven Chrome: /json/version, with Chrome's Host header rule.
function fakeDevtools() {
  return http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) { res.writeHead(500); return res.end('Host header is specified and is not an IP address or localhost.'); }
    if (req.url === '/json/version') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ Browser: 'Chrome/150.0.0.0 (rog simulé)', webSocketDebuggerUrl: `ws://${host}/devtools/browser/fake` }));
    }
    res.writeHead(404); res.end();
  });
}

const root = path.join(T, 'root');
const keys = path.join(T, 'ssh');
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(path.join(keys, 'orchestrateur-rog'), { recursive: true });
fs.writeFileSync(path.join(keys, 'orchestrateur-rog', 'id_ed25519'), `-----BEGIN TEST KEY-----\n${KEY_MARK}\n-----END TEST KEY-----\n`);
const ENV = {
  ...process.env,
  ORCH_REMOTE_BROWSER_ROOT: root,
  ORCH_REMOTE_BROWSER_KEYDIR: keys,
  ORCH_REMOTE_BROWSER_SSH: JSON.stringify([process.execPath, FAKE_SSH]),
  ORCH_REMOTE_BROWSER_OPEN_MS: '3000',
  ORCH_REMOTE_BROWSER_PROBE_MS: '1500',
};
for (const k of ['ORCH_BROWSER', 'ORCH_TURN_PROJECT', 'FAKE_SSH_DENY']) delete ENV[k];
const writeConfig = (c) => fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(c, null, 2));
// Asynchronous on purpose: the fake rog (DevTools, sshd) lives in this process
// and must keep answering while the CLI runs.
const cli = (args, extra = {}) => new Promise((resolve) => {
  const ch = spawn(process.execPath, [CLI, ...args], { env: { ...ENV, ...extra } });
  let stdout = '', stderr = '';
  ch.stdout.on('data', (d) => { stdout += d; });
  ch.stderr.on('data', (d) => { stderr += d; });
  const timer = setTimeout(() => ch.kill(), 30000);
  ch.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
});
const stateOf = () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'logs', 'remote-browser', 'rog.json'), 'utf8')); } catch { return null; } };
const allOutputs = [];
const run = async (args, extra) => { const r = await cli(args, extra); allOutputs.push(r.stdout, r.stderr); return r; };

const devtools = fakeDevtools();
const chromePort = await listen(devtools);
const sshd = net.createServer((c) => c.destroy());
const sshPort = await listen(sshd);
const localPort = await freePort();
const rogEntry = (over = {}) => ({ host: '127.0.0.1', sshPort, remotePort: chromePort, localPort, ...over });

try {
  // -------------------------------------------------------------------------
  section('1. Tunnel : ouverture, réouverture, vérification, fermeture');
  writeConfig({ projects: [{ name: 'alpha', path: 'x' }], remoteBrowsers: { rog: rogEntry() } });
  let r = await run(['open', 'rog']);
  ok(r.status === 0, 'open : code 0', r.stderr + r.stdout);
  ok(/Tunnel ouvert/.test(r.stdout) && r.stdout.includes(`http://127.0.0.1:${localPort}`), 'open : adresse du Chrome distant donnée', r.stdout);
  const v = await RB.devtoolsVersion(localPort);
  ok(v.ok && /rog simulé/.test(v.browser), 'le Chrome de rog répond à travers le tunnel comme un Chrome local', JSON.stringify(v));
  ok(v.ws === `ws://127.0.0.1:${localPort}/devtools/browser/fake`, 'le WebSocket annoncé pointe sur le port local de stephane', v.ws);
  const st = stateOf();
  ok(st && alive(st.pid), 'état enregistré avec le pid du tunnel', JSON.stringify(st));
  r = await run(['open', 'rog']);
  ok(r.status === 0 && /déjà ouvert/.test(r.stdout) && stateOf().pid === st.pid, 'open de nouveau : le même tunnel, aucun second processus', r.stdout);
  r = await run(['check', 'rog', '--json']);
  const c = JSON.parse(r.stdout || '{}');
  ok(r.status === 0 && c.open && c.chrome && c.pid === st.pid, 'check : tunnel ouvert et Chrome joignable', r.stdout);
  r = await run(['close', 'rog']);
  ok(r.status === 0 && /Tunnel fermé/.test(r.stdout), 'close : tunnel fermé', r.stdout + r.stderr);
  await sleep(200);
  ok(!alive(st.pid), 'close : le processus du tunnel est arrêté');
  ok(!stateOf(), 'close : état retiré');
  ok(!(await RB.devtoolsVersion(localPort, 800)).ok, 'close : le port local ne mène plus à rog');
  r = await run(['check', 'rog']);
  ok(r.status === 1 && /fermé/.test(r.stdout), 'check après fermeture : « fermé », code 1', r.stdout);
  r = await run(['close', 'rog']);
  ok(r.status === 0 && /Rien à fermer/.test(r.stdout), 'close sans tunnel : rien à fermer', r.stdout);

  // -------------------------------------------------------------------------
  section('2. Échecs propres');
  const deadPort = await freePort();
  writeConfig({ remoteBrowsers: { rog: rogEntry({ sshPort: deadPort }) } });
  r = await run(['open', 'rog']);
  ok(r.status === 2, 'rog éteint ou hors Tailscale : code 2', `${r.status} ${r.stderr}`);
  ok(/injoignable/.test(r.stderr) && /éteint/.test(r.stderr) && /Tailscale/.test(r.stderr), 'message clair : éteint, hors Tailscale, quoi vérifier', r.stderr);
  ok(!stateOf(), 'aucun état laissé');

  writeConfig({ remoteBrowsers: { rog: rogEntry({ remotePort: await freePort() }) } });
  r = await run(['open', 'rog']);
  ok(r.status === 3 && /Chrome piloté ne répond pas/.test(r.stderr) && /raccourci/.test(r.stderr), 'Chrome piloté pas lancé sur rog : code 3, dit de lancer le raccourci', `${r.status} ${r.stderr}`);
  const st3 = stateOf();
  ok(st3 && alive(st3.pid), 'le tunnel reste ouvert pour quand Chrome démarrera');
  r = await run(['check', 'rog']);
  ok(r.status === 3, 'check : tunnel ouvert mais Chrome absent, code 3', r.stdout);
  await run(['close', 'rog']);
  await sleep(200);
  ok(!alive(st3.pid), 'fermé ensuite');

  writeConfig({ remoteBrowsers: { rog: rogEntry() } });
  r = await run(['open', 'rog'], { FAKE_SSH_DENY: '1' });
  ok(r.status === 4 && /refuse la clé/.test(r.stderr), 'clé refusée par rog : code 4, message clair', `${r.status} ${r.stderr}`);
  ok(!stateOf(), 'aucun état laissé après un refus');

  const squatter = net.createServer(() => {});
  const busy = await listen(squatter);
  writeConfig({ remoteBrowsers: { rog: rogEntry({ localPort: busy }) } });
  r = await run(['open', 'rog']);
  ok(r.status === 5 && /déjà pris/.test(r.stderr), 'port local pris : code 5', `${r.status} ${r.stderr}`);
  squatter.close();

  writeConfig({ remoteBrowsers: { rog: rogEntry() } });
  r = await run(['open', 'rog'], { ORCH_REMOTE_BROWSER_KEYDIR: path.join(T, 'nokeys') });
  ok(r.status === 64 && /keygen/.test(r.stderr), 'clé absente : code 64, dit de lancer keygen', `${r.status} ${r.stderr}`);

  writeConfig({});
  r = await run(['open', 'rog']);
  ok(r.status === 64 && /init rog --host/.test(r.stderr), 'adresse inconnue : code 64, dit comment la déclarer', r.stderr);

  // -------------------------------------------------------------------------
  section('3. close n\'arrête jamais autre chose que le tunnel enregistré');
  const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  await sleep(300);
  fs.mkdirSync(path.join(root, 'logs', 'remote-browser'), { recursive: true });
  fs.writeFileSync(path.join(root, 'logs', 'remote-browser', 'rog.json'), JSON.stringify({ pid: other.pid, image: 'ssh.exe' }));
  writeConfig({ remoteBrowsers: { rog: rogEntry() } });
  r = await run(['close', 'rog']);
  await sleep(300);
  ok(alive(other.pid), 'un pid recyclé (autre programme) n\'est pas arrêté', r.stdout);
  ok(/n'est plus le tunnel/.test(r.stdout) || process.platform !== 'win32', 'et la raison est dite', r.stdout);
  other.kill();

  // -------------------------------------------------------------------------
  section('4. Choix du Chrome : tâche > projet > défaut de la flotte > local');
  const cfg = { defaults: {}, projects: [{ name: 'alpha', path: 'a', browser: 'rog' }, { name: 'beta', path: 'b' }], remoteBrowsers: { rog: rogEntry() } };
  let p = RB.resolveBrowser({ project: 'alpha', config: cfg });
  ok(p.name === 'rog' && p.source === 'project', 'projet avec "browser": "rog" → Chrome de rog', JSON.stringify(p));
  p = RB.resolveBrowser({ project: 'alpha', choice: 'local', config: cfg });
  ok(p.kind === 'local' && p.source === 'task', 'la tâche peut revenir au Chrome local', JSON.stringify(p));
  p = RB.resolveBrowser({ project: 'beta', choice: 'rog', config: cfg });
  ok(p.name === 'rog' && p.source === 'task', 'la tâche choisit rog pour un projet sans réglage', JSON.stringify(p));
  p = RB.resolveBrowser({ project: 'beta', config: cfg });
  ok(p.kind === 'local' && p.source === 'local', 'sans réglage : Chrome local, comme avant', JSON.stringify(p));
  p = RB.resolveBrowser({ project: 'beta', config: { ...cfg, defaults: { browser: 'rog' } } });
  ok(p.name === 'rog' && p.source === 'defaults', 'défaut de la flotte', JSON.stringify(p));
  let threw = null;
  try { RB.resolveBrowser({ choice: 'rog; rm -rf', config: cfg }); } catch (e) { threw = e; }
  ok(threw && threw.code === 64, 'nom de navigateur invalide refusé');
  writeConfig(cfg);
  r = await run(['endpoint'], { ORCH_TURN_PROJECT: 'alpha' });
  ok(r.status === 0 && r.stdout.trim() === `http://127.0.0.1:${localPort}`, 'CLI : le tour du projet alpha reçoit l\'adresse du Chrome de rog', r.stdout + r.stderr);
  r = await run(['endpoint', '--browser', 'local'], { ORCH_TURN_PROJECT: 'alpha' });
  ok(r.status === 0 && r.stdout.trim() === 'local', 'CLI : --browser local l\'emporte sur le projet', r.stdout);
  r = await run(['endpoint'], { ORCH_TURN_PROJECT: 'beta', ORCH_BROWSER: 'rog' });
  ok(r.stdout.trim() === `http://127.0.0.1:${localPort}`, 'CLI : ORCH_BROWSER=rog pour une seule tâche', r.stdout);
  r = await run(['endpoint', '--ensure', '--json'], { ORCH_TURN_PROJECT: 'alpha' });
  const e = JSON.parse(r.stdout || '{}');
  ok(r.status === 0 && e.source === 'project' && (await RB.devtoolsVersion(localPort)).ok, 'CLI : --ensure ouvre le tunnel au besoin', r.stdout + r.stderr);
  await run(['close', 'rog']);

  // -------------------------------------------------------------------------
  section('5. Clé privée : jamais lue, jamais affichée, jamais journalisée');
  const args = RB.sshArgs(RB.browserConfig('rog', { config: { remoteBrowsers: { rog: rogEntry() } }, env: ENV }));
  const joined = args.join(' ');
  ok(args.includes('-N') && args.includes(`127.0.0.1:${localPort}:127.0.0.1:${chromePort}`), 'transfert local seulement, deux bouts sur la boucle locale', joined);
  ok(!args.includes('-R') && !args.includes('-D') && !/GatewayPorts=yes/.test(joined), 'ni transfert inverse, ni proxy, ni port ouvert au réseau');
  ok(args[0] === '-F' && args[1].includes('orchestrateur-rog') && /BatchMode=yes/.test(joined) && /IdentitiesOnly=yes/.test(joined), 'sa propre config ssh, sans mot de passe ni autre clé', joined);
  ok(!joined.includes(KEY_MARK), 'la commande ne contient que le chemin de la clé');
  const logs = fs.readdirSync(path.join(root, 'logs', 'remote-browser')).map(f => fs.readFileSync(path.join(root, 'logs', 'remote-browser', f), 'utf8')).join('\n');
  ok(!logs.includes(KEY_MARK) && !allOutputs.join('\n').includes(KEY_MARK), 'ni les journaux, ni l\'état, ni les sorties ne contiennent la clé');
  const tracked = spawnSync('git', ['grep', '-l', '-I', '-e', 'BEGIN OPENSSH PRIVATE KEY', '-e', 'BEGIN RSA PRIVATE KEY', '--', '.', ':!scripts/_test_remote_browser.mjs', ':!docs/rog/setup-rog.ps1'], { cwd: REPO, encoding: 'utf8' });
  ok(tracked.stdout.trim() === '', 'aucune clé privée suivie par git', tracked.stdout);

  // -------------------------------------------------------------------------
  section('6. Scripts de rog (docs/rog)');
  const ps = (f) => fs.readFileSync(path.join(ROG, f), 'utf8');
  const setup = ps('setup-rog.ps1'), remove = ps('remove-rog.ps1'), pilot = ps('chrome-pilote.ps1');
  if (process.platform === 'win32') {
    for (const f of ['setup-rog.ps1', 'remove-rog.ps1', 'chrome-pilote.ps1']) {
      const r2 = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(ROG, f)}',[ref]$null,[ref]$e);$e.Count`], { encoding: 'utf8' });
      ok(r2.stdout.trim() === '0', `${f} : syntaxe PowerShell valide`, r2.stdout + r2.stderr);
    }
  }
  // Microsoft cmdlet limits (incident 2026-11-11: -Description of 62 chars refused, limit 48).
  // New-LocalUser: -Name 20, -FullName 256, -Description 48. Firewall rule: Name/DisplayName 255.
  const flat = setup.replace(/`\r?\n\s*/g, ' ');
  const newUser = flat.split(/\r?\n/).find((l) => /^\s*New-LocalUser -Name/.test(l)) || '';
  const desc = /-Description\s+'([^']*)'/.exec(newUser);
  ok(desc && desc[1].length <= 48, `New-LocalUser -Description : ${desc ? desc[1].length : '?'} caractères (48 au plus)`, desc && desc[1]);
  const full = /-FullName\s+'([^']*)'/.exec(newUser);
  ok(!full || full[1].length <= 256, 'New-LocalUser -FullName : 256 caractères au plus');
  const defUser = /\$DedicatedUser = '([^']*)'/.exec(setup);
  ok(defUser && defUser[1].length <= 20, `compte dédié par défaut : ${defUser ? defUser[1].length : '?'} caractères (20 au plus)`);
  ok(/\$DedicatedUser\.Length -gt 20/.test(setup), 'un -DedicatedUser trop long est refusé avant toute modification');
  const ruleName = /\$RuleName = '([^']*)'/.exec(setup);
  const ruleDisplay = /-DisplayName '([^']*)'/.exec(setup);
  ok(ruleName && ruleName[1].length <= 255 && ruleDisplay && ruleDisplay[1].length <= 255, 'règle de pare-feu : nom et nom affiché de 255 caractères au plus');
  // Re-run after a partial failure (stopped before the account): the account step is guarded by Get-LocalUser,
  // state is saved before each change, and the removal tolerates a state without account, key or rule.
  ok(/if \(-not \(Get-LocalUser -Name \$DedicatedUser/.test(setup) && /ContainsKey\('installedServer'\)/.test(setup), 'relance après échec partiel : compte et installation de sshd gardés par des tests d\'existence');
  ok(/\$state\.createdUser -and \(Get-LocalUser/.test(remove) && /\$state\.keysFile -and \(Test-Path/.test(remove) && /\$state\.firewallRule -and/.test(remove), 'retrait : tolère un état sans compte, sans clé, sans règle');
  for (const [f, t] of [['setup-rog.ps1', setup], ['remove-rog.ps1', remove], ['chrome-pilote.ps1', pilot]]) {
    ok(!/[^\x00-\x7F]/.test(t), `${f} : ASCII seulement (lu tel quel par PowerShell 5.1)`);
    ok(!/taskkill(\.exe)?\s+\/IM\s+chrome/i.test(t) && !/Stop-Process\s+-Name\s+chrome/i.test(t) && !/Get-Process\s+chrome\s*\|\s*Stop-Process/i.test(t),
      `${f} : ne ferme jamais tous les Chrome`);
  }
  ok(/--user-data-dir=/.test(pilot) && /--remote-debugging-port=\$Port/.test(pilot), 'Chrome piloté : profil dédié et port fixe');
  ok(!/^[^#]*--remote-debugging-address/m.test(pilot.replace(/<#[\s\S]*?#>/, '')) && !/0\.0\.0\.0/.test(pilot), 'Chrome piloté : DevTools jamais lié hors de 127.0.0.1');
  ok(!/remote-allow-origins=\*/.test(pilot.replace(/<#[\s\S]*?#>/, '')), 'Chrome piloté : pas d\'origine web autorisée (--remote-allow-origins absent)');
  ok(/notmatch '--type='/.test(pilot) && /\/PID \$p\.ProcessId \/T/.test(pilot), 'arrêt : seulement le processus du profil dédié et ses enfants');
  ok(/PasswordAuthentication no/.test(setup) && /AuthenticationMethods publickey/.test(setup) && /"AllowUsers \$\(\$users -join ' '\)"/.test(setup), 'sshd : clé seulement, comptes limités');
  ok(/ListenAddress \$\{TailscaleIp\}/.test(setup) && /-RemoteAddress '100\.64\.0\.0\/10'/.test(setup), 'sshd : adresse Tailscale seulement, pare-feu limité à 100.64.0.0/10');
  ok(/restrict,port-forwarding,permitopen=/.test(setup) && /PermitOpen 127\.0\.0\.1:\$ChromePort/.test(setup), 'clé limitée au tunnel vers le port Chrome par défaut');
  // First real try on rog (2026-11-11): "restrict" let `ssh … whoami` run; sshd -T -C printed nothing
  // ("ga_init, unable to resolve user"); stephane's own Chrome held 127.0.0.1:9333.
  ok(/permitopen=`"127\.0\.0\.1:\$ChromePort`",command=`"exit 1`"/.test(setup), 'clé : aucune commande exécutable (command= en plus de restrict)');
  const matchCode = /\$match \+= @\('    AllowTcpForwarding local'[\s\S]*?\)\r?\n/.exec(setup);
  ok(matchCode && /'    ForceCommand exit 1'/.test(matchCode[0]) && /if \(-not \$AllowShell\) \{\s*#[^\n]*\n\s*\$match \+= @\('    AllowTcpForwarding local'/.test(setup),
    'sshd : ForceCommand dans le bloc Match du compte, sauf -AllowShell (ni commande ni sftp)');
  const finalCheck = setup.slice(setup.indexOf('CONTROLE FINAL'));
  ok(/-T -C [^\n]*2>\$null/.test(finalCheck) && /\$LASTEXITCODE -eq 0/.test(finalCheck) && /& \$SshdExe -T 2>\$null/.test(finalCheck),
    'contrôle final : échec de sshd -T -C détecté, repli sur les réglages globaux (jamais des valeurs vides muettes)');
  ok(/'listenaddress', 'port',/.test(finalCheck) && /'forcecommand'/.test(finalCheck) && /\(non affiche\)/.test(finalCheck), 'contrôle final : écoute, port et ForceCommand affichés, valeur absente dite');
  ok(/Port : garde, une ListenAddress sur l adresse Tailscale lui est ajoutee/.test(finalCheck), 'contrôle final : un ancien « Port » expliqué (gardé, écoute Tailscale ajoutée)');
  ok(RB.DEFAULTS.localPort !== RB.DEFAULTS.remotePort && RB.DEFAULTS.localPort === 9334, 'port local par défaut 9334, distinct du port Chrome de rog (9333 pris sur stephane)');
  ok(/Chrome pilote \(orchestrateur\)/.test(fs.readFileSync(path.join(REPO, 'scripts', 'remote-browser.mjs'), 'utf8')), 'message d\'erreur : nom exact du raccourci de rog');
  ok(/administrators_authorized_keys/.test(setup) && /\*S-1-5-32-544:F/.test(setup) && /\*S-1-5-18:F/.test(setup), 'compte administrateur : administrators_authorized_keys, droits Administrateurs et SYSTEM');
  ok(/sshd.*-t -f/.test(setup.replace(/\$SshdExe/g, 'sshd')), 'configuration vérifiée par sshd -t avant de la mettre en place');
  ok(/CONTROLE FINAL/.test(setup), 'contrôle final affiché');
  for (const [made, undone, what] of [
    ['New-NetFirewallRule', 'Remove-NetFirewallRule', 'règle de pare-feu'],
    ['Disable-NetFirewallRule', 'Enable-NetFirewallRule', 'règle par défaut'],
    ['New-LocalUser', 'Remove-LocalUser', 'compte dédié'],
    ['Add-WindowsCapability', 'Remove-WindowsCapability', 'OpenSSH Server'],
    ['orchestrateur-rog (setup', "orchestrateur-rog*", 'blocs de sshd_config'],
    ['-Install', '-Uninstall', 'raccourci Chrome piloté'],
  ]) ok(setup.includes(made) && remove.includes(undone), `retrait : ${what} défait`);

  // -------------------------------------------------------------------------
  // User request (2026-11-27): « L'accès sshtmp n'était pas sensé être temporaire, comment le
  // remettre en place ? » The 2026-11-11 setup had cut it: its "ListenAddress <ts>:22" made the
  // existing "Port 4977" ineffective and "AllowUsers orchestrateur" excluded sshtmp.
  section('7. Un accès SSH existant n\'est jamais coupé (faux sshd_config)');
  const region = /#region sshd-plan[\s\S]*?#endregion sshd-plan/.exec(setup);
  ok(!!region, 'setup-rog.ps1 : région sshd-plan (sans entrée-sortie) présente');
  ok(/-KeepPort \$keepP -KeepUser \$keepU/.test(setup) && /Get-RogSshdPlan -Lines @\(Get-Content \$SshdConfig\)/.test(setup), 'setup-rog.ps1 écrit sshd_config avec ce plan (même code que le test)');
  ok(/\$state\.keptPorts = @\(\$plan\.KeptPorts\); \$state\.keptUsers = @\(\$plan\.KeptUsers\)/.test(setup) && /if \(-not \$ResetKeep\)/.test(setup),
    'les accès gardés sont enregistrés : une relance sans option les garde (-ResetKeep les oublie)');
  ok(/-LocalPort @\(\$plan\.Ports/.test(setup) && /-RemoteAddress '100\.64\.0\.0\/10'/.test(setup), 'pare-feu : les ports gardés aussi, depuis Tailscale seulement');
  ok(/'\^\[A-Za-z0-9\._-\]\{1,20\}\$'/.test(setup), '-KeepUser : nom de compte simple seulement (rien qui élargisse AllowUsers)');
  ok(/Ecoute attendue/.test(finalCheck) && /Comptes autorises/.test(finalCheck) && /-KeepUser <compte>/.test(finalCheck),
    'contrôle final : chaque écoute attendue (OK/MANQUE), comptes autorisés, comptes à clé refusés signalés');
  if (process.platform === 'win32' && region) {
    const PT = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-plan-'));
    try {
      const TS = '100.122.186.12';
      const BT = '# >>> orchestrateur-rog (setup-rog.ps1; remove-rog.ps1 deletes this block)';
      const BM = '# >>> orchestrateur-rog-match (setup-rog.ps1; remove-rog.ps1 deletes this block)';
      // rog as left by the 2026-11-11 setup: the user's "Port 4977" below our old blocks.
      const rogNow = [
        BT, `ListenAddress ${TS}:22`, 'PubkeyAuthentication yes', 'PasswordAuthentication no', 'PermitEmptyPasswords no',
        'AuthenticationMethods publickey', 'AllowUsers orchestrateur', 'AllowAgentForwarding no', 'GatewayPorts no', '# <<< orchestrateur-rog',
        '# This is the sshd server system-wide configuration file.', '#Port 22', 'Port 4977', '#ListenAddress 0.0.0.0',
        'AuthorizedKeysFile\t.ssh/authorized_keys', 'Subsystem\tsftp\tsftp-server.exe', '',
        'Match Group administrators', '       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys', '', '',
        BM, 'Match User orchestrateur', '    AuthorizedKeysFile __PROGRAMDATA__/ssh/orchestrateur_authorized_keys',
        '    AllowTcpForwarding local', '    PermitOpen 127.0.0.1:9333', '    PermitTTY no', '    X11Forwarding no', '    ForceCommand exit 1',
        '# <<< orchestrateur-rog-match',
      ];
      const plain = ['#Port 22', 'Subsystem\tsftp\tsftp-server.exe', '', 'Match Group administrators', '       AuthorizedKeysFile x'];
      const plan = (name, lines, keepPort, keepUser) => {
        const cfg = path.join(PT, `${name}.cfg`);
        fs.writeFileSync(cfg, lines.join('\r\n') + '\r\n');
        const kp = keepPort.length ? `@(${keepPort.join(',')})` : '@()';
        const ku = keepUser.length ? `@(${keepUser.map((u) => `'${u}'`).join(',')})` : '@()';
        const script = path.join(PT, `${name}.ps1`);
        fs.writeFileSync(script, `${region[0]}\r\n$p = Get-RogSshdPlan -Lines @(Get-Content -LiteralPath '${cfg}') -TailscaleIp '${TS}' -SshPort 22 -SshUser 'orchestrateur' -Mode 'Dedicated' -ChromePort 9333 -AllowShell $false -KeepPort ${kp} -KeepUser ${ku}\r\n$p | ConvertTo-Json -Depth 4 -Compress\r\n`);
        const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8' });
        try { const j = JSON.parse(r.stdout.trim()); return { ...j, Lines: [].concat(j.Lines), Users: [].concat(j.Users), Ports: [].concat(j.Ports), KeptUsers: [].concat(j.KeptUsers || []), KeptPorts: [].concat(j.KeptPorts || []) }; }
        catch { return { error: r.stdout + r.stderr, Lines: [], Users: [], Ports: [], KeptUsers: [], KeptPorts: [] }; }
      };
      const blockOf = (lines) => {
        const a = lines.indexOf(BT), b = lines.indexOf('# <<< orchestrateur-rog');
        return a >= 0 && b > a ? lines.slice(a + 1, b) : [];
      };
      // Each directive with the Match line that governs it (null = global).
      const scoped = (lines) => { let m = null; return lines.map((l) => { if (/^\s*Match\s/.test(l)) m = l.trim(); return { l: l.trim(), m }; }); };

      const a = plan('rog', rogNow, [], ['sshtmp']);
      ok(!a.error, 'rog aujourd\'hui + -KeepUser sshtmp : plan calculé', a.error);
      const top = blockOf(a.Lines);
      ok(top.includes(`ListenAddress ${TS}:22`) && top.includes(`ListenAddress ${TS}:4977`), 'le « Port 4977 » existant est gardé : écoute sur l\'adresse Tailscale:4977 en plus de :22', top.join(' | '));
      ok(a.Lines.filter((l) => /^\s*ListenAddress\s/.test(l)).length === 2 && !a.Lines.some((l) => /^\s*ListenAddress\s+(0\.0\.0\.0|::|\[::\])/.test(l)), 'aucune écoute hors Tailscale');
      ok(top.includes('AllowUsers orchestrateur sshtmp'), 'sshtmp reste autorisé (AllowUsers orchestrateur sshtmp)', top.join(' | '));
      ok(top.includes('PasswordAuthentication no') && top.includes('AuthenticationMethods publickey') && !a.Lines.some((l) => /^\s*PasswordAuthentication\s+yes/i.test(l)), 'aucun mot de passe activé : clé seulement, pour sshtmp aussi');
      const firstMatch = a.Lines.findIndex((l) => /^\s*Match\s/.test(l));
      ok(a.Lines.indexOf('# <<< orchestrateur-rog') < firstMatch, 'réglages globaux avant le premier Match (sshd garde la première valeur)');
      const sc = scoped(a.Lines);
      const limits = sc.filter((x) => /^(ForceCommand|PermitOpen|AllowTcpForwarding|PermitTTY)\b/.test(x.l));
      ok(limits.length === 4 && limits.every((x) => x.m === 'Match User orchestrateur'), 'ForceCommand / PermitOpen / AllowTcpForwarding / PermitTTY : seulement dans Match User orchestrateur, jamais globaux ni pour sshtmp', JSON.stringify(limits));
      ok(a.Lines.filter((l) => l === BT).length === 1 && a.Lines.filter((l) => l === BM).length === 1, 'relance : un seul bloc de chaque sorte (anciens blocs remplacés)');
      ok(a.Lines.includes('Port 4977') && a.Lines.includes('Match Group administrators') && a.Lines.includes('Subsystem\tsftp\tsftp-server.exe'), 'le reste du fichier est laissé tel quel (Port 4977, Match Group administrators, sftp)');
      ok(JSON.stringify(a.KeptPorts) === '[4977]' && JSON.stringify(a.KeptUsers) === '["sshtmp"]', 'accès gardés renvoyés pour l\'état (port 4977, compte sshtmp)', JSON.stringify([a.KeptPorts, a.KeptUsers]));
      ok(a.Others.some((l) => /^Port 4977/.test(l)), 'le « Port 4977 » est signalé dans le contrôle final');

      const again = plan('again', a.Lines, [], ['sshtmp']);
      ok(JSON.stringify(again.Lines) === JSON.stringify(a.Lines), 'idempotent : une seconde relance donne exactement le même fichier (pas de lignes vides en plus)');

      const c = plan('plain', plain, [], []);
      const ctop = blockOf(c.Lines);
      ok(ctop.filter((l) => /^ListenAddress/.test(l)).join() === `ListenAddress ${TS}:22` && ctop.includes('AllowUsers orchestrateur'), 'sans ancien SSH : comportement d\'origine (:22, AllowUsers orchestrateur)', ctop.join(' | '));

      const d = plan('explicit', plain, [4977, 22, 4977], ['SSHTMP', 'orchestrateur']);
      const dtop = blockOf(d.Lines);
      ok(dtop.includes(`ListenAddress ${TS}:4977`) && dtop.filter((l) => /^ListenAddress/.test(l)).length === 2 && dtop.includes('AllowUsers orchestrateur sshtmp'),
        '-KeepPort 4977 -KeepUser SSHTMP sans ligne Port : écoute ajoutée, nom en minuscules, sans doublon', dtop.join(' | '));
    } finally { try { fs.rmSync(PT, { recursive: true, force: true }); } catch {} }
  }
} finally {
  try { await cli(['close', 'rog']); } catch {}
  devtools.close(); sshd.close();
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
