#!/usr/bin/env node
// ============================================================================
// scripts/_test_prompt_suggestions.mjs — suggested placement prompts (0.170.0)
// ============================================================================
//
// User request (2026-11-09), verbatim: « Rajoutes ces promptes comme suggestion
// que je peux valider ou non sur la page Models » (the 281 prompts proposed in
// 0.169.1, docs/PROMPTS-PROPOSES.md and docs/prompts-proposes.json).
//
// Protected:
//   1. the versioned file: 281 suggestions on 103 existing cases, each with a
//      justification and sources; the 27 cases without proposal get nothing;
//   2. pure rules: status by hash (a treated suggestion never comes back after
//      a file update unless its text changes), immutability of the inputs;
//   3. storage (createModelRouting): validate (as is, edited), refuse, undo,
//      history, an existing prompt never replaced without `replace`, a second's
//      suggestion refused while the placement does not exist then accepted once
//      a second model is added, "written for" model kept, never config.json;
//   4. never sent to a model: the engine reads slotPrompts only (no module of
//      the turns imports the suggestions), a pending suggestion yields no
//      active prompt, a validated one does.
//
//   node scripts/_test_prompt_suggestions.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as PS from './prompt-suggestions.mjs';
import { activeSlotPrompts } from './slot-prompts.mjs';
import { createModelRouting, SLOTS } from './model-routing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'docs', 'prompts-proposes.json');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-sugg-'));

// ---------------------------------------------------------------------------
section('1. Fichier versionné : 286 suggestions (281 + 5 du montage vidéo, 2026-11-09), justification et sources');
const parsed = PS.parseSuggestions(JSON.parse(fs.readFileSync(FILE, 'utf8')));
{
  const cases = Object.keys(parsed.slots);
  const n = cases.reduce((k, c) => k + Object.keys(parsed.slots[c]).length, 0);
  ok(n === 286 && cases.length === 108 && !parsed.problems.length, `286 suggestions sur 108 cases, aucune refusée (${n}, ${cases.length}, ${parsed.problems.join()})`);
  const ids = new Set(SLOTS.map(s => s.id));
  ok(cases.every(c => ids.has(c)), 'chaque case suggérée existe sur la page Models');
  const INTERFACE_SLOTS = ['interface.maquetter', 'interface.decider', 'interface.realiser', 'interface.revue', 'interface.corriger', 'interface.livrer'];
  ok(INTERFACE_SLOTS.every(c => ids.has(c) && !parsed.slots[c]), 'les 6 cases du pipeline Interface (0.180.0) existent, sans proposition pour l’instant');
  ok(!parsed.slots['recherche.rechercher-2'], 'le second chercheur (opt-in, 0.187.0) n’a pas de proposition');
  const TRANSLATION_SLOTS = ['traduction.traduire', 'traduction.relire', 'traduction.corriger'];
  ok(TRANSLATION_SLOTS.every(c => ids.has(c) && !parsed.slots[c]), 'les 3 cases du pipeline Traduction (0.193.0) existent, sans proposition pour l’instant');
  ok(ids.has('dev.relecture-tests') && !parsed.slots['dev.relecture-tests'], 'la relecture des tests périmés (2026-11-26) n’a pas encore de proposition de prompt');
  ok(['atelier.voix', 'atelier.fond'].every(c => ids.has(c) && !parsed.slots[c]), 'les 2 cases de l’Atelier vocal (0.230.0) existent, sans proposition pour l’instant');
  ok(ids.has('kg.entretien') && !parsed.slots['kg.entretien'], 'la passe quotidienne sur la mémoire du chef (2026-12-16) n’a pas encore de proposition de prompt');
  ok(SLOTS.length - cases.length === 38, `38 cases sans proposition (27 + l’outil video.controler − 4 étapes du programme devenues « Outil », 2026-11-09, + 6 cases Interface, 0.180.0, + le second chercheur recherche.rechercher-2, 0.187.0, + 3 cases Traduction, 0.193.0, + dev.relecture-tests, 2026-11-26, + 2 cases Atelier vocal, 0.230.0, + kg.entretien, 2026-12-16) (${SLOTS.length - cases.length})`);
  const all = cases.flatMap(c => Object.values(parsed.slots[c]));
  ok(all.every(s => s.why.length > 20 && s.sources.length > 0 && s.sources.every(x => x.title && (x.url === null || /^https?:/.test(x.url)))), 'chaque suggestion a une justification courte et des sources');
  ok(all.every(s => s.model === null || /^[a-z]+:/.test(s.model)) && all.some(s => s.model === null) && all.some(s => s.model), 'model visé : un model précis, ou le défaut du projet (null)');
  ok(Object.isFrozen(parsed.slots) && Object.isFrozen(all[0]), 'suggestions figées');
}

