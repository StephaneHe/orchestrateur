#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_queue_drain.mjs — a musician's queue uses every free lane
// (0.178.0)
// ============================================================================
// User request (2026-11-13, verbatim): « Il faudrait que fable 5.2 se penche sur
// la mise en parallele des process au sein d'un meme musicien, s'il peut
// l'ameliorer, et introduire la notion d'essaim d'agents si ce n'est pas deja le
// cas. Il faut toujours garder les pipelines, et les modeles assignes, et les
// respecter, tout comme les prompts a toutes les étapes. »
//
// Defect found by the study: the server looked at the MAIN checkout only. A
// task queued while both lanes were busy waited for the main checkout to end,
// even with the worktree lane free; the end of a worktree lane's task drained
// nothing; one entry left per result.
//
// 1. Pure rules (scripts/lane-capacity.mjs): which lanes are free, may this
//    queue entry start now (affinity, paused run, pipelines outside lanes,
//    task that must run alone, launches not visible yet).
// 2. The server and dispatch.mjs really use them (static check of the wiring).
// 3. End to end on a PRIVATE instance of the real server.js (own port, own
//    fixtures, fake claude): with the main checkout BUSY the whole time, three
//    queued tasks run in the worktree lane, each started by the end of the
//    previous one; then two lanes free ⇒ two queued tasks run at the same time;
//    a dispatch.mjs that found no lane is queued, never spawned again at once;
//    (2026-11-27) a head waiting for the busy lane 0 no longer holds an entry
//    without an imposed lane once lane 1 is freed (here by an interruption).
// 4. This repository's release check has room to finish (the pilot's lane
//    integrations all stopped on a 25-minute default).
//
//   node scripts/_test_lane_queue_drain.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { laneCapacity, headRoom, capacityText, isLaneEnd, runLane, nextRunnable, canOvertake } from './lane-capacity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d ? `\n      ${String(d).slice(0, 900)}` : ''}`); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const keeper = () => spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });

