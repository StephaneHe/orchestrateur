#!/usr/bin/env node
// ============================================================================
// scripts/_test_new_suite_selected.mjs — the targeted selection always keeps a
// new script suite
// ============================================================================
//
// Case of 2026-11-24 (run p-20261124T133856-86833f): the suites of this repo
// are plain scripts (no test() declaration), so a NEW one was never a candidate
// of the targeted selection: « 0 test file out of 14 » at every Red step, and
// the engine concluded that the new test did not fail.
//
// User demand (verbatim): « une nouvelle suite est toujours exécutée par la
// ciblée, rattachée ou non. »
//
//   node scripts/_test_new_suite_selected.mjs
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import * as Speed from './pipeline-speed.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'new-suite-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

const SCRIPT_SUITE = "import { a } from '../src/a.mjs';\nif (a() !== 1) process.exit(1);\n";
const GLOBS = ['scripts/_test_*.mjs', 'scripts/_regression*.mjs', 'tests/**'];
const isTest = (f) => GLOBS.map(Speed.areaGlob).some(re => re.test(f));
const cfg = { testCommand: 'node all.mjs', targetedTestCommand: 'node only.mjs {files}', testGlobs: GLOBS };

/** A repository with one committed source and one declared test, then `files` written on top. */
function repoWith(name, files, { commit = [] } = {}) {
  const repo = path.join(tmp, name);
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
  const g = (...args) => gitSync(['-C', repo, ...args], { encoding: 'utf8' });
  w('src/a.mjs', 'export const a = () => 1;\n');
  w('tests/other.test.mjs', "import test from 'node:test';\ntest('other', () => {});\n");
  g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  const from = g('rev-parse', 'HEAD').stdout.trim();
  for (const [f, s] of Object.entries(files)) w(f, s);
  if (commit.length) { g('add', ...commit); g('commit', '-q', '-m', 'item'); }
  return { repo, from };
}

test('a new script suite is selected, tracked or not, with lean on and off', () => {
  const { repo, from } = repoWith('suites', {
    'src/a.mjs': 'export const a = () => 1; // changed\n',
    'scripts/_test_untracked.mjs': SCRIPT_SUITE,
    'scripts/_test_committed.mjs': SCRIPT_SUITE,
  }, { commit: ['scripts/_test_committed.mjs'] });
  for (const lean of [true, false]) {
    const sel = Speed.selectTargetedTests({ cwd: repo, cfg, from, isTest, lean });
    assert.equal(sel.targeted, true, `lean=${lean}: ${sel.why}`);
    assert.notEqual(sel.empty, true, `lean=${lean}: empty selection`);
    for (const f of ['scripts/_test_committed.mjs', 'scripts/_test_untracked.mjs']) {
      assert.ok(sel.files.includes(f), `lean=${lean}: ${f} missing from ${JSON.stringify(sel.files)}`);
    }
  }
  // A suite added alone, importing nothing that changed, still runs.
  const alone = repoWith('alone', { 'scripts/_test_alone.mjs': 'process.exit(0);\n' });
  for (const lean of [true, false]) {
    const sel = Speed.selectTargetedTests({ cwd: alone.repo, cfg, from: alone.from, isTest, lean });
    assert.deepEqual(sel.files, ['scripts/_test_alone.mjs'], `lean=${lean}: ${JSON.stringify(sel)}`);
  }
});

test('a utility alone is never selected as a suite', () => {
  const utilities = {
    'tests/stub-utility.mjs': 'export const x = 1;\n',
    'tests/data.json': '{}\n',
    'scripts/_regression_helper.mjs': 'export const y = 1;\n',
    'scripts/helper.mjs': 'export const z = 1;\n',
  };
  const { repo, from } = repoWith('utilities', utilities);
  const runnable = Speed.runnableTests(repo, isTest);
  assert.deepEqual(runnable, ['tests/other.test.mjs']);
  for (const lean of [true, false]) {
    const sel = Speed.selectTargetedTests({ cwd: repo, cfg, from, isTest, lean });
    for (const f of Object.keys(utilities)) assert.ok(!(sel.files || []).includes(f), `lean=${lean}: ${f} selected`);
  }
});
