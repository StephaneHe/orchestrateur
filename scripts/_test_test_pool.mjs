// ============================================================================
// scripts/_test_test_pool.mjs — less test time per step (0.201.0)
// ============================================================================
// Protects the user decision of 2026-11-24 (« je retiens tout sauf le
// changement de modèle », lot 2 « Moins de temps de tests »):
//   1. a targeted test file green on identical content (itself, its direct
//      imports, the changed files that selected it) is not run again; a change
//      of any of them runs it again; an indirect import does not count;
//   2. the targeted test files run in parallel batches (testPool.workers),
//      really concurrently, one red batch makes the whole result red with its
//      output kept;
//   3. a test command over the project's time budget is reported (hook), once
//      per step by the engine;
//   4. the red proof never takes a cached green.
// Real engine function (runPooledTests), real test-process.mjs launcher, real
// `node --test`, in a temporary project.
// ============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Pool from './test-pool.mjs';
import { runPooledTests } from './pipeline-engine.mjs';
import { selectForChanged } from './pipeline-speed.mjs';
import { LEVER_IDS } from './pipeline-tuning.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-pool-'));
process.env.ORCH_SUITE_LOCK_DIR = path.join(tmp, 'locks');
let n = 0;
const ok = (label) => { n++; console.log(`  ✓ ${label}`); };

