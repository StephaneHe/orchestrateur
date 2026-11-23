#!/usr/bin/env node
// ============================================================================
// scripts/remote-browser.mjs — drive a Chrome running on another machine (0.176.0)
// ============================================================================
//
// User request (2026-11-11): « Je voudrais réfléchir à donner la possibilité à
// l'orchestrateur qui est sur stephane de contrôler ROG » ; « Par exemple, que
// l'orchestrateur depuis stephane puisse controler une session chrome sur rog ».
//
// Design (agreed with the user):
//   - on the remote machine (rog), sshd listens on its Tailscale address only,
//     key authentication only (docs/rog/setup-rog.ps1);
//   - a Chrome with a DEDICATED profile exposes the DevTools protocol on
//     127.0.0.1:<remotePort> of rog (docs/rog/chrome-pilote.ps1);
//   - here, an SSH local forward 127.0.0.1:<localPort> -> rog 127.0.0.1:<remotePort>
//     makes that Chrome look local: Playwright `connectOverCDP`, or the
//     chrome-devtools MCP `--browserUrl`, use http://127.0.0.1:<localPort>.
//
// Which browser a task uses (first match wins):
//   1. the task:     --browser <name|local>, or env ORCH_BROWSER;
//   2. the project:  config.json -> projects[].browser (project from --project,
//                    or ORCH_TURN_PROJECT, set by dispatch.mjs in every turn);
//   3. the fleet:    config.json -> defaults.browser;
//   4. otherwise the local Chrome ('local').
//
// Connection settings of a remote browser <name> (merged, last wins): DEFAULTS,
// <keyDir>/<name>.json (written by `init`, outside the repository), then
// config.json -> remoteBrowsers.<name>. keyDir = %USERPROFILE%\.ssh\orchestrateur-<name>.
//
// The private key never leaves its file: it is passed to ssh by path only, never
// read, printed, logged or put in a prompt. The tunnel uses its own ssh config
// file (-F) so that the user's ~/.ssh/config (other keys, other ports) never applies.
//
// CLI:
//   node scripts/remote-browser.mjs keygen [<name>]
//   node scripts/remote-browser.mjs init [<name>] --host <ip|name> [--user u]
//        [--ssh-port n] [--remote-port n] [--local-port n]
//   node scripts/remote-browser.mjs open|check|close [<name>]
//   node scripts/remote-browser.mjs endpoint [--browser <name|local>] [--project p] [--ensure]
//   node scripts/remote-browser.mjs screenshot <url> <out.png> [--browser <name>]
//
// Exit codes: 0 ok · 1 other failure · 2 remote machine unreachable · 3 tunnel up
// but the driven Chrome does not answer · 4 key refused · 5 local port busy ·
// 6 remote host key changed · 64 usage or configuration.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// localPort differs from remotePort: stephane's own debug Chrome already holds 127.0.0.1:9333 (seen 2026-11-11).
export const DEFAULTS = Object.freeze({ user: 'orchestrateur', sshPort: 22, remotePort: 9333, localPort: 9334 });
export const CODES = Object.freeze({ ok: 0, failed: 1, unreachable: 2, chromeAbsent: 3, auth: 4, portBusy: 5, hostKey: 6, usage: 64 });

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const HOST_RE = /^[A-Za-z0-9.:-]{1,253}$/;
const USER_RE = /^[a-z0-9_][a-z0-9_.-]{0,63}$/;

export class RemoteBrowserError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, msg) => { throw new RemoteBrowserError(code, msg); };

export const rootDir = (env = process.env) => env.ORCH_REMOTE_BROWSER_ROOT || REPO;
export const keyBase = (env = process.env) => env.ORCH_REMOTE_BROWSER_KEYDIR || path.join(os.homedir(), '.ssh');
export const keyDir = (name, env = process.env) => path.join(keyBase(env), `orchestrateur-${name}`);
export const keyFile = (name, env = process.env) => path.join(keyDir(name, env), 'id_ed25519');
const stateDir = (root) => path.join(root, 'logs', 'remote-browser');
const stateFile = (root, name) => path.join(stateDir(root), `${name}.json`);
const sshLogFile = (root, name) => path.join(stateDir(root), `${name}.ssh.log`);

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const readConfig = (root) => readJson(path.join(root, 'config.json')) || {};

const port = (v, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail(CODES.usage, `${what} invalide : ${v}`);
  return n;
};

