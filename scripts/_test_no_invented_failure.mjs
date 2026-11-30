#!/usr/bin/env node
// ============================================================================
// scripts/_test_no_invented_failure.mjs — the « exact failure » handed to a fix
// step is a REAL failure, or the plain statement that there is none (0.180.3)
// ============================================================================
//
// Defect seen in production on 2026-11-13 (run p-20261113T142948-efad77,
// Incident « corriger » / Development « vert »): the suite was stopped by its
// 10 min timeout (code null) and printed only PASSING tests; the last one,
// « ✔ on her phone, every screen of each mode says who she plays and who the AI
// plays (1526.4209ms) », was handed to the fix step as the exact failure, with
// « La même erreur s’est produite à chaque essai » — 150 min in a loop.
//
// Request (chef + review, 2026-11-14), verbatim: « fais qu'il ne retienne que de
// vrais échecs (✖ / not ok / FAIL), avec attendu et obtenu ; s'il n'en trouve
// aucun, il doit le dire au lieu d'inventer une cible ».
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. replay of the real output: no failure read, no ✔ line anywhere in the
//      cause, the menu or the step's reason; timeout said — since 0.185.2 (user's
//      « oui », 2026-11-18) its own cause « suite_timeout », never a blind
//      « changer d’approche » (see _test_fix_steps_targeted.mjs);
//   2. real node --test output (spec and TAP reporters, a passing test AFTER the
//      failing one): the failing test, with expected and actual;
//   3. other formats (pytest, unittest, jest-like, bare AssertionError): a real
//      failure line; a passing title that says « expected … to » is not one.
//
//   node scripts/_test_no_invented_failure.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { diagnosePause, smartMenu, fixMenu, checkMenu, readTestOutput } from './pause-diagnosis.mjs';
import { suiteFailWhy } from './pipeline-engine.mjs';
import { parseTestOutput } from './test-failures.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const STEP = { id: 'corriger-vert', label: 'corriger — correction' };
const PASSED = /✔/;

// The tail of the real output (run p-20261113T142948-efad77, step 11): only passing tests.
const REAL_OUT = [
  'keeps her new answers in it (5253.6711ms)',
  '✔ the model is told to play an invented patient, never the psy, and to refuse a person who asks for help (1352.583ms)',
  '✔ ten exchanges give ten complete moments: the patient’s sentence, her answer, and what came before (1.8719ms)',
  '✔ each mode says who she plays, who the AI plays and what is expected of her, with « tu » (1196.6359ms)',
  '✔ while the AI speaks or listens, the label names the role it plays (0.39ms)',
  '✔ a new dialogue opens on the AI framing the roles; a resume goes on without it; the reverse mode names its patient (6905.2044ms)',
  '✔ on her phone, every screen of each mode says who she plays and who the AI plays (1526.4209ms)',
  '',
].join('\n');

