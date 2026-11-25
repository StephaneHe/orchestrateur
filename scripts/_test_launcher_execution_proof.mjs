#!/usr/bin/env node
// User requirement 2026-11-24: a run where the requested test files were not
// executed is a tooling error, never a passing test. This suite protects the
// targeted launcher (scripts/regression-files.mjs): when its caller requires a
// proof of execution (ORCH_REQUIRE_EXECUTION=1), "nothing ran" is not green.
// The delivered launcher runs against a fake regression.mjs in a temp copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Silent runner: prints nothing, only writes the report, as told by FAKE_PLAN.
const FAKE_RUNNER = `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n) => argv.includes(n) ? argv[argv.indexOf(n) + 1] : null;
const plan = JSON.parse(process.env.FAKE_PLAN || '{}');
fs.writeFileSync(path.join(root, 'child-env.txt'), String(process.env.ORCH_REQUIRE_EXECUTION || ''));
const results = String(opt('--only-suites') || '').split(',')
  .filter(n => plan[n] !== 'absent')
  .map(n => ({ stage: 'suite', id: 'suite:' + n, name: n, status: plan[n] || 'OK', detail: '' }));
const out = opt('--out') || path.join(root, '.regress', 'report-worktree.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ label: 'worktree', at: new Date().toISOString(), mode: 'partial', tree: null, results }));
process.exit(results.some(r => r.status === 'KO') ? 1 : 0);
`;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-proof-'));
  const dir = path.join(root, 'scripts');
  fs.mkdirSync(dir);
  for (const f of fs.readdirSync(HERE)) {
    if (/\.(mjs|cjs|json)$/.test(f) && !f.startsWith('_')) fs.copyFileSync(path.join(HERE, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, 'regression.mjs'), FAKE_RUNNER);
  return root;
}

function launch(root, args, plan = {}) {
  const r = spawnSync(process.execPath, ['scripts/regression-files.mjs', ...args], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, ORCH_REQUIRE_EXECUTION: '1', FAKE_PLAN: JSON.stringify(plan) },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const TOOLING = /erreur d.outillage/i;
const A = 'scripts/_test_a.mjs';
const B = 'scripts/_test_b.mjs';

test('nothing executed is a named tooling error, not a green run', (t) => {
  const root = sandbox();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cases = [
    ['no argument is a suite', ['tests/x.mjs'], {}, null],
    ['--dry-run', ['--dry-run', A], {}, '_test_a.mjs'],
    ['requested suite absent from the report', [A, B], { '_test_b.mjs': 'absent' }, '_test_b.mjs'],
    ['requested suite NA', [A, B], { '_test_b.mjs': 'NA' }, '_test_b.mjs'],
  ];
  for (const [label, args, plan, missing] of cases) {
    const r = launch(root, args, plan);
    assert.notEqual(r.code, 0, `${label}: exit code must not be green\n${r.out}`);
    assert.match(r.out, TOOLING, `${label}: the reason must be named`);
    if (missing) assert.ok(r.out.includes(missing), `${label}: ${missing} must be named`);
  }
});

test('a silent suite that really ran counts as executed', (t) => {
  const root = sandbox();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const green = launch(root, [A, B, 'tests/x.mjs']);
  assert.equal(green.code, 0, green.out);
  assert.doesNotMatch(green.out, TOOLING);
  // The requirement stops at this launcher: suites it runs must not inherit it.
  assert.equal(fs.readFileSync(path.join(root, 'child-env.txt'), 'utf8'), '');
  const red = launch(root, [A], { '_test_a.mjs': 'KO' });
  assert.notEqual(red.code, 0);
  assert.doesNotMatch(red.out, TOOLING, 'a failing suite that ran is a real red, not a tooling error');
});
