#!/usr/bin/env node
// ============================================================================
// scripts/_test_parallel_suites.mjs — suites run in parallel, bounded, the
// "serial" ones alone, results and failed outputs unchanged (0.74.0)
// ============================================================================
//
// User request (2026-10-12): « Puis fait E » (audit proposal E: run the
// _test_* suites in parallel in regression.mjs). Real child processes (fake
// suites that log when they start and end) through the same runPool +
// runSuite that regression.mjs uses.
// It also checks the report entry regression.mjs writes for a suite (§5), so a
// change of that entry must select this suite (regression-targets.mjs readers):
// reads-output-of: scripts/regression.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPool, runSuite, SERIAL_SUITES, ISOLATED_HEAVY_SUITES, RETRY_ONCE_SUITES, SUITE_TIMEOUT_MS, defaultJobs } from './suite-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-parallel-'));
const LOG = path.join(T, 'intervals.ndjson');
const OUT = path.join(T, 'suite-output');

// A fake suite: logs {name, start, end}, waits ms, exits with code.
const fake = (name, ms, code = 0) => fs.writeFileSync(path.join(T, name), `import fs from 'node:fs';
const start = Date.now();
console.log('début ${name}');
setTimeout(() => {
  fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ name: '${name}', start, end: Date.now() }) + '\\n');
  ${code ? `console.error('échec voulu de ${name}'); console.log('\\n0 ok, 1 KO'); process.exitCode = ${code};` : `console.log('\\n1 ok, 0 KO');`}
}, ${ms});
`);

