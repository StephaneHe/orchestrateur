#!/usr/bin/env node
// ============================================================================
// scripts/verify-job.mjs — long verifications run detached: the turn ends, the
// result wakes the musician (or the chef), a green delivery commits itself
// ============================================================================
//
// User decision (2026-11-24), on the chef's study of the slowness (638 min of
// sleep/Monitor loops in orchestrateur-dev over two days): « je retiens tout
// sauf le changement de modèle » — lot 1, « Ne plus attendre en boucle ».
//
//   node scripts/verify-job.mjs launch <project> [--cwd <dir>] [--label "…"]
//        [--commit "<message>"] [--wake musician|chef|none] [--callback <p>]
//        [--full] [--timeout-min N] -- <command…>
//     Records the job (logs/verify-jobs/<id>.json, this module is its only
//     writer), starts the runner DETACHED (Win32_Process Create, outside the
//     turn's tree) and returns at once: the turn can end.
//   node scripts/verify-job.mjs run <id>      (the detached runner; never by hand)
//   node scripts/verify-job.mjs list [--json] | show <id>
//   node scripts/verify-job.mjs cancel <id> [--reason "…"]   (2026-11-29: closes it `cancelled`,
//     kills its runner, never relaunched d'office; usable by the chef from production)
//
// The runner waits for the project's suite lock (scripts/suite-lock.mjs: ONE
// heavy verification at a time per project; --full also takes a machine-wide
// slot) and, first, for its folder (folder-lock.mjs, 2026-12-01: never while a
// detached task or a build launched by the orchestrator works there), runs the command through scripts/test-process.mjs (nothing survives
// it), then:
//   - before the command, for a delivery (--commit, main checkout), the stale-test
//     review of the pipelines (0.223.0, delivery-stale-review.mjs): a red trial of
//     the tests the change invalidates makes the verification red at once;
//   - green + --commit, content unchanged since the launch (content
//     fingerprint), main checkout (never a lane: its turn's end integrates
//     the branch) ⇒ `git add -A` + `git commit` (hooks run, never --no-verify);
//   - wakes: the musician (a new turn, same session, queued if busy, with the
//     callback of the launching turn), or the chef (/api/notify, spooled when
//     the server is down), or nobody.
// The queue (`queueView`) gives each job its position and an expected start /
// end computed from the durations of the previous runs of the same command.
// Served by GET /api/verify-jobs, shown in the dashboard's #verify-band.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { launchDetached, reportEnd } from './bg-processes.mjs';
import { gitSync } from './git-run.mjs';
import { writeFileAtomic } from './atomic-file.mjs';
import { contentFingerprint, lockedSuiteRun } from './suite-lock.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { refreshTestList } from './test-catalog.mjs';
import { FAILURE_CODES, codeFor, codeHead, isTempDirBusy } from './failure-codes.mjs';
import { laneDir, pausedPipelineRuns } from './lanes.mjs';
import { killProvenTree } from './proc-tree.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORCH_ROOT = path.resolve(HERE, '..');

export const JOB_ID_RE = /^v-\d{8}T\d{6}-[0-9a-f]{6}$/;
export const WAKES = ['musician', 'chef', 'none'];
export const ACTIVE = ['queued', 'waiting', 'running'];
export const DEFAULT_TIMEOUT_MIN = 60;
export const MAX_TIMEOUT_MIN = 240;
export const KEEP_DONE = 40;              // finished jobs kept on disk
export const RECENT_MS = 30 * 60_000;     // finished jobs still shown by queueView
export const ESTIMATE_SAMPLES = 5;

export const jobsDir = (root) => path.join(root, 'logs', 'verify-jobs');
export const jobFile = (root, id) => path.join(jobsDir(root), `${id}.json`);
export const jobLog = (root, id) => path.join(jobsDir(root), `${id}.log`);

export function newJobId(now = Date.now()) {
  const iso = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15);
  return `v-${iso}-${crypto.randomBytes(3).toString('hex')}`;
}

/** Same project + same command = comparable durations. */
export const commandKey = (job) => `${job.project}\0${String(job.command || '').replace(/\s+/g, ' ').trim()}`;

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

/** `launch` argv → {project, cwd?, label, commit, wake, callback, full, timeoutMin, command} or {error}. */
export function parseLaunchArgs(argv) {
  const a = [...argv];
  const dash = a.indexOf('--');
  if (dash === -1) return { error: 'commande absente : mettez-la après « -- »' };
  const command = a.slice(dash + 1).join(' ').trim();
  const opts = a.slice(0, dash);
  if (!command) return { error: 'commande vide après « -- »' };
  const out = { project: null, cwd: null, label: '', commit: null, wake: 'musician', callback: null, full: false, timeoutMin: DEFAULT_TIMEOUT_MIN, command };
  const VALUED = { '--cwd': 'cwd', '--label': 'label', '--commit': 'commit', '--wake': 'wake', '--callback': 'callback', '--timeout-min': 'timeoutMin' };
  for (let i = 0; i < opts.length; i++) {
    const o = opts[i];
    if (o === '--full') { out.full = true; continue; }
    if (VALUED[o]) {
      if (i + 1 >= opts.length) return { error: `${o} exige une valeur` };
      out[VALUED[o]] = opts[++i];
      continue;
    }
    if (o.startsWith('--')) return { error: `option inconnue ${o}` };
    if (out.project) return { error: `argument en trop « ${o} »` };
    out.project = o;
  }
  if (!out.project) return { error: 'projet absent' };
  if (!WAKES.includes(out.wake)) return { error: `--wake ${WAKES.join('|')} (reçu « ${out.wake} »)` };
  const t = Number(out.timeoutMin);
  if (!Number.isFinite(t) || t < 1 || t > MAX_TIMEOUT_MIN) return { error: `--timeout-min de 1 à ${MAX_TIMEOUT_MIN} (reçu « ${out.timeoutMin} »)` };
  if (out.commit != null && !String(out.commit).trim()) return { error: '--commit exige un message' };
  return { ...out, timeoutMin: t, label: String(out.label || '').trim().slice(0, 120) };
}

