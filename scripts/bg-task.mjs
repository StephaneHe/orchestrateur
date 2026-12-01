#!/usr/bin/env node
// ============================================================================
// scripts/bg-task.mjs — runs a musician's recorded detached task (bg.mjs run)
// ============================================================================
//
//   (started only by bg-run.mjs, through launchDetached)
//   node scripts/bg-task.mjs --cwd <dir> [--isolate] -- <command> [args…]
//
// Runs the command (a single string through the shell, several words as argv),
// its output in logs/bg-processes/<id>.log of the orchestrator root, then tells
// its supervisor how it ended (reportEnd): the record is closed, the end notice
// delivered. The command is the musician's own, from its turn: never a network input.
//
// 2026-12-01 (user rule « quand plusieurs process travaillent sur le même dossier, il
// faut une séparation faite par git. ça ne doit pas se reproduire »): the task holds its
// folder (folder-lock.mjs) while it runs, and WAITS while another process (a test
// command, a verification, another task) works there — said in its progress. With
// --isolate it works in its own git copy of the folder's current content instead
// (isolated-copy.mjs), removed at its end: what it writes there goes with the copy.
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { reportEnd, setProgress } from './bg-processes.mjs';
import { takeFolder, folderOf, envWithHeld } from './folder-lock.mjs';

const argv = process.argv.slice(2);
const dash = argv.indexOf('--');
const ci = argv.indexOf('--cwd');
const cwd = ci >= 0 && ci < dash ? argv[ci + 1] : process.cwd();
const isolate = argv.slice(0, dash >= 0 ? dash : argv.length).includes('--isolate');
const command = dash >= 0 ? argv.slice(dash + 1) : [];
if (!command.length) { console.error('usage: bg-task.mjs --cwd <dir> [--isolate] -- <command> [args…]'); process.exit(64); }

const root = process.env.ORCH_BG_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const id = process.env.ORCH_BG_ID || `bg-task-${process.pid}`;
const logFile = path.join(root, 'logs', 'bg-processes', `${id}.log`);
fs.mkdirSync(path.dirname(logFile), { recursive: true });
const fd = fs.openSync(logFile, 'a');
const note = (line) => { try { fs.writeSync(fd, `# ${line}\n`); } catch { /* log only */ } };
note(`${new Date().toISOString()} — ${command.join(' ')} (dans ${cwd})`);

/** The folder the task works in: its own git copy (--isolate) or its folder once free. → {dir, env, done()} | {error} */
async function workplace() {
  if (isolate) {
    const { createIsolatedCopy } = await import('./isolated-copy.mjs');
    const top = folderOf(cwd);
    const copy = createIsolatedCopy({ checkout: top, root, label: `bg-${id}`, snapshot: true });
    if (!copy.ok) return { error: `copie git séparée impossible (--isolate) : ${copy.why}` };
    note(`travaille dans sa propre copie git ${copy.dir} (contenu courant de ${top}, commit ${copy.sha.slice(0, 7)}), supprimée à la fin`);
    const dir = path.join(copy.dir, path.relative(top, path.resolve(cwd)));
    const lock = await takeFolder({ dir: copy.dir, folder: copy.dir, who: `tâche détachée ${id}`, kind: 'tâche détachée' });
    return { dir, env: envWithHeld(process.env, lock.key), done: () => { lock.release(); const rm = copy.remove(); note(`copie ${rm?.ok ? 'supprimée' : `NON supprimée : ${rm?.why}`}`); } };
  }
  let waiting = false;
  const lock = await takeFolder({ dir: cwd, who: `tâche détachée ${id}`, kind: 'tâche détachée',
    onWait: (text) => { waiting = true; note(text); setProgress(root, id, `en attente : ${text}`); } });
  if (waiting) { note(`dossier libre après ${Math.round(lock.waitedMs / 1000)} s : la tâche démarre`); setProgress(root, id, 'démarrée (dossier libre)'); }
  return { dir: cwd, env: lock.held ? { ...process.env } : envWithHeld(process.env, lock.key), done: () => lock.release() };
}

const started = Date.now();
const shell = command.length === 1;
let place;
try { place = await workplace(); } catch (e) { place = { error: e.message }; }
const result = place.error ? { error: place.error } : await new Promise((resolve) => {
  const { ORCH_BG_REPORT: _r, ORCH_BG_PARENT: _p, ...env } = place.env; // a grandchild never writes this report
  let c;
  try { c = spawn(command[0], shell ? [] : command.slice(1), { cwd: place.dir, env, shell, stdio: ['ignore', fd, fd], windowsHide: true }); }
  catch (e) { resolve({ error: e.message }); return; }
  c.on('error', (e) => resolve({ error: e.message }));
  c.on('exit', (code, signal) => resolve({ code, signal }));
});
try { place.done?.(); } catch { /* the lock of a dead process is taken over */ }
const mins = Math.round((Date.now() - started) / 60_000);
const min = mins < 1 ? '< 1' : String(mins);
fs.writeSync(fd, `\n# fin : ${result.error ? `erreur ${result.error}` : `code ${result.code}${result.signal ? ` (${result.signal})` : ''}`} après ${min} min\n`);
fs.closeSync(fd);
reportEnd(result.error
  ? { outcome: 'failed', cause: `la commande n’a pas pu démarrer : ${result.error}`, next: `vérifier la commande, voir ${logFile}` }
  : result.code === 0
    ? { outcome: 'ok', cause: `terminée normalement après ${min} min`, next: `exploiter le résultat (journal : ${logFile})` }
    : { outcome: 'failed', cause: `arrêtée avec le code ${result.code}${result.signal ? ` (signal ${result.signal})` : ''} après ${min} min`, next: `lire la fin du journal ${logFile}, corriger, relancer` });
process.exitCode = Number.isInteger(result.code) ? result.code : 1;
