#!/usr/bin/env node
// ============================================================================
// scripts/bg-processes.mjs — the ONE register of background processes, and the
// ONE end notice every one of them produces
// ============================================================================
//
// User request (2026-11-26): « Il faut absoluement que tout pipeline qui se
// termine prévienne le musicien et l'utilisateur. On ne peut pas réiterer encore
// ce problème récurrent. Et il faut que ce soit une structure de l'orchestrateur
// qui le force, pas seulement une revue du code actuel. Il faut que ce soit un
// passage obligé ». Incidents of the same nature: a release in production with
// no wake of the chef (end of turn = plain notification), a green verification
// whose automatic commit was refused as stale and told nobody (queue of 9 tasks
// stuck 26 min), lane release checks run again in a loop with no report,
// orphaned pipeline runs, pauses nobody saw.
//
// The structure:
//   1. Every background process is RECORDED here (`registerProcess`): kind, what,
//      for which musician, pid, who asked. A detached script is never started
//      directly: `launchDetached` records it and starts the supervisor
//      scripts/bg-run.mjs, which runs the script as its child and closes the
//      record whatever happens to the child (exit code, crash, kill).
//   2. Every end goes through `closeProcess`: ONE notice, same shape for all
//      (`endNotice`: outcome, cause in one sentence, what is left to do), kept
//      with the record until it is delivered.
//   3. The server delivers it (`deliverNotices`, one place): a line in the
//      user's thread (a result card of the chef's log, not a service message),
//      a WAKE of the chef (scheduleConductorWake, not a plain notification),
//      and the musician concerned (woken by a turn of its own, or the notice
//      written in its log when the process was its own turn).
//   4. Safety net (`sweepProcesses`, the server's sweep worker): a recorded
//      process that is dead, never started, or past its deadline without a
//      closure gets a synthetic closure « terminé sans compte rendu », delivered
//      the same way. A recorded process can never end in silence.
//   5. `_test_bg_registry_static.mjs` fails when a script starts one of the
//      registered background scripts (or uses Win32_Process Create) outside
//      `launchDetached`.
//
// Files (this module is their only writer): logs/bg-processes/<b-…>.json, and
// the history logs/bg-processes/ledger.ndjson. Never edit them by hand.
//
//   node scripts/bg-processes.mjs list [--all] [--json] | show <id>
//   node scripts/bg-processes.mjs sweep [--dry-run]      (the server does it every 30 s)
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wmiCreateScript } from './no-window.cjs';
import { writeFileAtomic } from './atomic-file.mjs';
import { holderAlive } from './process-identity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const BG_ID_RE = /^b-\d{8}T\d{6}-[0-9a-f]{6}$/;

/**
 * Every kind of background process. `script`: the detached script of that kind
 * (only `launchDetached` may start it); `musician`: what the musician concerned
 * gets — 'wake' (a turn of its own: the turn that launched it has ended), 'self'
 * (the process WAS its own turn: it has the result; only a synthetic closure is
 * written in its log), 'none' (no musician: an orchestrator task).
 * `deadlineMin`: past it without a closure ⇒ synthetic closure (nothing is killed).
 * `quiet`: outcomes delivered to the ledger only (planned stops, silent holds).
 * `recover`: its script exports `recoverInterrupted(root, entry, closure)`, asked when the
 * process ended without a report (dead, killed by a restart): it may relaunch it (2026-11-27).
 */
export const KINDS = Object.freeze({
  'verify-job': Object.freeze({ label: 'vérification détachée', script: 'verify-job.mjs', musician: 'wake', deadlineMin: 8 * 60, recover: true }),
  'pipeline-run': Object.freeze({ label: 'exécution de pipeline', script: null, musician: 'self', deadlineMin: null }),
  'lane-integration': Object.freeze({ label: 'intégration de couloir', script: null, musician: 'self', deadlineMin: 6 * 60 }),
  'auto-release': Object.freeze({ label: 'mise en prod automatique', script: 'auto-release.mjs', musician: 'none', deadlineMin: 8 * 60 }),
  'prod-jump-restart': Object.freeze({ label: 'redémarrage de la prod sur la release', script: 'prod-jump-restart.mjs', musician: 'none', deadlineMin: 26 * 60 }),
  'idle-regression': Object.freeze({ label: 'non-régression d’inactivité', script: 'idle-regression-runner.mjs', musician: 'none', deadlineMin: 6 * 60 }),
  'chef-action': Object.freeze({ label: 'action différée du chef', script: 'chef-action-deferred.mjs', musician: 'none', deadlineMin: 3 * 60 }),
  // 2026-11-26 (« je dois voir tout ce qu'il se passe »): a long task a musician detaches itself
  // (training, generation, long script) goes through `bg.mjs run -- <command>`, never cmd /c alone.
  'musician-task': Object.freeze({ label: 'tâche détachée d’un musicien', script: 'bg-task.mjs', musician: 'wake', deadlineMin: 48 * 60 }),
});