console.log('── 1. Pure rules: free lanes, and whether the head of the queue may start');
{
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lanecap-'));
  const logs = path.join(T, 'logs'), P = path.join(T, 'p'), N = path.join(T, 'nogit');
  for (const d of [logs, path.join(P, '.git'), N]) fs.mkdirSync(d, { recursive: true });
  const config = { conductor: 'chef', defaults: {}, projects: [{ name: 'chef', path: T }, { name: 'p', path: P }, { name: 'nogit', path: N }, { name: 'one', path: P, maxParallel: 1 }] };
  const proj = (n) => config.projects.find(p => p.name === n);
  const k0 = keeper(), k1 = keeper();
  try {
    let cap = laneCapacity({ logsDir: logs, config, project: proj('p') });
    ok(cap.laned && cap.max === 2 && cap.free.join() === '0,1' && !cap.busy.length, `projet git, défaut 2 couloirs, tous libres : ${capacityText(cap)}`);
    ok(!laneCapacity({ logsDir: logs, config, project: proj('nogit') }).laned, 'projet sans dépôt : pas de couloirs (règle d’avant)');
    ok(!laneCapacity({ logsDir: logs, config, project: proj('one') }).laned, 'maxParallel 1 : pas de couloirs (règle d’avant)');
    ok(!laneCapacity({ logsDir: logs, config, project: proj('chef') }).laned, 'le chef : pas de couloirs (son pool)');
    fs.writeFileSync(path.join(logs, 'p.turnlock'), JSON.stringify({ pid: k0.pid }));
    cap = laneCapacity({ logsDir: logs, config, project: proj('p') });
    ok(cap.free.join() === '1' && cap.busy.join() === '0', `copie principale occupée, couloir 1 libre : ${capacityText(cap)}`);
    ok(headRoom({ prompt: 'x' }, cap).ok && headRoom({ prompt: 'x' }, cap).lanes.join() === '1', 'tâche ordinaire : peut partir dans le couloir 1 alors que la copie principale travaille');
    ok(!headRoom({ prompt: 'x' }, cap, { pipelineBound: true, pipelineLanes: false }).ok, 'exécution de pipeline d’un projet hors couloirs : attend la copie principale');
    ok(headRoom({ prompt: 'x' }, cap, { pipelineBound: true, pipelineLanes: true }).ok, 'exécution de pipeline d’un projet en couloirs : part dans le couloir libre');
    ok(!headRoom({ prompt: 'x', lane: 0 }, cap).ok && headRoom({ prompt: 'x', lane: 1 }, cap).ok, 'réponse à une tâche (--lane) : seulement son couloir');
    ok(!headRoom({ prompt: 'x', pipelineResume: 'p-20261113T000000-abcdef' }, cap, { runLane: 0 }).ok && headRoom({ prompt: 'x', pipelineResume: 'p-20261113T000000-abcdef' }, cap, { runLane: 1 }).ok, 'reprise d’une exécution : seulement le couloir de cette exécution');
    ok(!headRoom({ prompt: 'x', exclusive: { rule: 'machine-state' } }, cap).ok, 'tâche à lancer seule : attend tous les couloirs');
    ok(headRoom({ prompt: 'x', exclusive: { rule: 'port' } }, cap).ok, 'tâche retenue pour une ressource : un couloir libre suffit (la ressource est redécidée au lancement)');
    ok(!headRoom({ prompt: 'x', secondModel: 'm' }, cap).ok, 'mode double hors pipeline : attend la copie principale');
    ok(!headRoom({ prompt: 'x' }, cap, { pending: 1 }).ok, 'couloir libre déjà promis à une tâche lancée à l’instant : la suivante attend');
    ok(!headRoom({ prompt: 'x', sameTask: true }, cap).ok, 'suite de la même tâche : sa copie (principale) est occupée');
    fs.mkdirSync(path.join(logs, 'lanes', 'p'), { recursive: true });
    fs.writeFileSync(path.join(logs, 'lanes', 'p', '1.task.json'), JSON.stringify({ task: 't', state: 'input' }));
    cap = laneCapacity({ logsDir: logs, config, project: proj('p') });
    ok(cap.reserved.join() === '1' && !headRoom({ prompt: 'x' }, cap).ok, 'couloir qui attend une réponse : jamais donné à une autre tâche');
    ok(headRoom({ prompt: 'x', sameTask: true }, cap).ok, '…mais la réponse à sa question y va');
    fs.rmSync(path.join(logs, 'lanes', 'p', '1.task.json'));
    fs.writeFileSync(path.join(logs, 'lanes', 'p', '1.turnlock'), JSON.stringify({ pid: k1.pid }));
    cap = laneCapacity({ logsDir: logs, config, project: proj('p') });
    ok(!cap.free.length && !headRoom({ prompt: 'x' }, cap).ok, `deux couloirs occupés : la file attend (${capacityText(cap)})`);
    fs.writeFileSync(path.join(logs, 'p.turnlock'), JSON.stringify({ pid: 4194300 }));
    ok(laneCapacity({ logsDir: logs, config, project: proj('p') }).free.join() === '0', 'verrou d’un processus mort : couloir libre');
    ok(laneCapacity({ logsDir: logs, config, project: proj('p'), lane0Busy: true }).free.length === 0, 'processus de la copie principale encore vivant après son résultat : copie principale occupée');
    ok(isLaneEnd({ type: 'system', subtype: 'lane_task', lane: 1, turnEnd: 'done' }) && !isLaneEnd({ type: 'system', subtype: 'lane_task', lane: 1, state: 'running' }) && !isLaneEnd({ type: 'result' }), 'fin de tâche de couloir reconnue (jamais son départ)');
    ok(isLaneEnd({ type: 'system', subtype: 'lane_task', lane: 1, state: 'interrupted' }) && !isLaneEnd({ type: 'system', subtype: 'lane_task', lane: 0, state: 'interrupted' }), 'tâche de couloir interrompue (récupération, libération) : son couloir est libre, la file est drainée (2026-11-27)');
    {
      // Requirement 2026-11-27: an entry that imposes nothing passes a head that waits for a busy lane.
      const room = (e) => headRoom(e, { laned: true, max: 2, free: [1], busy: [0], reserved: [] });
      ok(nextRunnable([{ lane: 0 }, { prompt: 'x' }], room) === 1, 'tête qui attend le couloir 0 occupé : l’entrée sans couloir imposé derrière elle part dans le couloir 1');
      ok(nextRunnable([{ lane: 0 }, { sameTask: true }, { lane: 0 }], room) === -1, 'une entrée qui impose un couloir, la même tâche ou la même session ne double jamais');
      ok(nextRunnable([{ prompt: 'a', heldBy: { kind: 'paused-run' } }, { prompt: 'b' }], room, { headBlocked: true }) === 1 && nextRunnable([{ prompt: 'a' }, { prompt: 'b' }], room) === 0, 'tête retenue : l’entrée libre suivante part ; tête qui peut partir : ordre gardé');
      ok(nextRunnable([{ prompt: 'a' }, { prompt: 'b' }], () => null) === 0 && nextRunnable([{ prompt: 'a' }, { prompt: 'b' }], () => null, { headBlocked: true }) === -1, 'musicien sans couloirs : règle d’avant (rien ne double)');
      ok(!canOvertake({ heldBy: {} }) && !canOvertake({ pipelineResume: 'p' }) && canOvertake({ prompt: 'x' }), 'seule une entrée qui n’impose rien peut doubler');
    }
    ok(runLane(logs, '../x') === null && runLane(logs, 'p-20261113T000000-abcdef') === null, 'exécution inconnue ou identifiant invalide : couloir inconnu');
  } finally { k0.kill(); k1.kill(); fs.rmSync(T, { recursive: true, force: true }); }
}