// ---------------------------------------------------------------------------
section('2. Règles pures : statut par empreinte, immuabilité');
{
  const s = parsed.slots['dev.concevoir'].principal;
  ok(PS.suggestionStatus(s, null, null) === 'pending', 'sans décision : en attente');
  ok(PS.suggestionStatus(s, { decision: 'refused', hash: s.hash }, null) === 'refused', 'refusée pour ce texte');
  ok(PS.suggestionStatus(s, { decision: 'refused', hash: 'autre' }, null) === 'pending', 'texte changé dans le fichier : de nouveau en attente');
  ok(PS.suggestionStatus(s, null, `  ${s.text}\n`) === 'applied', 'prompt déjà identique : rien à décider');
  const data = Object.freeze({ suggestionDecisions: Object.freeze({ 'x.y': Object.freeze({ principal: { decision: 'refused', hash: 'h' } }) }) });
  const d2 = PS.withDecision(data, 'x.y', 'second', { decision: 'validated', hash: 'k' });
  const d3 = PS.withoutDecision(d2, 'x.y', 'principal');
  ok(d2.suggestionDecisions['x.y'].principal.hash === 'h' && d3.suggestionDecisions['x.y'].second.hash === 'k' && !d3.suggestionDecisions['x.y'].principal && data.suggestionDecisions['x.y'].principal, 'ajout et retrait d’une décision sans modifier l’entrée');
  ok(PS.undoProblem(null, null) && PS.undoProblem({ decision: 'refused', at: new Date(Date.now() - PS.UNDO_WINDOW_MS - 1000).toISOString() }, null) && !PS.undoProblem({ decision: 'refused', at: new Date().toISOString() }, null), 'annulation : seulement juste après la décision');
  ok(/modifié/.test(PS.undoProblem({ decision: 'validated', wrote: 'A', at: new Date().toISOString() }, 'B')), 'annulation refusée si le prompt a été changé depuis');
}

