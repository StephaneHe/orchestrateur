#!/usr/bin/env node
// ============================================================================
// scripts/_test_slot_prompts.mjs — one prompt per model placement (0.168.0)
// ============================================================================
//
// User request (2026-11-08), verbatim: « Orchestrateur: on a la page Models, ou
// l'on peut associer des models a des etapes des pipelines. Je veux pouvoir
// associer un prompt specific a chaque modele, meme s'il y en a plus d'un sur
// une etape, chacun doit pouvoir avoir un prompt separe. S'il y a deux, dont un
// utilse deux fois, il faut donc qu'il y ai 3 prompts distincts. Il faut que
// graphiquement l'ui soit claire et facile d'acces et de comprehension pour
// l'edition des prompts au niveau de chaque modele / etape »
//
// Protected:
//   1. pure rules (scripts/slot-prompts.mjs): placements, key = placement never
//      the model, empty = nothing, removal, immutability of the inputs;
//   2. storage (createModelRouting, model-routing.json): three placements, two
//      of them with the same model, three distinct prompts; persistence after a
//      reload; model change keeps the prompt (and says it was written for the
//      former model); second removed ⇒ its prompts go; empty removes; refusals;
//   3. real dispatch.mjs + engine + fake claude: each model receives ITS
//      prompt only (principal branch, second branch, relecture), added after the
//      step contract, guardrails still there; a step without prompt unchanged;
//      a change applies to the next step without restart; trace in the musician
//      log, the step record of run.json and the journal (frise).
//
//   node scripts/_test_slot_prompts.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as SP from './slot-prompts.mjs';
import { createModelRouting } from './model-routing.mjs';
import { createJournal } from './fleet-status-core.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const P1 = 'PROMPT-UN : commence par lister les fichiers lus.';
const P2 = 'PROMPT-DEUX : cherche d’abord les contre-exemples.';
const P3 = 'PROMPT-TROIS : à la relecture, garde la version la plus courte.';

// ---------------------------------------------------------------------------
section('1. Règles pures : emplacements, clé = emplacement, immuabilité');
{
  const A = { provider: 'anthropic', model: 'claude-opus-5-5' };
  const D = { ...A, second: { provider: 'anthropic', model: 'claude-opus-5-5' } };
  ok(SP.positionsOf(A).join() === 'principal' && SP.positionsOf(null).join() === 'principal', 'sans second : un seul emplacement (principal, même au défaut du projet)');
  ok(SP.positionsOf(D).join() === 'principal,second,relecture', 'avec un second : principal, second, relecture');
  ok(SP.modelOfPosition(D, 'relecture') === 'anthropic:claude-opus-5-5' && SP.modelOfPosition(D, 'second') === 'anthropic:claude-opus-5-5' && SP.modelOfPosition(null, 'principal') === null, 'model de chaque emplacement (relecture = principal, défaut = null)');
  const data0 = Object.freeze({ version: 2, assignments: Object.freeze({ 'x.y': D }) });
  let d = SP.withSlotPrompt(data0, 'x.y', 'principal', P1, { model: 'anthropic:claude-opus-5-5' });
  d = SP.withSlotPrompt(d, 'x.y', 'second', P2, { model: 'anthropic:claude-opus-5-5' });
  d = SP.withSlotPrompt(d, 'x.y', 'relecture', P3, { model: 'anthropic:claude-opus-5-5' });
  ok(!('slotPrompts' in data0), 'l’objet reçu n’est jamais modifié (copie)');
  const act = SP.activeSlotPrompts(d.slotPrompts, 'x.y', D);
  ok(act.length === 3 && new Set(act.map(e => e.text)).size === 3 && act.every(e => e.model === 'anthropic:claude-opus-5-5'), 'même model sur les trois emplacements : trois prompts distincts', JSON.stringify(act));
  const e = SP.withSlotPrompt(d, 'x.y', 'second', '   \n ');
  ok(!e.slotPrompts['x.y'].second && e.slotPrompts['x.y'].principal.text === P1 && d.slotPrompts['x.y'].second.text === P2, 'texte vide = prompt retiré, les autres intacts, l’original intact');
  ok(SP.slotPromptBlock(null) === '' && SP.slotPromptBlock({ position: 'principal', text: '' }) === '', 'prompt vide : aucun bloc ajouté');
  const pr = SP.pruneSlotPrompts(d, 'x.y', A);
  ok(pr.removed.sort().join() === 'relecture,second' && Object.keys(pr.data.slotPrompts['x.y']).join() === 'principal' && d.slotPrompts['x.y'].relecture, 'second retiré : ses deux prompts partent, le principal reste (copie)');
  ok(SP.promptsLostBy(d.slotPrompts, 'x.y', A).map(x => x.position).sort().join() === 'relecture,second', 'la confirmation connaît les prompts perdus');
  const blk = SP.slotPromptBlock(act[0]);
  ok(/PROMPT DE L’EMPLACEMENT « Principal, model claude-opus-5-5 »/.test(blk) && blk.includes(P1) && /fin du prompt de l’emplacement/.test(blk) && /ne remplace ni le contrat de l’étape, ni ses critères, ni les règles imposées par l’orchestrateur/.test(blk),
    'bloc délimité, emplacement et model nommés, priorité du contrat et des règles dite', blk);
  ok(SP.promptProblem('ailleurs', 'x') && SP.promptProblem('principal', 'x'.repeat(SP.PROMPT_MAX + 1)) && !SP.promptProblem('relecture', P3), 'refus : emplacement inconnu, texte trop long');
}

