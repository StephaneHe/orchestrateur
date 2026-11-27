#!/usr/bin/env node
// ============================================================================
// scripts/_test_report_wake.mjs — a musician's report never stays silent:
// the end of a lane TURN wakes the chef before the integration, a report sent
// with notify.mjs wakes it, an action expected of the user is flagged (0.219.0)
// ============================================================================
//
// User complaint (2026-11-27), verbatim: « Tu ne me l'as pas dit donc
// j'attendais. Il faut corriger ce problème de communication ». A lane task
// (lane 1, « remettre l'accès sshtmp de rog ») ended its turn at 09:41 with
// steps for the user; the chef was woken only at the end of the lane's
// integration (release check, 20–60 min), and the musician's report went
// through notify.mjs, which woke nobody. The user waited.
//
// Permanent requirement test:
//   1. real dispatch.mjs, real lane (git worktree), fake claude: a task awaited
//      by the chef (--callback chef) ends its turn in lane 1 ⇒ the
//      `lane_turn_end` marker with the report is in the main log BEFORE the
//      integration starts (seen from inside a slow release check), and it
//      becomes a chef wake item (scripts/report-wake.mjs); the integration
//      still gives its own, later end marker;
//   2. a report with NEEDS_USER_INPUT or ACTION_UTILISATEUR lines is flagged
//      to the chef (wake text says the user is waiting);
//   3. notify.mjs to the chef: a report from a musician wakes the chef unless
//      the end of its own turn will (awaited lane turn; awaited main-copy turn
//      asking the user nothing); system notices and other addressees never wake;
//      notify.mjs passes the turn's callback and lane to the server;
//   4. wiring: server.js turns both into scheduleConductorWake, the wake prompt
//      shows the flag; dispatch.mjs tells the musician about the sentinel.
//
// Throw-away root (DISPATCH_ROOT_FOR_TESTS), never 7777.
//
//   node scripts/_test_report_wake.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { userActionOf, laneTurnWakeItem, notifyWakeItem, USER_ACTION_SENTINEL } from './report-wake.mjs';
import { laneTurnEndMarker } from './lanes.mjs';
import { killProvenTree } from './proc-tree.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const read = (f) => fs.readFileSync(f, 'utf8');

