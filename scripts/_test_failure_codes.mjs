#!/usr/bin/env node
// ============================================================================
// scripts/_test_failure_codes.mjs — every known failure cause carries a stable
// code with its remedy; a safe automatic remedy is applied without a pause
// ============================================================================
//
// User decision (2026-11-26): « 1 et 2 », answering the chef's proposal,
// verbatim: « Des erreurs avec un code stable et la commande qui les corrige.
// Par exemple : extraorbital/missing-env → la commande à lancer. Nos pauses
// deviendraient courtes et précises, du genre « TESTLIST_STALE → régénération
// automatique ». Ça va dans le sens de ta règle : diagnostiquer la cause et
// proposer le bon remède. Ça faciliterait aussi le masquage des messages de
// service, puisque le programme saurait trancher seul les cas connus. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. one registry (scripts/failure-codes.json, read by
//      scripts/failure-codes.mjs, documented in docs/claude/failure-codes.md):
//      stable code, cause in one sentence, remedy, who decides;
//   2. real dispatch.mjs + engine + fake claude: a known cause whose remedy is
//      automatic and safe no longer pauses, only its code is logged;
//   3. the same cause surviving its automatic remedy pauses, the message starts
//      with the code and gives the remedy;
//   4. an unknown cause keeps the pause of before;
//   5. (2026-11-30) behaviours 4 to 8 of run p-20261128T125647-4de969: PROCESS_LEAK
//      and VERSION_FILE_MISMATCH pauses coded and kept, LIMIT_REACHED without a
//      question, SUITE_TIMEOUT in a verify-job notice, a lane notice starting with
//      its code (unknown reason: unchanged), TESTLIST_STALE never refusing a delivery;
//   6. UNDELIVERED_WORK: a run never ends « terminée » with its work out of git, and
//      its summary names its own commits, never the branch HEAD.
//
//   node scripts/_test_failure_codes.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitSync } from './git-run.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0; // mutable on purpose: the tally of this script, written by ok() only
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// ---------------------------------------------------------------------------
section('1. Registre unique des codes : fichier JSON, lu par le code, page de doc');
const REGISTRY = path.join(ROOT, 'scripts', 'failure-codes.json');
const MODULE = path.join(ROOT, 'scripts', 'failure-codes.mjs');
const DOC = path.join(ROOT, 'docs', 'claude', 'failure-codes.md');
let codes = {};
try { codes = JSON.parse(fs.readFileSync(REGISTRY, 'utf8')).codes || {}; } catch { /* reported below */ }
ok(Object.keys(codes).length > 0, 'scripts/failure-codes.json existe et liste des codes');
let mod = null;
try { mod = await import(pathToFileURL(MODULE).href); } catch { /* reported below */ }
ok(!!mod && JSON.stringify(mod.FAILURE_CODES) === JSON.stringify(codes), 'scripts/failure-codes.mjs expose FAILURE_CODES, lu du fichier JSON');
let doc = '';
try { doc = fs.readFileSync(DOC, 'utf8'); } catch { /* reported below */ }
ok(!!doc, 'page docs/claude/failure-codes.md');
const STARTING = ['TESTLIST_STALE', 'PROCESS_LEAK', 'SUITE_TIMEOUT', 'TEMP_DIR_BUSY', 'VERSION_FILE_MISMATCH', 'LIMIT_REACHED', 'DIRTY_MAIN_COPY'];
for (const code of STARTING) {
  const c = codes[code] || {};
  ok(typeof c.cause === 'string' && c.cause.length > 10 && typeof c.remedy === 'string' && c.remedy.length > 5 && ['programme', 'chef', 'utilisateur'].includes(c.decider),
    `${code} : cause, remède, qui tranche`, codes[code] ?? 'absent');
}
ok(Object.keys(codes).length > 0 && Object.keys(codes).every(k => /^[A-Z][A-Z0-9_]+$/.test(k) && doc.includes(k)), 'codes stables (MAJUSCULES), tous décrits dans la page de doc', Object.keys(codes));
ok(codes.TEMP_DIR_BUSY?.decider === 'programme', 'TEMP_DIR_BUSY : remède automatique, tranché par le programme', codes.TEMP_DIR_BUSY ?? 'absent');

