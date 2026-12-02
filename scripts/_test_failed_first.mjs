#!/usr/bin/env node
// ============================================================================
// scripts/_test_failed_first.mjs — after a red targeted run, the next one replays only the red tests
// ============================================================================
// User request (2026-12-01): « si un test échoue, relancer d'abord ce seul test, et ne refaire
// la vérification complète que s'il passe ». Protects: the red tests (suites and HTTP walks
// mixed; browser walks wait for the whole run) are replayed alone; while one stays red the whole targeted run is never started;
// a red test not found or not played is never counted green; no comparable red → normal run with
// a reason. Imports the shipped module, and checks its wiring in regression.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as FF from './failed-first.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

const key = FF.memoryKey({ root: 'I:/Dev/x', argv: ['--targeted', '--no-browser', '--out', 'a.json'] });
ok(key === FF.memoryKey({ root: 'i:\\dev\\x', argv: ['--targeted', '--no-browser', '--out', 'b.json'] }), 'key ignores --out and path case');
ok(key !== FF.memoryKey({ root: 'I:/Dev/x', argv: ['--targeted'] }), 'key depends on the options');
ok(key !== FF.memoryKey({ root: 'I:/Dev/y', argv: ['--targeted', '--no-browser'] }), 'key depends on the folder');

const res = (id, status) => ({ id, status });
const mem = FF.memoryAfter({ key, complete: true, at: 't', results: [res('suite:_test_a.mjs', 'KO'), res('http:boot', 'OK'), res('navigateur:q', 'KO'), res('http:x', 'NA')] });
ok(JSON.stringify(mem.red) === JSON.stringify(['suite:_test_a.mjs', 'navigateur:q']), 'only the KO ids are remembered', JSON.stringify(mem));
ok(FF.memoryAfter({ key, complete: false, results: [res('suite:a', 'KO')] }).red.length === 0, 'an incomplete run remembers nothing');

// Normal-run fallbacks, each with a reason.
for (const [name, args] of [
  ['no memory', { memory: null, key }],
  ['other options', { memory: { ...mem, key: 'other' }, key }],
  ['interrupted', { memory: { ...mem, complete: false }, key }],
  ['newer green (empty red)', { memory: { ...mem, red: [] }, key }],
  ['unreadable id', { memory: { ...mem, red: ['rm -rf /'] }, key }],
  ['disabled', { memory: mem, key, disabled: true }],
]) { const p = FF.plan(args); ok(p.red === null && p.reason, `fallback to the normal run: ${name}`, JSON.stringify(p)); }
// Browser walks share one page prepared by the walks before them: never replayed alone (navigateur:queue-held
// played alone failed on a page never loaded, 2026-12-02); they wait for the whole targeted run.
{
  const pb = FF.plan({ memory: mem, key });
  ok(JSON.stringify(pb.red) === '["suite:_test_a.mjs"]' && JSON.stringify(pb.deferred) === '["navigateur:q"]', 'browser walk left to the whole run, suite replayed', JSON.stringify(pb));
  const only = FF.plan({ memory: { ...mem, red: ['navigateur:q'] }, key });
  ok(only.red === null && /parcours navigateur/.test(only.reason || '') && only.deferred?.[0] === 'navigateur:q', 'only browser walks red → normal run, reason printed', JSON.stringify(only));
}
const memHttp = { ...mem, red: ['suite:_test_a.mjs', 'http:q'] };
const p = FF.plan({ memory: memHttp, key });
ok(p.red?.length === 2 && !p.deferred, 'comparable red → replay list (suites and HTTP walks)', JSON.stringify(p));
const sel = FF.selectionOf(p.red);
ok(sel.suites[0] === '_test_a.mjs' && sel.checks[0] === 'http:q', 'selection splits suites and walks', JSON.stringify(sel));

