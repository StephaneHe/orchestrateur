#!/usr/bin/env node
// ============================================================================
// scripts/_test_browser_rule.mjs — one browser, one session per test suite (0.196.0)
// ============================================================================
//
// User rule (2026-11-23): « des tests qui n'utilisent qu'un seul navigateur et
// une seule session : ça ne devrait pas être géré par l'orchestrateur ? tous
// les musiciens doivent appliquer cette règle », then « go pour la règle du
// navigateur ». Protected:
//   1. the counting (pure): hook notes and tree samples merged by pid, browser
//      sub-processes and children of a browser never counted, inner commands'
//      browsers excluded; more than one launch breaks the rule, said in French;
//   2. the hook's browser list is the module's (single list);
//   3. real test commands (sync and async launchers, fake browser executable):
//      two launches by one test file are counted and named, written to the
//      ledger, said in the output; one launch passes; `enforce` makes the
//      result red, and the engine's failure reason says the rule;
//   4. nested commands: browsers counted by an inner command are not counted
//      again by the outer one;
//   5. the shared browser (real Edge, NA without it): declared ⇒ started before
//      the command, ORCH_BROWSER_CDP answers, killed and its profile gone after;
//   6. every musician turn that writes tests or code receives the rule (real
//      dispatch.mjs), the chef never;
//   7. the static audit: launch sites, shared use, exemption, classification.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import {
  BROWSER_NAMES, parseHookLine, browserInstances, browserVerdict, profileArg, writesTests, browserTestRule,
  scanSource, isTestPath, classifyProject, auditProject, fixText, findBrowserExe, lastObservations, resolveLaunches, callCount,
} from './browser-rule.mjs';
import { runTestCommandSync, runTestCommandAsync } from './test-process.mjs';
import { writesCode } from './code-principles.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ── 1. counting (pure) ──────────────────────────────────────────────────────
test('hook lines are parsed, browsers merged by pid, sub-processes ignored', () => {
  assert.deepEqual(parseHookLine('12 3'), { pid: 12, ppid: 3, browser: null });
  const b = parseHookLine('40 7\tB\tmsedge.exe\tC:\\t\\p1\t1\ttests/a.test.mjs');
  assert.deepEqual(b.browser, { exe: 'msedge.exe', profile: 'C:\\t\\p1', headless: true, owner: 'tests/a.test.mjs' });
  assert.equal(parseHookLine('x'), null);
  assert.equal(profileArg('chrome.exe --user-data-dir="C:\\a b\\p" --headless'), 'C:\\a b\\p');
  const known = new Map([
    [40, { pid: 40, ppid: 7, name: 'msedge.exe', cmd: 'msedge.exe --headless --user-data-dir=C:\\t\\p1' }],
    [41, { pid: 41, ppid: 40, name: 'msedge.exe', cmd: 'msedge.exe --type=renderer' }],
    [42, { pid: 42, ppid: 40, name: 'msedge.exe', cmd: 'msedge.exe --no-sandbox' }], // child of a browser
    [50, { pid: 50, ppid: 8, name: 'chrome.exe', cmd: 'chrome.exe --headless --user-data-dir=C:\\t\\p2' }],
    [60, { pid: 60, ppid: 8, name: 'node.exe', cmd: 'node tests/b.test.mjs' }],
    [70, { pid: 70, ppid: 9, name: 'firefox.exe', cmd: 'firefox.exe -contentproc 3' }],
  ]);
  const inst = browserInstances({ known, noted: '40 7\tB\tmsedge.exe\tC:\\t\\p1\t1\ttests/a.test.mjs\n60 1\n', ownerOf: (p) => (p.pid === 50 ? 'tests/b.test.mjs' : null) });
  assert.deepEqual(inst.map(i => i.pid).sort(), [40, 50]);
  assert.equal(inst.find(i => i.pid === 40).seen, 'hook+tree');
  assert.deepEqual(browserInstances({ known, noted: '', exclude: [40, 50] }), []);
  const v = browserVerdict(inst);
  assert.equal(v.ok, false);
  assert.equal(v.launches, 2);
  assert.equal(v.profiles, 2);
  assert.match(v.text, /règle du navigateur non respectée : 2 navigateurs lancés par cette suite de tests — msedge\.exe ×1, chrome\.exe ×1 \(lancés par tests\/a\.test\.mjs, tests\/b\.test\.mjs\)/);
  assert.match(v.text, /un seul navigateur et une seule session/);
  assert.match(browserVerdict(inst, { enforced: true, shared: true }).text, /NON RESPECTÉE \(imposée pour ce projet\).*ORCH_BROWSER_CDP/);
  assert.equal(browserVerdict(inst.slice(0, 1)).ok, true);
  assert.equal(browserVerdict([]).ok, true);
});