// ---------------------------------------------------------------------------
// Throwaway root (never 7777)
// ---------------------------------------------------------------------------
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-slot-prompts-'));
const P = path.join(T, 'proj');
for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' },
    'discussion.rechercher': { provider: 'anthropic', model: 'claude-sonnet-5-5' } },
  history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
}, null, 2));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
fs.mkdirSync(path.join(P, 'test')); fs.mkdirSync(path.join(P, '.orchestrateur'));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'] }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');

const routingFile = path.join(T, 'model-routing.json');
const raw = () => JSON.parse(fs.readFileSync(routingFile, 'utf8'));
const mr = () => createModelRouting({ root: T, cacheFile: path.join(T, 'logs', 'cat.json'), env: {}, which: async () => ({ bins: new Set(), py: new Set() }) });
const OPUS = { provider: 'anthropic', model: 'claude-opus-5-5' }, FABLE = { provider: 'anthropic', model: 'claude-fable-5-1' };

// ---------------------------------------------------------------------------
section('2. Stockage : trois emplacements, deux avec le même model, trois prompts');
{
  const m = mr();
  ok(m.setAssignment('discussion.repondre', OPUS, 'test').ok && m.setAssignment('discussion.repondre', FABLE, 'test', 'second').ok, 'Répondre : principal Opus, second Fable (Opus sert deux fois : branche + relecture)');
  const r0 = m.setSlotPrompt('discussion.repondre', 'second', P2, 'test');
  const r1 = m.setSlotPrompt('discussion.repondre', 'principal', P1, 'test');
  const r3 = m.setSlotPrompt('discussion.repondre', 'relecture', P3, 'test');
  ok(r0.ok && r1.ok && r3.ok && r1.changed, 'trois prompts enregistrés', JSON.stringify([r0, r1, r3]));
  const sp = raw().slotPrompts['discussion.repondre'];
  ok(sp.principal.text === P1 && sp.second.text === P2 && sp.relecture.text === P3, 'trois textes distincts, rangés par emplacement (case + position) dans model-routing.json');
  ok(sp.principal.model === 'anthropic:claude-opus-5-5' && sp.relecture.model === 'anthropic:claude-opus-5-5' && sp.second.model === 'anthropic:claude-fable-5-1', 'model de l’emplacement noté à l’écriture (principal et relecture = le même model)');
  ok(m.setAssignment('discussion.comprendre', OPUS, 'test').ok && m.setSlotPrompt('discussion.comprendre', 'principal', P1.replace('UN', 'SEUL'), 'test').ok, 'Comprendre : un seul model, son prompt');
  const x = m.setSlotPrompt('discussion.comprendre', 'second', 'texte', 'test');
  ok(!x.ok && x.status === 409, 'pas de second model : son emplacement n’existe pas (409)', JSON.stringify(x));
  const y = m.setSlotPrompt('nulle.part', 'principal', 'texte', 'test');
  ok(!y.ok && y.status === 404, 'case inconnue refusée (404)');
  ok(!m.setSlotPrompt('discussion.comprendre', 'principal', 'x'.repeat(SP.PROMPT_MAX + 1)).ok, 'texte trop long refusé');
  const fresh = mr().view();
  ok(fresh.slotPrompts['discussion.repondre'].relecture.text === P3 && fresh.assignments['discussion.repondre'].second.model === 'claude-fable-5-1', 'après rechargement (nouvelle instance) : prompts et models relus, rien d’autre perdu');
  ok(raw().history.some(h => h.role === 'prompt:relecture') && raw().history.every(h => !String(h.to || '').includes('PROMPT-')), 'historique : le changement est noté, sans recopier le texte');
}

