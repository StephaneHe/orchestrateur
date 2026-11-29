#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_wake_triage.mjs — fewer useless wakes of the chef (2026-11-28)
// ============================================================================
//
// Protects the user decision of 2026-11-28 (« oui » to the chef's proposal to cut
// the cost of its wakes):
//   1. one event (same process / verification / turn) = ONE item of the batch,
//      duplicates merged (notify report + turn end, « FIN DE PROCESSUS » +
//      « VÉRIFICATION TERMINÉE », pipeline end notice + turn result);
//   2. no wake for what calls for no decision (green verification, green full
//      run, intermediate release, alert handled by a musician in a turn): a
//      digest delivered with the next useful wake, or alone at most once an
//      hour — never lost (survives a restart);
//   3. immediate wake for a failure/refusal, a pause or a question, an action of
//      the user, a delivery;
//   4. measured: chef.wake-log.ndjson lines and scripts/chef-wake-stats.mjs.
//
// The REAL wake block of server.js (from `const WAKE_COALESCE_MS` to
// `loadWakeFromDisk();`) runs in a sandbox (as _test_wake_report_only.mjs);
// the shipped modules are imported, never copied.
//
//   node scripts/_test_chef_wake_triage.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../public/turn-core.js';
import * as WakeTriage from './chef-wake-triage.mjs';
import { wakeItemBody } from './turn-report.mjs';
import { notifyWakeItem, laneTurnWakeItem } from './report-wake.mjs';
import * as BG from './bg-processes.mjs';
import { verifyClosure } from './verify-job.mjs';
import { sweepAlerts, regressionAlerts } from './chef-alerts.mjs';
import { dailyStats, formatStats } from './chef-wake-stats.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const A = SRC.indexOf('const WAKE_COALESCE_MS');
const B = SRC.indexOf('loadWakeFromDisk();', A);
if (A < 0 || B < 0) { console.error('bornes du bloc wake introuvables'); process.exit(2); }
const WAKE_SRC = SRC.slice(A, B);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-triage-'));

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const scenario = (n) => console.log(`\n── ${n}`);

