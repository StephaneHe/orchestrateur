// Loaded with --require (NODE_OPTIONS) into every node process of a test command
// launched by scripts/test-process.mjs (0.194.0): records the pid of every child
// it starts in ORCH_TEST_PIDS, so a process whose parent dies at once (a headless
// browser started by a test file that ends) is still known as the command's.
// 0.196.0 (browser rule, browser-rule.mjs): a child that is a browser is noted
// with its executable, profile, headless flag and the test file that started it
// (« pid ppid ms\tB\texe\tprofile\t0|1\towner »), so the launches are counted even
// when the browser lives shorter than a tree sample.
// Never changes what the call does; any error is swallowed.
'use strict';
require('./no-window.cjs'); // no console window for child processes
const file = process.env.ORCH_TEST_PIDS;
if (file && !global.__orchTestPidsHook) {
  global.__orchTestPidsHook = true;
  const cp = require('child_process');
  const fs = require('fs');
  const path = require('path');
  // Same list as BROWSER_NAMES of browser-rule.mjs (checked by _test_browser_rule.mjs).
  const BROWSERS = ['chrome.exe', 'msedge.exe', 'chromium.exe', 'chrome-headless-shell.exe', 'headless_shell.exe', 'firefox.exe',
    'chrome', 'chromium', 'chromium-browser', 'chrome-headless-shell', 'headless_shell', 'msedge', 'firefox'];
  const TEST_ARG = /(?:\.test|\.spec|_test)\.[A-Za-z]+$|(?:^|[\\/])tests?[\\/][^\\/]+\.[A-Za-z]+$|(?:^|[\\/])_test_[^\\/]+$|(?:^|[\\/])test_[^\\/]+\.py$/;
  let owner = '-';
  try {
    const a = process.argv.slice(1).find(x => TEST_ARG.test(String(x)));
    if (a) owner = path.relative(process.cwd(), a).replace(/\\/g, '/') || a;
  } catch { /* unnamed */ }
  const clean = (s) => String(s).replace(/[\t\r\n]/g, ' ');
  const browserNote = (f, args) => {
    const base = String(f || '').split(/[\\/]/).pop().toLowerCase();
    if (!BROWSERS.includes(base)) return '';
    const a = Array.isArray(args) ? args.map(String) : [];
    const ud = a.find(x => x.startsWith('--user-data-dir='));
    const headless = a.some(x => /^--headless\b/.test(x)) ? 1 : 0;
    return `\tB\t${clean(base)}\t${ud ? clean(ud.slice('--user-data-dir='.length)) : '-'}\t${headless}\t${clean(owner)}`;
  };
  const note = (c, f, args) => {
    try {
      if (c && c.pid) {
        let extra = '';
        try { extra = browserNote(f, args); } catch { /* plain note */ }
        // The time it was noted (0.217.1): the child was ours at that time, so a
        // later process that reuses its pid is never taken for it.
        fs.appendFileSync(file, `${c.pid} ${process.pid} ${Date.now()}${extra}\n`);
      }
    } catch { /* never breaks the test */ }
    return c;
  };
  for (const k of ['spawn', 'exec', 'execFile', 'fork']) {
    const orig = cp[k];
    if (typeof orig === 'function') cp[k] = function patched(...args) { return note(orig.apply(this, args), k === 'exec' ? '' : args[0], Array.isArray(args[1]) ? args[1] : []); };
  }
  try { require('module').syncBuiltinESMExports(); } catch { /* old node */ }
}
