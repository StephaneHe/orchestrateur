// ============================================================================
// scripts/state-writer.mjs — frequent state files, written off the event loop
// ============================================================================
//
// User request (2026-11-24): « sortir de la boucle du serveur les écritures d'état fréquentes ».
// A state file is a "latest value wins" file (unlike the append-only logs of server-log.mjs):
//
//   - `set(file, value)` takes a JSON snapshot at once (a later mutation of `value` changes
//     nothing) and returns without touching the disk;
//   - `get(file)` returns a copy of the latest submitted value, written or not;
//   - `setText(file, text)` is the same for a file that is not JSON; `pendingText(file)` is the
//     latest text while it is not published yet, undefined once the disk holds it (so a reader
//     of a file that another process also writes goes back to the disk);
//   - publication = temporary file in the same directory, then rename, through fs.promises; a
//     rename refused by a Windows reader (EPERM / EBUSY / EACCES) is retried on a timer;
//   - `close()` resolves once every submitted value is published, through that same queue;
//   - a file another process also writes is submitted with `{ lock, reconcile }`: its publication
//     holds that lock file (the other writer takes the same one) and writes
//     `reconcile(diskText, text)`, so what was added on disk meanwhile is not lost;
//   - per file: one write in flight at most, and write starts at least `minIntervalMs` apart.
//     The due time is set by the previous start, so a continuous flow cannot push it back;
//   - a disk failure never throws: the old file stays, the value stays to be saved and is tried
//     again at the same pace until the disk is back (`close()` waits as long: bound it);
//   - `stats()` counts publications, failures, refused renames and late publications.
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RENAME_RETRY_CODES } from './atomic-file.mjs';

const LOCK_STALE_MS = 30_000; // same takeover age as withExclusiveLock (atomic-file.mjs)

/**
 * @param {object} [o]
 * @param {object} [o.fsImpl]              fs.promises-like (mkdir, writeFile, rename, rm; readFile and stat too for a locked file)
 * @param {number} [o.minIntervalMs=1000]  minimum time between two write starts of one file
 * @param {number} [o.renameRetryMs=10000] how long a refused rename is retried
 * @param {number} [o.lateAfterMs]         a publication this long after the value started waiting
 *                                         is counted late (default: two intervals)
 */
export function createStateWriter({
  fsImpl = fs, minIntervalMs = 1000, renameRetryMs = 10_000, lateAfterMs = 2 * minIntervalMs,
} = {}) {
  const files = new Map(); // mutable by nature: pending I/O state, private to this writer
  let seq = 0; // mutable by nature: counter that keeps temporary file names unique
  const counts = { writes: 0, failures: 0, renameRetries: 0, late: 0 }; // mutable by nature: statistics
  let lastError = null; // mutable by nature: statistics
  let closers = []; // mutable by nature: resolvers of the close() calls still waiting

  const unsaved = () => [...files.values()].filter((e) => e.dirty || e.writing);
  const idle = () => unsaved().length === 0;

  function releaseClosersWhenIdle() {
    if (!closers.length || !idle()) return;
    closers.forEach((resolve) => resolve());
    closers = [];
  }

  // The write stays "in flight" while retrying, so a newer value cannot be published before it.
  async function renameWithRetry(from, to) {
    const end = performance.now() + renameRetryMs;
    for (let attempt = 0; ; attempt++) {
      try { return await fsImpl.rename(from, to); }
      catch (err) {
        if (!RENAME_RETRY_CODES.has(err.code)) throw err;
        counts.renameRetries++;
        if (performance.now() >= end) throw err;
        await delay(Math.min(5 * (attempt + 1), 50));
      }
    }
  }

  // Asynchronous counterpart of withExclusiveLock: waits on a timer, never holds the loop.
  async function withFileLock(lock, fn) {
    const end = performance.now() + renameRetryMs;
    for (;;) {
      try { await fsImpl.writeFile(lock, String(process.pid), { flag: 'wx' }); break; }
      catch (err) {
        if (err.code !== 'EEXIST' && !RENAME_RETRY_CODES.has(err.code)) throw err;
        const age = await fsImpl.stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
        if (age > LOCK_STALE_MS) await fsImpl.rm(lock, { force: true });
        else if (performance.now() >= end) throw err;
        await delay(20);
      }
    }
    try { return await fn(); }
    finally { await fsImpl.rm(lock, { force: true }).catch(() => { /* taken over once stale */ }); }
  }

  const diskText = (file) => fsImpl.readFile(file, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });

  // Temporary file then rename; a guarded file is first reconciled with the disk, under its lock.
  async function publish(file, tmp, text, guard) {
    const put = async (content) => {
      await fsImpl.writeFile(tmp, content);
      await renameWithRetry(tmp, file);
    };
    if (!guard) return put(text);
    return withFileLock(guard.lock, async () => put(guard.reconcile(await diskText(file), text)));
  }

  const entryFor = (file) => {
    const key = path.resolve(file);
    if (!files.has(key)) {
      files.set(key, {
        file: key, text: undefined, guard: null, dirty: false, writing: false, timer: null, lastStart: -Infinity,
        waitingSince: null, // oldest value not yet picked up by a write
        writingSince: null, // same, for the value the write in flight carries
      });
    }
    return files.get(key);
  };

  function schedule(e) {
    if (e.timer || e.writing || !e.dirty) return;
    const wait = Math.max(0, e.lastStart + minIntervalMs - performance.now());
    e.timer = setTimeout(() => {
      e.timer = null;
      // A timer may fire slightly early: never start before the due time.
      if (performance.now() < e.lastStart + minIntervalMs) schedule(e);
      else write(e);
    }, Math.ceil(wait));
  }

  async function write(e) {
    const { text, guard } = e;
    const tmp = `${e.file}.${process.pid}.${++seq}.tmp`;
    e.writing = true;
    e.dirty = false;
    e.writingSince = e.waitingSince;
    e.waitingSince = null;
    e.lastStart = performance.now();
    try {
      await fsImpl.mkdir(path.dirname(e.file), { recursive: true });
      await publish(e.file, tmp, text, guard);
      counts.writes++;
      if (performance.now() - e.writingSince > lateAfterMs) counts.late++;
    } catch (err) {
      counts.failures++;
      lastError = String(err?.message || err);
      e.dirty = true; // `e.text` is still the latest value: it remains to be saved
      e.waitingSince = e.writingSince;
      await fsImpl.rm(tmp, { force: true }).catch(() => { /* best effort, the disk may be gone */ });
    } finally {
      e.writingSince = null;
      e.writing = false;
      schedule(e);
      releaseClosersWhenIdle();
    }
  }

  const setText = (file, text, guard = null) => {
    const e = entryFor(file);
    e.text = text;
    e.guard = guard;
    e.dirty = true;
    e.waitingSince ??= performance.now();
    schedule(e);
  };

  return Object.freeze({
    set(file, value, guard) { setText(file, JSON.stringify(value), guard); },
    setText,
    pendingText(file) {
      const e = files.get(path.resolve(file));
      return e && (e.dirty || e.writing) ? e.text : undefined;
    },
    get(file) {
      const text = files.get(path.resolve(file))?.text;
      return text === undefined ? undefined : JSON.parse(text);
    },
    stats() {
      const starts = unsaved().map((e) => e.writingSince ?? e.waitingSince);
      return Object.freeze({
        ...counts,
        lastError,
        pending: starts.length,
        oldestPendingMs: starts.length ? performance.now() - Math.min(...starts) : 0,
      });
    },
    close() {
      return idle() ? Promise.resolve() : new Promise((resolve) => closers.push(resolve));
    },
  });
}
