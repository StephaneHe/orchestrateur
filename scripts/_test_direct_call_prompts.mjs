#!/usr/bin/env node
// ============================================================================
// scripts/_test_direct_call_prompts.mjs — placement prompts of the cases whose
// model is called directly (0.174.0)
// ============================================================================
//
// User decision (2026-11-09): « B. Les faire passer par le même branchement que
// les autres étapes, si ca ne gene pas leur execution, ou leur objectif ».
// Cases: routage.classifier, routage.chef, kg.extraire, kg.juger — all four
// examined, none hindered, all four connected. For each one:
//   - the placement prompt reaches the model, in the same delimited block as a
//     pipeline step (slotPromptBlock), after the call's own contract;
//   - the answer is still read correctly by the code;
//   - an empty prompt changes nothing (prompt sent byte for byte as before);
//   - the trace (same shape as pipeline_step_start.slotPrompts) is kept.
// The Models page keeps its prompt button on these cases (none is excluded) and
// no suggestion is hidden.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as SP from './slot-prompts.mjs';
import { classifyTask, chooseOption, routingTaskPrompt, classifierChoices } from './pipeline-classify.mjs';
import { runChefTurn, chefPrompt, writeShadow } from './chef-turn.mjs';
import * as KG from './kg.mjs';
import { corpusCopy } from '../tests/kg-corpus/fixture.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(REPO, 'tests', 'fake_claude', 'fake_claude.mjs');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-prompts-'));
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1500)}` : ''}`); };
const section = (s) => console.log(`\n${s}`);
const MARK = '--- PROMPT DE L’EMPLACEMENT';
const newRoot = (name, routing) => {
  const r = path.join(T, name);
  fs.mkdirSync(path.join(r, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(r, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, ...routing }));
  fs.writeFileSync(path.join(r, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'chef', path: r }, { name: 'alpha', path: path.join(T, 'alpha') }] }));
  return r;
};
const withPrompt = (slot, text, extra = {}) => ({ ...extra, slotPrompts: { [slot]: { principal: { text, at: '2026-11-09T10:00:00Z', by: 'test', model: null } } } });

