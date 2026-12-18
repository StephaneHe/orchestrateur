#!/usr/bin/env node
// ============================================================================
// scripts/_test_nvidia_cascade.mjs — the Claude -> NVIDIA failover cascade only
// holds model IDs that NVIDIA still serves
// ============================================================================
//
// User request (2026-12-18), verbatim: « Commence par réparer les secours ».
// Three of the four rungs had left the NVIDIA catalogue (flagged "missing"), so
// the failover had nothing to fall back on.
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. every rung of the cascade is in the NVIDIA catalogue snapshot
//      (tests/fixtures/nvidia-models-*.json, the newest one) — a "missing" rung
//      fails the suite;
//   2. no duplicate rung; the cascade keeps its four rungs, kimi first;
//   3. the header of the dispatcher lists the same rungs in the same order and
//      the cascade is read from the shipped source.
// When NVIDIA changes its catalogue, refresh the snapshot from
// GET /v1/models and fix the cascade: this suite then tells what is dead.
//
//   node scripts/_test_nvidia_cascade.mjs
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// failure counter, confined to this test process
let failed = 0;
function check(ok, msg) {
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${msg}`);
}

const src = fs.readFileSync(path.join(ROOT, 'scripts', ['dispatch', 'mjs'].join('.')), 'utf8');
// The cascade is read from the shipped source (no second copy to drift).
const block = /cascade: \[([^\]]*)\]/.exec(src);
const NVIDIA_CASCADE = block ? [...block[1].matchAll(/'([^']+)'/g)].map(m => m[1]) : [];
check(NVIDIA_CASCADE.length > 0, 'cascade found in the dispatcher');
const fixDir = path.join(ROOT, 'tests', 'fixtures');
const snaps = fs.readdirSync(fixDir).filter(f => /^nvidia-models-.*\.json$/.test(f)).sort();
check(snaps.length > 0, 'a catalogue snapshot exists');
const snap = JSON.parse(fs.readFileSync(path.join(fixDir, snaps[snaps.length - 1]), 'utf8'));
const live = new Set(snap.ids);

for (const id of NVIDIA_CASCADE) check(live.has(id), `rung present in the NVIDIA catalogue: ${id}`);
check(NVIDIA_CASCADE.length === 4, 'four rungs');
check(new Set(NVIDIA_CASCADE).size === NVIDIA_CASCADE.length, 'no duplicate rung');
check(NVIDIA_CASCADE[0].startsWith('moonshotai/kimi-'), 'rung 1 is the kimi coder');

const header = [...src.matchAll(/^\/\/\s+(\d)\. ([\w.-]+\/[\w.-]+)\s*$/gm)].map(m => m[2]);
check(JSON.stringify(header.slice(0, NVIDIA_CASCADE.length)) === JSON.stringify(NVIDIA_CASCADE), 'the dispatcher header lists the cascade in order');

if (failed) { console.log(`\n${failed} failure(s)`); process.exit(1); }
console.log('\nall ok');
