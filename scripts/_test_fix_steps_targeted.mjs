#!/usr/bin/env node
// ============================================================================
// scripts/_test_fix_steps_targeted.mjs — a correction step never runs a
// project's full suite; a timeout without failure is not a failure (0.185.2)
// ============================================================================
//
// Defect seen in production on 2026-11-18 (Incident run p-20261118T133405-3870a4):
// the project's full suite (564 tests, ~927 s) outran the 10 min test timeout.
// At the start the timeout was taken for « the suite reproduces the problem »,
// then the step « corriger — correction » was refused three times
// (« la suite échoue encore (npm test, code null, arrêtée à son délai après
// 10 min) ») with no failing test, and the pause offered « changer d’approche »:
// a guaranteed loop for every project whose suite exceeds the timeout.
//
// User's « oui » (2026-11-18) to the chef's proposal: correction / verification
// steps of every pipeline require the tests that triggered the incident plus the
// targeted tests of the changed perimeter, never the full suite (which runs after
// the fact, while the user is idle); a suite stopped by its timeout with no
// failing test gets its own diagnosis (« suite trop longue / bloquée »), never a
// blind « changer d’approche ».
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. the rule (stepSuiteRule) over the whole catalogue: every correction step
//      of every pipeline runs targeted tests; verification steps too when the
//      idle regression is on; the Development keeps its lever;
//   2. real dispatch.mjs + real engine + claude double: an Incident whose suite is
//      red at the start — the failing test file is recorded and rerun at the
//      correction; an unrelated test file never runs after the start;
//   3. a timeout without failure: not « reproduces the problem » at an Incident's
//      start; its own cause « suite_timeout »; « allonger le délai » doubles the
//      timeout (×4 at most); no « changer d’approche ».
//
//   node scripts/_test_fix_steps_targeted.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as E from './pipeline-engine.mjs';
import * as Speed from './pipeline-speed.mjs';
import { CATALOG_PIPELINES, catalogSteps } from './pipeline-catalog.mjs';
import { diagnosePause, smartMenu, fixMenu, checkMenu, OPTION_KEYS } from './pause-diagnosis.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// ---------------------------------------------------------------------------
section('1. La règle, sur tout le catalogue : une étape de correction ne lance jamais la suite complète');
{
  let fixes = 0;
  for (const pipeline of CATALOG_PIPELINES) {
    for (const step of catalogSteps(pipeline)) {
      const crit = step.crit || step.id;
      if (!Speed.TARGET_STEPS.has(crit)) continue;
      fixes++;
      for (const idle of [false, true]) for (const tuning of [{}, { targetedTests: true }]) {
        const r = E.stepSuiteRule({ pipeline, step, tuning, idleRegression: idle });
        if (r.mode !== 'targeted' || !r.fix) ok(false, `${pipeline}.${step.id} : tests ciblés attendus`, r);
      }
    }
  }
  ok(fixes >= 2, `${fixes} étape(s) de correction hors Développement : toutes en tests ciblés, interrupteurs et inactivité quels qu’ils soient`);
  const inc = (id) => E.planSteps('incident').find(s => s.id === id);
  ok(E.stepSuiteRule({ pipeline: 'incident', step: inc('corriger-vert') }).mode === 'targeted', 'Incident « corriger — correction » : tests ciblés');
  ok(E.stepSuiteRule({ pipeline: 'incident', step: inc('corriger-rouge') }).mode === 'targeted', 'Incident « test qui reproduit » : tests ciblés');
  const livrer = inc('livrer');
  ok(E.stepSuiteRule({ pipeline: 'incident', step: livrer, idleRegression: true }).mode === 'targeted', 'Livrer, non-régression a posteriori allumée : tests ciblés (la complète tourne pendant l’inactivité)');
  ok(E.stepSuiteRule({ pipeline: 'incident', step: livrer, idleRegression: false }).mode === 'full', 'Livrer sans non-régression a posteriori : suite complète (rien d’autre ne la lancerait)');
  ok(E.stepSuiteRule({ pipeline: 'incident', step: inc('diagnostiquer'), idleRegression: true }).mode === 'full', 'étape de jugement : inchangée');
  ok(E.stepSuiteRule({ pipeline: 'dev', step: { id: 'vert' } }).mode === 'targeted' && E.stepSuiteRule({ pipeline: 'dev', step: { id: 'livrer' }, tuning: {}, idleRegression: true }).mode === 'full',
    'Développement : règle de l’interrupteur targetedTests inchangée');
}

