#!/usr/bin/env node
// ============================================================================
// scripts/_test_budget_chef_launch.mjs — a task the chef launches from its own
// turn is not the user's direct request for the usage budget.
// ============================================================================
//
// User decision (2026-11-24), « ok » to the chef's proposal, point 3: « Comprendre
// pourquoi l'étalement n'a pas évité la limite, et l'ajuster si besoin, par
// exemple en retardant automatiquement les études non urgentes quand la fenêtre
// se remplit. »
//
// Production, 2026-11-24 (usage-budget on): the chef launched every task from
// its turns with `--callback chef` and no `--source`, so each one was classed
// « urgent » (the user's own request) and never postponed, up to the session
// limit — e.g. a juridique study queued at 13:28Z and started at 13:29Z with the
// five-hour window around 90 %.
//
// Protects, end to end with the real dispatch.mjs and the fake claude:
//   1. near the limit, a heavy task launched from a chef turn (`--callback chef`,
//      no `--source`) is postponed (hold `budget`), nothing is started;
//   2. relaunched by the server's queue drain from the held entry, it is still
//      postponed: the entry keeps who asked for it.
//
//   node scripts/_test_budget_chef_launch.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as UB from './usage-budget.mjs';
import * as E from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-budgetchef-'));
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });

let srv = null;
try {
  console.log('\n── une tâche lancée par le chef près de la limite de 5 h est reportée');
  const R = path.join(T, 'root'), LOGS = path.join(R, 'logs'), P = path.join(T, 'P');
  fs.mkdirSync(LOGS, { recursive: true });
  fs.mkdirSync(path.join(R, 'chef'));
  fs.mkdirSync(path.join(P, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(R, '.token'), 'a'.repeat(64));
  fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(R, 'chef') }, { name: 'P', path: P, maxParallel: 1 }] }));
  fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, history: [], assignments: {},
    enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES }, usageBudget: { enabled: true, maxHeavy: 3, deferAt: 85, deferLowAt: 70 } }, null, 2));
  git(P, 'init', '-q'); git(P, 'config', 'user.email', 't@t'); git(P, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND }));
  fs.writeFileSync(path.join(P, 'app.mjs'), 'export const v = 1;\n');
  git(P, 'add', '-A'); git(P, 'commit', '-q', '-m', 'init');

  // The five-hour window as it was when the study started: 91 %, reset in 90 min.
  UB.recordUsage(LOGS, { status: 'allowed_warning', unifiedWindows: { five_hour: { utilization: 0.91, resetsAt: Math.floor(Date.now() / 1000) + 5400 } } });

  const posted = [];
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d; });
    req.on('end', () => {
      const held = req.url.startsWith('/api/queue-held');
      if (held || req.url.startsWith('/api/dispatch')) { try { posted.push({ ...JSON.parse(b), url: req.url }); } catch { /* ignore */ } }
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ queued: true, position: 1, id: `q-t-${posted.length}`, ...(held ? { held: true } : {}) }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));

  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: R, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1',
    ORCH_PORT: String(srv.address().port), ORCH_NO_PENDING_RELEASE: '1', ...FIXTURE_GIT_ENV };
  for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_CALLBACK', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET', 'DISPATCH_REPORT_ONLY', 'ORCH_TEST_LABEL', 'ORCH_REQUEST_ID', 'FAKE_CLAUDE_CLASSIFY_MAP']) delete env[k];
  const logOf = () => { try { return fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  const started = (from) => logOf().slice(from).some(e => e.type === 'user_prompt' || e.type === 'result');
  const run = (args, extraEnv = {}) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...env, ...extraEnv }, windowsHide: true });
    let stderr = ''; c.stderr.on('data', d => { stderr += d; }); c.stdout.resume();
    const t = setTimeout(() => c.kill(), 180_000);
    c.on('close', (status) => { clearTimeout(t); resolve({ status, stderr }); });
  });
  const task = ['Ajoute une fonction double', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'];

  // 1. The command of production: from a chef turn, `--callback chef`, no `--source`.
  const n1 = logOf().length;
  const a = await run([...task, '--callback', 'chef'], { ORCH_TURN_PROJECT: 'chef' });
  const held = posted.find(p => p.heldBy?.kind === 'budget');
  ok(held && held.heldBy.reason === 'limit', 'lancée depuis un tour du chef (--callback chef, sans --source) à 91 % : retenue « budget »', `${a.status}\n${a.stderr}\n${JSON.stringify(posted)}`);
  ok(!started(n1), '… et rien n’est lancé', JSON.stringify(logOf().slice(n1).map(e => `${e.type}/${e.subtype || ''}`)));

  // 2. The server's queue drain relaunches the entry: no turn environment left,
  //    only what the entry carries.
  const n2 = logOf().length, before = posted.length;
  const b = await run([...task, '--callback', held?.callback || 'chef', ...(held?.source ? ['--source', held.source] : []), '--no-queue-if-busy']);
  const again = posted.slice(before).find(p => p.heldBy?.kind === 'budget');
  ok(again && !started(n2), 'relancée par la file alors que la fenêtre est toujours pleine : reportée à nouveau, rien de lancé', `${b.status}\n${b.stderr}\n${JSON.stringify(posted.slice(before))}`);
} catch (e) {
  ok(false, 'exception', e?.stack || e);
} finally {
  try { srv?.close(); } catch {}
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}

console.log(`\n${pass} ✓ · ${fail} ✗`);
process.exit(fail ? 1 : 0);
