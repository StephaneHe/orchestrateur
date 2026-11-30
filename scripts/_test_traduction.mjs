#!/usr/bin/env node
// ============================================================================
// scripts/_test_traduction.mjs — the « Traduction » pipeline (0.193.0)
// ============================================================================
//
// User request (2026-11-22): « Il faut absoluement et urgement faire un
// pipeline adapté à une traduction de texte. Ce n'est pas possible de perdre
// autant de temps. Fais le au plus vite ». A 2 500-word tale (source in
// modernised spelling, aligned translation, lexicon, review, EPUB/PDF rebuilt)
// had gone through the complete Development in TDD: 9 items, 2 h+.
//
// Protected, with the real dispatch.mjs and engine and a fake claude (never the
// network, never 7777):
//   - pure checks: target, text integrity (UTF-8, U+FFFD, mojibake, JSON),
//     aligned pairs complete, declared glossary applied, problems already there
//     before the turn never blamed on it, code/test files refused, a project
//     check's JSON failures read;
//   - Models page, plan, switch, prefix, classification rule;
//   - a tale-like run: ONE work turn (a refused attempt annulled then redone),
//     an independent review whose list is ONE correction round, then the
//     program rebuilds, checks, runs the delivery tests once and commits (patch
//     + CHANGELOG) — no TDD step, no defect report;
//   - a failed delivery check → one correction round, then delivered;
//   - a code file touched → refused; HORS_TRADUCTION → nothing kept, run ends;
//   - the correction budget exhausted → a pause (process pause), nothing committed;
//   - switch off = refused (64), prefix ignored, not offered.
//
//   node scripts/_test_traduction.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as E from './pipeline-engine.mjs';
import * as Tr from './translation.mjs';
import { PIPELINES, slotsOf } from './model-pipelines.mjs';
import { explicitChoice } from './pipeline-observe.mjs';
import { classifierChoices, classificationPrompt, TRADUCTION_RULE } from './pipeline-classify.mjs';
import { LEVER_IDS } from './pipeline-tuning.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 1800)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const B = (s) => Buffer.from(s, 'utf8');

