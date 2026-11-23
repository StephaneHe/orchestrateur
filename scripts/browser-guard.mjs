#!/usr/bin/env node
// ============================================================================
// scripts/browser-guard.mjs — kills a headless browser when its owner dies (0.195.0)
// ============================================================================
//
// Started detached by headless-browser.mjs with the path of its registry entry
// ({ ownerPid, browserPid, profile, since }). Every second:
//   - entry removed (owner closed the browser normally) or browser gone ⇒ exit;
//   - owner dead (or its pid reused by a later process) ⇒ taskkill /T /F of the
//     browser, temporary profile removed, entry removed, exit.
// Never imported. Polling interval for tests: ORCH_BROWSER_GUARD_POLL_MS.
// ============================================================================

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { holderAlive } from './process-identity.mjs';
import { removeProfile } from './headless-browser.mjs';

const file = process.argv[2];
const POLL_MS = Number(process.env.ORCH_BROWSER_GUARD_POLL_MS) || 1000;
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const first = read();
if (!first) process.exit(0);

const timer = setInterval(() => {
  const e = read();
  if (!e) { clearInterval(timer); return; }
  if (!alive(e.browserPid)) {
    if (e.profile) removeProfile(e.profile);
    try { fs.unlinkSync(file); } catch { /* gone */ }
    clearInterval(timer);
    return;
  }
  if (holderAlive({ pid: e.ownerPid, since: e.since })) return;
  spawnSync('taskkill', ['/PID', String(e.browserPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  if (e.profile) removeProfile(e.profile);
  try { fs.unlinkSync(file); } catch { /* gone */ }
  clearInterval(timer);
}, POLL_MS);
