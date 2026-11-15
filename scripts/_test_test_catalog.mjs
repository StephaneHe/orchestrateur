#!/usr/bin/env node
// ============================================================================
// scripts/_test_test_catalog.mjs — every project's list of non-regression tests,
// each with the feature it protects, kept up to date at every delivery (0.181.0)
// ============================================================================
// User request (2026-11-15, verbatim): « Fable 5.2 a fait une liste des tests de
// non regression de orchestrateur et en a enlevé certains. Je veux une liste des
// tests de non regressions qui contient une description de la fonctionalité
// testée. Fais en une page web temporaire. En parallèle, chaque projet doit avoir
// cette liste disponible quelque part »
//
// Protected (permanent requirement test):
//   1. descriptions are read, never invented: CLAUDE.md « Recette » section,
//      header of the test file, request of the register, test case names,
//      otherwise « à décrire »;
//   2. this orchestrator: every suite, HTTP and browser journey is listed, with
//      the register lines that cite it; the list is deterministic;
//   3. any project (temporary git repo): test files found by name or declared
//      cases, helpers ignored;
//   4. docs/TESTS.md: created on demand, refreshed only when it differs, never
//      under a test root unless asked;
//   5. kept up to date at every delivery: the program's Livrer (deliverRelease)
//      puts it in the release commit; an ordinary turn that moved HEAD commits
//      it alone (armTurnRefresh, armed by dispatch.mjs); the lane release
//      refreshes it before its commit.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  headerOf, caseNamesOf, parseRegistry, claudeHeadings, describeTest, buildCatalog, renderMarkdown, renderHtml,
  refreshTestList, armTurnRefresh, isTestFile, journeysOf, TEST_LIST_FILE, TO_DESCRIBE,
} from './test-catalog.mjs';
import { deliverRelease } from './code-delivery.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-testcatalog-'));
delete process.env.DISPATCH_ROOT_FOR_TESTS;
delete process.env.ORCH_TEST_LIST;

const repo = (name) => {
  const R = path.join(T, name);
  fs.mkdirSync(R, { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: R, encoding: 'utf8' });
  return { R, g, put: (rel, text) => { fs.mkdirSync(path.dirname(path.join(R, rel)), { recursive: true }); fs.writeFileSync(path.join(R, rel), text); } };
};