// ---------------------------------------------------------------------------
section('3. Moteur réel : chaque model reçoit SON prompt, ajouté après le contrat');
const DUMP = path.join(T, 'prompts.ndjson');
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_DUMP_PROMPT: DUMP };
for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_/.test(k)) delete baseEnv[k];
const dispatch = (args) => {
  const c = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: baseEnv, encoding: 'utf8', timeout: 240_000, windowsHide: true });
  return { code: c.status, out: (c.stdout || '') + (c.stderr || '') };
};
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const dumped = () => { try { return fs.readFileSync(DUMP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const go = (text) => {
  fs.rmSync(DUMP, { force: true });
  const n0 = logOf().length;
  const r = dispatch([text, '--pipeline', 'discussion']);
  const evs = logOf().slice(n0);
  return { ...r, evs, run: evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run, prompts: dumped() };
};

let r = go('Pourquoi la suite de tests passe-t-elle ?');
ok(r.code === 0 && r.run, `exécution Discussion terminée (code ${r.code})`, r.out.slice(-900));
{
  const rep = r.prompts.filter(p => /PIPELINE_STEP=repondre/.test(p.prompt));
  const brP = rep.find(p => /\[MODE DOUBLE — branche « principal »/.test(p.prompt) && !/\[RELECTURE DOUBLE/.test(p.prompt));
  const brS = rep.find(p => /\[MODE DOUBLE — branche « second »/.test(p.prompt) && !/\[RELECTURE DOUBLE/.test(p.prompt));
  const syn = r.prompts.find(p => /\[RELECTURE DOUBLE/.test(p.prompt));
  ok(brP?.model === 'claude-opus-5-5' && brP.prompt.includes(P1) && !brP.prompt.includes(P2) && !brP.prompt.includes(P3), 'branche principale (Opus) : son prompt seulement', brP?.prompt.slice(-900));
  ok(brS?.model === 'claude-fable-5-1' && brS.prompt.includes(P2) && !brS.prompt.includes(P1) && !brS.prompt.includes(P3), 'branche seconde (Fable) : son prompt seulement', brS?.prompt.slice(-900));
  ok(syn?.model === 'claude-opus-5-5' && syn.prompt.includes(P3) && !syn.prompt.split('Demande d\'origine')[0].includes(P1) && !syn.prompt.includes(P2),
    'relecture (Opus, deuxième emploi) : un troisième prompt, distinct', syn?.prompt.slice(-900));
  ok(brP && brP.prompt.indexOf('Ton rôle : RÉPONDRE') !== -1 && brP.prompt.indexOf(P1) > brP.prompt.indexOf('Ton rôle : RÉPONDRE'), 'ajouté APRÈS le contrat de l’étape (le contrat n’est pas retiré)');
  const comp = r.prompts.find(p => /PIPELINE_STEP=comprendre/.test(p.prompt));
  const C1 = P1.replace('UN', 'SEUL');
  ok(comp?.prompt.includes(C1) && comp.prompt.includes('Ton rôle : COMPRENDRE') && comp.prompt.includes('Ne modifie AUCUN fichier du projet (lecture seule).'), 'un seul model : contrat et critère gardés, prompt ajouté', comp?.prompt.slice(0, 600));
  ok(comp && comp.prompt.indexOf(C1) > comp.prompt.indexOf('Ne modifie AUCUN fichier du projet (lecture seule).') && /LANGUE/.test(comp.prompt.slice(comp.prompt.indexOf(C1))),
    'bloc après les consignes de l’étape ; les règles imposées par l’orchestrateur suivent toujours (langue)', comp?.prompt.slice(-1200));
  const rech = r.prompts.find(p => /PIPELINE_STEP=rechercher/.test(p.prompt));
  ok(rech && !/PROMPT DE L’EMPLACEMENT/.test(rech.prompt), 'étape sans prompt : rien d’ajouté (comportement inchangé)');
}

section('4. Trace : journal du musicien, run.json, frise');
{
  const starts = r.evs.filter(e => e.subtype === 'pipeline_step_start');
  const sRep = starts.find(e => e.pipeline.step === 'repondre');
  ok(sRep?.slotPrompts?.length === 3 && sRep.slotPrompts.map(x => `${x.position}:${x.model}`).join() === 'principal:anthropic:claude-opus-5-5,second:anthropic:claude-fable-5-1,relecture:anthropic:claude-opus-5-5'
    && sRep.slotPrompts.find(x => x.position === 'relecture').text === P3, 'pipeline_step_start : le texte de chaque emplacement et son model', JSON.stringify(sRep?.slotPrompts));
  ok(!starts.find(e => e.pipeline.step === 'rechercher')?.slotPrompts, 'étape sans prompt : aucune trace parasite');
  const state = JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', r.run, 'run.json'), 'utf8'));
  ok(state.steps.find(s => s.id === 'repondre')?.slotPrompts?.length === 3, 'run.json : l’étape garde les prompts utilisés');
  const j = createJournal({ max: 20 });
  for (const e of logOf()) j.push(e);
  const t = j.list().find(x => x.pipeline?.run === r.run);
  const fs3 = t?.pipeline.steps.find(s => s.id === 'repondre');
  ok(fs3?.slotPrompts?.length === 3 && t.pipeline.steps.find(s => s.id === 'comprendre')?.slotPrompts?.[0].text === P1.replace('UN', 'SEUL'), 'frise (turn-core) : prompts visibles sur l’étape', JSON.stringify(fs3));
  const act = fs.readFileSync(path.join(ROOT, 'public', 'activite.js'), 'utf8');
  ok(/slotPromptsHtml\(s\.slotPrompts\)/.test(act) && /prompt.*d’emplacement utilisé/.test(act), 'la frise du volet affiche le bloc « prompt d’emplacement utilisé »');
}

section('5. Changement de model, changement de prompt à chaud, retrait d’emplacement');
{
  const m = mr();
  ok(m.setAssignment('discussion.comprendre', { provider: 'anthropic', model: 'claude-sonnet-5-5' }, 'test').ok, 'Comprendre passe d’Opus à Sonnet');
  const sp = raw().slotPrompts['discussion.comprendre'].principal;
  ok(sp.text === P1.replace('UN', 'SEUL') && sp.model === 'anthropic:claude-opus-5-5', 'le prompt reste attaché à l’emplacement ; il garde le model pour lequel il a été écrit');
  ok(m.setSlotPrompt('discussion.repondre', 'second', 'PROMPT-QUATRE : nouveau texte.', 'test').ok, 'prompt du second changé (sans redémarrage)');
  r = go('Pourquoi la suite de tests passe-t-elle ?');
  const brS = r.prompts.find(p => /\[MODE DOUBLE — branche « second »/.test(p.prompt) && !/\[RELECTURE DOUBLE/.test(p.prompt));
  ok(r.code === 0 && brS?.prompt.includes('PROMPT-QUATRE') && !brS.prompt.includes(P2), 'l’étape suivante lancée prend le nouveau texte', r.out.slice(-600));
  const sC = r.evs.find(e => e.subtype === 'pipeline_step_start' && e.pipeline.step === 'comprendre');
  ok(sC?.slotPrompts?.[0]?.model === 'anthropic:claude-sonnet-5-5' && sC.slotPrompts[0].writtenFor === 'anthropic:claude-opus-5-5', 'trace : model actuel et model pour lequel le prompt a été écrit', JSON.stringify(sC?.slotPrompts));
  const rm = m.setAssignment('discussion.repondre', null, 'test', 'second');
  const after = raw().slotPrompts['discussion.repondre'];
  ok(rm.ok && rm.removedPrompts.sort().join() === 'relecture,second' && Object.keys(after).join() === 'principal' && after.principal.text === P1, 'second retiré : ses prompts (second, relecture) partent avec lui, le principal reste', JSON.stringify(rm));
  ok(m.setSlotPrompt('discussion.repondre', 'principal', '', 'test').ok && !raw().slotPrompts['discussion.repondre'], 'prompt vidé : retiré du fichier');
  r = go('Pourquoi la suite de tests passe-t-elle ?');
  const rep = r.prompts.find(p => /PIPELINE_STEP=repondre/.test(p.prompt));
  ok(r.code === 0 && rep && !/PROMPT DE L’EMPLACEMENT/.test(rep.prompt), 'ensuite : plus aucun prompt ajouté à Répondre');
  const m2 = mr();
  m2.setAssignment('discussion.comprendre', null, 'test');
  ok(raw().slotPrompts['discussion.comprendre']?.principal?.text, 'principal remis au défaut du projet : l’emplacement existe toujours, son prompt reste');
}

const raw2 = fs.readFileSync(path.join(ROOT, 'scripts', 'slot-prompts.mjs'), 'utf8');
ok(!/\bconfig\.json\b.*write|writeFileSync/.test(raw2), 'le module de règles n’écrit rien lui-même (le stockage est model-routing.json, jamais config.json)');

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
