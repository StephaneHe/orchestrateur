#!/usr/bin/env node
// ============================================================================
// scripts/_test_cleanup_proven_tree.mjs — a test cleanup never closes the
// user's browsers (0.217.1)
// ============================================================================
//
// User report (2026-11-26): « Je viens de revenir tous les navigateurs étaient
// fermés. Regardes pouquoi. » At the end of the production release check of
// v0.215.0, the test command's cleanup killed the user's own Chrome and the KDP
// Chrome of another project (logs/browser-rule.ndjson: chrome.exe,
// kdp_browser_profile, non-headless, counted « seen: tree »). Causes: a dead
// tracked process adopted the children of a later process that reused its pid,
// and `taskkill /T` followed stale parent ids.
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. pure rules replaying the incident: a stale parent id (process older than
//      its « parent »), a dead tracked parent whose pid was reused, a hook-noted
//      pid reused later — none is ours; a real child born while its parent was
//      seen alive, or noted by the hook before it was seen, stays ours;
//   2. killing names exact pids (never `/T`) in every test / browser cleanup;
//   3. real processes, sync and async launchers: a fake « user browser » started
//      OUTSIDE the command's tree while the suite runs (through a launcher that
//      exits at once, like a desktop shortcut) survives; the browser the suite
//      launched and left open is closed.
//
//   node scripts/_test_cleanup_proven_tree.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as TP from './test-process.mjs';
import * as PT from './proc-tree.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-proven-'));
const ms = (iso) => Date.parse(iso);
const snap = (list, at) => Object.assign(list.map(p => ({ cmd: '', ...p })), { takenAt: ms(at) });
const toKill = [];

