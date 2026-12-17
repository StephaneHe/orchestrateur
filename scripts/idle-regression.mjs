#!/usr/bin/env node
// ============================================================================
// scripts/idle-regression.mjs — full non-regression AFTER the fact, during the
// user's idle hours only (0.142.0)
// ============================================================================
//
// User decision (2026-10-23, verbatim): « non. la non régression ne serait plus
// une condition pour la mise en prod. la.mise en prod ne dépend plus que des
// tests unitaires et les non régression ne servent plus qu'à posteriori. Les non
// régressions et corrections ne sont lancées que pendant les heures
// d'inactivité ». Context: « ne faire les tests de non régression qu'en dehors
// des sprints de dev. mesures un laps de temps d'au moins une demi heure avant
// d'autoriser un lancement de non régression ».
//
// With the switch on:
//   - delivery and the production jump depend on the task's tests only (TDD,
//     the tests tied to the changed files, the fast suite): the targeted run
//     never falls back to the full one (regression-targets.mjs, `noFull`), and
//     prod-jump.mjs accepts a green report of any mode on the tag's tree;
//   - the FULL run is launched by THIS program (never by a musician), only when
//     the user has been idle for ≥ idleMin (presence of the dashboard / the app,
//     logs/user-activity.json) AND no musician is in a turn on the project; it
//     is stopped as soon as either changes, and relaunched in a later window;
//   - it covers everything delivered since the last green full run (HEAD of the
//     project's checkout); for the orchestrator it runs in orchestrateur-dev,
//     NEVER in a production checkout (prod-guard.mjs, unchanged rule);
//   - red ⇒ bisect between the last green commit and the red one (only the KO
//     suites when the project declares how), alert to the chef (chef-alerts.mjs
//     kind `posteriori`), then the FIX is dispatched to the project's musician
//     (Incident) in an idle window too — at once only with `fix <p> --now`
//     (the user asked for it).
//
// Switch: model-routing.json → idleRegression {enabled, since, idleMin,
// projects, by}, written by `node scripts/pipeline-enforce.mjs idle-regression
// on|off [<projet>] [--idle-min N]`, re-read at every sweep and every dispatch.
// A pipeline run freezes it in run.json (`idleRegression`) when it starts.
// Off (default) = exactly the behaviour before 0.142.0: nothing read, nothing
// written, nothing launched.
//
// State: logs/idle-regression.json (this module is its only writer), journal
// logs/idle-regression.ndjson, step logs and results under logs/idle-regression/.
//
// A project declares its runs in .orchestrateur/pipeline.json:
//   "idleRegression": { "full": [argv], "bisect": [argv], "inPlace": true }
// with placeholders {ref} {report} {suites}; `inPlace` = run in the checkout
// itself (the command extracts {ref} on its own, e.g. regression.mjs --ref).
// Without it: `testCommand` in a detached git worktree of {ref} (dependency
// folders linked), the same command for the bisect.
// ============================================================================

import { launchDetached, closeProcess } from './bg-processes.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { killProvenTree } from './proc-tree.mjs';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { withExclusiveLock, writeFileAtomic } from './atomic-file.mjs';
import { describeFailures, failureLines } from './test-failures.mjs';
import { declaredCommand, readCleanChecks, recordCleanCheck, cleanCheckNeeded, commandText, summarize, removeWorktree, removeOrphanWorktrees } from './clean-copy-check.mjs';
import { gitSync, readHeadFromFiles } from './git-run.mjs';

export const DEFAULT_IDLE_MIN = 30;
export const MAX_IDLE_MIN = 24 * 60;
export const STEP_TIMEOUT_MS = 3 * 3600_000;
export const LAUNCHER = 'idle-regression';
export const USER_DECISION = "non. la non régression ne serait plus une condition pour la mise en prod. la.mise en prod ne dépend plus que des tests unitaires et les non régression ne servent plus qu'à posteriori. Les non régressions et corrections ne sont lancées que pendant les heures d'inactivité";
export const USER_CONTEXT = "ne faire les tests de non régression qu'en dehors des sprints de dev. mesures un laps de temps d'au moins une demi heure avant d'autoriser un lancement de non régression";

const OWN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isoNow = (now) => new Date(now).toISOString();
const short = (c) => String(c || '').slice(0, 7);

// ---------------------------------------------------------------------------
// Settings (model-routing.json → idleRegression)
// ---------------------------------------------------------------------------
export function cleanSettings(c) {
  const m = Number(c?.idleMin);
  const projects = Array.isArray(c?.projects) ? [...new Set(c.projects.filter(p => typeof p === 'string' && p))] : null;
  return {
    enabled: c?.enabled === true,
    since: c?.enabled === true && typeof c?.since === 'string' ? c.since : null,
    idleMin: Number.isFinite(m) && m >= 1 && m <= MAX_IDLE_MIN ? Math.round(m) : DEFAULT_IDLE_MIN,
    projects: projects && projects.length ? projects : null,
    by: typeof c?.by === 'string' ? c.by : null,
  };
}

export function readSettings(root) {
  return cleanSettings(readJson(path.join(root, 'model-routing.json'))?.idleRegression);
}

/** Is the policy on for `project` (a list of projects restricts it)? */
export function enabledFor(settings, project) {
  return !!settings?.enabled && (!settings.projects || settings.projects.includes(project));
}

/**
 * on/off from pipeline-enforce.mjs. `project` adds it to (on) or removes it
 * from (off) the list; without a project, on = every project, off = all off.
 */
