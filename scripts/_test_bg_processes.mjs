#!/usr/bin/env node
// The register of background processes and its end notice (0.217.0). User request
// (2026-11-26): « Il faut absoluement que tout pipeline qui se termine prévienne le
// musicien et l'utilisateur. […] Il faut que ce soit un passage obligé ».
// Protects: one launch (recorded, supervised by bg-run.mjs), one closure, one notice
// (outcome, cause, what is left) delivered to the user's thread, the chef (WOKEN) and the
// musician; normal end, failure, stale commit refusal of a verification, a killed process
// closed by the safety net, never started / overdue, quiet planned stops, the chef's own
// turn never re-woken, a grandchild never writing its supervisor's report.

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as BG from './bg-processes.mjs';
import * as V from './verify-job.mjs';
import { runClosure } from './pipeline-engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let fails = 0, passes = 0;
const ok = (c, m, extra) => { if (c) { passes++; console.log(`  ✓ ${m}`); } else { fails++; console.log(`  ✗ ${m}${extra ? `\n      ${String(extra).slice(0, 1500)}` : ''}`); } };
const section = (t) => console.log(`\n${t}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-bg-'));
const root = path.join(T, 'root');
fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'chef', path: T }, { name: 'projA', path: path.join(T, 'a') }] }));
const children = [];

function fakeDeps() {
  const got = { user: [], chef: [], musician: [], line: [] };
  return { got, deps: {
    conductor: 'chef',
    userLine: async (ev) => { got.user.push(ev); },
    wakeChef: async (item) => { got.chef.push(item); },
    wakeMusician: async (e, n) => { got.musician.push({ e, n }); },
    musicianLine: async (p, ev) => { got.line.push({ p, ev }); },
  } };
}
const script = (name, body) => { const f = path.join(T, name); fs.writeFileSync(f, body); return f; };
const bgImport = JSON.stringify(path.join(HERE, 'bg-processes.mjs').replace(/\\/g, '/')).replace(/^"/, '"file:///');

try {
  section('1. Fin normale : lancement unique, superviseur, avis livré aux trois destinataires');
  {
    const s = script('good.mjs', `import { reportEnd } from ${bgImport};\nreportEnd({ outcome: 'ok', cause: 'vérification verte, commit abc1234 fait', next: 'reprendre la tâche' });\n`);
    const r = BG.launchDetached(root, { kind: 'verify-job', project: 'projA', label: 'essai vert', scriptPath: s, callback: 'chef' }, { env: { ...process.env, ORCH_BG_SYNC: '1' } });
    const e = BG.readEntry(root, r.entry.id);
    ok(r.ok && e.state === 'closed' && e.pid && e.notice.outcome === 'ok' && e.delivery.pending, 'inscrit, pid attaché par le superviseur, clos « réussi », avis en attente', JSON.stringify(e));
    ok(/Issue : réussi/.test(e.notice.text) && /Cause : vérification verte/.test(e.notice.text) && /Reste à faire : reprendre la tâche/.test(e.notice.text), 'avis : issue, cause en une phrase, reste à faire');
    const { got, deps } = fakeDeps();
    const d = await BG.deliverNotices(root, deps);
    ok(d.length === 1 && got.user.length === 1 && got.user[0].subtype === 'musician_done' && got.user[0].source === 'projA' && got.user[0].processEnd?.id === e.id, 'utilisateur : une carte de résultat dans son fil (pas un message de service)');
    ok(got.chef.length === 1 && got.chef[0].key === `bg:${e.id}` && /FIN DE PROCESSUS/.test(got.chef[0].report), 'chef : RÉVEILLÉ (élément de réveil), pas une simple notification');
    ok(got.musician.length === 1 && got.musician[0].e.project === 'projA', 'musicien : réveillé (son tour lanceur est fini)');
    const args = BG.musicianWakeArgs(got.musician[0].e, got.musician[0].n, { dispatchPath: 'd.mjs', enforced: true });
    // 2026-11-27 (chef): never queued behind the musician's tasks — busy, the notice goes to its next turn (_test_pending_notices.mjs).
    ok(!args.includes('--queue-if-busy') && args.includes('--pending-notices-only') && args.includes('--resume-session') && args.join(' ').includes('--callback chef') && args.includes('--hors-pipeline'), 'tour de réveil : même session, jamais en file (occupé : avis au prochain tour), rappel du tour lanceur');
    ok((await BG.deliverNotices(root, fakeDeps().deps)).length === 0 && !BG.readEntry(root, e.id).delivery.pending, 'livré une seule fois');
    ok(BG.closeProcess(root, e.id, { outcome: 'failed', cause: 'tard' }).notice.outcome === 'ok', 'une seconde clôture est ignorée (idempotent)');
  }

  section('2. Échec, et fin sans compte rendu du script');
  {
    const bad = script('bad.mjs', `import { reportEnd } from ${bgImport};\nreportEnd({ outcome: 'failed', cause: 'suite rouge : 2 tests en échec' });\nprocess.exit(3);\n`);
    const r1 = BG.launchDetached(root, { kind: 'chef-action', project: 'projA', scriptPath: bad }, { env: { ...process.env, ORCH_BG_SYNC: '1' } });
    ok(BG.readEntry(root, r1.entry.id).notice.outcome === 'failed' && /suite rouge/.test(BG.readEntry(root, r1.entry.id).notice.cause), 'échec rapporté par le script : « échec » et sa cause');
    const mute = script('mute.mjs', `process.exit(7);\n`);
    const r2 = BG.launchDetached(root, { kind: 'chef-action', project: 'projA', scriptPath: mute }, { env: { ...process.env, ORCH_BG_SYNC: '1' } });
    const e2 = BG.readEntry(root, r2.entry.id);
    ok(e2.notice.outcome === 'silent' && /code 7 sans compte rendu/.test(e2.notice.cause), 'script muet : le superviseur clôt quand même (« terminé sans compte rendu », code 7)', e2.notice.cause);
    const grand = script('grand.mjs', `import { reportEnd } from ${bgImport};\nconst w = reportEnd({ outcome: 'ok', cause: 'je suis un petit-fils' });\nprocess.stdout.write(String(w));\n`);
    const parent = script('parent.mjs', `import { spawnSync } from 'node:child_process';\nconst r = spawnSync(process.execPath, [${JSON.stringify(grand)}], { encoding: 'utf8' });\nprocess.exit(r.stdout === 'false' ? 0 : 9);\n`);
    const r3 = BG.launchDetached(root, { kind: 'chef-action', project: 'projA', scriptPath: parent }, { env: { ...process.env, ORCH_BG_SYNC: '1' } });
    const e3 = BG.readEntry(root, r3.entry.id);
    ok(e3.notice.outcome === 'ok' && !/petit-fils/.test(e3.notice.cause), 'un petit-fils n’écrit jamais le compte rendu de son superviseur', e3.notice.cause);
  }

  section('3. Vérification verte, commit refusé (périmé) : jamais « réussi », musicien réveillé');
  {
    const job = { id: 'v-20261126T000000-aaaaaa', project: 'projA', cwd: T, command: 'npm test', label: 'v0.216.0', outcome: 'ok', code: 0, commit: 'feat: x', wake: 'chef', lane: false,
      commitResult: { ok: false, why: 'contenu modifié pendant la vérification : résultat périmé, rien n’est commité' }, logFile: 'x.log' };
    const c = V.verifyClosure(job);
    ok(c.outcome === 'stale' && /commit automatique NON fait/.test(c.cause) && /retient la file/.test(c.next) && c.musician === 'wake', 'issue « périmé », cause et reste à faire, le musicien est réveillé', JSON.stringify(c));
    ok(V.verifyClosure({ ...job, commitResult: { ok: false, why: 'commit refusé : hook' } }).outcome === 'refused', 'commit refusé pour une autre cause : « refusé »');
    ok(V.verifyClosure({ ...job, commitResult: { ok: true, sha: 'abc' } }).outcome === 'ok' && V.verifyClosure({ ...job, commitResult: { ok: true, sha: 'abc' } }).musician === 'line', 'commit fait, réveil du chef demandé : « réussi », le musicien reçoit une ligne');
    // The real runner, supervised: its report becomes the notice.
    const reportFile = path.join(T, 'vj-report.json');
    const proj = path.join(T, 'a');
    fs.mkdirSync(proj, { recursive: true });
    const vroot = path.join(T, 'vroot');
    fs.mkdirSync(vroot, { recursive: true });
    fs.writeFileSync(path.join(vroot, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'projA', path: proj }] }));
    const l = V.launchJob(vroot, { project: 'projA', command: 'node -e "require(\'fs\').writeFileSync(\'z.txt\',\'x\')"', commit: 'feat: y', wake: 'chef', timeoutMin: 5 }, { start: () => ({ ok: true }), fingerprint: () => 'fp:1' });
    let n = 0;
    await V.runJob(vroot, l.job.id, { lock: (fn) => fn({}), fingerprint: () => `fp:${++n}`, env: { ORCH_BG_REPORT: reportFile, ORCH_BG_PARENT: String(process.ppid) } });
    const rep = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    ok(rep.outcome === 'stale' && rep.musician === 'wake' && /VÉRIFICATION TERMINÉE/.test(rep.details), 'vrai lanceur supervisé : compte rendu « périmé » écrit pour le registre (rejeu de l’incident du 26/11)', JSON.stringify(rep).slice(0, 400));
  }

  section('4. Processus tué, jamais démarré, en retard : clôture par le gardien');
  {
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
    children.push(c);
    await new Promise(r => setTimeout(r, 300));
    const e = BG.registerProcess(root, { kind: 'pipeline-run', project: 'projA', label: 'exécution tuée', pid: c.pid });
    ok(BG.sweepProcesses(root).length === 0, 'vivant : le gardien ne touche à rien');
    c.kill();
    await new Promise(r => c.on('exit', r));
    const closed = BG.sweepProcesses(root);
    const ce = BG.readEntry(root, e.id);
    ok(closed.some(x => x.id === e.id) && ce.closure.synthetic && ce.notice.outcome === 'silent' && /sans rendre compte/.test(ce.notice.cause), 'tué : clôture synthétique « terminé sans compte rendu »', JSON.stringify(ce.notice));
    const { got, deps } = fakeDeps();
    await BG.deliverNotices(root, deps);
    ok(got.user.some(u => u.processEnd?.id === e.id) && got.chef.some(i => i.processEnd === e.id) && got.line.some(x => x.p === 'projA' && x.ev.processEnd?.id === e.id),
      'même diffusion : fil de l’utilisateur, chef réveillé, ligne dans le journal du musicien (son tour est mort sans résultat)');
    const never = BG.registerProcess(root, { kind: 'verify-job', project: 'projA' }, { now: Date.now() - BG.START_GRACE_MS - 1000 });
    const late = BG.registerProcess(root, { kind: 'chef-action', project: 'projA', pid: process.pid, deadlineMin: 1 });
    const sw = BG.sweepProcesses(root, { now: Date.now() + 120_000 });
    ok(sw.some(x => x.id === never.id && /jamais démarré/.test(x.cause)), 'jamais démarré : clos');
    ok(sw.some(x => x.id === late.id && x.outcome === 'overdue') && BG.readEntry(root, late.id).notice.outcome === 'overdue', 'délai dépassé, toujours vivant : clos « délai dépassé sans compte rendu » (rien n’est tué)');
  }

  section('5. Exécutions de pipeline, arrêts prévus, chef');
  {
    ok(runClosure(0, { finished: { run: 'p-1', pipeline: 'dev', status: 'done', result: 'Livré v1.2.0' } }).outcome === 'ok', 'exécution terminée : « réussi »');
    const p = runClosure(2, { finished: { run: 'p-1', pipeline: 'dev', status: 'paused', question: 'Continuer ?', limit: 'items' } });
    ok(p.outcome === 'paused' && /Continuer/.test(p.cause) && /menu/.test(p.next), 'pause : dite avec sa question (plus de pause non vue)');
    ok(runClosure(65, {}).outcome === 'refused', 'refus avant le départ : « refusé »');
    ok(runClosure(0, { finished: { run: 'p-1', status: 'paused', hold: true } }).quiet === true, 'attente silencieuse d’une limite : reste silencieuse (règle 0.192.2)');
    const own = BG.registerProcess(root, { kind: 'pipeline-run', project: 'chef', pid: process.pid });
    BG.closeProcess(root, own.id, { outcome: 'ok', cause: 'Routage fait' });
    const stop = BG.registerProcess(root, { kind: 'idle-regression', project: 'projA', pid: process.pid });
    BG.closeProcess(root, stop.id, { outcome: 'stopped', quiet: true, cause: 'arrêt prévu : utilisateur revenu' });
    const { got, deps } = fakeDeps();
    await BG.deliverNotices(root, deps);
    ok(!got.chef.some(i => i.processEnd === own.id) && !got.user.some(u => u.processEnd?.id === own.id), 'tour du chef (son Routage) : jamais re-réveillé par sa propre fin');
    ok(!got.chef.some(i => i.processEnd === stop.id) && !BG.readEntry(root, stop.id).delivery.pending, 'arrêt prévu : journal seulement, sans bruit');
    const lines = fs.readFileSync(BG.ledgerFile(root), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    ok(lines.some(l => l.ev === 'close' && l.id === stop.id) && lines.some(l => l.ev === 'deliver' && l.id === own.id), 'tout passe par l’historique (ledger)');
  }

  section('6. Livraison en échec : retentée, jamais en double');
  {
    const e = BG.registerProcess(root, { kind: 'auto-release', project: 'projA', pid: process.pid });
    BG.closeProcess(root, e.id, { outcome: 'ok', cause: 'v1 en prod' });
    const { got, deps } = fakeDeps();
    let first = true;
    await BG.deliverNotices(root, { ...deps, wakeChef: async (i) => { if (first) { first = false; throw new Error('serveur occupé'); } got.chef.push(i); } });
    ok(BG.readEntry(root, e.id).delivery.pending && got.user.length === 1, 'réveil du chef en échec : avis gardé en attente, carte déjà posée');
    await BG.deliverNotices(root, deps);
    ok(got.user.length === 1 && got.chef.length === 1 && !BG.readEntry(root, e.id).delivery.pending, 'nouvel essai : le chef est réveillé, la carte n’est pas reposée');
  }
} finally {
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* temp */ }
}

console.log(`\n${passes} OK, ${fails} KO`);
process.exit(fails ? 1 : 0);
