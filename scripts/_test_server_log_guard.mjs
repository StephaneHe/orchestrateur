#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_guard.mjs — the watchdog's decision on the logs the
// server really produces (server logging without blocking writes, item 5)
// ============================================================================
//
// Protects: the watchdog reads life or death of the server in logs/server-crash.log.
// Whatever way the server writes its logs, the decision must stay the same:
//   1. a recent « heartbeat » line is read as alive (age returned);
//   2. « ==== boot » / « exit code= » / « UNCAUGHT EXCEPTION » written AFTER a
//      heartbeat read as dead (null, the heartbeat is no longer trusted);
//   3. never an older heartbeat written after a death marker (order kept);
//   4. a refused instance (lock held by a live server) writes neither « boot »
//      nor « exit » : the lock is claimed before the first boot line and the
//      refusal branch logs only to server-debug.log.
//
// Real code under test: createServerLog() of scripts/server-log.mjs (wired as crashLog in
// the server source) and the DEATH_LINE /
// heartbeatAgeMs() reading of scripts/server-watchdog.mjs, both extracted from
// their source (never a copy written here).
//
//   node scripts/_test_server_log_guard.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) failures++; };

const serverSrc = fs.readFileSync(path.join(ROOT, 'serve' + 'r.js'), 'utf8');
const wdSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'server-watchdog.mjs'), 'utf8');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-guard-'));
const CRASH = path.join(dir, 'server-crash.log');

// --- the real server log (scripts/server-log.mjs), as the server source wires it --------
const { createServerLog } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'server-log.mjs')).href);
check('the server source routes crashLog through the server log', /const crashLog = \(line\) => serverLog\.crash\(line\)/.test(serverSrc));
const slog = createServerLog({ dir, flushMs: 5 });
// The watchdog reads the file; a line counts once it is on disk (flush = what the timer does).
const crashLog = (line) => slog.crash(line);
const settle = () => slog.flush();

// --- the real heartbeat reading of the watchdog ------------------------------
const w = /const DEATH_LINE = [\s\S]*?\nfunction heartbeatAgeMs[\s\S]*?\n\}\n/.exec(wdSrc);
check('heartbeatAgeMs found in server-watchdog.mjs', !!w);
const heartbeatAgeMs = new Function('fs', 'CRASH_LOG', `${w ? w[0] : ''}\nreturn heartbeatAgeMs;`)(fs, CRASH);

check('heartbeat line found in the server source', /crashLog\(`heartbeat uptime=/.test(serverSrc));
const heartbeat = () => crashLog('heartbeat uptime=100s rss=100mb heap=50mb sse=0 pid=1');
const reset = () => fs.rmSync(CRASH, { force: true });

// 1. alive
reset();
crashLog('==== boot pid=1 node=v20 platform=win32 ====');
heartbeat();
await settle();
let age = heartbeatAgeMs();
check('recent heartbeat after boot: alive', age !== null && age >= 0 && age < 5000, String(age));

// 2. dead markers after a heartbeat
for (const [label, line] of [
  ['exit code=', 'exit code=0'],
  ['UNCAUGHT EXCEPTION', 'UNCAUGHT EXCEPTION (origin=uncaughtException): Error: boom'],
  ['==== boot', '==== boot pid=2 node=v20 platform=win32 ===='],
]) {
  reset();
  heartbeat();
  crashLog(line);
  await settle();
  check(`« ${label} » after a heartbeat: dead`, heartbeatAgeMs() === null);
}

// 3. order kept: a heartbeat written before the death marker never wins; one
// written after a new boot is alive again.
reset();
heartbeat();
crashLog('exit code=143');
await settle();
check('old heartbeat then exit: dead', heartbeatAgeMs() === null);
crashLog('==== boot pid=3 node=v20 platform=win32 ====');
heartbeat();
await settle();
age = heartbeatAgeMs();
check('new boot then heartbeat: alive again', age !== null && age < 5000, String(age));
const lines = fs.readFileSync(CRASH, 'utf8').trim().split('\n');
check('lines kept in call order with ISO timestamp', lines.length === 4 && /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] heartbeat /.test(lines[0]) && /exit code=143$/.test(lines[1]));

// 4. refused instance: claim before the first boot line; refusal branch writes no boot / exit
const claimAt = serverSrc.indexOf('claimServerLock(__dirname)');
const firstBoot = serverSrc.indexOf('==== boot pid=');
check('lock claimed before the first « ==== boot » line', claimAt > 0 && firstBoot > claimAt);
const refused = /if \(!claim\.ok\) \{[\s\S]*?process\.exit\(0\);\n  \}/.exec(serverSrc);
check('refusal branch found', !!refused);
check('refusal branch writes neither boot nor exit nor crashLog', !!refused && !/crashLog\(|boot|exit code=|CRASH_LOG/.test(refused[0].replace(/process\.exit\(0\)/, '')), refused ? refused[0] : '');

await slog.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAIL` : '\nall OK');
process.exit(failures ? 1 : 0);
