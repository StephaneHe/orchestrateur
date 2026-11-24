#!/usr/bin/env node
// ============================================================================
// scripts/_test_task_reconcile.mjs — morning reconciliation of the chef's tasks
// against what was really delivered (0.206.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim in docs/USER_REQUIREMENTS.md: « oui » —
// after two batches of work vanished without telling anyone (a lane task that
// failed its release check, only recorded in unintegrated.json; a lane task cut
// by a server restart).
//
// Protects (task-reconcile.mjs, fleet-maintenance.mjs), on a private root with
// the real requests registry:
//   1. a task of the chef (`--callback chef`) older than the delay with neither
//      report nor delivery is flagged, with project, extract, last known state,
//      branch and diff when there are some, commits of the project since;
//   2. the two real cases: a lane task whose integration is paused
//      (unintegrated.json) and a lane task interrupted (marker), auto-closed;
//   3. never flagged: a report of the project to the chef, a result read, an
//      integrated lane task, a too recent task, a task without callback to the
//      chef, a task cancelled on purpose, a task still running, a task waiting
//      on a pause; a task already reported is not flagged twice;
//   4. fleet-maintenance.mjs: the list is in the daily report (worth reporting),
//      the pass runs once a day from the morning hour.
//
//   node scripts/_test_task_reconcile.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import * as RQ from './requests.mjs';
import * as TR from './task-reconcile.mjs';
import * as FM from './fleet-maintenance.mjs';
import { FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1500)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-taskrec-'));
const ROOT = path.join(T, 'root');
const LOGS = path.join(ROOT, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
process.env.ORCH_BROWSER_GUARD_DIR = path.join(T, 'guard-empty'); // never the machine's real registry
const NOW = Date.now();
const H = 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });

// A real repository for the project of the lost lane task: one commit after the launch.
const repoB = path.join(T, 'ProjB');
fs.mkdirSync(repoB);
git(repoB, 'init', '-q');
fs.writeFileSync(path.join(repoB, 'a.txt'), 'a\n');
git(repoB, 'add', '-A');
git(repoB, 'commit', '-q', '-m', 'travail en cours');

const PROJECTS = ['ProjA', 'ProjB', 'ProjC', 'ProjD', 'ProjE', 'ProjF', 'ProjG', 'ProjH', 'ProjI', 'ProjJ'];
fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ conductor: 'chef',
  projects: [{ name: 'chef', path: path.join(T, 'Chef') }, ...PROJECTS.map(p => ({ name: p, path: p === 'ProjB' ? repoB : path.join(T, p) }))] }));
fs.writeFileSync(path.join(ROOT, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, fleetMaintenance: { enabled: true, looseMax: 100_000 } }));

// One request of the chef, its tasks launched at various times.
const req = RQ.createRequest(LOGS, { project: 'chef', text: 'Lance les lots d’amélioration', now: NOW - 30 * H });
const task = (projet, demande, { at = NOW - 20 * H, callback = 'chef', turn = null } = {}) => {
  const t = RQ.addTask(LOGS, req.id, { projet, demande, launch: { callback, source: 'chef' }, now: at });
  RQ.ackTask(LOGS, t.id, { where: 'log', log: path.join(LOGS, `${projet}.jsonl`), offset: 0, hash: 'h-' + projet, turn: turn || `turn-${projet}`, pid: 999_999_1 }, { now: at + 1000 });
  return t;
};
const setTask = (n, fn) => RQ.updateRequest(LOGS, req.id, (r) => { fn(r.tasks.find(x => x.n === n)); });

