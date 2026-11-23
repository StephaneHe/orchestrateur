// ============================================================================
// scripts/test-pool.mjs — less test time per step (0.201.0)
// ============================================================================
//
// User decision (2026-11-24), on the chef's study of slow runs (psyAI: 4 772
// min wall time for 242 min of model, step « vert » 17 min on average):
// « je retiens tout sauf le changement de modèle ». Lot 2, « Moins de temps de
// tests », three levers of pipeline-tuning.mjs (off by default, frozen per run):
//
//   testFileCache — a targeted test file whose own text, direct imports and the
//                   changed files that selected it are unchanged since its last
//                   GREEN run is not run again (key: content hashes, command,
//                   Node version, test environment; green only, 24 h). The full
//                   after-the-fact regression (idle-regression.mjs) remains the
//                   guarantee: nothing here ever replaces it.
//   testPool      — the targeted test files run in parallel: split into
//                   `workers` batches (longest known first), one test command
//                   per batch, all under the same suite lock (one heavy check at
//                   a time per project is kept). `testPool.workers` of
//                   .orchestrateur/pipeline.json, 1 to 8.
//   suiteBudget   — a test command longer than `testPool.suiteMaxMin` (default
//                   10 min) of the project is said in the musician's log and
//                   reported to the chef, once per step. It is never stopped by
//                   this budget (testTimeoutMin still stops it).
//
// The pool runs as its own process (`node test-pool.mjs run <spec>`), launched
// by the engine through test-process.mjs like any test command: the engine is
// synchronous, the batches run concurrently here, each through
// runTestCommandAsync (its processes tracked and closed, its browsers counted).
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { importDepths } from './pipeline-speed.mjs';
import { envFingerprint } from './suite-cache.mjs';
import { writeFileAtomic } from './atomic-file.mjs';

export const SCRIPT = fileURLToPath(import.meta.url);
export const WORKERS_MAX = 8;
export const SUITE_MAX_MIN_DEFAULT = 10;
export const SUITE_MAX_MIN_BOUND = 120;
const MAX_ENTRIES = 3000;
export const fileCacheTtlMs = () => Number(process.env.ORCH_TEST_FILE_CACHE_TTL_MS) || 24 * 3600_000;
export const defaultWorkers = (cpus = os.cpus().length) => Math.max(1, Math.min(4, Math.floor(cpus / 4)));

const posix = (f) => String(f).replace(/\\/g, '/');

/**
 * The project's settings (pure): `testPool` of .orchestrateur/pipeline.json.
 * → {workers, suiteMaxMin}
 */
export function poolSettings(cfg, { cpus } = {}) {
  const p = cfg && typeof cfg.testPool === 'object' && cfg.testPool ? cfg.testPool : {};
  const workers = Number.isInteger(p.workers) && p.workers >= 1 && p.workers <= WORKERS_MAX ? p.workers : defaultWorkers(cpus);
  const suiteMaxMin = Number.isInteger(p.suiteMaxMin) && p.suiteMaxMin >= 1 && p.suiteMaxMin <= SUITE_MAX_MIN_BOUND ? p.suiteMaxMin : SUITE_MAX_MIN_DEFAULT;
  return { workers, suiteMaxMin };
}

// ── Per-file cache ──────────────────────────────────────────────────────────
function contentHash(cwd, f) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(cwd, f))).digest('hex'); } catch { return 'absent'; }
}

/** What a test file's result depends on, as far as the code can see: itself, its direct relative imports, the changed files that selected it. */
export function fileDeps(cwd, file, via = []) {
  const direct = [...importDepths(cwd, file)].filter(([, d]) => d <= 1).map(([f]) => f);
  return [...new Set([posix(file), ...direct, ...(via || []).map(posix)])].sort();
}