// ---------------------------------------------------------------------------
section('1. Fin de TOUR en couloir 1 ⇒ réveil du chef tout de suite, avant l’intégration');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-report-wake-'));
const running = new Map();   // pid → spawn time of the dispatches still running (confined state)
process.on('exit', () => { for (const [pid, at] of running) { try { killProvenTree(pid, { notAfter: at }); } catch { /* gone */ } } try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* busy */ } });
{
  const LOGS = path.join(T, 'logs'), P = path.join(T, 'P');
  for (const d of [LOGS, P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  // The release check looks at the main log from INSIDE the integration: is the turn end already told?
  const check = path.join(T, 'integration-probe.mjs');
  const seen = path.join(T, 'seen-at-integration.json');
  fs.writeFileSync(check, `import fs from 'node:fs';\nconst l = fs.readFileSync(${JSON.stringify(path.join(LOGS, 'P.jsonl'))}, 'utf8').split('\\n').filter(Boolean).map(x => { try { return JSON.parse(x); } catch { return {}; } });\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ turnEnd: l.some(e => e.subtype === 'lane_turn_end'), laneEnd: l.some(e => e.subtype === 'lane_task' && e.state !== 'running') }));\n`);
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module' }, null, 2) + '\n');
  fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.mkdirSync(path.join(P, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ versionFiles: ['package.json'], changelog: 'CHANGELOG.md', lanes: { releaseCheck: ['node', check] } }));
  g('init', '-q', '-b', 'master'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P, maxParallel: 2 }],
  }));
  fs.writeFileSync(path.join(T, '.token'), 'a'.repeat(64));
  const CLAUDE_JSON = path.join(T, 'claude.json');
  fs.writeFileSync(CLAUDE_JSON, JSON.stringify({ projects: {} }));
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(202, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0', ORCH_PERM_DISABLE: '1',
    ORCH_PORT: String(srv.address().port), ORCH_TURN_LOCK_POLL_MS: '100', ORCH_CLAUDE_JSON: CLAUDE_JSON, ORCH_TEST_LIST: '0' };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID|TURN_ID|TURN_CALLBACK|TURN_LANE)$|^DISPATCH_(SLOT|TICKET)$|^CLAUDECODE$|^FAKE_PIPE_/.test(k)) delete env[k];
  const dispatch = (args, extra = {}) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...env, ...extra }, windowsHide: true });
    running.set(c.pid, Date.now());
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const t = setTimeout(() => c.kill(), 240_000);
    c.on('exit', code => { clearTimeout(t); running.delete(c.pid); resolve({ code, out }); });
  });
  const mainLog = () => read(path.join(LOGS, 'P.jsonl')).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });

  // A slow turn holds the main copy: the awaited task goes to lane 1.
  const a = dispatch(['Tâche longue sur la copie principale', '--source', 'chef'], { FAKE_CLAUDE_LATENCY_MS: '6000' });
  await new Promise(r => setTimeout(r, 2500));
  const report = `Accès remis.\n${USER_ACTION_SENTINEL} lancer setup-rog.ps1 en administrateur sur rog\n${USER_ACTION_SENTINEL} vérifier la connexion ssh`;
  const b = await dispatch(['Remets l’accès sshtmp de rog', '--source', 'chef', '--callback', 'chef'], { FAKE_CLAUDE_WRITE: 'rog.txt', FAKE_CLAUDE_REPLY: report });
  await a;
  const log = mainLog();
  const iTurn = log.findIndex(e => e.subtype === 'lane_turn_end');
  const iEnd = log.findIndex(e => e.subtype === 'lane_task' && e.state && e.state !== 'running');
  const marker = log[iTurn];
  ok(b.code === 0 && marker?.lane === 1, `la tâche attendue par le chef tourne dans le couloir 1 et finit (code ${b.code})`, b.out.slice(-1500));
  let atIntegration = null; try { atIntegration = JSON.parse(read(seen)); } catch { /* not run */ }
  ok(atIntegration?.turnEnd === true && atIntegration.laneEnd === false, 'pendant l’intégration (contrôle de release), la fin du tour est DÉJÀ dans le journal principal', JSON.stringify(atIntegration));
  ok(iTurn >= 0 && iEnd > iTurn && log[iEnd].outcome === 'integrated', `l’intégration donne ensuite son propre marqueur de fin (${log[iEnd]?.outcome})`, JSON.stringify(log[iEnd] || {}).slice(0, 400));
  ok(marker?.callback === 'chef' && /Accès remis/.test(marker.report || ''), 'le marqueur porte le rappel attendu et le compte rendu du tour', JSON.stringify(marker || {}).slice(0, 400));
  const item = laneTurnWakeItem(marker, { project: 'P', conductor: 'chef' });
  ok(item && item.source === 'P' && /Fin du TOUR/.test(item.report) && /Accès remis/.test(item.report), 'il devient un réveil du chef avec le compte rendu', JSON.stringify(item).slice(0, 500));
  ok(item?.userAction?.steps.length === 2 && /ACTION ATTENDUE DE L'UTILISATEUR/.test(item.report), 'les étapes à faire par l’utilisateur sont signalées au chef', item?.report);
  ok(laneTurnWakeItem({ ...marker, callback: undefined }, { project: 'P', conductor: 'chef' }) === null, 'tâche que personne n’attend (sans --callback) : pas de réveil');
  srv.close();
}

