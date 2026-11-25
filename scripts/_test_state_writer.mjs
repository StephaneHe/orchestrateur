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
//      submission changes neither what is read nor what is written;
//   3. (item 2) a slow or refused rename never lets an older version end up last, and close
//      publishes the latest value;
//   4. (item 3) a disk failure leaves the old file intact and readable, raises nothing, keeps the
//      state to be saved and publishes it when the disk is back; failures and delays are counted;
//   5. (item 4) with writes and renames taking 400 ms each, the real loop-lag monitor reports no
//      block, while it does report a slow synchronous write (positive control);
//   6. (item 5) the pump cursor published by the writer never goes back, except for a log declared
//      truncated, and stays readable by the boot replay; server.js hands its one writer to the
//      cursor, the activity, the presented proposals, the idle regression state and the read marks
//      (source check);
//   7. (item 6) through the writer, presence stays continuous from one signal to the next, the
//      last gesture is kept and two close presentations add up; an idle-regression sweep that
//      changes nothing writes nothing, and a CLI fix request that lands before the publication
//      (or during it) is not overwritten.
//
//   node scripts/_test_state_writer.mjs
// ============================================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLoopMonitor } from './loop-lag.mjs';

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

/**
 * fs.promises with a switchable breakdown: while `broken.stage` names an operation (mkdir,
 * writeFile, rename), that operation fails with `broken.code`; a failing writeFile first leaves
 * half of the data behind, like a full disk.
 */
const breakableFs = () => {
  const base = recordingFs();
  const broken = { stage: null, code: 'EIO', hits: 0 }; // switch and counter of the test
  const failIf = (stage) => {
    if (broken.stage !== stage) return;
    broken.hits++;
    throw Object.assign(new Error(`${broken.code}: scripted ${stage} failure`), { code: broken.code });
  };
  return {
    published: base.published,
    broken,
    fsImpl: {
      ...base.fsImpl,
      async mkdir(dir, opts) { failIf('mkdir'); return fsp.mkdir(dir, opts); },
      async writeFile(file, data) {
        if (broken.stage === 'writeFile') await fsp.writeFile(file, String(data).slice(0, 3));
        failIf('writeFile');
        return fsp.writeFile(file, data);
      },
      async rename(from, to) { failIf('rename'); return base.fsImpl.rename(from, to); },
    },
  };
};

/** Collects what would have crashed the server while the test runs. */
const recordCrashes = (t) => {
  const crashes = []; // append-only record of the test
  const onCrash = (err) => crashes.push(String(err?.message || err));
  process.on('unhandledRejection', onCrash);
  process.on('uncaughtException', onCrash);
  t.after(() => {
    process.off('unhandledRejection', onCrash);
    process.off('uncaughtException', onCrash);
  });
  return crashes;
};

test('a disk failure keeps the old file, raises nothing and publishes the state when the disk is back', async (t) => {
  const { createStateWriter } = await load();
  const crashes = recordCrashes(t);
  const outages = [
    { stage: 'mkdir', code: 'EIO' },
    { stage: 'writeFile', code: 'ENOSPC' },
    { stage: 'rename', code: 'EIO' },
    { stage: 'rename', code: 'EPERM' }, // refused for longer than the retry budget
  ];
  for (const outage of outages) {
    const label = `${outage.stage} ${outage.code}`;
    const dir = tempDir(t);
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, JSON.stringify({ v: 'old' }));
    const { broken, fsImpl } = breakableFs();
    const writer = createStateWriter({ fsImpl, minIntervalMs: 50, renameRetryMs: 60 });

    Object.assign(broken, outage);
    writer.set(file, { v: 'new' });
    let closed = false; // flag of the test
    const closing = writer.close().then(() => { closed = true; });
    assert.ok(await until(() => broken.hits >= 2, 2500), `${label}: the failed write was not tried again (${broken.hits} hit(s))`);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 'old' }, `${label}: the old file was damaged`);
    assert.deepEqual(writer.get(file), { v: 'new' }, `${label}: the unsaved state was forgotten`);
    assert.equal(closed, false, `${label}: close resolved although nothing was published`);

    broken.stage = null; // the disk is back
    await Promise.race([closing, sleep(2500)]);
    assert.equal(closed, true, `${label}: the state was never published once the disk was back`);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 'new' }, label);
    assert.deepEqual(fs.readdirSync(dir), ['state.json'], `${label}: temporary files left behind`);
  }
  await sleep(50);
  assert.deepEqual(crashes, [], 'a disk failure escaped as an exception or an unhandled rejection');
});

