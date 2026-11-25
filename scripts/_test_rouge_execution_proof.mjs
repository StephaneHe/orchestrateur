#!/usr/bin/env node
// User requirement 2026-11-24 (run p-20261124T133856-86833f): a Red step whose
// new tests were not executed is a tooling error, said as such — never a
// « passing test », a « failing test » nor DEJA_COUVERT. This suite protects the
// engine: Rouge and Rouge-vert pause the run on a dedicated cause naming the
// expected and missing files, and the item is never counted as covered.
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';
import { diagnosePause, smartMenu, fixMenu } from './pause-diagnosis.mjs';
import { routePause } from './process-pause.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
const ITEM_TEST = 'test/pipe-1.test.mjs';

// Targeted command that runs nothing: it only says so when the caller requires a
// proof of execution (the contract of scripts/regression-files.mjs), and is
// silently green otherwise — what happened in the real run.
const MUTE_LAUNCHER = `if (process.env.ORCH_REQUIRE_EXECUTION === '1') {
  console.log("[regression-files] erreur d'outillage : suites demandées non jouées : " + process.argv.slice(2).join(', '));
  process.exit(70);
}
`;

const MODELS = ['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'];

/** Throwaway orchestrator root with one project in service. */
async function makeRoot(t, { redGreen, pipelineCfg, extraFiles = {} }) {
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-rouge-proof-'));
  t.after(() => { srv.close(); fs.rmSync(T, { recursive: true, force: true, maxRetries: 5 }); });
  const P = path.join(T, 'proj');
  for (const d of ['logs', 'chef', 'proj/test', 'proj/src', 'proj/docs', 'proj/.orchestrateur']) fs.mkdirSync(path.join(T, d), { recursive: true });
  const w = (f, s) => fs.writeFileSync(path.join(T, f), s);
  w('config.json', JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }] }));
  w('model-routing.json', JSON.stringify({ version: 2, history: [], idleRegression: { enabled: true },
    assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(MODELS.map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
    enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'], tuning: { targetedTests: true, redGreen } } }));
  w('proj/package.json', JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  w('proj/test/base.test.mjs', "import { test } from 'node:test';\ntest('base', () => {});\n");
  w('proj/src/pipe.mjs', 'export const id = (x) => x;\n');
  w('proj/mute.mjs', MUTE_LAUNCHER);
  w('proj/CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-10-01\n- start\n');
  w('proj/docs/USER_REQUIREMENTS.md', '| date | demande | test | version |\n|---|---|---|---|\n');
  w('proj/.orchestrateur/pipeline.json', JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md', ...pipelineCfg }));
  for (const [f, s] of Object.entries(extraFiles)) { fs.mkdirSync(path.dirname(path.join(P, f)), { recursive: true }); fs.writeFileSync(path.join(P, f), s); }
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return { T, port: srv.address().port };
}

/** One full Development with one item; → {code, out, events, state}. */
async function runDev({ T, port }, env, args = ['Ajoute 1 multiplication', '--pipeline', 'dev', '--mode', 'complet']) {
  const base = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
    ORCH_PERM_DISABLE: '1', ORCH_PORT: String(port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_PAUSE_MODEL_DIAG: '0', FAKE_PIPE_ITEMS: '1' };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL',
    'ORCH_REQUIRE_EXECUTION', 'NODE_TEST_CONTEXT', 'FAKE_PIPE_BAD', 'FAKE_PIPE_COVERED', 'FAKE_PIPE_RG_NOFAIL', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_BIG']) delete base[k];
  const r = await new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...base, ...env }, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => c.kill(), 240_000);
    c.on('exit', code => { clearTimeout(timer); resolve({ code, out }); });
  });
  const events = fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const run = events.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  return { ...r, events, state: JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')) };
}

/** What every « tests not executed » case must show. */
function assertToolingPause(label, r) {
  const s = r.state;
  const seen = `${label}\n${JSON.stringify(s.steps?.map(x => `${x.id}:${x.status}:${x.why || ''}`))}\n${r.out.slice(-600)}`;
  assert.deepEqual(s.coveredItems || [], [], `never counted as covered — ${seen}`);
  assert.equal(r.code, 2, `the run must pause — ${seen}`);
  assert.equal(s.status, 'paused', seen);
  assert.equal(s.diagnosis?.kind, 'tooling', `dedicated cause — ${s.diagnosis?.kind} — ${seen}`);
  assert.match(s.diagnosis.cause, /outillage/i);
  assert.match(s.diagnosis.cause, /attendus?\s*:[^;]*test\/pipe-1\.test\.mjs/i, 'expected files named');
  assert.match(s.diagnosis.cause, /non exécutés?\s*:[^;]*test\/pipe-1\.test\.mjs/i, 'missing files named');
  const keys = s.diagnosis.options.map(o => o.key);
  for (const banned of ['changer le model', 'relancer l’étape', 'continuer']) assert.ok(!keys.includes(banned), `« ${banned} » must not be offered: ${keys.join(', ')}`);
  const red = s.steps.filter(x => x.id === 'rouge' || x.id === 'rouge-vert');
  assert.equal(red.length, 1, `no identical replay, no fallback to 4a/4b — ${seen}`);
  assert.equal(red[0].status, 'refused', seen);
  assert.ok(!s.steps.some(x => x.id === 'vert'), seen);
  assert.ok(!r.events.some(e => e.subtype === 'pipeline_item_covered' || e.subtype === 'pipeline_red_proof'), seen);
}

const CASES = (extra) => [
  ['Rouge-vert, DEJA_COUVERT claimed', true, { FAKE_PIPE_COVERED: '1' }],
  ['Rouge-vert, code written', true, {}],
  ['Rouge, DEJA_COUVERT claimed', false, { FAKE_PIPE_COVERED: '1' }],
  ['Rouge, new test only', false, {}],
].map(([label, redGreen, env]) => ({ label: `${extra} — ${label}`, redGreen, env }));

test('an empty or skipped selection at Red is a tooling error, never passing, failing or covered', { timeout: 900_000 }, async (t) => {
  // As in the real run: the project has recognised tests (spec/**), but the
  // selection does not see the item's one (test/**, an area the diff does not
  // touch). The targeted selection is empty and nothing is run.
  const pipelineCfg = { testGlobs: ['spec/**'], targetedTestCommand: 'node --test {files}', areas: [{ name: 'other', paths: ['zz/**'], testGlobs: ['test/**'], testCommand: 'node mute.mjs' }] };
  for (const c of CASES('empty selection')) {
    const extraFiles = { 'spec/base.test.mjs': "import { test } from 'node:test';\ntest('spec', () => {});\n" };
    const root = await makeRoot(t, { redGreen: c.redGreen, pipelineCfg, extraFiles });
    assertToolingPause(c.label, await runDev(root, c.env));
  }
});

// Review of item 3: « réparé » is not a choice of the chef, so its justification
// must not be attached to the option recommended to the chef instead.
test('a tooling pause handed to the chef recommends « changer d’approche » with its own reason', () => {
  const d = diagnosePause({ limit: 'criteria', step: { id: 'rouge', label: 'écrire un test' }, why: `erreur d'outillage : test de l'item non exécuté — attendus : ${ITEM_TEST} ; non exécutés : ${ITEM_TEST}` });
  assert.equal(d.kind, 'tooling');
  const menu = fixMenu(d, smartMenu(d, { step: { id: 'rouge', label: 'écrire un test' } }));
  const r = routePause({ limit: 'criteria', d, menu, pipeline: 'dev', sig: 's', project: 'P', run: 'p-20261125T014128-3d1c29' });
  assert.equal(r.to, 'chef');
  assert.equal(r.menu.recommend.key, 'changer d’approche');
  assert.doesNotMatch(r.menu.recommend.why, /dans la sélection ou le lanceur/i, 'not the reason of « réparé »');
  assert.match(r.menu.recommend.why, /placer et nommer le test là où la commande de tests ciblée/i);
  assert.ok(r.question.includes(`Je recommande « changer d’approche » : ${r.menu.recommend.why.slice(0, 80)}`), r.question);
});

test('a targeted command that did not play the item test is a tooling error', { timeout: 900_000 }, async (t) => {
  const pipelineCfg = { targetedTestCommand: 'node mute.mjs {files}' };
  for (const c of CASES('suite not played')) {
    const root = await makeRoot(t, { redGreen: c.redGreen, pipelineCfg });
    const r = await runDev(root, c.env);
    assert.ok(r.events.some(e => e.subtype === 'pipeline_suite_targeted' && e.files?.includes(ITEM_TEST)), `${c.label}: the item test is selected`);
    assertToolingPause(c.label, r);
  }
});

// Item 5: nothing was judged, so the one-call step is not undone — its code is
// still there after the pause. A real Red then Green is accepted as before.
test('a tooling error at Rouge-vert keeps the step’s code, a real Red then Green is still accepted', { timeout: 600_000 }, async (t) => {
  const CODE = 'export const f = (x) => x * 1;\n';
  const codeOf = ({ T }) => {
    const f = path.join(T, 'proj', 'src', 'pipe-1.mjs');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n') : null;
  };
  const muted = await makeRoot(t, { redGreen: true, pipelineCfg: { targetedTestCommand: 'node mute.mjs {files}' } });
  const paused = await runDev(muted, {});
  assertToolingPause('Rouge-vert, code written', paused);
  assert.equal(codeOf(muted), CODE, 'production code intact after the pause');
  assert.ok(fs.existsSync(path.join(muted.T, 'proj', ITEM_TEST)), 'the item test is kept with it');

  const sound = await makeRoot(t, { redGreen: true, pipelineCfg: { targetedTestCommand: 'node --test {files}' } });
  const done = await runDev(sound, {});
  const seen = `${JSON.stringify(done.state.steps?.map(x => `${x.id}:${x.status}:${x.why || ''}`))}\n${done.out.slice(-600)}`;
  assert.equal(done.code, 0, seen);
  assert.deepEqual(done.state.steps.filter(x => ['rouge', 'vert', 'rouge-vert'].includes(x.id)).map(x => `${x.id}:${x.status}`), ['rouge-vert:ok'], seen);
  assert.ok(done.events.some(e => e.subtype === 'pipeline_red_proof'), seen);
  assert.equal(codeOf(sound), CODE, seen);
});

const REAL_LAUNCHER = [
  "import { spawnSync } from 'node:child_process';",
  'const env = { ...process.env };',
  'delete env.NODE_TEST_CONTEXT;',
  "process.exit(spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: true }).status ?? 1);",
  '',
].join('\n');

// Item 8: the code kept after the tooling error must not become the « before »
// image of the resumed step, or the red proof would run with the code present.
test('« réparé » after a tooling error at Rouge-vert proves the red without the kept code', { timeout: 600_000 }, async (t) => {
  // The launcher lives outside the project: repairing it moves no project commit.
  const root = await makeRoot(t, { redGreen: true, pipelineCfg: { targetedTestCommand: 'node ../launcher.mjs {files}' } });
  const launcher = path.join(root.T, 'launcher.mjs');
  fs.writeFileSync(launcher, MUTE_LAUNCHER);
  const paused = await runDev(root, {});
  assertToolingPause('Rouge-vert, code written', paused);
  const run = paused.state.run;

  // The tooling is repaired: the same targeted command now runs the tests.
  fs.writeFileSync(launcher, REAL_LAUNCHER);

  const done = await runDev(root, {}, [`réparé ${run}`, '--pipeline-resume', run]);
  const steps = done.state.steps.filter(x => ['rouge', 'vert', 'rouge-vert'].includes(x.id)).map(x => `${x.id}:${x.status}`);
  const seen = `${JSON.stringify(done.state.steps?.map(x => `${x.id}:${x.status}:${x.why || ''}`))}\n${done.out.slice(-1200)}`;
  assert.deepEqual(steps, ['rouge-vert:refused', 'rouge-vert:ok'], seen);
  assert.ok(done.events.some(e => e.subtype === 'pipeline_red_proof'), seen);
  assert.ok(!done.events.some(e => e.subtype === 'pipeline_redgreen_fallback' || e.subtype === 'pipeline_item_covered'), seen);
  assert.deepEqual(done.state.coveredItems || [], [], seen);
  assert.equal(done.code, 0, seen);
});
