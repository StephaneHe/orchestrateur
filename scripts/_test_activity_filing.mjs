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
//      server.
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
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} vérifications passées, ${failed} en échec`);
process.exit(failed ? 1 : 0);
