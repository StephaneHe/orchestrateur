#!/usr/bin/env node
// ============================================================================
// scripts/_test_console_windows.mjs — no console window for the fleet
// (2026-11-30)
// ============================================================================
//
// User complaint (2026-11-27), verbatim: « Il y a des fenetyres dos qui s'ouvrent ? Pourquoi ? Il faut éviter ». Protects the three parts of the fix:
//   a. a detached task goes through the common launcher, without a window:
//      the musicians' rule says so, bg-processes.mjs launchDetached hides the
//      window (windowsHide, WMI ShowWindow=0);
//   b. the safety net of the activity (live-activity.mjs) attributes every
//      visible window of the fleet to its musician — at once, recorded or not,
//      during its turn or after, or a console naming the musician's folder (a
//      scheduled task) — shows it on the card (kind « window ») and writes one
//      journal line; a window the user opened on the folder (an editor) is not
//      the fleet's;
//   c. scripts/hide-fleet-tasks.mjs plans the fleet's scheduled tasks behind
//      `conhost.exe --headless`, SIMULATES by default (never changes a task
//      without --apply) and keeps triggers, settings and principal (only
//      -Action is set).
// Pure checks plus one read-only run of the CLI on a task name that does not exist.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import * as LA from './live-activity.mjs';
import { parseWindowList } from './proc-tree.mjs';
import * as H from './hide-fleet-tasks.mjs';
import NW from './no-window.cjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (cond, label, detail = '') => {
  console.log(`${cond ? 'OK ' : 'KO '} ${label}${!cond && detail ? `\n     ${detail}` : ''}`);
  if (!cond) failed += 1;
};
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── a. Common launcher, no window ──────────────────────────────────────────
{
  const D = read('scripts/dispatch.mjs');
  const s0 = D.indexOf('function backgroundRule('), s1 = D.indexOf('\n}\n', s0) + 2;
  const rule = new Function('path', 'ROOT', 'projectName', `${D.slice(s0, s1)}\nreturn backgroundRule;`)(path, ROOT, 'alpha')('chef');
  ok(/bg\.mjs" run/.test(rule) && /OBLIGATOIREMENT/.test(rule), 'consigne : toute tâche détachée passe par bg.mjs run');
  ok(/SANS FENÊTRE/.test(rule) && /n'ouvre jamais de fenêtre de console/.test(rule), 'consigne : bg.mjs lance sans fenêtre, jamais de fenêtre de console', rule.slice(0, 900));
  ok(/fenêtre visible ouverte par ton travail est signalée/.test(rule), 'consigne : une fenêtre visible est signalée au musicien');
  ok(/ShowWindow=\[uint16\]0/.test(NW.wmiCreateScript('node x.mjs')), 'lancement WMI : ShowWindow=0');
  const B = read('scripts/bg-processes.mjs');
  const ld = B.slice(B.indexOf('export function launchDetached('), B.indexOf('export function reportEnd('));
  ok((ld.match(/windowsHide: true/g) || []).length >= 2 && /wmiCreateScript\(/.test(ld), 'launchDetached : chaque chemin sans fenêtre (windowsHide, WMI caché)');
}

// ── b. The safety net reports visible windows ──────────────────────────────
{
  const now = Date.parse('2026-11-30T10:00:00Z');
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const dir = 'I:\\Dev\\alpha';
  const watch = LA.createProcessWatch({ projects: [{ name: 'alpha', path: dir }, { name: 'beta', path: 'I:\\Dev\\beta' }] });
  const turn = { project: 'alpha', pid: 100, startedAt: iso(120_000), endedAt: null };
  const processes = [
    { pid: 100, ppid: 1, created: iso(120_000), name: 'node.exe', cmd: 'node dispatch.mjs alpha' },
    { pid: 101, ppid: 100, created: iso(10_000), name: 'cmd.exe', cmd: 'cmd /k echo hi' },               // young, in turn, windowed
    { pid: 102, ppid: 100, created: iso(10_000), name: 'node.exe', cmd: 'node build.mjs' },              // in turn, no window
    { pid: 200, ppid: 1, created: iso(3600_000), name: 'node.exe', cmd: '"node.exe" "I:\\Dev\\beta\\server.js"' }, // scheduled task console
    { pid: 201, ppid: 1, created: iso(3600_000), name: 'Code.exe', cmd: '"Code.exe" "I:\\Dev\\beta"' },  // the user's editor
    { pid: 300, ppid: 1, created: iso(3600_000), name: 'python.exe', cmd: 'python I:\\Dev\\gamma\\x.py' }, // not a musician
    { pid: 400, ppid: 1, created: iso(3600_000), name: 'node.exe', cmd: 'node I:\\Dev\\alpha\\job.mjs' }, // recorded, windowed
  ];
  const windows = parseWindowList('101|C:\\Windows\\system32\\cmd.exe\n200|BookHaven server\n201|beta - Visual Studio Code\n300|x\n400|job\nnot-a-pid|x\n');
  ok(windows.length === 5 && windows[0].pid === 101 && windows[1].title === 'BookHaven server', 'liste des fenêtres lue (pid|titre)');
  const found = watch.observe({ processes, turns: [turn], registeredPids: [400], windows, now });
  const win = found.filter(f => f.window);
  const byPid = new Map(win.map(f => [f.pid, f]));
  ok(byPid.get(101)?.project === 'alpha', 'fenêtre ouverte par un tour : signalée tout de suite (même jeune, tour vivant)', JSON.stringify(found));
  ok(byPid.get(200)?.project === 'beta' && /dossier du musicien/.test(byPid.get(200).why), 'console d’une tâche planifiée dans le dossier d’un musicien : rattachée à ce musicien');
  ok(byPid.get(400)?.project === 'alpha', 'fenêtre d’une tâche inscrite : signalée aussi');
  ok(!byPid.has(201), 'éditeur ouvert par l’utilisateur sur le dossier : pas une fenêtre de la flotte');
  ok(!byPid.has(300), 'processus hors des dossiers des musiciens : ignoré');
  ok(!found.some(f => f.pid === 102), 'processus sans fenêtre pendant son tour : pas signalé');

  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-console-win-'));
  try {
    fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
    const config = { projects: [{ name: 'alpha', path: dir }, { name: 'beta', path: 'I:\\Dev\\beta' }] };
    const a = LA.collectActivity(T, { now, unregistered: found, config, alive: () => false });
    const item = (a.byProject.beta?.items || []).find(i => i.kind === 'window');
    ok(item && /fenêtre visible « BookHaven server »/.test(item.label) && item.pid === 200, 'carte du musicien : élément « fenêtre visible » avec son titre', JSON.stringify(a.byProject.beta));
    ok(a.byProject.beta?.state === 'background', 'une fenêtre visible compte comme activité du musicien');
  } finally { fs.rmSync(T, { recursive: true, force: true }); }

  const n = LA.windowNotice(byPid.get(200), { now });
  ok(n.type === 'notification' && n.subtype === 'console_window' && n.consoleWindow.pid === 200 && /bg\.mjs run/.test(n.text), 'ligne de journal du musicien : fenêtre nommée, consigne rappelée');
  const S = read('server.js');
  ok(/x\.window && config\.projects\.find/.test(S) && /LiveActivity\.windowNotice\(x\)/.test(S), 'serveur : chaque nouvelle fenêtre écrit sa ligne dans le journal de son musicien');
  ok(/subtype === "console_window"/.test(read('public/app.js')) && /window: "🪟"/.test(read('public/activity-board.js')), 'tableau de bord : carte et volet Activité montrent la fenêtre');
}

// ── c. Scheduled tasks hidden: simulation by default ───────────────────────
{
  ok(['orchestrateur-server', 'orchestrateur-watchdog', 'BookHaven-watchdog', 'BookHaven-server', 'genIA_deux_voleurs_redo', 'coursSQL-autostart'].every(t => H.FLEET_TASKS.includes(t)), 'les six tâches de la flotte sont listées');
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const p = H.planTask('orchestrateur-server', { name: 'orchestrateur-server', path: '\\', actions: [{ exe: node, args: '"I:\\orchestrateur\\server.js"', wd: '' }] });
  ok(p.verdict === 'à cacher' && p.to.exe === H.CONHOST && p.to.args === `--headless "${node}" "I:\\orchestrateur\\server.js"`, 'node.exe → conhost.exe --headless "node.exe" <arguments d’origine>', JSON.stringify(p));
  ok(H.planTask('x', { name: 'x', actions: [{ exe: H.CONHOST, args: p.to.args }] }).verdict === 'déjà cachée', 'déjà derrière conhost --headless : inchangée (idempotent)');
  ok(H.planTask('x', { name: 'x', actions: [{ exe: 'C:\\Windows\\System32\\wscript.exe', args: 'a.vbs' }] }).verdict === 'sans fenêtre', 'wscript : sans fenêtre, inchangée');
  ok(H.planTask('x', { name: 'x', actions: [{ exe: 'a.exe' }, { exe: 'b.exe' }] }).verdict === 'à faire à la main', 'plusieurs actions : jamais modifiée automatiquement');
  ok(H.planTask('x', null).verdict === 'absente', 'tâche absente : signalée');
  const set = H.setScript("it's", '\\', { exe: 'C:\\a b\\c.exe', args: "--x 'y'", wd: 'I:\\w' });
  ok(/Set-ScheduledTask -TaskName 'it''s' -TaskPath '\\' -Action \$a/.test(set) && !/-Trigger|-Settings|-Principal|-User|-Password/.test(set), 'application : seule l’action change (déclencheurs, réglages, compte gardés), apostrophes échappées', set);
  ok(/-Argument '--x ''y'''/.test(set) && /-WorkingDirectory 'I:\\w'/.test(set), 'arguments et dossier de travail repris');
  const parsed = H.parseTasks('{"name":"A","path":"\\\\","actions":{"exe":"n.exe","args":"x","wd":""}}');
  ok(parsed.get('a')?.actions.length === 1, 'lecture : une tâche seule et une action seule (JSON de PowerShell) acceptées');
  const src = read('scripts/hide-fleet-tasks.mjs');
  const main = src.slice(src.indexOf('function main('));
  ok(main.indexOf("if (!apply || !todo.length)") > 0 && main.indexOf("if (!apply || !todo.length)") < main.indexOf('powershell(setScript(p.name, p.path, p.to))'), 'sans --apply : retour avant toute modification');
  if (process.platform === 'win32') {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'hide-fleet-tasks.mjs'), '--task', 'orch-test-no-such-task-7f3a'], { encoding: 'utf8', timeout: 90_000 });
    ok(r.status === 0 && /SIMULATION/.test(r.stdout) && /absente\s+orch-test-no-such-task-7f3a/.test(r.stdout), 'CLI : simulation par défaut, rien modifié', `${r.status} ${r.stdout}${r.stderr}`);
  }
}

console.log(failed ? `\n${failed} KO` : '\nTout est OK');
process.exit(failed ? 1 : 0);
