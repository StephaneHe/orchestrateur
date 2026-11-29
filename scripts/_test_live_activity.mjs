#!/usr/bin/env node
// ============================================================================
// scripts/_test_live_activity.mjs — everything that works is visible at first
// glance: a musician with any live activity is never shown « au repos »
// ============================================================================
// User complaint (2026-11-26, verbatim): « J'ai l'impression que ce n'est pas la
// première fois que l'on parle de ce problème : je dois voir tout ce qu'il se
// passe. Ce n'est toujours pas le cas. Ce qui a été fait dans ce sens ne
// suffisait pas ou est défaillant ? »
// Precision (same day, verbatim): « Je veux pouvoir voir sur le tableau de bord
// qu'un musicien est actif ou a une tâche qui tourne ou n'importe quelle
// activité. Je veux pouvoir être sûr de savoir s'il y a une activité du premier
// coup d'oeil »
//
// Protected (permanent requirement test):
//   1. every source of activity (turn, lane turn, detached verification,
//      production release, lane integration, pipeline run, detached task of a
//      musician, unregistered process) makes the musician active — never « au
//      repos »; a dead runner or a finished turn does not;
//   2. a queue held by a verification says so (which one, how many tasks);
//   3. `bg.mjs run -- <command>`: the musician's detached task is recorded and
//      shown with what, since when, progress and expected end; its supervisor
//      (bg-task.mjs) runs the command, logs it, keeps its exit code and reports
//      ok / failed; the « Activité en cours » rows (activity-board.js rowsHtml);
//   4. safety net: a long process of a musician that is not recorded is
//      detected and shown « non inscrit »;
//   5. one indicator rule (public/activity-core.js): turn / background /
//      waiting for a decision / rest, and the global counter;
//   6. wiring: GET /api/activity, the global view and counter of the dashboard,
//      the Android app, the rule given to musicians.
//
//   node scripts/_test_live_activity.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import '../public/turn-core.js';
import * as Bg from './bg-processes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};
const section = async (title, fn) => {
  console.log(`\n── ${title}`);
  try { await fn(); } catch (e) { ok(false, `${title} : ${e.message}`); }
};
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'live-activity-'));
// One long-lived process stands for every « alive » pid of the fixtures.
const keep = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
const DEAD = 2147483646;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
const writeLines = (file, events) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, events.map(e => JSON.stringify(e)).join('\n') + '\n'); };

const doneTurn = [
  { type: 'user_prompt', text: 'ancienne tâche', timestamp: iso(900_000) },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Fait.' }] }, timestamp: iso(890_000) },
  { type: 'result', subtype: 'success', is_error: false, result: 'Fait.', num_turns: 2, duration_ms: 5000, timestamp: iso(880_000) },
];
const runningTurn = [
  { type: 'user_prompt', text: 'travail en cours', timestamp: iso(60_000) },
  { type: 'system', subtype: 'init', session_id: 's', model: 'claude-x', timestamp: iso(59_000) },
];

/** A throw-away orchestrator root: config.json + finished logs for each musician. */
function makeRoot(name, musicians) {
  const root = path.join(TMP, name);
  const projects = ['chef', ...musicians].map(p => ({ name: p, path: path.join(root, 'dev', p) }));
  for (const p of projects) {
    fs.mkdirSync(p.path, { recursive: true });
    writeLines(path.join(root, 'logs', `${p.name}.jsonl`), doneTurn);
  }
  writeJson(path.join(root, 'config.json'), { conductor: 'chef', projects });
  return root;
}
const verifyJob = (root, project, patch = {}) => {
  const id = `v-20261126T210000-${Math.random().toString(16).slice(2, 8).padEnd(6, '0')}`;
  writeJson(path.join(root, 'logs', 'verify-jobs', `${id}.json`), {
    id, project, label: 'ciblée v0.217.1', command: 'node scripts/regression.mjs --targeted', state: 'running',
    runnerPid: keep.pid, createdAt: iso(1_080_000), startedAt: iso(1_080_000), ...patch,
  });
  return id;
};
const bgRecord = (root, kind, project, label) => {
  const e = Bg.registerProcess(root, { kind, project, label });
  Bg.attachPid(root, e.id, keep.pid);
  return e;
};

