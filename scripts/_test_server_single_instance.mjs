#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_single_instance.mjs — never two production servers (0.195.0)
// ============================================================================
//
// User request (2026-11-22, « 1. oui »), after up to 8 `node server.js` ran
// together (the watchdog relaunched a server that was only slow to start, and
// restart-orchestrateur.mjs killed only the process LISTENING on 7777): « Le
// gardien n'empile jamais les serveurs. Il y a toujours au plus un server.js
// de la prod : un démarrage lent (port pas encore ouvert, battement récent ou
// journal de démarrage qui avance) est attendu, pas doublé. Une relance arrête
// d'abord tout ancien server.js de cette racine (arbre de processus), puis
// vérifie qu'il est mort avant d'en lancer un autre. Journal clair de chaque
// décision. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. instance lock: a second claim is refused while the holder lives; a dead
//      holder's lock, or a pid reused by a later process, is taken over;
//   2. the REAL server.js exits at once, listening on nothing, when another
//      live server of its root holds the lock;
//   3. the watchdog's decision: a slow start (young instance, journal that
//      moves, fresh heartbeat) is waited for; the incident replayed (a server
//      booting for 4 min, probes DOWN every 10 s) never restarts; restart only
//      when nothing of the root lives or an instance never served for long;
//      unreadable process list ⇒ never a blind restart; every decision has a
//      reason (logged by the watchdog);
//   4. the REAL restart script (copy with its port rewritten, fake slow
//      servers): it stops EVERY server of the root — the lock holder still
//      booting and an old one without lock — checks they are dead, then starts
//      ONE; a new server still starting after the wait ⇒ exit 5, left running,
//      no second launch; afterwards exactly one server of the root runs;
//   5. only this root: a bare « node server.js » or another checkout's
//      server.js is never taken for it.
//
//   node scripts/_test_server_single_instance.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import {
  claimServerLock, readServerLock, releaseServerLock, markServerPhase, isServerCmdOf, serverProcessesOf,
  watchdogDecision, WATCH, instancesOfRoot, pidAlive,
} from './server-instance.mjs';
import { freePort } from './_regression_sandbox.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, label, extra) => { if (c) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${extra !== undefined ? `\n      ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); } };
const section = (t) => console.log(`\n${t}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms, step = 250) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; };
const killTree = (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
const toKill = [];
const cleanup = [];

try {
  section('1. Verrou d’instance');
  const A = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-single-'));
  cleanup.push(() => fs.rmSync(A, { recursive: true, force: true }));
  const holder = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
  toKill.push(holder.pid);
  await sleep(300);
  const c1 = claimServerLock(A, { pid: holder.pid });
  ok(c1.ok && readServerLock(A)?.pid === holder.pid, 'premier serveur : verrou pris (phase « booting »)');
  const c2 = claimServerLock(A, { pid: process.pid });
  ok(!c2.ok && c2.holder.pid === holder.pid, 'second serveur de la même racine : refusé tant que le premier vit', c2);
  ok(markServerPhase(A, 'listening', { pid: holder.pid }) && readServerLock(A).phase === 'listening', 'la phase « listening » est notée par le détenteur');
  ok(!markServerPhase(A, 'listening', { pid: process.pid }), 'un autre processus ne touche pas au verrou');
  killTree(holder.pid);
  await until(() => !pidAlive(holder.pid), 10_000);
  const c3 = claimServerLock(A, { pid: process.pid });
  ok(c3.ok && c3.tookOver?.pid === holder.pid, 'détenteur mort : verrou repris, et c’est dit', c3);
  releaseServerLock(A);
  ok(!fs.existsSync(path.join(A, 'logs', 'server.lock')), 'verrou rendu à la sortie');
  // A live process that merely reuses a dead holder's pid: it started AFTER the lock was taken.
  fs.mkdirSync(path.join(A, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(A, 'logs', 'server.lock'), JSON.stringify({ pid: process.pid, since: '2020-01-01T00:00:00Z', phase: 'listening' }));
  const c4 = claimServerLock(A, { pid: 4242424 });
  ok(c4.ok, 'pid réutilisé par un processus plus récent : pas le détenteur, verrou repris');

  section('2. Le VRAI server.js s’arrête aussitôt si un serveur de sa racine vit');
  fs.mkdirSync(path.join(ROOT, '.regress'), { recursive: true });
  const B = fs.mkdtempSync(path.join(ROOT, '.regress', 'single-server-'));
  // Junctions are removed one by one (rmdir, never recursive); the folder is deleted only once none is left,
  // otherwise a recursive delete would empty the real scripts/ of the checkout.
  cleanup.push(() => {
    const J = ['scripts', 'src', 'public', 'data', 'templates'];
    for (const j of J) spawnSync('cmd', ['/c', 'rmdir', path.join(B, j)], { stdio: 'ignore' });
    if (J.some(j => { try { fs.lstatSync(path.join(B, j)); return true; } catch { return false; } })) { console.log(`  ! jonctions restantes dans ${B} : dossier laissé`); return; }
    fs.rmSync(B, { recursive: true, force: true });
  });
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(B, 'server.js'));
  fs.copyFileSync(path.join(ROOT, 'ssh-server.js'), path.join(B, 'ssh-server.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(B, 'package.json'));
  for (const j of ['scripts', 'src', 'public', 'data', 'templates']) spawnSync('cmd', ['/c', 'mklink', '/J', path.join(B, j), path.join(ROOT, j)], { stdio: 'ignore' });
  fs.mkdirSync(path.join(B, 'logs'), { recursive: true });
  const liveHolder = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
  toKill.push(liveHolder.pid);
  await sleep(300);
  fs.writeFileSync(path.join(B, 'logs', 'server.lock'), JSON.stringify({ pid: liveHolder.pid, since: new Date().toISOString(), phase: 'booting' }));
  const t0 = Date.now();
  const second = spawnSync(process.execPath, ['server.js'], { cwd: B, encoding: 'utf8', timeout: 120_000, windowsHide: true, env: { ...process.env, ORCH_DOC_PORT: '0', ORCH_REGRESS_LIVE: '0' } });
  ok(second.status === 0 && /instance refusée/.test(second.stderr) && new RegExp(`pid=${liveHolder.pid}`).test(second.stderr),
    `second server.js : sortie 0 en ${Math.round((Date.now() - t0) / 1000)} s, « instance refusée » en nommant le détenteur`, (second.stderr || '').slice(-400));
  const crash = fs.existsSync(path.join(B, 'logs', 'server-crash.log')) ? fs.readFileSync(path.join(B, 'logs', 'server-crash.log'), 'utf8') : '';
  ok(!/==== boot|exit code=/.test(crash), 'aucune ligne « boot » ni « exit » dans server-crash.log (le gardien y lit la vie du serveur en place)');
  ok(readServerLock(B)?.pid === liveHolder.pid, 'le verrou du serveur en place est intact');
  const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(srvSrc.indexOf('claimServerLock(__dirname)') > 0 && srvSrc.indexOf('claimServerLock(__dirname)') < srvSrc.indexOf('==== boot pid='), 'server.js prend le verrou avant toute autre chose');

  section('3. Décision du gardien : un démarrage lent est attendu, jamais doublé');
  const now = Date.parse('2026-11-22T21:00:00Z');
  const inst = (agoMs, pid = 100) => [{ pid, startMs: now - agoMs, why: ['verrou'] }];
  const d = (o) => watchdogDecision({ probe: 'down', consecDown: 5, now, ...o });
  ok(d({ instances: inst(70_000) }).action === 'wait' && /démarrage lent/.test(d({ instances: inst(70_000) }).reason), 'port pas encore ouvert depuis 70 s : on attend (« démarrage lent »)');
  ok(d({ instances: inst(15 * 60_000), progressAge: 30_000 }).action === 'wait', 'démarrage de 15 min dont le journal avance : on attend');
  ok(d({ instances: inst(15 * 60_000), heartbeatAge: 20_000 }).action === 'wait', 'battement récent : on attend');
  ok(d({ instances: inst(15 * 60_000), progressAge: 10 * 60_000 }).action === 'restart', 'instance de 15 min, journal immobile depuis 10 min : relance (arrêt d’abord)');
  ok(d({ instances: inst(45 * 60_000), progressAge: 1000 }).action === 'restart', 'au-delà de 30 min sans jamais servir : relance même si le journal bouge');
  ok(d({ instances: [] }).action === 'restart' && /aucun server\.js/.test(d({ instances: [] }).reason), 'aucun server.js de la racine : relance');
  ok(d({ instances: null }).action === 'wait', 'liste des processus illisible : jamais de relance à l’aveugle');
  ok(watchdogDecision({ probe: 'down', consecDown: 1, instances: [], now }).action === 'wait', 'une seule sonde ratée : on attend');
  ok(watchdogDecision({ probe: 'slow', consecSlow: 30, heartbeatAge: 30_000, now }).action === 'wait', 'figé mais battement récent : on attend');
  ok(watchdogDecision({ probe: 'slow', consecSlow: WATCH.SLOW_TO_RESTART, heartbeatAge: null, now }).action === 'restart', 'figé 3 min sans battement : relance');
  ok(watchdogDecision({ probe: 'up', now }).action === 'none', 'le serveur répond : rien');
  // The incident replayed: a server takes 4 min to bind; one probe every 10 s.
  const boot = now - 5_000;
  let restarts = 0;
  for (let t = 0, down = 0; t < 240_000; t += 10_000) {
    down++;
    const r = watchdogDecision({ probe: 'down', consecDown: down, now: now + t, instances: [{ pid: 7, startMs: boot }], progressAge: 20_000 });
    if (r.action === 'restart') restarts++;
    if (!r.reason) restarts += 100;
  }
  ok(restarts === 0, 'rejeu de l’incident : un serveur qui met 4 min à ouvrir son port n’est jamais doublé (chaque décision a sa raison)');
  const wd = fs.readFileSync(path.join(ROOT, 'scripts', 'server-watchdog.mjs'), 'utf8');
  ok(/watchdogDecision\(/.test(wd) && /instancesOfRoot\(ROOT, PORT\)/.test(wd) && /log\(`\$\{what\} → /.test(wd), 'le gardien décide par watchdogDecision, sur les instances de SA racine, et journalise chaque décision');
  ok(/5: 'new server still starting — waited for, not doubled'/.test(wd), 'le gardien comprend la sortie 5 du redémarrage (démarrage en cours) et ne relance pas');

  section('4. Le VRAI script de redémarrage : tout arrêter, vérifier, n’en lancer qu’un');
  const C = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-restart-'));
  cleanup.push(() => { if (process.env.KEEP_TMP) console.log('kept', C); else fs.rmSync(C, { recursive: true, force: true }); });
  const port = await freePort();
  fs.mkdirSync(path.join(C, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(C, 'logs'), { recursive: true });
  for (const f of ['server-instance.mjs', 'process-identity.mjs', 'no-window.cjs']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(C, 'scripts', f));
  const restartSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'restart-orchestrateur.mjs'), 'utf8').replace(/const PORT = 7777;/, `const PORT = ${port};`);
  ok(!/7777/.test(restartSrc.replace(/\/\/.*$/gm, '')), 'copie du script : port réécrit, 7777 absent');
  fs.writeFileSync(path.join(C, 'scripts', 'restart-orchestrateur.mjs'), restartSrc);
  // Fake server: takes the lock (unless FAKE_NO_LOCK, like an old server), binds after FAKE_BOOT_MS.
  fs.writeFileSync(path.join(C, 'server.js'), `import http from 'node:http'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { claimServerLock, markServerPhase } from './scripts/server-instance.mjs';
const dir = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.FAKE_NO_LOCK) { const c = claimServerLock(dir); if (!c.ok) { process.stderr.write('instance refusée'); process.exit(0); } }
setTimeout(() => http.createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1', () => markServerPhase(dir, 'listening')), Number(process.env.FAKE_BOOT_MS) || 0);
setInterval(() => {}, 1e6);
`);
  const startFake = (env) => { const c = spawn(process.execPath, [path.join(C, 'server.js')], { cwd: C, env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true, detached: true }); c.unref(); toKill.push(c.pid); return c.pid; };
  // The incident: an old server without lock + a server still booting (holds the lock, port not bound).
  const old = startFake({ FAKE_NO_LOCK: '1', FAKE_BOOT_MS: '600000' });
  await sleep(800);
  const booting = startFake({ FAKE_BOOT_MS: '600000' });
  await until(() => readServerLock(C)?.pid === booting, 15_000);
  const before = instancesOfRoot(C, port);
  ok(before && before.some(i => i.pid === old) && before.some(i => i.pid === booting), `deux server.js de la racine vus : l’ancien sans verrou (ligne de commande) et celui qui démarre (verrou)`, before);
  const r1 = spawnSync(process.execPath, [path.join(C, 'scripts', 'restart-orchestrateur.mjs')], { cwd: C, encoding: 'utf8', timeout: 180_000, windowsHide: true, env: { ...process.env, FAKE_BOOT_MS: '500', ORCH_RESTART_UP_WAIT_MS: '20000' } });
  const out1 = `${r1.stdout}\n${r1.stderr}`;
  ok(r1.status === 0, `redémarrage : sortie 0`, out1.slice(-600));
  ok(!pidAlive(old) && !pidAlive(booting), 'les deux anciens sont morts (arbre arrêté, mort vérifiée)');
  ok(/stopped and verified dead: /.test(out1) && new RegExp(`pid ${booting} \\(verrou`).test(out1), 'journal : chaque instance trouvée avec sa raison, puis « arrêtées et vérifiées mortes »', out1.slice(0, 600));
  const after = instancesOfRoot(C, port);
  ok(after && after.length === 1 && after[0].pid !== old && after[0].pid !== booting, `un seul server.js de la racine ensuite (pid ${after?.map(i => i.pid)})`, after);
  after?.forEach(i => toKill.push(i.pid));
  ok((await fetch(`http://127.0.0.1:${port}/`).then(r => r.status).catch(() => 0)) === 200, 'il répond');
  ok(isServerCmdOf(spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${after?.[0]?.pid}").CommandLine`], { encoding: 'utf8' }).stdout, C), 'lancé avec le chemin absolu de server.js (reconnaissable ensuite)');
  // A new server slower than the wait: left running, exit 5, never a second one.
  const r2 = spawnSync(process.execPath, [path.join(C, 'scripts', 'restart-orchestrateur.mjs')], { cwd: C, encoding: 'utf8', timeout: 180_000, windowsHide: true, env: { ...process.env, FAKE_BOOT_MS: '600000', ORCH_RESTART_UP_WAIT_MS: '4000' } });
  const out2 = `${r2.stdout}\n${r2.stderr}`;
  ok(r2.status === 5 && /still starting .* NOT launching another/.test(out2), 'serveur neuf encore en démarrage après l’attente : sortie 5, laissé tourner, aucun second lancement', out2.slice(-500));
  const slow = instancesOfRoot(C, port);
  ok(slow && slow.length === 1 && pidAlive(slow[0].pid), 'toujours exactement un server.js de la racine', slow);
  slow?.forEach(i => toKill.push(i.pid));
  // --no-kill with a live instance: never a second one.
  const r3 = spawnSync(process.execPath, [path.join(C, 'scripts', 'restart-orchestrateur.mjs'), '--no-kill'], { cwd: C, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  ok(r3.status === 0 && /not launching a second one/.test(r3.stdout) && (instancesOfRoot(C, port) || []).length === 1, '--no-kill avec un serveur vivant : rien n’est lancé');

  section('5. Seulement cette racine');
  const procs = [
    { pid: 1, startMs: 1, cmd: 'node server.js' },
    { pid: 2, startMs: 2, cmd: '"C:\\Program Files\\nodejs\\node.exe" "I:\\orchestrateur\\server.js"' },
    { pid: 3, startMs: 3, cmd: 'node I:/Dev/orchestrateur-dev/server.js' },
    { pid: 4, startMs: 4, cmd: 'node I:\\orchestrateur\\scripts\\server-watchdog.mjs' },
    { pid: 5, startMs: 5, cmd: 'node I:\\orchestrateur\\server.js.bak' },
  ];
  const mine = serverProcessesOf({ root: 'I:\\orchestrateur', procs, lock: null, listeners: [] });
  ok(mine.map(i => i.pid).join() === '2', 'prod : seulement « I:\\orchestrateur\\server.js » (ni « node server.js » nu, ni la dev, ni le gardien, ni un autre fichier)', mine);
  ok(serverProcessesOf({ root: 'I:\\orchestrateur', procs, lock: { pid: 1, since: new Date(10).toISOString() }, listeners: [] }).some(i => i.pid === 1 && i.why.includes('verrou')), 'un « node server.js » nu est reconnu par le verrou de la racine');
  ok(serverProcessesOf({ root: 'I:\\orchestrateur', procs, lock: null, listeners: [1] }).some(i => i.pid === 1 && i.why.includes('port')), 'ou parce qu’il tient le port du tableau de bord');
} finally {
  for (const pid of toKill) if (pidAlive(pid)) killTree(pid);
  await sleep(500);
  for (const c of cleanup) { try { c(); } catch { /* best effort */ } }
}

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
