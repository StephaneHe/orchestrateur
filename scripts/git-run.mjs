// The ONE way the orchestrator runs git (0.192.3).
//
// Incident (2026-11-22, collection_trad, twice): `git write-tree` and
// `git hash-object -w --stdin-paths` launched by a turn « froze » for 5 to
// 11 minutes, the turn went STALLED until the chef killed git by hand. What
// was found:
//  - no git call of the engine had a time limit: any slow or blocked git
//    froze the whole turn (spawnSync), with no message;
//  - on this machine `git` resolves to the Git for Windows LAUNCHER
//    (`Git\cmd\git.exe`), which starts the real git as its child and waits
//    with 0 CPU. Killing it (by hand, or by a spawnSync timeout) leaves the
//    real git running, orphaned, still holding the repository;
//  - stdin was NOT the cause (spawnSync closes it), but nothing guaranteed it.
//
// Every call here therefore: runs the real git binary (no launcher), has a
// time limit (killing git AND what it started), never reads stdin unless
// input is given, never prompts, and reports a time-out clearly (stderr of the
// result, process stderr, and the registered reporters: the pipeline engine
// writes it in the musician's log).
//
// Env: ORCH_GIT_BIN (path of git, or a JSON argv such as ["node","fake.mjs"]
// for tests), ORCH_GIT_TIMEOUT_MS (default limit), ORCH_GIT_LONG_TIMEOUT_MS
// (commands that run hooks or the network).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

export const DEFAULT_TIMEOUT_MS = 3 * 60_000;
export const LONG_TIMEOUT_MS = 30 * 60_000;

// Commands that may run hooks (a project's pre-commit can run its tests),
// filters, or the network: they get the long limit.
const LONG_COMMANDS = new Set(['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'push', 'fetch', 'pull', 'clone',
  'worktree', 'gc', 'repack', 'prune', 'maintenance', 'fsck', 'checkout', 'switch', 'reset', 'restore', 'stash', 'submodule', 'lfs', 'ls-remote']);

// Global options that take a value as the next argument.
const OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/** The git sub-command of an argv (« write-tree » of ['-C', dir, 'write-tree']), or ''. Pure. */
export function gitSubcommand(args) {
  const a = Array.isArray(args) ? args : [];
  for (let i = 0; i < a.length; i++) {
    const x = String(a[i]);
    if (OPTS_WITH_VALUE.has(x)) { i++; continue; }
    if (x.startsWith('-')) continue;
    return x;
  }
  return '';
}

