// ============================================================================
// scripts/queue-requeue.mjs — a queued task refused at launch for a passing
// cause is never lost (0.144.0)
// ============================================================================
//
// Defect seen in production (2026-10-23): while a dev pipeline run was PAUSED
// in a musician's main checkout (its files uncommitted), the server drained the
// musician's queue; the head started a new dev run, the engine refused it
// (« modifications non commitées ») and the task was gone from the queue — then
// the next one too. The chef noticed by hand.
//
// User request, verbatim: « Tant qu'une exécution de pipeline d'un projet est en
// pause dans un couloir (copie de travail non propre à cause d'elle), la file de
// ce couloir ne lance PAS sa tête : elle attend la fin (ou la clôture) de
// l'exécution. » and « Une tâche de file refusée au lancement pour une cause
// passagère (copie non propre, couloir occupé) n'est jamais perdue : elle
// reste/revient en tête de file, et le chef est alerté (chefAlerts) si elle est
// refusée pour une cause durable. »
//
// Two halves, both decided by code on facts (run.json, git status), never on
// the request's words:
//   - dispatch.mjs, BEFORE anything is written to the musician's log: a new
//     pipeline run launched from the queue (or with --queue-if-busy) whose lane
//     cannot take it goes back to the queue — at the HEAD when it came from it —
//     with `heldBy` {kind, run?, lane, why, durable};
//   - server.js: a head held by a paused run is not launched while that run is
//     paused; any other hold is retried after a delay or on the musician's next
//     result. A durable hold (tree dirty with no paused run to explain it) is
//     raised to the chef (chef-alerts.mjs, kind `queue`).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gitSync } from './git-run.mjs';
import { isLocalOnly, isFleetNotes } from './pipeline-engine.mjs';

// 'budget' (0.203.0, usage-budget.mjs): postponed to spread heavy work over the
// Claude 5-hour window; waits until its `until`, never released by a result.
// 'verifying' (0.232.0): a detached verification (verify-job.mjs) or a delivery
// uses the main checkout; waits while that job is active, never released by a result.
export const HELD_KINDS = Object.freeze(['paused-run', 'dirty', 'capacity', 'budget', 'verifying']);
const RUN_RE = /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/;
const JOB_RE = /^v-\d{8}T\d{6}-[0-9a-f]{6}$/;
// Retry of a hold that no run explains (tree dirty, every lane busy). Tests: ORCH_QUEUE_HELD_RETRY_MS.
export const RETRY_MS = Object.freeze({ dirty: 10 * 60_000, capacity: 60_000 });

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const one = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// 2026-11-26: an orphaned run (its process died, nobody resumed it) stops
// holding the queue after this long — p-20261126T071231-6088ed held 13 tasks.
export const ORPHAN_HOLD_MAX_MS = 24 * 60 * 60_000;

/**
 * Is this paused run an orphan older than ORPHAN_HOLD_MAX_MS? Accepts a run.json
 * state or a pausedPipelineRuns entry ({pausedLimit, orphanedAt}). Pure.
 */
export function staleOrphan(run, now = Date.now()) {
  if (!run || run.pausedLimit !== 'orphaned') return false;
  const at = Date.parse(run.orphanedAt || run.orphaned?.at || '');
  return Number.isFinite(at) && now - at > ORPHAN_HOLD_MAX_MS;
}

/**
 * Why a NEW pipeline run cannot start in this lane, or null.
 *   lane0Run: the latest main-checkout run of the project if paused ({run, ...}) — lanes.pausedPipelineRuns
 *   dirty:    uncommitted files of the checkout (machine-local files excluded)
 *   needsClean: the chosen pipeline refuses a dirty tree (null = not known yet: before classification)
 * A paused run that left the checkout dirty holds it whatever the pipeline
 * (request 1); a dirty tree nobody explains holds only a pipeline that needs
 * it clean, and is durable.
 */
