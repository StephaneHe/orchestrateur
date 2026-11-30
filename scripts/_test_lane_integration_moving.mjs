#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_integration_moving.mjs — a lane integration whose
// integration branch moves meanwhile merges again on the new head, up to a
// limit, instead of giving up after three attempts
// ============================================================================
//
// Defect (2026-11-27): the integration of lane task t-20261127T125645-f29edd61
// (the merge that unblocked the prod release) paused « branche d'intégration en
// mouvement constant »: lane 0 committed on dev during each release check, the
// fast-forward failed three times and the loop gave up. User request: « une
// intégration ne doit pas abandonner parce que dev avance : elle doit se refaire
// sur la nouvelle tête, avec une limite ».
//
// On temporary git repositories with the real scripts/lanes.mjs, the release
// check commits on the main checkout during its first N runs (lane 0 working):
//   1. N = 4 (more than the former 3 attempts): integrated on the final head,
//      every move logged, the main checkout's commits all kept;
//   2. main moves at every run, limit 3: paused « retries » after 3 new merges,
//      reason naming the limit, nothing integrated;
//   3. integrateMaxMoves: default 10, env override, invalid values ignored.
//
// Chef's task t-fccd4b (2026-11-27): when the attempts run out, the integration
// goes in front at lane 0's next free interval instead of giving up — its last
// allowed attempt holds lane 0's turn lock, so no lane 0 turn moves the head:
//   4. lane 0 commits at every check but respects its turn lock: integrated on
//      the last attempt, in front, lock released afterwards;
//   5. lane 0 never frees its lock (a live process holds it): pause « retries »
//      saying no free interval came, the foreign lock untouched.
// Case 2 (lane 0 ignoring its lock) also checks the front was taken and released.
//
//   node scripts/_test_lane_integration_moving.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import * as lanes from './lanes.mjs';
import { killExact } from './proc-tree.mjs';

process.env.ORCH_TEST_LIST = '0';
process.env.ORCH_LANE_MAIN_POLL_MS = '200';
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-moving-'));
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const frag = (bump, body) => `---\nbump: ${bump}\n---\n\n${body}\n`;

// The release check: counts its runs; during the first <moves> runs it commits a
// new line of main.txt on the main checkout (lane 0 committing on dev). With a
// lock path, lane 0 respects its turn lock: no commit while someone holds it.
const CHECK = path.join(T, 'check.cjs');
write(T, 'check.cjs', `const fs=require('fs'),path=require('path'),cp=require('child_process');const [counter,main,moves,lock]=process.argv.slice(2);
fs.appendFileSync(counter,'run\\n');const n=fs.readFileSync(counter,'utf8').split('\\n').filter(Boolean).length;
if(n<=Number(moves)&&!(lock&&fs.existsSync(lock))){fs.appendFileSync(path.join(main,'main.txt'),'lane0 '+n+'\\n');
cp.spawnSync('git',['-c','user.name=t','-c','user.email=t@localhost','commit','-qam','lane0 '+n],{cwd:main});}process.exit(0);`);
const runs = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

const lane0Lock = (name) => lanes.laneFiles(LOGS, name, 0).lock;
function makeRepo(name, moves, { respectLock = false } = {}) {
  const dir = path.join(T, name);
  const counter = path.join(T, `${name}.runs`);
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: name.toLowerCase(), version: '1.0.0' }, null, 2) + '\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  write(dir, 'main.txt', 'main\n');
  const check = ['node', CHECK, counter, dir, String(moves), ...(respectLock ? [lane0Lock(name)] : [])];
  write(dir, '.orchestrateur/pipeline.json', JSON.stringify({ lanes: { releaseCheck: check } }, null, 2) + '\n');
  g(dir, 'init', '-q', '-b', 'dev'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return { name, path: dir, counter };
}
let seq = 0;
async function runTask(P, title) {
  const { dir } = await lanes.ensureLane({ root: T, project: P, k: 1, trust: false });
  const task = `t-${++seq}`;
  lanes.startTask({ logsDir: LOGS, project: P, k: 1, dir, task, turn: `turn-${seq}`, title });
  write(dir, 'feature.txt', `${title}\n`); write(dir, `changelog.d/${task}.md`, frag('patch', `### Fixed\n\n- ${title}`));
  const events = [];
  const r = lanes.finishTask({ logsDir: LOGS, project: P, k: 1, dir, turnEnd: 'done', title, log: (e) => events.push(e), waitMs: 5000 });
  return { r, events };
}

// ---------------------------------------------------------------------------
section('1. dev avance pendant 4 contrôles de release (plus que les 3 essais d’avant) : intégrée sur la nouvelle tête');
{
  delete process.env.ORCH_LANE_INTEGRATE_MAX_MOVES;
  const P = makeRepo('A', 4);
  const { r, events } = await runTask(P, 'Fonction A');
  ok(r.outcome === 'integrated', `intégrée (${r.outcome} ${r.reason || ''})`, r.why);
  const moved = events.filter(e => e.subtype === 'lane_integration_moved');
  ok(moved.length === 4 && moved[3].moves === 4 && moved[3].maxMoves === 10, `4 nouvelles fusions tracées (${moved.length})`, JSON.stringify(moved));
  ok(runs(P.counter) === 5, `contrôle refait sur chaque nouvelle tête (${runs(P.counter)} passages)`);
  const mainTxt = fs.readFileSync(path.join(P.path, 'main.txt'), 'utf8');
  ok(/lane0 4/.test(mainTxt) && fs.existsSync(path.join(P.path, 'feature.txt')), 'le travail du couloir 0 et celui de la tâche sont tous deux sur dev');
  ok(g(P.path, 'status', '--porcelain').stdout.trim() === '', 'copie principale propre');
}

