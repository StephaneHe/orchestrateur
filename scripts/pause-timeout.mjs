#!/usr/bin/env node
// ============================================================================
// scripts/pause-timeout.mjs — a pause left unanswered gets its recommended
// choice applied after a delay (0.202.0, lever pauseTimeout)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle » — lot 3 « Moins de pauses »: « toute pause sans réponse au bout d'un
// délai réglable applique le choix recommandé, avec un point de retour quand
// c'est possible (sauf décisions produit, irréversibles ou garde-fous) ».
//
// A paused pipeline run is DUE when:
//   - its lever `pauseTimeout` was on when it started (run.json.tuning, frozen);
//   - it has waited `pauseTimeoutMin` (run.json.tuningValues, default 30 min,
//     `pipeline-enforce.mjs tuning-values --pause-timeout-min N`) since it paused;
//   - it is not held for a retry (infra, usage limit), not the chef's own
//     Routage, not a pause only the user may answer (authorization, operation,
//     deletion doubts, montage and mockup points), and its recommended choice
//     only resumes the work (never abandon, accept defects, delete, authorize,
//     repair the environment, test or change a model — the user's choices);
//   - no answer is already queued for it, and no code decision is in flight.
// Then: a return point (annotated git tag of HEAD + uncommitted tracked work,
// `pause-timeout/<run>-<n>`) when the project is a git repository, a trace in
// the musician's log, a report to the chef, and the run resumed with that
// choice (`dispatch.mjs <p> "<choice> <run>" --pipeline-resume <run>
// --decided-by timeout --queue-if-busy`). Once per pause (ledger
// logs/pause-timeout.json, this module only).
//
// Swept by the server every 60 s (run-index.mjs, no re-read of finished runs).
//   node scripts/pause-timeout.mjs list | sweep [--dry-run]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './atomic-file.mjs';
import { gitSync } from './git-run.mjs';
import { OPTION_KEYS } from './pause-diagnosis.mjs';
import { laneDir } from './lanes.mjs';

export const LEDGER_FILE = 'pause-timeout.json';
export const DEFAULT_TIMEOUT_MIN = 30;
/** A code decision whose resume has not happened after this long is treated as unanswered. */
export const STALE_CODE_DECISION_MS = 10 * 60_000;
/** Pauses only the user answers (irreversible, deletion, product points). */
export const USER_ONLY_LIMITS = Object.freeze(['autoriser', 'operation', 'doutes', 'montage_plan', 'montage_relecture', 'interface_maquette', 'infra', 'launch',
  // Lot 4: a step that cannot succeed offers a direct task (outside any pipeline) — the user decides.
  'structural',
  // 0.212.0: a run whose process died (restart, kill) is never resumed by the timeout — hours
  // later it would start again on top of other work of the musician (production, 2026-11-25).
  'orphaned']);
/** Recommended choices never applied by the timeout: the user's decisions. */
export const FORBIDDEN_KEYS = Object.freeze(['réparer', 'réparé', 'reconnecté', 'relancer après correction', 'autoriser', 'relancer l’opération', 'garder les doutes',
  'valider le plan', 'corriger le plan', 'valider le montage', 'corriger le montage', 'valider la maquette', 'corriger la maquette', 'décider à ma place']);
const RUN_RE = /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** « par le programme » / « délai sans réponse » — the word of a trace. */
export function decidedByWord(by) {
  return by === 'code' ? '⚙ tranché par le programme' : by === 'timeout' ? '⏱ pause sans réponse dans le délai : choix recommandé appliqué' : 'réponse';
}

/** The recommended choice of a paused run's state: {key, why} or null. */
export function recommendedOf(state) {
  if (state?.chefPause?.status === 'pending' && state.chefPause.recommend?.key) return state.chefPause.recommend;
  return state?.diagnosis?.recommend?.key ? state.diagnosis.recommend : null;
}

/**
 * Whether the timeout may answer this paused run now (pure).
 * → { due: true, key, why, n, since, minutes } | { due: false, reason }
 */
