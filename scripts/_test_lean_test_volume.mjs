#!/usr/bin/env node
// ============================================================================
// scripts/_test_lean_test_volume.mjs — fewer tests per step, no full suite at
// delivery, a timed-out suite said as such (0.197.0)
// ============================================================================
//
// Case seen at a project on 2026-11-23 (run p-20261123T142301-c48fbb): for a
// small fix, the « targeted » tests ran 84 test files out of 98, 79 of them
// requirement tests reached only through the server's imports (~15 min a step);
// the delivery then ran the whole suite (50 requirement tests « read » the
// registry because their header comment names it), stopped at its time limit
// with no failing test, diagnosed as a failure with no test named.
//
// User decision (2026-11-23), verbatim: « psyAI : je valide tes propositions »;
// then « arrête le teste en cours et passe à la modif directe qui diminue le
// volume des tests ».
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. with the after-the-fact full run on (lean), a step runs the tests linked
//      DIRECTLY to a changed file (imports it, or names it) — requirement tests
//      included; tests reached only through other modules are left to the full
//      run (nearest ones only when the file has no direct test); without lean:
//      the whole import closure, as before;
//   2. a file named in a comment only is not « read » by a test;
//   3. the delivery's release check never runs the whole suite in lean mode:
//      the readers only, or deferred when no command can name them;
//   4. a test command stopped at its time limit with no failing test is
//      « suite trop longue / délai dépassé » with its duration, never a failure
//      with no test named;
//   5. one heavy check at a time per project: a second one waits for the lock;
//   6. (2026-11-27, user, verbatim: « orchestrateur-dev est reparti sur une non
//      regression de 115 points ») an ordinary delivery — small code change,
//      version bump, CHANGELOG entry, requirement line — runs the tests of the
//      changed code plus the tests that really READ the upkeep files, never the
//      zone's whole suite: a test that writes, reads or configures a file of that
//      name in its own temporary project, or only quotes it, is not a reader.
//
//   node scripts/_test_lean_test_volume.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import * as Speed from './pipeline-speed.mjs';
import { releaseCheckPlan, runReleaseTreeCheck } from './release-tree-check.mjs';
import { deliverRelease } from './code-delivery.mjs';
import { diagnosePause } from './pause-diagnosis.mjs';
import { acquireSuiteLock } from './suite-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-volume-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });
const repo = path.join(tmp, 'proj');
const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
const g = (...a) => gitSync(['-C', repo, ...a], { encoding: 'utf8' });

