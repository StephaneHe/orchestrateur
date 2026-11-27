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
//      refreshes it before its commit;
//   6. (0.182.1) docs/TESTS.md is in English, descriptions included: English
//      sources first, any other source quoted verbatim, never translated; the
//      temporary page for the user stays in French;
//   7. (0.182.2, post-mortem p-20261115T180520-8d1009) the register of each
//      project is read by its column headers (A2); before docs/TESTS.md is
//      committed by the orchestrator, the project's tests that read its docs
//      run, and red means no commit, list put back, chef told (A3).
//   8. (0.219.1) a version commit, whatever its path, records the list of
//      exactly its staged content (pre-commit hook, delivery-gate.mjs); the
//      production check verifies the tag's list as it is.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import {
  headerOf, caseNamesOf, parseRegistry, claudeHeadings, describeTest, buildCatalog, renderMarkdown, renderHtml,
  refreshTestList, armTurnRefresh, isTestFile, journeysOf, isEnglishText, TEST_LIST_FILE, TO_DESCRIBE,
  readsDocs, docsReaders,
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
    ok(describeTest({ stage: 'file', name: 'x.test.js' }).description === TO_DESCRIBE && TO_DESCRIBE === 'to be described', '« to be described » quand ni en-tête, ni registre, ni cas, ni section');
    ok(describeTest({ stage: 'file', name: 'x.test.js', cases: ['adds an item to the cart', 'b'] }).source === 'test case names', 'sinon les noms des cas de test');
    ok(describeTest({ stage: 'file', name: 'x', cases: ['a'] }, { reqs: rows, lang: 'fr' }).source === 'registre des exigences', 'page en français : la demande du registre passe avant les noms de cas');
    ok(describeTest({ stage: 'file', name: 'x', cases: ['adds two numbers to the total'] }, { reqs: rows }).source === 'test case names', 'liste anglaise : une source en anglais passe avant la demande citée');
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
    const html = renderHtml(buildCatalog(ROOT, { lang: 'fr', results: new Map([['suite:_test_test_catalog.mjs', { status: 'OK', at: 1, detail: '' }]]) }), { extra: { removed: [{ name: '_test_old.mjs', why: 'copie du code' }], pending: [{ name: '_test_p.mjs', why: 'à décider' }] } });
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
    ok(by('sum.test.mjs')?.description === '“Additions de la caisse : le total suit chaque article.”' && by('sum.test.mjs').quoted, 'en-tête en français : cité tel quel entre guillemets, jamais traduit');
    ok(by('test_tva.py')?.reqs[0]?.line === 3 && /TVA doit être juste/.test(by('test_tva.py').description), 'sans en-tête : la demande du registre, avec sa ligne');
    ok(by('test_vide.py')?.description === TO_DESCRIBE && cat.toDescribe === 1, 'rien à lire : « to be described »');
  }

  // -------------------------------------------------------------------------
  section('4. docs/TESTS.md : créé sur demande, réécrit seulement s’il diffère');
  {
    ok(/absente/.test(refreshTestList(P.R).skipped || ''), 'livraison sans liste existante : rien n’est créé');
    const r1 = refreshTestList(P.R, { create: true });
    const text = fs.readFileSync(path.join(P.R, TEST_LIST_FILE), 'utf8');
    ok(r1.changed && r1.count === 3 && /^# Non-regression tests — appli/.test(text) && /To be described: 1/.test(text), 'première génération : titre du projet, « to be described » compté');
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
    const body = (s) => s.split('\n').slice(1).join('\n'); // the title carries the project name (a lane copy is named after its number)
    ok(fs.existsSync(committed) && body(fs.readFileSync(committed, 'utf8')) === body(renderMarkdown(buildCatalog(ROOT)) + '\n'),'docs/TESTS.md du dépôt de l’orchestrateur présent et à jour (anglais)');
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/app\.get\('\/api\/project\/:name\/tests'/.test(server), 'route GET /api/project/:name/tests');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    ok(/data-tab="tests"/.test(html) && /dive-pane dive-tests/.test(html), 'onglet « Tests » du volet d’un projet');
  }
  // -------------------------------------------------------------------------
  // 0.182.1 — user rule for the whole fleet: « Seul le code et les documents qui
  // s'y attachent (doc, ...) doivent etre en anglais » (a project's own check
  // refused the French docs/TESTS.md).
  section('7. docs/TESTS.md en anglais, descriptions comprises ; la page de l’utilisateur en français');
  {
    ok(isEnglishText('Agent loop with a scripted fake LLM') && !isEnglishText('la file survit au redémarrage') && isEnglishText('keeps the request « garde la file » intact') && !isEnglishText('ajoute'), 'langue d’une source : mots-outils anglais exigés, texte cité ignoré');
    const Q = repo('francais');
    Q.put('tests/caisse.test.mjs', '// Les additions de la caisse : le total suit chaque article et la remise est appliquée une seule fois.\ntest("ajoute un article", () => {});\n');
    Q.put('tests/stock.test.mjs', '// The stock never goes below zero when an order is cancelled.\ntest("keeps stock", () => {});\n');
    Q.put('tests/vente.test.mjs', 'test("vend un article et met à jour le stock", () => {});\n');
    Q.put('tests/test_tva.py', 'def test_ttc():\n    assert True\n');
    Q.put('docs/USER_REQUIREMENTS.md', '| Date | Demande | Test associé | Depuis |\n|---|---|---|---|\n| 2026-11-01 | « la TVA doit être juste pour chaque facture de la caisse » | `tests/test_tva.py` | 1.0.0 |\n');
    Q.g('init', '-q'); Q.g('add', '-A'); Q.g('commit', '-q', '-m', 'init');
    refreshTestList(Q.R, { create: true });
    const text = fs.readFileSync(path.join(Q.R, TEST_LIST_FILE), 'utf8');
    // The same kind of check a project runs on its published docs: code and quoted text removed, French function words ≤ 10 %.
    const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, ' ');
    const words = prose.toLowerCase().match(/[a-zàâçéèêëîïôûùüÿœ]+/g) || [];
    const FR = new Set('le la les des du de un une et est sont pas pour dans avec sur que qui au aux ce cette ces ou par mais nous vous il elle ils être'.split(' '));
    const EN = new Set('the of and to in is are for with on that this it as be by an or not from at which'.split(' '));
    const fr = words.filter(w => FR.has(w)).length, en = words.filter(w => EN.has(w)).length;
    ok(en > 20 && fr / (fr + en) <= 0.1, `prose de docs/TESTS.md en anglais (${fr} mots-outils français / ${en} anglais)`);
    ok(/^# Non-regression tests — francais\n/.test(text) && /\| Test \| Protected feature \| Requirement \(register\) \|/.test(text), 'titre et colonnes en anglais');
    ok(text.includes('The stock never goes below zero when an order is cancelled.'), 'source en anglais reprise telle quelle');
    ok(text.includes('“Les additions de la caisse : le total suit chaque article et la remise est appliquée une seule fois.”'), 'source en français citée mot pour mot entre guillemets, jamais traduite');
    ok(text.includes('Cases checked: “vend un article et met à jour le stock”'), 'noms de cas en français : cités');
    ok(/line 3 \(2026-11-01, v1\.0\.0\): “la TVA doit être juste pour chaque facture de la caisse”/.test(text), 'demande du registre : citation verbatim, libellé anglais');
    const fr2 = renderMarkdown(buildCatalog(Q.R, { lang: 'fr' }), { results: true });
    ok(/^# Tests de non-régression — /.test(fr2) && /Fonctionnalité protégée/.test(fr2) && /aucun résultat enregistré/.test(fr2), 'page temporaire de l’utilisateur : reste en français (lang fr)');
    ok(/const lang = LANGS\.includes\(flag\(argv, '--lang'\)\) \? flag\(argv, '--lang'\) : 'fr'/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'test-catalog.mjs'), 'utf8')), 'commande « page » : français par défaut');
  }
  // -------------------------------------------------------------------------
  // 0.182.2 — post-mortem p-20261115T180520-8d1009, action A2:
  // the register is read by its column headers, whatever the project's layout.
  section('8. Registre lu par ses en-têtes de colonnes, quel que soit le format du projet');
  {
    const hs = parseRegistry([
      '# User requirements', '',
      '| ID | Date | Request (verbatim) | Requirement | Test(s) |', '|---|---|---|---|---|',
      '| UR-006 | 2026-10-04 | « toute la doc en anglais » | Published docs are in English. | `tests/test_user_requirements.py::test_ur006_a`, `::test_ur006_b` |',
      '', '| Exigence | Test(s) |', '|---|---|',
      '| Filtre Collection avant le type | `tests/e2e.spec.js` |',
      '', '| ID | Exigence (comportement attendu) | Plat. | Depuis | Tests |', '|---|---|---|---|---|',
      '| R39 | Lecture en un seul défilement, voir `docs/x.md` | W | 2.9.0 | `tests/test_scroll.py::test_one` |',
    ].join('\n'));
    const [a, b, c] = hs;
    ok(hs.length === 3, `trois tables, trois lignes (${hs.length})`);
    ok(a?.id === 'UR-006' && a.date === '2026-10-04' && a.request === '« toute la doc en anglais »' && a.version === '' && a.refs.join() === 'tests/test_user_requirements.py',
      `format ID | Date | Request | Requirement | Test(s) : demande verbatim, id, date, aucune version, nœuds pytest ramenés au fichier (${JSON.stringify(a)})`);
    ok(b?.request === 'Filtre Collection avant le type' && b.date === '' && b.refs.join() === 'tests/e2e.spec.js', 'format Exigence | Test(s) : l’exigence tient lieu de demande');
    ok(c?.id === 'R39' && c.version === '2.9.0' && c.refs.join() === 'tests/test_scroll.py', 'format ID | Exigence | Plat. | Depuis | Tests : version depuis « Depuis », références de la seule colonne des tests');
    const legacy = parseRegistry('| date | demande verbatim | test(s) | version |\n|------|---|---|---|\n| 2026-10-01 | « garde » | `tests/a.test.js` | 1.2.0 |\n');
    ok(legacy[0]?.date === '2026-10-01' && legacy[0].version === '1.2.0' && legacy[0].request === '« garde »', 'format historique (date | demande | test | version) : inchangé');
    const H = repo('registre-id');
    H.put('tests/test_user_requirements.py', 'def test_ur006_a():\n    assert True\n');
    H.put('docs/USER_REQUIREMENTS.md', '| ID | Date | Request (verbatim) | Requirement | Test(s) |\n|---|---|---|---|---|\n| UR-006 | 2026-10-04 | « toute la doc en anglais » | Published docs are in English. | `tests/test_user_requirements.py::test_ur006_a` |\n');
    H.g('init', '-q'); H.g('add', '-A'); H.g('commit', '-q', '-m', 'init');
    const md = renderMarkdown(buildCatalog(H.R));
    ok(md.includes('line 3 (UR-006, 2026-10-04): “toute la doc en anglais”') && !/v`tests\//.test(md) && !/“2026-10-04”/.test(md),
      `colonne « Requirement » de docs/TESTS.md juste : id, date, demande (jamais la date citée ni les tests en version) — ${md.split('\n').find(l => /UR-006/.test(l))}`);
  }

  // -------------------------------------------------------------------------
  // 0.182.2 — same post-mortem, action A3: before the automatic commit of
  // docs/TESTS.md, the project's tests that read its docs run; red ⇒ no commit,
  // list put back, chef told (the project's suite is never broken).
  section('9. Tests de documentation du projet avant le commit automatique de docs/TESTS.md');
  {
    ok(readsDocs('    files += sorted((ROOT / "docs").glob("*.md"))') && readsDocs("for (const f of fs.readdirSync(path.join(root, 'docs')))") && readsDocs("glob('**/*.md')"), 'test qui énumère la documentation : reconnu');
    ok(!readsDocs("fs.readFileSync(path.join(ROOT, 'docs', 'USER_REQUIREMENTS.md'))") && !readsDocs('import x from "y";'), 'test qui lit un seul autre document : non retenu');
    process.env.ORCH_SUITE_LOCK_DIR = path.join(T, 'locks');
    const D = repo('docslang');
    D.put('package.json', '{"name":"docslang","version":"1.0.0","scripts":{"test":"node --test"}}\n');
    D.put('CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-11-01\n- start\n');
    D.put('.orchestrateur/pipeline.json', '{"testCommand":"npm test","versionFiles":["package.json"],"changelog":"CHANGELOG.md"}\n');
    // The project's own convention, foreign to the generator: no published doc may say « Non-regression tests ».
    const conv = (banned) => `// Published documentation follows the project's wording convention.\nimport test from 'node:test';\nimport assert from 'node:assert';\nimport fs from 'node:fs';\nimport path from 'node:path';\ntest('docs wording', () => {\n  for (const f of fs.readdirSync(path.join(process.cwd(), 'docs')).filter(x => x.endsWith('.md'))) assert.ok(!fs.readFileSync(path.join(process.cwd(), 'docs', f), 'utf8').includes(${JSON.stringify(banned)}), f);\n});\n`;
    D.put('tests/docs.test.mjs', conv('Non-regression tests'));
    D.put('tests/sum.test.mjs', '// The sum of two numbers is right.\nimport test from "node:test";\ntest("adds", () => {});\n');
    D.g('init', '-q'); D.g('add', '-A'); D.g('commit', '-q', '-m', 'init');
    ok(docsReaders(D.R).join() === 'tests/docs.test.mjs', `seul le test qui lit la documentation est retenu (${docsReaders(D.R).join()})`);
    const sent = [];
    const notify = (m) => { sent.push(m); return { sent: true }; };
    const fire = armTurnRefresh(D.R, { guard: { notify } });
    D.put('tests/more.test.mjs', '// The total of an order is right.\nimport test from "node:test";\ntest("total", () => {});\n');
    D.g('add', '-A'); D.g('commit', '-q', '-m', 'more');
    const head = D.g('rev-parse', 'HEAD').stdout.trim();
    const r = fire();
    ok(r?.changed && r.commit?.refused && D.g('rev-parse', 'HEAD').stdout.trim() === head, `tests de documentation rouges : aucun commit (${JSON.stringify(r?.commit?.err || r)})`);
    ok(!fs.existsSync(path.join(D.R, TEST_LIST_FILE)) && D.g('status', '--porcelain').stdout.trim() === '', 'liste jamais commitée : fichier retiré, copie propre (suite du projet intacte)');
    ok(sent.length === 1 && sent[0].project === 'docslang' && /\[LISTE DES TESTS NON COMMITÉE\] docslang/.test(sent[0].text) && /node --test tests\/docs\.test\.mjs/.test(sent[0].text) && /docs wording|not ok|✖/.test(sent[0].text),
      `chef prévenu : projet, commande ciblée, sortie (${String(sent[0]?.text).slice(0, 300)})`);
    // Convention met: the list is committed alone, after the same check.
    D.put('tests/docs.test.mjs', conv('Tests de non-régression'));
    D.g('add', '-A'); D.g('commit', '-q', '-m', 'convention');
    const fire2 = armTurnRefresh(D.R, { guard: { notify } });
    D.put('tests/tax.test.mjs', '// The tax of an order is right.\nimport test from "node:test";\ntest("tax", () => {});\n');
    D.g('add', '-A'); D.g('commit', '-q', '-m', 'tax');
    const r2 = fire2();
    const last = D.g('show', '--name-only', '--format=%s', 'HEAD').stdout.split('\n').filter(Boolean);
    ok(r2?.commit?.ok && last[0].startsWith('docs(tests)') && last.slice(1).join() === TEST_LIST_FILE && sent.length === 1, `tests de documentation verts : liste commitée seule (${last.join(' | ')})`);
    // The program's Livrer: a red docs check keeps the list out of the release commit, the release still goes.
    D.put('tests/docs.test.mjs', conv('Non-regression tests'));
    D.put('tests/rate.test.mjs', '// The rate is applied once.\nimport test from "node:test";\ntest("rate", () => {});\n');
    D.g('add', '-A'); D.g('commit', '-q', '-m', 'rate');
    const before = fs.readFileSync(path.join(D.R, TEST_LIST_FILE), 'utf8');
    const d = deliverRelease(D.R, { versionFiles: ['package.json'], changelog: 'CHANGELOG.md' }, { bump: 'patch', changelog: '### Added\n\n- rate', requirement: '' }, { date: '2026-11-15', run: 'p-test', testListGuard: { notify } });
    const files = D.g('show', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
    ok(d.ok && d.testListRefused && !files.includes(TEST_LIST_FILE) && files.includes('package.json') && fs.readFileSync(path.join(D.R, TEST_LIST_FILE), 'utf8') === before && sent.length === 2,
      `Livrer : release faite sans la liste refusée, liste remise, chef prévenu (${files.join(', ')})`);
    const lanes = fs.readFileSync(path.join(ROOT, 'scripts', 'lanes.mjs'), 'utf8');
    ok(/if \(refreshTestList\(dir\)\.changed\) \{\s*\n\s*const listCheck = guardTestList\(dir\)/.test(lanes), 'release d’un couloir : même contrôle avant son commit');
    delete process.env.ORCH_SUITE_LOCK_DIR;
  }

  // -------------------------------------------------------------------------
  // 0.219.1 — chef's task (2026-11-27): v0.218.1 refused at its production check, the
  // tag's docs/TESTS.md was stale (regenerated only by verify-job and the engine). Every
  // version commit, whatever its path, records the list of exactly its staged content;
  // the production check verifies the tag as it is.
  section('10. Commit de version : la liste du contenu indexé va dans le commit, quel que soit le chemin');
  {
    const C = repo('caisse');
    C.put('package.json', '{"name":"caisse","version":"1.0.0"}\n');
    C.put('tests/sum.test.mjs', '// The sum of a basket is right.\nimport test from "node:test";\ntest("sum", () => {});\n');
    C.g('init', '-q'); C.g('add', '-A'); C.g('commit', '-q', '-m', 'init');
    refreshTestList(C.R, { create: true });
    C.g('add', '-A'); C.g('commit', '-q', '-m', 'list');
    const gate = path.join(ROOT, 'scripts', 'delivery-gate.mjs').replace(/\\/g, '/');
    fs.writeFileSync(path.join(C.R, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\nexec node "${gate}" pre-commit --repo "$(git rev-parse --show-toplevel)"\n`, { mode: 0o755 });
    // Staged: a new test and the version; NOT staged: a draft test, which the list must ignore.
    C.put('tests/change.test.mjs', '// The change given back is right to the cent.\nimport test from "node:test";\ntest("change", () => {});\n');
    C.put('package.json', '{"name":"caisse","version":"1.0.1"}\n');
    C.g('add', '-A');
    C.put('tests/draft.test.mjs', '// Draft, never staged.\nimport test from "node:test";\ntest("draft", () => {});\n');
    const staleTree = C.g('write-tree').stdout.trim();
    fs.mkdirSync(path.join(C.R, '.regress'), { recursive: true });
    fs.writeFileSync(path.join(C.R, '.regress', 'report-t.json'), JSON.stringify({ label: 'worktree', at: 'x', tree: staleTree, results: [{ id: 'suite:a', stage: 'suite', status: 'OK' }] }));
    fs.writeFileSync(path.join(C.R, '.git', 'info', 'exclude'), '.regress/\n');
    const c = C.g('commit', '-q', '-m', 'release 1.0.1');
    const inCommit = C.g('show', `HEAD:${TEST_LIST_FILE}`).stdout;
    ok(c.status === 0 && /régénérée sur le contenu indexé/.test(c.stderr) && /LIVRAISON AUTORISÉE/.test(c.stderr), `commit de version accepté, liste régénérée (${c.stderr.trim().slice(0, 400)})`);
    ok(/change\.test\.mjs/.test(inCommit) && !/draft\.test\.mjs/.test(inCommit) && /^# Non-regression tests — caisse/.test(inCommit), 'le commit contient la liste à jour du contenu indexé (nouveau test listé, brouillon non indexé absent, nom du projet)');
    ok(C.g('status', '--porcelain', '--', TEST_LIST_FILE).stdout.trim() === '' && fs.readFileSync(path.join(C.R, TEST_LIST_FILE), 'utf8') === inCommit, 'copie de travail identique au commit (aucun changement inverse)');
    // A report made on another content still refuses the commit.
    C.put('package.json', '{"name":"caisse","version":"1.0.2"}\n');
    C.put('tests/tax.test.mjs', '// The tax is right.\nimport test from "node:test";\ntest("tax", () => {});\n');
    C.g('add', '-A');
    const c2 = C.g('commit', '-q', '-m', 'release 1.0.2');
    ok(c2.status !== 0 && /pas été fait sur ce contenu/.test(c2.stderr), 'rapport d’un autre contenu : toujours refusé', c2.stderr);
    // The production check verifies the tag as it is: nothing on that path regenerates the list.
    const src = (f) => fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    ok(['release-check.mjs', 'prod-jump.mjs', 'auto-release.mjs', 'regression.mjs'].every(f => !/refreshTestList|syncStagedTestList|test-catalog\.mjs/.test(src(f))), 'contrôle de mise en prod : la liste du tag est vérifiée telle quelle (aucune régénération)');
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
