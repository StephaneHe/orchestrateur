#!/usr/bin/env node
// ============================================================================
// scripts/_test_explicit_model.mjs — « model explicite = aucun fallback »
// ============================================================================
//
// Règle utilisateur : « si un modèle est précisément demandé, aucun fallback
// n'est toléré ». On lance le VRAI scripts/dispatch.mjs de bout en bout, dans
// une racine jetable (DISPATCH_ROOT_FOR_TESTS : config.json, logs/, pas de
// .env), avec des doublures de `claude` (CLAUDE_BIN) et de `codex`
// (CODEX_BIN). Le drapeau de limite Claude est fleet-wide : il n'est posé QUE
// dans la racine jetable, jamais dans le vrai logs/. Aucun appel réseau :
// sans clé NVIDIA, le failover passe directement à la doublure codex.
//
//   node scripts/_test_explicit_model.mjs
// ============================================================================

import fs from 'node:fs';
import '../public/turn-core.js';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const TC = globalThis.TurnCore;   // règles 0.31.0 passées aux fonctions de server.js évaluées

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const scenario = (n) => console.log(`\n── ${n}`);

// ---------- racine jetable + doublures -------------------------------------

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'explicit-model-'));
const PROJ = path.join(T, 'proj');
fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef',
  defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: PROJ }, { name: 'M', path: PROJ },
    { name: 'W', path: PROJ, tools: 'Read,Edit,Write,Bash,WebFetch,WebSearch' }],
}));

// Doublure claude : sert le model demandé (--model), ou STUB_SERVE si posé ;
// STUB_LIMIT=1 ⇒ notice de limite de session + result en erreur (comme le CLI).
// Comme le vrai CLI, il y a un délai entre system/init et la suite (le vrai
// CLI fait au moins un aller-retour d'API avant tout message ou outil) :
// c'est dans cette fenêtre que dispatch.mjs doit arrêter un mauvais model.
const CLAUDE_STUB = path.join(T, 'claude-stub.mjs');
fs.writeFileSync(CLAUDE_STUB, `
const a = process.argv.slice(2);
if (process.env.STUB_ARGS) (await import('node:fs')).default.writeFileSync(process.env.STUB_ARGS, JSON.stringify(a));
const asked = a[a.indexOf('--model') + 1];
const served = process.env.STUB_SERVE || asked;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'sid-1', model: served });
setTimeout(() => {
  if (process.env.STUB_LIMIT === '1') {
    out({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your session limit · resets 3pm" }] }, session_id: 'sid-1' });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, duration_api_ms: 10, result: "You've hit your session limit · resets 3pm", session_id: 'sid-1' });
    process.exitCode = 1;
    return;
  }
  // STUB_SUBAGENT=<model>: a sub-agent (Agent tool) answers on its own model first; its
  // messages carry parent_tool_use_id, like the real CLI's stream-json.
  if (process.env.STUB_SUBAGENT) out({ type: 'assistant', parent_tool_use_id: 'toolu_sub1', message: { model: process.env.STUB_SUBAGENT, content: [{ type: 'text', text: 'sous-agent' }] }, session_id: 'sid-1' });
  const main = process.env.STUB_MAIN_LATE || served;
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: main, content: [{ type: 'text', text: 'fait par ' + main }] }, session_id: 'sid-1' });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: 'fait par ' + served, session_id: 'sid-1' });
}, 1500);
`);
// Doublure codex : réussit toujours, laisse une trace de son lancement.
const CODEX_STUB = path.join(T, 'codex-stub.mjs');
const CODEX_MARK = path.join(T, 'codex-ran.txt');
fs.writeFileSync(CODEX_STUB, `
require('fs').writeFileSync(${JSON.stringify(CODEX_MARK)}, process.argv.slice(2).join(' '));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'thread.started', thread_id: 'th-stub' });
out({ type: 'item.completed', item: { type: 'agent_message', text: 'fait par codex' } });
out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
`.replace("require('fs')", "(await import('node:fs')).default"));

