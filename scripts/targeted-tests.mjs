// ============================================================================
// scripts/targeted-tests.mjs — which projects can run only the tests a step
// needs, and declaring the command for those that cannot (0.194.0)
// ============================================================================
//
// User request (2026-11-23): « je ne comprends pas pourquoi tu laisses rejouer
// des tests qui ne servent à rien et qui font perdre énormément de temps ». A
// project whose targeted test command is neither declared
// (`targetedTestCommand` with {files} in .orchestrateur/pipeline.json) nor
// deducible (pipeline-speed.mjs targetedCommand: `node --test`, pytest, Gradle)
// replays its WHOLE suite at every step of a pipeline.
//
// The simplest means: one declared line per project. This tool
//   report [--json]                   lists every project with a test command:
//                                     declared, deduced, or missing — with a
//                                     suggestion read from the project itself;
//   set <projet> "<cmd {files}>"      runs the command on ONE test file (green
//       [--logs <dir>] [--no-commit]  required, nothing left behind), writes the
//                                     line, commits that file alone (no push).
//                                     Refused while the project has a turn, a
//                                     lane or a pipeline run in progress or paused.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { targetedCommand, runnableTests, optionsOnly } from './pipeline-speed.mjs';
import { isTestFile } from './pipeline-engine.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { gitSync } from './git-run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TEST_GLOBS = ['test/**', 'tests/**', '**/*.test.*', '**/*.spec.*'];
const PROBE = 'tests/ExampleTest.kt';
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const pipelineFile = (dir) => path.join(dir, '.orchestrateur', 'pipeline.json');

/**
 * A command that runs only given test files, read from the project (never run):
 * an npm test script that is a launcher reading its arguments, jest / vitest /
 * mocha, a pytest behind another interpreter. → {command, why} | null
 */
export function suggestTargeted(dir, cfg) {
  const tc = String(cfg?.testCommand || '').trim();
  const py = /^(\S*python[\d.]*(?:\.exe)?)\s+-m\s+pytest\b/i.exec(tc);
  if (py && !/[&|;<>]/.test(tc)) return { command: `${py[1]} -m pytest -q {files}`, why: 'pytest accepte les fichiers de test en argument' };
  let script = null;
  if (/^npm(\.cmd)?\s+(run\s+)?test$/.test(tc)) script = readJson(path.join(dir, 'package.json'))?.scripts?.test || null;
  else if (/^node\s/.test(tc)) script = tc;
  if (!script || /[&|;<>]/.test(script)) return null;
  const s = script.trim();
  const runner = /^(?:npx\s+)?(jest|vitest(?:\s+run)?|mocha)\b/.exec(s);
  // Its own paths or globs dropped: beside the files they would run the whole suite.
  if (runner) return { command: `${`${runner[0]} ${optionsOnly(`x ${s.slice(runner[0].length)}`).slice(2)}`.trim()} {files}`, why: `${runner[1]} accepte les fichiers de test en argument` };
  const launcher = /^node\s+(?:--\S+\s+)*([\w./\\-]+\.[cm]?js)\s*$/.exec(s);
  if (launcher) {
    let src = '';
    try { src = fs.readFileSync(path.join(dir, launcher[1]), 'utf8'); } catch { return null; }
    if (/process\.argv\.slice\(2\)|process\.argv\[2\]/.test(src)) return { command: `node ${launcher[1]} {files}`, why: `le lanceur ${launcher[1]} lit ses arguments (process.argv) : à confirmer par « set », qui le lance sur un fichier` };
  }
  return null;
}

/** Targeted command of one project (or area) config. → {status: declared|deduced|missing|none, command?, why?, suggestion?} */
export function targetedStatus(dir, cfg) {
  if (!cfg?.testCommand) return { status: 'none' };
  if (typeof cfg.targetedTestCommand === 'string' && cfg.targetedTestCommand.includes('{files}')) return { status: 'declared', command: cfg.targetedTestCommand };
  const t = targetedCommand(dir, cfg, [PROBE]);
  if (t.command) return { status: 'deduced', command: t.command.replace(PROBE, '{files}').replace('"*.ExampleTest"', '"*.<classe de test>"') };
  return { status: 'missing', why: t.why, suggestion: suggestTargeted(dir, cfg) };
}