// ---------------------------------------------------------------------------
section('1. Contrôles purs du texte');
const tcfg = Tr.translationConfig({ traduction: { target: { pattern: '^[a-z0-9_]+$', exists: 'books/{cible}' }, checks: ['node c.mjs {cible}', { command: 'node v.mjs', failures: 'failures' }], build: 'node b.mjs {cible}', env: { PYTHONPATH: 'src', 'bad name': 'x' } } });
ok(tcfg.checks.length === 2 && tcfg.checks[1].failures === 'failures' && tcfg.build.length === 1 && tcfg.env.PYTHONPATH === 'src' && !('bad name' in tcfg.env), 'déclaration du projet lue (contrôles, régénération, environnement filtré)');
ok(Tr.parseTarget('## Cible\n`cendrillon_fr_en_001`\n', tcfg).value === 'cendrillon_fr_en_001' && !Tr.parseTarget('## Cible\n../etc\n', tcfg).ok && !Tr.parseTarget('rien', tcfg).ok, 'cible : lue dans « ## Cible », jamais « .. » ni hors motif');
ok(Tr.fillCommand('node c.mjs {cible} --x', 'abc') === 'node c.mjs abc --x', '{cible} remplacé dans une commande déclarée');
ok(Tr.textProblems('a.md', B('Il était une fois')).length === 0, 'texte sain : aucun problème');
ok(/remplacement/.test(Tr.textProblems('a.md', B('Il \uFFFDtait')).join()), 'caractère de remplacement U+FFFD détecté');
ok(/abîmés/.test(Tr.textProblems('a.md', B('Il Ã©tait une fois')).join()) && /abîmés/.test(Tr.textProblems('a.md', B('l\u00e2\u20ac\u2122enfant')).join()), 'accents abîmés (« Ã© », « â€™ ») détectés');
ok(/UTF-8/.test(Tr.textProblems('a.md', Buffer.from([0x49, 0x6c, 0xe9, 0x74])).join()), 'encodage non UTF-8 détecté');
ok(/JSON invalide/.test(Tr.textProblems('a.json', B('{"a": [1,}')).join()) && /JSONL invalide/.test(Tr.textProblems('a.jsonl', B('{"a":1}\n{oups\n')).join()), 'JSON et JSONL invalides détectés');
const doc = { segments: { s1: [['Il était une fois.', 'Once upon a time.'], ['La pantoufle de verre.', '']] }, items: [{ source: 'Cendrillon', target: 'Cinderella' }] };
ok(Tr.pairsOf(doc).length === 3 && Tr.incompletePairs(Tr.pairsOf(doc)).length === 1, 'paires alignées trouvées ([src, cible] et {source, target}) ; un côté vide = incomplète');
const gl = Tr.parseGlossary('## Glossaire\n- pantoufle de verre → glass slipper|glass slippers\n- Cendrillon -> Cinderella\n');
ok(gl.length === 2 && gl[0].targets.length === 2, 'glossaire déclaré lu (alternatives « | »)');
const gv = Tr.glossaryViolations([{ path: '$', source: 'Sa pantoufle de verre tomba.', target: 'Her shoe fell.' }, { path: '$2', source: 'la pantoufle de verre', target: 'the glass slippers' }], gl);
ok(gv.length === 1 && gv[0].path === '$', 'glossaire non appliqué détecté, alternative acceptée', gv);
ok(Tr.newFileProblems('a.md', B('Ã© déjà là'), B('Ã© déjà là, plus du texte')).length === 0, 'un problème déjà présent avant le tour ne lui est jamais reproché');
ok(Tr.newFileProblems('a.json', B('{"p":[["a","b"]]}'), B('{"p":[["a","b"],["c",""]]}')).some(p => /incomplète/.test(p)), 'paire incomplète AJOUTÉE par le tour : refusée');
ok(Tr.forbiddenFiles(['books/x/a.json', 'src/gen.py', 'tests/test_a.py', 'CHANGELOG.md'], { testGlobs: ['tests/**/*.py'] }).join() === 'src/gen.py,tests/test_a.py', 'sans déclaration : code et tests interdits, contenu et CHANGELOG permis');
ok(Tr.forbiddenFiles(['books/x/ch1.xhtml', 'src/generator.py', 'tests/test_a.py', 'pyproject.toml'], { testGlobs: ['tests/**/*.py'], versionFiles: ['pyproject.toml'], traduction: { contentGlobs: ['books/**'] } }).join() === 'src/generator.py,tests/test_a.py', 'avec contentGlobs : seul le contenu déclaré (et la version) est permis');
ok(Tr.outputFailures('{"failures": ["source manquante"]}', 'failures').length === 1 && Tr.outputFailures('{"failures": []}', 'failures').length === 0 && Tr.outputFailures('pas de json', 'failures').length === 1, 'échecs lus dans la sortie JSON d’un contrôle du projet');
ok(Tr.outOfScope('HORS_TRADUCTION: il faut changer le générateur') === 'il faut changer le générateur' && Tr.outOfScope('## Travail\nrien') === null, 'marqueur HORS_TRADUCTION lu en début de ligne');

