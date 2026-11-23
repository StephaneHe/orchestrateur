#!/usr/bin/env node
// ============================================================================
// scripts/_test_interface.mjs — the « Interface » pipeline (0.180.0)
// ============================================================================
//
// User request (2026-11-14), agreement verbatim: « ok go ». A professional
// interface asked through the Development ran three times without delivering:
// cut into small tests reviewed one by one, each piece of a screen was refused
// for not standing without the others; no step designed the screen before the
// code, and the review never saw the rendering. Wanted:
//   - ONE pipeline « Interface », usable alone for a pure overhaul (/interface)
//     and called by the Development when a feature touches the interface
//     (« pour ne pas dupliquer ») — same steps, same cases, same prompts;
//   - captures before, a mockup of every screen and state (desktop and phone)
//     with its captures, a realisation per screen flow rather than per detail,
//     a visual review on captures before delivering; in a pure overhaul the
//     existing behaviour tests stay green;
//   - the mockup validated by the user, under the delay of the automatic
//     answer rule; at the deadline the model decides itself by a visual
//     review, traced and visible (« décidé à ta place après N min »).
//
// Protected, with the real dispatch.mjs and engine, a fake claude (never the
// network, never 7777) and a disposable git project.
//
//   node scripts/_test_interface.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as E from './pipeline-engine.mjs';
import * as I from './interface.mjs';
import * as D from './design.mjs';
import * as AA from './auto-answer.mjs';
import { PIPELINES, slotsOf, stepsOf, JUDGE_STEPS } from './model-pipelines.mjs';
import { catalogSteps } from './pipeline-catalog.mjs';
import { explicitChoice } from './pipeline-observe.mjs';
import { classifierChoices, parseClassification, classificationPrompt, INTERFACE_RULE } from './pipeline-classify.mjs';
import { LEVER_IDS } from './pipeline-tuning.mjs';
import { OPTION_KEYS, matchOptionKey } from './pause-diagnosis.mjs';
import { pauseView } from './pipeline-run-view.mjs';
import { launchTask } from './routage-pending.mjs';
import { writesCode } from './code-principles.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';
import { PROJECT_CAPTURE_SCRIPT, MAQUETTE_CAPTURE_SCRIPT } from '../tests/interface-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 1800)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-interface-'));
const mk = (rel, s) => { const f = path.join(T, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const PAGE = (t, extra = '') => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>${t}</title><style>body{font-family:sans-serif;margin:0}main{max-width:60rem;margin:0 auto;padding:1rem}.c{border:1px solid #ccc;padding:1rem}</style>${extra}</head><body><main><h1>${t}</h1><div class="c">Un contenu réaliste pour l’écran ${t}, assez long pour être une vraie page.</div></main></body></html>`;

// ---------------------------------------------------------------------------
section('1. Briques pures : maquette, point d’arrêt, décision à la place de l’utilisateur, plan');
for (const id of ['liste', 'liste-vide', 'detail']) mk(`m1/maquette/${id}.html`, PAGE(id));
const MQ = (o = {}) => ({
  ecrans: [{ id: 'liste', titre: 'Liste', etat: 'remplie', fichier: 'maquette/liste.html' }, { id: 'liste-vide', titre: 'Liste', etat: 'aucun élément', fichier: 'maquette/liste-vide.html' }, { id: 'detail', titre: 'Détail', etat: 'rempli', fichier: 'maquette/detail.html' }],
  parcours: [{ id: 'gerer', titre: 'Gérer', ecrans: ['liste', 'liste-vide'] }, { id: 'consulter', titre: 'Consulter', ecrans: ['detail'] }], ...o });
const dir = path.join(T, 'm1');
let m = I.checkMaquette(MQ(), { dir });
ok(m.ok && m.screens.length === 3 && m.flows.map(f => `${f.id}:${f.ecrans.length}`).join() === 'gerer:2,consulter:1', 'maquette valide : une page par écran et par état, regroupés en parcours', m);
ok(/2 parcours/.test(I.maquetteSummary(m)) && /3 écran/.test(I.maquetteSummary(m)), 'résumé lisible de la maquette');
ok(/dans aucun parcours : detail/.test(I.checkMaquette(MQ({ parcours: [{ id: 'gerer', titre: 'Gérer', ecrans: ['liste', 'liste-vide'] }] }), { dir }).why), 'un écran dans aucun parcours : refusé');
ok(/dans deux parcours/.test(I.checkMaquette(MQ({ parcours: [{ id: 'a', titre: 'Aaa', ecrans: ['liste', 'liste-vide', 'detail'] }, { id: 'b', titre: 'Bbb', ecrans: ['detail'] }] }), { dir }).why), 'un écran dans deux parcours : refusé (réalisé une seule fois)');
ok(/absente du dossier/.test(I.checkMaquette(MQ({ ecrans: [...MQ().ecrans, { id: 'aide', titre: 'Aide', etat: 'remplie', fichier: 'maquette/aide.html' }] }), { dir }).why), 'une page annoncée mais absente : refusée');
mk('m1/maquette/cdn.html', PAGE('cdn', '<link rel="stylesheet" href="https://cdn.example.com/kit.css">'));
ok(/sans ressource externe.*cdn\.example\.com/.test(I.checkMaquette(MQ({ ecrans: [{ id: 'cdn', titre: 'Cdn', etat: 'rempli', fichier: 'maquette/cdn.html' }], parcours: [{ id: 'a', titre: 'Aaa', ecrans: ['cdn'] }] }), { dir }).why), 'une maquette s’affiche seule : ressource externe refusée');
ok(/« fichier » doit être une page HTML/.test(I.checkMaquette(MQ({ ecrans: [{ id: 'x', titre: 'Xxx', etat: 'rempli', fichier: '../site/index.html' }] }), { dir }).why), 'une page hors du dossier de la maquette : refusée (rien n’est écrit dans le projet)');
ok(I.uncapturedScreens(m.screens, [{ id: 'mobile/liste' }, { id: 'bureau/liste' }, { id: 'mobile/liste-vide' }]).map(s => s.id).join() === 'detail', 'écrans de la maquette sans capture réelle : calculés par le code');
// The stopping point.
const G = (o) => I.gateDecision(o);
ok(G({}).action === 'ask' && G({ answer: { key: 'valider' } }).action === 'pass' && G({ answer: { key: 'valider' } }).by === 'utilisateur', 'première visite : question ; « valider la maquette » : validée par l’utilisateur');
ok(G({ answer: { key: 'corriger', text: '' } }).action === 'need-remarks' && G({ answer: { key: 'corriger', text: 'la liste à gauche' } }).action === 'redo', '« corriger la maquette » exige des remarques, puis renvoie à la maquette');
ok(G({ gate: { rounds: 3, max: 3 }, answer: { key: 'corriger', text: 'x' } }).action === 'limit' && G({ gate: { rounds: 3, max: 3 }, answer: { key: 'prolonger', text: 'encore' } }).max === 6, 'corrections comptées et bornées (3), puis « prolonger »');
ok(G({ answer: { key: 'decider', text: '' } }).action === 'decide' && G({ gate: { delegated: { by: 'délai' } } }).action === 'decide', '« décider à ma place » : le model décide, et continue de décider aux tours suivants');
const dec = (d) => I.checkDecision({ decision: d, raisons: 'vu sur les captures : les trois parcours sont couverts', remarques: d === 'corriger' ? ['plus d’air'] : [] });
ok(G({ gate: { pending: true, delegated: { by: 'délai' } }, decision: dec('valider') }).by === 'model' && G({ gate: { pending: true }, decision: dec('corriger') }).action === 'redo'
  && G({ gate: { pending: true, rounds: 3, max: 3 }, decision: dec('corriger') }).action === 'limit', 'décision du model : valide, ou fait corriger ; à la limite, la décision revient à l’utilisateur');
ok(!I.checkDecision({ decision: 'corriger', raisons: 'vu sur les captures, la liste est trop dense' }).ok && !I.checkDecision({ decision: 'peut-être', raisons: 'x'.repeat(30) }).ok, 'décision : « corriger » sans remarques, ou autre mot : refusée');
ok(/décidé à votre place après 6 min sans réponse/.test(I.delegatedText({ by: 'délai', afterMin: 6, model: 'gpt-6-astra' })) && /à votre demande/.test(I.delegatedText({ by: 'utilisateur' })), 'trace : « décidé à votre place après N min sans réponse » (ou « à votre demande »)');
ok(I.gateOptions({}).map(o => o.key).join() === 'valider la maquette,corriger la maquette,décider à ma place' && I.gateOptions({ atLimit: true }).map(o => o.key).join() === 'valider la maquette,prolonger', 'menu du point d’arrêt ; à la limite : valider ou prolonger');
ok(I.gateOptions({}).every(o => OPTION_KEYS[o.key] === 'resume') && matchOptionKey('décider à ma place p-20261114T101010-abcdef — 🤖 auto (…)') === 'décider à ma place' && matchOptionKey('corriger la maquette : la liste à gauche') === 'corriger la maquette', 'mots du menu reconnus par dispatch (registre unique des pauses)');
ok(I.isAutoAnswer(AA.delegatedAnswer({ kind: 'pause', context: { pausedLimit: 'interface_maquette', run: 'p-1' } }, { waitedMin: 6, idleMin: 21 })) && !I.isAutoAnswer('décider à ma place'), 'la réponse de la règle du délai porte sa marque ; une réponse tapée, non');
// The plan, alone and inside the Development.
ok(I.PLAN.join() === 'capturer,maquetter,capturer-maquette,valider-maquette,planifier,capturer,revue-visuelle,verifier-ecrans,livrer', 'plan seul : capturer → maquetter → capturer la maquette → valider → réaliser (par parcours) → capturer → revue visuelle → vérifier → livrer');
ok(I.wrapDevPlan(['rouge', 'vert', 'revue', 'livrer']).join() === 'capturer,maquetter,capturer-maquette,valider-maquette,rouge,vert,planifier,revue,capturer,revue-visuelle,verifier-ecrans,integrer-ecrans,livrer', 'dans le Développement léger : maquette d’abord, écrans après le code testé, revue visuelle avant Livrer');
ok(I.wrapDevPlan(['comprendre', 'concevoir', 'liste-tests', '@loop', 'livrer']).join() === 'capturer,maquetter,capturer-maquette,valider-maquette,comprendre,concevoir,liste-tests,@loop,planifier,capturer,revue-visuelle,verifier-ecrans,integrer-ecrans,livrer', 'dans le Développement complet : mêmes étapes, autour de la boucle de tests');

section('2. Une seule définition : page Models, catalogue, interrupteur, préfixe, classement');
const pdef = PIPELINES.find(p => p.id === 'interface');
const islots = slotsOf().filter(s => s.pipeline === 'interface');
ok(pdef && islots.map(s => s.id).join() === 'interface.maquetter,interface.decider,interface.realiser,interface.revue,interface.corriger,interface.livrer', 'page Models : onglet Interface et ses six cases', islots.map(s => s.id));
ok(['maquetter', 'decider', 'realiser', 'revue', 'corriger'].every(id => islots.find(s => s.id === `interface.${id}`).need.llm === 'vision') && ['interface.maquetter', 'interface.decider', 'interface.revue'].every(id => JUDGE_STEPS.has(id)), 'vision exigée ; maquette, décision et revue visuelle : jugement');
ok(stepsOf(pdef).find(s => s.id === 'valider-maquette').user === true && stepsOf(pdef).filter(s => s.code).map(s => s.id).join() === 'capturer,capturer-maquette,verifier', 'valider la maquette : point d’arrêt « vous » ; captures et vérification : par le programme');
const devDef = PIPELINES.find(p => p.id === 'dev');
ok(devDef.advice.some(v => /appelle les étapes du pipeline Interface/.test(v) && /une seule fois/.test(v)) && !slotsOf().some(s => s.pipeline === 'dev' && /maquett|realiser|revue-visuelle|decider/.test(s.step)),
  'le Développement APPELLE le pipeline Interface (dit sur sa page) : aucune case en double, models et prompts réglés une fois');
const cat = catalogSteps('interface');
ok(I.SHARED_STEPS.every(id => cat.some(s => s.id === id)) && cat.find(s => s.id === 'realiser').chain[0] === 'interface.realiser' && cat.find(s => s.id === 'decider-maquette').chain[0] === 'interface.decider'
  && cat.find(s => s.id === 'revue-visuelle').chain.join() === 'interface.revue,design.critiquer', 'catalogue : les étapes empruntées par le Développement sont celles du pipeline Interface (mêmes cases)');
ok(E.ENGINE_PIPELINES.includes('interface') && E.planSteps('interface').map(s => s.id).join() === I.PLAN.join() && E.pipelineServed({ pipelines: ['dev'] }, 'interface'), 'moteur : pipeline en service partout où son interrupteur le propose');
ok(LEVER_IDS.includes('interface') && explicitChoice({ text: '/interface refais les écrans' }).pipeline === null && explicitChoice({ text: '/interface refais les écrans', interface: true }).pipeline === 'interface', 'préfixe /interface : reconnu seulement avec l’interrupteur');
ok(writesCode('realiser') && writesCode('corriger'), 'réaliser et corriger écrivent du code : principes de code injectés');
ok(/OVERHAUL/.test(INTERFACE_RULE) && /"interface": true/.test(INTERFACE_RULE) && !/\b(mot|keyword)s?\b/i.test(INTERFACE_RULE), 'règle de SENS pour le classement : refonte → interface ; fonctionnalité qui touche les écrans → dev avec "interface": true');
{
  const on = classifierChoices(T, { interface: true }), off = classifierChoices(T, {});
  ok(on.some(p => p.id === 'interface') && !off.some(p => p.id === 'interface'), 'classifierChoices : Interface seulement avec l’interrupteur');
  const ans = JSON.stringify({ pipeline: 'dev', mode: 'complet', nature: 'comportement', interface: true, raison: 'nouvel écran' });
  ok(parseClassification(ans, {}, on).interface === true && parseClassification(ans, {}, off).interface === undefined, 'classement : « interface » pris en compte seulement quand le pipeline est proposé');
  ok(/"interface":true\|false/.test(classificationPrompt('x', {}, on)) && !/"interface"/.test(classificationPrompt('x', {}, off)), 'la consigne de classement ne parle d’interface qu’avec l’interrupteur');
}
{
  const rec = path.join(T, 'launch-rec.mjs');
  fs.writeFileSync(rec, "import fs from 'node:fs';\nfs.appendFileSync(process.env.REC_FILE, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.stdin.resume(); process.stdin.on('end', () => process.exit(0));\n");
  const RT = path.join(T, 'rt'); fs.mkdirSync(path.join(RT, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(RT, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'chef', path: RT }, { name: 'M', path: RT }] }));
  const recFile = path.join(T, 'launch.ndjson');
  process.env.REC_FILE = recFile;
  launchTask(RT, { projet: 'M', titre: 'écrans', pipeline: 'dev', mode: 'complet', kind: 'simple', interface: true, served: true, demande: 'Une liste d’intervenants' }, rec);
  launchTask(RT, { projet: 'M', titre: 'logique', pipeline: 'dev', mode: 'leger', kind: 'simple', served: true, demande: 'Un calcul' }, rec);
  const end = Date.now() + 8000;
  let lines = [];
  while (Date.now() < end) { try { lines = fs.readFileSync(recFile, 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { /* not yet */ } if (lines.length >= 2) break; await new Promise(r => setTimeout(r, 100)); }
  ok(lines.length === 2 && lines.some(a => a.includes('--interface')) && lines.some(a => !a.includes('--interface')), 'Routage : une tâche de Développement qui touche l’interface part avec --interface, les autres sans', lines);
  delete process.env.REC_FILE;
}

section('3. Capture réelle de la maquette : Edge headless, téléphone et ordinateur');
const real = await D.captureScreens({ cwd: dir, cfg: { design: { screens: m.screens.map(s => ({ id: s.id, file: s.file })) } }, outDir: path.join(T, 'm1-out') });
ok(real.ok && real.shots.length === 6 && real.shots.find(s => s.id === 'mobile/liste')?.width === 390 && real.shots.find(s => s.id === 'bureau/detail')?.width === 1280 && !I.uncapturedScreens(m.screens, real.shots).length,
  `chaque page de la maquette rendue en 390 px et en 1280 px (${(real.shots || []).map(s => s.id).join(', ') || real.why})`, real);

// ---------------------------------------------------------------------------
// Disposable root: a git project P with an interface, a test suite, a capture
// command of its own (no browser needed), a version.
// ---------------------------------------------------------------------------
fs.mkdirSync(path.join(T, 'logs'));
fs.mkdirSync(path.join(T, 'chef'));
const MAQ_CAPTURE = path.join(T, 'maquette-capture.mjs');
fs.writeFileSync(MAQ_CAPTURE, MAQUETTE_CAPTURE_SCRIPT);
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const P = path.join(T, 'P');
function repo(extra = {}) {
  fs.rmSync(P, { recursive: true, force: true });
  const w = (rel, s) => { fs.mkdirSync(path.dirname(path.join(P, rel)), { recursive: true }); fs.writeFileSync(path.join(P, rel), s); };
  w('package.json', JSON.stringify({ name: 'P', version: '1.18.0', type: 'module' }, null, 2) + '\n');
  w('CHANGELOG.md', '# Changelog\n\n## [1.18.0] - 2026-10-23\n\n### Added\n\n- questions\n');
  w('README.md', '# P\n');
  w('docs/USER_REQUIREMENTS.md', '| date | demande | test | version |\n|---|---|---|---|\n');
  w('site/index.html', '<!doctype html><link rel="stylesheet" href="style.css"><main><h1>Accueil</h1></main>\n');
  w('site/style.css', 'body { margin: 8px; }\n');
  w('src/pipe.mjs', 'export const id = (x) => x;\n');
  w('scripts/capture.mjs', PROJECT_CAPTURE_SCRIPT);
  w('test/base.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport fs from 'node:fs';\ntest('accueil', () => assert.match(fs.readFileSync('site/index.html', 'utf8'), /Accueil/));\n");
  w('.orchestrateur/pipeline.json', JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md',
    design: { capture: 'node scripts/capture.mjs {out}' }, ...extra }, null, 2) + '\n');
  g(P, 'init', '-q', '-b', 'main'); g(P, 'add', '-A'); g(P, 'commit', '-q', '-m', 'init');
}
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
const DEV_CASES = ['dev.comprendre', 'dev.concevoir', 'dev.liste-tests', 'dev.rouge', 'dev.vert', 'dev.refactor', 'dev.revue', 'dev.livrer'];
const routing = (tuning = { interface: true }) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, history: [], enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES.filter(p => p !== 'interface'), tuning },
  assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' },
    'interface.maquetter': { provider: 'anthropic', model: 'claude-opus-5-5' }, 'interface.decider': { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    'interface.realiser': { provider: 'anthropic', model: 'claude-opus-5-5' }, 'interface.revue': { provider: 'anthropic', model: 'claude-sonnet-5-5' }, 'interface.corriger': { provider: 'anthropic', model: 'claude-opus-5-5' },
    ...Object.fromEntries(DEV_CASES.map(s => [s, { provider: 'anthropic', model: 'claude-haiku-5-5' }])) },
  // A placement prompt of the Interface case: it must reach the step alone AND inside the Development.
  slotPrompts: { 'interface.realiser': { principal: { text: 'CONSIGNE-ECRANS-PRO : composants sobres, un bouton principal par écran.', at: '2026-11-14T00:00:00Z', by: 'test', model: 'claude-opus-5-5' } } },
}, null, 2));
routing();
const DLOG = path.join(T, 'design.ndjson');
const DSTATE = path.join(T, 'design-state.json');
const DUMP = path.join(T, 'dump.ndjson');
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_TOOL_USES: '0',
  FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_DESIGN_LOG: DLOG, FAKE_DESIGN_STATE: DSTATE, FAKE_CLAUDE_DUMP_PROMPT: DUMP,
  ORCH_INTERFACE_MAQUETTE_CAPTURE: `node "${MAQ_CAPTURE.replace(/\\/g, '/')}" {out}` };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME',
  'FAKE_PIPE_JSON', 'FAKE_PIPE_BAD', 'FAKE_PIPE_NOTHING', 'FAKE_PIPE_ITEMS', 'FAKE_PIPE_BIG', 'FAKE_PIPE_REVIEW', 'FAKE_CLAUDE_CLASSIFY', 'FAKE_CLAUDE_CHOICE', 'ORCH_REQUEST_ID', 'FAKE_DESIGN_IMPORTANT', 'FAKE_DESIGN_SECOND', 'FAKE_DESIGN_BAD',
  'FAKE_DESIGN_CDN', 'FAKE_DESIGN_FILE', 'FAKE_DESIGN_READ', 'FIXTURE_CAPTURE_FAIL', 'FIXTURE_MAQUETTE_FAIL', 'FAKE_INTERFACE_FLOWS', 'FAKE_INTERFACE_BAD', 'FAKE_INTERFACE_DECISION', 'FAKE_INTERFACE_SKIP_SCREEN', 'FAKE_INTERFACE_TOUCH_TEST']) delete baseEnv[k];
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
const dlog = () => (fs.existsSync(DLOG) ? fs.readFileSync(DLOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const dump = () => (fs.existsSync(DUMP) ? fs.readFileSync(DUMP, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l).prompt || ''; } catch { return ''; } }) : []);
let lastRun = null;
function play(args, env = {}, { keep = false } = {}) {
  if (!keep) for (const f of [DLOG, DSTATE, DUMP]) fs.rmSync(f, { force: true });
  const n0 = logOf().length;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 420_000, windowsHide: true });
  const evs = logOf().slice(n0);
  const run = evs.find(e => e.type === 'user_prompt' && e.pipeline?.run)?.pipeline.run || lastRun;
  lastRun = run;
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, evs, run, st: run ? runState(run) : null, result: evs.filter(e => e.type === 'result').pop()?.result || '' };
}
const head = () => g(P, 'rev-parse', 'HEAD').stdout.trim();
const clean = () => !g(P, 'status', '--porcelain').stdout.split('\n').filter(l => l && !l.slice(3).startsWith('.orchestrateur/runs')).length;
const steps = (x) => (x.st?.steps || []).filter(s => s.status === 'ok').map(s => s.id);
const REFONTE = 'Refonds l’interface : une liste professionnelle, son état vide et l’écran de détail, sans rien changer au comportement.';