/** Every project of config.json with a pipeline.json, main config and areas. */
export function fleetReport(projects) {
  return projects.filter(p => p?.path && fs.existsSync(pipelineFile(p.path))).map((p) => {
    const cfg = readJson(pipelineFile(p.path)) || {};
    const areas = (Array.isArray(cfg.areas) ? cfg.areas : []).map(a => ({ area: a.name, ...targetedStatus(p.path, { ...a, testCommand: a.testCommand }) }));
    return { project: p.name, path: p.path, testCommand: cfg.testCommand || null, ...targetedStatus(p.path, cfg), areas };
  });
}

/** French lines of the report. */
export function reportLines(rows) {
  const word = { declared: 'déclarée', deduced: 'déduite', missing: 'ABSENTE — suite entière à chaque étape', none: 'pas de commande de test' };
  const lines = [];
  for (const r of rows) {
    lines.push(`${r.status === 'missing' ? '⚠' : r.status === 'none' ? '·' : '✓'} ${r.project} : ${word[r.status]}${r.command ? ` (${r.command})` : ''}`);
    if (r.status === 'missing') lines.push(r.suggestion ? `    proposée : ${r.suggestion.command} — ${r.suggestion.why}` : `    ${r.why}`);
    for (const a of r.areas || []) {
      if (a.status === 'none') continue;
      lines.push(`    zone ${a.area} : ${word[a.status]}${a.command ? ` (${a.command})` : ''}${a.status === 'missing' && a.suggestion ? ` — proposée : ${a.suggestion.command}` : ''}`);
    }
  }
  return lines;
}

const pidAlive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
/** Why the project's copy must not get a commit now (a turn, a lane, a run in progress or paused), or null. */
export function busyReason(project, logsDir) {
  const lock = readJson(path.join(logsDir, `${project}.turnlock`));
  if (lock?.pid && pidAlive(lock.pid)) return `un tour est en cours (pid ${lock.pid})`;
  const pidFile = path.join(logsDir, `${project}.pid`);
  try { const pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); if (pid && pidAlive(pid)) return `un tour est en cours (pid ${pid})`; } catch { /* none */ }
  const lanes = path.join(logsDir, 'lanes', project);
  try {
    for (const f of fs.readdirSync(lanes).filter(f => /^\d+\.pid$/.test(f))) {
      const pid = Number(fs.readFileSync(path.join(lanes, f), 'utf8').trim());
      if (pid && pidAlive(pid)) return `le couloir ${f.replace('.pid', '')} travaille (pid ${pid})`;
    }
  } catch { /* no lane */ }
  const runs = path.join(logsDir, 'runs');
  let ids = []; try { ids = fs.readdirSync(runs); } catch { /* none */ }
  for (const id of ids) {
    const r = readJson(path.join(runs, id, 'run.json'));
    if (r?.project === project && ['running', 'paused'].includes(r.status)) return `l’exécution ${id} est ${r.status === 'paused' ? 'en pause' : 'en cours'} (un commit déplacerait sa base)`;
  }
  return null;
}

/** The pipeline.json text with `targetedTestCommand` set, the rest of the file untouched when possible (pure). */
export function withTargetedLine(text, command) {
  const value = JSON.stringify(command);
  if (/"targetedTestCommand"\s*:/.test(text)) return text.replace(/("targetedTestCommand"\s*:\s*)"(?:[^"\\]|\\.)*"/, `$1${value}`);
  const m = /^([ \t]*)"testCommand"\s*:\s*(?:"(?:[^"\\]|\\.)*"|\[[^\]]*\])\s*,?/m.exec(text);
  if (m) {
    const hasComma = m[0].trimEnd().endsWith(',');
    const line = `${m[1]}"targetedTestCommand": ${value}`;
    return hasComma ? `${text.slice(0, m.index + m[0].length)}\n${line},${text.slice(m.index + m[0].length)}`
      : `${text.slice(0, m.index + m[0].length)},\n${line}${text.slice(m.index + m[0].length)}`;
  }
  const obj = JSON.parse(text);
  return `${JSON.stringify({ ...obj, targetedTestCommand: command }, null, 2)}\n`;
}

/**
 * Declares the targeted command of a project: checked on ONE test file first.
 * → {ok, why?, probe?, commit?}
 */
