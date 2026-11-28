#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_limit_resume.mjs — a lane run paused by a usage limit stays
// registered while its turn is still closing, and resumes at the lift exactly
// like a run of the main checkout
// ============================================================================
//
// User decision (2026-11-24), « ok » to: « Reprendre automatiquement à la levée
// de la limite les tâches des couloirs, comme celles de la copie principale, au
// lieu de les clore « sans intégration ». »
//
// The engine saves the run « paused » and registers it for a retry BEFORE
// dispatch.mjs marks the lane « input » (finishLane, at the very end of the
// turn). In between, the lane's task is still « running », owned by the live
// turn. A sweep passing then (server 60 s sweep, or any other turn ending: a
// limit stops several turns at once) must neither drop nor relaunch the run.
// A lane really released (no task file, another task, dead turn) still drops it.
//
// The turn itself (real dispatch.mjs and engine) ends « input » in its lane:
// neither a failure nor « terminée sans intégration », its work kept there.
//
// A manual close (close-run.mjs) while the turn still holds the lane is refused
// (64), leaves the run paused and points to « abandonner » --lane k.
// The user request above is traced in docs/USER_REQUIREMENTS.md, citing this suite.
//
//   node scripts/_test_lane_limit_resume.mjs
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';
import { laneEndWithoutIntegration } from './lane-end-wake.mjs';
import { holdForRetry, readRetries, sweepRetries } from './infra-retry.mjs';
import { holdTask, laneDir, laneFiles, readUnintegrated } from './lanes.mjs';

