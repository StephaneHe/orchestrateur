// Loaded with --require (NODE_OPTIONS) into every node process of a test command
// launched by scripts/test-process.mjs (0.194.0): records the pid of every child
// it starts in ORCH_TEST_PIDS, so a process whose parent dies at once (a headless
// browser started by a test file that ends) is still known as the command's.
// Never changes what the call does; any error is swallowed.
'use strict';
const file = process.env.ORCH_TEST_PIDS;
if (file && !global.__orchTestPidsHook) {
  global.__orchTestPidsHook = true;
  const cp = require('child_process');
  const fs = require('fs');
  const note = (c) => { try { if (c && c.pid) fs.appendFileSync(file, `${c.pid} ${process.pid}\n`); } catch { /* never breaks the test */ } return c; };
  for (const k of ['spawn', 'exec', 'execFile', 'fork']) {
    const orig = cp[k];
    if (typeof orig === 'function') cp[k] = function patched(...args) { return note(orig.apply(this, args)); };
  }
  try { require('module').syncBuiltinESMExports(); } catch { /* old node */ }
}