section('2. Page Models, plan, interrupteur, préfixe, classement');
const pdef = PIPELINES.find(p => p.id === 'traduction');
// The Atelier vocal tab (2026-11-29) comes after Mémoire: the three are still consecutive.
ok(pdef && PIPELINES.map(p => p.id).join().includes('design,traduction,kg'),'page Models : onglet Traduction, après Design, avant Mémoire');
const slots = slotsOf().filter(s => s.id.startsWith('traduction.')).map(s => s.id).sort().join();
ok(slots === 'traduction.corriger,traduction.relire,traduction.traduire', `trois cases de model (traduire, relire, corriger) ; Livrer par le programme (${slots})`);
ok(E.ENGINE_PIPELINES.includes('traduction') && E.planSteps('traduction', { mode: 'complet' }).map(s => s.id).join() === 'traduire,relire,livrer', 'plan : Traduire → Relire → Livrer, « Corriger » seulement par la boucle');
ok(!E.planSteps('traduction', { mode: 'complet' }).some(s => ['rouge', 'vert', 'refactor', 'liste-tests'].includes(s.id)), 'aucune étape TDD');
ok(LEVER_IDS.includes('traduction'), 'levier « traduction » (coupé par défaut)');
ok(explicitChoice({ text: '/traduction Cendrillon' }).pipeline === 'redaction' && explicitChoice({ text: '/traduire Cendrillon' }).pipeline === null && explicitChoice({ text: '/traduction Cendrillon', traduction: true }).pipeline === 'traduction' && explicitChoice({ text: '/traduire Cendrillon', traduction: true }).pipeline === 'traduction', 'préfixe /traduction : pipeline Traduction avec l’interrupteur ; coupé, comme avant (Rédaction)');
ok(E.pipelineServed({ pipelines: ['dev'] }, 'traduction'), 'classé en Traduction = en service (proposé seulement avec l’interrupteur)');
const tmpR = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trad-cls-'));
ok(!classifierChoices(tmpR, {}).some(p => p.id === 'traduction') && classifierChoices(tmpR, { traduction: true }).some(p => p.id === 'traduction'), 'proposé au classement seulement avec l’interrupteur');
const cp = classificationPrompt('Cendrillon : refaire la source et la traduction', {}, classifierChoices(tmpR, { traduction: true }));
ok(cp.includes(TRADUCTION_RULE) && !classificationPrompt('x', {}, classifierChoices(tmpR, {})).includes(TRADUCTION_RULE), 'règle de SENS donnée au model de classement (jamais de mots-clés), seulement avec l’interrupteur');
fs.rmSync(tmpR, { recursive: true, force: true });

// ---------------------------------------------------------------------------
// Disposable root: a git project P shaped like a bilingual book collection.
// ---------------------------------------------------------------------------
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-trad-'));
fs.mkdirSync(path.join(T, 'logs'));
fs.mkdirSync(path.join(T, 'chef'));
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const P = path.join(T, 'P');
const SEG = 'books/cendrillon/translation/segments.json';
// A project check (fast): every target filled, printed as JSON like the real CLI (exit 0 even on failures).
const CHECK = "import fs from 'node:fs';\nconst b = process.argv[2];\nconst s = JSON.parse(fs.readFileSync(`books/${b}/translation/segments.json`, 'utf8'));\nconst failures = s.pairs.filter(p => !p[1].trim()).map(p => `cible vide : ${p[0]}`);\nconsole.log(JSON.stringify({ book: b, failures }));\n";
// The build: refuses a target still marked « XXX » (only the delivery runs it), writes the deliverable.
const BUILD = "import fs from 'node:fs';\nconst b = process.argv[2];\nconst s = JSON.parse(fs.readFileSync(`books/${b}/translation/segments.json`, 'utf8'));\nconst bad = s.pairs.filter(p => p[1].includes('XXX'));\nif (bad.length) { console.error(`construction impossible : ${bad.length} segment(s) marqué(s) XXX`); process.exit(3); }\nfs.mkdirSync(`output/${b}`, { recursive: true });\nfs.writeFileSync(`output/${b}/build_report.json`, JSON.stringify({ book: b, segments: s.pairs.length }) + '\\n');\nconsole.log('ok');\n";
const PIPE_CFG = { testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md',
  traduction: { target: { pattern: '^[a-z0-9_]+$', exists: 'books/{cible}' }, checks: [{ command: 'node tools/check.mjs {cible}', failures: 'failures' }], build: ['node tools/build.mjs {cible}'], deliveryTests: FAST_TEST_COMMAND, contentGlobs: ['books/**', 'output/**'] } };
