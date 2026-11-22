#!/usr/bin/env node
// ============================================================================
// scripts/_test_registry_hygiene.mjs — what no longer interests the chef leaves
// the registry, and no sweep holds the server's event loop (0.193.0)
// ============================================================================
//
// User request (2026-11-22): « manifestement le process n'est pas bon.
// Commences par nettoyer ce qui n'a pas lieu d'être lu à chaque fois par le
// chef. Puis détermine un process pour que ce qui n'est plus interessant pour le
// chef soit sortie. » then « chef repond mais par exemple ouvrir une fiche de
// musicien est très long. Comme le journal d'activite par exemple a mis je crois
// 1 minute » then « N'espace les vérifications, mais rend le système plus
// intelligent pour qu'il ne soit plus pollué. »
//
// Protected:
//   1. a request idle for 24 h that waits for no living musician is closed by the
//      sweep (à_traiter, garée, attend_utilisateur), never one with live work;
//      `retry` reopens it;
//   2. a task « en_cours » with no living turn nor queue entry for 6 h is closed;
//      `retry <id>#n` relaunches it;
//   3. a chef turn opened by the machine (wake-up, relayed question, alert,
//      notice) is closed as soon as its turn ends;
//   4. a request finished for 24 h is archived: listRequests no longer reads it,
//      readRequest / retry still find it, chat tags still read it;
//   5. ONE recap a day of the closings for the chef;
//   6. the chef's context: open requests only, most recent first, bounded;
//   7. a reconcile pass has a time limit, the rest is taken first by the next;
//   8. a sweep in the worker never holds the event loop (> ~1 s), with a large
//      registry and big logs; the server's three sweeps go through the worker;
//   9. a musician's journal: a 200 MB log is read once (≤ 64 MiB), the loop is
//      never held, and a later open reads only the appended bytes, in < 2 s.
//
//   node scripts/_test_registry_hygiene.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RQ from './requests.mjs';
import { createSweepRunner, runJob } from './sweep-worker.mjs';
import { createJournalCache } from './journal-cache.mjs';
import { createJournal } from './fleet-status-core.mjs';
import { requestTurnTasks } from './chat-tags.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };
const H = 3600_000;
const MB = 1024 * 1024;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-hygiene-'));
const iso = (t) => new Date(t).toISOString();
const DEAD = 999_999_99;
const alive = (pid) => pid === process.pid;

/** Rewrites a request's file directly (test fixture: dates in the past). */
function backdate(logsDir, id, fn) {
  const f = RQ.fileOf(logsDir, id);
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  fn(r);
  fs.writeFileSync(f, JSON.stringify(r, null, 2));
}
const sweep = (logsDir, extra = {}) => RQ.reconcile({ root: ROOT, logsDir, launch: () => ({ pid: null }), alive, ...extra });