// Review of item 0 (run p-20261128T125647-4de969): a real red is never retried as TEMP_DIR_BUSY,
// and verify-job never gives a remedy that does not fit its outcome.
const BUSY_LINE = "Error: EBUSY: resource busy or locked, rmdir 'C:\\Users\\x\\AppData\\Local\\Temp\\fx-1'";
ok(mod?.isTempDirBusy(`not ok 1 - base\n  ${BUSY_LINE}`) === true, 'TEMP_DIR_BUSY : dossier temporaire occupé seul en cause → reconnu');
ok(mod?.isTempDirBusy(`AssertionError [ERR_ASSERTION]: 1 !== 2\n${BUSY_LINE}`) === false && mod?.isTempDirBusy(`  ✗ le total est juste\n${BUSY_LINE}`) === false,
  'TEMP_DIR_BUSY : un vrai échec à côté de l’avertissement de nettoyage → ni relance ni code (un rouge n’est jamais masqué)');
const VJ = await import(pathToFileURL(path.join(ROOT, 'scripts', 'verify-job.mjs')).href);
ok(VJ.jobCode({ outcome: 'refused', why: 'exécution en pause' }) === 'PAUSED_RUN_FILES' && !/commiter/.test(codes.PAUSED_RUN_FILES?.remedy || 'commiter'),
  'verify-job refusée (exécution en pause) : PAUSED_RUN_FILES, attendre l’exécution, jamais « commiter ces modifications »', VJ.jobCode({ outcome: 'refused' }));
ok(VJ.jobCode({ outcome: 'error', interrupted: true }) === 'VERIFY_INTERRUPTED' && VJ.jobCode({ outcome: 'error', why: 'lancement détaché impossible : x' }) === 'VERIFY_LAUNCH_FAILED',
  'verify-job en erreur : VERIFY_INTERRUPTED si interrompue, VERIFY_LAUNCH_FAILED sinon, jamais RUN_INTERRUPTED (« reprendre l’exécution »)');
ok(mod?.codeFor('verify', 'error') === null && mod?.codeFor('verify', 'refused') === 'PAUSED_RUN_FILES' && mod?.codeFor('lane', 'main-dirty') === 'DIRTY_MAIN_COPY',
  'registre : « refused » → PAUSED_RUN_FILES, la copie principale modifiée d’un couloir reste DIRTY_MAIN_COPY');

