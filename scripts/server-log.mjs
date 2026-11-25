// ============================================================================
// scripts/server-log.mjs — the server's diagnostic logs, written off the event loop (0.208.0)
// ============================================================================
//
// User request (2026-11-24): « aucune écriture de journal du serveur ne doit plus bloquer la
// boucle d'événements ». Before, debugLog / crashLog of server.js did an appendFileSync per
// line (open + write + close on the loop) and crashLog a synchronous stat / rename for rotation.
//
// Here:
//   - each line is stamped `[ISO] text` at call time and buffered in memory, in call order;
//   - a batch is written every `flushMs` through fs.promises, by a handle opened ONCE per file
//     (closed after `idleCloseMs` without lines, so other tools can rename the file);
//   - rotation by size, asynchronously, before a batch: server-debug.log 20 MiB, server-crash.log
//     5 MiB, 3 generations each (`.1` → `.3`). Only these two names ever rotate: nothing here can
//     touch a musician's logs/<project>.jsonl (append-only, never truncated) nor a manual archive
//     of the debug log (dated copy kept by hand in logs/). A rename refused by Windows (file held open)
//     postpones the rotation to the next check; no line is lost;
//   - storage faults (full disk, locked file): the lines that cannot be written are dropped and
//     counted (`stats().lost`), never thrown, never an unhandled rejection; writing resumes by
//     itself after `retryMs`;
//   - end of life: `flushSync()` writes synchronously what is buffered AND the batch in flight
//     (skipped when the file size shows it already landed). `installProcessHooks()` calls it on
//     exit, uncaught exception, unhandled rejection and stop signals, after logging the
//     lifecycle line, so the last useful line survives a crash.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

const MiB = 1024 * 1024;

/** The only files this module writes and rotates. */
export const SERVER_LOG_FILES = Object.freeze({
  debug: Object.freeze({ name: 'server-debug.log', maxBytes: 20 * MiB, keep: 3 }),
  crash: Object.freeze({ name: 'server-crash.log', maxBytes: 5 * MiB, keep: 3 }),
});

const MAX_BUFFERED_LINES = 20_000; // beyond that, a stuck disk would eat the memory: drop and count

const isRotationName = (name) => Object.values(SERVER_LOG_FILES).some((f) => f.name === name);

/**
 * @param {object} o
 * @param {string} o.dir                logs directory
 * @param {object} [o.fsImpl]           fs-like (with .promises) or fs.promises-like (open, mkdir, rename, rm, stat)
 * @param {object} [o.fsSync]           synchronous fs used ONLY by flushSync (end of life)
 * @param {() => Date} [o.clock]
 * @param {number} [o.flushMs=200]      batch period
 * @param {number} [o.retryMs=5000]     after a storage fault, lines are dropped for that long
 * @param {number} [o.idleCloseMs=5000] close a handle after that long without a line
 * @param {number} [o.rotateCheckMs=30000] size check period (0 = before every batch)
 * @param {object} [o.limits]           { debug: {maxBytes, keep}, crash: {...} } overrides (tests)
 * @param {{write(s:string):any}} [o.stderr] crash lines are mirrored there (server.out)
 * @param {number} [o.writeDelayMs]     tests only: delay before each batch write (ORCH_SERVER_LOG_WORKER_DELAY_MS)
 */
