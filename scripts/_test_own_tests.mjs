#!/usr/bin/env node
// ============================================================================
// scripts/_test_own_tests.mjs — the targeted run always keeps the own tests of a
// changed file, whatever the cap of covering suites (2026-11-29)
// ============================================================================
//
// Chef's decision (2026-11-29), after the refusal of v0.227.0 (android parity red at the
// tag, dropped by the cap during development): « le plafond de 15 suites de la
// vérification ciblée doit toujours garder les tests propres à un fichier modifié (ici
// android/ et docs/ANDROID-PARITY.md), avec test de non-régression ». Protected
// (regression-targets.mjs selectTargets / ownSuites):
//   1. a suite that declares `// owns: android/, docs/PARITY.md` runs when a file it owns
//      changes — out-of-scope code and documents included — with the reason « test propre
//      de … », never dropped by the cap nor by the coverage-map refinement, while the cap
//      still applies to the other covering suites;
//   2. the test named after a changed code file (`_test_<stem>.mjs`) is kept even when the
//      suites that are never capped already fill the cap;
//   3. on this repository, `_test_android_parity.mjs` owns the parity document and
//      `_test_android_contract.mjs` the app's API contract (android/ left for the app's own
//      repository in 0.238.0), and the selection of a change of both keeps them.
//
//   node scripts/_test_own_tests.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as RT from './regression-targets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (t) => console.log(`\n── ${t}`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-own-tests-'));
const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', windowsHide: true });
const write = (repo, f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
const COVERING = 20;

function makeRepo(name, { readers = 0 } = {}) {
  const repo = path.join(TMP, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, 'scripts/writer.mjs', "export const V = 'one';\n");
  write(repo, 'android/app/Main.kt', 'class Main\n');
  write(repo, 'docs/PARITY.md', '# parity\n');
  write(repo, 'scripts/_test_parity.mjs', "// owns: android/, docs/PARITY.md\nimport { V } from './writer.mjs';\nprocess.exit(V ? 0 : 1);\n");
  write(repo, 'scripts/_test_writer.mjs', "import { V } from './writer.mjs';\nprocess.exit(V ? 0 : 1);\n");
  for (let i = 0; i < COVERING; i++) write(repo, `scripts/_test_cov_${String(i).padStart(2, '0')}.mjs`, "import { V } from './writer.mjs';\nprocess.exit(V ? 0 : 1);\n");
  for (let i = 0; i < readers; i++) write(repo, `scripts/_test_rd_${String(i).padStart(2, '0')}.mjs`, "// reads-output-of: scripts/writer.mjs\nprocess.exit(0);\n");
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'v1');
  return repo;
}
// The coverage map drops every covering suite it is shown: only what is not « couvre » survives it.
const dropAll = ({ links }) => ({ used: true, dropped: [...links.keys()].map(t => ({ test: t, reason: 'carte : n’exécute aucune ligne modifiée' })), files: [], map: { at: 'x' } });
const pick = (sel, f) => sel.suites.find(s => s.file === f);
const dropped = (sel, f) => (sel.dropped || []).some(d => d.file === f);

