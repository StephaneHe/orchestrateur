#!/usr/bin/env node
// ============================================================================
// scripts/bg-run.mjs — supervisor of a recorded background script (0.217.0)
// ============================================================================
//
//   node scripts/bg-run.mjs <root> <bg-id> -- <script> <args…>
//
// Started ONLY by launchDetached (scripts/bg-processes.mjs). It attaches its pid
// to the record, runs the script as its child (the child dies with it), then
// closes the record — from the report the script wrote (reportEnd, file named
// by ORCH_BG_REPORT) or, without one, from its exit code. A script therefore
// cannot end in silence: forgetting the report still closes the record, and a
// killed supervisor is closed by the server's safety net (sweepProcesses).
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { attachPid, closeProcess, closureFromExit, readEntry, KINDS, loadRecover } from './bg-processes.mjs';

const argv = process.argv.slice(2);
const dash = argv.indexOf('--');
const [root, id] = argv;
if (!root || !id || dash < 2 || !argv[dash + 1]) { console.error('usage: bg-run.mjs <root> <bg-id> -- <script> <args…>'); process.exit(64); }
if (!readEntry(root, id)) { console.error(`[bg-run] processus inconnu : ${id}`); process.exit(65); }
attachPid(root, id, process.pid);

const reportFile = path.join(os.tmpdir(), `orch-bg-${id}.json`);
try { fs.rmSync(reportFile, { force: true }); } catch { /* none */ }
const [script, ...args] = argv.slice(dash + 1);
const env = { ...process.env, ORCH_BG_REPORT: reportFile, ORCH_BG_PARENT: String(process.pid), ORCH_BG_ID: id, ORCH_BG_ROOT: root };

const code = await new Promise((resolve) => {
  let c;
  try { c = spawn(process.execPath, [script, ...args], { env, stdio: 'inherit', windowsHide: true }); }
  catch (e) { resolve({ error: e.message }); return; }
  c.on('error', (e) => resolve({ error: e.message }));
  c.on('exit', (code, signal) => resolve({ code, signal }));
});
let report = null;
try { report = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch { /* no report */ }
try { fs.rmSync(reportFile, { force: true }); } catch { /* gone */ }
const closure = closureFromExit({ report, ...code });
// No report (killed by a restart, crash): a recoverable kind may relaunch itself (2026-11-27).
let recovered = null;
if (!report && KINDS[readEntry(root, id)?.kind]?.recover) {
  try { recovered = (await loadRecover(root))(readEntry(root, id), closure); } catch { recovered = null; }
}
closeProcess(root, id, recovered || closure, { by: 'superviseur' });
process.exitCode = Number.isInteger(code.code) ? code.code : 1;