test('a sweep passing while the limit-paused lane turn is closing keeps the run, which resumes at the lift', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-resume-'));
  const logs = path.join(root, 'logs');
  // The lane's turn, still alive while it closes.
  const turn = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); };
    const MAIN = 'p-20261124T113441-aaaaaa';
    const LANE = 'p-20261124T113441-bbbbbb';
    const project = { name: 'demo' };
    const task = 't-20261124T113441-cf1768c3';
    const pausedRun = (id, lane) => writeJson(path.join(logs, 'runs', id, 'run.json'),
      { id, project: id === MAIN ? 'main' : 'demo', status: 'paused', pausedLimit: 'infra', ...(lane ? { lane } : {}) });

    pausedRun(MAIN, null);
    pausedRun(LANE, { k: 1, task, branch: `lane/1/${task}`, integration: 'dev' });
    const files = laneFiles(logs, project.name, 1);
    writeJson(files.task, { task, state: 'running', pid: turn.pid, branch: `lane/1/${task}`, integration: 'dev' });
    writeJson(files.lock, { pid: turn.pid, turn: task });

    const now = Date.parse('2026-11-24T13:42:00Z');
    const until = '2026-11-24T15:00:00.000Z';
    holdForRetry(logs, { run: MAIN, project: 'main', cause: 'limit', step: 'vert', until, now });
    holdForRetry(logs, { run: LANE, project: 'demo', cause: 'limit', step: 'vert', until, now });

    const launched = [];
    const sweep = (at) => sweepRetries({ root, logsDir: logs, now: at, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });
    const registered = () => readRetries(logs).map((e) => e.run).sort();

    // 1. Another turn ends right after the pause: the lane turn has not closed yet.
    const early = sweep(now + 500);
    assert.deepEqual(early.dropped, [], 'a lane run whose turn is still closing is not « released »: never dropped');
    assert.deepEqual(registered(), [MAIN, LANE], 'both runs stay registered, lane and main checkout alike');
    assert.deepEqual(launched, [], 'nothing is relaunched before the reset');

    // 2. The turn closes: dispatch.mjs keeps the lane for the relaunch.
    holdTask({ logsDir: logs, project, k: 1 });
    turn.kill();
    fs.rmSync(files.lock, { force: true });

    // 3. The limit is lifted: the lane run restarts by itself, like the main one.
    sweep(Date.parse(until) + 120_000);
    assert.deepEqual([...launched].sort(), [MAIN, LANE], 'the lane run is relaunched at the lift, like the main checkout run');
  } finally {
    turn.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// While the lane turn is alive and holds the same task, a relaunch would be
// refused (65): even once the limit is lifted, nothing is launched or counted.
test('while the lane turn is still alive on the same task, a lifted limit does not relaunch the run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-alive-'));
  const logs = path.join(root, 'logs');
  const turn = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); };
    const LANE = 'p-20261124T113441-cccccc';
    const project = { name: 'demo' };
    const task = 't-20261124T113441-cf1768c3';
    writeJson(path.join(logs, 'runs', LANE, 'run.json'), { id: LANE, project: 'demo', status: 'paused', pausedLimit: 'infra',
      lane: { k: 1, task, branch: `lane/1/${task}`, integration: 'dev' } });
    const files = laneFiles(logs, project.name, 1);
    writeJson(files.task, { task, state: 'running', pid: turn.pid, branch: `lane/1/${task}`, integration: 'dev' });
    writeJson(files.lock, { pid: turn.pid, turn: task });

    const now = Date.parse('2026-11-24T13:42:00Z');
    const until = '2026-11-24T15:00:00.000Z';
    holdForRetry(logs, { run: LANE, project: 'demo', cause: 'limit', step: 'vert', until, now });
    const held = readRetries(logs);

    const launched = [];
    const sweep = (at) => sweepRetries({ root, logsDir: logs, now: at, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });
    const assertKept = (result, when) => {
      assert.deepEqual(launched, [], `${when}: nothing is relaunched while the lane turn is alive`);
      assert.deepEqual(result, { launched: [], dropped: [] }, `${when}: neither relaunched nor dropped`);
      assert.deepEqual(readRetries(logs), held, `${when}: still registered, no try counted`);
      assert.equal(fs.existsSync(path.join(logs, 'demo.jsonl')), false, `${when}: no relaunch traced, so none refused`);
    };

    // 1. Quota back early (lift recorded by claude-limit.mjs).
    writeJson(path.join(logs, 'claude-limit.json'), { lastLift: { at: new Date(now + 1000).toISOString() } });
    assertKept(sweep(now + 2000), 'limit lifted early');

    // 2. The announced reset is past too.
    assertKept(sweep(Date.parse(until) + 120_000), 'reset time passed');

    // 3. Once the turn has closed, the same lifted limit relaunches the run.
    holdTask({ logsDir: logs, project, k: 1 });
    turn.kill();
    fs.rmSync(files.lock, { force: true });
    sweep(Date.parse(until) + 180_000);
    assert.deepEqual(launched, [LANE], 'relaunched as soon as the lane turn has closed');
  } finally {
    turn.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A lane that no longer holds the run refuses its resume for good (65): keeping
// it registered would relaunch it forever.
test('a really released lane still drops its run from the registry: no task file, another task, or a dead turn', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-released-'));
  const logs = path.join(root, 'logs');
  try {
    const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); };
    const task = 't-20261124T113441-cf1768c3';
    // A turn that has exited without closing its lane.
    const deadPid = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
    const cases = [
      { run: 'p-20261124T113441-dddddd', project: 'nofile', file: null },
      { run: 'p-20261124T113441-eeeeee', project: 'other', file: { task: 't-20261124T140000-0badcafe', state: 'input', pid: null } },
      { run: 'p-20261124T113441-ffffff', project: 'dead', file: { task, state: 'running', pid: deadPid } },
    ];
    const now = Date.parse('2026-11-24T13:42:00Z');
    const until = '2026-11-24T15:00:00.000Z';
    for (const c of cases) {
      writeJson(path.join(logs, 'runs', c.run, 'run.json'), { id: c.run, project: c.project, status: 'paused', pausedLimit: 'infra',
        lane: { k: 1, task, branch: `lane/1/${task}`, integration: 'dev' } });
      if (c.file) writeJson(laneFiles(logs, c.project, 1).task, c.file);
      holdForRetry(logs, { run: c.run, project: c.project, cause: 'limit', step: 'vert', until, now });
    }

    const launched = [];
    const result = sweepRetries({ root, logsDir: logs, now: Date.parse(until) + 120_000, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });

    assert.deepEqual([...result.dropped].sort(), cases.map((c) => c.run), 'each released lane run is dropped');
    assert.deepEqual(readRetries(logs), [], 'none stays registered');
    assert.deepEqual(launched, [], 'none is relaunched, even once the limit is lifted');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A manual close during that window would orphan the lane: the turn is about to
// mark it « input », so the answer to give is « abandonner » with its lane.
test('a manual close of a run whose lane turn still holds it leaves it paused and points to abandoning with the lane (64)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-close-'));
  const logs = path.join(root, 'logs');
  const turn = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); };
    const LANE = 'p-20261124T113441-abcdef';
    const task = 't-20261124T113441-cf1768c3';
    const runFile = path.join(logs, 'runs', LANE, 'run.json');
    writeJson(runFile, { id: LANE, project: 'demo', status: 'paused', pausedLimit: 'infra',
      lane: { k: 1, task, branch: `lane/1/${task}`, integration: 'dev' } });
    const files = laneFiles(logs, 'demo', 1);
    writeJson(files.task, { task, state: 'running', pid: turn.pid, branch: `lane/1/${task}`, integration: 'dev' });
    writeJson(files.lock, { pid: turn.pid, turn: task });
    const before = fs.readFileSync(runFile, 'utf8');

    const closed = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'close-run.mjs'), LANE, '--by', 'chef'],
      { env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: root }, encoding: 'utf8', timeout: 60_000, windowsHide: true });

    assert.equal(closed.status, 64, `refused as a usage error\n${closed.stdout}${closed.stderr}`);
    assert.match(closed.stderr, /« abandonner » avec --lane 1 \(dispatch\.mjs demo "abandonner" --lane 1\)/, 'points to abandoning with the lane');
    assert.equal(fs.readFileSync(runFile, 'utf8'), before, 'the run is not closed: still paused, untouched');
    assert.equal(fs.existsSync(path.join(logs, 'demo.jsonl')), false, 'no summary nor acknowledged question is written');
  } finally {
    turn.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- the lane turn itself: REAL dispatch.mjs and engine, fake claude --------

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Runs a full Development in a lane of a throw-away project, strikes the weekly
 * limit after `served` step prompts, and hands the end state to `check`.
 */
async function limitedLaneRun(served, check) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-turn-'));
  const LOGS = path.join(T, 'logs');
  const P = path.join(T, 'L');
  try {
    fs.mkdirSync(LOGS, { recursive: true });
    for (const d of ['chef', 'L/test', 'L/src', 'L/docs', 'L/.orchestrateur']) fs.mkdirSync(path.join(T, d), { recursive: true });
    const write = (file, text) => fs.writeFileSync(path.join(T, file), text);
    const project = { name: 'L', path: P, maxParallel: 2, pipelineLanes: true };
    write('config.json', JSON.stringify({ conductor: 'chef',
      defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: [{ name: 'chef', path: path.join(T, 'chef') }, project] }));
    write('model-routing.json', JSON.stringify({ version: 2, history: [], enforcement: { projects: ['L'], pipelines: ['discussion', 'dev'] },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' },
        ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map((s) => [`dev.${s}`, { provider: 'anthropic', model: 'claude-opus-5-5' }])) } }));
    write('L/package.json', JSON.stringify({ name: 'l', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
    write('L/test/base.test.mjs', "import { test } from 'node:test';\ntest('base', () => {});\n");
    write('L/src/pipe.mjs', 'export const id = (x) => x;\n');
    write('L/CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-10-01\n- init\n');
    write('L/docs/USER_REQUIREMENTS.md', '| date | demande | test | version |\n|---|---|---|---|\n');
    write('L/.orchestrateur/pipeline.json', JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
    const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' }).stdout.trim();
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'init');
    const head = git('rev-parse', 'HEAD');

    write('claude.json', JSON.stringify({ projects: {} }));
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    write('infra.json', JSON.stringify({ cause: 'weekly', left: 99, skip: served, resetsAt }));
    const dropped = /^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID|TURN_CALLBACK|TURN_LANE|UNIT_DELIVERY)$|^DISPATCH_(SLOT|TICKET|WAKE_GEN)$|^FAKE_PIPE_(BAD|REVIEW|BIG|REFACTOR)|^NODE_TEST_CONTEXT$/;
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !dropped.test(k))),
      DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: path.join(REPO, 'tests', 'fake_claude', 'fake_claude.mjs'), CODEX_BIN: path.join(REPO, 'tests', 'fake_codex', 'fake_codex.mjs'),
      FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0', FAKE_PIPE_ITEMS: '1',
      FAKE_CLAUDE_INFRA_FILE: path.join(T, 'infra.json'), ORCH_CLAUDE_PROBE_MS: '1', ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1',
      ORCH_CLAUDE_JSON: path.join(T, 'claude.json') };
    // --source chef: a direct message of the user would stay in the main copy.
    const turn = await new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(REPO, 'scripts', 'dispatch.mjs'), 'L', 'Ajoute la multiplication par trois', '--pipeline', 'dev', '--mode', 'complet', '--source', 'chef'], { env, windowsHide: true });
      let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
      const t = setTimeout(() => c.kill(), 300_000);
      c.on('exit', (code) => { clearTimeout(t); resolve({ code, out }); });
    });

    const runs = fs.readdirSync(path.join(LOGS, 'runs'));
    assert.equal(runs.length, 1, `precondition: one run\n${turn.out.slice(-900)}`);
    const state = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', runs[0], 'run.json'), 'utf8'));
    assert.deepEqual([state.status, state.infra?.cause], ['paused', 'limit'], `precondition: paused on the limit\n${turn.out.slice(-900)}`);
    assert.ok(state.lane?.k >= 1, 'precondition: the run worked in a lane');
    const events = fs.readFileSync(path.join(LOGS, 'L.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    check({ T, LOGS, P, project, state, events, git, head });
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
}

/** The lane waits: task kept « input » with no process, and every marker says so. */
function assertWaiting({ LOGS, project, state, events }) {
  const { k, task } = state.lane;
  const file = JSON.parse(fs.readFileSync(laneFiles(LOGS, project.name, k).task, 'utf8'));
  assert.deepEqual([file.task, file.state, file.pid], [task, 'input', null], 'the lane keeps its task, waiting, with no process');
  const ends = events.filter((e) => e.subtype === 'lane_turn_end');
  assert.deepEqual(ends.map((e) => [e.turnEnd, e.limitHeld]), [['input', true]], 'the turn ends « input », held by the limit: no failure');
  const markers = events.filter((e) => e.subtype === 'lane_task' && ['input', 'paused', 'done', 'interrupted', 'abandoned'].includes(e.state));
  assert.deepEqual(markers.map((e) => [e.state, e.outcome, e.turnEnd, e.question ?? null]), [['input', 'input', 'input', null]],
    'one end marker: waiting, and it asks nothing');
}

/** Nothing says the task ended without integration, and nothing was integrated. */
function assertNotEndedWithoutIntegration({ LOGS, project, events, git, head }) {
  assert.deepEqual(events.map(laneEndWithoutIntegration).filter(Boolean), [], 'never « terminée SANS intégration »: the chef is not woken for it');
  assert.deepEqual(events.filter((e) => e.subtype === 'lane_integration_paused'), [], 'no paused integration');
  assert.deepEqual(readUnintegrated(LOGS, project.name), [], 'no branch listed as not integrated');
  assert.equal(git('rev-parse', 'HEAD'), head, 'the integration branch has not moved');
}

test('a lane task paused by the limit ends its turn waiting in its lane: neither failed nor « sans intégration »', async () => {
  await limitedLaneRun(0, (ctx) => {
    assertWaiting(ctx);
    assertNotEndedWithoutIntegration(ctx);
  });
});

// The incident: the limit struck a run that had already worked in its lane.
test('a limit striking mid-run keeps the work in the waiting lane, without integrating it', async () => {
  await limitedLaneRun(4, (ctx) => {
    assertWaiting(ctx);
    assertNotEndedWithoutIntegration(ctx);
    const dir = laneDir(ctx.T, ctx.project, ctx.state.lane.k);
    const written = fs.readdirSync(path.join(dir, 'test')).filter((f) => f !== 'base.test.mjs');
    assert.ok(written.length > 0, `the lane still holds the work done before the limit (step ${ctx.state.infra.step})`);
    assert.deepEqual(fs.readdirSync(path.join(ctx.P, 'test')), ['base.test.mjs'], 'none of it reached the main checkout');
  });
});

test('the user request of 2026-11-24 is traced in the requirements register with the suite protecting it', () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const register = fs.readFileSync(path.join(ROOT, 'docs', 'USER_REQUIREMENTS.md'), 'utf8');
  const request = '« Reprendre automatiquement à la levée de la limite les tâches des couloirs, comme celles de la copie principale, au lieu de les clore « sans intégration ». »';
  const rows = register.split(/\r?\n/).filter((line) => line.startsWith('| 2026-11-24 |') && line.includes(request));
  assert.equal(rows.length, 1, 'one register line holds the request verbatim, at its date');
  const suite = `suite:${path.basename(fileURLToPath(import.meta.url))}`;
  assert.ok(rows[0].split('|')[3].includes(suite), `its test column cites ${suite}`);
});
