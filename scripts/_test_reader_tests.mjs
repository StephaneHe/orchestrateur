#!/usr/bin/env node
// ============================================================================
// scripts/_test_reader_tests.mjs — a test that reads a module's output is never
// lost again: targeted selection, direct delivery, production check (0.223.0)
// ============================================================================
//
// Chef's task (2026-11-28), after the user's question « avec ce qui est déjà dans
// la queue et va passer en prod, ça n'arrivera plus n'est-ce pas ? » (v0.222.0
// refused: `_test_parallel_suites.mjs` stale since the new report format, not
// seen before the production check). Protected:
//   1. selection (regression-targets.mjs readerLinks): a suite that checks the
//      text of a changed module is a READER: kept above the cap of covering
//      suites and against the coverage-map refinement; one that declares
//      `// reads-output-of: <module>` is kept even when the changed line is not
//      the one it checks; a change elsewhere leaves it to the cap as before;
//      `_test_parallel_suites.mjs` is attached to scripts/regression.mjs;
//   2. direct delivery (delivery-stale-review.mjs, verify-job.mjs --commit): the
//      review of the pipelines (same case dev.relecture-tests, Sonnet when
//      empty, read-only tools, same instructions) then the program's trial of
//      the listed tests and the readers; red ⇒ the verification stops red,
//      the command is never run, nothing is committed, the wake names the tests;
//      green ⇒ the verification and the commit go on;
//   3. production check: the exact scenario — report format changed, reader
//      never attached by hand — is RED before production: the release run's
//      selection (--no-full --no-cap) plays the reader, and the reader really
//      fails; with the reuse of earlier verifications (verified-reuse.mjs, when
//      present) a green result of the reader on the old content is never reused.
//
//   node scripts/_test_reader_tests.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as RT from './regression-targets.mjs';
import * as DR from './delivery-stale-review.mjs';
import * as Stale from './stale-tests.mjs';
import * as V from './verify-job.mjs';
import { releaseArgs } from './release-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (t) => console.log(`\n── ${t}`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-readers-'));
process.env.ORCH_SUITE_LOCK_DIR = path.join(TMP, 'locks');
const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', windowsHide: true });
const write = (repo, f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };

// The scenario of v0.222.0, in a small repository: a module writes a report entry; a reader
// checks that entry in the module's source; many suites import the module (the cap applies).
const OLD_LINE = "  record('suite', name, status, `${tail} (${seconds} s)`, output ? { output } : null);";
const NEW_LINE = "  record('suite', name, status, `${tail} (${seconds} s)`, Object.keys(extra).length ? extra : null);";
const writer = (line, other = 'one') => `export const OTHER = '${other}';\nexport function record(...a) { return a; }\nexport function entry(name, status, tail, seconds, output) {\n  const extra = output ? { output } : {};\n  return${line}\n}\n`;
// The project's targeted test command (delivery trial): runs each given suite with node, TAP output.
const RUN_FILES = [
  "import path from 'node:path';",
  "import { spawnSync } from 'node:child_process';",
  'const files = process.argv.slice(2);',
  'let bad = 0;',
  "console.log('TAP version 13');",
  'files.forEach((f, i) => {',
  "  const r = spawnSync(process.execPath, [f], { encoding: 'utf8' });",
  '  if (r.status === 0) { console.log(`ok ${i + 1} - ${f}`); return; }',
  '  bad++;',
  "  console.log(`not ok ${i + 1} - ${f}\\n  ---\\n  location: '${path.resolve(f)}:1:1'\\n  ...`);",
  '});',
  'console.log(`1..${files.length}\\n# tests ${files.length}\\n# pass ${files.length - bad}\\n# fail ${bad}`);',
  'process.exit(bad ? 1 : 0);',
  ''].join('\n');
const READER = `import fs from 'node:fs';\nconst src = fs.readFileSync(new URL('./report-writer.mjs', import.meta.url), 'utf8');\n` +
  "const good = /record\\('suite', name, status, `\\$\\{tail\\} \\(\\$\\{seconds\\} s\\)`, output \\? \\{ output \\} : null\\)/.test(src);\n" +
  "console.log(good ? '  ✓ entrée du rapport inchangée' : '  ✗ entrée du rapport inchangée');\nprocess.exit(good ? 0 : 1);\n";
