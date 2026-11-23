// ============================================================================
// scripts/suite-lock.mjs — one test suite at a time per project, and a global
// cap on COMPLETE suites, enforced by code (0.158.0)
// ============================================================================
//
// User rule (2026-10-30): « les règles doivent être faites respecter par du
// code. pas seulement par le modèle. » Two `regression.mjs --targeted` of the
// same project ran together (lane 0 and lane 1); nothing spanned processes.
//
// `withSuiteLock(opts, fn)` is synchronous (callers are: the engine's
// spawnSync-style runners, regression.mjs, the idle runner, clean-copy-check):
//   1. per-project lock: a second run on the same project waits, then runs;
//      if it waited and the first run left a record for the SAME git tree (and
//      the same `key`, e.g. the command), the record is reused, `fn` not called;
//   2. COMPLETE runs (`full`) also take one of `maxFull` machine-wide slots;
//      targeted runs are exempt;
//   3. every wait is announced through `onWait("suite en attente du verrou : …")`.
//
// Lock files live in `suiteLockDir()` (%TEMP%\orchestrateur-suite-locks, one
// directory for the whole machine; ORCH_SUITE_LOCK_DIR for tests). A lock whose
// holder is gone is taken over: pid dead, or pid reused by a process started
// after the lock was taken (`holderAlive`, 0.180.3). Nothing is ever killed.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitSync } from './git-run.mjs';

// Machine-local paths, never part of the tested content (run artefacts, CLI settings).
const LOCAL_ONLY = /^(?:\.orchestrateur\/runs\/|\.claude(?:\/|$))/;

/**
 * Identity of the content of `cwd` (tracked + untracked, not ignored), for
 * « same content ⇒ reuse the report », or null when git fails. Computed
 * WITHOUT writing anything in the repository (0.192.3): the git tree used
 * before (`add -A` + `write-tree` in a fresh index) refreshed every object of
 * the project, ~1 min per test run on a repository without packs under load
 * (collection_trad, 2026-11-22), and the turn froze meanwhile.
 */
