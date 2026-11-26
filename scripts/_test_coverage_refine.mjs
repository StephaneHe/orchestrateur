#!/usr/bin/env node
// Protects the finer targeted selection by coverage map (coverage-map.mjs).
// User request (2026-11-26, verbatim): « Je vois qu'il y a 139 tests en cours.
// Est-ce que le developpement qui a été fait a vraiment besoin d'autant ? » —
// « Il reste 90 tests à faire, c'est trop long. Arrête les » — « Puis fait affiner ».
// A change limited to one function selects only the suites that execute it
// (real V8 coverage of real node processes, on a git fixture); every doubt
// keeps the usual selection and says why: map absent, suite changed since the
// map, lines changed since the map; a map made on an older version of the file
// is translated through the diff; a refinement never empties the selection;
// the targeted regression (selectTargets) applies it under the idle-time policy only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import * as CM from './coverage-map.mjs';
import { selectForChanged, changedSince } from './pipeline-speed.mjs';
import { selectTargets } from './regression-targets.mjs';
import { refinedText } from './pipeline-engine.mjs';

let fails = 0, n = 0;
const ok = (c, m) => { n++; if (c) console.log(`  ok  ${m}`); else { fails++; console.log(`  KO  ${m}`); } };

// ---- 1. pure parts ---------------------------------------------------------
{
  const src = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\na();\n';
  const end = src.length;
  const aStart = 0, aEnd = src.indexOf('}\n') + 1;
  const bStart = src.indexOf('function b'), bEnd = src.indexOf('}\n', bStart) + 1;
  const fns = [{ ranges: [{ startOffset: 0, endOffset: end, count: 1 }] }, { ranges: [{ startOffset: aStart, endOffset: aEnd, count: 1 }] }, { ranges: [{ startOffset: bStart, endOffset: bEnd, count: 0 }] }];
  const lines = CM.executedLines(src, fns);
  ok(lines.includes(2) && !lines.includes(5) && lines.includes(7), `executedLines : corps de a exécuté, corps de b non (${lines.join(',')})`);
  const pairs = CM.toPairs([1, 2, 3, 7, 9, 8]);
  ok(JSON.stringify(pairs) === '[1,3,7,9]' && CM.anyInPairs(pairs, [8]) && !CM.anyInPairs(pairs, [5]), 'toPairs / anyInPairs');
  const h = CM.parseHunks('@@ -3,0 +4,2 @@\n+x\n+y\n@@ -10,2 +12 @@\n');
  ok(h.length === 2 && h[0].oldCount === 0 && h[1].newCount === 1, 'parseHunks');
  const tr = CM.translateLines([2, 5, 13, 4], h);
  // B lines 4-5 and 12 are new (unknown in A); 13 = A line 12 (+2 then -1)
  ok(tr.mapped.size === 2 && tr.mapped.has(2) && tr.mapped.has(12) && tr.unknown === 2,`translateLines : décalage et ligne nouvelle inconnue (${[...tr.mapped]}, ${tr.unknown})`);
  const touched = CM.touchedOldLines([{ oldStart: 2, oldCount: 0, newStart: 3, newCount: 1 }], 'a\n\nb\nc');
  ok(touched.has(1) && touched.has(3), 'touchedOldLines : une insertion touche les lignes non vides voisines');
}