const LOG = path.join(T, 'logs', 'M.jsonl');
const LIMIT = path.join(T, 'logs', 'claude-limited.until');
function reset() {
  for (const f of [LOG, LIMIT, CODEX_MARK, path.join(T, 'logs', 'M.session'), path.join(T, 'logs', 'claude-limit.json')]) { try { fs.rmSync(f); } catch {} }
}
function run(args, env = {}, project = 'M') {
  const LOG = path.join(T, 'logs', `${project}.jsonl`);
  if (project !== 'M') { try { fs.rmSync(LOG); } catch {} }
  const r = spawnSync(process.execPath, [DISPATCH, project, ...args, 'fais la tâche'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: '', NVIDIA_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '',
      DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: CLAUDE_STUB, CODEX_BIN: CODEX_STUB,
      CODEX_HOME: path.join(T, 'codex-home'),
      ...env,
    },
  });
  const events = fs.existsSync(LOG)
    ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
    : [];
  const results = events.filter(e => e.type === 'result');
  return { code: r.status, err: r.stderr || '', out: r.stdout || '', events, last: results[results.length - 1] || null, results };
}
const futureIso = () => new Date(Date.now() + 3600_000).toISOString();

// ---------- 1. limite simulée AU DÉMARRAGE ---------------------------------

scenario('limite Claude active au démarrage');
// 0.177.0: the marker is checked against the account before it refuses
// anything (scripts/claude-limit.mjs); here the limit is REAL (STUB_LIMIT=1:
// the check also gets the limit message). A marker with the quota back is
// covered by _test_claude_limit_lift.mjs.
reset(); fs.writeFileSync(LIMIT, futureIso());
let r = run(['--model', 'claude-opus-5'], { STUB_LIMIT: '1' });
ok(r.code === 1 && !fs.existsSync(CODEX_MARK), 'avec --model explicite : aucun failover (ni NVIDIA ni codex lancé)');
ok(r.events.some(e => e.type === 'system' && e.subtype === 'fallback_refused' && e.model_requested === 'claude-opus-5'),
   'la décision est journalisée : system/fallback_refused, model demandé');
ok(r.last?.is_error === true && r.last.subtype === 'error_model_unavailable' && r.last.model_unavailable === true,
   'le tour échoue proprement : result is_error (error_model_unavailable)');
ok(/model demandé claude-opus-5 indisponible : limite de session Claude .* aucun fallback \(règle utilisateur\)/.test(r.last?.result || ''),
   'cause explicite dans le result (texte du ✕ reçu par le chef)');
ok(r.last && !r.last.synthetic, 'result NON synthétique ⇒ le serveur notifie et réveille le chef en ✕');
ok(/fallback refusé : model explicite claude-opus-5/.test(r.err), 'trace console « fallback refusé : model explicite X »');

reset(); fs.writeFileSync(LIMIT, futureIso());
r = run([], { STUB_LIMIT: '1' });
ok(r.events.some(e => e.type === 'system' && e.subtype === 'failover' && e.to === 'nvidia-cascade'),
   'SANS --model : failover inchangé (bascule vers la cascade NVIDIA)');
ok(fs.existsSync(CODEX_MARK) && /--model gpt-5\.6-sol/.test(fs.readFileSync(CODEX_MARK, 'utf8')),
   '… puis, sans clé NVIDIA, repli codex FAILOVER_CODEX_MODEL comme avant');
ok(!r.events.some(e => e.subtype === 'fallback_refused'), '… et aucune trace de refus (la règle ne concerne que le model explicite)');

// ---------- 2. limite détectée PENDANT le tour ------------------------------

scenario('limite Claude détectée pendant le tour');
reset();
r = run(['--model', 'claude-opus-5'], { STUB_LIMIT: '1' });
ok(!fs.existsSync(CODEX_MARK) && !r.events.some(e => e.subtype === 'failover'), 'avec --model : pas de rejeu NVIDIA/codex');
ok(r.last?.subtype === 'error_model_unavailable' && /limite de session Claude/.test(r.last.result), 'échec explicite « limite de session »');
ok(fs.existsSync(LIMIT), 'le drapeau de limite est quand même posé (les dispatches sans model explicite doivent basculer)');

reset();
r = run([], { STUB_LIMIT: '1' });
ok(r.events.some(e => e.subtype === 'failover') && fs.existsSync(CODEX_MARK), 'sans --model : rejeu en failover, inchangé');

// ---------- 3. substitution silencieuse par le CLI --------------------------

scenario('model substitué par le CLI');
reset();
r = run(['--model', 'claude-opus-5'], { STUB_SERVE: 'claude-opus-5-5' });
ok(r.last?.subtype === 'error_model_unavailable' && /a servi « claude-opus-5-5 »/.test(r.last.result),
   'CLI qui sert claude-opus-5-5 pour claude-opus-5 ⇒ détecté (préfixe ≠ même model) et le tour échoue');
ok(r.events.find(e => e.subtype === 'fallback_refused')?.model_served === 'claude-opus-5-5', 'le model servi est consigné');
ok(!r.events.some(e => e.type === 'assistant' && /fait par/.test(JSON.stringify(e))),
   'arrêté dès system/init : aucun travail fait par le mauvais model');