/** Median duration (ms) of the last finished runs of the same command, or null. */
export function estimateMs(jobs, job, samples = ESTIMATE_SAMPLES) {
  const key = commandKey(job);
  const ms = jobs
    .filter(j => j.state === 'done' && j.id !== job.id && commandKey(j) === key && Number(j.durationMs) > 0 && j.outcome !== 'error')
    .sort((x, y) => String(y.endedAt).localeCompare(String(x.endedAt)))
    .slice(0, samples).map(j => Number(j.durationMs)).sort((x, y) => x - y);
  if (!ms.length) return null;
  const mid = Math.floor(ms.length / 2);
  return ms.length % 2 ? ms[mid] : Math.round((ms[mid - 1] + ms[mid]) / 2);
}

/**
 * The visible queue. Per project (one heavy verification at a time): the
 * running job, then the waiting ones in arrival order, each with an expected
 * start and end chained from the estimates (null once one is unknown).
 * → { active: [...], recent: [...] }
 */
export function queueView(jobs, now = Date.now()) {
  const byProject = new Map();
  for (const j of jobs.filter(x => ACTIVE.includes(x.state))) {
    if (!byProject.has(j.project)) byProject.set(j.project, []);
    byProject.get(j.project).push(j);
  }
  const active = [];
  for (const [, list] of byProject) {
    const ordered = [...list].sort((x, y) => (x.state === 'running' ? 0 : 1) - (y.state === 'running' ? 0 : 1)
      || String(x.createdAt).localeCompare(String(y.createdAt)));
    let cursor = now;
    ordered.forEach((j, i) => {
      const est = estimateMs(jobs, j);
      let start = null, end = null;
      if (j.state === 'running') {
        start = Date.parse(j.startedAt) || now;
        end = est != null ? Math.max(now, start + est) : null;
      } else if (cursor != null) {
        start = cursor;
        end = est != null ? start + est : null;
      }
      cursor = end;
      active.push({ ...j, position: i, estimateMs: est,
        expectedStartAt: start != null ? new Date(start).toISOString() : null,
        expectedEndAt: end != null ? new Date(end).toISOString() : null });
    });
  }
  const recent = jobs.filter(j => j.state === 'done' && now - (Date.parse(j.endedAt) || 0) < RECENT_MS)
    .sort((x, y) => String(y.endedAt).localeCompare(String(x.endedAt)));
  return { active, recent };
}

/** Relaunches d'office of a job whose runner died without a verdict (restart, kill, crash). */
export const MAX_RELAUNCHES = 2;

/**
 * 2026-11-27 (chef): the prod restart of 08:15 killed v-20261127T072114-1909ed six seconds
 * after its command started, and nothing relaunched it. A job still active whose runner is
 * gone is relaunched (same id, same command), at most MAX_RELAUNCHES times (pure).
 * → {relaunch: true} | {relaunch: false, why, runnerAlive?}
 */
export function relaunchDecision(job, { alive = pidAlive } = {}) {
  if (!job) return { relaunch: false, why: 'vérification inconnue' };
  if (job.outcome === 'cancelled') return { relaunch: false, why: 'vérification annulée : jamais relancée d’office' };
  if (!ACTIVE.includes(job.state)) return { relaunch: false, why: `vérification déjà ${job.state === 'done' ? 'terminée' : job.state}` };
  if (job.runnerPid && alive(job.runnerPid)) return { relaunch: false, runnerAlive: true, why: `le lanceur (pid ${job.runnerPid}) tourne encore : il rendra compte lui-même` };
  const n = Number(job.relaunches) || 0;
  if (n >= MAX_RELAUNCHES) return { relaunch: false, why: `déjà relancée ${n} fois d’office : plus de relance automatique` };
  return { relaunch: true };
}

/**
 * 2026-11-27 (chef): the deliberately red test of the PAUSED run p-20261127T160005-692c51, left
 * uncommitted in the main checkout, made the verification of 0.219.5 red. A verification of the
 * main checkout while its latest run is paused there with uncommitted files would test them (and
 * `git add -A` would commit them): it is refused with that reason, never a false red. Pure.
 *   pausedRun: lanes.pausedPipelineRuns(…).find(lane 0) | null ; dirty: uncommitted files (porcelain lines)
 * → null | the reason (French: read by the musician and the chef)
 */
export function pausedRunRefusal({ pausedRun, dirty = [] }) {
  if (!pausedRun?.run || !dirty.length) return null;
  const names = dirty.slice(0, 5).map(l => String(l).slice(3)).join(', ');
  return `l’exécution ${pausedRun.run} est en pause dans la copie principale et y laisse ${dirty.length} fichier(s) non commité(s) (${names}${dirty.length > 5 ? '…' : ''}) : ` +
    'la vérification les testerait (faux rouge) et le commit les emporterait avec ton travail — vérification refusée. ' +
    'Attends la fin ou la clôture de cette exécution (réponse à sa pause), ou fais ce travail dans un couloir.';
}

/** Loads the check (async import of the engine), returns it sync: (cwd) → reason | null (reads run.json and git). */
export async function loadPausedCheck(root, project) {
  const { uncommittedFiles } = await import('./pipeline-engine.mjs');
  return (cwd) => {
    const pausedRun = pausedPipelineRuns(path.join(root, 'logs'), project).find(c => c.lane === 0) || null;
    return pausedRun ? pausedRunRefusal({ pausedRun, dirty: uncommittedFiles(cwd) }) : null;
  };
}

/**
 * The stale-test review of a delivery (delivery-stale-review.mjs), loaded by the detached runner
 * only: server.js imports this module for its queue view and never runs a review, so the review
 * and the non-regression tooling it uses stay out of the server's module graph.
 */
const loadDeliveryReview = () => import(new URL('./delivery-stale-review.mjs', import.meta.url).href);

