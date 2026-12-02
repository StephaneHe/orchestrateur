#!/usr/bin/env node
// ============================================================================
// scripts/_test_browser_rule_own_repo.mjs — this repository obeys the browser rule
// ============================================================================
//
// User request (2026-11-26): « la vérification a lancé 27 navigateurs au lieu
// d'un seul par suite. => est-ce que c'est corrigé ? est-ce que les navigateurs
// sont fermés ? » — apply the rule of 0.196.0 to orchestrateur-dev itself: its
// browser suites reuse ONE shared browser, closed at the end, and the rule is
// enforced for this repository instead of being a warning.
//
// Protected, with the declaration of THIS repository and the shipped launcher
// (launchHeadless, real Edge or Chrome):
//   1. a test command run under that declaration gets a shared browser and is
//      red when it breaks the rule;
//   2. every launchHeadless call of the command connects to that browser: no
//      browser of its own is started, no overrun is reported;
//   3. close() ends only the caller's session: the next caller still finds the
//      shared browser, pages of the previous one are gone, and another session
//      open at the same time keeps its pages;
//   4. the shared browser is gone after the command;
//   5. browsers counted by an inner command (a test project's) are not counted
//      again two levels up;
//   5b. the shared browser starts no extension (0.227.6: a service worker of
//      Edge's component extensions made Playwright crash on connect);
//   6. the one suite that cannot comply (_test_headless_browser_guard.mjs, it
//      tests the launcher) is exempt at run time, and that is said.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBrowserDecl, findBrowserExe, exemptionOf, startSharedBrowser, SHARED_BROWSER_ARGS } from './browser-rule.mjs';
import { runTestCommandAsync } from './test-process.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Resolved like a bare import, never as ROOT/node_modules: the full run's code copy
// (.regress/<sha>-code-*) has no node_modules of its own, Node finds the checkout's one above it.
const PLAYWRIGHT = import.meta.resolve('playwright-core');