// Pure: settings of the remote browser <name>, validated.
export function browserConfig(name, { config = {}, local = null, env = process.env } = {}) {
  if (!NAME_RE.test(String(name || '')) || name === 'local') fail(CODES.usage, `nom de navigateur distant invalide : ${name}`);
  const merged = { ...DEFAULTS, ...(local || {}), ...((config.remoteBrowsers || {})[name] || {}) };
  if (!merged.host) {
    fail(CODES.usage, `adresse de ${name} inconnue : lance « node scripts/remote-browser.mjs init ${name} --host <IP Tailscale de ${name}> »`);
  }
  if (!HOST_RE.test(String(merged.host))) fail(CODES.usage, `adresse invalide : ${merged.host}`);
  if (!USER_RE.test(String(merged.user))) fail(CODES.usage, `compte invalide : ${merged.user}`);
  return Object.freeze({
    name,
    host: String(merged.host),
    user: String(merged.user),
    sshPort: port(merged.sshPort, 'port SSH'),
    remotePort: port(merged.remotePort, 'port Chrome distant'),
    localPort: port(merged.localPort, 'port local'),
    key: merged.key ? String(merged.key) : keyFile(name, env),
    sshConfig: path.join(keyDir(name, env), 'ssh_config'),
    knownHosts: path.join(keyDir(name, env), 'known_hosts'),
  });
}

export const loadBrowserConfig = (name, { root = rootDir(), env = process.env } = {}) =>
  browserConfig(name, { config: readConfig(root), local: readJson(path.join(keyDir(name, env), `${name}.json`)), env });

export const cdpEndpoint = (cfg) => `http://127.0.0.1:${cfg.localPort}`;

// Pure: which browser a task uses, and why.
export function resolveBrowser({ choice = null, project = null, config = {} } = {}) {
  const entry = project ? (config.projects || []).find(p => p && p.name === project) : null;
  const pick = choice ? { name: choice, source: 'task' }
    : entry && entry.browser ? { name: entry.browser, source: 'project' }
    : config.defaults && config.defaults.browser ? { name: config.defaults.browser, source: 'defaults' }
    : { name: 'local', source: 'local' };
  const name = String(pick.name).trim().toLowerCase();
  if (name !== 'local' && !NAME_RE.test(name)) fail(CODES.usage, `navigateur inconnu : ${pick.name}`);
  return Object.freeze({ name, kind: name === 'local' ? 'local' : 'remote', source: pick.source, project });
}

// Pure: argv of the tunnel. Local forward only, both ends on loopback.
export function sshArgs(cfg) {
  return [
    '-F', cfg.sshConfig,
    '-N', '-T',
    '-i', cfg.key,
    '-p', String(cfg.sshPort),
    '-L', `127.0.0.1:${cfg.localPort}:127.0.0.1:${cfg.remotePort}`,
    '-o', 'IdentitiesOnly=yes',
    '-o', 'BatchMode=yes',
    '-o', 'PasswordAuthentication=no',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ConnectTimeout=8',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', `UserKnownHostsFile=${cfg.knownHosts}`,
    '-o', 'ForwardAgent=no',
    `${cfg.user}@${cfg.host}`,
  ];
}

// The Windows OpenSSH client understands Windows ACLs on the key; Git's msys ssh does not.
export function sshCommand(env = process.env) {
  if (env.ORCH_REMOTE_BROWSER_SSH) return JSON.parse(env.ORCH_REMOTE_BROWSER_SSH);
  const win = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  return [process.platform === 'win32' && fs.existsSync(win) ? win : 'ssh'];
}

// Pure: what the ssh log says went wrong.
export function classifySshLog(text, cfg) {
  const t = String(text || '');
  const tail = t.trim().split(/\r?\n/).slice(-4).join(' | ');
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(t)) {
    return { code: CODES.hostKey, message: `la clé d'hôte de ${cfg.name} a changé : vérifie l'empreinte affichée par setup-rog.ps1, puis retire l'ancienne ligne de ${cfg.knownHosts}` };
  }
  if (/Permission denied|Too many authentication failures|not accessible/i.test(t)) {
    return { code: CODES.auth, message: `${cfg.name} refuse la clé : clé publique pas installée par setup-rog.ps1, ou compte « ${cfg.user} » non autorisé` };
  }
  if (/Could not request local forwarding|Address already in use|cannot listen/i.test(t)) {
    return { code: CODES.portBusy, message: `le port local ${cfg.localPort} est déjà pris sur stephane` };
  }
  if (/timed out|No route to host|Network is unreachable|Connection refused|Could not resolve|Name or service not known/i.test(t)) {
    return { code: CODES.unreachable, message: unreachableText(cfg, tail) };
  }
  if (/open failed/i.test(t)) return { code: CODES.chromeAbsent, message: chromeAbsentText(cfg) };
  return { code: CODES.failed, message: `le tunnel s'est arrêté : ${tail || 'sans message'}` };
}

