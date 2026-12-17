#!/usr/bin/env node
// ============================================================================
// scripts/codex-session.mjs — run codex in the user's interactive session when
// its sandbox is down in session 0
// ============================================================================
//
// User request (2026-12-17): « Utilises codex sur ma session pour passer les
// tests en attendant. » The codex Windows sandbox fails in session 0 and works
// from a scheduled task « run only when the user is logged on ». Interim bridge:
// the SAME codex command, same arguments (the sandbox is never disabled), is
// started by a throw-away interactive task; its stdin, output and exit code
// travel through files of a job folder, removed afterwards. No user logged on:
// a stable failure code, never another model.
//
// The environment (which may hold a provider key or the gateway token) goes
// through job.json, deleted by the runner as soon as it is read; the task command
// line only names the job folder. ANTHROPIC_API_KEY never travels.
//
//   node scripts/codex-session.mjs --proxy <jobBase> -- <command> <args…>
//        stand-in for codex: same stdin, stdout, stderr and exit code
//   node scripts/codex-session.mjs --runner <jobDir>   (inside the user's session)
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { probeCodexSandbox } from './codex-health.mjs';
import { listProcessesAsync, provenTree, killExact } from './proc-tree.mjs';
import { writeFileAtomic } from './atomic-file.mjs';

const SELF = fileURLToPath(import.meta.url);
const NEVER_FORWARDED = Object.freeze(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
const POLL_MS = 200;
const ALIVE_MS = 2_000;
const LOST_MS = 90_000;
export const DEFAULT_START_TIMEOUT_MS = 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withoutKeys = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !NEVER_FORWARDED.includes(k.toUpperCase())));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const FAILURES = Object.freeze({
  CODEX_NO_USER_SESSION: 'le bac à sable codex est en panne en session 0 et aucun utilisateur n’est connecté à Windows : ouvrir la session puis relancer.',
  CODEX_BRIDGE_NO_START: 'la tâche planifiée qui doit lancer codex dans la session de l’utilisateur n’a pas démarré.',
  CODEX_BRIDGE_LOST: 'le lancement de codex dans la session de l’utilisateur a disparu avant la fin (déconnexion ?).',
});
const failed = (errorCode, detail = '') => ({ via: null, code: 1, errorCode, stderr: `${errorCode} — ${FAILURES[errorCode]}${detail ? ` (${detail})` : ''}` });

// ── Defaults: real probe, real session check, real scheduled task ──────────

/** Same command line as the turn itself, so the probe tests the codex that will run. */
export async function sandboxUsable({ command, prefixArgs = [], env = process.env, cwd }) {
  fs.mkdirSync(cwd, { recursive: true });
  const bin = /(?:^|[\\/])node(?:\.exe)?$/i.test(command) && prefixArgs[0] ? prefixArgs[0] : command;
  const { status } = await probeCodexSandbox({ cwd, env: { ...env, CODEX_BIN: bin } });
  return status !== 'down';
}