const DECLARED = `// reads-output-of: scripts/report-writer.mjs\nimport { OTHER } from './report-writer.mjs';\nprocess.exit(OTHER ? 0 : 1);\n`;
const COVERING = 20;

function makeRepo(name) {
  const repo = path.join(TMP, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, 'scripts/report-writer.mjs', writer(OLD_LINE));
  write(repo, 'scripts/_test_report_reader.mjs', READER);
  write(repo, 'scripts/_test_writer_declared.mjs', DECLARED);
  for (let i = 0; i < COVERING; i++) write(repo, `scripts/_test_cov_${String(i).padStart(2, '0')}.mjs`, `import { entry } from './report-writer.mjs';\nprocess.exit(entry('a', 'OK', 't', 1, null) ? 0 : 1);\n`);
  // The project's targeted test command (delivery trial): runs each given suite with node.
  write(repo, 'run-files.mjs', RUN_FILES);
  write(repo, '.orchestrateur/pipeline.json', JSON.stringify({ testCommand: 'node run-files.mjs scripts/_test_report_reader.mjs', targetedTestCommand: 'node run-files.mjs {files}', testGlobs: ['scripts/_test_*.mjs'] }, null, 2));
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'v1');
  return repo;
}
const noRefine = ({ links }) => ({ used: true, dropped: [...links.keys()].map(t => ({ test: t, reason: 'carte : n’exécute aucune ligne modifiée' })), files: [], map: { at: 'x' } });
const pick = (sel, f) => sel.suites.find(s => s.file === f);