// ---------------------------------------------------------------------------
section('3. Enregistrement : valider, refuser, annuler, historique, jamais écraser sans choix');
{
  const root = path.join(tmp, 'r1');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'config.json'), '{"projects":[]}\n');
  const mr = createModelRouting({ root, suggestionsFile: FILE, env: {} });
  const meta = () => mr.view().suggestions;
  ok(meta()['dev.concevoir'].principal.status === 'pending' && !('text' in meta()['dev.concevoir'].principal), 'vue de la page : statut, sans le texte');
  ok(!meta()['dev.livrer.git']?.second, 'pas de second proposé pour une livraison');
  const det = mr.suggestionDetail('dev.concevoir');
  ok(det.ok && det.positions.principal.text && det.positions.principal.why && det.positions.principal.sources.length && det.positions.second.writtenFor === 'openai:gpt-6-astra', 'détail : texte, justification, sources, model visé');

  // validate as is
  let r = mr.decideSuggestion('dev.concevoir', 'principal', { action: 'validate' });
  let v = mr.view();
  ok(r.ok && !r.edited && v.slotPrompts['dev.concevoir'].principal.text === det.positions.principal.text && v.suggestions['dev.concevoir'].principal.status === 'validated', 'validée telle quelle : devient le prompt de l’emplacement');
  ok(mr.decideSuggestion('dev.concevoir', 'principal', { action: 'refuse' }).status === 409, 'déjà traitée : refusée une deuxième fois');
  // undo restores nothing (there was no prompt)
  r = mr.decideSuggestion('dev.concevoir', 'principal', { action: 'undo' });
  v = mr.view();
  ok(r.ok && !v.slotPrompts['dev.concevoir'] && v.suggestions['dev.concevoir'].principal.status === 'pending', 'annuler : prompt retiré, suggestion de nouveau en attente');
  // validate edited
  r = mr.decideSuggestion('dev.concevoir', 'principal', { action: 'validate', text: 'Version modifiée par moi.' });
  ok(r.ok && r.edited && mr.view().slotPrompts['dev.concevoir'].principal.text === 'Version modifiée par moi.', 'validée avec modification : le texte modifié est enregistré');

  // existing user prompt never replaced without explicit choice
  ok(mr.setSlotPrompt('dev.comprendre', 'principal', 'MON PROMPT', 'dashboard').ok, 'prompt écrit par l’utilisateur');
  r = mr.decideSuggestion('dev.comprendre', 'principal', { action: 'validate' });
  ok(r.status === 409 && r.existing && mr.view().slotPrompts['dev.comprendre'].principal.text === 'MON PROMPT', 'prompt existant : pas remplacé sans confirmation');
  r = mr.decideSuggestion('dev.comprendre', 'principal', { action: 'refuse' });
  v = mr.view();
  ok(r.ok && v.slotPrompts['dev.comprendre'].principal.text === 'MON PROMPT' && v.suggestions['dev.comprendre'].principal.status === 'refused', 'refuser : le prompt actuel reste, la suggestion disparaît');
  ok(mr.decideSuggestion('dev.comprendre', 'principal', { action: 'undo' }).ok && mr.view().suggestions['dev.comprendre'].principal.status === 'pending', 'annuler un refus');
  r = mr.decideSuggestion('dev.comprendre', 'principal', { action: 'validate', replace: true });
  ok(r.ok && r.replaced && mr.view().slotPrompts['dev.comprendre'].principal.text !== 'MON PROMPT', 'remplacement confirmé : la suggestion devient le prompt');
  ok(mr.decideSuggestion('dev.comprendre', 'principal', { action: 'undo' }).ok && mr.view().slotPrompts['dev.comprendre'].principal.text === 'MON PROMPT', 'annuler un remplacement rend le prompt de l’utilisateur');

  // second: absent until a second model is added
  r = mr.decideSuggestion('dev.revue', 'second', { action: 'validate' });
  ok(r.status === 409, 'suggestion d’un second : refusée tant qu’il n’y a pas de second model');
  fs.writeFileSync(mr.routingFile, JSON.stringify({ ...mr.readRouting(), assignments: { 'dev.revue': { provider: 'anthropic', model: 'claude-sonnet-5-5', second: { provider: 'anthropic', model: 'claude-haiku-5-5' } } } }, null, 2));
  r = mr.decideSuggestion('dev.revue', 'second', { action: 'validate' });
  v = mr.view();
  ok(r.ok && v.slotPrompts['dev.revue'].second.model === 'anthropic:claude-haiku-5-5', 'second ajouté : sa suggestion peut être validée, pour le model actuel');
  ok(v.suggestions['dev.revue'].second.writtenFor !== 'anthropic:claude-haiku-5-5' && v.suggestions['dev.concevoir'].second.writtenFor === 'openai:gpt-6-astra', '« écrit pour X » : le model visé reste connu, distinct du model actuel');

  const hist = mr.suggestionDetail('dev.comprendre').history.map(h => h.to);
  ok(hist.length === 4 && /annulée/.test(hist[0]) && /remplacé/.test(hist[1]) && /^suggestion refusée \(/.test(hist[3]), `historique des décisions consultable (${hist.join(' | ')})`);
  ok(mr.view().history.some(h => h.role === 'suggestion:principal'), 'décisions aussi dans l’historique de la page');
  ok(fs.readFileSync(path.join(root, 'config.json'), 'utf8') === '{"projects":[]}\n', 'config.json jamais touché');
  ok(!fs.readdirSync(root).some(f => f.endsWith('.tmp')), 'écriture atomique (aucun fichier temporaire laissé)');
}

