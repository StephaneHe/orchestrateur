#!/usr/bin/env node
// ============================================================================
// scripts/_test_service_messages.mjs — service messages are not in the user's
// thread.
// ============================================================================
// User request (2026-11-26), verbatim: « Je ne veux pas voir les messages de
// service. Il faut ne pas afficher les messages qui ne m'apportent aucune
// information, ou qui n'ont pas besoin de moi ».
//
// Contract of GET /api/conductor-chat (the one rule the dashboard and the app
// share): a message the user must not see is either not served or served with
// `service: true`; the user's thread is every message without that flag.
//   1. a chef turn opened by an internal message ([ALERTE], [CALLBACK_WAKE],
//      [NEEDS_CHEF_INPUT_FROM:…], [RÉCAP REGISTRE], pause notice) shows neither
//      the prompt nor the reply, unless the reply starts with [POUR_UTILISATEUR]
//      (mark removed) or asks NEEDS_USER_INPUT;
//   2. a process card saying no decision of the user is expected is not shown;
//   3. nothing is deleted: the hidden messages are still served, flagged
//      `service: true`, and the chef log is not rewritten.
// Runs the shipped server.js on a private instance (own port, fixtures).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startSandbox } from './_regression_sandbox.mjs';

test('service messages stay out of the user thread, without being deleted', async (t) => {
  const sb = await startSandbox({ worktree: true }, 'service-messages');
  try {
    const chefLog = path.join(sb.root, 'logs', 'chef.jsonl');
    const now = () => new Date().toISOString();
    const lines = [];
    let turn = 0;
    const chefTurn = (prompt, source, reply) => {
      const orch_turn = `t-svc-${++turn}`;
      lines.push(
        { orch_turn, type: 'user_prompt', ...(source ? { source } : {}), text: prompt, timestamp: now() },
        { orch_turn, type: 'assistant', message: { content: [{ type: 'text', text: reply }] } },
        { orch_turn, type: 'result', subtype: 'success', result: reply, num_turns: 1, duration_ms: 10, duration_api_ms: 10 },
      );
    };

    // Internal turns with nothing for the user.
    chefTurn('[ALERTE n=1]\n\n1. SVC-PROMPT-ALERT', 'supervision', 'SVC-REPLY-ALERT noté, rien à faire.');
    chefTurn('[CALLBACK_WAKE lot=1 gen=1]\n— SVC-PROMPT-WAKE ✓', 'wake', 'SVC-REPLY-WAKE rien de neuf.');
    chefTurn('[NEEDS_CHEF_INPUT_FROM:hors-flotte-svc] Le musicien « hors-flotte-svc » te demande une décision :\n\nSVC-PROMPT-QUESTION ?', 'supervision', '[ANSWER] SVC-REPLY-QUESTION découper.');
    chefTurn('[RÉCAP REGISTRE] SVC-PROMPT-RECAP 3 demandes closes d’office.', 'supervision', 'SVC-REPLY-RECAP pris en note.');
    chefTurn('[p-20261126T100000-abc123 · pause 2] ⏳ SVC-PROMPT-PAUSE ta réponse est en file.', 'supervision', 'SVC-REPLY-PAUSE déjà reprise, arrivée après coup.');
    // Internal turns that do carry something for the user.
    chefTurn('[CALLBACK_WAKE lot=2 gen=1]\n— SVC-PROMPT-NEWS ✓', 'wake', '[POUR_UTILISATEUR] SVC-KEEP-NEWS la version est livrée.');
    chefTurn('[ALERTE n=1]\n\n1. SVC-PROMPT-ASK', 'supervision', 'SVC-KEEP-ASK contexte.\nNEEDS_USER_INPUT: Faut-il arrêter ce travail ?');
    // The user's own turn.
    chefTurn('SVC-KEEP-USER où en est-on ?', null, 'SVC-KEEP-ANSWER tout est livré.');

    // Process cards of musicians.
    const card = (text, subtype = 'musician_done', outcome = 'done') => lines.push(
      { type: 'notification', subtype, outcome, source: 'alpha', summary: text, text, timestamp: now() });
    card('[alpha] Tour terminé. ⇄ **alpha — pause de processus, transmise au chef** : aucune décision de votre part n’est attendue. SVC-CARD-TO-CHEF');
    lines.push({ type: 'user_prompt', source: 'pipeline-code-decision', timestamp: now(),
      text: '[PIPELINE — alpha — p-20261126T100000-abc123] ⚙ **alpha — pause de processus tranchée par le programme**, aucune décision attendue. SVC-CARD-BY-CODE' });
    card('[alpha] Tour terminé. SVC-KEEP-CARD v1.2.0 livrée.');
    card('[alpha] Question. SVC-KEEP-CARD-QUESTION quelle base ?', 'musician_question', 'question');

    fs.appendFileSync(chefLog, '\n' + lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    const logBefore = fs.readFileSync(chefLog, 'utf8');

    const res = await fetch(`${sb.url}/api/conductor-chat?n=200`, { headers: { 'X-Orchestrator-Token': sb.token } });
    assert.equal(res.status, 200);
    const msgs = await res.json();
    // Everything a message can put on screen, the folded reply of a supervision line included.
    const textOf = (m) => [m.text, m.summary, m.machine?.summary, m.machine?.reply].filter(Boolean).join('\n');
    const thread = msgs.filter(m => !m.service);
    const shown = thread.map(textOf).join('\n');
    const kept = (mark) => thread.find(m => textOf(m).includes(mark));

    await t.test('1. internal chef turns are shown only when they are for the user', () => {
      const leaked = shown.match(/SVC-(PROMPT|REPLY)-[A-Z]+/g) || [];
      assert.deepEqual([...new Set(leaked)], [], 'internal prompts and empty replies shown to the user');
      const news = kept('SVC-KEEP-NEWS');
      assert.equal(news?.role, 'conductor', 'a reply marked for the user is shown as a chef reply');
      assert.ok(!news.text.includes('[POUR_UTILISATEUR]'), 'without its mark');
      const ask = kept('SVC-KEEP-ASK');
      assert.equal(ask?.role, 'conductor', 'a question to the user is shown');
      assert.equal(ask.question, true);
      assert.ok(kept('SVC-KEEP-USER') && kept('SVC-KEEP-ANSWER'), 'the user’s own turn is untouched');
    });

    await t.test('2. cards saying no decision is expected are not shown', () => {
      assert.deepEqual(shown.match(/SVC-CARD-[A-Z-]+/g) || [], []);
      assert.ok(kept('SVC-KEEP-CARD v1.2.0'), 'a delivery card stays');
      assert.ok(kept('SVC-KEEP-CARD-QUESTION'), 'a question card stays');
    });

    await t.test('3. hidden messages are not deleted', () => {
      const hidden = msgs.filter(m => m.service).map(textOf).join('\n');
      for (const mark of ['SVC-REPLY-ALERT', 'SVC-REPLY-WAKE', 'SVC-REPLY-QUESTION', 'SVC-REPLY-RECAP', 'SVC-REPLY-PAUSE', 'SVC-CARD-TO-CHEF', 'SVC-CARD-BY-CODE']) {
        assert.ok(hidden.includes(mark), `${mark} still served, flagged as a service message`);
      }
      assert.ok(fs.readFileSync(chefLog, 'utf8').startsWith(logBefore), 'the chef log is not rewritten');
    });
  } finally {
    await sb.stop();
  }
});