try {
  // ---------------------------------------------------------------------------
  section('1. Règles pures : rejeu de l’incident du 2026-11-26');
  {
    const R = { pid: 1000, ppid: 4, created: '2026-11-26T12:25:00.0000000Z', name: 'node.exe', cmd: 'node runner' };
    // (a) Stale parent id: the KDP Chrome (13:30) was started by a launcher whose pid 5000 now belongs to our test node (14:01).
    const ours = { pid: 5000, ppid: 1000, created: '2026-11-26T14:01:00.0000000Z', name: 'node.exe', cmd: 'node --test tests/two.test.mjs' };
    const kdp = { pid: 6000, ppid: 5000, created: '2026-11-26T13:30:00.0000000Z', name: 'chrome.exe', cmd: 'chrome --user-data-dir=I:\\Dev\\x\\kdp_browser_profile' };
    const kdpR = { pid: 6001, ppid: 6000, created: '2026-11-26T13:30:01.0000000Z', name: 'chrome.exe', cmd: 'chrome --type=renderer' };
    const s1 = snap([R, ours, kdp, kdpR], '2026-11-26T14:05:00Z');
    const tr = TP.createTracker(1000, { rootUpTo: ms('2026-11-26T12:25:01Z'), since: '2026-11-26T12:24:58Z' });
    const m1 = tr.observe(s1);
    ok([...m1.keys()].sort().join() === '1000,5000', 'ppid périmé : le Chrome de l’utilisateur, plus ancien que notre processus au même pid, n’est jamais membre', [...m1.keys()]);
    ok(PT.provenTree(s1, 5000).map(p => p.pid).join() === '5000', 'arbre prouvé d’un pid : ni le Chrome au ppid périmé ni ses sous-processus', PT.provenTree(s1, 5000));
    const killed = [];
    TP.killMembers(m1, s1, { kill: (p) => killed.push(p) });
    ok(killed.sort().join() === '1000,5000', 'la mise à mort nomme exactement les membres, rien d’autre', killed);

    // (b) The « seen: tree » path: our test node 5100 seen at 14:00:10, then gone; its pid reused by the KDP
    // launcher (14:30:30, gone too), which started the KDP Chrome (14:30:31) with ppid 5100.
    const t2 = TP.createTracker(1000, { rootUpTo: ms('2026-11-26T12:25:01Z'), since: '2026-11-26T12:24:58Z' });
    t2.observe(snap([R, { pid: 5100, ppid: 1000, created: '2026-11-26T14:00:05.0000000Z', name: 'node.exe', cmd: 'node t' }], '2026-11-26T14:00:10Z'));
    t2.observe(snap([R], '2026-11-26T14:30:00Z'));
    const kdp2 = { pid: 6100, ppid: 5100, created: '2026-11-26T14:30:31.0000000Z', name: 'chrome.exe', cmd: 'chrome --user-data-dir=I:\\Dev\\x\\kdp_browser_profile' };
    const m2 = t2.observe(snap([R, kdp2, { pid: 6101, ppid: 6100, created: '2026-11-26T14:30:32.0000000Z', name: 'chrome.exe', cmd: 'chrome --type=gpu-process' }], '2026-11-26T14:31:00Z'));
    ok(!m2.has(6100) && !m2.has(6101), 'parent suivi mort, pid réutilisé par un autre lanceur : son Chrome n’est jamais adopté (né après la dernière fois où le parent a été vu)', [...m2.keys()]);

    // (c) A pid noted by the hook, reused later by the user's browser.
    const t3 = TP.createTracker(1000, { rootUpTo: ms('2026-11-26T12:25:01Z'), since: '2026-11-26T12:24:58Z' });
    t3.addRoot(7000, ms('2026-11-26T14:00:12Z'));
    const m3 = t3.observe(snap([R, { pid: 7000, ppid: 900, created: '2026-11-26T14:04:00.0000000Z', name: 'chrome.exe', cmd: 'chrome (utilisateur)' }], '2026-11-26T14:05:00Z'));
    ok(!m3.has(7000), 'pid noté par le crochet puis réutilisé par le navigateur de l’utilisateur : jamais adopté', [...m3.keys()]);
    t3.addRoot(7001); // without the time it was noted: proves nothing
    ok(!t3.observe(snap([R, { pid: 7001, ppid: 900, created: '2026-11-26T14:05:30.0000000Z', name: 'chrome.exe', cmd: '' }], '2026-11-26T14:06:00Z')).has(7001), 'pid sans heure de relevé : aucune preuve, jamais adopté');

    // Legitimate cases stay ours.
    const t4 = TP.createTracker(1000, { rootUpTo: ms('2026-11-26T12:25:01Z'), since: '2026-11-26T12:24:58Z' });
    t4.observe(snap([R, { pid: 5200, ppid: 1000, created: '2026-11-26T14:00:05.0000000Z', name: 'node.exe', cmd: 'node t' }, { pid: 8000, ppid: 5200, created: '2026-11-26T14:00:08.0000000Z', name: 'chrome.exe', cmd: 'chrome --headless' }], '2026-11-26T14:00:10Z'));
    t4.addRoot(8100, ms('2026-11-26T14:00:12.500Z'));
    const m4 = t4.observe(snap([R, { pid: 8000, ppid: 5200, created: '2026-11-26T14:00:08.0000000Z', name: 'chrome.exe', cmd: 'chrome --headless' },
      { pid: 8100, ppid: 5200, created: '2026-11-26T14:00:12.0000000Z', name: 'chrome.exe', cmd: 'chrome --headless' }], '2026-11-26T14:00:20Z'));
    ok(m4.has(8000) && m4.has(8100), 'navigateur du test : vu vivant avec son parent, ou noté par le crochet avant d’être vu — fermé à la fin', [...m4.keys()]);
    ok(TP.notedRoots('12 5 1764165600000\n13 5\n14 5 1764165600001\tB\tchrome.exe\t-\t1\t-\n').map(r => r.pid).join() === '12,14', 'lignes du crochet : pid avec heure seulement');
    ok(TP.parsePidFile('4242 1764165600000').pid === 4242 && TP.parsePidFile('4242') === null, 'pid de la commande écrit avec son heure');
    ok(PT.createdMs('2026-11-26T14:00:12.1234567Z') === ms('2026-11-26T14:00:12.123Z'), 'heure de création CIM (7 décimales) lue en millisecondes');
  }

  // ---------------------------------------------------------------------------
  section('2. Jamais « taskkill /T » dans un nettoyage de tests ou de navigateur');
  {
    // Every module that cleans with the proven kill (imports proc-tree), and proc-tree itself.
    const dir = path.join(ROOT, 'scripts');
    const users = fs.readdirSync(dir).filter(f => /\.(mjs|cjs)$/.test(f) && !f.startsWith('_test_'))
      .filter(f => f === 'proc-tree.mjs' || /from '\.\/proc-tree\.mjs'/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    ok(users.length >= 9, `modules de nettoyage repérés : ${users.length}`, users);
    // Named on purpose: each must stay on the proven kill (and the targeted selection sees them covered).
    const required = ['browser-guard.mjs', 'browser-rule.mjs', 'design.mjs', 'fleet-maintenance.mjs',
      'headless-browser.mjs', 'idle-regression.mjs', 'stale-run.mjs', 'test-process.mjs'];
    const missing = required.filter(f => !users.includes(f));
    ok(missing.length === 0, 'les nettoyages connus passent tous par proc-tree.mjs', missing);
    for (const f of users) ok(!/['"]\/T['"]/.test(fs.readFileSync(path.join(dir, f), 'utf8')), `${f} : aucun « /T »`);
  }

  // ---------------------------------------------------------------------------
  section('3. Vrais processus : le navigateur de l’utilisateur survit, celui de la suite est fermé');
  if (process.platform !== 'win32') {
    console.log('  – NA hors Windows');
  } else {
    for (const mode of ['sync', 'async']) {
      const suitePidF = path.join(T, `${mode}-suite.pid`);
      const userPidF = path.join(T, `${mode}-user.pid`);
      // The « user browser »: started 1.5 s after the suite begins, by a launcher outside the command
      // that exits at once (its parent dies, as with a desktop shortcut).
      const scheduler = spawn(process.execPath, ['-e', `setTimeout(()=>{const c=require('child_process').spawn(process.execPath,['-e',"const k=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)','--','chrome','--user-data-dir=I:/Dev/x/kdp_browser_profile'],{detached:true,stdio:'ignore',windowsHide:true});k.unref();require('fs').writeFileSync(process.argv[1],String(k.pid))",process.argv[1]],{detached:true,stdio:'ignore',windowsHide:true});c.unref()},1500)`, userPidF],
        { detached: true, stdio: 'ignore', windowsHide: true });
      scheduler.unref();
      // The suite: launches its own headless « browser », leaves it open, and runs 6 s.
      const suite = path.join(T, `${mode}-suite.cjs`);
      fs.writeFileSync(suite, `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)','--','chrome','--headless'],{stdio:'ignore',detached:true,windowsHide:true});c.unref();
require('fs').writeFileSync(${JSON.stringify(suitePidF)},String(c.pid));setTimeout(()=>{console.log('✔ suite');process.exit(0)},6000);`);
      const opts = { cwd: T, command: process.execPath, args: [suite], shell: false, timeoutMs: 120_000, sampleMs: 1000 };
      const r = mode === 'sync' ? TP.runTestCommandSync(opts) : await TP.runTestCommandAsync(opts);
      const suitePid = Number(fs.readFileSync(suitePidF, 'utf8'));
      let userPid = 0;
      try { userPid = Number(fs.readFileSync(userPidF, 'utf8')); } catch { /* not started */ }
      if (userPid) toKill.push(userPid);
      ok(r.code === 0, `${mode} : la suite a fini normalement`, r.out);
      ok(userPid > 0 && alive(userPid), `${mode} : le « navigateur de l’utilisateur », lancé hors de l’arbre pendant la suite, est toujours ouvert`, { userPid, leftovers: r.leftovers });
      ok(!r.leftovers.some(l => l.pid === userPid), `${mode} : il n’est même pas compté comme reste de la suite`, r.leftovers);
      ok(!alive(suitePid) && r.leftovers.some(l => l.pid === suitePid), `${mode} : le navigateur lancé par la suite est fermé et nommé`, r.leftovers);
    }
  }
} finally {
  for (const p of toKill) PT.killExact([p]);
  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* busy */ }
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