// ---------------------------------------------------------------------------
section('2. dev avance à chaque contrôle, limite 3 : pause « retries » qui nomme la limite, rien d’intégré');
{
  process.env.ORCH_LANE_INTEGRATE_MAX_MOVES = '3';
  const P = makeRepo('B', 99);
  const before = g(P.path, 'log', '--oneline').stdout.split('\n').filter(Boolean).length;
  const { r, events } = await runTask(P, 'Fonction B');
  ok(r.outcome === 'paused' && r.reason === 'retries' && /3 nouvelles fusions/.test(r.why), `pause retries (${r.outcome} ${r.reason})`, r.why);
  ok(events.filter(e => e.subtype === 'lane_integration_moved').length === 3, '3 nouvelles fusions avant la pause');
  ok(runs(P.counter) === 4, `4 contrôles (${runs(P.counter)})`);
  ok(!fs.existsSync(path.join(P.path, 'feature.txt')), 'la tâche n’est pas sur dev');
  const after = g(P.path, 'log', '--oneline').stdout.split('\n').filter(Boolean).length;
  ok(after === before + 4, `seuls les commits du couloir 0 sont sur dev (${after - before})`);
  const front = events.filter(e => e.subtype === 'lane_integration_front');
  ok(front.length === 1 && front[0].held === true && /passant devant le couloir 0/.test(r.why), 'dernier essai fait devant le couloir 0, dit dans la raison', JSON.stringify(front) + ' ' + r.why);
  ok(!fs.existsSync(lane0Lock('B')), 'verrou du couloir 0 rendu après la pause');
  delete process.env.ORCH_LANE_INTEGRATE_MAX_MOVES;
}

// ---------------------------------------------------------------------------
section('4. essais épuisés, le couloir 0 respecte son verrou : l’intégration passe devant et réussit');
{
  process.env.ORCH_LANE_INTEGRATE_MAX_MOVES = '3';
  const P = makeRepo('C', 99, { respectLock: true });
  const { r, events } = await runTask(P, 'Fonction C');
  ok(r.outcome === 'integrated', `intégrée au dernier essai (${r.outcome} ${r.reason || ''})`, r.why);
  ok(events.filter(e => e.subtype === 'lane_integration_moved').length === 3, '3 nouvelles fusions tracées');
  const front = events.filter(e => e.subtype === 'lane_integration_front');
  ok(front.length === 1 && front[0].held === true, 'passage devant tracé, verrou du couloir 0 obtenu', JSON.stringify(front));
  ok(runs(P.counter) === 4, `4 contrôles, le dernier sur une tête immobile (${runs(P.counter)})`);
  const mainTxt = fs.readFileSync(path.join(P.path, 'main.txt'), 'utf8');
  ok(/lane0 3/.test(mainTxt) && !/lane0 4/.test(mainTxt) && fs.existsSync(path.join(P.path, 'feature.txt')), 'les 3 commits du couloir 0 et la tâche sont sur dev, aucun commit du couloir 0 pendant le passage devant');
  ok(!fs.existsSync(lane0Lock('C')), 'verrou du couloir 0 rendu après l’intégration');
  ok(g(P.path, 'status', '--porcelain').stdout.trim() === '', 'copie principale propre');
  delete process.env.ORCH_LANE_INTEGRATE_MAX_MOVES;
}

// ---------------------------------------------------------------------------
section('5. le couloir 0 ne laisse aucun intervalle libre : pause « retries » qui le dit, son verrou intact');
{
  process.env.ORCH_LANE_INTEGRATE_MAX_MOVES = '2';
  const P = makeRepo('D', 99);
  // A live process holding lane 0's turn lock (a lane 0 turn that never ends within waitMs).
  const holder = spawn(process.execPath, ['-e', 'setTimeout(()=>{},120000)'], { stdio: 'ignore' });
  fs.writeFileSync(lane0Lock('D'), JSON.stringify({ pid: holder.pid, at: new Date().toISOString(), turn: 'turn-lane0' }));
  try {
    const { r, events } = await runTask(P, 'Fonction D');
    ok(r.outcome === 'paused' && r.reason === 'retries' && /2 nouvelles fusions/.test(r.why) && /pas laissé d’intervalle libre/.test(r.why), `pause retries, raison : pas d’intervalle libre (${r.outcome} ${r.reason})`, r.why);
    const front = events.filter(e => e.subtype === 'lane_integration_front');
    ok(front.length === 1 && front[0].held === false, 'passage devant tenté, non obtenu', JSON.stringify(front));
    ok(JSON.parse(fs.readFileSync(lane0Lock('D'), 'utf8')).pid === holder.pid, 'le verrou du tour du couloir 0 n’est pas touché');
    ok(!fs.existsSync(path.join(P.path, 'feature.txt')), 'la tâche n’est pas sur dev');
  } finally {
    killExact([holder.pid]);
    delete process.env.ORCH_LANE_INTEGRATE_MAX_MOVES;
  }
}

// ---------------------------------------------------------------------------
section('3. integrateMaxMoves');
{
  ok(lanes.integrateMaxMoves({}) === 10, 'défaut 10');
  ok(lanes.integrateMaxMoves({ ORCH_LANE_INTEGRATE_MAX_MOVES: '4' }) === 4, 'réglable par l’environnement');
  ok(lanes.integrateMaxMoves({ ORCH_LANE_INTEGRATE_MAX_MOVES: '0' }) === 10 && lanes.integrateMaxMoves({ ORCH_LANE_INTEGRATE_MAX_MOVES: 'x' }) === 10, 'valeur invalide ignorée');
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
