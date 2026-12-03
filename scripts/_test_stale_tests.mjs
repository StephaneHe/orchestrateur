#!/usr/bin/env node
// ============================================================================
// scripts/_test_stale_tests.mjs — stale tests are handled before the verification
// ============================================================================
//
// User decision (2026-11-26), verbatim: « une première vérification avec IA
// (relecture du code et des tests) pour repérer les tests qui ne sont plus
// valides, puis quelques tests sans IA pour vérifier que l'IA n'a rien oublié.
// Puis correction des tests incriminés, ou suppression. Puis lancement des tests
// eux-même. » — answered « oui ».
//
// Protected behaviour of the Development pipeline, enforced by the code, with no
// switch to turn it on:
//   1. relecture-tests  — an AI review (case dev.relecture-tests, Sonnet by
//                         default) lists the tests the diff probably invalidated
//   2. essai-tests      — the program runs the listed tests and those exercising
//                         the modified code, catching what the review missed
//   3. corriger-tests   — ONE correction pass fed with both lists
//   4. the normal verification, green and delivered at the first try
// Guard: a test of docs/USER_REQUIREMENTS.md is never deleted nor weakened
// without the user's agreement (the delivery is refused, the user is asked).
//
// Artefacts: relecture-tests.json {"invalides":[{"test","raison"}]},
// essai-tests.json {"executes":[files], "echecs":[files]}, corriger-tests.md.
//
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_stale_tests.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { PIPELINES, stepsOf } from './model-pipelines.mjs';
import { killProvenTree } from './proc-tree.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { weakenedRequirementTests, staleScope } from './stale-tests.mjs';
import { runPooledTests } from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// ---------------------------------------------------------------------------
// Throwaway root: one project per scenario + notification listener (chef)
// ---------------------------------------------------------------------------
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-stale-'));
for (const d of ['logs', 'chef']) fs.mkdirSync(path.join(T, d), { recursive: true });
const NAMES = ['adapte', 'supprime', 'affaibli', 'ancien'];
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, ...NAMES.map(n => ({ name: n, path: path.join(T, n) }))],
}));
// dev.relecture-tests and dev.corriger-tests are left unassigned on purpose.
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, history: [], enforcement: { projects: NAMES, pipelines: ['discussion', 'dev'] },
  assignments: Object.fromEntries(['routage.classifier', 'dev.rouge', 'dev.vert', 'dev.revue', 'dev.livrer'].map(s => [s, { provider: 'anthropic', model: 'claude-haiku-5-5' }])),
}));

const greetTest = (expected) => `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { greet } from '../src/greet.mjs';\ntest('greet', () => {\n  assert.equal(typeof greet(), 'string');\n  assert.equal(greet(), '${expected}');\n});\n`;
const sumTest = (call) => `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { sum } from '../src/sum.mjs';\ntest('sum', () => {\n  assert.equal(${call}, 3);\n});\n`;
// What the change does: a new message and a new signature, both breaking an old test.
const VERT_WRITES = JSON.stringify({
  'src/greet.mjs': "export const greet = () => 'Salut';\n",
  'src/sum.mjs': 'export const sum = (list) => list.reduce((a, b) => a + b, 0);\n',
});

function project(name, history = '') {
  const P = path.join(T, name);
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(P, f)), { recursive: true }); fs.writeFileSync(path.join(P, f), s); };
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  w('package.json', JSON.stringify({ name, version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  w('src/pipe.mjs', 'export const id = (x) => x;\n');
  w('src/greet.mjs', "export const greet = () => 'Bonjour';\n");
  w('src/sum.mjs', 'export const sum = (a, b) => a + b;\n');
  w('test/greet.test.mjs', greetTest('Bonjour'));
  w('test/sum.test.mjs', sumTest('sum(1, 2)'));
  w('CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n' + history);
  w('docs/USER_REQUIREMENTS.md', '| date | demande | test | version |\n|---|---|---|---|\n| 2026-10-01 | « dire bonjour » | test/greet.test.mjs | 1.0.0 |\n');
  w('.orchestrateur/pipeline.json', JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  return { P, g, H0: g('rev-parse', 'HEAD').stdout.trim() };
}

const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_PIPE_VERT_WRITES: VERT_WRITES };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL',
  'FAKE_PIPE_BAD', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_BIG', 'FAKE_PIPE_COVERED', 'FAKE_PIPE_STALE', 'FAKE_PIPE_FIX_TESTS', 'FAKE_PIPE_FIX_LOG']) delete baseEnv[k];

const readJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Everything a dispatch launched is closed with it: on its timeout, and when this
// suite ends, failure included. `c.kill()` alone would leave its children running.
const running = new Map();   // pid → spawn time of the dispatches still running (confined state)
const closeTree = (pid, at) => { try { killProvenTree(pid, { notAfter: at }); } catch { /* gone */ } };
process.on('exit', () => { for (const [pid, at] of running) closeTree(pid, at); try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* busy */ } });
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, (e) => { console.error(e); process.exit(1); });