try {
  section('0. Déclaration « owns »');
  ok(JSON.stringify(RT.declaredOwned('// owns: android/, docs/ANDROID-PARITY.md\n')) === JSON.stringify(['android/', 'docs/ANDROID-PARITY.md']), 'plusieurs chemins séparés par des virgules');
  ok(RT.ownsFile('android/', 'android/app/x.kt') && RT.ownsFile('android/**', 'android/app/x.kt') && !RT.ownsFile('android/', 'androidx/a.kt'), 'dossier : « android/ » et « android/** » couvrent ce qu’il contient, pas un nom voisin');
  ok(RT.ownsFile('docs/PARITY.md', 'docs/PARITY.md') && !RT.ownsFile('docs/PARITY.md', 'docs/PARITY.md.bak'), 'fichier : chemin exact');

  section('1. Code hors périmètre et document : le test propre est joué, jamais écarté');
  const repo = makeRepo('declared');
  write(repo, 'android/app/Main.kt', 'class Main2\n');
  write(repo, 'docs/PARITY.md', '# parity, app 1.17.0\n');
  write(repo, 'scripts/writer.mjs', "export const V = 'two';\n");
  const sel = RT.selectTargets(repo, RT.changedFiles(repo), { noFull: true, refine: dropAll });
  const p = pick(sel, '_test_parity.mjs');
  ok(!!p && p.reasons.includes('test propre de android/app/Main.kt') && p.reasons.includes('test propre de docs/PARITY.md'), 'raisons « test propre de » pour le code Android et le document', p);
  ok(!dropped(sel, '_test_parity.mjs'), `jamais écarté, ni par le plafond (${RT.MAX_COVERING_SUITES}) ni par la carte de couverture`, sel.dropped);
  ok((sel.dropped || []).filter(d => /^_test_cov_/.test(d.file)).length > 0, 'les autres suites couvrantes restent soumises au plafond et à la carte', sel.suites.map(s => s.file));

  const docOnly = makeRepo('doc-only');
  write(docOnly, 'docs/PARITY.md', '# parity, app 1.18.0\n');
  const selDoc = RT.selectTargets(docOnly, RT.changedFiles(docOnly), { noFull: true, refine: dropAll });
  ok(!!pick(selDoc, '_test_parity.mjs') && selDoc.docsOnly.includes('docs/PARITY.md'), 'document seul modifié : son test propre est joué', selDoc.suites.map(s => s.file));
  const androidOnly = makeRepo('android-only');
  write(androidOnly, 'android/app/Main.kt', 'class Main3\n');
  const selA = RT.selectTargets(androidOnly, RT.changedFiles(androidOnly), { noFull: true, refine: dropAll });
  ok(!!pick(selA, '_test_parity.mjs') && selA.outOfScope.some(o => o.file === 'android/app/Main.kt'), 'code Android seul modifié (hors périmètre) : son test propre est joué', selA.suites.map(s => s.file));

  section('2. Test nommé d’après le fichier modifié : gardé même quand le plafond est déjà plein');
  const full = makeRepo('cap-full', { readers: RT.MAX_COVERING_SUITES + 2 });
  write(full, 'scripts/writer.mjs', "export const V = 'three';\n");
  const selF = RT.selectTargets(full, RT.changedFiles(full), { noFull: true, refine: null });
  ok(selF.suites.filter(s => /^_test_rd_/.test(s.file)).length > RT.MAX_COVERING_SUITES, 'scénario : les suites jamais plafonnées remplissent déjà le plafond', selF.suites.length);
  ok(pick(selF, '_test_writer.mjs')?.reasons.includes('test propre de scripts/writer.mjs') && !dropped(selF, '_test_writer.mjs'), '_test_writer.mjs, test propre de scripts/writer.mjs, est joué', selF.dropped?.filter(d => d.file === '_test_writer.mjs'));
  ok(selF.suites.filter(s => /^_test_cov_/.test(s.file)).length === 0, 'les suites seulement couvrantes sont écartées (plafond plein)', selF.suites.map(s => s.file));

  // Since 0.238.0 the app's code lives in its own repository (orchestrateur-android): android/
  // left this one; the parity document and the app's API contract stay, each with its own test.
  section('3. Ce dépôt : le document de parité et le contrat d’API de l’app ont chacun leur test propre');
  const owned = RT.declaredOwned(fs.readFileSync(path.join(HERE, '_test_android_parity.mjs'), 'utf8'));
  ok(owned.includes('docs/ANDROID-PARITY.md'), '_test_android_parity.mjs déclare « owns: docs/ANDROID-PARITY.md »', owned);
  const ownedContract = RT.declaredOwned(fs.readFileSync(path.join(HERE, '_test_android_contract.mjs'), 'utf8'));
  ok(ownedContract.includes('docs/android-api-contract.json'), '_test_android_contract.mjs déclare « owns: docs/android-api-contract.json »', ownedContract);
  const real = RT.selectTargets(ROOT, ['docs/android-api-contract.json', 'docs/ANDROID-PARITY.md'], { since: 'HEAD', noFull: true, refine: null });
  ok(pick(real, '_test_android_parity.mjs')?.reasons.includes('test propre de docs/ANDROID-PARITY.md') && !dropped(real, '_test_android_parity.mjs'), 'document de parité modifié : le test de parité est joué', real.suites.map(s => s.file));
  ok(pick(real, '_test_android_contract.mjs')?.reasons.includes('test propre de docs/android-api-contract.json') && !dropped(real, '_test_android_contract.mjs'), 'contrat d’API de l’app modifié : le test du contrat est joué', real.suites.map(s => s.file));
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* temp */ }
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
