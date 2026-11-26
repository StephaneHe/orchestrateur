#!/usr/bin/env node
// ============================================================================
// scripts/_test_restart_no_loss.mjs — a restart of the server loses nothing:
// no turn killed, no queued task lost, no dead run left « running » or
// relaunched on top of other work
// ============================================================================
// User question (2026-11-25, verbatim): « et le mise à jour qui concerne le
// lancement de serveur indépendant des process qui tournent n'est pas en prod ? »
// Seen in production after the restarts of 24 and 25 November: lane turns closed
// « without integration », the queue of a musician emptied (7 tasks), runs left
// « running » without a process and relaunched hours later.
//
//   (a) what a restart stops never includes a turn, wherever it hangs under the
//       server (a lane turn is the same dispatch.mjs as a main-copy turn);
//   (b) a queued task the server cannot take back (restarting, or answering an
//       error) is kept on disk and is in the queue once the server is up;
//   (c) a run « running » whose process is gone is paused when the server
//       starts, and is never resumed by the pause timeout.
//
//   node scripts/_test_restart_no_loss.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { stopServers, listProcesses } from './server-instance.mjs';
import { reclaimOrphanedRun } from './pipeline-engine.mjs';
import { sweepPauseTimeouts } from './pause-timeout.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d ? `\n      ${String(d).slice(0, 1500)}` : ''}`); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(400); } return false; };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const events = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const deadPid = () => spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
const runState = (run, project, pid) => ({ run, project, pipeline: 'dev', mode: 'leger', kind: 'simple', status: 'running', pid,
  plan: ['rouge', 'vert', 'revue', 'livrer'], index: 1, steps: [], request: 'work interrupted by a restart', tuning: { pauseTimeout: true } });
const writeRun = (logs, state) => {
  const dir = path.join(logs, 'runs', state.run);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(state));
};

console.log('── (a) A restart stops no turn, lanes included');
{
  // server 10 ─┬─ lane turn 11 (direct child)
  //            └─ helper 12 ── lane turn 15 (launched by the helper) ── claude 16
  const procs = [
    { pid: 10, ppid: 1, cmd: 'node I:\\o\\server.js' },
    { pid: 11, ppid: 10, cmd: 'node I:\\o\\scripts\\dispatch.mjs alpha "task" --lane 1' },
    { pid: 12, ppid: 10, cmd: 'node I:\\o\\scripts\\swarm.mjs sweep' },
    { pid: 15, ppid: 12, cmd: 'node I:\\o\\scripts\\dispatch.mjs beta "task" --lane 1' },
    { pid: 16, ppid: 15, cmd: 'claude.exe -p' },
  ];
  const dead = new Set();
  const killOne = (pid, tree) => {
    dead.add(pid);
    if (tree) for (const p of procs) if (p.ppid === pid) killOne(p.pid, true);
  };
  await stopServers([10], { procs, killOne, alive: (pid) => !dead.has(pid), timeoutMs: 100 });
  ok(dead.has(10) && dead.has(12), 'le serveur et son aide sont arrêtés', [...dead].join());
  ok(!dead.has(11), 'le tour de couloir lancé par le serveur est épargné', [...dead].join());
  ok(!dead.has(15) && !dead.has(16), 'le tour de couloir lancé par une aide du serveur est épargné aussi, avec son claude', `processus tués : ${[...dead].join(', ')}`);
}