// A project shaped like the real one: every requirement test imports the server, which imports the pricing.
fs.mkdirSync(repo, { recursive: true });
w('package.json', JSON.stringify({ name: 'proj', version: '1.0.0', scripts: { test: 'node --test tests/' } }, null, 2));
w('CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-11-01\n\n### Added\n\n- start\n');
w('src/core/pricing.mjs', 'export const rate = () => 1;\n');
w('src/openai.mjs', "import { rate } from './core/pricing.mjs';\nexport const cost = () => rate();\n");
w('src/server.mjs', "import { cost } from './openai.mjs';\nexport const serve = () => cost();\n");
const REQ = [];
for (let i = 1; i <= 30; i++) {
  const f = `tests/req-${String(i).padStart(2, '0')}.test.mjs`;
  REQ.push(f);
  w(f, `// Requirement of 2026-11-20 (docs/USER_REQUIREMENTS.md): screen ${i}.\nimport test from 'node:test';\nimport { serve } from '../src/server.mjs';\ntest('screen ${i}', () => { serve(); });\n`);
}
w('tests/openai.test.mjs', "import test from 'node:test';\nimport { cost } from '../src/openai.mjs';\ntest('cost', () => { cost(); });\n");
w('tests/version.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\ntest('version', () => { JSON.parse(fs.readFileSync('package.json', 'utf8')); fs.readFileSync('CHANGELOG.md', 'utf8'); });\n");
w('tests/registry.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\ntest('registry', () => { fs.readFileSync('docs/USER_REQUIREMENTS.md', 'utf8'); });\n");
w('docs/USER_REQUIREMENTS.md', `| Date | Demande | Tests |\n|---|---|---|\n${REQ.map(f => `| 2026-11-20 | x | ${f} |`).join('\n')}\n`);
g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const cfg = { testCommand: 'npm test', testGlobs: ['tests/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' };
const isTest = (f) => f.startsWith('tests/');

// ---------------------------------------------------------------------------
section('1. Étape : tests d’exigence rattachés directement, pas par imports indirects');
{
  const lean = Speed.selectForChanged({ cwd: repo, cfg, changed: ['src/openai.mjs'], isTest, lean: true });
  ok(lean.targeted && lean.files.length === 1 && lean.files[0] === 'tests/openai.test.mjs', `ciblé : le seul test qui importe le fichier (${lean.files?.join(', ')})`, lean);
  ok(lean.requirement.length === 0, 'aucun test d’exigence atteint seulement par le serveur', lean.requirement);
  ok((lean.deferred || []).length === 30 && lean.deferred.every(f => REQ.includes(f)), `les 30 tests d’exigence indirects sont laissés à la suite complète (${lean.deferred?.length})`, lean.deferred);
  const full = Speed.selectForChanged({ cwd: repo, cfg, changed: ['src/openai.mjs'], isTest, lean: false });
  ok(full.targeted && full.files.length === 31, `sans la suite complète a posteriori : toute la clôture d’imports, comme avant (${full.files?.length})`, full.files);
  // The pricing has no direct test: the nearest ones (level 2: openai.test) run, not the requirement tests (level 3).
  const far = Speed.selectForChanged({ cwd: repo, cfg, changed: ['src/core/pricing.mjs'], isTest, lean: true });
  ok(far.targeted && far.files.length === 1 && far.files[0] === 'tests/openai.test.mjs' && /indirectement, niveau 2/.test(far.reasons['tests/openai.test.mjs']), `fichier sans test direct : les plus proches seulement (${far.files?.join(', ')})`, far);
  // A requirement test that imports the file itself IS linked.
  w('tests/req-30.test.mjs', "// Requirement (docs/USER_REQUIREMENTS.md)\nimport test from 'node:test';\nimport { cost } from '../src/openai.mjs';\ntest('screen 30', () => { cost(); });\n");
  const direct = Speed.selectForChanged({ cwd: repo, cfg, changed: ['src/openai.mjs'], isTest, lean: true });
  ok(direct.files.includes('tests/req-30.test.mjs') && direct.requirement.includes('tests/req-30.test.mjs'), 'un test d’exigence qui importe lui-même le fichier est lancé', direct.files);
  g('checkout', '-q', '--', 'tests/req-30.test.mjs');
}

// ---------------------------------------------------------------------------
section('2. Lecteurs : un fichier cité seulement en commentaire n’est pas lu');
{
  const tests = Speed.runnableTests(repo, isTest);
  const readers = Speed.readersOf(tests, Speed.readTexts(repo, tests), ['docs/USER_REQUIREMENTS.md']);
  ok(readers.size === 1 && readers.has('tests/registry.test.mjs'), `seul le test qui lit vraiment le registre (${[...readers.keys()].join(', ')})`, [...readers.keys()]);
  ok(Speed.codeOnly("// see a.md\nconst x = 'http://h/a.md';\n/* b.md */ y();\n# c.md\n * d.md\n").includes("'http://h/a.md'") && !/\bb\.md|c\.md|d\.md|see a\.md/.test(Speed.codeOnly("// see a.md\n/* b.md */ y();\n# c.md\n * d.md\n")), 'commentaires retirés, chaînes gardées');
}

// ---------------------------------------------------------------------------
section('3. Livraison : jamais la suite complète quand elle tourne a posteriori');
{
  // Many real readers of the release files (above citedTestsMax): the whole suite before, the readers now.
  const many = { ...cfg, citedTestsMax: 2 };
  for (let i = 1; i <= 4; i++) w(`tests/ver-${i}.test.mjs`, "import test from 'node:test';\nimport fs from 'node:fs';\ntest('v', () => { fs.readFileSync('CHANGELOG.md', 'utf8'); });\n");
  const changed = ['CHANGELOG.md', 'package.json', 'docs/USER_REQUIREMENTS.md'];
  const before = releaseCheckPlan(repo, many, changed);
  ok(before.length === 1 && before[0].command === 'npm test' && before[0].full, 'sans a posteriori : au-delà du seuil, suite entière (comme avant)', before);
  const lean = releaseCheckPlan(repo, many, changed, { lean: true });
  ok(lean.length === 1 && !lean[0].full && /^node --test /.test(lean[0].command) && lean[0].command.includes('tests/ver-1.test.mjs') && !lean[0].command.includes('req-'), `a posteriori : les lecteurs seulement (${lean[0]?.command})`, lean);
  ok(!lean[0].files.some(f => REQ.includes(f)), 'aucun test d’exigence lancé pour un registre cité en commentaire', lean[0].files);
  const ran = [];
  const r = runReleaseTreeCheck(repo, many, { lean: true, run: (command, full) => { ran.push({ command, full }); return { ok: true, code: 0, out: '' }; } });
  ok(r.ok && ran.length === 1 && !ran[0].full && ran[0].command !== 'npm test', 'le contrôle de l’arbre final ne lance pas npm test', ran);
  // No command can name the readers: deferred, said — never the whole suite.
  const noCmd = { ...many, testCommand: 'make check' };
  const deferredPlan = releaseCheckPlan(repo, noCmd, changed, { lean: true });
  ok(deferredPlan.length === 1 && deferredPlan[0].deferred && !deferredPlan[0].command, 'aucune commande ciblée possible : reporté, jamais la suite entière', deferredPlan);
  const r2 = runReleaseTreeCheck(repo, noCmd, { lean: true, run: () => { throw new Error('ne doit rien lancer'); } });
  ok(r2.ok && !r2.ran && r2.deferred?.length >= 4, 'reporté a posteriori, dit dans le résultat', r2);
  for (let i = 1; i <= 4; i++) fs.rmSync(path.join(repo, `tests/ver-${i}.test.mjs`));
}

// ---------------------------------------------------------------------------
section('4. Délai dépassé sans échec : « suite trop longue / délai dépassé », avec la durée');
{
  const OUT = '✔ the runs are listed (1.2ms)\n✔ package.json version matches the latest CHANGELOG release (1.95ms)\n';
  const text = { bump: 'patch', changelog: '### Fixed\n\n- a fix\n', requirement: '| 2026-11-23 | x | tests/openai.test.mjs |' };
  const d = deliverRelease(repo, { ...cfg, requirements: null }, text, { run: 'p-test', treeCheck: () => ({ ran: true, ok: false, code: null, out: OUT, ms: 25 * 60_000, timedOut: true, leftovers: [], command: 'npm test' }) });
  ok(!d.ok && /arrêtée à son délai après 25 min/.test(d.why) && /délai dépassé/.test(d.why), `le motif de la livraison dit le délai et la durée`, d.why);
  ok(d.test?.timedOut === true && d.test.ms === 25 * 60_000, 'le résultat garde délai et durée pour le diagnostic', d.test);
  ok(JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version === '1.0.0', 'version remise comme avant');
  for (const input of [
    { limit: 'criteria', step: { id: 'livrer', label: 'livraison' }, why: d.why, testOutput: OUT, test: d.test, codeDelivery: { red: true, from: '1.0.0', to: '1.0.1' } },
    { limit: 'criteria', step: { id: 'livrer', label: 'livraison' }, why: d.why, testOutput: OUT }, // without the run's record: read from the reason
  ]) {
    const dg = diagnosePause(input);
    ok(dg.kind === 'suite_timeout' && /Suite trop longue \/ délai dépassé/.test(dg.cause) && /après 25 min/.test(dg.cause), `diagnostic : délai dépassé avec la durée (${dg.kind})`, dg.cause);
    ok(dg.kind !== 'no_failure' && !/sans nommer aucun test/.test(dg.cause), 'jamais « échec sans test nommé »', dg.cause);
  }
}

// ---------------------------------------------------------------------------
section('5. Une seule vérification lourde à la fois par projet');
{
  const dir = path.join(tmp, 'locks');
  const prevDir = process.env.ORCH_SUITE_LOCK_DIR, prevHeld = process.env.ORCH_SUITE_LOCK_HELD;
  process.env.ORCH_SUITE_LOCK_DIR = dir; delete process.env.ORCH_SUITE_LOCK_HELD;
  const first = acquireSuiteLock({ dir, project: 'proj-x', who: 'première', full: false });
  const childCode = `import { acquireSuiteLock } from ${JSON.stringify(new URL('./suite-lock.mjs', import.meta.url).href)};
const t0 = Date.now(); const l = acquireSuiteLock({ dir: ${JSON.stringify(dir)}, project: 'proj-x', who: 'seconde', full: false, pollMs: 100 });
console.log(JSON.stringify({ waited: Date.now() - t0 })); l.release();`;
  const env = { ...process.env };
  delete env.ORCH_SUITE_LOCK_HELD;
  const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], { env, cwd: HERE });
  let out = '';
  child.stdout.on('data', (b) => { out += b; });
  await new Promise(r => setTimeout(r, 1500));
  first.release();
  await new Promise(r => child.on('close', r));
  const waited = (() => { try { return JSON.parse(out.trim().split('\n').pop()).waited; } catch { return -1; } })();
  ok(waited >= 1000, `la seconde vérification (ciblée comprise) attend son tour (${waited} ms)`, out);
  if (prevDir === undefined) delete process.env.ORCH_SUITE_LOCK_DIR; else process.env.ORCH_SUITE_LOCK_DIR = prevDir;
  if (prevHeld !== undefined) process.env.ORCH_SUITE_LOCK_HELD = prevHeld;
}

// ---------------------------------------------------------------------------
section('6. Livraison ordinaire : les fichiers de tenue ne font jamais lancer la zone entière');
{
  // Replay of run p-20261127T085653-7aa0d6: a small code change + version bump + CHANGELOG entry +
  // requirement line. 127 suites « read » those files because they write a fixture of that name in
  // their temporary project, read that fixture, set it as a config value or quote it.
  w('src/names.mjs', 'export const clean = (s) => s.trim();\n');
  w('tests/names.test.mjs', "import test from 'node:test';\nimport { clean } from '../src/names.mjs';\ntest('clean', () => { clean(' a '); });\n");
  const NOISE = [];
  const kinds = [
    "fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\\n');\nfs.writeFileSync(path.join(P, 'package.json'), '{}');",
    "const version = () => JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8')).version;\nversion();",
    "const cfg = { versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' };",
    "const files = ['package.json', 'CHANGELOG.md'];\nif (!files.includes('docs/USER_REQUIREMENTS.md')) files.push('x');",
    "fs.readFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), 'utf8');",
    "const msg = 'the CHANGELOG.md and package.json of the project';",
  ];
  for (let i = 1; i <= 30; i++) {
    const f = `tests/noise-${String(i).padStart(2, '0')}.test.mjs`;
    NOISE.push(f);
    w(f, `import test from 'node:test';\nimport fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\ntest('fixture ${i}', () => {\nconst P = fs.mkdtempSync(path.join(os.tmpdir(), 'n-'));\n${kinds[i % kinds.length]}\n});\n`);
  }
  // Real checkers of the upkeep files, beside version.test / registry.test: anchored at the root, through a constant.
  w('tests/root-registry.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\nimport path from 'node:path';\nconst ROOT = process.cwd();\ntest('registry', () => { fs.readFileSync(path.join(ROOT, 'docs', 'USER_REQUIREMENTS.md'), 'utf8'); });\n");
  w('tests/const-changelog.test.mjs', "import test from 'node:test';\nimport fs from 'node:fs';\nconst CL = 'CHANGELOG.md';\ntest('changelog', () => { fs.readFileSync(CL, 'utf8'); });\n");
  g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'noise');
  const REAL = ['tests/const-changelog.test.mjs', 'tests/registry.test.mjs', 'tests/root-registry.test.mjs', 'tests/version.test.mjs'];
  const changed = ['src/names.mjs', 'package.json', 'CHANGELOG.md', 'docs/USER_REQUIREMENTS.md'];
  for (const lean of [true, false]) {
    const sel = Speed.selectForChanged({ cwd: repo, cfg, changed, isTest, lean });
    ok(sel.targeted && !/suite entière/.test(sel.why || ''), `${lean ? 'a posteriori' : 'sans a posteriori'} : sélection ciblée, pas la zone entière`, sel.why || sel);
    ok(sel.targeted && JSON.stringify(sel.files) === JSON.stringify(['tests/names.test.mjs', ...REAL].sort()), `le test du code + les seuls vrais lecteurs des fichiers de tenue (${sel.files?.length})`, sel.files);
    ok(!(sel.files || []).some(f => NOISE.includes(f)), 'aucune suite qui ne fait que créer, citer ou configurer un fichier de ce nom', (sel.files || []).filter(f => NOISE.includes(f)));
  }
  const plan = releaseCheckPlan(repo, cfg, ['CHANGELOG.md', 'package.json', 'docs/USER_REQUIREMENTS.md'], { lean: true });
  ok(plan.length === 1 && !plan[0].full && JSON.stringify(plan[0].files) === JSON.stringify(REAL), `contrôle de livraison : les ${REAL.length} vrais lecteurs seulement (${plan[0]?.files?.length})`, plan);
  const strictPlan = releaseCheckPlan(repo, cfg, ['CHANGELOG.md', 'package.json', 'docs/USER_REQUIREMENTS.md']);
  ok(strictPlan.length === 1 && !strictPlan[0].full, 'même sans a posteriori : jamais la suite entière à cause de ces fichiers', strictPlan);
  // The rule itself, case by case.
  const R = Speed.readsProjectFile;
  ok(R("fs.readFileSync('CHANGELOG.md', 'utf8')", 'CHANGELOG.md') && R("fs.readFileSync(new URL('../docs/USER_REQUIREMENTS.md', import.meta.url))", 'docs/USER_REQUIREMENTS.md')
    && R("read(path.join(ROOT, 'docs', 'USER_REQUIREMENTS.md'))", 'docs/USER_REQUIREMENTS.md') && R("path.join(HERE, '..', 'package.json')", 'package.json')
    && R('changelog = (ROOT / "CHANGELOG.md").read_text()', 'CHANGELOG.md') && R('with open("CHANGELOG.md") as f:', 'CHANGELOG.md'), 'lectures réelles reconnues (JS, Python)');
  ok(!R("fs.writeFileSync(path.join(P, 'CHANGELOG.md'), x)", 'CHANGELOG.md') && !R("fs.readFileSync(path.join(dir, 'package.json'))", 'package.json')
    && !R("const cfg = { changelog: 'CHANGELOG.md' }", 'CHANGELOG.md') && !R("files.includes('package.json')", 'package.json')
    && !R("w('CHANGELOG.md', '# c')", 'CHANGELOG.md') && !R("read(path.join(ROOT, 'templates', 'docs', 'USER_REQUIREMENTS.md'))", 'docs/USER_REQUIREMENTS.md')
    && !R("test('reads package.json', () => {})", 'package.json') && !R("(tmp_path / 'CHANGELOG.md').write_text('x')", 'CHANGELOG.md'), 'simples mentions écartées (fixture, config, liste, titre, autre dossier)');
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