try {
  // ── 0. levers ────────────────────────────────────────────────────────────
  for (const l of ['testFileCache', 'testPool', 'suiteBudget']) assert.ok(LEVER_IDS.includes(l), l);
  ok('trois leviers déclarés (coupés par défaut comme tous les leviers)');

  // ── 1. pure rules ────────────────────────────────────────────────────────
  assert.deepEqual(Pool.poolSettings({}, { cpus: 16 }), { workers: 4, suiteMaxMin: 10 });
  assert.deepEqual(Pool.poolSettings({}, { cpus: 2 }), { workers: 1, suiteMaxMin: 10 });
  assert.deepEqual(Pool.poolSettings({ testPool: { workers: 6, suiteMaxMin: 3 } }), { workers: 6, suiteMaxMin: 3 });
  assert.deepEqual(Pool.poolSettings({ testPool: { workers: 99, suiteMaxMin: 0 } }, { cpus: 8 }), { workers: 2, suiteMaxMin: 10 });
  ok('réglages du projet : bornes et défauts');

  const b = Pool.splitBatches(['a', 'b', 'c', 'd'], 2, { a: 100, b: 10, c: 90, d: 20 });
  assert.equal(b.length, 2);
  const load = (x) => x.reduce((s, f) => s + ({ a: 100, b: 10, c: 90, d: 20 })[f], 0);
  assert.ok(Math.abs(load(b[0]) - load(b[1])) <= 20, JSON.stringify(b));
  assert.deepEqual(Pool.splitBatches(['a'], 4), [['a']]);
  ok('lots équilibrés par durée connue, jamais plus de lots que de fichiers');

  const m = Pool.mergeBatches([{ files: ['x'], ok: true, code: 0, ms: 5, out: 'green-out' }, { files: ['y'], ok: false, code: 1, ms: 9, out: 'red-out' }]);
  assert.equal(m.ok, false); assert.equal(m.code, 1);
  assert.ok(m.out.includes('red-out') && !m.out.includes('green-out') && m.out.trim().endsWith('red-out'));
  ok('lots fusionnés : un lot rouge = résultat rouge, sa sortie entière en dernier');

  assert.equal(Pool.overBudget(61_000, 60_000), true);
  assert.equal(Pool.overBudget(59_000, 60_000), false);
  assert.equal(Pool.budgetMs(3, {}), 180_000);
  const txt = Pool.budgetText({ project: 'p', run: 'r', step: 'vert', ms: 700_000, suiteMaxMin: 10, command: 'node --test', batches: [{ files: ['a.test.mjs'], ms: 700_000, ok: true }] });
  assert.match(txt, /SUITE TROP LONGUE/); assert.match(txt, /11 min 40 s/); assert.match(txt, /n’a pas été arrêtée/);
  ok('budget : dépassement et texte de l’alerte au chef');

  // ── 2. temporary project ─────────────────────────────────────────────────
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(proj, 'test'), { recursive: true });
  const log = path.join(tmp, 'runs.log').replace(/\\/g, '/');
  fs.writeFileSync(path.join(proj, 'deep.mjs'), 'export const deep = 1;\n');
  fs.writeFileSync(path.join(proj, 'a.mjs'), "import { deep } from './deep.mjs';\nexport const a = () => 1 + deep - deep;\n");
  fs.writeFileSync(path.join(proj, 'b.mjs'), 'export const b = () => 2;\n');
  fs.writeFileSync(path.join(proj, 'note.txt'), 'v1\n');
  const testFile = (name, mod, fn, want) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { ${fn} } from '../${mod}';\n`
    + `test('${name}', async () => {\n  fs.appendFileSync('${log}', 'start ${name} ' + Date.now() + '\\n');\n  await new Promise(r => setTimeout(r, 1500));\n  fs.appendFileSync('${log}', 'end ${name} ' + Date.now() + '\\n');\n  assert.equal(${fn}(), ${want});\n});\n`;
  fs.writeFileSync(path.join(proj, 'test', 'a.test.mjs'), testFile('ta', 'a.mjs', 'a', 1));
  fs.writeFileSync(path.join(proj, 'test', 'b.test.mjs'), testFile('tb', 'b.mjs', 'b', 2));
  const cfg = { targetedTestCommand: 'node --test {files}', testCommand: 'node --test', testPool: { workers: 2, suiteMaxMin: 30 }, testTimeoutMin: 5 };
  const runDir = path.join(tmp, 'run'); fs.mkdirSync(runDir);
  const cached = [], budget = [];
  const ctx = { root: tmp, projectName: 'proj', run: 'p-test', cwd: proj, cfg, runDir, testEnv: { ...process.env }, stepKey: '05-vert',
    tuning: { testFileCache: true, testPool: true, suiteBudget: true }, testFileCacheFile: path.join(tmp, 'cache', 'proj.json'),
    onTestFilesCached: (c) => cached.push(c), onSuiteOverBudget: (x) => budget.push(x) };
  const sel = { files: ['test/a.test.mjs', 'test/b.test.mjs'], via: { 'test/b.test.mjs': ['note.txt'] }, command: 'node --test test/a.test.mjs test/b.test.mjs' };
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('start')).map(l => l.split(' ')[1]) : []);
  const reset = () => fs.rmSync(log, { force: true });

  // first run: both files, two batches, concurrently
  let t = runPooledTests(ctx, sel);
  assert.equal(t.ok, true, t.out);
  assert.equal(t.pool.workers, 2); assert.equal(t.pool.ran, 2);
  assert.deepEqual(runs().sort(), ['ta', 'tb']);
  const ev = Object.fromEntries(fs.readFileSync(log, 'utf8').trim().split('\n').map(l => l.split(' ')).map(([k, nm, ts]) => [`${k}-${nm}`, Number(ts)]));
  assert.ok(ev['start-ta'] < ev['end-tb'] && ev['start-tb'] < ev['end-ta'], `lots non simultanés : ${JSON.stringify(ev)}`);
  ok('pool : deux lots lancés en même temps, résultat vert');

  // nothing changed: nothing runs again
  reset();
  t = runPooledTests(ctx, sel);
  assert.equal(t.ok, true); assert.equal(t.pool.ran, 0); assert.deepEqual(runs(), []);
  assert.equal(cached.at(-1).cached.length, 2);
  ok('cache par fichier : contenu identique ⇒ aucun test relancé (dit au journal)');

  // a direct import changes: only its test runs
  reset();
  fs.writeFileSync(path.join(proj, 'b.mjs'), 'export const b = () => 2; // touched\n');
  t = runPooledTests(ctx, sel);
  assert.equal(t.ok, true); assert.deepEqual(runs(), ['tb']);
  ok('import direct modifié ⇒ seul son test est relancé');

  // a changed file that selected the test (via): it runs again
  reset();
  fs.writeFileSync(path.join(proj, 'note.txt'), 'v2\n');
  t = runPooledTests(ctx, sel);
  assert.deepEqual(runs(), ['tb']);
  ok('fichier modifié qui a choisi le test ⇒ relancé');

  // an indirect import (depth 2) is not part of the key: left to the full after-the-fact run
  reset();
  fs.writeFileSync(path.join(proj, 'deep.mjs'), 'export const deep = 1; // touched\n');
  t = runPooledTests(ctx, sel);
  assert.deepEqual(runs(), []);
  ok('import indirect : hors de la clé (la complète a posteriori reste la garantie)');

  // the test file itself changes: it runs
  reset();
  fs.appendFileSync(path.join(proj, 'test', 'a.test.mjs'), '// touched\n');
  t = runPooledTests(ctx, sel);
  assert.deepEqual(runs(), ['ta']);
  ok('fichier de test modifié ⇒ relancé');

  // the red proof never takes a cached green
  reset();
  ctx.noFileCache = true;
  t = runPooledTests(ctx, sel);
  ctx.noFileCache = false;
  assert.deepEqual(runs().sort(), ['ta', 'tb']);
  ok('preuve du rouge : jamais de vert mémorisé');

  // a red batch: red result, its failure kept, never stored as green
  reset();
  fs.writeFileSync(path.join(proj, 'b.mjs'), 'export const b = () => 3;\n');
  t = runPooledTests(ctx, sel);
  assert.equal(t.ok, false);
  assert.match(t.out, /3 !== 2/); assert.match(t.out, /tb/);
  reset();
  t = runPooledTests(ctx, sel);
  assert.deepEqual(runs(), ['tb'], 'un test rouge n’est jamais mémorisé');
  ok('lot rouge : résultat rouge avec sa sortie ; jamais mémorisé');

  // budget: over the project's maximum ⇒ the hook, with the batches
  fs.writeFileSync(path.join(proj, 'b.mjs'), 'export const b = () => 2;\n');
  process.env.ORCH_TEST_SUITE_MAX_MS = '500';
  ctx.tuning = { testPool: true, suiteBudget: true };
  t = runPooledTests(ctx, sel);
  delete process.env.ORCH_TEST_SUITE_MAX_MS;
  assert.equal(budget.length, 1, 'alerte de budget attendue');
  assert.ok(budget[0].ms > 500 && budget[0].batches.length === 2);
  ok('temps maximum dépassé ⇒ alerte (avec les lots)');

  // lever testPool off, testFileCache only: one batch
  ctx.tuning = { testFileCache: true };
  reset();
  fs.appendFileSync(path.join(proj, 'test', 'b.test.mjs'), '// again\n');
  fs.appendFileSync(path.join(proj, 'test', 'a.test.mjs'), '// again\n');
  t = runPooledTests(ctx, sel);
  assert.equal(t.pool.workers, 1); assert.equal(budget.length, 1, 'suiteBudget coupé : aucune alerte');
  ok('testPool coupé : un seul lot ; suiteBudget coupé : aucune alerte');

  // ── 3. selection says which changed files linked each test ───────────────
  const s = selectForChanged({ cwd: proj, cfg: { targetedTestCommand: 'node --test {files}' }, changed: ['b.mjs'], isTest: (f) => /\.test\.mjs$/.test(f), tests: ['test/a.test.mjs', 'test/b.test.mjs'], lean: true });
  assert.deepEqual(s.files, ['test/b.test.mjs']);
  assert.deepEqual(s.via, { 'test/b.test.mjs': ['b.mjs'] });
  ok('sélection ciblée : fichiers modifiés qui relient chaque test (via)');

  // ── 4. requirement registry ──────────────────────────────────────────────
  const reg = fs.readFileSync(new URL('../docs/USER_REQUIREMENTS.md', import.meta.url), 'utf8');
  assert.ok(reg.includes('je retiens tout sauf le changement de modèle') && reg.includes('_test_test_pool.mjs'));
  ok('exigence tracée dans le registre');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n_test_test_pool : ${n} contrôles OK`);
