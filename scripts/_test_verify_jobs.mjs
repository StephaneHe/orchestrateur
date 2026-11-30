#!/usr/bin/env node
// ============================================================================
// scripts/_test_verify_jobs.mjs — long verifications run detached: the turn
// ends, the result wakes the musician (or the chef), a green delivery commits
// itself, the queue of heavy verifications is visible (2026-11-24)
// ============================================================================
// User decision (2026-11-24, verbatim): « je retiens tout sauf le changement de
// modèle. a moins preuve du contraire je ne crois pas que d'autres modèles
// fassent du aussi bon travail » — lot 1 « Ne plus attendre en boucle ».
//
// Protected (permanent requirement test):
//   1. launch: argv parsing (command after « -- », closed --wake list, bounded
//      timeout); only a project of config.json, only its checkout or one of
//      its lanes; --commit refused in a lane; the job is recorded `queued` and
//      the runner started detached (recorded launch); a lane turn's launch
//      targets its lane's folder, never the main copy (2026-11-27);
//   2. the runner (real scripts/verify-job.mjs run, real test-process.mjs): a
//      green verification with --commit commits by itself (hooks run), a red
//      one commits nothing, content changed during the run commits nothing;
//      the wake is called with the result in every case (none = not called);
//   3. the wake turn: same session (--resume-session), never queued (busy: the
//      notice goes to its next turn, 2026-11-27), the
//      launching turn's callback, « hors pipeline » only on a project in
//      service; the text gives the outcome, the commit and the output's tail;
//   4. the visible queue: one heavy verification at a time per project, the
//      waiting ones get a position and an expected start / end chained from the
//      median duration of the previous runs; a dead runner shows « interrupted »;
//   5. the end-of-turn rule given to musicians forbids waiting loops and names
//      verify-job.mjs; the dashboard band reads /api/verify-jobs;
//   5e. `cancel <id> [--reason …]` (chef, 2026-11-29): the job ends `cancelled` with
//      its reason, its runner and its command are killed, it is never relaunched
//      d'office (recoverInterrupted ignores it), the band says « annulée ».
//
//   node scripts/_test_verify_jobs.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as V from './verify-job.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let failed = 0, passed = 0;
const ok = (cond, label) => { if (cond) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.log(`  ✗ ${label}`); } };
const section = (t) => console.log(`\n── ${t}`);
const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-jobs-'));
process.env.ORCH_SUITE_LOCK_DIR = path.join(TMP, 'locks');
const root = path.join(TMP, 'orch');
const proj = path.join(TMP, 'projA');
fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
fs.mkdirSync(proj, { recursive: true });
git(proj, 'init', '-q', '-b', 'main');
git(proj, 'config', 'user.email', 'test@example.invalid');
git(proj, 'config', 'user.name', 'test');
fs.writeFileSync(path.join(proj, 'a.txt'), 'un\n');
git(proj, 'add', '-A'); git(proj, 'commit', '-q', '-m', 'init');
fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'chef', cwd: TMP }, { name: 'projA', cwd: proj }] }));