// A — lot 1: lane task whose integration is paused (release check failed).
const tA = task('ProjA', 'Lot 1 : vérifications longues détachées', { turn: 'turn-A' });
fs.mkdirSync(path.join(LOGS, 'lanes', 'ProjA'), { recursive: true });
fs.writeFileSync(path.join(LOGS, 'lanes', 'ProjA', 'unintegrated.json'), JSON.stringify([{ branch: 'lane/1/turn-A', task: 'turn-A', title: 'Lot 1', lane: 1, reason: 'release-check', why: 'contrôle de release rouge (2 parcours navigateur)', diff: 'logs/lanes/ProjA/1.release.diff', at: iso(NOW - 18 * H) }]));
setTask(tA.n, (t) => { t.state = 'réussie'; });
// B — lot 4: lane task cut by a restart, then auto-closed by the sweep.
const tB = task('ProjB', 'Lot 4 : moins d’interruptions', { turn: 'turn-B' });
fs.writeFileSync(path.join(LOGS, 'ProjB.jsonl'), JSON.stringify({ type: 'system', subtype: 'lane_task', lane: 1, task: 'turn-B', branch: 'lane/1/turn-B', state: 'interrupted', cause: 'processus disparu (redémarrage du serveur)', diff: 'logs/lanes/ProjB/1.interrupted.diff', timestamp: iso(NOW - 19 * H) }) + '\n');
setTask(tB.n, (t) => { t.state = 'annulée'; t.autoClosed = { at: iso(NOW - 10 * H), from: 'en_cours', why: 'close d’office : en cours depuis 7 h sans tour vivant' }; });
// C — the musician reported to the chef: delivered.
task('ProjC', 'Analyse du journal');
fs.writeFileSync(path.join(LOGS, 'chef.jsonl'), JSON.stringify({ type: 'user_prompt', source: 'ProjC', text: 'Compte rendu : fait', timestamp: iso(NOW - 15 * H) }) + '\n');
// D — result read by the registry: delivered.
const tD = task('ProjD', 'Corrige le bouton');
setTask(tD.n, (t) => { t.state = 'réussie'; });
// E — too recent.
task('ProjE', 'Tâche récente', { at: NOW - 2 * H });
// F — no callback to the chef.
task('ProjF', 'Sans rappel', { callback: null });
// G — cancelled on purpose.
const tG = task('ProjG', 'Annulée par le chef');
setTask(tG.n, (t) => { t.state = 'annulée'; });
// H — still running: living turn of its musician.
task('ProjH', 'Longue tâche en cours');
fs.writeFileSync(path.join(LOGS, 'ProjH.pid'), String(process.pid));
// I — lane task integrated (marker with a commit).
task('ProjI', 'Lot intégré', { turn: 'turn-I' });
fs.writeFileSync(path.join(LOGS, 'ProjI.jsonl'), JSON.stringify({ type: 'system', subtype: 'lane_task', lane: 1, task: 'turn-I', branch: 'lane/1/turn-I', state: 'done', outcome: 'integrated', commit: 'abc1234def', turnEnd: true, timestamp: iso(NOW - 18 * H) }) + '\n');
// J — waiting on a pause (the chef is woken for it) / then a stuck one without anything.
const tJ = task('ProjJ', 'Exécution en pause');
setTask(tJ.n, (t) => { t.state = 'en_cours'; t.waiting = { pause: 'p-x' }; });
const tK = task('ProjD', 'Tour mort sans résultat');
setTask(tK.n, (t) => { t.state = 'à_traiter'; t.error = { code: 'sans-résultat', why: 'le tour s’est arrêté sans résultat' }; });
// C2 — a second task of ProjC, silent: the one report of ProjC went to the first task.
const tC2 = task('ProjC', 'Second lot muet', { at: NOW - 19 * H });
setTask(tC2.n, (t) => { t.state = 'annulée'; t.autoClosed = { at: iso(NOW - 8 * H), from: 'en_cours', why: 'close d’office' }; });
// J2 — lane task not integrated, but its project reported to the chef AFTER the lane ended: the chef knows.
task('ProjJ', 'Lot repris à la main', { turn: 'turn-J2' });
fs.mkdirSync(path.join(LOGS, 'lanes', 'ProjJ'), { recursive: true });
fs.writeFileSync(path.join(LOGS, 'lanes', 'ProjJ', 'unintegrated.json'), JSON.stringify([{ branch: 'lane/1/turn-J2', task: 'turn-J2', why: 'conflit', at: iso(NOW - 17 * H) }]));
fs.appendFileSync(path.join(LOGS, 'chef.jsonl'), JSON.stringify({ type: 'user_prompt', source: 'ProjJ', text: 'Lot repris et livré', timestamp: iso(NOW - 16 * H) }) + '\n');

