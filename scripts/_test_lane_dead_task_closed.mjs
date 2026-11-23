#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_dead_task_closed.mjs — a lane task whose process is gone
// is closed by itself, and the chef can stop ONE lane task cleanly (0.200.0)
// ============================================================================
//
// User question (2026-11-23), verbatim: « Pourquoi [projet] a toujours un
// processus perdu d'affiché ? ». The chef had stopped a lane task by killing its
// dispatch.mjs (taskkill /T): the task stayed « running » (task file, lane log,
// `lane_task` of the main log) until that very lane was taken again —
// « processus perdu » on the dashboard and an alert at every turn of the musician.
//
// Permanent requirement test, on temporary git repositories with the real
// scripts/lanes.mjs, fleet-status-core.mjs, chef-alerts.mjs and kill-stalled.mjs:
//   1. replay: a lane task whose dispatch is dead is shown « processus perdu »
//      and alerted; reapDeadLanes closes it (lane log result with the cause,
//      `lane_task` interrupted in the main log, lane freed, work on its branch);
//      afterwards nothing is shown nor alerted; a second pass does nothing;
//   2. a living task is never closed; a pid reused by a later process is not the
//      task (laneTaskAlive);
//   3. `kill-stalled.mjs <p> --lane <n>` kills that task's tree only and closes
//      it « arrêtée par le chef » with the reason; the main copy is untouched;
//      bad uses are refused;
//   4. `lanes.mjs reap <p>` (CLI) closes a dead task; dispatch.mjs reaps at every
//      turn of the musician and the server sweeps (wiring).
//
//   node scripts/_test_lane_dead_task_closed.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as lanes from './lanes.mjs';
import { scanProject } from './fleet-status-core.mjs';
import { stallAlerts } from './chef-alerts.mjs';

process.env.ORCH_TEST_LIST = '0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-dead-'));
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const append = (f, ev) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify({ timestamp: new Date().toISOString(), ...ev }) + '\n'); };
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid;   // a process that has already exited
const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore', windowsHide: true });
const alive = (pid) => lanes.pidIsAlive(pid);

const P = { name: 'P', path: path.join(T, 'P'), maxParallel: 3 };
fs.mkdirSync(P.path, { recursive: true });
fs.writeFileSync(path.join(P.path, 'a.txt'), 'a\n');
g(P.path, 'init', '-q', '-b', 'dev'); g(P.path, 'add', '-A'); g(P.path, 'commit', '-q', '-m', 'init');
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ defaults: {}, projects: [P] }, null, 2));
const MAIN = path.join(LOGS, 'P.jsonl');

/** A lane task as dispatch.mjs leaves it when its process is killed: task file
 *  « running », lock and pid file naming the process, lane log in flight, and
 *  `lane_task running` in the main log. */
async function laneTask(k, pid, title) {
  const { dir } = await lanes.ensureLane({ root: T, project: P, k, trust: false });
  const task = `t-lane-${k}-${pid}`;
  const t = lanes.startTask({ logsDir: LOGS, project: P, k, dir, task, turn: task, title });
  const f = lanes.laneFiles(LOGS, 'P', k);
  fs.writeFileSync(f.task, JSON.stringify({ ...t, pid }, null, 2));
  fs.writeFileSync(f.lock, JSON.stringify({ pid, at: new Date().toISOString(), turn: task }));
  fs.writeFileSync(f.pid, String(pid));
  fs.writeFileSync(path.join(dir, 'work.txt'), `work of ${task}\n`);   // uncommitted work, kept on its branch
  append(f.log, { orch_turn: task, type: 'user_prompt', text: title });
  append(f.log, { orch_turn: task, type: 'assistant', message: { content: [{ type: 'text', text: 'je travaille' }] } });
  append(MAIN, { orch_turn: task, type: 'system', subtype: 'lane_task', lane: k, task, branch: t.branch, state: 'running', title });
  return { task, branch: t.branch, dir, f };
}

