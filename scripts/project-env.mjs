// ============================================================================
// scripts/project-env.mjs — the project's own Python environment (.venv, venv)
// ============================================================================
//
// Reported by a musician (2026-11-09, accord « 7. oui »): the orchestrator
// looked for tools (python, Python modules, pip-installed executables) with
// the SYSTEM Python only, and missed the ones installed in the project's
// .venv. When a project has one, its steps and the commands the engine runs
// in it use it: its scripts directory first in PATH, VIRTUAL_ENV set — exactly
// what « activate » does, without a shell.
//
// Pure functions (filesystem access injectable for the tests); nothing here
// mutates the environment it receives.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

export const VENV_DIRS = Object.freeze(['.venv', 'venv']);

const binDirName = (platform) => (platform === 'win32' ? 'Scripts' : 'bin');
const exeName = (name, platform) => (platform === 'win32' ? `${name}.exe` : name);

/** The project's virtual environment → frozen {root, bin, python}, or null. */
export function venvOf(dir, { platform = process.platform, exists = fs.existsSync } = {}) {
  if (!dir) return null;
  for (const d of VENV_DIRS) {
    const root = path.join(dir, d);
    const bin = path.join(root, binDirName(platform));
    const python = path.join(bin, exeName('python', platform));
    if (exists(python)) return Object.freeze({ root, bin, python });
  }
  return null;
}

/** The PATH key of an environment object (« Path » on Windows). */
export function pathKey(env) {
  return Object.keys(env || {}).find(k => k.toUpperCase() === 'PATH') || 'PATH';
}

/**
 * A copy of `env` that uses the project's virtual environment when it has
 * one: its scripts directory first in PATH (once), VIRTUAL_ENV set,
 * PYTHONHOME removed (it would point the venv's python elsewhere). Without a
 * venv: an unchanged copy.
 */
export function withProjectEnv(env, dir, { platform = process.platform, exists = fs.existsSync } = {}) {
  const v = venvOf(dir, { platform, exists });
  const out = { ...env };
  if (!v) return out;
  const key = pathKey(out);
  const sep = platform === 'win32' ? ';' : ':';
  const same = (p) => (platform === 'win32' ? p.toLowerCase() : p) === (platform === 'win32' ? v.bin.toLowerCase() : v.bin);
  const rest = String(out[key] || '').split(sep).filter(p => p && !same(p.replace(/[\\/]+$/, '')));
  out[key] = [v.bin, ...rest].join(sep);
  out.VIRTUAL_ENV = v.root;
  delete out.PYTHONHOME;
  return out;
}

/** One line for the step prompt and the logs, or null without a venv. */
export function venvNote(dir, opts = {}) {
  const v = venvOf(dir, opts);
  return v ? `ENV_PROJET=${v.root.replace(/\\/g, '/')}` : null;
}

const defaultRun = (cmd, args) => new Promise(resolve => {
  execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => resolve(err ? null : String(stdout)));
});

/**
 * Tools found in the virtual environments of these project folders:
 * executables in the venv's scripts directory, Python modules importable by
 * the venv's python. → {bins: Set, py: Set, where: {name: [folder…]}}.
 * `run(cmd, args)` → stdout or null (injected by the tests).
 */
export async function scanVenvTools(dirs, { bins = [], pyMods = [], platform = process.platform, exists = fs.existsSync, run = defaultRun } = {}) {
  const found = { bins: new Set(), py: new Set(), where: {} };
  const note = (name, dir) => { found.where[name] = [...(found.where[name] || []), dir]; };
  for (const dir of [...new Set((dirs || []).filter(Boolean))]) {
    const v = venvOf(dir, { platform, exists });
    if (!v) continue;
    for (const b of bins) if (exists(path.join(v.bin, exeName(b, platform)))) { found.bins.add(b); note(b, dir); }
    if (!pyMods.length) continue;
    const out = await run(v.python, ['-c', `import importlib.util as u;print(','.join(m for m in ${JSON.stringify(pyMods)} if u.find_spec(m)))`]);
    for (const m of String(out || '').trim().split(',').filter(Boolean)) { found.py.add(m); note(m, dir); }
  }
  return found;
}
