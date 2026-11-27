#!/usr/bin/env node
// ============================================================================
// scripts/_test_orphan_worktree.mjs — a worktree left behind by a killed run
// never blocks the next runs, and a preparation failure is not a red result
// ============================================================================
//
// Reproduces incident p-20261126T163446-63934b: the user came back, the full
// run was killed during `git worktree add` (the runner's finally never ran), a
// « locked initializing » entry stayed on a missing folder, every later run
// ended with code 70 before any test, and code 70 was counted « red » (a
// bisect, an alert and an Incident run for nothing).
//
//   1. removeWorktree also removes a locked entry (folder present or not);
//      addCleanWorktree then succeeds on the same path.
//   2. Code 70 (no test run) = unusable attempt: no red, no bisect, no alert,
//      no fix. A test command that itself exits 70 without a report is a real
//      red, not a preparation failure.
//   3. Stop on resumed activity: the parent cleans the killed run's worktree.
//   4. One worktree path per run, and orphan entries are cleaned up.
//   5. A removal refused by git (unlock, remove, prune) is logged with the
//      worktree path, or the repository path for a prune alone.
//   6. Unusable attempt: the last green full run stays intact and the journal
//      gets an « unusable » event, neither « red » nor « green »; a code 70
//      with failed tests (KO) is still a red.
//   7. After an unusable attempt, the project's full run is not relaunched
//      before 60 min (hence no new infrastructure notice, one being sent at
//      the end of each launch), then it is relaunched on the same commit.
//   8. The orphan cleanup only removes trial worktrees under the project's trials
//      folder: never the running trial's, never a user's worktree elsewhere in
//      the repository, even one whose folder is temporarily missing.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import * as IR from './idle-regression.mjs';
import { addCleanWorktree, removeWorktree } from './clean-copy-check.mjs';
import { runStep } from './idle-regression-runner.mjs';

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const section = (n) => console.log(`\n── ${n}`);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const git = (dir, ...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', windowsHide: true });
const MIN = 60_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function repo(W) {
  const P = path.join(W, 'proj');
  git(W, 'init', '-q', P);
  fs.writeFileSync(path.join(P, 'a.txt'), '1');
  git(P, 'add', '-A'); git(P, 'commit', '-qm', 'base');
  return { P, head: git(P, 'rev-parse', 'HEAD').stdout.trim() };
}
/** Is `wt` still registered as a worktree of P? (by its last two segments: git prints long, forward-slash paths) */
const registered = (P, wt) => {
  const tail = `/${path.basename(path.dirname(wt))}/${path.basename(wt)}`.toLowerCase();
  return git(P, 'worktree', 'list', '--porcelain').stdout.split('\n').some(l => l.startsWith('worktree ') && l.trim().toLowerCase().endsWith(tail));
};
/** What a run killed during `git worktree add` leaves: a locked « initializing » entry. */
function leaveLocked(P, wt, head, { keepDir = false } = {}) {
  git(P, 'worktree', 'add', '--detach', wt, head);
  git(P, 'worktree', 'lock', '--reason', 'initializing', wt);
  if (!keepDir) fs.rmSync(wt, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('1. Entrée verrouillée « initializing » : retirée, la préparation suivante réussit');
{
  const W = tmp('orch-orphan-1-');
  const { P, head } = repo(W);
  const wt = path.join(W, 'wt');

  leaveLocked(P, wt, head);
  ok(registered(P, wt) && !fs.existsSync(wt), 'état de l’incident reproduit : entrée verrouillée sur un dossier absent');
  const w = addCleanWorktree(P, wt, head, { setup: false });
  ok(w.ok && fs.existsSync(path.join(wt, 'a.txt')), `dossier absent : addCleanWorktree réussit (${w.ok ? 'ok' : w.out.trim().split('\n').pop()})`);
  removeWorktree(P, wt);
  ok(!registered(P, wt) && !fs.existsSync(wt), 'retiré ensuite normalement');

  const wt2 = path.join(W, 'wt-present');
  leaveLocked(P, wt2, head, { keepDir: true });
  removeWorktree(P, wt2);
  ok(!fs.existsSync(wt2) && !registered(P, wt2), 'dossier présent : removeWorktree retire aussi l’entrée verrouillée');

  const wt3 = path.join(W, 'wt-absent');
  leaveLocked(P, wt3, head);
  removeWorktree(P, wt3);
  ok(!registered(P, wt3), 'dossier absent : removeWorktree retire l’entrée verrouillée');
  fs.rmSync(W, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
/** The idle sweep with injected effects, one project, user away. */
function harness(L, dir = L) {
  const h = { now: Date.parse('2026-11-26T03:00:00Z'), head: 'a'.repeat(40), activity: 0, launched: [], killed: [], fixes: [], alerts: [], list: [] };
  const alive = new Set();
  h.deps = () => ({
    logsDir: L, now: h.now, bootAt: 0,
    settings: () => IR.cleanSettings({ enabled: true, since: '2026-11-01T00:00:00Z', idleMin: 30 }),
    lastActivityAt: () => h.activity,
    targets: () => [{ name: 'P', path: dir, plan: { full: ['run'], bisect: null, inPlace: false } }],
    busy: () => false, head: () => h.head, revList: () => h.list, subject: () => 'sujet',
    launch: (step) => { const pid = 6000 + h.launched.length; alive.add(pid); h.launched.push({ ...step, pid }); return { pid }; },
    alive: (pid) => alive.has(pid), kill: (pid) => { h.killed.push(pid); alive.delete(pid); },
    dispatchFix: (name, text) => h.fixes.push({ name, text }), alert: (a) => h.alerts.push(...a), chefAlertsOn: () => false,
  });
  /** The next idle window: launch what is due. */
  h.window = () => { h.now += 31 * MIN; IR.sweep(h.deps()); };
  /** The last launched step ends with `res`. */
  h.finish = (res) => {
    fs.writeFileSync(h.launched.at(-1).resultFile, JSON.stringify({ ...res, endedAt: new Date(h.now).toISOString() }));
    h.now += MIN; IR.sweep(h.deps());
  };
  h.project = () => IR.readState(L).projects.P;
  return h;
}
const UNUSABLE = { code: 70, ko: null, why: 'worktree impossible' };

section('2. Code 70 (préparation en échec, aucun test lancé) : ni rouge, ni bissection, ni incident');
{
  const L = tmp('orch-orphan-2-');
  const h = harness(L);
  h.window(); h.finish({ code: 0, ko: [] });
  const green = h.head;
  h.head = 'b'.repeat(40); h.list = ['c'.repeat(40), h.head];
  h.window();
  h.finish(UNUSABLE);
  ok(!h.project().red, 'complète en code 70 : le projet n’est pas marqué rouge');
  ok(h.project().lastGreen?.commit === green, 'la dernière complète verte est conservée');
  h.window(); h.window();
  ok(!h.launched.some(s => s.kind === 'bisect'), 'aucune recherche du commit fautif');
  ok(h.alerts.length === 0, 'aucune alerte « non-régression rouge »');
  ok(h.fixes.length === 0, 'aucune correction (voie Incident) lancée sur le projet');
  fs.rmSync(L, { recursive: true, force: true });
}

// The real runner, supervised as bg-run.mjs does it: its end notice (background process
// register, 0.217.0) is what reaches the chef.
{
  const W = tmp('orch-orphan-notice-');
  const { P } = repo(W);
  const step = { id: 'full-x', project: 'P', path: P, kind: 'full', commit: 'f'.repeat(40), argv: ['__shell__', 'node -e 0'], inPlace: false, report: null,
    resultFile: path.join(W, 'r.json'), logFile: path.join(W, 'r.log'), worktree: path.join(W, 'wt') };
  const stepFile = path.join(W, 'step.json'), report = path.join(W, 'bg-report.json');
  fs.writeFileSync(stepFile, JSON.stringify(step));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'idle-regression-runner.mjs'), stepFile], { encoding: 'utf8', windowsHide: true, timeout: 60_000,
    env: { ...process.env, ORCH_BG_REPORT: report, ORCH_BG_PARENT: String(process.pid) } });
  ok(r.status === 70, `préparation impossible : le runner sort en 70 (${r.status})`);
  const notice = JSON.parse(fs.readFileSync(report, 'utf8'));
  const text = `${notice.cause} ${notice.next}`;
  ok(/infrastructure/i.test(text), `avis de fin : « infrastructure » (${notice.cause})`);
  ok(!/rouge|commit fautif|Incident/i.test(text), 'avis de fin : ni « rouge », ni recherche du commit fautif, ni voie Incident');
  fs.rmSync(W, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('2b. Commande de test sortie en 70 sans rapport : un vrai rouge, pas un échec de préparation');
{
  const W = tmp('orch-orphan-70-');
  const { P, head } = repo(W);
  process.env.ORCH_SUITE_LOCK_DIR = path.join(W, 'locks');
  const run = async (name, over) => {
    const resultFile = path.join(W, `${name}.json`);
    await runStep({ id: name, project: 'P', path: P, kind: 'full', commit: head, argv: ['__shell__', 'node -e "process.exit(70)"'],
      resultFile, logFile: path.join(W, `${name}.log`), ...over });
    return JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  };
  // In place with an expected report the crashed command never wrote (test-pool.mjs on an exception).
  const crashed = await run('in-place', { inPlace: true, report: '.regress/report.json', worktree: null });
  ok(crashed.code === 70 && !IR.isUnusable(crashed), 'commande en code 70 sans rapport : pas « inexploitable »');
  const L = path.join(W, 'logs');
  const h = harness(L);
  h.window(); h.finish(crashed);
  ok(h.project().red?.code === 70, 'le projet est marqué rouge');
  const unprepared = await run('unprepared', { inPlace: false, report: null, commit: 'f'.repeat(40), worktree: path.join(W, 'wt') });
  ok(unprepared.code === 70 && IR.isUnusable(unprepared), '« worktree impossible » reste inexploitable');
  const h2 = harness(path.join(W, 'logs2'));
  h2.window(); h2.finish(unprepared);
  ok(!h2.project().red && !!h2.project().unusable, '« worktree impossible » : aucun rouge, essai noté inexploitable');
  delete process.env.ORCH_SUITE_LOCK_DIR;
  fs.rmSync(W, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('3 et 4. Arrêt à la reprise d’activité : nettoyage par le parent ; un chemin par run, orphelins nettoyés');
{
  const W = tmp('orch-orphan-3-');
  const { P, head } = repo(W);
  const L = path.join(W, 'logs');
  const h = harness(L, P);
  h.head = head;
  h.window();
  const first = h.launched[0];
  // The runner is killed in the middle of `git worktree add`: its finally never runs.
  leaveLocked(P, first.worktree, head, { keepDir: true });
  h.activity = h.now; IR.sweep(h.deps());
  ok(h.killed.includes(first.pid), 'activité reprise : le runner est arrêté');
  ok(!fs.existsSync(first.worktree) && !registered(P, first.worktree), 'le parent a nettoyé le worktree du run tué (dossier et entrée)');
  h.window();
  const second = h.launched[1];
  ok(!!second && second.worktree !== first.worktree, `un chemin de worktree par run (${path.basename(first.worktree)} puis ${second && path.basename(second.worktree)})`);

  // An orphan nobody cleaned (parent dead too): removed by the periodic cleanup.
  h.finish({ code: 0, ko: [] });
  const orphan = path.join(path.dirname(first.worktree), 'wt-orphelin');
  fs.mkdirSync(path.dirname(orphan), { recursive: true });
  leaveLocked(P, orphan, head);
  h.head = 'd'.repeat(40); h.window();
  ok(!registered(P, orphan), 'entrée orpheline d’un run passé : retirée par le nettoyage périodique');
  fs.rmSync(W, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('5. Retrait refusé par git : chaque échec est journalisé avec le chemin concerné');
{
  const W = tmp('orch-orphan-5-');
  // Not a repository: git refuses unlock, remove and prune alike.
  const main = path.join(W, 'pas-un-depot');
  const wt = path.join(W, 'wt-refuse');
  fs.mkdirSync(main); fs.mkdirSync(wt);
  const logged = (target) => {
    const lines = [];
    removeWorktree(main, target, { log: (m) => lines.push(m) });
    return (verb) => lines.find(l => l.includes(`worktree ${verb}`)) || '';
  };
  const line = logged(wt);
  for (const verb of ['unlock', 'remove', 'prune']) {
    ok(line(verb).includes(wt), `${verb} refusé : journalisé avec le chemin du worktree (${line(verb).split('\n')[0] || 'rien'})`);
  }
  ok(logged(null)('prune').includes(main), 'élagage seul refusé : journalisé avec le chemin du dépôt');
  fs.rmSync(W, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('6. Essai inexploitable : dernière verte intacte et événement au journal ; code 70 avec résultats = rouge');
{
  const L = tmp('orch-orphan-6-');
  const h = harness(L);
  const events = () => fs.readFileSync(IR.journalFile(L), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  h.window(); h.finish({ code: 0, ran: true, ko: [] });
  const green = h.project().lastGreen;
  const tried = 'b'.repeat(40);
  h.head = tried; h.window();
  const from = events().length;
  h.finish(UNUSABLE);
  const added = events().slice(from);
  const ev = added.find(e => e.event === 'unusable');
  ok(!!green && JSON.stringify(h.project().lastGreen) === JSON.stringify(green), 'dernière complète verte intacte (commit, date, rapport)');
  ok(ev?.project === 'P' && ev.step === 'full' && ev.commit === tried && /infrastructure/.test(ev.why || ''), `journal : événement « inexploitable » avec projet, étape, commit et cause (${ev ? ev.why : 'absent'})`);
  ok(!added.some(e => e.event === 'red' || e.event === 'green'), 'journal : ni rouge ni vert pour cet essai');
  // Same exit code, but the run produced test results: a real red.
  h.head = 'e'.repeat(40); h.now += 60 * MIN; h.window();
  const before = events().length;
  h.finish({ code: 70, ko: ['suite:_test_x.mjs'] });
  const after = events().slice(before);
  ok(h.project().red?.code === 70 && h.project().red.ko.join() === 'suite:_test_x.mjs', 'code 70 avec résultats de test : projet marqué rouge, KO gardés');
  ok(after.some(e => e.event === 'red') && !after.some(e => e.event === 'unusable'), 'journal : « red », pas « inexploitable »');
  ok(h.project().lastGreen?.commit === green?.commit, 'la dernière complète verte reste celle d’avant');
  fs.rmSync(L, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('7. Après un essai inexploitable : pas de relance immédiate, puis relance une fois le délai passé');
{
  const L = tmp('orch-orphan-7-');
  const h = harness(L);
  h.window();
  const failedAt = h.now;
  h.finish(UNUSABLE);
  // Each launch ends with its own « infrastructure » notice: no launch, no new notice to the chef.
  ok(h.launched.length === 1, 'le balayage qui constate l’échec ne relance pas la complète');
  for (const min of [2, 15, 31, 59]) {
    h.now = failedAt + min * MIN;
    IR.sweep(h.deps());
  }
  ok(h.launched.length === 1, `balayages suivants dans le délai (60 min), utilisateur inactif : aucune relance (${h.launched.length - 1} relance)`);
  h.now = failedAt + 60 * MIN;
  IR.sweep(h.deps());
  const retry = h.launched[1];
  ok(h.launched.length === 2 && retry.project === 'P' && retry.kind === 'full' && retry.commit === h.head, 'délai passé : la complète du projet est relancée sur le même commit');
  fs.rmSync(L, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('8. Nettoyage des orphelins : seulement sous le dossier des essais du projet');
{
  const W = tmp('orch-orphan-8-');
  const { P, head } = repo(W);
  const h = harness(path.join(W, 'logs'), P);
  h.head = head;
  const add = (wt) => { fs.mkdirSync(path.dirname(wt), { recursive: true }); git(P, 'worktree', 'add', '--detach', wt, head); return wt; };
  // The user's own worktrees, named like trial ones: elsewhere in the repository, one of them on a
  // folder that is away for the moment (unplugged drive, renamed folder).
  const kept = add(path.join(P, 'copies', 'wt-user'));
  const away = add(path.join(W, 'disque', 'wt-absent-user'));
  fs.renameSync(path.join(W, 'disque'), path.join(W, 'disque-debranche'));

  h.window();
  const running = add(h.launched[0].worktree);
  const trials = path.dirname(running);
  h.now += 2 * MIN; IR.sweep(h.deps());
  ok(fs.existsSync(path.join(running, 'a.txt')) && registered(P, running), 'essai en cours : son worktree reste en place au balayage');

  h.finish({ code: 0, ran: true, ko: [] });
  const orphan = path.join(trials, 'wt-orphelin');
  leaveLocked(P, orphan, head);
  const nested = add(path.join(trials, 'garde', 'wt-niche'));
  const other = add(path.join(path.dirname(trials), 'Q', 'wt-autre-projet'));
  h.head = 'd'.repeat(40); h.window();
  ok(!registered(P, orphan), 'orphelin sous le dossier des essais : retiré');
  ok(registered(P, kept) && fs.existsSync(path.join(kept, 'a.txt')), 'worktree de l’utilisateur dans le dépôt : intact');
  ok(registered(P, away), 'worktree de l’utilisateur au dossier momentanément absent : entrée conservée');
  ok(registered(P, other) && fs.existsSync(other), 'worktree du dossier des essais d’un autre projet : intact');
  ok(registered(P, nested) && fs.existsSync(nested), 'worktree plus profond que les essais : intact');

  // The runner's own preparation and final removal are cleanups too.
  const mine = path.join(trials, 'wt-suivant');
  addCleanWorktree(P, mine, head, { setup: false });
  removeWorktree(P, mine);
  ok(!registered(P, mine) && registered(P, away), 'préparation puis retrait d’un essai : l’entrée absente de l’utilisateur reste');
  // A present folder git refuses to remove (its .git file lost): still removed, nothing else pruned.
  const broken = add(path.join(trials, 'wt-casse'));
  fs.rmSync(path.join(broken, '.git'));
  removeWorktree(P, broken, { log: () => {} });
  ok(!registered(P, broken) && !fs.existsSync(broken) && registered(P, away), 'dossier d’essai abîmé : retiré, sans élaguer les autres entrées');
  fs.rmSync(W, { recursive: true, force: true });
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
