#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_answers_never_lost.mjs — every answer of the chef to the
// user is shown; no test suite posts its notices to the production.
// ============================================================================
// User report (2026-12-16), verbatim: « Tu me parles d'une réponse qui ne
// s'appuyait pas sur la recherche en arrière plan, alors que je n'ai eu aucune
// réponse de toi. »
//
// Incident: a background command ended after the chef's answer, so the CLI ran
// a second mini-turn in the same process. The log then holds: answer A, answer
// B, result of A, result of B. The thread only showed B.
//   1. GET /api/conductor-chat (dashboard history and Android app) serves A and
//      B, once each, in order; A answers the user's ticket;
//   2. the live dashboard shows both bubbles.
// Same day: test notices reached the real chef conversation.
//   3. a suite is never left with the production port as its default;
//   4. a throwaway orchestrator root with no port asked for never posts.
// Runs the shipped server.js on a private instance, one headless browser.
//
//   node scripts/_test_chef_answers_never_lost.mjs
// ============================================================================

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import './no-window.cjs'; // no console window for child processes
import { startSandbox } from './_regression_sandbox.mjs';
import { runNode } from './suite-runner.mjs';
import { postNotifyOrSpool } from './notify-spool.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The events of one incident turn, in the order dispatch.mjs wrote them. */
function incidentTurn(mark) {
  const orch_turn = `t-lost-${mark}`;
  const ticket = `m-lost-${mark}`;
  const full = `${mark}-REPONSE-COMPLETE oui, le serveur se bloque encore, pour d'autres raisons.`;
  const short = `${mark}-REPONSE-COURTE la recherche en arrière-plan vient de finir.`;
  const ev = (o) => ({ orch_turn, ...o, timestamp: new Date().toISOString() });
  const init = () => ev({ type: 'system', subtype: 'init', session_id: `s-${mark}`, model: 'fake' });
  const said = (text) => ev({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const result = (text, extra) => ev({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 1, duration_ms: 10, duration_api_ms: 10, session_id: `s-${mark}`, ...extra });
  return {
    ticket, full, short,
    events: [
      ev({ type: 'user_prompt', text: `${mark}-QUESTION les blocages sont-ils encore d'actualité ?`, ticket }),
      init(),
      said(full),
      init(),
      said(short),
      result(full),
      result(short, { origin: { kind: 'task-notification' } }),
    ],
  };
}

const append = (file, events) => fs.appendFileSync(file, '\n' + events.map((e) => JSON.stringify(e)).join('\n') + '\n');

test('every answer of the chef to the user is shown, even followed by another in the same turn', async (t) => {
  const sb = await startSandbox({ worktree: true }, 'answers-never-lost');
  let handle = null;
  try {
    const chefLog = path.join(sb.root, 'logs', 'chef.jsonl');

    await t.test('1. the thread API (dashboard history, Android app) serves both answers', async () => {
      const turn = incidentTurn('API');
      append(chefLog, turn.events);
      const res = await fetch(`${sb.url}/api/conductor-chat?n=200`, { headers: { 'X-Orchestrator-Token': sb.token } });
      assert.equal(res.status, 200);
      const shown = (await res.json()).filter((m) => m.role === 'conductor' && !m.service && m.text.startsWith('API-'));
      assert.deepEqual(shown.map((m) => m.text), [turn.full, turn.short], 'chef answers served, once each, in order');
      assert.equal(shown[0].answersTicket, turn.ticket, 'the full answer answers the user’s message');
    });

    await t.test('2. the live dashboard shows both answers', async () => {
      const { chromium } = await import('playwright-core');
      const { launchHeadless } = await import('./headless-browser.mjs');
      handle = await launchHeadless(chromium, { channel: 'msedge' });
      const ctx = await handle.browser.newContext({ locale: 'fr-FR' });
      try {
        const page = await ctx.newPage();
        await page.goto(`${sb.url}/?token=${sb.token}`);
        await page.locator('.brand').waitFor();
        // History loaded (test 1 wrote it) and the live stream settled.
        await page.locator('#cv-scroll .cv-bubble', { hasText: 'API-QUESTION' }).first().waitFor({ timeout: 30_000 });
        await sleep(3000);
        const turn = incidentTurn('LIVE');
        for (const e of turn.events) { append(chefLog, [e]); await sleep(400); }
        const bubbles = page.locator('#cv-scroll .cv-bubble.is-conductor');
        await bubbles.filter({ hasText: 'LIVE-REPONSE-COURTE' }).first().waitFor({ timeout: 30_000 });
        await sleep(1500);
        assert.equal(await bubbles.filter({ hasText: 'LIVE-REPONSE-COMPLETE' }).count(), 1, 'the full answer has its own bubble');
        assert.equal(await bubbles.filter({ hasText: 'LIVE-REPONSE-COURTE' }).count(), 1, 'the follow-up is shown once');
      } finally { await ctx.close(); }
    });
  } finally {
    if (handle) await handle.close();
    await sb.stop();
  }
});

test('a suite run by the regression is never left with the production port by default', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-suite-port-'));
  const saved = process.env.ORCH_PORT;
  delete process.env.ORCH_PORT;
  try {
    const probe = path.join(dir, 'probe.mjs');
    fs.writeFileSync(probe, 'console.log(`PORT=${process.env.ORCH_PORT || "none"}`);\n');
    const r = await runNode(probe, dir, 60_000);
    const port = r.out.match(/PORT=(\S+)/)?.[1];
    assert.match(String(port), /^\d+$/, `a suite starts with no port set: its notices go to the production (got ${port})`);
    assert.notEqual(port, '7777');
  } finally {
    if (saved !== undefined) process.env.ORCH_PORT = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a throwaway root with no port asked for never posts its notice', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-notify-root-'));
  const saved = process.env.ORCH_PORT;
  delete process.env.ORCH_PORT;
  const realRequest = http.request;
  const posted = [];
  // Nothing leaves this process, whatever the code under test does.
  http.request = (opts) => { posted.push(opts.port); throw new Error('network blocked by the test'); };
  try {
    const r = await Promise.resolve()
      .then(() => postNotifyOrSpool({ root, payload: { project: 'chef', text: 'test notice', source: 'pipeline-limit' } }))
      .catch((e) => ({ delivered: false, spooled: false, why: e.message }));
    assert.deepEqual(posted, [], 'the notice was posted to a port nobody asked for');
    assert.equal(r.spooled, true, 'kept in the throwaway root');
  } finally {
    http.request = realRequest;
    if (saved !== undefined) process.env.ORCH_PORT = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