console.log('\n── (c) An orphaned run is never resumed on top of other work');
{
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-orphan-timeout-'));
  const logs = path.join(T, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  try {
    const RUN = 'p-20261125T141433-d6c1aa';
    writeRun(logs, runState(RUN, 'P', deadPid()));
    const state = reclaimOrphanedRun(logs, RUN);
    ok(state?.status === 'paused', 'l’exécution au processus mort devient une pause');
    // Hours later, after another piece of work of the same musician.
    fs.appendFileSync(path.join(logs, 'P.jsonl'), [
      { type: 'user_prompt', text: 'another task', timestamp: new Date().toISOString() },
      { type: 'result', subtype: 'success', num_turns: 3, duration_api_ms: 900, result: 'done' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const launched = [];
    await sweepPauseTimeouts({ root: T, logsDir: logs, entries: [{ run: RUN, state }], now: Date.now() + 3 * 60 * 60_000,
      launch: (a) => { launched.push(a); return { ok: true, pid: null }; }, notify: async () => {}, point: () => ({ ok: false, why: 'test' }) });
    ok(launched.length === 0, 'aucune reprise automatique au délai sans réponse', JSON.stringify(launched.map(l => ({ run: l.run, key: l.key, by: l.by }))));
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
}

console.log('\n── (b) + (c) END TO END on a private instance of the real server');
process.env.ORCH_QUEUE_SWEEP_MS = '3600000';
const { startSandbox } = await import('./_regression_sandbox.mjs');
const sb = await startSandbox({ worktree: true }, 'restart-no-loss');
// Everything this test starts (servers, dispatches, cmd, powershell) names the sandbox root:
// killed at the end, even on failure, and by a short global deadline if anything hangs.
const killSandboxProcesses = () => {
  const root = sb.root.toLowerCase();
  for (const p of listProcesses() || []) {
    if (p.pid !== process.pid && p.cmd.toLowerCase().includes(root)) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
};
const deadline = setTimeout(async () => {
  console.log('  ✗ délai global de la recette dépassé (6 min) : tout ce qu’elle a lancé est arrêté');
  killSandboxProcesses();
  try { await sb.stop(); } catch { /* already gone */ }
  process.exit(1);
}, 6 * 60_000);
await sb.stop();                                   // the server is « restarting »
const logs = path.join(sb.root, 'logs');
const env = { ...sb.env, ORCH_QUEUE_SWEEP_MS: '3600000', ORCH_RESTART_UP_WAIT_MS: '90000', ORCH_NO_PENDING_RELEASE: '1' };
for (const k of ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_REQUEST_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET']) delete env[k];
const restartScript = path.join(sb.root, 'scripts', 'restart-orchestrateur.mjs');
const restart = (...a) => spawnSync(process.execPath, [restartScript, ...a], { cwd: sb.root, env, encoding: 'utf8', timeout: 200_000, windowsHide: true });
const api = (p) => fetch(sb.url + p, { headers: { 'X-Orchestrator-Token': sb.token } });
const HELD = 'p-20261124T133856-86833f';           // paused run that holds the queue head of alpha
const ORPHAN = 'p-20261125T141433-d6c1ab';         // « running » run of beta, process gone
// The queue head, launched as the server's drain does (--no-queue-if-busy).
const drain = (text, extraEnv = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(sb.root, 'scripts', 'dispatch.mjs'), 'alpha', text, '--no-queue-if-busy', '--source', 'chef',
    '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], { cwd: sb.root, env: { ...env, ...extraEnv }, windowsHide: true });
  let out = '';
  c.stdout.on('data', d => { out += d; });
  c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }), 120_000);
  c.on('close', (status) => { clearTimeout(t); resolve({ status, out }); });
});
try {
  const names = (readJson(path.join(sb.root, 'config.json'))?.projects || []).map(p => p.name);
  ok(names.includes('alpha') && names.includes('beta'), 'fixtures alpha et beta présentes', names.join());
  // alpha is its own clean git checkout: nothing is read from the repository around the sandbox.
  const alpha = (readJson(path.join(sb.root, 'config.json'))?.projects || []).find(p => p.name === 'alpha').path;
  const g = (...a) => spawnSync('git', ['-C', alpha, ...a], { encoding: 'utf8', windowsHide: true, env: { ...env, ...FIXTURE_GIT_ENV } });
  fs.mkdirSync(path.join(alpha, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(alpha, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND }));
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  writeRun(logs, { ...runState(HELD, 'alpha', null), status: 'paused', pausedLimit: 'items_blocked' });
  writeRun(logs, runState(ORPHAN, 'beta', deadPid()));

  // (b) server down, then server answering an error (production, 2026-11-24: HTTP 500).
  const r1 = await drain('QUEUED-TASK-SERVER-DOWN');
  const failing = http.createServer((q, s) => { q.resume(); q.on('end', () => s.writeHead(500).end('{}')); });
  await new Promise(r => failing.listen(0, '127.0.0.1', r));
  const r2 = await drain('QUEUED-TASK-SERVER-ERROR', { ORCH_PORT: String(failing.address().port) });
  failing.close();

  const started = restart('--no-kill');
  ok(started.status === 0, 'serveur redémarré', `${started.stdout}${started.stderr}`);
  let entries = [];
  const queued = async (text) => {
    entries = (await (await api('/api/queue/alpha')).json()).entries || [];
    return entries.filter(e => String(e.text || '').includes(text)).length === 1;
  };
  ok(await until(() => queued('QUEUED-TASK-SERVER-DOWN'), 20_000), 'tâche retenue pendant que le serveur était arrêté : dans la file après le redémarrage', `dispatch sorti en ${r1.status} : ${r1.out.slice(-600)}`);
  ok(await until(() => queued('QUEUED-TASK-SERVER-ERROR'), 20_000), 'tâche retenue alors que le serveur répondait une erreur : dans la file', `dispatch sorti en ${r2.status} : ${r2.out.slice(-600)}`);

  // (c) nobody dispatches anything: the restarted server alone pauses the dead run.
  const runFile = path.join(logs, 'runs', ORPHAN, 'run.json');
  ok(await until(() => readJson(runFile)?.status === 'paused', 30_000), 'exécution « running » sans processus : mise en pause au redémarrage', `statut : ${readJson(runFile)?.status}`);
  ok(!events(path.join(logs, 'beta.jsonl')).some(e => e.type === 'user_prompt' && e.pipeline?.run === ORPHAN), '… et rien n’est relancé');
} finally {
  restart('--kill-only');
  await sb.stop();
  killSandboxProcesses();
  clearTimeout(deadline);
  await sleep(500);
  try { fs.rmSync(sb.root, { recursive: true, force: true }); } catch { /* a child may still hold a file */ }
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
