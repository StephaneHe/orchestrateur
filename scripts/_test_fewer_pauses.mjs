#!/usr/bin/env node
// ============================================================================
// scripts/_test_fewer_pauses.mjs — lot 3 « Moins de pauses » (0.202.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle. a moins preuve du contraire je ne crois pas que d'autres modèles
// fassent du aussi bon travail ». Lot 3:
//   - known process pauses are settled by the code (extend when the end is
//     near, split when too big, hand the delivery to the model after a first
//     failure that names no test), traced and reported to the chef;
//   - a step may modify a test the request is precisely about (or a file under
//     tests/ that is not a test, like a helper);
//   - any pause left unanswered past a configurable delay gets its recommended
//     choice applied, with a return point when possible (never product,
//     irreversible or guardrail decisions).
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. codeDecision: the three rules, nothing else; once per pause, capped per
//      run; never the chef's Routage;
//   2. test-scope: a test named by the request, a helper under tests/, nothing
//      else; an ambiguous file name is not matched;
//   3. pause-timeout: due only past the delay, lever frozen per run; never a
//      user decision (authorization, deletion, abandon, model, repair); a git
//      return point; once per pause;
//   4. real dispatch.mjs + engine + fake claude: a too-big list is extended or
//      split by the code with no question to anyone, the chef gets a report,
//      the resume applies the effect and is recorded « by code »; lever off =
//      the same pause is asked to the user, as before;
//   5. real engine: a step that edits the test the request names is accepted
//      (lever on), refused as before (lever off);
//   6. the server sweeps the timeouts; the levers are off by default.
//
//   node scripts/_test_fewer_pauses.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { diagnosePause, smartMenu, fixMenu } from './pause-diagnosis.mjs';
import { codeDecision, pauseSignature, CODE_DECISIONS_MAX, codeDecisionText } from './process-pause.mjs';
import { requestedTestFiles, testHelperFiles, editableTests, editableTestsLine } from './test-scope.mjs';
import { timeoutVerdict, sweepPauseTimeouts, readLedger, returnPoint, FORBIDDEN_KEYS } from './pause-timeout.mjs';
import { runTuning, LEVER_IDS, VALUE_DEFAULTS, parseValueArgs } from './pipeline-tuning.mjs';
import { deriveState } from './fleet-status-core.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const decide = (limit, input, extra = {}) => {
  const d = diagnosePause({ limit, ...input });
  const menu = fixMenu(d, smartMenu(d, { step: input.step, delivered: 1, ...(extra.menuCtx || {}) }));
  const sig = pauseSignature({ limit, kind: d.kind, step: input.step?.id, item: input.item?.n });
  return { d, menu, sig, cd: codeDecision({ limit, d, menu, pipeline: extra.pipeline || 'dev', history: extra.history || [], sig, left: extra.left ?? null,
    deliverStep: !!extra.deliverStep, codeDelivery: !!input.codeDelivery, modelDelivered: !!extra.modelDelivered,
    deliverOption: extra.deliverStep && input.codeDelivery ? smartMenu({ ...d, kind: 'code_delivery' }, {}).options.find(o => o.key === 'confier au model') : null }) };
};
const left = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ n: from + i, text: `comportement ${from + i} (tests: 1)` }));