export function createServerLog({
  dir,
  fsImpl = fs,
  fsSync = fs,
  clock = () => new Date(),
  flushMs = 200,
  retryMs = 5000,
  idleCloseMs = 5000,
  rotateCheckMs = 30_000,
  limits = {},
  stderr = null,
  writeDelayMs = Number(process.env.ORCH_SERVER_LOG_WORKER_DELAY_MS) || 0,
} = {}) {
  const fsp = fsImpl.promises || fsImpl;
  const stats = { written: 0, lost: 0, rotated: 0, rotationPostponed: 0 };
  let closed = false;

  const fileState = (kind, file, maxBytes, keep) => ({
      kind,
      file,
      maxBytes,
      keep,
      queue: [],            // stamped lines not yet handed to a write
      inFlight: null,       // { text, bytes, sizeBefore, cancelled }
      handle: null,         // open promise handle
      size: null,           // known size of the file behind `handle` (null = unknown)
      downUntil: 0,         // storage fault: drop lines until then
      lastCheck: 0,         // last rotation check
      lastLineAt: 0,
      timer: null,
      idleTimer: null,
      pumping: null,        // promise of the running pump
      stale: false,         // flushSync wrote behind the handle's back
  });
  const files = {};
  for (const [kind, def] of Object.entries(SERVER_LOG_FILES)) {
    files[kind] = fileState(kind, path.join(dir, def.name), limits[kind]?.maxBytes ?? def.maxBytes, limits[kind]?.keep ?? def.keep);
  }

  // Other append-only diagnostics written per request (traces, tool audit, router):
  // same buffered writer, never rotated, never stamped (the caller writes JSON lines).
  const extras = new Map();
  const extraFor = (file) => {
    const abs = path.resolve(file);
    if (!extras.has(abs)) extras.set(abs, fileState('extra', abs, Infinity, 0));
    return extras.get(abs);
  };
  const allFiles = () => [...Object.values(files), ...extras.values()];

  const dirsReady = new Map();
  const ensureDir = (d = dir) => {
    if (!dirsReady.has(d)) dirsReady.set(d, Promise.resolve().then(() => fsp.mkdir?.(d, { recursive: true })).catch(() => {}));
    return dirsReady.get(d);
  };

  function lose(f, n) { stats.lost += n; }

  function append(kind, line) {
    if (closed) { lose(files[kind], 1); return; }
    const stamped = `[${clock().toISOString()}] ${line}\n`;
    if (kind === 'crash' && stderr) { try { stderr.write(stamped); } catch { /* never */ } }
    enqueue(files[kind], stamped);
  }

  function appendRaw(file, text) {
    const f = extraFor(file);
    if (closed) { lose(f, 1); return; }
    enqueue(f, text.endsWith('\n') ? text : `${text}\n`);
  }

  function enqueue(f, stamped) {
    if (Date.now() < f.downUntil) { lose(f, 1); return; }
    if (f.queue.length >= MAX_BUFFERED_LINES) { lose(f, 1); return; }
    f.queue.push(stamped);
    f.lastLineAt = Date.now();
    schedule(f);
  }

  function schedule(f) {
    if (f.timer || f.pumping) return;
    f.timer = setTimeout(() => { f.timer = null; startPump(f); }, flushMs);
    f.timer.unref?.();
  }

  function startPump(f) {
    if (f.pumping) return f.pumping;
    f.pumping = pump(f).catch(() => {}).finally(() => {
      f.pumping = null;
      if (f.queue.length && !closed) schedule(f);
      else armIdleClose(f);
    });
    return f.pumping;
  }

  function armIdleClose(f) {
    if (f.idleTimer) clearTimeout(f.idleTimer);
    if (!f.handle) return;
    f.idleTimer = setTimeout(() => {
      f.idleTimer = null;
      if (!f.pumping && !f.queue.length && f.handle) closeHandle(f);
    }, idleCloseMs);
    f.idleTimer.unref?.();
  }

  async function closeHandle(f) {
    const h = f.handle;
    f.handle = null; f.size = null;
    if (h) { try { await h.close(); } catch { /* ignore */ } }
  }

  async function open(f) {
    if (f.handle && f.stale) await closeHandle(f);
    f.stale = false;
    if (f.handle) return f.handle;
    await ensureDir(path.dirname(f.file));
    const h = await fsp.open(f.file, 'a');
    f.handle = h;
    f.size = null;
    try { if (typeof h.stat === 'function') f.size = (await h.stat()).size; } catch { f.size = null; }
    return h;
  }

  // Rotation, asynchronous; refused rename = postponed (the line stays in the current file).
  async function maybeRotate(f) {
    if (!isRotationName(path.basename(f.file))) return; // defensive: never another file
    const now = Date.now();
    if (rotateCheckMs > 0 && now - f.lastCheck < rotateCheckMs) return;
    f.lastCheck = now;
    let size = f.size;
    if (size == null) {
      try { size = (await fsp.stat(f.file)).size; } catch { return; }
    }
    if (size < f.maxBytes) return;
    await closeHandle(f);
    try {
      await fsp.rename(f.file, `${f.file}.rot`);
    } catch {
      stats.rotationPostponed++;
      f.lastCheck = 0; // retry at the next batch
      return;
    }
    try { await fsp.rm?.(`${f.file}.${f.keep}`, { force: true }); } catch { /* missing */ }
    for (let i = f.keep - 1; i >= 1; i--) {
      try { await fsp.rename(`${f.file}.${i}`, `${f.file}.${i + 1}`); } catch { /* missing */ }
    }
    try { await fsp.rename(`${f.file}.rot`, `${f.file}.1`); stats.rotated++; } catch { /* left as .rot */ }
  }

  async function pump(f) {
    while (f.queue.length && !closed) {
      const lines = f.queue.splice(0, f.queue.length);
      const text = lines.join('');
      const bytes = Buffer.byteLength(text);
      const batch = { text, bytes, n: lines.length, sizeBefore: null, cancelled: false };
      f.inFlight = batch;
      try {
        await maybeRotate(f);
        if (batch.cancelled) continue;
        const h = await open(f);
        batch.sizeBefore = f.size;
        if (writeDelayMs) await new Promise((r) => setTimeout(r, writeDelayMs));
        if (batch.cancelled) continue;
        await h.write(text);
        if (f.size != null) f.size += bytes;
        stats.written += batch.n;
      } catch {
        if (!batch.cancelled) lose(f, batch.n);
        f.downUntil = Date.now() + retryMs;
        await closeHandle(f);
        const dropped = f.queue.splice(0, f.queue.length).length; // nothing is buffered while down
        lose(f, dropped);
      } finally {
        if (f.inFlight === batch) f.inFlight = null;
      }
    }
  }

  /** Writes every buffered line now, then releases the files. Never rejects. */
  async function flush() {
    for (const f of allFiles()) {
      if (f.timer) { clearTimeout(f.timer); f.timer = null; }
      while (f.queue.length || f.pumping) {
        await startPump(f);
      }
      if (f.idleTimer) { clearTimeout(f.idleTimer); f.idleTimer = null; }
      await closeHandle(f);
    }
  }

  async function close() {
    await flush();
    closed = true;
    for (const f of allFiles()) {
      if (f.idleTimer) { clearTimeout(f.idleTimer); f.idleTimer = null; }
      await closeHandle(f);
    }
  }

  /**
   * End of life: writes synchronously the batch in flight (unless the file size shows it
   * already landed) and everything buffered, in order. Never throws.
   */
  function flushSync() {
    for (const f of allFiles()) {
      if (f.timer) { clearTimeout(f.timer); f.timer = null; }
      let text = '';
      let n = 0;
      const b = f.inFlight;
      if (b && !b.cancelled) {
        let landed = false;
        if (b.sizeBefore != null) {
          try { landed = fsSync.statSync(f.file).size >= b.sizeBefore + b.bytes; } catch { landed = false; }
        }
        b.cancelled = true;
        if (!landed) { text += b.text; n += b.n; }
      }
      const rest = f.queue.splice(0, f.queue.length);
      text += rest.join(''); n += rest.length;
      if (!text) continue;
      f.stale = true; // the async handle's size is no longer known
      try {
        try { fsSync.mkdirSync(path.dirname(f.file), { recursive: true }); } catch { /* exists */ }
        fsSync.appendFileSync(f.file, text);
        stats.written += n;
      } catch { lose(f, n); }
    }
  }

  return {
    debug: (line) => append('debug', line),
    crash: (line) => append('crash', line),
    /** Lifecycle line: crash log (read by the watchdog) and debug log. */
    both: (line) => { append('crash', line); append('debug', line); },
    flush,
    flushSync,
    close,
    stats: () => ({ ...stats }),
    append: appendRaw,
    files: () => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.file])),
  };
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'];

