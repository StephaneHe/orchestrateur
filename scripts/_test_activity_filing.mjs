#!/usr/bin/env node
// ============================================================================
// scripts/_test_activity_filing.mjs — every running process is shown, filed
// under its real owner and named for what it is
// ============================================================================
// User requests (2026-12-16, verbatim): « Je vois des process qui tournent
// depuis plus de 60h, comment c'est possible ? », then: « Quelle correction ?
// Je veux voir tout ce qui tourne ».
//
// Protected (permanent requirement test), on the situation met in production,
// where Windows reused the pid of an old turn for an unrelated process:
//   1. nothing shown before disappears from /api/activity;
//   2. the user's own Windows Terminal (opened from explorer.exe) is shown with
//      its duration as a terminal opened by the user, under no musician, and is
//      not counted as a musician's work;
//   3. a server running a script of another project is filed under that project
//      (declared absolute path, or the folder its command line names), never
//      under the musician whose old turn had the parent's pid.
//   4. a process that only cites a declared service's script is not that service:
//      it stays under its musician, and the service shows the state of the real
//      server;
//   5. a declared server listening on its declared port is shown as that service,
//      running, whatever the form of its command line (program path with a space
//      and no quotes, unlisted program, launcher that is itself a script);
//   6. citing the script inside a command passed as text (bash -c, powershell
//      -Command, node -e) or after -m / --check is not running it: the process
//      stays visible under its musician and the service is not shown running;
//   7. one line per process tree, on the real server: nothing doubled beside a
//      running service, no line for a short command of a live turn, and an
//      ancestor that only cites the script is never taken for the server;
//   8. a launcher of a relative script is up when its child listens on the port;
//   9. the scan walks no extra ancestors for processes naming no declared script.
//
//   node scripts/_test_activity_filing.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { collectActivity, createProcessWatch, declaredServicesOf } from './live-activity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-filing-'));
const dirOf = (n) => path.join(TMP, 'dev', n);
const projects = ['chef', 'orchestrateur-dev', 'psyAI', 'vuBox'].map(n => ({ name: n, path: dirOf(n) }));
const root = path.join(TMP, 'root');
fs.mkdirSync(path.join(root, 'logs'), { recursive: true });

const H = 3600_000;
const now = Date.parse('2026-12-16T14:00:00.000Z');
const ago = (ms) => new Date(now - ms).toISOString();
const proc = (pid, ppid, ageMs, name, cmd) => ({ pid, ppid, created: ago(ageMs), name, cmd });