/**
 * Detached launches that are NOT recorded here, and why (_test_bg_registry_static.mjs counts
 * every `detached: true` and every Win32_Process Create per file against this list: a NEW
 * detached launch fails the test until it goes through `launchDetached` or is listed here with
 * the reason its end can never be silent).
 */
export const NOT_RECORDED = Object.freeze({
  'server.js': Object.freeze({ count: 7, why: 'tours de musicien et du chef (fin lue par la lecture de fond : result, ou result synthétique d’un tour mort), réveil d’un musicien par un avis de fin, notification de bureau, taskkill, maintenance quotidienne (rapport au chef par elle-même)' }),
  'scripts/bg-processes.mjs': Object.freeze({ count: 3, why: 'launchDetached lui-même (Win32_Process Create, spawn détaché hors Windows ou avec un environnement propre) et la mention de cette liste' }),
  'scripts/bg.mjs': Object.freeze({ count: 1, why: '`bg.mjs service` : service permanent d’un projet (serveur, gardien) lancé sans fenêtre ; il ne finit jamais par conception, la vue d’activité le suit comme service (« en marche » / « arrêté ») et non comme travail' }),
  'scripts/browser-rule.mjs': Object.freeze({ count: 1, why: 'gardien d’un navigateur partagé (ferme le navigateur à la mort de son lanceur)' }),
  'scripts/headless-browser.mjs': Object.freeze({ count: 1, why: 'gardien d’un navigateur sans écran' }),
  'scripts/chef-turn.mjs': Object.freeze({ count: 1, why: 'tour du chef en ombre : n’écrit que logs/chef-shadow/, aucun effet' }),
  'scripts/dispatch.mjs': Object.freeze({ count: 2, why: 'balayages courts des essaims et des services (chacun rend compte au chef lui-même) ; la consigne de fin de tour impose désormais bg.mjs (2026-11-26)' }),
  'scripts/infra-retry.mjs': Object.freeze({ count: 1, why: 'relance d’un tour (dispatch.mjs) : sa fin est celle d’un tour' }),
  'scripts/pause-timeout.mjs': Object.freeze({ count: 1, why: 'reprise d’une pause (dispatch.mjs) : sa fin est celle d’un tour, donc d’une exécution inscrite' }),
  'scripts/pipeline-engine.mjs': Object.freeze({ count: 1, why: 'reprise décidée par le programme (dispatch.mjs) : sa fin est celle d’une exécution inscrite' }),
  'scripts/remote-browser.mjs': Object.freeze({ count: 1, why: 'tunnel ssh vers un navigateur distant (outil, pas un travail)' }),
  'scripts/requests.mjs': Object.freeze({ count: 1, why: 'lancement d’une tâche (dispatch.mjs) : sa fin est celle d’un tour' }),
  'scripts/routage-pending.mjs': Object.freeze({ count: 1, why: 'libération d’une tâche en attente (dispatch.mjs) : sa fin est celle d’un tour' }),
  'scripts/service-rollout.mjs': Object.freeze({ count: 1, why: 'balayage des services, qui rend compte au chef lui-même' }),
  'scripts/verify-job.mjs': Object.freeze({ count: 1, why: 'réveil du musicien hors superviseur (lancement de test) : un tour' }),
  'scripts/no-window.cjs': Object.freeze({ count: 2, why: 'définition de wmiCreateScript (seul launchDetached l’appelle)' }),
});

/** The scripts nobody may start but `launchDetached` (checked by the static test). */
export const BG_SCRIPTS = Object.freeze(Object.values(KINDS).map(k => k.script).filter(Boolean));

/** What the musician concerned gets (see KINDS). */
export const MUSICIAN_PREFS = Object.freeze(['wake', 'line', 'self', 'none']);

export const OUTCOMES = Object.freeze({
  ok: 'réussi',
  failed: 'échec',
  refused: 'refusé',
  stopped: 'arrêté',
  stale: 'périmé',
  paused: 'en pause',
  abandoned: 'abandonné',
  timeout: 'arrêté à son délai',
  silent: 'terminé sans compte rendu',
  overdue: 'délai dépassé sans compte rendu',
  held: 'en attente silencieuse',
});
const GOOD = new Set(['ok']);
/** Outcomes that are not a failure (the card of the user's thread is not red). */
const CALM = new Set(['ok', 'abandoned', 'stopped', 'held']);