// ---------------------------------------------------------------------------
section('1-3. rapprochement (lecture seule, essai)');
{
  const res = TR.reconcileTasks({ root: ROOT, now: NOW, dryRun: true });
  const ids = res.flagged.map(f => f.projet).sort();
  ok(JSON.stringify(ids) === JSON.stringify(['ProjA', 'ProjB', 'ProjC', 'ProjD']), 'signalées : intégration en pause, couloir interrompu, tâche muette d’un projet qui a rendu compte d’une autre, tour mort sans résultat — rien d’autre', JSON.stringify(res, null, 1));
  const A = res.flagged.find(f => f.projet === 'ProjA');
  ok(A && /intégration en pause/.test(A.state) && A.branch === 'lane/1/turn-A' && A.diff === 'logs/lanes/ProjA/1.release.diff', 'lot 1 : « réussie » au registre mais non intégrée → signalée avec branche et diff', JSON.stringify(A));
  const B = res.flagged.find(f => f.projet === 'ProjB');
  ok(B && /couloir 1 : processus disparu/.test(B.state) && B.branch === 'lane/1/turn-B' && B.diff && B.commits?.length === 1, 'lot 4 : couloir interrompu, close d’office → signalée avec cause, branche, diff et commits du projet', JSON.stringify(B));
  const C2 = res.flagged.find(f => f.projet === 'ProjC');
  ok(C2 && /Second lot muet/.test(C2.extract), 'un compte rendu ne vaut que pour UNE tâche (la première lancée) : la seconde, muette, est signalée', JSON.stringify(C2));
  const K = res.flagged.find(f => f.projet === 'ProjD');
  ok(K && /^à_traiter — le tour s’est arrêté sans résultat/.test(K.state) && /Tour mort/.test(K.extract), 'dernier état connu du registre', JSON.stringify(K));
  const text = TR.reconcileText(res, { now: NOW });
  ok(/tâches confiées sans compte rendu ni livraison/.test(text) && text.includes('ProjA') && text.includes('« Lot 1 : vérifications longues détachées »') && /lancée il y a 20 h/.test(text) && text.includes('branche lane/1/turn-B') && text.includes('diff logs/lanes/ProjB/1.interrupted.diff') && /1 commit\(s\) du projet depuis/.test(text) && /requests\.mjs retry/.test(text),
    'liste courte pour le chef : projet, extrait, dernier état, branche, diff, commits', text);
  ok(!fs.existsSync(path.join(LOGS, TR.STATE_FILE)), 'essai : rien d’écrit');
}

section('3b. jamais deux fois la même tâche');
{
  const first = TR.reconcileTasks({ root: ROOT, now: NOW });
  const second = TR.reconcileTasks({ root: ROOT, now: NOW + H });
  ok(first.flagged.length === 4 && second.flagged.length === 0, 'une tâche signalée ne l’est plus au passage suivant', JSON.stringify(second));
  fs.rmSync(path.join(LOGS, TR.STATE_FILE));
}

section('3c. règles pures');
{
  const base = { launch: { callback: 'chef' }, launchedAt: iso(NOW - 20 * H), state: 'en_cours', history: [] };
  ok(TR.judgeTask(base, { live: true }, { now: NOW }).skip === 'en cours' && TR.judgeTask(base, { live: false }, { now: NOW }).flag, 'en cours seulement si le musicien a un tour vivant');
  ok(TR.judgeTask({ ...base, launchedAt: iso(NOW - 9 * 24 * H) }, {}, { now: NOW }).skip === 'trop ancienne', 'au-delà de 7 jours : plus regardée');
  const claim = (reports) => (ref) => reports.find(a => a >= ref) || null;
  ok(TR.judgeTask(base, { claim: claim([iso(NOW - 25 * H)]) }, { now: NOW }).flag && TR.judgeTask(base, { claim: claim([iso(NOW - 5 * H)]) }, { now: NOW }).delivered, 'un compte rendu ANTÉRIEUR au lancement ne compte pas ; postérieur, oui');
  const lane = { ...base, state: 'réussie' };
  const unint = { branch: 'lane/1/x', why: 'conflit', at: iso(NOW - 10 * H) };
  ok(TR.judgeTask(lane, { unintegrated: unint, claim: claim([iso(NOW - 15 * H)]) }, { now: NOW }).flag && TR.judgeTask(lane, { unintegrated: unint, claim: claim([iso(NOW - 5 * H)]) }, { now: NOW }).delivered, 'couloir non intégré : seul un compte rendu postérieur à sa fin compte');
}

section('4. maintenance quotidienne');
{
  const morning = new Date(NOW); morning.setHours(7, 0, 0, 0);
  const early = new Date(NOW); early.setHours(5, 0, 0, 0);
  ok(!FM.isDue({}, early.getTime()) && FM.isDue({}, morning.getTime()), 'chaque matin : pas avant 6 h (heure locale)');
  const yesterday = new Date(morning.getTime() - 24 * H + 2 * H);
  ok(FM.isDue({ lastRun: { at: yesterday.toISOString() } }, morning.getTime()) && !FM.isDue({ lastRun: { at: new Date(morning.getTime() - H).toISOString() } }, morning.getTime() + 2 * H), 'une fois par jour : la veille ⇒ due, ce matin ⇒ faite');
  const m = await FM.runMaintenance({ root: ROOT, ifDue: true, notify: false, now: NOW, morningHour: 0, tmp: path.join(T, 'tmp-empty') });
  ok(m.followUp?.flagged?.length === 4 && FM.worthReporting(m) && /tâches confiées sans compte rendu ni livraison \(plus de 12 h\) : 4/.test(m.text), 'le rapport de maintenance porte la liste et part au chef', m.text || JSON.stringify(m));
  const j = fs.readFileSync(path.join(LOGS, FM.JOURNAL_FILE), 'utf8').trim().split('\n').map(l => JSON.parse(l)).at(-1);
  ok(j.followUp?.length === 4, 'journal de la maintenance : tâches signalées');
}

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
