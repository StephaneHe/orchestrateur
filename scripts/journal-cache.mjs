// ============================================================================
// scripts/journal-cache.mjs — a musician's activity journal, kept incrementally (0.195.0)
// ============================================================================
//
// User report (2026-11-22): « ouvrir une fiche de musicien est très long. Comme
// le journal d'activite par exemple a mis je crois 1 minute » (a 1 GB log on a
// USB disk, read while the server's sweeps held its event loop).
//
// The journal (TurnCore.createJournal: the musician's turns, newest first) is
// built from the END of the log only — a window that widens 4, 8, … 64 MiB until
// it holds the turns asked for — then kept per musician; each later read only
// parses what was appended since. Everything is asynchronous and parsing yields
// to the event loop every few thousand lines, so building a 64 MiB window never
// holds the server. Each widening reads only the bytes BEFORE what is already in
// memory: the disk never reads the same bytes twice. `warm()` keeps every
// musician's journal up to date in the background, so opening a sheet reads at
// most what was appended since the last pass.
//
// One read at a time per musician (two incremental reads at once would feed the
// same lines twice).
// ============================================================================

import fsp from 'node:fs/promises';
import path from 'node:path';

export const JOURNAL_KEEP = 200;
export const JOURNAL_WINDOW_MAX = 64 * 1024 * 1024;
const FIRST_WINDOW = 4 * 1024 * 1024;

const yieldLoop = () => new Promise(r => setImmediate(r));

async function readRange(file, start, end, count) {
  const fh = await fsp.open(file, 'r');
  try {
    const len = Math.max(0, end - start);
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const { bytesRead } = await fh.read(buf, off, Math.min(len - off, 4 * 1024 * 1024), start + off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    count(off);
    return buf.subarray(0, off);
  } finally { await fh.close(); }
}

/** The journal's events in `buf` (whole lines), parsed in slices that let the event loop run. */
export async function parseJournalLines(buf) {
  const lines = buf.toString('utf8').replace(/\u0000+/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (i % 2000 === 1999) await yieldLoop();
    if (!ln || ln.startsWith('{"type":"stream_event"')) continue;   // deltas: nothing for the journal
    try { out.push(JSON.parse(ln)); } catch { /* cut or invalid line */ }
  }
  return out;
}

/**
 * createJournalCache({ logsDir, createJournal }) →
 *   get(name, want)  → { turns, truncated, sizeBytes }
 *   warm(names)      → refreshes each journal in turn (the most recently active first)
 *   stats            → { bytesRead } (tests)
 */
export function createJournalCache({ logsDir, createJournal, keep = JOURNAL_KEEP, windowMax = JOURNAL_WINDOW_MAX }) {
  const cache = new Map();   // name → { size, partial, journal, windowStart } (mutable cache, confined here)
  const locks = new Map();
  const stats = { bytesRead: 0 };
  const count = (n) => { stats.bytesRead += n; };

  async function build(file, size, want) {
    let win = FIRST_WINDOW;
    let start = size;
    let head = Buffer.alloc(0);      // bytes [start, first newline): a line cut by the window
    let partial = '';                // bytes after the last newline (line being written)
    let events = [];                 // parsed events of the window, oldest first
    for (;;) {
      const nextStart = Math.max(0, size - win);
      let chunk = Buffer.concat([await readRange(file, nextStart, start, count), head]);
      if (start === size) {          // first read: keep the unfinished last line aside
        const lastNl = chunk.lastIndexOf(10);
        partial = (lastNl >= 0 ? chunk.subarray(lastNl + 1) : chunk).toString('utf8').replace(/\u0000+/g, '');
        chunk = lastNl >= 0 ? chunk.subarray(0, lastNl + 1) : Buffer.alloc(0);
      }
      start = nextStart;
      const firstNl = start > 0 ? chunk.indexOf(10) : -1;
      head = start > 0 ? (firstNl >= 0 ? chunk.subarray(0, firstNl + 1) : chunk) : Buffer.alloc(0);
      const body = start > 0 ? (firstNl >= 0 ? chunk.subarray(firstNl + 1) : Buffer.alloc(0)) : chunk;
      events = (await parseJournalLines(body)).concat(events);
      const journal = createJournal({ max: keep });
      for (let i = 0; i < events.length; i++) { journal.push(events[i]); if (i % 5000 === 4999) await yieldLoop(); }
      const c = { size, partial, journal, windowStart: start };
      if (start === 0 || journal.size >= want + 1 || win >= windowMax) return c;
      win *= 2;
    }
  }

  async function read(name, want) {
    const file = path.join(logsDir, `${name}.jsonl`);
    let st; try { st = await fsp.stat(file); } catch { return { turns: [], truncated: false, sizeBytes: 0 }; }
    let c = cache.get(name);
    if (c && st.size < c.size) c = null;                          // log truncated / replaced: start again
    if (c && st.size - c.size > windowMax) c = null;              // too much appended since: the tail is enough
    if (c && c.windowStart > 0 && c.journal.size < want && c.windowStart < windowMax && st.size > c.size) c = null;
    if (!c) {
      c = await build(file, st.size, want);
      cache.set(name, c);
    } else if (st.size > c.size) {
      const from = c.size;
      c.size = st.size;
      const buf = await readRange(file, from, st.size, count);
      const text = c.partial + buf.toString('utf8').replace(/\u0000+/g, '');
      const nl = text.lastIndexOf('\n');
      c.partial = nl >= 0 ? text.slice(nl + 1) : text;
      const evs = await parseJournalLines(Buffer.from(nl >= 0 ? text.slice(0, nl + 1) : ''));
      for (let i = 0; i < evs.length; i++) { c.journal.push(evs[i]); if (i % 5000 === 4999) await yieldLoop(); }
    }
    // The oldest turn of a window that does not start at the log's beginning may
    // lack its request: said rather than shown as whole.
    return { turns: c.journal.list().slice(0, want), truncated: c.windowStart > 0, sizeBytes: st.size };
  }

  function get(name, want = 50) {
    const run = (locks.get(name) || Promise.resolve()).catch(() => {}).then(() => read(name, want));
    locks.set(name, run);
    return run;
  }

  let warming = false;
  async function warm(names, { onError = () => {} } = {}) {
    if (warming) return { skipped: true };
    warming = true;
    try {
      const dated = [];
      for (const name of names) { try { dated.push({ name, mtime: (await fsp.stat(path.join(logsDir, `${name}.jsonl`))).mtimeMs }); } catch { /* no log yet */ } }
      dated.sort((a, b) => b.mtime - a.mtime);
      for (const { name } of dated) { try { await get(name, 50); } catch (e) { onError(name, e); } }
      return { warmed: dated.length };
    } finally { warming = false; }
  }

  return { get, warm, stats };
}