try {
  // -------------------------------------------------------------------------
  section('1. Descriptions lues, jamais inventées (unitaire)');
  {
    const h = headerOf('#!/usr/bin/env node\n// ====\n// scripts/_test_x.mjs — la file survit au redémarrage (0.24.0)\n// ====\n//\n// Détail : relu depuis le disque.\nimport x from "y";\n', '_test_x.mjs');
    ok(h?.title === 'la file survit au redémarrage (0.24.0)', `en-tête JS : titre après le nom du fichier (${h?.title})`);
    ok(headerOf('"""Calcul de la TVA sur une facture.\n\nDétails."""\nimport x\n', 'test_tva.py')?.title === 'Calcul de la TVA sur une facture.', 'docstring Python');
    ok(headerOf('package a\n\nimport b\n\n/** Le lecteur reprend où il s’était arrêté. */\nclass PlayerTest {\n', 'PlayerTest.kt')?.title === 'Le lecteur reprend où il s’était arrêté.', 'KDoc Kotlin après les imports');
    ok(headerOf('import x from "y";\ntest("a", () => {});\n', 'a.test.js') === null, 'aucun commentaire : pas d’en-tête');
    ok(caseNamesOf("test('additionne deux nombres', () => {});\nit(\"refuse un texte\", () => {});", 'a.test.js').join('|') === 'additionne deux nombres|refuse un texte', 'cas JS : test() et it()');
    ok(caseNamesOf('def test_total_ttc():\n  pass\n', 'test_t.py')[0] === 'total ttc', 'cas Python');
    ok(caseNamesOf('@Test\nfun keepsPosition() {}\n@Test fun `reprend la lecture`() {}', 'X.kt').length === 2, 'cas Kotlin (@Test et nom entre accents graves)');
    const rows = parseRegistry('| Date | Demande | Test associé | Depuis |\n|---|---|---|---|\n| 2026-10-01 | « garde la file » | `suite:_test_q.mjs` `http:queue` | 0.24.0 |\n| 2026-10-02 | sans test | — | 0.25.0 |\n');
    ok(rows.length === 1 && rows[0].line === 3 && rows[0].refs.join(' ') === 'suite:_test_q.mjs http:queue', `registre : ligne, références (${JSON.stringify(rows)})`);
    const heads = claudeHeadings('## Section A\n\nMention de `_test_q.mjs` en passant.\n\n## File par musicien\n\n- Recettes : `_test_q.mjs`, HTTP `queue`.\n', ['_test_q.mjs']);
    ok(heads.get('_test_q.mjs') === 'File par musicien', 'CLAUDE.md : la section dont la « Recette » cite le test prime sur une simple mention');
    ok(describeTest({ stage: 'file', name: 'x.test.js' }).description === TO_DESCRIBE, '« à décrire » quand ni en-tête, ni registre, ni cas, ni section');
    ok(describeTest({ stage: 'file', name: 'x.test.js', cases: ['a', 'b'] }).source === 'noms des cas de test', 'sinon les noms des cas de test');
    ok(describeTest({ stage: 'file', name: 'x', cases: ['a'] }, { reqs: rows }).source === 'registre des exigences', 'la demande du registre passe avant les noms de cas');
    ok(isTestFile('tests/helpers.js', 'export const x = 1;') === false && isTestFile('tests/sum.test.js', '') === true, 'un fichier d’aide sous tests/ n’est pas un test, *.test.js oui');
  }

  // -------------------------------------------------------------------------
  section('2. Cet orchestrateur : suites, parcours HTTP et navigateur, registre');
  {
    const cat = buildCatalog(ROOT);
    const g = Object.fromEntries(cat.groups.map(x => [x.key, x.tests]));
    const suites = fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => /^_test_.*\.mjs$/.test(f));
    ok(g.suite?.length === suites.length && suites.every(f => g.suite.some(t => t.name === f)), `chaque suite listée (${g.suite?.length}/${suites.length})`);
    const http = journeysOf(fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8'), 'http');
    ok(http.length >= 70 && g.http?.length === http.length && http.some(j => j.id === 'project-tests'), `parcours HTTP listés avec leur libellé (${g.http?.length})`);
    ok((g.navigateur?.length || 0) >= 100 && g.navigateur.some(t => t.name === 'project-tests-tab') && g.navigateur.some(t => /^projets-/.test(t.name)), `parcours navigateur listés, ids calculés compris (${g.navigateur?.length})`);
    const self = g.suite.find(t => t.name === '_test_test_catalog.mjs');
    ok(self && self.reqs.some(r => /Fable 5\.2 a fait une liste/.test(r.request)), 'cette suite est reliée à sa ligne du registre');
    ok(g.http.find(t => t.name === 'question')?.reqs.length > 0 && g.navigateur.find(t => t.name === 'resolve')?.reqs.length > 0, 'http:question et nav:resolve reliés au registre');
    ok(g.suite.find(t => t.name === '_test_phase2.mjs')?.excluded, 'une suite exclue de la non-régression est dite exclue');
    ok(cat.toDescribe === 0, `aucune description manquante pour l’orchestrateur (${cat.toDescribe})`);
    const md = renderMarkdown(cat);
    ok(md === renderMarkdown(buildCatalog(ROOT)) && !/\d{4}-\d{2}-\d{2}T|Dernier résultat/.test(md.split('\n').slice(0, 6).join('\n')), 'docs/TESTS.md déterministe : ni date de génération ni résultat');
    const html = renderHtml(buildCatalog(ROOT, { results: new Map([['suite:_test_test_catalog.mjs', { status: 'OK', at: 1, detail: '' }]]) }), { extra: { removed: [{ name: '_test_old.mjs', why: 'copie du code' }], pending: [{ name: '_test_p.mjs', why: 'à décider' }] } });
    ok(/Tests retirés/.test(html) && /En attente de votre décision/.test(html) && /✅ vert/.test(html) && /<meta name="viewport"/.test(html), 'page HTML : retirés, en attente, dernier résultat, lisible sur téléphone');
  }

  // -------------------------------------------------------------------------
  section('3. Un projet quelconque : fichiers de test par nom ou par cas déclarés');
  const P = repo('appli');
  {
    P.put('package.json', '{"name":"appli","version":"1.0.0","scripts":{"test":"node --test"}}\n');
    P.put('CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-11-01\n- début\n');
    P.put('tests/sum.test.mjs', '// Additions de la caisse : le total suit chaque article.\nimport test from "node:test";\ntest("ajoute", () => {});\n');
    P.put('tests/helpers.mjs', 'export const x = 1;\n');
    P.put('tests/test_tva.py', 'def test_ttc():\n    assert True\n');
    P.put('tests/test_vide.py', 'import os\n');
    P.put('docs/USER_REQUIREMENTS.md', '| Date | Demande | Test associé | Depuis |\n|---|---|---|---|\n| 2026-11-01 | « la TVA doit être juste » | `tests/test_tva.py` | 1.0.0 |\n');
    P.put('node_modules/x/a.test.js', 'test("x", () => {});\n');
    P.g('init', '-q'); P.g('add', '-A'); P.g('commit', '-q', '-m', 'init');
    const cat = buildCatalog(P.R);
    const all = cat.groups.flatMap(x => x.tests);
    const by = (n) => all.find(t => t.name === n);
    ok(all.length === 3 && !by('helpers.mjs') && !all.some(t => /node_modules/.test(t.file)), `3 tests, aide et dépendances ignorées (${all.map(t => t.file).join(', ')})`);
    ok(by('sum.test.mjs')?.description === 'Additions de la caisse : le total suit chaque article.', 'description tirée de l’en-tête');
    ok(by('test_tva.py')?.reqs[0]?.line === 3 && /TVA doit être juste/.test(by('test_tva.py').description), 'sans en-tête : la demande du registre, avec sa ligne');
    ok(by('test_vide.py')?.description === TO_DESCRIBE && cat.toDescribe === 1, 'rien à lire : « à décrire »');
  }

  // -------------------------------------------------------------------------
  section('4. docs/TESTS.md : créé sur demande, réécrit seulement s’il diffère');
  {
    ok(/absente/.test(refreshTestList(P.R).skipped || ''), 'livraison sans liste existante : rien n’est créé');
    const r1 = refreshTestList(P.R, { create: true });
    const text = fs.readFileSync(path.join(P.R, TEST_LIST_FILE), 'utf8');
    ok(r1.changed && r1.count === 3 && /^# Tests de non-régression — appli/.test(text) && /« à décrire »|à décrire/.test(text), 'première génération : titre du projet, « à décrire » visible');
    ok(refreshTestList(P.R).changed === false, 'rien n’a changé : fichier non réécrit');
    process.env.DISPATCH_ROOT_FOR_TESTS = T;
    P.put('tests/autre.test.mjs', 'test("autre", () => {});\n');
    P.g('add', '-A'); // the list reads the files tracked by git
    ok(/racine de test/.test(refreshTestList(P.R).skipped || ''), 'sous une racine de test : jamais écrit');
    process.env.ORCH_TEST_LIST = '1';
    ok(refreshTestList(P.R).changed === true, 'sous une racine de test avec ORCH_TEST_LIST=1 : écrit');
    delete process.env.ORCH_TEST_LIST; delete process.env.DISPATCH_ROOT_FOR_TESTS;
    P.g('add', '-A'); P.g('commit', '-q', '-m', 'liste');
  }

  // -------------------------------------------------------------------------
  section('5. Tenue à jour à chaque livraison');
  {
    // a) Livrer par le programme : la liste va dans le commit de la release.
    P.put('tests/rendu.test.mjs', '// Rendu de la monnaie au centime près.\ntest("rend", () => {});\n');
    P.g('add', '-A'); P.g('commit', '-q', '-m', 'travail');
    const d = deliverRelease(P.R, { versionFiles: ['package.json'], changelog: 'CHANGELOG.md' }, { bump: 'patch', changelog: '### Added\n\n- rendu', requirement: '' }, { date: '2026-11-15', run: 'p-test' });
    const files = P.g('show', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
    ok(d.ok && files.includes(TEST_LIST_FILE) && /Rendu de la monnaie/.test(fs.readFileSync(path.join(P.R, TEST_LIST_FILE), 'utf8')), `commit de release avec docs/TESTS.md à jour (${files.join(', ')} ${d.why || ''})`);
    // b) Tour ordinaire qui a déplacé HEAD : la liste est commitée seule.
    const fire = armTurnRefresh(P.R);
    P.put('tests/remise.test.mjs', '// Remise fidélité appliquée une seule fois.\ntest("remise", () => {});\n');
    P.g('add', '-A'); P.g('commit', '-q', '-m', 'remise');
    const r = fire();
    const last = P.g('show', '--name-only', '--format=%s', 'HEAD').stdout.split('\n').filter(Boolean);
    ok(r?.changed && r.commit?.ok && last[0].startsWith('docs(tests)') && last.slice(1).join() === TEST_LIST_FILE, `fin de tour : un commit de docs/TESTS.md seul (${last.join(' | ')})`);
    ok(fire() === null, 'une seule fois par tour');
    const quiet = armTurnRefresh(P.R);
    ok(quiet() === null, 'tour sans commit : rien');
    // c) Branchements dans le code livré.
    const src = (f) => fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    ok(/import \{ armTurnRefresh \} from '\.\/test-catalog\.mjs'/.test(src('dispatch.mjs')) && /armTurnRefresh\(WORK_DIR/.test(src('dispatch.mjs')) && /!CHEF_TARGET && !PIPE_STEP/.test(src('dispatch.mjs')), 'dispatch.mjs arme la mise à jour en fin de tour (ni chef, ni étape)');
    const lanes = src('lanes.mjs');
    ok(lanes.indexOf('refreshTestList(dir)') > lanes.indexOf('const release = applyFragments(dir)') && lanes.indexOf('refreshTestList(dir)') < lanes.indexOf('commitLeftovers(dir, `chore(release)'), 'release d’un couloir : liste rafraîchie avant le commit de version');
    ok(/ORCH_TEST_LIST = '0'/.test(src('_regression_sandbox.mjs')), 'instance de test isolée : ses projets de fixtures ne reçoivent jamais de liste');
  }

  // -------------------------------------------------------------------------
  section('6. Liste du dépôt et accès depuis le tableau de bord');
  {
    const committed = path.join(ROOT, TEST_LIST_FILE);
    ok(fs.existsSync(committed) && /^# Tests de non-régression — /.test(fs.readFileSync(committed, 'utf8')), 'docs/TESTS.md présent dans le dépôt de l’orchestrateur');
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/app\.get\('\/api\/project\/:name\/tests'/.test(server), 'route GET /api/project/:name/tests');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    ok(/data-tab="tests"/.test(html) && /dive-pane dive-tests/.test(html), 'onglet « Tests » du volet d’un projet');
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