// ---------------------------------------------------------------------------
section('1. Rejeu : tâche de couloir tuée par le chef — « processus perdu », puis clôturée d’elle-même');
{
  const pid = deadPid();
  const x = await laneTask(1, pid, 'Mise en ligne partie trop tôt');
  // A new turn of the musician in its main copy (the alert fires during it).
  append(MAIN, { type: 'user_prompt', text: 'nouvelle demande' });
  const before = scanProject('P', LOGS);
  ok(before.deadInFlight === true && /processus perdu/.test(before.lanes[0]?.activity || ''), 'avant : couloir 1 affiché « processus perdu »', JSON.stringify(before.lanes));
  ok(stallAlerts({ snapshots: [{ name: 'P', snap: before }] }).length === 1, 'avant : une alerte « processus perdu » au chef');
  ok(lanes.deadLaneCandidates(LOGS, 'P').join() === '1', 'lecture rapide (balayage du serveur) : couloir 1 candidat');

  const r = lanes.reapDeadLanes({ root: T, logsDir: LOGS, project: P });
  ok(r.length === 1 && r[0].lane === 1 && r[0].task === x.task, 'reapDeadLanes clôt la tâche du couloir 1', JSON.stringify(r));
  ok(!fs.existsSync(x.f.task) && !fs.existsSync(x.f.pid) && !fs.existsSync(x.f.lock), 'fichier de tâche, pid et verrou du couloir retirés');
  const ll = lines(x.f.log);
  const res = ll[ll.length - 1];
  ok(res.type === 'result' && res.subtype === 'error_lane_interrupted' && /disparu/.test(res.result), 'journal du couloir : tour clos avec la cause', JSON.stringify(res));
  const lt = lines(MAIN).filter(e => e.subtype === 'lane_task' && e.task === x.task).pop();
  ok(lt?.state === 'interrupted' && /disparu/.test(lt.cause || '') && lt.closedBy === 'orchestrateur', 'journal principal : lane_task « interrupted » avec la cause', JSON.stringify(lt));
  ok(g(P.path, 'show', `${x.branch}:work.txt`).status === 0, 'le travail de la tâche reste sur sa branche');
  const after = scanProject('P', LOGS);
  ok(after.deadInFlight === false && after.lanes.length === 0, 'après : plus de « processus perdu »', JSON.stringify(after.lanes));
  ok(stallAlerts({ snapshots: [{ name: 'P', snap: after }] }).length === 0, 'après : plus d’alerte au chef à chaque tour');
  const st = lanes.lanesStatus({ root: T, logsDir: LOGS, config: { defaults: {} }, project: P });
  ok(!st.lanes[1].busy && st.lanes[1].task === null, 'lanes.mjs status : couloir 1 libre, sans tâche', JSON.stringify(st.lanes[1]));
  ok(lanes.reapDeadLanes({ root: T, logsDir: LOGS, project: P }).length === 0, 'second passage : rien à faire');
}

