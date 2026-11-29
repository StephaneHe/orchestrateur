#!/usr/bin/env node
// ============================================================================
// scripts/_test_selection_own_registry.mjs — why a step runs so many tests, and
// the two causes fixed (2026-11-28)
// ============================================================================
//
// User question (2026-11-28, verbatim): « Pourquoi l'orchestrateur-dev en est à
// faire 141 tests ? » — step 4b of p-20261128T125647-4de969: « tests ciblés : 141
// fichier(s) de test sur 283 (dont 140 d'exigence) ; … finesse non appliquée ;
// sans finesse : scripts/delivery-gate.mjs (carte de couverture absente …) ».
// Replayed: 97 of them were linked to one changed hub (pipeline-engine.mjs), the
// « 140 d'exigence » only counted the selected tests the registry cites, and the
// coverage map that refines a hub never existed — the full run after the fact
// wrote it only at its very end, and that run is stopped before its end every time.
//
// Protects:
//   1. a requirement test that reads the registry runs for ITS OWN line only (a
//      changed line of the registry names it), never because the registry
//      changes in general; a test that declares reading the whole registry
//      (`// reads-output-of: docs/USER_REQUIREMENTS.md`) still runs; no base to
//      compare with keeps every reader (doubt);
//   2. the step's text says where the tests come from (per changed file), not a
//      count of registry citations read as a cause;
//   3. the coverage map is recorded suite by suite (an interrupted full run
//      keeps what it did), the run plays first what the map lacks, and every
//      text says how old the map is (or that it has no suite yet).
//
//   node scripts/_test_selection_own_registry.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import * as Speed from './pipeline-speed.mjs';
import * as CM from './coverage-map.mjs';
import { refinedText } from './pipeline-engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${JSON.stringify(d)?.slice(0, 900)}` : ''}`); };
const section = (t) => console.log(`\n── ${t}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'own-registry-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });
const repo = path.join(tmp, 'proj');
const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
const g = (...a) => gitSync(['-C', repo, ...a], { encoding: 'utf8' });
const commit = (m) => { g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', m); return g('rev-parse', 'HEAD').stdout.trim(); };

// Two requirement tests that look up their own row, one that checks the whole registry.
const ownRow = (name) => `import test from 'node:test';\nimport fs from 'node:fs';\ntest('${name} row', () => {\n  const reg = fs.readFileSync(new URL('../docs/USER_REQUIREMENTS.md', import.meta.url), 'utf8');\n  if (!reg.includes('tests/${name}.test.mjs')) throw new Error('row');\n});\n`;
w('package.json', JSON.stringify({ name: 'p', version: '1.0.0', scripts: { test: 'node --test tests/' } }, null, 2));
w('src/x.mjs', 'export const x = () => 1;\n');
w('tests/x.test.mjs', "import test from 'node:test';\nimport { x } from '../src/x.mjs';\ntest('x', () => { x(); });\n");
w('tests/a-req.test.mjs', ownRow('a-req'));
w('tests/b-req.test.mjs', ownRow('b-req'));
w('tests/whole.test.mjs', "// Checks every row of the registry.\n// reads-output-of: docs/USER_REQUIREMENTS.md\nimport test from 'node:test';\nimport fs from 'node:fs';\ntest('whole', () => { fs.readFileSync(new URL('../docs/USER_REQUIREMENTS.md', import.meta.url), 'utf8'); });\n");
w('docs/USER_REQUIREMENTS.md', '| Date | Demande | Tests |\n|---|---|---|\n| 2026-11-01 | a | tests/a-req.test.mjs |\n| 2026-11-02 | b | tests/b-req.test.mjs |\n');
fs.mkdirSync(repo, { recursive: true });
g('init', '-q');
const base = commit('init');
const cfg = { testCommand: 'npm test', testGlobs: ['tests/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' };
const isTest = (f) => f.startsWith('tests/');

section('1. Un test d’exigence ne part que pour SA ligne du registre');
{
  // A delivery adds a row for another test and changes code: a-req's row is untouched.
  w('docs/USER_REQUIREMENTS.md', fs.readFileSync(path.join(repo, 'docs/USER_REQUIREMENTS.md'), 'utf8') + '| 2026-11-28 | x | tests/x.test.mjs |\n');
  w('src/x.mjs', 'export const x = () => 2;\n');
  const sel = Speed.selectTargetedTests({ cwd: repo, cfg, from: base, isTest, lean: true });
  ok(sel.targeted && sel.files.includes('tests/x.test.mjs'), 'le test du code modifié est lancé', sel.files);
  ok(!sel.files.includes('tests/a-req.test.mjs') && !sel.files.includes('tests/b-req.test.mjs'), 'une ligne ajoutée pour un autre test ne lance aucun test d’exigence qui cherche seulement la sienne', sel.files);
  ok(sel.files.includes('tests/whole.test.mjs'), 'le test qui déclare vérifier tout le registre est lancé', sel.files);
  // b-req's own row changes.
  w('docs/USER_REQUIREMENTS.md', fs.readFileSync(path.join(repo, 'docs/USER_REQUIREMENTS.md'), 'utf8').replace('| 2026-11-02 | b |', '| 2026-11-02 | b (précisée) |'));
  const sel2 = Speed.selectTargetedTests({ cwd: repo, cfg, from: base, isTest, lean: true });
  ok(sel2.files.includes('tests/b-req.test.mjs') && !sel2.files.includes('tests/a-req.test.mjs'), 'sa propre ligne modifiée : ce test d’exigence-là est lancé, pas l’autre', sel2.files);
  // No base to compare with: every reader stays (doubt never drops a test).
  const doubt = Speed.selectForChanged({ cwd: repo, cfg, changed: ['docs/USER_REQUIREMENTS.md'], isTest, lean: true });
  ok(['tests/a-req.test.mjs', 'tests/b-req.test.mjs', 'tests/whole.test.mjs'].every(t => doubt.files.includes(t)), 'sans base de comparaison : tous les lecteurs restent (doute)', doubt.files);
  ok(Speed.ownRegistryReaders(repo, cfg, base, new Map(), new Map()).size === 0, 'aucun lecteur : rien à filtrer');
  const readers = new Map([['tests/a-req.test.mjs', 'lit docs/USER_REQUIREMENTS.md']]);
  const kept = Speed.ownRegistryReaders(repo, cfg, base, new Map([['tests/a-req.test.mjs', '']]), readers);
  ok(kept !== readers && readers.size === 1, 'la carte reçue n’est jamais modifiée (copie rendue)');
  ok(/^reads-output-of: docs\/USER_REQUIREMENTS\.md$/m.test(fs.readFileSync(path.join(ROOT, 'scripts', '_test_user_requirements.mjs'), 'utf8').replace(/^\/\/\s*/gm, '')),
    'la suite qui vérifie tout le registre de l’orchestrateur le déclare');
}

section('2. Le texte de l’étape dit d’où viennent les tests');
{
  const sel = { files: ['t1', 't2', 't3', 't4'], via: { t1: ['scripts/hub.mjs'], t2: ['scripts/hub.mjs'], t3: ['scripts/hub.mjs', 'scripts/gate.mjs'], t4: ['scripts/gate.mjs'] } };
  ok(Speed.selectionCauses(sel) === 'surtout 3 par scripts/hub.mjs, 2 par scripts/gate.mjs', `causes par fichier modifié (${Speed.selectionCauses(sel)})`);
  ok(Speed.selectionCauses({ files: [] }) === '', 'aucune cause : rien');
  const eng = fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8');
  ok(eng.includes('Speed.selectionCauses(sel)') && !eng.includes('d’exigence)` : \'\''), 'l’étape affiche les causes ; « dont N d’exigence » n’est plus présenté comme la raison');
}