// ---------------------------------------------------------------------------
section('4. Mise à jour du fichier : une suggestion traitée ne revient pas, sauf texte changé');
{
  const root = path.join(tmp, 'r2');
  fs.mkdirSync(root);
  const f = path.join(tmp, 'sugg.json');
  const write = (a, b) => fs.writeFileSync(f, JSON.stringify({ sources: { S1: { title: 'Src', url: 'https://example.org' } }, slotPrompts: { 'dev.refactor': { principal: { text: a, model: 'anthropic:claude-opus-5-5', why: 'parce que', sources: ['S1'] } }, 'dev.rouge': { principal: { text: b, model: 'anthropic:claude-opus-5-5', why: 'parce que', sources: ['S1'] } } } }));
  write('Texte A', 'Texte B');
  const mr = createModelRouting({ root, suggestionsFile: f, env: {} });
  mr.decideSuggestion('dev.refactor', 'principal', { action: 'refuse' });
  mr.decideSuggestion('dev.rouge', 'principal', { action: 'refuse' });
  const t = Date.now() / 1000 + 5;
  write('Texte A', 'Texte B corrigé');
  fs.utimesSync(f, t, t);
  const s = mr.view().suggestions;
  ok(s['dev.refactor'].principal.status === 'refused', 'texte inchangé : toujours refusée après la mise à jour');
  ok(s['dev.rouge'].principal.status === 'pending', 'texte changé : de nouveau proposée');
  fs.writeFileSync(f, '{ cassé');
  fs.utimesSync(f, t + 5, t + 5);
  ok(Object.keys(mr.view().suggestions).length === 0 && /illisible/.test(mr.suggestionDetail('dev.rouge').error), 'fichier illisible : aucune suggestion, raison donnée, page servie');
}

// ---------------------------------------------------------------------------
section('5. Jamais envoyées à un model');
{
  for (const f of ['scripts/pipeline-engine.mjs', 'scripts/dispatch.mjs', 'scripts/dual-run.mjs', 'scripts/slot-prompts.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    ok(!/prompt-suggestions|prompts-proposes|suggestionDecisions/.test(src), `${f} ne lit pas les suggestions`);
  }
  const root = path.join(tmp, 'r3');
  fs.mkdirSync(root);
  const mr = createModelRouting({ root, suggestionsFile: FILE, env: {} });
  const A = { provider: 'anthropic', model: 'claude-opus-5-5' };
  ok(activeSlotPrompts(mr.readRouting().slotPrompts, 'dev.concevoir', A).length === 0, 'suggestion en attente : aucun prompt pour l’étape');
  mr.decideSuggestion('dev.concevoir', 'principal', { action: 'refuse' });
  ok(activeSlotPrompts(mr.readRouting().slotPrompts, 'dev.concevoir', A).length === 0, 'suggestion refusée : aucun prompt pour l’étape');
  mr.decideSuggestion('dev.concevoir', 'principal', { action: 'undo' });
  mr.decideSuggestion('dev.concevoir', 'principal', { action: 'validate' });
  const act = activeSlotPrompts(mr.readRouting().slotPrompts, 'dev.concevoir', A);
  ok(act.length === 1 && act[0].text === parsed.slots['dev.concevoir'].principal.text, 'suggestion validée : c’est le prompt ordinaire de l’emplacement qui sert');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
