// ============================================================================
// scripts/server-instance.mjs — at most ONE server.js per orchestrator root (0.195.0)
// ============================================================================
//
// Incident of 2026-11-22: on a saturated disk the server took more than 60 s
// to start; the watchdog saw « DOWN » (port not bound yet) and called
// restart-orchestrateur.mjs, which only killed the LISTENING process and
// launched another one. Up to 8 `node server.js` ran together, none able to
// start. User request: « Il y a toujours au plus un server.js de la prod : un
// démarrage lent est attendu, pas doublé. Une relance arrête d'abord tout
// ancien server.js de cette racine (arbre de processus), puis vérifie qu'il
// est mort avant d'en lancer un autre. Journal clair de chaque décision. »
//
// Three pieces, used by server.js, server-watchdog.mjs and restart-orchestrateur.mjs:
//   1. Instance lock `logs/server.lock` ({pid, since, phase, at}), taken by
//      server.js before anything else. A second server.js of the same root
//      exits at once while the holder lives (pid alive AND started before the
//      lock was taken: a reused pid is someone else — suite-lock.holderAlive).
//   2. Finding every server.js of a root: the lock holder, node processes whose
//      command line names `<root>\server.js`, node processes listening on the
//      dashboard port or the documents port.
//   3. The watchdog's decision (pure): wait for a slow start, restart only
//      when nothing of this root lives or what lives is dead weight.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { holderAlive } from './process-identity.mjs';

export const lockFile = (root) => path.join(root, 'logs', 'server.lock');

export function readServerLock(root) {
  try { const v = JSON.parse(fs.readFileSync(lockFile(root), 'utf8')); return v && Number.isInteger(v.pid) ? v : null; } catch { return null; }
}

const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait */ } };

/**
 * Takes the instance lock of `root` for `pid`. → { ok: true, lock } or
 * { ok: false, holder } while another live server holds it. A dead holder's
 * lock is taken over; two instances racing on a stale lock both write, then
 * re-read: only the last writer keeps it.
 */
export function claimServerLock(root, { pid = process.pid, now = Date.now(), alive = holderAlive, settleMs = 150 } = {}) {
  const f = lockFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const lock = { pid, since: new Date(now).toISOString(), phase: 'booting', at: new Date(now).toISOString() };
  const body = JSON.stringify(lock);
  try { fs.writeFileSync(f, body, { flag: 'wx' }); return { ok: true, lock }; } catch (e) { if (e.code !== 'EEXIST') return { ok: true, lock, unlocked: e.code }; }
  const holder = readServerLock(root);
  if (holder && holder.pid !== pid && alive(holder)) return { ok: false, holder };
  try { fs.writeFileSync(f, body); } catch { /* read back below */ }
  sleepSync(settleMs);
  const now2 = readServerLock(root);
  if (now2 && now2.pid !== pid && alive(now2)) return { ok: false, holder: now2 };
  return { ok: true, lock, tookOver: holder || null };
}

/** Records a boot phase in the lock, only while `pid` holds it (a progress signal for the watchdog). */
export function markServerPhase(root, phase, { pid = process.pid, now = Date.now() } = {}) {
  const cur = readServerLock(root);
  if (!cur || cur.pid !== pid) return false;
  try { fs.writeFileSync(lockFile(root), JSON.stringify({ ...cur, phase, at: new Date(now).toISOString() })); return true; } catch { return false; }
}

