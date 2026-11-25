#!/usr/bin/env node
// ============================================================================
// scripts/_test_server_log_scope.mjs — log rotation is limited to the two server logs
// ============================================================================
//
// User decision (2026-11-24): « j'autorise une rotation des journaux du serveur seulement. La
// règle « Don't add log rotation » de CLAUDE.md est levée pour logs/server-debug.log et
// logs/server-crash.log, et reste en vigueur pour tout le reste. Mets à jour CLAUDE.md dans ce
// sens. »
//
//   1. a musician log logs/<project>.jsonl is never rotated, renamed, truncated or removed, even
//      far over the limits and even when appended through the server log;
//   2. a manual archive such as logs/server-debug.20261124-133911.log is never opened, read,
//      renamed or removed by the rotation (every fs call is recorded);
//   3. no code of the repository rotates anything else: rotateIfBig is called nowhere, nothing
//      reads server-debug.* by pattern (the archive is never read in full by the watchdog or a
//      diagnostic), no .jsonl is renamed;
//   4. CLAUDE.md states the rule: rotation allowed for these two files only.
//
//   node scripts/_test_server_log_scope.mjs
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-log-scope-'));
const ARCHIVE = path.join(dir, 'server-debug.20261124-133911.log');
const JSONL = path.join(dir, 'chef.jsonl');
const JSONL2 = path.join(dir, 'orchestrateur-dev.jsonl');

try {
  const { createServerLog } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'server-log.mjs')).href);
  fs.writeFileSync(ARCHIVE, 'archived line\n'.repeat(200));
  fs.writeFileSync(JSONL, '{"type":"user_prompt"}\n'.repeat(200));
  fs.writeFileSync(JSONL2, '{"type":"result"}\n'.repeat(200));
  const old = new Date('2026-11-24T13:39:11Z');
  for (const f of [ARCHIVE, JSONL2]) fs.utimesSync(f, old, old);
  const before = (f) => ({ text: fs.readFileSync(f, 'utf8'), mtime: fs.statSync(f).mtimeMs });
  const archiveBefore = before(ARCHIVE);
  const jsonl2Before = before(JSONL2);
  const jsonlBefore = fs.readFileSync(JSONL, 'utf8');

  // Every fs call (async and sync) is recorded with its path arguments.
  const touched = [];
  const record = (name, args) => { for (const a of args) if (typeof a === 'string' || a instanceof URL) touched.push(`${name} ${path.basename(String(a))}`); };
  const spyP = {};
  for (const [k, v] of Object.entries(fsp)) if (typeof v === 'function') spyP[k] = (...a) => { record(k, a); return v(...a); };
  const spyS = {};
  for (const [k, v] of Object.entries(fs)) if (typeof v === 'function' && /Sync$/.test(k)) spyS[k] = (...a) => { record(k, a); return v(...a); };

  const log = createServerLog({ dir, fsImpl: spyP, fsSync: spyS, flushMs: 5, rotateCheckMs: 0,
    limits: { debug: { maxBytes: 200, keep: 3 }, crash: { maxBytes: 200, keep: 3 } } });
  for (let i = 0; i < 120; i++) {
    log.debug(`debug ${i} ${'x'.repeat(30)}`);
    log.crash(`crash ${i} ${'y'.repeat(30)}`);
    log.append(JSONL, JSON.stringify({ type: 'system', i }) + '\n');
    if (i % 10 === 9) await log.flush();
  }
  log.debug('last'); log.flushSync();
  await log.close();

  check('the two server logs did rotate in this run', fs.existsSync(path.join(dir, 'server-debug.log.1')) && fs.existsSync(path.join(dir, 'server-crash.log.1')));
  const names = fs.readdirSync(dir);
  check('no generation of a .jsonl or of the archive exists', !names.some((n) => /\.jsonl\.(\d|rot)$/.test(n) || /^server-debug\.\d{8}-\d{6}\.log\./.test(n)), names.join(','));
  const jsonlNow = fs.readFileSync(JSONL, 'utf8');
  check('a .jsonl appended through the server log keeps all its content (never rotated)', jsonlNow.startsWith(jsonlBefore)
    && jsonlNow.slice(jsonlBefore.length).split('\n').filter(Boolean).length === 120);
  check('an untouched musician .jsonl is unchanged (content and mtime)', JSON.stringify(before(JSONL2)) === JSON.stringify(jsonl2Before));
  check('the manual archive is unchanged (content and mtime)', JSON.stringify(before(ARCHIVE)) === JSON.stringify(archiveBefore));
  const archiveCalls = touched.filter((t) => t.endsWith(path.basename(ARCHIVE)));
  check('the manual archive is never opened, read, renamed or removed', archiveCalls.length === 0, archiveCalls.join(' | '));
  const jsonl2Calls = touched.filter((t) => t.endsWith(path.basename(JSONL2)));
  check('the musician .jsonl is never touched', jsonl2Calls.length === 0, jsonl2Calls.join(' | '));
  const renames = touched.filter((t) => /^rename/.test(t) || /^rm/.test(t) || /^unlink/.test(t));
  check('renames and removals only touch server-debug.log* / server-crash.log*',
    renames.every((t) => / server-(debug|crash)\.log(\.\d|\.rot)?$/.test(t)), renames.filter((t) => !/ server-(debug|crash)\.log(\.\d|\.rot)?$/.test(t)).join(' | '));
} catch (e) {
  check('server-log module loads and logs', false, e && e.message || String(e));
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
}

