#!/usr/bin/env node
// ============================================================================
// scripts/_test_budget_step_hold.mjs — a non-urgent heavy run already started
// stops before its next step when the 5-hour window passes the threshold.
// ============================================================================
//
// User decision (2026-11-24), « ok » to the chef's proposal, point 3: « Comprendre
// pourquoi l'étalement n'a pas évité la limite, et l'ajuster si besoin, par
// exemple en retardant automatiquement les études non urgentes quand la fenêtre
// se remplit. »
//
// Analysis (2026-11-28): the usage budget decided only at launch. Runs started
// under 85 % went on, step after step, up to the session limit (2026-11-24: one
// « livrer » step alone took the window from 83 % to 91 %). The adjustment: the
// engine re-checks the window before each step of a non-urgent heavy run and, past
// the threshold, holds the run like a usage limit (no question, relaunched after
// the reset), instead of letting the limit cut a step in the middle.
//
// Protects, end to end with the real dispatch.mjs and the fake claude (its turns
// report 91 % of the window, as the real CLI does in rate_limit_event):
//   1. a run launched by the chef (non-urgent) under the threshold does its first
//      step, then is held before the second: cause « budget », relaunch just after
//      the reset, no Claude-limit signal, no question;
//   2. « continuer » before the relaunch time resumes it past the check;
//   3. the user's direct request (urgent) is never held between its steps;
//   plus the pure parts (stepDecision ignores the cap, relaunch time of « budget »).
//
//   node scripts/_test_budget_step_hold.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as UB from './usage-budget.mjs';
import * as IR from './infra-retry.mjs';
import * as E from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-budgetstep-'));
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

console.log('\n── parties pures');
{
  const settings = UB.cleanSettings({ enabled: true, maxHeavy: 3, deferAt: 85, deferLowAt: 70 });
  const now = Date.parse('2026-11-24T13:20:00Z');
  const usage = (u) => ({ utilization: u, resetsAt: Date.parse('2026-11-24T15:00:00Z'), at: now });
  ok(UB.stepDecision({ settings, priority: 'normal', usage: usage(0.86), now }).action === 'defer', 'entre deux étapes : tâche normale à 86 % ⇒ retenue');
  ok(UB.stepDecision({ settings, priority: 'normal', usage: usage(0.60), now }).action === 'run', 'à 60 % ⇒ continue');
  ok(UB.stepDecision({ settings, priority: 'low', usage: usage(0.72), now }).action === 'defer', 'tâche de fond à 72 % (seuil 70 %) ⇒ retenue');
  ok(UB.stepDecision({ settings, priority: 'urgent', usage: usage(0.99), now }).action === 'run', 'tâche urgente : jamais retenue');
  ok(UB.budgetDecision({ settings, priority: 'normal', heavy: true, usage: usage(0.5), heavyRunning: 5, now }).action === 'defer'
    && UB.stepDecision({ settings, priority: 'normal', usage: usage(0.5), now }).action === 'run', 'le plafond de tours lourds ne coupe jamais une exécution déjà partie');
  ok(UB.stepDecision({ settings: { ...settings, enabled: false }, priority: 'normal', usage: usage(0.99), now }).action === 'run', 'levier coupé : rien ne change');
  const until = '2026-11-24T15:00:00.000Z';
  ok(IR.firstRetryAt({ cause: 'budget', until, now }) === Date.parse(until) + 60_000, 'relance « budget » : juste après la réinitialisation');
  ok(/fenêtre de 5 h/.test(IR.CAUSE_TEXT.budget) && /Aucune décision/.test(IR.budgetHoldText({ project: 'P', run: 'p-x' })), 'message clair, aucune décision demandée');
}