test('this repository\'s browser suites reuse one shared browser, and the rule is enforced', { skip: !findBrowserExe(process.env) && 'NA : ni Edge ni Chrome' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-rule-own-'));
  try {
    const decl = readBrowserDecl(ROOT);
    const p = path.join(dir, 'p');
    fs.mkdirSync(path.join(p, '.orchestrateur'), { recursive: true });
    fs.writeFileSync(path.join(p, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node suite.mjs', browser: decl }));
    const launcher = pathToFileURL(path.join(ROOT, 'scripts', 'headless-browser.mjs')).href;
    const playwright = PLAYWRIGHT;
    // Two consecutive users of the launcher, as two parts of one browser suite.
    fs.writeFileSync(path.join(p, 'suite.mjs'), `
const { chromium } = await import('${playwright}');
const { launchHeadless } = await import('${launcher}');
for (let i = 0; i < 2; i++) {
  const h = await launchHeadless(chromium, { channel: 'msedge' });
  const left = h.browser.contexts().flatMap(c => c.pages()).filter(pg => pg.url().startsWith('data:')).length;
  const page = await h.browser.newPage();
  await page.goto('data:text/html,<p>part ' + i + '</p>');
  console.log('PART ' + i + ' ' + (await page.textContent('p')) + ' LEFT ' + left);
  await h.close();
}
// Two suites at once on the shared browser: closing one never closes the other's pages.
const a = await launchHeadless(chromium, { channel: 'msedge' });
const b = await launchHeadless(chromium, { channel: 'msedge' });
const pa = await (await a.browser.newContext()).newPage();
const pb = await (await b.browser.newContext()).newPage();
await pa.goto('data:text/html,<p>a</p>');
await a.close();
await pb.goto('data:text/html,<p>still</p>');
console.log('OTHER ' + (await pb.textContent('p')));
await b.close();
console.log('CDP ' + (process.env.ORCH_BROWSER_CDP || 'none'));
`);
    const env = { ...process.env, ORCH_BROWSER_RULE_LOG: path.join(dir, 'ledger.ndjson'), ORCH_BROWSER_GUARD_DIR: path.join(dir, 'guard'), ORCH_TEST_TREE_SAMPLE_MS: '500' };
    // This command stands for a top-level verification: nothing inherited from the suite running this test.
    for (const k of ['ORCH_BROWSER_CDP', 'ORCH_BROWSER_WS', 'ORCH_SHARED_BROWSER']) delete env[k];
    const t = await runTestCommandAsync({ cwd: p, command: 'node', args: ['suite.mjs'], env, timeoutMs: 120_000 });
    assert.equal(t.code, 0, t.out);
    assert.match(t.out, /PART 0 part 0 LEFT 0/, t.out);
    assert.match(t.out, /PART 1 part 1 LEFT 0/, t.out);
    assert.match(t.out, /OTHER still/, 'closing one session leaves the other suite\'s pages open');

    assert.deepEqual({ shared: decl.shared, enforce: decl.enforce }, { shared: true, enforce: true },
      '.orchestrateur/pipeline.json of this repository must declare "browser": {"shared": true, "enforce": true}');
    assert.equal(t.browserRule.launches, 0, `the launcher must connect to the shared browser: ${t.browserRule.text || JSON.stringify(t.browserRule.instances)}`);
    assert.equal(t.browserRule.shared, true);
    assert.equal(t.browserRule.enforced, true);
    assert.equal(t.ok, true, t.out);

    const cdp = /CDP (http:\/\/127\.0\.0\.1:\d+)/.exec(t.out)?.[1];
    assert.ok(cdp, t.out);
    let answered = true;
    try { await fetch(`${cdp}/json/version`, { signal: AbortSignal.timeout(2000) }); } catch { answered = false; }
    assert.equal(answered, false, 'the shared browser is closed after the command');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 0.227.6 — v0.227.3 was refused on this suite: Edge's component extensions started in the shared
// browser, and one service worker attached without a browserContextId made playwright-core throw
// (uncaught) inside connectOverCDP. The shared browser starts without any extension target.
test('the shared browser starts no extension (Playwright cannot attach to their service workers)', { skip: !findBrowserExe(process.env) && 'NA : ni Edge ni Chrome' }, async () => {
  assert.ok(SHARED_BROWSER_ARGS('x').includes('--disable-extensions') && SHARED_BROWSER_ARGS('x').includes('--disable-component-extensions-with-background-pages'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-rule-ext-'));
  const b = startSharedBrowser({ exe: findBrowserExe(process.env), profile, guard: false });
  try {
    assert.ok(!b.error, b.error);
    const seen = new Set();
    // Their workers start a moment after the browser (7 targets within 8 s without the flags).
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 500));
      const list = await (await fetch(`${b.cdp}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
      for (const t of list) if (/^chrome-extension:/.test(t.url || '') || t.type === 'service_worker' || t.type === 'background_page') seen.add(`${t.type} ${t.url}`);
    }
    assert.deepEqual([...seen], [], 'extension targets in the shared browser');
  } finally {
    b.close?.();
    // The killed browser's processes release the profile a moment later.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* temp folder, best effort */ }
  }
});

// The 3 extra browsers of the 2026-11-28 measure: a test project's own command,
// run by a suite, run by the verification — the verification counted them again.
test('browsers counted by an inner command are never counted again two levels up', { skip: !findBrowserExe(process.env) && 'NA : ni Edge ni Chrome' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-rule-nest-'));
  try {
    const q = path.join(dir, 'q');
    fs.mkdirSync(q, { recursive: true });
    const launcher = pathToFileURL(path.join(ROOT, 'scripts', 'headless-browser.mjs')).href;
    const playwright = PLAYWRIGHT;
    const tp = pathToFileURL(path.join(ROOT, 'scripts', 'test-process.mjs')).href;
    fs.writeFileSync(path.join(q, 'two.mjs'), `
const { chromium } = await import('${playwright}');
const { launchHeadless } = await import('${launcher}');
// Open long enough for every level's tree sampling to see them.
for (let i = 0; i < 2; i++) { const h = await launchHeadless(chromium, { channel: 'msedge' }); await new Promise(r => setTimeout(r, 2000)); await h.close(); }
`);
    fs.writeFileSync(path.join(dir, 'middle.mjs'), `
const { runTestCommandAsync } = await import('${tp}');
const env = { ...process.env }; delete env.ORCH_BROWSER_CDP; delete env.ORCH_BROWSER_WS;
const r = await runTestCommandAsync({ cwd: ${JSON.stringify(q)}, command: 'node', args: ['two.mjs'], env, timeoutMs: 90000 });
console.log('INNER ' + r.browserRule.launches);
`);
    // The suite level: middle.mjs runs as its own test command, like a suite under regression.mjs.
    fs.writeFileSync(path.join(dir, 'suite.mjs'), `
const { runTestCommandAsync } = await import('${tp}');
const r = await runTestCommandAsync({ cwd: ${JSON.stringify(dir)}, command: 'node', args: ['middle.mjs'], timeoutMs: 100000 });
console.log(r.out.trim());
console.log('SUITE ' + r.browserRule.launches);
`);
    const env = { ...process.env, ORCH_BROWSER_RULE_LOG: path.join(dir, 'ledger.ndjson'), ORCH_BROWSER_GUARD_DIR: path.join(dir, 'guard'), ORCH_TEST_TREE_SAMPLE_MS: '300' };
    for (const k of ['ORCH_BROWSER_CDP', 'ORCH_BROWSER_WS', 'ORCH_BROWSER_ACCOUNTED']) delete env[k];
    const t = await runTestCommandAsync({ cwd: dir, command: 'node', args: ['suite.mjs'], env, timeoutMs: 120_000 });
    assert.equal(t.code, 0, t.out);
    assert.match(t.out, /INNER 2/, 'the inner command counts its own two browsers');
    assert.match(t.out, /SUITE 0/, t.out);
    assert.equal(t.browserRule.launches, 0, `the outer command must not count them again: ${t.browserRule.text}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The one suite of this repository that cannot share a browser: it tests the
// launcher itself (real launches, owners killed on purpose). Its exemption is
// read at run time and said, never silent.
test('an exempt suite is said, launches its own browsers and is not made red', async () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts', '_test_headless_browser_guard.mjs'), 'utf8'), /^\/\/ browser-rule: exempt \S/m);
  assert.match(exemptionOf(ROOT, process.execPath, [path.join(ROOT, 'scripts', '_test_headless_browser_guard.mjs')]) || '', /launcher itself/);
  assert.equal(exemptionOf(ROOT, process.execPath, [path.join(ROOT, 'scripts', '_test_browser_rule.mjs')]), null, 'the mark quoted in a string does not exempt');
  assert.equal(exemptionOf(ROOT, 'node scripts/regression.mjs --targeted'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-rule-exempt-'));
  try {
    fs.mkdirSync(path.join(dir, '.orchestrateur'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ browser: { shared: true, enforce: true } }));
    fs.writeFileSync(path.join(dir, 'own.mjs'), "// browser-rule: exempt tests a launcher\nconsole.log('CDP ' + (process.env.ORCH_BROWSER_CDP || 'none'));\n");
    const env = { ...process.env, ORCH_BROWSER_RULE_LOG: path.join(dir, 'ledger.ndjson'), ORCH_BROWSER_CDP: 'http://127.0.0.1:9', ORCH_TEST_TREE_SAMPLE_MS: '300' };
    const t = await runTestCommandAsync({ cwd: dir, command: 'node', args: ['own.mjs'], env, timeoutMs: 60_000 });
    assert.equal(t.ok, true, t.out);
    assert.match(t.out, /^\[orchestrateur\] règle du navigateur : suite exemptée \(tests a launcher\)/);
    assert.match(t.out, /CDP none/, 'an exempt suite never sees an outer shared browser');
    assert.equal(t.browserRule.exempt, 'tests a launcher');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
