#!/usr/bin/env node
// ============================================================================
// scripts/_test_async_log_rotation.mjs — rotation of the server logs without
// writing on the main loop (server logging without blocking writes, item 7)
// ============================================================================
//
// User decision (2026-11-24): « j'autorise une rotation des journaux du serveur seulement »
// — logs/server-debug.log rotates (20 MiB, 3 generations) and logs/server-crash.log keeps its
// rotation (5 MiB, 3 generations), both done asynchronously by scripts/server-log.mjs, never by
// a synchronous stat / rename on the event loop. A rename refused by Windows (file held open by
// the watchdog or a tail) postpones the rotation: no line lost, no exception, and the rotation
// happens by itself once the file is free.
//
// Real code under test: createServerLog() / SERVER_LOG_FILES of scripts/server-log.mjs and the
// wiring in the server source (read from its source).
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'async-log-rot-'));
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const allLines = (f, keep) => {
  const out = [];
  for (let i = keep; i >= 1; i--) out.push(...readLines(`${f}.${i}`));
  out.push(...readLines(f));
  return out;
};
const body = (l) => l.replace(/^\[[^\]]+\] /, '');

let mod = null;
try { mod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'server-log.mjs')).href); } catch (e) { check('scripts/server-log.mjs loads', false, e.message); }
check('createServerLog exported', !!mod && typeof mod.createServerLog === 'function');

if (mod && typeof mod.createServerLog === 'function') {
  const F = mod.SERVER_LOG_FILES || {};
  check('server-debug.log: 20 MiB, 3 generations', F.debug?.name === 'server-debug.log' && F.debug.maxBytes === 20 * 1024 * 1024 && F.debug.keep === 3, JSON.stringify(F.debug));
  check('server-crash.log: 5 MiB, 3 generations', F.crash?.name === 'server-crash.log' && F.crash.maxBytes === 5 * 1024 * 1024 && F.crash.keep === 3, JSON.stringify(F.crash));

  // --- 1. size rotation, three generations at most ---------------------------
  const d1 = path.join(root, 'one'); fs.mkdirSync(d1);
  const f1 = path.join(d1, 'server-debug.log');
  const w1 = mod.createServerLog({ dir: d1, flushMs: 5, rotateCheckMs: 0, limits: { debug: { maxBytes: 400, keep: 3 } } });
  const total = 200;
  for (let i = 0; i < total; i++) {
    w1.debug(`line-${String(i).padStart(4, '0')} ${'x'.repeat(20)}`);
    if (i % 20 === 19) await w1.flush();
  }
  await w1.close();
  const files = fs.readdirSync(d1).filter((n) => n.startsWith('server-debug.log'));
  check('rotation keeps the current file plus at most 3 generations', files.length <= 4 && files.includes('server-debug.log.1'), files.join(','));
  check('no 4th generation', !fs.existsSync(`${f1}.4`));
  const kept = allLines(f1, 3).map(body);
  check('newest lines survive, in order', kept.length > 0 && kept.at(-1).startsWith('line-0199')
    && kept.every((l, i) => i === 0 || l.slice(0, 9) > kept[i - 1].slice(0, 9)));

  // --- 2. rename refused (locked file): postponed, nothing lost --------------
  const d2 = path.join(root, 'two'); fs.mkdirSync(d2);
  const f2 = path.join(d2, 'server-crash.log');
  let locked = true;
  const lockedFsp = { ...fsp, rename: async (...a) => { if (locked) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; } return fsp.rename(...a); } };
  const errors = [];
  const onReject = (e) => errors.push(e);
  process.on('unhandledRejection', onReject);
  const w2 = mod.createServerLog({ dir: d2, fsImpl: lockedFsp, flushMs: 5, rotateCheckMs: 0, limits: { crash: { maxBytes: 300, keep: 3 } } });
  let threw = false;
  try {
    for (let i = 0; i < 40; i++) { w2.crash(`locked-${String(i).padStart(3, '0')} ${'y'.repeat(20)}`); if (i % 10 === 9) await w2.flush(); }
    await w2.flush();
  } catch { threw = true; }
  check('refused rename does not throw', !threw);
  check('refused rename: rotation postponed, every line still there', readLines(f2).length === 40 && !fs.existsSync(`${f2}.1`),
    `${readLines(f2).length} lines, .1=${fs.existsSync(`${f2}.1`)}`);
  locked = false;
  for (let i = 40; i < 60; i++) { w2.crash(`locked-${String(i).padStart(3, '0')} ${'y'.repeat(20)}`); if (i % 10 === 9) await w2.flush(); }
  await w2.close();
  process.off('unhandledRejection', onReject);
  const after = allLines(f2, 3).map(body);
  check('rotation resumes by itself once the file is free', fs.existsSync(`${f2}.1`));
  check('no line lost across the postponed rotation, order kept', after.length === 60
    && after.every((l, i) => l.startsWith(`locked-${String(i).padStart(3, '0')}`)), `${after.length} lines`);
  check('no rejection escaped', errors.length === 0, String(errors[0]));
  check('no line lost counted', w2.stats().lost === 0, JSON.stringify(w2.stats()));

  // --- 3. no synchronous file call while writing or rotating -----------------
  const d3 = path.join(root, 'three'); fs.mkdirSync(d3);
  const syncCalls = [];
  const spy = {};
  for (const k of Object.keys(fs)) if (/Sync$/.test(k)) spy[k] = (...a) => { syncCalls.push(k); return fs[k](...a); };
  const w3 = mod.createServerLog({ dir: d3, fsImpl: { ...spy, promises: fsp }, fsSync: spy, flushMs: 5, rotateCheckMs: 0, limits: { debug: { maxBytes: 300, keep: 3 } } });
  for (let i = 0; i < 60; i++) { w3.debug(`spy-${i} ${'z'.repeat(20)}`); if (i % 15 === 14) await w3.flush(); }
  await w3.close();
  check('rotation happened in this run', fs.existsSync(path.join(d3, 'server-debug.log.1')));
  check('writing and rotating call no *Sync function', syncCalls.length === 0, syncCalls.join(','));
}

// --- 4. wiring in the server source ---------------------------------------------------
const src = fs.readFileSync(path.join(ROOT, 'serve' + 'r.js'), 'utf8');
check('the server source uses scripts/server-log.mjs', /from '\.\/scripts\/server-log\.mjs'/.test(src) && /createServerLog\(\{ dir: LOGS_DIR/.test(src));
check('the server source no longer rotates synchronously (rotateIfBig call)', !/rotateIfBig\(/.test(src));
check('debugLog / crashLog go through the server log', /const crashLog = \(line\) => serverLog\.crash\(line\)/.test(src) && /const debugLog = \(line\) => serverLog\.debug\(line\)/.test(src));

fs.rmSync(root, { recursive: true, force: true });
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nall OK');