/** Removes the lock if `pid` holds it. */
export function releaseServerLock(root, { pid = process.pid } = {}) {
  const cur = readServerLock(root);
  if (!cur || cur.pid !== pid) return false;
  try { fs.unlinkSync(lockFile(root)); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

/** node processes of the machine: [{ pid, ppid, startMs, cmd }], or null when they cannot be listed. */
export function listNodeProcesses() {
  if (process.platform !== 'win32') return null;
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; start = $_.CreationDate.ToUniversalTime().ToString('o'); cmd = $_.CommandLine } } | ConvertTo-Json -Compress";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (r.status !== 0) return null;
  // Windows PowerShell 5.1 leaves raw control characters (multi-line command lines) unescaped in its JSON.
  const txt = String(r.stdout || '').replace(/[\u0000-\u001f]/g, ' ').trim();
  if (!txt) return [];
  try {
    const v = JSON.parse(txt);
    return (Array.isArray(v) ? v : [v]).map(p => ({ pid: Number(p.pid), ppid: Number(p.ppid), startMs: Date.parse(p.start) || null, cmd: String(p.cmd || '') }));
  } catch { return null; }
}

/** PIDs in LISTENING state on `port` (netstat). */
export function listenerPids(port) {
  const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  if (r.status !== 0 || !r.stdout) return [];
  const re = new RegExp(`:${port}\\s`);
  const out = new Set();
  for (const l of r.stdout.split('\n')) {
    if (!/LISTENING/.test(l) || !re.test(l)) continue;
    const pid = Number(l.trim().split(/\s+/).pop());
    if (pid > 0) out.add(pid);
  }
  return [...out];
}

const norm = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Does this command line run `<root>\server.js`? (absolute path only: a bare « node server.js » could be any checkout) */
export function isServerCmdOf(cmd, root) {
  const c = norm(cmd).replace(/"/g, '');
  const target = `${norm(root)}\\server.js`;
  const i = c.indexOf(target);
  return i >= 0 && /node(\.exe)?\s+/.test(c.slice(0, i)) && !/[a-z0-9_.-]/.test(c.charAt(i + target.length) || ' ');
}

/**
 * The server.js processes of `root` (pure). procs: listNodeProcesses();
 * lock: readServerLock(root); listeners: pids listening on the dashboard or
 * documents port. → [{ pid, startMs, why: [...] }], oldest first.
 */
export function serverProcessesOf({ root, procs, lock = null, listeners = [] }) {
  const byPid = new Map((procs || []).map(p => [p.pid, p]));
  const found = new Map();
  const add = (p, why) => { const cur = found.get(p.pid) || { pid: p.pid, startMs: p.startMs, why: [] }; if (!cur.why.includes(why)) cur.why.push(why); found.set(p.pid, cur); };
  if (lock && byPid.has(lock.pid)) {
    const p = byPid.get(lock.pid);
    const since = Date.parse(lock.since || '');
    if (!Number.isFinite(since) || p.startMs == null || p.startMs <= since + 2000) add(p, 'verrou');
  }
  for (const p of procs || []) if (isServerCmdOf(p.cmd, root)) add(p, 'ligne de commande');
  for (const pid of listeners) if (byPid.has(pid)) add(byPid.get(pid), 'port');
  return [...found.values()].sort((a, b) => (a.startMs || 0) - (b.startMs || 0));
}

/** Every server.js of `root` on this machine, or null when the processes cannot be listed. */
export function instancesOfRoot(root, port, { exclude = [process.pid] } = {}) {
  const procs = listNodeProcesses();
  if (procs === null) return null;
  return serverProcessesOf({ root, procs: procs.filter(p => !exclude.includes(p.pid)), lock: readServerLock(root), listeners: listenerPids(port) });
}

export const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** A process that belongs to a turn: dispatch.mjs (musician, chef, step, lane, branch). Everything under it belongs to it too. */
export function isTurnProcess(cmd) {
  return /[\\/]scripts[\\/]dispatch\.mjs\b|(^|[\s"'])dispatch\.mjs\b/i.test(String(cmd || ''));
}

/**
 * What a restart stops (pure). serverPids: the server.js processes of the root;
 * procs: [{pid, ppid, cmd}] of the machine (null = unreadable). →
 * { servers: pids killed alone (no /T), helpers: every non-turn descendant of
 * a server, each killed ALONE (deepest first), spared: turn processes left
 * running }.
 * A turn is never in `helpers`, and nothing under a turn is either: its own
 * tree holds the musician's claude. 2026-11-25: a lane turn launched by a
 * helper (swarm sweep, chef action…) died with that helper's /T kill.
 */
export function stopPlan({ serverPids, procs }) {
  const servers = [...new Set(serverPids)];
  if (!Array.isArray(procs)) return { servers, helpers: [], spared: [] };
  const serverSet = new Set(servers);
  const childrenOf = new Map();
  for (const p of procs) {
    if (serverSet.has(p.pid)) continue;
    childrenOf.set(p.ppid, [...(childrenOf.get(p.ppid) || []), p]);
  }
  const helpers = [], spared = [];
  const seen = new Set();
  const walk = (parent, depth) => {
    for (const p of childrenOf.get(parent) || []) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      if (isTurnProcess(p.cmd)) { spared.push(p.pid); continue; }
      helpers.push({ pid: p.pid, depth });
      walk(p.pid, depth + 1);
    }
  };
  for (const s of servers) walk(s, 0);
  return { servers, helpers: [...helpers].sort((a, b) => b.depth - a.depth).map(h => h.pid), spared };
}

/** Every process of the machine: [{ pid, ppid, cmd }], or null when they cannot be listed. */
export function listProcesses() {
  if (process.platform !== 'win32') return null;
  const ps = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; cmd = $_.CommandLine } } | ConvertTo-Json -Compress";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const txt = String(r.stdout || '').replace(/[\u0000-\u001f]/g, ' ').trim();
  if (!txt) return [];
  try { const v = JSON.parse(txt); return (Array.isArray(v) ? v : [v]).map(p => ({ pid: Number(p.pid), ppid: Number(p.ppid), cmd: String(p.cmd || '') })); } catch { return null; }
}