// ── 2. one list ─────────────────────────────────────────────────────────────
test('the hook mirrors the browser list of browser-rule.mjs', () => {
  const hook = read('scripts/test-process-hook.cjs');
  const m = /const BROWSERS = (\[[\s\S]*?\]);/.exec(hook);
  assert.ok(m, 'BROWSERS list in the hook');
  assert.deepEqual(JSON.parse(m[1].replace(/'/g, '"')), [...BROWSER_NAMES]);
  assert.ok(!/export const BROWSER_NAMES = /.test(read('scripts/test-process.mjs')), 'test-process.mjs re-exports, never redefines');
});

// ── 3/4. real commands with a fake browser executable ──────────────────────
// A copy of node named chrome.exe: started with « -e <code> -- <browser args> ».
function fakeBrowserExe(dir) {
  const exe = path.join(dir, process.platform === 'win32' ? 'chrome.exe' : 'chrome');
  try { fs.linkSync(process.execPath, exe); } catch { fs.copyFileSync(process.execPath, exe); }
  return exe;
}
function project(dir, { decl = null, launches = 2 } = {}, exe) {
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  if (decl) { fs.mkdirSync(path.join(dir, '.orchestrateur'), { recursive: true }); fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node tests/two.test.mjs', browser: decl })); }
  fs.writeFileSync(path.join(dir, 'tests', 'two.test.mjs'), `
import { spawn } from 'node:child_process';
const exe = ${JSON.stringify(exe)};
const one = (i) => new Promise(r => { const c = spawn(exe, ['-e', 'setTimeout(()=>{},1200)', '--', '--headless', '--user-data-dir=' + process.env.TEMP + '/prof' + i], { stdio: 'ignore' }); c.on('exit', r); });
for (let i = 0; i < ${launches}; i++) await one(i);
console.log('ok ' + ${launches});
`);
}
const envFor = (ledger) => ({ ...process.env, ORCH_BROWSER_RULE_LOG: ledger, ORCH_TEST_TREE_SAMPLE_MS: '500', ORCH_SHARED_BROWSER: '0' });

test('a real test command that launches two browsers is counted, named, logged; enforce makes it red', async () => {
  const dir = tmpDir('browser-rule-');
  try {
    const exe = fakeBrowserExe(dir);
    const ledger = path.join(dir, 'ledger.ndjson');
    const p = path.join(dir, 'p');
    project(p, {}, exe);
    const t = runTestCommandSync({ cwd: p, command: 'node tests/two.test.mjs', env: envFor(ledger), timeoutMs: 60_000 });
    assert.equal(t.code, 0, t.out);
    assert.equal(t.ok, true, 'not enforced: still green');
    assert.equal(t.browserRule.launches, 2, JSON.stringify(t.browserRule));
    assert.ok(t.browserRule.instances.every(i => i.owner === 'tests/two.test.mjs'), JSON.stringify(t.browserRule.instances));
    assert.match(t.out, /\[orchestrateur\] règle du navigateur non respectée : 2 navigateurs/);
    const obs = [...lastObservations(fs.readFileSync(ledger, 'utf8')).values()][0];
    assert.equal(obs.ok, false);
    assert.equal(obs.launches, 2);

    const a = await runTestCommandAsync({ cwd: p, command: 'node', args: ['tests/two.test.mjs'], env: envFor(ledger), timeoutMs: 60_000 });
    assert.equal(a.browserRule.launches, 2, 'async launcher counts too');

    const one = path.join(dir, 'one');
    project(one, { launches: 1 }, exe);
    fs.writeFileSync(path.join(one, 'tests', 'two.test.mjs'), fs.readFileSync(path.join(one, 'tests', 'two.test.mjs'), 'utf8').replace(/i < 2/, 'i < 1'));
    const o = runTestCommandSync({ cwd: one, command: 'node tests/two.test.mjs', env: envFor(ledger), timeoutMs: 60_000 });
    assert.equal(o.browserRule.launches, 1);
    assert.equal(o.browserRule.ok, true);
    assert.ok(!/règle du navigateur/.test(o.out));

    const enf = path.join(dir, 'enf');
    project(enf, { decl: { enforce: true } }, exe);
    const e = runTestCommandSync({ cwd: enf, command: 'node tests/two.test.mjs', env: envFor(ledger), timeoutMs: 60_000 });
    assert.equal(e.code, 0);
    assert.equal(e.ok, false, 'enforced: red');
    assert.match(e.out, /NON RESPECTÉE \(imposée pour ce projet\)/);
    const { suiteFailWhy } = await import('./pipeline-engine.mjs');
    assert.match(suiteFailWhy('la suite échoue', 'node tests/two.test.mjs', e), /tests verts, mais règle du navigateur NON RESPECTÉE/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('nested commands: the outer one never counts what an inner one counted', async () => {
  const dir = tmpDir('browser-rule-nest-');
  try {
    const exe = fakeBrowserExe(dir);
    const ledger = path.join(dir, 'ledger.ndjson');
    const p = path.join(dir, 'p');
    project(p, {}, exe);
    const tp = path.join(ROOT, 'scripts', 'test-process.mjs').replace(/\\/g, '/');
    fs.writeFileSync(path.join(p, 'outer.mjs'), `
const { runTestCommandAsync } = await import('file:///${tp}');
const r = await runTestCommandAsync({ cwd: process.cwd(), command: 'node', args: ['tests/two.test.mjs'], timeoutMs: 60000 });
console.log('INNER ' + (r.browserRule ? r.browserRule.launches : 'none'));
`);
    const t = await runTestCommandAsync({ cwd: p, command: 'node', args: ['outer.mjs'], env: envFor(ledger), timeoutMs: 90_000 });
    assert.match(t.out, /INNER 2/, t.out);
    assert.equal(t.browserRule.launches, 0, JSON.stringify(t.browserRule));
    assert.equal(t.browserRule.ok, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── 5. shared browser (real Edge or Chrome) ─────────────────────────────────
test('a declared shared browser is started before the command and gone after it', { skip: !findBrowserExe(process.env) && 'NA : ni Edge ni Chrome' }, async () => {
  const dir = tmpDir('browser-rule-shared-');
  try {
    const p = path.join(dir, 'p');
    fs.mkdirSync(path.join(p, '.orchestrateur'), { recursive: true });
    fs.writeFileSync(path.join(p, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node t.mjs', browser: { shared: true, enforce: true } }));
    fs.writeFileSync(path.join(p, 't.mjs'), `
const cdp = process.env.ORCH_BROWSER_CDP;
const r = await fetch(cdp + '/json/version');
const j = await r.json();
console.log('CDP ' + cdp + ' WS ' + (process.env.ORCH_BROWSER_WS || '').slice(0, 5) + ' BROWSER ' + j.Browser);
`);
    const env = { ...process.env, ORCH_BROWSER_RULE_LOG: path.join(dir, 'l.ndjson'), ORCH_BROWSER_GUARD_DIR: path.join(dir, 'guard') };
    delete env.ORCH_BROWSER_CDP;
    const t = await runTestCommandAsync({ cwd: p, command: 'node', args: ['t.mjs'], env, timeoutMs: 90_000 });
    assert.equal(t.code, 0, t.out);
    assert.ok(t.ok, t.out);
    const m = /CDP http:\/\/127\.0\.0\.1:(\d+) WS ws:\/\/ BROWSER (\S+)/.exec(t.out);
    assert.ok(m, t.out);
    assert.equal(t.browserRule.launches, 0, 'the shared browser is not one of the suite’s launches');
    assert.equal(t.browserRule.shared, true);
    let answered = true;
    try { await fetch(`http://127.0.0.1:${m[1]}/json/version`, { signal: AbortSignal.timeout(2000) }); } catch { answered = false; }
    assert.equal(answered, false, 'the shared browser is killed after the command');
    const obs = JSON.parse(fs.readFileSync(path.join(dir, 'l.ndjson'), 'utf8').trim().split('\n').pop());
    assert.equal(obs.shared, true);
    assert.equal(obs.sharedError, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── 6. every musician is told ───────────────────────────────────────────────
test('the rule reaches every turn that writes tests or code, never the chef', () => {
  assert.match(browserTestRule(), /ONE browser and ONE session/);
  assert.match(browserTestRule(), /ORCH_BROWSER_CDP/);
  for (const k of ['03-rouge', '04-rouge-vert', '05-vert', 'refactor', 'livrer']) assert.ok(writesTests(k, writesCode), k);
  for (const k of ['01-comprendre', '02-concevoir', 'revue']) assert.ok(!writesTests(k, writesCode), k);
  const src = read('scripts/dispatch.mjs');
  const at = src.indexOf('br.browserTestRule()');
  assert.ok(at > 0 && src.slice(src.lastIndexOf('if (!CHEF_TARGET && !DUAL_BRANCH && !dualSynthesis)', at), at).length < 1200, 'injected in the chef-excluded block');

  const root = tmpDir('browser-rule-dispatch-');
  try {
    const proj = path.join(root, 'projects', 'labo');
    const chef = path.join(root, 'projects', 'chef');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(chef, { recursive: true });
    fs.mkdirSync(path.join(root, 'logs'));
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
      projects: [{ name: 'chef', path: chef }, { name: 'labo', path: proj }] }));
    const dump = path.join(root, 'prompts.ndjson');
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: root, CLAUDE_BIN: path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs'), FAKE_CLAUDE_DUMP_PROMPT: dump,
      FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9' };
    for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET']) delete env[k];
    const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 120_000, windowsHide: true });
    const prompts = () => { try { return fs.readFileSync(dump, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    const r = run(['labo', 'Ajoute un test du formulaire']);
    const ps = prompts();
    assert.ok(ps.length > 0, `no prompt (code ${r.status}) ${(r.stderr || '').slice(-300)}`);
    assert.ok(ps.every(p => p.prompt.split('BROWSER TESTS (user rule').length === 2), 'block once in a musician turn');
    fs.rmSync(dump, { force: true });
    run(['chef', 'Fais le point']);
    const c = prompts();
    assert.ok(c.length > 0 && c.every(p => !/BROWSER TESTS \(user rule/.test(p.prompt)), 'never the chef');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── 7. static audit ─────────────────────────────────────────────────────────
test('the audit finds launch sites, shared use and exemptions, and classifies', () => {
  assert.equal(scanSource('const b = await chromium.launch({ headless: true });\nawait chromium.launch();').launches, 2);
  assert.equal(scanSource('// chromium.launch()\nconst x = 1;').launches, 0, 'commented out');
  assert.equal(scanSource('browser = p.chromium.launch(headless=True)').launches, 1);
  assert.equal(scanSource('driver = webdriver.Chrome(options=o)').launches, 1);
  assert.ok(scanSource('const b = await chromium.connectOverCDP(process.env.ORCH_BROWSER_CDP)').shared);
  assert.equal(scanSource('// browser-rule: exempt tests the launcher itself\nlaunchHeadless(c)').exempt, 'tests the launcher itself');
  for (const f of ['tests/a.test.mjs', 'test_ui.py', 'tests/conftest.py', 'scripts/_test_x.mjs', 'e2e/login.spec.ts', 'playwright.config.ts']) assert.ok(isTestPath(f), f);
  for (const f of ['src/app.js', 'README.md', 'node_modules/x/test/a.js']) assert.ok(!isTestPath(f), f);

  const two = classifyProject([{ file: 'tests/a.test.mjs', launches: 1 }, { file: 'tests/b.test.mjs', launches: 1 }]);
  assert.equal(two.status, 'non-conforme');
  assert.match(fixText('demo', two), /"browser": \{"shared": true\}.*ORCH_BROWSER_CDP.*"enforce": true/);
  assert.equal(classifyProject([{ file: 'tests/conftest.py', launches: 1 }]).status, 'conforme');
  assert.equal(classifyProject([]).status, 'sans-navigateur');
  assert.equal(classifyProject([{ file: 'scripts/_test_a.mjs', launches: 1 }, { file: 'scripts/_test_b.mjs', launches: 1 }], { perFile: true }).status, 'conforme', 'one suite per file');
  assert.equal(classifyProject([{ file: 'tests/a.test.mjs', launches: 1 }], { observed: { ok: false, launches: 3, at: '2026-11-23' } }).status, 'non-conforme', 'seen at run time');
  assert.equal(classifyProject([{ file: 'tests/a.test.mjs', launches: 3, exempt: 'raison' }]).status, 'sans-navigateur');

  // A helper that wraps the launch: its calls in the test files are the launches.
  const helper = { file: 'test/helpers/browser.js', text: 'async function launchTestBrowser(o) {\n  return await chromium.launch({ headless: true, ...o });\n}\nmodule.exports = { launchTestBrowser };\n' };
  const users = ['a', 'b', 'c'].map(n => ({ file: `test/${n}-e2e.js`, text: `const b = await launchTestBrowser();\nawait b.close();\n` }));
  const resolved = resolveLaunches([helper, ...users]);
  assert.deepEqual(resolved.map(f => [f.file, f.launches]), [['test/a-e2e.js', 1], ['test/b-e2e.js', 1], ['test/c-e2e.js', 1]]);
  const viaHelper = classifyProject(resolved);
  assert.equal(viaHelper.status, 'non-conforme');
  assert.ok(viaHelper.reasons.some(r => /launchTestBrowser\(\) de test\/helpers\/browser\.js, appelé dans 3 fichier/.test(r)), viaHelper.reasons.join(' | '));
  assert.equal(callCount('function f(){}\nf(); f ();\nx.f();', 'f'), 2);
  // A pytest session fixture is the suite's one browser, used by every test.
  const conftest = { file: 'tests/conftest.py', text: '@pytest.fixture(scope="session")\ndef pw_browser():\n    browser = pw.chromium.launch(headless=True)\n    yield browser\n' };
  const pyUsers = [{ file: 'tests/test_a.py', text: 'def test_a(pw_browser):\n    pass\n' }];
  assert.equal(classifyProject(resolveLaunches([conftest, ...pyUsers])).status, 'conforme');

  const dir = tmpDir('browser-rule-audit-');
  try {
    fs.mkdirSync(path.join(dir, 'tests'));
    fs.writeFileSync(path.join(dir, 'tests', 'a.test.mjs'), 'await chromium.launch()\n');
    fs.writeFileSync(path.join(dir, 'tests', 'b.test.mjs'), 'await chromium.launch()\n');
    const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true });
    git('init', '-q'); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
    const c = auditProject(dir);
    assert.equal(c.status, 'non-conforme');
    assert.deepEqual(c.files.map(f => f.file).sort(), ['tests/a.test.mjs', 'tests/b.test.mjs']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the engine says a broken rule in the musician’s log', () => {
  const src = read('scripts/pipeline-engine.mjs');
  assert.match(src, /subtype: 'pipeline_browser_rule'/);
  assert.match(src, /if \(t\.browserRule && !t\.browserRule\.ok\) reportBrowserRule/);
});