test('failures, rename retries and late publications are counted in the statistics', async (t) => {
  const { createStateWriter } = await load();
  const file = path.join(tempDir(t), 'state.json');
  const { broken, fsImpl } = breakableFs();
  const writer = createStateWriter({ fsImpl, minIntervalMs: 50, renameRetryMs: 60, lateAfterMs: 500 });
  const counters = ({ writes, failures, renameRetries, late, pending }) => ({ writes, failures, renameRetries, late, pending });

  writer.set(file, { v: 1 });
  await writer.close();
  assert.deepEqual(counters(writer.stats()), { writes: 1, failures: 0, renameRetries: 0, late: 0, pending: 0 });
  assert.equal(writer.stats().lastError, null);

  Object.assign(broken, { stage: 'rename', code: 'EBUSY' });
  writer.set(file, { v: 2 });
  assert.ok(await until(() => writer.stats().failures >= 2, 2500), `failures not counted: ${JSON.stringify(writer.stats())}`);
  await sleep(600);
  const during = writer.stats();
  assert.equal(during.writes, 1, 'a failed write was counted as published');
  assert.ok(during.renameRetries >= 1, 'refused renames were not counted');
  assert.equal(during.pending, 1, 'the unsaved state is not reported');
  assert.ok(during.oldestPendingMs >= 600, `age of the unsaved state: ${during.oldestPendingMs}`);
  assert.match(during.lastError, /EBUSY/);

  broken.stage = null;
  await writer.close();
  const after = writer.stats();
  assert.equal(after.writes, 2);
  assert.equal(after.late, 1, 'a publication that waited out an outage was not counted as late');
  assert.equal(after.pending, 0);
  assert.equal(after.oldestPendingMs, 0);
});

/** The real loop-lag monitor, with the settings of the recipe. */
const watchLoop = () => {
  const mon = createLoopMonitor({ thresholdMs: 150, intervalMs: 20 });
  mon.start();
  return mon;
};

test('slow state writes and renames report no event-loop block, a slow synchronous write does', async (t) => {
  const { createStateWriter } = await load();
  const dir = tempDir(t);
  const SLOW_MS = 400;

  // Positive control: a synchronous write on a slow disk holds the loop and is reported.
  const control = watchLoop();
  t.after(() => control.stop());
  await sleep(60);
  fs.writeFileSync(path.join(dir, 'sync.json'), '{}');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOW_MS); // the disk being slow
  await sleep(80);
  control.stop();
  assert.ok(control.blocks.length >= 1, 'control: loop-lag did not report a blocking write');

  const slow = { writes: 0, renames: 0 }; // counters of the test
  const slowFs = {
    ...fsp,
    async writeFile(file, data) { slow.writes++; await sleep(SLOW_MS); return fsp.writeFile(file, data); },
    async rename(from, to) { slow.renames++; await sleep(SLOW_MS); return fsp.rename(from, to); },
  };
  const writer = createStateWriter({ fsImpl: slowFs, minIntervalMs: 50 });
  const files = ['cursor.json', 'activity.json', 'idle.json'].map((name) => path.join(dir, 'state', name));

  const mon = watchLoop();
  t.after(() => mon.stop());
  await sleep(60);
  // Values keep arriving while slow writes and renames are in flight.
  for (let n = 1; n <= 40; n++) {
    files.forEach((file) => writer.set(file, { n }));
    await sleep(50);
  }
  await writer.close();
  await sleep(80);
  mon.stop();

  assert.deepEqual(mon.blocks.map((b) => b.line), [], 'a slow state write blocked the event loop');
  assert.ok(slow.writes >= 2 * files.length && slow.renames >= 2 * files.length, `the slow disk was not exercised: ${JSON.stringify(slow)}`);
  files.forEach((file) => assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { n: 40 }));
});

const loadSurvival = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'turn-survival.mjs')).href);

test('the pump cursor published by the writer never goes back, except for a truncated log, and the boot replay reads it', async (t) => {
  const { createStateWriter } = await load();
  const { writePumpCursor, readPumpCursor, replayStart, cursorPath } = await loadSurvival();
  const logs = tempDir(t);
  const { published, fsImpl } = recordingFs();
  const renames = { started: 0 }; // counter of the test
  const slowFs = { ...fsImpl, async rename(from, to) { renames.started++; await sleep(250); return fsImpl.rename(from, to); } };
  const writer = createStateWriter({ fsImpl: slowFs, minIntervalMs: 50 });
  const save = (projects, extra = {}) => writePumpCursor(logs, projects, Date.now(), { writer, ...extra });
  const pending = () => writer.get(cursorPath(logs))?.projects;

  save({ alpha: 100, beta: 10 });
  assert.equal(readPumpCursor(logs), null, 'the cursor was written synchronously instead of through the writer');
  assert.ok(await until(() => renames.started === 1, 2000), 'the first snapshot never reached the disk');

  // The old snapshot is still being renamed: a progress, then a stale snapshot arrive.
  save({ alpha: 300, beta: 10 });
  save({ alpha: 200, beta: 10 });
  assert.deepEqual(pending(), { alpha: 300, beta: 10 }, 'a stale snapshot moved the cursor back');
  await writer.close();
  const saved = readPumpCursor(logs);
  assert.deepEqual(saved.projects, { alpha: 300, beta: 10 });
  assert.equal(replayStart({ size: 500, saved: saved.projects.alpha, savedAt: saved.savedAt }).offset, 300, 'the boot replay cannot use the published cursor');
  assert.deepEqual(published.map((p) => p.value.projects.alpha), [100, 300], 'publications went back or lost the progress');

  // A truncated log is the only way back, even with an older transaction in flight.
  save({ alpha: 400, beta: 10 });
  const inFlight = renames.started + 1;
  assert.ok(await until(() => renames.started === inFlight, 2000), 'the snapshot before the truncation never started');
  save({ alpha: 20, beta: 5 }, { truncated: ['alpha'] });
  assert.deepEqual(pending(), { alpha: 20, beta: 10 }, 'only the truncated log may go back');
  save({ alpha: 50, beta: 10 });
  await writer.close();
  assert.deepEqual(readPumpCursor(logs).projects, { alpha: 50, beta: 10 });
});