// ---------------------------------------------------------------------------
section('2. Une tâche vivante n’est jamais clôturée ; un pid réutilisé n’est pas la tâche');
{
  const child = sleeper();
  const x = await laneTask(2, child.pid, 'Tâche vivante');
  ok(lanes.deadLaneCandidates(LOGS, 'P').length === 0, 'lecture rapide : aucun candidat');
  ok(lanes.reapDeadLanes({ root: T, logsDir: LOGS, project: P }).length === 0 && fs.existsSync(x.f.task), 'tâche vivante gardée');
  const since = '2026-11-23T11:24:44.000Z';
  ok(lanes.laneTaskAlive({ pid: 4242, startedAt: since }, { isAlive: () => true, startOf: () => Date.parse(since) - 5000 }) === true, 'processus démarré avant la tâche : vivant');
  ok(lanes.laneTaskAlive({ pid: 4242, startedAt: since }, { isAlive: () => true, startOf: () => Date.parse(since) + 3600_000 }) === false, 'pid réutilisé par un processus plus récent : mort');
  ok(lanes.laneTaskAlive({ pid: 4242, startedAt: since }, { isAlive: () => false }) === false, 'pid mort : mort');

  // ---------------------------------------------------------------------------
  section('3. kill-stalled.mjs <p> --lane <n> : arrêt propre d’UNE tâche de couloir');
  const mainBefore = fs.readFileSync(MAIN, 'utf8');
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T };
  const run = (...a) => spawnSync(process.execPath, [path.join(HERE, 'kill-stalled.mjs'), ...a], { encoding: 'utf8', env });
  const k = run('P', '--lane', '2', '--by', 'chef', '--reason', 'partie trop tôt');
  ok(k.status === 0, 'kill-stalled --lane 2 : code 0', k.stderr + k.stdout);
  await new Promise(r => setTimeout(r, 300));
  ok(!alive(child.pid), 'le processus de la tâche est arrêté');
  const res = lines(x.f.log).pop();
  ok(res.type === 'result' && res.subtype === 'error_killed_by_conductor' && res.stopped_by === 'chef' && /partie trop tôt/.test(res.reason || ''), 'journal du couloir : « arrêtée par le chef » avec le motif', JSON.stringify(res));
  const lt = lines(MAIN).filter(e => e.subtype === 'lane_task' && e.task === x.task).pop();
  ok(lt?.state === 'interrupted' && lt.stopped_by === 'chef' && /par le chef — partie trop tôt/.test(lt.cause || ''), 'journal principal : lane_task « interrupted » par le chef', JSON.stringify(lt));
  ok(!lines(MAIN).slice(mainBefore.split('\n').filter(Boolean).length).some(e => e.type === 'result'), 'copie principale non touchée (aucun result ajouté)');
  ok(!fs.existsSync(x.f.task), 'couloir 2 libéré');
  const st = scanProject('P', LOGS);
  ok(!st.deadInFlight && st.lanes.length === 0, 'aucun « processus perdu » après l’arrêt', JSON.stringify(st.lanes));
  ok(run('P', '--lane', '2').status === 2, 'couloir sans tâche : code 2, rien fait');
  ok(run('P', '--lane', '0').status === 64, '--lane 0 refusé (64)');
  ok(run('Inconnu', '--lane', '1').status === 64, 'projet inconnu refusé (64)');
  try { child.kill(); } catch {}
}

// ---------------------------------------------------------------------------
section('4. lanes.mjs reap (CLI), câblage du dispatch et du serveur');
{
  const x = await laneTask(3, deadPid(), 'Tâche tuée hors de tout tour');
  const r = spawnSync(process.execPath, [path.join(HERE, 'lanes.mjs'), 'reap', 'P'], { encoding: 'utf8', env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: T } });
  ok(r.status === 0 && /couloir 3 clôturé/.test(r.stdout) && !fs.existsSync(x.f.task), 'lanes.mjs reap P : couloir 3 clôturé', r.stderr + r.stdout);
  const r2 = spawnSync(process.execPath, [path.join(HERE, 'lanes.mjs'), 'reap', 'P'], { encoding: 'utf8', env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: T } });
  ok(r2.status === 2, 'rien à clôturer : code 2');
  const d = fs.readFileSync(path.join(HERE, 'dispatch.mjs'), 'utf8');
  const iReap = d.indexOf('lanesMod.reapDeadLanes('), iRes = d.indexOf('lanesMod.reservedLanes(');
  ok(iReap > 0 && iReap < iRes, 'dispatch.mjs clôt les couloirs morts à chaque tour, avant de choisir un couloir');
  const s = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/deadLaneCandidates\(/.test(s) && /'lanes\.mjs'\), 'reap'/.test(s) && /setInterval\(sweepDeadLanes/.test(s), 'server.js : balayage qui lance lanes.mjs reap hors de la boucle');
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
