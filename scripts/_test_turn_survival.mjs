#!/usr/bin/env node
// ============================================================================
// scripts/_test_turn_survival.mjs — turns survive a restart of the server,
// and the new server takes them back (0.199.0)
// ============================================================================
// User request (2026-11-23, verbatim): « il faut une manière plus souple de
// relancer le serveur orchestrateur. Devoir attendre que tous les musiciens
// soient à l'arrêt est une contrainte trop grosse. Il faut que toute file
// lancée puisse continuer même en cas d'arrêt du serveur orchestrateur, et que
// lorsque le serveur redémarre, les fils sont récupérés. »
//
// 1. Pure rules (scripts/turn-survival.mjs): where the pump restarts in each
//    log, what a restart stops (never a dispatch.mjs), a chef ticket whose
//    turn ended while the server was down.
// 2. The message spool (scripts/notify-spool.mjs): refused connection ⇒
//    spooled; delivered once, never twice (notifyId); refused message set aside.
// 3. prod-jump-restart: a served server that keeps its turns alive is
//    restarted at once, an older one keeps the idle wait.
// 4. Wiring: every dispatch.mjs spawned by server.js is detached; the restart
//    script stops the server alone; the relays are read by the cursor pump.
// 5. END TO END, a REAL restart during a turn, on a private instance of the
//    real server.js with the real restart-orchestrateur.mjs: the turn keeps
//    running while the server is down and ends; a callback sent meanwhile is
//    spooled; the new server takes the turn back (card to the chef, queued task
//    launched, spooled message delivered and the chef woken with it, 0.219.0)
//    — exactly once, even after one more restart. The sandbox env carries no
//    ORCH_TURN_* of the launching turn (0.219.5): same result from a turn and
//    from the release check.
//
//   node scripts/_test_turn_survival.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { replayStart, processedOffset, stopPlan, isTurnProcess, ticketResultInLog, readPumpCursor, writePumpCursor, effectfulLine } from './turn-survival.mjs';
import { postNotifyOrSpool, drainSpool, listSpool, alreadyDelivered } from './notify-spool.mjs';
import { waitIdleThenRestart } from './prod-jump-restart.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d ? `\n      ${String(d).slice(0, 1500)}` : ''}`); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

