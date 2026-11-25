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
//   - publication = temporary file in the same directory, then rename, through fs.promises; a
//     rename refused by a Windows reader (EPERM / EBUSY / EACCES) is retried on a timer;
//   - `close()` resolves once every submitted value is published, through that same queue;
//   - per file: one write in flight at most, and write starts at least `minIntervalMs` apart.
//     The due time is set by the previous start, so a continuous flow cannot push it back.
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RENAME_RETRY_CODES } from './atomic-file.mjs';

/**
 * @param {object} [o]
 * @param {object} [o.fsImpl]              fs.promises-like (mkdir, writeFile, rename)
 * @param {number} [o.minIntervalMs=1000]  minimum time between two write starts of one file
 * @param {number} [o.renameRetryMs=10000] how long a refused rename is retried
 */
export function createStateWriter({ fsImpl = fs, minIntervalMs = 1000, renameRetryMs = 10_000 } = {}) {
  const files = new Map(); // mutable by nature: pending I/O state, private to this writer
  let seq = 0;
  let closers = []; // mutable by nature: resolvers of the close() calls still waiting

  const idle = () => [...files.values()].every((e) => !e.dirty && !e.writing);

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
        if (!RENAME_RETRY_CODES.has(err.code) || performance.now() >= end) throw err;
        await delay(Math.min(5 * (attempt + 1), 50));
      }
    }
  }

  const entryFor = (file) => {
    const key = path.resolve(file);
    if (!files.has(key)) {
      files.set(key, { file: key, text: undefined, dirty: false, writing: false, timer: null, lastStart: -Infinity });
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
    const text = e.text;
    const tmp = `${e.file}.${process.pid}.${++seq}.tmp`;
    e.writing = true;
    e.dirty = false;
    e.lastStart = performance.now();
    try {
      await fsImpl.mkdir(path.dirname(e.file), { recursive: true });
      await fsImpl.writeFile(tmp, text);
      await renameWithRetry(tmp, e.file);
    } finally {
      e.writing = false;
      schedule(e);
      releaseClosersWhenIdle();
    }
  }

  return Object.freeze({
    set(file, value) {
      const e = entryFor(file);
      e.text = JSON.stringify(value);
      e.dirty = true;
      schedule(e);
    },
    get(file) {
      const text = files.get(path.resolve(file))?.text;
      return text === undefined ? undefined : JSON.parse(text);
    },
    close() {
      return idle() ? Promise.resolve() : new Promise((resolve) => closers.push(resolve));
    },
  });
}