try {
  // ── 1. idle requests closed by the code, never live work ────────────────────
  console.log('\n── 1. demandes inactives depuis 24 h');
  {
    const L = path.join(TMP, 'l1');
    const old = iso(Date.now() - 25 * H);
    const mk = (text, fn) => { const r = RQ.createRequest(L, { project: 'chef', text }); backdate(L, r.id, (x) => { fn(x); x.lastActivityAt = old; x.updatedAt = old; }); return r.id; };
    const parked = mk('garée', (x) => { x.turns = [{ turn: 'T1', pid: DEAD, at: old, end: { end: 'parked', cause: 'error' } }]; x.parked = { cause: 'error', at: old }; x.state = 'garée'; });
    const asked = mk('question', (x) => { x.turns = [{ turn: 'T2', pid: DEAD, at: old, end: { end: 'question' } }]; x.question = { text: 'Q ?', at: old }; x.state = 'attend_utilisateur'; });
    const toFix = mk('à traiter', (x) => { x.turns = [{ turn: 'T3', pid: DEAD, at: old, end: { end: 'done' } }]; x.tasks = [{ n: 1, id: `${x.id}#1`, projet: 'P', demande: 'd', state: 'à_traiter', error: { code: 'échec' }, history: [{ at: old }] }]; x.state = 'à_traiter'; });
    const recent = RQ.createRequest(L, { project: 'chef', text: 'récente' }).id;
    backdate(L, recent, (x) => { x.turns = [{ turn: 'T4', pid: DEAD, end: { end: 'parked', cause: 'error' } }]; x.parked = { cause: 'error' }; x.state = 'garée'; });
    // à_traiter but another task still runs on a living musician: kept.
    fs.writeFileSync(path.join(L, 'Q.pid'), String(process.pid));
    const liveWork = mk('travail vivant', (x) => { x.turns = [{ turn: 'T5', pid: DEAD, at: old, end: { end: 'done' } }]; x.tasks = [
      { n: 1, id: `${x.id}#1`, projet: 'P', demande: 'a', state: 'à_traiter', error: { code: 'échec' }, history: [{ at: old }] },
      { n: 2, id: `${x.id}#2`, projet: 'Q', demande: 'b', state: 'en_cours', ack: { where: 'log', at: old }, history: [{ at: old }] }]; x.state = 'à_traiter'; });
    const out = sweep(L);
    const st = (id) => RQ.readRequest(L, id);
    ok([parked, asked, toFix].every(id => st(id).state === 'abandonnée' && st(id).autoClosed), '1. garée, attend_utilisateur et à_traiter inactives 24 h ⇒ closes d’office (abandonnée, autoClosed)', JSON.stringify([parked, asked, toFix].map(id => st(id).state)));
    ok(/rouvrir : node scripts\/requests\.mjs retry/.test(st(parked).autoClosed.why), '1. la raison dit comment rouvrir', st(parked).autoClosed.why);
    ok(st(recent).state === 'garée', '1. une demande active depuis moins de 24 h reste ouverte', st(recent).state);
    ok(st(liveWork).state !== 'abandonnée', '1. une demande dont une tâche tourne chez un musicien vivant reste ouverte', st(liveWork).state);
    ok(out.autoClosed.filter(c => !c.id.includes('#')).length === 3, `1. le passage rend les clôtures (${out.autoClosed.length})`);
    // retry reopens
    const r1 = RQ.cmdRetry({ root: ROOT, logsDir: L, id: toFix });
    ok(r1.ok && st(toFix).state === 'à_traiter' && !st(toFix).autoClosed, '1. retry <id> rouvre une demande close d’office dans l’état qu’elle avait', r1.text);
    let launched = 0;
    const r2 = RQ.cmdRetry({ root: ROOT, logsDir: L, id: parked, launchChef: () => { launched++; return { pid: 1 }; } });
    ok(r2.ok && launched === 1 && st(parked).state === 'reçue', '1. retry <id> d’une garée close d’office : rouverte et relancée', r2.text);
  }

  // ── 2. stuck tasks ─────────────────────────────────────────────────────────
  console.log('\n── 2. tâche « en cours » figée depuis 6 h');
  {
    const L = path.join(TMP, 'l2');
    const old = iso(Date.now() - 7 * H);
    const r = RQ.createRequest(L, { project: 'chef', text: 'figée' });
    backdate(L, r.id, (x) => { x.turns = [{ turn: 'T', pid: DEAD, end: { end: 'done' } }]; x.state = 'suivie'; x.tasks = [
      { n: 1, id: `${x.id}#1`, projet: 'Idle', demande: 'a', state: 'en_cours', ack: { where: 'log', at: old, log: path.join(L, 'Idle.jsonl') }, history: [{ at: old }] },
      { n: 2, id: `${x.id}#2`, projet: 'Busy', demande: 'b', state: 'en_cours', ack: { where: 'log', at: old }, history: [{ at: old }] },
      { n: 3, id: `${x.id}#3`, projet: 'Queued', demande: 'c', state: 'en_cours', ack: { where: 'log', at: old }, history: [{ at: old }] }]; });
    fs.mkdirSync(path.join(L, 'lanes', 'Busy'), { recursive: true });
    fs.writeFileSync(path.join(L, 'lanes', 'Busy', '1.pid'), String(process.pid));
    fs.mkdirSync(path.join(L, 'queue'), { recursive: true });
    fs.writeFileSync(path.join(L, 'queue', 'Queued.json'), JSON.stringify([{ id: 'q-1', taskId: `${r.id}#3` }]));
    sweep(L);
    const x = RQ.readRequest(L, r.id);
    ok(x.tasks[0].state === 'annulée' && x.tasks[0].autoClosed, '2. sans tour vivant ni file depuis 6 h ⇒ close d’office', JSON.stringify(x.tasks[0].history?.at(-1)));
    ok(x.tasks[1].state === 'en_cours', '2. musicien vivant (couloir) ⇒ gardée', x.tasks[1].state);
    ok(x.tasks[2].state === 'en_cours', '2. entrée de file pour elle ⇒ gardée', x.tasks[2].state);
    let launched = 0;
    const rr = RQ.cmdRetry({ root: ROOT, logsDir: L, id: `${r.id}#1`, launchTask: () => { launched++; return { pid: 1 }; } });
    ok(rr.ok && launched === 1 && RQ.readRequest(L, r.id).tasks[0].state === 'lancée', '2. retry <id>#1 relance la tâche close d’office', rr.text);
  }

  // ── 3. machine-opened turns are not followed ────────────────────────────────
  console.log('\n── 3. messages système : clos dès la fin de leur tour');
  {
    const L = path.join(TMP, 'l3');
    const wake = RQ.createRequest(L, { project: 'chef', text: '[CALLBACK_WAKE gen=1] …', source: 'wake' });
    RQ.startTurn(L, wake.id, { turn: 'W1' });
    RQ.addTask(L, wake.id, { projet: 'P', demande: 'suite' });
    RQ.finishTurn(L, wake.id, { turn: 'W1', result: { result: 'fait' } });
    ok(RQ.readRequest(L, wake.id).state === 'terminée', '3. réveil : terminée à la fin du tour, même avec une tâche lancée', RQ.readRequest(L, wake.id).state);
    const alert = RQ.createRequest(L, { project: 'chef', text: '[ALERTE n=1] …', source: 'supervision' });
    RQ.startTurn(L, alert.id, { turn: 'A1' });
    RQ.finishTurn(L, alert.id, { turn: 'A1', result: { result: 'NEEDS_USER_INPUT: on fait quoi ?' } });
    ok(RQ.readRequest(L, alert.id).state === 'terminée', '3. alerte du serveur : terminée même si le chef pose une question', RQ.readRequest(L, alert.id).state);
    const relayed = RQ.createRequest(L, { project: 'chef', text: '[NEEDS_CHEF_INPUT_FROM:P] ?' });
    RQ.startTurn(L, relayed.id, { turn: 'Q1' });
    RQ.finishTurn(L, relayed.id, { turn: 'Q1', result: null, code: 1 });
    const rel = RQ.readRequest(L, relayed.id);
    ok(rel.state === 'abandonnée' && rel.autoClosed?.from === 'garée', '3. question relayée dont le tour échoue : abandonnée, rouvrable', JSON.stringify(rel.autoClosed));
    // the sweep closes a machine turn whose process died
    const wake2 = RQ.createRequest(L, { project: 'chef', text: '[CALLBACK_WAKE gen=2]', source: 'wake' });
    RQ.startTurn(L, wake2.id, { turn: 'W2', pid: DEAD });
    sweep(L);
    ok(RQ.TERMINAL.has(RQ.readRequest(L, wake2.id).state), '3. balayage : réveil au processus mort ⇒ clos', RQ.readRequest(L, wake2.id).state);
    const user = RQ.createRequest(L, { project: 'chef', text: 'fais ceci' });
    RQ.startTurn(L, user.id, { turn: 'U1' });
    RQ.addTask(L, user.id, { projet: 'P', demande: 'x' });
    RQ.finishTurn(L, user.id, { turn: 'U1', result: { result: 'lancé' } });
    ok(RQ.readRequest(L, user.id).state === 'suivie', '3. un message de l’utilisateur reste suivi (inchangé)', RQ.readRequest(L, user.id).state);
  }

  // ── 4. archive ─────────────────────────────────────────────────────────────
  console.log('\n── 4. archivage des demandes terminées depuis 24 h');
  {
    const L = path.join(TMP, 'l4');
    const old = iso(Date.now() - 30 * H);
    const done = RQ.createRequest(L, { project: 'chef', text: 'vieille' });
    RQ.startTurn(L, done.id, { turn: 'OLD1' });
    RQ.addTask(L, done.id, { projet: 'beta', demande: 'x' });
    backdate(L, done.id, (x) => { x.state = 'abandonnée'; x.updatedAt = old; x.autoClosed = { from: 'à_traiter', at: old }; x.tasks[0].state = 'à_traiter'; });
    const fresh = RQ.createRequest(L, { project: 'chef', text: 'fraîche' });
    backdate(L, fresh.id, (x) => { x.state = 'terminée'; });
    const out = sweep(L);
    ok(out.archived.includes(done.id) && fs.existsSync(RQ.archiveFileOf(L, done.id)) && !fs.existsSync(RQ.fileOf(L, done.id)), '4. terminée depuis 24 h ⇒ déplacée dans archive/<AAAA-MM>/', JSON.stringify(out.archived));
    ok(!out.archived.includes(fresh.id), '4. terminée récemment ⇒ gardée');
    ok(!RQ.listRequests(L).some(r => r.id === done.id), '4. listRequests ne lit plus l’archive');
    ok(RQ.readRequest(L, done.id)?.id === done.id, '4. readRequest la retrouve (show, retry)');
    const tags = requestTurnTasks(L, { sinceMs: Date.parse(done.createdAt) - H });
    ok(JSON.stringify(tags.get('OLD1')) === JSON.stringify(['beta']), '4. les étiquettes du fil lisent aussi l’archive', JSON.stringify([...tags]));
    const rr = RQ.cmdRetry({ root: ROOT, logsDir: L, id: done.id });
    ok(rr.ok && fs.existsSync(RQ.fileOf(L, done.id)) && !fs.existsSync(RQ.archiveFileOf(L, done.id)), '4. rouverte ⇒ revient dans le registre ouvert', rr.text);
  }

  // ── 5. daily recap ─────────────────────────────────────────────────────────
  console.log('\n── 5. un seul récapitulatif par jour');
  {
    const L = path.join(TMP, 'l1');
    const rec = RQ.dailyRecap(L);
    ok(rec && /\[RÉCAP REGISTRE\]/.test(rec.text) && rec.count >= 3, '5. récapitulatif des clôtures d’office', rec?.text);
    ok(RQ.dailyRecap(L) === null, '5. pas de second récapitulatif le même jour');
    ok(RQ.dailyRecap(path.join(TMP, 'vide')) === null, '5. rien de clos ⇒ aucun message');
  }

  // ── 6. chef's context ──────────────────────────────────────────────────────
  console.log('\n── 6. contexte du chef : ouvertes, récentes d’abord, bornées');
  {
    const L = path.join(TMP, 'l6');
    const ids = [];
    for (let i = 0; i < 14; i++) ids.push(RQ.createRequest(L, { project: 'chef', text: `d${i}`, now: Date.parse('2026-11-01T00:00:00Z') + i * 1000 }).id);
    backdate(L, ids[13], (x) => { x.state = 'terminée'; });
    const o = RQ.openRequests(L, { limit: 10 });
    ok(o.total === 13 && o.list.length === 10 && o.list[0].id === ids[12] && o.list.every(r => r.state !== 'terminée'), '6. openRequests : 10 au plus, la plus récente d’abord, aucune terminée', JSON.stringify(o.list.map(r => r.text)));
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'chef-turn.mjs'), 'utf8');
    ok(/openRequests\(logsDir, \{ limit: CONTEXT_REQUESTS \}\)/.test(src) && !/listRequests\(/.test(src), '6. compactContext ne lit que les demandes ouvertes (bornées)');
  }

  // ── 7. time limit per pass ─────────────────────────────────────────────────
  console.log('\n── 7. limite de temps d’un passage');
  {
    const L = path.join(TMP, 'l7');
    for (let i = 0; i < 6; i++) { const r = RQ.createRequest(L, { project: 'chef', text: `t${i}` }); RQ.startTurn(L, r.id, { turn: `X${i}`, pid: process.pid }); }
    const a = sweep(L, { timeMs: -1 });
    ok(a.deferred === 6, `7. passage sans temps : tout est reporté (${a.deferred})`);
    const b = sweep(L);
    ok(b.deferred === 0, '7. le passage suivant reprend où le précédent s’est arrêté');
  }

  // ── 8. the event loop is never held by a sweep ─────────────────────────────
  console.log('\n── 8. un balayage ne bloque jamais la boucle du serveur');
  {
    const L = path.join(TMP, 'l8');
    fs.mkdirSync(path.join(L, 'requests'), { recursive: true });
    // ~100 MB musician log, and a registry of 2 000 requests (300 open, each with an unacknowledged task).
    const line = JSON.stringify({ type: 'assistant', timestamp: '2026-11-22T00:00:00.000Z', text: 'x'.repeat(1000) }) + '\n';
    const fdb = fs.openSync(path.join(L, 'P.jsonl'), 'w');
    const chunk = line.repeat(1000);
    for (let i = 0; i < 100; i++) fs.writeSync(fdb, chunk);
    fs.closeSync(fdb);
    const stamp = iso(Date.now() - 3 * 24 * H);
    for (let i = 0; i < 2000; i++) {
      const id = `r-20261120T${String(100000 + i).slice(-6)}-${(0xa00000 + i).toString(16)}`;
      const open = i < 300;
      fs.writeFileSync(path.join(L, 'requests', `${id}.json`), JSON.stringify({ id, version: 1, kind: 'message', project: 'chef', text: `d${i}`, createdAt: stamp, updatedAt: open ? iso(Date.now()) : stamp, lastActivityAt: iso(Date.now()),
        state: open ? 'suivie' : 'terminée', turns: [{ turn: `T${i}`, pid: DEAD, end: { end: 'done' } }], answers: [], history: [],
        tasks: open ? [{ n: 1, id: `${id}#1`, projet: 'P', demande: `tâche ${i}`, state: 'lancée', launchedAt: iso(Date.now()), history: [] }] : [] }));
    }
    const runner = createSweepRunner('reconcile');
    let worst = 0, last = Date.now();
    const tick = setInterval(() => { const t = Date.now(); worst = Math.max(worst, t - last - 20); last = t; }, 20);
    const t0 = Date.now();
    const r = await runner.run({ root: ROOT, logsDir: L, timeMs: 60_000 });
    const took = Date.now() - t0;
    clearInterval(tick);
    ok(!r.skipped && r.archived === 1700, `8. passage réel dans le travailleur : 2 000 demandes, 1 700 archivées (${r.archived}), ${took} ms`, JSON.stringify(r).slice(0, 300));
    ok(worst < 1000, `8. boucle jamais bloquée plus de ~1 s pendant le passage (pire retard : ${worst} ms)`);
    // A deliberately blocking job proves the isolation: 3 s of busy work, the loop keeps ticking.
    const sleeper = createSweepRunner('sleep');
    worst = 0; last = Date.now();
    const tick2 = setInterval(() => { const t = Date.now(); worst = Math.max(worst, t - last - 20); last = t; }, 20);
    const p = sleeper.run({ ms: 3000 });
    const skipped = await sleeper.run({ ms: 1 });
    await p;
    clearInterval(tick2);
    ok(worst < 1000, `8. un passage qui bloque 3 s dans le travailleur ne bloque pas la boucle (pire retard : ${worst} ms)`);
    ok(skipped.skipped === true, '8. un passage encore en cours ⇒ le suivant est sauté, jamais deux à la fois');
    const killer = createSweepRunner('sleep', { hardTimeoutMs: 300 });
    let err = null; try { await killer.run({ ms: 5000 }); } catch (e) { err = e; }
    ok(err && /travailleur arrêté/.test(err.message), '8. passage au-delà du délai dur : travailleur arrêté, erreur rendue', err?.message);
    let again = null; try { again = await killer.run({ ms: 1 }); } catch (e) { again = { error: e.message }; }
    ok(again?.slept === 1, '8. le passage suivant repart sur un travailleur neuf (l’ancien ne le fait jamais échouer)', JSON.stringify(again));
    await Promise.all([runner.close(), sleeper.close(), killer.close()]);
    const u = await runJob('unapplied', { logsDir: L, conductor: 'chef', graceMs: 120_000 });
    ok(Array.isArray(u), '8. travail « unapplied » exécutable dans le travailleur');
    const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/createSweepRunner\('reconcile'\)/.test(srv) && /await requestsSweeper\.run\(/.test(srv) && !/rq\.reconcile\(/.test(srv), '8. server.js : la réconciliation passe par le travailleur');
    ok(/createSweepRunner\('unapplied'\)/.test(srv) && /await unappliedSweeper\.run\(/.test(srv) && !/unappliedChefAnswers\(\{/.test(srv), '8. server.js : les réponses non appliquées passent par le travailleur');
    ok(/createSweepRunner\('alerts'\)/.test(srv) && /await alertsSweeper\.run\(/.test(srv) && !/ChefAlerts\.pauseAlerts\(/.test(srv) && !/ChefAlerts\.stallAlerts\(/.test(srv), '8. server.js : les alertes du chef passent par le travailleur');
    ok(/setInterval\(sweepRequests, Number\(process\.env\.ORCH_REQUESTS_SWEEP_MS\) \|\| 60_000\)/.test(srv) && /CHEF_ANSWER_WATCH_MS = Number\(process\.env\.ORCH_CHEF_ANSWER_WATCH_MS\) \|\| 30_000/.test(srv) && /CHEF_ALERTS_SWEEP_MS = Number\(process\.env\.ORCH_CHEF_ALERTS_SWEEP_MS\) \|\| 30_000/.test(srv), '8. mêmes fréquences qu’avant (60 s, 30 s, 30 s) : les vérifications ne sont pas espacées');
  }

  // ── 9. a musician's journal opens fast ─────────────────────────────────────
  console.log('\n── 9. journal d’activité d’un musicien');
  {
    const L = path.join(TMP, 'l9');
    fs.mkdirSync(L, { recursive: true });
    const file = path.join(L, 'big.jsonl');
    const fd = fs.openSync(file, 'w');
    let k = 0;
    const turn = () => { k++; return [
      { type: 'user_prompt', text: `demande ${k}`, timestamp: '2026-11-22T00:00:00.000Z' },
      ...Array.from({ length: 40 }, () => ({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(2000) }] }, timestamp: '2026-11-22T00:00:01.000Z' })),
      { type: 'result', subtype: 'success', is_error: false, result: `fini ${k}`, num_turns: 3, duration_api_ms: 1000, timestamp: '2026-11-22T00:00:02.000Z' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n'; };
    const block = Array.from({ length: 50 }, turn).join('');
    while (fs.fstatSync(fd).size < 200 * MB) fs.writeSync(fd, block);
    fs.closeSync(fd);
    const jc = createJournalCache({ logsDir: L, createJournal });
    let worst = 0, last = Date.now();
    const tick = setInterval(() => { const t = Date.now(); worst = Math.max(worst, t - last - 20); last = t; }, 20);
    const j1 = await jc.get('big', 50);
    clearInterval(tick);
    ok(j1.turns.length === 50 && j1.turns[0].prompt === `demande ${k}` && j1.turns[0].outcome === 'ok', `9. première ouverture : 50 tours, le plus récent d’abord (${j1.turns.length}, « ${j1.turns[0]?.prompt} »)`);
    ok(jc.stats.bytesRead <= 64 * MB, `9. une seule lecture de la fin, jamais deux fois les mêmes octets (${(jc.stats.bytesRead / MB).toFixed(1)} Mo lus pour un journal de 200 Mo)`);
    ok(worst < 1000, `9. la construction ne bloque pas la boucle (pire retard : ${worst} ms)`);
    fs.appendFileSync(file, turn());
    const before = jc.stats.bytesRead;
    const t0 = Date.now();
    const j2 = await jc.get('big', 50);
    const ms = Date.now() - t0;
    ok(jc.stats.bytesRead - before < MB && j2.turns[0].prompt === `demande ${k}` && j2.turns[1].prompt === `demande ${k - 1}`, `9. ouverture suivante : seul l’ajout est lu (${jc.stats.bytesRead - before} octets), dernier tour à jour (« ${j2.turns[0]?.prompt} »)`);
    ok(ms < 2000, `9. ouverture suivante en moins de 2 s (${ms} ms)`);
    const w = await jc.warm(['big', 'absent']);
    ok(w.warmed === 1, '9. préchargement en arrière-plan : chaque musicien ayant un journal');
    const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/journals\.get\(name, want\)/.test(srv) && /journals\.warm\(/.test(srv) && /setInterval\(warmJournals, JOURNAL_WARM_MS\)/.test(srv), '9. server.js : la route et le préchargement passent par le cache incrémental');
    ok(/app\.get\('\/api\/project\/:name\/events', async/.test(srv) && /await readFileTailAsync\(logPath/.test(srv), '9. server.js : /events lit la fin du journal en asynchrone');
  }
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}

console.log(`\n${pass} ok, ${fail} ko`);
process.exit(fail ? 1 : 0);