// ---------------------------------------------------------------------------
section('2. Délai dépassé sans échec : ni « reproduit le problème », ni « changer d’approche »');
{
  const passing = '✔ a (1ms)\n✔ b (2ms)\n';
  ok(E.incidentStartOutcome({ ok: false, code: null, timedOut: true, ms: 600_000, out: passing }).red === false, 'départ d’un Incident arrêté au délai, aucun test en échec : la suite NE reproduit PAS le problème');
  ok(E.incidentStartOutcome({ ok: false, code: 1, timedOut: false, out: '✖ adds (1ms)\n  AssertionError: 2 == 3\nℹ fail 1\n' }).red === true, 'départ avec un test en échec : la suite reproduit le problème');
  const why = E.suiteFailWhy('la suite échoue encore', 'npm test', { ok: false, code: null, timedOut: true, ms: 600_482, out: passing });
  for (const targeted of [false, true]) {
    const d = diagnosePause({ limit: 'criteria', step: { id: 'corriger-vert', label: 'corriger — correction' }, why, testOutput: passing, test: { code: null, timedOut: true, ms: 600_482, targeted }, attempts: [why, why] });
    ok(d.kind === 'suite_timeout' && /trop longue|ne se termine pas/.test(d.cause) && !/✔/.test(d.cause), `${targeted ? 'tests ciblés' : 'suite entière'} : cause distincte « suite_timeout » qui le dit`, d);
    const menu = fixMenu(d, smartMenu(d, { step: { id: 'corriger-vert', label: 'corriger — correction' } }));
    const keys = menu.options.map(o => o.key);
    ok(!checkMenu(d, menu).length, `${targeted ? 'ciblés' : 'entière'} : menu conforme`, checkMenu(d, menu));
    ok(!keys.includes('changer d’approche') && !keys.includes('corriger le code') && !keys.includes('continuer') && keys.includes('abandonner'), `${targeted ? 'ciblés' : 'entière'} : ni « changer d’approche », ni « corriger le code » (${keys.join(', ')})`, keys);
    ok(menu.recommend.key === (targeted ? 'chercher le blocage' : 'allonger le délai'), `${targeted ? 'ciblés' : 'entière'} : recommandé « ${menu.recommend.key} »`, menu.recommend);
    ok(keys.every(k => OPTION_KEYS[k]), 'chaque choix est un mot du menu reconnu');
  }
  const longer = smartMenu(diagnosePause({ known: { kind: 'suite_timeout' } }), {}).options.find(o => o.key === 'allonger le délai');
  ok(longer?.effect?.slowTests === true, '« allonger le délai » agit sur le délai (effet slowTests)');
  const maxed = diagnosePause({ limit: 'criteria', why, testOutput: passing, test: { code: null, timedOut: true, timeoutFactor: 4 } });
  ok(!smartMenu(maxed, {}).options.some(o => o.key === 'allonger le délai'), 'délai déjà ×4 : plus proposé');
  ok(E.timeoutFactor(undefined) === 1 && E.timeoutFactor(2) === 2 && E.timeoutFactor(16) === E.TEST_TIMEOUT_FACTOR_MAX, 'facteur du délai : 1 par défaut, borné à ×4');
  const nf = diagnosePause({ limit: 'green', why: 'la suite échoue encore (npm test, code 1) :', testOutput: passing, test: { code: 1, timedOut: false } });
  ok(nf.kind === 'no_failure', 'sortie en erreur sans délai dépassé : cause « no_failure », inchangée');
}

// ---------------------------------------------------------------------------
section('3. Bout en bout : Incident à suite rouge au départ, inactivité allumée — la correction relance le test en échec, jamais le reste');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fixtargeted-'));
try {
  fs.mkdirSync(path.join(T, 'logs'));
  fs.mkdirSync(path.join(T, 'chef'));
  const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });
  const dir = path.join(T, 'P');
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const mark = path.join(T, 'unrelated-runs.txt');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'test', 'pipe.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('pipe double', async () => {\n  const m = await import('../src/pipe.mjs');\n  assert.equal(m.double(2), 4);\n});\n");
  // Stands for the long rest of a real suite: it only records each run.
  fs.writeFileSync(path.join(dir, 'test', 'unrelated.test.mjs'), "import { test } from 'node:test';\nimport fs from 'node:fs';\ntest('unrelated', () => { if (process.env.UNRELATED_MARK) fs.appendFileSync(process.env.UNRELATED_MARK, 'x\\n'); });\n");
  fs.writeFileSync(path.join(dir, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.writeFileSync(path.join(dir, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md', scanCommands: [] }));
  g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: dir }] }));
  fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({ version: 2, history: [], enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES },
    idleRegression: { enabled: true, since: '2026-10-23T00:00:00.000Z', idleMin: 30 },
    assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, 'incident.corriger': { provider: 'anthropic', model: 'claude-sonnet-5-5' } } }, null, 2));
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9',
    ORCH_PIPE_PROGRESS_MS: '200', UNRELATED_MARK: mark, ORCH_AUTO_RELEASE: '0', ORCH_TEST_LIST: '0' };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME', 'GITLEAKS_BIN', 'ORCH_REQUEST_ID']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', 'les tests échouent depuis ce matin, répare', '--pipeline', 'incident', '--test', 'correction ciblée'],
    { env, encoding: 'utf8', timeout: 240_000, windowsHide: true });
  const evs = fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const st = run ? JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')) : null;
  ok(r.status === 0 && st?.status === 'done', `exécution terminée (code ${r.status}, ${st?.status})`, `${r.stdout}${r.stderr}`.slice(-1200));
  ok(JSON.stringify(st?.failingAtStart) === '["test/pipe.test.mjs"]', `test en échec à l’ouverture retenu : ${JSON.stringify(st?.failingAtStart)}`, st?.failingAtStart);
  ok(st?.steps.find(s => s.id === 'corriger-rouge')?.status === 'skipped', 'suite rouge au départ (vrai échec) : « test qui reproduit » sauté, comme avant');
  const targ = evs.filter(e => e.subtype === 'pipeline_suite_targeted' && e.pipeline?.run === run);
  const atFix = targ.filter(e => e.pipeline?.step === 'corriger-vert');
  ok(atFix.length > 0 && atFix.every(e => e.files.includes('test/pipe.test.mjs') && !e.files.includes('test/unrelated.test.mjs')),
    `correction : tests ciblés = le test en échec au départ, jamais le reste (${atFix.map(e => e.files.join('+')).join(' ; ') || 'aucun'})`, targ);
  const runs = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean).length : 0;
  ok(runs === 1, `le reste de la suite n’a tourné qu’une fois, au départ (${runs}) : ni à la correction, ni à la livraison — la complète est a posteriori`);
  ok(/a posteriori/.test(atFix[0]?.text || ''), 'le journal dit que la suite complète tourne a posteriori', atFix[0]?.text);
} finally { fs.rmSync(T, { recursive: true, force: true }); }

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
