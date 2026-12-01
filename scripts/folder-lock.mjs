// ============================================================================
// scripts/folder-lock.mjs — one writing / building process per folder, by code
// ============================================================================
//
// User rule (2026-12-01): « quand plusieurs process travaillent sur le même
// dossier, il faut une séparation faite par git. ça ne doit pas se reproduire ».
// The companion app's APK 1.18.0 was published without most of its classes:
// the publication build (app-publish.mjs, a detached task), a musician's build
// and the pipeline's test command ran AT THE SAME TIME in the same checkout
// (post-mortem: I:\Dev\orchestrateur-android\.orchestrateur\runs\p-20261201T082639-aaf5b1).
//
// The rule, for every process the orchestrator launches in a project's folder:
//   - a launcher whose work is a COMMIT (publication of a release, check of a
//     tag) never works in the working copy: it builds in its own git worktree
//     (scripts/isolated-copy.mjs), removed afterwards;
//   - a launcher whose work is the LIVE content of the folder (a verification
//     of uncommitted work, a test command, a musician's detached task) holds
//     this folder's lock while it works; a second one WAITS for the folder to
//     be free (or, for a detached task started with --isolate, works in its own
//     worktree), never shares it.
//
// The folder is the git working tree's top level (a lane's worktree is its own
// folder), the lock a file in ONE directory for the whole machine
// (`folderLockDir()`, ORCH_FOLDER_LOCK_DIR for tests). A holder whose process
// is gone (pid dead, or reused by a later process: holderAlive) is taken over;
// nothing is ever killed. Descendants of a holder inherit ORCH_FOLDER_LOCK_HELD
// (the keys it holds) and never wait for their own ancestor.
//
// Lock order, everywhere: this folder lock BEFORE the suite lock
// (suite-lock.mjs) — a detached task holding its folder may run a test suite.
//
// Test: scripts/_test_folder_isolation.mjs.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import { holderAlive, processStartMs } from './process-identity.mjs';

export const HELD_ENV = 'ORCH_FOLDER_LOCK_HELD';
export const folderLockDir = () => process.env.ORCH_FOLDER_LOCK_DIR || path.join(os.tmpdir(), 'orchestrateur-folder-locks');

const safe = (s) => String(s || 'dossier').replace(/[^A-Za-z0-9_.-]/g, '_');
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The folder a process in `dir` works in: its git working tree's top level, else `dir` itself. */
export function folderOf(dir) {
  const abs = path.resolve(dir);
  const r = gitSync(['-C', abs, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  const top = r.status === 0 ? String(r.stdout || '').trim() : '';
  return top ? path.resolve(top) : abs;
}

/** Stable identity of a folder (case-insensitive path, as on Windows). */
export function folderKey(folder) {
  const abs = path.resolve(folder);
  return `${safe(path.basename(abs))}-${crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 10)}`;
}

/** Keys of the folders an ancestor process holds (pure). */
export const heldKeys = (env = process.env) => String(env?.[HELD_ENV] || '').split(';').map(s => s.trim()).filter(Boolean);

/** A copy of `env` that also says `key` is held (pure: never modifies `env`). */
export function envWithHeld(env, key) {
  return { ...env, [HELD_ENV]: [...new Set([...heldKeys(env), key])].join(';') };
}

export const lockFileOf = (lockDir, key) => path.join(lockDir, `folder-${key}.lock`);

function readHolder(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** The live holder of `folder`, or null (a dead holder's lock is left for the next taker to clear). */
export function folderHolder(folder, { lockDir = folderLockDir(), startOf = processStartMs } = {}) {
  const h = readHolder(lockFileOf(lockDir, folderKey(folder)));
  return h && holderAlive(h, { startOf }) ? h : null;
}

/** How a holder is named in a wait message (French: read by the musician, the chef, the user). */
export function holderText(h) {
  if (!h) return 'un processus inconnu';
  const since = String(h.since || '').slice(11, 19);
  return `${h.who || 'processus'}${h.kind ? ` (${h.kind})` : ''}, pid ${h.pid}${since ? `, depuis ${since}` : ''}`;
}

/**
 * Takes the lock of the folder of `dir` without waiting.
 * → {ok: true, folder, key, held, release()} — `held`: an ancestor already holds it (nothing taken)
 * | {ok: false, folder, key, holder} — another live process works there.
 */
export function tryTakeFolder({ dir, who = 'processus', kind = 'process', lockDir = folderLockDir(), env = process.env, startOf = processStartMs, folder = null, pid = process.pid }) {
  const f = folder ? path.resolve(folder) : folderOf(dir);
  const key = folderKey(f);
  if (heldKeys(env).includes(key)) return { ok: true, folder: f, key, held: true, release() {} };
  fs.mkdirSync(lockDir, { recursive: true });
  const file = lockFileOf(lockDir, key);
  const info = { pid, who: String(who).slice(0, 200), kind, folder: f, since: new Date().toISOString() };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(info), { flag: 'wx' });
      const release = () => {
        const cur = readHolder(file);
        // Only our own lock is removed (a taker may have cleared a lock it judged dead).
        if (cur && cur.pid === info.pid && cur.since === info.since) { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } }
      };
      return { ok: true, folder: f, key, held: false, release };
    } catch {
      const h = readHolder(file);
      if (h && !holderAlive(h, { startOf })) { try { fs.rmSync(file, { force: true }); } catch { /* raced */ } continue; }
      if (!h) { // being written, or garbage: only an old one is stale
        try { if (Date.now() - fs.statSync(file).mtimeMs > 10_000) { fs.rmSync(file, { force: true }); continue; } } catch { continue; }
        return { ok: false, folder: f, key, holder: { who: '?', pid: null } };
      }
      return { ok: false, folder: f, key, holder: h };
    }
  }
  return { ok: false, folder: f, key, holder: readHolder(file) || { who: '?', pid: null } };
}