try {
  section('1. Sélection ciblée : un test lecteur du texte modifié est retenu (plafond et carte de couverture)');
  const repo = makeRepo('sel');
  write(repo, 'scripts/report-writer.mjs', writer(NEW_LINE));
  const changed = RT.changedFiles(repo);
  const sel = RT.selectTargets(repo, changed, { noFull: true, refine: noRefine });
  const reader = pick(sel, '_test_report_reader.mjs');
  ok(!!reader && reader.reasons.some(r => r.startsWith('vérifie le texte modifié de scripts/report-writer.mjs')), 'le lecteur du format modifié est choisi, raison « vérifie le texte modifié »', sel.suites);
  ok(!(sel.dropped || []).some(d => d.file === '_test_report_reader.mjs'), `jamais écarté, ni par le plafond (${RT.MAX_COVERING_SUITES}) ni par la carte de couverture`, sel.dropped);
  ok((sel.dropped || []).filter(d => /^_test_cov_/.test(d.file)).length >= COVERING - RT.MAX_COVERING_SUITES, 'le plafond s’applique bien aux autres suites couvrantes (le scénario de 0.222.0)', sel.dropped?.length);
  ok(pick(sel, '_test_writer_declared.mjs')?.reasons.some(r => r.startsWith('lit la sortie de scripts/report-writer.mjs')), 'une suite qui déclare « reads-output-of » est retenue', pick(sel, '_test_writer_declared.mjs'));

  // Contrast: a change elsewhere in the module is not read by the reader: the cap treats it as before.
  const repo2 = makeRepo('sel-other');
  write(repo2, 'scripts/report-writer.mjs', writer(OLD_LINE, 'two-and-more-characters'));
  const sel2 = RT.selectTargets(repo2, RT.changedFiles(repo2), { noFull: true, refine: noRefine });
  ok(!pick(sel2, '_test_report_reader.mjs') && (sel2.dropped || []).some(d => d.file === '_test_report_reader.mjs'), 'changement d’une autre ligne : le lecteur reste soumis au plafond (pas de sélection en trop)', sel2.suites.map(s => s.file));
  ok(!!pick(sel2, '_test_writer_declared.mjs'), 'la suite déclarée est retenue quelle que soit la ligne changée', sel2.suites.map(s => s.file));

  ok(RT.checkedFragment("ok(/record\\('suite', name, status, x/.test(src));", ["  record('suite', name, status, `${tail}`, extra);"]) !== null, 'fragment : échappements des motifs retirés avant la comparaison');
  ok(RT.checkedFragment("ok(s.includes('; } catch { return false; } })'));", ['  try { a(); } catch { return false; } })();']) === null, 'fragment fait de mots-clés et de ponctuation : ignoré');
  ok(RT.checkedFragment("const x = { type: 'notification', subtype: 'musician_done' };", ["{ type: 'notification', subtype: 'musician_done' }"]) === null, 'un fragment hors ligne de vérification (simple code) ne compte pas');
  ok(JSON.stringify(RT.declaredReaders('// reads-output-of: scripts/a.mjs, scripts/b.mjs\n')) === JSON.stringify(['scripts/a.mjs', 'scripts/b.mjs']), 'déclaration : plusieurs modules séparés par des virgules');

  section('1b. Le test périmé de v0.222.0 est rattaché à regression.mjs');
  const ps = fs.readFileSync(path.join(HERE, '_test_parallel_suites.mjs'), 'utf8');
  ok(RT.declaredReaders(ps).includes('scripts/regression.mjs'), '_test_parallel_suites.mjs déclare « reads-output-of: scripts/regression.mjs »');
  const real = RT.selectTargets(ROOT, ['scripts/regression.mjs'], { since: 'HEAD', noFull: true, refine: null });
  ok(pick(real, '_test_parallel_suites.mjs')?.reasons.some(r => r.startsWith('lit la sortie de scripts/regression.mjs')), 'un changement de regression.mjs choisit _test_parallel_suites.mjs comme lecteur, hors plafond', pick(real, '_test_parallel_suites.mjs'));

  section('3. Contrôle de mise en prod : format changé + lecteur non rattaché à la main ⇒ ROUGE avant la prod');
  const args = releaseArgs({ since: 'abc', out: 'x.json' });
  ok(args.includes('--no-full') && args.includes('--no-cap'), 'la non-régression de mise en prod tourne sans plafond (--no-cap), sans repli complet (--no-full)', args.join(' '));
  const rel = RT.selectTargets(repo, changed, { noFull: true, cap: false, refine: null, since: 'HEAD' });
  ok(!!pick(rel, '_test_report_reader.mjs'), 'la sélection de la mise en prod joue le lecteur', rel.suites.map(s => s.file));
  const run = spawnSync(process.execPath, [path.join(repo, 'scripts', '_test_report_reader.mjs')], { encoding: 'utf8', windowsHide: true });
  ok(run.status !== 0 && /✗ entrée du rapport inchangée/.test(run.stdout), 'le lecteur joué sur le nouveau format est ROUGE : la mise en prod est refusée', run.stdout + run.stderr);
  // Reuse of earlier verifications (the production check's speed-up): a green result of the
  // reader on the OLD content must never be reused once the format changed.
  const reusePath = path.join(HERE, 'verified-reuse.mjs');
  if (fs.existsSync(reusePath)) {
    const VR = await import(pathToFileURL(reusePath).href);
    const oldTree = git(repo, 'rev-parse', 'HEAD^{tree}').stdout.trim();
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'v2 format');
    const newTree = git(repo, 'rev-parse', 'HEAD^{tree}').stdout.trim();
    const files = RT.repoFiles(repo);
    const graph = RT.referenceGraph(repo, files);
    const id = 'suite:_test_report_reader.mjs';
    const source = { tree: oldTree, at: '2026-11-28T08:00:00Z', labels: ['livraison'], ok: new Set([id, 'suite:_test_cov_00.mjs']), ko: new Set() };
    const plan = VR.planReuse({ candidates: [id, 'suite:_test_cov_00.mjs'], sources: [source], concernedOf: (s) => VR.concernedSince(repo, { from: s.tree, to: newTree, files, graph }) });
    ok(!plan.reused.has(id), 'réutilisation : le vert du lecteur sur l’ancien format n’est PAS réutilisé, il est rejoué', [...plan.reused.keys()]);
  } else {
    console.log('  · verified-reuse.mjs absent de cet état du code : la réutilisation est vérifiée dès son intégration');
  }

  section('2. Livraison d’une tâche directe : relecture des tests, puis essai par le programme');
  ok(Stale.REVIEW_SLOT === 'dev.relecture-tests', 'même case de la page Models que l’étape des pipelines');
  const eng = fs.readFileSync(path.join(HERE, 'pipeline-engine.mjs'), 'utf8');
  ok(/L\.push\(Stale\.REVIEW_ROLE\)/.test(eng) && /UNIQUEMENT ce JSON : \$\{Stale\.REVIEW_JSON\}/.test(eng), 'mêmes consignes que l’étape relecture-tests du moteur (texte partagé)');
  const { resolveCase } = await import('./pipeline-engine.mjs');
  ok(DR.reviewModel({ assignments: {} }, resolveCase).model === Stale.REVIEW_MODEL, 'case vide : Sonnet, comme l’étape du pipeline');
  ok(DR.reviewModel({ assignments: { 'dev.relecture-tests': { provider: 'anthropic', model: 'claude-opus-5-5' } } }, resolveCase).model === 'claude-opus-5-5', 'case remplie : son modèle');

  const d = makeRepo('delivery');
  write(d, 'scripts/report-writer.mjs', writer(NEW_LINE));
  const prompts = [];
  const review = (o) => { prompts.push(o); return { ok: true, text: JSON.stringify({ invalides: [{ test: 'scripts/_test_cov_03.mjs', raison: 'forme de l’entrée changée' }] }) }; };
  const model = { slot: 'dev.relecture-tests', model: 'claude-sonnet-5-5', provider: 'claude', source: 'step-default' };
  const sr = DR.deliveryStaleReview({ cwd: d, model, jobId: 'v-x' }, { review });
  ok(prompts.length === 1 && prompts[0].model === 'claude-sonnet-5-5' && prompts[0].prompt.includes(Stale.REVIEW_ROLE) && prompts[0].prompt.includes(NEW_LINE.trim()), 'relecture IA appelée une fois, consignes de l’étape et diff dans le message', prompts[0]?.prompt?.slice(0, 400));
  ok(prompts[0]?.prompt.includes('scripts/_test_report_reader.mjs : vérifie le texte modifié'), 'le message nomme les lecteurs détectés par le programme');
  ok(sr.trial && sr.trial.files.includes('scripts/_test_report_reader.mjs') && sr.trial.files.includes('scripts/_test_cov_03.mjs'), 'essai : les tests signalés ET les lecteurs', sr.trial?.files);
  ok(sr.trial && !sr.trial.ok && sr.trial.failing.includes('scripts/_test_report_reader.mjs'), 'essai ROUGE, le lecteur périmé nommé', sr.trial && { ok: sr.trial.ok, failing: sr.trial.failing, out: sr.trial.out.slice(-400) });
  const bad = DR.deliveryStaleReview({ cwd: d, model }, { review: () => ({ ok: false, why: 'limite atteinte' }) });
  ok(bad.reviewWhy === 'limite atteinte' && bad.trial && !bad.trial.ok, 'relecture IA impossible : dit, et l’essai des lecteurs a lieu quand même', bad.lines);

  // Through verify-job: the real runner, with the delivery's review on the real project copy.
  const vroot = path.join(TMP, 'orch');
  fs.mkdirSync(path.join(vroot, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(vroot, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [{ name: 'demo', path: d }] }));
  const ran = [], commits = [], wakes = [];
  const deps = (extra = {}) => ({ lock: (fn) => fn({}), fingerprint: () => 'fp', refreshList: () => {}, pausedCheck: () => null, reviewModel: model,
    staleReview: (o) => DR.deliveryStaleReview(o, { review: () => ({ ok: true, text: '{"invalides": []}' }) }),
    runCommand: (o) => { ran.push(o.command); return { ok: true, code: 0, ms: 1, out: 'vert' }; },
    commit: (job) => { commits.push(job.id); return { ok: true, sha: 'abc1234' }; },
    wake: async (_r, job) => { wakes.push(job); return { ok: true, how: 'test' }; }, ...extra });
  const l1 = V.launchJob(vroot, { project: 'demo', label: 'livraison', command: 'node regression --targeted', commit: 'feat: x', wake: 'musician', timeoutMin: 5 }, { start: () => ({ ok: true }), fingerprint: () => 'fp' });
  await V.runJob(vroot, l1.job.id, deps());
  const j1 = V.readJob(vroot, l1.job.id);
  ok(j1.outcome === 'ko' && !ran.length && !commits.length, 'verify-job --commit : lecteur rouge à l’essai ⇒ vérification ROUGE, commande non lancée, rien commité', { outcome: j1.outcome, ran, commits });
  ok(j1.staleReview?.trial?.failing?.includes('scripts/_test_report_reader.mjs') && /ROUGES à l’essai avant la vérification : scripts\/_test_report_reader\.mjs/.test(V.wakeText(j1)), 'le réveil nomme le test à corriger', V.wakeText(j1));
  // The musician fixes the reader: the review passes, the verification and the commit go on.
  write(d, 'scripts/_test_report_reader.mjs', READER.replace("output \\? \\{ output \\} : null", 'Object\\.keys\\(extra\\)\\.length \\? extra : null'));
  const fixed = spawnSync(process.execPath, [path.join(d, 'scripts', '_test_report_reader.mjs')], { encoding: 'utf8' });
  ok(fixed.status === 0, 'lecteur corrigé au nouveau format : vert', fixed.stdout);
  const l2 = V.launchJob(vroot, { project: 'demo', label: 'livraison', command: 'node regression --targeted', commit: 'feat: x', wake: 'musician', timeoutMin: 5 }, { start: () => ({ ok: true }), fingerprint: () => 'fp' });
  await V.runJob(vroot, l2.job.id, deps());
  const j2 = V.readJob(vroot, l2.job.id);
  ok(j2.outcome === 'ok' && ran.length === 1 && commits.length === 1 && j2.staleReview?.trial?.ok === true, 'essai vert ⇒ la vérification et le commit continuent', { outcome: j2.outcome, ran, commits, sr: j2.staleReview });
  ok(fs.readFileSync(j2.logFile, 'utf8').startsWith('=== Relecture des tests avant la vérification de livraison'), 'la sortie de la vérification commence par le bilan de la relecture');
  // A verification without --commit (not a delivery) gets no review.
  let reviewed = 0;
  const l3 = V.launchJob(vroot, { project: 'demo', label: 'essai', command: 'node x', commit: null, wake: 'none', timeoutMin: 5 }, { start: () => ({ ok: true }), fingerprint: () => 'fp' });
  await V.runJob(vroot, l3.job.id, deps({ staleReview: () => { reviewed++; return { ran: false, listed: [], readers: [], trial: null, lines: [] }; } }));
  ok(reviewed === 0, 'une vérification sans --commit (pas une livraison) n’a pas de relecture');

  // The real call: read-only tools, isolated, the prompt through stdin, never ANTHROPIC_API_KEY.
  const fake = path.join(TMP, 'fake-claude.mjs');
  const rec = path.join(TMP, 'fake-claude.json');
  fs.writeFileSync(fake, `import fs from 'node:fs';\nlet input = '';\nprocess.stdin.on('data', c => { input += c; });\nprocess.stdin.on('end', () => { fs.writeFileSync(${JSON.stringify(rec)}, JSON.stringify({ argv: process.argv.slice(2), input, key: process.env.ANTHROPIC_API_KEY || null, cwd: process.cwd() })); console.log(JSON.stringify({ type: 'result', result: '{"invalides": []}' })); });\n`);
  const cr = DR.claudeReview({ cwd: d, prompt: 'P'.repeat(40_000), model: 'claude-sonnet-5-5', env: { ...process.env, CLAUDE_BIN: fake, ANTHROPIC_API_KEY: 'sk-test' } });
  const got = JSON.parse(fs.readFileSync(rec, 'utf8'));
  const argOf = (k) => got.argv[got.argv.indexOf(k) + 1];
  ok(cr.ok && Stale.parseReview(cr.text)?.length === 0, 'réponse lue dans l’événement result', cr);
  ok(argOf('--allowed-tools') === 'Read,Grep,Glob' && /Edit/.test(argOf('--disallowed-tools')) && /Write/.test(argOf('--disallowed-tools')) && /Bash/.test(argOf('--disallowed-tools')), 'outils en lecture seule (Read, Grep, Glob ; Edit, Write, Bash refusés)', got.argv);
  ok(got.argv.includes('--strict-mcp-config') && argOf('--setting-sources') === 'project,local' && argOf('--model') === 'claude-sonnet-5-5', 'isolé comme les autres appels (sources de réglages, MCP strict), modèle de la case');
  ok(got.input.length === 40_000 && got.key === null && path.resolve(got.cwd).toLowerCase() === path.resolve(d).toLowerCase(), 'message par l’entrée standard, sans ANTHROPIC_API_KEY, dans la copie du projet');
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* temp */ }
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