ok(r.results.length === 1, 'un seul result dans le log : l’échec (le CLI tué n’a jamais conclu en ✓)');

reset();
r = run(['--model', 'claude-opus-5']);
ok(r.last?.subtype === 'success' && r.results.length === 1, 'model servi = model demandé : tour normal, un seul result');
reset();
r = run(['--model', 'claude-haiku-4-5'], { STUB_SERVE: 'claude-haiku-4-5-20251001' });
ok(r.last?.subtype === 'success', 'suffixe de date du même model toléré');
reset();
r = run([], { STUB_SERVE: 'claude-sonnet-5' });
ok(r.last?.subtype === 'success', 'sans --model : pas de vérification (comportement inchangé)');

// ---------- 3b. sous-agents (outil Agent) sur un autre model -----------------
// Incident 2026-11-15 (twice): a turn --model claude-opus-5-5 whose Agent-tool
// sub-agent ran on claude-sonnet-5-5 was stopped as a substitution. Sub-agent
// messages (parent_tool_use_id set) are not the turn's model: never judged.
scenario('sous-agent sur un autre model que le model explicite du tour');
reset();
r = run(['--model', 'claude-opus-5-5'], { STUB_SUBAGENT: 'claude-sonnet-5-5' });
ok(r.last?.subtype === 'success' && r.results.length === 1 && !r.events.some(e => e.subtype === 'fallback_refused'),
   'tour --model claude-opus-5-5, sous-agent sur claude-sonnet-5-5 : le tour continue (aucun faux arrêt)');
reset();
r = run(['--model', 'claude-opus-5-5'], { STUB_MAIN_LATE: 'claude-sonnet-5-5' });
ok(r.last?.subtype === 'error_model_unavailable' && /a servi « claude-sonnet-5-5 » \(message assistant\)/.test(r.last.result),
   'message du fil principal (parent_tool_use_id nul) sur un autre model : toujours arrêté');

// ---------- 4. codex à model explicite --------------------------------------

scenario('codex --model explicite : vérifié dans la rollout');
function rollout(model) {
  const d = new Date();
  const dir = path.join(T, 'codex-home', 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  fs.rmSync(path.join(T, 'codex-home'), { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-2026-01-01T00-00-00-th-stub.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: 'th-stub', source: 'exec' } }) + '\n' +
    JSON.stringify({ type: 'turn_context', payload: { model } }) + '\n');
}
reset(); rollout('gpt-6-astra');
r = run(['--provider', 'codex', '--model', 'gpt-6-astra']);
ok(r.last?.subtype === 'success' && r.events.some(e => e.subtype === 'model_verified' && e.model_served === 'gpt-6-astra'),
   'rollout = model demandé ⇒ model_verified, tour normal');
reset(); rollout('gpt-5.6-sol');
r = run(['--provider', 'codex', '--model', 'gpt-6-astra']);
ok(r.last?.subtype === 'error_model_unavailable' && /codex a servi « gpt-5\.6-sol »/.test(r.last.result),
   'rollout ≠ model demandé ⇒ tour en échec explicite');
reset(); fs.rmSync(path.join(T, 'codex-home'), { recursive: true, force: true });
r = run(['--provider', 'codex', '--model', 'gpt-6-astra']);
ok(r.last?.subtype === 'success' && r.events.some(e => e.subtype === 'model_unverified'),
   'rollout introuvable ⇒ « non vérifiable » journalisé, sans faire échouer le tour (rien de prouvé)');

// ---------- 5. file / pool / API : le model voyage intact -------------------

scenario('file et API : le model demandé n’est jamais réécrit');
{
  const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/model:\s+typeof req\.body\?\.model\s+=== 'string' \? req\.body\.model/.test(SRV), 'l’entrée de file garde le model du --model d’origine');
  // 0.41.0 : l'identifiant d'observation voyage aussi (obsId) ; le model, inchangé.
  // 0.44.0 : les models du mode double voyagent aussi ; le model, inchangé.
  ok(/\{ callback, source, model, provider, slot, ticket, newSession,( sameTask, resumeSession,)?( obsId,)?( secondModel, secondProvider, dualMode,)?( pipeline, pipelineResume, horsPipeline,( pipelineMode,)?)?( lane, ressources,)?( taskId,)? noQueueIfBusy: true \}/.test(SRV), 'le drain le repasse tel quel (spawnDirectDispatch → --model)');
  ok(/opts\.model === 'string' && opts\.model\) args\.push\('--model', opts\.model\)/.test(SRV), 'spawnDirectDispatch le transmet en --model ⇒ explicite côté dispatch.mjs');
  ok(/!ev\.synthetic && !ev\.model_unavailable &&/.test(SRV), 'pas de drain immédiat derrière un ✕ « model indisponible »');
  ok(/\[fallback-refusé\]/.test(SRV) && /debugLog\(msg\)/.test(SRV), 'le serveur trace [fallback-refusé] dans server-debug.log');
}