export function writeSettings(root, { enabled, idleMin = null, project = null, by, now = new Date() }) {
  const file = path.join(root, 'model-routing.json');
  let j = readJson(file);
  if (!j || typeof j !== 'object') j = { version: 2, assignments: {} };
  const before = cleanSettings(j.idleRegression);
  const at = now.toISOString();
  const m = idleMin != null ? Number(idleMin) : before.idleMin;
  if (!Number.isFinite(m) || m < 1 || m > MAX_IDLE_MIN) throw new Error(`--idle-min : un nombre de minutes entre 1 et ${MAX_IDLE_MIN} (reçu ${idleMin})`);
  let projects = before.projects;
  let on = enabled;
  if (project) {
    if (enabled) projects = before.enabled && !before.projects ? null : [...new Set([...(before.enabled ? before.projects || [] : []), project])];
    else {
      if (before.enabled && !before.projects) throw new Error('la règle est active pour tous les projets : « idle-regression off » sans projet pour la couper, puis « on <projet> » pour chacun');
      projects = (before.projects || []).filter(p => p !== project);
      if (!projects.length) on = false;
    }
  } else projects = null;
  j.idleRegression = on
    ? { enabled: true, since: before.enabled && before.since ? before.since : at, idleMin: Math.round(m), ...(projects ? { projects } : {}), by }
    : { enabled: false, idleMin: Math.round(m), by };
  j.history = Array.isArray(j.history) ? j.history : [];
  j.history.push({ at, task: 'idleRegression', from: before.enabled ? 'on' : 'off', to: on ? 'on' : 'off', by });
  if (j.history.length > 500) j.history = j.history.slice(-500);
  writeFileAtomic(file, JSON.stringify(j, null, 2) + '\n', `${file}.${process.pid}.tmp`);
  return readSettings(root);
}

export function describeSettings(s) {
  return s.enabled
    ? `idleRegression = on depuis ${s.since}${s.by ? ` (${s.by})` : ''} — ${s.projects ? `projets : ${s.projects.join(', ')}` : 'tous les projets en service'} — seuil d’inactivité : ${s.idleMin} min — livraison et mise en prod sur les tests de la tâche ; non-régression complète a posteriori, pendant l’inactivité, par le programme`
    : `idleRegression = off (comportement d’avant 0.142.0 : complète avant la mise en prod)${s.by ? ` — ${s.by}` : ''}`;
}

/** The policy a pipeline run keeps from its start (run.json.idleRegression). */
export function runIdleRegression(state, root, names, { resumed = false } = {}) {
  if (typeof state.idleRegression === 'boolean') return state.idleRegression;
  const s = resumed ? null : readSettings(root);
  const v = !!s && [].concat(names).some(n => enabledFor(s, n));
  state.idleRegression = v;
  return v;
}

// ---------------------------------------------------------------------------
// Rules given to the musicians (dispatch.mjs) — the old text when off.
// ---------------------------------------------------------------------------
export function requirementsRuleText(on) {
  const head = `\n\n---\nRÈGLE DES EXIGENCES UTILISATEUR : toute demande de l'utilisateur concernant une fonctionnalité ` +
    `(comportement voulu, réglage, correction signalée) doit être protégée par un TEST AUTOMATISÉ ajouté à la ` +
    `suite de non-régression du projet, rejouée à chaque évolution, et tracée dans docs/USER_REQUIREMENTS.md ` +
    `(date, demande verbatim, test associé). Crée ce fichier et la suite s'ils n'existent pas. `;
  const tail = `Un test d'exigence utilisateur ne ` +
    `peut être ni supprimé ni affaibli sans l'accord explicite de l'utilisateur (demande-le par NEEDS_USER_INPUT).`;
  if (!on) return head + `Avant toute modification, rejoue cette suite ; après, rejoue-la et signale tout échec. ` + tail;
  return head + `Pendant ta tâche, lance SEULEMENT les tests de ta tâche, ceux qui couvrent les fichiers que tu modifies ` +
    `(tests d'exigence compris) et la suite rapide du projet (ex. regression.mjs --targeted, jamais sans --targeted) ; ` +
    `signale tout échec. Ne lance JAMAIS de non-régression complète, ni « avant » ni « après » : la livraison et la ` +
    `mise en prod ne dépendent plus que de ces tests, et l'orchestrateur lance lui-même la complète a posteriori, ` +
    `pendant l'inactivité de l'utilisateur (règle de l'utilisateur du 2026-10-23). ` + tail;
}

// ---------------------------------------------------------------------------
// Project declarations (.orchestrateur/pipeline.json → idleRegression)
// ---------------------------------------------------------------------------
const PLACEHOLDER_ARGV = (a) => Array.isArray(a) && a.length && a.every(x => typeof x === 'string' && x);

/** How the full run / the bisect run of a project are launched, or null. */
export function projectPlan(dir) {
  const cfg = readJson(path.join(dir, '.orchestrateur', 'pipeline.json')) || {};
  const d = cfg.idleRegression && typeof cfg.idleRegression === 'object' ? cfg.idleRegression : null;
  // Areas (2026-10-29): the after-the-fact full run also runs each area's whole command, declared
  // run or not, since the delivery steps no longer do (lever targetedTests).
  const areaCmds = (Array.isArray(cfg.areas) ? cfg.areas : []).map(a => a?.testCommand).filter(c => typeof c === 'string' && c.trim());
  if (d && PLACEHOLDER_ARGV(d.full)) {
    return { full: d.full, bisect: PLACEHOLDER_ARGV(d.bisect) ? d.bisect : null, inPlace: d.inPlace === true, declared: true, timeoutMin: Number(d.timeoutMin) || null, ...(areaCmds.length ? { areaCommands: areaCmds } : {}) };
  }
  const tc = cfg.testCommand;
  const argv = typeof tc === 'string' && tc.trim() ? ['__shell__', areaCmds.length ? [tc, ...areaCmds].map(c => `(${c})`).join(' && ') : tc] : PLACEHOLDER_ARGV(tc) ? tc : null;
  return argv ? { full: argv, bisect: null, inPlace: false, declared: false, timeoutMin: Number(cfg.testTimeoutMin) || null } : null;
}

export function fillArgv(argv, vars) {
  return argv.map(a => a.replace(/\{(ref|report|suites)\}/g, (_, k) => String(vars[k] ?? '')));
}

/**
 * The projects the sweep may test. projects: config.json entries; inService:
 * enforcement.projects. A production checkout is NEVER a target: its dev
 * (`devOf`) is. → [{name, path, plan}]
 */