/**
 * 0.199.0 — stops server processes WITHOUT their turns (stopPlan above;
 * scripts/turn-survival.mjs): each server alone (taskkill /F, no /T), its helper children with
 * their tree, never a dispatch.mjs (its claude lives under it). Waits until
 * every server is gone. → { killed, survivors, helpers, spared }.
 */
export async function stopServers(pids, { procs = listProcesses(), timeoutMs = 30_000, killOne = (pid, tree) => spawnSync('taskkill', ['/PID', String(pid), ...(tree ? ['/T'] : []), '/F'], { stdio: 'ignore', windowsHide: true }), alive = pidAlive, log = () => {} } = {}) {
  const plan = stopPlan({ serverPids: pids, procs });
  if (procs === null) log('liste des processus illisible : seuls les serveurs sont arrêtés (sans /T), leurs aides non surveillées');
  for (const pid of plan.servers) { log(`taskkill /PID ${pid} /F (serveur seul : ses tours continuent)`); killOne(pid, false); }
  // Helpers one by one, never /T: a turn may hang under one of them.
  for (const pid of plan.helpers) { log(`taskkill /PID ${pid} /F (aide du serveur)`); killOne(pid, false); }
  if (plan.spared.length) log(`tours épargnés (dispatch.mjs, ils continuent et seront repris au redémarrage) : ${plan.spared.join(', ')}`);
  const deadline = Date.now() + timeoutMs;
  let left = plan.servers.filter(alive);
  while (left.length && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    left = left.filter(alive);
  }
  return { killed: plan.servers.filter(p => !left.includes(p)), survivors: left, helpers: plan.helpers, spared: plan.spared };
}

/** taskkill /T /F on each pid, then waits until every one is gone. → { killed, survivors }. */
export async function stopTrees(pids, { timeoutMs = 30_000, kill = (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }), alive = pidAlive, log = () => {} } = {}) {
  for (const pid of pids) { log(`taskkill /PID ${pid} /T /F`); kill(pid); }
  const deadline = Date.now() + timeoutMs;
  let left = pids.filter(alive);
  while (left.length && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    left = left.filter(alive);
  }
  return { killed: pids.filter(p => !left.includes(p)), survivors: left };
}