export function timeoutVerdict(state, { now = Date.now(), queued = false } = {}) {
  if (!state || state.status !== 'paused') return { due: false, reason: 'pas en pause' };
  if (state.tuning?.pauseTimeout !== true) return { due: false, reason: 'levier pauseTimeout coupé pour cette exécution' };
  if (state.pipeline === 'routage') return { due: false, reason: 'Routage du chef' };
  if (state.limitHold) return { due: false, reason: 'en attente de relance (limite d’utilisation)' };
  if (USER_ONLY_LIMITS.includes(state.pausedLimit)) return { due: false, reason: `pause « ${state.pausedLimit} » : décision de l’utilisateur` };
  if (queued) return { due: false, reason: 'une réponse attend déjà dans la file' };
  const ad = state.autoDecision;
  if (ad?.status === 'pending' && now - (Date.parse(ad.at) || 0) < STALE_CODE_DECISION_MS) return { due: false, reason: 'décision du programme en cours d’application' };
  const rec = recommendedOf(state);
  if (!rec) return { due: false, reason: 'aucun choix recommandé' };
  if (OPTION_KEYS[rec.key] !== 'resume' || FORBIDDEN_KEYS.includes(rec.key)) return { due: false, reason: `choix recommandé « ${rec.key} » : décision de l’utilisateur` };
  const option = (state.diagnosis?.options || []).find(o => o.key === rec.key);
  if (!option && rec.key !== 'continuer') return { due: false, reason: `choix recommandé « ${rec.key} » absent du menu` };
  if (option?.effect?.repair || option?.effect?.authorize || option?.effect?.deleteDoubts) return { due: false, reason: `choix « ${rec.key} » : effet réservé à l’utilisateur` };
  const minutes = Number.isInteger(state.tuningValues?.pauseTimeoutMin) ? state.tuningValues.pauseTimeoutMin : DEFAULT_TIMEOUT_MIN;
  const since = Date.parse(state.endedAt || '') || 0;
  if (!since) return { due: false, reason: 'heure de la pause inconnue' };
  if (now - since < minutes * 60_000) return { due: false, reason: `en attente depuis ${Math.round((now - since) / 60_000)} min sur ${minutes}` };
  return { due: true, key: rec.key, why: rec.why || '', n: Number(state.pauseCount) || 0, since, minutes };
}

export const pauseKey = (run, state) => `${run}@${state.endedAt || ''}`;

export function readLedger(logsDir) { const j = readJson(path.join(logsDir, LEDGER_FILE)); return Array.isArray(j?.applied) ? j.applied : []; }
function writeLedger(logsDir, applied) { writeFileAtomic(path.join(logsDir, LEDGER_FILE), JSON.stringify({ applied: applied.slice(-500) }, null, 2)); }

/** An answer for this run already waits in the musician's queue. */
export function queuedAnswer(logsDir, project, run) {
  const j = readJson(path.join(logsDir, 'queue', `${project}.json`));
  const list = Array.isArray(j) ? j : Array.isArray(j?.queue) ? j.queue : Array.isArray(j?.entries) ? j.entries : [];
  return list.some(e => e && (e.pipelineResume === run || String(e.text || e.prompt || '').includes(run)));
}

/** Folder of the run's work (main copy or lane) from config.json, or null. */
export function workDirOf(root, state) {
  const cfg = readJson(path.join(root, 'config.json'));
  const p = (cfg?.projects || []).find(x => x?.name === state.project);
  if (!p?.path) return null;
  const k = Number(state.lane?.k) || 0;
  if (k < 1) return p.path;
  return laneDir(root, p, k);
}

