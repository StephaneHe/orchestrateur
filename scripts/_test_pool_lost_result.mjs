#!/usr/bin/env node
// Protects the user requirement of 2026-12-16 (« tu as répondu 2 fois »): a chef
// turn that delivered its answer is never relaunched as « lost », and the user
// gets one answer per message. A turn that really died is still relaunched once.
//
// Loads the REAL pool block of server.js (same technique as _test_pool_p0a.mjs);
// only spawn, pid liveness and the logs directory are doubles.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import './no-window.cjs';
import { ticketResultInLog } from './turn-survival.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const POOL_SRC = SRC.slice(SRC.indexOf('const POOL_SIDECAR'), SRC.indexOf('// ---------- Heal orphaned log tails'));

const TMPS = [];
let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}`); } };
const scenario = (name) => console.log(`\n── ${name}`);

function makeSandbox(dir) {
  const tmp = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'pool-lost-'));
  if (!dir) TMPS.push(tmp);
  const LOGS_DIR = path.join(tmp, 'logs');
  const QUEUE_DIR = path.join(LOGS_DIR, 'queue');
  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  const spawned = [];
  const alive = new Map();                       // slot name → live claude pid
  const deps = {
    fs, path, crypto, ticketResultInLog, QUEUE_DIR, LOGS_DIR,
    config: { conductor: 'chef', conductorPool: { size: 1 }, projects: [{ name: 'chef' }], defaults: {} },
    conductorName: () => 'chef',
    debugLog: () => {}, crashLog: () => {},
    console: { log: () => {}, error: console.error },
    projectTrace: new Map(), fleetSseClients: new Set(), wake: { inFlight: false },
    readLimitedUntil: () => null,
    dispatchPidAlive: (name) => alive.get(name) ?? null,
    killDispatchTree: (name) => { alive.delete(name); return true; },
    spawnDirectDispatch: (name, prompt, a, v, opts) => {
      const child = { exitCode: null, signalCode: null };   // the dispatch.mjs wrapper
      spawned.push({ name, prompt, opts, child });
      opts.onSpawn?.(child);
      alive.set(name, 1000 + spawned.length);
      return 1000 + spawned.length;
    },
  };
  const names = Object.keys(deps);
  const api = new Function(...names, `${POOL_SRC}\n;return { pool, poolEnqueue, poolOnSlotResult, poolMarkRunning, loadPoolFromDisk, persistPool, poolReapLost, poolCloseFromLog, schedulePool };`)(...names.map(n => deps[n]));
  const log = path.join(LOGS_DIR, 'chef.jsonl');
  const write = (ev) => fs.appendFileSync(log, JSON.stringify(ev) + '\n');
  const journal = (event, id) => fs.readFileSync(path.join(LOGS_DIR, 'chef.pool-log.ndjson'), 'utf8')
    .split('\n').filter(Boolean).map(JSON.parse).filter(e => e.event === event && e.ticket === id).length;
  const prompt = (ticket) => write({ type: 'user_prompt', text: 'x', ticket });
  const answer = (text) => {
    const ev = { type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 2, duration_api_ms: 10, timestamp: new Date().toISOString() };
    write(ev);
    return ev;
  };
  // Both processes of the current turn are over, and it is older than POOL_LOST_MS.
  const endTurn = () => {
    alive.delete('chef');
    spawned.at(-1).child.exitCode = 0;
    api.pool.slots[0].assignedAt = Date.now() - 120_000;
  };
  return { api, spawned, alive, tmp, prompt, answer, journal, endTurn };
}

scenario('processus terminé, résultat écrit, fin pas encore vue par le serveur');
{
  const s = makeSandbox();
  const a = s.api.poolEnqueue({ class: 'user', text: 'message A' });
  s.prompt(a.id); s.api.poolMarkRunning('chef', a.id);
  const ev = s.answer('réponse A');
  s.endTurn();
  s.api.poolReapLost();
  ok(s.journal('requeued_lost', a.id) === 0, 'aucune relance');
  ok(s.journal('done', a.id) === 1, 'le ticket est clos');
  const b = s.api.poolEnqueue({ class: 'user', text: 'message B' });
  ok(s.spawned.length === 2 && s.spawned[1].prompt === 'message B', 'le message suivant part, sans [REPRISE]');
  s.api.poolOnSlotResult('chef', JSON.parse(JSON.stringify(ev)));   // the pump reads it late
  ok(s.api.pool.slots[0].ticket?.id === b.id, 'la lecture tardive ne clôt pas le ticket suivant');
  ok(s.journal('done', a.id) === 1, 'le premier ticket n’est clos qu’une fois');
}

scenario('claude terminé, dispatch.mjs encore en train d’écrire le résultat');
{
  const s = makeSandbox();
  const a = s.api.poolEnqueue({ class: 'user', text: 'message A' });
  s.prompt(a.id);
  s.alive.delete('chef');
  s.api.pool.slots[0].assignedAt = Date.now() - 120_000;
  s.api.poolReapLost();
  ok(s.spawned.length === 1 && s.journal('requeued_lost', a.id) === 0, 'pas perdu tant que le dispatch vit');
}

scenario('perte réelle — relance une fois');
{
  const s = makeSandbox();
  const a = s.api.poolEnqueue({ class: 'user', text: 'message A' });
  s.prompt(a.id);
  s.endTurn();
  s.api.poolReapLost();
  s.api.schedulePool('test');
  ok(s.journal('requeued_lost', a.id) === 1 && s.spawned.length === 2, 'le tour mort sans résultat est relancé');
  ok(s.spawned[1].prompt.startsWith('[REPRISE]'), 'avec la note de reprise');
  s.endTurn();
  s.api.poolReapLost();
  ok(s.spawned.length === 2 && s.journal('failed_lost', a.id) === 1, 'jamais deux relances');
}

scenario('la fin d’un ancien processus ne clôt pas la tentative suivante');
{
  const s = makeSandbox();
  const a = s.api.poolEnqueue({ class: 'user', text: 'message A' });
  s.prompt(a.id);
  s.endTurn();
  s.api.poolReapLost();
  s.api.schedulePool('test');
  s.api.poolOnSlotResult('chef', { type: 'result', is_error: false, result: 'ancien' });
  ok(s.api.pool.slots[0].ticket?.id === a.id, 'un result lu avant le user_prompt de la 2e tentative ne la clôt pas');
  s.prompt(a.id); s.api.poolMarkRunning('chef', a.id);
  s.api.poolOnSlotResult('chef', s.answer('réponse'));
  ok(s.api.pool.slots[0].ticket === null && s.journal('done', a.id) === 1, 'son propre result la clôt');
}

scenario('redémarrage — le résultat relu après la reprise ne clôt pas le ticket suivant');
{
  const s = makeSandbox();
  s.api.poolEnqueue({ class: 'user', text: 'message A' });
  const b = s.api.poolEnqueue({ class: 'user', text: 'message B' });
  s.prompt(s.api.pool.slots[0].ticket.id);
  const ev = s.answer('réponse A');
  s.api.persistPool();
  const r = makeSandbox(s.tmp);
  r.api.loadPoolFromDisk();
  ok(r.spawned.length === 1 && r.spawned[0].prompt === 'message B', 'A est clos, B démarre');
  r.api.poolOnSlotResult('chef', ev);
  ok(r.api.pool.slots[0].ticket?.id === b.id, 'B reste en vol');
}

// A server restart: the dispatch handle is gone, only the pid saved on the ticket remains.
const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
function restarted({ pid, claudePid = null, ageMs = 120_000 }) {
  const s = makeSandbox();
  const a = s.api.poolEnqueue({ class: 'user', text: 'message A' });
  s.prompt(a.id);
  Object.assign(s.api.pool.slots[0].ticket, { pid, assignedAt: Date.now() - ageMs });   // fixture setup
  s.api.persistPool();
  const r = makeSandbox(s.tmp);
  if (claudePid) r.alive.set('chef', claudePid);
  r.api.loadPoolFromDisk();
  return { r, id: a.id };
}

scenario('redémarrage — dispatch.mjs vivant, sans .pid ni résultat');
{
  const { r, id } = restarted({ pid: process.pid });
  r.api.poolReapLost();
  ok(r.spawned.length === 0 && r.journal('requeued_lost', id) === 0, 'aucune relance au démarrage');
  ok(r.api.pool.slots[0].ticket?.id === id, 'le ticket est réadopté');
}

scenario('redémarrage — ticket réadopté, le .pid disparaît ensuite');
{
  const { r, id } = restarted({ pid: process.pid, claudePid: 4242 });
  r.alive.delete('chef');
  r.api.poolReapLost();
  ok(r.spawned.length === 0 && r.journal('requeued_lost', id) === 0, 'aucune relance tant que le dispatch vit');
}

scenario('redémarrage — dispatch.mjs mort sans résultat');
{
  const { r, id } = restarted({ pid: deadPid });
  ok(r.spawned.length === 1 && r.journal('requeued_lost', id) === 1, 'une relance');
}

scenario('redémarrage — pid trop ancien, supposé réattribué');
{
  const { r, id } = restarted({ pid: process.pid, ageMs: 13 * 60 * 60 * 1000 });
  ok(r.spawned.length === 1 && r.journal('requeued_lost', id) === 1, 'une relance');
}

scenario('clôture depuis le journal — le ticket passé n’est pas modifié');
{
  const s = makeSandbox();
  s.api.poolEnqueue({ class: 'user', text: 'message A' });
  const t = Object.freeze({ ...s.api.pool.slots[0].ticket });
  const closed = s.api.poolCloseFromLog(t, { type: 'result', is_error: true }, 'failed');
  ok(t.state === 'ASSIGNED' && t.endedAt === undefined, 'ticket inchangé');
  ok(closed?.state === 'FAILED' && closed.endedAt > 0, 'la copie close est rendue');
  ok(fs.readFileSync(path.join(s.tmp, 'logs', 'chef.pool-log.ndjson'), 'utf8').includes('"state":"FAILED"'), 'le journal porte l’état final');
}

for (const d of TMPS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} réussis, ${fail} échoués`);
process.exit(fail === 0 ? 0 : 1);
