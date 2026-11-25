#!/usr/bin/env node
// ============================================================================
// scripts/_test_delivery_test_list_order.mjs — a program delivery regenerates
// the list of tests (docs/TESTS.md) BEFORE its final-tree check, and a suite
// that fails without naming a test shows the raw end of its output (0.209.1)
// ============================================================================
//
// Chef, 2026-11-25 (delivery of p-20261125T014128-3d1c29 and many before it):
// the program appended the requirement line, then ran the suite BEFORE
// regenerating docs/TESTS.md; the « list up to date » check failed and the
// delivery stopped with « code 1, no test named ». Permanent requirement test:
//   1. real deliverRelease on a temporary repository: the final-tree check sees
//      a list that already contains the new requirement line ⇒ delivered;
//   2. red final tree ⇒ the regenerated list is put back with the other files;
//   3. the « no failure » pause cause quotes the raw end of the output.
//
//   node scripts/_test_delivery_test_list_order.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { deliverRelease } from './code-delivery.mjs';
import { refreshTestList, TEST_LIST_FILE } from './test-catalog.mjs';
import { diagnosePause, readTestOutput, rawTail } from './pause-diagnosis.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

process.env.ORCH_TEST_LIST = '1'; // a temporary root gets its list written (refreshTestList)
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-list-order-'));
process.env.ORCH_SUITE_LOCK_DIR = path.join(T, 'locks');
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

const REQ = '# Requirements\n\n| Date | Demande (verbatim) | Test associé | Depuis |\n|------|--------------------|--------------|--------|\n| 2026-11-01 | « first request » | `test/a.test.mjs` | 1.0.0 |\n';
const CFG = { testCommand: 'node --test', testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' };
const TEXT = { bump: 'patch', changelog: '### Fixed\n\n- the fix', requirement: '| 2026-11-25 | « second request, protected by b » | `test/b.test.mjs` | {version} |' };

let seq = 0;
function makeRepo() {
  const dir = path.join(T, `R${++seq}`);
  write(dir, 'package.json', JSON.stringify({ name: `r${seq}`, version: '1.0.0', type: 'module' }, null, 2) + '\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-11-01\n\n### Added\n\n- first\n');
  write(dir, 'docs/USER_REQUIREMENTS.md', REQ);
  write(dir, 'test/a.test.mjs', "import { test } from 'node:test';\ntest('a', () => {});\n");
  write(dir, 'test/b.test.mjs', "import { test } from 'node:test';\ntest('b', () => {});\n");
  write(dir, TEST_LIST_FILE, '# placeholder\n');
  const r = refreshTestList(dir);
  if (!r.changed) throw new Error(`list not generated: ${JSON.stringify(r)}`);
  g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
// The real project's « list up to date » check: regenerating it on the final tree changes nothing.
function listUpToDateCheck(seen) {
  return (cwd) => {
    const before = read(cwd, TEST_LIST_FILE);
    const r = refreshTestList(cwd);
    const upToDate = !r.changed;
    fs.writeFileSync(path.join(cwd, TEST_LIST_FILE), before);
    seen.push({ upToDate, hasNew: before.includes('second request') });
    return { ran: true, ok: upToDate, code: upToDate ? 0 : 1, out: upToDate ? 'ok' : 'docs/TESTS.md is stale', command: 'list check' };
  };
}

try {
  section('1. the list is regenerated before the final-tree check');
  {
    const dir = makeRepo();
    const before = read(dir, TEST_LIST_FILE);
    const seen = [];
    const res = deliverRelease(dir, CFG, TEXT, { treeCheck: listUpToDateCheck(seen), date: '2026-11-25' });
    ok(seen.length === 1, 'the final-tree check ran once', seen);
    ok(seen[0]?.hasNew, 'the check saw a list that already holds the new requirement line', seen);
    ok(seen[0]?.upToDate, 'the list was up to date at the check (old order: stale ⇒ code 1)', seen);
    ok(res.ok && res.version === '1.0.1', 'delivered as 1.0.1', res);
    ok(read(dir, TEST_LIST_FILE) !== before && read(dir, TEST_LIST_FILE).includes('second request'), 'the committed list holds the new line');
    ok(g(dir, 'status', '--porcelain').stdout.trim() === '', 'nothing left uncommitted', g(dir, 'status', '--porcelain').stdout);
  }

  section('2. red final tree ⇒ the regenerated list is put back');
  {
    const dir = makeRepo();
    const before = read(dir, TEST_LIST_FILE);
    const head = g(dir, 'rev-parse', 'HEAD').stdout.trim();
    const res = deliverRelease(dir, CFG, TEXT, { treeCheck: () => ({ ran: true, ok: false, code: 1, out: 'boom', command: 'red' }), date: '2026-11-25' });
    ok(!res.ok, 'delivery refused', res);
    ok(read(dir, TEST_LIST_FILE) === before, 'docs/TESTS.md put back as it was');
    ok(!read(dir, 'docs/USER_REQUIREMENTS.md').includes('second request'), 'requirement line put back');
    ok(g(dir, 'rev-parse', 'HEAD').stdout.trim() === head, 'no commit');
  }

  section('3. a suite that fails without naming a test: the raw end of its output is quoted');
  {
    const out = 'running suites\nscripts/_test_test_catalog.mjs exited with code 1\nError: docs/TESTS.md is out of date — run test-catalog write\n';
    const t = readTestOutput(out);
    ok(t.kind === 'no_failure', 'read as no failure named', t);
    ok(rawTail(t.tail).includes('docs/TESTS.md is out of date'), 'rawTail keeps the useful last line', t.tail);
    const d = diagnosePause({ limit: 'criteria', step: 'livrer', why: `la suite échoue après la livraison (node x) — commit refusé :\n${out}`, test: { code: 1, out } });
    ok(d.kind === 'no_failure', 'cause no_failure', d.kind);
    ok(/Fin de la sortie : .*docs\/TESTS\.md is out of date/.test(d.cause || d.text || JSON.stringify(d)), 'the cause quotes the end of the output', d.cause || d);
    ok(rawTail(['x'.repeat(2000)]).length <= 601, 'the quote is bounded');
  }
} finally {
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