const unreachableText = (cfg, why) =>
  `${cfg.name} injoignable sur ${cfg.host}:${cfg.sshPort} (${why}) : ${cfg.name} est éteint ou en veille, hors Tailscale, ou sshd n'y tourne pas. ` +
  `Vérifie « tailscale status » sur stephane et que ${cfg.name} y apparaît en ligne.`;
const chromeAbsentText = (cfg) =>
  `tunnel ouvert, mais le Chrome piloté ne répond pas sur ${cfg.name} (port ${cfg.remotePort}) : lance le raccourci « Chrome pilote (orchestrateur) » sur ${cfg.name}. ` +
  `Le tunnel reste ouvert ; « check » dira quand Chrome répond.`;

export function probeTcp(host, p, timeoutMs) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: p });
    const done = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(timeoutMs, () => done({ ok: false, why: `pas de réponse en ${Math.round(timeoutMs / 1000)} s` }));
    s.once('connect', () => done({ ok: true }));
    s.once('error', (e) => done({ ok: false, why: e.code === 'ECONNREFUSED' ? 'connexion refusée' : e.code === 'ENOTFOUND' ? 'nom introuvable' : (e.code || e.message) }));
  });
}

const portFree = (p) => new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => resolve(false));
  srv.listen(p, '127.0.0.1', () => srv.close(() => resolve(true)));
});

export function devtoolsVersion(localPort, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: localPort, path: '/json/version', agent: false, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { const j = JSON.parse(body); resolve(j && j.Browser ? { ok: true, browser: j.Browser, ws: j.webSocketDebuggerUrl || null } : { ok: false }); }
        catch { resolve({ ok: false }); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ ok: false }));
  });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const readState = (root, name) => readJson(stateFile(root, name));
const removeState = (root, name) => { try { fs.unlinkSync(stateFile(root, name)); } catch {} };

// Image name of a running pid (Windows), so that a recycled pid is never killed.
function imageOf(pid) {
  if (process.platform !== 'win32') return null;
  const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  const m = /^"([^"]+)"/.exec(String(r.stdout || '').trim());
  return m ? m[1].toLowerCase() : null;
}

function ensureSshConfig(cfg) {
  fs.mkdirSync(path.dirname(cfg.sshConfig), { recursive: true });
  if (!fs.existsSync(cfg.sshConfig)) {
    fs.writeFileSync(cfg.sshConfig, '# Isolated ssh config of the orchestrator tunnel: ~/.ssh/config never applies.\n');
  }
}

export async function checkTunnel(cfg, { root = rootDir() } = {}) {
  const st = readState(root, cfg.name);
  const running = !!(st && st.pid && alive(st.pid));
  const v = running ? await devtoolsVersion(cfg.localPort) : { ok: false };
  return { open: running, pid: running ? st.pid : null, chrome: v.ok, browser: v.browser || null, ws: v.ws || null, endpoint: cdpEndpoint(cfg) };
}