/** Model of the stale-test review (case dev.relecture-tests), resolved by the engine's own rule. */
export async function loadReviewModel(root) {
  const [{ resolveCase }, { reviewModel }] = await Promise.all([import('./pipeline-engine.mjs'), loadDeliveryReview()]);
  let routing = null;
  try { routing = JSON.parse(fs.readFileSync(path.join(root, 'model-routing.json'), 'utf8')); } catch { /* no file: the step's default */ }
  return reviewModel(routing, resolveCase);
}

/** Commit after the verification? → {commit, why}. */
export function decideCommit(job, { ok, fpBefore, fpAfter }) {
  if (!job.commit) return { commit: false, why: 'aucun commit demandé' };
  if (!ok) return { commit: false, why: 'vérification rouge : rien n’est commité' };
  if (job.lane) return { commit: false, why: 'copie de couloir : la fin de son tour intègre la branche, le commit reste au musicien' };
  if (!fpBefore || !fpAfter) return { commit: false, why: 'contenu illisible (git) : rien n’est commité' };
  if (fpBefore !== fpAfter) return { commit: false, why: 'contenu modifié pendant la vérification : résultat périmé, rien n’est commité' };
  return { commit: true, why: 'vérification verte sur le contenu lancé' };
}

const OUTCOME_TEXT = { ok: 'VERTE', ko: 'ROUGE', timeout: 'ARRÊTÉE À SON DÉLAI', error: 'EN ERREUR', refused: 'REFUSÉE (non lancée)', cancelled: 'ANNULÉE' };

/** Stable code of a finished job (failure-codes.json), or null: green, or unknown cause. */
export function jobCode(job) {
  if (commitStuck(job)) return /périm/.test(job.commitResult?.why || '') ? 'CONTENT_CHANGED' : 'COMMIT_REFUSED';
  if (job.outcome === 'ok' || job.outcome === 'cancelled') return null;
  // 'error' covers both a job stopped without account and a launcher that could not start it.
  if (job.outcome === 'error') return job.interrupted ? 'VERIFY_INTERRUPTED' : 'VERIFY_LAUNCH_FAILED';
  if (isTempDirBusy(job.tail)) return 'TEMP_DIR_BUSY';
  return codeFor('verify', job.outcome);
}

/** The wake message (French: read by the musician / the chef and shown to the user). */
export function wakeText(job) {
  const lines = [`[VÉRIFICATION TERMINÉE ${job.id}] ${job.label || job.command} — ${OUTCOME_TEXT[job.outcome] || job.outcome}` +
    `${job.durationMs ? ` en ${Math.max(1, Math.round(job.durationMs / 60_000))} min` : ''} (code ${job.code ?? '—'}).`];
  const code = jobCode(job);
  if (code) lines.push(codeHead(code));
  lines.push(`Commande : ${job.command}`);
  lines.push(`Dossier : ${job.cwd}`);
  const sr = job.staleReview;
  if (sr?.trial && !sr.trial.ok) lines.push(`Tests invalidés par le changement, ROUGES à l’essai avant la vérification : ${(sr.trial.failing.length ? sr.trial.failing : sr.trial.files).join(', ')}.` +
    `${sr.listed?.length ? ` Relecture : ${sr.listed.map(x => `${x.test} (${x.raison})`).join(' ; ')}.` : ''} Corrige-les (ou justifie leur suppression dans le CHANGELOG), puis relance la vérification.`);
  else if (sr?.ran) lines.push(`Relecture des tests avant la vérification : ${sr.listed?.length || 0} signalé(s), ${sr.readers?.length || 0} lecteur(s), essai ${sr.trial ? (sr.trial.ok ? 'vert' : 'rouge') : 'non lancé'}${sr.reviewWhy ? ` (relecture IA non faite : ${sr.reviewWhy})` : ''}.`);
  if (job.commitResult) lines.push(job.commitResult.ok ? `Commit fait par l’orchestrateur : ${job.commitResult.sha} « ${job.commit} ».`
    : `Commit NON fait : ${job.commitResult.why}`);
  if (job.tail) lines.push('', 'Fin de la sortie :', '```', job.tail, '```');
  lines.push('', `Sortie complète : ${job.logFile}`);
  lines.push(commitStuck(job)
    ? 'Le commit automatique n’a PAS été fait : la copie principale reste modifiée et retient la file du projet. Regarde ce qui a changé depuis le début de la vérification (git status, git diff) ; si c’est anodin, relance seulement les suites concernées puis commite toi-même, sinon relance la vérification.'
    : job.outcome === 'refused'
    ? `Vérification NON lancée : ${job.why} Ce n’est pas un échec de ton travail.`
    : job.outcome === 'ok'
    ? (job.commit ? 'Reprends la suite de ta tâche (ne relance pas cette vérification).' : 'Reprends la suite de ta tâche : la vérification est verte, ne la relance pas.')
    : 'Corrige la cause, puis relance la vérification avec verify-job.mjs (jamais une boucle d’attente).');
  return lines.join('\n');
}

/** Green verification whose requested commit was refused: the main copy stays modified (and holds the project's queue). */
export function commitStuck(job) {
  return job.outcome === 'ok' && !!job.commit && !job.lane && job.commitResult?.ok === false;
}

/** Who is woken: the requested one, plus the musician whenever its copy is left stuck (only it can settle it). */
export function wakeTargets(job) {
  const asked = job.wake === 'none' ? [] : [job.wake];
  return commitStuck(job) && !asked.includes('musician') ? [...asked, 'musician'] : asked;
}

/**
 * 0.217.0 — the closure of the recorded process (scripts/bg-processes.mjs): ONE end
 * notice for the user's thread, the chef (woken) and the musician. A green
 * verification whose commit was refused is said « périmé » / « refusé », never
 * « réussi », and wakes the musician (its copy holds the project's queue).
 */