let box = 0;
function sandbox() {
  const dir = fs.mkdtempSync(path.join(TMP, `s${++box}-`));
  const enqueued = [];
  const deps = {
    fs, path, QUEUE_DIR: dir, LOGS_DIR: dir,
    debugLog: () => {}, console: { log: () => {}, error: () => {} },
    readLimitedUntil: () => null, pool: { queue: [] }, poolWithdraw: () => null,
    poolEnqueue: (t) => { enqueued.push(t); return t; },
    observeEntry: () => null, conductorName: () => 'chef', wakeItemBody, WakeTriage,
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const api = new Function(...names, `${WAKE_SRC}
    return { wake, scheduleConductorWake, tryFireWake, tryFireDigest, loadWakeFromDisk, persistWake, WAKE_JOURNAL };`)(...names.map(n => deps[n]));
  const fire = () => {
    api.wake.inFlight = false; api.wake.lastFireAt = 0; api.wake.fireTimes = [];
    const before = enqueued.length;
    api.tryFireWake();
    if (api.wake.timer) { clearTimeout(api.wake.timer); api.wake.timer = null; }
    return enqueued.length > before ? enqueued[enqueued.length - 1] : null;
  };
  const stop = () => { for (const t of [api.wake.timer, api.wake.digestTimer]) if (t) clearTimeout(t); api.wake.timer = null; api.wake.digestTimer = null; };
  const journal = () => { try { return fs.readFileSync(api.WAKE_JOURNAL, 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  return { api, enqueued, fire, stop, journal, dir };
}

const T = 't-20261128T120000-abcdef12';
const turnItem = (extra = {}) => ({ key: `genIA:s:${Math.random()}`, source: 'genIA', outcome: 'done', summary: 'fin du tour', report: 'RAPPORT DU TOUR', events: [`turn:${T}`], wakeGen: 0, ts: Date.now(), ...extra });

// ---------- 1. pure rules ----------------------------------------------------
scenario('règles pures (chef-wake-triage.mjs)');
{
  ok(WakeTriage.wakeNow({ outcome: 'failed', digest: 'verification-verte' }).now === true, 'un échec réveille, même marqué récapitulatif');
  ok(WakeTriage.wakeNow({ outcome: 'question' }).now && WakeTriage.wakeNow({ outcome: 'done', pipelinePause: true }).now, 'une question ou une pause réveille');
  ok(WakeTriage.wakeNow({ outcome: 'done', userAction: { steps: ['x'] }, digest: 'mise-en-prod' }).now, 'une action attendue de l’utilisateur réveille');
  ok(WakeTriage.wakeNow({ outcome: 'done' }).now, 'un résultat sans catégorie (livraison, compte rendu) réveille');
  ok(WakeTriage.wakeNow({ outcome: 'done', digest: 'inventée' }).now, 'une catégorie inconnue ne fait jamais sauter un réveil');
  const v = WakeTriage.wakeNow({ outcome: 'done', digest: 'verification-verte' });
  ok(v.now === false && v.category === 'verification-verte', 'vérification verte ⇒ récapitulatif');
  ok(WakeTriage.eventKeysOf({ events: ['turn:t-123456', 'n’importe quoi', 'turn:t-123456'] }).length === 1, 'clés d’événement validées et uniques');
  const m = WakeTriage.mergeItems({ key: 'a', outcome: 'done', report: 'R1', events: ['verify:v-1'] }, { key: 'b', outcome: 'failed', report: 'R2', events: ['bg:b-1'] });
  ok(m.outcome === 'failed' && /R1/.test(m.report) && /R2/.test(m.report) && m.mergedKeys.length === 2, 'fusion : issue la plus grave, les deux comptes rendus gardés');
  const f = WakeTriage.rememberFired({}, [{ outcome: 'done', events: [`turn:${T}`] }], 1000);
  ok(WakeTriage.lateDuplicate({ outcome: 'done', events: [`turn:${T}`] }, f, 2000), 'même événement après un réveil, pas plus grave ⇒ doublon tardif');
  ok(!WakeTriage.lateDuplicate({ outcome: 'failed', events: [`turn:${T}`] }, f, 2000), 'plus grave ⇒ pas un doublon');
  ok(!WakeTriage.lateDuplicate({ outcome: 'done', mergeOnly: [`turn:${T}`] }, f, 2000), 'clé « fusion seulement » (notify d’un processus détaché) ⇒ jamais un doublon tardif');
  ok(!WakeTriage.lateDuplicate({ outcome: 'done', events: [`turn:${T}`] }, f, 1000 + WakeTriage.FIRED_EVENTS_TTL_MS + 1), 'au-delà de la mémoire des événements : plus un doublon');
  let d = [];
  for (const [tag, s] of [['v0.221.0', 'prod avancée'], ['v0.221.1', 'prod avancée'], ['v0.221.1', 'TERMINÉ : v0.221.1 en service']]) d = WakeTriage.addToDigest(d, WakeTriage.digestEntry({ key: s + tag, source: 'orchestrateur', summary: s, events: [`release:${tag}`] }, 'mise-en-prod', 1)).digest;
  const lines = WakeTriage.digestLines(d);
  ok(d.length === 2 && lines.length === 1 && /v0\.221\.0, v0\.221\.1/.test(lines[0]) && /version finale : v0\.221\.1/.test(lines[0]) && /en service/.test(lines[0]),
    'mises en prod réussies : une ligne, la version servie finale gardée, les intermédiaires seulement listées');
  ok(!WakeTriage.digestDue(d, { now: 1 + 59 * 60_000 }) && WakeTriage.digestDue(d, { now: 1 + 61 * 60_000 }), 'récapitulatif seul : dû après une heure d’attente');
  ok(!WakeTriage.digestDue(d, { now: 1 + 61 * 60_000, lastDigestAt: 30 * 60_000 }), 'au plus un récapitulatif seul par heure');
}

// ---------- 2. doublons fusionnés (server.js réel) ---------------------------
scenario('doublons fusionnés : compte rendu notify + fin du même tour = UN élément');
{
  const s = sandbox();
  const n = notifyWakeItem({ target: 'chef', text: 'COMPTE RENDU\nACTION_UTILISATEUR: brancher le disque', source: 'genIA', fleet: ['genIA'], turnCallback: 'chef', lane: null, notifyId: 'n1', mergeOnly: [`turn:${T}`] });
  s.api.scheduleConductorWake(n);
  s.api.scheduleConductorWake(turnItem());
  ok(s.api.wake.pending.length === 1, 'un seul élément dans le lot');
  const t = s.fire();
  ok(t && /lot=1/.test(t.text) && /COMPTE RENDU/.test(t.text) && /RAPPORT DU TOUR/.test(t.text), 'le réveil porte les deux textes, en un élément');
  ok(/fusionnés/.test(t.text) && /action attendue de l’utilisateur/.test(t.text), 'la fusion est dite, l’action attendue de l’utilisateur gardée');
  ok(s.journal().some(e => e.event === 'merged') && s.journal().some(e => e.lot === 1 && e.merged === 1), 'journal : fusion et compte au tir');
  s.stop();
}
scenario('doublons fusionnés : FIN DE PROCESSUS + VÉRIFICATION TERMINÉE de la même vérification');
{
  const s = sandbox();
  s.api.scheduleConductorWake({ key: 'notify:orchestrateur-dev:n2', source: 'orchestrateur-dev', outcome: 'done', summary: 'v', report: '[VÉRIFICATION TERMINÉE v-20261128T100000-aaaaaa] — ROUGE', events: ['verify:v-20261128T100000-aaaaaa'] });
  s.api.scheduleConductorWake({ key: 'bg:b-20261128T100000-bbbbbb', source: 'orchestrateur-dev', outcome: 'failed', summary: '✕ vérification', report: '[FIN DE PROCESSUS b-…] échec', events: ['bg:b-20261128T100000-bbbbbb', 'verify:v-20261128T100000-aaaaaa'] });
  ok(s.api.wake.pending.length === 1 && s.api.wake.pending[0].outcome === 'failed', 'un élément, issue « échec » gardée');
  s.stop();
}
scenario('doublon tardif : l’avis de fin de l’exécution arrive après le réveil du tour');
{
  const s = sandbox();
  s.api.scheduleConductorWake(turnItem());
  ok(s.fire() !== null, 'le résultat du tour réveille');
  s.api.scheduleConductorWake({ key: 'bg:b-late', source: 'genIA', outcome: 'done', summary: '✓ exécution de pipeline — réussi', report: 'FIN', events: ['bg:b-late', `turn:${T}`] });
  ok(s.api.wake.pending.length === 0 && s.api.wake.digest.length === 1 && s.api.wake.digest[0].category === 'doublon', 'même tour, pas plus grave ⇒ récapitulatif « doublon », pas de réveil');
  s.api.scheduleConductorWake({ key: 'bg:b-late2', source: 'genIA', outcome: 'failed', summary: '✕', report: 'ÉCHEC', events: ['bg:b-late2', `turn:${T}`] });
  ok(s.api.wake.pending.length === 1, 'plus grave (échec) ⇒ réveil');
  s.api.wake.pending = [];
  s.api.scheduleConductorWake({ key: 'notify:genIA:n9', source: 'genIA', outcome: 'done', summary: 'processus détaché fini', report: 'v3 terminée', mergeOnly: [`turn:${T}`] });
  ok(s.api.wake.pending.length === 1, 'compte rendu d’un processus détaché qui a hérité du tour ⇒ réveil (jamais pris pour un doublon)');
  s.stop();
}

// ---------- 3. vert sans suite ⇒ récap, pas de réveil ; échec ⇒ réveil -------
scenario('vert sans suite ⇒ récapitulatif, aucun réveil ; échec ⇒ réveil immédiat avec le récapitulatif');
{
  const s = sandbox();
  s.api.scheduleConductorWake({ key: 'bg:b-green', source: 'psyAI', outcome: 'done', summary: '✓ vérification détachée — réussi : vérification verte', report: 'x', digest: 'verification-verte', events: ['verify:v-green'] });
  s.api.scheduleConductorWake({ key: 'bg:b-full', source: 'psyAI', outcome: 'done', summary: '✓ non-régression d’inactivité — réussi', digest: 'full-verte', events: ['idle:i-1'] });
  ok(s.api.wake.pending.length === 0 && !s.api.wake.timer, 'aucun élément en lot, aucun tir armé');
  ok(s.fire() === null && s.enqueued.length === 0, 'aucun ticket pour le chef');
  ok(s.api.wake.digest.length === 2, 'les deux avis attendent dans le récapitulatif');
  s.api.scheduleConductorWake({ key: 'bg:b-red', source: 'psyAI', outcome: 'failed', summary: '✕ vérification ROUGE', report: 'ROUGE' });
  ok(s.api.wake.pending.length === 1, 'l’échec part en lot aussitôt');
  const t = s.fire();
  ok(t && /ROUGE/.test(t.text) && /Récapitulatif \(2 avis/.test(t.text) && /vérification verte/.test(t.text) && /non-régression complète verte/.test(t.text), 'le réveil de l’échec emporte le récapitulatif');
  ok(s.api.wake.digest.length === 0, 'récapitulatif vidé une fois livré');
  ok(s.journal().filter(e => e.event === 'digested').length === 2 && s.journal().some(e => e.lot === 1 && e.digest === 2), 'journal : mises au récapitulatif et livraison comptées');
  s.stop();
}
scenario('récapitulatif seul : au plus une fois par heure, jamais perdu (redémarrage compris)');
{
  const s = sandbox();
  s.api.scheduleConductorWake({ key: 'bg:rel', source: 'orchestrateur', outcome: 'done', summary: 'TERMINÉ : v0.224.0 en service', digest: 'mise-en-prod', events: ['release:v0.224.0'] });
  s.api.tryFireDigest();
  ok(s.enqueued.length === 0, 'avant une heure : rien');
  s.stop();
  // restart: the sidecar is reloaded by a fresh server block
  const s2 = sandbox();
  fs.copyFileSync(path.join(s.dir, 'chef.wake.json'), path.join(s2.dir, 'chef.wake.json'));
  s2.api.loadWakeFromDisk();
  ok(s2.api.wake.digest.length === 1 && s2.api.wake.digest[0].source === 'orchestrateur', 'le récapitulatif survit au redémarrage');
  s2.api.wake.digest = s2.api.wake.digest.map(d => ({ ...d, at: Date.now() - 61 * 60_000 }));
  s2.api.tryFireDigest();
  const t = s2.enqueued[0];
  ok(t && /^\[RÉCAPITULATIF n=1\]/.test(t.text) && /v0\.224\.0/.test(t.text) && /Ne relance rien/.test(t.text), 'après une heure : un réveil « récapitulatif » seul');
  s2.api.scheduleConductorWake({ key: 'bg:rel2', source: 'orchestrateur', outcome: 'done', summary: 'TERMINÉ : v0.224.1', digest: 'mise-en-prod', events: ['release:v0.224.1'] });
  s2.api.wake.digest = s2.api.wake.digest.map(d => ({ ...d, at: Date.now() - 61 * 60_000 }));
  s2.api.tryFireDigest();
  ok(s2.enqueued.length === 1 && s2.api.wake.digest.length === 1, 'un second récapitulatif dans l’heure : attend (pas perdu)');
  ok(s2.journal().some(e => e.event === 'digest-fired' && e.lot === 1), 'journal : récapitulatif seul compté');
  s2.stop();
}

// ---------- 4. producers -----------------------------------------------------
scenario('registre des processus de fond : événement et catégorie portés par l’avis');
{
  const base = { id: 'b-20261128T042416-64154b', project: 'orchestrateur-dev', state: 'closed', delivery: { pending: true } };
  const rel = { ...base, kind: 'auto-release', ref: 'v0.221.1', closure: { outcome: 'ok' }, notice: { outcome: 'ok' } };
  const restart = { ...base, id: 'b-20261128T051838-3b0e15', kind: 'prod-jump-restart', ref: 'v0.221.1', closure: { outcome: 'ok' }, notice: { outcome: 'ok' } };
  ok(BG.noticeEvents(rel).includes('release:v0.221.1') && BG.noticeEvents(restart).includes('release:v0.221.1'), 'mise en prod et redémarrage de la même release : même événement');
  ok(BG.chefDigestOf(rel) === 'mise-en-prod' && BG.chefDigestOf({ ...rel, notice: { outcome: 'refused' } }) === null, 'mise en prod réussie ⇒ récapitulatif ; refusée ⇒ réveil');
  ok(BG.chefDigestOf({ ...base, kind: 'idle-regression', notice: { outcome: 'ok' }, closure: {} }) === 'full-verte', 'complète d’inactivité verte ⇒ récapitulatif');
  ok(BG.chefDigestOf({ ...base, kind: 'lane-integration', notice: { outcome: 'ok' }, closure: {} }) === null, 'intégration réussie (livraison) ⇒ réveil');
  const job = { id: 'v-20261128T100000-aaaaaa', outcome: 'ok', command: 'x', cwd: '.', logFile: 'l' };
  ok(verifyClosure({ ...job, wake: 'musician' }).chefDigest === 'verification-verte', 'vérification verte, le musicien poursuit ⇒ récapitulatif');
  ok(!verifyClosure({ ...job, wake: 'chef' }).chefDigest, 'vérification verte que le chef doit poursuivre (--wake chef) ⇒ réveil');
  ok(!verifyClosure({ ...job, outcome: 'ko', wake: 'musician' }).chefDigest, 'vérification rouge ⇒ réveil');
  const items = [];
  const entries = [rel, { ...base, id: 'b-20261128T112007-fe55f8', kind: 'pipeline-run', ref: 'p-1', closure: { outcome: 'paused', events: [`turn:${T}`] }, notice: { outcome: 'paused', short: 's', text: 't' } }]
    .map(e => ({ ...e, notice: { short: 's', text: 't', ...e.notice } }));
  await BG.deliverNotices(TMP, { conductor: 'chef', userLine: () => {}, wakeChef: (it) => items.push(it), wakeMusician: () => {}, musicianLine: () => {} }, { entries });
  ok(items[0]?.digest === 'mise-en-prod' && items[0].events.includes('release:v0.221.1'), 'l’élément de réveil porte sa catégorie et son événement');
  ok(items[1]?.outcome === 'ask_chef' && items[1].awaitingChef && items[1].events.includes(`turn:${T}`), 'une pause n’est plus un « échec » : même gravité que le tour qui l’a annoncée');
  const lt = laneTurnWakeItem({ type: 'system', subtype: 'lane_turn_end', lane: 1, callback: 'chef', task: 'x', turnId: T, report: 'ok' }, { project: 'orchestrateur-dev' });
  ok(lt?.events?.[0] === `turn:${T}`, 'fin du tour d’un couloir : son tour est l’événement');
}
scenario('alertes : prise en charge par un musicien en tour ⇒ récapitulatif, pas de réveil');
{
  const logsDir = fs.mkdtempSync(path.join(TMP, 'alerts-'));
  const read = () => ({ running: [], recent: [{ id: 'r-1', status: 'error', mode: 'full', startedAt: '2026-11-28T14:00:00Z', endedAt: '2026-11-28T14:45:54Z', launcher: { by: 'x', project: 'orchestrateur-dev' } }] });
  const busyAlerts = regressionAlerts({ dirs: [{ project: 'orchestrateur-dev', dir: '.' }], since: '2026-11-01', busy: () => ({ state: 'live' }), read });
  const freeAlerts = regressionAlerts({ dirs: [{ project: 'orchestrateur-dev', dir: '.' }], since: '2026-11-01', busy: () => null, read });
  ok(busyAlerts[0]?.handledByTurn === true && freeAlerts[0]?.handledByTurn === false, 'prise en charge par un tour en cours : marquée');
  const digested = [], enq = [];
  const run = (alerts) => sweepAlerts({ root: ROOT, logsDir, settings: () => ({ enabled: true, since: '2026-11-01', stallMin: 10 }), collect: () => alerts, chefBusy: () => false,
    enqueue: (x) => { enq.push(x); return 'm-1'; }, digest: (a, line) => digested.push({ a, line }) });
  run(busyAlerts);
  ok(digested.length === 1 && enq.length === 0 && /en tour/.test(digested[0].line), 'alerte prise en charge : au récapitulatif, aucun ticket');
  const logsDir2 = fs.mkdtempSync(path.join(TMP, 'alerts-'));
  sweepAlerts({ root: ROOT, logsDir: logsDir2, settings: () => ({ enabled: true, since: '2026-11-01', stallMin: 10 }), collect: () => freeAlerts, chefBusy: () => false,
    enqueue: (x) => { enq.push(x); return 'm-2'; }, digest: (a) => digested.push({ a }) });
  ok(enq.length === 1 && digested.length === 1, 'alerte sans prise en charge : réveil immédiat');
}

// ---------- 5. wiring --------------------------------------------------------
scenario('câblage : notify.mjs, verify-job, server.js');
{
  const notify = fs.readFileSync(path.join(ROOT, 'scripts', 'notify.mjs'), 'utf8');
  ok(/turnId: process\.env\.ORCH_TURN_ID/.test(notify), 'notify.mjs transmet le tour qui envoie');
  const vj = fs.readFileSync(path.join(ROOT, 'scripts', 'verify-job.mjs'), 'utf8');
  ok(/event: `verify:\$\{job\.id\}`/.test(vj), 'verify-job --wake chef nomme sa vérification');
  ok(/function deliverNotify\(\{[^}]*turnId, event/.test(SRC) && /mergeOnly = WakeTriage\.eventList\(WakeTriage\.turnEvent\(turnId\)\)[\s\S]{0,400}notifyWakeItem\(\{[^}]*events, mergeOnly \}\)/.test(SRC), 'server.js : le tour d’un compte rendu est une clé « fusion seulement »');
  ok(/events: WakeTriage\.eventList\(WakeTriage\.turnEvent\(ev\.orch_turn\)\)/.test(SRC), 'server.js : le résultat d’un tour attendu nomme son tour');
  ok(/digest: \(a, line\) => digestWakeItem\(/.test(SRC), 'server.js : les alertes prises en charge vont au récapitulatif');
}

// ---------- 6. measure -------------------------------------------------------
scenario('mesure : réveils du chef par jour (chef-wake-stats.mjs)');
{
  const pool = [
    { ts: '2026-11-28T01:00:00Z', event: 'enqueued', class: 'point' }, { ts: '2026-11-28T02:00:00Z', event: 'enqueued', class: 'decision' },
    { ts: '2026-11-28T03:00:00Z', event: 'enqueued', class: 'user' }, { ts: '2026-11-28T03:00:01Z', event: 'running', class: 'point' },
    { ts: '2026-11-29T01:00:00Z', event: 'enqueued', class: 'point' },
  ].map(e => JSON.stringify(e));
  const wl = [
    { ts: '2026-11-29T01:00:00Z', gen: 1, lot: 2, merged: 1, digest: 3 }, { ts: '2026-11-29T00:30:00Z', event: 'merged' },
    { ts: '2026-11-29T00:20:00Z', event: 'digested' }, { ts: '2026-11-29T05:00:00Z', event: 'digest-fired', lot: 1 },
  ].map(e => JSON.stringify(e));
  const d = dailyStats({ poolLines: pool, wakeLines: wl });
  ok(d['2026-11-28'].wakes === 2 && d['2026-11-28'].user === 1, 'avant : réveils (point + décision) comptés à part des messages de l’utilisateur');
  ok(d['2026-11-29'].callbackFires === 1 && d['2026-11-29'].items === 2 && d['2026-11-29'].merged === 1 && d['2026-11-29'].digested === 1 && d['2026-11-29'].digestOnly === 1, 'après : fusions, récapitulatif et récapitulatifs seuls comptés');
  ok(/\| 2026-11-28 \| 2 \|/.test(formatStats(d)), 'tableau lisible');
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
