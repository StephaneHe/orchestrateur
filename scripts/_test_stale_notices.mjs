#!/usr/bin/env node
// ============================================================================
// scripts/_test_stale_notices.mjs — a notice whose object is closed, or that
// asks nothing of the user, is not in the user's thread.
// ============================================================================
// User request (2026-12-02), verbatim: « Fais en sorte que je ne vois pas les
// messages dont je n'ai pas besoin ou qui sont out of date ».
// Triggering case: the pipeline-limit notice of run p-20261124T133856-86833f
// (« ⏸ Limite atteinte … (tranché par : chef) … votre décision est attendue »)
// was still shown although that run is abandoned since 24/11 and its work was
// redone and delivered.
//
// Contract of GET /api/conductor-chat (shared by the dashboard and the app):
//   1. a pause notice (pipeline-limit, pipeline-chef-pause) naming a run that is
//      closed (abandoned / done / failed) or resumed (running) is served flagged `service: true`, and so is
//      the ordinary pause of source pipeline (« ⏸ » first); the same notice of a run
//      still paused stays, and so does a closed run's result report (source pipeline:
//      it tells the user the outcome); of several pause notices of one run only the
//      last stays (the earlier ones were answered);
//   2. a process pause settled by the chef (« tranché par : chef ») asks nothing
//      of the user: flagged `service: true` even for an open run;
//   3. two copies of one event (same run, same text) show once;
//   4. nothing is deleted: flagged messages are still served, the log is intact.
// Runs the shipped server.js on a private instance (own port, fixtures).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startSandbox } from './_regression_sandbox.mjs';

const CLOSED_RUN = 'p-20261124T133856-86833f';
const OPEN_RUN = 'p-20261202T060000-aaaaaa';
const CHEF_RUN = 'p-20261202T061500-bbbbbb';
const RESUMED_RUN = 'p-20261202T063500-dddddd';
const PAUSE_RUN = 'p-20261202T062500-cccccc';
// Undated pause the server's orphan sweep must close: proves a sweep has read the fixtures.
const SENTINEL_RUN = 'p-20261202T064500-eeeeee';

// The server's orphan sweep runs often, so that it has always seen the fixtures before
// the thread is read, on a fast machine as on a loaded one.
process.env.ORCH_ORPHAN_SWEEP_MS = '500';

