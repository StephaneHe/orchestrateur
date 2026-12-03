#!/usr/bin/env node
// ============================================================================
// scripts/_test_item_tests_only_commit.mjs — an item commit with only tests is marked
// ============================================================================
//
// Incident (vuBox run p-20261203T065458-4e5a48, 2026-12-03): commits « feat(item 4/5/6) »
// carried only red tests (missing modules, 404) and no production code, yet were counted
// as delivered items; the chef believed the feature half done. User request: an item must
// never be committed/counted as done unless production code changed, or it is explicitly
// marked « tests only (red) ».
//
// Protected: item-delivery.mjs marks a tests-only item commit, leaves a normal one alone.
//
//   node scripts/_test_item_tests_only_commit.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import * as D from './item-delivery.mjs';
import * as E from './pipeline-engine.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

ok(typeof D.isTestsOnly === 'function', 'isTestsOnly is exported');
const T = D.isTestsOnly || (() => null);
ok(T(['scripts/_test_x.mjs', 'tests/a.json']) === true, 'only tests → tests-only');
ok(T(['scripts/_test_x.mjs', 'docs/USER_REQUIREMENTS.md', 'docs/TESTS.md']) === true, 'tests and docs → tests-only');
ok(T(['scripts/_test_x.mjs', 'scripts/feature.mjs']) === false, 'tests and production code → not tests-only');
// The exact files of the vuBox incident: test/ folder (singular), *.test.js, docs/TESTS.md.
ok(T(['test/jellyfin-download-progress.test.js', 'test/jellyfin-download-e2e.js', 'docs/TESTS.md']) === true, 'vuBox incident files → tests-only');
ok(T(['src/a.spec.ts', '__tests__/b.js']) === true, '*.spec.* and __tests__/ → tests-only');
ok(T(['test/a.test.js', 'src/server.js']) === false, 'test/ plus production code → not tests-only');
ok(T(['package.json']) === false, 'package.json is production');
ok(T([]) === false, 'no file → not tests-only');

const msg = D.itemCommitMessage({ group: 4, text: 'Une chose (tests: 2)', run: 'r', cases: 1, testsOnly: true });
ok(/^feat\(item 4\)\[tests only \(red\)\]|^test\(item 4\): tests only \(red\)/.test(msg), `message marked (${msg.split('\n')[0]})`);
ok(!/tests only/.test(D.itemCommitMessage({ group: 4, text: 'x', run: 'r', cases: 1 })), 'normal message not marked');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-itonly-'));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
fs.mkdirSync(path.join(dir, 'scripts'));
fs.writeFileSync(path.join(dir, 'scripts', '_test_new.mjs'), 'x\n');
const seen = [];
const c = D.commitWork(dir, (files) => { seen.push(...files); return `m:${D.isTestsOnly(files)}`; });
ok(c.ok && seen.join() === 'scripts/_test_new.mjs' && g('log', '-1', '--format=%s').stdout.trim() === 'm:true', `commitWork gives staged files to a message function (${seen})`);

ok(Array.isArray(c.files) && c.files.join() === 'scripts/_test_new.mjs', 'commitWork returns the committed files (the engine marks state.delivered with them)');
// The engine reads the mark where the chef and Livrer read the delivered items.
const delivered = [{ group: 1, text: 'feature', commit: 'a'.repeat(40) }, { group: 4, text: 'seulement des tests', commit: 'b'.repeat(40), testsOnly: true }];
ok(D.doneDelivered(delivered).length === 1 && D.doneDelivered(delivered)[0].group === 1, 'doneDelivered: a tests-only item is not counted as delivered');
ok(D.testsOnlyMark(delivered[0]) === '' && /TESTS SEULS/.test(D.testsOnlyMark(delivered[1])), 'testsOnlyMark names only the tests-only item');
{
  const dev = E.devCatalog({ mode: 'complet', kind: 'bugfix' });
  const cfg = { testCommand: 'npm test', testGlobs: ['test/**'], changelog: 'CHANGELOG.md', versionFiles: ['package.json'] };
  const base = { run: 'p-20261203T000000-abc123', pipeline: 'dev', mode: 'complet', artDir: 'I:/fixture/proj/.orchestrateur/runs/r', cfg, root: path.resolve('.'), cwd: 'I:/fixture/proj', limits: {}, tuning: {} };
  const release = { delivered, aside: [] };
  const p = E.stepPrompt({ ...base, release }, dev.livrer);
  ok(/item 4 « seulement des tests »[^;]*TESTS SEULS/.test(p) && !/item 1 « feature »[^;]*TESTS SEULS/.test(p), 'Livrer prompt: the tests-only item is marked, the normal one is not');
  const p2 = E.stepPrompt({ ...base, release, deliveryMode: 'release', prebump: null }, dev.livrer);
  ok(/item 4 « seulement des tests »[^;]*TESTS SEULS/.test(p2), 'Livrer text-only prompt: the tests-only item is marked too');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