/** `quser` lists the interactive sessions (active, locked or disconnected). */
export function userLoggedOn(user = os.userInfo().username) {
  return new Promise((resolve) => {
    execFile('quser.exe', [], { windowsHide: true, timeout: 15_000 }, (_err, stdout) => {
      resolve(String(stdout || '').split('\n').slice(1).some(l => l.replace(/^[\s>]+/, '').split(/\s+/)[0]?.toLowerCase() === user.toLowerCase()));
    });
  });
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const powershell = (script) => new Promise((resolve, reject) => {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`],
    { windowsHide: true, timeout: 45_000 }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().split('\n')[0])) : resolve()));
});

/** Interactive task (InteractiveToken, current user), no window. → disposer. */
export async function launchInteractiveTask({ file, args }) {
  const name = `orchestrateur-codex-bridge-${crypto.randomBytes(6).toString('hex')}`;
  const user = `${process.env.USERDOMAIN || os.hostname()}\\${os.userInfo().username}`;
  const line = ['--headless', ...[file, ...args].map(a => `"${a}"`)].join(' ');
  const remove = () => powershell(`Unregister-ScheduledTask -TaskName ${psQuote(name)} -Confirm:$false`).catch(() => {});
  try {
    await powershell([
      `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${psQuote(line)}`,
      `$p = New-ScheduledTaskPrincipal -UserId ${psQuote(user)} -LogonType Interactive -RunLevel Limited`,
      '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)',
      `Register-ScheduledTask -TaskName ${psQuote(name)} -Action $a -Principal $p -Settings $s | Out-Null`,
      `Start-ScheduledTask -TaskName ${psQuote(name)}`,
    ].join('; '));
  } catch (e) { await remove(); throw e; }
  return remove;
}

// ── Caller side ─────────────────────────────────────────────────────────────

/** Reads what was appended to `file` since the last call; keeps split characters whole. */
function follower(file, onData) {
  let offset = 0; // confined read cursor
  const decoder = new StringDecoder('utf8');
  return () => {
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= offset) return;
      const buf = Buffer.alloc(size - offset);
      const read = fs.readSync(fd, buf, 0, buf.length, offset);
      offset += read;
      onData(decoder.write(buf.subarray(0, read)));
    } finally { fs.closeSync(fd); }
  };
}

function runDirect({ command, args, cwd, env, input, onStdout }) {
  return new Promise((resolve) => {
    let stderr = '';
    const child = spawn(command, args, { cwd, env: withoutKeys(env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8').on('data', onStdout);
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve({ via: 'direct', code: 1, stderr: e.message }));
    child.on('close', (code) => resolve({ via: 'direct', code: code ?? 1, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function runBridged({ command, args, cwd, env, input, jobDir, onStdout, onStderr, launch, startTimeoutMs, watch }) {
  const at = (f) => path.join(jobDir, f);
  fs.mkdirSync(jobDir, { recursive: true });
  let dispose;
  try {
    fs.writeFileSync(at('stdin'), input);
    writeFileAtomic(at('job.json'), JSON.stringify({ command, args, cwd, env: withoutKeys(env), watch }));
    const startedAt = Date.now();
    try { dispose = await launch({ file: process.execPath, args: [SELF, '--runner', jobDir] }); }
    catch (e) { return failed('CODEX_BRIDGE_NO_START', e.message); }
    let stderr = '';
    const out = follower(at('stdout'), onStdout);
    const err = follower(at('stderr'), (d) => { stderr = (stderr + d).slice(-20_000); onStderr(d); });
    for (;;) {
      const exit = readJson(at('exit.json'));
      out(); err();
      if (exit) return { via: 'user-session', code: exit.code, stderr: exit.error ? `${stderr}${exit.error}` : stderr };
      let aliveAt = 0;
      try { aliveAt = fs.statSync(at('alive')).mtimeMs; } catch { /* not started */ }
      // The task goes as soon as it runs (deleting it does not stop the program):
      // a killed turn leaves no registered task behind.
      if (aliveAt && dispose) { await dispose(); dispose = undefined; }
      if (!aliveAt && Date.now() - startedAt > startTimeoutMs) return failed('CODEX_BRIDGE_NO_START');
      if (aliveAt && Date.now() - aliveAt > LOST_MS) return failed('CODEX_BRIDGE_LOST');
      await sleep(POLL_MS);
    }
  } finally {
    // A runner still starting finds no job and leaves.
    try { fs.rmSync(jobDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* still open in the other session */ }
    try { await dispose?.(); } catch { /* task already gone */ }
  }
}

/** → { via: 'direct' | 'user-session' | null, code, stderr, errorCode? } */
export async function runCodex({
  command, args, cwd, env = process.env, input = '', jobDir, onStdout = () => {}, onStderr = () => {},
  sandboxOk, userSession = userLoggedOn, launch = launchInteractiveTask, startTimeoutMs = DEFAULT_START_TIMEOUT_MS, watch = [],
}) {
  if (await sandboxOk()) return runDirect({ command, args, cwd, env, input, onStdout });
  if (!(await userSession())) return failed('CODEX_NO_USER_SESSION');
  return runBridged({ command, args, cwd, env, input, jobDir, onStdout, onStderr, launch, startTimeoutMs, watch });
}

/**
 * The command dispatch.mjs spawns for a codex turn: codex itself, or this file
 * standing in for it when the sandbox is down here. An explicit CODEX_BIN
 * (operator override, test doubles) is always run as is.
 */
export async function codexSpawnSpec({ command, prefixArgs, args, env, jobBase, platform = process.platform }) {
  const direct = { command, args: [...prefixArgs, ...args], bridged: false };
  if (platform !== 'win32' || env.CODEX_BIN || /(?:^|[\\/])cmd\.exe$/i.test(command)) return direct;
  if (await sandboxUsable({ command, prefixArgs, env, cwd: path.join(jobBase, 'probe') })) return direct;
  return { command: process.execPath, args: [SELF, '--proxy', jobBase, '--', command, ...direct.args], bridged: true };
}

// ── Command line: proxy (session 0) and runner (user's session) ─────────────

async function proxy(jobBase, [command, ...args]) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  // The sandbox was already found down by the caller: no second probe.
  const r = await runCodex({
    command, args, cwd: process.cwd(), env: process.env, input: Buffer.concat(chunks),
    jobDir: path.join(jobBase, crypto.randomUUID()),
    onStdout: (d) => process.stdout.write(d), onStderr: (d) => process.stderr.write(d),
    sandboxOk: async () => false,
    watch: [process.pid, process.ppid], // the turn stopped or killed: codex stops too
  });
  if (r.errorCode) {
    // codex's own event shape, so the turn reports the cause.
    process.stdout.write(`${JSON.stringify({ type: 'turn.failed', error: { message: r.stderr } })}\n`);
    process.stderr.write(`${r.stderr}\n`);
  }
  process.exitCode = r.code;
}

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function runner(jobDir) {
  const at = (f) => path.join(jobDir, f);
  const job = readJson(at('job.json'));
  if (!job) return; // the caller gave up
  fs.rmSync(at('job.json'), { force: true });
  fs.writeFileSync(at('alive'), String(process.pid));
  const stdio = [fs.openSync(at('stdin'), 'r'), fs.openSync(at('stdout'), 'w'), fs.openSync(at('stderr'), 'w')];
  const done = (code, error = '') => {
    try { writeFileAtomic(at('exit.json'), JSON.stringify({ code, error })); } catch { /* the caller removed the job */ }
  };
  const child = spawn(job.command, job.args, { cwd: job.cwd, env: withoutKeys({ ...process.env, ...job.env }), windowsHide: true, stdio });
  stdio.forEach((fd) => fs.closeSync(fd));
  const beat = setInterval(async () => {
    const now = new Date();
    try { fs.utimesSync(at('alive'), now, now); } catch { /* job removed: handled below */ }
    if (fs.existsSync(jobDir) && job.watch.every(isAlive)) return;
    clearInterval(beat);
    try { killExact(provenTree(await listProcessesAsync(), child.pid).map(p => p.pid)); } catch { /* listing failed */ }
    try { child.kill(); } catch { /* gone */ }
  }, ALIVE_MS);
  child.on('error', (e) => { clearInterval(beat); done(1, e.message); });
  child.on('close', (code) => { clearInterval(beat); done(code ?? 1); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [mode, dir, ...rest] = process.argv.slice(2);
  if (mode === '--proxy' && dir && rest[0] === '--') await proxy(dir, rest.slice(1));
  else if (mode === '--runner' && dir) await runner(dir);
  else { console.error('usage: codex-session.mjs --proxy <jobBase> -- <command> <args…> | --runner <jobDir>'); process.exitCode = 64; }
}
