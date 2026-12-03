#!/usr/bin/env node
// ============================================================================
// scripts/_test_session_thresholds.mjs — fresh sessions instead of endless ones
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions
// interminables, pour toute la flotte et pour la session du chef » (measured:
// 19 resumes of a cold cache (> 1 h) rewrote 1.18 M tokens).
//
// Protected here (item 1): the PURE decision of context-policy.mjs, with its
// default thresholds and their priorities:
//   - a continuation starts fresh when its size is over 150 000 tokens, or when
//     it is at least 80 000 tokens and its last model call is more than 3 600 s old;
//   - it is resumed at exactly 3 600 s, at 79 999 tokens, at exactly 150 000
//     tokens, and when the timestamp is missing, invalid or in the future;
//   - --new-session always wins; --resume-session skips the idle rule but not
//     the size ceiling, and the exception is recorded in the decision.
//
//   node scripts/_test_session_thresholds.mjs
// ============================================================================

import * as CP from './context-policy.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const ago = (s) => new Date(NOW - s * 1000).toISOString();
// A continuation: the musician waits for the answer to its own question.
const d = (o) => CP.sessionDecision({ hasSession: true, state: 'input', source: 'chef', now: NOW, ...o });

console.log('── Seuils par défaut');
ok(CP.SESSION_MAX_IDLE_SECONDS_DEFAULT === 3600 && CP.SESSION_IDLE_MIN_TOKENS_DEFAULT === 80_000 && CP.CONTEXT_MAX_TOKENS_DEFAULT === 150_000,
  'défauts : 3 600 s, 80 000 tokens, 150 000 tokens');

console.log('── Inactivité (grosse continuation)');
{
  const idle = d({ contextTokens: 100_000, lastCallAt: ago(3601) });
  ok(!idle.resume && idle.regenerate, '100 000 tokens, 3 601 s : session neuve, contexte régénéré', JSON.stringify(idle));
  ok(/inactiv/i.test(idle.reason) && idle.cause === 'idle', 'le motif est l’inactivité', JSON.stringify(idle));
  ok(d({ contextTokens: 100_000, lastCallAt: ago(3600) }).resume, '3 600 s pile : reprise');
  ok(d({ contextTokens: 79_999, lastCallAt: ago(7200) }).resume, '79 999 tokens, 2 h : reprise');
  const min = d({ contextTokens: 80_000, lastCallAt: ago(3601) });
  ok(!min.resume && min.regenerate && min.cause === 'idle', '80 000 tokens pile, 3 601 s : session neuve', JSON.stringify(min));
}

console.log('── Plafond de taille');
{
  const big = d({ contextTokens: 150_001, lastCallAt: ago(10) });
  ok(!big.resume && big.regenerate && big.cause === 'size', '150 001 tokens, récente : session neuve (taille)', JSON.stringify(big));
  ok(d({ contextTokens: 150_000, lastCallAt: ago(10) }).resume, '150 000 tokens pile, récente : reprise');
  const both = d({ contextTokens: 200_000, lastCallAt: ago(7200) });
  ok(!both.resume && both.cause === 'size', 'taille et inactivité : la taille est le motif principal', JSON.stringify(both));
}

console.log('── Horodatage inutilisable');
for (const [label, ts] of [['absent', undefined], ['null', null], ['invalide', 'pas une date'], ['futur', new Date(NOW + 60_000).toISOString()]]) {
  ok(d({ contextTokens: 100_000, lastCallAt: ts }).resume, `horodatage ${label} : âge inconnu, reprise`);
}
ok(d({ contextTokens: null, lastCallAt: ago(7200) }).resume, 'taille inconnue : pas de rotation par l’âge');
ok(!d({ contextTokens: 200_000, lastCallAt: 'invalide' }).resume, 'horodatage invalide mais plafond dépassé : session neuve');

console.log('── Priorités des options');
{
  const n = d({ forceNew: true, contextTokens: 10, lastCallAt: ago(10) });
  ok(!n.resume && !n.regenerate, '--new-session l’emporte (petite session récente)', JSON.stringify(n));
  ok(!d({ forceNew: true, forceResume: true, contextTokens: 10 }).resume, '--new-session l’emporte sur --resume-session');
  const r = d({ forceResume: true, contextTokens: 100_000, lastCallAt: ago(7200) });
  ok(r.resume && r.exception, '--resume-session dispense de l’inactivité, l’exception figure dans la décision', JSON.stringify(r));
  ok(/resume-session/.test(String(r.exception)) && /--resume-session/.test(r.reason), 'l’exception est nommée et expliquée', JSON.stringify(r));
  const rc = d({ forceResume: true, contextTokens: 200_000, lastCallAt: ago(7200) });
  ok(!rc.resume && rc.regenerate && rc.cause === 'size', '--resume-session ne dispense pas du plafond', JSON.stringify(rc));
  ok(!d({ forceResume: true, contextTokens: 100_000, lastCallAt: ago(10) }).exception, 'pas d’exception quand la règle d’inactivité ne s’appliquait pas');
}

console.log('── Une nouvelle tâche reste neuve');
{
  const nt = CP.sessionDecision({ hasSession: true, source: 'chef', now: NOW, contextTokens: 100_000, lastCallAt: ago(7200) });
  ok(!nt.resume && !nt.regenerate, 'nouvelle tâche : session neuve sans régénération (règle existante)', JSON.stringify(nt));
}

console.log(`\n${fail ? '✗' : '✓'} ${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