const declared = {
  psyAI: declaredServicesOf({ operations: { services: { 'psyAI-server': { process: 'scripts/psyai-service.mjs', port: 7789 } } } }),
  vuBox: declaredServicesOf({ operations: { services: { 'vubox-server': { process: path.join(dirOf('vuBox-win'), 'vubox-main.js'), port: 3001 } } } }),
};
// Old turns whose pids Windows gave to other processes afterwards.
const turns = [
  { project: 'orchestrateur-dev', pid: 32776, startedAt: ago(240 * H), endedAt: null },
  { project: 'chef', pid: 5556, startedAt: ago(330 * H), endedAt: null },
  { project: 'chef', pid: 9872, startedAt: ago(290 * H), endedAt: null },
];
const processes = [
  proc(15928, 15724, 180 * H, 'explorer.exe', 'C:\\WINDOWS\\Explorer.EXE'),
  proc(32776, 15928, 65 * H, 'WindowsTerminal.exe', '"C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe"'),
  proc(32480, 32776, 65 * H, 'OpenConsole.exe', '"C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\OpenConsole.exe" --headless'),
  proc(37820, 32776, 65 * H, 'powershell.exe', 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'),
  proc(2860, 4, 181 * H, 'svchost.exe', 'C:\\WINDOWS\\system32\\svchost.exe -k netsvcs -p -s Schedule'),
  proc(5556, 2860, 180 * H, 'node.exe', `node "${path.join(dirOf('psyAI'), 'scripts', 'psyai-service.mjs')}"`),
  proc(10204, 5556, 179 * H, 'node.exe', `node ${path.join(dirOf('psyAI'), 'src', 'main.mjs')}`),
  proc(9872, 4, 180 * H, 'nssm.exe', 'C:\\tools\\nssm.exe'),
  proc(5896, 9872, 165 * H, 'node.exe', `node ${path.join(dirOf('vuBox-win'), 'vubox-main.js')}`),
];

const watch = createProcessWatch({ projects });
// Two passes, as the server does every minute: the second one reads the remembered attributions.
const pass = (at) => watch.observe({ processes, turns: [], declared, listening: new Map([[10204, [7789]]]), now: at });
watch.observe({ processes: [], turns, now: now - H });
pass(now - 60_000);
const found = pass(now);
const a = collectActivity(root, { config: { projects }, unregistered: found, now, alive: () => false });
const itemOf = (pid) => a.items.find(i => i.pid === pid);
const svcOf = (pid) => a.services.find(s => s.pid === pid);

try {
  console.log('\n── 1. Rien ne disparaît');
  for (const pid of [32480, 37820, 10204, 5896]) ok(!!(itemOf(pid) || svcOf(pid)), `processus ${pid} toujours affiché`, found);

  console.log('\n── 2. Le terminal de l’utilisateur');
  for (const pid of [32480, 37820]) {
    const it = itemOf(pid);
    ok(it?.kind === 'user-terminal' && !it.project, `${pid} : terminal de l’utilisateur, sous aucun musicien`, it);
    ok(/terminal/i.test(it?.label || '') && /ouvert par toi/i.test(it.label) && it.sinceMs === 65 * H, `${pid} : nommé pour ce qu’il est, avec sa durée`, it);
  }
  ok(a.byProject['orchestrateur-dev'].state === 'rest' && !('null' in a.byProject), 'orchestrateur-dev au repos, aucun musicien fictif', Object.keys(a.byProject));
  ok(a.total === 0, 'le terminal n’est pas compté comme travail d’un musicien', { total: a.total, items: a.items });
  const ctx = vm.createContext({ URL });
  ctx.globalThis = ctx;
  for (const f of ['public/activity-core.js', 'public/activity-board.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx);
  const html = ctx.ActivityBoard.rowsHtml(a, now);
  ok((html.match(/data-kind="user-terminal"/g) || []).length === 2 && /ouvert par toi/.test(html) && /65 h 00/.test(html) && !/orchestrateur-dev/.test(html),
    'le volet montre les deux processus du terminal avec leur durée', html);

  console.log('\n── 3. Les services chez leur projet');
  ok(svcOf(10204)?.project === 'psyAI' && svcOf(10204).port === 7789, 'psyAI\\src\\main.mjs est un service de psyAI', svcOf(10204));
  ok(svcOf(5896)?.project === 'vuBox' && svcOf(5896).name === 'vubox-server' && svcOf(5896).declared, 'vuBox-win\\vubox-main.js est le service déclaré de vuBox', svcOf(5896));
  ok(a.services.every(s => s.project !== 'chef'), 'aucun service rangé sous chef', a.services);
  ok(svcOf(5556)?.project === 'psyAI' && svcOf(5556).name === 'psyAI-server', 'le service déclaré de psyAI reste listé', a.services);
  ok(a.services.filter(s => s.project === 'vuBox').length === 1, 'le serveur de vuBox n’est listé qu’une fois', a.services);

  console.log('\n── 4. Citer le script d’un service n’est pas l’exécuter');
  const script = path.join(dirOf('vuBox-win'), 'vubox-web.js'); // a name no repository file has (perimeter map)
  const citing = { vuBox: declaredServicesOf({ operations: { services: { 'vubox-server': { process: script, port: 3001 } } } }) };
  // A chef turn leaves behind a watcher whose argument is vuBox's script; it comes first in the table.
  const turn = proc(700, 4, 100 * H, 'claude.exe', 'claude.exe -p');
  const watcher = proc(701, 700, 95 * H, 'python.exe', `python watch.py ${script}`);
  const server = proc(702, 4, 90 * H, 'node.exe', `node ${script}`);
  const chefTurn = { project: 'chef', pid: 700, startedAt: ago(100 * H), endedAt: null };
  const scenario = (running) => {
    const w = createProcessWatch({ projects });
    w.observe({ processes: [turn, watcher], turns: [chefTurn], declared: citing, now: now - 92 * H });
    const res = w.observe({ processes: [watcher, ...running], turns: [{ ...chefTurn, endedAt: ago(91 * H) }], declared: citing,
      listening: new Map(running.map(p => [p.pid, [3001]])), now });
    return collectActivity(root, { config: { projects }, unregistered: res, now, alive: () => false });
  };
  const up = scenario([server]);
  const left = up.items.find(i => i.pid === 701);
  ok(left?.project === 'chef' && left.registered === false && !up.services.some(s => s.pid === 701),
    'le reste du tour de chef reste un processus non inscrit sous chef', { items: up.items, services: up.services });
  const real = up.services.find(s => s.pid === 702);
  ok(real?.project === 'vuBox' && real.name === 'vubox-server' && real.state === 'running' && up.services.length === 1,
    'le vrai serveur est listé comme vubox-server de vuBox', up.services);
  const down = scenario([]);
  ok(down.services.length === 1 && down.services[0].state === 'stopped' && down.items.some(i => i.pid === 701 && i.project === 'chef'),
    'vrai serveur arrêté : vubox-server est annoncé arrêté, le reste de chef reste affiché', { items: down.items, services: down.services });

  console.log('\n── 5. Un serveur déclaré qui écoute son port est toujours affiché');
  const web = dirOf('vuBox');
  const entry = 'src/vubox-entry.ts';
  const forms = [
    ['chemin du programme avec espace, sans guillemets', script, 'node.exe', `C:\\Program Files\\nodejs\\node.exe ${script}`],
    ['programme non listé', script, 'myrunner.exe', `I:\\tools\\myrunner.exe ${script}`],
    ['lanceur qui est lui-même un script', entry, 'node.exe', `node ${path.join(web, 'node_modules', 'nodemon', 'bin', 'nodemon.js')} ${entry}`],
  ];
  for (const [what, fragment, name, cmd] of forms) {
    const decl = { vuBox: declaredServicesOf({ operations: { services: { 'vubox-server': { process: fragment, port: 3001 } } } }) };
    const srv = proc(710, 4, 90 * H, name, cmd);
    const res = createProcessWatch({ projects }).observe({ processes: [srv], turns: [], declared: decl, listening: new Map([[710, [3001]]]), now });
    const view = collectActivity(root, { config: { projects }, unregistered: res, now, alive: () => false });
    const rows = view.services.filter(s => s.name === 'vubox-server');
    ok(rows.length === 1 && rows[0].state === 'running' && rows[0].pid === 710 && rows[0].project === 'vuBox',
      `${what} : vubox-server en marche, jamais annoncé arrêté`, view.services);
  }

  console.log('\n── 6. Citer le script dans une commande en texte n’est pas l’exécuter');
  const citations = [
    ['bash.exe', `bash -c "tail -f ${script}"`],
    ['bash.exe', `bash -c "python watch.py ${script}"`],
    ['powershell.exe', `powershell.exe -Command "Get-Content -Wait ${script}"`],
    ['node.exe', `node -e "watch('${script}')"`],
    ['python.exe', `python -m watcher ${script}`],
    ['node.exe', `node --check ${script}`],
  ];
  // What a chef turn leaves behind once it has ended, with no server listening on the port.
  const leftover = (p) => {
    const w = createProcessWatch({ projects });
    w.observe({ processes: [turn, p], turns: [chefTurn], declared: citing, now: now - 92 * H });
    const res = w.observe({ processes: [p], turns: [{ ...chefTurn, endedAt: ago(91 * H) }], declared: citing, listening: new Map(), now });
    return collectActivity(root, { config: { projects }, unregistered: res, now, alive: () => false });
  };
  for (const [name, cmd] of citations) {
    const view = leftover(proc(701, 700, 95 * H, name, cmd));
    const it = view.items.find(i => i.pid === 701);
    ok(it?.project === 'chef' && it.registered === false && view.services.length === 1 && view.services[0].state === 'stopped',
      `${cmd.split(script).join('<script>')} : reste sous chef, vubox-server arrêté`, { items: view.items, services: view.services });
  }
  // The legitimate counterpart: a shell that really runs the script from its text command.
  const launcher = leftover(proc(701, 700, 95 * H, 'cmd.exe', `cmd.exe /c "node ${script} >> journal.log"`));
  ok(launcher.services.length === 1 && launcher.services[0].state === 'running' && launcher.services[0].pid === 701,
    'cmd /c "node <script> >> journal" reste reconnu comme le service', { items: launcher.items, services: launcher.services });
  for (const [name, cmd] of [
    ['node.exe', `node -pe "read('${script}')"`],
    ['node.exe', `node --eval="read('${script}')"`],
    ['powershell.exe', `powershell "Get-Content ${script}"`],
    ['powershell.exe', `powershell -NoProfile -ExecutionPolicy Bypass Get-Content ${script}`],
  ]) {
    const view = leftover(proc(701, 700, 95 * H, name, cmd));
    ok(view.items.some(i => i.pid === 701 && i.project === 'chef') && view.services.length === 1 && view.services[0].state === 'stopped',
      `${cmd.split(script).join('<script>')} : reste sous chef, vubox-server arrêté`, { items: view.items, services: view.services });
  }
  for (const cmd of [`powershell -File ${script}`, `powershell "node ${script}"`]) {
    const view = leftover(proc(701, 700, 95 * H, 'powershell.exe', cmd));
    ok(view.services.length === 1 && view.services[0].state === 'running' && view.services[0].pid === 701,
      `${cmd.split(script).join('<script>')} : exécute le script`, { items: view.items, services: view.services });
  }

  console.log('\n── 7. Une seule ligne par arbre, sur le vrai serveur');
  // A chef turn still alive or ended, the processes given, and who listens on the port.
  const tree = (table, listener, { live = false } = {}) => {
    const w = createProcessWatch({ projects });
    w.observe({ processes: [turn, ...table], turns: [chefTurn], declared: citing, now: now - 92 * H });
    const res = w.observe({ processes: live ? [turn, ...table] : table, turns: [live ? chefTurn : { ...chefTurn, endedAt: ago(91 * H) }],
      declared: citing, listening: new Map(listener ? [[listener, [3001]]] : []), now });
    return collectActivity(root, { config: { projects }, unregistered: res, now, alive: () => false });
  };
  const pidsOf = (view) => [...view.items.map(i => i.pid), ...view.services.map(s => s.pid)].sort((x, y) => x - y);
  const tail = `bash -c "tail -f ${script}"`;
  const twins = tree([proc(801, 700, 95 * H, 'bash.exe', tail), proc(802, 801, 95 * H, 'bash.exe', tail)], null);
  ok(twins.items.map(i => i.pid).join() === '801', 'bash et son bash enfant : une seule ligne', twins.items);
  const child = tree([proc(801, 4, 90 * H, 'node.exe', `node ${script}`),
    proc(802, 801, 80 * H, 'powershell.exe', `powershell -Command "Get-Content -Wait ${script}"`)], 801);
  ok(pidsOf(child).join() === '801', 'enfant qui cite, sous le serveur affiché : aucune ligne de plus', { items: child.items, services: child.services });
  const started = tree([proc(801, 4, 90 * H, 'cmd.exe', `cmd.exe /c start "web" /wait node ${script}`),
    proc(802, 801, 90 * H, 'node.exe', `node ${script}`)], 802);
  ok(pidsOf(started).join() === '802' && started.byProject.vuBox.state === 'rest', 'lanceur du service affiché : aucune ligne de plus', { items: started.items, services: started.services });
  for (const [name, cmd] of [['bash.exe', tail], ['node.exe', `node --check ${script}`]]) {
    const view = tree([proc(801, 4, 90 * H, 'node.exe', `node ${script}`), proc(802, 700, 5000, name, cmd)], 801, { live: true });
    ok(!view.items.some(i => i.pid === 802), `${name}, commande de 5 s d’un tour en cours : pas de ligne non inscrite`, view.items);
  }
  const editor = tree([proc(801, 4, 50 * H, 'Code.exe', `Code.exe ${script}`), proc(802, 801, 10 * H, 'node.exe', `node ${script}`)], 802);
  ok(editor.services.length === 1 && editor.services[0].pid === 802, 'le service est montré sur le serveur, pas sur l’éditeur parent', editor.services);

  console.log('\n── 8. Lanceur d’un script relatif : l’enfant écoute le port');
  const rel = 'src/vubox-serve.ts';
  const relDecl = { vuBox: declaredServicesOf({ operations: { services: { 'vubox-server': { process: rel, port: 3001 } } } }) };
  for (const [what, name, cmd, childCmd] of [
    ['cmd /c cd puis npx tsx', 'cmd.exe', `cmd.exe /c "cd /d ${web} && npx tsx ${rel}"`, `node tsx.mjs ${rel}`],
    ['nodemon', 'node.exe', `node ${path.join(web, 'node_modules', 'nodemon', 'bin', 'nodemon.js')} ${rel}`, `node ${rel}`],
    ['programme non listé', 'myrunner.exe', `${path.join(web, 'myrunner.exe')} ${rel}`, `node ${rel}`],
  ]) {
    const table = [proc(901, 4, 90 * H, name, cmd), proc(902, 901, 90 * H, 'node.exe', childCmd)];
    const res = createProcessWatch({ projects }).observe({ processes: table, turns: [], declared: relDecl, listening: new Map([[902, [3001]]]), now });
    const view = collectActivity(root, { config: { projects }, unregistered: res, now, alive: () => false });
    ok(view.services.length === 1 && view.services[0].state === 'running' && view.services[0].project === 'vuBox' && view.items.length === 0,
      `${what} : vubox-server en marche, une seule ligne`, { items: view.items, services: view.services });
  }

  console.log('\n── 9. Coût du balayage');
  // Reads of `created` stand for ancestor walks, without a stopwatch.
  const readsWith = (count) => {
    let reads = 0; // local counter fed by the getters below
    const table = Array.from({ length: 50 }, (_, i) => {
      const { created, ...rest } = proc(1000 + i, i ? 999 + i : 4, H, 'node.exe', `node other-${i}.js`);
      return Object.defineProperty(rest, 'created', { enumerable: true, get: () => { reads++; return created; } });
    });
    const decl = Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, relDecl.vuBox]));
    createProcessWatch({ projects }).observe({ processes: table, turns: [], declared: decl, listening: new Map(), now });
    return reads;
  };
  const one = readsWith(1), many = readsWith(25);
  ok(many === one, 'le nombre de services déclarés n’ajoute aucune remontée d’ancêtres', { one, many });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} vérifications passées, ${failed} en échec`);
process.exit(failed ? 1 : 0);