export function verifyClosure(job) {
  const stuck = commitStuck(job);
  const outcome = stuck ? (/périm/.test(job.commitResult?.why || '') ? 'stale' : 'refused')
    : job.outcome === 'ok' ? 'ok' : job.outcome === 'timeout' ? 'timeout' : job.outcome === 'refused' ? 'refused' : 'failed';
  const cause = stuck ? `vérification VERTE mais commit automatique NON fait : ${job.commitResult.why}`
    : job.outcome === 'ok' ? `vérification verte${job.commitResult?.ok ? `, commit ${job.commitResult.sha} fait par l’orchestrateur` : ''}`
    : job.outcome === 'timeout' ? `arrêtée à son délai (${job.timeoutMin} min) sans verdict`
    : job.outcome === 'refused' ? `vérification refusée, non lancée : ${job.why}`
    : `vérification ${OUTCOME_TEXT[job.outcome] || job.outcome} (code ${job.code ?? '—'})`;
  const next = stuck ? 'la copie principale reste modifiée et retient la file du projet : regarder ce qui a changé depuis le début de la vérification, puis commiter soi-même ou relancer la vérification'
    : job.outcome === 'ok' ? 'reprendre la suite de la tâche (ne pas relancer cette vérification)'
    : job.outcome === 'refused' ? 'attendre la fin ou la clôture de l’exécution en pause (ou travailler dans un couloir), puis relancer la vérification'
    : 'corriger la cause, puis relancer la vérification avec verify-job.mjs';
  const code = jobCode(job);
  // 2026-11-28 (chef-wake-triage.mjs): green, nothing stuck, and the chef is not the one who carries on ⇒
  // its notice waits in the chef's digest instead of waking it (the musician, woken, continues the task).
  const chefDigest = outcome === 'ok' && job.wake !== 'chef' ? 'verification-verte' : null;
  return { outcome, cause: code && FAILURE_CODES[code] ? `${code} — ${cause}` : cause, next, details: wakeText(job), musician: job.wake === 'musician' || stuck ? 'wake' : 'line', ...(chefDigest ? { chefDigest } : {}) };
}

/**
 * argv of the musician's wake turn (dispatch.mjs). 2026-11-27: never queued behind its tasks —
 * the text waits in scripts/pending-notices.mjs and the turn (main session) takes it at its
 * start; busy, or already taken by another turn ⇒ no turn (the next one receives it).
 */
export function wakeArgs(job, { dispatchPath, enforced = false }) {
  const args = [dispatchPath, job.project, 'Réveil pour l’avis de fin de ta vérification détachée (ci-dessous).', '--source', 'verification', '--resume-session', '--lane', '0', '--pending-notices-only'];
  if (job.callback) args.push('--callback', job.callback);
  // A project in service only runs ordinary turns « hors pipeline »: the launching turn was one.
  if (enforced) args.push('--hors-pipeline', `réveil après la vérification ${job.id}`);
  return args;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export function readJob(root, id) {
  if (!JOB_ID_RE.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(jobFile(root, id), 'utf8')); } catch { return null; }
}
export function writeJob(root, job) {
  fs.mkdirSync(jobsDir(root), { recursive: true });
  writeFileAtomic(jobFile(root, job.id), JSON.stringify(job, null, 2));
  return job;
}
const pidAlive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Every job; an active one whose runner died (after it started) is shown `interrupted` (nothing written). */
export function readJobs(root, { alive = pidAlive, now = Date.now() } = {}) {
  let names = [];
  try { names = fs.readdirSync(jobsDir(root)).filter(f => /^v-.*\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of names) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(jobsDir(root), f), 'utf8')); } catch { continue; }
    // A runner not yet started (launch just written) is given 2 min.
    const started = j.runnerPid || now - (Date.parse(j.createdAt) || 0) > 120_000;
    if (ACTIVE.includes(j.state) && started && !alive(j.runnerPid)) j = { ...j, state: 'done', outcome: 'error', interrupted: true, why: 'processus de vérification arrêté sans bilan' };
    out.push(j);
  }
  return out.sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)));
}

/** Removes the oldest finished jobs beyond KEEP_DONE (their .log with them). */
export function prune(root, keep = KEEP_DONE) {
  const done = readJobs(root, { alive: () => true }).filter(j => j.state === 'done')
    .sort((x, y) => String(y.endedAt).localeCompare(String(x.endedAt)));
  for (const j of done.slice(keep)) {
    for (const f of [jobFile(root, j.id), jobLog(root, j.id)]) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
  }
}

