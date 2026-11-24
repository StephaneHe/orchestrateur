#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_end_wake.mjs — a lane task that ends WITHOUT integration
// wakes the chef with its cause, the kept branch and diff, and the resume
// command (0.205.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « oui » — to the chef's proposal after
// two batches of work vanished without telling anyone: batch 1 (lane 1) failed
// its release check and was only recorded in unintegrated.json; batch 4 (lane 1)
// was cut by a server restart. A lane turn's result lives in the lane's own log,
// which the server pump never reads: the `lane_task` marker of the main log is
// turned into a chef wake (scripts/lane-end-wake.mjs, server.js pump).
//
// Permanent requirement test, on temporary git repositories with the real
// scripts/lanes.mjs (finishTask, reapDeadLanes, laneEndMarker,
// interruptedMarker) and scripts/lane-end-wake.mjs:
//   1. replay of batch 1: release check red ⇒ paused ⇒ wake item with the
//      cause, the branch, the archived diff and the resume command;
//   2. integration conflict and failed turn (with or without changes) wake too;
//   3. integrated, nothing to do, waiting for an answer, running: no wake;
//   4. replay of batch 4: a task whose process died is reaped ⇒ wake item;
//      a deliberate stop (kill-stalled --lane) does not wake;
//   5. the key is stable (a replayed marker never wakes twice), the resume
//      command is one safe command line, the wake chain is carried;
//   6. wiring: server.js pump schedules the wake, dispatch.mjs and the lane
//      CLI write their markers through lanes.mjs.
//
//   node scripts/_test_lane_end_wake.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as lanes from './lanes.mjs';
import { laneEndWithoutIntegration, laneEndWakeItem } from './lane-end-wake.mjs';
import { effectfulLine } from './turn-survival.mjs';

process.env.ORCH_TEST_LIST = '0';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-end-wake-'));
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const frag = (bump, body) => `---\nbump: ${bump}\n---\n\n${body}\n`;
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid;

