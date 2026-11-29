#!/usr/bin/env node
// ============================================================================
// scripts/bg-task.mjs — runs a musician's recorded detached task (bg.mjs run)
// ============================================================================
//
//   (started only by bg-run.mjs, through launchDetached)
//   node scripts/bg-task.mjs --cwd <dir> -- <command> [args…]
//
// Runs the command (a single string through the shell, several words as argv),
// its output in logs/bg-processes/<id>.log of the orchestrator root, then tells
// its supervisor how it ended (reportEnd): the record is closed, the end notice
// delivered. The command is the musician's own, from its turn: never a network input.
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reportEnd } from './bg-processes.mjs';

const argv = process.argv.slice(2);
const dash = argv.indexOf('--');
const ci = argv.indexOf('--cwd');
const cwd = ci >= 0 && ci < dash ? argv[ci + 1] : process.cwd();
const command = dash >= 0 ? argv.slice(dash + 1) : [];
if (!command.length) { console.error('usage: bg-task.mjs --cwd <dir> -- <command> [args…]'); process.exit(64); }

const root = process.env.ORCH_BG_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const id = process.env.ORCH_BG_ID || `bg-task-${process.pid}`;
const logFile = path.join(root, 'logs', 'bg-processes', `${id}.log`);
fs.mkdirSync(path.dirname(logFile), { recursive: true });
const fd = fs.openSync(logFile, 'a');
fs.writeSync(fd, `# ${new Date().toISOString()} — ${command.join(' ')} (dans ${cwd})\n`);

const started = Date.now();
const shell = command.length === 1;
const env = { ...process.env };
for (const k of ['ORCH_BG_REPORT', 'ORCH_BG_PARENT']) delete env[k]; // a grandchild never writes this report
const result = await new Promise((resolve) => {
  let c;
  try { c = spawn(command[0], shell ? [] : command.slice(1), { cwd, env, shell, stdio: ['ignore', fd, fd], windowsHide: true }); }
  catch (e) { resolve({ error: e.message }); return; }
  c.on('error', (e) => resolve({ error: e.message }));
  c.on('exit', (code, signal) => resolve({ code, signal }));
});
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