function readConfig(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')); } catch { return { projects: [] }; }
}
function enforcedProject(root, project) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(root, 'model-routing.json'), 'utf8'));
    return (r.enforcement?.projects || []).includes(project);
  } catch { return false; }
}
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function mainCheckout(cwd) {
  const r = gitSync(['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const common = r.status === 0 ? String(r.stdout).trim() : '';
  return common && path.basename(common) === '.git' ? path.dirname(common) : path.resolve(cwd);
}

// ---------------------------------------------------------------------------
// launch
// ---------------------------------------------------------------------------

/**
 * Starts `node verify-job.mjs run <id>` outside the turn's process tree, through THE
 * launch of background processes (launchDetached: recorded, supervised by bg-run.mjs,
 * Win32_Process Create): its end always produces the end notice (0.217.0).
 */
export function startRunner(root, id, { env = process.env } = {}) {
  if (env.ORCH_VERIFY_JOB_LAUNCH_LOG) { // tests: record instead of a real detached process
    fs.appendFileSync(env.ORCH_VERIFY_JOB_LAUNCH_LOG, JSON.stringify({ root, id }) + '\n');
    return { ok: true, out: 'test' };
  }
  const job = readJob(root, id) || { project: 'orchestrateur', timeoutMin: DEFAULT_TIMEOUT_MIN };
  try {
    const r = launchDetached(root, {
      kind: 'verify-job', project: job.project, label: job.label || job.command, ref: id,
      args: ['run', id, '--root', root], callback: job.callback || null, wakeSource: 'verification',
      musician: job.wake === 'musician' ? 'wake' : 'line', deadlineMin: (job.timeoutMin || DEFAULT_TIMEOUT_MIN) + 6 * 60,
      launcher: job.launcher || null,
    }, { env });
    if (r.ok) { try { writeJob(root, { ...readJob(root, id), bgId: r.entry.id }); } catch { /* display only */ } }
    return { ok: r.ok, out: r.out };
  } catch (e) { return { ok: false, out: e.message }; }
}

/**
 * The register of background processes (bg-run.mjs at the runner's exit without a report, or
 * the safety net for a dead supervisor) asks what to do with an interrupted job: relaunch it
 * and close the old record quietly (the relaunched run reports itself), or null (ordinary
 * closure: the notice says it ended without a report). → closure | null
 */
export function recoverInterrupted(root, entry, closure, { start = startRunner, env = process.env, now = Date.now(), alive = pidAlive } = {}) {
  const job = entry?.ref ? readJob(root, entry.ref) : null;
  if (!job || (job.bgId && job.bgId !== entry.id)) return null;
  // Cancelled on purpose (cancelJob): its killed runner is never relaunched, its record closes quietly.
  if (job.outcome === 'cancelled') return cancelledClosure(job);
  const d = relaunchDecision(job, { alive });
  if (d.runnerAlive) return { outcome: 'silent', quiet: true, musician: 'none', cause: `superviseur arrêté ; ${d.why}` };
  if (!d.relaunch) {
    if (ACTIVE.includes(job.state)) writeJob(root, { ...job, state: 'done', outcome: 'error', interrupted: true, why: `interrompue sans bilan (${closure?.cause || 'cause inconnue'}) ; ${d.why}`, endedAt: new Date(now).toISOString() });
    return null;
  }
  const at = new Date(now).toISOString();
  const { runnerPid: _p, startedAt: _s, waitingFor: _w, fingerprintAtStart: _f, ...rest } = job;
  const relaunches = (Number(job.relaunches) || 0) + 1;
  writeJob(root, { ...rest, state: 'queued', relaunches,
    interruptions: [...(job.interruptions || []), { at, state: job.state, bgId: entry.id, cause: closure?.cause || null }] });
  const s = start(root, job.id, { env });
  if (!s.ok) {
    writeJob(root, { ...readJob(root, job.id), state: 'done', outcome: 'error', why: `relance d’office impossible : ${s.out}`, endedAt: at });
    return null;
  }
  return { outcome: 'silent', quiet: true, musician: 'none',
    cause: `interrompue sans bilan (${closure?.cause || 'cause inconnue'}) : relancée d’office (${relaunches}/${MAX_RELAUNCHES}), même vérification ${job.id}`,
    next: 'rien : la vérification relancée rendra compte elle-même' };
}

/** Quiet closure of the record of a cancelled job: whoever cancelled it already knows. */
function cancelledClosure(job) {
  return { outcome: 'silent', quiet: true, musician: 'none',
    cause: `annulée${job.cancel?.by ? ` par ${job.cancel.by}` : ''} : ${job.cancel?.reason || 'sans raison donnée'}`,
    next: 'rien : vérification annulée, jamais relancée d’office' };
}

/**
 * 2026-11-29 (chef): `cancel <id> [--reason …]` — a verification that must not go on (wrong
 * command, superseded content) is closed `cancelled` with its reason, its runner and what descends
 * from it are killed (killProvenTree, only the pid recorded as ours), and recoverInterrupted never
 * relaunches it. The job is written BEFORE the kill (the supervisor may ask recoverInterrupted as
 * soon as the runner dies) and again after it (a save of the dying runner may have overwritten it).
 * → {ok, job, killed} | {ok:false, code, error}
 */
export function cancelJob(root, id, { reason = '', by = null, now = Date.now(), alive = pidAlive, kill = killProvenTree } = {}) {
  const job = readJob(root, id);
  if (!job) return { ok: false, code: 2, error: `vérification inconnue : ${id}` };
  if (!ACTIVE.includes(job.state)) return { ok: false, code: 3, error: `vérification ${id} déjà terminée (${OUTCOME_TEXT[job.outcome] || job.outcome || job.state}) : rien à annuler` };
  const at = new Date(now).toISOString();
  const why = String(reason || '').trim().slice(0, 500) || 'sans raison donnée';
  const cancel = { at, by: by || 'ligne de commande', reason: why, state: job.state };
  const closed = { state: 'done', outcome: 'cancelled', why: `annulée : ${why}`, endedAt: at, cancel };
  writeJob(root, { ...job, ...closed });
  let killed = [];
  if (job.runnerPid && alive(job.runnerPid)) {
    const since = Date.parse(job.runnerSince || job.startedAt || '');
    try { killed = kill(job.runnerPid, { notAfter: Number.isFinite(since) ? since : now }) || []; } catch { killed = []; }
  }
  const final = writeJob(root, { ...(readJob(root, id) || job), ...closed, cancel: { ...cancel, killed } });
  return { ok: true, job: final, killed };
}

/** `cancel` argv → {id, reason} | {error}. */
export function parseCancelArgs(argv) {
  const out = { id: null, reason: '' };
  for (let i = 0; i < argv.length; i++) {
    const o = argv[i];
    if (o === '--reason') { if (i + 1 >= argv.length) return { error: '--reason exige une valeur' }; out.reason = argv[++i]; continue; }
    if (o.startsWith('--')) return { error: `option inconnue ${o}` };
    if (out.id) return { error: `argument en trop « ${o} »` };
    out.id = o;
  }
  if (!out.id) return { error: 'identifiant absent (v-AAAAMMJJTHHMMSS-xxxxxx)' };
  if (!JOB_ID_RE.test(out.id)) return { error: `identifiant invalide : « ${out.id} »` };
  return out;
}

/** → {ok, job} | {ok:false, code, error}. */
export function launchJob(root, opts, { env = process.env, now = Date.now(), start = startRunner, fingerprint, pausedCheck = null } = {}) {
  const proj = (readConfig(root).projects || []).find(p => p.name === opts.project);
  if (!proj) return { ok: false, code: 64, error: `projet inconnu de config.json : « ${opts.project} »` };
  if (proj.name === (readConfig(root).conductor || 'chef')) return { ok: false, code: 64, error: 'le chef ne lance pas de vérification' };
  // The real config.json describes projects with `path` only (`cwd` is a legacy alias).
  const projDir = proj.path || proj.cwd;
  if (!projDir) return { ok: false, code: 66, error: `projet sans dossier dans config.json : « ${proj.name} »` };
  // 2026-11-27 (chef): a lane turn that launched without --cwd verified the MAIN copy, i.e. lane 0's work.
  const turnLane = turnLaneDir(root, proj, env);
  const cwd = path.resolve(opts.cwd || turnLane?.dir || projDir);
  if (turnLane && !samePath(cwd, turnLane.dir)) return { ok: false, code: 64, error: `ce tour travaille dans le couloir ${turnLane.k} (${turnLane.dir}) : la vérification vise ce dossier, pas ${cwd}` };
  if (!fs.existsSync(cwd)) return { ok: false, code: 66, error: `dossier introuvable : ${cwd}` };
  const main = mainCheckout(cwd);
  // Only the project's own checkout or one of its lanes (validated paths only).
  if (!samePath(main, projDir) && !samePath(cwd, projDir)) return { ok: false, code: 64, error: `${cwd} n’est ni la copie de ${proj.name} ni un de ses couloirs` };
  const lane = !samePath(cwd, main);
  if (lane && opts.commit) return { ok: false, code: 64, error: 'copie de couloir : --commit refusé (la fin du tour intègre la branche ; commite toi-même, puis lance la vérification sans --commit)' };
  const paused = !lane && pausedCheck ? pausedCheck(cwd) : null;
  if (paused) return { ok: false, code: 75, error: paused };
  const fp = (fingerprint || defaultFingerprint)(cwd);
  const id = newJobId(now);
  const job = writeJob(root, {
    id, project: proj.name, cwd, lane, label: opts.label || '', command: opts.command, commit: opts.commit || null,
    // Without --callback, the launching turn's own one (2026-11-26).
    wake: opts.wake, callback: opts.callback || env.ORCH_TURN_CALLBACK || null, full: !!opts.full, timeoutMin: opts.timeoutMin,
    launcher: { turn: env.ORCH_TURN_ID || null, project: env.ORCH_TURN_PROJECT || null },
    unitDelivery: env.ORCH_UNIT_DELIVERY === '1' && !opts.full,
    fingerprint: fp || null, state: 'queued', createdAt: new Date(now).toISOString(), logFile: jobLog(root, id),
  });
  const s = start(root, id, { env });
  if (!s.ok) {
    writeJob(root, { ...job, state: 'done', outcome: 'error', why: `lancement détaché impossible : ${s.out}`, endedAt: new Date().toISOString() });
    return { ok: false, code: 70, error: `lancement détaché impossible : ${s.out}` };
  }
  return { ok: true, job };
}

/** The lane of the launching turn (dispatch.mjs sets ORCH_TURN_LANE ≥ 1 for the same project) → {k, dir} | null. */
export function turnLaneDir(root, proj, env = process.env) {
  const k = Number(env.ORCH_TURN_LANE);
  if (!Number.isInteger(k) || k < 1 || env.ORCH_TURN_PROJECT !== proj.name) return null;
  return { k, dir: path.resolve(laneDir(root, proj, k)) };
}

function defaultFingerprint(cwd) {
  try { return contentFingerprint(cwd); } catch { return null; }
}

// ---------------------------------------------------------------------------
// run (the detached runner)
// ---------------------------------------------------------------------------

/**
 * Runs job `id` to its end. Injectable for the tests: lock (fn) => result,
 * runCommand (opts) => {ok, code, out, ms, timedOut}, fingerprint (cwd),
 * commit (job) => {ok, sha?, why?}, wake (job) => {ok, how}.
 */
export async function runJob(root, id, deps = {}) {
  let job = readJob(root, id);
  if (!job) return { ok: false, error: `vérification inconnue : ${id}` };
  if (job.state !== 'queued') return { ok: false, error: `vérification ${id} déjà ${job.state}` };
  const save = (patch) => { job = writeJob(root, { ...job, ...patch }); return job; };
  // runnerSince: the pid is ours at that time (cancelJob never kills a later process reusing it).
  save({ state: 'waiting', runnerPid: process.pid, runnerSince: new Date().toISOString() });
  const lock = deps.lock || ((fn) => lockedSuiteRun({ root, cwd: job.cwd, who: `verify-job ${job.id} (${job.project})`, key: `verify-job:${job.id}`, full: job.full,
    onWait: (text) => { try { save({ waitingFor: text }); } catch { /* display only */ } } }, fn));
  const runCommand = deps.runCommand || runTestCommandSync;
  const fingerprint = deps.fingerprint || defaultFingerprint;
  let pausedCheck = () => null;
  if (!job.lane) { try { pausedCheck = deps.pausedCheck || await loadPausedCheck(root, job.project); } catch { /* unreadable engine: no check */ } }
  // 0.223.0: a delivery (--commit, main checkout) gets the stale-test review of the pipelines first.
  const delivery = !!job.commit && !job.lane;
  let reviewModelOf = null, review = null;
  if (delivery) {
    try { review = await loadDeliveryReview(); } catch (e) { review = { loadError: e.message }; }
    try { reviewModelOf = deps.reviewModel !== undefined ? deps.reviewModel : await loadReviewModel(root); } catch { reviewModelOf = null; }
  }
  let r;
  try {
    r = lock(({ heldKey } = {}) => {
      // Checked when the command really starts: a run may have paused while this job waited.
      const refused = pausedCheck(job.cwd);
      if (refused) return { ok: false, code: null, ms: 0, timedOut: false, out: `[verify-job] ${refused}`, refused };
      // The content tested is the one found when the command really starts, not at launch: the
      // job may wait a long time for the suite lock, and the launching turn's end may regenerate
      // the test list meanwhile (2026-11-26: v0.215.0 refused as stale after 95 min of waiting).
      // The test list is regenerated BEFORE the command: a check that reads it (_test_test_catalog.mjs)
      // must never go red only because a new suite was not listed yet; `git add -A` commits it.
      // Only for a job that commits: a job without --commit never writes into the copy.
      if (job.commit) (deps.refreshList || refreshTestList)(job.cwd);
      const fpStart = job.commit ? fingerprint(job.cwd) : null;
      save({ state: 'running', startedAt: new Date().toISOString(), waitingFor: null, ...(job.commit ? { fingerprintAtStart: fpStart } : {}) });
      // The runner starts through Win32_Process Create: it never inherits the launching turn's env,
      // so the turn's « targeted never falls back to the full run » (0.142.0) is carried by the job.
      const env = { ...process.env, ...(heldKey ? { ORCH_SUITE_LOCK_HELD: heldKey } : {}), ORCH_REGRESS_LAUNCHER: `verify-job ${job.project}`,
        ...(job.unitDelivery ? { ORCH_UNIT_DELIVERY: '1' } : {}) };
      let preface = '', reviewMs = 0;
      if (delivery) {
        const t0 = Date.now();
        let sr;
        try {
          if (!deps.staleReview && review.loadError) throw new Error(`module illisible : ${review.loadError}`);
          sr = (deps.staleReview || review.deliveryStaleReview)({ cwd: job.cwd, model: reviewModelOf, jobId: job.id, env });
        } catch (e) { sr = { ran: false, listed: [], readers: [], trial: null, lines: [`=== Relecture des tests avant la vérification de livraison : en erreur (${e.message}) — la vérification continue`] }; }
        reviewMs = Date.now() - t0;
        save({ staleReview: review.reviewSummary ? review.reviewSummary(sr) : { ran: !!sr.ran } });
        preface = `${sr.lines.join('\n')}\n\n`;
        // A red trial of the tests the change invalidates stops the delivery here: nothing to commit.
        if (sr.trial && !sr.trial.ok) return { ok: false, code: sr.trial.code ?? 1, ms: reviewMs, timedOut: false, out: `${preface}${sr.trial.out}\n\n${sr.lines[sr.lines.length - 1]}`, staleRed: true };
      }
      const res = runCommand({ cwd: job.cwd, command: job.command, shell: true, env, timeoutMs: job.timeoutMin * 60_000, keep: 200_000 });
      return { ok: !!res.ok, code: res.code ?? null, ms: (res.ms || 0) + reviewMs, timedOut: !!res.timedOut, out: `${preface}${String(res.out || '')}` };
    });
  } catch (e) {
    r = { ok: false, code: null, ms: 0, timedOut: false, out: `erreur du lanceur : ${e.message}`, error: true };
  }
  try { fs.writeFileSync(jobLog(root, job.id), r.out); } catch { /* the tail stays in the job */ }
  const outcome = r.error ? 'error' : r.refused ? 'refused' : r.ok ? 'ok' : r.timedOut ? 'timeout' : 'ko';
  const tail = r.out.split(/\r?\n/).filter(l => l.trim()).slice(-25).join('\n').slice(-3000);
  save({ outcome, code: r.code, durationMs: r.ms, tail, ...(r.refused ? { why: r.refused } : {}) });
  const d = decideCommit(job, { ok: outcome === 'ok', fpBefore: job.fingerprintAtStart !== undefined ? job.fingerprintAtStart : job.fingerprint, fpAfter: job.commit ? fingerprint(job.cwd) : null });
  if (job.commit) {
    const c = r.refused ? { ok: false, why: `vérification refusée : ${r.refused}` } : d.commit ? (deps.commit || commitWork)(job) : { ok: false, why: d.why };
    save({ commitResult: c });
  }
  save({ state: 'done', endedAt: new Date().toISOString() });
  // 0.217.0: supervised by bg-run.mjs (always, in production) ⇒ the end notice of the
  // register does the wakes, the same way for every background process.
  if (!deps.wake && reportEnd(verifyClosure(job), { env: deps.env || process.env })) {
    save({ woke: { ok: true, how: 'avis de fin du registre des processus de fond (fil, chef réveillé, musicien)' } });
    try { prune(root); } catch { /* housekeeping */ }
    return { ok: true, job };
  }
  let w = { ok: true, how: 'aucun réveil demandé' };
  const woken = [];
  for (const target of wakeTargets(job)) {
    let one;
    try { one = await (deps.wake || wakeUp)(root, { ...job, wake: target }); } catch (e) { one = { ok: false, how: e.message }; }
    woken.push(one);
  }
  if (woken.length) w = { ok: woken.every(x => x.ok), how: woken.map(x => x.how).join(' ; ') };
  save({ woke: w });
  try { prune(root); } catch { /* housekeeping */ }
  return { ok: true, job };
}

/**
 * Paths a staged change records as a gitlink (mode 160000) — pure, from `git diff --cached --raw`.
 * An agent worktree left under the checkout was committed that way by 0.226.2; no copy at the tag
 * can reproduce it, so its release check never matched the tag's tree.
 */
export function nestedRepos(raw) {
  return String(raw || '').split(/\r?\n/)
    .map(l => /^:\d{6} 160000 \S+ \S+ [AM]\t(.+)$/.exec(l))
    .filter(Boolean).map(m => m[1]);
}

/** `git add -A` + `git commit` (hooks run). → {ok, sha?, why?}. */
export function commitWork(job) {
  const add = gitSync(['-C', job.cwd, 'add', '-A'], { encoding: 'utf8' });
  if (add.status !== 0) return { ok: false, why: `git add : ${String(add.stderr || add.stdout).trim().slice(0, 500)}` };
  const st = gitSync(['-C', job.cwd, 'diff', '--cached', '--quiet'], { encoding: 'utf8' });
  if (st.status === 0) return { ok: false, why: 'rien à commiter (tout est déjà commité)' };
  const links = nestedRepos(gitSync(['-C', job.cwd, 'diff', '--cached', '--raw', '--no-abbrev', '--diff-filter=AM'], { encoding: 'utf8' }).stdout);
  if (links.length) return { ok: false, why: `dépôt git imbriqué ajouté (${links.join(', ')}) : jamais commité d’office — l’ignorer (.gitignore) ou le retirer, puis relancer` };
  const c = gitSync(['-C', job.cwd, 'commit', '-m', job.commit], { encoding: 'utf8' });
  if (c.status !== 0) return { ok: false, why: `commit refusé : ${String(c.stderr || c.stdout).trim().split(/\r?\n/).slice(-12).join(' | ').slice(0, 1500)}` };
  const h = gitSync(['-C', job.cwd, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return { ok: true, sha: String(h.stdout).trim() };
}

async function wakeUp(root, job) {
  if (job.wake === 'chef') {
    const { postNotifyOrSpool } = await import('./notify-spool.mjs');
    const conductor = readConfig(root).conductor || 'chef';
    const r = await postNotifyOrSpool({ root, payload: { project: conductor, text: wakeText(job), source: job.project, about: job.project, event: `verify:${job.id}` } });
    return { ok: !!(r.delivered || r.spooled), how: r.delivered ? 'chef prévenu' : r.spooled ? 'message au chef mis en attente (serveur indisponible)' : `chef non prévenu : HTTP ${r.status}` };
  }
  const { addNotice } = await import('./pending-notices.mjs');
  addNotice(path.join(root, 'logs'), job.project, { id: job.id, text: wakeText(job), source: 'verification', callback: job.callback || null });
  const args = wakeArgs(job, { dispatchPath: path.join(root, 'scripts', 'dispatch.mjs'), enforced: enforcedProject(root, job.project) });
  const env = { ...process.env };
  for (const k of ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_TURN_ID', 'ORCH_STEP_TOKEN', 'ORCH_TURN_CALLBACK', 'ORCH_REQUEST_ID', 'ORCH_SUITE_LOCK_HELD', 'ORCH_FOLDER_LOCK_HELD', 'ANTHROPIC_API_KEY']) delete env[k];
  // Detached: the musician's turn outlives this runner.
  const c = spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
  return { ok: true, how: `musicien réveillé (dispatch, pid ${c.pid})` };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function when(iso) { const t = Date.parse(iso || ''); return t ? new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—'; }

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv.shift();
  let root = process.env.ORCH_VERIFY_ROOT || ORCH_ROOT;
  // --root: given to the detached runner (never part of a launched command, which follows « -- »).
  const ri = argv.indexOf('--root'), dd = argv.indexOf('--');
  if (ri !== -1 && (dd === -1 || ri < dd) && argv[ri + 1]) { root = path.resolve(argv[ri + 1]); argv.splice(ri, 2); }
  if (cmd === 'launch') {
    const o = parseLaunchArgs(argv);
    if (o.error) { console.error(`[verify-job] ${o.error}`); process.exit(64); }
    // Loaded only when the main checkout has a paused run (the engine is heavy to import).
    const pausedRun = pausedPipelineRuns(path.join(root, 'logs'), o.project).find(c => c.lane === 0);
    const r = launchJob(root, o, { pausedCheck: pausedRun ? await loadPausedCheck(root, o.project) : null });
    if (!r.ok) { console.error(`[verify-job] ${r.error}`); process.exit(r.code); }
    const who = o.wake === 'musician' ? `${o.project} (nouveau tour, même session)` : o.wake === 'chef' ? 'le chef' : 'personne';
    console.log(`[verify-job] ${r.job.id} lancée, détachée${r.job.lane ? ' (couloir)' : ''} : ${o.command}`);
    console.log(`[verify-job] à la fin : ${o.commit ? `commit « ${o.commit} » si verte et contenu inchangé, puis ` : ''}réveil de ${who}.`);
    console.log('[verify-job] TERMINE TON TOUR MAINTENANT : n’attends pas (ni sleep, ni Monitor, ni boucle).');
    return;
  }
  if (cmd === 'run') {
    const r = await runJob(root, argv[0]);
    if (!r.ok) { console.error(`[verify-job] ${r.error}`); process.exit(65); }
    return;
  }
  if (cmd === 'list') {
    const v = queueView(readJobs(root));
    if (argv.includes('--json')) { console.log(JSON.stringify(v, null, 2)); return; }
    if (!v.active.length && !v.recent.length) { console.log('Aucune vérification en cours ni récente.'); return; }
    for (const j of v.active) console.log(`${j.id}  ${j.project}  ${j.state === 'running' ? 'EN COURS' : `EN ATTENTE (n° ${j.position})`}  début ${when(j.state === 'running' ? j.startedAt : j.expectedStartAt)}  fin prévue ${when(j.expectedEndAt)}  ${j.label || j.command}`);
    for (const j of v.recent) console.log(`${j.id}  ${j.project}  ${OUTCOME_TEXT[j.outcome] || j.outcome}  ${when(j.endedAt)}  ${j.label || j.command}`);
    return;
  }
  if (cmd === 'cancel') {
    const o = parseCancelArgs(argv);
    if (o.error) { console.error(`[verify-job] ${o.error}`); process.exit(64); }
    const r = cancelJob(root, o.id, { reason: o.reason, by: process.env.ORCH_TURN_PROJECT || null });
    if (!r.ok) { console.error(`[verify-job] ${r.error}`); process.exit(r.code); }
    console.log(`[verify-job] ${o.id} annulée (${r.job.project}) : ${r.job.cancel.reason}`);
    console.log(`[verify-job] lanceur : ${r.killed.length ? `arrêté (pid ${r.killed.join(', ')})` : 'aucun processus vivant à arrêter'} ; jamais relancée d’office.`);
    return;
  }
  if (cmd === 'show') {
    const j = readJob(root, argv[0]);
    if (!j) { console.error(`[verify-job] inconnue : ${argv[0]}`); process.exit(2); }
    console.log(JSON.stringify(j, null, 2));
    return;
  }
  console.error('usage: node scripts/verify-job.mjs launch <projet> [--cwd d] [--label t] [--commit "msg"] [--wake musician|chef|none] [--callback p] [--full] [--timeout-min N] -- <commande…> | cancel <id> [--reason "…"] | list [--json] | show <id>');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`[verify-job] ${e.stack || e.message}`); process.exit(70); });
}