// --- 3. static: nothing else rotates, nothing reads server-debug.* by pattern ---
const sources = [path.join(ROOT, 'serve' + 'r.js'), path.join(ROOT, 'ssh-serve' + 'r.js')];
for (const d of ['scripts', 'src', 'public']) {
  const abs = path.join(ROOT, d);
  if (!fs.existsSync(abs)) continue;
  for (const n of fs.readdirSync(abs)) if (/\.(mjs|js|cjs|ps1)$/.test(n) && !/^_test_/.test(n) && !/^_regression/.test(n)) sources.push(path.join(abs, n));
}
const offenders = { rotate: [], pattern: [], jsonlRename: [] };
for (const f of sources) {
  let s; try { s = fs.readFileSync(f, 'utf8'); } catch { continue; }
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (/rotateIfBig\(/.test(s) && !/export function rotateIfBig/.test(s)) offenders.rotate.push(rel);
  for (const m of s.matchAll(/server-debug[^'"`\s]*/g)) if (m[0] !== 'server-debug.log') offenders.pattern.push(`${rel}: ${m[0]}`);
  if (/startsWith\(['"`]server-debug|\/\^server-debug/.test(s)) offenders.pattern.push(`${rel}: listing by prefix`);
  if (/rename(Sync)?\([^)\n]*\.jsonl/.test(s)) offenders.jsonlRename.push(rel);
}
check('rotateIfBig is called by no code of the repository', offenders.rotate.length === 0, offenders.rotate.join(', '));
check('server-debug.log is only ever named exactly (no pattern that would reach the archive)', offenders.pattern.length === 0, offenders.pattern.join(', '));
check('no code renames a .jsonl', offenders.jsonlRename.length === 0, offenders.jsonlRename.join(', '));

// --- 4. CLAUDE.md states the rule -----------------------------------------------
const claude = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
const doNot = claude.slice(claude.indexOf('## Do-not'));
check('CLAUDE.md: rotation lifted for server-debug.log and server-crash.log only (user decision 2026-11-24)',
  /Don't add log rotation[\s\S]{0,80}?Log rotation\s+exception: logs\/server-debug\.log[\s\S]{0,40}?logs\/server-crash\.log[\s\S]{0,200}?2026-11-24[\s\S]{0,200}?never a `logs\/<project>\.jsonl`/.test(doNot), doNot.split('\n').find((l) => /rotation/i.test(l)) || '');

if (fail) { console.log(`\n${fail} failure(s)`); process.exit(1); }
console.log('\nall OK');