export function contentFingerprint(cwd) {
  const ls = gitSync(['-C', cwd, 'ls-files', '-c', '-o', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (ls.status !== 0) return null;
  const files = [...new Set(String(ls.stdout).split('\0').filter(f => f && !LOCAL_ONLY.test(f)))]
    .filter(f => { try { return fs.statSync(path.join(cwd, f)).isFile(); } catch { return false; } }).sort();
  if (!files.length) return 'fp:empty';
  const h = gitSync(['-C', cwd, 'hash-object', '--stdin-paths'], { input: files.join('\n') + '\n', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const hashes = String(h.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
  if (h.status !== 0 || hashes.length !== files.length) return null;
  const sum = crypto.createHash('sha1');
  files.forEach((f, i) => sum.update(`${f}\0${hashes[i]}\n`));
  return `fp:${sum.digest('hex')}`;
}
import { readTuningValues } from './pipeline-tuning.mjs';

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const safe = (s) => String(s || 'projet').replace(/[^A-Za-z0-9_.-]/g, '_');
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

// ONE directory for the whole machine (not under a checkout's logs/): every runner
// of every project, lane and checkout must see the same files, or neither the
// per-project lock nor the global cap holds. Override for tests only.
export const suiteLockDir = () => process.env.ORCH_SUITE_LOCK_DIR || path.join(os.tmpdir(), 'orchestrateur-suite-locks');

/** Main checkout of `cwd`: a pipeline lane (worktree) shares the locks of its project's main copy. */
export function sharedRoot(cwd) {
  const r = gitSync(['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common && path.basename(common) === '.git' ? path.dirname(common) : path.resolve(cwd);
}

/** The project's identity for locking: its main checkout's path (config.json names and folder names differ, lanes share it). */
export function projectKey(cwd) {
  const main = path.resolve(sharedRoot(cwd));
  return `${safe(path.basename(main))}-${crypto.createHash('sha1').update(main.toLowerCase()).digest('hex').slice(0, 8)}`;
}

/**
 * What every real caller uses: tree = the content of `cwd` (so a waiting run on
 * identical content reuses the report), `maxFull` from the tuning values of `root`.
 * `fn({heldKey})` must pass heldKey to the command it runs as ORCH_SUITE_LOCK_HELD.
 * `result` must be JSON-serialisable (it is stored for reuse).
 */
export function lockedSuiteRun({ root, cwd, who, key = '', full = true, onWait = null }, fn) {
  const project = projectKey(cwd);
  let tree = '';
  try { tree = contentFingerprint(cwd) || ''; } catch { tree = ''; }
  let maxFull = 1;
  try { maxFull = readTuningValues(root).suiteMax; } catch { /* default */ }
  const prev = process.env.ORCH_SUITE_LOCK_HELD;
  const r = withSuiteLock({ dir: suiteLockDir(), project, label: path.basename(sharedRoot(cwd)), who, tree, key, full, maxFull, onWait }, () => {
    process.env.ORCH_SUITE_LOCK_HELD = project;
    try { return fn({ heldKey: project }); } finally { if (prev === undefined) delete process.env.ORCH_SUITE_LOCK_HELD; else process.env.ORCH_SUITE_LOCK_HELD = prev; }
  });
  return r.result;
}

function readHolder(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
/** Takes `file` (exclusive create); a dead holder's file is removed. Returns the live holder when busy, else null. */
function tryTake(file, info, liveness) {
  try { fs.writeFileSync(file, JSON.stringify(info), { flag: 'wx' }); return null; }
  catch {
    const h = readHolder(file);
    if (h && !holderAlive(h, liveness)) { try { fs.rmSync(file, { force: true }); } catch { /* raced */ } return { retry: true }; }
    if (!h) { // being written, or garbage: only an old one is stale
      try { if (Date.now() - fs.statSync(file).mtimeMs > 10_000) fs.rmSync(file, { force: true }); } catch { /* raced */ }
      return { retry: true, who: '?' };
    }
    return h;
  }
}

/**
 * Takes the locks (blocking, synchronous polling). → `{reused, result, by}` when a
 * waiting run on the same tree found the first run's record (nothing is held),
 * else `{reused:false, release(result)}`: the caller runs, then calls release —
 * with the JSON-serialisable result to leave for a waiter on the same tree.
 */
export function acquireSuiteLock({ dir, project, label = project, who = 'inconnu', tree = '', key = '', full = false, maxFull = 1, pollMs = 500, repeatMs = 30_000, onWait = null, startOf = processStartMs }) {
  fs.mkdirSync(dir, { recursive: true });
  const liveness = { startOf };
  const info = { pid: process.pid, who, project, label, tree, since: new Date().toISOString() };
  const projFile = path.join(dir, `project-${safe(project)}.lock`);
  const lastFile = path.join(dir, `last-${safe(project)}.json`);
  // ORCH_SUITE_LOCK_HELD names the project whose lock an ancestor process holds (the engine's
  // test command is regression.mjs, which would otherwise wait for its own parent).
  // Same project: nothing to take. Another project (a suite running a fixture project's
  // engine): its own project lock is taken, but not a second global slot, because the
  // ancestor already holds one and a cap of 1 would deadlock.
  const held = process.env.ORCH_SUITE_LOCK_HELD || '';
  if (held === String(project)) return { reused: false, held: true, release() {} };
  if (held) full = false;
  const t0 = Date.now();
  const said = new Map();
  // Repeated every `repeatMs`: the wait blocks this process's event loop, and a
  // silent log would make the supervision call the musician stalled.
  const say = (holder, what) => {
    const text = `suite en attente du verrou : ${holder?.who || '?'} ${what}`;
    const at = said.get(text);
    if (at !== undefined && Date.now() - at < repeatMs) return;
    said.set(text, Date.now());
    try { onWait?.(at === undefined ? text : `${text} — attente : ${Math.round((Date.now() - t0) / 1000)} s`, holder); } catch { /* never breaks the run */ }
  };

  let waited = false;
  for (;;) {
    const busy = tryTake(projFile, info, liveness);
    if (!busy) break;
    if (!busy.retry) { waited = true; say(busy, `(${busy.label || project}${busy.tree ? `, arbre ${String(busy.tree).slice(0, 8)}` : ''}, depuis ${String(busy.since || '').slice(11, 19)})`); }
    sleepSync(pollMs);
  }
  const slotFiles = [];
  const release = (result) => {
    if (tree && result !== undefined) { try { fs.writeFileSync(lastFile, JSON.stringify({ tree, key, who, at: new Date().toISOString(), result })); } catch { /* record only */ } }
    for (const f of slotFiles) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
    try { fs.rmSync(projFile, { force: true }); } catch { /* gone */ }
  };
  try {
    if (waited && tree) {
      const last = readHolder(lastFile);
      if (last && last.tree === tree && (last.key || '') === key && 'result' in last && Date.parse(last.at) >= t0) { release(undefined); return { reused: true, result: last.result, by: last.who }; }
    }
    if (full) {
      const slots = Array.from({ length: Math.max(1, Number(maxFull) || 1) }, (_, i) => path.join(dir, `full-${i}.lock`));
      let got = null;
      for (;;) {
        let last = null;
        for (const f of slots) { const b = tryTake(f, info, liveness); if (!b) { got = f; break; } if (!b.retry) last = b; }
        if (got) break;
        if (last) say(last, `(limite globale de ${slots.length} suite(s) complète(s), tenue pour ${last.label || last.project})`);
        sleepSync(pollMs);
      }
      slotFiles.push(got);
    }
    return { reused: false, release };
  } catch (e) { release(undefined); throw e; }
}

export function withSuiteLock(opts, fn) {
  const l = acquireSuiteLock(opts);
  if (l.reused) return l;
  let result;
  try { result = fn(); } catch (e) { l.release(undefined); throw e; }
  l.release(result);
  return { reused: false, result };
}