/** Text of every call of the function in the source (arguments included, balanced parentheses). */
const callsOf = (src, callee) => {
  const calls = []; // local accumulator
  for (let at = src.indexOf(callee + '('); at >= 0; at = src.indexOf(callee + '(', at + 1)) {
    if (/function\s+$/.test(src.slice(Math.max(0, at - 12), at))) continue;
    let depth = 0, end = at + callee.length;
    do { depth += src[end] === '(' ? 1 : src[end] === ')' ? -1 : 0; end++; } while (depth && end < src.length);
    calls.push(src.slice(at, end));
  }
  return calls;
};

test('server.js hands its one state writer to the cursor, activity, presented, idle regression and read marks', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(/from\s+'\.\/scripts\/state-writer\.mjs'/.test(src), 'server.js does not import the state writer');
  const instances = [...src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*createStateWriter\(/g)].map((m) => m[1]);
  assert.equal(instances.length, 1, `server.js must create exactly one state writer, found ${instances.length}`);
  const name = instances[0];
  const uses = new RegExp(String.raw`\b${name}\b`);
  const handsWriter = (callee) => {
    const calls = callsOf(src, callee);
    assert.ok(calls.length >= 1, `no call of ${callee} in server.js`);
    calls.forEach((call) => assert.match(call, uses, `${callee} is not given the state writer: ${call.slice(0, 160)}`));
    return calls;
  };

  // Pump cursor, with the truncation of a log declared to it.
  assert.ok(handsWriter('writePumpCursor').every((call) => /\btruncated\b/.test(call)), 'the cursor is not told which logs were truncated');
  // Activity (written and read back) and presented proposals (read and written by the engine).
  handsWriter('AutoAnswer.recordActivity');
  handsWriter('AutoAnswer.readActivity');
  handsWriter('AutoAnswer.createAutoAnswer');
  // Idle regression state.
  handsWriter('IdleRegression.sweep');

  // Read marks: no synchronous write left, written and read back through the writer.
  const syncMarks = src.split('\n').filter((l) => /writeFile(Sync|Atomic)\(.*\.read\b/.test(l));
  assert.deepEqual(syncMarks.map((l) => l.trim()), [], 'a read mark is still written synchronously');
  const markThroughWriter = new RegExp(String.raw`\b${name}\.\w+\([^\n]*\.read\b`);
  assert.ok(markThroughWriter.test(src), 'no read mark goes through the state writer');
  const at = src.indexOf('function readMarker(');
  assert.ok(at >= 0, 'readMarker not found in server.js');
  assert.match(src.slice(at).split('\n}')[0], uses, 'a pending read mark is not seen by readMarker');
});

const loadAutoAnswer = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'auto-answer.mjs')).href);
const loadIdle = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'idle-regression.mjs')).href);

