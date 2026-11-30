// ============================================================================
// scripts/sweep-worker.mjs — the server's file sweeps, off its event loop (0.195.0)
// ============================================================================
//
// User request (2026-11-22): « N'espace les vérifications, mais rend le système
// plus intelligent pour qu'il ne soit plus pollué » — the requests sweep blocked
// the server's event loop 50 to 228 s, the unapplied-answers sweep 92 s, the
// chef alerts 30 s, and a musician's activity journal took a minute to open.
//
// Every sweep that reads logs, run.json files or the registry runs here, in a
// worker thread: its synchronous file reads (USB disk, logs of 1 GB) never hold
// the server's event loop. Same frequency as before; a pass that is still
// running when the next one is due makes the next one skip (never two at once).
// The worker is persistent, so each module's incremental caches (positions
// already read per file, parsed run.json, registry files) survive between
// passes: a pass only reads what was appended since the previous one.
//
// Jobs (`runJob`, also callable inline by the tests):
//   reconcile  { root, logsDir, timeMs }           → requests.reconcile() + daily recap
//   unapplied  { logsDir, conductor, graceMs }     → chef-relay.unappliedChefAnswers()
//   alerts     { root, logsDir, conductor, chefNames, projects, since, stallMin }
//                                                  → the chef alerts read from files
//   orphans    { logsDir, root?, staleDays? }      → runs « running » without process paused (0.212.0);
//                                                    with root, stale orphaned pauses closed (0.239.0)
//   bg         { root }                            → safety net of the register of background
//                                                    processes + the notices to deliver (0.217.0)
// Server side: `createSweepRunner(job)` → { run(args) → Promise, close() }.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

/** One pass of `job`, synchronous file work included. Pure of server state: everything comes in `args`. */
export async function runJob(job, args) {
  if (job === 'reconcile') {
    const RQ = await import('./requests.mjs');
    const r = RQ.reconcile({ root: args.root, logsDir: args.logsDir, timeMs: args.timeMs });
    const recap = RQ.dailyRecap(args.logsDir);
    return { launched: r.launched, stale: r.stale, autoClosed: r.autoClosed, archived: r.archived.length, deferred: r.deferred, changed: r.changed.length, recap };
  }
  if (job === 'unapplied') {
    const { unappliedChefAnswers } = await import('./chef-relay.mjs');
    return unappliedChefAnswers({ logsDir: args.logsDir, conductor: args.conductor, graceMs: args.graceMs });
  }
  if (job === 'alerts') return collectAlerts(args);
  if (job === 'orphans') return reclaimOrphans(args);
  if (job === 'bg') {
    const BG = await import('./bg-processes.mjs');
    const closed = BG.sweepProcesses(args.root, { now: args.now || Date.now(), recover: await BG.loadRecover(args.root) });
    const { projectsWithNotices } = await import('./pending-notices.mjs');
    return { closed, pending: BG.pendingNotices(args.root), noticeProjects: projectsWithNotices(path.join(args.root, 'logs')) };
  }
  if (job === 'sleep') { const until = Date.now() + (args.ms || 0); while (Date.now() < until) { /* test only: a blocking pass */ } return { slept: args.ms }; }
  throw new Error(`travail de balayage inconnu : ${job}`);
}

/**
 * 0.212.0 — runs left « running » by a dead process (server restart, kill, crash) become a
 * pause 'orphaned' (reclaimOrphanedRun of the engine: never resumed by the pause timeout nor by
 * the automatic answer). Active runs only, through the run index of this worker. → { reclaimed }.
 */
async function reclaimOrphans({ logsDir, root = null, staleDays = null, now = Date.now() }) {
  const { refreshRunIndex } = await import('./run-index.mjs');
  const { reclaimOrphanedRun } = await import('./pipeline-engine.mjs');
  const { entries } = refreshRunIndex(path.join(logsDir, 'runs'));
  const reclaimed = [];
  for (const e of entries.values()) {
    if (e.status !== 'running') continue;
    const why = 'son processus n’existe plus (redémarrage du serveur, arrêt ou plantage) — jamais relancée automatiquement';
    try { const st = reclaimOrphanedRun(logsDir, e.run, { why }); if (st) reclaimed.push({ run: e.run, project: st.project }); } catch { /* next pass */ }
  }
  // 0.239.0 — a pause nobody holds for staleDays days is closed « abandonnée — orpheline »
  // (close-run.mjs), its work untouched; the server tells the chef from `stale.text`.
  let stale = null;
  if (root) {
    const { closeStaleRuns, staleDays: defaultDays } = await import('./close-run.mjs');
    const states = [...entries.values()].filter(e => e.state).map(e => ({ run: e.run, state: e.state }));
    try { stale = closeStaleRuns({ root, logsDir, now, days: Number(staleDays) > 0 ? Number(staleDays) : defaultDays(), states }); }
    catch (e) { stale = { closed: [], kept: [], failed: [], text: null, error: e.message }; }
  }
  return { reclaimed, stale };
}