try {
  section('0. Les quatre cases sont déclarées à appel direct et branchées');
  ok(['routage.classifier', 'routage.chef', 'kg.extraire', 'kg.juger'].every(s => SP.DIRECT_CALL_SLOTS.includes(s)) && SP.DIRECT_CALL_SLOTS.length === 4, 'DIRECT_CALL_SLOTS = les 4 cases');
  const d0 = SP.directCallPrompt({}, 'kg.juger');
  ok(d0.block === '' && d0.trace.length === 0, 'sans prompt : bloc vide, aucune trace');
  const d1 = SP.directCallPrompt(withPrompt('kg.juger', 'Sois prudent.'), 'kg.juger', { model: 'anthropic:claude-sonnet-5-5' });
  ok(d1.block === SP.slotPromptBlock({ slot: 'kg.juger', position: 'principal', text: 'Sois prudent.', model: 'anthropic:claude-sonnet-5-5' }), 'même bloc délimité qu’une étape de pipeline', d1.block);
  ok(d1.trace.length === 1 && d1.trace[0].position === 'principal' && d1.trace[0].text === 'Sois prudent.' && d1.trace[0].model === 'anthropic:claude-sonnet-5-5', 'trace de même forme (position, case, model, texte)', JSON.stringify(d1.trace));
  const dual = SP.directCallPrompt({ assignments: { 'kg.juger': { provider: 'anthropic', model: 'a', second: { provider: 'anthropic', model: 'b' } } },
    slotPrompts: { 'kg.juger': { second: { text: 'pour le second' }, relecture: { text: 'pour la relecture' } } } }, 'kg.juger');
  ok(dual.block === '', 'appel direct = un seul model : les prompts « second » et « relecture » ne sont jamais envoyés');

  section('1. routage.classifier : le prompt arrive, le JSON reste lu, vide = inchangé');
  {
    const assign = { 'routage.classifier': { provider: 'anthropic', model: 'claude-sonnet-5-5' } };
    const task = { projet: 'alpha', demande: 'Corrige le calcul de la TVA dans la facture.' };
    const answer = JSON.stringify({ pipeline: 'dev', mode: 'leger', nature: 'bugfix', raison: 'correction' });
    const sent = [];
    const oneShot = async (p) => { sent.push(p); return { ok: true, text: `Voici : ${answer}` }; };
    const R0 = newRoot('cls-empty', { assignments: assign });
    const r0 = await classifyTask({ root: R0, logsDir: path.join(R0, 'logs'), task, oneShot });
    const base = routingTaskPrompt(task, {}, classifierChoices(R0, {}));
    ok(r0.pipeline === 'dev' && sent[0] === base && !sent[0].includes(MARK), 'sans prompt : prompt envoyé identique à avant', sent[0]?.slice(-300));
    const R1 = newRoot('cls-prompt', { assignments: assign, ...withPrompt('routage.classifier', 'Une correction de calcul est toujours un bugfix.') });
    sent.length = 0;
    const r1 = await classifyTask({ root: R1, logsDir: path.join(R1, 'logs'), task, oneShot });
    ok(sent[0].startsWith(base) && sent[0].includes(MARK) && sent[0].includes('Une correction de calcul est toujours un bugfix.') && sent[0].includes('(case routage.classifier)'), 'le prompt de l’emplacement arrive au model, après la demande', sent[0].slice(-500));
    ok(r1.pipeline === 'dev' && r1.mode === 'leger' && r1.kind === 'bugfix', 'la réponse JSON reste lue correctement', JSON.stringify(r1));
    const log = fs.readFileSync(path.join(R1, 'logs', 'pipeline-classify.ndjson'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    ok(log[0].slotPrompts?.[0]?.position === 'principal' && log[0].slotPrompts[0].slot === 'routage.classifier' && log[0].slotPrompts[0].model === 'anthropic:claude-sonnet-5-5', 'trace dans le journal de classement', JSON.stringify(log[0]));
    sent.length = 0;
    const retry = []; let n = 0;
    const flaky = async (p) => { retry.push(p); return ++n === 1 ? { ok: true, text: 'pas du JSON' } : { ok: true, text: '{"choix":"b","raison":"r"}' }; };
    const c = await chooseOption({ root: R1, logsDir: path.join(R1, 'logs'), question: 'Quelle variante ?', request: 'x', options: [{ id: 'a' }, { id: 'b' }], oneShot: flaky });
    ok(c.ok && c.id === 'b' && retry.length === 2 && retry.every(p => p.includes(MARK)), 'choix d’une option : prompt présent au nouvel essai aussi, réponse lue');
  }

  section('2. routage.chef : le prompt arrive, le plan reste extrait et réparé, vide = inchangé');
  {
    const now = new Date('2026-11-09T10:00:00Z');
    const message = 'Ajoute un test unitaire au module de facturation d’alpha.';
    const plan = '{"taches":[{"ref":"a","projet":"alpha","titre":"Test de facturation","demande":"Ajoute un test unitaire au module de facturation."}]}';
    const sent = [];
    const call = async (p) => { sent.push(p); return { ok: true, text: `D’accord, je lance.\n\n\`\`\`plan\n${plan}\n\`\`\``, ms: 1, served: 'claude-sonnet-5-5' }; };
    const classify = async () => ({ pipeline: 'dev', mode: 'leger', kind: 'simple', classifier: 'model:test' });
    const R0 = newRoot('chef-empty', {});
    const o0 = await runChefTurn({ root: R0, logsDir: path.join(R0, 'logs'), message, context: 'CONTEXTE', now, call, classify });
    ok(sent[0] === chefPrompt({ context: 'CONTEXTE', message, now }) && !o0.slotPrompts, 'sans prompt : prompt du chef identique à avant', sent[0]?.slice(-200));
    const R1 = newRoot('chef-prompt', withPrompt('routage.chef', 'Réponds en trois phrases au plus.'));
    sent.length = 0;
    const o1 = await runChefTurn({ root: R1, logsDir: path.join(R1, 'logs'), message, context: 'CONTEXTE', now, call, classify });
    ok(sent[0].startsWith(chefPrompt({ context: 'CONTEXTE', message, now })) && sent[0].includes(MARK) && sent[0].includes('Réponds en trois phrases au plus.') && sent[0].includes('model claude-sonnet-5-5'), 'le prompt de l’emplacement arrive au chef, après le message', sent[0].slice(-400));
    const it = o1.repaired?.items?.find(i => i.kind === 'tache');
    ok(o1.plan && it && it.projet === 'alpha' && it.pipeline === 'dev' && o1.prose.startsWith('D’accord'), 'le plan reste extrait, réparé et classé', JSON.stringify(o1.repaired?.items));
    ok(o1.slotPrompts?.[0]?.slot === 'routage.chef' && o1.slotPrompts[0].text === 'Réponds en trois phrases au plus.', 'trace dans le résultat du tour (journal de l’ombre)', JSON.stringify(o1.slotPrompts));
    const rec = writeShadow(path.join(R1, 'logs'), { at: now.toISOString(), message, result: o1 });
    const line = JSON.parse(fs.readFileSync(path.join(R1, 'logs', 'chef-shadow', 'journal.ndjson'), 'utf8').trim());
    ok(line.slotPrompts?.join() === 'principal' && JSON.parse(fs.readFileSync(path.join(R1, 'logs', 'chef-shadow', `${rec.id}.json`), 'utf8')).result.slotPrompts.length === 1, 'journal.ndjson et fiche de l’ombre portent la trace');
  }

  section('3. kg.extraire et kg.juger : le prompt arrive (vrai CLI, faux claude), le JSON reste lu, vide = inchangé');
  {
    const CORPUS = corpusCopy(path.join(T, 'corpus'));
    const ALL = 'Tous les dispatches tournent sur **`claude-opus-5-5`**.';
    const WIN = 'boxapp tourne désormais en **Windows natif**';
    const map = {
      'feedback_all_opus5.md': { facts: [{ s: 'mem:feedback_all_opus5', p: 'applies_to', o: 'projet:boxapp', quote: ALL, scope: '*' }] },
      'project_boxapp_windows_native.md': { facts: [{ s: 'mem:project_boxapp_windows_native', p: 'applies_to', o: 'projet:boxapp', quote: WIN, scope: 'projet:boxapp' }] },
    };
    const run = async (name, routing) => {
      const R = newRoot(name, { kg: { mode: 'shadow' }, ...routing });
      const dump = path.join(T, `${name}.prompts.ndjson`);
      const env = { ...process.env, CLAUDE_BIN: FAKE, FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_DUMP_PROMPT: dump, FAKE_CLAUDE_KG_MAP: JSON.stringify(map) };
      await KG.build(R, { corpus: CORPUS, repo: null });
      KG.writeKgSwitch(R, { key: 'extract', on: true });
      const x = await KG.extract(R, { corpus: CORPUS, env, only: 'memory', max: 20 });
      let idx = KG.loadIndex(R);
      for (const s of ['mem:feedback_all_opus5', 'mem:project_boxapp_windows_native']) {
        const f = idx.derived.facts.find(v => v.origin && v.s === s);
        if (f) KG.decide(R, { id: f.id, action: 'validate', rev: 1, commandId: `${name}-${s}` });
      }
      const pEnv = { ...env, FAKE_CLAUDE_KG: JSON.stringify({ verdict: 'contradiction', reason: 'incompatibles (faux claude)' }) };
      const y = await KG.judgePairs(R, { env: pEnv, max: 5 });
      const prompts = fs.readFileSync(dump, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).prompt);
      return { R, x, y, extractP: prompts.filter(p => /^\[KG_EXTRACT\]/.test(p)), pairP: prompts.filter(p => /^\[KG_PAIR\]/.test(p)) };
    };
    const e = await run('kg-empty', {});
    ok(e.extractP.length > 0 && e.extractP.every(p => !p.includes(MARK) && p.trimEnd().endsWith('>>>')), 'sans prompt : extraction inchangée (le prompt finit sur le texte)');
    ok(e.pairP.length === 1 && !e.pairP[0].includes(MARK) && e.pairP[0].trimEnd().endsWith('>>>'), 'sans prompt : jugement de paire inchangé', JSON.stringify(e.y));
    ok(!e.x.slotPrompts && !e.y.slotPrompts, 'sans prompt : aucune trace');
    const p = await run('kg-prompt', { slotPrompts: {
      'kg.extraire': { principal: { text: 'Ne propose que les relations explicites.' } },
      'kg.juger': { principal: { text: 'Dans le doute, réponds « incertain ».' } },
    } });
    ok(p.extractP.length === e.extractP.length && p.extractP.every(x => x.includes(MARK) && x.includes('Ne propose que les relations explicites.') && x.includes('(case kg.extraire)')), 'kg.extraire : le prompt arrive à chaque appel', p.extractP[0]?.slice(-400));
    ok(p.x.ok && p.x.proposed === e.x.proposed && p.x.proposed >= 2, `kg.extraire : la réponse JSON reste lue (${p.x.proposed} faits proposés, comme sans prompt)`, JSON.stringify(p.x));
    ok(p.pairP.length === 1 && p.pairP[0].includes('Dans le doute, réponds « incertain ».') && p.pairP[0].includes('(case kg.juger)'), 'kg.juger : le prompt arrive', p.pairP[0]?.slice(-300));
    ok(p.y.ok && p.y.judged === 1 && p.y.contradictions === 1, 'kg.juger : le verdict JSON reste lu', JSON.stringify(p.y));
    const st = JSON.parse(fs.readFileSync(path.join(p.R, KG.KG_DIR, KG.EXTRACT_STATE), 'utf8'));
    ok(st.lastExtract?.slotPrompts?.[0]?.slot === 'kg.extraire' && st.lastPairs?.slotPrompts?.[0]?.slot === 'kg.juger', 'trace dans extract.json (dernière extraction, dernières paires)', JSON.stringify({ e: st.lastExtract?.slotPrompts, p: st.lastPairs?.slotPrompts }));
  }

  section('4. Page Models et suggestions : aucune case à appel direct n’est exclue');
  {
    const page = fs.readFileSync(path.join(REPO, 'public', 'models.js'), 'utf8');
    ok(!/DIRECT_CALL|promptless|noPrompt/.test(page), 'la page ne retire le bouton de prompt d’aucune case à appel direct (toutes branchées)');
  }
} finally {
  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* best effort */ }
}
console.log(`\n${pass} ✓, ${fail} ✗`);
process.exit(fail ? 1 : 0);
