#!/usr/bin/env node
// ============================================================================
// scripts/_test_loop_guard.mjs — fewer loops in a pipeline run (lot 4, 0.207.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle. a moins preuve du contraire je ne crois pas que d'autres modèles
// fassent du aussi bon travail » — lot 4 of the chef's study of slow runs
// (25 % of the steps taken again at psyAI; items already covered by the code
// sent through a red test). Protects the three levers of loop-guard.mjs:
//
//   0. levers off by default, frozen per run;
//   1. pure rules: two identical refusals, change of method, structural block,
//      direct task argv, classifier hints, « déjà couvert » mark;
//   2. pause « structural »: its cause, the « tâche directe » option, its word;
//   3. classifier prompts carry the hints only with routeHints;
//   4. real engine — methodChange OFF: a mechanical edit that must touch a test
//      loops until its limit; ON: paused at the first refusal, direct task
//      offered, then relaunched outside any pipeline by « tâche directe »;
//   5. real engine — two identical refusals: the next try is told to change its
//      method and gets one more try (the run goes on instead of pausing);
//   6. real engine — coveredScan: the test list is told to mark covered items,
//      the proof is checked by the program and the Red step knows it at once.
//
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_loop_guard.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as Loop from './loop-guard.mjs';
import { TUNING_LEVERS, runTuning } from './pipeline-tuning.mjs';
import { diagnosePause, smartMenu, fixMenu, checkMenu, matchOptionKey, OPTION_KEYS } from './pause-diagnosis.mjs';
import { classificationPrompt, routingTaskPrompt, classifyEntry } from './pipeline-classify.mjs';
import { timeoutVerdict, USER_ONLY_LIMITS } from './pause-timeout.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const LEVERS = ['methodChange', 'routeHints', 'coveredScan'];