// ---------------------------------------------------------------------------
section('1. Décisions du programme : trois règles, rien d’autre');
{
  const small = decide('items', { itemsDone: 0, itemsMax: 3, itemsLeft: left(5) }, { menuCtx: { keep: 3 } });
  ok(small.d.kind === 'too_big' && small.cd?.key === 'prolonger', `liste qui dépasse de peu (5 pour 3) : « prolonger » (${small.cd?.key})`, small.cd || small.menu);
  const big = decide('items', { itemsDone: 0, itemsMax: 3, itemsLeft: left(9) }, { menuCtx: { keep: 3 } });
  ok(big.cd?.key === 'découper' && big.cd.option?.effect?.split, `liste trop grosse (9 pour 3) : « découper » (${big.cd?.key})`, big.cd || big.menu);
  const near = decide('duration', { why: 'durée maximale atteinte' }, { left: 2, menuCtx: { durationText: '90 min' } });
  if (near.menu.options.some(o => o.key === 'prolonger')) ok(near.cd?.key === 'prolonger' && /fin est proche/.test(near.cd.reason), 'durée atteinte, 2 points restants : « prolonger » (fin proche)', near.cd);
  const far = decide('duration', { why: 'durée maximale atteinte' }, { left: 8, menuCtx: { durationText: '90 min' } });
  ok(!far.cd || far.cd.key !== 'prolonger', 'durée atteinte, 8 points restants : pas de prolongation automatique', far.cd);
  const deliverInput = { step: { id: 'livrer', label: 'Livrer' }, why: 'la suite échoue après la livraison', codeDelivery: { from: '1.0.0', to: '1.0.1', red: true }, testOutput: 'npm ERR! code 1\n' };
  const del = decide('criteria', deliverInput, { deliverStep: true });
  ok(del.cd?.key === 'confier au model' && del.cd.option?.effect?.modelDeliver, `livraison du programme ratée sans test nommé : « confier au model » (cause ${del.d.kind})`, { kind: del.d.kind, cd: del.cd });
  const named = decide('criteria', { ...deliverInput, testOutput: 'not ok 1 - version affichée\n  expected: \'1.0.1\'\n  actual: \'1.0.0\'\n' }, { deliverStep: true });
  ok(!named.cd || named.d.failure == null, `un test en échec nommé : jamais confié d’office au model (cause ${named.d.kind}, failure ${named.d.failure ? 'nommé' : 'aucun'})`, named.cd);
  ok(!decide('criteria', deliverInput, { deliverStep: true, modelDelivered: true }).cd, 'livraison déjà confiée au model : pas une 2ᵉ fois par le programme');
  ok(!decide('items', { itemsDone: 0, itemsMax: 3, itemsLeft: left(9) }, { pipeline: 'routage', menuCtx: { keep: 3 } }).cd, 'Routage du chef : jamais');
  ok(!decide('autoriser', { why: 'push' }).cd && !decide('precondition', { why: 'la suite est rouge au départ' }).cd, 'pause de décision utilisateur (autorisation, base rouge) : jamais');
  ok(!decide('items', { itemsDone: 0, itemsMax: 3, itemsLeft: left(9) }, { history: [{ sig: big.sig, key: 'découper', by: 'code' }], menuCtx: { keep: 3 } }).cd, 'même pause déjà tranchée par le programme : la suivante suit son chemin habituel (anti-boucle)');
  const cap = Array.from({ length: CODE_DECISIONS_MAX }, (_, i) => ({ sig: `x${i}`, key: 'prolonger', by: 'code' }));
  ok(!decide('items', { itemsDone: 0, itemsMax: 3, itemsLeft: left(9) }, { history: cap, menuCtx: { keep: 3 } }).cd, `au plus ${CODE_DECISIONS_MAX} décisions du programme par exécution`);
  ok(codeDecisionText({ key: 'découper', reason: 'x' }) === '⚙ tranché par le programme : « découper » — x', 'texte de la trace');
}

// ---------------------------------------------------------------------------
section('2. Tests modifiables : celui que la demande nomme, les utilitaires sous tests/');
{
  const files = ['test/pipe.test.mjs', 'tests/unit/parse.test.js', 'tests/helpers/fixture.js', 'tests/a/same.test.mjs', 'tests/b/same.test.mjs', 'src/x.test.mjs'];
  const req = requestedTestFiles('Corrige le test tests/unit/parse.test.js qui attend une ancienne date, et regarde same.test.mjs', files);
  ok(req.map(e => e.file).join() === 'tests/unit/parse.test.js', `chemin cité : seul ce test (${req.map(e => e.file).join(', ')})`, req);
  ok(requestedTestFiles('le test pipe.test.mjs est faux', files).map(e => e.file).join() === 'test/pipe.test.mjs', 'nom de fichier seul, unique : reconnu');
  ok(requestedTestFiles('corrige le parsing des dates', files).length === 0, 'demande qui ne nomme aucun test : rien');
  const texts = { 'tests/helpers/fixture.js': 'export const make = () => ({ a: 1 });\n', 'tests/unit/parse.test.js': "test('parse', () => {});\n", 'test/pipe.test.mjs': "it('x', () => {});\n",
    'tests/a/same.test.mjs': "test('a', () => {});\n", 'tests/b/same.test.mjs': "test('b', () => {});\n", 'src/x.test.mjs': 'export const y = 1;\n' };
  const h = testHelperFiles(files, (f) => texts[f]);
  ok(h.map(e => e.file).join() === 'tests/helpers/fixture.js', `utilitaire sous tests/ sans test déclaré : modifiable ; hors dossier de tests : non (${h.map(e => e.file).join(', ')})`, h);
  const all = editableTests({ request: 'Répare tests/unit/parse.test.js', testFiles: files, readText: (f) => texts[f] });
  ok(all.length === 2 && /Tous les autres tests existants restent protégés/.test(editableTestsLine(all)), 'les deux cas réunis, dits à l’étape', all);
}