/** Cache key of one test file → {key, deps} | null (the test file is unreadable). */
export function fileKey({ cwd, file, via = [], commandId, env = {} }) {
  if (contentHash(cwd, file) === 'absent') return null;
  const deps = fileDeps(cwd, file, via);
  const h = crypto.createHash('sha256');
  h.update([posix(file), String(commandId || ''), process.version, process.platform, envFingerprint(env)].join('\0'));
  for (const d of deps) h.update(`\0${d}\0${contentHash(cwd, d)}`);
  return { key: h.digest('hex'), deps };
}

export function readStore(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { entries: j && typeof j.entries === 'object' ? j.entries : {}, durations: j && typeof j.durations === 'object' ? j.durations : {} };
  } catch { return { entries: {}, durations: {} }; }
}

/** Store with the green files added (pure): entries {key → {file, at, ms}}, last duration per file. */
export function withGreens(store, greens, now = Date.now()) {
  const ttl = fileCacheTtlMs();
  const entries = { ...store.entries };
  const durations = { ...store.durations };
  for (const g of greens) {
    if (g.key) entries[g.key] = { file: g.file, at: new Date(now).toISOString(), ms: g.ms || 0 };
    durations[g.file] = g.ms || 0;
  }
  const keep = Object.entries(entries).filter(([, e]) => now - Date.parse(e.at) < ttl)
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, MAX_ENTRIES);
  return { entries: Object.fromEntries(keep), durations };
}

/** Durations only (pure): a red batch still tells how long its files take. */
export function withDurations(store, timings) {
  return { entries: store.entries, durations: { ...store.durations, ...Object.fromEntries(timings.map(t => [t.file, t.ms || 0])) } };
}

export function writeStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(store, null, 1), `${file}.${process.pid}.tmp`);
}

// ── Batches ─────────────────────────────────────────────────────────────────
/**
 * Files split into at most `workers` batches of balanced duration (pure):
 * longest known first, each to the lightest batch. An unknown duration counts
 * as the median of the known ones. Order inside a batch: the original one.
 */
export function splitBatches(files, workers, durations = {}) {
  const n = Math.max(1, Math.min(workers | 0 || 1, files.length));
  const known = files.map(f => durations[f]).filter(x => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const cost = (f) => (Number.isFinite(durations[f]) && durations[f] > 0 ? durations[f] : median);
  const batches = Array.from({ length: n }, () => ({ files: [], load: 0 }));
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || files.indexOf(a) - files.indexOf(b))) {
    const b = batches.reduce((m, x) => (x.load < m.load ? x : m), batches[0]);
    b.files.push(f);
    b.load += cost(f);
  }
  return batches.filter(b => b.files.length).map(b => files.filter(f => b.files.includes(f)));
}

/**
 * What a targeted run needs (reads the files, never runs anything):
 * → {cached: [{file, at}], toRun: [file], keys: {file → key}, batches: [[file]]}
 */
export function poolPlan({ cwd, files, via = {}, commandId, env, store, useCache, workers, now = Date.now() }) {
  const ttl = fileCacheTtlMs();
  const cached = [];
  const toRun = [];
  const keys = {};
  for (const f of files) {
    const k = fileKey({ cwd, file: f, via: via[f] || [], commandId, env });
    if (k) keys[f] = k.key;
    const hit = useCache && k ? store.entries[k.key] : null;
    if (hit && hit.file === f && now - Date.parse(hit.at) < ttl) cached.push({ file: f, at: hit.at, ms: hit.ms || 0 });
    else toRun.push(f);
  }
  return { cached, toRun, keys, batches: toRun.length ? splitBatches(toRun, workers, store.durations) : [] };
}

// ── Budget ──────────────────────────────────────────────────────────────────
/** A test command over the project's budget (pure). */
export const overBudget = (ms, maxMs) => Number.isFinite(ms) && Number.isFinite(maxMs) && ms > maxMs;
/** The budget in ms: the project's minutes (ORCH_TEST_SUITE_MAX_MS overrides it, tests only). */
export const budgetMs = (suiteMaxMin, env = process.env) => Number(env.ORCH_TEST_SUITE_MAX_MS) > 0 ? Number(env.ORCH_TEST_SUITE_MAX_MS) : suiteMaxMin * 60_000;

