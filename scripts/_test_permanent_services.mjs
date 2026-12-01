#!/usr/bin/env node
// ============================================================================
// scripts/_test_permanent_services.mjs — a permanent service of a project is a
// service, never « actif en fond »; visible windows stay reported, apart
// ============================================================================
// User report (2026-12-01, verbatim): « Je vois toujours 3 projets en "Actif en
// fond". psyAI, Ayor et Bookhaven. Que sont-ils en train de faire ? » — they were
// permanent services (Ayor's review server, port 8741, in a visible cmd window;
// BookHaven's watchdog, a visible node window; psyAI's server, « processus non
// inscrit »), not work.
//
// Protected (permanent requirement test):
//   1. a service declared in .orchestrateur/pipeline.json (operations.services.
//      <name>.process) is recognised, named, with its port and since when; a
//      declared service with no matching process is listed « arrêté »;
//   2. undeclared, a long process started by the Task Scheduler or listening on
//      a TCP port (it or a descendant) is recognised as a service; a young one,
//      or one that does neither, stays work (« non inscrit »);
//   3. a service never makes its musician active (state rest, not counted by
//      the header counter), it is listed apart (byProject[p].services); a
//      visible window stays reported apart (byProject[p].windows), and a window
//      of real work stays activity;
//   4. the dashboard: one indicator rule ignores services, the services table
//      and the musician's page show them apart (layout: _test_services_apart.mjs);
//   5. `bg.mjs service -- <command>` starts a service WITHOUT a window
//      (Win32_Process Create, ShowWindow 0) and does not record it as work;
//   6. helpers: netstat parsing, declared services parsing, script name;
//   7. the same for the whole fleet (2026-12-01, « Pourquoi Ayor comme service ?
//      Et pourquoi pas Soundhive et vuBox ? »): declared services without a
//      window (soundhive), started by nssm with a relative script or living in
//      another folder (vuBox), declared by port only (proxy listeners ignored),
//      started by `bg.mjs run` (Ayor's review server: a tooling service, not
//      work), the orchestrator's own services (production checkout only); a
//      relative script under another project's folder is never attributed.
//
//   node scripts/_test_permanent_services.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { createProcessWatch, collectActivity, declaredServicesOf, readDeclaredServices, scriptNameOf, serviceRow, SERVICE_MIN_AGE_MS } from './live-activity.mjs';
import { parseListening } from './proc-tree.mjs';
import { serviceCommandLine } from './bg.mjs';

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
// The server entry, named through package.json (a literal would read as a coverage of that file).
const ENTRY = JSON.parse(read('package.json')).main;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-services-'));
const DEV = path.join(TMP, 'Dev');
const now = Date.parse('2026-12-01T08:00:00.000Z');
const ago = (ms) => new Date(now - ms).toISOString();
const H = 3600_000;
const SCHED = 'C:\\WINDOWS\\system32\\svchost.exe -k netsvcs -p -s Schedule';
const projects = ['psyAI', 'Ayor', 'BookHaven', 'Worker'].map(n => ({ name: n, path: path.join(DEV, n) }));
for (const p of projects) fs.mkdirSync(path.join(p.path, '.orchestrateur'), { recursive: true });
fs.writeFileSync(path.join(DEV, 'psyAI', '.orchestrateur', 'pipeline.json'), JSON.stringify({ operations: { services: {
  'psyAI-server': { process: 'scripts/psyai-service.mjs', argv: ['cmd', '/c', 'schtasks', '/Run', '/TN', 'psyAI-server'], check: { url: 'http://127.0.0.1:7789/console' } },
  'psyAI-backup': { process: 'scripts/backup-loop.mjs', port: 7790 },
} } }));