// ---------------------------------------------------------------------------
// Behaviours 4 to 8 of run p-20261128T125647-4de969 (« reste.md »), each on the
// shipped function that writes the message.
section('1b. Comportements 4 à 8 : chaque message porte son code et son remède');
const PD = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pause-diagnosis.mjs')).href);
const startsWithCode = (text, code) => text.startsWith(`${code} — `) && text.split('\n')[1] === `Remède : ${codes[code]?.remedy} (tranché par : ${codes[code]?.decider})`;
{
  // 4. A process left open by a test, a version mention left behind: coded, remedy on one line, still a pause.
  const leak = PD.diagnosePause({ limit: 'vert', step: { id: 'vert' }, why: 'la suite ne se termine pas', test: { heldOpen: true, leftovers: [{ name: 'chrome.exe', pid: 4242, browser: true }] } });
  const leakCode = mod?.engineCode({ kind: leak.kind });
  ok(leak.kind === 'lingering_process' && leakCode === 'PROCESS_LEAK' && startsWithCode(mod.codeHead(leakCode), 'PROCESS_LEAK') && codes.PROCESS_LEAK.decider !== 'programme',
    'n° 4 : processus laissé ouvert → PROCESS_LEAK en tête, remède en une ligne, reste une pause (tranché par le chef)', { kind: leak.kind, leakCode });
  const stale = PD.diagnosePause({ limit: 'livrer', step: { id: 'livrer' }, why: 'mention de version', codeDelivery: { from: '1.0.0', to: '1.1.0', stale: [{ file: 'README.md', line: 3, found: '1.0.0' }] } });
  const staleCode = mod?.engineCode({ kind: stale.kind });
  ok(stale.kind === 'version_stale' && staleCode === 'VERSION_FILE_MISMATCH' && startsWithCode(mod.codeHead(staleCode), 'VERSION_FILE_MISMATCH') && codes.VERSION_FILE_MISMATCH.decider !== 'programme',
    'n° 4 : mention de version non alignée → VERSION_FILE_MISMATCH en tête, remède en une ligne, reste une pause', { kind: stale.kind, staleCode });
  // 5. A usage limit never asks: the engine logs LIMIT_REACHED (auto) and its result starts with the code.
  const engineSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8');
  const limitBlock = engineSrc.slice(engineSrc.indexOf("if (infra.cause === 'limit') {"), engineSrc.indexOf('const kind = INFRA_KIND'));
  ok(codes.LIMIT_REACHED?.decider === 'programme' && /code: 'LIMIT_REACHED', auto: true/.test(limitBlock) && /result: `\$\{codeHead\('LIMIT_REACHED'\)\}/.test(limitBlock) && !/pauseWith|NEEDS_(USER|CHEF)_INPUT/.test(limitBlock),
    'n° 5 : limite atteinte → reprise sans question, code LIMIT_REACHED journalisé et en tête du message');
  // 6. A verify-job whose suite ran past its deadline: SUITE_TIMEOUT and its remedy in the end notice.
  const tText = VJ.wakeText({ id: 'v-x', label: 'essai', command: 'node t.mjs', cwd: 'I:/x', outcome: 'timeout', code: null, tail: 'délai dépassé', logFile: 'x.log' });
  ok(VJ.jobCode({ outcome: 'timeout' }) === 'SUITE_TIMEOUT' && tText.split('\n')[1] === `SUITE_TIMEOUT — ${codes.SUITE_TIMEOUT?.cause}` && tText.includes(`Remède : ${codes.SUITE_TIMEOUT?.remedy}`),
    'n° 6 : avis de fin d’une vérification au délai dépassé → SUITE_TIMEOUT et son remède', tText.slice(0, 400));
  // 7. A lane's non-integration notice starts with the code of its reason; an unknown reason keeps its notice.
  const LW = await import(pathToFileURL(path.join(ROOT, 'scripts', 'lane-end-wake.mjs')).href);
  const laneEv = (reason) => ({ type: 'system', subtype: 'lane_task', lane: 1, task: 't-x', state: 'paused', reason, why: 'copie principale modifiée', branch: 'lane/1/t-x', title: 'essai' });
  const dirty = LW.laneEndWakeItem(laneEv('main-dirty'), { project: 'p', root: 'I:/x' });
  const unknown = LW.laneEndWakeItem(laneEv('zorglub-inconnu'), { project: 'p', root: 'I:/x' });
  ok(!!dirty && startsWithCode(dirty.report, 'DIRTY_MAIN_COPY'), 'n° 7 : avis de non-intégration (copie principale modifiée) → commence par DIRTY_MAIN_COPY', dirty?.report.slice(0, 300));
  ok(!!unknown && unknown.report.startsWith('Tâche du couloir 1') && !Object.keys(codes).some(c => unknown.report.includes(c)), 'n° 7 : raison inconnue → l’avis actuel, sans code', unknown?.report.slice(0, 300));
  // 8. The delivery gate regenerates a stale test list: the code is said, the delivery is not refused for it.
  const DG = await import(pathToFileURL(path.join(ROOT, 'scripts', 'delivery-gate.mjs')).href);
  const line = DG.testListNotice({ changed: true });
  const report = { tree: 'avant', results: [{ id: 'suite:a', status: 'OK' }] };
  ok(/TESTLIST_STALE →/.test(line) && codes.TESTLIST_STALE?.decider === 'programme' && DG.testListNotice({}) === '',
    'n° 8 : liste des tests régénérée → le message cite TESTLIST_STALE (remède du programme)', line);
  ok(DG.checkReport(report, { tree: ['après', 'avant'] }).ok === true, 'n° 8 : la livraison n’est pas refusée pour la liste régénérée (le rapport du contenu d’avant compte)');
}

// ---------------------------------------------------------------------------
// UNDELIVERED_WORK (run p-20261128T125647-4de969): Livrer skipped « aucun item livré »
// while item 0 sat uncommitted, and the summary named an older HEAD as its commit.
section('1c. Travail non livré : jamais « terminée » avec du travail hors de git, résumé avec ses propres commits');
{
  const E = await import(pathToFileURL(path.join(ROOT, 'scripts', 'pipeline-engine.mjs')).href);
  const R = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-undelivered-'));
  const g = (...a) => gitSync(['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: R, encoding: 'utf8' });
  const sha = () => g('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(R, 'a.txt'), 'a\n'); g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'base');
  const base = sha();
  ok(JSON.stringify(E.undeliveredWork(R, base)) === JSON.stringify({ files: [], commits: [] }), 'copie propre, rien au-dessus du départ : rien à livrer');
  fs.mkdirSync(path.join(R, '.orchestrateur', 'runs', 'p-x'), { recursive: true });
  fs.writeFileSync(path.join(R, '.orchestrateur', 'runs', 'p-x', 'rouge.md'), 'x\n');
  ok(E.undeliveredWork(R, base).files.length === 0, 'les artefacts locaux de l’exécution ne comptent pas comme travail');
  fs.writeFileSync(path.join(R, 'a.txt'), 'a modifié\n');
  ok(E.undeliveredWork(R, base).files.join() === 'a.txt', 'un fichier du projet modifié non commité est du travail non livré', E.undeliveredWork(R, base));
  g('checkout', '-q', '--', 'a.txt');
  fs.writeFileSync(path.join(R, 'b.txt'), 'b\n'); g('add', 'b.txt'); g('commit', '-q', '-m', 'commit de l’exécution');
  const own = sha();
  ok(JSON.stringify(E.undeliveredWork(R, base).commits) === JSON.stringify([own]), 'un commit de l’exécution au-dessus de la dernière livraison est non livré');
  // A lane release made from the base, tagged, then merged into the run's branch: not the run's.
  const branch = g('symbolic-ref', '--short', 'HEAD').stdout.trim();
  g('checkout', '-q', '-b', 'lane-x', base);
  fs.writeFileSync(path.join(R, 'c.txt'), 'c\n'); g('add', 'c.txt'); g('commit', '-q', '-m', 'release d’un couloir'); g('tag', 'v9.9.9');
  const lane = sha();
  g('checkout', '-q', branch); g('merge', '-q', '--no-edit', 'v9.9.9');
  const left = E.undeliveredWork(R, base).commits;
  ok(left.includes(own) && !left.includes(lane), 'un commit qu’une autre référence tient (étiquette d’un couloir) n’est pas celui de l’exécution', { left, own, lane });
  ok(E.leftoverGroup({ item: { n: 3 } }) === 3 && E.leftoverGroup({ reviewGroup: 2 }) === 2 && E.leftoverGroup({ itemReviewRounds: { 1: 1, 2: 1 }, delivered: [{ group: 2 }] }) === 1 && E.leftoverGroup({}) === 0,
    'groupe du travail restant : l’item ouvert, sinon le dernier relu non livré, sinon le travail d’avant la montée (0)');
  ok(JSON.stringify(E.runOwnCommits({ base, delivered: [{ commit: own }], releases: [{ commit: own }], deliveryCommit: null })) === JSON.stringify([own]), 'commits propres : items livrés, versions, sans doublon');
  ok(E.ownCommitsLine(R, { base }) === 'Aucun commit de cette exécution (rien n’a été livré dans git)', 'aucun commit propre → « Aucun commit de cette exécution », jamais le HEAD de la branche');
  ok(E.ownCommitsLine(R, { base, deliveryCommit: own }) === `Commit : ${own.slice(0, 7)} commit de l’exécution`.replace(own.slice(0, 7), g('log', '-1', '--format=%h', own).stdout.trim()), 'un seul commit propre : c’est lui que nomme le résumé, pas le HEAD', E.ownCommitsLine(R, { base, deliveryCommit: own }));
  const d = PD.diagnosePause({ limit: 'undelivered', step: { id: 'livrer' }, why: '1 fichier(s) modifié(s) non commité(s) (a.txt)', extra: { files: ['a.txt'] } });
  ok(d.kind === 'undelivered_work' && mod?.engineCode({ kind: d.kind }) === 'UNDELIVERED_WORK' && startsWithCode(mod.codeHead('UNDELIVERED_WORK'), 'UNDELIVERED_WORK'), 'pause du travail non livré → code UNDELIVERED_WORK et son remède', d);
  const menu = PD.smartMenu(d, {});
  const deliver = (menu.options || []).find(o => o.key === 'livrer ce qui est fait');
  ok(!!deliver && deliver.effect?.deliverLeftover === true && menu.recommend?.key === 'livrer ce qui est fait' && PD.OPTION_KEYS['livrer ce qui est fait'] === 'resume',
    'menu : « livrer ce qui est fait » recommandé, il reprend l’exécution et livre ce travail', menu);
  try { fs.rmSync(R, { recursive: true, force: true }); } catch { /* Windows: a file may still be open */ }
}

// ---------------------------------------------------------------------------
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
// The stand-in server only absorbs the engine's notifications: nothing is read from them.
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-failure-codes-'));

const BUSY = "EBUSY: resource busy or locked, rmdir 'C:\\Users\\x\\AppData\\Local\\Temp\\fixture-tmp-1'";
const UNKNOWN = 'etat inattendu du module zorglub';
/** A project whose suite throws `message` on its first `failures` runs; every run is counted outside the repository. */
const mkProject = (name, { message, failures, code = null }) => {
  const P = path.join(T, name);
  const COUNT = path.join(T, `${name}.runs`);
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d), { recursive: true });
  const g = (...a) => gitSync(['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: name.toLowerCase(), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), [
    "import { test } from 'node:test';",
    "import fs from 'node:fs';",
    "test('base', () => {",
    `  const f = ${JSON.stringify(COUNT)};`,
    "  fs.appendFileSync(f, 'x');",
    `  if (fs.readFileSync(f, 'utf8').length <= ${failures}) { const e = new Error(${JSON.stringify(message)}); ${code ? `e.code = ${JSON.stringify(code)}; ` : ''}throw e; }`,
    '});',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return { path: P, runs: () => { try { return fs.readFileSync(COUNT, 'utf8').length; } catch { return 0; } } };
};
fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
fs.mkdirSync(path.join(T, 'chef'), { recursive: true });
const projects = {
  A: mkProject('A', { message: BUSY, failures: 1, code: 'EBUSY' }),      // known, gone after one retry
  B: mkProject('B', { message: BUSY, failures: 1000, code: 'EBUSY' }),   // known, never goes away
  C: mkProject('C', { message: UNKNOWN, failures: 1000 }),               // unknown
};
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, ...Object.entries(projects).map(([name, p]) => ({ name, path: p.path }))],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
  history: [], enforcement: { projects: [], pipelines: ['discussion', 'dev'] },
}));
const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_PAUSE_MODEL_DIAG: '0' };
for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_|^ORCH_PIPE_(ITEMS|REVIEW_ROUNDS|GREEN_ATTEMPTS|CRITERIA_ATTEMPTS)$/.test(k)) delete env[k];

const logOf = (name) => { try { return fs.readFileSync(path.join(T, 'logs', `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const go = (name) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), name, 'Ajoute la multiplication par deux', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], { env, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 240_000);
  c.on('exit', (code) => {
    clearTimeout(t);
    const evs = logOf(name);
    const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
    let state = {};
    try { state = JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')); } catch { /* no run */ }
    resolve({ code, out, evs, state, text: [...evs].reverse().find(e => e.type === 'result')?.result || '' });
  });
});
const asks = (text) => /NEEDS_USER_INPUT\s*:|NEEDS_CHEF_INPUT\s*:/.test(text);
const pauses = (evs) => evs.filter(e => e.subtype === 'pipeline_limit' || e.subtype === 'pipeline_chef_pause');
const coded = (evs) => evs.filter(e => e.type === 'system' && e.subtype === 'pipeline_failure_code');

