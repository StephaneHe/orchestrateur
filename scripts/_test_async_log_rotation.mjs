#!/usr/bin/env node
// ============================================================================
// scripts/_test_async_log_rotation.mjs — rotation of the server logs without
// writing on the main loop (server logging without blocking writes, item 7)
// ============================================================================
//
// Protects: logs/server-debug.log rotates (20 MiB, 3 generations) and
// logs/server-crash.log keeps its rotation (5 MiB, 3 generations), both done by
// the asynchronous writer scripts/async-log.mjs, never by a synchronous stat /
// rename on the event loop. A rename refused by Windows (file held open by the
// watchdog or a tail) postpones the rotation: no line lost, no exception, and
// the rotation happens by itself once the file is free.
//
// Real code under test: createLogWriter() of scripts/async-log.mjs and the
// wiring in server.js (read from its source).
//
//   node scripts/_test_async_log_rotation.mjs
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) failures++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'async-log-rot-'));
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const allLines = (f, keep) => {
  const out = [];
  for (let i = keep; i >= 1; i--) out.push(...readLines(`${f}.${i}`));
  out.push(...readLines(f));
  return out;
};

let mod = null;
try { mod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'async-log.mjs')).href); } catch (e) { check('scripts/async-log.mjs loads', false, e.message); }
check('createLogWriter exported', !!mod && typeof mod.createLogWriter === 'function');

if (mod && typeof mod.createLogWriter === 'function') {
  // --- 1. size rotation, three generations at most ---------------------------
  const f1 = path.join(dir, 'a.log');
  const w1 = mod.createLogWriter(f1, { maxBytes: 400, keep: 3, flushMs: 5, rotateCheckMs: 0 });
  const total = 200;
  for (let i = 0; i < total; i++) {
    w1.write(`line-${String(i).padStart(4, '0')} ${'x'.repeat(20)}\n`);
    if (i % 20 === 19) await w1.drain();
  }
  await w1.drain();
  const files = fs.readdirSync(dir).filter((n) => n.startsWith('a.log'));
  check('rotation keeps the current file plus at most 3 generations', files.length <= 4 && files.includes('a.log.1'), files.join(','));
  check('no 4th generation', !fs.existsSync(`${f1}.4`));
  const kept = allLines(f1, 3);
  check('newest lines survive, in order', kept.length > 0 && kept.at(-1).startsWith('line-0199')
    && kept.every((l, i) => i === 0 || l.slice(0, 9) > kept[i - 1].slice(0, 9)));

  // --- 2. rename refused (locked file): postponed, nothing lost --------------
  const f2 = path.join(dir, 'b.log');
  let locked = true;
  const lockedFsp = { ...fsp, rename: async (...a) => { if (locked) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; } return fsp.rename(...a); } };
  const errors = [];
  const w2 = mod.createLogWriter(f2, { maxBytes: 300, keep: 3, flushMs: 5, rotateCheckMs: 0, fsp: lockedFsp, onError: (e) => errors.push(e) });
  const onReject = (e) => errors.push(e);
  process.on('unhandledRejection', onReject);
  let threw = false;
  try {
    for (let i = 0; i < 40; i++) w2.write(`locked-${String(i).padStart(3, '0')} ${'y'.repeat(20)}\n`);
    await w2.drain();
  } catch { threw = true; }
  check('refused rename does not throw', !threw);
  check('refused rename: rotation postponed, every line still there', readLines(f2).length === 40 && !fs.existsSync(`${f2}.1`),
    `${readLines(f2).length} lines, .1=${fs.existsSync(`${f2}.1`)}`);
  locked = false;
  for (let i = 40; i < 60; i++) w2.write(`locked-${String(i).padStart(3, '0')} ${'y'.repeat(20)}\n`);
  await w2.drain();
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onReject);
  const after = allLines(f2, 3);
  check('rotation resumes by itself once the file is free', fs.existsSync(`${f2}.1`));
  check('no line lost across the postponed rotation, order kept', after.length === 60
    && after.every((l, i) => l.startsWith(`locked-${String(i).padStart(3, '0')}`)), `${after.length} lines`);
  check('no rejection escaped', !errors.some((e) => e && e.code !== 'EBUSY'));

  // --- 3. no synchronous file call while writing or rotating -----------------
  const f3 = path.join(dir, 'c.log');
  const syncCalls = [];
  const spy = {};
  for (const k of Object.keys(fs)) if (/Sync$/.test(k)) spy[k] = (...a) => { syncCalls.push(k); return fs[k](...a); };
  const w3 = mod.createLogWriter(f3, { maxBytes: 300, keep: 3, flushMs: 5, rotateCheckMs: 0, fsSync: spy });
  for (let i = 0; i < 60; i++) w3.write(`spy-${i} ${'z'.repeat(20)}\n`);
  await w3.drain();
  check('writing and rotating call no *Sync function', syncCalls.length === 0, syncCalls.join(','));
}

// --- 4. wiring in server.js ---------------------------------------------------
const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
check('server.js uses scripts/async-log.mjs', /async-log\.mjs/.test(src));
check('server-debug.log: 20 MiB, 3 generations', /20\s*\*\s*1024\s*\*\s*1024/.test(src) && /createLogWriter\([^)]*DEBUG_LOG[\s\S]{0,200}?keep:\s*3/.test(src));
check('server-crash.log: 5 MiB, 3 generations', /createLogWriter\([^)]*CRASH_LOG[\s\S]{0,200}?5\s*\*\s*1024\s*\*\s*1024[\s\S]{0,80}?keep:\s*3|createLogWriter\([^)]*CRASH_LOG[\s\S]{0,200}?keep:\s*3[\s\S]{0,80}?5\s*\*\s*1024\s*\*\s*1024/.test(src));
check('server.js no longer rotates synchronously (rotateIfBig call)', !/rotateIfBig\(/.test(src.replace(/import[^\n]*rotateIfBig[^\n]*\n/g, '')));

fs.rmSync(dir, { recursive: true, force: true });
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nall OK');