test('stale or no-decision notices stay out of the user thread, without being deleted', async (t) => {
  const sb = await startSandbox({ worktree: true }, 'stale-notices');
  try {
    const runsDir = path.join(sb.root, 'logs', 'runs');
    // As the engine writes them: dated, and held by a live process while running. Without
    // that, the orphan sweep rightly pauses the running run and closes the paused ones.
    const mkRun = (id, status, extra = { updatedAt: new Date().toISOString(), pid: status === 'running' ? process.pid : null }) => {
      fs.mkdirSync(path.join(runsDir, id), { recursive: true });
      fs.writeFileSync(path.join(runsDir, id, 'run.json'), JSON.stringify({ run: id, project: 'alpha', pipeline: 'dev', status, ...extra }));
    };
    mkRun(CLOSED_RUN, 'abandoned');
    mkRun(OPEN_RUN, 'paused');
    mkRun(CHEF_RUN, 'paused');
    mkRun(PAUSE_RUN, 'paused');
    mkRun(RESUMED_RUN, 'running');
    mkRun(SENTINEL_RUN, 'paused', {});
    const sentinel = path.join(runsDir, SENTINEL_RUN, 'run.json');
    const swept = () => { try { return JSON.parse(fs.readFileSync(sentinel, 'utf8')).status === 'abandoned'; } catch { return false; } };
    for (const end = Date.now() + 60_000; !swept(); await new Promise(r => setTimeout(r, 100))) {
      assert.ok(Date.now() < end, 'the orphan sweep never read the fixtures');
    }

    const now = () => new Date().toISOString();
    const limitText = (run, mark, by) => `[PIPELINE — alpha — ${run}] ⏸ Limite atteinte — alpha : 1 item(s) mis de côté, 0 livré(s) … ITEMS_SET_ASIDE … ${by ? `(tranché par : ${by}) ` : ''}${mark} ⏸ alpha — travail en pause, votre décision est attendue.`;
    const prompt = (source, text) => ({ type: 'user_prompt', source, text, timestamp: now() });
    const lines = [
      prompt('pipeline-limit', limitText(CLOSED_RUN, 'STALE-CLOSED-RUN', 'chef')),
      prompt('pipeline-limit', limitText(OPEN_RUN, 'STALE-KEEP-OPEN-RUN', null)),
      prompt('pipeline-chef-pause', limitText(CHEF_RUN, 'STALE-BY-CHEF', 'chef')),
      prompt('pipeline', `[PIPELINE — alpha — ${CLOSED_RUN}] ✓ STALE-KEEP-CLOSED-RESULT terminé.`),
      prompt('pipeline-limit', limitText(OPEN_RUN, 'STALE-KEEP-OPEN-RUN-DUP', null)),
    ];
    // Ordinary pauses (source pipeline): of a closed run, and an answered first pause.
    const pauseText = (run, mark) => `[PIPELINE — alpha — ${run}] ⏸ **alpha — travail en pause, votre décision est attendue.** ${mark}`;
    lines.push(
      prompt('pipeline', pauseText(CLOSED_RUN, 'STALE-ORDINARY-CLOSED')),
      prompt('pipeline', pauseText(RESUMED_RUN, 'STALE-ANSWERED-RESUMED')),
      prompt('pipeline', pauseText(PAUSE_RUN, 'STALE-ORDINARY-FIRST')),
      prompt('pipeline', pauseText(PAUSE_RUN, 'STALE-KEEP-ORDINARY-LAST')),
    );
    // Same event written twice (same run, same text).
    const dup = prompt('pipeline', `[PIPELINE — alpha — ${OPEN_RUN}] ✓ STALE-DUP-EVENT livré.`);
    lines.push(dup, { ...dup, timestamp: now() });

    // Messages the user typed twice through a shortcut are not notices: both stay.
    lines.push(prompt('shortcut→gamma', 'STALE-KEEP-SHORTCUT continue'), prompt('shortcut→gamma', 'STALE-KEEP-SHORTCUT continue'));

    const chefLog = path.join(sb.root, 'logs', 'chef.jsonl');
    fs.appendFileSync(chefLog, '\n' + lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    const logBefore = fs.readFileSync(chefLog, 'utf8');

    const res = await fetch(`${sb.url}/api/conductor-chat?n=200`, { headers: { 'X-Orchestrator-Token': sb.token } });
    assert.equal(res.status, 200);
    const msgs = await res.json();
    const textOf = (m) => [m.text, m.summary, m.machine?.summary, m.machine?.reply].filter(Boolean).join('\n');
    const shown = msgs.filter(m => !m.service).map(textOf);
    const count = (mark, list = shown) => list.filter(x => x.includes(mark)).length;

    await t.test('1. a notice of a closed run is not shown, the one of an open run is', () => {
      assert.equal(count('STALE-CLOSED-RUN'), 0, 'limit notice of the abandoned run is shown');
      assert.equal(count('STALE-KEEP-CLOSED-RESULT'), 1, 'the result report of a closed run is an outcome: it stays');
      assert.ok(count('STALE-KEEP-OPEN-RUN') >= 1, 'limit notice of a run still paused must stay');
    });

    await t.test('1b. ordinary pauses: closed run and answered pause are not shown, the last one is', () => {
      assert.equal(count('STALE-ORDINARY-CLOSED'), 0);
      assert.equal(count('STALE-ORDINARY-FIRST'), 0);
      assert.equal(count('STALE-ANSWERED-RESUMED'), 0, 'the last pause of a run that was resumed on its answer is answered too');
      assert.equal(count('STALE-KEEP-ORDINARY-LAST'), 1);
    });

    await t.test('2. a pause settled by the chef asks nothing of the user', () => {
      assert.equal(count('STALE-BY-CHEF'), 0);
    });

    await t.test('3. one event written twice shows once', () => {
      assert.equal(count('STALE-DUP-EVENT'), 1);
    });

    await t.test('3b. a message typed twice by the user is never merged', () => {
      assert.equal(count('STALE-KEEP-SHORTCUT'), 2);
    });

    await t.test('4. nothing is deleted', () => {
      const hidden = msgs.filter(m => m.service).map(textOf);
      for (const mark of ['STALE-CLOSED-RUN', 'STALE-BY-CHEF', 'STALE-ORDINARY-CLOSED', 'STALE-ORDINARY-FIRST', 'STALE-ANSWERED-RESUMED']) {
        assert.ok(count(mark, hidden) >= 1, `${mark} still served, flagged as a service message`);
      }
      assert.ok(fs.readFileSync(chefLog, 'utf8').startsWith(logBefore), 'the chef log is not rewritten');
    });
  } finally {
    await sb.stop();
  }
});
