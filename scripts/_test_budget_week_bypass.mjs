#!/usr/bin/env node
// ============================================================================
// scripts/_test_budget_week_bypass.mjs — the usage budget after the user's
// decision of 2026-11-28 (« oui » to the three proposals of the analysis
// p-20261128T042730-4e234b).
// ============================================================================
//
// Protects:
//   1. a task the chef launches OUTSIDE any pipeline (`--hors-pipeline`) is
//      postponable like the others (hold `budget`, the queue entry keeps its
//      `--hors-pipeline` and who asked); the user's own direct request outside a
//      pipeline is never postponed; pause answers and [CHEF_ANSWER] stay urgent;
//   2. the configured thresholds are the ones applied (production: deferAt 75,
//      deferLowAt 60, set by the chef) — at launch and between two steps;
//   3. the seven-day window: background tasks postponed from 80 % of the week,
//      normal heavy ones from 90 % (defaults, adjustable), urgent never; the
//      reading is recorded from the CLI's own `rate_limit_event`; a postponement
//      re-checks at most every 5 hours.
//
//   node scripts/_test_budget_week_bypass.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as UB from './usage-budget.mjs';
import * as RQ from './queue-requeue.mjs';
import * as E from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-budgetweek-'));
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });
const NOW = Date.parse('2026-11-28T12:00:00Z');
const H = 3600_000;
const use = (five, week = null) => ({ utilization: five, resetsAt: NOW + 2 * H, at: NOW, week: week == null ? null : { utilization: week, resetsAt: NOW + 50 * H, at: NOW } });

