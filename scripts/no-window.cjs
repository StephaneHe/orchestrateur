// No console window for any process the orchestrator starts (0.196.0). User
// request (2026-11-23): « Il y a plein de fenetres node qui s'ouvrent et se
// ferment, de quoi s'agit-il ? ». On Windows a console program started by a
// process without a console (detached child, WMI launch, hidden service) gets a
// NEW visible console unless the launch asks for it hidden.
//
// Loading this file (require, or `import './no-window.cjs'`) makes every
// child_process launch of the process default to `windowsHide: true` (an explicit
// `windowsHide: false` is kept), and hands itself to every child (NODE_OPTIONS
// --require), so a node child that is not one of our files (`node -e …`, a test
// double) hides its own children too. Every repository file that uses
// child_process loads it (checked by _test_no_window.mjs). Never changes anything
// else about a launch; loaded twice = once.
'use strict';
const cp = require('child_process');
const fs = require('fs');

// Forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape.
const SELF = __filename.replace(/\\/g, '/');
const REQUIRE_FLAG = `--require "${SELF}"`;

/** Index of the options argument of a child_process call (pure). */
function optionsIndex(kind, args) {
  if (kind === 'exec' || kind === 'execSync') return 1;
  if (Array.isArray(args[1])) return 2;
  // spawn(file, undefined, options)
  if (args[1] == null && args[2] != null && typeof args[2] === 'object') return 2;
  return 1;
}

/** NODE_OPTIONS that also loads this file (pure; unchanged if already there). */
function withSelf(nodeOptions) {
  const s = String(nodeOptions || '');
  return s.includes(SELF) ? s : `${s} ${REQUIRE_FLAG}`.trim();
}

/**
 * The options of one launch, hidden (pure: returns a copy, never touches the
 * caller's object). `propagate`: the file exists and its path holds no space
 * (NODE_OPTIONS would split it), checked by the caller.
 */
function hiddenOptions(options, propagate, baseEnv) {
  const out = { ...(options || {}) };
  if (out.windowsHide === undefined) out.windowsHide = true;
  if (propagate) {
    const env = out.env || baseEnv;
    if (!String(env.NODE_OPTIONS || '').includes(SELF)) out.env = { ...env, NODE_OPTIONS: withSelf(env.NODE_OPTIONS) };
  }
  return out;
}

/** The call's arguments with hidden options (pure). */
function hiddenArgs(kind, args, propagate, baseEnv) {
  const list = [...args];
  const i = optionsIndex(kind, list);
  const cur = list[i];
  if (cur != null && typeof cur === 'object') list[i] = hiddenOptions(cur, propagate, baseEnv);
  else if (typeof cur === 'function') list.splice(i, 0, hiddenOptions({}, propagate, baseEnv));
  else if (cur == null && i >= list.length - 1) list[i] = hiddenOptions({}, propagate, baseEnv);
  return list;
}

/**
 * PowerShell that starts `commandLine` through Win32_Process Create (outside this
 * process tree) with its window hidden (ShowWindow 0 = SW_HIDE): without
 * ProcessStartupInformation, WMI shows the console of the started program.
 */
function wmiCreateScript(commandLine) {
  const cmd = String(commandLine).replace(/'/g, "''");
  return "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}; "
    + `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${cmd}'; ProcessStartupInformation=$si} | Select-Object -ExpandProperty ReturnValue`;
}

const KINDS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

if (!global.__orchNoWindow) {
  global.__orchNoWindow = true;
  const selfUsable = !/\s/.test(SELF);
  for (const kind of KINDS) {
    const orig = cp[kind];
    if (typeof orig !== 'function') continue;
    cp[kind] = function noWindow(...args) {
      let propagate = false;
      try { propagate = selfUsable && fs.existsSync(SELF); } catch { /* not propagated */ }
      return orig.apply(this, hiddenArgs(kind, args, propagate, process.env));
    };
  }
  // ESM named imports (`import { spawn } from 'node:child_process'`) follow the patch.
  try { require('module').syncBuiltinESMExports(); } catch { /* old node */ }
}

module.exports.SELF = SELF;
module.exports.KINDS = KINDS;
module.exports.optionsIndex = optionsIndex;
module.exports.hiddenOptions = hiddenOptions;
module.exports.hiddenArgs = hiddenArgs;
module.exports.withSelf = withSelf;
module.exports.wmiCreateScript = wmiCreateScript;