// The machine as seen on 2026-12-01: three services and one real piece of work.
const processes = [
  { pid: 2636, ppid: 900, created: ago(400 * H), name: 'svchost.exe', cmd: SCHED },
  { pid: 53024, ppid: 2636, created: ago(8 * H), name: 'node.exe', cmd: `"C:\\Program Files\\nodejs\\node.exe" "${DEV}\\psyAI\\scripts\\psyai-service.mjs"` },
  { pid: 9296, ppid: 53024, created: ago(8 * H - 1000), name: 'node.exe', cmd: `"C:\\Program Files\\nodejs\\node.exe" ${DEV}\\psyAI\\src\\main.mjs` },
  { pid: 13316, ppid: 2636, created: ago(164 * H), name: 'node.exe', cmd: `"C:\\Program Files\\nodejs\\node.exe" "${DEV}\\BookHaven\\scripts\\bookhaven-watchdog.mjs"` },
  { pid: 21556, ppid: 53356, created: ago(90 * H), name: 'cmd.exe', cmd: `cmd /c "${DEV}\\Ayor\\tools\\serve_review.cmd"` },
  { pid: 56704, ppid: 21556, created: ago(90 * H - 2000), name: 'python.exe', cmd: 'python.exe -u tools\\serve_review.py' },
  // Real work: a training detached by cmd /c during a Worker turn, 2 h old, no port, no scheduler.
  { pid: 7000, ppid: 1, created: ago(2 * H), name: 'python.exe', cmd: `python "${DEV}\\Worker\\train.py"` },
  // A young server (10 min) listening on a port: not yet a service.
  { pid: 7100, ppid: 1, created: ago(10 * 60_000), name: 'node.exe', cmd: `node "${DEV}\\Worker\\dev-server.mjs"` },
];
const windows = [{ pid: 13316, title: 'C:\\Program Files\\nodejs\\node.exe' }, { pid: 21556, title: 'C:\\WINDOWS\\system32\\cmd.exe' }];
const listening = parseListening([
  '  TCP    127.0.0.1:7789         0.0.0.0:0              LISTENING       9296',
  '  TCP    127.0.0.1:8741         0.0.0.0:0              LISTENING       56704',
  '  TCP    100.113.178.120:8741   0.0.0.0:0              LISTENING       56704',
  '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       7100',
  '  TCP    127.0.0.1:50000        127.0.0.1:7789         ESTABLISHED     1234',
].join('\r\n'));
// Turns that were seen: psyAI's restarted its server, Worker's started the training and the dev server.
const turns = [
  { project: 'psyAI', pid: 800, startedAt: ago(8 * H + 60_000), endedAt: ago(8 * H - 60_000) },
  { project: 'Worker', pid: 801, startedAt: ago(3 * H), endedAt: ago(1000) },
];

let found = [];
let activity = null;

