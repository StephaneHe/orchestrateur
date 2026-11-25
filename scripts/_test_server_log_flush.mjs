#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_flush.mjs — buffered server log lines survive exit and crash
// ============================================================================
//
// User request (2026-11-24): « aucune écriture de journal du serveur ne doit plus bloquer la
// boucle d'événements […] Garder la garantie actuelle : la dernière ligne utile doit survivre
// à un plantage. Vider le tampon de façon synchrone sur uncaughtException, unhandledRejection,
// exit et les signaux d'arrêt. »
//
// Real child processes use scripts/server-log.mjs (createServerLog + installProcessHooks) with a
// deliberately slow write thread, so one batch is still being written when the process ends.
// For each way of ending (exit(), natural end, stop signal, uncaught exception, unhandled
// rejection):
//   1. every line accepted before the end is in server-debug.log, in call order — including the
//      batch that was in flight and the lines still buffered;
//   2. the end-of-life line comes after all of them.
//
// Contract exercised (same createServerLog as the other _test_server_log_* suites):
//   createServerLog({ dir, flushMs }) -> { debug(line), … };  installProcessHooks(log)
//   ORCH_SERVER_LOG_WORKER_DELAY_MS slows the write thread (tests only).
//
//   node scripts/_test_server_log_flush.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };

const modUrl = pathToFileURL(path.join(here, 'server-log.mjs')).href;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'srvlog-'));

// How each run ends, and the marker the end-of-life line must carry.
const ENDINGS = [
  { id: 'exit', end: `process.exit(0)`, marker: /exit code=0/ },
  { id: 'natural', end: ``, marker: /exit code=0/ },
  { id: 'signal', end: `process.emit('SIGTERM', 'SIGTERM'); setTimeout(() => process.exit(0), 600);`, marker: /signal received/i },
  { id: 'exception', end: `setTimeout(() => { throw new Error('boom'); }, 0); setTimeout(() => process.exit(0), 600);`, marker: /UNCAUGHT EXCEPTION/ },
  { id: 'rejection', end: `Promise.reject(new Error('nope')); setTimeout(() => process.exit(0), 600);`, marker: /UNHANDLED/i },
];

const childFor = (dir, end) => `
import { createServerLog, installProcessHooks } from ${JSON.stringify(modUrl)};
const sl = createServerLog({ dir: ${JSON.stringify(dir)}, flushMs: 20 });
installProcessHooks(sl);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 5; i++) sl.debug('batch-line-' + i);
await sleep(150);               // the batch has been handed to the (slow) write thread
sl.debug('tail-line-1');        // still buffered (or in a second batch) when the end comes
sl.debug('tail-line-2');
${end}
`;

for (const e of ENDINGS) {
  const dir = path.join(root, e.id);
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childFor(dir, e.end)], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, ORCH_SERVER_LOG_WORKER_DELAY_MS: '400' }, // slow write thread: a batch is "en cours"
  });
  let lines = [];
  try { lines = fs.readFileSync(path.join(dir, 'server-debug.log'), 'utf8').split('\n').filter(Boolean); } catch { /* missing file = all checks fail */ }
  const at = (needle) => lines.findIndex((l) => l.includes(needle));
  const names = ['batch-line-0', 'batch-line-1', 'batch-line-2', 'batch-line-3', 'batch-line-4', 'tail-line-1', 'tail-line-2'];
  const idx = names.map(at);
  const detail = `${e.id}: ${JSON.stringify(lines)} ${r.stderr || ''}`.slice(0, 600);
  check(`${e.id}: buffered and in-flight lines are all in the file`, idx.every((i) => i >= 0), detail);
  check(`${e.id}: they are in call order`, idx.every((i) => i >= 0) && idx.every((i, k) => k === 0 || i > idx[k - 1]), detail);
  check(`${e.id}: each line is written once (the in-flight batch is never written twice)`,
    names.every((n) => lines.filter((l) => l.includes(n)).length === 1), detail);
  const endIdx = lines.findIndex((l) => e.marker.test(l));
  check(`${e.id}: the end-of-life line follows the last buffered line`, endIdx >= 0 && endIdx > idx[idx.length - 1], detail);
  let crash = '';
  try { crash = fs.readFileSync(path.join(dir, 'server-crash.log'), 'utf8'); } catch { /* checked below */ }
  check(`${e.id}: the end-of-life line is also in server-crash.log (read by the watchdog)`, e.marker.test(crash), crash.slice(0, 300));
}

fs.rmSync(root, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