let srv = null;
try {
  const R = path.join(T, 'root'), LOGS = path.join(R, 'logs'), P = path.join(T, 'P'), Q = path.join(T, 'Q');
  fs.mkdirSync(LOGS, { recursive: true });
  fs.mkdirSync(path.join(R, 'chef'));
  fs.writeFileSync(path.join(R, '.token'), 'a'.repeat(64));
  fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(R, 'chef') }, { name: 'P', path: P, maxParallel: 1 }, { name: 'Q', path: Q, maxParallel: 1 }] }));
  fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, history: [], assignments: {},
    enforcement: { projects: ['P', 'Q'], pipelines: E.ENGINE_PIPELINES }, usageBudget: { enabled: true, maxHeavy: 3, deferAt: 85, deferLowAt: 70 } }, null, 2));
  // A small Node project the fake claude knows how to work on (test/, src/), as in _test_code_deliver.mjs.
  for (const dir of [P, Q]) {
    for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
    fs.writeFileSync(path.join(dir, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
    fs.writeFileSync(path.join(dir, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
    fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init');
  }

  srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(202, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ queued: true, position: 1, id: 'q-t-1' })); });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));

  // Every turn of the fake claude reports 91 % of the window, reset in 3 h.
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: R, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_USAGE: '0.91',
    ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_NO_PENDING_RELEASE: '1', ...FIXTURE_GIT_ENV };
  for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_CALLBACK', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET', 'DISPATCH_REPORT_ONLY', 'ORCH_TEST_LABEL', 'ORCH_REQUEST_ID', 'FAKE_CLAUDE_CLASSIFY_MAP']) delete env[k];
  const run = (args, extraEnv = {}, project = 'P') => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), project, ...args], { env: { ...env, ...extraEnv }, windowsHide: true });
    let stderr = ''; c.stderr.on('data', d => { stderr += d; }); c.stdout.resume();
    const t = setTimeout(() => c.kill(), 240_000);
    c.on('close', (status) => { clearTimeout(t); resolve({ status, stderr }); });
  });
  const runs = () => { try { return fs.readdirSync(path.join(LOGS, 'runs')).filter(n => n.startsWith('p-')).sort(); } catch { return []; } };
  const stateOf = (id) => readJson(path.join(LOGS, 'runs', id, 'run.json'));
  const task = ['Ajoute une fonction double', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'];

  console.log('\n── 1. lancée par le chef sous le seuil : première étape faite, retenue avant la suivante');
  // No reading yet: the launch gate lets it start (as on 2026-11-24 before 85 %).
  fs.rmSync(path.join(LOGS, UB.USAGE_FILE), { force: true });
  const a = await run([...task, '--callback', 'chef'], { ORCH_TURN_PROJECT: 'chef' });
  const id = runs()[0];
  const st = id ? stateOf(id) : null;
  ok(st?.budgetPriority === 'normal', 'l’exécution garde sa priorité « normale »', `${a.status}\n${a.stderr.slice(-1500)}\n${JSON.stringify(st)?.slice(0, 600)}`);
  ok(st?.status === 'paused' && st.pausedLimit === 'infra' && st.infra?.cause === 'budget' && !!st.limitHold,
    'après la 1ʳᵉ étape (91 % relevés) : retenue « budget » avant l’étape suivante, sans question', JSON.stringify({ status: st?.status, pausedLimit: st?.pausedLimit, infra: st?.infra, question: st?.question }));
  ok((st?.steps || []).length === 1, `une seule étape faite (${(st?.steps || []).map(s => s.id).join(', ')})`);
  const entry = IR.readRetries(LOGS).find(e => e.run === id);
  const reset = Date.parse(UB.readUsage(LOGS)?.resetsAt ? new Date(UB.readUsage(LOGS).resetsAt).toISOString() : '');
  ok(entry?.cause === 'budget' && Math.abs(Date.parse(entry.retryAt) - (reset + 60_000)) < 5_000, 'relance automatique inscrite juste après la réinitialisation', JSON.stringify(entry));
  ok(!IR.dueRetries(LOGS).due.some(e => e.run === id), 'rien n’est relancé avant la réinitialisation');
  const lim = readJson(path.join(LOGS, 'claude-limit.json'));
  ok(!lim || !lim.lastProbe, 'aucun signal de limite Claude (ce n’est pas une limite atteinte)', JSON.stringify(lim));

  console.log('\n── 2. « continuer » avant l’heure de relance : reprise sans nouveau contrôle');
  if (id) {
    const b = await run(['continuer', '--pipeline-resume', id, '--callback', 'chef']);
    const st2 = stateOf(id);
    ok((st2?.steps || []).length > 1,
      `l’exécution repart et passe l’étape retenue (${(st2?.steps || []).map(s => s.id).join(', ')} ; ${st2?.status})`, `${b.status}\n${b.stderr.slice(-1200)}`);
    ok(!!st2?.budgetResumedEarly && !st2?.budgetPriority, 'reprise anticipée tracée, contrôle levé pour cette exécution');
  }

  console.log('\n── 3. demande directe de l’utilisateur : jamais retenue entre ses étapes');
  const before = new Set(runs());
  const c = await run(task, {}, 'Q');
  const id3 = runs().find(n => !before.has(n));
  const st3 = id3 ? stateOf(id3) : null;
  ok(st3 && !st3.budgetPriority && st3.infra?.cause !== 'budget' && (st3.steps || []).length > 1,
    `exécution urgente à 91 % : aucune retenue « budget » (${(st3?.steps || []).map(s => s.id).join(', ')} ; ${st3?.status})`, `${c.status}\n${c.stderr.slice(-1200)}`);
} catch (e) {
  ok(false, 'exception', e?.stack || e);
} finally {
  try { srv?.close(); } catch {}
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}

console.log(`\n${pass} ✓ · ${fail} ✗`);
process.exit(fail ? 1 : 0);