// ---------------------------------------------------------------------------
section('0. Interrupteurs');
{
  ok(LEVERS.every(l => l in TUNING_LEVERS), `trois interrupteurs : ${LEVERS.join(', ')}`);
  const T0 = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-loop-t-'));
  ok(LEVERS.every(l => runTuning({}, T0, 'P')[l] === false), 'absents de model-routing.json : coupés');
  ok(LEVERS.every(l => runTuning({ tuning: { chefPauses: true } }, T0, 'P')[l] === false), 'exécution partie sans eux : coupés, même allumés ensuite');
  fs.rmSync(T0, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('1. Règles pures');
{
  const w1 = 'la suite échoue encore : ✖ pipe item 2 (12.5ms)';
  const w2 = 'la suite échoue encore : ✖ pipe item 2 (9.1ms)';
  ok(!Loop.secondIdentical([w1]) && Loop.secondIdentical([w1, w2]) && !Loop.secondIdentical([w1, 'artefact rouge.md absent ou vide']), 'deux refus identiques (chiffres à part) : oui ; un seul, ou deux différents : non');
  const d = diagnosePause({ limit: 'green', step: { id: 'vert', label: 'Vert' }, why: w2, attempts: [w1, w2], testOutput: '✖ pipe item 2\n  AssertionError: 4 !== 5' });
  const m = Loop.methodChangeText(d, smartMenu(d, { step: { id: 'vert', label: 'Vert' } }));
  ok(d.repeated && /^CHANGER D’APPROCHE/.test(m) && /deux refus identiques/.test(m) && !/décision prise à la pause/.test(m) && /hypothèse de cause AVANT/.test(m), 'changement de méthode = consigne « changer d’approche » de la cause, donnée par l’orchestrateur', m);
  const g = Loop.methodChangeText({ kind: 'unknown', cause: 'motif X' }, { options: [] });
  ok(/^CHANGER D’APPROCHE \(deux refus identiques, cause : motif X\)/.test(g) && /méthode différente/.test(g), 'sans option dédiée : consigne générique de changement de méthode');
  const tw = 'fichiers de test modifiés (interdit à cette étape) : test/pipe.test.mjs';
  const dv = diagnosePause({ limit: 'green', step: { id: 'vert' }, why: tw, attempts: [tw] });
  ok(dv.kind === 'scope_violation', `refus « fichiers de test modifiés » = débordement de périmètre (${dv.kind})`);
  const b1 = Loop.structuralBlock({ stepId: 'vert', kind: 'mecanique', d: dv, whys: [tw] });
  ok(b1?.reason === 'mecanique-tests' && b1.files.join() === 'test/pipe.test.mjs' && /mécanique/.test(b1.why), 'mode mécanique + test à modifier : impossible dès le premier refus', JSON.stringify(b1));
  ok(Loop.structuralBlock({ stepId: 'vert', kind: 'simple', d: dv, whys: [tw] }) === null, 'même refus hors mode mécanique, une fois : pas encore structurel');
  const b2 = Loop.structuralBlock({ stepId: 'vert', kind: 'simple', d: dv, whys: [tw, tw] });
  ok(b2?.reason === 'out-of-scope', 'le même fichier hors périmètre deux fois : impossible');
  ok(Loop.structuralBlock({ stepId: 'vert', kind: 'mecanique', d: { kind: 'code_wrong' }, whys: [w1, w2] }) === null, 'un code qui ne passe pas n’est jamais « impossible »');
  const a = Loop.directTaskArgs({ dispatchScript: 'd.mjs', project: 'P', reason: 'r  x', callback: 'chef', source: 'chef' });
  ok(a.join(' ') === 'd.mjs P --prompt-stdin --hors-pipeline r x --queue-if-busy --callback chef --source chef', `tâche directe : hors pipeline, en file, rappel gardé (${a.join(' ')})`);
  const tp = Loop.directTaskPrompt('Renomme foo en bar', 'pourquoi', 'p-1');
  ok(tp.startsWith('Renomme foo en bar') && /p-1/.test(tp) && /non commité/.test(tp), 'la demande d’origine est transmise telle quelle, avec la note');
  const h = Loop.routeHintRules(['dev', 'traduction', 'exploitation', 'operations', 'discussion']);
  ok(/→ traduction, never dev/.test(h) && /→ exploitation or operations, never dev/.test(h) && /never "mecanique"/.test(h), 'aiguillage : contenu → traduction, opération → voies légères, test à changer ≠ mécanique');
  const h2 = Loop.routeHintRules(['dev', 'redaction', 'discussion']);
  ok(!/traduction|exploitation/.test(h2) && /→ redaction, never dev/.test(h2), 'seulement les pipelines proposés au classement');
  ok(Loop.coveredClaimOf('(tests: 1) (déjà couvert: src/a.mjs:12) trouve x') === 'src/a.mjs:12' && Loop.coveredClaimOf('(tests: 1) (deja_couvert: abc1234) y') === 'abc1234' && !Loop.coveredClaimOf('(tests: 1) trouve x'), 'marque « déjà couvert » lue sur une case');
  ok(/déjà couvert: /.test(Loop.coveredListLine()), 'consigne de la liste de tests : la marque et sa preuve');
  ok(/preuve vérifiée par l’orchestrateur : src\/a\.mjs:12/.test(Loop.coveredHintLines('src/a.mjs:12', [{ kind: 'file', ref: 'src/a.mjs', line: 12 }])[0])
    && /ne t’y fie pas/.test(Loop.coveredHintLines('x.mjs', [])[0]) && !Loop.coveredHintLines(null).length, 'consigne de l’étape Rouge : preuve vérifiée, ou introuvable (ignorée)');
}

// ---------------------------------------------------------------------------
section('2. Pause « structural » : la cause, la tâche directe');
{
  const d = diagnosePause({ limit: 'structural', step: { id: 'vert', label: 'Vert' }, why: 'fichiers de test modifiés : t.mjs', extra: { reason: 'mecanique-tests', why: 'la modification est mécanique mais exige des tests', files: ['t.mjs'] } });
  ok(d.kind === 'structural' && /ne peut pas réussir par construction/.test(d.cause) && /tâche directe/.test(d.cause), `cause énoncée (${d.cause})`);
  const menu = fixMenu(d, smartMenu(d, { step: { id: 'vert', label: 'Vert' } }));
  ok(menu.options.map(o => o.key).join() === 'tâche directe,abandonner' && menu.recommend.key === 'tâche directe' && menu.options[0].effect?.direct === true, `choix : tâche directe (recommandée), abandonner (${menu.options.map(o => o.key)})`);
  ok(checkMenu(d, menu).length === 0, 'menu conforme aux règles des pauses');
  ok(OPTION_KEYS['tâche directe'] === 'resume' && matchOptionKey('tâche directe') === 'tâche directe' && matchOptionKey('Tâche directe, merci') === 'tâche directe', 'mot « tâche directe » reconnu dans une réponse');
  // The direct task leaves the pipelines: the user's choice, never applied by the pause timeout (0.202.0).
  const tv = timeoutVerdict({ status: 'paused', tuning: { pauseTimeout: true }, pausedLimit: 'structural', pausedAt: '2026-01-01T00:00:00Z', diagnosis: { recommend: { key: 'tâche directe' } } }, { now: Date.parse('2026-01-02T00:00:00Z') });
  ok(/décision de l’utilisateur/.test(tv.reason), 'refusé parce que c’est une décision de l’utilisateur');
  ok(USER_ONLY_LIMITS.includes('structural') && tv.due === false, `pause « structural » jamais tranchée par le délai sans réponse (${tv.reason})`);
}

// ---------------------------------------------------------------------------
section('3. Classement : l’aiguillage seulement avec routeHints');
{
  const choices = [{ id: 'dev', label: 'Dev' }, { id: 'traduction', label: 'Traduction' }, { id: 'discussion', label: 'Discussion' }];
  ok(!/AVOID LOOPS/.test(classificationPrompt('x', {}, choices)) && /AVOID LOOPS/.test(classificationPrompt('x', {}, choices, null, { routeHints: true })), 'demande d’entrée : règles ajoutées seulement allumé');
  ok(!/AVOID LOOPS/.test(routingTaskPrompt({ projet: 'P', demande: 'x' }, {}, choices)) && /AVOID LOOPS/.test(routingTaskPrompt({ projet: 'P', demande: 'x' }, {}, choices, { routeHints: true })), 'tâche du Routage : idem');
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-loop-c-'));
  const write = (tuning) => fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } }, enforcement: { tuning } }));
  const seen = [];
  const oneShot = async (p) => { seen.push(p); return { ok: true, text: '{"pipeline":"dev","mode":"leger","nature":"bugfix","raison":"r"}' }; };
  write({});
  await classifyEntry({ root: R, logsDir: null, text: 'corrige le test faux', project: 'P', oneShot });
  write({ routeHints: ['P'] });
  await classifyEntry({ root: R, logsDir: null, text: 'corrige le test faux', project: 'P', oneShot });
  await classifyEntry({ root: R, logsDir: null, text: 'corrige le test faux', project: 'Q', oneShot });
  ok(!/AVOID LOOPS/.test(seen[0]) && /AVOID LOOPS/.test(seen[1]) && !/AVOID LOOPS/.test(seen[2]), 'interrupteur relu à chaque appel, par projet');
  fs.rmSync(R, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Throwaway root + notification listener (chef)
// ---------------------------------------------------------------------------
const srv = http.createServer((req, res) => { req.on('data', () => {}); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-loop-guard-'));
const P = path.join(T, 'proj');
for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
const routing = (tuning) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
  history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'], ...(tuning ? { tuning } : {}) },
}));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
fs.writeFileSync(path.join(P, 'test', 'pipe.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
const H0 = g('rev-parse', 'HEAD').stdout.trim();
const reset = () => { g('reset', '-q', '--hard', H0); g('clean', '-qfd', '-e', '.orchestrateur'); try { fs.rmSync(path.join(T, 'logs', 'P.session'), { force: true }); } catch {} };
const RECORD = path.join(T, 'handoff.ndjson');
const PROMPTS = path.join(T, 'prompts.ndjson');
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_BASCULE_RECORD: RECORD, FAKE_CLAUDE_DUMP_PROMPT: PROMPTS, ORCH_PAUSE_MODEL_DIAG: '0' };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL',
  'FAKE_PIPE_BAD', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_REVIEW_ITEM', 'FAKE_PIPE_ITEMS', 'FAKE_PIPE_BIG', 'FAKE_PIPE_REFACTOR', 'FAKE_PIPE_COVERED', 'FAKE_PIPE_ITEM_SUFFIX', 'ORCH_PIPE_ITEMS']) delete baseEnv[k];
const dispatch = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 300_000);
  c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
});
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
const prompts = () => { try { return fs.readFileSync(PROMPTS, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).map(p => String(p.prompt ?? p.text ?? p)); } catch { return []; } };
const go = async (args, env) => {
  const n0 = logOf().length;
  try { fs.rmSync(PROMPTS, { force: true }); } catch {}
  const r = await dispatch(args, env);
  const evs = logOf().slice(n0);
  return { ...r, evs, run: evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run, limit: evs.find(e => e.type === 'notification' && e.subtype === 'pipeline_limit')?.limit || null };
};
const MECA = ['Renomme la fonction id en identite partout', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'mecanique'];

