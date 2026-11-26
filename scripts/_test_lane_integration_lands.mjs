#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_integration_lands.mjs — a finished lane task reaches the
// integration branch, or it is recorded and told as NOT integrated (0.189.0)
// ============================================================================
//
// User report (2026-11-20), verbatim: « Le tab artifact ne contient pas le lien
// vers le site de gestion des livres de [projet]. Je croyais que le
// correctif était passé sur orchestrateur ». Two tasks finished in lane 1 had
// paused on a conflict in docs/TESTS.md (the list of tests, rewritten by every
// release) and never reached dev nor production, while the musician's own report
// said « delivered ».
//
// Permanent requirement test, on temporary git repositories with the real
// scripts/lanes.mjs:
//   1. replay: two parallel tasks both change docs/TESTS.md; the second one is
//      integrated anyway (no conflict pause), its work is on the integration
//      branch, the list has no conflict marker;
//   2. a genuine conflict still pauses (never -X ours/theirs), and the task is
//      recorded as NOT integrated: lanesStatus().unintegrated names it, until the
//      branch is merged into the integration branch (by hand here);
//   3. dispatch.mjs tells the chef « NON INTÉGRÉE » on a pause and confirms an
//      integration; the lane rule forbids the musician to write « livré ».
//
//   node scripts/_test_lane_integration_lands.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as lanes from './lanes.mjs';

process.env.ORCH_TEST_LIST = '0';                    // the list is not regenerated here: the integration side must win
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-lands-'));
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const frag = (bump, body) => `---\nbump: ${bump}\n---\n\n${body}\n`;
const LIST = '# Tests\n\n| suite | protects |\n|---|---|\n| a | start |\n';

function makeRepo(name) {
  const dir = path.join(T, name);
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: name.toLowerCase(), version: '1.0.0' }, null, 2) + '\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  write(dir, 'docs/TESTS.md', LIST);
  write(dir, 'doc.md', 'line one\n');
  g(dir, 'init', '-q', '-b', 'dev'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return { name, path: dir };
}
let seq = 0;
async function start(project, k, title) {
  const { dir } = await lanes.ensureLane({ root: T, project, k, trust: false });
  const task = `t-${++seq}`;
  lanes.startTask({ logsDir: LOGS, project, k, dir, task, turn: `turn-${seq}`, title });
  return { dir, task, k, title };
}
const finish = (project, t) => lanes.finishTask({ logsDir: LOGS, project, k: t.k, dir: t.dir, turnEnd: 'done', title: t.title, log: () => {}, waitMs: 5000 });
const onDev = (p, file) => g(p.path, 'cat-file', '-e', `dev:${file}`).status === 0;
const status = (p) => lanes.lanesStatus({ root: T, logsDir: LOGS, config: { defaults: {} }, project: { ...p, maxParallel: 3 } });

// ---------------------------------------------------------------------------
section('1. Rejeu : deux tâches parallèles changent la liste des tests ; la seconde est intégrée quand même');
{
  const P = makeRepo('P');
  const a = await start(P, 1, 'Copier-coller propre');
  const b = await start(P, 2, 'Sites du projet');
  write(a.dir, 'feature-a.txt', 'A\n'); write(a.dir, 'docs/TESTS.md', LIST + '| clean-copy | copy |\n'); write(a.dir, `changelog.d/${a.task}.md`, frag('minor', '### Added\n\n- clean copy'));
  write(b.dir, 'feature-b.txt', 'B\n'); write(b.dir, 'docs/TESTS.md', LIST + '| sites | sites first |\n'); write(b.dir, `changelog.d/${b.task}.md`, frag('minor', '### Added\n\n- sites'));
  const rb = finish(P, b);
  ok(rb.outcome === 'integrated', `première tâche intégrée (${rb.outcome})`, rb.why);
  const ra = finish(P, a);
  ok(ra.outcome === 'integrated' && ra.version === '1.2.0', `seconde tâche intégrée malgré la liste des tests modifiée des deux côtés (${ra.outcome} ${ra.version || ''})`, ra.why);
  ok(onDev(P, 'feature-a.txt') && onDev(P, 'feature-b.txt'), 'le travail des deux tâches est sur la branche d’intégration');
  const list = read(path.join(P.path, 'docs', 'TESTS.md'));
  ok(!/^(<<<<<<<|=======|>>>>>>>)/m.test(list), 'la liste des tests n’a aucun marqueur de conflit', list);
  ok(status(P).unintegrated.length === 0, 'aucune tâche non intégrée');
}

// ---------------------------------------------------------------------------
section('2. Vrai conflit : pause, et la tâche reste inscrite « non intégrée » tant qu’elle n’est pas sur la branche');
{
  const P = makeRepo('C');
  const a = await start(P, 1, 'Réécrit doc A');
  const b = await start(P, 2, 'Réécrit doc B');
  write(a.dir, 'doc.md', 'line A\n'); write(a.dir, `changelog.d/${a.task}.md`, frag('patch', '### Fixed\n\n- a'));
  write(b.dir, 'doc.md', 'line B\n'); write(b.dir, `changelog.d/${b.task}.md`, frag('patch', '### Fixed\n\n- b'));
  finish(P, b);
  const ra = finish(P, a);
  ok(ra.outcome === 'paused' && ra.reason === 'conflict' && ra.files?.includes('doc.md'), `conflit réel ⇒ pause (${ra.reason})`, ra.why);
  const u = status(P).unintegrated;
  ok(u.length === 1 && u[0].branch === `lane/1/${a.task}` && /conflit/.test(u[0].why), 'lanesStatus().unintegrated nomme la branche et la cause', JSON.stringify(u));
  ok(lanes.readUnintegrated(LOGS, 'C').length === 1, 'inscrite sur disque (logs/lanes/<p>/unintegrated.json)');
  // Resolved by hand on the integration branch: it drops out.
  g(P.path, 'merge', '-q', '--no-edit', '-X', 'theirs', `lane/1/${a.task}`);
  ok(status(P).unintegrated.length === 0 && lanes.readUnintegrated(LOGS, 'C').length === 0, 'fusionnée à la main : plus listée');
}

// ---------------------------------------------------------------------------
section('3. Ce qui est dit au chef et au musicien');
{
  const d = read(path.join(ROOT, 'scripts', 'dispatch.mjs'));
  ok(/\[INTÉGRATION EN PAUSE\][^\n]*NON INTÉGRÉE[^\n]*pas livré ni en prod/.test(d), 'pause : « NON INTÉGRÉE … pas livré ni en prod » au chef');
  ok(/\[INTÉGRÉE\][^\n]*r\.commit/.test(d), 'intégration : confirmée au chef avec le commit');
  ok(/kind: 'lane-integration'/.test(d) && /closeProcess\(path\.dirname\(LOGS\), bg\.id, closure\)/.test(d) && /intégrée sur \$\{LANE\.integration\} \(\$\{r\.commit\}/.test(d), 'dit par l’avis de fin du registre des processus de fond (0.217.0 : chef réveillé, commit cité)');
  const rule = /function laneRule\(\)[\s\S]*?\n}\n/.exec(d)?.[0] || '';
  ok(/n'écris donc jamais que c'est « livré »/.test(rule) && /prêt à intégrer/.test(rule), 'consigne du couloir : jamais « livré », « prêt à intégrer »');
  ok(lanes.REGENERATED_ON_INTEGRATION.includes('docs/TESTS.md'), 'docs/TESTS.md est un fichier régénéré à l’intégration');
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
