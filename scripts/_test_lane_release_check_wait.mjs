#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_release_check_wait.mjs — a lane integration waits for a
// clean main checkout WITHOUT running its release check, and a green release
// check stays valid while the release tree is the same (0.216.0)
// ============================================================================
//
// Defect seen by the chef (2026-11-26): a lane task whose integration found the
// main checkout modified ran its whole release check again (~35 min) at each
// attempt; that check holds the project's suite lock, so the main checkout's own
// verification (the one that would make it clean) waited behind it: endless loop
// (three checks in a row that morning). Expected: « un contrôle de release vert
// reste valable tant que la branche et dev n'ont pas bougé ; l'intégration attend
// la copie propre sans relancer les tests et sans tenir le verrou ».
//
// On temporary git repositories with the real scripts/lanes.mjs:
//   1. main checkout dirty on a release file, cleaned 2 s later by another
//      process: the integration waits, then runs the check ONCE, on a clean main;
//   2. main checkout stays dirty: pause « main-dirty » and the check never ran;
//   3. main checkout commits its change while the task waits: merged again,
//      integrated, the check ran once (on the final tree);
//   4. memo: same tree ⇒ reused (not run again); another tree ⇒ run; a red check
//      is never reused.
//
//   node scripts/_test_lane_release_check_wait.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import * as lanes from './lanes.mjs';

process.env.ORCH_TEST_LIST = '0';
process.env.ORCH_LANE_MAIN_POLL_MS = '200';
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-rcwait-'));
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const frag = (bump, body) => `---\nbump: ${bump}\n---\n\n${body}\n`;

// The release check: one line per run in <counter>, saying whether the main
// checkout had local changes at that moment; exits 1 when <fail> exists.
const CHECK = path.join(T, 'check.cjs');
write(T, 'check.cjs', `const fs=require('fs'),cp=require('child_process');const [counter,main,failF]=process.argv.slice(2);
const dirty=cp.spawnSync('git',['status','--porcelain','--untracked-files=no'],{cwd:main,encoding:'utf8'}).stdout.trim()!=='';
fs.appendFileSync(counter,(dirty?'dirty':'clean')+'\\n');process.exit(fs.existsSync(failF)?1:0);`);
const runs = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

function makeRepo(name) {
  const dir = path.join(T, name);
  const counter = path.join(T, `${name}.runs`), failF = path.join(T, `${name}.fail`);
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: name.toLowerCase(), version: '1.0.0' }, null, 2) + '\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  write(dir, 'notes.md', 'notes\n');
  write(dir, '.orchestrateur/pipeline.json', JSON.stringify({ lanes: { releaseCheck: ['node', CHECK, counter, dir, failF] } }, null, 2) + '\n');
  g(dir, 'init', '-q', '-b', 'dev'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return { name, path: dir, counter, failF };
}
let seq = 0;
async function start(project, k, title) {
  const { dir } = await lanes.ensureLane({ root: T, project, k, trust: false });
  const task = `t-${++seq}`;
  lanes.startTask({ logsDir: LOGS, project, k, dir, task, turn: `turn-${seq}`, title });
  return { dir, task, k, title };
}
function finish(project, t, waitMs) {
  const events = [];
  const r = lanes.finishTask({ logsDir: LOGS, project, k: t.k, dir: t.dir, turnEnd: 'done', title: t.title, log: (e) => events.push(e), waitMs });
  return { r, events };
}
// Another process acts on the main checkout after `ms` (finishTask blocks this one).
const later = (ms, cwd, script) => spawn(process.execPath, ['-e', `setTimeout(()=>{const cp=require('child_process');${script}},${ms})`], { cwd, stdio: 'ignore' });

// ---------------------------------------------------------------------------
section('1. Copie principale modifiée puis remise propre : attente, puis UN contrôle, sur une copie propre');
{
  const P = makeRepo('A');
  const t = await start(P, 1, 'Fonction A');
  write(t.dir, 'feature.txt', 'A\n'); write(t.dir, `changelog.d/${t.task}.md`, frag('minor', '### Added\n\n- a'));
  write(P.path, 'package.json', JSON.stringify({ name: 'a', version: '1.0.0', local: true }, null, 2) + '\n');   // e.g. a staged release
  // The timer starts at spawn, before the lane's merge: leave room for a slow merge under load.
  const child = later(5000, P.path, `cp.spawnSync('git',['checkout','--','package.json'])`);
  const { r, events } = finish(P, t, 30_000);
  child.kill();
  ok(r.outcome === 'integrated', `intégrée après l'attente (${r.outcome})`, r.why);
  const w = events.find(e => e.subtype === 'lane_main_dirty_wait');
  ok(w && w.clean === true && w.files.includes('package.json') && w.waitedMs >= 1000, 'attente de la copie propre tracée (fichier, durée)', JSON.stringify(w));
  ok(JSON.stringify(runs(P.counter)) === '["clean"]', `contrôle de release lancé une seule fois, copie principale propre (${runs(P.counter).join(',')})`);
}