function repo() {
  fs.rmSync(P, { recursive: true, force: true });
  const w = (rel, s) => { fs.mkdirSync(path.dirname(path.join(P, rel)), { recursive: true }); fs.writeFileSync(path.join(P, rel), s); };
  w('package.json', JSON.stringify({ name: 'P', version: '2.13.0', type: 'module' }, null, 2) + '\n');
  w('CHANGELOG.md', '# Changelog\n\n## [2.13.0] - 2026-11-20\n\n### Added\n\n- Cendrillon\n');
  w(SEG, JSON.stringify({ pairs: [['Il estoit une fois un Gentil-homme.', 'Once upon a time there was a gentleman.'], ['Elle avoit deux filles.', 'She had two daughters.']] }, null, 2) + '\n');
  w('tools/check.mjs', CHECK);
  w('tools/build.mjs', BUILD);
  w('src/gen.mjs', "export const VERSION = 'gen';\n");
  w('test/book.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport fs from 'node:fs';\ntest('segments', () => assert.ok(JSON.parse(fs.readFileSync('books/cendrillon/translation/segments.json', 'utf8')).pairs.length >= 2));\n");
  w('.orchestrateur/pipeline.json', JSON.stringify(PIPE_CFG, null, 2) + '\n');
  g(P, 'init', '-q', '-b', 'main'); g(P, 'add', '-A'); g(P, 'commit', '-q', '-m', 'init');
}
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
// enforcement.pipelines WITHOUT traduction: classified there, it is in service all the same (its switch).
const LISTED = E.ENGINE_PIPELINES.filter(p => p !== 'traduction');
const routing = (tuning = { traduction: true }) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, history: [], enforcement: { projects: ['P'], pipelines: LISTED, tuning },
  assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, 'traduction.traduire': { provider: 'anthropic', model: 'claude-opus-5-5' }, 'traduction.relire': { provider: 'anthropic', model: 'claude-sonnet-5-5' } },
}, null, 2));
routing();
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1',
  FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', ORCH_TEST_LIST: '0',
  // Private suite locks: run on its own, the engine would wait for the machine-wide
  // « complete suite » slot held by a real pipeline run of another project.
  ORCH_SUITE_LOCK_DIR: path.join(T, 'suite-locks') };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME',
  'FAKE_PIPE_JSON', 'FAKE_PIPE_BAD', 'FAKE_PIPE_NOTHING', 'FAKE_CLAUDE_CLASSIFY', 'FAKE_CLAUDE_CHOICE', 'FAKE_CLAUDE_DUMP_PROMPT', 'ORCH_REQUEST_ID', 'ORCH_PIPE_REVIEW_ROUNDS']) delete baseEnv[k];
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
function play(args, env = {}) {
  const n0 = logOf().length;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 240_000, windowsHide: true });
  const evs = logOf().slice(n0);
  const run = evs.find(e => e.type === 'user_prompt' && e.pipeline?.run)?.pipeline.run;
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, evs, run, st: run ? runState(run) : null, result: evs.filter(e => e.type === 'result').pop()?.result || '' };
}
const runArt = (st, f) => { try { return fs.readFileSync(path.join(P, '.orchestrateur', 'runs', st.run, f), 'utf8'); } catch { return ''; } };
const head = () => g(P, 'rev-parse', 'HEAD').stdout.trim();
const clean = () => !g(P, 'status', '--porcelain').stdout.split('\n').filter(l => l && !l.slice(3).startsWith('.orchestrateur/runs')).length;
const version = () => JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8')).version;
const segs = (pairs) => JSON.stringify({ pairs }, null, 2) + '\n';
const GOOD = [['Il était une fois un gentilhomme.', 'Once upon a time there was a gentleman.'], ['Elle avait deux filles.', 'She had two daughters.']];
const workArt = (extra = '') => ['## Cible', 'cendrillon', '', '## Travail', `- ${SEG} : source en orthographe modernisée, traduction alignée.`, '',
  '## Glossaire', '- gentilhomme → gentleman', '', '## CHANGELOG', '### Changed', '', '- Cendrillon : source modernisée, traduction alignée', '', '## Compte rendu', 'Source modernisée et traduction alignée.', extra].join('\n');
