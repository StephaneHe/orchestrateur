// ============================================================================
// scripts/process-identity.mjs — is this pid still the process we knew? (0.195.0)
// ============================================================================
//
// Moved out of suite-lock.mjs (which re-exports it) so that the server
// watchdog, the instance lock and the headless browser guard can use it
// without loading the suite machinery (git trees, tuning values).
// ============================================================================

import { execFile, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// A pid alone is not an identity: Windows reuses pids, and a live process that
// merely got the dead holder's pid kept a waiter blocked 12 min (v0.180.0). The
// holder necessarily started before it took the lock (`since`): a process with
// that pid started later is someone else.
const START_SLACK_MS = 2_000; // clock rounding between the OS start time and `since`
const START_CACHE_MS = 30_000;
const startCache = new Map();

/** OS start time (ms) of `pid`, or null when it cannot be read (never guessed). Cached 30 s. */
export function processStartMs(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  const c = startCache.get(n);
  if (c && Date.now() - c.at < START_CACHE_MS) return c.ms;
  let ms = null;
  try {
    const r = process.platform === 'win32'
      ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${n} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(n)], { encoding: 'utf8', timeout: 15_000 });
    const v = r.status === 0 ? Date.parse(String(r.stdout || '').trim()) : NaN;
    ms = Number.isFinite(v) ? v : null;
  } catch { ms = null; }
  startCache.set(n, { at: Date.now(), ms });
  return ms;
}

// Non-blocking reading, for the server's loop (incident 2026-12-16: one synchronous
// PowerShell per process held it for seconds). Both collections below are confined
// I/O state of this module: the pids waiting to be read, and the reading in flight.
const PRUNE_MS = 10 * 60_000;
const wanted = new Set();
let reading = false;

/** Fills the cache from a process table already read elsewhere ([{pid, created}]). */
export function noteProcessStarts(processes, now = Date.now()) {
  for (const [pid, c] of startCache) if (now - c.at > PRUNE_MS) startCache.delete(pid);
  for (const p of processes || []) {
    const ms = Date.parse(p?.created || '');
    if (Number.isInteger(p?.pid) && Number.isFinite(ms)) startCache.set(p.pid, { at: now, ms });
  }
}

function readWanted() {
  if (reading || !wanted.size) return;
  reading = true;
  const pids = [...wanted];
  wanted.clear();
  const win = process.platform === 'win32';
  const [exe, args] = win
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { '{0}|{1}' -f $_.Id, $_.StartTime.ToUniversalTime().ToString('o') }`]]
    : ['ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')]];
  execFile(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 }, (_err, stdout) => {
    const read = new Map(String(stdout || '').split(/\r?\n/).map((line) => {
      const m = /^\s*(\d+)[|\s]+(.+?)\s*$/.exec(line);
      return m ? [Number(m[1]), Date.parse(m[2])] : [null, NaN];
    }));
    for (const pid of pids) startCache.set(pid, { at: Date.now(), ms: Number.isFinite(read.get(pid)) ? read.get(pid) : null });
    reading = false;
    readWanted();
  });
}

/**
 * Like processStartMs but never waits: the last known value (null when none yet),
 * a missing or old one being read in the background for the next call.
 */
export function processStartNoWait(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  const c = startCache.get(n);
  if (!c || Date.now() - c.at >= START_CACHE_MS) {
    wanted.add(n);
    setImmediate(readWanted); // groups the pids of one pass into one program
  }
  return c?.ms ?? null;
}

/** holderAlive for the server's loop: an unread start time counts as « still the holder ». */
export function holderAliveNoWait(h) { return holderAlive(h, { startOf: processStartNoWait }); }

/**
 * Is the lock's holder still running? Its pid must be alive AND, when the OS
 * tells it, that process must have started before the lock was taken. Unknown
 * start time or lock without `since`: the pid alone decides (never takes over
 * a lock on a doubt). Pure given `isAlive` and `startOf`.
 */
export function holderAlive(h, { isAlive = alive, startOf = processStartMs } = {}) {
  if (!h || !isAlive(h.pid)) return false;
  const since = Date.parse(h.since || '');
  if (!Number.isFinite(since)) return true;
  const start = startOf(h.pid);
  if (start == null) return true;
  return start <= since + START_SLACK_MS;
}