// ---------------------------------------------------------------------------
section('2. Action attendue de l’utilisateur : question ou étapes, par sentinelle seulement');
{
  ok(userActionOf('Fait.\nNEEDS_USER_INPUT: Déployer maintenant ?')?.question === 'Déployer maintenant ?', 'NEEDS_USER_INPUT lu par le lecteur partagé (TurnCore.questionOf)');
  ok(userActionOf(`Fait.\n${USER_ACTION_SENTINEL} redémarrer le PC`)?.steps.join() === 'redémarrer le PC', 'ligne ACTION_UTILISATEUR lue');
  ok(userActionOf('Il faudra que l’utilisateur redémarre plus tard.') === null, 'aucune sentinelle : rien deviné à partir des mots');
  const m = laneTurnEndMarker({ lane: { k: 2, task: 't-1', branch: 'lane/2/t-1', title: 'x' }, end: 'input', report: 'NEEDS_USER_INPUT: Tailwind ou MUI ?', callback: 'chef' });
  const q = laneTurnWakeItem(m, { project: 'P', conductor: 'chef' });
  ok(q?.outcome === 'question' && q.userAction.question === 'Tailwind ou MUI ?', 'question en couloir : réveil marqué « question »');
  ok(laneTurnWakeItem({ ...m, limitHeld: true }, { project: 'P', conductor: 'chef' }) === null, 'tour retenu par une limite (reprend seul) : pas de réveil');
  ok(laneTurnWakeItem({ ...m, lane: 0 }, { project: 'P', conductor: 'chef' }) === null, 'copie principale : le réveil ordinaire s’en charge');
}

// ---------------------------------------------------------------------------
section('3. Compte rendu par notify.mjs : réveille le chef, sauf si la fin du tour le fera');
{
  const base = { target: 'chef', conductor: 'chef', fleet: ['chef', 'P', 'Q'], source: 'P', text: 'Tâche terminée : rapport.', notifyId: 'n-1', now: 1 };
  const w = notifyWakeItem(base);
  ok(w && w.key === 'notify:P:n-1' && /rapport/.test(w.report), 'compte rendu d’un musicien sans tour attendu (processus détaché…) : réveil');
  ok(notifyWakeItem({ ...base, turnCallback: 'chef' }) === null, 'tour de la copie principale attendu par le chef : remplacé par le réveil standard');
  ok(notifyWakeItem({ ...base, turnCallback: 'chef', lane: '1' }) === null, 'tour de couloir attendu : remplacé par le réveil de fin de tour');
  const qa = notifyWakeItem({ ...base, turnCallback: 'chef', text: 'Fait.\nNEEDS_USER_INPUT: Pousser ?' });
  ok(qa?.userAction?.question === 'Pousser ?' && /ACTION ATTENDUE/.test(qa.report), 'copie principale attendue mais question à l’utilisateur (pas de réveil standard) : réveil signalé');
  ok(notifyWakeItem({ ...base, source: 'lane-integration' }) === null && notifyWakeItem({ ...base, source: 'chef' }) === null, 'avis système ou du chef lui-même : pas de réveil');
  ok(notifyWakeItem({ ...base, target: 'Q' }) === null, 'message à un autre musicien : pas de réveil du chef');
}

// ---------------------------------------------------------------------------
section('4. Câblage');
{
  const s = read(path.join(ROOT, 'server.js'));
  ok(/subtype === 'lane_turn_end'[\s\S]{0,300}laneTurnWakeItem\(ev[\s\S]{0,300}scheduleConductorWake\(item\)/.test(s), 'server.js : le marqueur de fin de tour devient un réveil (scheduleConductorWake)');
  ok(/function deliverNotify\([^)]*turnCallback[^)]*lane[\s\S]{0,2500}notifyWakeItem\([\s\S]{0,400}scheduleConductorWake\(wakeItem\)/.test(s), 'server.js : deliverNotify (route /api/notify et file d’attente) réveille le chef');
  ok(/it\.userAction \? ' ⚠ action attendue/.test(s), 'le texte du réveil signale l’action attendue');
  const n = read(path.join(ROOT, 'scripts', 'notify.mjs'));
  ok(/ORCH_TURN_CALLBACK[\s\S]{0,200}ORCH_TURN_LANE/.test(n) && /\.\.\.turnInfo/.test(n), 'notify.mjs transmet le rappel attendu et le couloir du tour');
  const d = read(path.join(ROOT, 'scripts', 'dispatch.mjs'));
  const iMark = d.indexOf('lanesMod.laneTurnEndMarker('), iFinish = d.indexOf('lanesMod.finishTask(');
  ok(iMark > 0 && iMark < iFinish, 'dispatch.mjs écrit la fin du tour AVANT l’intégration (finishTask)');
  ok(/env\.ORCH_TURN_LANE = String\(LANE\.k\)/.test(d) && /\$\{USER_ACTION_SENTINEL\}/.test(d), 'dispatch.mjs donne le couloir au tour et la consigne de la sentinelle');
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