console.log('\n── 2. Wiring: the server and dispatch.mjs use these rules');
{
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const fn = (name) => { const i = srv.indexOf(`function ${name}(`); return i === -1 ? '' : srv.slice(i, srv.indexOf('\nfunction ', i + 10)); };
  ok(/laneRoom\(name, q\[0\]\)/.test(fn('drainAttempt')) && /room \? !room\.ok : dispatchPidAlive\(name\)/.test(fn('drainAttempt')), 'drainAttempt : « occupé » = aucun couloir pour la tête (sinon la règle d’avant)');
  ok(/setTimeout\(\(\) => drainQueue\(name, reason\), LANE_CHAIN_MS\)/.test(fn('drainAttempt')), 'drainAttempt : la tête suivante est regardée aussitôt (plusieurs couloirs libres, plusieurs tâches)');
  ok(/laneRoom\(name, q\[0\]\)/.test(fn('sweepQueues')), 'balayage de secours : même règle');
  ok(/overtakerIndex\(name, q, headHeld\)/.test(fn('drainAttempt')) && /overtakerIndex\(name, q, headHeld\)/.test(fn('sweepQueues')) && /LaneCapacity\.nextRunnable\(/.test(fn('overtakerIndex')), 'vidange et balayage : une tête bloquée laisse partir l’entrée libre suivante (nextRunnable)');
  ok(/LaneCapacity\.isLaneEnd\(ev\)[^\n]*drainQueue\(name, 'lane-end'\)/.test(srv), 'la fin d’une tâche de couloir draine la file');
  ok(/const noLane = req\.body\?\.noLane === true;/.test(srv) && /entry\.heldBy \|\| noLane\)/.test(srv), '/api/dispatch : une tâche sans couloir (constat de dispatch.mjs) va en file, jamais relancée aussitôt');
  ok(/postQueueIfBusy\(got\.rule \? \{\} : \{ noLane: true \}\)/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8')), 'dispatch.mjs le dit au serveur');
}

console.log('\n── 3. End to end (private server instance): the queue runs in the free lane while the main checkout works');
process.env.ORCH_QUEUE_SWEEP_MS = '3600000';       // no safety sweep: only the events under test drain
process.env.ORCH_LANE_LAUNCH_GRACE_MS = '1500';
process.env.ORCH_LANE_CHAIN_MS = '400';
process.env.ORCH_SWARM_SWEEP_MS = '3600000';
const { startSandbox } = await import('./_regression_sandbox.mjs');
const sb = await startSandbox({ worktree: true }, 'lane-queue');
const H = { 'X-Orchestrator-Token': sb.token, 'Content-Type': 'application/json' };
const api = (p, opts = {}) => fetch(sb.url + p, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
const logs = path.join(sb.root, 'logs');
const P = 'kappa';
const dir = path.join(sb.root, 'projects', P);
const keep0 = keeper();
let keep1 = keeper();
const events = (file) => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const lane1Log = path.join(logs, 'lanes', P, '1.jsonl'), mainLog = path.join(logs, `${P}.jsonl`);
const startedIn = (file, texts) => events(file).filter(e => e.type === 'user_prompt' && texts.some(t => String(e.text || '').includes(t))).map(e => ({ text: texts.find(t => e.text.includes(t)), at: Date.parse(e.timestamp) }));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(300); } return false; };
const queue = async () => (await (await api(`/api/queue/${P}`)).json()).entries || [];
const post = async (body) => { const d = await api('/api/dispatch', { method: 'POST', body: JSON.stringify({ project: P, queueIfBusy: true, ...body }) }); return { status: d.status, ...(await d.json()) }; };
const laneEnd = () => fs.appendFileSync(mainLog, JSON.stringify({ type: 'system', subtype: 'lane_task', lane: 1, task: 't-recette', turnEnd: 'done', state: 'done', outcome: 'nothing', timestamp: new Date().toISOString() }) + '\n');
try {
  fs.writeFileSync(path.join(dir, 'README.md'), '# kappa\n');
  g(dir, 'init', '-q', '-b', 'master'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  const st = await (await api(`/api/lanes/${P}`)).json();
  ok(st.maxParallel === 2, `${P} : 2 couloirs`, JSON.stringify(st).slice(0, 300));
  // Both lanes busy: the main checkout (lock + process) and the worktree lane.
  fs.mkdirSync(path.join(logs, 'lanes', P), { recursive: true });
  fs.writeFileSync(path.join(logs, `${P}.turnlock`), JSON.stringify({ pid: keep0.pid, turn: 't-principal' }));
  fs.writeFileSync(path.join(logs, `${P}.pid`), String(keep0.pid));
  fs.writeFileSync(path.join(logs, 'lanes', P, '1.turnlock'), JSON.stringify({ pid: keep1.pid, turn: 't-couloir' }));
  const A = ['FILE-COULOIR-A', 'FILE-COULOIR-B', 'FILE-COULOIR-C'];
  for (const t of A) { const r = await post({ prompt: t, source: 'chef' }); ok(r.status === 202 && r.queued === true, `« ${t} » : deux couloirs occupés, mise en file`, JSON.stringify(r)); }
  await sleep(2500);
  ok(!startedIn(lane1Log, A).length && !startedIn(mainLog, A).length && (await queue()).length === 3, 'rien ne part tant qu’aucun couloir n’est libre');

  // The worktree lane ends its task; the main checkout keeps working.
  keep1.kill(); await sleep(300);
  try { fs.rmSync(path.join(logs, 'lanes', P, '1.turnlock'), { force: true }); } catch {}
  laneEnd();
  const all = await until(() => startedIn(lane1Log, A).length === 3, 120_000);
  const order = startedIn(lane1Log, A).map(s => s.text).join(' › ');
  ok(all && order === A.join(' › '), `copie principale toujours occupée : les trois tâches de la file tournent dans le couloir 1, dans l’ordre (${order || 'aucune'})`, fs.readFileSync(path.join(sb.root, 'server.out'), 'utf8').slice(-1500));
  ok(!startedIn(mainLog, A).length, 'aucune n’a attendu ni utilisé la copie principale');
  let alive = true; try { process.kill(keep0.pid, 0); } catch { alive = false; }
  ok(alive, 'le tour de la copie principale tournait encore pendant tout ce temps (avant 0.178.0 : file bloquée jusqu’à sa fin)');
  ok(await until(async () => (await queue()).length === 0, 20_000), 'file vidée, rien de perdu');
  const ends = events(mainLog).filter(e => e.subtype === 'lane_task' && e.turnEnd && e.task !== 't-recette');
  ok(ends.length >= 2, `chaque fin de tâche du couloir est marquée dans le journal du musicien (${ends.length}) : c’est elle qui a lancé la suivante`);

  // Two lanes free, two queued tasks: both run at the same time.
  await until(() => !fs.existsSync(path.join(logs, 'lanes', P, '1.turnlock')) || !JSON.parse(fs.readFileSync(path.join(logs, 'lanes', P, '1.turnlock'), 'utf8')).pid, 5000);
  await until(() => { try { process.kill(JSON.parse(fs.readFileSync(path.join(logs, 'lanes', P, '1.turnlock'), 'utf8')).pid, 0); return false; } catch { return true; } }, 30_000);
  keep1 = keeper();
  fs.writeFileSync(path.join(logs, 'lanes', P, '1.turnlock'), JSON.stringify({ pid: keep1.pid, turn: 't-couloir' }));
  const D = ['DEUX-COULOIRS-D', 'DEUX-COULOIRS-E'];
  for (const t of D) { const r = await post({ prompt: t, source: 'chef' }); ok(r.queued === true, `« ${t} » mise en file`, JSON.stringify(r)); }
  keep0.kill(); keep1.kill(); await sleep(300);
  for (const f of [path.join(logs, `${P}.turnlock`), path.join(logs, `${P}.pid`), path.join(logs, 'lanes', P, '1.turnlock')]) { try { fs.rmSync(f, { force: true }); } catch {} }
  laneEnd();
  const both = () => [...startedIn(mainLog, D), ...startedIn(lane1Log, D)];
  ok(await until(() => both().length === 2, 60_000), 'les deux tâches partent', fs.readFileSync(path.join(sb.root, 'server.out'), 'utf8').slice(-1500));
  const inMain = startedIn(mainLog, D), inLane = startedIn(lane1Log, D);
  ok(inMain.length === 1 && inLane.length === 1, `une dans chaque couloir (copie principale : ${inMain.map(s => s.text).join() || '—'} ; couloir 1 : ${inLane.map(s => s.text).join() || '—'})`);
  const firstResult = Math.min(...[mainLog, lane1Log].map(f => { const r = events(f).filter(e => e.type === 'result' && Date.parse(e.timestamp) >= Math.min(...both().map(b => b.at))); return r.length ? Date.parse(r[0].timestamp) : Infinity; }));
  const lastStart = Math.max(...both().map(b => b.at));
  ok(lastStart < firstResult || firstResult === Infinity, `la seconde est partie avant la fin de la première : elles tournent en même temps (${firstResult === Infinity ? 'les deux en cours, aucune finie' : `${Math.round((firstResult - lastStart) / 100) / 10} s de recouvrement`})`);
  await until(async () => (await queue()).length === 0 && events(mainLog).filter(e => e.type === 'result').length >= 1, 60_000);

  // A dispatch.mjs that found no lane is queued, never spawned again at once.
  await sleep(4000);
  const n = await post({ prompt: 'SANS-COULOIR-RECETTE', source: 'chef', noLane: true });
  ok(n.status === 202 && n.queued === true && !n.direct, 'tâche sans couloir constatée par dispatch.mjs : mise en file même si le serveur croit un couloir libre (jamais relancée aussitôt)', JSON.stringify(n));
  if (n.id) await api(`/api/queue/${P}/${encodeURIComponent(n.id)}`, { method: 'DELETE' });

  // Requirement 2026-11-27 (chef): lane 1 freed, the head waits for the busy lane 0 (--lane 0);
  // q-1795783626432-79ca, behind it without an imposed lane, had to be relaunched by hand.
  await until(async () => (await queue()).length === 0, 30_000);
  await until(() => { try { process.kill(JSON.parse(fs.readFileSync(path.join(logs, 'lanes', P, '1.turnlock'), 'utf8')).pid, 0); return false; } catch { return true; } }, 30_000);
  const keepMain = keeper(); keep1 = keeper();
  fs.writeFileSync(path.join(logs, `${P}.turnlock`), JSON.stringify({ pid: keepMain.pid, turn: 't-principal' }));
  fs.writeFileSync(path.join(logs, `${P}.pid`), String(keepMain.pid));
  fs.writeFileSync(path.join(logs, 'lanes', P, '1.turnlock'), JSON.stringify({ pid: keep1.pid, turn: 't-couloir' }));
  try {
    const head = await post({ prompt: 'TETE-COULOIR-0', source: 'chef', lane: 0 });
    const free = await post({ prompt: 'SANS-COULOIR-IMPOSE', source: 'chef' });
    ok(head.queued === true && free.queued === true, 'tête imposée au couloir 0 puis entrée sans couloir : en file (deux couloirs occupés)', JSON.stringify({ head, free }));
    keep1.kill(); await sleep(300);
    try { fs.rmSync(path.join(logs, 'lanes', P, '1.turnlock'), { force: true }); } catch {}
    // The lane is freed by an INTERRUPTION (reap, recover): it drains too, not only an end marker.
    fs.appendFileSync(mainLog, JSON.stringify({ type: 'system', subtype: 'lane_task', lane: 1, task: 't-recette', branch: 'lane/1/x', state: 'interrupted', text: 'interrompue', timestamp: new Date().toISOString() }) + '\n');
    const t0 = Date.now();
    const went = await until(() => startedIn(lane1Log, ['SANS-COULOIR-IMPOSE']).length === 1, 30_000);
    ok(went && Date.now() - t0 < 30_000, `couloir 1 libéré : l’entrée sans couloir imposé part seule dans le couloir 1, devant la tête qui attend le couloir 0 (${Math.round((Date.now() - t0) / 100) / 10} s, balayage de secours coupé)`, fs.readFileSync(path.join(sb.root, 'server.out'), 'utf8').slice(-1500));
    const left = await queue();
    ok(left.length === 1 && String(left[0].prompt || left[0].text || '').includes('TETE-COULOIR-0') && !startedIn(mainLog, ['TETE-COULOIR-0']).length, 'la tête imposée au couloir 0 garde sa place et attend son couloir', JSON.stringify(left).slice(0, 400));
    for (const e of left) await api(`/api/queue/${P}/${encodeURIComponent(e.id)}`, { method: 'DELETE' });
  } finally { keepMain.kill(); }
} finally {
  try { keep0.kill(); } catch {}
  try { keep1.kill(); } catch {}
  await sb.stop();
  // A worktree lane may link nothing here, but stay safe: junctions first (see memory note on worktree removal).
  try { const nm = path.join(sb.root, 'lanes', P, '1', 'node_modules'); if (fs.existsSync(nm) && fs.lstatSync(nm).isSymbolicLink()) fs.unlinkSync(nm); } catch {}
  fs.rmSync(sb.root, { recursive: true, force: true });
}

console.log('\n── 4. This repository: the lane release check has time to finish');
{
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.orchestrateur', 'pipeline.json'), 'utf8')).lanes || {};
  const i = (cfg.releaseCheck || []).indexOf('--timeout-min');
  const own = i === -1 ? null : Number(cfg.releaseCheck[i + 1]);
  ok(own > 25 && own < Number(cfg.releaseCheckTimeoutMin), `contrôle de release : délai propre ${own} min, sous le délai du lanceur (${cfg.releaseCheckTimeoutMin} min) et au-dessus des 25 min par défaut qui ont arrêté les trois intégrations du pilote`);
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
