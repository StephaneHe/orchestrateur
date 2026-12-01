// ============================================================================
// scripts/proc-tree.mjs — kill only what is PROVEN to be ours (0.217.1)
// ============================================================================
//
// Incident of 2026-11-26 (user: « Je viens de revenir tous les navigateurs
// étaient fermés. Regardes pouquoi. »): at the end of the production release
// check of v0.215.0, the cleanup of the test command killed the user's own
// Chrome windows, including the KDP Chrome of another project
// (logs/browser-rule.ndjson: chrome.exe, profile kdp_browser_profile,
// non-headless, « seen: tree »). Two holes:
//   - `taskkill /T` walks ParentProcessId numbers WITHOUT checking creation
//     times: a process whose real parent died long ago, and whose parent pid
//     was later reused by one of our processes, is killed as « our child »;
//   - a dead tracked process was taken as the parent of any later process
//     whose ppid matched its (reused) pid.
//
// Rule: a cleanup kills a process only when it is proven to descend from a
// process the verification launched. A child is proven when its parent is
// proven AND it was created after that parent AND, at its creation, that pid
// still belonged to the parent (the parent is alive in the same snapshot, or
// it was created before the last time the parent was seen alive and before
// any later holder of that pid). Never by executable name, never by « started
// during the test window ». Every kill names exact pids: never `/T`.
// ============================================================================

import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

// ── Process table ────────────────────────────────────────────────────────────
const PS_LIST = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,CommandLine | ForEach-Object { '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId,$_.ParentProcessId,$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }),$_.Name,(\"$($_.CommandLine)\" -replace '[\\r\\n|]',' ') }";
const listArgv = () => (process.platform === 'win32'
  ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]]
  : ['ps', ['-A', '-o', 'pid=,ppid=,etimes=,comm=,args=']]);

/** Parses the listing (pure). → [{pid, ppid, created, name, cmd}] */
export function parseProcessList(text, { platform = process.platform, now = Date.now() } = {}) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (platform === 'win32') {
      const [pid, ppid, created, name, ...rest] = line.split('|');
      const p = Number(pid), pp = Number(ppid);
      if (!Number.isInteger(p) || p <= 0) continue;
      out.push({ pid: p, ppid: Number.isInteger(pp) ? pp : 0, created: created || '', name: name || '', cmd: rest.join('|').trim().slice(0, 400) });
    } else {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
      if (!m) continue;
      // etimes has a 1 s grain: rounded to the second so two listings agree.
      const created = new Date(Math.floor((now - Number(m[3]) * 1000) / 1000) * 1000).toISOString();
      out.push({ pid: Number(m[1]), ppid: Number(m[2]), created, name: path.basename(m[4]), cmd: m[5].slice(0, 400) });
    }
  }
  return out;
}

/** A listing stamped with the time it was STARTED (a lower bound of when each process was seen alive). */
const stamped = (list, at) => Object.assign(list, { takenAt: at });

/** The machine's process table, synchronously; null when it cannot be read. */
export function listProcesses() {
  const [exe, args] = listArgv();
  const at = Date.now();
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) return null;
  return stamped(parseProcessList(r.stdout), at);
}

// One listing shared by every async caller that only needs a table taken after `after`
// (parallel suites ending together read the table once).
let inflight = null;
/** The process table, asynchronously, taken at or after `after` (ms); null when unreadable. */
export function listProcessesAsync({ after = 0 } = {}) {
  if (inflight && inflight.started >= after) return inflight.promise;
  const [exe, args] = listArgv();
  const started = Date.now();
  const promise = new Promise((resolve) => {
    execFile(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      resolve(err || !stdout ? null : stamped(parseProcessList(stdout), started));
    });
  });
  inflight = { started, promise };
  promise.then(() => { if (inflight?.promise === promise) setTimeout(() => { if (inflight?.promise === promise) inflight = null; }, 0); });
  return promise;
}

// ── Visible windows (2026-11-30, « Il y a des fenetyres dos qui… ») ──────────
// Processes that own a visible top-level window. A console window is reported by
// Windows as owned by its client process (cmd.exe, node.exe…), not by conhost.
const PS_WINDOWS = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { '{0}|{1}' -f $_.Id,($_.MainWindowTitle -replace '[\\r\\n|]',' ') }";

/** Parses the window listing (pure). → [{pid, title}] */
export function parseWindowList(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.indexOf('|');
    const pid = Number(i < 0 ? line.trim() : line.slice(0, i));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    out.push(Object.freeze({ pid, title: i < 0 ? '' : line.slice(i + 1).trim().slice(0, 200) }));
  }
  return out;
}

/** Processes with a visible window, asynchronously; [] off Windows, null when unreadable. */
export function listWindowedAsync() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_WINDOWS], { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : parseWindowList(stdout));
    });
  });
}

