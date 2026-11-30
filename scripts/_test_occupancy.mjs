#!/usr/bin/env node
// ============================================================================
// scripts/_test_occupancy.mjs — occupancy of lanes and queues, readable on the
// dashboard and in the musician's page (0.233.0)
// ============================================================================
// User request (2026-11-27, verbatim): « Il faudra aussi penser, après tout ce
// qui est en ligne, à un affichage clair sur le dashboard et dans la page du
// musicien, de l'occupation des files… »
//
// Protected (permanent requirement test):
//   1. per musician (GET /api/activity, byProject[p].occupancy, built by
//      scripts/live-activity.mjs occupancyOf): which lanes are taken — by a
//      turn or by a parked task, with its title and since when —, which
//      detached verification holds the main checkout (a lane's job never
//      does, a dead runner never does, a delivery just committed still does),
//      and every queued task with its state, ready or held with the reason;
//   2. one rendering (public/activity-board.js occupancyHtml), used by the
//      « Activité en cours » panel of the dashboard (every musician with
//      something to say) and by the musician's page (salle.js
//      renderDiveOccupancy, block .dive-occupancy); text is escaped.
//
//   node scripts/_test_occupancy.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { collectActivity, occupancyOf } from './live-activity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0, passed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};
const section = async (title, fn) => {
  console.log(`\n── ${title}`);
  try { await fn(); } catch (e) { ok(false, `${title} : ${e.message}`); }
};
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'occupancy-'));
// One long-lived process stands for every « alive » pid of the fixtures.
const keep = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e6)'], { stdio: 'ignore', windowsHide: true });
const DEAD = 2147483646;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };

function makeRoot(name, projects) {
  const root = path.join(TMP, name);
  const list = projects.map(p => ({ path: path.join(root, 'dev', p.name), ...p }));
  for (const p of list) fs.mkdirSync(p.path, { recursive: true });
  writeJson(path.join(root, 'config.json'), { conductor: 'chef', projects: [{ name: 'chef', path: path.join(root, 'dev', 'chef') }, ...list] });
  return root;
}
const job = (root, project, id, patch = {}) => writeJson(path.join(root, 'logs', 'verify-jobs', `${id}.json`), {
  id, project, label: 'ciblée v0.233.0', command: 'node scripts/regression.mjs --targeted', state: 'running',
  runnerPid: keep.pid, createdAt: iso(1_200_000), startedAt: iso(900_000), ...patch,
});