function makeRepo(name, { releaseCheck = null } = {}) {
  const dir = path.join(T, name);
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: name.toLowerCase(), version: '1.0.0' }, null, 2) + '\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  write(dir, 'doc.md', 'line one\n');
  if (releaseCheck) write(dir, '.orchestrateur/pipeline.json', JSON.stringify({ lanes: { releaseCheck } }, null, 2) + '\n');
  g(dir, 'init', '-q', '-b', 'dev'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return { name, path: dir, maxParallel: 3 };
}
let seq = 0;
async function start(project, k, title, wakeGen = 0) {
  const { dir } = await lanes.ensureLane({ root: T, project, k, trust: false });
  const task = `t-${++seq}`;
  const t = lanes.startTask({ logsDir: LOGS, project, k, dir, task, turn: `turn-${seq}`, title, wakeGen });
  return { k, dir, task, title, branch: t.branch, integration: t.integration };
}
// The marker exactly as dispatch.mjs finishLane writes it.
function endMarker(project, t, turnEnd, wakeGen = 0) {
  const r = lanes.finishTask({ logsDir: LOGS, project, k: t.k, dir: t.dir, turnEnd, title: t.title, log: () => {}, waitMs: 5000 });
  return { r, marker: lanes.laneEndMarker({ lane: t, r, end: turnEnd, wakeGen }) };
}
const item = (m, project = 'P') => laneEndWakeItem(m, { project, root: ROOT, conductor: 'chef', now: 1 });
// Splits a command line the way a shell would (double quotes only).
const argvOf = (cmd) => [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map(x => x[1] ?? x[2]);

// ---------------------------------------------------------------------------
section('1. Rejeu du lot 1 : contrôle de release rouge ⇒ le chef est réveillé avec la cause');
{
  const P = makeRepo('P', { releaseCheck: [process.execPath, '-e', 'process.exit(1)'] });
  const t = await start(P, 1, 'Lot 1 « Ne plus attendre en boucle »', 2);
  write(t.dir, 'feature.txt', 'work\n'); write(t.dir, `changelog.d/${t.task}.md`, frag('minor', '### Added\n\n- lot 1'));
  const { r, marker } = endMarker(P, t, 'done', 2);
  ok(r.outcome === 'paused' && r.reason === 'release-check', `intégration en pause sur le contrôle de release (${r.outcome} ${r.reason})`, r.why);
  ok(lanes.readUnintegrated(LOGS, 'P').length === 1, 'inscrite dans unintegrated.json (comme avant)');
  const it = item(marker);
  ok(!!it && it.outcome === 'failed' && it.source === 'P', 'un réveil du chef est produit (✕, au nom du musicien)', JSON.stringify(it));
  ok(/contrôle de release en échec/.test(it.report) && /code 1/.test(it.report), 'le réveil dit la cause', it.report);
  ok(it.report.includes(t.branch) && /NON|PAS sur dev/.test(it.report), 'le réveil nomme la branche conservée et dit que ce n’est pas sur dev', it.report);
  ok(!!marker.diff && it.report.includes(marker.diff) && fs.existsSync(marker.diff), 'le réveil donne le diff archivé (fichier présent)', marker.diff);
  const cmd = /Reprise : (.*)/.exec(it.report)?.[1] || '';
  const argv = argvOf(cmd);
  ok(argv[0] === 'node' && /scripts\/dispatch\.mjs$/.test(argv[1]) && argv[2] === 'P' && argv.includes('--callback') && argv[argv.indexOf('--callback') + 1] === 'chef',
    'commande de reprise : dispatch.mjs du projet, rappel au chef', cmd);
  ok(argv[3]?.includes(t.branch) && argv[3]?.includes(t.task), 'la demande de reprise nomme la tâche et sa branche', argv[3]);
  ok(it.wakeGen === 2 && marker.integration === 'dev', 'la chaîne de réveils et la branche d’intégration sont portées par le marqueur', JSON.stringify(marker));
}

// ---------------------------------------------------------------------------
section('2. Conflit d’intégration et tour en échec réveillent aussi le chef');
{
  const C = makeRepo('C');
  const a = await start(C, 1, 'Réécrit doc A');
  const b = await start(C, 2, 'Réécrit doc B');
  write(a.dir, 'doc.md', 'line A\n'); write(a.dir, `changelog.d/${a.task}.md`, frag('patch', '### Fixed\n\n- a'));
  write(b.dir, 'doc.md', 'line B\n'); write(b.dir, `changelog.d/${b.task}.md`, frag('patch', '### Fixed\n\n- b'));
  endMarker(C, b, 'done');
  const { r, marker } = endMarker(C, a, 'done');
  ok(r.reason === 'conflict', `conflit réel (${r.reason})`, r.why);
  const it = item(marker, 'C');
  ok(!!it && /conflit d'intégration/.test(it.report) && /doc\.md/.test(it.report) && it.report.includes(a.branch), 'réveil : cause « conflit », fichiers, branche', it?.report);

  const e = await start(C, 1, 'Tour qui échoue après avoir travaillé');
  write(e.dir, 'half.txt', 'half\n');
  const fe = endMarker(C, e, 'error');
  ok(fe.r.outcome === 'paused' && fe.r.reason === 'turn-error', `tour en échec avec travail ⇒ pause (${fe.r.reason})`);
  const ie = item(fe.marker, 'C');
  ok(!!ie && /tour en échec/.test(ie.report) && ie.report.includes(e.branch), 'réveil : « tour en échec », branche gardée', ie?.report);

  const n = await start(C, 1, 'Tour qui échoue sans rien changer');
  const fn = endMarker(C, n, 'error');
  ok(fn.r.outcome === 'nothing', `tour en échec sans modification ⇒ rien à intégrer (${fn.r.outcome})`);
  const inn = item(fn.marker, 'C');
  ok(!!inn && /aucune modification/.test(inn.report) && /Relance la tâche/.test(inn.report), 'réveil quand même : la tâche a échoué, commande de relance', inn?.report);
}

// ---------------------------------------------------------------------------
section('3. Fin normale : aucun réveil de plus');
{
  const I = makeRepo('I');
  const a = await start(I, 1, 'Tâche qui s’intègre');
  write(a.dir, 'ok.txt', 'ok\n'); write(a.dir, `changelog.d/${a.task}.md`, frag('patch', '### Fixed\n\n- ok'));
  const fa = endMarker(I, a, 'done');
  ok(fa.r.outcome === 'integrated' && item(fa.marker, 'I') === null, `intégrée ⇒ aucun réveil (${fa.r.outcome})`);
  const b = await start(I, 1, 'Discussion sans modification');
  const fb = endMarker(I, b, 'done');
  ok(fb.r.outcome === 'nothing' && item(fb.marker, 'I') === null, 'rien à intégrer après un tour réussi ⇒ aucun réveil');
  const c = await start(I, 1, 'Question à l’utilisateur');
  const fc = endMarker(I, c, 'input');
  ok(fc.r.outcome === 'input' && item(fc.marker, 'I') === null, 'question en attente ⇒ aucun réveil (la question suit sa propre voie)');
  ok(laneEndWithoutIntegration({ type: 'system', subtype: 'lane_task', lane: 1, state: 'running' }) === null, 'départ d’une tâche ⇒ rien');
  ok(laneEndWithoutIntegration({ type: 'system', subtype: 'lane_task', lane: 0, state: 'paused' }) === null, 'copie principale (couloir 0) ⇒ hors champ');
}

// ---------------------------------------------------------------------------
section('4. Rejeu du lot 4 : tour coupé (processus disparu) ⇒ réveil ; arrêt volontaire ⇒ non');
{
  const R = makeRepo('R');
  const t = await start(R, 1, 'Lot 4 « moins de boucles »', 3);
  write(t.dir, 'wip.txt', 'work in progress\n'); write(t.dir, 'doc.md', 'line changed by the cut turn\n');
  const f = lanes.laneFiles(LOGS, 'R', 1);
  const task = JSON.parse(fs.readFileSync(f.task, 'utf8'));
  fs.writeFileSync(f.task, JSON.stringify({ ...task, pid: deadPid() }));
  const out = lanes.reapDeadLanes({ root: T, logsDir: LOGS, project: R });
  ok(out.length === 1, `tâche au processus disparu close (${out.length})`);
  const m = lines(path.join(LOGS, 'R.jsonl')).find(e => e.subtype === 'lane_task' && e.state === 'interrupted');
  ok(!!m && m.diff && m.integration === 'dev' && m.wakeGen === 3 && /Lot 4/.test(m.title || ''), 'le marqueur porte titre, diff, branche d’intégration et chaîne de réveils', JSON.stringify(m));
  const it = item(m, 'R');
  ok(!!it && /tour coupé ou interrompu/.test(it.report) && it.report.includes(t.branch) && it.report.includes(m.diff), 'réveil : « tour coupé », branche et diff conservés', it?.report);
  ok(g(R.path, 'cat-file', '-e', `${t.branch}:wip.txt`).status === 0, 'le travail est bien sur la branche nommée');

  const s = await start(R, 1, 'Tâche arrêtée par le chef');
  const fs2 = lanes.laneFiles(LOGS, 'R', 1);
  const task2 = JSON.parse(fs.readFileSync(fs2.task, 'utf8'));
  fs.writeFileSync(fs2.task, JSON.stringify({ ...task2, pid: deadPid() }));
  lanes.reapDeadLanes({ root: T, logsDir: LOGS, project: R, stoppedBy: 'chef', cause: 'arrêtée par le chef' });
  const m2 = lines(path.join(LOGS, 'R.jsonl')).filter(e => e.subtype === 'lane_task' && e.state === 'interrupted' && e.task === s.task).pop();
  ok(!!m2 && m2.stopped_by === 'chef' && item(m2, 'R') === null, 'arrêt volontaire (kill-stalled --lane) ⇒ aucun réveil', JSON.stringify(m2));
}

// ---------------------------------------------------------------------------
section('5. Clé stable, commande sûre');
{
  const m = { type: 'system', subtype: 'lane_task', lane: 2, task: 't-x', branch: 'lane/2/t-x', state: 'paused', reason: 'release-check',
    why: 'code 1 "quoted" `tick` $HOME', title: 'Titre avec "guillemets"', integration: 'dev' };
  const a = item(m), b = item({ ...m });
  ok(a.key === b.key && a.key !== item({ ...m, task: 't-y' }).key, 'même fin ⇒ même clé (un marqueur relu ne réveille pas deux fois) ; autre tâche ⇒ autre clé');
  const cmd = /Reprise : (.*)/.exec(a.report)[1];
  const argv = argvOf(cmd);
  ok(argv.length === 8 && !/[`$]/.test(argv[3]), 'la commande de reprise est une seule ligne, 8 arguments, sans caractère actif', JSON.stringify(argv));
  ok(item({ ...m, reason: 'weird' }).report.includes('Cause : weird'), 'cause inconnue : affichée telle quelle, jamais perdue');
  ok(effectfulLine(JSON.stringify(m)), 'la ligne du marqueur est « à effets » pour la reprise après redémarrage (position enregistrée aussitôt)');
}

// ---------------------------------------------------------------------------
section('6. Câblage');
{
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/import \{ laneEndWakeItem, mainTurnLostWakeItem \} from '\.\/scripts\/lane-end-wake\.mjs'/.test(srv), 'server.js importe lane-end-wake.mjs');
  ok(/laneEndWakeItem\(ev,[^\n]*\n[\s\S]{0,300}scheduleConductorWake\(item\)/.test(srv), 'la lecture des journaux transforme le marqueur en réveil du chef');
  const d = fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8');
  ok(/lanesMod\.laneEndMarker\(/.test(d) && /lanesMod\.interruptedMarker\(/.test(d), 'dispatch.mjs écrit ses marqueurs par lanes.mjs (fin et interruption)');
  const l = fs.readFileSync(path.join(ROOT, 'scripts', 'lanes.mjs'), 'utf8');
  ok((l.match(/interruptedMarker\(k, rec/g) || []).length >= 2, 'clôture automatique et `lanes.mjs recover` passent par interruptedMarker');
}

// ---------------------------------------------------------------------------
section('7. Tour de la copie principale (couloir 0) mort sans result : le chef est réveillé');
{
  // healOrphanedLogs() (server.js) appends this exact synthetic result to the log of a dead main turn.
  const lost = { type: 'result', subtype: 'error_interrupted', is_error: true, synthetic: true, result: 'turn interrupted (orchestrator restarted or child crashed)' };
  const mod = await import('./lane-end-wake.mjs');
  const fn = mod.mainTurnLostWakeItem;
  ok(typeof fn === 'function', 'lane-end-wake.mjs exporte mainTurnLostWakeItem');
  const it = typeof fn === 'function' ? fn(lost, { project: 'projA', root: ROOT, turn: 'T1' }) : null;
  ok(it && it.outcome === 'failed' && it.source === 'projA' && /interrompu|interrupted|perdu/i.test(it.report || ''), 'résultat synthétique d’un tour principal : réveil ✕ du chef avec la cause');
  ok(it && /dispatch\.mjs" projA/.test(it.report || ''), 'le réveil donne la commande de reprise');
  const again = typeof fn === 'function' ? fn(lost, { project: 'projA', root: ROOT, turn: 'T1' }) : null;
  ok(it && again && it.key === again.key, 'clé stable : un même tour relu ne réveille pas deux fois');
  ok(typeof fn === 'function' && fn({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }, { project: 'projA', root: ROOT }) === null, 'un tour réussi ne réveille pas');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/mainTurnLostWakeItem\(ev,[^\n]*\n[\s\S]{0,300}scheduleConductorWake\(item\)/.test(srv), 'server.js (lecture des journaux) transforme le résultat synthétique en réveil du chef');
  // Stable identity: the event's own timestamp, not where the pump's read block ended.
  const a = fn({ ...lost, at: '2026-11-24T10:00:00.000Z' }, { project: 'projA', root: ROOT, turn: '100' });
  const b = fn({ ...lost, at: '2026-11-24T10:00:00.000Z' }, { project: 'projA', root: ROOT, turn: '999' });
  const c = fn({ ...lost, at: '2026-11-24T11:00:00.000Z' }, { project: 'projA', root: ROOT, turn: '100' });
  ok(a.key === b.key && a.key !== c.key, 'clé = horodatage de l’événement : relu dans un autre bloc, même clé ; autre tour, autre clé');
  ok(/at: new Date\(\)\.toISOString\(\)/.test(srv) && /closeDeadMainTurn\(\{ logsDir/.test(srv), 'le démarrage horodate le résultat synthétique et un balayage périodique ferme un tour mort en cours de service');

  // Behaviour of the periodic closing (orphan-turn.mjs) on real files.
  const { closeDeadMainTurn } = await import('./orphan-turn.mjs');
  const { spawnSync: sp } = await import('node:child_process');
  const dead = sp(process.execPath, ['-e', '0']); // a finished child: its pid is dead
  const deadPid = String(dead.pid || 999999);
  const L = path.join(T, 'orphan-logs');
  fs.mkdirSync(path.join(L, 'lanes', 'projA'), { recursive: true });
  const w = (name, evs, pid) => {
    const f = path.join(L, `${name}.jsonl`);
    fs.writeFileSync(f, evs.map(e => JSON.stringify(e)).join('\n') + '\n');
    const old = new Date(Date.now() - 10 * 60_000); fs.utimesSync(f, old, old);
    if (pid) fs.writeFileSync(path.join(L, `${name}.pid`), pid);
    return f;
  };
  const open = [{ type: 'user_prompt', text: 'go' }, { type: 'system', subtype: 'init' }, { type: 'assistant', message: {} }];
  const args = (project) => ({ logsDir: L, project, conductor: 'chef' });
  const f1 = w('projA', open, deadPid);
  const r1 = closeDeadMainTurn(args('projA'));
  const lines1 = fs.readFileSync(f1, 'utf8').trim().split('\n').map(JSON.parse);
  ok(r1.closed && lines1.at(-1).subtype === 'error_interrupted' && lines1.at(-1).at, 'tour du couloir 0 ouvert, .pid mort, journal muet : UN result synthétique horodaté');
  const w1 = fn(lines1.at(-1), { project: 'projA', root: ROOT, turn: '1' });
  ok(w1 && w1.key === fn(lines1.at(-1), { project: 'projA', root: ROOT, turn: '2' }).key, 'UN réveil, de clé stable à la relecture');
  ok(!closeDeadMainTurn(args('projA')).closed && fs.readFileSync(f1, 'utf8').trim().split('\n').length === lines1.length, 'relu : aucun second result, donc aucun second réveil');
  w('projB', open, String(process.pid));
  ok(!closeDeadMainTurn(args('projB')).closed, 'pid vivant : rien n’est fermé');
  w('projC', [...open, { type: 'result', subtype: 'success', num_turns: 3, duration_api_ms: 5 }], deadPid);
  ok(!closeDeadMainTurn(args('projC')).closed, 'journal terminé sur un result : rien n’est fermé');
  w('projA2', [...open, { type: 'system', subtype: 'lane_task', lane: 1, state: 'running' }, { type: 'result', subtype: 'success', num_turns: 2, duration_api_ms: 5 }, { type: 'system', subtype: 'lane_task', lane: 1, state: 'done' }], deadPid);
  ok(!closeDeadMainTurn(args('projA2')).closed, 'marqueurs de couloir après un result : pas un tour perdu');
  w('projD', open, deadPid);
  fs.mkdirSync(path.join(L, 'lanes', 'projD'), { recursive: true });
  fs.writeFileSync(path.join(L, 'lanes', 'projD', '1.pid'), String(process.pid));
  ok(!closeDeadMainTurn(args('projD')).closed, 'couloir vivant : le projet travaille, rien n’est fermé');
  w('chef', open, deadPid);
  ok(!closeDeadMainTurn({ logsDir: L, project: 'chef', conductor: 'chef' }).closed, 'le chef (pool de slots, pid partagé) n’est jamais fermé');
  w('projE', open, null);
  ok(!closeDeadMainTurn(args('projE')).closed, 'sans .pid : jamais fermé en cours de service');
  w('projF', open, deadPid); fs.utimesSync(path.join(L, 'projF.jsonl'), new Date(), new Date());
  ok(!closeDeadMainTurn(args('projF')).closed, 'journal écrit il y a moins de 2 min : rien n’est fermé');
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
