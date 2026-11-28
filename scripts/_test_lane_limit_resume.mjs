#!/usr/bin/env node
// ============================================================================
// scripts/_test_lane_limit_resume.mjs — a lane run paused by a usage limit stays
// registered while its turn is still closing, and resumes at the lift exactly
// like a run of the main checkout
// ============================================================================
//
// User decision (2026-11-24), « ok » to: « Reprendre automatiquement à la levée
// de la limite les tâches des couloirs, comme celles de la copie principale, au
// lieu de les clore « sans intégration ». »
//
// The engine saves the run « paused » and registers it for a retry BEFORE
// dispatch.mjs marks the lane « input » (finishLane, at the very end of the
// turn). In between, the lane's task is still « running », owned by the live
// turn. A sweep passing then (server 60 s sweep, or any other turn ending: a
// limit stops several turns at once) must neither drop nor relaunch the run.
//
//   node scripts/_test_lane_limit_resume.mjs
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { holdForRetry, readRetries, sweepRetries } from './infra-retry.mjs';
import { holdTask, laneFiles } from './lanes.mjs';

test('a sweep passing while the limit-paused lane turn is closing keeps the run, which resumes at the lift', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lane-limit-resume-'));
  const logs = path.join(root, 'logs');
  // The lane's turn, still alive while it closes.
  const turn = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj, null, 2)); };
    const MAIN = 'p-20261124T113441-aaaaaa';
    const LANE = 'p-20261124T113441-bbbbbb';
    const project = { name: 'demo' };
    const task = 't-20261124T113441-cf1768c3';
    const pausedRun = (id, lane) => writeJson(path.join(logs, 'runs', id, 'run.json'),
      { id, project: id === MAIN ? 'main' : 'demo', status: 'paused', pausedLimit: 'infra', ...(lane ? { lane } : {}) });

    pausedRun(MAIN, null);
    pausedRun(LANE, { k: 1, task, branch: `lane/1/${task}`, integration: 'dev' });
    const files = laneFiles(logs, project.name, 1);
    writeJson(files.task, { task, state: 'running', pid: turn.pid, branch: `lane/1/${task}`, integration: 'dev' });
    writeJson(files.lock, { pid: turn.pid, turn: task });

    const now = Date.parse('2026-11-24T13:42:00Z');
    const until = '2026-11-24T15:00:00.000Z';
    holdForRetry(logs, { run: MAIN, project: 'main', cause: 'limit', step: 'vert', until, now });
    holdForRetry(logs, { run: LANE, project: 'demo', cause: 'limit', step: 'vert', until, now });

    const launched = [];
    const sweep = (at) => sweepRetries({ root, logsDir: logs, now: at, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });
    const registered = () => readRetries(logs).map((e) => e.run).sort();

    // 1. Another turn ends right after the pause: the lane turn has not closed yet.
    const early = sweep(now + 500);
    assert.deepEqual(early.dropped, [], 'a lane run whose turn is still closing is not « released »: never dropped');
    assert.deepEqual(registered(), [MAIN, LANE], 'both runs stay registered, lane and main checkout alike');
    assert.deepEqual(launched, [], 'nothing is relaunched before the reset');

    // 2. The turn closes: dispatch.mjs keeps the lane for the relaunch.
    holdTask({ logsDir: logs, project, k: 1 });
    turn.kill();
    fs.rmSync(files.lock, { force: true });

    // 3. The limit is lifted: the lane run restarts by itself, like the main one.
    sweep(Date.parse(until) + 120_000);
    assert.deepEqual([...launched].sort(), [MAIN, LANE], 'the lane run is relaunched at the lift, like the main checkout run');
  } finally {
    turn.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