try {
  const names = ['_test_a.mjs', '_test_b.mjs', '_test_c.mjs', '_test_d.mjs', '_test_e.mjs', '_test_f.mjs', '_test_s1.mjs', '_test_s2.mjs'];
  for (const n of names) fake(n, 700, n === '_test_d.mjs' ? 1 : 0);
  const serial = new Set(['_test_s1.mjs', '_test_s2.mjs']);
  const order = [];
  const tasks = names.map(n => ({ name: n, run: () => runSuite(path.join(T, n), T, { failedOutputDir: OUT }) }));
  const t0 = Date.now();
  const values = await runPool(tasks, { jobs: 3, serial, onResult: (i) => order.push(i) });
  const wall = Date.now() - t0;
  const iv = fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const overlap = (a, b) => a.start < b.end && b.start < a.end;
  const maxConcurrent = Math.max(...iv.map(a => iv.filter(b => b.start <= a.start && b.end > a.start).length));

  console.log('\n── 1. Exécution réellement parallèle, bornée');
  ok(iv.length === names.length, `les ${names.length} suites ont tourné (${iv.length})`);
  ok(maxConcurrent >= 2, `plusieurs suites en même temps (au plus ${maxConcurrent} simultanées)`);
  ok(maxConcurrent <= 3, `borne respectée : jamais plus de 3 (${maxConcurrent})`);
  const sum = values.reduce((a, v) => a + v.durationS * 1000, 0);
  ok(wall < sum * 0.8, `gain réel : ${wall} ms au lieu d'environ ${sum} ms en série`);

  console.log('\n── 2. Suites « série » : toujours seules, jamais en même temps qu’une autre');
  for (const s of serial) {
    const me = iv.find(x => x.name === s);
    const others = iv.filter(x => x.name !== s && overlap(me, x)).map(x => x.name);
    ok(me && !others.length, `${s} a tourné seule${others.length ? ` (chevauche ${others.join(', ')})` : ''}`);
  }

  console.log('\n── 3. Ordre des résultats et sortie des échecs inchangés');
  ok(order.join() === names.map((_, i) => i).join(), `résultats remis dans l'ordre d'origine (${order.join(',')})`);
  ok(values.every((v, i) => v.tail === (names[i] === '_test_d.mjs' ? '0 ok, 1 KO' : '1 ok, 0 KO')), 'dernière ligne de chaque suite à sa place');
  const d = values[names.indexOf('_test_d.mjs')];
  const txt = d.outputFile ? fs.readFileSync(d.outputFile, 'utf8') : '';
  ok(!d.ok && /début _test_d\.mjs/.test(txt) && /échec voulu de _test_d\.mjs/.test(txt) && values.filter(v => v.outputFile).length === 1,
    'la suite en échec garde sa sortie complète (et elle seule)');

  console.log('\n── 4. Réglage du parallélisme');
  ok(defaultJobs({ ORCH_REGRESS_JOBS: '6' }, 20) === 6 && defaultJobs({}, 20) === 4 && defaultJobs({}, 2) === 1 && defaultJobs({ ORCH_REGRESS_JOBS: 'x' }, 8) === 2,
    'ORCH_REGRESS_JOBS, sinon 1/4 des cœurs borné à 1–4');
  const runOne = await runPool([{ name: 'x', run: async () => 1 }, { name: 'y', run: async () => 2 }], { jobs: 1 });
  ok(runOne.join() === '1,2', '--jobs 1 : une suite à la fois, comme avant');

  console.log('\n── 5. Branchement dans regression.mjs et liste des suites « série »');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8');
  ok(/await runPool\(tasks, \{ jobs, serial: SERIAL_SUITES, onResult:/.test(src) && /opt\('--jobs'\)/.test(src) && /defaultJobs\(\)/.test(src), 'runSuites passe par runPool, avec --jobs et SERIAL_SUITES');
  // 0.222.0 added a `leftovers` field next to `output`: the detail and the `output` field stay as
  // before, the extra object is null when there is neither (so a clean suite's entry is unchanged).
  ok(/record\('suite', f, f, r\.ok \? 'OK' : 'KO', `\$\{r\.tail\} \(\$\{r\.durationS\} s, exit \$\{r\.code\}\)`, Object\.keys\(extra\)\.length \? extra : null\)/.test(src)
    && /const extra = \{ \.\.\.\(output \? \{ output \} : \{\}\), \.\.\.\(r\.leftovers \? \{ leftovers: r\.leftovers \} : \{\}\) \};/.test(src),
    'entrée du rapport inchangée (même detail, même champ output, null sans sortie ni processus restant) + champ leftovers par suite');
  // The 500 ms latency cap of the phase 4.B harness suite failed even ALONE (max=515 ms): serial is not enough.
  ok(SERIAL_SUITES.has('_test_phase4b_harness.mjs') && RETRY_ONCE_SUITES.has('_test_phase4b_harness.mjs'), '_test_phase4b_harness.mjs (plafond de latence 500 ms) : en série ET un seul nouvel essai');
  {
    // Same basename as the real suite: first run fails (load spike), second passes.
    const flaky = path.join(T, '_test_phase4b_harness.mjs'), mark = path.join(T, 'flaky.mark');
    fs.writeFileSync(flaky, `import fs from 'node:fs';
if (!fs.existsSync(${JSON.stringify(mark)})) { fs.writeFileSync(${JSON.stringify(mark)}, '1'); console.log('[FAIL] latency max=515 ms'); console.log('\\n0 ok, 1 KO'); process.exit(1); }
console.log('\\n1 ok, 0 KO');
`);
    const r = await runSuite(flaky, T, { failedOutputDir: OUT });
    ok(r.ok && /1 ok, 0 KO/.test(r.tail) && /re-run once/.test(r.out) && /latency max=515/.test(r.out), 'pic de charge isolé : la suite chronométrée repasse au 2e essai, 1er échec gardé dans la sortie');
    const bad = path.join(T, 'bad'); fs.mkdirSync(bad);
    const always = path.join(bad, '_test_phase4b_harness.mjs');
    fs.writeFileSync(always, `console.log('\\n0 ok, 1 KO'); process.exit(1);
`);
    const r2 = await runSuite(always, T, { failedOutputDir: OUT });
    ok(!r2.ok && r2.code === 1 && /re-run once/.test(r2.out) && r2.tail === '0 ok, 1 KO', 'une vraie régression (échec aux deux essais) reste rouge');
    const other = path.join(T, '_test_other_timing.mjs'), mark2 = path.join(T, 'other.mark');
    fs.writeFileSync(other, `import fs from 'node:fs';
if (!fs.existsSync(${JSON.stringify(mark2)})) { fs.writeFileSync(${JSON.stringify(mark2)}, '1'); process.exit(1); }
console.log('\\n1 ok, 0 KO');
`);
    const r3 = await runSuite(other, T, { failedOutputDir: OUT });
    ok(!r3.ok && !/re-run once/.test(r3.out), 'une suite hors liste n’est jamais rejouée');
  }
  for (const s of ['_test_model_backoff.mjs', '_test_permission_prompt.mjs', '_test_neutral_stop.mjs', '_test_responses_shim.mjs', '_test_pool_chef_dispatch.mjs', '_test_pool_p0a.mjs', '_test_queue_api.mjs'])
    ok(SERIAL_SUITES.has(s) && fs.existsSync(path.join(ROOT, 'scripts', s)), `${s} reste en série (suite existante)`);
  // 0.148.0: own cap of the suites known to run close to the default 300 s. Since the audit of
  // 2026-11-29 such a suite is either serial or a declared long isolated suite of the pool.
  for (const [s, ms] of Object.entries(SUITE_TIMEOUT_MS))
    ok(ms > 300_000 && (SERIAL_SUITES.has(s) || ISOLATED_HEAVY_SUITES.has(s)) && fs.existsSync(path.join(ROOT, 'scripts', s)), `${s} : délai propre ${ms / 1000} s, en série ou longue isolée déclarée, suite existante`);
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'suite-runner.mjs'), 'utf8');
  ok(/runNode\(file, cwd, timeoutMs \?\? SUITE_TIMEOUT_MS\[path\.basename\(file\)\](?:, \w+)?\)/.test(runnerSrc),'runSuite applique ce délai propre (sinon 300 s)');

  // Request relayed by the chef (2026-11-29): « l'utilisateur veut des vérifications plus courtes »
  // — 40 of the 48 min of a targeted run were suites played one after the other. A suite serial
  // only for its duration goes to the pool, longest first; a real shared resource keeps it serial.
  console.log('\n── 6. Suites longues isolées : dans le lot parallèle, les plus longues d’abord');
  {
    const L = path.join(T, 'heavy.ndjson');
    const SHORTS = ['_test_h_a.mjs', '_test_h_b.mjs', '_test_h_c.mjs'];
    const record = (name) => `fs.appendFileSync(${JSON.stringify(L)}, JSON.stringify({ name: '${name}', start, end: Date.now() }) + '\\n'); console.log('\\n1 ok, 0 KO');`;
    const timed = (name, ms) => fs.writeFileSync(path.join(T, name), `import fs from 'node:fs';
const start = Date.now();
setTimeout(() => { ${record(name)} }, ${ms});
`);
    // The long suite lasts until the three short ones have ended (cap 30 s), not a fixed time:
    // on a loaded machine (release check of v0.231.1, 2026-11-30, lot of 5.7 s) each node start
    // took ~1 s, the third short one began after a fixed 2.5 s long one had ended and the test
    // went red with a correct pool. Still discriminating: in alphabetical order the long one would
    // start only after _test_h_a ended, so _test_h_a would not overlap it.
    fs.writeFileSync(path.join(T, '_test_h_long.mjs'), `import fs from 'node:fs';
const start = Date.now();
const done = () => { try { const t = fs.readFileSync(${JSON.stringify(L)}, 'utf8'); return ${JSON.stringify(SHORTS)}.every(n => t.includes('"' + n + '"')); } catch { return false; } };
const tick = setInterval(() => { if (done() || Date.now() - start > 30000) { clearInterval(tick); ${record('_test_h_long.mjs')} } }, 50);
`);
    const ns = ['_test_h_a.mjs', '_test_h_b.mjs', '_test_h_long.mjs', '_test_h_c.mjs', '_test_h_s.mjs'];
    timed('_test_h_a.mjs', 300); timed('_test_h_b.mjs', 300); timed('_test_h_c.mjs', 300); timed('_test_h_s.mjs', 200);
    const order = [], launched = [];
    const t0 = Date.now();
    const vals = await runPool(ns.map(n => ({ name: n, run: () => { launched.push(n); return runSuite(path.join(T, n), T, {}); } })),
      { jobs: 2, serial: new Set(['_test_h_s.mjs']), weight: new Map([['_test_h_long.mjs', 600]]), onResult: (i) => order.push(i) });
    const wall = Date.now() - t0;
    const iv = fs.readFileSync(L, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const at = (n) => iv.find(x => x.name === n);
    // Launch order seen by the pool itself, not child clocks that a slow node start can skew.
    ok(launched[0] === '_test_h_long.mjs', `la suite la plus longue démarre en premier, avant les autres de la liste alphabétique (${launched.join(', ')})`);
    ok(order.join() === '0,1,2,3,4' && vals.every(v => v.ok), `résultats toujours remis dans l’ordre d’origine (${order.join(',')})`);
    ok(at('_test_h_s.mjs').start >= Math.max(...iv.filter(x => x.name !== '_test_h_s.mjs').map(x => x.end)), 'la suite « série » tourne seule, après le lot');
    // In alphabetical order the long one would start only after _test_h_a ended, then overlap
    // _test_h_c alone; started first, it runs alongside every short one on the other slot.
    const longRun = at('_test_h_long.mjs');
    const beside = SHORTS.filter(n => at(n).start < longRun.end && longRun.start < at(n).end);
    ok(beside.length === 3, `les courtes tournent à côté de la longue, sur l’autre créneau (${beside.join(', ')} ; lot de ${wall} ms)`, JSON.stringify(iv));
    const def = await runPool([{ name: 'x', run: async () => 1 }, { name: '_test_pipeline_gates.mjs', run: async () => 2 }], { jobs: 1 });
    ok(def.join() === '1,2', 'poids par défaut (ISOLATED_HEAVY_SUITES) : ordre des résultats inchangé');
  }
  {
    const both = [...ISOLATED_HEAVY_SUITES.keys()].filter(s => SERIAL_SUITES.has(s));
    ok(!both.length, `aucune suite à la fois « série » et « longue isolée » (${both.join(', ')})`);
    for (const [s, sec] of ISOLATED_HEAVY_SUITES) {
      const file = path.join(ROOT, 'scripts', s);
      const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      // What made the others serial must be absent: a fixed listening port, the real repository
      // root's logs/ or .regress/, a wall-clock assertion.
      const isolated = /mkdtempSync\(/.test(src)
        && !/\.listen\(\s*[1-9]\d{2,}/.test(src)
        && !/path\.join\(\s*(ROOT|REPO)\s*,\s*'(logs|\.regress)'/.test(src)
        && !/Date\.now\(\)\s*-\s*\w+\s*[<>]/.test(src);
      ok(src && isolated && sec > 0 && (SUITE_TIMEOUT_MS[s] || 0) >= 600_000,
        `${s} : suite existante, isolée (dossier temporaire, ni port fixe, ni racine du dépôt, ni mesure de durée), délai propre ≥ 600 s`);
    }
    const runner = fs.readFileSync(path.join(ROOT, 'scripts', 'suite-runner.mjs'), 'utf8');
    ok(/weight = ISOLATED_HEAVY_SUITES/.test(runner), 'runPool part par défaut des durées de ISOLATED_HEAVY_SUITES (regression.mjs en profite sans option)');
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