// ---------------------------------------------------------------------------
section('1. Rejeu du cas réel : suite arrêtée au délai, que des tests réussis');
{
  const t = readTestOutput(REAL_OUT);
  ok(t && t.kind === 'no_failure' && !t.line, `aucun échec lu dans la sortie (nature ${t?.kind}, ligne « ${t?.line} »)`, t);
  const test = { ok: false, code: null, timedOut: true, ms: 600_306, out: REAL_OUT };
  const why = suiteFailWhy('la suite échoue encore', 'npm test', test);
  ok(!PASSED.test(why), 'le motif donné à l’étape ne recopie aucune ligne ✔', why);
  ok(/aucun test en échec/.test(why) && /délai/.test(why), 'le motif dit qu’aucun test n’est en échec et que le délai est dépassé', why);
  ok(why.startsWith('la suite échoue encore (npm test, code null'), 'le motif garde son début (lu par le diagnostic)', why);
  for (const limit of ['green', 'criteria']) {
    const d = diagnosePause({ limit, step: STEP, why, testOutput: REAL_OUT, test: { code: null, timedOut: true, ms: 600_306 }, attempts: [why, why] });
    ok(d.kind === 'suite_timeout' && d.timedOut === true, `${limit} : cause « délai dépassé sans échec », distincte (${d.kind})`, d);
    ok(!PASSED.test(d.cause) && !/on her phone/.test(d.cause), `${limit} : la cause ne cite aucun test réussi`, d.cause);
    ok(/pas d’échec précis à corriger/.test(d.cause) && /ne se termine pas/.test(d.cause), `${limit} : la cause dit qu’il n’y a pas de cible et quoi chercher`, d.cause);
    ok(!d.failure, `${limit} : aucun « échec exact » transmis`, d.failure);
    const menu = fixMenu(d, smartMenu(d, { step: STEP }));
    const problems = checkMenu(d, menu);
    ok(!problems.length, `${limit} : menu conforme aux règles`, problems);
    ok(!menu.options.some(o => o.key === 'changer d’approche'), `${limit} : pas de « changer d’approche » à l’aveugle (${menu.options.map(o => o.key).join(', ')})`, menu);
    ok(!menu.options.some(o => o.key === 'corriger le code' || o.key === 'continuer'), `${limit} : ni « corriger le code » ni « continuer »`, menu.options.map(o => o.key));
    const msg = menu.options.find(o => o.key === 'chercher le blocage')?.effect?.message || '';
    ok(/SANS ÉCHEC/.test(msg) && /aucun test n’est en échec/.test(msg) && !PASSED.test(msg), `${limit} : la consigne de reprise dit qu’aucun test n’est en échec, sans ligne ✔`, msg);
  }
  // Same output, the suite ended (no timeout): the cause says so, still no target.
  const d2 = diagnosePause({ limit: 'green', step: STEP, why: 'la suite échoue encore (npm test, code 1) :', testOutput: REAL_OUT, test: { code: 1, timedOut: false } });
  ok(d2.kind === 'no_failure' && !d2.timedOut && /code 1/.test(d2.cause) && !PASSED.test(d2.cause), 'sortie en erreur sans test nommé (code 1) : dit tel quel, sans délai', d2.cause);
}

// ---------------------------------------------------------------------------
section('2. Vraie sortie de node --test : le test en échec, attendu et obtenu');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-invented-failure-'));
try {
  const file = path.join(dir, 'sample.test.mjs');
  fs.writeFileSync(file, [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('adds two numbers', () => { assert.equal(1 + 1, 3); });",
    "test('expected values to be kept when nothing changes', () => { assert.ok(true); });",
    '',
  ].join('\n'));
  for (const reporter of ['spec', 'tap']) {
    const r = spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, file], { encoding: 'utf8', cwd: dir });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    ok(r.status !== 0, `${reporter} : la commande échoue réellement (code ${r.status})`);
    const t = readTestOutput(out);
    ok(t?.kind === 'code_wrong' && /adds two numbers/.test(t.line), `${reporter} : l’échec retenu est le test en échec (« ${t?.line} »)`, out.slice(-1500));
    ok(/attendu 3/.test(t?.line || '') && /obtenu 2/.test(t?.line || ''), `${reporter} : avec attendu et obtenu`, t);
    ok(!/expected values to be kept/.test(t?.line || ''), `${reporter} : jamais le test réussi qui le suit`, t?.line);
    const why = suiteFailWhy('la suite échoue encore', 'node --test', { ok: false, code: r.status, out });
    ok(/adds two numbers/.test(why) && /attendu 3/.test(why) && /obtenu 2/.test(why) && !PASSED.test(why), `${reporter} : le motif de l’étape nomme l’échec avec attendu / obtenu, sans ✔`, why);
    const d = diagnosePause({ limit: 'green', step: STEP, why, testOutput: out });
    ok(d.kind === 'code_wrong' && /adds two numbers/.test(d.failure) && /attendu 3/.test(d.cause), `${reporter} : diagnostic « le code ne fait pas passer le test », échec exact`, d);
    ok(parseTestOutput(out, { code: r.status }).failed[0]?.expected === '3', `${reporter} : parseTestOutput porte la valeur attendue`, parseTestOutput(out).failed[0]);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

