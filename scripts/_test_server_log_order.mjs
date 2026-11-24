#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_order.mjs — server diagnostic log: order, format,
// one open per file
// ============================================================================
//
// User request (2026-11-24): « debugLog : écriture en tâche de fond (un flux ouvert
// une seule fois, ou un tampon vidé régulièrement), jamais d'ouverture du fichier à
// chaque ligne » and « Garder la garantie actuelle » (same lines, same format).
//
//   1. debug lines reach server-debug.log in call order, as `[ISO] text`, with the
//      timestamp taken at call time (injected clock);
//   2. crash lines reach server-crash.log the same way, interleaved calls do not mix;
//   3. each file is opened at most once for hundreds of lines (every fs entry point that
//      can open a path is counted: openSync, appendFileSync, writeFileSync,
//      promises.open, promises.appendFile, createWriteStream).
//
//   node scripts/_test_server_log_order.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-server-log-order-'));

// Real fs, but every call that can open a path is counted per file name.
const opens = new Map();
const note = (p) => { const k = path.basename(String(p)); opens.set(k, (opens.get(k) || 0) + 1); };
const countedFs = {
  ...fs,
  openSync: (p, ...a) => { note(p); return fs.openSync(p, ...a); },
  appendFileSync: (p, ...a) => { if (typeof p !== 'number') note(p); return fs.appendFileSync(p, ...a); },
  writeFileSync: (p, ...a) => { if (typeof p !== 'number') note(p); return fs.writeFileSync(p, ...a); },
  createWriteStream: (p, ...a) => { note(p); return fs.createWriteStream(p, ...a); },
  promises: {
    ...fs.promises,
    open: (p, ...a) => { note(p); return fs.promises.open(p, ...a); },
    appendFile: (p, ...a) => { if (typeof p !== 'number') note(p); return fs.promises.appendFile(p, ...a); },
    writeFile: (p, ...a) => { note(p); return fs.promises.writeFile(p, ...a); },
  },
};

try {
  const mod = await import(pathToFileURL(path.join(here, 'server-log.mjs')).href);
  check('server-log module exports createServerLog', typeof mod.createServerLog === 'function', Object.keys(mod).join(','));

  const T0 = Date.parse('2026-11-24T10:00:00.000Z');
  let tick = 0;
  const clock = () => new Date(T0 + (tick++) * 1000);
  const log = mod.createServerLog({ dir, fsImpl: countedFs, clock });

  const N_DEBUG = 400, N_CRASH = 100;
  const expectedDebug = [], expectedCrash = [];
  for (let i = 0; i < N_DEBUG; i++) {
    // Interleave: every 4th iteration also logs to the crash log. Each call consumes one clock tick.
    if (i % 4 === 0) {
      const text = `crash line ${i / 4} — accentué é`;
      expectedCrash.push(`[${new Date(T0 + tick * 1000).toISOString()}] ${text}`);
      log.crash(text);
    }
    const text = `debug line ${i} GET /api/x?i=${i}`;
    expectedDebug.push(`[${new Date(T0 + tick * 1000).toISOString()}] ${text}`);
    log.debug(text);
  }
  await log.flush();
  await log.close();

  const read = (f) => {
    const p = path.join(dir, f);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean) : [];
  };
  const dbg = read('server-debug.log');
  const crash = read('server-crash.log');

  check('every debug line is in server-debug.log', dbg.length === N_DEBUG, `${dbg.length}/${N_DEBUG}`);
  check('debug lines are in call order with their `[ISO] text` format and call-time stamp',
    JSON.stringify(dbg) === JSON.stringify(expectedDebug),
    `first diff: ${dbg.findIndex((l, i) => l !== expectedDebug[i])} — ${dbg[0]}`);
  check('every crash line is in server-crash.log', crash.length === N_CRASH, `${crash.length}/${N_CRASH}`);
  check('crash lines are in call order with their format and stamp',
    JSON.stringify(crash) === JSON.stringify(expectedCrash),
    `first diff: ${crash.findIndex((l, i) => l !== expectedCrash[i])} — ${crash[0]}`);
  check('server-debug.log was opened once for 400 lines', (opens.get('server-debug.log') || 0) === 1, `opens=${opens.get('server-debug.log') || 0}`);
  check('server-crash.log was opened once for 100 lines', (opens.get('server-crash.log') || 0) === 1, `opens=${opens.get('server-crash.log') || 0}`);
} catch (e) {
  check('server-log module loads and logs', false, e && e.message || String(e));
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

console.log(fail ? `\n${fail} FAIL` : '\nall OK');
process.exit(fail ? 1 : 0);
