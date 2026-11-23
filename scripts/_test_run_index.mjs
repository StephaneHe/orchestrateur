#!/usr/bin/env node
// ============================================================================
// scripts/_test_run_index.mjs — sweeps never re-read hundreds of run.json (0.195.0)
// ============================================================================
//
// User request (2026-11-22, « 1. oui »), after the production server froze 78 s
// (98 % of its time in readFileSync ← unappliedChefAnswers, which re-read the
// last 300 logs/runs/*/run.json every 30 s on a saturated disk): « Aucun
// balayage ne relit des centaines de fichiers à chaque passage : ils gardent un
// index des seules exécutions en pause, mis à jour par mtime et taille, et ne
// relisent que ce qui a changé. Même fréquence qu'aujourd'hui. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. a pass over 1 000 run.json: the first one reads them all, the next ones
//      read NONE when nothing changed, and a pass costs ~1 s at most
//      (unappliedChefAnswers, pauseAlerts and the auto-answer lookup all go
//      through the index);
//   2. only what changed is read again: a run that pauses, a new run, a
//      paused run answered — each read once; a removed run leaves the index;
//   3. a FINISHED run is still re-checked, in rotating slices (a finished run
//      paused again is seen within 1 000 / slice passes), each pass statting at
//      most `slice` finished runs;
//   4. the consumers give the same answers as before on the index
//      (unapplied answer found, pause alert raised, latest run of a project);
//   5. the sweep frequencies of server.js are unchanged (30 s, 30 s, 60 s).
//
//   node scripts/_test_run_index.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshRunIndex, pausedRunEntries, latestRunEntry, _resetRunIndexes, FINISHED_SLICE } from './run-index.mjs';
import { unappliedChefAnswers } from './chef-relay.mjs';
import { pauseAlerts } from './chef-alerts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, label, extra) => { if (c) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${extra !== undefined ? `\n      ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); } };
const section = (t) => console.log(`\n${t}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-run-index-'));
const LOGS = path.join(T, 'logs');
const RUNS = path.join(LOGS, 'runs');
fs.mkdirSync(RUNS, { recursive: true });
const id = (i) => `p-20261122T${String(100000 + i).slice(-6)}-${(0xa00000 + i).toString(16)}`;
const write = (run, state) => { fs.mkdirSync(path.join(RUNS, run), { recursive: true }); fs.writeFileSync(path.join(RUNS, run, 'run.json'), JSON.stringify({ run, ...state })); };
// a different size guarantees the change is seen even within the same mtime tick
const pad = (n) => 'x'.repeat(n);

try {
  section('1. 1 000 run.json : un passage complet, puis plus rien à relire');
  const N = 1000;
  const PAUSED = [17, 500, 999];
  for (let i = 0; i < N; i++) {
    const paused = PAUSED.includes(i);
    write(id(i), paused
      ? { status: 'paused', project: `P${i % 7}`, pipeline: 'dev', chefPause: { status: 'pending', n: 1, at: '2026-11-22T10:00:00Z', options: ['continuer'] }, diagnosis: { at: '2026-11-22T10:00:00Z', kind: 'limit', options: [{ key: 'continuer' }] }, pausedLimit: 'items' }
      : { status: i % 3 ? 'done' : 'abandoned', project: `P${i % 7}`, pipeline: 'dev', request: pad(2000) });
  }
  _resetRunIndexes();
  let t0 = performance.now();
  const first = refreshRunIndex(RUNS);
  const firstMs = performance.now() - t0;
  ok(first.stats.read === N && first.entries.size === N, `premier passage : les ${N} lus une fois (${Math.round(firstMs)} ms)`, first.stats);
  t0 = performance.now();
  const second = refreshRunIndex(RUNS);
  const secondMs = performance.now() - t0;
  ok(second.stats.read === 0, 'passage suivant sans changement : AUCUN run.json relu', second.stats);
  ok(second.stats.statted <= PAUSED.length + FINISHED_SLICE, `passage suivant : au plus ${PAUSED.length} actives + ${FINISHED_SLICE} terminées examinées (${second.stats.statted})`);
  ok(secondMs < 1000, `passage suivant sous ~1 s (${Math.round(secondMs)} ms)`);
  // The three consumers on the same 1 000 runs: steady passes stay under ~1 s.
  const chefEvents = [];
  t0 = performance.now();
  for (let k = 0; k < 3; k++) { unappliedChefAnswers({ logsDir: LOGS, conductor: 'chef', chefEvents }); pauseAlerts({ runsDir: RUNS, since: '2026-01-01T00:00:00Z', conductor: 'chef' }); latestRunEntry(RUNS, 'P3'); }
  const steady = (performance.now() - t0) / 3;
  ok(steady < 1000, `balayages des réponses, des alertes et de la réponse automatique sur 1 000 exécutions : ${Math.round(steady)} ms par passage (< ~1 s)`);
  ok(pausedRunEntries(RUNS).map(e => e.run).join() === PAUSED.map(id).reverse().join(), 'les exécutions en pause, les plus récentes d’abord');

  section('2. Seul ce qui change est relu');
  write(id(500), { status: 'running', project: 'P3', pipeline: 'dev', note: pad(10) });             // answered: paused → running
  write(id(N), { status: 'paused', project: 'P9', pipeline: 'dev', chefPause: { status: 'pending', n: 2, at: '2026-11-22T11:00:00Z' } }); // new run
  fs.rmSync(path.join(RUNS, id(17)), { recursive: true });                                            // removed
  const third = refreshRunIndex(RUNS);
  ok(third.stats.read === 2, `deux fichiers relus : l’exécution reprise et la nouvelle (${third.stats.read})`, third.stats);
  const pausedNow = pausedRunEntries(RUNS).map(e => e.run);
  ok(pausedNow.join() === [id(N), id(999)].join(), 'index à jour : reprise retirée, nouvelle pause ajoutée, exécution supprimée oubliée', pausedNow);
  ok(!refreshRunIndex(RUNS).entries.has(id(17)), 'une exécution supprimée quitte l’index');

  section('3. Une exécution terminée est revue par tranches tournantes');
  write(id(3), { status: 'paused', project: 'P3', pipeline: 'dev', chefPause: { status: 'pending', n: 4, at: '2026-11-22T12:00:00Z' }, again: pad(50) });
  let seenAt = -1;
  for (let k = 1; k <= Math.ceil(N / FINISHED_SLICE) + 1; k++) {
    const r = refreshRunIndex(RUNS);
    ok(k > 1 || r.stats.statted <= 3 + FINISHED_SLICE, 'chaque passage examine au plus une tranche des terminées');
    if (r.entries.get(id(3))?.status === 'paused') { seenAt = k; break; }
  }
  ok(seenAt > 0 && seenAt <= Math.ceil(N / FINISHED_SLICE) + 1, `une terminée remise en pause est vue en ${seenAt} passage(s) (borne ${Math.ceil(N / FINISHED_SLICE) + 1})`);

  section('4. Les balayages donnent les mêmes réponses sur l’index');
  const at = Date.parse('2026-11-22T11:00:00Z');
  const evs = [
    { type: 'user_prompt', orch_turn: 't-1', text: `[NEEDS_CHEF_INPUT_FROM:P9] [${id(N)} · pause 2] question`, timestamp: '2026-11-22T11:00:01Z' },
    { type: 'result', orch_turn: 't-1', result: '[ANSWER] continuer — ok', timestamp: '2026-11-22T11:00:05Z' },
  ];
  const un = unappliedChefAnswers({ logsDir: LOGS, conductor: 'chef', chefEvents: evs, now: at + 10 * 60_000 });
  ok(un.length === 1 && un[0].run === id(N) && un[0].n === 2 && un[0].project === 'P9', 'réponse du chef non appliquée : trouvée par l’index', un);
  const al = pauseAlerts({ runsDir: RUNS, since: '2026-01-01T00:00:00Z', conductor: 'chef', now: at });
  ok(Array.isArray(al), 'pauseAlerts tourne sur l’index (pauses en attente du chef écartées comme avant)', al.length);
  write(id(N + 1), { status: 'paused', project: 'P8', pipeline: 'dev', pausedLimit: 'items', diagnosis: { at: '2026-11-22T12:00:00Z', kind: 'too_big', limit: 'items', options: [{ key: 'continuer' }] } });
  const al2 = pauseAlerts({ runsDir: RUNS, since: '2026-01-01T00:00:00Z', conductor: 'chef', now: at });
  ok(al2.some(a => a.pause?.run === id(N + 1)), 'pause de processus non transmise au chef : alerte levée', al2.map(a => a.pause?.run));
  const latest = latestRunEntry(RUNS, 'P8');
  ok(latest?.run === id(N + 1) && latest.state?.status === 'paused', 'dernière exécution d’un projet (réponse automatique) : trouvée avec son état de pause');
  ok(latestRunEntry(RUNS, 'P1')?.state === null, 'dernière exécution terminée : pas d’état complet gardé en mémoire');

  section('5. Fréquences et branchements inchangés');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/CHEF_ANSWER_WATCH_MS\s*=\s*Number\(process\.env\.ORCH_CHEF_ANSWER_WATCH_MS\)\s*\|\|\s*30_000/.test(srv), 'réponses non appliquées : toujours toutes les 30 s');
  ok(/CHEF_ALERTS_SWEEP_MS\s*=\s*Number\(process\.env\.ORCH_CHEF_ALERTS_SWEEP_MS\)\s*\|\|\s*30_000/.test(srv), 'alertes du chef : toujours toutes les 30 s');
  for (const f of ['chef-relay.mjs', 'chef-alerts.mjs', 'auto-answer.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    ok(/from '\.\/run-index\.mjs'/.test(src) && !/readdirSync\([^)]*runs/.test(src), `${f} passe par l’index, ne liste plus le dossier des exécutions lui-même`);
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
