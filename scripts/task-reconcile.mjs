#!/usr/bin/env node
// ============================================================================
// scripts/task-reconcile.mjs — morning reconciliation of the chef's tasks
// against what was really delivered (0.206.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « oui » — to the chef's proposal after
// two batches of work vanished without telling anyone (a lane task that failed
// its release check, only recorded in unintegrated.json; a lane task cut by a
// server restart): every morning, compare the tasks the chef handed out (the
// requests registry, `--callback chef`) with what was really delivered (reports,
// integrations, results), and give the chef ONE short list of the tasks with
// neither a report nor a delivery for longer than a reasonable delay.
//
// Facts only, read only (never a model, never a keyword in a text):
//   - the task: requests registry (open, recent and archived requests), launched
//     with `--callback <chef>`, between DELAY_MS and LOOKBACK_MS ago;
//   - « compte rendu »: a message of that project in the chef's log
//     (user_prompt whose `source` is the project) written after the problem (the
//     lane's end, else the launch); a report is not tied to a task, so each one
//     counts for ONE task only, in launch order — a report about another task
//     never hides a silent one;
//   - « livré »: the task's result read by the registry (`réussie`), or its lane
//     task integrated (lane_task marker with a commit) — unless the lane's
//     `unintegrated.json` still lists it;
//   - left out: a task cancelled on purpose (not `autoClosed`), a task waiting on
//     a pause or a question (the chef is woken for those), a task still running
//     (living turn of its musician) or not launched yet, a task already reported
//     by a previous pass (logs/task-reconcile.json).
// Each flagged task says: project, extract of the request, last known state,
// branch and diff when there are some, commits of the project since the launch.
//
// Called by fleet-maintenance.mjs (once a day, from MORNING_HOUR). Alone:
//   node scripts/task-reconcile.mjs [--dry-run] [--json]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './atomic-file.mjs';
import { gitSync } from './git-run.mjs';
import { textHash, dependencyResult } from './routage-pending.mjs';
import { listRequests, dirOf, ARCHIVE_DIR, REQUEST_RE, TASK_TERMINAL, taskIdOf, musicianLive } from './requests.mjs';

/** « Reasonable delay »: a task with neither report nor delivery for this long is flagged. */
export const DELAY_MS = 12 * 3600_000;
/** Older tasks are not looked at any more (the list stays short). */
export const LOOKBACK_MS = 7 * 24 * 3600_000;
export const STATE_FILE = 'task-reconcile.json';
export const LIST_MAX = 20;
const TAIL_BYTES = 32 * 1024 * 1024;
/** dependencyResult reads a bounded slice per call: this many slices at most per task. */
const RESULT_PASSES = 16;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const iso = (ms) => new Date(ms).toISOString();
const oneLine = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function tailLines(file, needle) {
  let text = '';
  try {
    const size = fs.statSync(file).size, from = Math.max(0, size - TAIL_BYTES);
    const fd = fs.openSync(file, 'r');
    try { const buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); text = buf.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return []; }
  const out = [];
  for (const l of text.split('\n')) {
    if (!l.includes(needle)) continue;
    try { out.push(JSON.parse(l)); } catch { /* cut line */ }
  }
  return out;
}

/** Every request of the registry worth looking at: open / recent ones, plus the archive months of the window. */
export function windowRequests(logsDir, { now = Date.now(), lookbackMs = LOOKBACK_MS } = {}) {
  const out = listRequests(logsDir);
  const firstMonth = iso(now - lookbackMs).slice(0, 7);
  let months = [];
  try { months = fs.readdirSync(path.join(dirOf(logsDir), ARCHIVE_DIR)).filter(m => /^\d{4}-\d{2}$/.test(m) && m >= firstMonth); } catch { /* no archive */ }
  for (const m of months) {
    const dir = path.join(dirOf(logsDir), ARCHIVE_DIR, m);
    let names = []; try { names = fs.readdirSync(dir).filter(f => /^r-.*\.json$/.test(f)); } catch { continue; }
    for (const f of names) { const r = readJson(path.join(dir, f)); if (r && REQUEST_RE.test(r.id)) out.push(r); }
  }
  return out;
}

/**
 * Verdict for one task: { skip: why } | { delivered: how, claimed? } | { flag: lastState }.
 * `facts` = { marker, unintegrated, live, claim(sinceIso) → iso | null }. A report
 * of the project to the chef is not tied to a task: `claim` hands each report to
 * ONE task only (the caller walks the tasks in launch order), and only a report
 * written after the problem (the lane's end, or the launch) counts — so a report
 * about another task never hides a silent one. Pure but for `claim`.
 */