let srv = null;
try {
  // ── 2. Configured thresholds (pure) ───────────────────────────────────────
  console.log('\n── 2. les seuils réglés (75 % / 60 %) sont ceux appliqués');
  const PROD = UB.cleanSettings({ enabled: true, maxHeavy: 3, deferAt: 75, deferLowAt: 60 });
  const dec = (priority, five, heavy = true) => UB.budgetDecision({ settings: PROD, priority, heavy, usage: use(five), heavyRunning: 0, now: NOW }).action;
  ok(dec('normal', 0.74) === 'run' && dec('normal', 0.75) === 'defer', 'tâche normale lourde : lancée à 74 %, reportée dès 75 %');
  ok(dec('low', 0.59, false) === 'run' && dec('low', 0.60, false) === 'defer', 'tâche de fond : lancée à 59 %, reportée dès 60 %');
  ok(dec('urgent', 0.99) === 'run', 'demande urgente : jamais reportée');
  const step = (five) => UB.stepDecision({ settings: PROD, priority: 'normal', usage: use(five), now: NOW }).action;
  ok(step(0.74) === 'run' && step(0.75) === 'defer', 'entre deux étapes : même seuil de 75 %');
  ok(/75 %/.test(UB.describeSettings(PROD)) && /60 %/.test(UB.describeSettings(PROD)), 'les seuils réglés sont affichés');

  // ── 3. Seven-day window (pure) ────────────────────────────────────────────
  console.log('\n── 3. fenêtre de la semaine : fond dès 80 %, normales dès 90 %');
  const reset = Math.floor(NOW / 1000) + 50 * 3600;
  const w = UB.sevenDayOf({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5 }, seven_day: { utilization: 0.64, resetsAt: reset } } });
  ok(w?.utilization === 0.64 && w.resetsAt === reset * 1000, 'relevé de la semaine lu dans rate_limit_info.unifiedWindows.seven_day');
  ok(UB.sevenDayOf({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.83 })?.utilization === 0.83
    && UB.sevenDayOf({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: reset })?.utilization === 1
    && UB.sevenDayOf({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4 }) === null, 'avertissement et refus de la semaine reconnus ; la fenêtre de 5 h seule n’en est pas un');
  ok(UB.DEFAULTS.weekDeferAt === 90 && UB.DEFAULTS.weekDeferLowAt === 80, 'seuils de la semaine par défaut : 90 % (normales) et 80 % (fond)');
  const ON = UB.cleanSettings({ enabled: true, deferAt: 75, deferLowAt: 60 });
  const wk = (priority, week, heavy = true) => UB.budgetDecision({ settings: ON, priority, heavy, usage: use(0.1, week), heavyRunning: 0, now: NOW });
  ok(wk('low', 0.79, false).action === 'run' && wk('low', 0.80, false).action === 'defer', 'tâche de fond : lancée à 79 % de la semaine, reportée dès 80 %');
  ok(wk('normal', 0.89).action === 'run' && wk('normal', 0.90).action === 'defer' && wk('normal', 0.90).kind === 'week', 'tâche normale lourde : lancée à 89 %, reportée dès 90 % (motif « week »)');
  ok(wk('normal', 0.95, false).action === 'run', 'tâche normale légère : jamais reportée pour la semaine');
  ok(wk('urgent', 0.99).action === 'run', 'demande urgente : jamais reportée pour la semaine');
  const d90 = wk('normal', 0.93);
  ok(d90.until <= NOW + UB.MAX_DEFER_MS && d90.until > NOW && /semaine/.test(d90.why), 'report de la semaine : nouveau contrôle dans 5 h au plus, raison écrite');
  ok(UB.stepDecision({ settings: ON, priority: 'low', usage: use(0.1, 0.81), now: NOW }).action === 'defer', 'entre deux étapes : la semaine compte aussi');
  ok(RQ.cleanHeldBy(UB.budgetHold(d90), new Date(NOW))?.reason === 'week', 'la file garde le motif « week » de la retenue');
  const custom = UB.cleanSettings({ enabled: true, weekDeferAt: 95, weekDeferLowAt: 85 });
  ok(custom.weekDeferAt === 95 && custom.weekDeferLowAt === 85 && UB.cleanSettings({ weekDeferAt: 70, weekDeferLowAt: 90 }).weekDeferLowAt === 70, 'seuils de la semaine réglables (fond ≤ normales)');

  // Recording: both windows; one reading keeps the other.
  const L = path.join(T, 'logs-rec'); fs.mkdirSync(L);
  const now = Date.now();
  UB.recordUsage(L, { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: Math.floor(now / 1000) + 3600 }, seven_day: { utilization: 0.82, resetsAt: Math.floor(now / 1000) + 90 * 3600 } } }, now);
  const r1 = UB.readUsage(L, now + 1000);
  ok(r1?.utilization === 0.4 && r1.week?.utilization === 0.82, 'les deux fenêtres sont enregistrées puis relues', JSON.stringify(r1));
  UB.recordUsage(L, { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.85 }, now + 120_000);
  const r2 = UB.readUsage(L, now + 121_000);
  ok(r2?.utilization === 0.4 && r2.week?.utilization === 0.85, 'un relevé de la semaine seule garde celui de 5 h', JSON.stringify(r2));
  const r3 = UB.readUsage(L, now + 2 * 3600_000);
  ok(r3?.utilization === null && r3.week?.utilization === 0.85, 'fenêtre de 5 h réinitialisée : la semaine compte toujours', JSON.stringify(r3));
  // The switch's options (--week-defer-at, --week-defer-low-at) end in writeSettings.
  fs.mkdirSync(path.join(T, 'pe'));
  fs.writeFileSync(path.join(T, 'pe', 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, usageBudget: { enabled: true, maxHeavy: 3, deferAt: 75, deferLowAt: 60 } }));
  const st = UB.writeSettings(path.join(T, 'pe'), { enabled: true, weekDeferAt: '92', by: 'test' });
  ok(st.weekDeferAt === 92 && st.weekDeferLowAt === 80 && st.deferAt === 75 && st.deferLowAt === 60, 'usage-budget --week-defer-at : réglé, les autres seuils gardés', JSON.stringify(st));
  let threw = false; try { UB.writeSettings(path.join(T, 'pe'), { enabled: true, weekDeferLowAt: 95, by: 'test' }); } catch { threw = true; }
  ok(threw, 'semaine : seuil de fond au-dessus de celui des normales refusé');

  // ── 1 & 2 & 3 end to end with the real dispatch.mjs ───────────────────────
  console.log('\n── 1. tâches du chef hors pipeline reportables ; bout en bout');
  const R = path.join(T, 'root'), LOGS = path.join(R, 'logs'), P = path.join(T, 'P');
  fs.mkdirSync(LOGS, { recursive: true });
  fs.mkdirSync(path.join(R, 'chef'));
  fs.mkdirSync(path.join(P, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(R, '.token'), 'a'.repeat(64));
  fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(R, 'chef') }, { name: 'P', path: P, maxParallel: 1 }] }));
  fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, history: [], assignments: {},
    enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES }, usageBudget: { enabled: true, maxHeavy: 3, deferAt: 75, deferLowAt: 60 } }, null, 2));
  git(P, 'init', '-q'); git(P, 'config', 'user.email', 't@t'); git(P, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND }));
  fs.writeFileSync(path.join(P, 'app.mjs'), 'export const v = 1;\n');
  git(P, 'add', '-A'); git(P, 'commit', '-q', '-m', 'init');
  const setUsage = (five, week = null) => {
    try { fs.rmSync(path.join(LOGS, UB.USAGE_FILE), { force: true }); } catch {}
    const s = Math.floor(Date.now() / 1000);
    UB.recordUsage(LOGS, { status: 'allowed', unifiedWindows: { five_hour: { utilization: five, resetsAt: s + 5400 }, ...(week != null ? { seven_day: { utilization: week, resetsAt: s + 80 * 3600 } } : {}) } });
  };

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
  const heldSince = (from) => posted.slice(from).find(p => p.heldBy?.kind === 'budget');

  // 1a. The chef launches a task outside any pipeline at 80 % (threshold 75).
  setUsage(0.80);
  let n = logOf().length, k = posted.length;
  let r = await run(['Vérifie la config', '--hors-pipeline', 'vérification ponctuelle', '--callback', 'chef'], { ORCH_TURN_PROJECT: 'chef' });
  let h = heldSince(k);
  ok(h && h.heldBy.reason === 'limit' && !started(n), 'tâche hors pipeline lancée par le chef à 80 % (seuil 75 %) : reportée, rien de lancé', `${r.status}\n${r.stderr}\n${JSON.stringify(posted.slice(k))}`);
  ok(h && h.horsPipeline === 'vérification ponctuelle' && h.source === 'chef', '… l’entrée de file garde --hors-pipeline et l’origine « chef »', JSON.stringify(h));

  // 1b. Drained by the queue (no chef turn left): still postponed.
  n = logOf().length; k = posted.length;
  r = await run(['Vérifie la config', '--hors-pipeline', 'vérification ponctuelle', '--callback', 'chef', '--source', 'chef', '--no-queue-if-busy']);
  ok(heldSince(k) && !started(n), 'relancée par la file, fenêtre toujours pleine : reportée à nouveau', `${r.status}\n${r.stderr}`);

  // 1c. The user's own request outside a pipeline: never postponed.
  n = logOf().length; k = posted.length;
  r = await run(['Vérifie la config', '--hors-pipeline', 'demande directe']);
  ok(!heldSince(k) && started(n), 'demande directe de l’utilisateur hors pipeline à 80 % : lancée, jamais reportée', `${r.status}\n${r.stderr}\n${JSON.stringify(posted.slice(k))}`);

  // 1d. Under the configured threshold: the chef's task runs.
  setUsage(0.70);
  n = logOf().length; k = posted.length;
  r = await run(['Vérifie la config', '--hors-pipeline', 'vérification ponctuelle', '--callback', 'chef'], { ORCH_TURN_PROJECT: 'chef' });
  ok(!heldSince(k) && started(n), 'sous le seuil réglé (70 % < 75 %) : la tâche du chef est lancée', `${r.status}\n${r.stderr}\n${JSON.stringify(posted.slice(k))}`);

  // 2+3. A pipeline task of the chef: five-hour low, week at 91 % → postponed for the week.
  setUsage(0.20, 0.91);
  n = logOf().length; k = posted.length;
  r = await run(['Ajoute une fonction double', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--callback', 'chef'], { ORCH_TURN_PROJECT: 'chef' });
  h = heldSince(k);
  ok(h && h.heldBy.reason === 'week' && !started(n), 'tâche du chef, 5 h à 20 % mais semaine à 91 % : reportée (motif « week »), rien de lancé', `${r.status}\n${r.stderr}\n${JSON.stringify(posted.slice(k))}`);
  ok(h && Date.parse(h.heldBy.until) <= Date.now() + UB.MAX_DEFER_MS + 60_000, '… nouveau contrôle dans 5 h au plus', JSON.stringify(h?.heldBy));
} catch (e) {
  ok(false, 'exception', e?.stack || e);
} finally {
  try { srv?.close(); } catch {}
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}

console.log(`\n${pass} ✓ · ${fail} ✗`);
process.exit(fail ? 1 : 0);
