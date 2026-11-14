#!/usr/bin/env node
// ============================================================================
// scripts/_test_suites_exercise_code.mjs — every non-regression suite exercises
// the shipped code (0.180.1)
// ============================================================================
//
// User request (2026-11-13): « vérifier l'utilité et la pertience des tests de
// non regressions, et de supprimer ceux qui sont inutiles ». The review found
// four suites (_test_phase1_*) that only ran a copy of the code written inside
// the test itself: they could never fail when the shipped code broke. They are
// removed; this suite keeps such a test from coming back.
//
// A suite is tied to the project when it imports one of its modules (relative
// import) or locates the repository (import.meta) to read, load or launch its
// files. A suite with neither can only test itself.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'scripts');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 800)}` : ''}`); };

/** Pure: does this suite text reach the project (module import or repository location)? */
export function reachesProject(text) {
  const relativeImport = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]\.\.?\//.test(text);
  const locatesRepo = /import\.meta\.(?:url|dirname|filename)/.test(text);
  return relativeImport || locatesRepo;
}

console.log('\n── 1. The rule itself');
ok(!reachesProject("import assert from 'node:assert/strict';\nfunction copyOfTheCode() {}\nassert.ok(copyOfTheCode);"), 'a suite that only runs its own copy of the code is caught');
ok(reachesProject("import { decide } from './some-module.mjs';"), 'a suite that imports a project module passes');
ok(reachesProject("const { x } = await import('../public/some-file.js');"), 'a dynamic import of a project file passes');
ok(reachesProject("const ROOT = path.dirname(fileURLToPath(import.meta.url));"), 'a suite that locates the repository passes');

console.log('\n── 2. Every suite of the repository');
const suites = fs.readdirSync(DIR).filter(f => /^_test_.*\.mjs$/.test(f)).sort();
const selfOnly = suites.filter(f => !reachesProject(fs.readFileSync(path.join(DIR, f), 'utf8')));
ok(suites.length > 150, `${suites.length} suites read`);
ok(selfOnly.length === 0, 'no suite tests only a copy of the code written inside itself', selfOnly.join(', '));

console.log('\n── 3. The removed suites stay removed, everywhere they were listed');
const GONE = ['_test_phase1_backpressure.mjs', '_test_phase1_close_handler.mjs', '_test_phase1_crlf.mjs', '_test_phase1_queue_persist.mjs'];
ok(GONE.every(f => !fs.existsSync(path.join(DIR, f))), 'the four _test_phase1_* suites are gone');
const map = fs.readFileSync(path.join(DIR, 'regression-perimeters.json'), 'utf8');
ok(GONE.every(f => !map.includes(f)), 'the perimeter map no longer lists them');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