/** The error a wait past its deadline throws (code FOLDER_BUSY). */
export function folderBusyError(folder, holder, waitedMs) {
  const e = new Error(`dossier ${folder} occupé par ${holderText(holder)} : attente abandonnée après ${Math.round(waitedMs / 60_000)} min`);
  e.code = 'FOLDER_BUSY';
  e.holder = holder;
  return e;
}

/**
 * Takes the lock of the folder of `dir`, WAITING (synchronous polling) while another live
 * process holds it. Every wait is said through onWait (repeated every repeatMs: the waiting
 * process's event loop is blocked, a silent log would look stalled).
 * → {folder, key, held, waitedMs, release()} ; throws FOLDER_BUSY past timeoutMs.
 */
export function takeFolderSync({ dir, who, kind, lockDir = folderLockDir(), env = process.env, startOf = processStartMs, folder = null, pollMs = 500, timeoutMs = Infinity, repeatMs = 30_000, onWait = null }) {
  const t0 = Date.now();
  let saidAt = -Infinity;
  for (;;) {
    const r = tryTakeFolder({ dir, who, kind, lockDir, env, startOf, folder });
    if (r.ok) return { ...r, waitedMs: Date.now() - t0 };
    const waited = Date.now() - t0;
    if (waited >= timeoutMs) throw folderBusyError(r.folder, r.holder, waited);
    if (Date.now() - saidAt >= repeatMs) {
      saidAt = Date.now();
      try { onWait?.(`dossier occupé, en attente : ${holderText(r.holder)}${waited >= 1000 ? ` — attente : ${Math.round(waited / 1000)} s` : ''}`, r.holder); } catch { /* never breaks the caller */ }
    }
    sleepSync(pollMs);
  }
}

/** Same as takeFolderSync, without blocking the event loop (long-lived supervisors). */
export async function takeFolder({ dir, who, kind, lockDir = folderLockDir(), env = process.env, startOf = processStartMs, folder = null, pollMs = 2_000, timeoutMs = Infinity, repeatMs = 60_000, onWait = null }) {
  const t0 = Date.now();
  let saidAt = -Infinity;
  for (;;) {
    const r = tryTakeFolder({ dir, who, kind, lockDir, env, startOf, folder });
    if (r.ok) return { ...r, waitedMs: Date.now() - t0 };
    const waited = Date.now() - t0;
    if (waited >= timeoutMs) throw folderBusyError(r.folder, r.holder, waited);
    if (Date.now() - saidAt >= repeatMs) {
      saidAt = Date.now();
      try { await onWait?.(`dossier occupé, en attente : ${holderText(r.holder)}`, r.holder); } catch { /* never breaks the caller */ }
    }
    await new Promise(res => setTimeout(res, pollMs));
  }
}

/** Runs fn({folderEnv}) while holding the folder of `dir` (waits for it first). `folderEnv` is for fn's children. */
export function withFolderSync(opts, fn) {
  const l = takeFolderSync(opts);
  const folderEnv = l.held ? {} : { [HELD_ENV]: envWithHeld(opts.env || process.env, l.key)[HELD_ENV] };
  try { return fn({ folderEnv, folder: l.folder, key: l.key, waitedMs: l.waitedMs }); } finally { l.release(); }
}