export async function openTunnel(cfg, { root = rootDir(), env = process.env } = {}) {
  const openMs = Number(env.ORCH_REMOTE_BROWSER_OPEN_MS) || 15000;
  const probeMs = Number(env.ORCH_REMOTE_BROWSER_PROBE_MS) || 4000;
  const st = readState(root, cfg.name);
  if (st && st.pid && alive(st.pid)) {
    const v = await devtoolsVersion(cfg.localPort);
    if (v.ok) return { already: true, pid: st.pid, browser: v.browser, endpoint: cdpEndpoint(cfg) };
    await closeTunnel(cfg, { root });
  } else if (st) removeState(root, cfg.name);

  if (!fs.existsSync(cfg.key)) fail(CODES.usage, `clé absente (${cfg.key}) : lance « node scripts/remote-browser.mjs keygen ${cfg.name} »`);
  if (!(await portFree(cfg.localPort))) fail(CODES.portBusy, `le port local ${cfg.localPort} est déjà pris sur stephane (autre programme) : choisis --local-port avec init`);
  const probe = await probeTcp(cfg.host, cfg.sshPort, probeMs);
  if (!probe.ok) fail(CODES.unreachable, unreachableText(cfg, probe.why));

  ensureSshConfig(cfg);
  fs.mkdirSync(stateDir(root), { recursive: true });
  const logPath = sshLogFile(root, cfg.name);
  const fd = fs.openSync(logPath, 'w');
  const [cmd, ...pre] = sshCommand(env);
  const child = spawn(cmd, [...pre, ...sshArgs(cfg)], { detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  child.unref();
  const state = { pid: child.pid, image: path.basename(cmd).toLowerCase(), host: cfg.host, user: cfg.user, localPort: cfg.localPort, remotePort: cfg.remotePort, startedAt: new Date().toISOString() };
  fs.writeFileSync(stateFile(root, cfg.name), JSON.stringify(state, null, 2));

  const deadline = Date.now() + openMs;
  while (Date.now() < deadline) {
    await sleep(250);
    if (!alive(child.pid)) {
      removeState(root, cfg.name);
      const r = classifySshLog(fs.readFileSync(logPath, 'utf8'), cfg);
      fail(r.code, r.message);
    }
    const v = await devtoolsVersion(cfg.localPort, 1500);
    if (v.ok) return { already: false, pid: child.pid, browser: v.browser, endpoint: cdpEndpoint(cfg) };
  }
  fail(CODES.chromeAbsent, chromeAbsentText(cfg));
}

export async function closeTunnel(cfg, { root = rootDir() } = {}) {
  const st = readState(root, cfg.name);
  if (!st || !st.pid) return { closed: false, why: 'aucun tunnel ouvert' };
  removeState(root, cfg.name);
  if (!alive(st.pid)) return { closed: false, why: 'le tunnel était déjà arrêté' };
  const image = imageOf(st.pid);
  if (image && st.image && image !== st.image) {
    return { closed: false, why: `le processus ${st.pid} n'est plus le tunnel (${image}) : rien n'est arrêté` };
  }
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(st.pid), '/T', '/F'], { windowsHide: true });
  else process.kill(st.pid);
  for (let i = 0; i < 20 && alive(st.pid); i++) await sleep(100);
  return { closed: !alive(st.pid), pid: st.pid };
}

// For a musician's Playwright script: the browser this task must use.
// Remote: opens the tunnel if needed and connects over CDP (the remote Chrome
// stays open; only close the pages you opened). Local: returns { kind: 'local' }
// and the caller launches its local browser as before.
export async function connectBrowser({ choice = process.env.ORCH_BROWSER || null, project = process.env.ORCH_TURN_PROJECT || null, root = rootDir(), env = process.env } = {}) {
  const pick = resolveBrowser({ choice, project, config: readConfig(root) });
  if (pick.kind === 'local') return { ...pick, browser: null, endpoint: null };
  const cfg = loadBrowserConfig(pick.name, { root, env });
  const t = await openTunnel(cfg, { root, env });
  const { chromium } = await import('playwright-core');
  const browser = await chromium.connectOverCDP(t.endpoint);
  return { ...pick, browser, endpoint: t.endpoint };
}