export function judgeTask(t, facts, { now = Date.now(), delayMs = DELAY_MS, lookbackMs = LOOKBACK_MS, chefs = new Set(['chef']) } = {}) {
  if (!chefs.has(t?.launch?.callback)) return { skip: 'pas de compte rendu attendu par le chef' };
  const launched = Date.parse(t.launchedAt || t.ack?.at || '');
  if (!Number.isFinite(launched)) return { skip: 'jamais lancée' };
  if (now - launched < delayMs) return { skip: 'trop récente' };
  if (now - launched > lookbackMs) return { skip: 'trop ancienne' };
  if (t.state === 'annulée' && !t.autoClosed) return { skip: 'annulée volontairement' };
  if (t.waiting || facts.held) return { skip: 'attend une pause ou une question' };
  const marker = facts.marker || null;
  if (marker?.stopped_by) return { skip: `arrêtée volontairement (${marker.stopped_by})` };
  const unint = facts.unintegrated || null;
  const laneStuck = marker && (marker.state === 'interrupted' || marker.outcome === 'paused' || marker.state === 'paused' || marker.integration === 'failed');
  if (!unint && marker?.commit && !laneStuck) return { delivered: `intégrée (commit ${String(marker.commit).slice(0, 9)})` };
  // A result read (success or failure, « abandonner » included) means the chef's
  // callback woke it — unless the lane says the work never landed.
  const resultRead = !!facts.result || t.state === 'réussie' || !!t.result || t.error?.code === 'échec';
  if (!unint && !laneStuck && resultRead) return { delivered: 'résultat rendu au chef' };
  let verdict;
  if (unint) verdict = { flag: `intégration en pause : ${oneLine(unint.why || unint.reason || 'non intégrée', 160)}`, marker, unint, ref: unint.at || marker?.timestamp };
  else if (laneStuck) {
    const why = marker.cause || marker.why || marker.reason || (marker.state === 'interrupted' ? 'tâche de couloir interrompue' : 'intégration en pause');
    verdict = { flag: `couloir ${marker.lane ?? '?'} : ${oneLine(why, 160)}`, marker, ref: marker.timestamp };
  } else {
    if (['lancée', 'en_file', 'en_cours'].includes(t.state) && facts.live) return { skip: 'en cours' };
    const why = t.autoClosed?.why || t.error?.why || t.history?.at(-1)?.why || '';
    verdict = { flag: `${t.state}${why ? ` — ${oneLine(why, 160)}` : ''}`, marker };
  }
  const claimed = facts.claim ? facts.claim(verdict.ref || iso(launched)) : null;
  return claimed ? { delivered: 'compte rendu au chef', claimed } : verdict;
}