let Activity = null;
try { Activity = await import('./live-activity.mjs'); } catch (e) { console.log(`  (scripts/live-activity.mjs : ${e.code || e.message})`); }
const collect = (root, opts = {}) => {
  if (!Activity?.collectActivity) throw new Error('scripts/live-activity.mjs n’exporte pas collectActivity(root, {now, unregistered})');
  return Activity.collectActivity(root, opts);
};

try {
  await section('1. File retenue par une vérification (cas du signalement)', () => {
    const root = makeRoot('held', ['dev', 'calme']);
    verifyJob(root, 'dev');
    writeJson(path.join(root, 'logs', 'queue', 'dev.json'), Array.from({ length: 12 }, (_, i) => ({ id: `q${i}`, text: `tâche ${i}`, at: iso(600_000) })));
    const a = collect(root);
    const dev = a.byProject.dev;
    ok(dev.state === 'background', 'carte « actif en fond », jamais « au repos »', dev);
    ok(/file retenue par la vérification/i.test(dev.headline) && /ciblée v0\.217\.1/.test(dev.headline) && /12 tâches/.test(dev.headline),
      'la carte dit quelle vérification retient la file et combien de tâches', dev.headline);
    ok(dev.items.some(i => i.kind === 'verify-job' && i.sinceMs >= 1_000_000), 'la vérification est listée avec sa durée', dev.items);
    ok(a.byProject.calme.state === 'rest' && a.byProject.calme.items.length === 0, 'un musicien sans activité est au repos', a.byProject.calme);
    ok(a.total === 1, 'compteur global : 1 activité en cours', a.total);
  });

  await section('2. Chaque source d’activité allume l’indicateur', () => {
    const root = makeRoot('sources', ['tour', 'couloir', 'verif', 'prod', 'integ', 'pipe', 'tache', 'pause', 'mort', 'calme']);
    const logs = path.join(root, 'logs');
    writeLines(path.join(logs, 'tour.jsonl'), runningTurn);
    fs.writeFileSync(path.join(logs, 'tour.pid'), String(keep.pid));
    writeLines(path.join(logs, 'lanes', 'couloir', '1.jsonl'), runningTurn);
    fs.writeFileSync(path.join(logs, 'lanes', 'couloir', '1.pid'), String(keep.pid));
    verifyJob(root, 'verif');
    bgRecord(root, 'auto-release', 'prod', 'v1.2.3');
    bgRecord(root, 'lane-integration', 'integ', 'tâche t1');
    writeJson(path.join(logs, 'runs', 'p-20261126T200000-aaaaaa', 'run.json'),
      { run: 'p-20261126T200000-aaaaaa', project: 'pipe', pipeline: 'dev', status: 'running', pid: keep.pid, startedAt: iso(300_000) });
    bgRecord(root, 'musician-task', 'tache', 'entraînement LoRA');
    writeJson(path.join(logs, 'runs', 'p-20261126T200000-bbbbbb', 'run.json'),
      { run: 'p-20261126T200000-bbbbbb', project: 'pause', pipeline: 'dev', status: 'paused', question: 'On continue ?', startedAt: iso(300_000) });
    verifyJob(root, 'mort', { runnerPid: DEAD });
    const a = collect(root);
    const st = (p) => a.byProject[p]?.state;
    ok(st('tour') === 'turn', 'tour en cours ⇒ actif (tour)', a.byProject.tour);
    ok(st('couloir') === 'turn', 'tour dans un couloir ⇒ actif (tour)', a.byProject.couloir);
    for (const [p, what] of [['verif', 'vérification détachée'], ['prod', 'mise en prod'], ['integ', 'intégration de couloir'], ['pipe', 'pipeline en cours'], ['tache', 'tâche détachée inscrite']]) {
      ok(st(p) === 'background' && a.byProject[p].items.length > 0, `${what} ⇒ actif en fond`, a.byProject[p]);
    }
    ok(st('pause') === 'waiting', 'pipeline en pause ⇒ en attente de ta décision', a.byProject.pause);
    ok(st('mort') === 'rest', 'vérification au processus disparu : aucune activité vivante', a.byProject.mort);
    ok(st('calme') === 'rest', 'tour fini, rien d’autre ⇒ vraiment au repos', a.byProject.calme);
    ok(a.total === 7, 'compteur global : une activité par travail vivant (7)', { total: a.total });
    const quiet = collect(makeRoot('quiet', ['calme']));
    ok(quiet.total === 0, 'tout est calme ⇒ compteur à 0', quiet);
  });

  await section('3. Tâche détachée lancée par un musicien : inscrite et visible avec sa durée', () => {
    const root = makeRoot('task', ['genia']);
    const launchLog = path.join(TMP, 'launch.ndjson');
    const env = { ...process.env, ORCH_TURN_PROJECT: 'genia', ORCH_BG_LAUNCH_LOG: launchLog };
    const cli = (...args) => spawnSync(process.execPath, [path.join(HERE, 'bg.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env, cwd: root, timeout: 60_000 });
    const r = cli('run', '--root', root, '--label', 'entraînement LoRA', '--eta-min', '90', '--', 'node', 'train.mjs');
    ok(r.status === 0, 'bg.mjs run -- <commande> réussit', `${r.status} ${r.stderr}`);
    const id = (/b-\d{8}T\d{6}-[0-9a-f]{6}/.exec(r.stdout || '') || [])[0];
    ok(!!id, 'bg.mjs affiche l’identifiant de la tâche', r.stdout);
    const rec = Bg.readEntry(root, id);
    ok(rec?.project === 'genia' && rec?.kind === 'musician-task' && rec?.state === 'running', 'la tâche est inscrite au registre pour son musicien', rec);
    ok(fs.existsSync(launchLog) && fs.readFileSync(launchLog, 'utf8').includes('train.mjs'), 'le lancement détaché porte la commande');
    Bg.attachPid(root, id, keep.pid);
    const p = cli('progress', '--root', root, id, 'époque 3/10');
    ok(p.status === 0, 'bg.mjs progress note l’avancement', p.stderr);
    const a = collect(root, { now: Date.now() + 3_600_000 });
    const item = a.byProject.genia.items.find(i => i.ref === id || i.id === id);
    ok(item && /entraînement LoRA/.test(item.label) && item.registered === true, 'visible : quoi', a.byProject.genia);
    ok(item?.sinceMs >= 3_500_000, 'visible : depuis quand', item);
    ok(/époque 3\/10/.test(item?.progress || ''), 'visible : progression', item);
    const eta = Date.parse(item?.etaAt || '');
    ok(Math.abs(eta - Date.parse(rec?.createdAt || '') - 90 * 60_000) < 120_000, 'visible : fin estimée', item);
  });

  // The supervisor bg.mjs launches (section 3 diverts the launch): really run here, as
  // bg-run.mjs would, with its report file and its parent pid (this process).
  await section('3b. Superviseur de la tâche (scripts/bg-task.mjs) : commande, journal, code, compte rendu', () => {
    const root = path.join(TMP, 'task-run');
    const runTask = (id, ...command) => {
      const report = path.join(TMP, `${id}.report.json`);
      const env = { ...process.env, ORCH_BG_ROOT: root, ORCH_BG_ID: id, ORCH_BG_REPORT: report, ORCH_BG_PARENT: String(process.pid) };
      const r = spawnSync(process.execPath, [path.join(HERE, 'bg-task.mjs'), '--cwd', TMP, '--', ...command], { encoding: 'utf8', windowsHide: true, env, timeout: 60_000 });
      const log = (() => { try { return fs.readFileSync(path.join(root, 'logs', 'bg-processes', `${id}.log`), 'utf8'); } catch { return ''; } })();
      const rep = (() => { try { return JSON.parse(fs.readFileSync(report, 'utf8')); } catch { return null; } })();
      return { r, log, rep };
    };
    const good = runTask('b-task-ok', process.execPath, '-e', "console.log('sortie-de-la-tache'); console.log(process.cwd())");
    ok(good.r.status === 0, 'commande réussie : le superviseur sort avec son code (0)', `${good.r.status} ${good.r.stderr}`);
    ok(/sortie-de-la-tache/.test(good.log) && good.log.includes(TMP) && /# fin : code 0/.test(good.log), 'journal : en-tête, sortie de la commande (dans son dossier), ligne de fin', good.log);
    ok(good.rep?.outcome === 'ok' && /terminée normalement/.test(good.rep.cause) && good.rep.next.includes('b-task-ok.log'), 'compte rendu « ok » remis au superviseur, journal nommé', good.rep);
    const bad = runTask('b-task-ko', process.execPath, '-e', 'process.exit(3)');
    ok(bad.r.status === 3 && /# fin : code 3/.test(bad.log), 'commande en échec : code 3 transmis et noté au journal', `${bad.r.status} ${bad.log}`);
    ok(bad.rep?.outcome === 'failed' && /code 3/.test(bad.rep.cause) && /corriger, relancer/.test(bad.rep.next), 'compte rendu « failed » avec le code et la suite à donner', bad.rep);
    const sh = runTask('b-task-shell', `"${process.execPath}" -e "console.log('par-le-shell')"`);
    ok(sh.r.status === 0 && /par-le-shell/.test(sh.log) && sh.rep?.outcome === 'ok', 'une seule chaîne : passée au shell', `${sh.r.status} ${sh.log}`);
    const none = spawnSync(process.execPath, [path.join(HERE, 'bg-task.mjs'), '--cwd', TMP], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    ok(none.status === 64, 'sans commande : refus (64)', none.status);
  });

  await section('3c. Vue « Activité en cours » : lignes rendues (public/activity-board.js)', () => {
    const ctx = { console, Date };
    ctx.globalThis = ctx; ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('public/activity-core.js'), ctx);
    vm.runInContext(read('public/activity-board.js'), ctx);
    const B = ctx.ActivityBoard;
    if (!B?.rowsHtml) throw new Error('ActivityBoard.rowsHtml absent');
    const now = Date.now();
    const data = {
      items: [
        { kind: 'turn', project: 'genia', label: 'tour en cours', since: new Date(now - 60_000).toISOString(), sinceMs: 60_000 },
        { kind: 'musician-task', project: 'genia', label: 'entraînement <LoRA>', registered: true, sinceMs: 120_000 },
        { kind: 'unregistered', project: 'vuBox', label: 'non inscrit : python train.py', registered: false, sinceMs: 900_000 },
      ],
      waiting: [{ kind: 'pipeline-paused', project: 'genia', label: 'décision attendue' }],
    };
    const html = B.rowsHtml(data, now);
    ok((html.match(/class="ab-row"/g) || []).length === 4, 'une ligne par activité et par décision attendue', html);
    ok(/data-act="turn"[^>]*data-kind="turn"/.test(html) && /data-act="background"[^>]*data-kind="musician-task"/.test(html) && /data-act="waiting"[^>]*data-kind="pipeline-paused"/.test(html),
      'chaque ligne porte son état (tour, fond, attente)', html);
    ok(/data-kind="unregistered"[^>]*data-unregistered="1"/.test(html) && /⚠/.test(html), 'tâche non inscrite marquée', html);
    ok(!/<LoRA>/.test(html) && /&lt;LoRA&gt;/.test(html), 'texte échappé (jamais de balise injectée)', html);
    ok(B.rowsHtml(null, now) === '' && B.rowsHtml({ items: [], waiting: [] }, now) === '', 'rien à montrer : aucune ligne');
  });

  await section('4. Processus long non inscrit : détecté et affiché', () => {
    if (!Activity?.createProcessWatch) throw new Error('createProcessWatch({projects, minAgeMs}) absent');
    const root = makeRoot('net', ['genia']);
    const dir = path.join(root, 'dev', 'genia');
    const now = Date.now();
    const at = (msAgo) => new Date(now - msAgo).toISOString();
    const proc = (pid, ppid, ageMs, cmd, name = 'cmd.exe') => ({ pid, ppid, created: at(ageMs), name, cmd });
    const watch = Activity.createProcessWatch({ projects: [{ name: 'genia', path: dir }], minAgeMs: 60_000 });
    const turn = { project: 'genia', pid: 500, startedAt: at(1_200_000), endedAt: null };
    const processes = [
      proc(500, 4, 1_200_000, 'node dispatch.mjs genia', 'node.exe'),
      proc(600, 500, 900_000, 'python train.py', 'python.exe'),                          // descendant of the turn
      proc(700, 9000, 800_000, `cmd /c ${path.join(dir, 'chaine_video.bat')}`),          // detached through WMI, during the turn
      proc(800, 9000, 86_400_000, `node ${path.join(dir, 'service.js')}`, 'node.exe'),   // there long before the turn
      proc(900, 500, 5_000, 'git status', 'git.exe'),                                    // short-lived
      proc(950, 500, 900_000, 'python recorded.py', 'python.exe'),                       // recorded
      proc(960, 500, 900_000, 'node I:\\orchestrateur\\scripts\\permission-mcp.mjs', 'node.exe'), // orchestrator helper
    ];
    watch.observe({ processes, turns: [turn], registeredPids: [950], now });
    // The turn has ended: its processes are still there.
    const after = watch.observe({ processes: processes.filter(p => p.pid !== 500), turns: [{ ...turn, endedAt: at(0) }], registeredPids: [950], now: now + 30_000 });
    const pids = after.map(x => x.pid).sort((x, y) => x - y);
    ok(pids.includes(600), 'descendant d’un tour, encore vivant après le tour : détecté', after);
    ok(pids.includes(700), 'chaîne détachée par cmd /c pendant le tour (dossier du musicien) : détectée', after);
    ok(!pids.includes(800) && !pids.includes(900) && !pids.includes(950) && !pids.includes(960),
      'ni service antérieur, ni processus court, ni inscrit, ni auxiliaire de l’orchestrateur', pids);
    ok(after.every(x => x.project === 'genia'), 'chaque processus est rattaché à son musicien', after);
    const a = collect(root, { now: now + 30_000, unregistered: after });
    const g = a.byProject.genia;
    ok(g.state === 'background', 'la carte est « actif en fond », pas « au repos »', g);
    ok(g.items.some(i => i.registered === false && /non inscrit/i.test(i.label) && /train\.py/.test(i.label) && i.sinceMs >= 900_000),
      'affiché « non inscrit », avec la commande et sa durée', g.items);
  });

  await section('5. Un seul indicateur, lisible de loin (public/activity-core.js)', () => {
    const src = read('public/activity-core.js');
    if (!src) throw new Error('public/activity-core.js absent');
    const ctx = { console };
    ctx.globalThis = ctx; ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const C = ctx.ActivityCore;
    const turn = C.indicator({ state: 'turn', items: [{}] }, 'live');
    const bg = C.indicator({ state: 'background', items: [{}] }, 'unread');
    const waiting = C.indicator({ state: 'waiting', items: [] }, 'idle');
    const rest = C.indicator({ state: 'rest', items: [] }, 'unread');
    ok(turn.state === 'turn' && bg.state === 'background' && waiting.state === 'waiting' && rest.state === 'rest', 'quatre états distincts', { turn, bg, waiting, rest });
    ok(new Set([turn, bg, waiting, rest].map(x => x.label)).size === 4, 'quatre libellés distincts', [turn.label, bg.label, waiting.label, rest.label]);
    ok(turn.animated === true && bg.animated === true && !rest.animated, 'animé quand actif, fixe au repos', { turn, bg, rest });
    ok(/repos/i.test(rest.label) && !/repos/i.test(`${turn.label} ${bg.label} ${waiting.label}`), '« au repos » seulement sans activité', [rest.label, bg.label]);
    ok(C.indicator({ state: 'rest', items: [] }, 'think').state === 'turn', 'un tour vu en direct prime sur un relevé en retard');
    ok(C.indicator(null, 'input').state === 'waiting', 'une question ouverte n’est jamais « au repos »');
    ok(C.indicator({ state: 'background', items: [{}] }, 'input').state === 'background', 'activité en fond avec question ouverte : reste active');
    ok(/^3 activités en cours/.test(C.counterText(3)) && /^1 activité en cours/.test(C.counterText(1)) && /calme/i.test(C.counterText(0)), 'compteur global de l’en-tête', [C.counterText(3), C.counterText(0)]);
  });

  await section('6. Branché : route, tableau de bord, app Android, consigne des musiciens', () => {
    const server = read('server.js');
    ok(server.includes("'/api/activity'") && server.includes('live-activity.mjs'), 'le serveur sert GET /api/activity par ce module');
    const html = read('public/index.html');
    ok(html.includes('activity-core.js'), 'le tableau de bord charge la règle de l’indicateur');
    ok(html.includes('id="activity-board"'), 'vue globale « Activité en cours »');
    ok(html.includes('id="activity-count"'), 'compteur global dans l’en-tête');
    const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
    ok(walk(path.join(ROOT, 'android', 'app', 'src', 'main')).filter(f => f.endsWith('.kt')).some(f => fs.readFileSync(f, 'utf8').includes('/api/activity')), 'l’app Android lit la même activité');
    ok(/bg\.mjs/.test(read('scripts/dispatch.mjs')), 'la consigne des musiciens impose bg.mjs pour une tâche détachée');
  });
} finally {
  keep.kill();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* still held: left to the OS temp folder */ }
}

console.log(`\n${passed} réussis, ${failed} en échec`);
process.exit(failed ? 1 : 0);
