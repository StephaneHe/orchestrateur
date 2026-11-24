#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_failures.mjs — server diagnostic log: storage faults
// ============================================================================
//
// User request (2026-11-24): « Écrire ne doit jamais faire tomber le serveur : disque plein
// ou fichier verrouillé = ligne perdue, rien d'autre. » (server log writes must never block
// the event loop: scripts/server-log.mjs).
//
// Protects: with a full disk or a locked file the log service drops the lines it cannot
// write and counts them, never throws and never produces an unhandled rejection, the process
// keeps running, and writing resumes by itself once the file is accessible again.
//
// Contract exercised (createServerLog from scripts/server-log.mjs):
//   createServerLog({ dir, fsImpl, retryMs, flushMs }) -> { debug(line), crash(line),
//   flush(): Promise, close(): Promise, stats(): { lost, written } }
//   fsImpl is fs.promises-like: open(path, 'a') -> handle { write(str), close() }, mkdir().
//
//   node scripts/_test_server_log_failures.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Imported before the guards below: a missing module must fail loudly, not be swallowed.
const { createServerLog } = await import(pathToFileURL(path.join(here, 'server-log.mjs')).href);

const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e));
process.on('uncaughtException', (e) => unhandled.push(e));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-log-fail-'));
const file = path.join(dir, 'server-debug.log');

// Real fs with switchable faults: « locked » refuses to open, « full » opens but fails to write.
const mode = { locked: false, full: false };
const fsImpl = {
  mkdir: (p, o) => fs.promises.mkdir(p, o),
  async open(p, flags) {
    if (mode.locked) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; }
    const h = await fs.promises.open(p, flags);
    return {
      async write(data, ...rest) {
        if (mode.full) { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; }
        return h.write(data, ...rest);
      },
      close: () => h.close(),
    };
  },
};

const log = createServerLog({ dir, fsImpl, retryMs: 150, flushMs: 20 });
const text = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

log.debug('before-1');
await log.flush();
check('baseline: a line reaches the file', text().includes('before-1'), text());

mode.locked = true;
let threw = null;
try { for (let i = 0; i < 5; i++) log.debug(`locked-${i}`); await log.flush(); } catch (e) { threw = e; }
check('locked file: debug()/flush() never throw or reject', threw === null, String(threw));
const s1 = log.stats();
check('locked file: the 5 lost lines are counted', s1.lost >= 5, JSON.stringify(s1));
check('locked file: lost lines are not in the file', !/locked-\d/.test(text()), text());

mode.locked = false; mode.full = true;
await sleep(200);
threw = null;
try { for (let i = 0; i < 3; i++) log.crash(`full-${i}`); await log.flush(); } catch (e) { threw = e; }
check('full disk: crash()/flush() never throw or reject', threw === null, String(threw));
check('full disk: the lost lines are counted too', log.stats().lost >= s1.lost + 3, JSON.stringify(log.stats()));

mode.full = false;
await sleep(250);
log.debug('after-1'); log.debug('after-2');
await log.flush();
const t = text();
check('writing resumes by itself once the file is accessible', t.includes('after-1') && t.includes('after-2'), t);
check('lines written before the fault are still there, in order', t.indexOf('before-1') !== -1 && t.indexOf('before-1') < t.indexOf('after-1'), t);

await log.close();
await sleep(50);
check('no unhandled rejection or uncaught exception during the whole run', unhandled.length === 0, String(unhandled[0]));

fs.rmSync(dir, { recursive: true, force: true });
if (fail) { console.log(`\n${fail} failure(s)`); process.exit(1); }
console.log('\nall good');
