#!/usr/bin/env node
// ============================================================================
// scripts/_test_limit_pause_signal.mjs — a pause on a usage limit (or on an
// unavailable model) is said once to the chef and the user, in one line, with
// the resume time, and said again when the work resumes
// ============================================================================
//
// User decision (2026-11-24), « ok » to: « Signaler toute pause pour limite, au
// chef et à toi, en une ligne, avec l'heure de reprise. Même sans décision à
// prendre, savoir qu'un musicien est à l'arrêt compte. » (a session limit had
// paused a run for 80 min and stopped a lane task without anyone being told).
//
// Contract: scripts/limit-signal.mjs, pure —
//   limitSignals(events, { project, state }) → { signals, state }
//   events: lines of the musician's MAIN journal (the one the server reads),
//   signals: [{ kind: 'pause'|'resume', project, run, step, until, text }].
// server.js delivers each signal to the chef thread.
//
//   node scripts/_test_limit_pause_signal.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';
import * as IP from './infra-retry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const hour = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const oneLine = (s) => typeof s === 'string' && s.trim().length > 0 && !s.includes('\n');

test('a limit pause is signalled once, in one line with the resume time, then once at the resume', async () => {
  // Soft checks: every expectation is reported, the test fails at the end.
  const failures = [];
  const ok = (c, label, detail) => {
    console.log(`  ${c ? '✓' : '✗'} ${label}${!c && detail ? `\n      ${String(detail).slice(0, 900)}` : ''}`);
    if (!c) failures.push(label);
  };
  const section = (n) => console.log(`\n── ${n}`);

  const mod = await import('./limit-signal.mjs').catch(() => null);
  ok(typeof mod?.limitSignals === 'function', 'scripts/limit-signal.mjs exporte limitSignals');
  // Without the module the real runs still happen: every expectation then fails on « no signal ».
  const limitSignals = mod?.limitSignals || ((_events, { state } = {}) => ({ signals: [], state: state || {} }));

  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-limit-signal-'));
  const LOGS = path.join(T, 'logs');
  try {
    const projects = ['P', 'L'];
    fs.mkdirSync(LOGS, { recursive: true });
    fs.mkdirSync(path.join(T, 'chef'));
    fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
      conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: path.join(T, 'P') },
        // L: its pipeline runs take a lane (>= 1), not the main copy.
        { name: 'L', path: path.join(T, 'L'), maxParallel: 2, pipelineLanes: true }],
    }));
    fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
      version: 2, history: [], enforcement: { projects, pipelines: ['discussion', 'dev'] },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-opus-5-5' }])) },
    }));
    for (const name of projects) {
      const P = path.join(T, name);
      for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d), { recursive: true });
      const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
      fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: name.toLowerCase(), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
      fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
      fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
      fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
      fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
      fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
      g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    }

    const INFRA = path.join(T, 'infra.json');
    const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, ORCH_CLAUDE_PROBE_MS: '1',
      ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1', FAKE_PIPE_ITEMS: '1' };
    for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_(BAD|REVIEW|BIG|REFACTOR)|^NODE_TEST_CONTEXT$/.test(k)) delete baseEnv[k];
    const mainLog = (p) => { try { return fs.readFileSync(path.join(LOGS, `${p}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
    const runState = (run) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', run, 'run.json'), 'utf8'));
    const runOf = (p) => { const dirs = fs.readdirSync(path.join(LOGS, 'runs')); return dirs.find(d => { try { return JSON.stringify(runState(d)).includes(`"${p}"`); } catch { return false; } }); };
    const dispatch = (p, args) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), p, ...args], { env: baseEnv, windowsHide: true });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      const t = setTimeout(() => c.kill(), 300_000);
      c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
    });
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    const strike = () => fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 3, resetsAt }));
    const lift = () => { fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 0 })); fs.rmSync(path.join(LOGS, 'claude-limited.until'), { force: true }); };

    // -----------------------------------------------------------------------
    section('1. Copie principale : une pause pour limite = un signalement d’une ligne, avec l’heure de reprise');
    strike();
    const r = await dispatch('P', ['Ajoute la multiplication par deux', '--pipeline', 'dev', '--mode', 'complet']);
    const run = runOf('P');
    const st = run ? runState(run) : null;
    ok(st?.status === 'paused' && st.infra?.cause === 'limit', `préalable : exécution en pause « limite » (${st?.status} / ${st?.infra?.cause})`, r.out.slice(-900));
    const seen = mainLog('P').length;
    const first = limitSignals(mainLog('P'), { project: 'P', state: {} });
    const s = first.signals[0];
    ok(first.signals.length === 1 && s?.kind === 'pause', `un seul signalement de pause (${first.signals.length})`, JSON.stringify(first.signals));
    ok(oneLine(s?.text), 'il tient en une ligne', s?.text);
    ok(!!s && s.project === 'P' && s.run === run && s.step === st?.infra?.step && s.text.includes('P') && s.text.includes(run) && /étape/.test(s.text), `il dit le projet, l’exécution et l’étape (${s?.step})`, s?.text);
    ok(!!s && Date.parse(s.until) === resetsAt * 1000 && s.text.includes(hour(resetsAt * 1000)), `il donne l’heure de reprise prévue (${hour(resetsAt * 1000)})`, s?.text);

    // -----------------------------------------------------------------------
    section('2. Pas de rafale : un signalement par limite et par projet');
    const again = limitSignals(mainLog('P'), { project: 'P', state: first.state });
    ok(!!mod && again.signals.length === 0, 'le même journal relu ne signale rien');
    const hold = mainLog('P').filter(e => e.subtype === 'pipeline_infra_hold');
    const other = hold.map(e => ({ ...e, pipeline: { ...e.pipeline, run: 'p-20261124T150000-abcdef' } }));
    ok(!!mod && hold.length > 0 && limitSignals(other, { project: 'P', state: first.state }).signals.length === 0, 'une autre exécution du même projet sous la même limite : rien de plus', JSON.stringify(hold).slice(0, 300));

    // -----------------------------------------------------------------------
    section('3. Reprise du travail : un second signalement, un seul');
    lift();
    IP.sweepRetries({ root: T, now: resetsAt * 1000 + 120_000, env: { ...baseEnv } });
    const deadline = Date.now() + 240_000;
    let fin = null;
    while (Date.now() < deadline) { try { fin = runState(run); if (fin.status !== 'paused' && fin.status !== 'running') break; } catch {} await sleep(400); }
    ok(fin?.status === 'done', `préalable : l’exécution relancée se termine (${fin?.status})`);
    const resumed = limitSignals(mainLog('P').slice(seen), { project: 'P', state: first.state });
    const back = resumed.signals[0];
    ok(resumed.signals.length === 1 && back?.kind === 'resume' && back.run === run, `un seul signalement de reprise (${resumed.signals.length})`, JSON.stringify(resumed.signals));
    ok(oneLine(back?.text) && back.text.includes('P') && back.text.includes(run) && /repr/i.test(back.text), 'en une ligne : le travail reprend, projet et exécution', back?.text);

    // -----------------------------------------------------------------------
    section('4. Couloir : la pause arrive aussi dans le journal principal, que le serveur lit');
    strike();
    // --source chef: a direct message of the user would stay in the main copy.
    const rl = await dispatch('L', ['Ajoute la multiplication par trois', '--pipeline', 'dev', '--mode', 'complet', '--source', 'chef']);
    const runL = runOf('L');
    const stL = runL ? runState(runL) : null;
    ok(stL?.status === 'paused' && stL.infra?.cause === 'limit' && !!stL.lane, `préalable : en pause « limite » dans un couloir (${stL?.status} / ${stL?.infra?.cause} / ${JSON.stringify(stL?.lane?.k ?? stL?.lane)})`, rl.out.slice(-900));
    const lane = limitSignals(mainLog('L'), { project: 'L', state: {} }).signals;
    ok(lane.length === 1 && lane[0].kind === 'pause' && lane[0].run === runL && lane[0].project === 'L' && oneLine(lane[0].text) && lane[0].text.includes(hour(resetsAt * 1000)),
      `un signalement avec l’heure de reprise (${lane.length})`, JSON.stringify(lane));

    // -----------------------------------------------------------------------
    section('5. Model indisponible : signalé de la même façon');
    const unavailable = [{ type: 'notification', subtype: 'pipeline_limit', pipeline: { run: 'p-20261124T160000-bbbbbb', step: 'vert' }, limit: 'model_unavailable', value: 'claude-opus-5-5', why: 'indisponible', timestamp: new Date().toISOString() }];
    const un = limitSignals(unavailable, { project: 'P', state: {} }).signals;
    ok(un.length === 1 && un[0].kind === 'pause' && un[0].run === 'p-20261124T160000-bbbbbb' && un[0].step === 'vert' && oneLine(un[0].text) && un[0].text.includes('claude-opus-5-5'),
      `une ligne qui nomme le model indisponible (${un.length})`, JSON.stringify(un));

    // -----------------------------------------------------------------------
    section('6. Câblage : le serveur transmet les signalements au fil du chef');
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/from '\.\/scripts\/limit-signal\.mjs'/.test(server) && /limitSignals\(/.test(server), 'server.js lit les signalements dans les journaux des musiciens');
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
  assert.deepEqual(failures, [], `${failures.length} attente(s) non tenue(s)`);
});

test('a model-unavailable pause is only closed by its own run or by a success of that model', async () => {
  const { limitSignals } = await import('./limit-signal.mjs');
  const A = 'p-20261124T160000-aaaaaa';
  const B = 'p-20261124T170000-bbbbbb';
  const timestamp = new Date().toISOString();
  const pause = { type: 'notification', subtype: 'pipeline_limit', pipeline: { run: A, step: 'vert' }, limit: 'model_unavailable', value: 'claude-opus-5-5', timestamp };
  const done = (run, model) => ({ type: 'system', subtype: 'pipeline_step_done', pipeline: { run, step: 'vert' }, status: 'ok', model, served: model, timestamp });
  const { state } = limitSignals([pause], { project: 'P', state: {} });
  const after = (...events) => limitSignals(events, { project: 'P', state });

  const unrelated = after(done(B, 'claude-haiku-5-5'),
    { type: 'result', subtype: 'success', is_error: false, num_turns: 3, pipeline: { run: B }, timestamp });
  assert.deepEqual(unrelated.signals, [], 'a success of another run on another model says nothing');
  assert.deepEqual(unrelated.state, state, 'and the pause of run A stays open');

  const sameRun = after(done(A, 'claude-sonnet-5-5')).signals;
  assert.deepEqual(sameRun.map(s => [s.kind, s.run]), [['resume', A]], 'the paused run working again is the resume');
  const sameModel = after(done(B, 'claude-opus-5-5')).signals;
  assert.deepEqual(sameModel.map(s => s.kind), ['resume'], 'a success of the unavailable model is the resume');
  // An ordinary turn has no run: the CLI result names the models it used.
  const ordinary = after({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, modelUsage: { 'claude-opus-5-5': {} }, timestamp }).signals;
  assert.deepEqual(ordinary.map(s => s.kind), ['resume']);
});

test('a lane run writes a limit_note in the main journal only around a limit pause', async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-note-'));
  const LOGS = path.join(T, 'logs');
  const P = path.join(T, 'L');
  try {
    fs.mkdirSync(LOGS, { recursive: true });
    for (const d of ['chef', 'L/test', 'L/src', 'L/docs', 'L/.orchestrateur']) fs.mkdirSync(path.join(T, d), { recursive: true });
    fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
      conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'L', path: P, maxParallel: 2, pipelineLanes: true }],
    }));
    fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
      version: 2, history: [], enforcement: { projects: ['L'], pipelines: ['discussion', 'dev'] },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => ['dev.' + s, { provider: 'anthropic', model: 'claude-opus-5-5' }])) },
    }));
    const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
    fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'l', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
    fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
    fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
    fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
    fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
    fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
    g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');

    const INFRA = path.join(T, 'infra.json');
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, CODEX_BIN: path.join(ROOT, 'tests', 'fake_codex', 'fake_codex.mjs'), FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, ORCH_CLAUDE_PROBE_MS: '1',
      ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1', FAKE_PIPE_ITEMS: '1' };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_(BAD|REVIEW|BIG|REFACTOR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
    const mainLog = () => { try { return fs.readFileSync(path.join(LOGS, 'L.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const notes = (events) => events.filter(e => e.subtype === 'limit_note');
    const runs = () => { try { return fs.readdirSync(path.join(LOGS, 'runs')); } catch { return []; } };
    const runState = (run) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', run, 'run.json'), 'utf8'));
    const dispatch = (prompt, pipeline = ['dev', '--mode', 'complet']) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'L', prompt, '--pipeline', ...pipeline, '--source', 'chef'], { env, windowsHide: true });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      const t = setTimeout(() => c.kill(), 300_000);
      c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
    });

    // 1. No limit at all: nothing is copied to the main journal.
    fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 0 }));
    const clean = await dispatch('Que fait la fonction id ?', ['discussion']);
    const [cleanRun] = runs();
    const cleanState = cleanRun ? runState(cleanRun) : null;
    assert.equal(cleanState?.status, 'done', `precondition: the run without limit ends\n${clean.out.slice(-900)}`);
    assert.ok(cleanState.lane, 'precondition: the run worked in a lane');
    assert.deepEqual(notes(mainLog()).map(n => `${n.note} ${n.step || ''}`.trim()), [], 'a lane run without any limit writes no limit_note in the main journal');

    // 2. A limit pause, then the resume: one pause note, one resume note.
    const before = mainLog().length;
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 3, resetsAt }));
    const limited = await dispatch('Ajoute la multiplication par trois');
    const run = runs().find(r => r !== cleanRun);
    const state = run ? runState(run) : null;
    assert.equal(state?.infra?.cause, 'limit', `precondition: paused on the limit\n${limited.out.slice(-900)}`);
    const paused = notes(mainLog().slice(before));
    assert.deepEqual([...new Set(paused.map(n => `${n.note} ${n.run}`))], [`pause ${run}`], 'the limit pause is copied to the main journal');

    // 3. The resume is another process: it only knows what was kept beside the lane journal.
    const { relayLaneNote } = await import('./limit-signal.mjs');
    const laneLog = path.join(LOGS, 'lanes', 'L', `${state.lane.k}.jsonl`);
    const done = (id) => ({ type: 'system', subtype: 'pipeline_step_done', pipeline: { run: id, step: 'comprendre' }, status: 'ok' });
    assert.equal(relayLaneNote(done(cleanRun), state.lane.k, laneLog), null, 'another run, never paused, copies no resume');
    assert.equal(relayLaneNote(done(run), state.lane.k, laneLog)?.note, 'resume', 'the paused run working again is copied');
    assert.equal(relayLaneNote(done(run), state.lane.k, laneLog), null, 'and only once');
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
});

test('a lane turn without pipeline stopped by a usage limit is said in the main journal, then its resume', async () => {
  const { limitSignals } = await import('./limit-signal.mjs');
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-turn-limit-'));
  const LOGS = path.join(T, 'logs');
  const P = path.join(T, 'L');
  try {
    // no-failover: a limit stops the turn instead of switching model.
    fs.mkdirSync(LOGS, { recursive: true });
    fs.writeFileSync(path.join(LOGS, 'no-failover'), '');
    for (const d of [path.join(T, 'chef'), P]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
      conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'L', path: P, maxParallel: 2 }],
    }));
    const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
    fs.writeFileSync(path.join(P, 'README.md'), '# L\n');
    g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    // A live turn holds the main copy, so the task takes lane 1.
    fs.writeFileSync(path.join(LOGS, 'L.turnlock'), JSON.stringify({ pid: process.pid, turn: 'main-turn', at: new Date().toISOString() }));

    const INFRA = path.join(T, 'infra.json');
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, FAKE_CLAUDE_INFRA_ANY: '1', ORCH_CLAUDE_PROBE_MS: '1' };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
    const mainLog = () => { try { return fs.readFileSync(path.join(LOGS, 'L.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const dispatch = (prompt) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'L', prompt, '--source', 'chef'], { env, windowsHide: true });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      const t = setTimeout(() => c.kill(), 120_000);
      c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
    });

    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 1, resetsAt }));
    const limited = await dispatch('Complète le README');
    const markers = mainLog().filter(e => e.subtype === 'lane_task');
    assert.ok(markers.some(e => e.lane === 1), `precondition: the turn worked in lane 1
${limited.out.slice(-900)}`);
    assert.ok(!mainLog().some(e => e.pipeline), 'precondition: no pipeline');
    const seen = mainLog().length;
    const first = limitSignals(mainLog(), { project: 'L', state: {} });
    assert.deepEqual(first.signals.map(s => s.kind), ['pause'], `one pause signal
${limited.out.slice(-900)}`);
    const text = first.signals[0].text;
    assert.ok(!text.includes('\n') && text.includes(' L ') && text.includes('couloir 1') && text.includes(hour(resetsAt * 1000)),
      `one line with project, lane and resume time: ${text}`);

    // The quota is back: the next turn of the same lane is the resume.
    fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 0 }));
    fs.rmSync(path.join(LOGS, 'claude-limited.until'), { force: true });
    const again = await dispatch('Complète le README, suite');
    const back = limitSignals(mainLog().slice(seen), { project: 'L', state: first.state }).signals;
    assert.deepEqual(back.map(s => s.kind), ['resume'], `one resume signal
${again.out.slice(-900)}`);
    assert.ok(!back[0].text.includes('\n') && back[0].text.includes('L') && back[0].text.includes('couloir 1') && /reprend/.test(back[0].text), back[0].text);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
});

test('on a test instance, a limit pause is one supervision line of the chef thread and wakes nobody', async () => {
  // A private instance of the real server.js (own port, fixtures, fake claude).
  const { startSandbox } = await import('./_regression_sandbox.mjs');
  const sb = await startSandbox({ worktree: true }, 'limit-line');
  try {
    const logs = path.join(sb.root, 'logs');
    const read = (name) => { try { return fs.readFileSync(path.join(logs, name), 'utf8'); } catch { return ''; } };
    const events = (text) => text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
    const append = (name, ...lines) => fs.appendFileSync(path.join(logs, `${name}.jsonl`), '\n' + lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    const thread = async () => (await fetch(`${sb.url}/api/conductor-chat?n=200`, { headers: { 'X-Orchestrator-Token': sb.token } })).json();
    const run = 'p-20261124T130404-aaaaaa';
    const timestamp = () => new Date().toISOString();

    // An alert turn of the chef is open when the musician stops on the limit.
    const before = read('chef.jsonl').length;
    append('chef', { orch_turn: 't-limit-line', type: 'user_prompt', source: 'supervision', text: '[ALERTE n=1]\n\n1. LIMIT-LINE-ALERT', timestamp: timestamp() });
    const until = new Date(Date.now() + 3 * 3600_000).toISOString();
    append('alpha', { type: 'system', subtype: 'pipeline_infra_hold', pipeline: { run, step: 'vert' }, infra: { cause: 'limit', step: 'vert', until }, timestamp: timestamp() });

    const written = () => events(read('chef.jsonl').slice(before)).filter(e => e.type === 'user_prompt' && String(e.text).includes(run));
    const deadline = Date.now() + 30_000;
    while (!written().length && Date.now() < deadline) await sleep(200);
    assert.equal(written().length, 1, 'precondition: the server wrote the signal in the chef thread');
    append('chef',
      { orch_turn: 't-limit-line', type: 'assistant', message: { content: [{ type: 'text', text: 'LIMIT-LINE-REPLY nothing to do.' }] } },
      { orch_turn: 't-limit-line', type: 'result', subtype: 'success', result: 'LIMIT-LINE-REPLY nothing to do.', num_turns: 1, duration_api_ms: 10 });
    await sleep(3000); // time for a wake or a dispatch to show up, if any

    const msgs = await thread();
    const lines = msgs.filter(m => String(m.text).includes(run));
    assert.equal(lines.length, 1, JSON.stringify(lines));
    const [line] = lines;
    assert.equal(line.machine?.kind, 'limite', `a supervision line, not a message: ${JSON.stringify(line)}`);
    assert.equal(line.source, undefined, 'never shown as a message or a musician callback');
    assert.ok(!line.machine.summary.includes('\n') && line.machine.summary.includes('alpha') && line.machine.summary.includes(run)
      && line.machine.summary.includes(hour(Date.parse(until))), `one line, whole: ${line.machine.summary}`);
    assert.equal(written()[0].source, 'limit-pause', 'its dedicated source');

    // The line opens no chef turn: the reply still belongs to the alert before it.
    const alert = msgs.find(m => String(m.text).includes('LIMIT-LINE-ALERT'));
    assert.match(String(alert?.machine?.reply), /LIMIT-LINE-REPLY/, 'the alert keeps its own reply');

    const after = events(read('chef.jsonl').slice(before));
    assert.ok(!after.some(e => e.type === 'system' && e.subtype === 'init'), 'no chef turn was started');
    assert.ok(!read('chef.pool-log.ndjson').includes(run) && !read(path.join('queue', 'chef.json')).includes(run), 'no chef ticket for a decision');
  } finally {
    await sb.stop();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('after a server restart, a limit already said is not said again and its resume is said once', async () => {
  // The real server.js on a private instance, stopped and started again.
  const { startSandbox, waitUp } = await import('./_regression_sandbox.mjs');
  const sb = await startSandbox({ worktree: true }, 'limit-restart');
  const logs = path.join(sb.root, 'logs');
  const chefLines = () => {
    try { return fs.readFileSync(path.join(logs, 'chef.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; }
  };
  const run = 'p-20261124T130404-bbbbbb';
  const other = 'p-20261124T140000-cccccc';
  const signals = () => chefLines().filter(e => e.type === 'user_prompt' && e.source === 'limit-pause').map(e => String(e.text));
  const pausesSaid = () => signals().filter(t => t.startsWith('⏸ alpha'));
  const resumesSaid = () => signals().filter(t => t.startsWith('▶ alpha'));
  const append = (...lines) => fs.appendFileSync(path.join(logs, 'alpha.jsonl'), '\n' + lines.map(l => JSON.stringify({ ...l, timestamp: new Date().toISOString() })).join('\n') + '\n');
  const until = new Date(Date.now() + 3 * 3600_000).toISOString();
  const hold = (id) => ({ type: 'system', subtype: 'pipeline_infra_hold', pipeline: { run: id, step: 'vert' }, infra: { cause: 'limit', step: 'vert', until } });
  const waitFor = async (fn) => { const end = Date.now() + 60_000; while (!fn() && Date.now() < end) await sleep(200); return fn(); };

  let server = null;
  const start = async () => {
    server = spawn(process.execPath, ['server.js'], { cwd: sb.root, env: sb.env, stdio: 'ignore', windowsHide: true });
    assert.ok(await waitUp(sb.port), 'precondition: the restarted server answers');
  };
  const stop = async () => {
    const gone = new Promise(r => server.once('exit', r));
    server.kill();
    await gone;
    server = null;
  };

  try {
    append(hold(run));
    assert.ok(await waitFor(() => pausesSaid().length === 1), 'precondition: the pause is said before any restart');
    await sleep(1500); // the pump position is published within a second
    await sb.stop();

    // Written while the server is down: the same limit stops another run.
    append(hold(other));
    await start();
    // Time for the replay to produce a second line, if it were going to.
    await sleep(3000);
    assert.equal(pausesSaid().length, 1, `the limit already said is not said again: ${JSON.stringify(signals())}`);
    assert.equal(resumesSaid().length, 0, JSON.stringify(signals()));

    // Written while the server is down: the work resumed.
    await stop();
    append({ type: 'system', subtype: 'pipeline_step_done', status: 'ok', pipeline: { run, step: 'vert' } });
    await start();
    assert.ok(await waitFor(() => resumesSaid().length === 1), `the resume written during the stop is said: ${JSON.stringify(signals())}`);
    await sleep(1500);

    await stop();
    await start();
    await sleep(3000);
    assert.equal(resumesSaid().length, 1, `the resume is said only once: ${JSON.stringify(signals())}`);
    assert.equal(pausesSaid().length, 1, `and the pause stays said once: ${JSON.stringify(signals())}`);
  } finally {
    if (server) await stop();
    await sb.stop();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('a reloaded thread keeps the reports held during a user turn below the chef reply, limit line or not', () => {
  // The real _buildChat of public/app.js with the real turn-core.js, without a DOM.
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split(String.fromCharCode(13)).join('');
  const app = read('public/app.js');
  const NL = String.fromCharCode(10);
  const method = (start) => {
    const i = app.indexOf(`${NL}  ${start}`);
    assert.ok(i >= 0, `${start} not found in public/app.js`);
    const end = `${NL}  },${NL}`;
    return app.slice(i, app.indexOf(end, i) + end.length);
  };
  const ctx = vm.createContext({ console });
  vm.runInContext(read('public/turn-core.js'), ctx);
  vm.runInContext(`globalThis.window = globalThis;
    const CALLBACK_RELAY_RE = /(?!)/;
    const chatKey = (t) => String(t || '');
    globalThis.client = {
      _makeResultItem: (m, text, source) => ({ source, outcome: 'done', text, ts: m.ts }),${method('_buildChat(msgs) {')}${method('_supervisionEntry(machine')}
    };`, ctx);
  const text = 'p-20261124T130404-aaaaaa : alpha en pause pour limite';
  const machine = ctx.TurnCore.machinePrompt({ type: 'user_prompt', source: ctx.TurnCore.LIMIT_PAUSE_SOURCE, text });
  const built = ctx.client._buildChat([
    { role: 'user', text: 'Où en est-on ?', ts: 1 },
    { role: 'user', source: 'beta', text: 'beta : tour terminé', ts: 2 },
    { role: 'user', text, machine, ts: 3 },
    { role: 'conductor', text: 'Beta a terminé.', ts: 4 },
  ]);
  assert.deepEqual(Array.from(built, e => e.role), ['user', 'supervision', 'conductor', 'results']);
});

test('a limit with no known end time says « heure de reprise inconnue » instead of an invented time', async () => {
  const { limitSignals } = await import('./limit-signal.mjs');
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-limit-no-end-'));
  const LOGS = path.join(T, 'logs');
  try {
    // no-failover: a limit stops the ordinary turn instead of switching model.
    fs.mkdirSync(LOGS, { recursive: true });
    fs.writeFileSync(path.join(LOGS, 'no-failover'), '');
    for (const name of ['chef', 'P', 'Q']) fs.mkdirSync(path.join(T, name), { recursive: true });
    fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
      conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: ['chef', 'P', 'Q'].map(name => ({ name, path: path.join(T, name) })),
    }));
    fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
      version: 2, history: [], enforcement: { projects: ['P'], pipelines: ['discussion'] },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'rechercher', 'repondre'].map(s => ['discussion.' + s, { provider: 'anthropic', model: 'claude-opus-5-5' }])) },
    }));
    for (const name of ['P', 'Q']) {
      const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: path.join(T, name), encoding: 'utf8' });
      fs.writeFileSync(path.join(T, name, 'README.md'), '# ' + name + '\n');
      g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    }
    const INFRA = path.join(T, 'infra.json');
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, ORCH_CLAUDE_PROBE_MS: '1', ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1' };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
    const mainLog = (p) => { try { return fs.readFileSync(path.join(LOGS, p + '.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const dispatch = (p, args, extra = {}) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), p, ...args, '--source', 'chef'], { env: { ...env, ...extra }, windowsHide: true });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      const t = setTimeout(() => c.kill(), 120_000);
      c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
    });
    const unknown = (project, out) => {
      const signals = limitSignals(mainLog(project), { project, state: {} }).signals;
      assert.deepEqual(signals.map(s => s.kind), ['pause'], project + ': one pause signal\n' + out.slice(-900));
      assert.ok(signals[0].text.includes('limite d’utilisation') && signals[0].text.includes('heure de reprise inconnue') && !/reprise prévue/.test(signals[0].text), signals[0].text);
      assert.equal(signals[0].until, null, project + ': no invented time');
    };
    // The CLI states the limit without any reset time.
    fs.writeFileSync(INFRA, JSON.stringify({ cause: 'limit', left: 20, text: "You've hit your session limit" }));

    // 1. A pipeline run: its step has an explicit model, the run is held.
    const first = await dispatch('P', ['Que fait ce projet ?', '--pipeline', 'discussion']);
    unknown('P', first.out);

    // 2. An ordinary turn met by the recorded limit, still without a known end.
    const second = await dispatch('Q', ['Complète le README'], { FAKE_CLAUDE_INFRA_ANY: '1' });
    unknown('Q', second.out);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
});

test('a turn paused on a limit sends nothing to the chef itself, main copy or lane: only the server signals', async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-limit-silent-turn-'));
  const LOGS = path.join(T, 'logs');
  // Stands for the server: every request a turn would send to it is kept.
  const received = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { received.push(`${req.method} ${req.url} ${b}`); res.end('{}'); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const projects = ['P', 'L'];
    fs.mkdirSync(LOGS, { recursive: true });
    fs.mkdirSync(path.join(T, 'chef'));
    fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
      conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
      projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: path.join(T, 'P') },
        { name: 'L', path: path.join(T, 'L'), maxParallel: 2, pipelineLanes: true }],
    }));
    fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
      version: 2, history: [], enforcement: { projects, pipelines: ['discussion', 'dev'] },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => ['dev.' + s, { provider: 'anthropic', model: 'claude-opus-5-5' }])) },
    }));
    for (const name of projects) {
      const P = path.join(T, name);
      for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d), { recursive: true });
      const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
      fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: name.toLowerCase(), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
      fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
      fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
      fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
      fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
      fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
      g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    }

    const INFRA = path.join(T, 'infra.json');
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
      ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, ORCH_CLAUDE_PROBE_MS: '1',
      ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1', FAKE_PIPE_ITEMS: '1' };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_(BAD|REVIEW|BIG|REFACTOR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
    const dispatch = (p, args) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), p, ...args, '--pipeline', 'dev', '--mode', 'complet', '--source', 'chef', '--callback', 'chef'], { env, windowsHide: true });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      const t = setTimeout(() => c.kill(), 300_000);
      c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
    });
    const spooled = () => { try { return fs.readdirSync(path.join(LOGS, 'notify-spool')); } catch { return []; } };
    const states = () => fs.readdirSync(path.join(LOGS, 'runs')).map(r => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', r, 'run.json'), 'utf8')));
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;

    for (const project of projects) {
      const before = received.length;
      // Served up to the Red step, so the limit strikes with work in the tree.
      fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 3, skip: 4, resetsAt }));
      fs.rmSync(path.join(LOGS, 'claude-limited.until'), { force: true });
      const known = new Set(fs.existsSync(path.join(LOGS, 'runs')) ? fs.readdirSync(path.join(LOGS, 'runs')) : []);
      const r = await dispatch(project, ['Ajoute la multiplication par deux']);
      const state = states().find(s => !known.has(s.run));
      assert.equal(state?.infra?.cause, 'limit', `${project}: precondition, paused on the limit\n${r.out.slice(-900)}`);
      assert.equal(!!state.lane, project === 'L', `${project}: precondition, main copy or lane`);
      assert.deepEqual(received.slice(before).filter(q => q.includes('/api/notify')), [], `${project}: the paused turn sends nothing to the chef\n${r.out.slice(-900)}`);
      assert.deepEqual(spooled(), [], `${project}: nothing left to deliver later`);
      const journal = fs.readFileSync(path.join(LOGS, `${project}.jsonl`), 'utf8');
      assert.ok(!/NEEDS_(USER|CHEF)_INPUT:/.test(journal), `${project}: no question`);
    }
  } finally {
    srv.close();
    try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  }
});
