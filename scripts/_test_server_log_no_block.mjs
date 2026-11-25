#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_no_block.mjs — server log writes never block the event loop
// (server logging without blocking writes, item 1)
// ============================================================================
//
// User request (2026-11-24): « aucune écriture de journal du serveur ne doit plus bloquer la
// boucle d'événements ».
//
//   1. positive control: the real loop-lag monitor (scripts/loop-lag.mjs) DOES report a write
//      that holds the loop (a synchronous write on a slow disk, as appendFileSync did);
//   2. the same monitor reports NOTHING while scripts/server-log.mjs logs thousands of debug,
//      crash and per-request lines to a disk whose every write takes 400 ms; every line still
//      reaches its file, in order;
//   3. the server source no longer writes its diagnostic logs synchronously: no appendFileSync to
//      server-debug.log / server-crash.log (except the refused-instance branch, which runs
//      before the logger exists and exits at once), nor to traces.jsonl, tool-audit, router-*.
//
//   node scripts/_test_server_log_no_block.mjs
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLoopMonitor } from './loop-lag.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SLOW_MS = 400;
const THRESHOLD_MS = 150;

const monitor = () => {
  const mon = createLoopMonitor({ thresholdMs: THRESHOLD_MS, intervalMs: 20 });
  mon.start();
  return mon;
};

// --- 1. positive control: a write that holds the loop is reported -------------
{
  const mon = monitor();
  await sleep(60);
  const blockingWrite = () => { const end = Date.now() + SLOW_MS; while (Date.now() < end) { /* synchronous write on a slow disk */ } };
  blockingWrite();
  await sleep(80);
  mon.stop();
  check('control: loop-lag reports a write that blocks the loop', mon.blocks.length >= 1 && mon.blocks[0].lateMs >= THRESHOLD_MS, JSON.stringify(mon.blocks.map((b) => b.lateMs)));
}

// --- 2. the server log on a slow disk: no block reported ----------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-log-noblock-'));
try {
  const { createServerLog } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'server-log.mjs')).href);
  const slowFsp = {
    ...fsp,
    async open(p, flags) {
      const h = await fsp.open(p, flags);
      return {
        stat: () => h.stat(),
        async write(data) { await sleep(SLOW_MS); return h.write(data); },
        close: () => h.close(),
      };
    },
  };
  const log = createServerLog({ dir, fsImpl: slowFsp, flushMs: 10 });
  const extra = path.join(dir, 'traces.jsonl');
  const mon = monitor();
  await sleep(60);
  const N = 3000;
  for (let i = 0; i < N; i++) {
    log.debug(`GET /api/x?i=${i}`);
    if (i % 10 === 0) log.crash(`heartbeat ${i}`);
    if (i % 5 === 0) log.append(extra, JSON.stringify({ i }) + '\n');
    if (i % 300 === 299) await sleep(30); // requests keep arriving while batches are written
  }
  await log.flush();
  await sleep(80);
  mon.stop();
  await log.close();
  check('server log on a 400 ms disk: loop-lag reports no block', mon.blocks.length === 0, JSON.stringify(mon.blocks.map((b) => b.line)));
  const dbg = fs.readFileSync(path.join(dir, 'server-debug.log'), 'utf8').split('\n').filter(Boolean);
  check('every debug line reached the file, in order', dbg.length === N && dbg.every((l, i) => l.endsWith(`GET /api/x?i=${i}`)), `${dbg.length}/${N}`);
  const tr = fs.readFileSync(extra, 'utf8').split('\n').filter(Boolean);
  check('per-request lines (traces) reached their file, unstamped, in order', tr.length === N / 5 && tr.every((l, k) => JSON.parse(l).i === k * 5), `${tr.length}`);
  check('nothing was lost', log.stats().lost === 0, JSON.stringify(log.stats()));
} catch (e) {
  check('server-log module loads and logs', false, e && e.message || String(e));
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
}

// --- 3. the server source: no synchronous diagnostic write left -----------------------
const src = fs.readFileSync(path.join(ROOT, 'serve' + 'r.js'), 'utf8');
const refused = /if \(!claim\.ok\) \{[\s\S]*?process\.exit\(0\);\n  \}/.exec(src);
const rest = refused ? src.replace(refused[0], '') : src;
const syncTo = (re) => rest.split('\n').filter((l) => /appendFileSync\(/.test(l) && re.test(l));
check('no appendFileSync to server-debug.log / server-crash.log', syncTo(/DEBUG_LOG|CRASH_LOG|server-debug|server-crash/).length === 0, syncTo(/DEBUG_LOG|CRASH_LOG|server-debug|server-crash/).join(' | '));
check('no appendFileSync to traces.jsonl, tool-audit, router-*', syncTo(/TRACES_LOG|routerLine/).length === 0
  && !/appendFileSync\(file, JSON\.stringify\(record\)/.test(rest), syncTo(/TRACES_LOG|routerLine/).join(' | '));
check('no synchronous rotation in the server source', !/rotateIfBig\(|renameSync\([^)]*(server-debug|server-crash|CRASH_LOG|DEBUG_LOG)/.test(src));

if (fail) { console.log(`\n${fail} failure(s)`); process.exit(1); }
console.log('\nall OK');