const minSec = (ms) => { const s = Math.round((ms || 0) / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`; };

/** The chef's alert (pure). */
export function budgetText({ project, run, step, ms, suiteMaxMin, command, batches = [] }) {
  const L = [`[SUITE TROP LONGUE — ${project} — ${run}] étape ${step || '?'} : la commande de tests a duré ${minSec(ms)}, au-delà du temps maximum du projet (${suiteMaxMin} min, testPool.suiteMaxMin de .orchestrateur/pipeline.json).`,
    `Commande : ${String(command || '').slice(0, 300)}`];
  const slow = [...batches].sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, 4);
  if (slow.length > 1 || (slow[0] && slow[0].files?.length)) L.push('Lots les plus longs :', ...slow.map(b => `- ${minSec(b.ms)} — ${(b.files || []).slice(0, 5).join(', ')}${(b.files || []).length > 5 ? ` (+${b.files.length - 5})` : ''}${b.ok === false ? ' (rouge)' : ''}`));
  L.push('La suite n’a pas été arrêtée. Pistes : tests ciblés (targetedTestCommand), testPool.workers plus haut, découper les fichiers de test lents.');
  return L.join('\n');
}

// ── Merged result of the batches ────────────────────────────────────────────
/**
 * One result from the batches (pure). The green batches are one line each; the
 * red ones keep their whole output, last, so the failure reader sees them.
 */
export function mergeBatches(results) {
  const red = results.filter(r => !r.ok);
  const lines = results.filter(r => r.ok).map((r, i) => `[orchestrateur] lot ${i + 1} vert en ${minSec(r.ms)} : ${r.files.join(' ')}`);
  const outs = red.map(r => `[orchestrateur] lot rouge (code ${r.code}${r.timedOut ? ', délai dépassé' : ''}) : ${r.files.join(' ')}\n${r.out || ''}`);
  const first = red[0];
  return {
    ok: !red.length,
    code: red.length ? (first.code == null ? 1 : first.code || 1) : 0,
    out: [...lines, ...outs].join('\n'),
    heldOpen: results.some(r => r.heldOpen),
    timedOut: results.some(r => r.timedOut),
    leftovers: results.flatMap(r => r.leftovers || []),
  };
}

// ── CLI: node test-pool.mjs run <spec.json> ─────────────────────────────────
// spec = {cwd, jobs: [{files, command}], timeoutMs, result}
async function runCli(specFile) {
  const { runTestCommandAsync } = await import('./test-process.mjs');
  const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
  const results = await Promise.all(spec.jobs.map(j => runTestCommandAsync({ cwd: spec.cwd, command: j.command, shell: true, env: process.env, timeoutMs: spec.timeoutMs, keep: 60_000 })
    .then(t => ({ files: j.files, command: j.command, ok: t.ok, code: t.code, ms: t.ms, timedOut: t.timedOut, heldOpen: t.heldOpen, leftovers: t.leftovers || [], out: t.out }))));
  const m = mergeBatches(results);
  writeFileAtomic(spec.result, JSON.stringify({ batches: results.map(({ out, ...r }) => r), ...m, out: undefined }, null, 1), `${spec.result}.${process.pid}.tmp`);
  process.stdout.write(`${m.out}\n`);
  return m.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT) {
  if (process.argv[2] !== 'run' || !process.argv[3]) { process.stderr.write('usage: node test-pool.mjs run <spec.json>\n'); process.exit(64); }
  runCli(process.argv[3]).then(code => process.exit(code), (e) => { process.stderr.write(`[test-pool] ${e.stack || e}\n`); process.exit(70); });
}
