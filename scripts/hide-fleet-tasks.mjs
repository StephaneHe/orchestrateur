#!/usr/bin/env node
// ============================================================================
// scripts/hide-fleet-tasks.mjs — the fleet's scheduled tasks start without a
// console window (2026-11-30)
// ============================================================================
//
// User complaint (2026-11-27), verbatim: « Il y a des fenetyres dos qui s'ouvrent ?
// Pourquoi ? Il faut éviter ». The fleet's scheduled tasks are created « interactive
// only » (install-tasks.cmd: schtasks /it) with a console program as action
// (node.exe, python.exe, cmd.exe…): each start opens a console window.
//
// The fix keeps the task's user, session, triggers, settings and rights, and only
// wraps its action in `conhost.exe --headless` (Windows 10 1809+): the program
// gets its console, never a window. A program that never opens one (wscript,
// pythonw, javaw, conhost --headless already) is left alone; a task with several
// actions is reported, never changed.
//
// SIMULATES by default (reads the tasks, prints what would change). `--apply`
// changes them (administrator rights: the tasks run with the highest privileges)
// after writing the previous actions to logs/hidden-tasks-backup-<stamp>.json;
// `--restore <file>` puts them back. Applying is the user's action, never a
// musician's.
//
//   node scripts/hide-fleet-tasks.mjs                 # simulation
//   node scripts/hide-fleet-tasks.mjs --apply         # as administrator
//   node scripts/hide-fleet-tasks.mjs --restore logs/hidden-tasks-backup-….json
//   [--task <name>]… replaces the default list
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes

export const FLEET_TASKS = Object.freeze([
  'orchestrateur-server', 'orchestrateur-watchdog', 'BookHaven-watchdog', 'BookHaven-server',
  'genIA_deux_voleurs_redo', 'coursSQL-autostart',
]);
export const CONHOST = 'C:\\Windows\\System32\\conhost.exe';
/** Programs that never open a console window. */
const WINDOWLESS = /(?:^|[\\/])(?:wscript|pythonw|javaw|explorer)\.exe$/i;