/** One light Development run on a fresh project. */
async function run(name, env, history) {
  const p = project(name, history);
  const out = await new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), name, 'Ajoute double() et salue autrement', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], { env: { ...baseEnv, ...env }, windowsHide: true });
    const at = Date.now();
    running.set(c.pid, at);
    let o = ''; c.stdout.on('data', d => { o += d; }); c.stderr.on('data', d => { o += d; });
    const t = setTimeout(() => { o += '\n[test] dispatch stopped at its 240 s timeout\n'; closeTree(c.pid, at); c.kill(); }, 240_000);
    c.on('exit', code => { clearTimeout(t); running.delete(c.pid); resolve({ code, out: o }); });
  });
  const evs = readJsonl(path.join(T, 'logs', `${name}.jsonl`));
  const id = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const state = (id && readJson(path.join(T, 'logs', 'runs', id, 'run.json'))) || { steps: [] };
  const art = (f) => path.join(p.P, '.orchestrateur', 'runs', String(id), f);
  const head = (f) => { const r = p.g('show', `HEAD:${f}`); return r.status === 0 ? r.stdout.replace(/\r\n/g, '\n') : null; };
  const result = evs.filter(e => e.type === 'result').at(-1)?.result || '';
  return { ...p, ...out, evs, state, art, head, result };
}
const ids = (s) => s.steps.filter(x => x.status !== 'skipped').map(x => x.id);
const trace = (r) => `code ${r.code} ; ${r.state.status} ; ${r.state.steps.map(s => `${s.id}:${s.status}${s.why ? ` (${String(s.why).slice(0, 160)})` : ''}`).join(', ')}\n${r.out.slice(-300)}`;

// ---------------------------------------------------------------------------
section('0. Case dédiée sur la page Models');
{
  const dev = PIPELINES.find(p => p.id === 'dev');
  ok(stepsOf(dev).some(s => s.id === 'relecture-tests'), 'le pipeline Développement a une case « relecture-tests »');
}

// ---------------------------------------------------------------------------
section('1. Invalidé repéré par l’IA, oublié rattrapé par l’exécution, livraison verte du premier coup');
{
  const fixLog = path.join(T, 'fix.jsonl');
  const r = await run('adapte', {
    FAKE_PIPE_STALE: 'test/greet.test.mjs', // the review forgets test/sum.test.mjs
    FAKE_PIPE_FIX_LOG: fixLog,
    FAKE_PIPE_FIX_TESTS: JSON.stringify({ 'test/greet.test.mjs': greetTest('Salut'), 'test/sum.test.mjs': sumTest('sum([1, 2])') }),
  });
  const order = ids(r.state);
  const at = (i) => order.indexOf(i);
  ok(at('vert') >= 0 && at('vert') < at('relecture-tests') && at('relecture-tests') < at('essai-tests') && at('essai-tests') < at('corriger-tests') && at('corriger-tests') < at('livrer'),
    'après le code et avant la livraison : relecture-tests → essai-tests → corriger-tests, sans interrupteur', trace(r));
  const review = r.state.steps.find(s => s.id === 'relecture-tests');
  ok(review?.model === 'claude-sonnet-5-5', 'relecture IA sur Sonnet par défaut (case non remplie)', review?.model);
  ok(r.state.steps.find(s => s.id === 'essai-tests')?.source === 'code', 'l’exécution des tests est faite par le programme, sans model', trace(r));
  const trial = readJson(r.art('essai-tests.json'));
  ok(trial?.echecs?.includes('test/sum.test.mjs') && trial.echecs.includes('test/greet.test.mjs'), 'le test oublié par l’IA est attrapé par l’exécution réelle', JSON.stringify(trial));
  const passes = readJsonl(fixLog);
  ok(passes.length === 1 && passes[0].prompt.includes('test/greet.test.mjs') && passes[0].prompt.includes('test/sum.test.mjs'),
    'UNE seule passe de correction, avec les prédictions et les échecs réels', `${passes.length} passe(s)`);
  ok(r.code === 0 && r.state.status === 'done' && !r.state.steps.some(s => s.status === 'refused'), 'livraison verte du premier coup (aucune étape refusée)', trace(r));
  ok(r.head('test/greet.test.mjs') === greetTest('Salut') && r.head('test/sum.test.mjs') === sumTest('sum([1, 2])') && !r.g('status', '--porcelain').stdout.trim(),
    'les tests adaptés (dont un test d’exigence, sans perte d’assertion) sont commités', r.g('status', '--porcelain').stdout);
  // Bounded, and its whole process tree closed: a stuck `node --test` never holds this suite.
  const suite = runTestCommandSync({ cwd: r.P, command: process.execPath, args: ['--test'], shell: false, timeoutMs: 60_000 });
  ok(r.state.status === 'done' && suite.ok && !suite.leftovers.length, 'la suite du projet est verte sur ce qui est livré', suite.out.slice(-600));
}