// ---------------------------------------------------------------------------
section('3. Autres formats : un vrai échec, jamais un test réussi');
{
  const py = readTestOutput('tests/test_a.py::test_ok PASSED\nFAILED tests/test_a.py::test_sum - assert 2 == 3\n==== 1 failed, 1 passed in 0.12s ====\n');
  ok(py?.kind === 'code_wrong' && /test_sum/.test(py.line) && /assert 2 == 3/.test(py.line), `pytest : le test en échec (« ${py?.line} »)`, py);
  const ut = readTestOutput('test_ok (t.T) ... ok\nFAIL: test_sum (t.T)\nAssertionError: 2 != 3\nRan 2 tests in 0.001s\n');
  ok(ut?.kind === 'code_wrong' && /test_sum/.test(ut.line), `unittest : le test en échec (« ${ut?.line} »)`, ut);
  const jest = readTestOutput('PASS src/a.test.js\n  ● sum › adds\n    expect(received).toBe(expected)\n');
  ok(jest?.kind === 'code_wrong' && /sum › adds/.test(jest.line), `jest : la ligne ● du test en échec (« ${jest?.line} »)`, jest);
  const bare = readTestOutput('AssertionError: expected 2 to equal 3');
  ok(bare?.kind === 'code_wrong' && /expected 2 to equal 3/.test(bare.line), 'AssertionError nue : retenue', bare);
  const passedOnly = readTestOutput('✔ expected values to be kept when nothing changes (1ms)\nok 2 - Expected output is printed\nPASS src/b.test.js\n');
  ok(passedOnly?.kind === 'no_failure', `que des réussites (même avec « expected » dans le titre) : aucun échec (${passedOnly?.kind} « ${passedOnly?.line} »)`, passedOnly);
  const header = readTestOutput('✖ failing tests:\n\ntest at t.mjs:3:1\n✖ the real failure (2ms)');
  ok(header?.line === '✖ the real failure (2ms)', 'l’en-tête « ✖ failing tests: » n’est jamais pris pour l’échec', header);
}

// ---------------------------------------------------------------------------
// Run p-20261125T010422-94171f (2026-11-25): Livrer of this repository failed six
// times on « code 1 sans nommer aucun test en échec » while regression.mjs had
// named its KO suite; its « KO  [suite] … » lines were read by nobody.
section('4. Sortie de regression.mjs (ce dépôt) : la suite KO est nommée');
{
  const REGRESS_OUT = [
    '=== Non-régression PARTIELLE — suites : _test_regression_perimeters.mjs',
    '── 1. Suites node',
    '  ok  [suite] _test_todo_groups.mjs — 12 ok, 0 KO (2 s, exit 0)',
    '  KO  [suite] _test_regression_perimeters.mjs — 42 ok, 2 KO (11 s, exit 1)',
    '       sortie complète : .regress/suite-output/worktree-2026-11-25T02-12-27-909Z/_test_regression_perimeters.mjs.log',
    '   étage des suites : 11 s — 2 suite(s), 4 en parallèle, 0 en série',
    '=== PARTIELLE : 1 OK · 1 KO · 0 NA — 17 s — rapport : .regress/report-worktree.json',
    '=== LIVRAISON : REFUSÉE — KO non accepté : suite:_test_regression_perimeters.mjs — 42 ok, 2 KO (11 s, exit 1)',
    '',
  ].join('\n');
  const f = parseTestOutput(REGRESS_OUT, { code: 1 });
  ok(f.kind === 'tests' && f.runner === 'regression.mjs', `lue comme des tests en échec (${f.kind}, ${f.runner})`, f);
  ok(f.failed.length === 1 && f.failed[0].name === 'suite:_test_regression_perimeters.mjs', 'seule la suite KO est retenue, jamais la suite ok', f.failed);
  ok(/suite-output\/.+_test_regression_perimeters\.mjs\.log$/.test(f.failed[0]?.file || ''), 'avec le chemin de sa sortie complète', f.failed[0]);
  ok(f.counts?.failed === 1 && f.counts?.total === 2, 'avec le bilan de regression.mjs', f.counts);
  const why = suiteFailWhy('la suite échoue après la livraison', 'node scripts/regression.mjs --targeted --no-browser', { ok: false, code: 1, out: REGRESS_OUT });
  ok(/_test_regression_perimeters\.mjs/.test(why) && !/aucun test en échec/.test(why), 'le motif de l’étape nomme la suite KO', why);
  const t = readTestOutput(REGRESS_OUT);
  ok(t?.kind === 'code_wrong' && /_test_regression_perimeters/.test(t.line), `le diagnostic retient la suite KO (« ${t?.line} »)`, t);
  const green = parseTestOutput(REGRESS_OUT.replace(/ {2}KO {2}\[suite\][^\n]*\n[^\n]*\n/, '').replace('1 OK · 1 KO', '1 OK · 0 KO'), { code: 0 });
  ok(green.kind === 'passed', 'sortie verte : aucun échec', green);
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