console.log('── 1. Pure rules');
{
  const now = Date.parse('2026-11-23T12:00:00Z'), savedAt = '2026-11-23T11:59:00Z';
  let r = replayStart({ size: 5000, saved: 4000, savedAt, now });
  ok(r.offset === 4000 && r.replay === 1000, `position enregistrée : les 1000 octets écrits pendant l'arrêt sont relus (${r.why})`);
  ok(replayStart({ size: 5000, saved: undefined, savedAt, now }).offset === 5000, 'aucune position (premier démarrage) : depuis la fin, comme avant');
  ok(replayStart({ size: 3000, saved: 4000, savedAt, now }).offset === 3000, 'journal plus court que la position : depuis la fin (jamais une lecture hors du fichier)');
  ok(replayStart({ size: 5000, saved: 4000, savedAt: '2026-10-01T00:00:00Z', now }).replay === 0, 'position de plus de 7 jours : depuis la fin');
  ok(replayStart({ size: 200 * 1024 * 1024, saved: 1, savedAt, now }).replay === 0, 'plus de 64 Mio écrits pendant l’arrêt : depuis la fin, dit');
  ok(processedOffset(100, 'é{"a"') === 100 - Buffer.byteLength('é{"a"'), 'la ligne incomplète n’est pas comptée comme lue (octets, pas caractères)');
  ok(effectfulLine('{"type":"result"}') && effectfulLine('{"text":"NEEDS_CHEF_INPUT: x"}') && !effectfulLine('{"type":"assistant"}'), 'une ligne à effets (result, question au chef, ticket) fait enregistrer la position aussitôt');

  ok(isTurnProcess('"C:\\node.exe" I:\\orchestrateur\\scripts\\dispatch.mjs alpha --prompt-stdin') && isTurnProcess('node dispatch.mjs chef') && !isTurnProcess('node I:\\o\\scripts\\kg.mjs sweep') && !isTurnProcess('powershell -Command x'), 'un tour = dispatch.mjs (rien d’autre)');
  const plan = stopPlan({ serverPids: [10], procs: [
    { pid: 10, ppid: 1, cmd: 'node I:\\o\\server.js' },
    { pid: 11, ppid: 10, cmd: 'node I:\\o\\scripts\\dispatch.mjs alpha --prompt-stdin' },
    { pid: 12, ppid: 10, cmd: 'node I:\\o\\scripts\\kg.mjs sweep --json' },
    { pid: 13, ppid: 11, cmd: 'claude.exe -p' },
    { pid: 14, ppid: 10, cmd: 'conhost.exe' },
  ] });
  ok(plan.servers.join() === '10' && plan.helpers.join() === '12,14' && plan.spared.join() === '11', `plan d’arrêt : le serveur seul, ses aides avec leur arbre, le tour épargné (avec son claude) — ${JSON.stringify(plan)}`);
  ok(stopPlan({ serverPids: [10], procs: null }).helpers.length === 0, 'processus illisibles : seul le serveur est arrêté (jamais un arbre à l’aveugle)');

  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-survie-'));
  try {
    const L = path.join(T, 'chef.jsonl');
    const w = (evs) => fs.writeFileSync(L, evs.map(e => JSON.stringify(e)).join('\n') + '\n');
    w([{ type: 'user_prompt', text: 'a', ticket: 'tk-1' }, { type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', num_turns: 3, duration_api_ms: 900 }]);
    ok(ticketResultInLog(L, 'tk-1')?.subtype === 'success', 'ticket du chef dont le tour a fini pendant l’arrêt : son result est retrouvé (clos, jamais relancé)');
    w([{ type: 'user_prompt', text: 'a', ticket: 'tk-1' }, { type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', num_turns: 0, duration_api_ms: 0, stop_reason: null }]);
    ok(ticketResultInLog(L, 'tk-1') === null, 'un result fantôme ne clôt pas le ticket');
    ok(ticketResultInLog(L, 'tk-2') === null, 'ticket absent du journal : rien (règle d’avant : remis en file)');
    fs.mkdirSync(path.join(T, 'logs'));
    writePumpCursor(path.join(T, 'logs'), { alpha: 42 });
    ok(readPumpCursor(path.join(T, 'logs'))?.projects.alpha === 42, 'la position des journaux est écrite puis relue');
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
}

console.log('\n── 2. Messages posted while the server is down');
{
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-spool-'));
  const logs = path.join(T, 'logs');
  fs.mkdirSync(logs);
  try {
    // A port nothing listens on.
    const free = await new Promise(res => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
    const r = await postNotifyOrSpool({ root: T, port: free, token: '', payload: { project: 'chef', text: 'compte rendu', source: 'alpha' } });
    ok(r.spooled && !r.delivered && fs.existsSync(r.file), `serveur injoignable : message mis en attente (${r.why})`);
    // A server that answers 200.
    const got = [];
    const srv = http.createServer((q, s) => { let b = ''; q.on('data', c => { b += c; }); q.on('end', () => { got.push(JSON.parse(b)); s.writeHead(200).end('{"ok":true}'); }); });
    await new Promise(res => srv.listen(0, '127.0.0.1', res));
    const r2 = await postNotifyOrSpool({ root: T, port: srv.address().port, token: '', payload: { project: 'chef', text: 'direct', source: 'beta' } });
    srv.close();
    ok(r2.delivered && !r2.spooled && got[0]?.notifyId === r2.notifyId, 'serveur présent : livré tout de suite, avec son identifiant');

    const chefLog = path.join(logs, 'chef.jsonl');
    const written = [];
    const deliver = (p) => {
      if (p.project !== 'chef') return { ok: false, status: 404, error: `unknown project "${p.project}"` };
      fs.appendFileSync(chefLog, JSON.stringify({ type: 'user_prompt', text: p.text, source: p.source, notifyId: p.notifyId }) + '\n'); written.push(p.notifyId); return { ok: true };
    };
    const d1 = drainSpool(logs, { deliver, logPathOf: (p) => path.join(logs, `${p}.jsonl`) });
    ok(d1.delivered === 1 && !listSpool(logs).length && fs.readFileSync(chefLog, 'utf8').includes('compte rendu'), 'au redémarrage : le message en attente est livré, puis retiré de l’attente');
    // The server took a message, then failed to answer in time: the copy is never written twice.
    const { spoolNotify } = await import('./notify-spool.mjs');
    spoolNotify(logs, { project: 'chef', text: 'compte rendu', source: 'alpha', notifyId: written[0] });
    const d2 = drainSpool(logs, { deliver, logPathOf: (p) => path.join(logs, `${p}.jsonl`) });
    ok(d2.duplicates === 1 && d2.delivered === 0 && fs.readFileSync(chefLog, 'utf8').split('compte rendu').length === 2, 'copie d’un message déjà écrit (même identifiant) : écartée, pas de doublon');
    ok(alreadyDelivered(chefLog, written[0]) && !alreadyDelivered(chefLog, 'n-1-00000000'), 'identifiant retrouvé dans le journal');
    spoolNotify(logs, { project: 'inconnu', text: 'x', source: 'a' });
    const d3 = drainSpool(logs, { deliver, logPathOf: (p) => path.join(logs, `${p}.jsonl`) });
    ok(d3.rejected === 1 && !listSpool(logs).length && fs.readdirSync(path.join(logs, 'notify-spool', 'rejected')).some(n => n.endsWith('.why.txt')), 'message refusé par le serveur (projet inconnu) : mis de côté avec sa raison, jamais en boucle');
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
}

console.log('\n── 3. Production restart: no idle wait when the served server keeps its turns');
{
  let checks = 0, restarted = false;
  const lines = [];
  const r = await waitIdleThenRestart({ expect: '2.0.0', survives: async () => true, check: () => { checks++; return { idle: false, busy: ['m (LIVE)'] }; },
    restart: () => { restarted = true; return { ok: true, out: 'up' }; }, version: async () => '2.0.0', log: (l) => lines.push(l), sleep: async () => {} });
  ok(r.code === 0 && restarted && checks === 0, 'serveur en service qui garde ses tours : redémarrage tout de suite, sans un seul contrôle d’inactivité (un musicien LIVE n’attend plus)');
  ok(lines.some(l => /sans attendre l’inactivité/.test(l)), 'le journal du passage en prod le dit');
  let restarted2 = false, t = 0;
  const r2 = await waitIdleThenRestart({ survives: async () => false, check: () => ({ idle: false, busy: ['m (LIVE)'] }), restart: () => { restarted2 = true; return { ok: true, out: '' }; },
    version: null, log: () => {}, maxMs: 60_000, intervalMs: 30_000, sleep: async (ms) => { t += ms; }, now: () => t });
  ok(r2.code === 2 && !restarted2, 'serveur plus ancien (tours attachés à lui) : l’attente de l’inactivité reste');
}

console.log('\n── 4. Wiring');
{
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  // Each spawn of dispatch.mjs, up to its first `detached:` option.
  const spawns = [...srv.matchAll(/spawn\(process\.execPath, (?:\[dispatchScript|args,|dispatchArgs,)/g)].map(m => { const tail = srv.slice(m.index, m.index + 2500); return tail.slice(0, tail.indexOf('detached:') + 14); });
  // 0.217.0: + the musician's wake turn of an end notice (wakeMusicianForNotice).
  ok(spawns.length === 4 && spawns.every(s => /detached: true$/.test(s)), `chaque lancement de dispatch.mjs par le serveur est détaché (${spawns.length} lancements)`);
  ok(!/detached:\s*false/.test(srv), 'aucun lancement attaché au serveur');
  ok(/turnsSurviveRestart|SURVIVAL_CAPABILITY\]/.test(srv), '/api/version annonce que les tours survivent');
  const rs = fs.readFileSync(path.join(ROOT, 'scripts', 'restart-orchestrateur.mjs'), 'utf8');
  ok(/stopServers\(/.test(rs) && !/stopTrees\(/.test(rs), 'le script de relance arrête le serveur seul, plus son arbre');
  const fleetPump = srv.slice(srv.indexOf('function fleetEnsureProject'), srv.indexOf('// Create watchers for every project at boot'));
  ok(!/maybeRelayChefAnswer\(|maybeDispatchChefQuestion\(/.test(fleetPump), 'les relais au chef ne sont plus lus par le flux du tableau de bord (qui repart de la fin)');
  const bg = srv.slice(srv.indexOf('function startBackgroundNotifyWatchers'));
  ok(/maybeRelayChefAnswer\(/.test(bg) && /maybeDispatchChefQuestion\(/.test(bg) && /readPumpCursor\(/.test(bg), 'ils sont lus par la lecture à position enregistrée (une fois, reprise après un redémarrage)');
}

console.log('\n── 5. END TO END: a real restart during a turn');
process.env.ORCH_QUEUE_SWEEP_MS = '3600000';     // only the replayed result may drain the queue
const { startSandbox } = await import('./_regression_sandbox.mjs');
const sb = await startSandbox({ worktree: true }, 'turn-survival');
await sb.stop();                                   // the test drives its own servers below
const logs = path.join(sb.root, 'logs');
const P = 'alpha';
const env = { ...sb.env, FAKE_CLAUDE_LATENCY_MS: '1500', FAKE_CLAUDE_TOOL_USES: '8', ORCH_RESTART_UP_WAIT_MS: '180000', ORCH_QUEUE_SWEEP_MS: '3600000' };
const restartScript = path.join(sb.root, 'scripts', 'restart-orchestrateur.mjs');
const restart = (...a) => spawnSync(process.execPath, [restartScript, ...a], { cwd: sb.root, env, encoding: 'utf8', timeout: 300_000, windowsHide: true });
const H = { 'X-Orchestrator-Token': sb.token, 'Content-Type': 'application/json' };
const api = (p, o = {}) => fetch(sb.url + p, { ...o, headers: { ...H, ...(o.headers || {}) } });
const events = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(400); } return false; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const mainLog = path.join(logs, `${P}.jsonl`), chefLog = path.join(logs, 'chef.jsonl');
const promptsOf = (t) => events(mainLog).filter(e => e.type === 'user_prompt' && String(e.text || '').includes(t));
const cardsFor = () => events(chefLog).filter(e => e.type === 'notification' && e.subtype === 'musician_done' && e.source === P);
// The report itself (written by deliverNotify, source = the musician) and, apart, the
// wake of the chef that carries it (0.219.0, scripts/report-wake.mjs): a notify.mjs
// run outside any awaited turn wakes the chef. Each must happen exactly once.
const REPORT = 'COMPTE-RENDU-PENDANT-ARRET';
const reportCopies = () => events(chefLog).filter(e => e.type === 'user_prompt' && e.source === P && String(e.text || '').includes(REPORT)).length;
const reportWakes = () => events(chefLog).filter(e => e.type === 'user_prompt' && e.source !== P && String(e.text || '').includes(REPORT)).length;
const turnPids = new Set();
const out = () => { try { return fs.readFileSync(path.join(logs, 'server.out'), 'utf8').slice(-2500); } catch { return ''; } };
try {
  let r = restart('--no-kill');
  ok(r.status === 0, 'serveur lancé par le vrai script de relance', `${r.stdout}${r.stderr}`);
  const d = await api('/api/dispatch', { method: 'POST', body: JSON.stringify({ project: P, prompt: 'TOUR-QUI-SURVIT', source: 'chef', callback: 'chef', queueIfBusy: true }) });
  ok(d.status === 202, `tour lancé (${d.status})`);
  ok(await until(() => promptsOf('TOUR-QUI-SURVIT').length === 1 && events(mainLog).some(e => e.type === 'assistant'), 60_000), 'le tour a commencé', out());
  const turnPid = Number(fs.readFileSync(path.join(logs, `${P}.pid`), 'utf8'));
  turnPids.add(turnPid);
  const q = await (await api('/api/dispatch', { method: 'POST', body: JSON.stringify({ project: P, prompt: 'TACHE-EN-FILE', source: 'chef', queueIfBusy: true }) })).json();
  ok(q.queued === true, 'une seconde tâche attend en file derrière le tour');
  const cardsBefore = cardsFor().length;
  await sleep(1500);                                // the pump saves its position within a second

  // Stop the server — the way a production restart does.
  r = restart('--kill-only');
  ok(r.status === 0 && /tours épargnés[^\n]*\d/.test(r.stdout), 'arrêt du serveur par le script de relance : le tour est épargné, et c’est dit', `${r.stdout}${r.stderr}`);
  ok(!(await fetch(sb.url + '/healthz').then(() => true, () => false)), 'le serveur est bien arrêté');
  ok(alive(turnPid), `le processus du tour (pid ${turnPid}) vit encore, serveur arrêté`);
  const doneWhileDown = await until(() => { const ev = events(mainLog); const i = ev.findIndex(e => e.type === 'user_prompt' && String(e.text || '').includes('TOUR-QUI-SURVIT')); return i >= 0 && ev.slice(i).some(e => e.type === 'result'); }, 120_000);
  ok(doneWhileDown, 'le tour s’est terminé normalement PENDANT l’arrêt du serveur (son result est écrit)');
  ok(cardsFor().length === cardsBefore, 'serveur arrêté : personne n’a encore traité cette fin de tour');
  // The musician's callback, sent while the server is down (sandbox copy of notify.mjs, patched to this port).
  const n = spawnSync(process.execPath, [path.join(sb.root, 'scripts', 'notify.mjs'), 'chef', 'COMPTE-RENDU-PENDANT-ARRET', '--source', P], { cwd: sb.root, env, encoding: 'utf8', timeout: 60_000 });
  ok(n.status === 0 && /mis en attente/.test(n.stdout) && listSpool(logs).length === 1, 'compte rendu envoyé serveur arrêté : mis en attente, pas perdu', `${n.stdout}${n.stderr}`);

  // Start again.
  r = restart();
  ok(r.status === 0, 'redémarrage', `${r.stdout}${r.stderr}`);
  ok(await until(() => cardsFor().length === cardsBefore + 1, 60_000), 'le nouveau serveur a repris la fin du tour : carte au chef', out());
  ok(await until(() => promptsOf('TACHE-EN-FILE').length === 1, 90_000), 'la tâche en file est lancée par la reprise de cette fin de tour', out());
  ok(await until(() => reportCopies() === 1 && !listSpool(logs).length, 30_000), 'le compte rendu mis en attente est livré au chef', out());
  ok(await until(() => reportWakes() === 1, 60_000), 'compte rendu d’un processus que le chef n’attend pas : le chef est réveillé avec lui', out());
  ok(fs.existsSync(path.join(logs, 'pump-cursor.json')), 'la position des journaux est tenue sur le disque');
  try { turnPids.add(Number(fs.readFileSync(path.join(logs, `${P}.pid`), 'utf8'))); } catch { /* already over */ }
  // Let the queued task end, then one more restart: nothing is processed twice.
  ok(await until(() => { const ev = events(mainLog); const i = ev.findIndex(e => e.type === 'user_prompt' && String(e.text || '').includes('TACHE-EN-FILE')); return i >= 0 && ev.slice(i).some(e => e.type === 'result'); }, 120_000), 'la tâche en file se termine');
  // Same budget as the other pump waits: under a loaded targeted run the watcher can lag well past 30 s.
  ok(await until(() => cardsFor().length === cardsBefore + 2, 90_000), 'sa carte arrive aussi', out());
  await sleep(1500);
  r = restart();
  ok(r.status === 0, 'second redémarrage, rien en cours', `${r.stdout}${r.stderr}`);
  await sleep(8000);
  ok(cardsFor().length === cardsBefore + 2, `aucune fin de tour traitée deux fois (${cardsFor().length - cardsBefore} cartes pour 2 tours)`);
  ok(reportCopies() === 1, `le compte rendu n’est pas livré deux fois (${reportCopies()})`);
  ok(reportWakes() === 1, `le chef n’est pas réveillé deux fois pour lui (${reportWakes()})`);
  ok(promptsOf('TACHE-EN-FILE').length === 1 && promptsOf('TOUR-QUI-SURVIT').length === 1, 'aucun tour relancé deux fois');
} finally {
  for (const pid of turnPids) if (alive(pid)) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  await sb.stop();
  await sleep(500);
  fs.rmSync(sb.root, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
