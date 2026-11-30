#!/usr/bin/env node
// ============================================================================
// scripts/_test_stale_orphan_runs.mjs — a paused run nobody holds for days is
// closed « abandonnée — orpheline », its work untouched and listed, and it no
// longer shows « TA DÉCISION »
// ============================================================================
//
// User report (2026-11-30, via the chef): « J'ai toujours psyAI qui clignote
// avec Ta décision » — paused runs whose process died days or weeks ago kept
// the card blinking; p-20261122T181802-4b00cf could not be closed by
// « abandonner » (« le couloir 1 ne tient plus cette exécution (libéré) »).
//
// Protected (shipped code: close-run.mjs, sweep-worker.mjs, live-activity.mjs,
// dispatch.mjs):
//   1. staleOrphanRuns: a pause older than the threshold with no live holder is
//      due; a recent one, one its lane still holds, one with a resume queued,
//      one with an infrastructure relaunch pending, one whose process lives are
//      kept, with their reason; a live pid started after the pause is a reused
//      pid (orphan); threshold 7 days by default;
//   2. --stale --dry-run writes nothing and lists the work;
//   3. the sweep job « orphans » closes them: status abandoned, abandonedBy
//      « orpheline », closed.orphan, question acknowledged in the project log,
//      git untouched (HEAD, lane branch, provisional commits not unfolded), the
//      notice lists the branch with its commits not integrated;
//   4. collectActivity no longer shows the closed runs as « waiting »;
//   5. close-run.mjs <run…> --orphan closes several runs at once (chef from prod);
//   6. dispatch.mjs « abandonner » --pipeline-resume on a run its lane released
//      closes it (exit 0) instead of refusing (65).
// ============================================================================

import './no-window.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { staleOrphanRuns, STALE_PAUSE_DAYS, staleDays } from './close-run.mjs';
import { runJob } from './sweep-worker.mjs';
import { collectActivity } from './live-activity.mjs';
import { gitSync } from './git-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let fails = 0, n = 0;
const ok = (c, m, extra = '') => { n++; if (c) console.log(`  ok  ${m}`); else { fails++; console.log(`  KO  ${m}${extra ? `\n      ${String(extra).slice(0, 800)}` : ''}`); } };

const now = Date.parse('2026-11-30T12:00:00Z');
const daysAgo = (d) => new Date(now - d * 24 * 3600_000).toISOString();
const DEAD = 999999;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-orphans-'));
const logs = path.join(root, 'logs');
fs.mkdirSync(path.join(logs, 'runs'), { recursive: true });
const writeRun = (id, st) => { const d = path.join(logs, 'runs', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'run.json'), JSON.stringify({ run: id, pipeline: 'dev', pid: DEAD, ...st }, null, 2)); };
const readRun = (id) => JSON.parse(fs.readFileSync(path.join(logs, 'runs', id, 'run.json'), 'utf8'));
const alive = (pid) => pid === process.pid;
const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: root };
delete env.ORCH_STALE_PAUSE_DAYS;

// A real repo: main branch « dev » and a lane branch with one commit of work not integrated.
const repo = path.join(root, 'repo');
fs.mkdirSync(repo);
const git = (...a) => gitSync(a, { cwd: repo, encoding: 'utf8' });
const commit = (m) => git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', m);
git('init', '-q', '-b', 'dev'); commit('base');
git('branch', 'lane/1/t-work'); git('checkout', '-q', 'lane/1/t-work'); commit('lane work'); git('checkout', '-q', 'dev');
git('branch', 'lane/1/t-empty');
commit('provisional');
const head0 = git('rev-parse', 'HEAD').stdout.trim();
const laneTip0 = git('rev-parse', 'lane/1/t-work').stdout.trim();
fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ projects: [{ name: 'demo', path: repo }, { name: 'other', path: repo }] }));
fs.writeFileSync(path.join(logs, 'demo.jsonl'), '');
fs.writeFileSync(path.join(logs, 'other.jsonl'), '');
const lane = (task) => ({ k: 1, task, branch: `lane/1/${task}`, integration: 'dev' });

