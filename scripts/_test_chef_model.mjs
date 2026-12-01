#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_model.mjs — the « Chef » case of the Models page (0.245.0)
// ============================================================================
//
// Protects the user request of 2026-12-01: « Fait en sorte que le modèle utilisé
// pour le chef puisse être configurable séparément du reste dans la page Models ».
// On shipped code (scripts/chef-model.mjs, scripts/model-routing.mjs, the real
// scripts/dispatch.mjs with a claude stand-in, in a throwaway root):
//   1. only models able to hold the chef's role are offered, each exclusion has its reason;
//   2. the choice is stored in model-routing.json (never config.json), apart from the
//      routage.* cases, with its history; « back to default » removes it;
//   3. a chef turn runs on the chosen model, read at each turn (no restart), slot
//      chef-2 included; a musician keeps its own model; a --model of the turn wins;
//   4. explicit model = no fallback: unavailable ⇒ the chef turn fails with a clear
//      message naming the case and how to go back to the default;
//   5. the model really used is read back from the chef's log.
// HTTP journey `chef-model` and browser journey `models-chef` of the non-regression.
//
//   node scripts/_test_chef_model.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { chefIncompatibility, chefChoices, choiceOf, readChefModel, chefTurnModel, lastChefModel, lastModelOfLines, CHEF_MODEL_KEY } from './chef-model.mjs';
import { createModelRouting } from './model-routing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const section = (n) => console.log(`\n${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-model-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });

// ---------- 1. eligible models ---------------------------------------------
section('1. only models able to hold the chef role');
const catalog = { providers: {
  anthropic: { models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'].map(id => ({ id, label: id, caps: ['text', 'vision'] })) },
  openai: { models: [{ id: 'gpt-6-astra', caps: ['text'] }] },
  nvidia: { models: [{ id: 'z-ai/glm-5.3', caps: ['text'] }] },
  openrouter: { models: [] },
} };
const ch = chefChoices(catalog);
ok(ch.eligible.map(m => m.id).join(',') === 'claude-opus-5-5,claude-sonnet-5-5,claude-fable-5-2', `proposés : ${ch.eligible.map(m => m.id).join(', ')}`);
ok(ch.excluded.some(x => x.model === 'claude-haiku-5-5' && /longue session/.test(x.reason)), 'Haiku exclu, avec sa raison');
for (const p of ['openai', 'nvidia', 'openrouter']) ok(ch.excluded.some(x => x.provider === p && !x.model && /session Claude Code/.test(x.reason)), `${p} exclu, avec sa raison`);
ok(chefIncompatibility('anthropic', 'claude-opus-5-5') === null, 'Opus accepté');
ok(!!chefIncompatibility('openai', 'gpt-6-astra'), 'un model OpenAI refusé');
ok(!!chefIncompatibility('anthropic', 'claude-x', { id: 'claude-x', unavailable: true }), 'un model annoncé non disponible refusé');
ok(choiceOf({ chefModel: { provider: 'openai', model: 'gpt-6' } }) === null && choiceOf({ chefModel: { provider: 'anthropic', model: 'a b' } }) === null, 'un choix stocké invalide est ignoré');
ok(chefTurnModel({ flagModel: 'm1', choice: { model: 'm2' } }).source === 'flag', 'ordre : --model du tour > case Chef');
ok(chefTurnModel({ choice: { model: 'm2' }, project: { model: 'm3' } }).model === 'm2', 'case Chef > model du projet chef');
ok(chefTurnModel({ defaults: { model: 'd' } }).source === 'default', 'sans choix : défaut général');

// ---------- 2. stored apart, in model-routing.json -------------------------
section('2. stored in model-routing.json, apart from routage.*');
const R = path.join(T, 'routing');
fs.mkdirSync(R, { recursive: true });
fs.writeFileSync(path.join(R, 'config.json'), '{"untouched":true}');
fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: { 'routage.chef': { provider: 'anthropic', model: 'claude-sonnet-5-5' } }, history: [] }));
const mr = createModelRouting({ root: R, cacheFile: path.join(R, 'cache.json'), fetch: async () => { throw new Error('hors ligne'); }, env: { CODEX_HOME: R }, which: async () => ({ bins: new Set(), py: new Set() }) });
await mr.getCatalog();
let r = mr.setChefModel({ provider: 'openai', model: 'gpt-6-astra' }, 'test');
ok(!r.ok && r.status === 400 && /rôle du chef/.test(r.error), `model hors rôle refusé (${r.error})`);
r = mr.setChefModel({ provider: 'anthropic', model: 'claude-haiku-5-5' }, 'test');
ok(!r.ok && r.status === 400, 'Haiku refusé à l’écriture aussi');
r = mr.setChefModel({ provider: 'anthropic', model: 'claude-fable-5-2' }, 'test');
ok(r.ok && r.changed && r.chefModel?.model === 'claude-fable-5-2', 'Fable enregistré');
let data = JSON.parse(fs.readFileSync(path.join(R, 'model-routing.json'), 'utf8'));
ok(data[CHEF_MODEL_KEY]?.model === 'claude-fable-5-2' && data[CHEF_MODEL_KEY].by === 'test', 'écrit dans model-routing.json (chefModel)');
ok(data.assignments['routage.chef']?.model === 'claude-sonnet-5-5', 'la case routage.chef est intacte (indépendante)');
ok(fs.readFileSync(path.join(R, 'config.json'), 'utf8') === '{"untouched":true}', 'config.json jamais écrit');
ok(data.history.some(h => h.task === 'chef' && h.to === 'anthropic:claude-fable-5-2'), 'historique : task « chef »');
ok(readChefModel(R)?.model === 'claude-fable-5-2', 'relu par readChefModel (ce que lit dispatch.mjs)');
ok(mr.view().chefModel?.model === 'claude-fable-5-2', 'exposé par la vue de la page Models');
r = mr.setChefModel({ provider: 'anthropic', model: 'claude-fable-5-2' }, 'test');
ok(r.ok && !r.changed, 'même choix : rien n’est réécrit');
r = mr.setChefModel(null, 'test');
data = JSON.parse(fs.readFileSync(path.join(R, 'model-routing.json'), 'utf8'));
ok(r.ok && r.changed && !(CHEF_MODEL_KEY in data) && readChefModel(R) === null, 'revenir au défaut retire le choix');

