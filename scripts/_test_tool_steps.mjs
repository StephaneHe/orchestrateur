#!/usr/bin/env node
// ============================================================================
// scripts/_test_tool_steps.mjs — steps run without a model shown as « Outil »
// ============================================================================
//
// User decision (2026-11-09), verbatim: « C. Differencier leur affichage pour
// les montrer come Outils ». Cases listed by docs/PROMPTS-PROPOSES.md §6 as run
// without a model: routage.affecter, routage.dispatcher, reunion.supprimer,
// reunion.verifier (program steps), images.produire.vignettes,
// video.monter.decoupe, audio.traiter.traitement (local-tool variants).
//
// Checked in the code: the four program steps really run without a model
// (catalog `kind: 'code'`, handler of the engine's CODE_STEPS). The three
// variants do NOT: their step is an `action` turn of a model, which is told
// the local tool (OUTIL_LOCAL=). They are therefore left unchanged.
//
// Protected:
//   1. the four steps carry `outil {by, why}` and have no case (no model menu,
//      no prompt), the three variants keep their case (still selectable);
//   2. execution unchanged: catalog steps still `code`, the engine never reads
//      `outil`, the variants still model turns;
//   3. existing settings of the four cases stay in model-routing.json, unread
//      (another write keeps them, a write to them is refused: 404).
// The display (badge, executor, reason, no select, no prompt) is checked by the
// browser walk `tool-steps`.
//
//   node scripts/_test_tool_steps.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIPELINES, stepsOf, slotsOf } from './model-pipelines.mjs';
import { catalogOf } from './pipeline-catalog.mjs';
import { createModelRouting } from './model-routing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const TOOL_STEPS = ['routage.affecter', 'routage.dispatcher', 'reunion.supprimer', 'reunion.verifier'];
const MODEL_VARIANTS = ['images.produire.vignettes', 'video.monter.decoupe', 'audio.traiter.traitement'];
const stepOf = (id) => { const [p, s] = id.split('.'); return stepsOf(PIPELINES.find(x => x.id === p)).find(x => x.id === s); };
const slotIds = new Set(slotsOf().map(s => s.id));

// ---------------------------------------------------------------------------
section('1. Page Models : « Outil » sans case, variantes toujours au choix');
for (const id of TOOL_STEPS) {
  const s = stepOf(id);
  ok(s?.outil && /orchestrateur/i.test(s.outil.by) && s.outil.why.length > 30, `${id} : affichée « Outil », exécutée par « ${s?.outil?.by} », avec sa raison`);
  ok(!slotIds.has(id), `${id} : aucune case (ni menu de model, ni bouton de prompt)`);
}
ok(PIPELINES.flatMap(p => stepsOf(p).filter(s => s.outil).map(s => `${p.id}.${s.id}`)).sort().join() === [...TOOL_STEPS].sort().join(), 'seules ces quatre étapes sont « Outil »');
for (const id of MODEL_VARIANTS) {
  ok(slotIds.has(id), `${id} : variante toujours sélectionnable (elle passe par un model)`);
  ok(!stepOf(id.split('.').slice(0, 2).join('.')).outil, `${id} : son étape n’est pas « Outil »`);
}

// ---------------------------------------------------------------------------
section('2. Exécution inchangée');
{
  const engine = fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8');
  const codeSteps = engine.slice(engine.indexOf('const CODE_STEPS = {'));
  const byChain = (pipeline, slot) => catalogOf(pipeline).steps.filter(s => s.chain?.[0] === slot);
  for (const id of TOOL_STEPS) {
    const steps = byChain(id.split('.')[0], id);
    ok(steps.length && steps.every(s => s.kind === 'code' && s.handler && new RegExp(`\\n  async '?${s.handler}'?\\(`).test(codeSteps)),
      `${id} : étape du programme (handler ${steps.map(s => s.handler).join(', ')}), aucun tour de model`);
  }
  ok(!/\.outil\b/.test(engine), 'le moteur ne lit jamais le marqueur « outil » (affichage seul)');
  for (const id of MODEL_VARIANTS) {
    const [p, s] = id.split('.');
    const st = catalogOf(p).steps.find(x => x.id === s);
    ok(st?.kind === 'action' && /OUTIL_LOCAL=/.test(engine), `${id} : toujours un tour de model, à qui l’outil local est indiqué`);
  }
}

// ---------------------------------------------------------------------------
section('3. Réglages existants gardés, sans effet');
{
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-tool-steps-'));
  fs.mkdirSync(path.join(T, 'logs'));
  const OLD = { provider: 'anthropic', model: 'claude-haiku-5-5', at: '2026-10-01T00:00:00.000Z' };
  const routingFile = path.join(T, 'model-routing.json');
  fs.writeFileSync(routingFile, JSON.stringify({
    version: 2, history: [],
    assignments: Object.fromEntries(TOOL_STEPS.map(id => [id, OLD])),
    slotPrompts: { 'routage.affecter': { principal: { text: 'ancien prompt', at: OLD.at, by: 'test', model: 'anthropic:claude-haiku-5-5' } } },
  }, null, 2));
  const mr = createModelRouting({ root: T, cacheFile: path.join(T, 'logs', 'cat.json'), env: {}, which: async () => ({ bins: new Set(), py: new Set() }) });
  ok(!mr.effective().slots.some(s => TOOL_STEPS.includes(s.id)), 'les cases ne sont plus servies à la page');
  ok(mr.setAssignment('dev.vert', { provider: 'anthropic', model: 'claude-opus-5-5' }, 'test').ok, 'un autre choix s’enregistre');
  const raw = JSON.parse(fs.readFileSync(routingFile, 'utf8'));
  ok(TOOL_STEPS.every(id => raw.assignments[id]?.model === OLD.model) && raw.slotPrompts['routage.affecter']?.principal?.text === 'ancien prompt',
    'les anciens réglages restent dans model-routing.json (retour arrière possible)', JSON.stringify(raw.assignments));
  const r = mr.setAssignment('routage.affecter', { provider: 'anthropic', model: 'claude-opus-5-5' }, 'test');
  const p = mr.setSlotPrompt('reunion.verifier', 'principal', 'texte', 'test');
  ok(!r.ok && r.status === 404 && !p.ok && p.status === 404, 'aucun nouveau choix de model ni de prompt possible sur ces étapes (404)', JSON.stringify([r, p]));
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