// ---------------------------------------------------------------------------
section('4. Seul (/interface) : maquette montrée, validée par l’utilisateur, réalisation par parcours, revue visuelle, livraison');
repo();
let h0 = head();
let x = play([`/interface ${REFONTE}`, '--test', 'interface : refonte']);
ok(x.code === 2 && x.st?.pipeline === 'interface' && x.st.status === 'paused' && x.st.pausedLimit === 'interface_maquette', `la maquette attend la décision de l’utilisateur (code ${x.code}, ${x.st?.pausedLimit})`, x.out.slice(-2500));
ok(steps(x).join() === 'capturer,maquetter,capturer-maquette' && head() === h0 && clean(), 'avant la validation : captures « avant », maquette, captures de la maquette — rien n’est modifié dans le projet');
const mdir = path.join(P, '.orchestrateur', 'runs', x.run);
ok(fs.existsSync(path.join(mdir, 'maquette', 'liste-vide.html')) && fs.existsSync(path.join(mdir, 'captures', 'maquette', 'mobile', 'detail.png')) && fs.existsSync(path.join(mdir, 'captures', 'maquette', 'bureau', 'liste.png')),
  'la maquette : une page par écran et par état, capturée en téléphone et en ordinateur (hors dépôt)');
ok(dlog().some(d => d.step === 'maquetter' && d.images === 2), 'le model qui maquette VOIT les écrans actuels (captures « avant » jointes en images)', dlog());
const pv = pauseView(x.st);
ok(pv.options.map(o => o.key).join() === 'valider la maquette,corriger la maquette,décider à ma place,abandonner' && pv.recommend?.key === 'valider la maquette', 'menu de la pause (boutons de l’app) : valider, corriger, décider à ma place, abandonner', pv);
ok(/captures\/maquette\/mobile\/liste\.png/.test(x.result) && /rien n’a encore été modifié/.test(x.result) && /le model décide à votre place/.test(x.result) && /NEEDS_USER_INPUT/.test(x.result),
  'la question cite les captures à regarder et dit ce qui se passe sans réponse (le model décide, et le dit)', x.result.slice(0, 2500));