const positive = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/** Time limit of one git call (ms). Pure. */
export function gitTimeoutMs(args, env = process.env) {
  const long = LONG_COMMANDS.has(gitSubcommand(args));
  return long ? (positive(env.ORCH_GIT_LONG_TIMEOUT_MS) || LONG_TIMEOUT_MS) : (positive(env.ORCH_GIT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
}

/**
 * The real git behind a Git for Windows launcher (`<Git>\cmd\git.exe` or
 * `<Git>\bin\git.exe` → `<Git>\mingw64\bin\git.exe`), the path itself
 * otherwise. Pure apart from the existence check `exists`.
 */
export function realGitPath(found, exists = fs.existsSync) {
  if (!found) return found;
  const m = /^(.*)[\\/](?:cmd|bin)[\\/]git\.exe$/i.exec(found);
  if (!m) return found;
  for (const sub of ['mingw64', 'mingw32', 'clangarm64']) {
    const real = path.join(m[1], sub, 'bin', 'git.exe');
    if (exists(real)) return real;
  }
  return found;
}

function findOnPath(env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['git.exe'] : ['git'];
  for (const d of dirs) for (const n of names) {
    const f = path.join(d.replace(/^"|"$/g, ''), n);
    try { if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}

let cachedBin = null;
/** argv prefix that runs git: [exe, ...leadingArgs]. */
export function gitCommand(env = process.env) {
  const o = env.ORCH_GIT_BIN;
  if (o) {
    if (o.trim().startsWith('[')) { try { const a = JSON.parse(o); if (Array.isArray(a) && a.length) return a.map(String); } catch { /* plain path */ } }
    return [o];
  }
  if (!cachedBin) cachedBin = [realGitPath(findOnPath(env)) || 'git'];
  return cachedBin;
}

/** The executable to hand to execFile/spawn for git (no leading args). */
export function gitBinary(env = process.env) { return gitCommand(env)[0]; }

const reporters = new Set();
/** Registers fn(failure) called on every git time-out; returns the unregister function. */
export function onGitTimeout(fn) { reporters.add(fn); return () => reporters.delete(fn); }

/** The plain-language message of a git time-out. Pure. */
export function gitTimeoutText({ args, cwd, ms }) {
  const shown = ['git', ...args].join(' ').slice(0, 200);
  return `git ne répond plus : « ${shown} »${cwd ? ` (dans ${cwd})` : ''} arrêté après ${Math.round(ms / 1000)} s sans résultat, avec ce qu’il avait lancé. Rien n’a été fait à sa place ; l’étape qui en dépendait échoue proprement au lieu de bloquer le tour.`;
}

// Kills what the killed git had started (hooks, filters): on Windows the
// parent link survives the parent's death. Only processes created after git.
function killDescendants(pid, sinceMs) {
  if (!pid) return;
  if (process.platform !== 'win32') { try { spawnSync('pkill', ['-KILL', '-P', String(pid)], { timeout: 10_000 }); } catch { /* best effort */ } return; }
  const since = Math.max(0, Math.floor(Number(sinceMs) || 0) - 2000);
  const ps = `$s=[DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime; $q=New-Object System.Collections.ArrayList; [void]$q.Add(${Number(pid)}); `
    + `while ($q.Count -gt 0) { $p=$q[0]; $q.RemoveAt(0); Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" | Where-Object { $_.CreationDate -ge $s } | ForEach-Object { [void]$q.Add($_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }`;
  try { spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30_000, stdio: 'ignore' }); } catch { /* best effort */ }
}

function stdioOf(opts) {
  const hasInput = opts.input !== undefined && opts.input !== null;
  const s = opts.stdio;
  const arr = Array.isArray(s) ? [...s] : typeof s === 'string' ? [s, s, s] : ['pipe', 'pipe', 'pipe'];
  // stdin is never left open: git must never wait for an input nobody sends.
  arr[0] = hasInput ? 'pipe' : 'ignore';
  return arr;
}

/**
 * Drop-in replacement of spawnSync('git', args, opts): same result object
 * (status, stdout, stderr, error, pid), plus `timedOut`. `opts.timeout`
 * overrides the limit; `opts.input` is the only way to feed stdin.
 */
export function gitSync(args, opts = {}) {
  const env0 = opts.env || process.env;
  const env = { ...env0, GIT_TERMINAL_PROMPT: env0.GIT_TERMINAL_PROMPT ?? '0', GCM_INTERACTIVE: env0.GCM_INTERACTIVE ?? 'never' };
  const [exe, ...lead] = gitCommand(env0);
  const timeout = positive(opts.timeout) || gitTimeoutMs(args, env0);
  const t0 = Date.now();
  const r = spawnSync(exe, [...lead, ...args], { windowsHide: true, ...opts, env, stdio: stdioOf(opts), timeout, killSignal: 'SIGKILL' });
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.status === null && r.signal === 'SIGKILL' && Date.now() - t0 >= timeout);
  if (!timedOut) return Object.assign(r, { timedOut: false });
  killDescendants(r.pid, t0);
  const cwd = opts.cwd || (args[0] === '-C' ? args[1] : null);
  const text = gitTimeoutText({ args, cwd, ms: timeout });
  const failure = { args: [...args], cwd, ms: timeout, text, at: new Date().toISOString() };
  try { process.stderr.write(`[git] ${text}\n`); } catch { /* closed */ }
  for (const fn of reporters) { try { fn(failure); } catch { /* a reporter never breaks git */ } }
  const add = `\n[orchestrateur] ${text}\n`;
  const stderr = typeof r.stderr === 'string' ? r.stderr + add : Buffer.concat([r.stderr || Buffer.alloc(0), Buffer.from(add)]);
  return Object.assign(r, { status: null, stderr, timedOut: true, gitTimeout: failure });
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const readText = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };

/** The git directory of `dir` or of the closest parent holding one, or null. */
function gitDirOf(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const dot = path.join(d, '.git');
    let st = null;
    try { st = fs.statSync(dot); } catch { /* none here */ }
    if (st?.isDirectory()) return dot;
    if (st) { const m = /^gitdir:\s*(.+)$/m.exec(readText(dot) || ''); return m ? path.resolve(d, m[1].trim()) : null; }
    if (path.dirname(d) === d) return null;
  }
}

/**
 * HEAD commit of the checkout read from git's own files, without running git
 * (one git per project held the server's loop for seconds, 2026-12-16). Returns
 * the sha, null when there is none, or undefined when only git can tell
 * (reftable repository).
 */
export function readHeadFromFiles(dir) {
  const gitDir = gitDirOf(dir);
  if (!gitDir) return null;
  const shared = readText(path.join(gitDir, 'commondir'));
  const common = shared ? path.resolve(gitDir, shared) : gitDir;
  if (fs.existsSync(path.join(common, 'reftable'))) return undefined;
  let value = readText(path.join(gitDir, 'HEAD'));
  for (let hop = 0; value && hop < 5; hop++) {
    const ref = /^ref:\s*(\S+)$/.exec(value)?.[1];
    if (!ref) return SHA.test(value) ? value : null;
    value = readText(path.join(gitDir, ref)) || readText(path.join(common, ref))
      || (readText(path.join(common, 'packed-refs')) || '').split(/\r?\n/).find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] || null;
  }
  return null;
}

/** Thrown where a git failure must stop the work (wrong data otherwise). */
export class GitFailure extends Error {
  constructor(message, details = {}) { super(message); this.name = 'GitFailure'; this.gitFailure = true; Object.assign(this, details); }
}
