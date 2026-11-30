#!/usr/bin/env node
// ============================================================================
// scripts/_test_less_interruptions.mjs — lot 5 « Moins d'interruptions »
// (0.203.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim in docs/USER_REQUIREMENTS.md: « je
// retiens tout sauf le changement de modèle. a moins preuve du contraire je ne
// crois pas que d'autres modèles fassent du aussi bon travail ».
//
// Protects:
//   1. usage-budget.mjs (pure): the five-hour usage read from the CLI's own
//      rate_limit_event, priorities from who launched the task, the cap on
//      simultaneous heavy turns, the postponement near the limit; switch off =
//      always « run »; an urgent task is never postponed;
//   2. queue-requeue.mjs: a `budget` hold waits until its end, bounded, never
//      released by a result;
//   3. end to end, real dispatch.mjs with the fake claude: a turn records the
//      usage it reports; near the limit a heavy task of the chef goes back to
//      its queue (hold `budget`, nothing launched); the cap holds it too; a light
//      task and the user's own request run;
//   4. fleet-maintenance.mjs: loose objects counted by git, gc only past the
//      threshold, postponed while a turn of the musician lives; test folders of
//      a dead launcher cleaned (only the processes naming them are killed);
//      daily, once; report text; test-process.mjs writes the owner of its
//      private folder;
//   5. restart-survival-check.mjs (read only): turns that crossed a restart,
//      finished and read / silent / result never read;
//   6. switches (pipeline-enforce.mjs usage-budget / fleet-maintenance, off --all)
//      and the server's hourly sweep (static).
//
//   node scripts/_test_less_interruptions.mjs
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
import * as FM from './fleet-maintenance.mjs';
import * as RS from './restart-survival-check.mjs';
import * as E from './pipeline-engine.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lessint-'));
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
const git = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });
const NOW = Date.parse('2026-11-24T10:00:00Z');
const ON = UB.cleanSettings({ enabled: true });