/** The chef alerts that come from files (regressions, pauses, stalls, after-the-fact), and whether the chef's log says it is busy. */
async function collectAlerts({ root, logsDir, conductor, chefNames = [], projects = [], since, stallMin }) {
  const ChefAlerts = await import('./chef-alerts.mjs');
  const { scanProject } = await import('./fleet-status-core.mjs');
  const { laneDir, HARD_CAP } = await import('./lanes.mjs');
  const IdleRegression = await import('./idle-regression.mjs');
  const snaps = new Map();
  const snapOf = (name) => { if (!snaps.has(name)) { let s = null; try { s = scanProject(name, logsDir); } catch { /* unreadable log */ } snaps.set(name, s); } return snaps.get(name); };
  const busy = (name) => {
    const s = projects.some(p => p.name === name) ? snapOf(name) : null;
    return s && (s.logState === 'live' || s.logState === 'think' || s.lingering || (Array.isArray(s.lanes) && s.lanes.length)) ? { state: s.state, sinceMs: s.turnElapsedMs } : null;
  };
  const dirs = [];
  for (const p of projects) {
    const cand = p.path ? [{ dir: p.path, lane: 0 }] : [];
    for (let k = 1; k <= HARD_CAP; k++) { try { cand.push({ dir: laneDir(root, p, k), lane: k }); } catch { /* no lane */ } }
    for (const d of cand) if (fs.existsSync(path.join(d.dir, '.regress'))) dirs.push({ project: p.name, ...d });
  }
  const excluded = new Set(chefNames);
  const musicians = projects.filter(p => !excluded.has(p.name)).map(p => p.name);
  const alerts = [
    ...ChefAlerts.regressionAlerts({ dirs, since, busy }),
    ...ChefAlerts.pauseAlerts({ runsDir: path.join(logsDir, 'runs'), since, conductor }),
    ...ChefAlerts.stallAlerts({ snapshots: musicians.map(name => ({ name, snap: snapOf(name) })), stallMin, excluded: [...excluded] }),
    ...IdleRegression.posterioriAlerts({ logsDir, since }),
  ];
  let chefLogBusy = true;
  try { const s = scanProject(conductor, logsDir); chefLogBusy = s.logState === 'live' || s.logState === 'think'; } catch { /* unreadable: busy */ }
  return { alerts, chefLogBusy };
}

/**
 * Server side: one persistent worker for `job`. `run(args)` resolves with the
 * job's value, or `{ skipped: true }` while the previous pass still runs. A pass
 * that exceeds `hardTimeoutMs` has its worker terminated (rebuilt at the next
 * pass) and rejects. Nothing here ever runs the job on the caller's thread.
 */
export function createSweepRunner(job, { hardTimeoutMs = 10 * 60_000, file = SELF, env = undefined } = {}) {
  let worker = null;
  let current = null; // { id, resolve, reject, timer } — at most one pass in flight
  let seq = 0;
  const fail = (err) => { if (!current) return; const c = current; current = null; clearTimeout(c.timer); c.reject(err); };
  const spawn = () => {
    const w = new Worker(file, { workerData: { job }, ...(env ? { env } : {}) });
    worker = w;
    w.unref();
    w.on('message', (m) => {
      if (w !== worker || !current || m?.id !== current.id) return;
      const c = current; current = null; clearTimeout(c.timer);
      m.ok ? c.resolve(m.value) : c.reject(new Error(m.error));
    });
    // An old worker (terminated after a hard timeout) never touches the current one's pass.
    w.on('error', (e) => { if (w !== worker) return; worker = null; fail(e); });
    w.on('exit', (code) => { if (w !== worker) return; worker = null; fail(new Error(`travailleur ${job} arrêté (code ${code})`)); });
  };
  function run(args = {}) {
    if (current) return Promise.resolve({ skipped: true });
    if (!worker) spawn();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const w = worker; worker = null;
        fail(new Error(`balayage ${job} : plus de ${Math.round(hardTimeoutMs / 1000)} s, travailleur arrêté`));
        try { w?.terminate(); } catch { /* already gone */ }
      }, hardTimeoutMs);
      timer.unref?.();
      current = { id, resolve, reject, timer };
      worker.postMessage({ id, job, args });
    });
  }
  function close() { const w = worker; worker = null; fail(new Error('fermé')); return w ? w.terminate() : Promise.resolve(); }
  return { run, close, busy: () => !!current };
}

if (!isMainThread && parentPort) {
  parentPort.on('message', async ({ id, job, args }) => {
    try { parentPort.postMessage({ id, ok: true, value: await runJob(job, args) }); }
    catch (e) { parentPort.postMessage({ id, ok: false, error: e?.message || String(e) }); }
  });
}