section('2. Cas connu à remède automatique : plus de pause, seul le code est journalisé');
{
  const r = await go('A');
  ok(r.code === 0 && r.state.status === 'done', `dossier temporaire occupé une fois : l’exécution va au bout (code ${r.code}, ${r.state.status})`, r.text.slice(0, 600) || r.out.slice(-600));
  ok(!asks(r.text) && !pauses(r.evs).length, 'aucune pause, aucune question', pauses(r.evs).map(e => e.text));
  const c = coded(r.evs);
  ok(c.length === 1 && c[0].code === 'TEMP_DIR_BUSY' && c[0].auto === true && /TEMP_DIR_BUSY/.test(c[0].text || ''), 'code journalisé une fois (system/pipeline_failure_code, auto)', c);
  ok(projects.A.runs() >= 2, `remède appliqué : la suite a été relancée (${projects.A.runs()} passage(s))`);
}

section('3. Le même cas qui persiste : pause, le message commence par le code et donne le remède');
{
  const r = await go('B');
  ok(r.code === 2 && r.state.status === 'paused', `pause après le remède resté sans effet (code ${r.code}, ${r.state.status})`, r.out.slice(-600));
  ok(/^\W*TEMP_DIR_BUSY\b/.test(r.text.trimStart()), 'le message de pause commence par le code', r.text.slice(0, 300));
  ok(!!codes.TEMP_DIR_BUSY?.remedy && r.text.includes(codes.TEMP_DIR_BUSY.remedy), 'le message donne le remède du registre', r.text.slice(0, 500));
  ok(projects.B.runs() >= 2 && projects.B.runs() <= 3, `remède automatique borné, jamais en boucle (${projects.B.runs()} passage(s) de la suite)`);
}

section('4. Cas inconnu : la pause actuelle est gardée');
{
  const r = await go('C');
  ok(r.code === 2 && r.state.status === 'paused' && r.state.pausedLimit === 'precondition', `pause « préconditions », comme avant (code ${r.code}, ${r.state.status}, ${r.state.pausedLimit})`, r.out.slice(-600));
  ok(/NEEDS_USER_INPUT: C en pause/.test(r.text), 'la question est posée à l’utilisateur, comme avant', r.text.slice(-400));
  ok(!coded(r.evs).some(e => e.auto), 'aucun remède automatique', coded(r.evs));
  ok(projects.C.runs() === 1, `la suite n’est pas relancée (${projects.C.runs()} passage(s))`);
}

srv.close();
if (!process.env.KEEP_T) { try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* Windows: a file may still be open */ } } else console.log('T=' + T);
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