/** Annotated tag of HEAD + uncommitted tracked work. Never throws: {ok, tag?, head?, stash?, why?}. */
export function returnPoint(dir, tag, message) {
  if (!dir || !fs.existsSync(dir)) return { ok: false, why: 'dossier du projet introuvable' };
  const top = gitSync(['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) return { ok: false, why: 'dossier hors git : aucun point de retour possible' };
  const head = gitSync(['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) return { ok: false, why: 'aucun commit : aucun point de retour possible' };
  const stash = gitSync(['-C', dir, 'stash', 'create'], { encoding: 'utf8' });
  const target = stash.status === 0 && String(stash.stdout || '').trim() ? String(stash.stdout).trim() : String(head.stdout).trim();
  const t = gitSync(['-C', dir, 'tag', '-a', tag, target, '-m', message], { encoding: 'utf8' });
  if (t.status !== 0) return { ok: false, why: `tag impossible : ${String(t.stderr || '').split('\n')[0]}` };
  return { ok: true, tag, head: String(head.stdout).trim(), stash: target !== String(head.stdout).trim() ? target : null };
}

export const returnTag = (run, n) => `pause-timeout/${run}-${n}`;

/**
 * Launches the run's resume with `<key> <run>` (detached). by: 'code' | 'timeout'.
 * queue: --queue-if-busy (the timeout); otherwise the dispatch waits for the
 * turn lock (the code decision, launched by the turn that paused).
 * ORCH_PAUSE_ANSWER_RECORD=<file>: recorded instead of launched (tests).
 */
export function launchPauseAnswer({ root, project, run, key, by, queue = false, callback = null, source = null, testLabel = null, env0 = process.env }) {
  if (!RUN_RE.test(String(run || '')) || !key || !['code', 'timeout'].includes(by)) return { ok: false, why: 'demande de reprise invalide' };
  const dispatch = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dispatch.mjs');
  const args = [dispatch, project, `${key} ${run}`, '--pipeline-resume', run, '--decided-by', by];
  if (queue) args.push('--queue-if-busy');
  if (callback) args.push('--callback', callback);
  if (source) args.push('--source', source);
  if (testLabel) args.push('--test', testLabel);
  if (env0.ORCH_PAUSE_ANSWER_RECORD) {
    try { fs.appendFileSync(env0.ORCH_PAUSE_ANSWER_RECORD, `${JSON.stringify({ argv: args.slice(1), by })}\n`); return { ok: true, pid: null, recorded: true }; }
    catch (e) { return { ok: false, why: `enregistrement impossible : ${e.message}` }; }
  }
  const env = { ...env0 };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_REQUEST_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET']) delete env[k];
  try {
    const c = spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: true });
    c.on('error', () => {}); c.unref();
    return c.pid ? { ok: true, pid: c.pid } : { ok: false, why: 'lancement sans pid' };
  } catch (e) { return { ok: false, why: e.message }; }
}

/** The report sent to the chef and written to the musician's log. */
export function timeoutText({ project, run, v, point }) {
  return [
    `⏱ **${project} — pause sans réponse depuis ${v.minutes} min : choix recommandé appliqué** (décision de l’utilisateur du 2026-11-24, lot « Moins de pauses »).`,
    `Exécution ${run}, pause n° ${v.n} : « ${v.key} »${v.why ? ` — ${v.why}` : ''}.`,
    point?.ok ? `Point de retour : tag ${point.tag}${point.stash ? ' (modifications non commitées comprises)' : ''} — retour arrière : git reset --hard ${point.head.slice(0, 12)}${point.stash ? ` puis git stash apply ${point.tag}` : ''}.`
      : `Aucun point de retour (${point?.why || 'non tenté'}) : on avance quand même.`,
  ].join('\n');
}

/**
 * One pass. entries: [{ run, state }] of paused runs (run-index.mjs).
 * deps: { notify(project, text), launch(args) } for tests. → { applied, skipped }
 */
export async function sweepPauseTimeouts({ root, logsDir = path.join(root, 'logs'), entries, now = Date.now(), dryRun = false, env = process.env,
  notify = null, launch = launchPauseAnswer, point = returnPoint }) {
  const ledger = readLedger(logsDir);
  const done = new Set(ledger.map(e => e.key));
  const applied = [], skipped = [];
  for (const { run, state } of entries || []) {
    const key = pauseKey(run, state);
    if (done.has(key)) continue;
    const v = timeoutVerdict(state, { now, queued: queuedAnswer(logsDir, state.project, run) });
    if (!v.due) { skipped.push({ run, reason: v.reason }); continue; }
    if (dryRun) { applied.push({ run, project: state.project, key: v.key, dryRun: true }); continue; }
    // Recorded first: two sweeps never answer the same pause twice.
    const rec = { key, run, project: state.project, choice: v.key, n: v.n, at: new Date(now).toISOString(), minutes: v.minutes };
    writeLedger(logsDir, [...readLedger(logsDir), rec]);
    const pt = point(workDirOf(root, state), returnTag(run, v.n), `Return point before the pause timeout of ${run} (pause ${v.n}, choice « ${v.key} »)`);
    const text = timeoutText({ project: state.project, run, v, point: pt });
    const l = launch({ root, project: state.project, run, key: v.key, by: 'timeout', queue: true, callback: state.callback || null, source: state.source || null, env0: env });
    try {
      fs.appendFileSync(path.join(logsDir, `${state.project}.jsonl`), JSON.stringify({ type: 'system', subtype: 'pipeline_pause_timeout', pipeline: { run }, n: v.n, key: v.key, minutes: v.minutes,
        returnPoint: pt.ok ? { tag: pt.tag, head: pt.head, stash: pt.stash } : null, launched: !!l.ok, text: text.split('\n')[0] + (l.ok ? '' : ` — reprise impossible (${l.why})`), timestamp: new Date(now).toISOString() }) + '\n');
    } catch { /* the resumed run traces itself */ }
    const full = l.ok ? text : `${text}\nLa reprise n’a pas pu être lancée (${l.why}) : répondre « ${v.key} ${run} ».`;
    try {
      if (notify) await notify(state.callback || 'chef', full);
      else {
        const { postNotifyOrSpool } = await import('./notify-spool.mjs');
        await postNotifyOrSpool({ root, payload: { project: state.callback || 'chef', text: `[PIPELINE — ${state.project} — ${run}] ${full}`, source: 'pipeline-pause-timeout', about: state.project } });
      }
    } catch { /* reported in the musician's log */ }
    applied.push({ run, project: state.project, key: v.key, launched: !!l.ok, pid: l.pid || null, returnPoint: pt.ok ? pt.tag : null, why: l.ok ? null : l.why });
  }
  return { applied, skipped };
}

// ---------- CLI ---------------------------------------------------------------
const isMain = (() => { try { return path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url); } catch { return false; } })();
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const logsDir = path.join(root, 'logs');
  const [cmd = 'list', ...rest] = process.argv.slice(2);
  const { pausedRunEntries } = await import('./run-index.mjs');
  const entries = pausedRunEntries(path.join(logsDir, 'runs')).map(e => ({ run: e.run, state: e.state }));
  if (cmd === 'list') {
    for (const { run, state } of entries) {
      const v = timeoutVerdict(state, { queued: queuedAnswer(logsDir, state.project, run) });
      console.log(`${run}  ${state.project}  ${v.due ? `DUE « ${v.key} »` : v.reason}`);
    }
    const l = readLedger(logsDir);
    if (l.length) console.log(`\nDéjà appliqués : ${l.slice(-10).map(e => `${e.run} « ${e.choice} » (${e.at})`).join(' ; ')}`);
  } else if (cmd === 'sweep') {
    const r = await sweepPauseTimeouts({ root, logsDir, entries, dryRun: rest.includes('--dry-run') });
    for (const a of r.applied) console.log(`${a.dryRun ? '(essai) ' : ''}${a.run} (${a.project}) : « ${a.key} »${a.dryRun ? '' : a.launched ? ' — reprise lancée' : ` — reprise impossible : ${a.why}`}`);
    if (!r.applied.length) console.log('aucune pause à trancher par le délai');
  } else { console.error('usage : node scripts/pause-timeout.mjs list | sweep [--dry-run]'); process.exit(64); }
}