// ---------------------------------------------------------------------------
const refused = async (name, title, greetContent) => {
  section(title);
  const r = await run(name, {
    FAKE_PIPE_STALE: 'test/greet.test.mjs',
    FAKE_PIPE_FIX_TESTS: JSON.stringify({ 'test/greet.test.mjs': greetContent, 'test/sum.test.mjs': sumTest('sum([1, 2])') }),
  });
  ok(ids(r.state).includes('corriger-tests') && r.state.status === 'paused', 'le programme refuse et met en pause', trace(r));
  ok(/NEEDS_USER_INPUT:/.test(r.result) && r.result.includes('test/greet.test.mjs'), 'la question va à l’utilisateur et nomme le test', r.result.slice(-500));
  ok(r.state.status === 'paused' && r.head('test/greet.test.mjs') === greetTest('Bonjour') && r.head('src/greet.mjs')?.includes('Bonjour'), 'rien n’est livré : le test d’exigence est intact dans git', trace(r));
};
await refused('supprime', '2. Suppression refusée sur un test d’exigence', null);
await refused('affaibli', '3. Test d’exigence affaibli (assertion retirée) : refusé',
  "import { test } from 'node:test';\nimport { greet } from '../src/greet.mjs';\ntest('greet', () => { greet(); });\n");

// ---------------------------------------------------------------------------
section('4. Suppression nommée seulement par une entrée ANCIENNE du CHANGELOG : refusée');
{
  // test/sum.test.mjs is not in the registry; an older entry already names it.
  const r = await run('ancien', {
    FAKE_PIPE_STALE: 'test/greet.test.mjs',
    FAKE_PIPE_FIX_TESTS: JSON.stringify({ 'test/greet.test.mjs': greetTest('Salut'), 'test/sum.test.mjs': null }),
  }, '- suite ajoutée : sum.test.mjs\n');
  const refusals = r.state.steps.filter(s => s.id === 'livrer' && /suppression de test/.test(String(s.why)));
  ok(refusals.length > 0 && r.state.status !== 'done',
    'la livraison qui ne dit rien de la suppression dans SA nouvelle entrée est refusée', trace(r));
}