// ---------------------------------------------------------------------------
section('3. Délai sans réponse : choix recommandé, point de retour, une fois');
{
  const now = Date.parse('2026-11-24T12:00:00Z');
  const base = { status: 'paused', project: 'P', pipeline: 'dev', pausedLimit: 'items', endedAt: '2026-11-24T11:00:00Z', pauseCount: 1, tuning: { pauseTimeout: true }, tuningValues: { pauseTimeoutMin: 30 },
    diagnosis: { kind: 'too_big', options: [{ key: 'découper', effect: { split: { keep: 3 } } }, { key: 'abandonner' }], recommend: { key: 'découper', why: 'trop gros' } } };
  const v = timeoutVerdict(base, { now });
  ok(v.due && v.key === 'découper' && v.minutes === 30, 'pause de 60 min, délai 30 : choix recommandé appliqué', v);
  ok(!timeoutVerdict({ ...base, endedAt: '2026-11-24T11:45:00Z' }, { now }).due, 'avant le délai : rien');
  ok(!timeoutVerdict({ ...base, tuning: {} }, { now }).due, 'levier coupé pour cette exécution (figé au départ) : rien');
  ok(!timeoutVerdict({ ...base, pausedLimit: 'autoriser' }, { now }).due && !timeoutVerdict({ ...base, pausedLimit: 'doutes' }, { now }).due && !timeoutVerdict({ ...base, pausedLimit: 'operation' }, { now }).due,
    'autorisation, doutes avant suppression, opération irréversible : jamais');
  for (const k of ['abandonner', 'livrer sans eux', 'accepter', 'tout supprimer', 'changer le model', 'tester le model', 'réparer']) {
    ok(!timeoutVerdict({ ...base, diagnosis: { ...base.diagnosis, options: [{ key: k }], recommend: { key: k } } }, { now }).due, `choix recommandé « ${k} » : décision de l’utilisateur, jamais appliqué`);
  }
  ok(FORBIDDEN_KEYS.includes('réparer') && FORBIDDEN_KEYS.includes('décider à ma place'), 'réparation de l’environnement et points de validation exclus');
  ok(!timeoutVerdict({ ...base, pipeline: 'routage' }, { now }).due && !timeoutVerdict({ ...base, limitHold: { at: 'x' } }, { now }).due, 'Routage du chef, attente de relance (limite) : jamais');
  ok(!timeoutVerdict(base, { now, queued: true }).due, 'réponse déjà en file : rien');
  ok(!timeoutVerdict({ ...base, autoDecision: { status: 'pending', at: '2026-11-24T11:58:00Z' } }, { now }).due, 'décision du programme en cours d’application : rien');
  ok(timeoutVerdict({ ...base, autoDecision: { status: 'pending', at: '2026-11-24T11:00:00Z' } }, { now }).due, 'décision du programme jamais reprise (10 min) : le délai la rattrape');
  const chef = timeoutVerdict({ ...base, chefPause: { status: 'pending', recommend: { key: 'découper', why: 'c' } } }, { now });
  ok(chef.due && chef.key === 'découper', 'pause transmise au chef sans réponse : son choix recommandé est appliqué aussi');

  // Sweep on a real git repository: return point, trace, report, launch, once.
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-pause-timeout-'));
  const P = path.join(T, 'P'); fs.mkdirSync(P);
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  fs.writeFileSync(path.join(P, 'a.txt'), 'a\n'); g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(P, 'a.txt'), 'travail non commité\n');
  fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ projects: [{ name: 'P', path: P }] }));
  const run = 'p-20261124T110000-abc123';
  const launched = [], told = [];
  const deps = { root: T, now, notify: async (to, text) => { told.push({ to, text }); }, launch: (a) => { launched.push(a); return { ok: true, pid: 4242 }; } };
  const r1 = await sweepPauseTimeouts({ ...deps, entries: [{ run, state: { ...base, run } }] });
  ok(r1.applied.length === 1 && launched[0]?.key === 'découper' && launched[0].by === 'timeout' && launched[0].queue === true, 'reprise lancée avec le choix recommandé, « par le délai », en file si le musicien est occupé', launched);
  const tag = r1.applied[0]?.returnPoint;
  ok(tag === `pause-timeout/${run}-1` && g('tag', '-l', tag).stdout.trim() === tag, `point de retour : tag git ${tag}`, r1.applied);
  ok(g('show', `${tag}:a.txt`).stdout.includes('travail non commité'), 'le point de retour garde le travail non commité');
  const ev = fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find(e => e.subtype === 'pipeline_pause_timeout');
  ok(ev && ev.key === 'découper' && ev.returnPoint?.tag === tag, 'tracé dans le journal du musicien', ev);
  ok(told.length === 1 && told[0].to === 'chef' && /choix recommandé appliqué/.test(told[0].text) && /git reset --hard/.test(told[0].text), 'compte rendu au chef, avec le retour arrière', told);
  const r2 = await sweepPauseTimeouts({ ...deps, entries: [{ run, state: { ...base, run } }] });
  ok(r2.applied.length === 0 && readLedger(path.join(T, 'logs')).length === 1, 'une seule fois par pause');
  ok(returnPoint(path.join(T, 'absent'), 'x', 'm').ok === false, 'sans dépôt : aucun point de retour, on avance quand même');
  fs.rmSync(T, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('6a. Interrupteurs : coupés par défaut, figés par exécution ; délai réglable');
{
  for (const l of ['codePauses', 'testsAsked', 'pauseTimeout']) ok(LEVER_IDS.includes(l) && runTuning({}, path.join(os.tmpdir(), 'absent-routing'), 'P')[l] === false, `levier « ${l} » : coupé par défaut`);
  ok(VALUE_DEFAULTS.pauseTimeoutMin === 30 && parseValueArgs(['--pause-timeout-min', '45']).pauseTimeoutMin === 45, 'délai réglable (défaut 30 min) : tuning-values --pause-timeout-min');
  let threw = false; try { parseValueArgs(['--pause-timeout-min', '2']); } catch { threw = true; }
  ok(threw, 'délai hors bornes refusé (5 à 1440 min)');
  const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/sweepPauseTimeouts/.test(srvSrc) && /pausedRunEntries\(path\.join\(LOGS_DIR, 'runs'\)\)/.test(srvSrc), 'le serveur balaie les délais par l’index des exécutions');
}

