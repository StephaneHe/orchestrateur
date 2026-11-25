#!/usr/bin/env node
// ============================================================================
// scripts/_test_state_writer.mjs — frequent state files are written off the event loop,
// coalesced to the latest value (state writes off the server loop, item 1)
// ============================================================================
//
// User request (2026-11-24): « sortir de la boucle du serveur les écritures d'état fréquentes
// […] regrouper les écritures trop rapprochées (la dernière valeur seulement, au plus une
// écriture par seconde et par fichier). Un plantage ne doit jamais perdre plus que la dernière
// seconde ».
//
//   1. a burst, then a continuous flow, of values for one file: publications (renames onto the
//      file) start at least one interval apart, the last value wins, and the continuous flow does
//      not push the save back;
//   2. a submitted value is readable at once in memory, and mutating the object after
//      submission changes neither what is read nor what is written.
//
//   node scripts/_test_state_writer.mjs
// ============================================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'state-writer.mjs')).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INTERVAL_MS = 1000;
const TIMER_SLACK_MS = 100; // spacing is between write starts; the write itself takes a varying time

/** Real fs.promises that records every publication (rename onto a target) with its content. */
const recordingFs = () => {
  const published = []; // append-only record of the test
  return {
    published,
    fsImpl: {
      ...fsp,
      async rename(from, to) {
        const at = performance.now();
        const value = JSON.parse(await fsp.readFile(from, 'utf8'));
        await fsp.rename(from, to);
        published.push(Object.freeze({ at, to: path.resolve(to), value }));
      },
    },
  };
};

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const until = async (cond, ms) => {
  const end = performance.now() + ms;
  while (!cond() && performance.now() < end) await sleep(20);
  return cond();
};

test('a burst and a continuous flow give at most one publication per second, the latest value wins', async (t) => {
  const { createStateWriter } = await load();
  const file = path.join(tempDir(t), 'sub', 'cursor.json');
  const { published, fsImpl } = recordingFs();
  const writer = createStateWriter({ fsImpl });

  for (let i = 1; i <= 200; i++) writer.set(file, { n: i });
  assert.ok(await until(() => published.some((p) => p.value.n === 200), 2500), `burst not published: ${JSON.stringify(published.map((p) => p.value.n))}`);
  assert.ok(published.length <= 2, `a burst gave ${published.length} publications`);

  // Continuous flow, a value every 50 ms for 3.5 s: a save that waited for silence would never run.
  const before = published.length;
  let last = 200;
  const start = performance.now();
  while (performance.now() - start < 3500) { writer.set(file, { n: ++last }); await sleep(50); }
  const during = published.length - before;
  assert.ok(during >= 2, `continuous flow: only ${during} publication(s) while values kept arriving`);
  assert.ok(await until(() => published.at(-1).value.n === last, 2500), 'the last value of the flow was never published');

  const gaps = published.slice(1).map((p, i) => p.at - published[i].at);
  assert.ok(gaps.every((g) => g >= INTERVAL_MS - TIMER_SLACK_MS), `publications closer than a second: ${gaps.map(Math.round)}`);
  const values = published.map((p) => p.value.n);
  assert.deepEqual(values, [...values].sort((a, b) => a - b), 'an older value was published after a newer one');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { n: last });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cursor.json'], 'temporary files left behind');
});

test('a submitted value is readable at once, and a later mutation does not change what is written', async (t) => {
  const { createStateWriter } = await load();
  const dir = tempDir(t);
  const file = path.join(dir, 'activity.json');
  const other = path.join(dir, 'other.json');
  const { published, fsImpl } = recordingFs();
  const writer = createStateWriter({ fsImpl });

  assert.equal(writer.get(file), undefined, 'a file never submitted has no value in memory');
  const value = { at: 1, list: ['a'] };
  writer.set(file, value);
  assert.deepEqual(writer.get(file), { at: 1, list: ['a'] }, 'value not readable right after submission');
  assert.equal(fs.existsSync(file), false, 'the write happened on the caller, not in the background');

  value.at = 2;
  value.list.push('b');
  const read = writer.get(file);
  read.list.push('c'); // a reader's mutation must not reach the writer either
  writer.set(other, { k: 1 });
  assert.deepEqual(writer.get(file), { at: 1, list: ['a'] });

  assert.ok(await until(() => published.length === 2, 2500), 'independent files were not both published');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { at: 1, list: ['a'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(other, 'utf8')), { k: 1 });
});

/**
 * fs.promises whose renames follow a script, one step per call: `{ refuse: code }` throws that
 * Windows sharing error, `{ delayMs }` renames late. Past the script, renames are immediate.
 */
const scriptedFs = (steps) => {
  const base = recordingFs();
  const seen = { calls: 0, inFlight: 0, maxInFlight: 0 }; // counters of the test
  return {
    published: base.published,
    seen,
    fsImpl: {
      ...base.fsImpl,
      async rename(from, to) {
        const step = steps[seen.calls++] ?? {};
        seen.maxInFlight = Math.max(seen.maxInFlight, ++seen.inFlight);
        try {
          if (step.refuse) throw Object.assign(new Error(`${step.refuse}: scripted refusal`), { code: step.refuse });
          if (step.delayMs) await sleep(step.delayMs);
          await base.fsImpl.rename(from, to);
        } finally {
          seen.inFlight--;
        }
      },
    },
  };
};

test('an older version whose rename is refused then slow never ends up last on disk', async (t) => {
  const { createStateWriter } = await load();
  const file = path.join(tempDir(t), 'cursor.json');
  // A is refused twice, then its accepted rename lasts far longer than the interval between writes.
  const { published, seen, fsImpl } = scriptedFs([{ refuse: 'EPERM' }, { refuse: 'EBUSY' }, { delayMs: 600 }]);
  const writer = createStateWriter({ fsImpl, minIntervalMs: 50 });

  writer.set(file, { v: 'A' });
  assert.ok(await until(() => seen.calls === 3, 2500), `the refused rename was not retried (${seen.calls} call(s))`);
  writer.set(file, { v: 'B' }); // B arrives while the rename of A is still running

  assert.ok(await until(() => published.length === 2, 3000), `publications: ${published.map((p) => p.value.v)}`);
  assert.deepEqual(published.map((p) => p.value.v), ['A', 'B']);
  assert.equal(seen.maxInFlight, 1, 'two renames of the same file ran at the same time');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 'B' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cursor.json'], 'temporary files left behind');
});

test('close waits for the queue and publishes the latest value (A, B, then A again gives A)', async (t) => {
  const { createStateWriter } = await load();
  const dir = tempDir(t);
  const file = path.join(dir, 'state.json');
  // The rename of B (second call) is slow: A is submitted again while B is in flight.
  const { published, seen, fsImpl } = scriptedFs([{}, { delayMs: 300 }]);
  const writer = createStateWriter({ fsImpl, minIntervalMs: 200 });

  writer.set(file, { v: 'A' });
  assert.ok(await until(() => published.length === 1, 2000), 'A was never published');
  writer.set(file, { v: 'B' });
  assert.ok(await until(() => seen.calls === 2, 2000), 'the write of B never started');
  writer.set(file, { v: 'A' });

  await writer.close();
  assert.deepEqual(published.map((p) => p.value.v), ['A', 'B', 'A'], 'close resolved before the queue was drained');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 'A' });
  assert.deepEqual(fs.readdirSync(dir), ['state.json'], 'temporary files left behind');
  await writer.close(); // an idle writer closes at once
});