// ---------------------------------------------------------------------------
section('4. Vrai moteur : étape impossible (mode mécanique, test à modifier)');
routing(null);
let r = await go(MECA, { FAKE_PIPE_BAD: 'vert' });
let s = r.run ? runState(r.run) : {};
const vertOff = (s.steps || []).filter(x => x.id === 'vert' && x.status === 'refused').length;
ok(r.code === 2 && r.limit === 'green' && vertOff >= 3, `coupé : l’étape est rejouée jusqu’à sa limite (${vertOff} refus, pause « ${r.limit} »)`, r.out.slice(-1000));
reset();
routing({ methodChange: true });
r = await go(MECA, { FAKE_PIPE_BAD: 'vert' });
s = r.run ? runState(r.run) : {};
const vertOn = (s.steps || []).filter(x => x.id === 'vert' && x.status === 'refused').length;
const st = r.evs.find(e => e.subtype === 'pipeline_structural');
ok(r.code === 2 && r.limit === 'structural' && vertOn === 1 && st?.reason === 'mecanique-tests', `allumé : pause aussitôt après UN refus (${vertOn}), cause nommée`, r.out.slice(-1000));
const res = r.evs.find(e => e.type === 'result')?.result || '';
ok(/ne peut pas réussir par construction/.test(res) && /tâche directe/.test(res) && s.diagnosis?.recommend?.key === 'tâche directe', 'le message de la pause dit pourquoi et recommande la tâche directe', res.slice(0, 900));
try { fs.rmSync(RECORD, { force: true }); } catch {}
r = await go(['tâche directe']);
s = runState(s.run);
const rec = fs.existsSync(RECORD) ? fs.readFileSync(RECORD, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
ok(r.code === 0 && rec.length === 1 && rec[0].argv.includes('--hors-pipeline') && rec[0].argv.includes('--queue-if-busy') && /^Renomme la fonction id/.test(rec[0].text), 'réponse « tâche directe » : même demande relancée hors pipeline, en file', JSON.stringify(rec).slice(0, 600));
ok(s.direct?.launched === true && r.evs.some(e => e.subtype === 'pipeline_direct_task') && !r.evs.some(e => e.subtype === 'pipeline_step_start'), 'exécution close sans nouvel essai de l’étape impossible');
reset();

// ---------------------------------------------------------------------------
section('5. Vrai moteur : deux refus identiques → l’essai suivant change de méthode');
const LIGHT = ['Ajoute la multiplication par deux', '--pipeline', 'dev', '--mode', 'complet'];
routing(null);
r = await go(LIGHT, { FAKE_PIPE_BAD: 'comprendre:2', FAKE_PIPE_ITEMS: '1' });
ok(r.code === 2 && r.limit === 'criteria' && !r.evs.some(e => e.subtype === 'pipeline_method_change'), `coupé : deux refus de « Comprendre », pause (${r.limit})`, r.out.slice(-800));
reset();
routing({ methodChange: true });
r = await go(LIGHT, { FAKE_PIPE_BAD: 'comprendre:2', FAKE_PIPE_ITEMS: '1' });
s = r.run ? runState(r.run) : {};
const mc = r.evs.find(e => e.subtype === 'pipeline_method_change');
const third = prompts().filter(p => /^PIPELINE_STEP=comprendre/m.test(p)).at(-1) || '';
ok(mc?.pipeline.step === 'comprendre' && mc.extraTry === true, 'au 2ᵉ refus identique : changement de méthode, un essai de plus accordé', JSON.stringify(mc || {}).slice(0, 500));
ok(/CHANGER D’APPROCHE \(deux refus identiques/.test(third), 'le 3ᵉ essai reçoit la consigne de changer de méthode', third.slice(-800));
ok(r.limit !== 'criteria' && (s.steps || []).some(x => x.id === 'comprendre' && x.status === 'ok') && (s.methodChanges || []).length === 1, `l’exécution continue au lieu de s’arrêter (fin : ${s.status}, code ${r.code})`, r.out.slice(-800));
reset();

// ---------------------------------------------------------------------------
section('6. Vrai moteur : « déjà couvert » repéré dès la liste de tests');
const FULL = ['Ajoute la multiplication par deux', '--mode', 'complet'];
const COVER = { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_COVERED: '1', FAKE_PIPE_ITEM_SUFFIX: ' (déjà couvert: src/pipe.mjs:1)' };
routing(null);
r = await go(FULL, COVER);
let ps = prompts();
ok(!ps.some(p => /déjà couvert: <fichier/.test(p)) && !r.evs.some(e => e.subtype === 'pipeline_covered_claim'), 'coupé : ni consigne à la liste, ni preuve vérifiée');
reset();
routing({ coveredScan: true });
r = await go(FULL, COVER);
ps = prompts();
s = r.run ? runState(r.run) : {};
const cc = r.evs.find(e => e.subtype === 'pipeline_covered_claim');
ok(ps.some(p => /^PIPELINE_STEP=liste-tests/m.test(p) && /déjà couvert: <fichier/.test(p)), 'la liste de tests est priée de marquer les comportements déjà assurés');
ok(cc?.verified === true && cc.proofs?.[0]?.ref === 'src/pipe.mjs', 'la preuve de la marque est vérifiée par le programme', JSON.stringify(cc || {}));
const red = ps.find(p => /^PIPELINE_STEP=rouge/m.test(p)) || '';
ok(/DÉJÀ COUVERT ANNONCÉ \(preuve vérifiée par l’orchestrateur : src\/pipe\.mjs:1\)/.test(red), 'l’étape Rouge le sait dès son premier essai', red.slice(0, 900));
const reds = (s.steps || []).filter(x => x.id === 'rouge');
ok(reds.length === 1 && reds[0].status === 'ok' && !(s.steps || []).some(x => x.id === 'vert' && x.item === 1 && x.status !== 'skipped'), `item couvert en un seul essai de Rouge, sans 4b (${reds.map(x => x.status)})`);
reset();
r = await go(FULL, { ...COVER, FAKE_PIPE_ITEM_SUFFIX: ' (déjà couvert: src/absent.mjs:3)' });
const cc2 = r.evs.find(e => e.subtype === 'pipeline_covered_claim');
const red2 = prompts().find(p => /^PIPELINE_STEP=rouge/m.test(p)) || '';
ok(cc2 && cc2.verified === false && /ne t’y fie pas/.test(red2), 'preuve introuvable : dite, et l’étape traite l’item normalement', JSON.stringify(cc2 || {}));
reset();

srv.close();
try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
