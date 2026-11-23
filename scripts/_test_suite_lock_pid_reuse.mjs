#!/usr/bin/env node
// ============================================================================
// scripts/_test_suite_lock_pid_reuse.mjs — a suite lock whose pid now belongs
// to ANOTHER live process is taken over at once (0.180.3)
// ============================================================================
//
// Defect reported in v0.180.0: the suite lock (suite-lock.mjs) trusted the pid
// alone; Windows had given the dead holder's pid to an unrelated live process,
// and a run waited 12 min for a lock that was in fact abandoned.
//
// Request (chef + review, 2026-11-14), verbatim: « Le verrou doit vérifier que le
// processus vivant est bien celui qui l'a pris (heure de démarrage ou ligne de
// commande, par exemple). »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. holderAlive: dead pid ⇒ gone; live pid started AFTER the lock was taken
//      ⇒ gone (reused pid); started before ⇒ held; start unknown or lock without
//      `since` ⇒ held (never taken over on a doubt);
//   2. real processes: the OS start time of a live child is read; a lock file
//      naming that child's pid but taken before it existed is taken over at
//      once, without any wait; the same pid with a lock taken after its start
//      is still a live holder.
//
//   node scripts/_test_suite_lock_pid_reuse.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { holderAlive, processStartMs, acquireSuiteLock } from './suite-lock.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 600)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
delete process.env.ORCH_SUITE_LOCK_HELD;

// ---------------------------------------------------------------------------
section('1. Règle : le détenteur a démarré AVANT de prendre le verrou');
{
  const since = '2026-11-14T10:00:00.000Z', t = Date.parse(since);
  const live = () => true, dead = () => false;
  ok(!holderAlive({ pid: 4242, since }, { isAlive: dead, startOf: () => t - 60_000 }), 'PID mort : verrou abandonné');
  ok(holderAlive({ pid: 4242, since }, { isAlive: live, startOf: () => t - 60_000 }), 'PID vivant, démarré avant la prise : détenteur');
  ok(!holderAlive({ pid: 4242, since }, { isAlive: live, startOf: () => t + 5 * 60_000 }), 'PID vivant mais démarré APRÈS la prise : PID réutilisé, verrou abandonné');
  ok(holderAlive({ pid: 4242, since }, { isAlive: live, startOf: () => t + 500 }), 'écart d’arrondi d’horloge (0,5 s) : détenteur');
  ok(holderAlive({ pid: 4242, since }, { isAlive: live, startOf: () => null }), 'heure de démarrage illisible : détenteur (jamais repris sur un doute)');
  ok(holderAlive({ pid: 4242 }, { isAlive: live, startOf: () => t + 5 * 60_000 }), 'verrou sans « since » (ancien format) : le PID seul décide');
}

// ---------------------------------------------------------------------------
section('2. Vrais processus : un PID réutilisé ne bloque plus');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-lock-pid-reuse-'));
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
try {
  const spawnedAt = Date.now();
  await new Promise(r => setTimeout(r, 300));
  const start = processStartMs(child.pid);
  ok(start != null && Math.abs(start - spawnedAt) < 10_000, `heure de démarrage du processus vivant lue (${start ? new Date(start).toISOString() : 'aucune'})`);
  ok(processStartMs(process.pid) <= Date.now() && processStartMs(process.pid) <= start, 'ce processus a démarré avant son enfant');

  // A lock taken an hour ago, its pid now held by the live child: the situation of v0.180.0.
  const project = 'pid-reuse-fixture';
  const lockFile = path.join(dir, `project-${project}.lock`);
  fs.writeFileSync(lockFile, JSON.stringify({ pid: child.pid, who: 'ancien détenteur', project, label: project, tree: '', since: new Date(Date.now() - 3_600_000).toISOString() }));
  ok(!holderAlive(JSON.parse(fs.readFileSync(lockFile, 'utf8'))), 'verrou d’il y a 1 h, PID vivant démarré depuis : abandonné');
  const waits = [];
  const t0 = Date.now();
  const l = acquireSuiteLock({ dir, project, who: 'test', pollMs: 100, onWait: (text) => waits.push(text) });
  const took = Date.now() - t0;
  ok(!l.reused && typeof l.release === 'function', 'verrou pris par le nouveau lanceur');
  ok(!waits.length, `aucune attente annoncée (${waits.length})`, waits);
  ok(took < 15_000, `pris sans attendre le faux détenteur (${took} ms)`);
  const mine = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  ok(mine.pid === process.pid && mine.since, 'le fichier de verrou est maintenant le sien, avec l’heure de prise', mine);
  l.release(undefined);
  ok(!fs.existsSync(lockFile), 'verrou rendu à la fin');

  // The same live pid, lock taken after it started: a real holder, kept.
  ok(holderAlive({ pid: child.pid, since: new Date().toISOString() }), 'même PID, verrou pris après son démarrage : détenteur réel, gardé');
} finally {
  try { child.kill(); } catch { /* gone */ }
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