export function declareTargeted({ dir, project, command, logsDir, commit = true }) {
  if (!/\{files\}/.test(command)) return { ok: false, why: 'la commande doit contenir {files} (remplacé par les fichiers de test choisis)' };
  if (/[&|;<>`]/.test(command)) return { ok: false, why: 'une seule commande, sans opérateur de shell' };
  const file = pipelineFile(dir);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (!text) return { ok: false, why: `${file} introuvable` };
  const cfg = JSON.parse(text);
  if (commit) {
    const busy = logsDir ? busyReason(project, logsDir) : null;
    if (busy) return { ok: false, busy: true, why: `${busy} — réessayer quand le projet est au repos` };
    const st = gitSync(['-C', dir, 'status', '--porcelain', '--', '.orchestrateur/pipeline.json'], { encoding: 'utf8', windowsHide: true });
    if ((st.stdout || '').trim()) return { ok: false, why: '.orchestrateur/pipeline.json a des modifications non commitées' };
  }
  const tests = runnableTests(dir, (f) => isTestFile(f, cfg.testGlobs || DEFAULT_TEST_GLOBS));
  if (!tests.length) return { ok: false, why: 'aucun fichier de test trouvé pour la vérification' };
  // The smallest test file: the check is quick, and proves the command takes a file.
  const probe = tests.map(f => ({ f, size: fs.statSync(path.join(dir, f)).size })).sort((a, b) => a.size - b.size)[0].f;
  const t = runTestCommandSync({ cwd: dir, command: command.replace('{files}', /\s/.test(probe) ? `"${probe}"` : probe), timeoutMs: (Number(cfg.testTimeoutMin) || 10) * 60_000 });
  if (!t.ok) return { ok: false, probe, why: `la commande échoue sur ${probe} (code ${t.code ?? '—'}${t.timedOut ? ', délai dépassé' : ''}) :\n${String(t.out || '').trim().split('\n').slice(-12).join('\n')}` };
  fs.writeFileSync(file, withTargetedLine(text, command));
  if (!commit) return { ok: true, probe, leftovers: t.leftoverText };
  const c = gitSync(['-C', dir, 'commit', '-q', '-m', 'chore(pipeline): declare targetedTestCommand', '-m',
    `Each pipeline step runs only the test files it needs instead of the whole suite (orchestrator scripts/targeted-tests.mjs; checked on ${probe}).`, '--', '.orchestrateur/pipeline.json'], { encoding: 'utf8', windowsHide: true });
  if (c.status !== 0) { fs.writeFileSync(file, text); return { ok: false, probe, why: `commit impossible : ${String(c.stderr || c.stdout).trim().slice(0, 300)} (fichier remis comme avant)` }; }
  const sha = (gitSync(['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', windowsHide: true }).stdout || '').trim();
  return { ok: true, probe, commit: sha, leftovers: t.leftoverText };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null; };
  // The production fleet (read only) when it is on this machine: the dev config.json is a snapshot.
  const PROD = 'I:\\orchestrateur';
  const confFile = opt('--config') || (fs.existsSync(path.join(PROD, 'config.json')) ? path.join(PROD, 'config.json') : path.join(ROOT, 'config.json'));
  const projects = readJson(confFile)?.projects || [];
  if (cmd === 'report') {
    const rows = fleetReport(projects);
    if (rest.includes('--json')) console.log(JSON.stringify(rows, null, 2));
    else console.log(reportLines(rows).join('\n'));
    process.exit(rows.some(r => r.status === 'missing') ? 2 : 0);
  }
  if (cmd === 'set') {
    const [name, command] = rest;
    const p = projects.find(x => x.name === name);
    if (!p || !command) { console.error('usage : targeted-tests.mjs set <projet> "<commande avec {files}>" [--logs <dir>] [--no-commit]'); process.exit(64); }
    const logsDir = opt('--logs') || (fs.existsSync('I:\\orchestrateur\\logs') ? 'I:\\orchestrateur\\logs' : path.join(ROOT, 'logs'));
    const r = declareTargeted({ dir: p.path, project: name, command, logsDir, commit: !rest.includes('--no-commit') });
    console.log(r.ok ? `✓ ${name} : targetedTestCommand = ${command} (vérifiée sur ${r.probe}${r.commit ? `, commit ${r.commit}, aucun push` : ''}${r.leftovers ? ` ; processus restés ouverts fermés : ${r.leftovers}` : ''})` : `✕ ${name} : ${r.why}`);
    process.exit(r.ok ? 0 : 1);
  }
  console.error('usage : targeted-tests.mjs report [--json] | set <projet> "<commande avec {files}>" [--logs <dir>] [--no-commit]');
  process.exit(64);
}