scenario('côté serveur : le ✕ part bien au chef');
{
  const { isPhantomResult, isQuestionResolved } = await import('./fleet-status-core.mjs');
  const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const a = SRV.indexOf('function reduceMusician(');
  const reduce = new Function('musicianAutoStates', 'isPhantomResult', 'isQuestionResolved', 'NEEDS_CHEF_RE', 'isAcknowledged', 'isConductorStop', 'stopInfo',
    `${SRV.slice(a, SRV.indexOf('\n}\n', a) + 2)}\nreturn reduceMusician;`)(new Map(), isPhantomResult, isQuestionResolved, /NEEDS_CHEF_INPUT:\s*([^\n]+)/i, TC.isAcknowledged, TC.isConductorStop, TC.stopInfo);
  reset(); fs.writeFileSync(LIMIT, futureIso());
  const rr = run(['--model', 'claude-opus-5', '--callback', 'chef'], { STUB_LIMIT: '1' });
  let out = null;
  for (const e of rr.events) out = reduce('M', e);
  ok(!isPhantomResult(rr.last), 'le result d’échec n’est jamais pris pour un « result fantôme »');
  ok(out.prevState === 'live' && out.newState === 'error', 'le musicien passe en « échec » (rouge), pas en « prêt »');
  ok(out.expectCallback === 'chef', 'l’attente --callback chef est honorée ⇒ notification ✕ + réveil du chef');
}

// ============================================================================
// 0.27.0 — --new-session, web pour codex, new-project --web
// ============================================================================

const SESS = path.join(T, 'logs', 'M.session');
const ARGS = path.join(T, 'stub-args.json');
const stubArgs = () => JSON.parse(fs.readFileSync(ARGS, 'utf8'));
const backups = () => fs.readdirSync(path.join(T, 'logs')).filter(f => f.startsWith('M.session.bak-'));
const clearBackups = () => backups().forEach(f => fs.rmSync(path.join(T, 'logs', f)));

scenario('--new-session : session neuve, ancienne archivée (jamais effacée)');
reset(); clearBackups(); fs.writeFileSync(SESS, 'old-sid');
r = run([], { STUB_ARGS: ARGS });
ok(stubArgs().includes('--resume') && stubArgs()[stubArgs().indexOf('--resume') + 1] === 'old-sid', 'sans le flag : --resume old-sid (inchangé)');
ok(backups().length === 0, '… et aucune archive');

reset(); fs.writeFileSync(SESS, 'old-sid');
r = run(['--new-session'], { STUB_ARGS: ARGS });
ok(!stubArgs().includes('--resume'), 'avec --new-session : le CLI est lancé SANS --resume');
const bk = backups();
ok(bk.length === 1 && fs.readFileSync(path.join(T, 'logs', bk[0]), 'utf8') === 'old-sid', 'l’ancien sidecar est archivé en .session.bak-<horodatage>, intact');
ok(fs.readFileSync(SESS, 'utf8') === 'sid-1', 'le session_id du nouveau tour devient le courant');
const up = r.events.find(e => e.type === 'user_prompt');
ok(up?.newSession === true && up.archivedSession === bk[0], 'le user_prompt trace newSession + archive (vérifiable dans le log)');
ok(r.last?.subtype === 'success', 'le tour se déroule normalement');

reset(); clearBackups();
r = run(['--new-session'], { STUB_ARGS: ARGS });
ok(!stubArgs().includes('--resume') && backups().length === 0 && r.last?.subtype === 'success', 'sans session existante : démarre à neuf, rien à archiver, pas d’erreur');

reset(); clearBackups(); fs.writeFileSync(SESS, 'old-sid');
r = run(['--new-session', '--provider', 'codex']);
ok(fs.readFileSync(SESS, 'utf8') === 'old-sid' && backups().length === 0, 'avec codex : ignoré, la session claude n’est PAS archivée (le prochain tour claude la reprend)');
ok(/--new-session ignoré avec --provider codex/.test(r.out), '… et c’est dit');