// ---------------------------------------------------------------------------
section('5. Garde-fou des tests d’exigence : seuls les tests changés sont relus dans git');
{
  const p = project('garde');
  const cited = ['a', 'b', 'c', 'd', 'e'].map(n => `test/${n}.test.mjs`);
  for (const f of cited) fs.writeFileSync(path.join(p.P, f), greetTest('Bonjour'));
  fs.writeFileSync(path.join(p.P, 'docs', 'USER_REQUIREMENTS.md'), cited.map(f => `| 2026-10-01 | « x » | ${f} | 1.0.0 |`).join('\n') + '\n');
  p.g('add', '-A'); p.g('commit', '-q', '-m', 'registry of several tests');
  const from = p.g('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(p.P, cited[2]), "import { test } from 'node:test';\ntest('greet', () => {});\n");
  const guard = () => weakenedRequirementTests({ cwd: p.P, cfg: { requirements: 'docs/USER_REQUIREMENTS.md' }, from, isTest: (f) => f.startsWith('test/') }).map(x => x.file);

  // GIT_TRACE: git itself records every command the guard starts.
  const traceFile = path.join(T, 'git-trace.log');
  const previous = process.env.GIT_TRACE;
  process.env.GIT_TRACE = traceFile.replace(/\\/g, '/');
  let found;
  try { found = guard(); } finally { if (previous === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = previous; }
  const calls = fs.readFileSync(traceFile, 'utf8').split(/\r?\n/).filter(l => l.includes('trace: built-in: git '));
  const reads = calls.filter(l => /git show \S+:test\//.test(l));
  ok(found.join() === cited[2] && reads.length === 1 && calls.length <= 3,
    'registre de 5 tests, 1 changé : une seule relecture de test, 3 appels git au plus', `${found.join()} ; ${reads.length} relecture(s), ${calls.length} appel(s)\n${calls.join('\n')}`);

  p.g('mv', cited[0], 'test/renamed.test.mjs');
  ok(guard().sort().join() === [cited[0], cited[2]].join(), 'un test d’exigence renommé reste vu comme supprimé', guard().join());
}

// ---------------------------------------------------------------------------
section('6. Essai des tests : via de staleScope et chemin mutualisé (cache par fichier)');
{
  const p = project('mutualise');
  const isTest = (f) => f.startsWith('test/');
  const cfg = { targetedTestCommand: 'node --test {files}', testCommand: 'node --test', testPool: { workers: 1, suiteMaxMin: 30 }, testTimeoutMin: 5,
    requirements: 'docs/USER_REQUIREMENTS.md', versionFiles: ['package.json'], changelog: 'CHANGELOG.md' };
  const edit = (s) => fs.writeFileSync(path.join(p.P, 'src', 'sum.mjs'), s);
  edit('export const sum = (a, b) => a + b; // touched\n');
  const scope = staleScope({ cwd: p.P, cfg, from: p.H0, isTest });
  ok(JSON.stringify(scope.via?.['test/sum.test.mjs']) === JSON.stringify(['src/sum.mjs']) && !scope.via?.['test/greet.test.mjs'],
    'staleScope.via : chaque test relié porte les sources modifiées qui l’atteignent', JSON.stringify(scope.via));

  const lockDir = fs.mkdtempSync(path.join(T, 'locks-'));
  process.env.ORCH_SUITE_LOCK_DIR = lockDir;
  const runDir = path.join(T, 'pool-run'); fs.mkdirSync(runDir, { recursive: true });
  const cached = [];
  const ctx = { root: T, projectName: 'mutualise', run: 'p-test', cwd: p.P, cfg, runDir, testEnv: { ...process.env }, stepKey: 'essai-tests',
    tuning: { testFileCache: true, testPool: true }, testFileCacheFile: path.join(T, 'cache', 'mutualise.json'), onTestFilesCached: (c) => cached.push(c) };
  // Same keying as the essai-tests step: a file with no known link is keyed on every modified source.
  const files = ['test/greet.test.mjs', 'test/sum.test.mjs'];
  const sel = (s) => ({ files, via: Object.fromEntries(files.map(f => [f, s.via?.[f] || s.sources])), command: `node --test ${files.join(' ')}` });

  let t = runPooledTests(ctx, sel(scope));
  ok(t.ok && t.pool.ran === 2, 'premier passage : les deux fichiers sont lancés, résultat vert', t.out);
  t = runPooledTests(ctx, sel(scope));
  ok(t.ok && t.pool.ran === 0 && t.pool.cached === 2, 'même contenu : fichiers déjà verts non relancés', JSON.stringify(t.pool));

  edit('export const sum = (a, b) => a + b; // touched again\n');
  const scope2 = staleScope({ cwd: p.P, cfg, from: p.H0, isTest });
  t = runPooledTests(ctx, sel(scope2));
  ok(t.ok && t.pool.ran === 2, 'source modifiée : le fichier relié ET le fichier sans lien connu (clé sur toutes les sources) sont relancés', JSON.stringify(t.pool));

  edit('export const sum = () => 0;\n');
  const scope3 = staleScope({ cwd: p.P, cfg, from: p.H0, isTest });
  t = runPooledTests(ctx, sel(scope3));
  ok(!t.ok && t.pool.ran === 2, 'un échec reste attrapé par le chemin mutualisé', t.out.slice(-300));
  t = runPooledTests(ctx, sel(scope3));
  ok(!t.ok && t.pool.ran >= 1, 'un fichier rouge n’entre jamais dans le cache : relancé au passage suivant', JSON.stringify(t.pool));
}

srv.close();
try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* a handle may linger on Windows */ }
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