export function targetsOf({ projects = [], inService = [], conductor = 'chef', settings, isProd = null }) {
  // A production is the project another one declares as its `devOf`, or a
  // checkout whose instance file says « prod ». The runner checks again with
  // prod-guard.mjs (idle-regression-runner.mjs) before running anything.
  const prodNames = new Set(projects.filter(p => p?.devOf).map(p => p.devOf));
  const prodLike = isProd || ((dir) => readJson(path.join(dir, '.orchestrateur-instance.json'))?.role === 'prod');
  const out = [];
  const devs = new Set(projects.filter(p => p?.devOf).map(p => p.name));
  for (const p of projects) {
    if (!p?.name || !p.path || p.name === conductor) continue;
    if (!inService.includes(p.name) && !devs.has(p.name)) continue;
    if (!enabledFor(settings, p.name) && !(p.devOf && enabledFor(settings, p.devOf))) continue;
    if (prodNames.has(p.name) || prodLike(p.path)) continue;
    if (!fs.existsSync(path.join(p.path, '.git'))) continue;
    const plan = projectPlan(p.path);
    if (plan) out.push({ name: p.name, path: p.path, plan, test: declaredCommand(p.path) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
export const stateFile = (logsDir) => path.join(logsDir, 'idle-regression.json');
export const journalFile = (logsDir) => path.join(logsDir, 'idle-regression.ndjson');
export const stepsDir = (logsDir) => path.join(logsDir, 'idle-regression');

// The state has two writers: the server's sweep (published later, off the loop) and the CLI
// `fix --now`. Both publish under this lock.
const stateLock = (logsDir) => `${stateFile(logsDir)}.lock`;
const USER_FIX_BY = 'utilisateur (--now)';
const normalizeState = (j) => ({ projects: j?.projects && typeof j.projects === 'object' ? j.projects : {}, active: j?.active || null });

/**
 * `st` plus the fix requests the CLI wrote on `disk` meanwhile, only for the very same red result
 * (never moved to another commit or failure). Pure: returns a new state.
 */
function keepUserFix(disk, st) {
  const merged = Object.entries(st.projects).map(([name, p]) => {
    const d = disk.projects[name];
    const asked = p.red && !p.red.fix && d?.red?.fix?.by === USER_FIX_BY && d.red.commit === p.red.commit && d.red.at === p.red.at;
    return [name, asked ? { ...p, red: { ...p.red, fix: d.red.fix }, lastFix: d.lastFix } : p];
  });
  return { ...st, projects: Object.fromEntries(merged) };
}

export function readState(logsDir, writer = null) {
  // Not yet published by the server's writer (state-writer.mjs): that value, else the disk.
  const pending = writer?.pendingText(stateFile(logsDir));
  const disk = normalizeState(readJson(stateFile(logsDir)));
  return pending === undefined ? disk : keepUserFix(disk, normalizeState(JSON.parse(pending)));
}
/** `reconcile` of the state writer: the text to publish, given what the disk holds now. */
function reconcileWithDisk(diskText, text) {
  let disk = null;
  try { disk = JSON.parse(diskText); } catch { /* unreadable: nothing to keep */ }
  return disk ? JSON.stringify(keepUserFix(normalizeState(disk), JSON.parse(text))) : text;
}
function saveState(logsDir, st, writer = null) {
  if (writer) { writer.set(stateFile(logsDir), st, { lock: stateLock(logsDir), reconcile: reconcileWithDisk }); return; }
  fs.mkdirSync(logsDir, { recursive: true });
  writeFileAtomic(stateFile(logsDir), JSON.stringify(st, null, 2) + '\n', `${stateFile(logsDir)}.${process.pid}.tmp`);
}
function journal(logsDir, now, ev) {
  try { fs.mkdirSync(logsDir, { recursive: true }); fs.appendFileSync(journalFile(logsDir), JSON.stringify({ ts: isoNow(now), ...ev }) + '\n'); } catch { /* best effort */ }
}
const proj = (st, name) => (st.projects[name] ||= { lastGreen: null, red: null, interrupted: 0 });

// ---------------------------------------------------------------------------
// Bisect (pure): list = commits after the last green one up to the red one,
// oldest first. lo = index of the last known green (-1 = the base), hi = first
// known red. Done when they are adjacent: the culprit is list[hi].
// ---------------------------------------------------------------------------
export function bisectStart(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const b = { list, lo: -1, hi: list.length - 1, steps: [] };
  return bisectNext(b);
}
export function bisectNext(b) {
  if (b.hi - b.lo <= 1) return { ...b, done: true, culprit: b.list[b.hi], next: null };
  return { ...b, done: false, culprit: null, next: b.list[Math.floor((b.lo + b.hi) / 2)] };
}
export function bisectRecord(b, commit, red) {
  const i = b.list.indexOf(commit);
  if (i < 0) return b;
  const n = { ...b, steps: [...b.steps, { commit, red }] };
  if (red) n.hi = i; else n.lo = i;
  return bisectNext(n);
}

/** A step stays red when one of the KOs of the full run is still KO there. */
export function stillRed(fullKo, stepKo, code) {
  if (!Array.isArray(stepKo)) return code !== 0;
  // A step whose command could not run (or named no test) is red as before (0.145.0).
  if (stepKo.some(id => id.startsWith('testCommand'))) return code !== 0;
  if (!fullKo?.length) return code !== 0;
  return stepKo.some(id => fullKo.includes(id));
}

// ---------------------------------------------------------------------------
// The fix request (Incident) and the chef's alert
// ---------------------------------------------------------------------------
function flakyCompare(f) {
  if (f.worktree == null && f.local == null) return '';
  const r = (n) => (n == null ? 'inconnu' : n === 0 ? 'vert' : 'rouge');
  return ` Test rejoué seul : copie propre (worktree) ${r(f.worktree)}, copie locale ${r(f.local)}${f.worktree !== f.local ? ' — résultats différents : dépend de l’environnement' : ''}.`;
}
export function fixText(name, red) {
  const c = red.bisect?.culprit;
  const what = describeFailures(red.failures);
  return [
    red.cleanCopy
      ? `[COPIE PROPRE ROUGE] La commande de test de ${name} (« ${commandText(red.testCommand)} »), lancée par l'orchestrateur dans une copie propre du commit ${short(red.commit)} (git worktree), échoue alors qu'elle a changé depuis sa dernière validation.`
      : `[NON-RÉGRESSION A POSTERIORI ROUGE] La non-régression complète lancée par l'orchestrateur pendant l'inactivité de l'utilisateur est rouge sur ${name} (commit ${short(red.commit)}).`,
    what ? `Échec : ${what}` : `KO : ${red.ko?.length ? red.ko.join(' ; ') : '(code de sortie non nul, aucun KO détaillé)'}`,
    ...failureLines(red.failures, { max: 10, indent: '  ' }),
    red.ignored?.length ? `Fichier(s) ignoré(s) par git, donc absent(s) d'une copie propre, cité(s) par la sortie : ${red.ignored.map(i => i.file).join(', ')} — les versionner (ou une fixture), ou ne plus en dépendre.` : null,
    red.cleanCopy ? null : c ?`Commit fautif (recherche entre la dernière complète verte ${short(red.good)} et ${short(red.commit)}) : ${short(c)}${red.bisect.subject ? ` « ${red.bisect.subject} »` : ''}.`
      : red.good ? `Commit fautif non isolé entre ${short(red.good)} et ${short(red.commit)}${red.bisect?.why ? ` (${red.bisect.why})` : ''}.` : 'Aucune complète verte connue avant : commit fautif non recherché.',
    red.flaky ? `[INSTABLE] Le commit désigné (${short(red.flaky.commit)}) CRÉE le test en échec : c'est plus probablement un test instable lié à l'environnement qu'une régression.${flakyCompare(red.flaky)} Commence par vérifier la stabilité du test (environnement, horloge, ordre, dépendances locales) avant de chercher une régression de code.` : null,
    red.report ? `Rapport : ${red.report}` : null,
    red.log ? `Sortie : ${red.log}` : null,
    'Corrige la cause (voie Incident) : reproduis avec les tests KO seulement, corrige, relance ces tests et les tests liés aux fichiers modifiés. Ne lance pas de non-régression complète : l’orchestrateur la relancera pendant la prochaine période d’inactivité. Un test d’exigence ne se supprime ni ne s’affaiblit.',
  ].filter(Boolean).join('\n');
}

/** What a red run fails on, comparable between runs (failed test names, else the KO ids). */
export function failureSignature(r) {
  const names = (r?.failures?.tests || []).map(t => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean);
  return [...new Set(names.length ? names : (r?.ko || []))].sort().join('\n');
}
/**
 * Anti-loop: a red run right after an AUTOMATIC fix is not fixed again by itself.
 * Marks it toExamine (same or different failure) and disarms the automatic flag,
 * so only `fix --now` or a later commit lets the sweep fix automatically again.
 * `lastFix` is cleared only by a GREEN full run (not by a green clean-check), so a later red
 * run after a clean-copy fix is held toExamine too.
 */
function holdAfterAutoFix(p, r) {
  const lf = p.lastFix;
  if (!lf?.auto || lf.commit === r.commit) return;
  r.toExamine = { sameFailure: lf.sig === failureSignature(r), fixedCommit: lf.commit, fixAt: lf.at, at: r.at };
  p.lastFix = { ...lf, auto: false };
}

/** Alerts for chef-alerts.mjs (kind `posteriori`): one per red run, once its culprit search is over. */
export function posterioriAlert(name, r) {
  return { kind: 'posteriori', key: `posteriori:${name}:${r.commit}`, project: name, at: r.at,
    red: { commit: r.commit, good: r.good || null, ko: (r.ko || []).slice(0, 8), culprit: r.bisect?.culprit || null, subject: r.bisect?.subject || null,
      why: r.bisect?.why || null, report: r.report || null, fix: r.fix || null,
      failures: r.failures || null, ignored: (r.ignored || []).slice(0, 5), cleanCopy: !!r.cleanCopy, testCommand: r.testCommand || null, toExamine: r.toExamine || null } };
}
export function posterioriAlerts({ logsDir, since }) {
  const st = readState(logsDir);
  const sinceT = Date.parse(since || '') || 0;
  const out = [];
  for (const [name, p] of Object.entries(st.projects)) {
    const r = p.red;
    if (!r || !r.searchDone || r.alerted?.via !== 'chef-alerts' || (Date.parse(r.at || '') || 0) < sinceT) continue;
    out.push(posterioriAlert(name, r));
  }
  return out;
}
/** Culprit search over: chef-alerts carries the alert when on, else the chef is woken directly. */
function raiseRed(deps, name, r, act) {
  let via = 'chef-alerts';
  if (!deps.chefAlertsOn?.()) {
    via = 'direct';
    try { deps.alert?.([posterioriAlert(name, r)]); } catch (e) { via = `échec : ${e.message}`; }
  }
  r.alerted = { at: isoNow(deps.now ?? Date.now()), via };
  act({ event: 'alert', project: name, commit: r.commit, why: via });
}

/**
 * ms of the project's last activity, 0 = none known: the last write of its
 * musician logs (turns, pipeline steps, lanes) and the last check recorded in
 * its .regress/history.ndjson or .regress/live/ — the runs of this program
 * excluded, otherwise its own interrupted run would push the next one back.
 */
export function projectActivityAt(logsDir, name, dir) {
  let at = 0;
  const mtime = (f) => { try { at = Math.max(at, fs.statSync(f).mtimeMs); } catch { /* absent */ } };
  mtime(path.join(logsDir, `${name}.jsonl`));
  try { for (const f of fs.readdirSync(path.join(logsDir, 'lanes', name))) if (f.endsWith('.jsonl')) mtime(path.join(logsDir, 'lanes', name, f)); } catch { /* no lane */ }
  const checkAt = (r) => {
    if (!r || r.launcher?.by === LAUNCHER) return;
    const t = Date.parse(r.endedAt || r.updatedAt || r.startedAt || '');
    if (Number.isFinite(t)) at = Math.max(at, t);
  };
  if (dir) {
    try {
      const lines = fs.readFileSync(path.join(dir, '.regress', 'history.ndjson'), 'utf8').trim().split('\n').slice(-50);
      for (const l of lines) { try { checkAt(JSON.parse(l)); } catch { /* torn line */ } }
    } catch { /* no history */ }
    try { for (const f of fs.readdirSync(path.join(dir, '.regress', 'live'))) if (f.endsWith('.json')) checkAt(readJson(path.join(dir, '.regress', 'live', f))); } catch { /* none */ }
  }
  return at;
}

// ---------------------------------------------------------------------------
// The sweep (all effects injected; the server passes the real ones)
// ---------------------------------------------------------------------------
/**
 * deps:
 *   logsDir, now
 *   settings()              → cleanSettings result (re-read every sweep)
 *   lastActivityAt()        → ms of the user's last sign (gesture or presence), 0 = unknown
 *   bootAt                  → server boot (unknown activity counts from it)
 *   targets(settings)       → targetsOf(...)
 *   busy(name)              → a musician turn in progress on the project
 *   projectActivityAt(name, dir) → ms of the project's last turn, step or check (projectActivityAt)
 *   head(dir)              → HEAD commit of the checkout
 *   revList(dir, a, b)      → commits a..b, oldest first
 *   subject(dir, c)         → commit subject
 *   launch(step)            → { pid } — starts the runner (detached)
 *   alive(pid), kill(pid)
 *   dispatchFix(name, text) → launches the fix turn
 *   alert(alerts)           → when chef-alerts is off: wake the chef directly
 *   chefAlertsOn()          → chef-alerts sweeps carry the alert
 *   log(msg)
 * Returns a short verdict for the tests and the debug log.
 */
export function sweep(deps) {
  const { logsDir, now = Date.now(), log = () => {} } = deps;
  const settings = deps.settings();
  let st = readState(logsDir, deps.writer);
  const before = JSON.stringify(st);
  // A sweep that changed nothing writes nothing.
  const save = () => { if (JSON.stringify(st) !== before) saveState(logsDir, st, deps.writer); };
  const out = { actions: [] };
  const act = (ev) => { out.actions.push(ev); journal(logsDir, now, ev); log(`[idle-regression] ${ev.event} ${ev.project || ''} ${ev.why || ev.commit || ''}`.trim()); };

  // Switched off: stop what runs, touch nothing else.
  if (!settings.enabled) {
    if (st.active) { stopActive(deps, st, 'règle coupée', act); save(); }
    return { ...out, off: true };
  }
  const last = Math.max(Number(deps.lastActivityAt?.()) || 0, Number(deps.bootAt) || 0);
  const idleMs = Math.max(0, now - last);
  const idle = idleMs >= settings.idleMin * 60_000;
  out.idle = idle; out.idleMs = idleMs;

  // 1. The step in progress: finished, dead, or to stop.
  let justApplied = false;   // a result was applied in this sweep: the fix waits for the next one
  if (st.active) {
    const a = st.active;
    const res = readJson(a.resultFile);
    if (res) { st.active = null; applyResult(deps, st, a, res, act); justApplied = true; }
    else if (!deps.alive(a.pid)) {
      st.active = null; proj(st, a.project).interrupted++;
      cleanRunWorktree(deps, a);
      act({ event: 'interrupted', project: a.project, step: a.kind, commit: a.commit, why: 'processus arrêté sans résultat' });
    } else if (now - Date.parse(a.startedAt) > (a.timeoutMs || STEP_TIMEOUT_MS)) {
      stopActive(deps, st, `délai dépassé (${Math.round((a.timeoutMs || STEP_TIMEOUT_MS) / 60_000)} min)`, act);
    } else if (!idle) {
      stopActive(deps, st, 'activité de l’utilisateur reprise', act);
    } else if (deps.busy(a.project)) {
      stopActive(deps, st, 'un musicien est en cours sur le projet', act);
    } else { save(); return { ...out, running: a }; }
  }
  if (!idle) { save(); return { ...out, waiting: `utilisateur actif il y a ${Math.round(idleMs / 60_000)} min (seuil ${settings.idleMin} min)` }; }

  // 2. Next work, one step at a time for the whole fleet: fix, bisect, full.
  // The project itself must be quiet for idleMin too (end of its last turn,
  // step or check): an idle user is not enough (2026-10-29, full run started
  // 30 s after the last delivery check of a run).
  const quiet = (t) => {
    const failedAt = Date.parse(st.projects[t.name]?.unusable?.at || '');
    if (now - failedAt < UNUSABLE_RETRY_MS) return false;
    const at = Number(deps.projectActivityAt?.(t.name, t.path)) || 0;
    return !at || now - at >= settings.idleMin * 60_000;
  };
  const targets = deps.targets(settings).filter(quiet);
  for (const t of targets) {
    const p = proj(st, t.name);
    if (deps.busy(t.name)) continue;
    const r = p.red;
    if (r && r.searchDone && !r.fix && !r.toExamine && !justApplied) {
      // The failing test is replayed on the current HEAD before any fix (p-20261027T225158-27e5a5):
      // a newer commit may already have fixed it.
      const head = deps.head(t.path);
      if (head && head !== r.commit && deps.stillRedOnHead) {
        let chk = null;
        try { chk = deps.stillRedOnHead(t.name, t.path, r); } catch (e) { log(`[idle-regression] rejeu sur HEAD impossible : ${e.message}`); }
        if (chk && chk.red === false) {
          r.fix = { at: isoNow(now), by: 'inactivité', skipped: `déjà corrigé dans ${short(head)} (le test en échec est vert sur HEAD)` };
          act({ event: 'fix-skipped', project: t.name, commit: r.commit, why: r.fix.skipped });
          save(); return out;
        }
      }
      // A culprit that CREATES the failing test is more likely an unstable, environment-bound test
      // than a regression: say so, and compare the test alone in the worktree and the local copy.
      const culprit = r.bisect?.culprit;
      if (culprit && deps.culpritCreatesTest) {
        let creates = false;
        try { creates = !!deps.culpritCreatesTest(t.path, culprit, r.ko || []); } catch { /* unknown: not flaky */ }
        if (creates) {
          let cmp = {};
          try { cmp = deps.replayCompare?.(t.path, r) || {}; } catch (e) { cmp = { error: e.message }; }
          r.flaky = { reason: 'culprit-creates-test', commit: culprit, ...cmp };
          act({ event: 'flaky', project: t.name, commit: culprit, why: 'le commit fautif crée le test en échec' });
        }
      }
      deps.dispatchFix(t.name, fixText(t.name, r));
      r.fix = { at: isoNow(now), by: 'inactivité' };
      p.lastFix = { at: r.fix.at, commit: r.commit, sig: failureSignature(r), auto: true };
      act({ event: 'fix-dispatched', project: t.name, commit: r.commit });
      save(); return out;
    }
    if (r && !r.searchDone && r.bisect?.next) {
      startStep(deps, st, t, { kind: 'bisect', commit: r.bisect.next, ko: r.ko }, act);
      save(); return out;
    }
  }
  for (const t of targets) {
    const p = proj(st, t.name);
    if (deps.busy(t.name)) continue;
    const head = deps.head(t.path);
    if (!head || head === p.lastGreen?.commit) continue;
    if (p.red && p.red.commit === head) continue; // red already known on this content: wait for a new commit
    // 0.145.0: a declared full run does not use the testCommand; a changed
    // testCommand is first run once in a clean copy (the undeclared full run
    // is itself that check, recorded by applyResult).
    if (t.plan.declared && t.test && cleanCheckNeeded(readCleanChecks(logsDir).projects[t.name], t.test.testCommand, head)) {
      startStep(deps, st, t, { kind: 'clean-check', commit: head }, act);
      save(); return out;
    }
    startStep(deps, st, t, { kind: 'full', commit: head }, act);
    save(); return out;
  }
  save();
  return { ...out, nothing: true };
}

/** A preparation failure: code 70, command never run (no `ran`, no result) — says nothing about the commit. */
export const isUnusable = (res) => res?.code === 70 && !res.ran && !Array.isArray(res.ko);
// Delay before the next attempt on that project: a lasting failure must not relaunch (and notify) every sweep.
const UNUSABLE_RETRY_MS = 60 * 60_000;

/** The runner's own `finally` never ran (killed or dead): its parent removes the worktree. */
function cleanRunWorktree(deps, a) {
  if (a.inPlace || !a.worktree || !fs.existsSync(path.join(a.path, '.git'))) return;
  const log = deps.log || (() => {});
  try { removeWorktree(a.path, a.worktree, { log }); } catch (e) { log(`[idle-regression] nettoyage de ${a.worktree} : ${e.message}`); }
}

function stopActive(deps, st, why, act) {
  const a = st.active;
  // A planned stop (the user came back, a turn started): closed quietly in the register before the kill.
  if (a.bgId) { try { closeProcess(path.dirname(deps.logsDir), a.bgId, { outcome: 'stopped', quiet: true, cause: `arrêt prévu : ${why}` }, { by: 'balayage d’inactivité' }); } catch { /* the safety net closes it */ } }
  // The recorded pid may be dead and reused (server restart): only a process created by our launch is killed.
  try { deps.kill(a.pid, { notAfter: launchedBy(a) }); } catch { /* already gone */ }
  cleanRunWorktree(deps, a);
  st.active = null;
  proj(st, a.project).interrupted++;
  act({ event: 'stopped', project: a.project, step: a.kind, commit: a.commit, why });
}

function startStep(deps, st, t, { kind, commit, ko = null }, act) {
  const id = `${kind}-${short(commit)}-${Date.now().toString(36)}`;
  const dir = path.join(stepsDir(deps.logsDir), t.name);
  fs.mkdirSync(dir, { recursive: true });
  const suites = (ko || []).filter(x => x.startsWith('suite:')).map(x => x.slice(6));
  const clean = kind === 'clean-check';
  const useBisect = kind === 'bisect' && t.plan.bisect && ko?.length && suites.length === ko.length;
  const inPlace = clean ? false : t.plan.inPlace;
  const report = inPlace ? `.regress/report-idle-${id}.json` : null;
  const tc = t.test?.testCommand;
  const argv = clean ? (typeof tc === 'string' ? ['__shell__', tc] : tc)
    : fillArgv(useBisect ? t.plan.bisect : t.plan.full, { ref: commit, report: report || '', suites: suites.join(',') });
  const step = {
    id, project: t.name, path: t.path, kind, commit, argv, inPlace, report,
    resultFile: path.join(dir, `${id}.result.json`), logFile: path.join(dir, `${id}.log`),
    worktree: inPlace ? null : path.join(dir, `wt-${id}`), // one per run: a leftover never blocks the next ones
    timeoutMs: clean ? (t.test?.timeoutMin ? t.test.timeoutMin * 60_000 * 2 : STEP_TIMEOUT_MS)
      : (t.plan.timeoutMin ? t.plan.timeoutMin * 60_000 * (t.plan.declared ? 1 : 2) : STEP_TIMEOUT_MS),
    ...(clean || (kind === 'full' && !t.plan.declared && tc) ? { testCommand: tc } : {}),
    // declared full run: the areas' commands run after it (runStep); never for a bisect or a clean check
    ...(!clean && !useBisect && t.plan.declared && t.plan.areaCommands?.length ? { areaCommands: t.plan.areaCommands } : {}),
  };
  if (fs.existsSync(path.join(t.path, '.git'))) {
    try { removeOrphanWorktrees(t.path, dir, { log: deps.log || (() => {}) }); } catch (e) { deps.log?.(`[idle-regression] nettoyage des worktrees orphelins : ${e.message}`); }
  }
  fs.writeFileSync(path.join(dir, `${id}.step.json`), JSON.stringify(step, null, 2));
  const { pid, bgId = null } = deps.launch(step);
  st.active = { ...step, pid, ...(bgId ? { bgId } : {}), startedAt: isoNow(deps.now ?? Date.now()), stepFile: path.join(dir, `${id}.step.json`) };
  act({ event: 'started', project: t.name, step: kind, commit, argv });
}

function applyResult(deps, st, a, res, act) {
  const p = proj(st, a.project);
  const red = res.code !== 0;
  const at = res.endedAt || isoNow(deps.now);
  // Neither red nor green: no clean-check record, no bisect progress, no alert; retried later.
  // `p.unusable` is mutated in place: sweep state, confined to one pass, read from disk and rewritten by save().
  if (isUnusable(res)) {
    p.unusable = { at, commit: a.commit, kind: a.kind, why: res.why || null };
    act({ event: 'unusable', project: a.project, step: a.kind, commit: a.commit, why: `infrastructure : ${res.why || `code ${res.code}`}` });
    return;
  }
  delete p.unusable;
  // 0.145.0: every run of the testCommand in a clean copy is recorded (clean-check.json).
  if (a.testCommand) {
    const c = { testCommand: a.testCommand, commit: a.commit, ok: !red, code: res.code, at, failures: res.failures || null, ignored: res.ignored || [], log: a.logFile, by: LAUNCHER };
    c.summary = summarize(c);
    try { recordCleanCheck(deps.logsDir, a.project, c); } catch { /* the state below still holds the result */ }
  }
  if (a.kind === 'clean-check') {
    if (!red) {
      if (p.red?.cleanCopy) { act({ event: 'repaired', project: a.project, commit: a.commit, was: p.red.commit }); p.red = null; }
      act({ event: 'clean-green', project: a.project, commit: a.commit });
      return;
    }
    p.red = { commit: a.commit, at, ko: res.ko || [], failures: res.failures || null, ignored: res.ignored || [], report: null, log: a.logFile, good: null, code: res.code,
      cleanCopy: true, testCommand: a.testCommand, searchDone: true, bisect: { culprit: null, why: 'commande de test rouge dans une copie propre' } };
    holdAfterAutoFix(p, p.red);
    act({ event: 'red', project: a.project, commit: a.commit, ko: p.red.ko.slice(0, 8), why: 'copie propre' });
    raiseRed(deps, a.project, p.red, act);
    return;
  }
  if (a.kind === 'full') {
    if (!red) {
      p.lastGreen = { commit: a.commit, at: res.endedAt || isoNow(deps.now), report: res.report || null };
      if (p.red) act({ event: 'repaired', project: a.project, commit: a.commit, was: p.red.commit });
      p.red = null; p.lastFix = null;
      act({ event: 'green', project: a.project, commit: a.commit });
      return;
    }
    const good = p.lastGreen?.commit || null;
    const r = { commit: a.commit, at, ko: res.ko || [], report: res.report || null, log: a.logFile, good, code: res.code,
      ...(res.failures ? { failures: res.failures } : {}), ...(res.ignored?.length ? { ignored: res.ignored } : {}) };
    if (!good) { r.searchDone = true; r.bisect = { culprit: null, why: 'aucune complète verte connue avant' }; }
    else {
      const list = deps.revList(a.path, good, a.commit);
      const b = bisectStart(list);
      if (!b) { r.searchDone = true; r.bisect = { culprit: null, why: 'aucun commit entre la dernière verte et la rouge' }; }
      else { r.bisect = b; r.searchDone = b.done; if (b.done) r.bisect.subject = deps.subject(a.path, b.culprit); }
    }
    holdAfterAutoFix(p, r);
    p.red = r;
    act({ event: 'red', project: a.project, commit: a.commit, ko: r.ko.slice(0, 8) });
    if (r.searchDone) { act({ event: 'culprit', project: a.project, commit: r.bisect?.culprit || null, why: r.bisect?.why || null }); raiseRed(deps, a.project, r, act); }
    return;
  }
  // bisect step
  const r = p.red;
  if (!r || !r.bisect?.list) return;
  if (res.code !== 0 && res.code !== 1 && !Array.isArray(res.ko)) {
    r.searchDone = true;
    r.bisect = { ...r.bisect, culprit: null, next: null, why: `essai inexploitable sur ${short(a.commit)} (code ${res.code}) : entre ${short(r.bisect.list[r.bisect.lo + 1])} et ${short(r.bisect.list[r.bisect.hi])}` };
    act({ event: 'culprit', project: a.project, commit: null, why: r.bisect.why });
    raiseRed(deps, a.project, r, act);
    return;
  }
  r.bisect = bisectRecord(r.bisect, a.commit, stillRed(r.ko, res.ko, res.code));
  if (r.bisect.done) {
    r.searchDone = true;
    r.bisect.subject = deps.subject(a.path, r.bisect.culprit);
    act({ event: 'culprit', project: a.project, commit: r.bisect.culprit });
    raiseRed(deps, a.project, r, act);
  }
}

// ---------------------------------------------------------------------------
// Real effects (server side)
// ---------------------------------------------------------------------------
function git(dir, args) {
  const r = gitSync(['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
}
// Read from git's files: this runs for every project at each sweep, on the server's loop.
export const gitHead = (dir) => {
  const read = readHeadFromFiles(dir);
  return read === undefined ? git(dir, ['rev-parse', 'HEAD']).out || null : read;
};
export const gitRevList = (dir, a, b) => git(dir, ['rev-list', '--reverse', '--first-parent', `${a}..${b}`]).out.split('\n').filter(Boolean);
/** True when `commit` adds a file that is one of the failing tests (suite:<name>.mjs, or a path named by a KO). */
export function gitCommitCreatesTest(dir, commit, ko = []) {
  const added = git(dir, ['diff-tree', '--no-commit-id', '--name-only', '--diff-filter=A', '-r', commit]).out.split(/\r?\n/).filter(Boolean);
  const wanted = (ko || []).map(k => String(k).replace(/^(suite|test):/, ''));
  if (added.some(f => wanted.some(w => w && (f === w || f.endsWith(`/${w}`) || f.endsWith(`/${w}.mjs`))))) return true;
  // A project with a testCommand reports a case title (test:<title>), not a path: look for the
  // title in the content of the files this commit adds.
  const titles = (ko || []).filter(k => /^test:/.test(String(k))).map(k => String(k).slice(5).trim()).filter(t => t.length >= 4);
  if (!titles.length) return false;
  return added.slice(0, 50).some(f => {
    const r = git(dir, ['show', `${commit}:${f}`]);
    return r.ok && titles.some(t => r.out.includes(t));
  });
}
export const gitSubject = (dir, c) => git(dir, ['log', '-1', '--format=%s', c]).out.slice(0, 160) || null;

/**
 * Starts the runner (idle-regression-runner.mjs, never imported), detached from the server,
 * through THE launch of background processes (0.217.0: recorded, supervised, end notice).
 * `pid` is the supervisor's: killing its tree stops the runner too.
 */
export function launchRunner(step, { root = OWN_ROOT, env = process.env } = {}) {
  const r = launchDetached(root, {
    kind: 'idle-regression', project: step.project, label: `${step.kind} de ${step.project} sur ${short(step.commit)}`, ref: step.id,
    scriptPath: path.join(root, 'scripts', 'idle-regression-runner.mjs'), args: [path.join(path.dirname(step.resultFile), `${step.id}.step.json`)],
    cwd: root, env: { ORCH_REGRESS_LAUNCHER: LAUNCHER, ORCH_TURN_PROJECT: '', ORCH_TURN_STEP: '' },
    deadlineMin: Math.ceil((step.timeoutMs || STEP_TIMEOUT_MS) / 60_000) + 60,
  }, { env });
  return { pid: Number(r.out) || null, bgId: r.entry.id };
}

// `startedAt` is stamped from the sweep's clock read just before the launch, so the
// supervisor is created a little after it; a reused pid is created much later.
export const LAUNCH_SLACK_MS = 60_000;
/** Latest creation time of the process an active step launched (pure). → ms or null */
export const launchedBy = (active) => {
  const t = Date.parse(active?.startedAt || '');
  return Number.isFinite(t) ? t + LAUNCH_SLACK_MS : null;
};

/**
 * `notAfter` (2026-12-17): the root must have been created by then. Without it, a pid
 * recorded before a server restart and reused since is killed with its tree
 * (_test_chef_pause_reply.mjs killed mid-run, exit 1 without output, in run
 * p-20261217T154731-be0839).
 */
export function killTree(pid, { notAfter = null } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  // 0.217.1: proven descendants only, never `/T` (stale parent ids reach strangers).
  if (process.platform === 'win32') killProvenTree(pid, { notAfter });
  else { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } }
}

export function statusLines(logsDir, settings) {
  const st = readState(logsDir);
  const L = [describeSettings(settings)];
  if (st.active) L.push(`en cours : ${st.active.kind} de ${st.active.project} sur ${short(st.active.commit)} (processus ${st.active.pid}, depuis ${st.active.startedAt})`);
  for (const [name, p] of Object.entries(st.projects)) {
    L.push(`${name} : dernière complète verte ${p.lastGreen ? `${short(p.lastGreen.commit)} (${p.lastGreen.at})` : 'aucune'}${p.interrupted ? ` · ${p.interrupted} arrêt(s)` : ''}`);
    if (p.red) L.push(`   ROUGE sur ${short(p.red.commit)} — KO : ${(p.red.ko || []).slice(0, 6).join(' ; ') || '?'} — ${p.red.searchDone ? `fautif : ${p.red.bisect?.culprit ? short(p.red.bisect.culprit) : `non isolé (${p.red.bisect?.why || '?'})`}` : 'recherche du commit fautif en cours'} — correction : ${p.red.fix ? `lancée ${p.red.fix.at}` : p.red.toExamine ? `projet à examiner (${p.red.toExamine.sameFailure ? 'échec identique' : 'échec différent'} après la correction automatique sur ${short(p.red.toExamine.fixedCommit)}) — pas de nouvelle correction automatique ; fix ${name} --now, ou un nouveau commit` : 'à lancer pendant l’inactivité'}`);
  }
  return L;
}

/** `fix <project> --now`: the user asked for the fix now, whatever the activity. */
export function markFixRequested(logsDir, name, { now = Date.now() } = {}) {
  fs.mkdirSync(logsDir, { recursive: true });
  const marked = withExclusiveLock(stateLock(logsDir), () => {
    const st = readState(logsDir);
    const p = st.projects[name];
    if (!p?.red) return { ok: false, why: `aucune non-régression a posteriori rouge pour ${name}` };
    if (p.red.fix) return { ok: false, why: `correction déjà lancée le ${p.red.fix.at}` };
    const fix = { at: isoNow(now), by: USER_FIX_BY };
    const red = { ...p.red, fix };
    const lastFix = { at: fix.at, commit: red.commit, sig: failureSignature(red), auto: false };
    saveState(logsDir, { ...st, projects: { ...st.projects, [name]: { ...p, red, lastFix } } });
    return { ok: true, red };
  });
  if (!marked.ok) return marked;
  journal(logsDir, now, { event: 'fix-dispatched', project: name, commit: marked.red.commit, by: 'utilisateur' });
  return { ok: true, text: fixText(name, marked.red), red: marked.red };
}

async function cli() {
  const [cmd, ...rest] = process.argv.slice(2);
  const root = OWN_ROOT;
  const logsDir = path.join(root, 'logs');
  if (cmd === 'status' || !cmd) { console.log(statusLines(logsDir, readSettings(root)).join('\n')); return; }
  if (cmd === 'fix') {
    const name = rest.find(a => !a.startsWith('--'));
    if (!name || !rest.includes('--now')) { console.error('usage: idle-regression.mjs fix <projet> --now   (correction lancée tout de suite, à la demande de l’utilisateur)'); process.exit(64); }
    const r = markFixRequested(logsDir, name);
    if (!r.ok) { console.error(`[idle-regression] ${r.why}`); process.exit(2); }
    const d = spawnSync(process.execPath, [path.join(root, 'scripts', 'dispatch.mjs'), name, r.text, '--source', LAUNCHER, '--queue-if-busy'], { stdio: 'inherit', windowsHide: true });
    process.exit(d.status ?? 1);
  }
  console.error('usage: node scripts/idle-regression.mjs status | fix <projet> --now');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await cli();