scenario('--new-session voyage avec l’entrée de file');
{
  const D = fs.readFileSync(DISPATCH, 'utf8');
  const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  // 0.101.0: with lanes, the queue decision is taken at the lane acquisition — also before archiving.
  const qIdx = D.indexOf('if (queueIfBusy && projectName !== CONDUCTOR');
  const laneQIdx = D.indexOf('const r = await postQueueIfBusy(got.rule ? {} : { noLane: true });', D.indexOf('if (TURN_LOCK && LANES_MAX > 1)'));
  const archIdx = D.indexOf('if (NEW_SESSION && provider === \'claude\')');
  ok(qIdx > 0 && archIdx > qIdx && laneQIdx > 0 && archIdx > laneQIdx, 'l’archivage n’a lieu qu’APRÈS la décision de file (une demande mise en file n’archive rien)');
  ok(/if \(NEW_SESSION\)\s+payload\.newSession = true;/.test(D), 'dispatch.mjs met newSession dans l’entrée postée au serveur');
  ok(/newSession: req\.body\?\.newSession === true \? true : undefined/.test(SRV), 'le serveur la conserve dans l’entrée de file');
  ok(/if \(opts\.newSession\) args\.push\('--new-session'\)/.test(SRV), 'et la repasse en --new-session au drain');
  ok(/if \(req\.body\?\.newSession === true\) dispatchArgs\.push\('--new-session'\)/.test(SRV), 'API : POST /api/dispatch {newSession:true} ⇒ --new-session');
}

scenario('codex : recherche web live pour un projet qui a le web');
reset();
r = run(['--provider', 'codex'], {}, 'W');
ok(fs.existsSync(CODEX_MARK) && / -c web_search=live /.test(' ' + fs.readFileSync(CODEX_MARK, 'utf8') + ' '),
   'projet avec WebFetch/WebSearch ⇒ codex exec -c web_search=live');
ok(r.events.find(e => e.type === 'system' && e.subtype === 'init')?.webSearch === 'live', 'tracé dans le system/init (webSearch: live)');
reset();
r = run(['--provider', 'codex']);
ok(fs.existsSync(CODEX_MARK) && !/web_search/.test(fs.readFileSync(CODEX_MARK, 'utf8')), 'projet sans outils web ⇒ rien de passé (défaut de codex)');

scenario('new-project.mjs hérite du défaut (web + lecture pour tous, 0.28.0)');
{
  fs.cpSync(path.join(ROOT, 'templates'), path.join(T, 'templates'), { recursive: true });
  const FULL = 'Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob';
  const cfg0 = JSON.parse(fs.readFileSync(path.join(T, 'config.json'), 'utf8'));
  cfg0.defaults.allowedTools = FULL;             // le défaut réel de la flotte
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(cfg0, null, 2) + '\n');
  const NP = path.join(ROOT, 'scripts', 'new-project.mjs');
  const np = (...args) => spawnSync(process.execPath, [NP, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: T } });
  const cfg = () => JSON.parse(fs.readFileSync(path.join(T, 'config.json'), 'utf8'));
  const entry = (n) => cfg().projects.find(p => p.name === n);

  let o = np('Alpha', '--path', path.join(T, 'dev', 'Alpha'));
  ok(o.status === 0 && entry('Alpha') && !entry('Alpha').tools, 'nouveau projet : pas d’override, il HÉRITE du défaut (web + lecture)');
  ok(o.stdout.includes(`: ${FULL}`) && !/AUCUN accès web/.test(o.stdout), 'le résumé montre les outils hérités, sans alerte');
  o = np('Beta', '--path', path.join(T, 'dev', 'Beta'), '--tools', 'Read,Bash');
  ok(o.status === 0 && !entry('Beta').tools, '--tools plus étroit que le défaut : ignoré, jamais moins que le défaut');
  o = np('Gamma', '--path', path.join(T, 'dev', 'Gamma'), '--tools', 'Read,Agent');
  ok(entry('Gamma')?.tools === `${FULL},Agent`, '--tools avec un outil en plus : défaut + cet outil');
  o = np('Delta', '--path', path.join(T, 'dev', 'Delta'), '--web');
  ok(o.status === 0 && !entry('Delta').tools && /--web est obsolète/.test(o.stderr), '--web : accepté, obsolète, sans effet (le web est déjà là)');
  const others = cfg().projects.filter(p => !['Alpha', 'Beta', 'Gamma', 'Delta'].includes(p.name));
  ok(JSON.stringify(others) === JSON.stringify(cfg0.projects), 'aucune autre entrée n’est touchée');
}


fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
