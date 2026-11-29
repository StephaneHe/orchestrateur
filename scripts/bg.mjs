#!/usr/bin/env node
// ============================================================================
// scripts/bg.mjs — a musician's long detached task, RECORDED and visible
// ============================================================================
//
// User complaint (2026-11-26): « je dois voir tout ce qu'il se passe » — a GPU
// chain (LoRA training + video) started by a musician through `cmd /c` ran
// outside every register while its card said « au repos ».
//
//   node scripts/bg.mjs run [--label "<what>"] [--eta-min N] [--project <p>] [--cwd <dir>] -- <command> [args…]
//   node scripts/bg.mjs progress <b-id> "<text>"     (e.g. « époque 3/10 »)
//   node scripts/bg.mjs list [--project <p>]
//
// `run` records the task in the register of background processes
// (bg-processes.mjs, kind musician-task) and starts it detached through its
// supervisor (launchDetached → bg-run.mjs → bg-task.mjs): it survives the turn,
// is shown on the musician's card (what, since when, progress, expected end),
// and its end is notified (the musician is woken, the chef and the user told).
// The musician is the turn's (ORCH_TURN_PROJECT), else --project, else the
// musician whose folder is the current directory.
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchDetached, setProgress, readEntries, projectForDir, BG_ID_RE } from './bg-processes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Options before `--`, the command after it (pure). */
export function parseArgs(argv) {
  const dash = argv.indexOf('--');
  const head = dash >= 0 ? argv.slice(0, dash) : argv;
  const command = dash >= 0 ? argv.slice(dash + 1) : [];
  const opt = (k) => { const i = head.indexOf(k); return i >= 0 ? head[i + 1] : undefined; };
  const positional = head.filter((a, i) => !a.startsWith('--') && !(i > 0 && head[i - 1].startsWith('--')));
  return { cmd: head[0], positional: positional.slice(1), command, root: opt('--root'), label: opt('--label'), etaMin: opt('--eta-min'), project: opt('--project'), cwd: opt('--cwd') };
}

function projects(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).projects || []; } catch { return []; }
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  const root = path.resolve(a.root || path.resolve(HERE, '..'));
  if (a.cmd === 'run') {
    if (!a.command.length) { console.error('[bg] commande absente : node scripts/bg.mjs run [--label …] [--eta-min N] -- <commande> [args…]'); return 64; }
    const project = a.project || process.env.ORCH_TURN_PROJECT || projectForDir(root, process.cwd());
    const known = projects(root).find(p => p.name === project);
    if (!known) { console.error(`[bg] musicien inconnu de config.json : ${project || '(aucun)'} — passer --project <nom>`); return 64; }
    const cwd = path.resolve(a.cwd || process.cwd());
    const commandText = a.command.join(' ');
    const label = a.label || commandText;
    const r = launchDetached(root, {
      kind: 'musician-task', project, label, command: commandText, etaMin: a.etaMin, ref: null,
      requester: process.env.ORCH_TURN_PROJECT ? `tour de ${project}` : 'ligne de commande',
      args: ['--cwd', cwd, '--', ...a.command],
    });
    if (!r.ok) { console.error(`[bg] lancement impossible : ${r.out}`); return 1; }
    console.log(`${r.entry.id} — tâche détachée inscrite pour ${project} : « ${label} »${r.entry.etaAt ? `, fin estimée ${r.entry.etaAt}` : ''}. Journal : logs/bg-processes/${r.entry.id}.log. Avancement : node scripts/bg.mjs progress ${r.entry.id} "<texte>".`);
    return 0;
  }
  if (a.cmd === 'progress') {
    const [id, ...text] = a.positional;
    if (!BG_ID_RE.test(String(id)) || !text.length) { console.error('[bg] usage : node scripts/bg.mjs progress <b-id> "<texte>"'); return 64; }
    const e = setProgress(root, id, text.join(' '));
    if (!e) { console.error(`[bg] ${id} : inconnu ou terminé`); return 2; }
    console.log(`${id} : ${e.progress.text}`);
    return 0;
  }
  if (a.cmd === 'list') {
    const rows = readEntries(root).filter(e => e.kind === 'musician-task' && e.state === 'running' && (!a.project || e.project === a.project));
    if (!rows.length) console.log('aucune tâche détachée en cours');
    for (const e of rows) console.log(`${e.id}  ${e.project}  depuis ${e.createdAt}${e.progress ? `  ${e.progress.text}` : ''}  ${e.label}`);
    return 0;
  }
  console.error('usage : node scripts/bg.mjs run [--label …] [--eta-min N] [--project p] [--cwd dir] -- <commande> | progress <b-id> "<texte>" | list [--project p]');
  return 64;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