const psQuote = (s) => `'${String(s ?? '').replace(/'/g, "''")}'`;
const quoteArg = (s) => (/[\s"]/.test(s) ? `"${String(s).replace(/"/g, '\\"')}"` : String(s));
const isHeadless = (a) => /(?:^|[\\/])conhost\.exe$/i.test(String(a.exe || '').replace(/"/g, '')) && /--headless\b/i.test(a.args || '');

/**
 * What to do with one task (pure). `task`: {name, path, actions:[{exe, args, wd}]} or null.
 * → {name, verdict: 'absente'|'déjà cachée'|'sans fenêtre'|'à faire à la main'|'à cacher', why, from?, to?}
 */
export function planTask(name, task) {
  if (!task) return Object.freeze({ name, verdict: 'absente', why: 'aucune tâche planifiée de ce nom sur ce poste' });
  const actions = task.actions || [];
  if (actions.length !== 1) return Object.freeze({ name, verdict: 'à faire à la main', why: `${actions.length} actions (une seule est modifiée automatiquement)` });
  const a = actions[0];
  if (isHeadless(a)) return Object.freeze({ name, verdict: 'déjà cachée', why: 'lancée par conhost --headless' });
  const exe = String(a.exe || '').replace(/^"|"$/g, '');
  if (WINDOWLESS.test(exe)) return Object.freeze({ name, verdict: 'sans fenêtre', why: `${path.win32.basename(exe)} n’ouvre pas de console` });
  const to = { exe: CONHOST, args: `--headless ${quoteArg(exe)}${a.args ? ` ${a.args}` : ''}`, wd: a.wd || '' };
  return Object.freeze({ name, verdict: 'à cacher', why: 'programme console lancé avec une fenêtre', path: task.path || '\\', from: { exe, args: a.args || '', wd: a.wd || '' }, to });
}

/** The PowerShell that reads the tasks as JSON (pure). */
export function readScript(names) {
  return `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $r = foreach ($n in @(${names.map(psQuote).join(',')})) { $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue; if ($t) { [pscustomobject]@{ name = $t.TaskName; path = $t.TaskPath; actions = @($t.Actions | ForEach-Object { [pscustomobject]@{ exe = $_.Execute; args = $_.Arguments; wd = $_.WorkingDirectory } }) } } }; ConvertTo-Json -InputObject @($r) -Depth 4 -Compress`;
}

/** The PowerShell that sets one task's single action (pure). Triggers, settings, principal kept. */
export function setScript(name, taskPath, action) {
  const wd = action.wd ? ` -WorkingDirectory ${psQuote(action.wd)}` : '';
  const arg = action.args ? ` -Argument ${psQuote(action.args)}` : '';
  return `$ErrorActionPreference = 'Stop'; $a = New-ScheduledTaskAction -Execute ${psQuote(action.exe)}${arg}${wd}; Set-ScheduledTask -TaskName ${psQuote(name)} -TaskPath ${psQuote(taskPath || '\\')} -Action $a | Out-Null; 'ok'`;
}

/** Parses the JSON of readScript (pure). → Map name → task */
export function parseTasks(json) {
  let list = [];
  try { list = JSON.parse(String(json || '').trim() || '[]'); } catch { return null; }
  if (!Array.isArray(list)) list = [list];
  return new Map(list.filter(t => t?.name).map(t => [String(t.name).toLowerCase(), { name: t.name, path: t.path, actions: (Array.isArray(t.actions) ? t.actions : [t.actions]).filter(Boolean) }]));
}

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
}

function line(p) {
  const head = `${p.verdict.padEnd(18)} ${p.name} — ${p.why}`;
  return p.verdict === 'à cacher' ? `${head}\n    avant : ${p.from.exe} ${p.from.args}\n    après : ${p.to.exe} ${p.to.args}` : head;
}

function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const apply = argv.includes('--apply');
  const ri = argv.indexOf('--restore');
  const names = argv.flatMap((a, i) => (a === '--task' && argv[i + 1] ? [argv[i + 1]] : []));
  if (process.platform !== 'win32') { console.error('Windows seulement.'); return 2; }

  if (ri >= 0) {
    const file = argv[ri + 1];
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const s of saved.tasks || []) {
      try { powershell(setScript(s.name, s.path, s.from)); console.log(`rétablie  ${s.name}`); } catch (e) { console.log(`ÉCHEC     ${s.name} : ${String(e.stderr || e.message).trim().split('\n')[0]}`); }
    }
    return 0;
  }

  const list = names.length ? names : [...FLEET_TASKS];
  const tasks = parseTasks(powershell(readScript(list)));
  if (!tasks) { console.error('Lecture des tâches planifiées impossible.'); return 1; }
  const plans = list.map(n => planTask(n, tasks.get(n.toLowerCase()) || null));
  console.log(apply ? 'APPLICATION (droits administrateur requis)\n' : 'SIMULATION — rien n’est modifié (ajoute --apply, en administrateur, pour appliquer)\n');
  for (const p of plans) console.log(line(p));
  const todo = plans.filter(p => p.verdict === 'à cacher');
  if (!apply || !todo.length) { if (!todo.length) console.log('\nRien à cacher.'); return 0; }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const backup = path.join(root, 'logs', `hidden-tasks-backup-${stamp}.json`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, JSON.stringify({ at: new Date().toISOString(), tasks: todo.map(p => ({ name: p.name, path: p.path, from: p.from })) }, null, 2));
  console.log(`\nActions d’origine sauvegardées : ${backup}`);
  let failed = 0;
  for (const p of todo) {
    try { powershell(setScript(p.name, p.path, p.to)); console.log(`cachée    ${p.name}`); } catch (e) { failed += 1; console.log(`ÉCHEC     ${p.name} : ${String(e.stderr || e.message).trim().split('\n')[0]}`); }
  }
  console.log(failed ? `\n${failed} échec(s) : relance en administrateur.` : `\nFait. Retour arrière : node scripts/hide-fleet-tasks.mjs --restore "${backup}"`);
  console.log('Effet au prochain démarrage de chaque tâche (ouverture de session, ou fin puis relance de la tâche).');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