try {
  const JOB = 'v-20261130T080000-abc123';
  const RUN = 'p-20261130T070000-def456';

  await section('1. Occupation d’un musicien : couloirs, copie principale, file', () => {
    const root = makeRoot('one', [{ name: 'dev', maxParallel: 3 }, { name: 'calme' }]);
    const logs = path.join(root, 'logs');
    // Lane 0 (main checkout): a turn holds it.
    writeJson(path.join(logs, 'dev.turnlock'), { pid: keep.pid, at: iso(600_000), turn: 't-0' });
    // Lane 1: a task parked waiting for an answer (no live turn).
    writeJson(path.join(logs, 'lanes', 'dev', '1.task.json'), { task: 't-20261130T060000-11111111', title: 'Écran <réglages>', state: 'input', lane: 1, startedAt: iso(1_800_000) });
    // Lane 2: free (a dead holder's lock does not count).
    writeJson(path.join(logs, 'lanes', 'dev', '2.turnlock'), { pid: DEAD, at: iso(60_000) });
    job(root, 'dev', JOB);
    writeJson(path.join(logs, 'queue', 'dev.json'), [
      { id: 'q1', prompt: 'Corriger   la file\n(1)', enqueuedAt: iso(300_000), heldBy: { kind: 'verifying', job: JOB, why: `la vérification détachée ${JOB} utilise la copie principale` } },
      { id: 'q2', prompt: 'Deuxième tâche', enqueuedAt: iso(120_000) },
      { id: 'q3', prompt: 'Troisième', enqueuedAt: iso(60_000), heldBy: { kind: 'paused-run', run: RUN, why: `exécution ${RUN} en pause` } },
    ]);
    const a = collectActivity(root);
    const o = a.byProject.dev.occupancy;
    ok(!!o, 'GET /api/activity donne l’occupation de chaque musicien (byProject.dev.occupancy)', a.byProject.dev);
    ok(o.lanes.length === 3 && o.counts.taken === 2, 'couloirs : 2 occupés sur 3', o.lanes);
    ok(o.lanes[0].taken && o.lanes[0].turn && o.lanes[0].sinceMs >= 590_000, 'copie principale : tour en cours, depuis quand', o.lanes[0]);
    ok(o.lanes[1].taken && !o.lanes[1].turn && o.lanes[1].task?.title === 'Écran <réglages>' && o.lanes[1].task.state === 'input' && o.lanes[1].sinceMs >= 1_790_000,
      'couloir 1 : la tâche garée (titre, état, depuis quand) l’occupe sans tour vivant', o.lanes[1]);
    ok(!o.lanes[2].taken, 'couloir 2 : libre (verrou d’un processus mort)', o.lanes[2]);
    ok(o.mainCopy?.job === JOB && o.mainCopy.state === 'running' && /ciblée v0\.233\.0/.test(o.mainCopy.label) && o.mainCopy.sinceMs >= 890_000,
      'la vérification qui tient la copie principale est nommée, avec son état et sa durée', o.mainCopy);
    ok(o.queue.map(t => t.state).join() === 'held,ready,held' && o.counts.ready === 1 && o.counts.held === 2, 'file : état de chaque tâche (retenue, prête, retenue)', o.queue);
    ok(o.queue[0].hold === 'verifying' && o.queue[0].ref === JOB && /utilise la copie principale/.test(o.queue[0].why) && o.queue[0].head === 'Corriger la file (1)',
      'tâche retenue : sa raison et la vérification qui la retient', o.queue[0]);
    ok(o.queue[2].hold === 'paused-run' && o.queue[2].ref === RUN, 'tâche retenue par une exécution en pause : nommée', o.queue[2]);
    const c = a.byProject.calme.occupancy;
    ok(c && c.counts.taken === 0 && !c.mainCopy && c.queue.length === 0, 'musicien au calme : couloir libre, file vide', c);
  });

  await section('2. Qui tient la copie principale', () => {
    const root = makeRoot('main', [{ name: 'couloir' }, { name: 'mort' }, { name: 'livre' }, { name: 'ancien' }]);
    job(root, 'couloir', 'v-20261130T080001-aaaaaa', { lane: true });
    job(root, 'mort', 'v-20261130T080002-bbbbbb', { runnerPid: DEAD });
    job(root, 'livre', 'v-20261130T080003-cccccc', { state: 'done', outcome: 'ok', commit: 'fix: x (v1.0.1)', endedAt: iso(30_000) });
    job(root, 'ancien', 'v-20261130T080004-dddddd', { state: 'done', outcome: 'ok', commit: 'fix: y (v1.0.2)', endedAt: iso(600_000) });
    const a = collectActivity(root);
    ok(!a.byProject.couloir.occupancy.mainCopy, 'la vérification d’un couloir ne tient jamais la copie principale', a.byProject.couloir.occupancy);
    ok(!a.byProject.mort.occupancy.mainCopy, 'un coureur mort ne tient rien', a.byProject.mort.occupancy);
    const l = a.byProject.livre.occupancy.mainCopy;
    ok(l?.delivery === true && l.state === 'delivered', 'une livraison commitée à l’instant la tient encore (réveil du musicien d’abord)', l);
    ok(!a.byProject.ancien.occupancy.mainCopy, 'une livraison ancienne ne la tient plus', a.byProject.ancien.occupancy);
    const pure = occupancyOf({ lanes: [{ lane: 0, busy: false, task: null }], queue: [] });
    ok(Object.isFrozen(pure) && Object.isFrozen(pure.lanes[0]) && pure.counts.taken === 0, 'occupancyOf : pure, résultat figé');
  });

  await section('3. Rendu : volet du tableau de bord et page du musicien', () => {
    const ctx = { console, Date };
    ctx.globalThis = ctx; ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('public/activity-core.js'), ctx);
    vm.runInContext(read('public/activity-board.js'), ctx);
    const B = ctx.ActivityBoard;
    if (!B?.occupancyHtml || !B?.occupancyBoardHtml) throw new Error('ActivityBoard.occupancyHtml / occupancyBoardHtml absents');
    const occ = occupancyOf({
      lanes: [{ lane: 0, busy: true, since: iso(600_000), task: null },
        { lane: 1, busy: false, task: { id: 't-1', title: 'Écran <réglages>', state: 'input', startedAt: iso(1_800_000) } },
        { lane: 2, busy: false, task: null }],
      mainJob: { id: JOB, label: 'ciblée v0.233.0', state: 'running', startedAt: iso(900_000) },
      queue: [{ id: 'q1', prompt: 'Corriger la file', enqueuedAt: iso(300_000), heldBy: { kind: 'verifying', job: JOB, why: 'attend la fin de la vérification' } },
        { id: 'q2', prompt: 'Deuxième tâche', enqueuedAt: iso(120_000) }],
    });
    const html = B.occupancyHtml(occ, { name: 'dev' });
    ok(/couloirs 2\/3 occupés/.test(html) && /file 2 tâches \(1 prête, 1 retenue\)/.test(html), 'en-tête : couloirs occupés et file (prêtes, retenues)', html);
    ok(/copie principale : tour en cours · depuis 10 min/.test(html), 'copie principale : tour en cours et depuis quand', html);
    ok(/couloir 1 : « Écran &lt;réglages&gt; » — attend une réponse · depuis 30 min/.test(html) && !/<réglages>/.test(html), 'couloir 1 : tâche, état, durée — texte échappé', html);
    ok(/couloir 2 : libre/.test(html), 'couloir libre dit libre', html);
    ok(new RegExp(`copie principale tenue par la vérification ${JOB} « ciblée v0\\.233\\.0 » — en cours · depuis 15 min`).test(html), 'la vérification qui tient la copie principale', html);
    ok(new RegExp(`⏸ retenue \\(vérification ${JOB}\\) · « Corriger la file »`).test(html) && /attend la fin de la vérification/.test(html), 'tâche retenue : avec sa raison', html);
    ok(/▶ prête · « Deuxième tâche »/.test(html), 'tâche prête', html);
    const board = B.occupancyBoardHtml({ byProject: { dev: { occupancy: occ }, calme: { occupancy: occupancyOf({ lanes: [{ lane: 0, busy: false, task: null }] }) } } });
    ok(/Couloirs et files/.test(board) && /oc-name">dev</.test(board) && !/calme/.test(board), 'tableau de bord : un bloc par musicien occupé, rien pour un musicien au calme', board);
    ok(B.occupancyBoardHtml({ byProject: {} }) === '' && B.occupancyHtml(null) === '', 'rien à montrer : rien de rendu');
  });

  await section('4. Branché : tableau de bord et page du musicien', () => {
    const board = read('public/activity-board.js');
    ok(/occupancyBoardHtml\(st\.data\)/.test(board), 'le volet « Activité en cours » affiche l’occupation de tous les musiciens');
    const html = read('public/index.html');
    ok(/class="dive-occupancy"/.test(html), 'la page du musicien a son bloc d’occupation');
    const salle = read('public/salle.js');
    ok(/function renderDiveOccupancy\(\)/.test(salle) && /\.occupancyHtml\(occ\)/.test(salle) && /renderDiveOccupancy\(\);/.test(salle), 'la page du musicien le remplit avec le même rendu');
    ok(/renderDiveOccupancy/.test(board), 'chaque relevé (10 s) rafraîchit la page du musicien ouverte');
  });
} finally {
  keep.kill();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* still held: left to the OS temp folder */ }
}

console.log(`\n${passed} réussis, ${failed} en échec`);
process.exit(failed ? 1 : 0);