export function startBlocker({ pausedRun = null, dirty = [], needsClean = null, lane = 0, now = Date.now() }) {
  if (staleOrphan(pausedRun, now)) pausedRun = null;
  // 0.148.0: a paused run holds its lane even when the tree is clean — its last
  // item may be committed (provisional commit of a grouped review, or already
  // delivered) and its answer resumes it right there; a new run started on top
  // of it took the lane and the answer went to the end of the queue (production,
  // p-20261026T054929-0a9af5 / p-20261026T071728-dc2b31).
  if (pausedRun?.run) {
    const where = lane ? `le couloir ${lane}` : 'la copie principale';
    return { kind: 'paused-run', run: pausedRun.run, lane, durable: false, files: dirty.length,
      why: dirty.length
        ? `l’exécution ${pausedRun.run} est en pause dans ${where} et y laisse ${dirty.length} fichier(s) non commité(s) : la tâche attend sa fin ou sa clôture`
        : `l’exécution ${pausedRun.run} est en pause dans ${where} (copie propre, son travail commité y attend sa reprise) : la tâche attend sa fin ou sa clôture` };
  }
  if (!dirty.length) return null;
  if (needsClean) {
    return { kind: 'dirty', lane, durable: true, files: dirty.length,
      why: `${lane ? `le couloir ${lane}` : 'la copie principale'} a ${dirty.length} fichier(s) non commité(s) qu’aucune exécution en pause n’explique (${dirty.slice(0, 4).map(l => l.slice(3)).join(', ')}${dirty.length > 4 ? '…' : ''}) : à commiter ou ranger` };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 0.232.0 — the main checkout is in use by a verification (point 9 of the chef's
// series, 2026-11-30). Defect seen on 2026-11-29: suite 4de969 started from the
// queue while the detached verification of 0.226.0 ran on the main checkout (the
// content changed, the verification was stale), then the « video » rename and
// p-45b163 started between two deliveries. A queued task that would write in the
// main checkout now waits (hold `verifying`, visible with its reason) or takes a
// worktree lane when one is free.
// ---------------------------------------------------------------------------

const VERIFY_ACTIVE = Object.freeze(['queued', 'waiting', 'running']);
// A delivery that just committed still holds the copy this long: its wake (the end
// notice of the musician) takes the main checkout before an ordinary queued task.
export const DELIVERY_WAKE_GRACE_MS = 2 * 60_000;
// Same grace as verify-job.mjs readJobs: a runner not started yet is given 2 min.
const RUNNER_START_GRACE_MS = 120_000;
const pidAlive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * Does this verify-job record use its project's main checkout right now? Pure
 * (`alive` injected). Active (queued, waiting for the suite lock, running) on the
 * main checkout, its runner alive; or a delivery (--commit) that ended less than
 * DELIVERY_WAKE_GRACE_MS ago. A lane's job never holds the main checkout.
 */
export function holdsMainCopy(job, { now = Date.now(), alive = pidAlive } = {}) {
  if (!job || job.lane) return false;
  if (VERIFY_ACTIVE.includes(job.state)) {
    const started = job.runnerPid || now - (Date.parse(job.createdAt || '') || 0) > RUNNER_START_GRACE_MS;
    return !(started && !alive(job.runnerPid));
  }
  if (job.state !== 'done' || !job.commit || job.outcome === 'cancelled') return false;
  const ended = Date.parse(job.endedAt || '');
  return Number.isFinite(ended) && now - ended < DELIVERY_WAKE_GRACE_MS;
}

/**
 * The hold of a queued task that would write in the main checkout of `project`
 * while one of `jobs` uses it, or null. Pure. The job that ends last is named
 * (the task waits for all of them; the drain re-checks at each release).
 */
export function verifyBlocker({ jobs = [], project, now = Date.now(), alive = pidAlive } = {}) {
  const busy = jobs.filter(j => j?.project === project && JOB_RE.test(String(j.id || '')) && holdsMainCopy(j, { now, alive }));
  if (!busy.length) return null;
  const j = busy.find(x => x.state === 'running') || busy.find(x => VERIFY_ACTIVE.includes(x.state)) || busy[0];
  const what = j.commit ? 'la livraison' : 'la vérification détachée';
  const label = j.label ? ` « ${one(j.label, 120)} »` : '';
  const state = j.state === 'running' ? 'en cours' : j.state === 'done' ? 'commitée à l’instant (réveil du musicien d’abord)' : 'en attente de son tour';
  return { kind: 'verifying', job: j.id, lane: 0, durable: false,
    why: `${what} ${j.id}${label} utilise la copie principale (${state}) : la tâche attend sa fin pour ne pas modifier le contenu vérifié${busy.length > 1 ? ` (${busy.length} vérifications)` : ''}` };
}

/**
 * Uncommitted files of a checkout right now (machine-local files excluded, as for
 * the hold itself), or null when git does not answer — never a false « clean ».
 * Used by server.js to release a 'dirty' hold as soon as its tree is clean.
 */
export function treeDirt(dir, { git = gitSync } = {}) {
  const r = git(['-C', dir, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  if (!r || r.status !== 0) return null;
  return String(r.stdout || '').split('\n').filter(l => l.trim() && !isLocalOnly(l.slice(3)) && !isFleetNotes(l.slice(3)));
}

/** Validates a `heldBy` received over HTTP (server.js), or null. */
export function cleanHeldBy(h, now = new Date()) {
  if (!h || typeof h !== 'object' || !HELD_KINDS.includes(h.kind)) return null;
  const out = { kind: h.kind, lane: Number.isInteger(h.lane) && h.lane >= 0 && h.lane <= 9 ? h.lane : 0,
    why: one(h.why), durable: h.durable === true, at: now.toISOString() };
  if (h.kind === 'paused-run') {
    if (typeof h.run !== 'string' || !RUN_RE.test(h.run)) return null;
    out.run = h.run;
  }
  if (h.kind === 'verifying') {
    if (typeof h.job !== 'string' || !JOB_RE.test(h.job)) return null;
    out.job = h.job;
  }
  if (h.kind === 'budget') {
    const until = Date.parse(h.until || '');
    // Bounded: a postponement never waits more than one 5-hour window.
    if (!Number.isFinite(until)) return null;
    out.until = new Date(Math.min(until, now.getTime() + 5 * 60 * 60_000)).toISOString();
    // 'week': the seven-day window (2026-11-28), re-checked at most every 5 hours like the others.
    if (['limit', 'cap', 'week'].includes(h.reason)) out.reason = h.reason;
  }
  if (Number.isInteger(h.files) && h.files >= 0) out.files = h.files;
  if (typeof h.since === 'string' && Number.isFinite(Date.parse(h.since))) out.since = h.since;
  return out;
}

/**
 * Does a held queue head still have to wait? Pure apart from reading run.json.
 *   reason: what triggered the drain ('result', 'sweep', …)
 *   dirtyNow: (lane) => uncommitted files of that lane's checkout now, or null when
 *             unknown (injected by server.js; absent = no look at the tree)
 * A paused-run hold waits while that run is paused (any other status — done,
 * failed, abandoned, unreadable — releases it); a dirty hold is released as soon
 * as its checkout is clean again; another hold is retried on the musician's next
 * result or after its delay.
 */
export function heldBlocks(entry, { logsDir, now = Date.now(), reason = 'sweep', retryMs = null, dirtyNow = null } = {}) {
  const h = entry?.heldBy;
  if (!h) return { blocked: false };
  if (h.kind === 'paused-run') {
    const s = readJson(path.join(logsDir, 'runs', h.run, 'run.json'));
    if (s?.status === 'paused' && staleOrphan(s, now)) return { blocked: false, released: `exécution ${h.run} orpheline depuis plus de 24 h` };
    return s?.status === 'paused' ? { blocked: true, why: h.why || `exécution ${h.run} en pause` } : { blocked: false, released: `exécution ${h.run} ${s?.status || 'introuvable'}` };
  }
  if (h.kind === 'verifying') {
    // The verify-jobs live under the orchestrator root, beside logs/ (verify-job.mjs jobsDir).
    const j = readJson(path.join(logsDir, 'verify-jobs', `${h.job}.json`));
    return j && holdsMainCopy(j, { now })
      ? { blocked: true, why: h.why || `vérification ${h.job} en cours sur la copie principale` }
      : { blocked: false, released: `vérification ${h.job} ${j ? `terminée (${j.outcome || j.state})` : 'introuvable'}` };
  }
  if (h.kind === 'budget') {
    const until = Date.parse(h.until || '');
    return Number.isFinite(until) && now < until ? { blocked: true, why: h.why || 'reportée (budget Claude)' } : { blocked: false, released: 'fin du report' };
  }
  if (reason === 'result') return { blocked: false, released: 'fin d’un tour du musicien' };
  // 2026-11-30 (courrier, q-1796031453116-0ee6): the stray file was removed and the
  // musician was free, yet the head waited for the 10-minute retry. The tree is
  // looked at again on every drain/sweep: clean ⇒ released at once.
  if (h.kind === 'dirty' && typeof dirtyNow === 'function') {
    let files = null;
    try { files = dirtyNow(h.lane || 0); } catch { files = null; }
    if (Array.isArray(files) && files.length === 0) {
      return { blocked: false, released: `${h.lane ? `le couloir ${h.lane}` : 'la copie principale'} est de nouveau propre` };
    }
  }
  const wait = retryMs ?? Number(process.env.ORCH_QUEUE_HELD_RETRY_MS) ?? 0;
  const delay = Number.isFinite(wait) && wait > 0 ? wait : (RETRY_MS[h.kind] || 60_000);
  const at = Date.parse(h.at || '') || 0;
  return now - at < delay ? { blocked: true, why: h.why || h.kind } : { blocked: false, released: 'nouvel essai' };
}

/**
 * Where a queued entry goes (0.148.0). An answer to a pause (`pauseReply`: the
 * chef's relay, --pipeline-resume, a menu word for a paused run) always passes
 * before the ordinary tasks — after the answers already waiting, in their order;
 * a held head (front) goes back right after those answers; anything else at the
 * end. Returns the index to insert at.
 */
export function queueInsertIndex(queue, entry, { front = false } = {}) {
  if (!front && !entry?.pauseReply) return queue.length;
  let i = 0;
  while (i < queue.length && queue[i]?.pauseReply) i++;
  return i;
}

/** Stable identity of a held task across its requeues (the queue id changes each time). */
export function heldKey(project, entry) {
  const who = entry?.taskId || crypto.createHash('sha1').update(String(entry?.prompt || '')).digest('hex').slice(0, 12);
  return `queue:${project}:${who}:${entry?.heldBy?.kind || '?'}`;
}

/** The event written to the musician's log when a task goes back to its queue. */
export function heldEvent(h, { front, title }) {
  return { type: 'notification', subtype: 'queue_entry_held', held: { kind: h.kind, run: h.run || null, ...(h.job ? { job: h.job } : {}), lane: h.lane || 0, durable: !!h.durable, front: !!front },
    text: `⏸ Tâche remise ${front ? 'en tête de' : 'dans la'} file, rien n’est lancé ni perdu — ${h.why}${title ? ` : « ${one(title, 120)} »` : ''}` };
}