// Order observed: only the red ones, never the whole run while one stays red.
{
  const calls = [];
  const r = await FF.runFailedFirst({ red: p.red, playRed: async (ids) => { calls.push(['red', ids]); return [res('suite:_test_a.mjs', 'OK'), res('http:q', 'KO')]; }, playFull: async () => { calls.push(['full']); } });
  ok(calls.length === 1 && calls[0][0] === 'red' && calls[0][1].length === 2, 'only the red tests were played', JSON.stringify(calls));
  ok(r.phase === 'red' && r.failed.length === 1 && r.failed[0].id === 'http:q', 'stops in failure, naming the red test', JSON.stringify(r));
}
// Not found / not played / NA is never green.
{
  const calls = [];
  const r = await FF.runFailedFirst({ red: p.red, playRed: async () => [res('http:q', 'NA')], playFull: async () => { calls.push('full'); } });
  ok(!calls.length && r.failed.map(f => f.id).sort().join() === 'http:q,suite:_test_a.mjs', 'missing and NA results stay red, no whole run', JSON.stringify(r));
}
// All green → the whole targeted run once.
{
  const order = [];
  const r = await FF.runFailedFirst({ red: p.red, playRed: async () => { order.push('red'); return p.red.map(id => res(id, 'OK')); }, playFull: async () => { order.push('full'); } });
  ok(order.join() === 'red,full' && r.phase === 'full', 'red tests green → whole run once, after', order.join());
}
// No red → straight to the whole run.
{
  const order = [];
  await FF.runFailedFirst({ red: null, playRed: async () => { order.push('red'); return []; }, playFull: async () => { order.push('full'); } });
  ok(order.join() === 'full', 'no red → normal run only');
}
// Memory file round trip.
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ff-'));
  try {
    const f = FF.memoryPath(d);
    ok(FF.readMemory(f) === null, 'missing file reads as null');
    FF.writeMemory(f, mem);
    ok(FF.readMemory(f)?.red.length === 2, 'memory round trip');
    fs.writeFileSync(f, '{broken');
    ok(FF.readMemory(f) === null, 'unreadable file reads as null');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
// A report of the red phase alone never delivers; the production rule (whole targeted run on the tag) is unchanged.
{
  const { checkReport } = await import('./delivery-gate.mjs');
  const { releaseArgs } = await import('./release-check.mjs');
  const v = checkReport({ tree: 'T1', label: 'worktree', at: 'x', failedFirst: { phase: 'red', incomplete: true }, results: [{ id: 'suite:_test_a.mjs', status: 'OK' }] }, { tree: 'T1' });
  ok(!v.ok && v.reasons.some(r => /seule phase des tests rouges/.test(r)), 'delivery gate refuses a red-phase-only report, even all green', v.reasons.join(' | '));
  ok(checkReport({ tree: 'T1', failedFirst: { phase: 'full', requested: ['suite:a'], failed: [] }, results: [{ id: 'suite:a', status: 'OK' }] }, { tree: 'T1' }).ok, 'a whole run after the red phase delivers');
  ok(releaseArgs({ since: 'v1', out: 'o.json' }).includes('--no-failed-first'), 'release check of a tag always plays the whole targeted run');
}
// End to end on a private copy of the real runner: the order of the runs is observed.
{
  const { spawnSync } = await import('node:child_process');
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ff-e2e-'));
  const REPO = path.join(T, 'repo');
  try {
    fs.mkdirSync(path.join(REPO, 'scripts'), { recursive: true });
    // The runner's static imports (and theirs) follow it into the copy.
    const seen = new Set(), todo = ['regression.mjs', '_regression_sandbox.mjs', 'regression-targets.mjs', 'no-window.cjs', 'test-process-hook.cjs'];
    while (todo.length) {
      const f = todo.pop();
      if (seen.has(f) || !fs.existsSync(path.join(ROOT, 'scripts', f))) continue;
      seen.add(f);
      const text = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
      for (const m of text.matchAll(/(?:^|\n)\s*import\s+(?:[^'"\n]*?\sfrom\s+)?['"]\.\/([\w.-]+\.(?:mjs|cjs))['"]/g)) todo.push(m[1]);
      for (const m of text.matchAll(/require\(\s*['"]\.\/([\w.-]+\.cjs)['"]\s*\)/g)) todo.push(m[1]);
    }
    for (const f of seen) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(REPO, 'scripts', f));
    fs.writeFileSync(path.join(REPO, '.gitignore'), '.regress/\n');
    const git = (...a) => spawnSync('git', ['-C', REPO, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', windowsHide: true });
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'init');
    const LOG = path.join(T, 'runs.txt'), RED = path.join(T, 'still-red');
    // Two suites, uncommitted (a changed suite is always played): each appends its name to LOG when it runs.
    const suite = (name, failWhen) => fs.writeFileSync(path.join(REPO, 'scripts', name),
      `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(LOG)}, '${name}\\n');\n${failWhen ? `if (fs.existsSync(${JSON.stringify(RED)})) { console.log('0 ok, 1 KO'); process.exit(1); }\n` : ''}console.log('1 ok, 0 KO');\n`);
    suite('_test_ff_red.mjs', true); suite('_test_ff_green.mjs', false);
    fs.writeFileSync(RED, '1');
    const ENV = { ...process.env };
    for (const k of ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_REGRESS_PIPELINE_RUN', 'ORCH_REGRESS_PIPELINE_STEP']) delete ENV[k];
    const run = (out) => {
      try { fs.rmSync(LOG, { force: true }); } catch {}
      const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'regression.mjs'), '--targeted', '--no-browser', '--no-stale-stop', '--out', path.join(T, out)], { cwd: REPO, env: ENV, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
      let rep = null; try { rep = JSON.parse(fs.readFileSync(path.join(T, out), 'utf8')); } catch {}
      let ran = []; try { ran = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); } catch {}
      return { code: r.status, out: `${r.stdout}${r.stderr}`, rep, ran };
    };
    const r1 = run('r1.json');
    ok(r1.code !== 0 && r1.ran.includes('_test_ff_red.mjs') && r1.ran.includes('_test_ff_green.mjs'), `first targeted run: whole selection, red (${r1.ran.join(', ')})`, r1.out.slice(-800));
    const r2 = run('r2.json');
    ok(r2.ran.join() === '_test_ff_red.mjs', `next run, still red: ONLY the red test was played (${r2.ran.join(', ')})`, r2.out.slice(-800));
    ok(r2.code !== 0 && /ARRÊTÉE AUX TESTS ROUGES : suite:_test_ff_red\.mjs/.test(r2.out) && r2.rep?.failedFirst?.incomplete, 'stops in failure naming the red test, report marked incomplete', r2.out.slice(-600));
    fs.rmSync(RED, { force: true });
    const r3 = run('r3.json');
    ok(r3.code === 0 && r3.ran[0] === '_test_ff_red.mjs' && r3.ran.includes('_test_ff_green.mjs') && r3.rep?.failedFirst?.phase === 'full' && !r3.rep.failedFirst.incomplete,
      `red test green again: then the whole targeted run (${r3.ran.join(', ')})`, r3.out.slice(-800));
    const r4 = run('r4.json');
    ok(r4.code === 0 && /non applicable — dernier passage vert/.test(r4.out) && r4.ran.length === 2, 'after a green run: normal run, reason printed', r4.out.slice(-600));
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
}
// Wiring in the shipped runner.
{
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8');
  ok(/failed-first\.mjs/.test(src) && /runFailedFirst/.test(src), 'regression.mjs runs the red tests first');
  ok(/--no-failed-first/.test(src), 'regression.mjs has --no-failed-first');
  ok(/failedFirst/.test(src), 'regression.mjs traces the red phase in its report');
}

console.log(`\n${pass} OK · ${fail} KO`);
process.exit(fail ? 1 : 0);
