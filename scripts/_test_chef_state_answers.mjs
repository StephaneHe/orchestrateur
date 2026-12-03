#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_state_answers.mjs — which open questions of the chef a message closes
// ============================================================================
//
// Protects the user request of 2026-12-03: « Ce qui m'intéresse c'est de ne rien perdre
// quand on compresse » — the chef's automatic « current state » lists the questions still
// open to the user. A user message that answers ONE of two open questions closes only that
// one (decided by the routage.classifier model, here a stand-in; never a keyword rule).
// Nothing else closes a question: a machine prompt (callback, alert, wake-up), an unrelated
// message, the automatic 24 h close, the lone `answeredAt` field of the requests registry.
// A classifier that fails or invents an identifier closes nothing.
//
// On the shipped chef-state.mjs, in a throwaway root (no real log or configuration).
//
//   node scripts/_test_chef_state_answers.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../public/turn-core.js';
import { openQuestionsAfterAnswers } from './chef-state.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 400)}` : ''}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-answers-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } }, history: [],
}));

const Q1 = 'Quel nom pour le module ?\nOption A : alpha\nOption B : bêta';
const Q2 = 'Peut-on déployer en production vendredi ?';
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const jl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const human = (text, at = iso(1000)) => ({ type: 'user_prompt', text, timestamp: at });
const reply = (q, at = iso(2000), extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: `Voilà.\nNEEDS_USER_INPUT: ${q}`, timestamp: at, ...extra });

// Classifier stand-in: the message says which question it answers. It reads the `- <id>: <first
// line of the question>` lines of the prompt and the message, and answers with the ids concerned.
function stand(rules) {
  const calls = [];
  const fn = async (prompt) => {
    calls.push(prompt);
    if (rules === 'fail') return { ok: false, why: 'indisponible' };
    const ids = [...prompt.matchAll(/^- (\S+): (.*)$/gm)].map(m => ({ id: m[1], first: m[2] }));
    const msg = prompt.slice(prompt.lastIndexOf('<<<'));
    const answered = [];
    for (const [needle, firstLine] of rules) if (msg.includes(needle)) answered.push(...ids.filter(x => x.first.startsWith(firstLine)).map(x => x.id));
    return { ok: true, text: JSON.stringify({ answered }) };
  };
  return { fn, calls };
}
const RULES = [['alpha', 'Quel nom pour le module'], ['vendredi', 'Peut-on déployer']];

async function open(events, classifier) {
  fs.writeFileSync(path.join(LOGS, 'chef.jsonl'), jl(events));
  return openQuestionsAfterAnswers({ root: T, logsDir: LOGS, conductor: 'chef', oneShot: classifier.fn });
}

console.log('\n1. a message answering ONE of two open questions closes only that one');
let c = stand(RULES);
let r = await open([human('bonjour'), reply(Q1), reply(Q2), human('alpha pour le module')], c);
ok(r.length === 1 && r[0] === Q2, 'the second question stays, whole', JSON.stringify(r));
ok(c.calls.length === 1, `one classifier call (${c.calls.length})`);
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1), reply(Q2), human('oui pour vendredi')], c);
ok(r.length === 1 && r[0] === Q1, 'the other way round: the first question (multi-line) stays whole', JSON.stringify(r));
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1), reply(Q2), human('alpha, et vendredi aussi')], c);
ok(r.length === 0, 'a message answering both closes both', JSON.stringify(r));

console.log('\n2. nothing else closes a question');
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1), reply(Q2),
  { type: 'user_prompt', text: '[CALLBACK_WAKE n=1] M a fini : alpha vendredi', source: 'wake', timestamp: iso(500) },
  { type: 'user_prompt', text: '[ALERTE n=3] alpha vendredi', source: 'supervision', timestamp: iso(400) },
  { type: 'user_prompt', text: 'rapport du musicien', callback: 'chef', source: 'chef', timestamp: iso(300) }], c);
ok(r.length === 2, 'machine prompts (wake-up, alert, callback) close nothing', JSON.stringify(r));
ok(c.calls.length === 0, 'and are not even submitted to the classifier');
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1), reply(Q2), human('il fait beau aujourd\'hui')], c);
ok(r.length === 2, 'an unrelated message closes nothing', JSON.stringify(r));
c = stand(RULES);
const old = 3 * 24 * 3600 * 1000;
r = await open([human('bonjour', iso(old)), reply(Q1, iso(old - 1000)), reply(Q2, iso(old - 2000))], c);
ok(r.length === 2, 'two days later (the registry closes at 24 h): both still open', JSON.stringify(r));
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1, iso(2000), { question: { answeredAt: iso(10) } }), reply(Q2, iso(1500), { answeredAt: iso(10) })], c);
ok(r.length === 2, 'the lone answeredAt field closes nothing', JSON.stringify(r));
c = stand(RULES);
r = await open([human('bonjour'), reply(Q1), reply(Q2)], c);
ok(r.length === 2 && c.calls.length === 0, 'no message after the questions: both open, no call');

console.log('\n3. a classifier that fails or invents an identifier closes nothing');
c = stand('fail');
r = await open([human('bonjour'), reply(Q1), reply(Q2), human('alpha pour le module')], c);
ok(r.length === 2, 'classifier unavailable: both stay open', JSON.stringify(r));
const bad = { calls: [], fn: async () => ({ ok: true, text: JSON.stringify({ answered: ['q99', 'inconnu'] }) }) };
r = await open([human('bonjour'), reply(Q1), reply(Q2), human('alpha pour le module')], bad);
ok(r.length === 2, 'unknown identifiers: both stay open', JSON.stringify(r));

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