test('through the writer, presence stays continuous, the last gesture is kept and close presentations add up', async (t) => {
  const { createStateWriter } = await load();
  const { recordActivity, readActivity, recordPresented, readPresented } = await loadAutoAnswer();
  const logs = tempDir(t);
  const { published, fsImpl } = recordingFs();
  const writer = createStateWriter({ fsImpl });
  const t0 = Date.parse('2026-11-25T08:00:00Z');
  const opts = { idleMs: 15 * 60_000, writer };

  recordActivity(logs, { kind: 'message', source: 'navigateur' }, t0, opts);
  recordActivity(logs, { kind: 'présence', source: 'navigateur' }, t0 + 60_000, opts);
  recordActivity(logs, { kind: 'présence', source: 'application' }, t0 + 120_000, opts);
  assert.equal(recordPresented(logs, ['gap:a'], t0, writer), 1);
  assert.equal(recordPresented(logs, ['gap:a', 'gap:b'], t0 + 500, writer), 1, 'the unpublished first presentation was forgotten');
  assert.equal(published.length, 0, 'the state was written on the caller, not through the writer');

  const expected = { at: t0 + 120_000, presentSince: t0, lastGestureAt: t0, lastGestureKind: 'message' };
  const seen = (a) => ({ at: a.at, presentSince: a.presentSince, lastGestureAt: a.lastGestureAt, lastGestureKind: a.lastGestureKind });
  assert.deepEqual(seen(readActivity(logs, writer)), expected);
  assert.deepEqual(readPresented(logs, writer), { 'gap:a': t0, 'gap:b': t0 + 500 });

  await writer.close();
  assert.deepEqual(seen(readActivity(logs)), expected, 'the published activity lost the presence period or the gesture');
  assert.deepEqual(readPresented(logs), { 'gap:a': t0, 'gap:b': t0 + 500 });
});

test('an unchanged idle sweep writes nothing, and a CLI fix request is not overwritten by a later publication', async (t) => {
  const { createStateWriter } = await load();
  const IR = await loadIdle();
  const now = Date.parse('2026-11-25T08:00:00Z');
  const red = (commit) => ({ commit, at: '2026-11-25T07:00:00.000Z', searchDone: true, ko: ['suite:x'] });
  const initialState = () => ({
    projects: { alpha: { lastGreen: null, red: red('c'.repeat(40)), interrupted: 0 } },
    active: { project: 'alpha', pid: 999999, kind: 'full', commit: 'd'.repeat(40), resultFile: 'absent.json', startedAt: new Date(now).toISOString() },
  });
  const seed = (state) => {
    const logs = tempDir(t);
    fs.writeFileSync(IR.stateFile(logs), JSON.stringify(state, null, 2) + '\n');
    return logs;
  };
  // The user is active: the only possible change is the dead step in progress.
  const sweep = (logs, writer) => IR.sweep({
    logsDir: logs, now, bootAt: 0, writer,
    settings: () => ({ enabled: true, idleMin: 30 }), lastActivityAt: () => now,
    alive: () => false, kill: () => {}, busy: () => false, targets: () => [],
  });
  const onDisk = (logs) => IR.readState(logs);
  const assertBothKept = (state, label) => {
    assert.equal(state.active, null, `${label}: the sweep's change was lost`);
    assert.equal(state.projects.alpha.interrupted, 1, `${label}: the sweep's change was lost`);
    assert.equal(state.projects.alpha.red.fix?.by, 'utilisateur (--now)', `${label}: the CLI fix request was overwritten`);
    assert.equal(state.projects.alpha.lastFix?.auto, false, `${label}: the CLI lastFix was overwritten`);
  };

  // 1. Nothing changes: nothing is handed to the writer, nothing is written.
  {
    const logs = seed({ ...initialState(), active: null });
    const { published, fsImpl } = recordingFs();
    const writer = createStateWriter({ fsImpl, minIntervalMs: 50 });
    sweep(logs, writer);
    sweep(logs, writer);
    assert.equal(writer.pendingText(IR.stateFile(logs)), undefined, 'an unchanged sweep submitted a write');
    await writer.close();
    assert.equal(published.length, 0, 'an unchanged sweep published the state');
  }

  // 2. The CLI asks for a fix after the sweep, before the writer published anything.
  {
    const logs = seed(initialState());
    const writer = createStateWriter({ minIntervalMs: 50 });
    sweep(logs, writer);
    assert.equal(IR.markFixRequested(logs, 'alpha', { now }).ok, true);
    assertBothKept(IR.readState(logs, writer), 'server view before publication');
    await writer.close();
    assertBothKept(onDisk(logs), 'published state');
  }

  // 3. The CLI (another process) asks while the publication is in flight (slow rename).
  {
    const logs = seed(initialState());
    const renames = { started: 0 }; // counter of the test
    const slowFs = { ...fsp, async rename(from, to) { renames.started++; await sleep(1500); return fsp.rename(from, to); } };
    const writer = createStateWriter({ fsImpl: slowFs, minIntervalMs: 50 });
    sweep(logs, writer);
    assert.ok(await until(() => renames.started === 1, 2000), 'the publication never started');
    const script = `import { markFixRequested } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'idle-regression.mjs')).href)};
      process.exit(markFixRequested(${JSON.stringify(logs)}, 'alpha', { now: ${now} }).ok ? 0 : 2);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0, 'the CLI fix request failed');
    await writer.close();
    assertBothKept(onDisk(logs), 'CLI during the publication');
    assert.deepEqual(fs.readdirSync(logs).filter((f) => /\.(tmp|lock)$/.test(f)), [], 'temporary or lock files left behind');
  }
});