section('3. Carte de couverture : enregistrée suite par suite, manques d’abord, âge dit');
{
  const map = { version: CM.MAP_VERSION, updatedAt: '2026-11-27T19:30:00.000Z', suites: {
    'scripts/_test_b.mjs': { at: '2026-11-27T19:30:00.000Z', blob: 'same', files: {} },
    'scripts/_test_c.mjs': { at: '2026-11-20T10:00:00.000Z', blob: 'old', files: {} },
    'scripts/_test_d.mjs': { at: '2026-11-10T10:00:00.000Z', blob: 'same', files: {} },
  } };
  const order = CM.refreshOrder(map, ['_test_a.mjs', '_test_b.mjs', '_test_c.mjs', '_test_d.mjs', '_test_e.mjs'], () => 'same');
  ok(JSON.stringify(order) === JSON.stringify(['_test_a.mjs', '_test_e.mjs', '_test_c.mjs', '_test_d.mjs', '_test_b.mjs']),
    `absentes d’abord, puis modifiées depuis la carte, puis les plus anciennes (${order.join(', ')})`);
  ok(JSON.stringify(CM.refreshOrder(null, ['_test_b.mjs', '_test_a.mjs'], () => 'x')) === JSON.stringify(['_test_a.mjs', '_test_b.mjs']), 'sans carte : ordre alphabétique');
  const now = Date.parse('2026-11-28T19:30:00.000Z');
  ok(/carte de couverture du 2026-11-27 19:30 UTC \(il y a 24 h\), 3 suite\(s\)/.test(CM.mapAgeText(map, now)), `âge de la carte dit (${CM.mapAgeText(map, now)})`);
  ok(/aucune suite enregistrée/.test(CM.mapAgeText(null)), 'carte absente : dit qu’aucune suite n’est encore enregistrée');
  const absent = CM.refineLinks({ repo, since: base, links: new Map([['tests/x.test.mjs', new Set(['src/x.mjs'])]]), map: null });
  ok(!absent.used && /aucune suite enregistrée/.test(absent.ageText) && /aucune suite enregistrée/.test(absent.files[0].why), 'l’affinage sans carte le dit avec la même phrase');
  ok(/finesse non appliquée/.test(refinedText({ used: false, files: absent.files, ageText: absent.ageText })) && /aucune suite enregistrée/.test(refinedText({ used: false, files: absent.files, ageText: absent.ageText })),
    'texte de l’étape : finesse non appliquée, et pourquoi');
  ok(/finesse par la carte de couverture du 2026-11-27 19:30 UTC/.test(refinedText({ used: true, kept: 5, before: 9, dropped: [1, 2, 3, 4], files: [], ageText: CM.mapAgeText(map, now) })), 'affinage appliqué : l’âge de la carte est dit');
  // regression.mjs: each passed suite is recorded at once, and the map's gaps run first.
  const reg = fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8');
  const task = reg.slice(reg.indexOf('const covDir = path.join(REGRESS_DIR'), reg.indexOf('const jobs = Number(opt('));
  ok(/CM\.recordSuites\(REPO, \[entry\]/.test(task), 'chaque suite réussie est enregistrée dans la carte aussitôt (une complète interrompue garde ce qu’elle a fait)');
  ok(!/coverageEntries/.test(reg), 'plus d’enregistrement unique à la toute fin');
  ok(/coverageMap\s*\n?\s*\? CM\.refreshOrder\(CM\.readMap\(REPO\)/.test(reg), 'sous --coverage-map, les manques de la carte passent en premier');
  // The real recording, suite by suite: two calls, the second keeps the first.
  const file = path.join(tmp, 'map.json');
  CM.recordSuites(repo, [{ suite: 'scripts/_test_a.mjs', suiteBlob: 'a', files: new Map([['src/x.mjs', { blob: 'x', lines: [1] }]]) }], { file, at: '2026-11-28T10:00:00.000Z' });
  CM.recordSuites(repo, [{ suite: 'scripts/_test_b.mjs', suiteBlob: 'b', files: new Map() }], { file, at: '2026-11-28T10:05:00.000Z' });
  const m = CM.readMap(repo, file);
  ok(m && Object.keys(m.suites).sort().join() === 'scripts/_test_a.mjs,scripts/_test_b.mjs' && m.updatedAt === '2026-11-28T10:05:00.000Z', 'enregistrements successifs : la carte s’enrichit, sa date avance');
  // An import added at the top of a hub module is « executed » by every importer: it links a suite
  // only when nothing else changed in the file (measured: 27 suites of the case kept by one import).
  const src = "import a from './a.mjs';\nimport { b,\n  c } from './b.mjs';\nexport const run = () => 1;\nexport function other() { return 2; }\n";
  ok(JSON.stringify([...CM.withoutImportLines(new Set([1, 3, 4]), src)]) === '[4]', 'lignes d’import (y compris la fin « } from ») retirées des lignes touchées');
  ok(JSON.stringify([...CM.withoutImportLines(new Set([1, 2]), src)].sort()) === '[1,2]', 'seulement des imports changés : toutes gardées (doute)');
  const idle = fs.readFileSync(path.join(ROOT, '.orchestrateur', 'pipeline.json'), 'utf8');
  ok(/"--coverage-map"/.test(idle), 'la complète a posteriori d’orchestrateur-dev passe bien --coverage-map');
}

console.log(`\n${pass} ✓ · ${fail} ✗`);
process.exit(fail ? 1 : 0);
