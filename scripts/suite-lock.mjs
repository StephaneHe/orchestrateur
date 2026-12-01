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
import './no-window.cjs'; // no console window for child processes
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
import { takeFolderSync, envWithHeld, HELD_ENV as FOLDER_HELD_ENV } from './folder-lock.mjs';

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const safe = (s) => String(s || 'projet').replace(/[^A-Za-z0-9_.-]/g, '_');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Process identity (pid + OS start time): scripts/process-identity.mjs (0.195.0), re-exported
// here for the existing callers.
import { processStartMs, holderAlive } from './process-identity.mjs';
export { processStartMs, holderAlive };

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
  const prevFolder = process.env[FOLDER_HELD_ENV];
  // 2026-12-01: the folder of `cwd` is held too (folder-lock.mjs): never a test command while
  // another process (a detached task, a build) works in the same folder.
  const r = withSuiteLock({ dir: suiteLockDir(), project, label: path.basename(sharedRoot(cwd)), who, tree, key, full, maxFull, onWait, folder: cwd }, ({ folderKey: fk } = {}) => {
    process.env.ORCH_SUITE_LOCK_HELD = project;
    const heldEnv = { ORCH_SUITE_LOCK_HELD: project, ...(fk ? { [FOLDER_HELD_ENV]: envWithHeld(process.env, fk)[FOLDER_HELD_ENV] } : {}) };
    if (heldEnv[FOLDER_HELD_ENV]) process.env[FOLDER_HELD_ENV] = heldEnv[FOLDER_HELD_ENV];
    try { return fn({ heldKey: project, heldEnv }); } finally {
      if (prev === undefined) delete process.env.ORCH_SUITE_LOCK_HELD; else process.env.ORCH_SUITE_LOCK_HELD = prev;
      if (prevFolder === undefined) delete process.env[FOLDER_HELD_ENV]; else process.env[FOLDER_HELD_ENV] = prevFolder;
    }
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
export function acquireSuiteLock({ dir, project, label = project, who = 'inconnu', tree = '', key = '', full = false, maxFull = 1, pollMs = 500, repeatMs = 30_000, onWait = null, startOf = processStartMs, folder = null }) {
  fs.mkdirSync(dir, { recursive: true });
  // An ancestor holding this project's suite lock owns its folders too: nothing to take.
  if ((process.env.ORCH_SUITE_LOCK_HELD || '') === String(project)) return { reused: false, held: true, release() {} };
  // 2026-12-01 (folder-lock.mjs): the folder BEFORE the suite lock, the same order everywhere
  // (a detached task holding its folder may run a suite: the reverse order would deadlock).
  const folderLock = folder ? takeFolderSync({ dir: folder, who, kind: 'tests', pollMs, repeatMs, startOf,
    onWait: (text, holder) => { try { onWait?.(`suite en attente du verrou : ${text}`, holder); } catch { /* never breaks the run */ } } }) : null;
  try {
    const l = acquireProjectSuiteLock({ dir, project, label, who, tree, key, full, maxFull, pollMs, repeatMs, onWait, startOf });
    const folderKey = folderLock && !folderLock.held ? folderLock.key : null;
    if (l.reused) { folderLock?.release(); return { ...l, folderKey }; }
    return { ...l, folderKey, release: (result) => { try { l.release(result); } finally { folderLock?.release(); } } };
  } catch (e) { folderLock?.release(); throw e; }
}

function acquireProjectSuiteLock({ dir, project, label, who, tree, key, full, maxFull, pollMs, repeatMs, onWait, startOf }) {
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
  try { result = fn({ folderKey: l.folderKey || null }); } catch (e) { l.release(undefined); throw e; }
  l.release(result);
  return { reused: false, result };
}