try {
  await section('6. Aides : netstat, services déclarés, nom du script', () => {
    ok(JSON.stringify(listening.get(56704)) === '[8741]' && JSON.stringify(listening.get(9296)) === '[7789]' && !listening.has(1234), 'netstat -ano : ports en écoute par pid (doublons fusionnés, connexions ignorées)', [...listening]);
    const d = declaredServicesOf(JSON.parse(fs.readFileSync(path.join(DEV, 'psyAI', '.orchestrateur', 'pipeline.json'), 'utf8')));
    const srv = d.find(x => x.name === 'psyAI-server');
    ok(srv && srv.process === 'scripts/psyai-service.mjs' && srv.port === 7789 && srv.task === 'psyAI-server', 'service déclaré : fragment, port de check.url, tâche planifiée de /TN', d);
    ok(d.find(x => x.name === 'psyAI-backup')?.port === 7790, 'port déclaré explicitement');
    ok(declaredServicesOf(null).length === 0 && declaredServicesOf({ operations: {} }).length === 0, 'sans déclaration : aucun service');
    const all = readDeclaredServices(projects);
    ok(Object.keys(all).join() === 'psyAI', 'lecture des pipeline.json de la flotte : seuls les projets qui déclarent', Object.keys(all));
    ok(scriptNameOf(`cmd /c "${DEV}\\Ayor\\tools\\serve_review.cmd"`) === 'serve_review.cmd' && scriptNameOf('"C:\\Program Files\\nodejs\\node.exe" "I:\\x\\w.mjs"') === 'w.mjs' && scriptNameOf('', 'node.exe') === 'node.exe', 'nom d’un service non déclaré : le script lancé');
  });

  await section('1-2. Le filet reconnaît les services (déclarés ou non) et laisse le travail', () => {
    const watch = createProcessWatch({ projects });
    found = watch.observe({ processes, turns, registeredPids: [], windows, declared: readDeclaredServices(projects), listening, now });
    const of = (pid) => found.find(f => f.pid === pid);
    const psy = of(53024);
    ok(psy?.service?.declared && psy.service.name === 'psyAI-server' && psy.service.port === 7789, 'psyAI : processus du service déclaré « psyAI-server », port 7789', psy);
    const book = of(13316);
    ok(book?.window && book.service && !book.service.declared && book.service.name === 'bookhaven-watchdog.mjs' && /tâche planifiée/.test(book.service.why), 'BookHaven : gardien lancé par une tâche planifiée = service reconnu (fenêtre gardée)', book);
    const ayor = of(21556);
    ok(ayor?.window && ayor.service?.port === 8741 && ayor.service.name === 'serve_review.cmd' && /port 8741/.test(ayor.service.why), 'Ayor : serveur à l’écoute du port 8741 (par son enfant python) = service reconnu', ayor);
    ok(of(7000) && !of(7000).service, 'Worker : un entraînement de 2 h, sans port ni tâche planifiée, reste du travail « non inscrit »', of(7000));
    ok(of(7100) && !of(7100).service, `Worker : un serveur de 10 min (< ${SERVICE_MIN_AGE_MS / 60000} min) reste du travail`, of(7100));
    const stopped = found.find(f => f.project === 'psyAI' && f.service?.name === 'psyAI-backup');
    ok(stopped && stopped.pid === null && stopped.service.state === 'stopped', 'service déclaré sans processus : listé « arrêté »', stopped);
    ok(!found.some(f => f.pid === 9296), 'l’enfant d’un service n’est pas un second élément');
  });

  await section('3. Un service n’est jamais une activité ; services et fenêtres listés à part', () => {
    const root = path.join(TMP, 'root');
    fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
    const config = { projects };
    activity = collectActivity(root, { config, unregistered: found, now, alive: () => false });
    const b = activity.byProject;
    for (const p of ['psyAI', 'Ayor', 'BookHaven']) {
      ok(b[p].state === 'rest' && b[p].items.length === 0 && b[p].headline === 'au repos', `${p} : « au repos », pas « actif en fond »`, b[p]);
      ok(b[p].services.length >= 1, `${p} : son service est listé à part`, b[p].services);
    }
    const psy = b.psyAI.services.find(s => s.name === 'psyAI-server');
    ok(psy.state === 'running' && psy.port === 7789 && psy.declared && psy.sinceMs === 8 * H, 'service : état « en marche », port, depuis quand', psy);
    ok(b.psyAI.services.find(s => s.name === 'psyAI-backup')?.state === 'stopped', 'service déclaré absent : « arrêté »');
    ok(b.Ayor.windows.length === 1 && b.Ayor.windows[0].service === 'serve_review.cmd' && b.BookHaven.windows.length === 1, 'fenêtres visibles des services : toujours signalées, à part', [b.Ayor.windows, b.BookHaven.windows]);
    ok(b.Worker.state === 'background' && b.Worker.items.length === 2, 'Worker : son vrai travail reste « actif en fond »', b.Worker);
    ok(activity.total === 2, 'compteur de l’en-tête : seul le travail compte (2), pas les 3 services', activity.total);
    const row = serviceRow({ project: 'X', pid: null, service: { name: 's', state: 'stopped' } });
    ok(row.state === 'stopped' && row.sinceMs === null && row.pid === null, 'ligne d’un service arrêté : ni pid ni durée');
  });

  await section('4. Tableau de bord : indicateur, volet Activité, carte, page du musicien', () => {
    const ctx = vm.createContext({ globalThis: {} });
    ctx.globalThis = ctx;
    vm.runInContext(read('public/activity-core.js'), ctx);
    vm.runInContext(read('public/activity-board.js'), ctx);
    const C = ctx.ActivityCore, AB = ctx.ActivityBoard;
    const b = activity.byProject;
    ok(C.indicator(b.Ayor, 'idle').state === 'rest' && C.indicator(b.Worker, 'idle').state === 'background', 'indicateur : un musicien qui n’a qu’un service est « au repos »');
    const psy = b.psyAI.services.find(s => s.name === 'psyAI-server');
    ok(C.serviceText(psy) === 'service « psyAI-server » · en marche · port 7789 · depuis 8 h 00', 'texte d’un service : nom, état, port, depuis quand', C.serviceText(psy));
    ok(/arrêté/.test(C.serviceText(b.psyAI.services.find(s => s.name === 'psyAI-backup'))), 'texte d’un service arrêté');
    // Since 0.243.0 (« Il faut une distinction beaucoup plus nette ») the services are shown in
    // their own panel (services-board.js), never in the activity panel nor on a card:
    // scripts/_test_services_apart.mjs protects that layout.
    vm.runInContext(read('public/services-board.js'), ctx);
    const board = ctx.ServicesBoard.tableHtml(activity.services, activity.windows);
    ok(/data-service="serve_review.cmd"/.test(board) && /data-service="psyAI-server"/.test(board) && /data-svc-state="stopped"/.test(board), 'tableau des services du serveur : chaque service, à part', board.slice(0, 400));
    ok(/reconnu, non déclaré/.test(board) && /bg\.mjs service/.test(board), 'service non déclaré signalé comme reconnu ; la fenêtre visible rappelle le lanceur sans fenêtre');
    ok(!/psyAI|Ayor|BookHaven/.test(AB.rowsHtml(activity)), 'les lignes d’activité ne contiennent aucun service');
    ok(ctx.ServicesBoard.tableHtml([], []) === '', 'aucun service : rien');
    const salle = read('public/salle.js');
    ok(/ServicesBoard[\s\S]*tableHtml\([^)]*project: dive\.name/.test(salle), 'la page du musicien montre ses services sous leur propre titre');
  });

  await section('5. bg.mjs service : lancé sans fenêtre, hors registre du travail', () => {
    const line = serviceCommandLine(['cmd', '/c', 'I:\\Dev\\Ayor\\tools\\serve_review.cmd'], 'I:\\Dev\\Ayor');
    ok(line === 'cmd /c cd /d I:\\Dev\\Ayor && cmd /c I:\\Dev\\Ayor\\tools\\serve_review.cmd', 'ligne de commande : dossier du projet puis la commande', line);
    ok(serviceCommandLine(['node', 'a b.mjs'], 'C:\\x y') === 'cmd /c cd /d "C:\\x y" && node "a b.mjs"', 'arguments avec espaces entre guillemets');
    const root = path.join(TMP, 'bgroot');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ projects: [{ name: 'Ayor', path: path.join(DEV, 'Ayor') }] }));
    const log = path.join(TMP, 'launch.ndjson');
    const r = spawnSync(process.execPath, [path.join(HERE, 'bg.mjs'), 'service', '--root', root, '--project', 'Ayor', '--', 'cmd', '/c', 'tools\\serve_review.cmd'],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_BG_LAUNCH_LOG: log, ORCH_TURN_PROJECT: '' } });
    const launched = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    ok(r.status === 0 && launched.length === 1 && launched[0].service === true && launched[0].project === 'Ayor', 'bg.mjs service lance le service du projet', { out: r.stdout + r.stderr, launched });
    ok(!fs.existsSync(path.join(root, 'logs', 'bg-processes')), 'aucune inscription au registre du travail de fond');
    const src = read('scripts/bg.mjs');
    ok(/wmiCreateScript\(line\)/.test(src) && /ShowWindow=\[uint16\]0/.test(read('scripts/no-window.cjs')), 'lancement par Win32_Process Create avec fenêtre cachée (ShowWindow 0)');
    const bad = spawnSync(process.execPath, [path.join(HERE, 'bg.mjs'), 'service', '--root', root, '--project', 'Inconnu', '--', 'x'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_BG_LAUNCH_LOG: log } });
    ok(bad.status === 64, 'musicien inconnu : refus (64)');
    const rule = read('scripts/dispatch.mjs');
    ok(/SERVICE PERMANENT/.test(rule) && /bg\.mjs'\)\}" service -- <commande>/.test(rule) && /operations\.services\.<nom>/.test(rule), 'la consigne des musiciens : un service se lance par bg.mjs service et se déclare');
    ok(/'scripts\/bg\.mjs': Object\.freeze\(\{ count: 1/.test(read('scripts/bg-processes.mjs')), 'le lancement de service est justifié dans NOT_RECORDED (registre des lancements détachés)');
  });

  // User (2026-12-01, verbatim): « Pourquoi Ayor comme service ? Et pourquoi pas Soundhive et vuBox ? »
  // → the same treatment for the whole fleet: every declared permanent service is shown as a
  // service, window or not, whoever started it; Ayor's review server is a tooling service.
  await section('7. Traitement uniforme de la flotte : soundhive, vuBox, Ayor (outillage), port seul, orchestrateur', () => {
    const fleet = ['soundhive', 'vuBox', 'Ayor', 'psyProfile', 'Other', 'orchestrateur', 'orchestrateur-dev'].map(n => ({ name: n, path: path.join(DEV, n) }));
    const decl = {
      soundhive: { 'soundhive-service': { process: 'scripts\\soundhive-service.mjs', port: 4200 }, 'soundhive-server': { process: 'server\\dist\\index.js', port: 4200 } },
      vuBox: { 'vubox-watchdog': { process: 'scripts/vubox-watchdog.mjs' }, 'vubox-server': { process: `I:\\Dev\\vuBox-win\\${ENTRY}`, port: 3001 } },
      Ayor: { 'serve-review': { process: 'tools\\serve_review', port: 8741, tooling: true } },
      psyProfile: { 'psyProfile-server': { check: { url: 'http://127.0.0.1:7788/api/version' } } },
      Other: { 'other-relay': { process: 'scripts/relay.mjs' } },
      orchestrateur: { 'orchestrateur-server': { process: ENTRY, port: 7777, checkout: 'prod' } },
      'orchestrateur-dev': { 'orchestrateur-server': { process: ENTRY, port: 7777, checkout: 'prod' } },
    };
    for (const p of fleet) {
      fs.mkdirSync(path.join(p.path, '.orchestrateur'), { recursive: true });
      fs.writeFileSync(path.join(p.path, '.orchestrateur', 'pipeline.json'), JSON.stringify({ operations: { services: decl[p.name] } }));
    }
    fs.writeFileSync(path.join(DEV, 'orchestrateur-dev', '.orchestrateur-instance.json'), JSON.stringify({ role: 'dev' }));
    const declared = readDeclaredServices(fleet);
    ok(declared.orchestrateur?.length === 1 && !declared['orchestrateur-dev'], 'checkout « prod » : listé pour la production, jamais pour la copie de développement', Object.keys(declared));
    ok(declared.Ayor[0].tooling === true, 'tooling: true lu');
    const D = (n) => path.join(DEV, n);
    const NODE = '"C:\\Program Files\\nodejs\\node.exe"';
    const procs = [
      { pid: 2636, ppid: 900, created: ago(400 * H), name: 'svchost.exe', cmd: SCHED },
      { pid: 6972, ppid: 1808, created: ago(400 * H), name: 'nssm.exe', cmd: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\nssm.exe' },
      // soundhive: scheduled task, no window, supervisor + server.
      { pid: 4512, ppid: 2636, created: ago(190 * H), name: 'node.exe', cmd: `${NODE} "${D('soundhive')}\\scripts\\soundhive-service.mjs"` },
      { pid: 61564, ppid: 4512, created: ago(100 * H), name: 'node.exe', cmd: `${NODE} ${D('soundhive')}\\server\\dist\\index.js` },
      // vuBox: nssm runs a RELATIVE script (cwd unknown); the server lives in another folder.
      { pid: 7852, ppid: 6972, created: ago(190 * H), name: 'node.exe', cmd: `${NODE} scripts\\vubox-watchdog.mjs` },
      { pid: 7792, ppid: 6972, created: ago(190 * H), name: 'node.exe', cmd: `${NODE} supervisor.js` },
      { pid: 59072, ppid: 7792, created: ago(80 * H), name: 'node.exe', cmd: `${NODE} I:\\Dev\\vuBox-win\\${ENTRY}` },
      // Ayor: review server started by `bg.mjs run` (recorded as a task).
      { pid: 59512, ppid: 1, created: ago(3 * H), name: 'node.exe', cmd: `${NODE} "I:\\orch\\scripts\\bg-run.mjs" "I:\\orch" "b-1" "--" "I:\\orch\\scripts\\bg-task.mjs" "--cwd" "${D('Ayor')}" "--" "cmd" "/c" "tools\\serve_review.cmd"` },
      { pid: 53752, ppid: 59512, created: ago(3 * H - 1000), name: 'cmd.exe', cmd: 'cmd /c tools\\serve_review.cmd' },
      { pid: 48148, ppid: 53752, created: ago(3 * H - 2000), name: 'python.exe', cmd: 'python.exe -u tools\\serve_review.py' },
      // psyProfile: declared by its port only; tailscaled also listens on it (a proxy, never the project).
      { pid: 11472, ppid: 1, created: ago(400 * H), name: 'tailscaled.exe', cmd: '"C:\\Program Files\\Tailscale\\tailscaled.exe" /subproc' },
      { pid: 31176, ppid: 2636, created: ago(60 * H), name: 'node.exe', cmd: `${NODE} "${D('psyProfile')}\\scripts\\psyprofile-service.mjs"` },
      { pid: 22028, ppid: 31176, created: ago(60 * H), name: 'node.exe', cmd: `${NODE} ${D('psyProfile')}\\src\\start.mjs` },
      // Other: a relative scripts/relay.mjs run by a turn of ANOTHER project is not Other's service.
      { pid: 900001, ppid: 1, created: ago(2 * H), name: 'node.exe', cmd: `${NODE} "I:\\orch\\scripts\\dispatch.mjs" ${D('soundhive')}` },
      { pid: 900002, ppid: 900001, created: ago(2 * H), name: 'node.exe', cmd: `${NODE} scripts\\relay.mjs` },
      // The production orchestrator's server.
      { pid: 51620, ppid: 1, created: ago(14 * H), name: 'node.exe', cmd: `node "${D('orchestrateur')}\\${ENTRY}"` },
    ];
    const listen = parseListening([
      '  TCP    127.0.0.1:4200   0.0.0.0:0   LISTENING   61564',
      '  TCP    0.0.0.0:3001     0.0.0.0:0   LISTENING   59072',
      '  TCP    127.0.0.1:8741   0.0.0.0:0   LISTENING   48148',
      '  TCP    100.1.2.3:7788   0.0.0.0:0   LISTENING   11472',
      '  TCP    127.0.0.1:7788   0.0.0.0:0   LISTENING   22028',
      '  TCP    0.0.0.0:7777     0.0.0.0:0   LISTENING   51620',
    ].join('\r\n'));
    const watch = createProcessWatch({ projects: fleet });
    const f = watch.observe({ processes: procs, turns: [], registeredPids: [59512], windows: [], declared, listening: listen, now });
    const svc = (p, n) => f.find(x => x.project === p && x.service?.name === n);
    ok(svc('soundhive', 'soundhive-service')?.pid === 4512 && svc('soundhive', 'soundhive-server')?.pid === 61564 && svc('soundhive', 'soundhive-server').service.port === 4200, 'soundhive : superviseur et serveur, sans fenêtre, reconnus', f.filter(x => x.project === 'soundhive'));
    ok(svc('vuBox', 'vubox-watchdog')?.pid === 7852, 'vuBox : gardien lancé par nssm avec un script relatif (aucun dossier dans sa ligne) reconnu', svc('vuBox', 'vubox-watchdog'));
    ok(svc('vuBox', 'vubox-server')?.pid === 59072 && svc('vuBox', 'vubox-server').service.port === 3001, 'vuBox : serveur déclaré par chemin absolu (dossier vuBox-win) reconnu', svc('vuBox', 'vubox-server'));
    const ay = svc('Ayor', 'serve-review');
    ok(ay?.pid === 59512 && ay.service.tooling && ay.service.port === 8741, 'Ayor : serveur des brouillons lancé par bg.mjs run = service d’outillage, port 8741', ay);
    const pp = svc('psyProfile', 'psyProfile-server');
    ok(pp?.pid === 22028 && pp.service.port === 7788, 'déclaration par port seul : le processus qui écoute (le proxy tailscaled écarté)', pp);
    ok(svc('Other', 'other-relay')?.service.state === 'stopped', 'un script relatif lancé sous un dossier d’un autre projet n’est jamais attribué', svc('Other', 'other-relay'));
    ok(svc('orchestrateur', 'orchestrateur-server')?.pid === 51620 && !f.some(x => x.project === 'orchestrateur-dev' && x.service), 'orchestrateur : serveur de production listé ; rien d’« arrêté » pour la copie de développement');
    const unknown = createProcessWatch({ projects: [{ name: 'W', path: D('W') }] }).observe({
      processes: [procs[1], { pid: 5, ppid: 6972, created: ago(3 * H), name: 'node.exe', cmd: `node "${D('W')}\\svc.mjs"` }],
      turns: [{ project: 'W', pid: 4, startedAt: ago(4 * H), endedAt: ago(2 * H) }], windows: [], declared: {}, listening: new Map(), now });
    ok(unknown[0]?.service && /service Windows/.test(unknown[0].service.why), 'non déclaré : un processus lancé par nssm est reconnu comme service', unknown);

    // The task recorded by bg.mjs run for Ayor's server is the service, not « actif en fond ».
    const root = path.join(TMP, 'root7');
    fs.mkdirSync(path.join(root, 'logs', 'bg-processes'), { recursive: true });
    const entry = { id: 'b-20261201T054802-4cbf87', kind: 'musician-task', project: 'Ayor', label: 'serve-review (port 8741)', pid: 59512, since: ago(3 * H), createdAt: ago(3 * H), command: 'cmd /c tools\\serve_review.cmd', state: 'running' };
    fs.writeFileSync(path.join(root, 'logs', 'bg-processes', `${entry.id}.json`), JSON.stringify(entry));
    const work = { ...entry, id: 'b-20261201T060000-aaaaaa', project: 'Ayor', label: 'traduction', pid: 777, command: 'python translate.py' };
    fs.writeFileSync(path.join(root, 'logs', 'bg-processes', `${work.id}.json`), JSON.stringify(work));
    const act = collectActivity(root, { config: { projects: fleet }, unregistered: f, now, alive: ({ pid }) => pid === 59512 || pid === 777 });
    const A = act.byProject.Ayor;
    ok(A.items.length === 1 && A.items[0].id === work.id && A.services.some(s => s.name === 'serve-review' && s.tooling && s.state === 'running'), 'Ayor : la tâche bg.mjs run du serveur devient son service ; une vraie tâche reste du travail', A);
    for (const p of ['soundhive', 'vuBox', 'psyProfile', 'orchestrateur']) ok(act.byProject[p].state === 'rest' && act.byProject[p].services.length >= 1, `${p} : au repos, services listés`, act.byProject[p]);
    const ctx = vm.createContext({});
    ctx.globalThis = ctx;
    vm.runInContext(read('public/activity-core.js'), ctx);
    ok(/^service d’outillage « serve-review » · en marche · port 8741/.test(ctx.ActivityCore.serviceText(A.services.find(s => s.name === 'serve-review'))), 'texte : « service d’outillage »');
    const own = declaredServicesOf(JSON.parse(read('.orchestrateur/pipeline.json')));
    ok(own.some(d => d.name === 'orchestrateur-server' && d.process === ENTRY && d.port === 7777 && d.checkout === 'prod') && own.some(d => d.name === 'orchestrateur-watchdog' && d.checkout === 'prod'), 'l’orchestrateur déclare ses propres services (serveur, gardien), production seulement', own);
    ok(/"tooling": true/.test(read('scripts/dispatch.mjs')), 'la consigne des musiciens mentionne le service d’outillage');
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${passed} ok, ${failed} KO`);
process.exit(failed ? 1 : 0);