/** Never-started grace: a launch whose process never attached its pid. */
export const START_GRACE_MS = 3 * 60_000;
/** Closed and delivered records kept on disk. */
export const KEEP_CLOSED = 400;
/** A notice delivered this late only reaches the user's thread (no wake of an old event). */
export const LATE_WAKE_MS = 24 * 3600_000;

export const bgDir = (root) => path.join(root, 'logs', 'bg-processes');
export const bgFile = (root, id) => path.join(bgDir(root), `${id}.json`);
export const ledgerFile = (root) => path.join(bgDir(root), 'ledger.ndjson');

export function newBgId(now = Date.now()) {
  const iso = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15);
  return `b-${iso}-${crypto.randomBytes(3).toString('hex')}`;
}

const oneLine = (s, max = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

/** A new record (pure). Throws on an unknown kind or a missing project. */
export function newEntry(spec, { now = Date.now(), id = newBgId(now) } = {}) {
  const kind = KINDS[spec?.kind];
  if (!kind) throw new Error(`type de processus de fond inconnu : ${spec?.kind}`);
  if (!spec.project || typeof spec.project !== 'string') throw new Error('processus de fond sans musicien concerné (project)');
  const deadlineMin = spec.deadlineMin ?? kind.deadlineMin;
  return Object.freeze({
    id, kind: spec.kind, project: spec.project,
    label: oneLine(spec.label || kind.label, 300),
    requester: spec.requester || null,
    callback: spec.callback || null,
    launcher: spec.launcher || null,
    ref: spec.ref || null,
    musician: spec.musician || kind.musician,
    wakeSource: spec.wakeSource || 'fin-processus',
    chefWakeKey: spec.chefWakeKey || null,
    pid: Number.isInteger(spec.pid) && spec.pid > 0 ? spec.pid : null,
    since: Number.isInteger(spec.pid) && spec.pid > 0 ? new Date(now).toISOString() : null,
    createdAt: new Date(now).toISOString(),
    deadlineAt: deadlineMin ? new Date(now + deadlineMin * 60_000).toISOString() : null,
    // Expected end announced by the launcher (bg.mjs --eta-min), shown on the musician's card.
    etaAt: Number(spec.etaMin) > 0 ? new Date(now + Number(spec.etaMin) * 60_000).toISOString() : null,
    command: spec.command ? oneLine(spec.command, 500) : null,
    progress: null,
    state: 'running',
  });
}

/**
 * THE end notice (pure): same shape for every process.
 * closure {outcome, cause, next?, details?, synthetic?} → {outcome, label, cause, next, short, text}.
 */
export function endNotice(entry, closure) {
  const outcome = OUTCOMES[closure?.outcome] ? closure.outcome : 'failed';
  const label = OUTCOMES[outcome];
  const cause = oneLine(closure?.cause || (outcome === 'ok' ? 'terminé normalement' : 'cause non précisée'), 600);
  const next = oneLine(closure?.next || defaultNext(entry, outcome), 600);
  const mark = GOOD.has(outcome) ? '✓' : outcome === 'paused' || outcome === 'held' ? '⏸' : '✕';
  const what = `${KINDS[entry.kind]?.label || entry.kind}${entry.label && entry.label !== KINDS[entry.kind]?.label ? ` « ${oneLine(entry.label, 160)} »` : ''}`;
  const short = `${mark} ${what} — ${label} : ${cause}`;
  const lines = [
    `[FIN DE PROCESSUS ${entry.id}] ${entry.project} — ${what}`,
    `Issue : ${label}${closure?.synthetic ? ' (clôture par le gardien : le processus n’a pas rendu compte lui-même)' : ''}.`,
    `Cause : ${cause}`,
    `Reste à faire : ${next}`,
  ];
  if (entry.ref) lines.push(`Référence : ${entry.ref}`);
  if (closure?.details) lines.push('', String(closure.details).slice(0, 6000));
  return Object.freeze({ outcome, label, cause, next, short: short.slice(0, 400), text: lines.join('\n') });
}

function defaultNext(entry, outcome) {
  if (outcome === 'ok') return 'rien : reprendre la suite du travail';
  if (outcome === 'paused') return 'répondre à la pause de cette exécution (menu de la pause)';
  if (outcome === 'silent' || outcome === 'overdue') return `vérifier ce qu’a laissé ce processus (${entry.kind}${entry.ref ? ` ${entry.ref}` : ''}) et le relancer si besoin`;
  return 'corriger la cause, puis relancer';
}

/**
 * Who receives the notice (pure). → {user, chef, musician: 'wake'|'line'|null}.
 * Quiet outcomes (silent hold, planned stop) go to the ledger only.
 */
export function audience(entry, closure, { conductor = 'chef', now = Date.now() } = {}) {
  if (closure?.quiet || closure?.outcome === 'held') return { user: false, chef: false, musician: null, why: 'clôture silencieuse (attente prévue ou arrêt voulu)' };
  const late = now - (Date.parse(closure?.at || '') || now) > LATE_WAKE_MS;
  const chefOwn = entry.project === conductor;
  // The chef's own turn (its Routage run) IS its report: waking it again would loop.
  if (chefOwn && (closure?.musician || entry.musician) === 'self' && !closure?.synthetic) return { user: false, chef: false, musician: null, why: 'tour du chef : sa réponse est le compte rendu' };
  // The closure may decide (a verification whose commit was refused wakes the musician).
  const pref = closure?.musician || entry.musician;
  let musician = null;
  if (!chefOwn) {
    if (pref === 'wake') musician = late ? 'line' : 'wake';
    else if (pref === 'line') musician = 'line';
    // The process was the musician's own turn: it has the result, unless the turn died without one.
    else if (pref === 'self') musician = closure?.synthetic ? 'line' : null;
  }
  return { user: true, chef: !late, musician, why: late ? 'avis en retard de plus de 24 h : fil et journal seulement' : null };
}

/** argv of the musician's wake turn (dispatch.mjs). */
/**
 * 2026-11-27 (chef): never `--queue-if-busy` — a notice queued behind the musician's tasks
 * was found stale there. The notice waits in scripts/pending-notices.mjs; this turn (main
 * session, lane 0) takes it at its start, and runs nothing if another turn took it first.
 */
export const NOTICE_WAKE_TEXT = 'Réveil pour un avis de fin de processus de fond (ci-dessous).';
export function musicianWakeArgs(entry, notice, { dispatchPath, enforced = false }) {
  const args = [dispatchPath, entry.project, NOTICE_WAKE_TEXT, '--source', entry.wakeSource || 'fin-processus', '--resume-session', '--lane', '0', '--pending-notices-only'];
  if (entry.callback) args.push('--callback', entry.callback);
  // A project in service only runs ordinary turns « hors pipeline »: the launching turn was one.
  if (enforced) args.push('--hors-pipeline', `réveil après la fin du processus ${entry.id}`);
  return args;
}

/** What the safety net does with one running record (pure). → null | {outcome, cause}. */
export function watchVerdict(entry, { now = Date.now(), alive = (e) => holderAlive({ pid: e.pid, since: e.since }) } = {}) {
  if (entry.state !== 'running') return null;
  if (!entry.pid) {
    if (now - (Date.parse(entry.createdAt) || now) > START_GRACE_MS) return { outcome: 'silent', cause: `le processus n’a jamais démarré (aucun pid inscrit ${Math.round(START_GRACE_MS / 60_000)} min après son lancement)` };
    return null;
  }
  if (!alive(entry)) return { outcome: 'silent', cause: `le processus (pid ${entry.pid}) s’est arrêté sans rendre compte (plantage, arrêt forcé ou redémarrage)` };
  const dl = Date.parse(entry.deadlineAt || '');
  if (Number.isFinite(dl) && now > dl) return { outcome: 'overdue', cause: `toujours en cours (pid ${entry.pid}) après son délai (${entry.deadlineAt}) sans compte rendu — rien n’a été arrêté` };
  return null;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export function readEntry(root, id) {
  if (!BG_ID_RE.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(bgFile(root, id), 'utf8')); } catch { return null; }
}
function writeEntry(root, e) {
  fs.mkdirSync(bgDir(root), { recursive: true });
  writeFileAtomic(bgFile(root, e.id), JSON.stringify(e, null, 2));
  return e;
}
function ledger(root, ev) {
  try { fs.mkdirSync(bgDir(root), { recursive: true }); fs.appendFileSync(ledgerFile(root), JSON.stringify({ at: new Date().toISOString(), ...ev }) + '\n'); } catch { /* the record stays the truth */ }
}
export function readEntries(root) {
  let names = [];
  try { names = fs.readdirSync(bgDir(root)).filter(f => /^b-.*\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of names) { try { out.push(JSON.parse(fs.readFileSync(path.join(bgDir(root), f), 'utf8'))); } catch { /* half-written: next pass */ } }
  return out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/** Records a background process. → the entry. */
export function registerProcess(root, spec, { now = Date.now() } = {}) {
  const e = writeEntry(root, { ...newEntry(spec, { now }) });
  ledger(root, { ev: 'register', id: e.id, kind: e.kind, project: e.project, label: e.label, pid: e.pid });
  return e;
}

/** The process says « I am pid N » (first thing a supervised script does). */
export function attachPid(root, id, pid = process.pid, { now = Date.now() } = {}) {
  const e = readEntry(root, id);
  if (!e || e.state !== 'running') return e;
  return writeEntry(root, { ...e, pid, since: new Date(now).toISOString() });
}

/** Progress said by a running process (bg.mjs progress <id> "<text>"), shown on the card. */
export function setProgress(root, id, text, { now = Date.now() } = {}) {
  const e = readEntry(root, id);
  if (!e || e.state !== 'running') return null;
  return writeEntry(root, { ...e, progress: { text: oneLine(text, 200), at: new Date(now).toISOString() } });
}

/**
 * THE closure: every end of a recorded process comes here, once. Idempotent: a
 * second closure is ignored (written to the ledger as late). → the entry.
 */
export function closeProcess(root, id, closure, { now = Date.now(), by = 'processus' } = {}) {
  const e = readEntry(root, id);
  if (!e) return null;
  if (e.state === 'closed') { ledger(root, { ev: 'close-ignored', id, outcome: closure?.outcome, why: 'déjà clos' }); return e; }
  const at = new Date(now).toISOString();
  const c = { outcome: closure?.outcome, cause: closure?.cause, next: closure?.next || null, details: closure?.details || null, synthetic: !!closure?.synthetic, quiet: !!closure?.quiet, ...(MUSICIAN_PREFS.includes(closure?.musician) ? { musician: closure.musician } : {}), ...(closure?.chefWakeKey ? { chefWakeKey: String(closure.chefWakeKey) } : {}),
    // 2026-11-28 (chef-wake-triage.mjs): the event(s) this end belongs to, and « no decision for the chef ».
    ...(Array.isArray(closure?.events) ? { events: closure.events.filter(k => typeof k === 'string').slice(0, 8) } : {}),
    ...(typeof closure?.chefDigest === 'string' ? { chefDigest: closure.chefDigest } : {}),
    at, by };
  const notice = endNotice(e, c);
  const closed = writeEntry(root, { ...e, state: 'closed', closure: { ...c, outcome: notice.outcome }, notice, delivery: { pending: true } });
  ledger(root, { ev: 'close', id, kind: e.kind, project: e.project, outcome: notice.outcome, synthetic: c.synthetic, cause: notice.cause });
  return closed;
}

/**
 * The events an end notice belongs to (pure; scripts/chef-wake-triage.mjs): its own record, the
 * object its kind refers to (a verification id, a release tag, an idle-time step), and what the
 * closure named (a pipeline run names the dispatch turn it ran in).
 */
export function noticeEvents(entry) {
  const ref = typeof entry?.ref === 'string' && /^[\w.:@/-]{1,120}$/.test(entry.ref) ? entry.ref : null;
  const byKind = !ref ? null
    : entry.kind === 'verify-job' ? `verify:${ref}`
    : entry.kind === 'auto-release' || entry.kind === 'prod-jump-restart' ? `release:${ref}`
    : entry.kind === 'idle-regression' ? `idle:${ref}`
    : null;
  return [...new Set([`bg:${entry.id}`, byKind, ...(entry?.closure?.events || [])].filter(Boolean))];
}

/**
 * Why this end notice calls for no decision of the chef (a digest category of
 * chef-wake-triage.mjs), or null: only a success, and only of a kind whose
 * success asks nothing (green full run, production release), or a closure that
 * says so (a green verification the chef does not have to follow up).
 */
export function chefDigestOf(entry) {
  if (entry?.notice?.outcome !== 'ok') return null;
  if (typeof entry.closure?.chefDigest === 'string') return entry.closure.chefDigest;
  if (entry.kind === 'idle-regression') return 'full-verte';
  if (entry.kind === 'auto-release' || entry.kind === 'prod-jump-restart') return 'mise-en-prod';
  return null;
}

/** Records whose notice is waiting for the server. */
export const pendingNotices = (root) => readEntries(root).filter(e => e.state === 'closed' && e.delivery?.pending);

function markDelivered(root, e, done) {
  const cur = readEntry(root, e.id) || e;
  writeEntry(root, { ...cur, delivery: { pending: false, at: new Date().toISOString(), ...done } });
  ledger(root, { ev: 'deliver', id: e.id, ...done });
}

/**
 * Delivers every pending notice (the server's single delivery point).
 * deps: { conductor, userLine(ev), wakeChef(item), wakeMusician(entry, notice), musicianLine(project, ev) }.
 * A failed part is retried at the next pass; a delivered part is never sent twice.
 */
export async function deliverNotices(root, deps, { now = Date.now(), entries = null } = {}) {
  const delivered = [];
  for (const e of entries || pendingNotices(root)) {
    if (!e?.delivery?.pending) continue;
    const who = audience(e, e.closure, { conductor: deps.conductor, now });
    const done = { ...(e.delivery?.parts || {}) };
    const errors = [];
    const step = async (part, fn) => {
      if (done[part]) return;
      try { await fn(); done[part] = true; } catch (err) { errors.push(`${part} : ${err.message}`); }
    };
    // The card of the user's thread: a pause is a question (a decision is awaited), not a failure.
    const paused = e.notice.outcome === 'paused';
    const card = {
      type: 'notification', subtype: paused ? 'musician_question' : 'musician_done', source: e.project,
      outcome: paused ? 'question' : CALM.has(e.notice.outcome) ? 'done' : 'failed',
      text: `[${e.project}] ${e.notice.short}`, summary: e.notice.short, report: e.notice.text,
      processEnd: { id: e.id, kind: e.kind, outcome: e.notice.outcome, synthetic: !!e.closure?.synthetic },
      timestamp: new Date(now).toISOString(),
    };
    if (who.user) await step('user', () => deps.userLine(card));
    if (who.chef) await step('chef', () => deps.wakeChef({
      // 2026-11-28: a pause asks the chef (not a failure), a calm end (abandoned, stopped) is no failure either —
      // so the end notice of a run is not « more severe » than the turn result that already told the same.
      key: e.closure?.chefWakeKey || e.chefWakeKey || `bg:${e.id}`, source: e.project,
      outcome: paused ? 'ask_chef' : CALM.has(e.notice.outcome) ? 'done' : 'failed', ...(paused ? { awaitingChef: true } : {}),
      summary: e.notice.short, report: e.notice.text, at: e.closure?.at, processEnd: e.id,
      events: noticeEvents(e), ...(chefDigestOf(e) ? { digest: chefDigestOf(e) } : {}),
    }));
    if (who.musician === 'wake') await step('musician', () => deps.wakeMusician(e, e.notice));
    if (who.musician === 'line') await step('musician', () => deps.musicianLine(e.project, { type: 'notification', subtype: 'process_end', processEnd: { id: e.id, kind: e.kind, outcome: e.notice.outcome }, text: e.notice.text, timestamp: new Date(now).toISOString() }));
    if (errors.length) {
      const cur = readEntry(root, e.id) || e;
      writeEntry(root, { ...cur, delivery: { pending: true, parts: done, errors, lastTry: new Date(now).toISOString() } });
      ledger(root, { ev: 'deliver-retry', id: e.id, errors });
      continue;
    }
    markDelivered(root, e, { parts: done, audience: who });
    delivered.push({ id: e.id, project: e.project, outcome: e.notice.outcome, parts: Object.keys(done) });
  }
  return delivered;
}

/** The safety net: synthetic closures for dead, never-started or overdue records. → [{id, outcome, cause}]. */
export function sweepProcesses(root, { now = Date.now(), alive, dryRun = false, recover = null } = {}) {
  const out = [];
  for (const e of readEntries(root)) {
    const v = watchVerdict(e, { now, ...(alive ? { alive } : {}) });
    if (!v) continue;
    // A dead process of a recoverable kind may be relaunched: its record then closes quietly.
    let r = null;
    if (!dryRun && recover && v.outcome === 'silent' && KINDS[e.kind]?.recover) { try { r = recover(e, v); } catch { r = null; } }
    out.push({ id: e.id, project: e.project, kind: e.kind, ...v, ...(r ? { recovered: r.cause } : {}) });
    if (!dryRun) closeProcess(root, e.id, r || { ...v, synthetic: true }, { now, by: 'gardien' });
  }
  if (!dryRun) prune(root);
  return out;
}

/** Removes the oldest closed and delivered records beyond KEEP_CLOSED (the ledger keeps their history). */
export function prune(root, keep = KEEP_CLOSED) {
  const done = readEntries(root).filter(e => e.state === 'closed' && !e.delivery?.pending)
    .sort((a, b) => String(b.closure?.at).localeCompare(String(a.closure?.at)));
  for (const e of done.slice(keep)) { try { fs.rmSync(bgFile(root, e.id), { force: true }); } catch { /* gone */ } }
}

/** Is `project` in service in the pipelines (its ordinary turns then run « hors pipeline »)? */
export function enforcedProject(root, project) {
  try { return (JSON.parse(fs.readFileSync(path.join(root, 'model-routing.json'), 'utf8')).enforcement?.projects || []).includes(project); } catch { return false; }
}

/** The musician of config.json (of `root`) whose folder is `dir`, else `fallback`. */
export function projectForDir(root, dir, fallback = null) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
    const want = path.resolve(dir).toLowerCase();
    const p = (cfg.projects || []).find(x => (x.path || x.cwd) && path.resolve(x.path || x.cwd).toLowerCase() === want);
    return p?.name || fallback;
  } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// In-process recording (a process that IS the current turn: pipeline runs,
// lane integration): register, run, close — the closure happens even on a throw.
// ---------------------------------------------------------------------------

/**
 * Runs `fn` as a recorded process of this very process (pid = process.pid).
 * `conclude(value)` → closure; a throw closes « échec » with the error, then rethrows.
 * A dead process is closed by the safety net.
 */
export async function withRecordedProcess(root, spec, fn, conclude) {
  let e = null;
  try { e = registerProcess(root, { ...spec, pid: process.pid }); } catch (err) { console.error(`[bg-processes] inscription impossible : ${err.message}`); }
  let value;
  try { value = await fn(e); }
  catch (err) {
    if (e) { try { closeProcess(root, e.id, { outcome: 'failed', cause: `erreur : ${oneLine(err?.message || err, 400)}` }); } catch { /* the safety net closes it */ } }
    throw err;
  }
  if (e) {
    let closure;
    try { closure = conclude(value, e); } catch (err) { closure = { outcome: 'failed', cause: `bilan illisible : ${err.message}` }; }
    try { closeProcess(root, e.id, closure); } catch { /* the safety net closes it */ }
  }
  return value;
}

// ---------------------------------------------------------------------------
// THE launch of a detached background script
// ---------------------------------------------------------------------------

/**
 * Records the process, then starts it DETACHED through the supervisor
 * (scripts/bg-run.mjs <root> <id> -- <script> <args…>): Win32_Process Create
 * on Windows (outside the caller's tree: it survives the turn and a server
 * restart), a detached spawn elsewhere. The supervisor attaches its pid, runs
 * the script, and closes the record from the script's report or exit code.
 *
 * spec: {kind, project, label, args?, scriptPath?, requester?, callback?, launcher?, ref?,
 *        musician?, wakeSource?, chefWakeKey?, deadlineMin?, cwd?, env?}
 * → {ok, entry, out} | {ok:false, entry, out}.
 */
/** A detached process outlives its launcher: it never inherits the folders the launcher holds (folder-lock.mjs). Pure. */
export function detachedEnv(env, spec = {}) {
  const { ORCH_FOLDER_LOCK_HELD: _held, ...rest } = { ...env, ...(spec.env || {}) };
  return rest;
}

export function launchDetached(root, spec, { env = process.env, now = Date.now() } = {}) {
  const kind = KINDS[spec.kind];
  if (!kind?.script && !spec.scriptPath) throw new Error(`le type ${spec.kind} n’a pas de script détaché`);
  const script = spec.scriptPath || path.join(HERE, kind.script);
  const entry = registerProcess(root, { ...spec, launcher: spec.launcher || { turn: env.ORCH_TURN_ID || null, project: env.ORCH_TURN_PROJECT || null } }, { now });
  const runner = path.join(HERE, 'bg-run.mjs');
  const argv = [runner, root, entry.id, '--', script, ...(spec.args || []).map(String)];
  // Tests: record the launch, or run it in the foreground (WMI would drop the test environment).
  if (env.ORCH_BG_LAUNCH_LOG) {
    fs.appendFileSync(env.ORCH_BG_LAUNCH_LOG, JSON.stringify({ root, id: entry.id, kind: spec.kind, argv }) + '\n');
    return { ok: true, entry, out: 'test' };
  }
  if (env.ORCH_BG_SYNC === '1') {
    const r = spawnSync(process.execPath, argv, { cwd: spec.cwd || root, env: detachedEnv(env, spec), encoding: 'utf8', windowsHide: true, timeout: 600_000 });
    return { ok: r.status === 0, entry, out: `${r.stdout || ''}${r.stderr || ''}`, code: r.status };
  }
  if (process.platform !== 'win32' || spec.env) {
    // A launch that needs its own environment (tokens) keeps a detached spawn: the record still closes it.
    const c = spawn(process.execPath, argv, { cwd: spec.cwd || root, env: detachedEnv(env, spec), detached: true, stdio: 'ignore', windowsHide: true });
    c.on('error', () => {});
    c.unref();
    return { ok: !!c.pid, entry, out: String(c.pid || '') };
  }
  const q = (s) => `"${String(s).replace(/"/g, '')}"`;
  const cmd = [q(process.execPath), ...argv.map(q)].join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', wmiCreateScript(cmd)], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const ok = r.status === 0 && String(r.stdout).trim() === '0';
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (!ok) closeProcess(root, entry.id, { outcome: 'failed', cause: `lancement détaché impossible : ${oneLine(out, 300)}` });
  return { ok, entry, out };
}

// ---------------------------------------------------------------------------
// A supervised script's own report (read by bg-run.mjs at the child's exit)
// ---------------------------------------------------------------------------

/**
 * Where the supervised script writes its report: ORCH_BG_REPORT, set by bg-run.mjs for its
 * DIRECT child only (ORCH_BG_PARENT = the supervisor's pid): a grandchild that inherits the
 * variable (a test suite run by a supervised verification) never writes its parent's report.
 */
export function reportEnd(closure, { env = process.env, ppid = process.ppid } = {}) {
  const f = env.ORCH_BG_REPORT;
  if (!f || String(env.ORCH_BG_PARENT || '') !== String(ppid)) return false;
  try { writeFileAtomic(f, JSON.stringify({ outcome: closure.outcome, cause: closure.cause, next: closure.next || null, details: closure.details || null, quiet: !!closure.quiet, musician: closure.musician || null,
    ...(Array.isArray(closure.events) ? { events: closure.events } : {}), ...(typeof closure.chefDigest === 'string' ? { chefDigest: closure.chefDigest } : {}) })); return true; } catch { return false; }
}

/**
 * The recovery of the recoverable kinds (KINDS[k].recover), loaded on demand so this module
 * never imports their scripts. → sync (entry, closure) => closure | null.
 */
export async function loadRecover(root) {
  const mods = {};
  for (const [k, def] of Object.entries(KINDS)) {
    if (!def.recover || !def.script) continue;
    try { mods[k] = await import(new URL(def.script, import.meta.url).href); } catch { /* no recovery: ordinary closure */ }
  }
  return (entry, closure) => (mods[entry?.kind]?.recoverInterrupted ? mods[entry.kind].recoverInterrupted(root, entry, closure) : null);
}

/** The closure bg-run.mjs writes from the child's report and exit (pure). */
export function closureFromExit({ report, code, signal, error }) {
  if (report && OUTCOMES[report.outcome]) return report;
  if (error) return { outcome: 'failed', cause: `lancement impossible : ${oneLine(error, 300)}` };
  if (code === 0) return { outcome: 'ok', cause: 'terminé (code 0) sans compte rendu détaillé du script' };
  return { outcome: 'silent', cause: `arrêté ${signal ? `par le signal ${signal}` : `avec le code ${code}`} sans compte rendu du script` };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function rootOf(argv) { const i = argv.indexOf('--root'); return path.resolve(i >= 0 ? argv[i + 1] : path.resolve(HERE, '..')); }

async function main() {
  const argv = process.argv.slice(2);
  const root = rootOf(argv);
  const cmd = argv[0];
  if (cmd === 'list') {
    const all = readEntries(root).filter(e => argv.includes('--all') || e.state === 'running' || e.delivery?.pending);
    if (argv.includes('--json')) { console.log(JSON.stringify(all, null, 2)); return; }
    if (!all.length) { console.log('aucun processus de fond en cours ni avis en attente'); return; }
    for (const e of all) console.log(`${e.id}  ${e.project}  ${e.kind}  ${e.state === 'running' ? `EN COURS (pid ${e.pid || '?'})` : `${e.notice?.label || e.closure?.outcome}${e.delivery?.pending ? ' — avis en attente' : ''}`}  ${e.label}`);
    return;
  }
  if (cmd === 'show') { const e = readEntry(root, argv[1]); if (!e) { console.error('inconnu'); process.exitCode = 2; return; } console.log(JSON.stringify(e, null, 2)); return; }
  if (cmd === 'sweep') { console.log(JSON.stringify(sweepProcesses(root, { dryRun: argv.includes('--dry-run') }), null, 2)); return; }
  console.error('usage: node scripts/bg-processes.mjs list [--all] [--json] | show <id> | sweep [--dry-run]  [--root <dir>]');
  process.exitCode = 64;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
