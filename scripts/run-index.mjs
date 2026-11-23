// ============================================================================
// scripts/run-index.mjs — incremental index of logs/runs/*/run.json (0.195.0)
// ============================================================================
//
// Incident of 2026-11-22: the production server froze (event loop blocked up
// to 78 s) because two sweeps re-read up to 300 run.json files every 30 s on a
// saturated USB disk (V8 profile: 98 % in readFileSync ← unappliedChefAnswers).
// User decision: keep the same frequencies, make the sweeps read less.
//
// One index per runs directory and per process (the sweep worker is
// persistent, so the index survives between passes). Each entry keeps only
// what the sweeps need: mtime, size, project, status, lane, and the full
// state for PAUSED runs only. A pass:
//   - lists the directory once (one syscall);
//   - parses a run.json only when it is new or its mtime/size changed;
//   - stats every ACTIVE run (running, paused, unknown) at every pass;
//   - stats FINISHED runs (done, failed, abandoned…) in a rotating slice of
//     `finishedSlice` per pass, so a finished run that is written again (rare:
//     reopened, closed by hand) is still seen within a bounded delay, while a
//     pass over 1 000 finished runs costs at most `finishedSlice` stats.
// Consumers: chef-relay.unappliedChefAnswers, chef-alerts.pauseAlerts,
// auto-answer.collectLogWaits (latest run of a project).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

const RUN_DIR_RE = /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/;
const ACTIVE = new Set(['running', 'paused']);
export const FINISHED_SLICE = 50;

// runsDir → index (mutable cache confined to this module: one per process, never shared)
const indexes = new Map();

function compact(run, st, s) {
  const status = s && typeof s.status === 'string' ? s.status : null;
  return {
    run, mtimeMs: st.mtimeMs, size: st.size,
    project: s?.project || null, status, lane: Number(s?.lane?.k) || 0,
    state: status === 'paused' ? s : null,
  };
}

function readEntry(runsDir, run, prev) {
  const f = path.join(runsDir, run, 'run.json');
  let st; try { st = fs.statSync(f); } catch { return { entry: null, read: false, statted: true }; }
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return { entry: prev, read: false, statted: true };
  let s = null; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { s = null; }
  // An unreadable run.json (being rewritten) stays « unknown », hence active: retried next pass.
  return { entry: compact(run, st, s), read: true, statted: true };
}

/**
 * Brings the index of `runsDir` up to date and returns it.
 * → { entries: Map<run, entry>, stats: { listed, statted, read } } (stats of THIS pass).
 */
export function refreshRunIndex(runsDir, { finishedSlice = FINISHED_SLICE } = {}) {
  let idx = indexes.get(runsDir);
  if (!idx) { idx = { entries: new Map(), cursor: 0 }; indexes.set(runsDir, idx); }
  const stats = { listed: 0, statted: 0, read: 0 };
  let names;
  try { names = fs.readdirSync(runsDir).filter(n => RUN_DIR_RE.test(n)); } catch { names = []; }
  stats.listed = names.length;
  const present = new Set(names);
  for (const k of [...idx.entries.keys()]) if (!present.has(k)) idx.entries.delete(k);
  const finished = [];
  for (const run of names) {
    const prev = idx.entries.get(run);
    if (prev && prev.status && !ACTIVE.has(prev.status)) { finished.push(run); continue; }
    const r = readEntry(runsDir, run, prev);
    stats.statted++; if (r.read) stats.read++;
    if (r.entry) idx.entries.set(run, r.entry); else idx.entries.delete(run);
  }
  if (finished.length) {
    const n = Math.min(finishedSlice, finished.length);
    for (let i = 0; i < n; i++) {
      const run = finished[(idx.cursor + i) % finished.length];
      const r = readEntry(runsDir, run, idx.entries.get(run));
      stats.statted++; if (r.read) stats.read++;
      if (r.entry) idx.entries.set(run, r.entry); else idx.entries.delete(run);
    }
    idx.cursor = (idx.cursor + n) % finished.length;
  }
  return { entries: idx.entries, stats };
}

/** Paused runs of the index, most recent first: [{ run, mtimeMs, size, state }]. */
export function pausedRunEntries(runsDir, opts) {
  const { entries } = refreshRunIndex(runsDir, opts);
  return [...entries.values()].filter(e => e.state).sort((a, b) => (a.run < b.run ? 1 : -1));
}

/** Latest run (by id) of `project`, whatever its status: { run, entry } or null. */
export function latestRunEntry(runsDir, project, opts) {
  const { entries } = refreshRunIndex(runsDir, opts);
  let best = null;
  for (const e of entries.values()) if (e.project === project && (!best || e.run > best.run)) best = e;
  return best;
}

/** Test only: forget every index of this process. */
export function _resetRunIndexes() { indexes.clear(); }