x = play(['valider la maquette', '--test', 'interface : validation']);
ok(x.code === 0 && x.st?.status === 'done', `« valider la maquette » : l’exécution va au bout (code ${x.code}, ${x.st?.status})`, x.out.slice(-2500));
ok(steps(x).join() === 'capturer,maquetter,capturer-maquette,valider-maquette,planifier,realiser,realiser,capturer,revue-visuelle,verifier-ecrans,livrer', `étapes : ${steps(x).join(' → ')}`);
const real4 = dlog().filter(d => d.kind === 'realisation');
ok(real4.map(d => d.flow).join() === 'gerer,consulter' && real4[0].images === 4 && real4[1].images === 2, `UN tour par parcours (2 parcours, pas 3 écrans ni un par détail), avec les captures de la maquette de CE parcours : ${real4.map(d => `${d.flow}=${d.images}`).join(', ')}`, real4);
const rv = dlog().filter(d => d.step === 'revue-visuelle');
ok(rv.length === 1 && rv[0].images === 8 && rv[0].ecrans.includes('mobile/detail') && rv[0].ecrans.includes('bureau/liste-vide'), 'la revue visuelle VOIT les écrans réalisés (captures réelles jointes), y compris les écrans nouveaux', rv);
ok(x.evs.some(e => e.subtype === 'pipeline_interface_gate' && /validée par vous/.test(e.text)) && /Validation de la maquette : par vous du premier coup/.test(x.result), 'trace : maquette validée par l’utilisateur');
ok(/Captures \(hors dépôt\)/.test(x.result) && ['avant', 'maquette', 'apres'].every(k => x.st.designKept?.[k] && fs.existsSync(path.join(T, x.st.designKept[k]))) && /un tour par parcours/.test(x.result) && /vert/.test(x.result),
  'compte rendu : captures avant, maquette et après gardées hors dépôt ; parcours ; tests verts', x.result.slice(0, 2500));