const R = {
  laneWork: 'p-20261122T181802-aaaaaa',   // lane released, branch with 1 commit not integrated (psyAI case)
  laneEmpty: 'p-20261029T224307-bbbbbb',  // lane released, branch with nothing more
  main: 'p-20261016T132118-cccccc',       // main checkout, provisional commit never unfolded
  recent: 'p-20261128T100000-dddddd',     // 2 days: kept
  held: 'p-20261020T100000-eeeeee',       // lane 2 still parks it (input): kept
  queued: 'p-20261021T100000-ffffff',     // a resume waits in the queue: kept
  infra: 'p-20261022T100000-a1a1a1',      // infra relaunch pending, main checkout: kept
  living: 'p-20261023T100000-b2b2b2',     // its pid lives: kept if that process started before the pause, due otherwise (pid reused)
};
try {
  writeRun(R.laneWork, { project: 'demo', status: 'paused', pausedLimit: 'orphaned', orphaned: { at: daysAgo(8) }, updatedAt: daysAgo(8), lane: lane('t-work'), question: 'Q work' });
  writeRun(R.laneEmpty, { project: 'demo', status: 'paused', pausedLimit: 'orphaned', updatedAt: daysAgo(31), lane: lane('t-empty'), question: 'Q empty' });
  writeRun(R.main, { project: 'other', status: 'paused', pausedLimit: 'criteria', updatedAt: daysAgo(45), batch: { seq: [{ commit: head0, group: 1 }] }, delivered: [{ n: 1 }], question: 'Q main' });
  writeRun(R.recent, { project: 'demo', status: 'paused', pausedLimit: 'orphaned', updatedAt: daysAgo(2), question: 'Q recent' });
  writeRun(R.held, { project: 'demo', status: 'paused', pausedLimit: 'criteria', updatedAt: daysAgo(40), lane: { ...lane('t-held'), k: 2 } });
  writeRun(R.queued, { project: 'other', status: 'paused', pausedLimit: 'review', updatedAt: daysAgo(39) });
  writeRun(R.infra, { project: 'other', status: 'paused', pausedLimit: 'infra', updatedAt: daysAgo(38) });
  writeRun(R.living, { project: 'other', status: 'paused', pausedLimit: 'review', updatedAt: daysAgo(37), pid: process.pid });
  fs.mkdirSync(path.join(logs, 'lanes', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(logs, 'lanes', 'demo', '2.task.json'), JSON.stringify({ task: 't-held', state: 'input' }));
  fs.mkdirSync(path.join(logs, 'queue'), { recursive: true });
  fs.writeFileSync(path.join(logs, 'queue', 'other.json'), JSON.stringify([{ id: 'q-1', prompt: 'continuer', pipelineResume: R.queued }]));
  fs.writeFileSync(path.join(logs, 'infra-retry.json'), JSON.stringify({ runs: [{ run: R.infra, project: 'other', cause: 'auth', at: daysAgo(38) }] }));

  console.log('1. staleOrphanRuns');
  ok(STALE_PAUSE_DAYS === 7 && staleDays({}) === 7 && staleDays({ ORCH_STALE_PAUSE_DAYS: '3' }) === 3, 'seuil : 7 jours par défaut, réglable par ORCH_STALE_PAUSE_DAYS');
  const s = staleOrphanRuns({ logsDir: logs, now, alive, startOf: () => null });
  const dueIds = s.due.map(d => d.run).sort();
  ok(JSON.stringify(dueIds) === JSON.stringify([R.main, R.laneEmpty, R.laneWork].sort()), `dues : couloir libéré ×2 et copie principale (${dueIds})`);
  const why = (r) => s.kept.find(k => k.run === r)?.why || '';
  ok(!s.due.some(d => d.run === R.recent) && !s.kept.some(k => k.run === R.recent), 'pause de 2 jours : ni close ni signalée');
  ok(/couloir 2 la tient/.test(why(R.held)), `couloir qui la tient : laissée (${why(R.held)})`);
  ok(/reprise attend dans la file/.test(why(R.queued)), `reprise en file : laissée (${why(R.queued)})`);
  ok(/infrastructure/.test(why(R.infra)), `relance d’infrastructure : laissée (${why(R.infra)})`);
  ok(/vivant/.test(why(R.living)), `processus vivant : laissée (${why(R.living)})`);
  const reused = staleOrphanRuns({ logsDir: logs, now, alive, startOf: () => now - 3600_000 });
  ok(reused.due.some(d => d.run === R.living), 'pid vivant mais processus démarré après la pause (pid réutilisé) : orpheline');

  console.log('2. --stale --dry-run');
  const before = fs.readFileSync(path.join(logs, 'runs', R.laneWork, 'run.json'), 'utf8');
  const dry = spawnSync(process.execPath, [path.join(here, 'close-run.mjs'), '--stale', '--dry-run'], { env, encoding: 'utf8' });
  ok(dry.status === 0 && fs.readFileSync(path.join(logs, 'runs', R.laneWork, 'run.json'), 'utf8') === before && fs.readFileSync(path.join(logs, 'demo.jsonl'), 'utf8') === '',
    'essai : rien d’écrit', dry.stdout + dry.stderr);
  ok(/lane\/1\/t-work conservée \([0-9a-f]{7}, 1 commit\(s\) non intégré\(s\) dans dev\)/.test(dry.stdout) && /mérite peut-être une reprise.*lane\/1\/t-work/.test(dry.stdout) && !/reprise[^\n]*t-empty/.test(dry.stdout),
    'essai : branche et commits non intégrés listés, seule la branche avec du travail à reprendre', dry.stdout);

  console.log('3. balayage « orphans » du serveur');
  const v = await runJob('orphans', { logsDir: logs, root, now });
  const closedIds = (v.stale?.closed || []).map(c => c.run).sort();
  // Real process identity here: the test process started after the fixture's pause, so R.living's pid is « reused ».
  ok(JSON.stringify(closedIds) === JSON.stringify([...dueIds, R.living].sort()), `closes par le balayage, pid réutilisé compris (${closedIds})`, JSON.stringify(v.stale));
  for (const r of [R.laneWork, R.laneEmpty, R.main, R.living]) {
    const st = readRun(r);
    ok(st.status === 'abandoned' && st.abandonedBy === 'orpheline' && st.closed?.orphan === true && st.closed.by === 'orchestrateur' && !st.fold, `${r} : abandonnée — orpheline, tracée, rien de replié`);
  }
  ok(readRun(R.laneWork).closed.work?.branch === 'lane/1/t-work' && readRun(R.laneWork).closed.work.ahead === 1 && readRun(R.laneWork).closed.work.worth === true, 'travail de la branche gardé dans run.json');
  for (const r of [R.recent, R.held, R.queued, R.infra]) ok(readRun(r).status === 'paused', `${r} : toujours en pause`);
  ok(git('rev-parse', 'HEAD').stdout.trim() === head0 && git('rev-parse', 'lane/1/t-work').stdout.trim() === laneTip0 && git('rev-parse', '--verify', '--quiet', 'refs/heads/lane/1/t-empty').status === 0,
    'git intouché : HEAD, branches des couloirs conservées');
  const demoLog = fs.readFileSync(path.join(logs, 'demo.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  ok(demoLog.some(e => e.subtype === 'question_resolved' && e.run === R.laneWork) && demoLog.some(e => e.subtype === 'pipeline_summary' && e.pipeline?.run === R.laneWork && /orpheline/.test(e.text) && /lane\/1\/t-work conservée/.test(e.text)),
    'journal du projet : question acquittée, résumé « orpheline » avec la branche');
  ok(/Exécutions orphelines closes d'office/.test(v.stale.text) && /demo · p-20261122T181802-aaaaaa/.test(v.stale.text) && /Laissées en pause/.test(v.stale.text), 'avis au chef : closes, travail à reprendre, laissées', v.stale.text);
  const again = await runJob('orphans', { logsDir: logs, root, now });
  ok(!again.stale.closed.length && again.stale.text === null, 'second passage : rien de plus, aucun nouvel avis');

  console.log('4. plus de « TA DÉCISION »');
  const act = collectActivity(root, { now, alive: () => false, config: JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')) });
  const waitingRuns = act.waiting.map(w => w.ref);
  ok(![R.laneWork, R.laneEmpty, R.main].some(r => waitingRuns.includes(r)) && waitingRuns.includes(R.recent), `les closes n’attendent plus de décision (${waitingRuns})`);

  console.log('5. close-run.mjs <run…> --orphan (le chef, depuis la prod)');
  writeRun('p-20261124T075921-c3c3c3', { project: 'demo', status: 'paused', pausedLimit: 'orphaned', updatedAt: daysAgo(6), lane: lane('t-gone1') });
  writeRun('p-20261125T141433-d4d4d4', { project: 'other', status: 'paused', pausedLimit: 'orphaned', updatedAt: daysAgo(5) });
  const many = spawnSync(process.execPath, [path.join(here, 'close-run.mjs'), 'p-20261124T075921-c3c3c3', 'p-20261125T141433-d4d4d4', '--orphan', '--by', 'chef'], { env, encoding: 'utf8' });
  ok(many.status === 0 && ['p-20261124T075921-c3c3c3', 'p-20261125T141433-d4d4d4'].every(r => readRun(r).status === 'abandoned' && readRun(r).abandonedBy === 'orpheline' && readRun(r).closed.by === 'chef'),
    'deux exécutions récentes closes d’un coup par le chef', many.stdout + many.stderr);
  ok(/branche lane\/1\/t-gone1 absente du dépôt/.test(many.stdout), 'branche absente dite', many.stdout);

  console.log('6. dispatch.mjs « abandonner » sur un couloir libéré');
  // The end-of-turn infra sweep of dispatch.mjs would relaunch the fixture's infra run: drop it.
  fs.rmSync(path.join(logs, 'infra-retry.json'), { force: true });
  writeRun('p-20261122T181802-e5e5e5', { project: 'demo', status: 'paused', pausedLimit: 'orphaned', updatedAt: daysAgo(1), lane: lane('t-work') });
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ ...cfg, projects: cfg.projects.map(p => ({ ...p, maxParallel: 2 })) }));
  const d = spawnSync(process.execPath, [path.join(here, 'dispatch.mjs'), 'demo', 'abandonner', '--pipeline-resume', 'p-20261122T181802-e5e5e5'],
    { env: { ...env, ORCH_TURN_PROJECT: '', ORCH_PORT: '1' }, encoding: 'utf8', timeout: 120_000 });
  const st6 = readRun('p-20261122T181802-e5e5e5');
  ok(d.status === 0 && st6.status === 'abandoned' && st6.closed?.work?.branch === 'lane/1/t-work', `« abandonner » : close au lieu du refus 65 (code ${d.status}, ${st6.status})`, d.stdout + d.stderr);
} finally {
  if (process.env.KEEP_TMP) console.log(root);
  // A detached helper of dispatch.mjs may still hold the directory for a moment.
  else fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

console.log(`\n${n - fails}/${n} ok`);
process.exit(fails ? 1 : 0);