// ── Listening TCP ports (2026-12-01: a permanent service shows its port) ─────
/** `netstat -ano` → Map<pid, port[]> of listening TCP sockets (pure). */
export function parseListening(text) {
  const byPid = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTEN\w*\s+(\d+)\s*$/i.exec(line);
    if (!m) continue;
    const pid = Number(m[2]), port = Number(m[1]);
    const prev = byPid.get(pid) || [];
    if (!prev.includes(port)) byPid.set(pid, [...prev, port].sort((a, b) => a - b));
  }
  return byPid;
}

/** Listening ports by pid, asynchronously; null when unreadable. */
export function listListeningAsync() {
  const [exe, args] = process.platform === 'win32' ? ['netstat.exe', ['-ano']] : ['netstat', ['-tlnp']];
  return new Promise((resolve) => {
    execFile(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : parseListening(stdout));
    });
  });
}

// ── Proof (pure) ─────────────────────────────────────────────────────────────
/** A creation time (CIM: 7 fractional digits; ISO: 3) in ms; NaN when unknown (pure). */
export function createdMs(s) {
  if (!s) return NaN;
  return Date.parse(String(s).replace(/(\.\d{3})\d+/, '$1'));
}

/**
 * Is `p` (from the snapshot `byPid`) proven to be a child of `parent` (a
 * process known as ours: {pid, created, lastSeen})? (pure)
 *   - created after the parent (an older process with this ppid had another
 *     parent that held the pid before: a stale ppid);
 *   - the parent is alive in the same snapshot with the same identity, or p was
 *     created before the last time the parent was seen alive AND before the
 *     current holder of that pid, if any (the pid was still the parent's).
 */
export function provenChild(p, parent, byPid, { sinceMs = -Infinity } = {}) {
  if (!parent || !p || p.ppid !== parent.pid || p.pid === p.ppid || p.pid <= 4) return false;
  const pc = createdMs(p.created);
  if (!Number.isFinite(pc)) return false;
  const parc = createdMs(parent.created);
  if (Number.isFinite(parc) ? pc < parc : pc < sinceMs) return false;
  const holder = byPid.get(parent.pid);
  if (holder && parent.created && holder.created === parent.created) return true;
  if (!Number.isFinite(parent.lastSeen) || pc > parent.lastSeen) return false;
  if (holder && !(pc < createdMs(holder.created))) return false;
  return true;
}

/**
 * The proven tree of `rootPid` in ONE snapshot (pure): the root (whose identity
 * is checked when `created` or `notAfter` is given) and every process proven to
 * descend from it (each parent alive in the snapshot). Deepest first.
 * → [{pid, ppid, created, name, cmd}]
 */
export function provenTree(procs, rootPid, { created = null, notAfter = null } = {}) {
  const byPid = new Map((procs || []).map(p => [p.pid, p]));
  const root = byPid.get(Number(rootPid));
  if (!root) return [];
  if (created && root.created !== created) return [];
  if (Number.isFinite(notAfter) && !(createdMs(root.created) <= notAfter)) return [];
  const depth = new Map([[root.pid, 0]]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) {
      if (depth.has(p.pid)) continue;
      const parent = byPid.get(p.ppid);
      if (!parent || !depth.has(parent.pid)) continue;
      if (!provenChild(p, { ...parent, lastSeen: NaN }, byPid)) continue;
      depth.set(p.pid, depth.get(parent.pid) + 1);
      grew = true;
    }
  }
  return [...depth.keys()].map(pid => byPid.get(pid)).sort((a, b) => depth.get(b.pid) - depth.get(a.pid));
}

// ── Kill ─────────────────────────────────────────────────────────────────────
/** Kills exactly these pids (never their tree: `/T` follows stale parent ids). → pids asked */
export function killExact(pids, { kill = null } = {}) {
  const list = [...new Set((pids || []).map(Number))].filter(p => Number.isInteger(p) && p > 4 && p !== process.pid);
  if (!list.length) return [];
  if (kill) { for (const p of list) kill(p); return list; }
  if (process.platform === 'win32') {
    for (let i = 0; i < list.length; i += 40) {
      spawnSync('taskkill', ['/F', ...list.slice(i, i + 40).flatMap(p => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore', timeout: 30_000 });
    }
  } else {
    for (const p of list) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  return list;
}

/**
 * Kills `pid` and what is proven to descend from it (one fresh snapshot unless
 * `procs` is given). `notAfter` (ms): the pid was known to be ours at that time,
 * so a process created later under the same pid (reused) is never touched;
 * `created`: its exact creation time. → [pids killed]
 */
export function killProvenTree(pid, { created = null, notAfter = null, procs = null, kill = null } = {}) {
  const table = procs || listProcesses();
  if (!table) return [];
  return killExact(provenTree(table, pid, { created, notAfter }).map(p => p.pid), { kill });
}
