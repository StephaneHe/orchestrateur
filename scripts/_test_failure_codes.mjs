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
//   4. an unknown cause keeps the pause of before.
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