/** Commits of the project since `sinceIso` (orchestrator auto-commits left out). */
export function commitsSince(dir, sinceIso) {
  if (!dir || !fs.existsSync(path.join(dir, '.git'))) return null;
  const r = gitSync(['log', `--since=${sinceIso}`, '--format=%h %s', '--invert-grep', '--grep=Orchestrator-Auto:', '-n', '50'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return String(r.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
}

export const readState = (logsDir) => readJson(path.join(logsDir, STATE_FILE)) || { reported: {} };

/**
 * The reconciliation. Returns { checked, flagged: [{id, projet, extract, state,
 * branch, diff, commits, launchedAt}], delivered, skipped }. Writes the reported
 * ids (never twice) unless dryRun.
 */
export function reconcileTasks({ root, logsDir = path.join(root, 'logs'), config = null, now = Date.now(), delayMs = DELAY_MS, lookbackMs = LOOKBACK_MS, dryRun = false, alive } = {}) {
  const cfg = config || readJson(path.join(root, 'config.json')) || { projects: [] };
  const chef = typeof cfg.conductor === 'string' ? cfg.conductor : cfg.conductor?.name || 'chef';
  const chefs = new Set(['chef', chef]);
  const dirOfProject = new Map((cfg.projects || []).map(p => [p.name, p.path]));
  const state = readState(logsDir);
  const reported = { ...(state.reported || {}) };

  const reportsOf = (() => {
    let all = null;
    return (p) => {
      all ||= tailLines(path.join(logsDir, `${chef}.jsonl`), '"user_prompt"').filter(e => e.type === 'user_prompt' && e.source && e.timestamp);
      return all.filter(e => e.source === p).map(e => e.timestamp);
    };
  })();
  const markersCache = new Map();
  const markersOf = (p) => {
    if (!markersCache.has(p)) markersCache.set(p, tailLines(path.join(logsDir, `${p}.jsonl`), '"lane_task"').filter(e => e.subtype === 'lane_task'));
    return markersCache.get(p);
  };
  const unintOf = (p) => { const j = readJson(path.join(logsDir, 'lanes', p, 'unintegrated.json')); return Array.isArray(j) ? j : []; };
  const liveCache = new Map();
  const liveOf = (p) => { if (!liveCache.has(p)) liveCache.set(p, alive ? musicianLive(logsDir, p, alive) : musicianLive(logsDir, p)); return liveCache.get(p); };

  // Each report of a project goes to one task at most (claimed in launch order).
  const claimedOf = new Map();
  const claimFor = (p) => (refIso) => {
    const used = claimedOf.get(p) || new Set();
    const at = reportsOf(p).filter(a => a >= refIso && !used.has(a)).sort()[0] || null;
    if (at) claimedOf.set(p, new Set([...used, at]));
    return at;
  };

  // Result of the task's turn in its musician's logs (lane ends included), read to the end in bounded passes.
  const resultOf = (t) => {
    for (let i = 0; i < RESULT_PASSES; i++) {
      const info = {};
      const res = dependencyResult(logsDir, { projet: t.projet, offset: t.ack.offset, hash: t.ack.hash }, info);
      if (res) return { result: res };
      if (info.held) return { held: info.held };
      if (!info.behind) return {};
    }
    return {};
  };
  const launchOf = (t) => Date.parse(t.launchedAt || t.ack?.at || '') || 0;
  const all = windowRequests(logsDir, { now, lookbackMs }).flatMap(r => (r.tasks || []).map(t => ({ r, t }))).sort((a, b) => launchOf(a.t) - launchOf(b.t));
  const out = { checked: 0, flagged: [], delivered: 0, skipped: 0 };
  for (const { r, t } of all) {
    {
      const id = taskIdOf(r.id, t.n, t.attempt || 1);
      if (reported[id]) { out.skipped++; continue; }
      const launched = Date.parse(t.launchedAt || t.ack?.at || '');
      const since = Number.isFinite(launched) ? iso(launched) : '';
      const hashes = new Set([t.demande ? textHash(t.demande) : null, t.ack?.hash || null].filter(Boolean));
      const turn = t.ack?.turn || null;
      const mine = (e) => (turn && e.task === turn) || (e.promptHash && hashes.has(e.promptHash));
      const marker = since ? markersOf(t.projet).filter(e => mine(e) && (!e.timestamp || e.timestamp >= since)).at(-1) || null : null;
      const unintegrated = unintOf(t.projet).find(e => (turn && e.task === turn) || (marker && e.branch === marker.branch)) || null;
      // The registry stops following the tasks of a closed request: read the result in the logs.
      const read = !TASK_TERMINAL.has(t.state) && t.ack?.hash && Number.isFinite(t.ack?.offset) && since ? resultOf(t) : {};
      const v = judgeTask(t, { claim: claimFor(t.projet), marker, unintegrated, live: liveOf(t.projet), result: read.result || null, held: read.held || null }, { now, delayMs, lookbackMs, chefs });
      if (v.skip) { out.skipped++; continue; }
      out.checked++;
      if (v.delivered) { out.delivered++; continue; }
      const commits = commitsSince(dirOfProject.get(t.projet), since);
      out.flagged.push({ id, projet: t.projet, extract: oneLine(t.titre || t.demande, 90), state: v.flag, launchedAt: since,
        branch: v.unint?.branch || v.marker?.branch || null, diff: v.unint?.diff || v.marker?.diff || null, commits });
    }
  }
  out.flagged.sort((a, b) => a.launchedAt < b.launchedAt ? -1 : 1);
  if (!dryRun && out.flagged.length) {
    for (const f of out.flagged) reported[f.id] = iso(now);
    const keep = Object.fromEntries(Object.entries(reported).filter(([, at]) => now - Date.parse(at) <= 2 * lookbackMs));
    try { writeFileAtomic(path.join(logsDir, STATE_FILE), JSON.stringify({ at: iso(now), reported: keep }, null, 2), path.join(logsDir, `${STATE_FILE}.${process.pid}.tmp`)); } catch { /* reported again tomorrow */ }
  }
  return out;
}

/** The short list for the chef (pure). */
export function reconcileText(res, { now = Date.now() } = {}) {
  if (!res?.flagged?.length) return '';
  const age = (s) => `${Math.round((now - Date.parse(s)) / 3600_000)} h`;
  const L = [`- tâches confiées sans compte rendu ni livraison (plus de ${Math.round(DELAY_MS / 3600_000)} h) : ${res.flagged.length}`];
  for (const f of res.flagged.slice(0, LIST_MAX)) {
    const extra = [f.branch ? `branche ${f.branch}` : null, f.diff ? `diff ${f.diff}` : null,
      f.commits == null ? null : f.commits.length ? `${f.commits.length} commit(s) du projet depuis (dernier : ${f.commits[0]})` : 'aucun commit du projet depuis'].filter(Boolean);
    L.push(`  - ${f.projet} · ${f.id} « ${f.extract} » — lancée il y a ${age(f.launchedAt)} — dernier état : ${f.state}${extra.length ? ` — ${extra.join(' ; ')}` : ''}`);
  }
  if (res.flagged.length > LIST_MAX) L.push(`  - … et ${res.flagged.length - LIST_MAX} autre(s) : node scripts/task-reconcile.mjs --dry-run`);
  L.push('  (relancer : node scripts/requests.mjs retry <id> ; voir : node scripts/requests.mjs show <id>)');
  return L.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const argv = process.argv.slice(2);
  const res = reconcileTasks({ root: ROOT, dryRun: argv.includes('--dry-run') });
  if (argv.includes('--json')) console.log(JSON.stringify(res, null, 2));
  else console.log(reconcileText(res) || `rien à signaler (${res.checked} tâche(s) examinée(s), ${res.delivered} livrée(s))`);
  process.exit(0);
}
