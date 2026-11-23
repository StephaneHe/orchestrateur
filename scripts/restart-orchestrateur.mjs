#!/usr/bin/env node
// ============================================================================
// scripts/restart-orchestrateur.mjs — deterministic server restart helper.
// ============================================================================
//
// Replaces the dangerous "dispatch to the orchestrateur sub-agent and tell
// it to restart the server" pattern. The sub-agent runs INSIDE the same
// repo as server.js, so an LLM-driven kill/edit/restart loop creates a
// bootstrap problem: if the agent breaks server.js or fails to relaunch,
// you lose the dashboard with no recovery channel. This script is pure
// mechanics — no Claude in the loop, no shell interpolation, no user input.
//
// Steps (0.195.0: never two servers — incident of 2026-11-22, up to 8 together):
//   1. Find EVERY server.js of this root (scripts/server-instance.mjs): the
//      holder of logs/server.lock, node processes whose command line names
//      <root>server.js, the process listening on PORT (7777) — a server that
//      is still starting does not listen yet and was missed before.
//   2. Stop each one, then CHECK they are dead. One survivor ⇒ exit 2 without
//      launching anything. 0.199.0: the server ALONE (taskkill /F, no /T) and
//      its helpers; its turns (dispatch.mjs, spawned detached) keep running and
//      the new server takes them back (scripts/turn-survival.mjs).
//   3. Poll until the port is free (TCP TIME_WAIT can hold ~30s).
//   4. Launch `node <root>server.js` (absolute path: identifiable later)
//      detached via `cmd start /B` (see launchHidden).
//   5. Poll http://127.0.0.1:7777/ until any HTTP status.
//   6. Exit 0 when it answers; 5 when the new server is alive but still
//      starting (the watchdog waits for it, never launches another); 4 when
//      it died; non-zero on any other failure.
//
// Usage:
//   node I:/orchestrateur/scripts/restart-orchestrateur.mjs
//   node I:/orchestrateur/scripts/restart-orchestrateur.mjs --no-kill   (only start)
//   node I:/orchestrateur/scripts/restart-orchestrateur.mjs --kill-only (only kill)
// ============================================================================

import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { instancesOfRoot as rootInstances, readServerLock, stopServers, pidAlive } from './server-instance.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = 7777;
const HEALTH_URL = `http://127.0.0.1:${PORT}/`;

const args = process.argv.slice(2);
const KILL_ONLY = args.includes('--kill-only');
const NO_KILL   = args.includes('--no-kill');

function log(msg) { console.log(`[restart] ${msg}`); }
function err(msg) { console.error(`[restart] ${msg}`); }

/** Find PIDs holding the given TCP port (LISTENING state).
 *  Uses spawnSync (no shell interpretation). */
function findListenerPids(port) {
  const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0 || !r.stdout) {
    err(`netstat failed (status=${r.status}): ${r.stderr || '(no stderr)'}`);
    return [];
  }
  const pids = new Set();
  const portMatcher = new RegExp(`:${port}\\b`);
  for (const line of r.stdout.split('\n')) {
    if (!/LISTENING/.test(line)) continue;
    if (!portMatcher.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts[parts.length - 1]);
    if (Number.isFinite(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

/** Wait until no process is listening on the port (or timeout). */
async function waitPortFree(port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = findListenerPids(port);
    if (pids.length === 0) return true;
    await sleep(500);
  }
  return false;
}

/** Probe HEALTH_URL — any HTTP response means the server is bound and serving. */
async function isServerUp() {
  try {
    const r = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(2000) });
    return r.status > 0;
  } catch { return false; }
}

async function waitServerUp(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isServerUp()) return true;
    await sleep(500);
  }
  return false;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** logs\server.out, unless another process still holds it open (a leftover
 *  server instance): cmd's `>` redirect then fails and `start` exits 1,
 *  which is exactly how 59 watchdog restarts failed on 2026-09-16. */
function pickOutputFile() {
  const primary = 'logs\\server.out';
  try {
    fs.closeSync(fs.openSync(path.join(ROOT, primary), 'a'));
    return primary;
  } catch (e) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fallback = `logs\\server-${stamp}.out`;
    err(`${primary} unusable (${e.code}) — writing to ${fallback}`);
    return fallback;
  }
}

/** Launch node server.js fully detached via `cmd /c start "" /B`.
 *
 *  History: tried `spawn('powershell', ['-File', start.ps1], {detached, unref})`
 *  multiple times — Windows job objects on Git-Bash and Claude-CLI Bash
 *  tool sessions kept tearing down the new powershell despite detached.
 *  No new boot stamp ever appeared (verified 28 + 29 avril). The reliable
 *  detach on Windows is the cmd built-in `start "" /B` which does NOT
 *  inherit job-object membership and creates a real background process.
 *
 *  We bypass start.ps1 because it does interactive things (Start-Job,
 *  Start-Process for the browser) that don't suit a true daemon launch.
 *  Instead we replicate its essentials inline: Set-Location, scrub the
 *  API key, run node server.js redirected to logs/server.out. */