ok(JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8')).version !== '1.18.0' && g(P, 'rev-list', '--count', `${h0}..HEAD`).stdout.trim() === '1' && clean() && fs.existsSync(path.join(P, 'site', 'detail.html'))
  && !g(P, 'ls-files', '.orchestrateur/runs').stdout.trim(), 'livraison : version, CHANGELOG, un commit avec les écrans ; ni maquette ni captures commitées ; pas de push');
ok(g(P, 'diff', '--quiet', h0, 'HEAD', '--', 'test').status === 0, 'refonte pure : les tests de comportement existants sont inchangés (et la suite est verte)');
const pr4 = dump();
ok(pr4.some(p => /^PIPELINE_STEP=realiser/m.test(p) && /CONSIGNE-ECRANS-PRO/.test(p) && /REFONTE PURE/.test(p)) && pr4.filter(p => /CONSIGNE-ECRANS-PRO/.test(p)).every(p => /^PIPELINE_STEP=realiser/m.test(p)),
  'le prompt d’emplacement de la case interface.realiser arrive à l’étape Réaliser, et à elle seule');

section('5. Corrections de la maquette : remarques exigées, comptées, bornées');
repo({ interface: { maxMaquettes: 1 } });
x = play([`/interface ${REFONTE}`, '--test', 'interface : corrections']);
x = play(['corriger la maquette', '--test', 'sans remarques'], {}, { keep: true });
ok(x.code === 2 && x.st.pausedLimit === 'interface_maquette' && /sans dire quoi/.test(x.result) && steps(x).filter(s => s === 'maquetter').length === 1, '« corriger la maquette » sans remarques : la question est reposée, rien n’est refait', x.result.slice(0, 800));
x = play(['corriger la maquette : la liste à gauche sur ordinateur, plus d’air entre les cartes', '--test', 'avec remarques'], {}, { keep: true });
ok(x.code === 2 && steps(x).filter(s => s === 'maquetter').length === 2 && /plus d’air entre les cartes/.test(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', x.run, 'remarques-maquette.md'), 'utf8'))
  && dlog().filter(d => d.step === 'maquetter').at(-1).remarks === true, 'avec remarques : la maquette est refaite avec elles, puis soumise de nouveau', x.result.slice(0, 800));
ok(x.st.interfaceGate.rounds === 1 && /déjà été corrigée 1 fois/.test(x.result) && pauseView(x.st).options.map(o => o.key).join() === 'valider la maquette,prolonger,abandonner', 'limite de corrections atteinte : valider ou prolonger (plus de délégation au model)', pauseView(x.st));
x = play(['valider la maquette', '--test', 'validation après correction'], {}, { keep: true });
ok(x.st.status === 'done' && /par vous après 1 correction/.test(x.result), 'validée après correction : dit dans le compte rendu', x.result.slice(0, 600));

section('6. Sans réponse dans le délai : le model décide à la place de l’utilisateur, par revue visuelle — tracé et visible');
repo();
x = play([`/interface ${REFONTE}`, '--test', 'interface : délai']);
const waitLike = { key: 'log:P:0:x', kind: 'pause', project: 'P', lane: 0, since: Date.now() - 6 * 60_000, question: 'maquette',
  context: { run: x.run, pipeline: 'interface', pausedLimit: x.st.pausedLimit, diagnosis: { options: x.st.diagnosis.options.map(o => ({ key: o.key, does: o.does })) } } };
// The automatic answer rule (auto-answer.mjs), with its real engine and stubs around it.
fs.writeFileSync(path.join(T, 'auto-answer-settings.json'), JSON.stringify({ enabled: true, idleMin: 15, waitMin: 5, activatedAt: new Date(Date.now() - 3600_000).toISOString() }));
const applied = [];
let modelCalls = 0;
const aa = AA.createAutoAnswer({ root: T, logsDir: path.join(T, 'logs'), bootAt: Date.now() - 30 * 60_000, listWaits: () => [waitLike], stillOpen: () => true,
  apply: (w, final) => { applied.push(final.text); return { ok: true }; }, report: () => {}, runModel: async () => { modelCalls++; return { ok: false, why: 'ne doit pas être appelé' }; } });
ok(AA.delegatedPause(waitLike)?.slot === 'interface.decider' && !AA.USER_ONLY_PAUSES.includes('interface_maquette') && AA.classifyWaits({ waits: [waitLike], settings: AA.readSettings(T), idle: {} }).eligible.length === 1,
  'la pause de la maquette relève de la règle du délai (même délai que les autres questions)');
const s6 = aa.state();
ok(AA.dueWaits({ waits: [{ ...waitLike, since: Date.now() - 60_000 }], idle: s6.idle, settings: s6.settings }).length === 0 && AA.dueWaits({ waits: [waitLike], idle: s6.idle, settings: s6.settings }).length === 1,
  'inactif depuis plus de 15 min : pas avant 5 min sans réponse, due ensuite');
const rec6 = await aa.processWait(waitLike, s6.settings, s6.idle);
ok(rec6.status === 'applied' && modelCalls === 0 && applied.length === 1 && matchOptionKey(applied[0]) === 'décider à ma place' && I.isAutoAnswer(applied[0]) && applied[0].includes(x.run),
  'à l’échéance : la réponse est « décider à ma place », marquée, sans appel à Opus (c’est le model de la case interface.decider qui juge)', rec6);
ok(/décision confiée au model/.test(AA.decisionText(rec6)) && /interface\.decider/.test(AA.decisionText(rec6)) && !/Opus 5\.5/.test(AA.decisionText(rec6).split('\n')[0]), 'carte de la réponse automatique : décision confiée au model, pas « Opus a répondu »', AA.decisionText(rec6));
const atLimit = { ...waitLike, key: 'log:P:0:y', context: { ...waitLike.context, diagnosis: { options: [{ key: 'valider la maquette' }, { key: 'prolonger' }] } } };
ok(AA.classifyWaits({ waits: [atLimit], settings: AA.readSettings(T), idle: {} }).backlog[0]?.backlog === 'decision-utilisateur', 'maquette arrivée à sa limite de corrections : jamais de réponse automatique, elle attend l’utilisateur');
// The engine receives that answer exactly as the server sends it.
fs.writeFileSync(path.join(T, 'logs', 'runs', x.run, 'run.json'), JSON.stringify({ ...runState(x.run), interfaceGate: { ...runState(x.run).interfaceGate, askedAt: new Date(Date.now() - 6 * 60_000 - 5000).toISOString() } }, null, 2));
x = play([applied[0], '--test', 'réponse du délai'], { FAKE_INTERFACE_DECISION: 'corriger,valider' }, { keep: true });
ok(x.code === 0 && x.st.status === 'done', `le model décide, l’exécution va au bout sans l’utilisateur (code ${x.code}, ${x.st.status})`, x.out.slice(-2500));
ok(steps(x).join() === 'capturer,maquetter,capturer-maquette,valider-maquette,decider-maquette,valider-maquette,maquetter,capturer-maquette,valider-maquette,decider-maquette,valider-maquette,planifier,realiser,realiser,capturer,revue-visuelle,verifier-ecrans,livrer',
  `le model fait corriger la maquette une fois, puis la valide : ${steps(x).join(' → ')}`);
const decs = dlog().filter(d => d.kind === 'decision');
ok(decs.length === 2 && decs.every(d => d.images === 6) && x.st.steps.filter(s => s.id === 'decider-maquette').every(s => s.slot === 'interface.decider' && s.model === 'claude-sonnet-5-5'),
  'la décision est une REVUE VISUELLE (les 6 captures de la maquette jointes), sur le model de la case interface.decider', decs);
const gate6 = x.evs.filter(e => e.subtype === 'pipeline_interface_gate');
ok(gate6.some(e => /confiée au model.*aucune réponse après 6 min/.test(e.text)) && gate6.some(e => e.decision === 'validée' && e.by === 'model' && /décidé à votre place après 6 min sans réponse/.test(e.text)),
  'journal : « décidé à votre place après 6 min sans réponse », avec le model et ses raisons', gate6.map(e => e.text));
ok(/🤖 décidé à votre place après 6 min sans réponse, par le model claude-sonnet-5-5 \(revue visuelle des captures\) après 1 correction/.test(x.result) && /raisons : /.test(x.result),
  'compte rendu final : la décision prise à la place de l’utilisateur, le délai, le model, ses raisons', x.result.slice(0, 1500));
ok(x.st.interfaceGate.validated.by === 'model' && x.st.interfaceGate.validated.delegatedBy === 'délai' && JSON.parse(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', x.run, 'validation-maquette.json'), 'utf8')).by === 'model',
  'état de l’exécution : validée par le model, sur délai (validation-maquette.json)');
repo();
x = play([`/interface ${REFONTE}`, '--test', 'interface : délégation demandée']);
x = play(['décider à ma place', '--test', 'à la demande'], {}, { keep: true });
ok(x.st.status === 'done' && /décidé à votre place, à votre demande/.test(x.result) && !/sans réponse/.test(x.result.split('Validation de la maquette')[1].split('\n')[0]), '« décider à ma place » tapé par l’utilisateur : même revue visuelle, tracée « à votre demande »', x.result.slice(0, 900));

section('7. La revue visuelle voit tout : un écran de la maquette sans capture réelle est un P1 ajouté par le programme');
repo({ design: { capture: 'node scripts/capture.mjs {out}', maxRounds: 3 } });
x = play([`/interface ${REFONTE}`, '--test', 'interface : écran manquant']);
x = play(['valider la maquette', '--test', 'écran manquant'], { FAKE_INTERFACE_SKIP_SCREEN: 'liste-vide', FAKE_DESIGN_IMPORTANT: '0' }, { keep: true });
ok(x.code === 2 && x.st.status === 'paused' && x.st.pausedLimit === 'review', `l’écran « liste-vide » n’est jamais réalisé : la revue ne passe pas, pause à la limite (${x.st?.pausedLimit})`, x.out.slice(-2000));
const crit7 = x.st.designCritiques || [];
ok(crit7.length === 4 && crit7.every(c => c.counts.P1 === 1 && c.missing?.join() === 'liste-vide') && /liste-vide/.test(JSON.stringify(JSON.parse(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', x.run, 'a-corriger.json'), 'utf8')).problemes)),
  'le model n’a relevé aucun problème, mais le PROGRAMME ajoute le P1 « écran de la maquette sans capture réelle »', crit7.map(c => c.counts));
ok(steps(x).filter(s => s === 'corriger').length === 3 && head() !== '' && g(P, 'log', '-1', '--format=%s').stdout.trim() === 'init', 'trois tours de correction au plus, puis la pause ; rien n’est livré');

section('8. Garde-fous de la réalisation : tests existants intouchables, capture impossible dite');
repo();
x = play([`/interface ${REFONTE}`, '--test', 'interface : test touché']);
x = play(['valider la maquette', '--test', 'test touché'], { FAKE_INTERFACE_TOUCH_TEST: 'test/base.test.mjs' }, { keep: true });
const ref8 = (x.st?.steps || []).filter(s => s.id === 'realiser' && s.status === 'refused');
ok(ref8.length && /fichiers de test modifiés/.test(ref8[0].why) && !/retouché/.test(fs.readFileSync(path.join(P, 'test', 'base.test.mjs'), 'utf8')), 'un test existant modifié par la réalisation : refusé et annulé (refonte pure : comportement inchangé)', ref8[0]?.why);
repo();
x = play([`/interface ${REFONTE}`, '--test', 'interface : maquette non rendue'], { FIXTURE_MAQUETTE_FAIL: '1' });
ok(x.code === 2 && x.st.pausedLimit === 'operation' && /pages n’ont pas pu être rendues/.test(x.result) && /navigateur indisponible/.test(x.result), 'maquette impossible à rendre : pause qui nomme la cause (rien n’est montré à l’aveugle)', x.result.slice(0, 900));
repo();
x = play([`/interface ${REFONTE}`, '--test', 'interface : maquette refusée'], { FAKE_INTERFACE_BAD: 'external' });
const mq8 = (x.st?.steps || []).filter(s => s.id === 'maquetter');
ok(mq8.length === 2 && mq8[0].status === 'refused' && /sans ressource externe/.test(mq8[0].why) && mq8[1].status === 'ok', 'maquette avec une ressource externe : refusée par le code, puis refaite', mq8);
fs.rmSync(path.join(P, 'site'), { recursive: true, force: true }); g(P, 'add', '-A'); g(P, 'commit', '-q', '-m', 'sans écran');
x = play(['abandonner', '--test', 'abandon']);
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md' }, null, 2)); g(P, 'add', '-A'); g(P, 'commit', '-q', '-m', 'sans capture');
x = play([`/interface ${REFONTE}`, '--test', 'interface : rien à capturer avant']);
ok(x.st.pausedLimit === 'interface_maquette' && x.evs.some(e => e.subtype === 'pipeline_design_capture' && /aucun écran existant capturé/.test(e.text)) && dlog().some(d => d.step === 'maquetter' && d.images === 0),
  'interface nouvelle, aucun écran à capturer avant : dit, et la maquette est conçue quand même', x.out.slice(-1500));

section('9. Appelé par le Développement (léger) : mêmes étapes, mêmes cases, même prompt — sans doublon');
repo();
h0 = head();
const FEATURE = 'Ajoute la liste des intervenants avec son état vide et un écran de détail, interface professionnelle.';
x = play([FEATURE, '--test', 'dev + interface'], { FAKE_CLAUDE_CLASSIFY: JSON.stringify({ pipeline: 'dev', mode: 'leger', nature: 'comportement', interface: true, raison: 'fonctionnalité qui ajoute des écrans' }) });
ok(x.code === 2 && x.st?.pipeline === 'dev' && x.st.interface?.via === 'dev' && x.st.pausedLimit === 'interface_maquette' && steps(x).join() === 'capturer,maquetter,capturer-maquette',
  `classée « dev » avec "interface": true : le Développement commence par la maquette et attend sa validation (${x.st?.pipeline}, ${x.st?.pausedLimit})`, x.out.slice(-2500));
ok(x.st.plan.join() === 'capturer,maquetter,capturer-maquette,valider-maquette,rouge,vert,planifier,revue,capturer,revue-visuelle,verifier-ecrans,integrer-ecrans,livrer' && head() === h0, 'plan : les étapes du pipeline Interface autour de celles du Développement ; aucun code avant la validation', x.st.plan);
x = play(['valider la maquette', '--test', 'dev + interface : validation'], {}, { keep: true });
ok(x.code === 0 && x.st.status === 'done', `le Développement va au bout (code ${x.code}, ${x.st.status})`, x.out.slice(-3000));
ok(steps(x).join() === 'capturer,maquetter,capturer-maquette,valider-maquette,rouge,vert,planifier,realiser,realiser,revue,capturer,revue-visuelle,verifier-ecrans,integrer-ecrans,livrer', `étapes : ${steps(x).join(' → ')}`);
const by = (id) => x.st.steps.filter(s => s.id === id && s.status === 'ok');
ok(by('maquetter')[0].slot === 'interface.maquetter' && by('realiser').every(s => s.slot === 'interface.realiser' && s.model === 'claude-opus-5-5') && by('revue-visuelle')[0].slot === 'interface.revue' && by('rouge')[0].slot.startsWith('dev.rouge'),
  'les étapes d’interface tournent sur les cases du pipeline Interface (réglées une fois), celles de code sur les cases du Développement');
const pr9 = dump();
ok(pr9.some(p => /^PIPELINE_STEP=realiser/m.test(p) && /CONSIGNE-ECRANS-PRO/.test(p) && /FONCTIONNALITÉ : le comportement nouveau a été écrit et testé/.test(p)), 'même prompt d’emplacement dans le Développement ; la consigne dit de brancher les écrans sur le comportement testé');
ok(pr9.some(p => /^PIPELINE_STEP=rouge/m.test(p) && /INTERFACE \(écrans à venir\)/.test(p) && /aucun test, aucun constat de relecture ne porte sur l’apparence/.test(p))
  && pr9.some(p => /^PIPELINE_STEP=revue/m.test(p) && /INTERFACE \(écrans réalisés\)/.test(p)), 'les étapes de tests ne traitent que le comportement ; la relecture de code ne juge pas l’apparence (c’est la revue visuelle)');
ok(dlog().filter(d => d.kind === 'realisation').map(d => d.flow).join() === 'gerer,consulter' && dlog().some(d => d.step === 'revue-visuelle' && d.images === 8), 'réalisation par parcours et revue visuelle sur captures, comme en refonte');
ok(/\*\*Interface\*\*/.test(x.result) && /Validation de la maquette : par vous/.test(x.result) && g(P, 'rev-list', '--count', `${h0}..HEAD`).stdout.trim() === '1' && clean() && fs.existsSync(path.join(P, 'site', 'liste.html')),
  'résultat du Développement : le bloc Interface (maquette, parcours, revue visuelle) ; un commit ; pas de push', x.result.slice(0, 2500));
repo();
x = play([FEATURE, '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--interface', '--test', 'dev --interface']);
ok(x.st?.interface?.via === 'dev' && x.st.pausedLimit === 'interface_maquette', 'drapeau --interface (Routage, chef) : même effet que le classement');
x = play(['abandonner', '--test', 'abandon']);

section('10. Appelé par le Développement complet : items livrés un à un, puis les écrans dans leur propre commit, puis la version');
repo();
h0 = head();
x = play([FEATURE, '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple', '--interface', '--test', 'dev complet + interface'], { FAKE_PIPE_ITEMS: '2' });
ok(x.code === 2 && x.st.pausedLimit === 'interface_maquette' && x.st.plan.slice(0, 4).join() === 'capturer,maquetter,capturer-maquette,valider-maquette' && x.st.plan.slice(-8).join() === '@loop,planifier,capturer,revue-visuelle,verifier-ecrans,integrer-ecrans,@aside,livrer',
  'plan complet : maquette validée avant Comprendre ; écrans, revue visuelle et commit des écrans après la boucle de tests', x.st?.plan);
x = play(['valider la maquette', '--test', 'dev complet : validation'], { FAKE_PIPE_ITEMS: '2' }, { keep: true });
ok(x.code === 0 && x.st.status === 'done', `le Développement complet va au bout (code ${x.code}, ${x.st.status})`, x.out.slice(-3000));
const seq = steps(x);
ok(seq.indexOf('liste-tests') > seq.indexOf('valider-maquette') && seq.lastIndexOf('revue') < seq.indexOf('realiser') && seq.filter(s => s === 'realiser').length === 2 && seq.indexOf('revue-visuelle') > seq.lastIndexOf('realiser') && seq.at(-1) === 'livrer',
  `ordre : maquette → tests (un item à la fois, relus) → écrans par parcours → revue visuelle → livraison (${seq.join(',')})`);
const del = x.st.delivered || [];
ok(del.length === 3 && del.at(-1).group === 'interface' && /maquette validée/.test(del.at(-1).text) && g(P, 'log', '--format=%s', `${h0}..HEAD`).stdout.split('\n').some(l => /^feat\(interface\): screens built from the validated mockup/.test(l)),
  'les deux items sont livrés chacun dans son commit, puis les écrans dans le leur (fait par le programme)', del);
ok(g(P, 'rev-list', '--count', `${h0}..HEAD`).stdout.trim() === '4' && clean() && JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8')).version !== '1.18.0', 'puis la version (Livrer) : 2 items + écrans + version = 4 commits, arbre propre');

section('11. Interrupteur coupé = comportement d’avant');
routing({});
repo();
x = play([REFONTE, '--pipeline', 'interface', '--test', 'interrupteur coupé']);
ok(x.code === 64 && x.evs.some(e => e.type === 'result' && /pipeline « Interface » est coupé/.test(e.result || '')), `--pipeline interface refusé quand l’interrupteur est coupé (code ${x.code})`, x.out.slice(-800));
x = play([`/interface ${REFONTE}`, '--test', 'préfixe coupé'], { FAKE_CLAUDE_CLASSIFY: JSON.stringify({ pipeline: 'discussion', mode: 'leger', raison: 'question' }) });
const cls = dump().filter(p => /^\[CLASSIFY\]/.test(p));
ok(cls.length && !/- interface:/.test(cls.at(-1)) && !/"interface"/.test(cls.at(-1)) && x.st?.pipeline === 'discussion', 'coupé : préfixe non reconnu, Interface non proposée au classement, aucun champ « interface »');
repo();
x = play([FEATURE, '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--interface', '--test', 'dev --interface coupé']);
ok(x.st?.status === 'done' && !x.st.interface && steps(x).join() === 'rouge,vert,revue,livrer' && x.evs.some(e => e.subtype === 'pipeline_warning' && /interrupteur « interface » est coupé/.test(e.text)),
  'coupé : --interface ignoré, en le disant — Développement ordinaire, exactement comme avant', steps(x));

try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