// ---------------------------------------------------------------------------
section('2. Copie principale qui reste modifiée : pause « main-dirty », contrôle jamais lancé');
{
  const P = makeRepo('B');
  const t = await start(P, 1, 'Fonction B');
  write(t.dir, 'feature.txt', 'B\n'); write(t.dir, `changelog.d/${t.task}.md`, frag('patch', '### Fixed\n\n- b'));
  write(P.path, 'CHANGELOG.md', '# Changelog\n\nlocal edit\n');
  const { r } = finish(P, t, 1200);
  ok(r.outcome === 'paused' && r.reason === 'main-dirty' && /CHANGELOG\.md/.test(r.why) && /non lancé/.test(r.why), `pause main-dirty qui nomme le fichier (${r.reason})`, r.why);
  ok(runs(P.counter).length === 0, `aucun contrôle de release lancé (${runs(P.counter).length})`);
  // Untouched files of the main checkout never block.
  g(P.path, 'checkout', '--', 'CHANGELOG.md');
  write(P.path, 'notes.md', 'local\n');
  ok(lanes.mainBlockingFiles(P.path, t.dir, g(P.path, 'rev-parse', 'dev').stdout.trim()).length === 0, 'un fichier modifié que la tâche ne touche pas ne bloque pas');
}

// ---------------------------------------------------------------------------
section('3. La copie principale commite pendant l’attente : nouvelle fusion, intégrée, un seul contrôle');
{
  const P = makeRepo('C');
  const t = await start(P, 1, 'Fonction C');
  write(t.dir, 'feature.txt', 'C\n'); write(t.dir, `changelog.d/${t.task}.md`, frag('patch', '### Fixed\n\n- c'));
  write(P.path, 'notes.md', 'notes\nmore\n');
  write(P.path, 'package.json', JSON.stringify({ name: 'c', version: '1.0.1' }, null, 2) + '\n');
  write(P.path, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.1] - 2026-11-26\n\n### Fixed\n\n- main\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  const child = later(1500, P.path, `cp.spawnSync('git',['-c','user.name=t','-c','user.email=t@localhost','commit','-qam','v1.0.1'])`);
  const { r, events } = finish(P, t, 30_000);
  child.kill();
  ok(r.outcome === 'integrated' && r.version === '1.0.2', `intégrée sur la version de la copie principale (${r.outcome} ${r.version || ''})`, r.why);
  ok(events.some(e => e.subtype === 'lane_main_dirty_wait' && e.moved), 'branche d’intégration avancée pendant l’attente : nouvelle fusion');
  ok(JSON.stringify(runs(P.counter)) === '["clean"]', `un seul contrôle, sur l'arbre final (${runs(P.counter).join(',')})`);
}

// ---------------------------------------------------------------------------
section('4. Contrôle vert réutilisé tant que l’arbre est le même ; jamais un rouge');
{
  const P = makeRepo('D');
  const t = await start(P, 1, 'Fonction D');
  write(t.dir, 'feature.txt', 'D\n'); g(t.dir, 'add', '-A');
  const args = { base: 'x', version: '1.0.1', logsDir: LOGS, project: 'D', task: t.task };
  const a = lanes.memoizedReleaseCheck(t.dir, args);
  const b = lanes.memoizedReleaseCheck(t.dir, args);
  ok(a.ok && !a.reused && b.ok && b.reused && b.tree === a.tree, 'même arbre : second contrôle réutilisé');
  ok(runs(P.counter).length === 1, `lancé une seule fois (${runs(P.counter).length})`);
  write(t.dir, 'feature.txt', 'D2\n');
  const c = lanes.memoizedReleaseCheck(t.dir, args);
  ok(c.ok && !c.reused && runs(P.counter).length === 2, 'arbre différent (branche ou dev ont bougé) : relancé');
  write(T, 'D.fail', '');
  write(t.dir, 'feature.txt', 'D3\n');
  const d = lanes.memoizedReleaseCheck(t.dir, args);
  const e = lanes.memoizedReleaseCheck(t.dir, args);
  ok(!d.ok && !e.ok && !e.reused && runs(P.counter).length === 4, 'un contrôle rouge n’est jamais réutilisé');
  fs.unlinkSync(path.join(T, 'D.fail'));
  lanes.memoizedReleaseCheck(t.dir, args);
  lanes.forgetReleaseCheck(LOGS, 'D', t.task);
  const f = lanes.memoizedReleaseCheck(t.dir, args);
  ok(!f.reused && runs(P.counter).length === 6, 'oublié (commit refusé) : relancé');
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