// ---------------------------------------------------------------------------
section('4. Bout en bout : vrai dispatch.mjs, vrai moteur, faux claude');
const notices = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { try { notices.push({ path: req.url, ...JSON.parse(b) }); } catch {} res.end('{}'); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fewer-pauses-'));
const RECORD = path.join(T, 'resumes.ndjson');
const mkProject = (name) => {
  const P = path.join(T, name);
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d), { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: name.toLowerCase(), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('base', () => { assert.equal(1, 1); });\n");
  fs.writeFileSync(path.join(P, 'test', 'pipe.test.mjs'), "import { test } from 'node:test';\ntest('pipe', () => {});\n");
  fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return P;
};
fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
fs.mkdirSync(path.join(T, 'chef'), { recursive: true });
const NAMES = ['P', 'Q', 'R', 'S', 'U'];
const paths = Object.fromEntries(NAMES.map(n => [n, mkProject(n)]));
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, ...NAMES.map(n => ({ name: n, path: paths[n] }))],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
  history: [], enforcement: { projects: [], pipelines: ['discussion', 'dev'], tuning: { codePauses: ['P', 'Q'], testsAsked: ['S'], pauseTimeout: ['R'] } },
}));
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_PAUSE_MODEL_DIAG: '0', ORCH_PAUSE_ANSWER_RECORD: RECORD };
for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_|^ORCH_PIPE_(ITEMS|REVIEW_ROUNDS|GREEN_ATTEMPTS|CRITERIA_ATTEMPTS)$/.test(k)) delete baseEnv[k];
const runNode = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, args, { env: { ...baseEnv, ...env }, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 300_000);
  c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
});
const linesOf = (name) => { try { return fs.readFileSync(path.join(T, 'logs', `${name}.jsonl`), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const logOf = (name) => linesOf(name).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
const go = async (name, args, env) => {
  const n0 = logOf(name).length;
  const r = await runNode([path.join(ROOT, 'scripts', 'dispatch.mjs'), name, ...args], env);
  const evs = logOf(name).slice(n0);
  return { ...r, evs, run: evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run };
};
const lastText = (evs) => [...evs].reverse().find(e => e.type === 'result')?.result || '';
const recorded = () => { try { return fs.readFileSync(RECORD, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const replay = async (name, rec, env) => {   // the detached resume, run in the foreground here
  const n0 = logOf(name).length;
  const r = await runNode([path.join(ROOT, 'scripts', 'dispatch.mjs'), ...rec.argv], env);
  return { ...r, evs: logOf(name).slice(n0) };
};

// 4a. Slightly too big (5 tests for 3): extended by the code, nobody asked.
{
  const ITEMS = { FAKE_PIPE_ITEMS: '5', ORCH_PIPE_ITEMS: '3' };
  const r = await go('P', ['Ajoute cinq multiplications', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple'], ITEMS);
  let st = runState(r.run);
  const text = lastText(r.evs);
  ok(r.code === 2 && st.status === 'paused' && st.autoDecision?.status === 'pending' && st.autoDecision.key === 'prolonger', `4a : pause tranchée par le programme : « ${st.autoDecision?.key} »`, { code: r.code, ad: st.autoDecision, out: r.out.slice(-600) });
  ok(!/NEEDS_USER_INPUT\s*:|NEEDS_CHEF_INPUT\s*:/.test(text) && /tranchée par le programme/.test(text), '4a : aucune question, ni à l’utilisateur ni au chef', text.slice(-500));
  ok(deriveState(linesOf('P')).state !== 'input', '4a : le musicien n’attend personne');
  ok(r.evs.some(e => e.subtype === 'pipeline_code_decision' && e.key === 'prolonger' && /⚙ tranché par le programme/.test(e.text)), '4a : décision tracée (system/pipeline_code_decision)');
  ok(notices.some(n => n.source === 'pipeline-code-decision' && n.project === 'chef' && /Choix appliqué/.test(n.text)), '4a : compte rendu au chef', notices.map(n => n.source));
  const rec = recorded().find(x => x.argv.includes(r.run));
  ok(rec && rec.argv[1] === `prolonger ${r.run}` && rec.argv.includes('--decided-by') && rec.argv.includes('code'), '4a : reprise lancée avec ce choix, marquée « programme »', rec);
  const rr = await replay('P', rec, ITEMS);
  st = runState(r.run);
  ok(st.status === 'done' && st.autoDecision.status === 'applied', `4a : la reprise applique le choix et termine (${st.status}, code ${rr.code})`, rr.out.slice(-800));
  ok(st.pauseAnswers?.some(a => a.key === 'prolonger' && a.by === 'code'), '4a : réponse mémorisée « par le programme » (anti-boucle)', st.pauseAnswers);
  ok(rr.evs.some(e => e.subtype === 'pipeline_auto_decision_applied' && e.by === 'code'), '4a : application tracée à la reprise');
}

// 4b. Much too big (9 tests for 3): split by the code.
{
  const ITEMS = { FAKE_PIPE_ITEMS: '9', ORCH_PIPE_ITEMS: '3' };
  const r = await go('Q', ['Ajoute neuf multiplications', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple'], ITEMS);
  let st = runState(r.run);
  ok(st.autoDecision?.key === 'découper', `4b : trop gros : « ${st.autoDecision?.key} » par le programme`, st.autoDecision || r.out.slice(-600));
  const rec = recorded().find(x => x.argv.includes(r.run));
  const rr = await replay('Q', rec, ITEMS);
  st = runState(r.run);
  ok(st.splitOff?.length === 6 && st.status === 'done', `4b : découpé (6 tests en demandes séparées), exécution terminée (${st.status})`, { split: st.splitOff, out: rr.out.slice(-600) });
}

// 4c. Lever off (U): exactly the behaviour before.
{
  const r = await go('U', ['Ajoute cinq multiplications', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple'], { FAKE_PIPE_ITEMS: '5', ORCH_PIPE_ITEMS: '3' });
  const st = runState(r.run);
  ok(r.code === 2 && /NEEDS_USER_INPUT: U en pause/.test(lastText(r.evs)) && st.autoDecision === undefined && !recorded().some(x => x.argv.includes(r.run)), '4c : levier coupé : la pause est posée à l’utilisateur, comme avant', lastText(r.evs).slice(-300));
}

// 3b. Pause timeout on a real paused run (R, lever pauseTimeout).
{
  const r = await go('R', ['Ajoute neuf multiplications', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple'], { FAKE_PIPE_ITEMS: '9', ORCH_PIPE_ITEMS: '3' });
  const f = path.join(T, 'logs', 'runs', r.run, 'run.json');
  const st0 = runState(r.run);
  ok(st0.status === 'paused' && st0.tuning?.pauseTimeout === true && st0.tuningValues?.pauseTimeoutMin === 30, '3b : levier et délai figés dans run.json', { tuning: st0.tuning, v: st0.tuningValues });
  const later = Date.parse(st0.endedAt) + 31 * 60_000;
  const res = await sweepPauseTimeouts({ root: T, logsDir: path.join(T, 'logs'), entries: [{ run: r.run, state: JSON.parse(fs.readFileSync(f, 'utf8')) }], now: later, env: baseEnv, notify: async () => {} });
  ok(res.applied[0]?.key === st0.diagnosis.recommend.key && res.applied[0].returnPoint, `3b : 31 min sans réponse : « ${res.applied[0]?.key} » appliqué, point de retour ${res.applied[0]?.returnPoint}`, res);
  const rec = recorded().find(x => x.argv.includes(r.run));
  ok(rec?.argv.includes('timeout') && rec.argv.includes('--queue-if-busy'), '3b : reprise « par le délai »', rec);
  await replay('R', rec, { FAKE_PIPE_ITEMS: '9', ORCH_PIPE_ITEMS: '3' });
  const st = runState(r.run);
  ok(st.pauseAnswers?.some(a => a.by === 'timeout') && st.autoDecision === undefined, '3b : réponse mémorisée « par le délai »', st.pauseAnswers);
}

// ---------------------------------------------------------------------------
section('5. Test que la demande nomme : modifiable (levier allumé), protégé sinon');
{
  const env = { FAKE_PIPE_BAD: 'vert:1' };   // Vert edits test/pipe.test.mjs (once)
  const on = await go('S', ['Ajoute double() et corrige test/pipe.test.mjs en conséquence', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], env);
  const s1 = runState(on.run);
  const vertOn = s1.steps.filter(x => x.id === 'vert');
  ok(on.evs.some(e => e.subtype === 'pipeline_tests_editable' && e.files.some(x => x.file === 'test/pipe.test.mjs')), '5 : tests modifiables annoncés dans le journal', on.out.slice(-500));
  ok(vertOn[0]?.status === 'ok', `5 : levier allumé : la modification du test nommé est acceptée du premier coup (${vertOn.map(x => x.status).join(', ')})`, vertOn);
  const off = await go('U', ['Ajoute double() et corrige test/pipe.test.mjs en conséquence', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], env);
  const vertOff = runState(off.run).steps.filter(x => x.id === 'vert');
  ok(vertOff[0]?.status === 'refused' && /fichiers de test modifiés/.test(vertOff[0].why || ''), `5 : levier coupé : refusé comme avant (${vertOff.map(x => x.status).join(', ')})`, vertOff);
}

srv.close();
if (!process.env.KEEP_T) { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} } else console.log('T=' + T);
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