// ---------- 3/4. the real dispatch ------------------------------------------
section('3. a chef turn runs on the case model; 4. no fallback');
const D = path.join(T, 'disp');
const PROJ = path.join(D, 'proj');
fs.mkdirSync(path.join(D, 'logs'), { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(D, 'config.json'), JSON.stringify({
  conductor: 'chef',
  defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: PROJ }, { name: 'M', path: PROJ }],
}));
const STUB = path.join(D, 'claude-stub.mjs');
fs.writeFileSync(STUB, `
const a = process.argv.slice(2);
const asked = a[a.indexOf('--model') + 1];
const served = process.env.STUB_SERVE || asked;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'sid-1', model: served });
setTimeout(() => {
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: served, content: [{ type: 'text', text: 'fait par ' + served }] }, session_id: 'sid-1' });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: 'fait par ' + served, session_id: 'sid-1' });
}, 800);
`);
const setCase = (model) => fs.writeFileSync(path.join(D, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, history: [], ...(model ? { chefModel: { provider: 'anthropic', model } } : {}) }));
function run(project, args = [], env = {}) {
  const log = path.join(D, 'logs', `${project}.jsonl`);
  for (const f of [log, path.join(D, 'logs', `${project}.session`)]) { try { fs.rmSync(f); } catch {} }
  const p = spawnSync(process.execPath, [DISPATCH, project, ...args, 'fais le point'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, ANTHROPIC_API_KEY: '', NVIDIA_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_TURN_PROJECT: '',
      DISPATCH_ROOT_FOR_TESTS: D, CLAUDE_BIN: STUB, CODEX_BIN: STUB, CODEX_HOME: path.join(D, 'codex-home'), ...env },
  });
  const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  return { code: p.status, err: p.stderr || '', events, init: events.find(e => e.subtype === 'init'), prompt: events.find(e => e.type === 'user_prompt'), last: events.filter(e => e.type === 'result').pop() || null, log };
}

setCase('claude-sonnet-5-5');
let t = run('chef');
ok(t.init?.model === 'claude-sonnet-5-5' && t.last?.is_error === false, `tour du chef sur le model de la case (servi : ${t.init?.model}, code ${t.code})`);
ok(t.prompt?.chefModel?.model === 'claude-sonnet-5-5' && t.prompt.chefModel.source === 'chef-case', 'trace user_prompt.chefModel');
ok(lastChefModel(t.log)?.model === 'claude-sonnet-5-5', '5. model réellement utilisé relu dans le journal du chef');

setCase('claude-fable-5-2');
t = run('chef');
ok(t.init?.model === 'claude-fable-5-2', 'changé dans model-routing.json : appliqué au tour suivant, sans redémarrage');

t = run('chef', ['--pool-assign'], { DISPATCH_SLOT: '2' });
ok(t.init?.model === 'claude-fable-5-2', `slot chef-2 du pool : même model (servi : ${t.init?.model}, code ${t.code})`);

t = run('M');
ok(t.init?.model === 'claude-opus-4-8' && !t.prompt?.chefModel, 'un musicien garde son model (défaut général)');

t = run('chef', ['--model', 'claude-opus-5-5']);
ok(t.init?.model === 'claude-opus-5-5' && !t.prompt?.chefModel, 'un --model du tour l’emporte sur la case');

setCase('claude-sonnet-5-5');
t = run('chef', [], { STUB_SERVE: 'claude-opus-4-8' });
ok(t.last?.is_error === true && t.last.subtype === 'error_model_unavailable', `model indisponible (un autre a servi) : le tour échoue (${t.last?.subtype})`);
ok(/case « Chef » de la page Models/.test(t.last?.result || '') && /Revenir au défaut/.test(t.last?.result || ''), 'message clair : la case Chef et comment revenir au défaut');
ok(!t.events.some(e => e.type === 'assistant' && e.message?.model === 'claude-opus-4-8' && /fait par/.test(JSON.stringify(e.message.content))), 'rien n’est exécuté par un autre model');
const lu = lastChefModel(t.log);
ok(lu?.failed === true && lu.requested === 'claude-sonnet-5-5', 'l’échec est relu (dernier tour en échec, model demandé)');

setCase(null);
t = run('chef');
ok(t.init?.model === 'claude-opus-4-8' && !t.prompt?.chefModel, 'sans choix : défaut général, comme avant');

// ---------- 5. log reader edge cases ----------------------------------------
section('5. last model read from the log');
ok(lastModelOfLines([]) === null, 'journal vide : rien');
ok(lastModelOfLines([JSON.stringify({ type: 'assistant', message: { model: '<synthetic>' } }), JSON.stringify({ type: 'assistant', parent_tool_use_id: 'x', message: { model: 'claude-haiku-5-5' } })]) === null,
  'un message synthétique ou d’un sous-agent n’est pas le model du chef');

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