function keygen(name, env = process.env) {
  const file = keyFile(name, env);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const win = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh-keygen.exe');
    const bin = env.ORCH_REMOTE_BROWSER_KEYGEN || (process.platform === 'win32' && fs.existsSync(win) ? win : 'ssh-keygen');
    // No passphrase: the tunnel is opened by unattended turns; the key is
    // restricted on the remote side to this one port forward (setup-rog.ps1).
    const r = spawnSync(bin, ['-q', '-t', 'ed25519', '-N', '', '-C', `orchestrateur@${os.hostname().toLowerCase()}`, '-f', file], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) fail(CODES.failed, `ssh-keygen a échoué : ${(r.stderr || '').trim()}`);
    if (process.platform === 'win32') {
      spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${os.userInfo().username}:F`, '/grant:r', '*S-1-5-18:F'], { windowsHide: true });
    }
  }
  return { file, pub: fs.readFileSync(`${file}.pub`, 'utf8').trim() };
}

async function screenshot(url, out, choice, root, env) {
  if (!/^https?:\/\//i.test(String(url || ''))) fail(CODES.usage, 'URL http(s) attendue');
  const c = await connectBrowser({ choice, root, env });
  if (c.kind === 'local') fail(CODES.usage, 'navigateur local choisi : précise --browser <nom>');
  const context = c.browser.contexts()[0] || await c.browser.newContext();
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.screenshot({ path: path.resolve(out) });
  const title = await page.title();
  await page.close();
  return { title, out: path.resolve(out), endpoint: c.endpoint };
}

function parseArgs(argv) {
  const opts = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ensure' || a === '--json') opts[a.slice(2)] = true;
    else if (a.startsWith('--')) opts[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { opts, pos };
}

async function main(argv) {
  const { opts, pos } = parseArgs(argv);
  const [cmd, ...rest] = pos;
  const root = rootDir();
  const out = (o, text) => console.log(opts.json ? JSON.stringify(o) : text);
  switch (cmd) {
    case 'keygen': {
      const k = keygen(rest[0] || 'rog');
      out(k, `Clé privée (ne quitte jamais stephane) : ${k.file}\nClé publique à installer sur ${rest[0] || 'rog'} (setup-rog.ps1 -PublicKey) :\n${k.pub}`);
      return 0;
    }
    case 'init': {
      const name = rest[0] || 'rog';
      const local = { host: opts.host, user: opts.user, sshPort: opts['ssh-port'], remotePort: opts['remote-port'], localPort: opts['local-port'] };
      const clean = Object.fromEntries(Object.entries(local).filter(([, v]) => v !== undefined));
      const cfg = browserConfig(name, { local: clean });
      fs.mkdirSync(keyDir(name), { recursive: true });
      const { name: _n, key: _k, sshConfig: _s, knownHosts: _h, ...saved } = cfg;
      fs.writeFileSync(path.join(keyDir(name), `${name}.json`), JSON.stringify(saved, null, 2) + '\n');
      out(saved, `Réglages de ${name} enregistrés : ${cfg.user}@${cfg.host}:${cfg.sshPort}, Chrome ${cfg.remotePort} → 127.0.0.1:${cfg.localPort}`);
      return 0;
    }
    case 'open': {
      const cfg = loadBrowserConfig(rest[0] || 'rog', { root });
      const t = await openTunnel(cfg, { root });
      out(t, `${t.already ? 'Tunnel déjà ouvert' : 'Tunnel ouvert'} (pid ${t.pid}) — ${t.browser} — ${t.endpoint}`);
      return 0;
    }
    case 'check': {
      const cfg = loadBrowserConfig(rest[0] || 'rog', { root });
      const c = await checkTunnel(cfg, { root });
      out(c, !c.open ? `Tunnel vers ${cfg.name} fermé.` : c.chrome ? `Tunnel ouvert (pid ${c.pid}) — ${c.browser} — ${c.endpoint}` : `Tunnel ouvert (pid ${c.pid}), mais ${chromeAbsentText(cfg)}`);
      return !c.open ? CODES.failed : c.chrome ? 0 : CODES.chromeAbsent;
    }
    case 'close': {
      const cfg = loadBrowserConfig(rest[0] || 'rog', { root });
      const c = await closeTunnel(cfg, { root });
      out(c, c.closed ? `Tunnel fermé (pid ${c.pid}).` : `Rien à fermer : ${c.why}.`);
      return 0;
    }
    case 'endpoint': {
      const pick = resolveBrowser({ choice: opts.browser || process.env.ORCH_BROWSER || null, project: opts.project || process.env.ORCH_TURN_PROJECT || null, config: readConfig(root) });
      if (pick.kind === 'local') { out(pick, 'local'); return 0; }
      const cfg = loadBrowserConfig(pick.name, { root });
      if (opts.ensure) await openTunnel(cfg, { root });
      out({ ...pick, endpoint: cdpEndpoint(cfg) }, cdpEndpoint(cfg));
      return 0;
    }
    case 'screenshot': {
      const s = await screenshot(rest[0], rest[1] || 'capture.png', opts.browser || 'rog', root, process.env);
      out(s, `Capture écrite : ${s.out} (« ${s.title} », via ${s.endpoint})`);
      return 0;
    }
    default:
      console.error('usage : remote-browser.mjs keygen|init|open|check|close|endpoint|screenshot … (voir l\'en-tête du fichier)');
      return CODES.usage;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`[remote-browser] ${e.message}`);
    process.exit(e instanceof RemoteBrowserError ? e.code : CODES.failed);
  });
}
