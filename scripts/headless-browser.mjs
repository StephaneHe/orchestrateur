// ============================================================================
// scripts/headless-browser.mjs — a headless browser that never outlives its owner (0.195.0)
// ============================================================================
//
// Incident of 2026-11-22: headless Chrome / Edge left alive by test runs whose
// launcher had died kept hammering the USB disk (one made more than 3 000
// reads per second). User request: « Tes propres tests navigateur ferment
// toujours leur navigateur et suppriment leur profil temporaire en fin de
// test, y compris en cas d'échec ou d'arrêt. Aucun navigateur orphelin ne doit
// survivre au processus de test. »
//
// launchHeadless(chromium, opts) starts the browser through Playwright's
// launchServer (so its pid and its temporary profile are known), then:
//   - registers it in a machine-wide directory (`guardDir()`): owner pid and
//     start, browser pid, profile;
//   - starts a detached guard (scripts/browser-guard.mjs) that kills the
//     browser tree and removes the profile as soon as the owner dies — killed,
//     crashed, Ctrl+C, timeout;
//   - closes everything on `close()` and on the owner's `exit`;
//   - at every launch, reaps what a previous owner left (its guard killed with
//     it by a tree kill): dead owner ⇒ browser killed, profile removed.
// Returns { browser, pid, profile, close }.
//
// 0.221.0: when ORCH_BROWSER_CDP is set (browser rule, browser-rule.mjs),
// nothing is launched: the caller gets its own session on that shared browser.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { holderAlive } from './process-identity.mjs';
import { killProvenTree } from './proc-tree.mjs';

const GUARD_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'browser-guard.mjs');

export const guardDir = () => process.env.ORCH_BROWSER_GUARD_DIR || path.join(os.tmpdir(), 'orchestrateur-browser-guard');

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// 0.217.1: the browser and what is proven to descend from it, never `/T` (stale
// parent ids reached the user's Chrome), never a later holder of a reused pid
// (`since`: the browser was ours at that time).
const killTree = (pid, since) => { try { killProvenTree(pid, { notAfter: Date.parse(since || '') }); } catch { /* gone */ } };

/** --user-data-dir of a running process (read once, from its command line). */
export function profileOf(pid) {
  if (process.platform !== 'win32') return null;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/.exec(String(r.stdout || ''));
  return m ? (m[1] || m[2]) : null;
}

/** Removes a profile directory, retrying while the browser releases its files. Only a temporary profile is ever removed. */
export function removeProfile(dir, { tries = 10, waitMs = 300 } = {}) {
  if (!dir || !isTempProfile(dir)) return false;
  for (let i = 0; i < tries; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* busy: retry */ }
    if (!fs.existsSync(dir)) return true;
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs); } catch { /* no wait */ }
  }
  return !fs.existsSync(dir);
}

/** A profile we may delete: a direct child of the temp directory, created by Playwright or by us. */
export function isTempProfile(dir) {
  const d = path.resolve(dir);
  return path.dirname(d).toLowerCase() === path.resolve(os.tmpdir()).toLowerCase() && /^(playwright_[a-z]+_profile-|orch-browser-)/i.test(path.basename(d));
}

/**
 * Cleans what dead owners left behind. Pure given its dependencies.
 * → [{ file, browserPid, profile, killed, removed }].
 */
export function reapOrphanBrowsers({ dir = guardDir(), ownerAlive = holderAlive, browserAlive = (e) => holderAlive({ pid: e.browserPid, since: e.since }), kill = killTree, remove = removeProfile } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const file = path.join(dir, n);
    let e; try { e = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (ownerAlive({ pid: e.ownerPid, since: e.since })) continue;
    const alive = browserAlive(e);
    if (alive) kill(e.browserPid, e.since);
    const removed = e.profile ? remove(e.profile) : false;
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    out.push({ file, browserPid: e.browserPid, profile: e.profile || null, killed: alive, removed });
  }
  return out;
}

/**
 * A session on the browser the orchestrator shares with the test command
 * (ORCH_BROWSER_CDP, browser-rule.mjs): close() closes what this session opened
 * and disconnects, never the browser itself. An explicit executable is a
 * request for that browser: launched, never replaced.
 * → same shape as launchHeadless, or null (none shared, or unreachable).
 */
async function connectShared(chromium, opts, log) {
  const cdp = process.env.ORCH_BROWSER_CDP;
  if (!cdp || opts.executablePath || typeof chromium.connectOverCDP !== 'function') return null;
  let browser;
  try { browser = await chromium.connectOverCDP(cdp); } catch (e) {
    // The launch that follows is counted by the browser rule: never unnoticed.
    log(`navigateur partagé injoignable (${String(e.message || e).split('\n')[0]}) : un navigateur est lancé`);
    return null;
  }
  // Over CDP, browser.contexts() also lists what OTHER suites opened on the same
  // browser: only what this session created is recorded, then closed. The
  // record is confined mutable state (this connection's own objects).
  const mine = [];
  const recorded = (owner, name, toClose) => {
    const original = owner[name].bind(owner);
    owner[name] = async (...a) => { const made = await original(...a); mine.push(toClose(made)); return made; };
  };
  recorded(browser, 'newContext', (c) => c);
  recorded(browser, 'newPage', (p) => p.context());
  const [base] = browser.contexts();
  if (base) recorded(base, 'newPage', (p) => p);
  async function close() {
    for (const x of [...mine].reverse()) await x.close().catch(() => {});
    await browser.close().catch(() => {}); // over CDP: disconnects only, the shared browser stays up
  }
  return { browser, pid: null, profile: null, close, guardPid: null, shared: true };
}

export async function launchHeadless(chromium, opts = {}, { guard = true, log = () => {} } = {}) {
  const shared = await connectShared(chromium, opts, log);
  if (shared) return shared;
  for (const r of reapOrphanBrowsers()) log(`navigateur orphelin d'un ancien test : pid ${r.browserPid}${r.killed ? ' arrêté' : ' déjà mort'}, profil ${r.removed ? 'supprimé' : 'absent'}`);
  const server = await chromium.launchServer({ headless: true, ...opts });
  const pid = server.process()?.pid;
  const profile = pid ? profileOf(pid) : null;
  const dir = guardDir();
  fs.mkdirSync(dir, { recursive: true });
  const entryFile = path.join(dir, `${pid || 'x'}-${process.pid}.json`);
  const entry = { ownerPid: process.pid, browserPid: pid, profile, since: new Date().toISOString() };
  try { fs.writeFileSync(entryFile, JSON.stringify(entry)); } catch { /* reaping falls back to the guard */ }
  let guardChild = null;
  if (guard && pid) {
    try {
      guardChild = spawn(process.execPath, [GUARD_SCRIPT, entryFile], { detached: true, stdio: 'ignore', windowsHide: true });
      guardChild.unref();
    } catch { guardChild = null; }
  }
  let closed = false;
  const finish = () => {
    if (pid && pidAlive(pid)) killTree(pid, entry.since);
    if (profile) removeProfile(profile);
    try { fs.unlinkSync(entryFile); } catch { /* gone */ }
  };
  const onExit = () => { if (!closed) { closed = true; finish(); } };
  process.once('exit', onExit);
  const browser = await chromium.connect(server.wsEndpoint());
  async function close() {
    if (closed) return;
    closed = true;
    process.removeListener('exit', onExit);
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    finish();
  }
  return { browser, pid, profile, close, guardPid: guardChild?.pid || null };
}