/** Age (ms) of the most recent write among the files a starting server writes, or null. */
export function progressAgeMs(root, now = Date.now()) {
  let last = 0;
  for (const f of ['server.lock', 'server-crash.log', 'server-debug.log', 'server.out']) {
    try { last = Math.max(last, fs.statSync(path.join(root, 'logs', f)).mtimeMs); } catch { /* absent */ }
  }
  return last ? now - last : null;
}

// ---------------------------------------------------------------------------
// The watchdog's decision (pure)
// ---------------------------------------------------------------------------

export const WATCH = Object.freeze({
  BOOT_PATIENCE_MS: 10 * 60_000,   // a living instance younger than this is always waited for
  BOOT_MAX_MS: 30 * 60_000,        // beyond this, an instance that never served is dead weight
  PROGRESS_FRESH_MS: 3 * 60_000,   // its files written less than this ago: it is still starting
  HEARTBEAT_FRESH_MS: 3 * 60_000,
  DOWN_TO_RESTART: 2,
  SLOW_TO_RESTART: 18,
});

/**
 * probe: 'up' | 'down' | 'slow'. instances: serverProcessesOf(). Returns
 * { action: 'none' | 'wait' | 'restart', reason } — 'restart' always means
 * « stop every instance of this root, check they are dead, then start ONE ».
 */
export function watchdogDecision({ probe, consecDown = 0, consecSlow = 0, inGrace = false, instances = null, now = Date.now(), progressAge = null, heartbeatAge = null, limits = WATCH }) {
  if (probe === 'up') return { action: 'none', reason: 'le serveur répond' };
  if (inGrace) return { action: 'wait', reason: 'délai de grâce du démarrage du gardien' };
  if (probe === 'slow') {
    if (heartbeatAge != null && heartbeatAge < limits.HEARTBEAT_FRESH_MS) return { action: 'wait', reason: `figé mais vivant (battement il y a ${Math.round(heartbeatAge / 1000)} s)` };
    if (consecSlow < limits.SLOW_TO_RESTART) return { action: 'wait', reason: `lent ${consecSlow}/${limits.SLOW_TO_RESTART}` };
    return { action: 'restart', reason: `figé depuis ${consecSlow} sondes, sans battement récent` };
  }
  // down: nothing answers and nothing listens on the port
  if (consecDown < limits.DOWN_TO_RESTART) return { action: 'wait', reason: `injoignable ${consecDown}/${limits.DOWN_TO_RESTART}` };
  // 0.150.x rule kept: a fresh heartbeat means the process worked a moment ago — never a restart.
  if (heartbeatAge != null && heartbeatAge < limits.HEARTBEAT_FRESH_MS) return { action: 'wait', reason: `restart skipped — server heartbeat ${Math.round(heartbeatAge / 1000)}s old (< ${limits.HEARTBEAT_FRESH_MS / 1000}s): DOWN probes are a stall, not a death` };
  if (instances === null) return { action: 'wait', reason: 'processus illisibles : jamais de relance à l’aveugle' };
  if (!instances.length) return { action: 'restart', reason: 'aucun server.js de cette racine ne tourne' };
  const youngest = Math.max(...instances.map(i => i.startMs || 0));
  const age = youngest ? now - youngest : null;
  const many = instances.length > 1 ? ` (${instances.length} instances : ${instances.map(i => i.pid).join(', ')})` : '';
  if (age != null && age < limits.BOOT_PATIENCE_MS) return { action: 'wait', reason: `démarrage lent : pid ${instances.map(i => i.pid).join(', ')} lancé il y a ${Math.round(age / 1000)} s${many}` };
  if (age != null && age < limits.BOOT_MAX_MS && progressAge != null && progressAge < limits.PROGRESS_FRESH_MS) return { action: 'wait', reason: `démarrage lent : son journal avance (écrit il y a ${Math.round(progressAge / 1000)} s)${many}` };
  return { action: 'restart', reason: `instance sans service depuis ${age != null ? Math.round(age / 60_000) : '?'} min et journal immobile${many}` };
}
