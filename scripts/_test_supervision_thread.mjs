#!/usr/bin/env node
// ============================================================================
// scripts/_test_supervision_thread.mjs — server → chef messages are not the
// user's (0.188.0).
// ============================================================================
// User request (2026-11-19), verbatim: « Je ne pense pas que je devrais voir ce
// genre de message ([ALERTE n=1] ...) ».
//
// This suite protects:
//   1. an alert of a TARGETED regression run is not raised while the musician
//      that launched it (or owns the checkout, lanes included) is still in a
//      turn, nor once a later run started; it is raised after the turn if
//      nothing took over; full runs keep their circuit;
//   2. the alert prompt tells the chef its reply stays folded unless marked;
//   3. TurnCore.machinePrompt recognises every server → chef message (source
//      `supervision` / `wake`, or the fixed prefixes of older lines) and never
//      a message typed by the user, a musician report or an @shortcut;
//   4. TurnCore.chefReplyShown folds a « nothing to do » reply to an alert and
//      keeps a question, a reply marked for the user and a turn that launched
//      tasks; since 0.222.0 a decision for a musician and a wake-up report are
//      folded too unless marked (user request of 2026-11-26, service messages);
//   5. the server sends every server → chef message with the `supervision`
//      source (alerts, musician questions, unapplied pause answers) — read in
//      the shipped server.js.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import '../public/turn-core.js';
import { regressionAlerts, targetedHandledByMusician, buildAlertPrompt, SUPERVISION_SOURCE, FOR_USER_MARK } from './chef-alerts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TC = globalThis.TurnCore;
let n = 0;
const ok = (label) => { n++; console.log(`  ✓ ${label}`); };

// ── 1. targeted runs handled by the musician ────────────────────────────────
console.log('1. non-régression ciblée pendant un tour vivant');
const since = '2026-11-19T00:00:00.000Z';
const run = (over = {}) => ({ id: 'r-1', status: 'ko', mode: 'targeted', startedAt: '2026-11-19T10:00:00Z', endedAt: '2026-11-19T10:05:00Z', ko: ['suite:x'], launcher: { by: 'tour', project: 'alpha' }, ...over });
const reader = (recent, running = []) => () => ({ recent, running });
const dirs = [{ project: 'alpha', dir: 'x', lane: 0 }];
const busyAlpha = (p) => (p === 'alpha' ? { state: 'live', sinceMs: 60_000 } : null);
const idle = () => null;

assert.equal(regressionAlerts({ dirs, since, busy: busyAlpha, read: reader([run()]) }).length, 0);
ok('ciblée KO, musicien qui l’a lancée encore en tour → aucune alerte');
assert.equal(regressionAlerts({ dirs, since, busy: busyAlpha, read: reader([run({ status: 'interrupted' })]) }).length, 0);
ok('ciblée interrompue pendant le tour → aucune alerte');
assert.equal(regressionAlerts({ dirs, since, busy: idle, read: reader([run()]) }).length, 1);
ok('tour fini, rien n’a repris → alerte');
const later = run({ id: 'r-2', status: 'running', startedAt: '2026-11-19T10:06:00Z', endedAt: null });
assert.equal(regressionAlerts({ dirs, since, busy: idle, read: reader([run()], [later]) }).length, 0);
ok('une relance a démarré après → la ciblée est remplacée, aucune alerte');
const scriptRun = run({ launcher: { by: 'script' } });
assert.equal(regressionAlerts({ dirs, since, busy: busyAlpha, read: reader([scriptRun]) }).length, 0);
ok('ciblée hors tour, copie du musicien en tour (couloir) → aucune alerte');
assert.equal(regressionAlerts({ dirs, since, busy: busyAlpha, read: reader([run({ mode: 'full' })]) }).length, 1);
ok('complète KO pendant un tour → alerte (circuit inchangé)');
assert.equal(targetedHandledByMusician({ run: run({ mode: 'perimeter' }), project: 'alpha', busy: busyAlpha }), false);
ok('par périmètre : jamais retenue');

// ── 2. alert prompt ─────────────────────────────────────────────────────────
console.log('2. consigne de l’alerte');
const prompt = buildAlertPrompt([{ kind: 'regression', project: 'alpha', run: run({ mode: 'full' }), handling: [] }]);
assert.ok(prompt.startsWith('[ALERTE n=1]'));
assert.ok(prompt.includes(FOR_USER_MARK) && prompt.includes('pas montré à l’utilisateur'));
ok('le chef sait que sa réponse reste rangée, sauf marque [POUR_UTILISATEUR]');
assert.equal(FOR_USER_MARK, TC.FOR_USER_MARK);
assert.equal(SUPERVISION_SOURCE, TC.SUPERVISION_SOURCE);
ok('même marque et même source côté serveur et client');