try {
  section('1. lancement');
  const p = V.parseLaunchArgs(['projA', '--label', 'ciblée', '--commit', 'feat: x', '--callback', 'chef', '--', 'npm', 'run', 'verif', '--', '--targeted']);
  ok(!p.error && p.project === 'projA' && p.command === 'npm run verif -- --targeted' && p.commit === 'feat: x' && p.wake === 'musician' && p.callback === 'chef', 'argv lu : projet, commande après « -- », commit, rappel, réveil du musicien par défaut');
  ok(/« -- »/.test(V.parseLaunchArgs(['projA', 'npm', 'test']).error || ''), 'commande sans « -- » refusée');
  ok(V.parseLaunchArgs(['projA', '--wake', 'tout', '--', 'x']).error, '--wake hors de la liste fermée refusé');
  ok(V.parseLaunchArgs(['projA', '--timeout-min', '999', '--', 'x']).error, 'délai au-delà du plafond refusé');

  const launched = [];
  const start = (r, id) => { launched.push(id); return { ok: true, out: 'test' }; };
  ok(V.launchJob(root, { ...p, project: 'inconnu' }, { start }).code === 64, 'projet inconnu de config.json : 64');
  ok(V.launchJob(root, { ...p, project: 'chef' }, { start }).code === 64, 'le chef ne lance pas de vérification');
  ok(V.launchJob(root, { ...p, cwd: TMP }, { start }).code === 64, 'dossier qui n’est ni la copie ni un couloir du projet : 64');
  const lane = path.join(TMP, 'laneA');
  git(proj, 'worktree', 'add', '-q', '-b', 'lane/1/x', lane);
  const inLane = V.launchJob(root, { ...p, cwd: lane }, { start });
  ok(inLane.code === 64 && /couloir/.test(inLane.error), '--commit refusé dans une copie de couloir');
  const laneNoCommit = V.launchJob(root, { ...p, cwd: lane, commit: null }, { start, env: {} });
  ok(laneNoCommit.ok && laneNoCommit.job.lane === true, 'couloir sans --commit : accepté, marqué couloir');
  // Requirement 2026-11-27 (chef): a lane-1 turn's verification without --cwd tested the main copy (lane 0's work).
  const lane1 = path.join(root, 'lanes', 'projA', '1');
  git(proj, 'worktree', 'add', '-q', '-b', 'lane/1/y', lane1);
  const laneEnv = { ORCH_TURN_PROJECT: 'projA', ORCH_TURN_LANE: '1', ORCH_TURN_ID: 'TL' };
  const byLane = V.launchJob(root, { ...p, commit: null }, { start, env: laneEnv });
  ok(byLane.ok && path.resolve(byLane.job.cwd).toLowerCase() === path.resolve(lane1).toLowerCase() && byLane.job.lane === true, 'tour du couloir 1 sans --cwd : la vérification vise le dossier du couloir 1, jamais la copie principale');
  const mainFromLane = V.launchJob(root, { ...p, commit: null, cwd: proj }, { start, env: laneEnv });
  ok(mainFromLane.code === 64 && /couloir 1/.test(mainFromLane.error), 'tour du couloir 1 qui vise la copie principale : refusé (64), la raison nomme le couloir');
  ok(V.launchJob(root, { ...p, commit: null }, { start, env: { ...laneEnv, ORCH_TURN_PROJECT: 'autre' } }).job.cwd.toLowerCase() === path.resolve(proj).toLowerCase(), 'couloir d’un AUTRE projet : sans effet, copie du projet');
  const l = V.launchJob(root, p, { start, env: { ORCH_TURN_PROJECT: 'projA', ORCH_TURN_ID: 'T1' } });
  ok(l.ok && l.job.state === 'queued' && launched.includes(l.job.id) && V.JOB_ID_RE.test(l.job.id), 'tâche inscrite « en file » et lanceur détaché démarré');
  ok(l.job.launcher.project === 'projA' && l.job.launcher.turn === 'T1' && /^fp:/.test(l.job.fingerprint || ''), 'tour lanceur et empreinte du contenu notés');
  const rec = path.join(TMP, 'launch.log');
  V.startRunner(root, 'v-20261124T000000-abcdef', { env: { ORCH_VERIFY_JOB_LAUNCH_LOG: rec } });
  ok(fs.readFileSync(rec, 'utf8').includes('v-20261124T000000-abcdef'), 'doublure de lancement (tests) : rien de réel');
  const src = fs.readFileSync(path.join(HERE, 'verify-job.mjs'), 'utf8');
  // 0.217.0: the real launch goes through THE launch of background processes (recorded,
  // supervised by bg-run.mjs, Win32_Process Create: outside the turn's tree, hidden window).
  const bgSrc = fs.readFileSync(path.join(HERE, 'bg-processes.mjs'), 'utf8');
  ok(/launchDetached\(root, \{\s*kind: 'verify-job'/.test(src.split('export function startRunner')[1] || '') && /wmiCreateScript\(cmd\)/.test(bgSrc.split('export function launchDetached')[1] || ''), 'lanceur réel : lancement unique des processus de fond (Win32_Process Create, hors de l’arbre du tour, fenêtre cachée)');

  section('2. le lanceur détaché (vrai verify-job.mjs run, vrai test-process.mjs)');
  // Green + --commit, real CLI runner, wake none.
  fs.writeFileSync(path.join(proj, 'b.txt'), 'travail\n');
  const g = V.launchJob(root, { ...p, wake: 'none', command: 'node -e "process.exit(0)"' }, { start });
  const run = spawnSync(process.execPath, [path.join(HERE, 'verify-job.mjs'), 'run', g.job.id, '--root', root], { encoding: 'utf8', env: { ...process.env } });
  const gj = V.readJob(root, g.job.id);
  ok(run.status === 0 && gj.state === 'done' && gj.outcome === 'ok', 'verte : tâche terminée, résultat noté');
  ok(gj.commitResult?.ok && git(proj, 'log', '-1', '--format=%s').stdout.trim() === 'feat: x' && git(proj, 'status', '--porcelain').stdout.trim() === '', 'verte + --commit : commit fait par l’orchestrateur, sans tour vivant');
  ok(fs.existsSync(V.jobLog(root, g.job.id)), 'sortie complète gardée');

  const woke = [];
  const wake = async (r, job) => { woke.push(job); return { ok: true, how: 'test' }; };
  // Red: nothing committed.
  fs.writeFileSync(path.join(proj, 'c.txt'), 'rouge\n');
  const r1 = V.launchJob(root, { ...p, command: 'node -e "console.log(\'échec attendu\');process.exit(3)"' }, { start });
  await V.runJob(root, r1.job.id, { lock: (fn) => fn({}), wake });
  const rj = V.readJob(root, r1.job.id);
  ok(rj.outcome === 'ko' && rj.code === 3 && rj.commitResult?.ok === false && git(proj, 'status', '--porcelain').stdout.includes('c.txt'), 'rouge : rien de commité, le travail reste');
  ok(woke.length === 1 && woke[0].outcome === 'ko' && /échec attendu/.test(woke[0].tail), 'rouge : réveil avec le résultat et la fin de la sortie');
  // Content changed during the run: stale, nothing committed.
  const r2 = V.launchJob(root, { ...p, command: 'node -e "require(\'fs\').writeFileSync(\'d.txt\',\'x\')"' }, { start });
  await V.runJob(root, r2.job.id, { lock: (fn) => fn({}), wake });
  const sj = V.readJob(root, r2.job.id);
  ok(sj.outcome === 'ok' && sj.commitResult?.ok === false && /modifié pendant/.test(sj.commitResult.why), 'contenu modifié pendant la vérification : rien de commité (résultat périmé)');
  ok(woke.length === 2, 'réveil aussi quand rien n’est commité');
  ok((await V.runJob(root, r2.job.id, { lock: (fn) => fn({}), wake })).ok === false, 'une tâche déjà faite ne se relance pas');
  // Requirement 2026-11-26 (stale refusal, nobody woken): content changed while the job
  // WAITED (before the command started) is the content tested — committed.
  fs.rmSync(path.join(proj, 'd.txt'), { force: true });
  git(proj, 'add', '-A'); git(proj, 'commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(proj, 'e.txt'), 'travail\n');
  const r3 = V.launchJob(root, { ...p, wake: 'chef', commit: 'feat: attente', command: 'node -e "process.exit(0)"' }, { start });
  fs.writeFileSync(path.join(proj, 'liste.md'), 'liste régénérée pendant l’attente\n');
  const woke3 = [];
  await V.runJob(root, r3.job.id, { lock: (fn) => fn({}), wake: async (r, job) => { woke3.push(job.wake); return { ok: true, how: job.wake }; } });
  const aj = V.readJob(root, r3.job.id);
  ok(aj.commitResult?.ok === true && git(proj, 'status', '--porcelain').stdout.trim() === '', 'changement pendant l’attente du verrou : le contenu testé est celui du départ réel, commit fait');
  ok(woke3.join(',') === 'chef', 'commit fait : seul le destinataire demandé est réveillé');
  // Stale during the run, wake chef: the musician is woken too, with the cause.
  fs.writeFileSync(path.join(proj, 'f.txt'), 'travail\n');
  const r4 = V.launchJob(root, { ...p, wake: 'chef', commit: 'feat: perime', command: 'node -e "require(\'fs\').writeFileSync(\'g.txt\',\'x\')"' }, { start });
  const woke4 = [];
  await V.runJob(root, r4.job.id, { lock: (fn) => fn({}), wake: async (r, job) => { woke4.push(job); return { ok: true, how: job.wake }; } });
  const pj = V.readJob(root, r4.job.id);
  ok(pj.commitResult?.ok === false && woke4.map(j => j.wake).join(',') === 'chef,musician', 'verte mais commit refusé (périmé) : le chef ET le musicien sont réveillés');
  ok(/modifié pendant/.test(V.wakeText(woke4[1])) && /PAS été fait/.test(V.wakeText(woke4[1])) && /retient la file/.test(V.wakeText(woke4[1])), 'le réveil dit la cause et que la copie modifiée retient la file');
  ok(V.wakeTargets({ ...pj, lane: true }).join(',') === 'chef', 'couloir : jamais de réveil en plus (le commit y reste au musicien)');

  section('3. le tour de réveil');
  const text = V.wakeText({ ...gj, logFile: 'x.log' });
  ok(/VÉRIFICATION TERMINÉE/.test(text) && /VERTE/.test(text) && /Commit fait par l’orchestrateur/.test(text) && /ne relance pas/.test(text), 'texte : résultat, commit, consigne de reprise');
  const a1 = V.wakeArgs({ ...gj, callback: 'chef' }, { dispatchPath: 'dispatch.mjs', enforced: false });
  // 2026-11-27 (chef): never queued behind the musician's tasks — busy, the notice goes to its next turn (_test_pending_notices.mjs).
  ok(a1.includes('--resume-session') && !a1.includes('--queue-if-busy') && a1.includes('--pending-notices-only') && a1.join(' ').includes('--callback chef') && a1.includes('--source') && !a1.includes('--hors-pipeline'), 'même session, jamais en file (occupé : avis au prochain tour), rappel du tour lanceur ; hors service : pas de « hors pipeline »');
  ok(V.wakeArgs(gj, { dispatchPath: 'd', enforced: true }).includes('--hors-pipeline'), 'projet en service : tour « hors pipeline » tracé (comme le tour lanceur)');
  ok(V.decideCommit({ commit: 'm', lane: true }, { ok: true, fpBefore: 'a', fpAfter: 'a' }).commit === false, 'jamais de commit dans un couloir');

  section('4. la file visible');
  const now = Date.parse('2026-11-24T10:00:00Z'), iso = (ms) => new Date(ms).toISOString();
  const hist = [10, 20, 30].map((m, i) => ({ id: `h${i}`, project: 'projA', command: 'npm test', state: 'done', outcome: 'ok', durationMs: m * 60_000, endedAt: iso(now - (i + 1) * 3600_000) }));
  const jobs = [...hist,
    { id: 'w2', project: 'projA', command: 'npm test', state: 'waiting', createdAt: iso(now - 60_000) },
    { id: 'run', project: 'projA', command: 'npm test', state: 'running', createdAt: iso(now - 600_000), startedAt: iso(now - 300_000) },
    { id: 'w1', project: 'projA', command: 'npm test', state: 'queued', createdAt: iso(now - 120_000) },
    { id: 'o', project: 'projB', command: 'pytest', state: 'waiting', createdAt: iso(now - 30_000) }];
  ok(V.estimateMs(jobs, { project: 'projA', command: 'npm  test' }) === 20 * 60_000, 'estimation = médiane des dernières durées de la même commande');
  const q = V.queueView(jobs, now);
  const by = Object.fromEntries(q.active.map(j => [j.id, j]));
  ok(by.run.position === 0 && by.w1.position === 1 && by.w2.position === 2, 'par projet : en cours, puis en attente par ordre d’arrivée');
  ok(by.run.expectedEndAt === iso(now + 15 * 60_000) && by.w1.expectedStartAt === by.run.expectedEndAt && by.w2.expectedStartAt === by.w1.expectedEndAt && by.w2.expectedEndAt === iso(now + 55 * 60_000), 'heures prévues enchaînées');
  ok(by.o.position === 0 && by.o.expectedStartAt === iso(now) && by.o.expectedEndAt === null, 'autre projet : sa propre file ; durée inconnue = fin inconnue');
  ok(q.recent.length === 0, 'résultats de plus de 30 min : hors de la bande');
  fs.writeFileSync(V.jobFile(root, 'v-20261124T000009-dead00'), JSON.stringify({ id: 'v-20261124T000009-dead00', project: 'projA', state: 'running', runnerPid: 999999, createdAt: iso(Date.now()) }));
  const dead = V.readJobs(root, { alive: () => false }).find(j => j.id === 'v-20261124T000009-dead00');
  ok(dead.state === 'done' && dead.interrupted && dead.outcome === 'error', 'lanceur mort sans bilan : affiché interrompu');

  section('5. consigne des musiciens et bande du tableau de bord');
  const D = fs.readFileSync(path.join(HERE, 'dispatch.mjs'), 'utf8');
  const s0 = D.indexOf('function backgroundRule('), s1 = D.indexOf('\n}\n', s0) + 2;
  // eslint-disable-next-line no-new-func
  const rule = new Function('path', 'ROOT', 'projectName', `${D.slice(s0, s1)}\nreturn backgroundRule;`)(path, ROOT, 'vuBox')('chef');
  ok(/jamais de boucle d'attente \(sleep, Monitor/.test(rule) && /verify-job\.mjs" launch vuBox/.test(rule) && /TERMINE ton tour/.test(rule) && /--commit/.test(rule), 'règle de fin de tour : pas de boucle, verify-job.mjs, fin du tour, commit automatique');
  const ctx = { globalThis: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'verify-queue.js'), 'utf8'), ctx);
  const VQ = ctx.globalThis.VerifyQueue;
  ok(/en attente \(n° 1\) · début prévu/.test(VQ.rowText(by.w1)) && /fin prévue/.test(VQ.rowText(by.run)), 'bande : en cours, en attente avec position et heure prévue');
  ok(/data-verify="running"/.test(VQ.rowsHtml({ active: [by.run], recent: [] })), 'bande : une ligne par vérification');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  ok(html.includes('id="verify-band"') && html.includes('verify-queue.js'), 'bande présente dans la page');
  ok(/app\.get\('\/api\/verify-jobs'/.test(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')), 'route GET /api/verify-jobs servie');

  section('5b. mode « jamais la complète » du tour transmis à la commande (2026-11-26, 60 min de complète)');
  {
    const seen = [];
    const runCommand = (o) => { seen.push(o.env.ORCH_UNIT_DELIVERY || null); return { ok: true, code: 0, ms: 1, out: '' }; };
    const deps = { lock: (fn) => fn({}), runCommand, wake: async () => ({ ok: true, how: 'test' }) };
    const u = V.launchJob(root, { ...p, commit: null, wake: 'none' }, { start, env: { ORCH_UNIT_DELIVERY: '1' } });
    const n = V.launchJob(root, { ...p, commit: null, wake: 'none' }, { start, env: {} });
    const f = V.launchJob(root, { ...p, commit: null, wake: 'none', full: true }, { start, env: { ORCH_UNIT_DELIVERY: '1' } });
    const saved = process.env.ORCH_UNIT_DELIVERY; delete process.env.ORCH_UNIT_DELIVERY;
    try { for (const j of [u, n, f]) await V.runJob(root, j.job.id, deps); } finally { if (saved !== undefined) process.env.ORCH_UNIT_DELIVERY = saved; }
    ok(u.job.unitDelivery === true && seen[0] === '1', 'tour en mode unitaire : la commande reçoit ORCH_UNIT_DELIVERY=1 (le lanceur détaché n’hérite pas de l’environnement du tour)', JSON.stringify(seen));
    ok(n.job.unitDelivery === false && seen[1] === null, 'tour sans ce mode : rien de posé');
    ok(f.job.unitDelivery === false && seen[2] === null, '--full : jamais le mode unitaire');
  }

  section('5c. vérification tuée (redémarrage) : relancée d’office (défaut du 2026-11-27, v-20261127T072114-1909ed)');
  {
    const BG = await import('./bg-processes.mjs');
    // Kills the runner (grandparent of the command) on its first run only: what the restart did.
    const killer = path.join(TMP, 'kill-runner.cjs');
    fs.writeFileSync(killer, "const fs=require('fs');const j=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));if(!j.relaunches)process.kill(j.runnerPid);\n");
    const k = V.launchJob(root, { ...p, commit: null, wake: 'none', label: 'tuée puis relancée', command: '' }, { start });
    const jobPath = V.jobFile(root, k.job.id);
    V.writeJob(root, { ...V.readJob(root, k.job.id), command: `node "${killer}" "${jobPath}"` });
    const env = { ...process.env, ORCH_BG_SYNC: '1' };
    delete env.ORCH_VERIFY_JOB_LAUNCH_LOG; delete env.ORCH_BG_LAUNCH_LOG;
    const s = V.startRunner(root, k.job.id, { env });
    const kj = V.readJob(root, k.job.id);
    const entries = BG.readEntries(root).filter(e => e.ref === k.job.id);
    const first = entries.find(e => e.id !== kj.bgId), second = entries.find(e => e.id === kj.bgId);
    ok(s.ok !== undefined && kj.relaunches === 1 && kj.interruptions?.length === 1, 'lanceur tué pendant la commande : vérification relancée d’office une fois (même identifiant)', JSON.stringify({ relaunches: kj.relaunches, state: kj.state }));
    ok(kj.state === 'done' && kj.outcome === 'ok', 'la vérification relancée va à son terme et rend son verdict', JSON.stringify({ state: kj.state, outcome: kj.outcome }));
    ok(first?.closure?.quiet === true && /relancée d’office/.test(first?.closure?.cause || '') && second?.state === 'closed' && second?.closure?.outcome === 'ok', 'première inscription close sans bruit (« relancée d’office »), la relance rend compte elle-même');
    // Pure rules: bounded, never a second runner, never a finished job.
    ok(V.relaunchDecision({ state: 'running', relaunches: V.MAX_RELAUNCHES }, { alive: () => false }).relaunch === false, `au plus ${V.MAX_RELAUNCHES} relances d’office`);
    ok(V.relaunchDecision({ state: 'running', runnerPid: 5 }, { alive: () => true }).runnerAlive === true, 'lanceur encore vivant : pas de seconde exécution');
    ok(V.relaunchDecision({ state: 'done' }).relaunch === false, 'vérification terminée : jamais relancée');
    // Dead SUPERVISOR (the safety net of the sweep worker): the same recovery.
    const g2 = V.launchJob(root, { ...p, commit: null, wake: 'none', command: 'node -e "0"' }, { start });
    const e2 = BG.registerProcess(root, { kind: 'verify-job', project: 'projA', label: 'x', ref: g2.job.id, pid: 999999 });
    V.writeJob(root, { ...V.readJob(root, g2.job.id), state: 'running', runnerPid: 999998, bgId: e2.id });
    const relaunched = [];
    const recover = (e, c) => V.recoverInterrupted(root, e, c, { start: (r, id) => { relaunched.push(id); return { ok: true, out: 'test' }; }, alive: () => false });
    const swept = BG.sweepProcesses(root, { alive: () => false, recover }).find(x => x.id === e2.id);
    ok(relaunched.includes(g2.job.id) && /relancée d’office/.test(swept?.recovered || '') && V.readJob(root, g2.job.id).state === 'queued', 'superviseur mort (gardien) : vérification remise en file et relancée');
    ok(BG.KINDS['verify-job'].recover === true && /loadRecover/.test(fs.readFileSync(path.join(HERE, 'sweep-worker.mjs'), 'utf8')), 'le gardien du serveur (travailleur de balayage) applique cette relance');
  }

  section('5d. exécution EN PAUSE dans la copie principale : ses fichiers non commités ne font jamais un faux rouge (défaut du 2026-11-27, 0.219.5)');
  {
    // The paused run of the main checkout (its run.json, as the engine writes it) left a deliberately red test.
    const runId = 'p-20261127T160005-692c51';
    fs.mkdirSync(path.join(root, 'logs', 'runs', runId), { recursive: true });
    fs.writeFileSync(path.join(root, 'logs', 'runs', runId, 'run.json'), JSON.stringify({ run: runId, project: 'projA', pipeline: 'dev', status: 'paused', pausedLimit: 'question', createdAt: '2026-11-27T16:00:05Z' }));
    git(proj, 'add', '-A'); git(proj, 'commit', '-q', '-m', 'avant la pause');
    fs.writeFileSync(path.join(proj, 'rouge.test.mjs'), 'process.exit(1) // test Rouge volontaire de l’exécution en pause\n');
    const check = await V.loadPausedCheck(root, 'projA');
    const atLaunch = V.launchJob(root, { ...p, commit: 'fix: livraison voisine', wake: 'none', command: 'node rouge.test.mjs' }, { start, pausedCheck: check });
    ok(atLaunch.ok === false && atLaunch.code === 75 && atLaunch.error.includes(runId) && /en pause/.test(atLaunch.error) && /rouge\.test\.mjs/.test(atLaunch.error), 'lancement refusé, la raison nomme l’exécution en pause et ses fichiers', JSON.stringify(atLaunch));
    // Launched before the pause (clean then), the run paused while the job waited: refused at its real start.
    const waited = V.launchJob(root, { ...p, commit: 'fix: livraison voisine', wake: 'none', command: 'node rouge.test.mjs' }, { start });
    const ran = [];
    await V.runJob(root, waited.job.id, { lock: (fn) => fn({}), runCommand: (o) => { ran.push(o.command); return { ok: false, code: 1, ms: 1, out: 'rouge' }; }, wake: async () => ({ ok: true, how: 'test' }) });
    const wj = V.readJob(root, waited.job.id);
    ok(!ran.length && wj.outcome === 'refused' && wj.outcome !== 'ko' && wj.why.includes(runId), 'pause survenue pendant l’attente : refusée au départ réel, commande jamais lancée, jamais « rouge »', JSON.stringify({ outcome: wj.outcome, ran }));
    ok(wj.commitResult?.ok === false && /refusée/.test(wj.commitResult.why) && git(proj, 'status', '--porcelain').stdout.includes('rouge.test.mjs'), 'rien de commité : les fichiers de l’exécution en pause restent à elle');
    ok(/NON lancée/.test(V.wakeText({ ...wj, logFile: 'x' })) && /pas un échec de ton travail/.test(V.wakeText({ ...wj, logFile: 'x' })) && V.verifyClosure(wj).outcome === 'refused', 'avis de fin : « refusée », la raison, pas un échec du travail');
    ok(V.pausedRunRefusal({ pausedRun: { run: runId }, dirty: [] }) === null && V.pausedRunRefusal({ pausedRun: null, dirty: ['?? a'] }) === null, 'copie propre, ou aucune exécution en pause : rien n’est refusé');
    const inLaneOk = V.launchJob(root, { ...p, cwd: lane, commit: null, wake: 'none' }, { start, env: {}, pausedCheck: () => 'jamais appelé' });
    ok(inLaneOk.ok === true, 'copie de couloir : non concernée (l’exécution en pause est dans la copie principale)');
    fs.rmSync(path.join(proj, 'rouge.test.mjs'), { force: true });
    fs.rmSync(path.join(root, 'logs', 'runs'), { recursive: true, force: true });
  }

  section('5e. annulation : cancel <id> [--reason …] (proposition retenue par le chef, 2026-11-29)');
  {
    const BG = await import('./bg-processes.mjs');
    ok(V.parseCancelArgs(['v-20261129T000000-abcdef', '--reason', 'mauvaise commande']).reason === 'mauvaise commande' && V.parseCancelArgs([]).error && V.parseCancelArgs(['pas-un-id']).error && V.parseCancelArgs(['v-20261129T000000-abcdef', '--reason']).error, 'argv : identifiant validé, --reason exige une valeur');
    ok(V.cancelJob(root, 'v-20261129T000000-0000aa').code === 2, 'vérification inconnue : refusée (2)');
    // End to end, as the chef would do it from production (outside the job's tree): the real
    // supervisor (bg-run.mjs), the real runner, a command that sleeps 60 s, the real `cancel` CLI.
    const ready = path.join(TMP, 'cancel-ready');
    const c = V.launchJob(root, { ...p, commit: null, wake: 'none', label: 'annulée en cours', command: '' }, { start });
    V.writeJob(root, { ...V.readJob(root, c.job.id), command: `node -e "require('fs').writeFileSync(process.argv[1],'1');setTimeout(()=>{},60000)" "${ready}"` });
    const env = { ...process.env, ORCH_BG_SYNC: '1' };
    delete env.ORCH_VERIFY_JOB_LAUNCH_LOG; delete env.ORCH_BG_LAUNCH_LOG; delete env.ORCH_VERIFY_ROOT;
    const t0 = Date.now();
    // The supervised run in its own process (ORCH_BG_SYNC blocks it until the supervisor ends).
    const starter = spawn(process.execPath, ['--input-type=module', '-e',
      `const V = await import(${JSON.stringify(pathToFileURL(path.join(HERE, 'verify-job.mjs')).href)}); V.startRunner(process.argv[1], process.argv[2], { env: process.env });`, root, c.job.id],
    { env, stdio: 'ignore', windowsHide: true });
    const starterEnd = new Promise((res) => { starter.on('exit', res); starter.on('error', res); });
    for (let i = 0; i < 300 && !fs.existsSync(ready); i++) await new Promise(r => setTimeout(r, 100));
    const cli = spawnSync(process.execPath, [path.join(HERE, 'verify-job.mjs'), 'cancel', c.job.id, '--root', root, '--reason', 'contenu dépassé'],
      { encoding: 'utf8', env: { ...process.env, ORCH_TURN_PROJECT: 'chef' } });
    await Promise.race([starterEnd, new Promise(r => setTimeout(r, 30_000))]);
    const cj = V.readJob(root, c.job.id);
    const entries = BG.readEntries(root).filter(e => e.ref === c.job.id);
    ok(fs.existsSync(ready) && cli.status === 0 && /annulée \(projA\) : contenu dépassé/.test(cli.stdout) && /arrêté \(pid/.test(cli.stdout), 'CLI cancel : code 0, dit l’annulation, la raison et le lanceur arrêté', cli.stdout + cli.stderr);
    ok(cj.cancel?.by === 'chef', 'auteur de l’annulation noté (le tour qui l’a lancée)');
    ok(cj.state === 'done' && cj.outcome === 'cancelled' && cj.cancel?.reason === 'contenu dépassé' && cj.cancel?.state === 'running' && /annulée : contenu dépassé/.test(cj.why), 'tâche terminée « annulée », raison et état au moment de l’annulation tracés', JSON.stringify({ state: cj.state, outcome: cj.outcome, cancel: cj.cancel }));
    ok(cj.cancel?.killed?.includes(cj.runnerPid) && Date.now() - t0 < 50_000, 'lanceur tué (et sa commande, qui sinon dormait 60 s)', JSON.stringify(cj.cancel?.killed));
    ok(!cj.relaunches && entries.length === 1 && entries[0].state === 'closed' && entries[0].closure?.quiet === true && /annulée/.test(entries[0].closure?.cause || ''), 'jamais relancée d’office : une seule inscription, close sans bruit (« annulée »)', JSON.stringify(entries.map(e => e.closure)));
    // Pure rules: recoverInterrupted (supervisor or sweep) ignores a cancelled job.
    const started = [];
    const again = V.recoverInterrupted(root, { id: cj.bgId, ref: cj.id }, { cause: 'test' }, { start: (r, id) => { started.push(id); return { ok: true }; }, alive: () => false });
    ok(!started.length && again?.quiet === true && V.readJob(root, cj.id).outcome === 'cancelled', 'recoverInterrupted : aucune relance, l’annulation reste');
    ok(V.relaunchDecision({ state: 'running', outcome: 'cancelled' }, { alive: () => false }).relaunch === false, 'règle de relance : une vérification annulée n’est jamais relancée');
    ok(V.cancelJob(root, cj.id).code === 3, 'déjà terminée : rien à annuler (3)');
    ok((await V.runJob(root, cj.id, { lock: (fn) => fn({}), wake: async () => ({ ok: true, how: 'test' }) })).ok === false, 'le lanceur ne reprend jamais une vérification annulée');
    // Queued, runner not started yet: closed, nothing to kill; a later runner refuses it.
    const q2 = V.launchJob(root, { ...p, commit: null, wake: 'none', command: 'node -e "0"' }, { start });
    const killedCalls = [];
    const qr = V.cancelJob(root, q2.job.id, { reason: '', by: 'chef', kill: (pid) => { killedCalls.push(pid); return [pid]; } });
    ok(qr.ok && !killedCalls.length && qr.job.cancel.by === 'chef' && qr.job.cancel.reason === 'sans raison donnée', 'en file, sans lanceur : close, rien à tuer, auteur et « sans raison donnée » notés');
    // A recorded runner pid is killed only when alive, with the time it was known to be ours.
    const w3 = V.launchJob(root, { ...p, commit: null, wake: 'none', command: 'node -e "0"' }, { start });
    V.writeJob(root, { ...V.readJob(root, w3.job.id), state: 'waiting', runnerPid: 4242, runnerSince: '2026-11-29T01:00:00.000Z' });
    const calls = [];
    V.cancelJob(root, w3.job.id, { alive: () => true, kill: (pid, o) => { calls.push([pid, o.notAfter]); return [pid]; } });
    ok(calls.length === 1 && calls[0][0] === 4242 && calls[0][1] === Date.parse('2026-11-29T01:00:00.000Z'), 'pid tué seulement s’il est vivant, borné à l’heure où il était le nôtre (pid réutilisé jamais touché)');
    ok(/ANNULÉE/.test(V.wakeText({ ...cj, logFile: 'x' })) && V.jobCode(cj) === null, 'texte : « ANNULÉE », aucun code d’échec');
    const ctx2 = { globalThis: {} };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'verify-queue.js'), 'utf8'), ctx2);
    ok(/annulée à .* · contenu dépassé/.test(ctx2.globalThis.VerifyQueue.rowText(cj)), 'bande du tableau de bord : « annulée » et la raison');
  }

  section('6. projet décrit avec « path » seul (config.json réel : aucun champ cwd)');
  const root2 = path.join(TMP, 'orch-path');
  fs.mkdirSync(path.join(root2, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(root2, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'chef', path: TMP }, { name: 'projA', path: proj }] }));
  let pathOnly, thrown = null;
  try { pathOnly = V.launchJob(root2, p, { start }); } catch (e) { thrown = e; }
  ok(!thrown && pathOnly?.ok === true && path.resolve(pathOnly.job.cwd).toLowerCase() === path.resolve(proj).toLowerCase(), 'launch d’un projet qui n’a que « path » : accepté, dossier = path (jamais un plantage sur cwd)', thrown ? String(thrown.message) : JSON.stringify(pathOnly));
} finally {
  for (const w of [path.join(TMP, 'laneA'), path.join(root, 'lanes', 'projA', '1')]) { try { git(proj, 'worktree', 'remove', '--force', w); } catch { /* gone */ } }
  fs.rmSync(TMP, { recursive: true, force: true });
}

// 0.227.1 — the automatic commit never records a nested git repository (an agent worktree under
// the checkout became a gitlink in 0.226.2; the release copy could not match the tag's tree).
{
  console.log('\n── commit d’office : jamais un dépôt git imbriqué (0.227.1)');
  ok(V.nestedRepos(':000000 160000 0000000000000000000000000000000000000000 994aedc16e72f938179a733ee18d9b3a174b9a5b A\t.claude/worktrees/activity\n:000000 100644 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 A\ta.txt').join() === '.claude/worktrees/activity', 'nestedRepos : seul le lien 160000 est relevé');
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-jobs-nested-'));
  const g = (cwd, ...a) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8', windowsHide: true });
  try {
    g(R, 'init', '-q'); fs.writeFileSync(path.join(R, 'a.txt'), 'a\n'); g(R, 'add', '-A'); g(R, 'commit', '-q', '-m', 'a');
    const sub = path.join(R, 'wt', 'x');
    fs.mkdirSync(sub, { recursive: true });
    g(sub, 'init', '-q'); fs.writeFileSync(path.join(sub, 'b.txt'), 'b\n'); g(sub, 'add', '-A'); g(sub, 'commit', '-q', '-m', 'b');
    fs.writeFileSync(path.join(R, 'a.txt'), 'a2\n');
    const before = g(R, 'rev-parse', 'HEAD').stdout.trim();
    const c = V.commitWork({ cwd: R, commit: 'x' });
    ok(c.ok === false && /dépôt git imbriqué/.test(c.why) && /wt\/x/.test(c.why), `dépôt imbriqué : commit refusé, chemin nommé (${c.why})`);
    ok(g(R, 'rev-parse', 'HEAD').stdout.trim() === before, 'aucun commit fait');
    fs.writeFileSync(path.join(R, '.gitignore'), 'wt/\n');
    g(R, 'reset', '-q', '--', 'wt/x');
    const c2 = V.commitWork({ cwd: R, commit: 'y' });
    ok(c2.ok === true && !/wt\/x/.test(g(R, 'ls-tree', '-r', 'HEAD').stdout), 'dépôt imbriqué ignoré : le commit passe, sans lui');
  } finally { fs.rmSync(R, { recursive: true, force: true }); }
}

console.log(`\n${passed} OK, ${failed} KO`);
process.exit(failed ? 1 : 0);