function launchHidden() {
  // Use cwd + relative paths to keep the cmd line free of quoting hell.
  // `start /B` with no title argument creates a true background process
  // that doesn't inherit our job object. Relative `node server.js` and
  // `logs\server.out` work because we set cwd via spawnSync below.
  const outFile = pickOutputFile();
  log(`launching via cmd start /B in ${ROOT} (stdout → ${outFile})`);
  // 0.195.0: absolute path of server.js (the watchdog and the next restart recognise this
  // root's server by its command line). Verbatim arguments: Node would otherwise escape the
  // quotes as \" for cmd, and node would look for « <root>\"<root>\server.js" ». `start ""`
  // gives an empty title so the quoted path is never taken for one.
  const r = spawnSync('cmd', ['/d', '/s', '/c', `"start "" /B node "${path.join(ROOT, 'server.js')}" >> ${outFile} 2>&1"`], {
    windowsVerbatimArguments: true,
    cwd: ROOT,
    stdio: 'ignore',
    // Marqueurs du tour qui relance (pipelines, 0.48.0) : jamais hérités par le serveur.
    env: { ...process.env, ANTHROPIC_API_KEY: '', ORCH_TURN_PROJECT: '', ORCH_TURN_STEP: '', ORCH_STEP_TOKEN: '' },
    windowsHide: true,
  });
  if (r.status !== 0) {
    err(`cmd start exited ${r.status}`);
    return false;
  }
  return true;
}

/** Every server.js of this root, or null when the processes cannot be listed. */
const instancesOfRoot = () => rootInstances(ROOT, PORT);

async function main() {
  const found = instancesOfRoot();
  if (found === null) {
    // Cannot see the processes: the port listener is the only certainty left.
    err('process list unreadable (PowerShell/CIM) — falling back to the port listener only');
  }
  const instances = found || findListenerPids(PORT).map(pid => ({ pid, why: ['port'] }));
  if (instances.length) log(`server.js of this root: ${instances.map(i => `pid ${i.pid} (${i.why.join(', ')})`).join(' ; ')}`);
  else log(`no server.js of this root is running`);
  if (NO_KILL && instances.length) {
    log(`--no-kill: a server of this root is already running — not launching a second one`);
    process.exit(0);
  }
  if (!NO_KILL) {
    if (instances.length) {
      const { survivors } = await stopServers(instances.map(i => i.pid), { log, timeoutMs: 30_000 });
      if (survivors.length) {
        err(`still alive after taskkill: ${survivors.join(', ')} — NOT launching another server (never two at once)`);
        process.exit(2);
      }
      log(`stopped and verified dead: ${instances.map(i => i.pid).join(', ')}`);
    }
    log(`waiting for port ${PORT} to free…`);
    const free = await waitPortFree(PORT, 30_000);
    if (!free) {
      err(`port ${PORT} still busy after 30s — aborting`);
      process.exit(2);
    }
    log(`port ${PORT} free`);
  }

  if (KILL_ONLY) {
    log(`--kill-only: stopping here`);
    process.exit(0);
  }

  if (await isServerUp()) {
    log(`server already responding — not launching a duplicate`);
    process.exit(0);
  }

  if (!launchHidden()) process.exit(3);

  // 60s, not 30: cold-start of start.ps1 can include Test-Path node_modules,
  // tailscale ip lookup, JIT warm-up, antivirus scan of node.exe — easily
  // pushes first bind past 30s on a loaded machine.
  const UP_WAIT_MS = Number(process.env.ORCH_RESTART_UP_WAIT_MS) || 60_000; // shorter in tests only
  log(`waiting for ${HEALTH_URL} to respond (up to ${UP_WAIT_MS / 1000}s)…`);
  const up = await waitServerUp(UP_WAIT_MS);
  if (!up) {
    // Its lock may not exist yet (imports still loading on a saturated disk): its command line identifies it too.
    const lock = readServerLock(ROOT);
    const starting = (instancesOfRoot() || []).filter(i => pidAlive(i.pid));
    if (starting.length || (lock && pidAlive(lock.pid))) {
      log(`server pid ${starting.map(i => i.pid).join(', ') || lock.pid} still starting after ${UP_WAIT_MS / 1000}s (phase ${lock?.phase || 'chargement'}) — left running, NOT launching another`);
      process.exit(5);
    }
    err(`server did not respond within ${UP_WAIT_MS / 1000}s and is not running — check logs/server.out and logs/server-crash.log`);
    process.exit(4);
  }
  log(`server is up`);
  process.exit(0);
}

main().catch(e => {
  err(`fatal: ${e && e.stack || e}`);
  process.exit(1);
});