const steps = (x) => (x.st?.steps || []).map(s => `${s.id}:${s.status}${s.attempt > 1 ? `#${s.attempt}` : ''}`).join(' ');
const REQ = 'Cendrillon : refaire la source en orthographe modernisée, traduction alignée, lexique, relecture, régénérer le livre.';

// ---------------------------------------------------------------------------
section('3. Conte (cas réel, réduit) : un tour de travail, une relecture, une correction, livraison par le programme');
repo();
let h0 = head();
let x = play(['--pipeline', 'traduction', '--test', 'traduction : conte', REQ], { FAKE_PIPE_JSON: JSON.stringify({
  traduire: { rounds: [
    { writes: { [SEG]: segs([['Il Ã©tait une fois un gentilhomme.', 'Once upon a time there was a gentleman.'], GOOD[1]]) }, artefact: workArt() },
    { writes: { [SEG]: segs([GOOD[0], ['Elle avait deux filles.', 'She had two girls.']]) }, artefact: workArt() },
  ] },
  relire: { rounds: [{ verdict: 'corrections', corrections: [`${SEG}, segment 2 : « two girls » → « two daughters »`] }, { verdict: 'ok', corrections: [] }] },
  corriger: { writes: { [SEG]: segs(GOOD) }, artefact: `## Corrections\n- segment 2 : « two girls » → « two daughters » (fait)\n` },
}) });
ok(x.code === 0 && x.st?.status === 'done' && x.st.pipeline === 'traduction', `exécution « traduction » terminée (code ${x.code}) : ${steps(x)}`, x.out.slice(-2500));
ok(steps(x) === 'traduire:refused traduire:ok#2 relire:ok corriger:ok relire:ok livrer:ok', `étapes : travail (1er essai refusé puis refait), relecture, UNE correction, relecture, livraison (${steps(x)})`);
ok(x.evs.some(e => e.subtype === 'pipeline_step_done' && e.pipeline?.step === 'traduire' && e.status === 'refused' && /abîmés/.test(e.why || '')), 'essai refusé par le code : accents abîmés (double encodage)', x.evs.filter(e => e.subtype === 'pipeline_step_done').map(e => e.why).join(' | '));
ok(!x.st.steps.some(s => ['rouge', 'vert', 'refactor', 'revue', 'liste-tests'].includes(s.id)) && !runArt(x.st, 'tests.md'), 'aucun cycle TDD : ni liste de tests, ni Rouge/Vert/Refactor/Revue');
ok(x.st.steps.find(s => s.id === 'traduire')?.model === 'claude-opus-5-5' && x.st.steps.find(s => s.id === 'relire')?.model === 'claude-sonnet-5-5', 'chaque étape sur le model de SA case (traduire : opus, relire : sonnet)');
ok(/two girls/.test(runArt(x.st, Tr.TODO_FILE)) && /relecture/.test(runArt(x.st, Tr.TODO_FILE)), 'la liste de la relecture est le travail de la correction (a-corriger.json)');
ok(!x.evs.some(e => e.subtype === 'pipeline_defect' && /two girls/.test(JSON.stringify(e))), 'les points de relecture sont du travail, pas des défauts signalés au chef à chaque tour');
ok(JSON.parse(fs.readFileSync(path.join(P, SEG), 'utf8')).pairs[1][1] === 'She had two daughters.', 'correction appliquée dans le fichier de contenu');
ok(fs.existsSync(path.join(P, 'output', 'cendrillon', 'build_report.json')), 'livrables régénérés par le programme (commande déclarée « build »)');
ok(version() === '2.13.1' && /## \[2\.13\.1\][\s\S]*source modernisée/.test(fs.readFileSync(path.join(P, 'CHANGELOG.md'), 'utf8')), `version patch 2.13.0 → 2.13.1 et entrée du CHANGELOG (texte du tour), par le programme (${version()})`);
ok(g(P, 'rev-list', '--count', `${h0}..HEAD`).stdout.trim() === '1' && clean(), 'un seul commit, fait par le programme ; arbre propre ; pas de push');
ok(/Livraison/.test(x.result) && /tests de la livraison verts/.test(x.result) && /régénérés/.test(x.result), 'compte rendu : vérifications, régénération, tests une seule fois, livraison', x.result.slice(0, 1500));
const testsRuns = x.evs.filter(e => e.subtype === 'pipeline_suite_cached' || (e.subtype === 'pipeline_progress' && /tests/.test(e.text || ''))).length;
ok(testsRuns <= 2, `tests du projet lancés une seule fois, à la livraison (${testsRuns} trace(s))`);

section('4. Contrôle de la livraison en échec → un tour de correction, puis livré');
h0 = head();
x = play(['--pipeline', 'traduction', '--test', 'traduction : construction rouge', REQ], { FAKE_PIPE_JSON: JSON.stringify({
  traduire: { writes: { [SEG]: segs([GOOD[0], ['Elle avait deux filles.', 'She had two daughters XXX.']]) }, artefact: workArt() },
  relire: { verdict: 'ok', corrections: [] },
  corriger: { writes: { [SEG]: segs([GOOD[0], ['Elle avait deux filles !', 'She had two daughters!']]) }, artefact: '## Corrections\n- segment 2 : marque XXX retirée\n' },
}) });
ok(x.st?.status === 'done' && steps(x) === 'traduire:ok relire:ok livrer:ok corriger:ok livrer:ok', `construction rouge → Corriger → Livrer de nouveau (${steps(x)})`, x.out.slice(-2000));
ok(/livraison/.test(runArt(x.st, Tr.TODO_FILE)) && /XXX/.test(runArt(x.st, Tr.TODO_FILE)), 'la sortie de la construction est le travail de la correction');
ok(version() === '2.13.2' && g(P, 'rev-list', '--count', `${h0}..HEAD`).stdout.trim() === '1' && clean(), 'livré une fois, après la correction');

section('5. Code touché → refusé ; HORS_TRADUCTION → rien gardé, fin claire');
h0 = head();
x = play(['--pipeline', 'traduction', '--test', 'traduction : code', REQ], { FAKE_PIPE_JSON: JSON.stringify({
  traduire: { rounds: [
    { writes: { [SEG]: segs(GOOD), 'src/gen.mjs': "export const VERSION = 'gen2';\n" }, artefact: workArt() },
    { writes: { [SEG]: segs(GOOD) }, artefact: `${Tr.OUT_OF_SCOPE_MARK}: le générateur d’EPUB doit changer pour la nouvelle mise en page\n\n${workArt()}` },
  ] },
}) });
ok(x.evs.some(e => e.subtype === 'pipeline_step_done' && e.status === 'refused' && /src\/gen\.mjs/.test(e.why || '')), 'un fichier de code modifié : essai refusé (et annulé)', x.evs.filter(e => e.subtype === 'pipeline_step_done').map(e => e.why).join(' | '));
ok(x.code === 0 && /sort du pipeline Traduction/.test(x.result) && /\/dev/.test(x.result) && x.evs.some(e => e.subtype === 'pipeline_traduction_out_of_scope'), 'HORS_TRADUCTION : l’exécution s’arrête et dit comment découper', x.result.slice(0, 800));
ok(head() === h0 && clean() && fs.readFileSync(path.join(P, 'src/gen.mjs'), 'utf8').includes("'gen'"), 'rien n’est gardé ni commité : le code et le contenu sont comme avant');

section('6. Budget de corrections épuisé → pause (processus), rien de commité');
h0 = head();
x = play(['--pipeline', 'traduction', '--test', 'traduction : relecture sans fin', REQ], { ORCH_PIPE_REVIEW_ROUNDS: '1', FAKE_PIPE_JSON: JSON.stringify({
  traduire: { writes: { [SEG]: segs(GOOD) }, artefact: workArt() },
  relire: { verdict: 'corrections', corrections: ['segment 1 : préférer « gentleman » à « nobleman »'] },
  corriger: { writes: { [SEG]: segs([GOOD[0], ['Elle avait deux filles.', 'She had two daughters indeed.']]) }, artefact: '## Corrections\n- segment 1 : vérifié\n' },
}) });
ok(x.st?.status === 'paused' && x.st.pausedLimit === 'review', `pause « relecture » à la limite (${x.st?.status} ${x.st?.pausedLimit}) : ${steps(x)}`, x.out.slice(-1500));
ok(head() === h0, 'rien de commité tant que la relecture n’est pas close');
g(P, 'checkout', '-q', '--', '.'); g(P, 'clean', '-qfd', '-e', '.orchestrateur');

section('7. Interrupteur coupé = comme avant');
routing({});
x = play(['--pipeline', 'traduction', '--test', 'traduction : coupée', REQ]);
ok(x.code === 64 || /coupé/.test(x.out + x.result), `--pipeline traduction refusé quand l’interrupteur est coupé (code ${x.code})`, x.out.slice(-800));

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