/**
 * Logs the end of life and flushes synchronously. `opts` lets the server add its own
 * behaviour after the line is safe on disk (exit code, lock release, listen failure).
 */
export function installProcessHooks(log, {
  proc = process,
  onUncaught = null,     // (err, origin) after the line is written
  onSignal = null,       // (sig) after the line is written
  onExit = null,         // (code) after the line is written
} = {}) {
  const safe = (fn) => { try { fn(); } catch { /* a hook never throws */ } };
  proc.on('uncaughtException', (err, origin) => {
    safe(() => log.both(`UNCAUGHT EXCEPTION (origin=${origin}): ${err && err.stack || err}`));
    safe(() => log.flushSync());
    if (onUncaught) safe(() => onUncaught(err, origin));
  });
  proc.on('unhandledRejection', (reason) => {
    const r = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
    safe(() => log.both(`UNHANDLED REJECTION: ${r}`));
    safe(() => log.flushSync());
  });
  proc.on('warning', (warn) => safe(() => log.crash(`WARNING ${warn.name}: ${warn.message}\n${warn.stack || ''}`)));
  for (const sig of STOP_SIGNALS) {
    try {
      proc.on(sig, () => {
        safe(() => log.both(`signal received: ${sig} — exiting cleanly`));
        safe(() => log.flushSync());
        if (onSignal) safe(() => onSignal(sig));
      });
    } catch { /* signal not supported on this platform */ }
  }
  proc.on('beforeExit', (code) => safe(() => log.crash(`beforeExit code=${code} — event loop empty`)));
  proc.on('exit', (code) => {
    safe(() => log.both(`exit code=${code}`));
    safe(() => log.flushSync());
    if (onExit) safe(() => onExit(code));
  });
}