let srv = null;
try {
  // -------------------------------------------------------------------------
  section('1. usage-budget.mjs : utilisation, priorités, décision (pur)');
  {
    const reset = Math.floor(NOW / 1000) + 3600;
    const f1 = UB.fiveHourOf({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.49, resetsAt: reset }, seven_day: { utilization: 0.17 } } });
    ok(f1?.utilization === 0.49 && f1.resetsAt === reset * 1000, 'fenêtre de 5 h lue dans unifiedWindows (forme réelle du CLI)', JSON.stringify(f1));
    ok(UB.fiveHourOf({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.95, surpassedThreshold: 0.9 })?.utilization === 0.95, 'avertissement « allowed_warning » : son utilization');
    ok(UB.fiveHourOf({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset })?.utilization === 1, 'refus de la fenêtre de 5 h = 100 %');
    ok(UB.fiveHourOf({ status: 'allowed', rateLimitType: 'five_hour' }) === null && UB.fiveHourOf({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: reset }) === null, 'sans chiffre de 5 h (ou autre fenêtre) : aucun relevé');
    const L = path.join(T, 'logs1'); fs.mkdirSync(L);
    UB.recordUsage(L, { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.8, resetsAt: reset } } }, NOW);
    ok(UB.readUsage(L, NOW + 60_000)?.utilization === 0.8, 'relevé enregistré puis relu');
    ok(UB.readUsage(L, reset * 1000 + 1) === null, 'fenêtre réinitialisée : le relevé ne compte plus');
    ok(UB.taskPriority({ source: null }) === 'urgent' && UB.taskPriority({ source: 'chef', pauseReply: true }) === 'urgent' && UB.taskPriority({ source: 'chef', chefAnswer: true }) === 'urgent',
      'urgent : demande directe de l’utilisateur, réponse à une pause ou à une question');
    ok(UB.taskPriority({ source: 'chef' }) === 'normal' && UB.taskPriority({ source: 'idle-regression' }) === 'low' && UB.taskPriority({ source: 'express-followup' }) === 'low', 'normal : tâche du chef ; basse : tâche lancée par le programme en arrière-plan');
    ok(UB.isHeavy('dev') && UB.isHeavy('incident') && !UB.isHeavy('discussion') && !UB.isHeavy('exploitation') && !UB.isHeavy(null), 'lourd : tout pipeline sauf les voies légères');
    const usage = (u) => ({ utilization: u, resetsAt: NOW + 2 * 3600_000 });
    ok(UB.budgetDecision({ settings: UB.cleanSettings({}), priority: 'normal', heavy: true, usage: usage(0.99), heavyRunning: 9, now: NOW }).action === 'run', 'interrupteur coupé : toujours lancée (comportement d’avant)');
    ok(UB.budgetDecision({ settings: ON, priority: 'urgent', heavy: true, usage: usage(0.99), heavyRunning: 9, now: NOW }).action === 'run', 'urgente : jamais reportée, même à 99 % et plafond atteint');
    const d = UB.budgetDecision({ settings: ON, priority: 'normal', heavy: true, usage: usage(0.86), now: NOW });
    ok(d.action === 'defer' && d.kind === 'limit' && d.until === NOW + 2 * 3600_000 && /86 %/.test(d.why) && /arrêtée en plein travail/.test(d.why), 'tâche lourde normale à 86 % : reportée jusqu’à la réinitialisation, raison dite', JSON.stringify(d));
    ok(UB.budgetDecision({ settings: ON, priority: 'normal', heavy: false, usage: usage(0.95), now: NOW }).action === 'run', 'tâche légère normale près de la limite : lancée');
    ok(UB.budgetDecision({ settings: ON, priority: 'low', heavy: false, usage: usage(0.72), now: NOW }).action === 'defer', 'tâche de fond dès 70 % : reportée (même légère)');
    ok(UB.budgetDecision({ settings: ON, priority: 'normal', heavy: true, usage: usage(0.5), now: NOW }).action === 'run', 'sous les seuils, sous le plafond : lancée');
    const c = UB.budgetDecision({ settings: ON, priority: 'normal', heavy: true, usage: usage(0.1), heavyRunning: 3, now: NOW });
    ok(c.action === 'defer' && c.kind === 'cap' && c.until === NOW + UB.CAP_RETRY_MS && /plafond 3/.test(c.why), 'plafond de tours lourds atteint : attend une place (nouvel essai dans 5 min)', JSON.stringify(c));
    ok(UB.budgetDecision({ settings: ON, priority: 'normal', heavy: false, heavyRunning: 9, now: NOW }).action === 'run', 'le plafond ne concerne que les tours lourds');
    const far = UB.budgetDecision({ settings: ON, priority: 'normal', heavy: true, usage: { utilization: 0.9, resetsAt: NOW + 48 * 3600_000 }, now: NOW });
    ok(far.until === NOW + UB.MAX_DEFER_MS, 'un report ne dépasse jamais une fenêtre de 5 h');
    // Heavy-turn registry: dead holders are dropped.
    const L2 = path.join(T, 'logs2'); fs.mkdirSync(L2);
    UB.registerHeavy(L2, { project: 'A', pipeline: 'dev', priority: 'normal', pid: 111 });
    UB.registerHeavy(L2, { project: 'B', pipeline: 'dev', priority: 'normal', pid: 222 });
    const live = UB.liveHeavy(L2, { alive: (h) => h.pid === 111 });
    ok(live.length === 1 && live[0].project === 'A' && !fs.existsSync(path.join(L2, UB.HEAVY_DIR, 'B-222.json')), 'tours lourds vivants comptés, fichier d’un processus mort retiré');
  }

  // -------------------------------------------------------------------------
  section('2. queue-requeue.mjs : retenue « budget »');
  {
    const now = new Date(NOW);
    ok(RQ.cleanHeldBy({ kind: 'budget', why: 'w' }, now) === null, 'retenue budget sans échéance : refusée');
    const h = RQ.cleanHeldBy({ kind: 'budget', why: 'w', until: new Date(NOW + 3600_000).toISOString(), reason: 'limit' }, now);
    ok(h?.kind === 'budget' && h.until === new Date(NOW + 3600_000).toISOString() && h.reason === 'limit' && h.durable === false, 'retenue budget validée (échéance, motif, jamais durable)', JSON.stringify(h));
    const capped = RQ.cleanHeldBy({ kind: 'budget', until: new Date(NOW + 30 * 3600_000).toISOString() }, now);
    ok(Date.parse(capped.until) === NOW + 5 * 3600_000, 'échéance bornée à 5 h');
    ok(RQ.heldBlocks({ heldBy: h }, { now: NOW + 1000, reason: 'result' }).blocked, 'avant l’échéance : retenue, même à la fin d’un tour');
    ok(!RQ.heldBlocks({ heldBy: h }, { now: NOW + 3600_001, reason: 'sweep' }).blocked, 'échéance passée : relâchée');
  }

  // -------------------------------------------------------------------------
  section('3. De bout en bout : vrai dispatch.mjs');
  {
    const R = path.join(T, 'root');
    const LOGS = path.join(R, 'logs');
    const P = path.join(R, 'P');
    fs.mkdirSync(LOGS, { recursive: true });
    fs.mkdirSync(path.join(P, '.orchestrateur'), { recursive: true });
    fs.mkdirSync(path.join(R, 'chef'), { recursive: true });
    fs.writeFileSync(path.join(R, '.token'), 'a'.repeat(64));
    fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
      projects: [{ name: 'chef', path: path.join(R, 'chef') }, { name: 'P', path: P, maxParallel: 1 }] }));
    const routing = (budget) => fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, history: [], assignments: {},
      enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES }, usageBudget: budget }, null, 2));
    routing({ enabled: true, maxHeavy: 3, deferAt: 85, deferLowAt: 70 });
    git(P, 'init', '-q'); git(P, 'config', 'user.email', 't@t'); git(P, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND }));
    fs.writeFileSync(path.join(P, 'app.mjs'), 'export const v = 1;\n');
    git(P, 'add', '-A'); git(P, 'commit', '-q', '-m', 'init');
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
    for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET', 'DISPATCH_REPORT_ONLY', 'ORCH_TEST_LABEL', 'ORCH_REQUEST_ID', 'FAKE_CLAUDE_CLASSIFY_MAP']) delete env[k];
    const logOf = () => { try { return fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const run = (args, extraEnv = {}) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...env, ...extraEnv }, windowsHide: true });
      let stderr = ''; c.stderr.on('data', d => { stderr += d; }); c.stdout.resume();
      const t = setTimeout(() => c.kill(), 180_000);
      c.on('close', (status) => { clearTimeout(t); resolve({ status, stderr }); });
    });

    // 3a. A light task of the chef runs, and records the usage its turn reports.
    const n0 = logOf().length;
    const a = await run(['Relevé de la fenêtre', '--hors-pipeline', 'recette du relevé d’utilisation', '--source', 'chef', '--no-queue-if-busy'], { FAKE_CLAUDE_USAGE: '0.93' });
    ok(a.status === 0 && !posted.length && logOf().slice(n0).some(e => e.type === 'user_prompt'), 'tour ordinaire (léger) du chef près de la limite : lancé', `${a.status}\n${a.stderr}`);
    const u = UB.readUsage(LOGS);
    ok(u?.utilization === 0.93 && u.resetsAt > Date.now(), 'le tour a enregistré l’utilisation de la fenêtre de 5 h (logs/claude-usage.json)', JSON.stringify(u));

    // 3b. Near the limit, a heavy task of the chef goes back to its queue.
    const n1 = logOf().length;
    const b = await run(['Ajoute une fonction double', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--source', 'chef', '--no-queue-if-busy']);
    const pb = posted.at(-1);
    ok(b.status === 0 && pb?.url === '/api/queue-held' && pb.heldBy?.kind === 'budget' && pb.heldBy.reason === 'limit' && pb.front === true, 'tâche lourde du chef à 93 % : remise en tête de file (retenue budget)', `${b.status}\n${b.stderr}\n${JSON.stringify(pb)}`);
    ok(Math.abs(Date.parse(pb?.heldBy?.until || '') - u.resetsAt) < 2000, '… jusqu’à la réinitialisation de la fenêtre');
    const eb = logOf().slice(n1);
    ok(!eb.some(e => e.type === 'user_prompt' || e.type === 'result') && eb.some(e => e.subtype === 'queue_entry_held' && e.held?.kind === 'budget'), 'rien de lancé, aucune exécution arrêtée en plein travail ; notification de remise en file', JSON.stringify(eb));
    ok(!fs.existsSync(path.join(LOGS, UB.HEAVY_DIR)) || !fs.readdirSync(path.join(LOGS, UB.HEAVY_DIR)).length, 'aucun tour lourd resté inscrit');

    // 3c. The cap: one live heavy turn elsewhere, maxHeavy 1, usage low.
    routing({ enabled: true, maxHeavy: 1, deferAt: 85, deferLowAt: 70 });
    UB.recordUsage(LOGS, { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } });
    const off = UB.registerHeavy(LOGS, { project: 'Autre', pipeline: 'dev', priority: 'normal', pid: process.pid, now: Date.now() });
    const c = await run(['Ajoute une fonction triple', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--source', 'chef', '--no-queue-if-busy']);
    const pc = posted.at(-1);
    ok(c.status === 0 && pc?.heldBy?.kind === 'budget' && pc.heldBy.reason === 'cap' && /plafond 1/.test(pc.heldBy.why), 'plafond atteint (1 tour lourd ailleurs) : la tâche attend une place', `${c.status}\n${c.stderr}\n${JSON.stringify(pc)}`);

    // 3d. The user's own request (no source) is never postponed.
    const before = posted.length;
    const n3 = logOf().length;
    const d = await run(['Ajoute une fonction quadruple', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--no-queue-if-busy']);
    ok(posted.length === before && logOf().slice(n3).some(e => e.type === 'user_prompt'), 'demande directe de l’utilisateur : lancée malgré le plafond', `${d.status}\n${d.stderr}`);
    off();
  }

  // -------------------------------------------------------------------------
  section('4. fleet-maintenance.mjs');
  {
    ok(JSON.stringify(FM.parseCountObjects('count: 7364\nsize: 31000\nin-pack: 12\npacks: 1\nsize-pack: 3\nprune-packable: 0\ngarbage: 0\n')) === JSON.stringify({ count: 7364, sizeKiB: 31000, inPack: 12, packs: 1 }), 'sortie de git count-objects -v lue');
    ok(FM.repoAction({ count: 50, looseMax: 100 }) === 'ok' && FM.repoAction({ count: 500, looseMax: 100 }) === 'gc' && FM.repoAction({ count: 500, busy: true, looseMax: 100 }) === 'postponed-turn' && FM.repoAction({ count: 500, gitBusy: true, looseMax: 100 }) === 'postponed-git' && FM.repoAction({ count: null, looseMax: 100 }) === 'unreadable',
      'gc seulement au-delà du seuil ; reporté pendant un tour ou quand git travaille');
    ok(FM.isDue({}, NOW) && !FM.isDue({ lastRun: { at: new Date(NOW - 3600_000).toISOString() } }, NOW) && FM.isDue({ lastRun: { at: new Date(NOW - 21 * 3600_000).toISOString() } }, NOW), 'une fois par jour');

    // Test folders: dead owner, live owner, old without owner, fresh without owner.
    const TMP = path.join(T, 'tmp'); fs.mkdirSync(TMP);
    const mk = (n, owner, ageMs = 0) => { const d = path.join(TMP, n); fs.mkdirSync(d); if (owner) fs.writeFileSync(path.join(d, 'owner.json'), JSON.stringify(owner)); if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(d, t, t); } return d; };
    const dead = mk('orch-cmd-dead', { pid: 999_999_1, since: new Date().toISOString() });
    mk('orch-cmd-live', { pid: process.pid, since: new Date().toISOString() });
    const old = mk('orch-cmd-old', null, FM.STALE_CMD_DIR_MS + 60_000);
    mk('orch-cmd-fresh', null);
    mk('autre-dossier', null, FM.STALE_CMD_DIR_MS + 60_000);
    const stale = FM.staleCmdDirs({ tmp: TMP }).map(s => path.basename(s.dir)).sort();
    ok(JSON.stringify(stale) === JSON.stringify(['orch-cmd-dead', 'orch-cmd-old']), 'dossiers de tests périmés : lanceur mort, ou sans propriétaire et trop vieux', JSON.stringify(stale));
    const procs = [{ pid: 501, name: 'chrome.exe', cmd: `chrome.exe --user-data-dir=${path.join(dead, 'tmp', 'prof')}` }, { pid: 502, name: 'node.exe', cmd: 'node unrelated.mjs' }, { pid: 503, name: 'msedge.exe', cmd: `msedge --x ${old.toUpperCase()}` }];
    ok(JSON.stringify(FM.processesNaming(procs, [dead, old]).map(p => p.pid)) === '[501,503]', 'seuls les processus qui nomment un dossier périmé sont visés');
    const killed = [];
    process.env.ORCH_BROWSER_GUARD_DIR = path.join(T, 'guard-empty');
    const cl = await FM.cleanTestLeftovers({ tmp: TMP, listProcesses: () => procs, kill: (pid) => killed.push(pid) });
    ok(JSON.stringify(killed) === '[501,503]' && cl.dirs.length === 2 && !fs.existsSync(dead) && !fs.existsSync(old) && fs.existsSync(path.join(TMP, 'orch-cmd-live')) && fs.existsSync(path.join(TMP, 'autre-dossier')),
      'restes fermés, dossiers périmés supprimés ; rien d’autre touché', JSON.stringify({ killed, cl }));

    // Real test command: its private folder names its owner.
    const r = runTestCommandSync({ cwd: T, command: `"${process.execPath}" -e "process.stdout.write(require('fs').readFileSync(require('path').join(process.env.TEMP,'..','owner.json'),'utf8'))"` });
    let owner = null; try { owner = JSON.parse(r.out.trim().split('\n')[0]); } catch { /* shown below */ }
    ok(r.ok && owner?.pid === process.pid, 'test-process.mjs : le dossier privé d’une commande de tests dit qui l’a lancée', r.out);

    // Repositories: a real repo with loose objects.
    const R = path.join(T, 'mroot');
    const LOGS = path.join(R, 'logs');
    const repo = path.join(R, 'Repo');
    fs.mkdirSync(LOGS, { recursive: true }); fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    const blobs = path.join(T, 'blobs'); fs.mkdirSync(blobs);
    const files = Array.from({ length: 150 }, (_, i) => { const f = path.join(blobs, `b${i}.txt`); fs.writeFileSync(f, `blob ${i}\n`); return f; });
    spawnSync('git', ['-C', repo, 'hash-object', '-w', '--stdin-paths'], { input: files.join('\n'), encoding: 'utf8', windowsHide: true, env: gitEnv });
    fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ projects: [{ name: 'Repo', path: repo }] }));
    fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, fleetMaintenance: { enabled: true, looseMax: 100 } }));
    fs.writeFileSync(path.join(LOGS, 'Repo.pid'), String(process.pid));
    const busy = FM.maintainRepos({ config: { projects: [{ name: 'Repo', path: repo }] }, logsDir: LOGS, looseMax: 100 });
    ok(busy[0]?.action === 'postponed-turn' && busy[0].before >= 150, 'tour vivant du musicien : gc reporté', JSON.stringify(busy));
    fs.rmSync(path.join(LOGS, 'Repo.pid'));
    const m = await FM.runMaintenance({ root: R, ifDue: true, notify: false, tmp: TMP, morningHour: 0 });
    const g = m.repos?.[0];
    ok(g?.action === 'gc' && g.before >= 150 && g.after < 100, 'au-delà du seuil : git gc fait, objets regroupés', JSON.stringify(m.repos));
    ok(/\[MAINTENANCE FLOTTE\]/.test(m.text) && /git gc : Repo \(\d+ → \d+/.test(m.text) && FM.worthReporting(m), 'rapport au chef : ce qui a été fait', m.text);
    const st = FM.readState(LOGS);
    ok(st.lastRun?.at === m.at && fs.readFileSync(path.join(LOGS, FM.JOURNAL_FILE), 'utf8').trim().split('\n').length === 1, 'passage noté (état + journal)');
    const again = await FM.runMaintenance({ root: R, ifDue: true, notify: false, tmp: TMP, morningHour: 0 });
    ok(again.skipped === 'déjà faite aujourd’hui', 'une seule fois par jour');
    fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {} }));
    fs.rmSync(path.join(LOGS, FM.STATE_FILE));
    ok((await FM.runMaintenance({ root: R, ifDue: true, notify: false, tmp: TMP, morningHour: 0 })).skipped === 'coupée', 'interrupteur coupé : rien ne tourne');
    ok(!FM.worthReporting({ repos: [{ action: 'ok' }], tests: { browsers: [], processes: [], dirs: ['x'] }, survival: { boots: [] } }), 'rien de notable : aucun message au chef');
  }

  // -------------------------------------------------------------------------
  section('5. restart-survival-check.mjs (lecture seule)');
  {
    const R = path.join(T, 'sroot');
    const LOGS = path.join(R, 'logs'); fs.mkdirSync(LOGS, { recursive: true });
    const now = Date.now();
    const boot = now - 3600_000;
    const at = (ms) => new Date(ms).toISOString();
    fs.writeFileSync(path.join(LOGS, 'server-crash.log'), `[${at(boot)}] ==== boot pid=4242 node=v24 platform=win32 ====\n`);
    const line = (turn, ts, type, extra = {}) => JSON.stringify({ orch_turn: turn, type, ...extra, timestamp: at(ts) }) + '\n';
    let txt = line('t-a', boot - 60_000, 'user_prompt') + line('t-a', boot + 60_000, 'assistant') + line('t-a', boot + 120_000, 'result');
    txt += line('t-b', boot - 60_000, 'user_prompt') + line('t-b', boot + 30_000, 'assistant');
    txt += line('t-c', boot - 120_000, 'user_prompt') + line('t-c', boot - 60_000, 'result') + line('t-c', boot + 60_000, 'system');
    txt += line('t-d', boot - 5 * 3600_000, 'system') + line('t-d', boot + 60_000, 'system');
    fs.writeFileSync(path.join(LOGS, 'P.jsonl'), txt);
    const size = fs.statSync(path.join(LOGS, 'P.jsonl')).size;
    fs.writeFileSync(path.join(LOGS, 'pump-cursor.json'), JSON.stringify({ version: 1, projects: { P: size } }));
    const r = RS.checkSurvival({ root: R, hours: 2, now });
    const turns = r.boots[0]?.turns || [];
    const a = turns.find(t => t.turn === 't-a'), b = turns.find(t => t.turn === 't-b');
    ok(turns.length === 2 && a?.state === 'fini' && a.read === true && a.ok, 'tour traversé, fini après le redémarrage et lu par le serveur', JSON.stringify(turns));
    ok(b?.state === 'muet' && !b.ok && !r.ok, 'tour muet après le redémarrage : anomalie');
    ok(!turns.some(t => t.turn === 't-c' || t.turn === 't-d'), 'fini avant, ou déjà muet bien avant : pas compté');
    fs.writeFileSync(path.join(LOGS, 'pump-cursor.json'), JSON.stringify({ version: 1, projects: { P: 10 } }));
    const r2 = RS.checkSurvival({ root: R, hours: 2, now });
    ok(r2.boots[0].turns.find(t => t.turn === 't-a')?.read === false && /JAMAIS lu/.test(RS.survivalText(r2)), 'résultat jamais lu par le serveur : signalé');
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'restart-survival-check.mjs'), '--root', R, '--hours', '2'], { encoding: 'utf8', windowsHide: true });
    ok(cli.status === 1 && /4242/.test(cli.stdout), 'CLI : code 1 sur une anomalie', cli.stdout + cli.stderr);
    const files = fs.readdirSync(LOGS).sort().join(',');
    ok(files === 'P.jsonl,pump-cursor.json,server-crash.log', 'rien n’est écrit (lecture seule)', files);
  }

  // -------------------------------------------------------------------------
  section('6. Interrupteurs et câblage');
  {
    const R = path.join(T, 'eroot'); fs.mkdirSync(R);
    fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ projects: [] }));
    fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, history: [] }));
    const pe = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'pipeline-enforce.mjs'), ...a], { encoding: 'utf8', windowsHide: true, env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: R } });
    ok(/coupé/.test(pe('usage-budget').stdout) && /coupée/.test(pe('fleet-maintenance').stdout), 'coupés par défaut');
    const on1 = pe('usage-budget', 'on', '--max-heavy', '2', '--defer-at', '90');
    ok(on1.status === 0 && UB.readSettings(R).enabled && UB.readSettings(R).maxHeavy === 2 && UB.readSettings(R).deferAt === 90, 'usage-budget on --max-heavy 2 --defer-at 90', on1.stdout + on1.stderr);
    ok(pe('usage-budget', 'on', '--max-heavy', '40').status === 64 && pe('usage-budget', 'on', '--defer-low-at', '95').status === 64, 'valeurs hors bornes refusées (64)');
    // 2026-11-28: the seven-day window thresholds (scripts/_test_budget_week_bypass.mjs).
    const onW = pe('usage-budget', 'on', '--week-defer-at', '93', '--week-defer-low-at', '85');
    ok(onW.status === 0 && UB.readSettings(R).weekDeferAt === 93 && UB.readSettings(R).weekDeferLowAt === 85 && UB.readSettings(R).deferAt === 90 && /semaine/.test(onW.stdout), 'usage-budget on --week-defer-at 93 --week-defer-low-at 85 (seuils de 5 h gardés)', onW.stdout + onW.stderr);
    ok(pe('fleet-maintenance', 'on', '--loose-max', '3000').status === 0 && FM.readSettings(R).enabled && FM.readSettings(R).looseMax === 3000, 'fleet-maintenance on --loose-max 3000');
    pe('off', '--all');
    ok(!UB.readSettings(R).enabled && !FM.readSettings(R).enabled, 'off --all coupe les deux');
    const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/sweepFleetMaintenance/.test(srvSrc) && /'fleet-maintenance\.mjs'\), 'run', '--if-due'\]/.test(srvSrc) && /detached: true/.test(srvSrc.slice(srvSrc.indexOf('async function sweepFleetMaintenance'))), 'serveur : passage quotidien lancé détaché, vérifié toutes les heures');
    const disp = fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8');
    ok((disp.match(/await budgetGate\(\);/g) || []).length === 2 && /if \(ev\.type === 'rate_limit_event'\) recordUsage\(LOGS, ev\.rate_limit_info\)/.test(disp), 'dispatch : décision dès que le pipeline est connu ; utilisation relevée à chaque événement de limite');
    const tp = fs.readFileSync(path.join(ROOT, 'scripts', 'test-process.mjs'), 'utf8');
    ok((tp.match(/noteOwner\(/g) || []).length === 3, 'test-process : propriétaire noté par les deux lanceurs');
  }
} finally {
  try { srv?.close(); } catch {}
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