// ---- 2. git fixture with a real coverage map -------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-covmap-'));
const g = (...a) => { const r = gitSync(['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')} : ${r.stderr}`); return r.stdout; };
const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
const LIB = 'export function alpha(x) {\n  return x + 1;\n}\n\nexport function beta(x) {\n  return x * 2;\n}\n\nexport function gamma(x) {\n  return x - 1;\n}\n';
const SUITES = { alpha: 'if (alpha(1) !== 2) process.exit(1);', beta: 'if (beta(2) !== 4) process.exit(1);' };
const isTest = (f) => /^scripts\/_test_/.test(f);
const cfg = { targetedTestCommand: 'node scripts/run.mjs {files}' };
const mapFile = () => CM.mapPath(dir);
function buildMap() {
  const entries = [];
  for (const k of Object.keys(SUITES)) {
    const cov = path.join(dir, '.regress', 'cov', k);
    fs.rmSync(cov, { recursive: true, force: true });
    fs.mkdirSync(cov, { recursive: true });
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', `_test_${k}.mjs`)], { cwd: dir, env: { ...process.env, NODE_V8_COVERAGE: cov }, windowsHide: true });
    if (r.status !== 0) throw new Error(`suite ${k} rouge`);
    const files = gitSync(['-C', dir, 'ls-files'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
    const lines = CM.collectCoverage(cov, dir, files);
    CM.ensureBlobs(dir, [path.join(dir, 'scripts', `_test_${k}.mjs`), ...[...lines.keys()].map(f => path.join(dir, f))]);
    entries.push({ suite: `scripts/_test_${k}.mjs`, suiteBlob: CM.blobSha(fs.readFileSync(path.join(dir, 'scripts', `_test_${k}.mjs`))),
      files: new Map([...lines].map(([f, l]) => [f, { blob: CM.blobSha(fs.readFileSync(path.join(dir, f))), lines: l }])) });
    fs.rmSync(cov, { recursive: true, force: true });
  }
  return CM.recordSuites(dir, entries);
}
const select = () => selectForChanged({ cwd: dir, cfg, changed: changedSince(dir, 'HEAD'), isTest, lean: true, from: 'HEAD' });
const names = (sel) => (sel.files || []).map(f => path.posix.basename(f)).sort().join(',');
const reset = () => g('checkout', '--', '.');

try {
  g('init', '-q');
  write('.gitignore', '.regress/\n');
  write('lib.mjs', LIB);
  for (const [k, body] of Object.entries(SUITES)) write(`scripts/_test_${k}.mjs`, `import { ${k} } from '../lib.mjs';\n${body}\n`);
  g('add', '-A'); g('commit', '-q', '-m', 'fixture');

  // map absent: usual selection, said
  write('lib.mjs', LIB.replace('x * 2', 'x * 2 + 0'));
  let sel = select();
  ok(names(sel) === '_test_alpha.mjs,_test_beta.mjs' && sel.refined && !sel.refined.used && /absente/.test(sel.refined.files[0].why), `carte absente : sélection habituelle, dit (${names(sel)})`);
  reset();

  ok(buildMap() === 2 && fs.existsSync(mapFile()), 'carte enregistrée (couverture V8 réelle) dans .regress/coverage-map.json');
  const m = CM.readMap(dir);
  ok(m.suites['scripts/_test_alpha.mjs']?.files['lib.mjs'], 'la carte relève lib.mjs exécuté par la suite alpha');

  // a change limited to one function: only the suite that executes it
  write('lib.mjs', LIB.replace('x * 2', 'x * 3'));
  sel = select();
  ok(names(sel) === '_test_beta.mjs', `changement limité à beta ⇒ seule la suite qui l'exécute (${names(sel)})`);
  ok(sel.refined.used && sel.refined.before === 2 && sel.refined.kept === 1 && sel.refined.dropped.some(d => /_test_alpha/.test(d.test) && /n’exécute aucune ligne modifiée de lib\.mjs/.test(d.reason)), 'la suite écartée est listée avec sa raison');
  ok(/finesse par la carte de couverture/.test(refinedText(sel.refined)) && /1 retenu\(s\) sur 2/.test(refinedText(sel.refined)), `texte de l’étape : ${refinedText(sel.refined)}`);
  reset();

  // both functions changed: both suites
  write('lib.mjs', LIB.replace('x * 2', 'x * 3').replace('x + 1', 'x + 1 + 0'));
  ok(names(select()) === '_test_alpha.mjs,_test_beta.mjs', 'alpha et beta changés ⇒ les deux suites');
  reset();

  // an insertion inside alpha's body: alpha's suite
  write('lib.mjs', LIB.replace('  return x + 1;', '  const y = x;\n  return y + 1;'));
  ok(names(select()) === '_test_alpha.mjs', 'ligne insérée dans alpha ⇒ la suite alpha');
  reset();

  // only gamma (executed by nobody): the refinement never empties the selection
  write('lib.mjs', LIB.replace('x - 1', 'x - 2'));
  sel = select();
  ok(names(sel) === '_test_alpha.mjs,_test_beta.mjs' && !sel.refined.used && /sélection habituelle gardée/.test(sel.refined.why), 'aucune suite n’exécute le changement ⇒ jamais vidée, sélection habituelle gardée');
  reset();

  // a suite changed since the map is kept
  write('lib.mjs', LIB.replace('x * 2', 'x * 3'));
  write('scripts/_test_alpha.mjs', `import { alpha, beta } from '../lib.mjs';\n${SUITES.alpha}\nbeta(1);\n`);
  ok(names(select()) === '_test_alpha.mjs,_test_beta.mjs', 'suite modifiée depuis la carte ⇒ gardée');
  reset();

  // the map saw an older version: lines shifted since are translated through the diff
  write('lib.mjs', `// header\n// more\n${LIB}`);
  g('add', '-A'); g('commit', '-q', '-m', 'shift');
  write('lib.mjs', `// header\n// more\n${LIB.replace('x * 2', 'x * 3')}`);
  ok(names(select()) === '_test_beta.mjs', 'carte d’une version antérieure : lignes décalées traduites, seule beta');
  reset();
  // a line changed since the map: unknown ⇒ kept
  write('lib.mjs', `// header\n// more\n${LIB.replace('x + 1', 'x + 1 + 0')}`);
  g('add', '-A'); g('commit', '-q', '-m', 'alpha changed after the map');
  write('lib.mjs', `// header\n// more\n${LIB.replace('x + 1', 'x + 2')}`);
  ok(names(select()) === '_test_alpha.mjs,_test_beta.mjs', 'lignes modifiées depuis la carte ⇒ gardées (doute)');
  reset();

  // the targeted regression (regression-targets.mjs): under noFull only
  write('lib.mjs', `// header\n// more\n${LIB.replace('x + 1', 'x + 1 + 0').replace('x * 2', 'x * 3')}`);
  const st = selectTargets(dir, ['lib.mjs'], { since: 'HEAD', noFull: true });
  const stNames = st.suites.map(s => s.file).join(',');
  ok(stNames === '_test_beta.mjs' && st.dropped.some(d => d.file === '_test_alpha.mjs' && /carte de couverture/.test(d.reason)) && st.refined?.used, `selectTargets --no-full : seule beta, alpha listée écartée (${stNames})`);
  const stFull = selectTargets(dir, ['lib.mjs'], { since: 'HEAD', noFull: false });
  ok(stFull.suites.map(s => s.file).join(',') === '_test_alpha.mjs,_test_beta.mjs' && !stFull.refined, 'sans --no-full (aucune complète a posteriori) : aucune finesse');
  const stNoCap = selectTargets(dir, ['lib.mjs'], { since: 'HEAD', noFull: true, cap: false });
  ok(stNoCap.suites.length === 2, '--no-cap (contrôle de mise en prod) : aucune finesse');
  reset();
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 3. wiring -------------------------------------------------------------
{
  const root = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
  const reg = fs.readFileSync(path.join(root, 'scripts', 'regression.mjs'), 'utf8');
  ok(/flag\('--coverage-map'\)/.test(reg) && /NODE_V8_COVERAGE: covDir/.test(reg) && /recordSuites\(/.test(reg), 'regression.mjs --coverage-map relève la couverture de chaque suite');
  const pj = JSON.parse(fs.readFileSync(path.join(root, '.orchestrateur', 'pipeline.json'), 'utf8'));
  ok(pj.idleRegression.full.includes('--coverage-map'), 'la complète a posteriori tient la carte à jour');
}

console.log(`\n${n - fails}/${n} OK`);
process.exit(fails ? 1 : 0);
