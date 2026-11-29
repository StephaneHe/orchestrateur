#!/usr/bin/env node
// ============================================================================
// scripts/_test_targeted_cap.mjs — a step's targeted tests are bounded, and a
// suite stopped at its deadline is « too long », never « a process left open »
// ============================================================================
// Incident (2026-11-26, p-20261126T225926-c2a62e and p-20261126T050519-84ec95,
// each twice): a change of a few scripts linked 199 suites that NAME them (the
// lever targetedTests, no cap) — about 1 h 30 of tests for a 30 min step. At the
// deadline the serial suite then running was killed with its children
// (cmd.exe, node.exe, powershell.exe) and the pause said « un processus lancé
// par les tests n’a jamais été fermé » — that suite, run alone, closes all.
//
// Protected:
//   1. capLinkedTests / selectForChanged (lean): at most `targetedMax` (default
//      15) linked tests; changed tests and the dedicated `_test_<name>` are never
//      dropped; importers before namers; the rest listed (capped, deferred);
//   2. without lean (no after-the-fact full run): nothing dropped, as before;
//   3. diagnosis: deadline + plain processes still running ⇒ suite_timeout;
//      output held open, or a browser left alive ⇒ lingering_process (0.194.0).
//
//   node scripts/_test_targeted_cap.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import * as Speed from './pipeline-speed.mjs';
import { diagnosePause } from './pause-diagnosis.mjs';
import { leakedLeftovers } from './test-process.mjs';
import { suiteFailWhy } from './pipeline-engine.mjs';

let failed = 0, passed = 0;
const ok = (c, label, detail) => {
  if (c) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${String(JSON.stringify(detail)).slice(0, 600)}` : ''}`); }
};
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'targeted-cap-'));

try {
  console.log('\n── 1. Sélection ciblée bornée (lean)');
  {
    const dir = path.join(T, 'repo');
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'engine.mjs'), 'export const x = 1;\n');
    // 30 suites that only NAME the file, 3 that import it, its dedicated test, a changed test.
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, 'scripts', `_test_n${String(i).padStart(2, '0')}.mjs`), `// runs scripts/engine.mjs\nconsole.log('engine.mjs');\n`);
    for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(dir, 'scripts', `_test_imp${i}.mjs`), `import { x } from './engine.mjs';\nconsole.log(x);\n`);
    fs.writeFileSync(path.join(dir, 'scripts', '_test_engine.mjs'), `console.log('engine.mjs');\n`);
    fs.writeFileSync(path.join(dir, 'scripts', '_test_new.mjs'), `console.log(1);\n`);
    const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
    g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
    const cfg = { targetedTestCommand: 'node run.mjs {files}', testGlobs: ['scripts/_test_*.mjs'] };
    const isTest = (f) => /^scripts\/_test_[^/]+\.mjs$/.test(f);
    const changed = ['scripts/engine.mjs', 'scripts/_test_new.mjs'];
    const lean = Speed.selectForChanged({ cwd: dir, cfg, changed, isTest, lean: true });
    ok(lean.targeted && lean.files.length === 15, `au plus 15 tests ciblés (${lean.files?.length})`, lean.files);
    ok(lean.files.includes('scripts/_test_new.mjs') && lean.files.includes('scripts/_test_engine.mjs'), 'test modifié et test dédié toujours gardés', lean.files);
    ok(['scripts/_test_imp0.mjs', 'scripts/_test_imp1.mjs', 'scripts/_test_imp2.mjs'].every(f => lean.files.includes(f)), 'ceux qui importent le fichier passent avant ceux qui le nomment', lean.files);
    ok(lean.capped?.length === 35 - 15 && lean.capped.every(c => /plafond de 15 tests ciblés/.test(c.reason) && lean.deferred.includes(c.file)),
      'le reste est listé, reporté à la complète a posteriori', { capped: lean.capped?.length, deferred: lean.deferred?.length });
    const wide = Speed.selectForChanged({ cwd: dir, cfg: { ...cfg, targetedMax: 40 }, changed, isTest, lean: true });
    ok(wide.files.length === 35 && !wide.capped, 'plafond réglable (targetedMax du projet)', wide.files.length);
    const full = Speed.selectForChanged({ cwd: dir, cfg, changed, isTest, lean: false });
    ok(full.files.length === 35 && !full.capped, 'sans complète a posteriori : rien n’est écarté, comme avant', full.files.length);
    ok(Speed.leanMax({ targetedMax: 0 }) === 15 && Speed.leanMax({ targetedMax: 500 }) === 15 && Speed.leanMax({}) === Speed.LEAN_MAX_TESTS, 'valeur hors bornes : défaut');
  }

  console.log('\n── 2. Délai dépassé : suite trop longue, pas un processus resté ouvert');
  {
    const plain = [{ pid: 1, name: 'cmd.exe' }, { pid: 2, name: 'node.exe' }, { pid: 3, name: 'node.exe' }, { pid: 4, name: 'powershell.exe' }];
    const out = 'ok [suite] _test_a.mjs — 3 ok, 0 KO (2 s, exit 0)\nok [suite] _test_b.mjs — 4 ok, 0 KO (290 s, exit 0)\n';
    const test = { ok: false, code: null, timedOut: true, ms: 1_800_000, out, leftovers: plain };
    ok(!leakedLeftovers(test), 'processus ordinaires au délai : les tests en cours, pas une fuite');
    const why = suiteFailWhy('la suite échoue encore', 'node scripts/regression.mjs --targeted --no-browser', test);
    ok(!/restés ouverts/.test(why) && /délai/.test(why) && /node\.exe/.test(why), 'motif : délai, processus nommés comme tests en cours', why);
    const d = diagnosePause({ limit: 'green', step: { id: 'vert' }, why, testOutput: out, test: { code: null, timedOut: true, ms: 1_800_000, leftovers: plain } });
    ok(d.kind === 'suite_timeout', `cause « suite trop longue » (${d.kind})`, d);
    const browser = [{ pid: 9, name: 'chrome.exe', browser: true, headless: true, owner: 'tests/b.test.mjs' }];
    ok(diagnosePause({ limit: 'green', step: { id: 'vert' }, why, testOutput: out, test: { code: null, timedOut: true, ms: 1_800_000, leftovers: browser } }).kind === 'lingering_process',
      'navigateur headless resté ouvert : toujours « processus resté ouvert »');
    ok(leakedLeftovers({ heldOpen: true, leftovers: plain }), 'sortie gardée ouverte après la fin : fuite');
  }
} finally {
  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* left to the OS temp folder */ }
}

console.log(`\n${passed} réussis, ${failed} en échec`);
process.exit(failed ? 1 : 0);