// ── 3. machinePrompt ────────────────────────────────────────────────────────
console.log('3. reconnaissance des messages machine');
const up = (text, source) => ({ type: 'user_prompt', text, ...(source ? { source } : {}) });
const alertText = prompt;
let m = TC.machinePrompt(up(alertText, 'supervision'));
assert.equal(m.kind, 'alerte');
assert.match(m.summary, /Non-régression terminée KO — alpha/);
ok('alerte sourcée → « alerte », résumé = l’événement');
assert.equal(TC.machinePrompt(up(alertText)).kind, 'alerte');
ok('alerte d’un ancien journal (sans source) → « alerte »');
m = TC.machinePrompt(up('[NEEDS_CHEF_INPUT_FROM:beta] Le musicien « beta » te demande une décision :\n\nQuelle base ?', 'supervision'));
assert.equal(m.kind, 'question');
assert.equal(m.summary, 'beta : Quelle base ?');
ok('question d’un musicien → « question », musicien nommé');
assert.equal(TC.machinePrompt(up('[p-20261119T100000-abc123 · pause 2] ⏳ Ta réponse à la pause…', 'supervision')).kind, 'pause');
ok('avis de réponse en file → « pause »');
assert.equal(TC.machinePrompt(up('[CALLBACK_WAKE lot=1 gen=1]\n— alpha ✓', 'wake')).kind, 'reveil');
assert.equal(TC.machinePrompt(up('[REPRISE]\n[ALERTE n=2]\n1. x')).kind, 'alerte');
ok('réveil et reprise reconnus');
for (const [text, source, why] of [
  ['Peux-tu relancer alpha ?', null, 'message tapé'],
  ['[ALERTE n=1] (copié par l’utilisateur)', 'shortcut→alpha', '@raccourci'],
  ['[alpha] Tour terminé.', 'alpha', 'rapport d’un musicien'],
  ['Je ne pense pas que je devrais voir ce genre de message ([ALERTE n=1] ...)', null, 'citation au milieu du texte'],
]) {
  assert.equal(TC.machinePrompt(up(text, source)), null, why);
}
ok('message de l’utilisateur, raccourci, rapport de musicien, citation → jamais « machine »');
assert.equal(TC.machinePrompt({ type: 'assistant' }), null);

// ── 4. chefReplyShown ───────────────────────────────────────────────────────
console.log('4. réponse du chef à une alerte');
assert.equal(TC.chefReplyShown('Noté : alpha est en tour, rien à faire.', { kind: 'alerte' }), false);
ok('« rien à faire » → rangée avec l’alerte');
assert.equal(TC.chefReplyShown(`${FOR_USER_MARK} J’ai relancé la suite de beta.`, { kind: 'alerte' }), true);
assert.equal(TC.stripForUserMark(`${FOR_USER_MARK} J’ai relancé.`), 'J’ai relancé.');
ok('marquée pour l’utilisateur → affichée, sans la marque');
assert.equal(TC.chefReplyShown('Contexte.\nNEEDS_USER_INPUT: Faut-il arrêter beta ?', { kind: 'alerte' }), true);
ok('question pour l’utilisateur → affichée');
assert.equal(TC.chefReplyShown('Relancé.', { kind: 'alerte', launched: true }), true);
ok('tour qui a lancé une tâche → affichée');
// 0.222.0, user (2026-11-26): « Je ne veux pas voir les messages de service. Il faut ne pas
// afficher les messages qui ne m'apportent aucune information, ou qui n'ont pas besoin de moi »:
// a decision for a musician and a wake-up report are folded too, unless marked for the user
// (scripts/_test_service_messages.mjs protects the whole thread).
assert.equal(TC.chefReplyShown('[ANSWER] base A', { kind: 'question' }), false);
assert.equal(TC.chefReplyShown('point : terminé', { kind: 'reveil' }), false);
assert.equal(TC.chefReplyShown(`${FOR_USER_MARK} point : v1.2 livrée`, { kind: 'reveil' }), true);
assert.equal(TC.chefReplyShown('point.\nNEEDS_USER_INPUT: on livre ?', { kind: 'question' }), true);
assert.equal(TC.chefReplyShown('ok', { kind: null }), true);
ok('décision pour un musicien, rapport de réveil → rangés sauf marque ou question ; tour ordinaire → affiché');
assert.equal(TC.chefReplyShown('Rien à faire.', { kind: 'pause' }), false);
ok('avis de réponse en file : réponse rangée');

// ── 5. the shipped server sends machine messages with the source ───────────
console.log('5. source des messages du serveur au chef');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
// Each ticket literal: from `poolEnqueue({` to its closing `})` (balanced braces).
const enqueues = [...server.matchAll(/poolEnqueue\(\{/g)].map(x => {
  let depth = 0, i = x.index + 'poolEnqueue('.length;
  for (; i < server.length; i++) { if (server[i] === '{') depth++; else if (server[i] === '}' && --depth === 0) break; }
  return server.slice(x.index, i + 1);
});
const machineCalls = enqueues.filter(b => /alerte-chef|relais-vers-chef/.test(b));
assert.ok(machineCalls.length >= 4, `appels trouvés : ${machineCalls.length}`);
for (const b of machineCalls) assert.match(b, /source: ChefAlerts\.SUPERVISION_SOURCE/, b.slice(0, 120));
ok(`${machineCalls.length} mises en file du serveur au chef portent la source « supervision »`);
assert.match(server, /globalThis\.TurnCore\.machinePrompt\(ev\)/);
assert.match(server, /globalThis\.TurnCore\.chefReplyShown\(/);
ok('le fil du chef servi applique les deux règles');

console.log(`\n${n} contrôles OK`);
