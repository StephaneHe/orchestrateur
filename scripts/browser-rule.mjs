#!/usr/bin/env node
// ============================================================================
// scripts/browser-rule.mjs — one browser, one session per test suite (0.196.0)
// ============================================================================
//
// User rule (2026-11-23): « des tests qui n'utilisent qu'un seul navigateur et
// une seule session : ça ne devrait pas être géré par l'orchestrateur ? tous
// les musiciens doivent appliquer cette règle », then « go pour la règle du
// navigateur ». Closing what a test command leaves open is test-process.mjs's
// job (0.194.0) and launchHeadless's (0.195.0); this module adds the missing
// half: a test suite (one test command launched by test-process.mjs) starts AT
// MOST ONE browser, with one profile, for all its tests.
//
//   - Counted by the code, for every musician: every browser a test command
//     starts is seen twice — by the hook (test-process-hook.cjs notes each
//     browser a node process spawns: executable, profile, headless, test file)
//     and by the tree sampling (a browser process that is not a sub-process of
//     another browser). More than one launch ⇒ the rule is broken: said in the
//     test output, in the musician's log (pipeline event) and in the ledger
//     `logs/browser-rule.ndjson`.
//   - A shared browser, provided by the orchestrator: a project that declares
//     `.orchestrateur/pipeline.json` → `"browser": {"shared": true}` gets ONE
//     headless browser per test command, started before it and killed (with its
//     profile) after it; its address is in ORCH_BROWSER_CDP (http) and
//     ORCH_BROWSER_WS (websocket). Tests connect to it (Playwright
//     connectOverCDP / connect_over_cdp, Selenium debuggerAddress, Puppeteer
//     connect) instead of launching their own.
//   - Enforced, once a project is compliant: `"browser": {"enforce": true}`
//     makes a test command that starts more than one browser RED (never
//     delivered with a broken rule again).
//   - Nested commands (regression.mjs runs each suite through test-process.mjs):
//     a browser counted by an inner command is not counted again by the outer
//     one (ORCH_BROWSER_ACCOUNTED).
//   - The rule is told to every musician turn that writes tests or code
//     (data/browser-test-rule.md, injected by dispatch.mjs).
//   - Audit: `node scripts/browser-rule.mjs audit [--project p] [--json]
//     [--md <file>]` reads the tracked test files of every project of
//     config.json (launch sites, shared-browser use) plus the ledger, and says
//     which project is not compliant and how to fix it. Read only; the report
//     names private projects: write it outside the repository.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import { killProvenTree } from './proc-tree.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RULE_FILE = path.join(ROOT, 'data', 'browser-test-rule.md');

// ── Browsers ─────────────────────────────────────────────────────────────────
/** Executables of the browsers a test may start (headless or not). Mirrored in test-process-hook.cjs. */
export const BROWSER_NAMES = Object.freeze(['chrome.exe', 'msedge.exe', 'chromium.exe', 'chrome-headless-shell.exe', 'headless_shell.exe', 'firefox.exe',
  'chrome', 'chromium', 'chromium-browser', 'chrome-headless-shell', 'headless_shell', 'msedge', 'firefox']);
export const isBrowserName = (name) => BROWSER_NAMES.includes(String(name || '').toLowerCase());
/** A browser's own sub-process (renderer, GPU, crashpad, Firefox content): not a launch. */
const isSubProcess = (cmd) => /\s--type=|\s-contentproc\b/.test(` ${cmd || ''}`);

/** --user-data-dir of a command line or an argv (pure). */
export function profileArg(cmdOrArgs) {
  const s = Array.isArray(cmdOrArgs) ? cmdOrArgs.map(String).join(' ') : String(cmdOrArgs || '');
  const m = /--user-data-dir=(?:"([^"]+)"|(\S+))/.exec(s) || /\s-profile\s+(?:"([^"]+)"|(\S+))/.exec(` ${s}`);
  return m ? (m[1] || m[2]) : null;
}

/**
 * One line of the hook's file (pure): « pid ppid » and, for a browser,
 * « \tB\t<exe>\t<profile|->\t<0|1>\t<test file|-> ».
 */
export function parseHookLine(line) {
  const [head, kind, exe, profile, headless, owner] = String(line || '').replace(/\r$/, '').split('\t');
  const [pid, ppid] = String(head || '').trim().split(' ').map(Number);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const browser = kind === 'B' ? { exe: exe || '', profile: profile && profile !== '-' ? profile : null, headless: headless === '1', owner: owner && owner !== '-' ? owner : null } : null;
  return { pid, ppid: Number.isInteger(ppid) ? ppid : null, browser };
}

/**
 * The browsers a test command launched (pure): from the hook's notes and from
 * the processes seen in its tree (`known`: Map pid → {pid, ppid, name, cmd}).
 * A browser sub-process, or a browser whose parent is a browser, is not a
 * launch. `exclude`: pids counted by an inner test command (or provided by the
 * orchestrator). `ownerOf(proc, known)` names the test file of a sampled one.
 */
export function browserInstances({ known = new Map(), noted = '', exclude = [], ownerOf = () => null } = {}) {
  const ex = new Set((exclude || []).map(Number));
  const out = new Map();
  for (const line of String(noted || '').split('\n')) {
    const n = parseHookLine(line);
    if (!n?.browser || ex.has(n.pid)) continue;
    out.set(n.pid, { pid: n.pid, exe: n.browser.exe, profile: n.browser.profile, headless: n.browser.headless, owner: n.browser.owner, seen: 'hook' });
  }
  for (const p of known.values()) {
    if (ex.has(p.pid) || !isBrowserName(p.name) || isSubProcess(p.cmd)) continue;
    const parent = known.get(p.ppid);
    // A browser started by another browser (Edge's msedge.exe hands over to a new process) is the same launch.
    if ((parent && isBrowserName(parent.name)) || (out.has(p.ppid) && !out.has(p.pid))) continue;
    const prev = out.get(p.pid);
    out.set(p.pid, {
      pid: p.pid, exe: prev?.exe || p.name, profile: prev?.profile || profileArg(p.cmd), headless: prev?.headless || /--headless\b/.test(p.cmd || ''),
      owner: prev?.owner || ownerOf(p, known) || null, seen: prev ? 'hook+tree' : 'tree',
    });
  }
  return [...out.values()];
}

/** « msedge.exe ×3 (lancés par tests/a.test.mjs ×2, tests/b.test.mjs) » (pure, French: discussion language). */
export function instancesText(instances) {
  const list = instances || [];
  if (!list.length) return '';
  const exes = new Map();
  for (const i of list) exes.set(i.exe, (exes.get(i.exe) || 0) + 1);
  const owners = new Map();
  for (const i of list) if (i.owner) owners.set(i.owner, (owners.get(i.owner) || 0) + 1);
  const ex = [...exes].map(([e, n]) => `${e} ×${n}`).join(', ');
  const ow = [...owners].map(([o, n]) => (n > 1 ? `${o} ×${n}` : o)).join(', ');
  return `${ex}${ow ? ` (lancés par ${ow})` : ''}`;
}

/**
 * The rule's verdict for one test command (pure).
 * → {ok, launches, profiles, enforced, shared, instances, text}
 */
export function browserVerdict(instances, { enforced = false, shared = false } = {}) {
  const list = instances || [];
  const launches = list.length;
  const profiles = new Set(list.map((x, i) => (x.profile ? path.resolve(x.profile).toLowerCase() : `#${i}`))).size;
  const ok = launches <= 1;
  const how = shared
    ? 'le navigateur partagé est fourni dans ORCH_BROWSER_CDP : s’y connecter au lieu d’en lancer un'
    : 'déclarer "browser": {"shared": true} dans .orchestrateur/pipeline.json pour recevoir un navigateur partagé (ORCH_BROWSER_CDP), ou lancer un seul navigateur pour toute la suite';
  const text = ok ? '' : `règle du navigateur ${enforced ? 'NON RESPECTÉE (imposée pour ce projet)' : 'non respectée'} : ${launches} navigateurs lancés par cette suite de tests — ${instancesText(list)}. Une suite de tests = un seul navigateur et une seule session, fermés à la fin ; ${how}.`;
  return { ok, launches, profiles, enforced: !!enforced, shared: !!shared, instances: list.slice(0, 20), text };
}

// ── Project declaration ──────────────────────────────────────────────────────
/** `.orchestrateur/pipeline.json` → browser {shared, enforce, exe} of the copy `cwd` (never throws). */
export function readBrowserDecl(cwd) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cwd, '.orchestrateur', 'pipeline.json'), 'utf8'));
    const b = j && typeof j.browser === 'object' && j.browser ? j.browser : {};
    return { shared: b.shared === true, enforce: b.enforce === true, exe: typeof b.exe === 'string' && b.exe ? b.exe : null };
  } catch { return { shared: false, enforce: false, exe: null }; }
}

/** The browser started for a shared session: ORCH_SHARED_BROWSER_EXE, the declaration, then Edge, then Chrome. */
export function findBrowserExe(env = process.env, declared = null) {
  const pf = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const p = env.ProgramFiles || 'C:\\Program Files';
  const cands = [env.ORCH_SHARED_BROWSER_EXE, declared,
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe')].filter(Boolean);
  return cands.find(c => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// 0.217.1: the pid and what is proven to descend from it, never `/T` (stale parent
// ids), never a later process that reuses the pid (`notAfter`: it was ours then).
const killTree = (pid, notAfter) => { try { killProvenTree(pid, { notAfter }); } catch { /* gone */ } };

/**
 * Command line of the shared browser. 0.227.6: no extension at all, as Playwright's own launch.
 * Edge starts 7 component extensions otherwise; one of their service workers attached without a
 * browserContextId crashes connectOverCDP (playwright-core assert in _onAttachedToTarget, an
 * uncaught throw: the test process dies) — v0.227.3 refused on _test_browser_rule_own_repo.mjs.
 */
export const SHARED_BROWSER_ARGS = (profile) => Object.freeze(['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-component-extensions-with-background-pages', 'about:blank']);

/**
 * Starts the shared headless browser of one test command (synchronous: both
 * launchers of test-process.mjs call it before spawning). `profile`: a folder
 * inside the command's private temp folder, removed with it. Guarded by
 * browser-guard.mjs (killed if this process dies first).
 * → {pid, cdp, ws, env, close()} or {error}
 */
export function startSharedBrowser({ exe, profile, timeoutMs = 20_000, guard = true, env = process.env } = {}) {
  if (!exe) return { error: 'aucun navigateur trouvé (Edge, Chrome ; ORCH_SHARED_BROWSER_EXE)' };
  try { fs.mkdirSync(profile, { recursive: true }); } catch (e) { return { error: e.message }; }
  const portFile = path.join(profile, 'DevToolsActivePort');
  let child;
  try {
    child = spawn(exe, SHARED_BROWSER_ARGS(profile), { stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch (e) { return { error: e.message }; }
  // Edge's msedge.exe may hand over to a new browser process and exit at once:
  // the browser is found by its profile (its own folder), never by the first pid.
  const launcher = child.pid;
  const launchedAt = Date.now();
  let releases = [];
  const close = () => {
    if (launcher && pidAlive(launcher)) killTree(launcher, launchedAt);
    const seenAt = Date.now();
    for (const p of pidsByProfile(profile)) if (pidAlive(p)) killTree(p, seenAt);
    for (const r of releases) r();
    releases = [];
  };
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let text = '';
    try { text = fs.readFileSync(portFile, 'utf8'); } catch { /* not yet */ }
    const [port, wsPath] = text.split(/\r?\n/);
    if (/^\d+$/.test(port || '') && wsPath) {
      const pids = pidsByProfile(profile);
      if (guard) for (const p of pids) { try { releases = [...releases, guardBrowser({ pid: p, profile, env })]; } catch { /* close() still runs */ } }
      const cdp = `http://127.0.0.1:${port}`;
      const ws = `ws://127.0.0.1:${port}${wsPath}`;
      // `pids` includes the launcher: an outer command must not count it either.
      return { pid: pids[0] || launcher, pids: [...new Set([...pids, launcher].filter(Boolean))], cdp, ws, env: { ORCH_BROWSER_CDP: cdp, ORCH_BROWSER_WS: ws }, close };
    }
    sleepSync(100);
  }
  close();
  return { error: `le navigateur partagé n’a pas ouvert son port de débogage en ${Math.round(timeoutMs / 1000)} s (${path.basename(exe)})` };
}

/**
 * The shared browser of a whole regression run that no test command wraps
 * (regression.mjs started directly): without it, each of its suites would
 * start its own. Null when not declared, already provided, or turned off.
 * → {env, pids, close()} | {error} | null
 */
export function startRunBrowser({ cwd, env = process.env } = {}) {
  const decl = readBrowserDecl(cwd);
  if (!decl.shared || env.ORCH_BROWSER_CDP || env.ORCH_SHARED_BROWSER === '0') return null;
  // `orch-browser-` directly under the temp folder: the guard may remove it if this process dies.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-browser-'));
  const drop = () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* reaped later */ } };
  const s = startSharedBrowser({ exe: findBrowserExe(env, decl.exe), profile, env });
  if (s.error) { drop(); return { error: s.error }; }
  return { env: s.env, pids: s.pids, close: () => { s.close(); drop(); } };
}

// ── Runtime exemption ────────────────────────────────────────────────────────
// A comment line of its own: the mark quoted inside a string never counts.
const EXEMPT_LINE_RE = /^[ \t]*(?:\/\/|#)[ \t]*browser-rule:[ \t]*exempt\b[ \t]*(\S.*)$/m;
/**
 * Why a test command that runs ONE marked node file is outside the rule (a
 * suite that tests the launcher itself cannot share a browser), else null.
 * `command` + `args` (argv) or `command` alone (a shell string).
 */
export function exemptionOf(cwd, command, args = []) {
  const argv = args.length ? [command, ...args] : (/^"?(\S*?node(?:\.exe)?)"?\s+"?([^"\s]+\.mjs)"?\s*$/i.exec(String(command || '')) || []).slice(1);
  if (argv.length !== 2 || !/(?:^|[\\/])node(?:\.exe)?$/i.test(String(argv[0])) || !/\.mjs$/.test(String(argv[1]))) return null;
  try { return EXEMPT_LINE_RE.exec(fs.readFileSync(path.resolve(cwd || '.', argv[1]), 'utf8'))?.[1].trim() || null; } catch { return null; }
}

/** Pids of the browser processes (not sub-processes) running on this profile folder. */
function pidsByProfile(profile) {
  if (process.platform !== 'win32') {
    const r = spawnSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8' });
    return String(r.stdout || '').split('\n').filter(l => l.includes(profile) && !/--type=/.test(l)).map(l => Number(l.trim().split(/\s+/)[0])).filter(Boolean);
  }
  const lit = `'${String(profile).replace(/'/g, "''")}'`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Property ProcessId,CommandLine | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains(${lit}) -and -not $_.CommandLine.Contains('--type=') } | ForEach-Object { $_.ProcessId }`],
  { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return String(r.stdout || '').split(/\r?\n/).map(Number).filter(n => Number.isInteger(n) && n > 0 && n !== process.pid);
}

/** Registers a browser started without Playwright in the machine-wide guard (headless-browser.mjs). → release() */
function guardBrowser({ pid, profile = null, env = process.env }) {
  const dir = env.ORCH_BROWSER_GUARD_DIR || path.join(os.tmpdir(), 'orchestrateur-browser-guard');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${pid}-${process.pid}.json`);
  // The guard only ever removes a temporary profile (removeProfile checks it).
  fs.writeFileSync(file, JSON.stringify({ ownerPid: process.pid, browserPid: pid, profile, since: new Date().toISOString() }));
  try {
    const g = spawn(process.execPath, [path.join(HERE, 'browser-guard.mjs'), file], { detached: true, stdio: 'ignore', windowsHide: true });
    g.on('error', () => {});
    g.unref();
  } catch { /* reaped at the next launchHeadless */ }
  return () => { try { fs.unlinkSync(file); } catch { /* gone */ } };
}

// ── Ledger ───────────────────────────────────────────────────────────────────
/** Where observations go: ORCH_BROWSER_RULE_LOG ('0' = nowhere), else logs/ of this checkout; never under a test root. */
export function ledgerFile(env = process.env) {
  if (env.ORCH_BROWSER_RULE_LOG === '0') return null;
  if (env.ORCH_BROWSER_RULE_LOG) return env.ORCH_BROWSER_RULE_LOG;
  if (env.DISPATCH_ROOT_FOR_TESTS) return null;
  return path.join(ROOT, 'logs', 'browser-rule.ndjson');
}

/** Appends one observation (never throws). */
export function recordObservation(obs, env = process.env) {
  const file = ledgerFile(env);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(obs)}\n`);
    return true;
  } catch { return false; }
}

/** Last observation per copy (pure on the ledger's text). → Map cwd(lower) → obs */
export function lastObservations(text) {
  const m = new Map();
  for (const l of String(text || '').split('\n')) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (o?.cwd) m.set(path.resolve(o.cwd).toLowerCase(), o);
  }
  return m;
}

// ── Rule told to the musicians ───────────────────────────────────────────────
/** Steps that write tests (and those that write code: they may add one). */
export const TEST_WRITING_STEPS = Object.freeze(['rouge', 'rouge-vert', 'corriger-rouge', 'reproduire', 'tests-instables', 'liste-tests']);

export function writesTests(stepKey, writesCode = () => false) {
  const id = String(stepKey || '').replace(/^\d+-/, '');
  return TEST_WRITING_STEPS.includes(id) || writesCode(id);
}

/** Block appended to a musician's prompt (single source: data/browser-test-rule.md). */
export function browserTestRule() {
  return `\n\n---\n${fs.readFileSync(RULE_FILE, 'utf8').trim()}`;
}

// ── Static audit (read only) ─────────────────────────────────────────────────
/** Calls that start a browser, in the test languages of the fleet. */
export const LAUNCH_PATTERNS = Object.freeze([
  /\b(?:chromium|firefox|webkit)\s*\.\s*(?:launch|launchPersistentContext|launch_persistent_context|launchServer|launch_server)\s*\(/g,
  /\bpuppeteer\s*\.\s*launch\s*\(/g,
  /\bwebdriver\s*\.\s*(?:Chrome|Edge|Firefox|ChromiumEdge)\s*\(/g,
  /\.forBrowser\s*\(/g,
  /\bnew\s+(?:ChromeDriver|EdgeDriver|FirefoxDriver)\s*\(/g,
  /\blaunchHeadless\s*\(/g,
]);
/** Use of a browser provided from outside (the orchestrator's shared one). */
export const SHARED_PATTERNS = Object.freeze([/\bORCH_BROWSER_(?:CDP|WS)\b/, /\bconnect(?:OverCDP|_over_cdp)\s*\(/]);
/** A file that opts out, with its reason: « browser-rule: exempt <reason> ». */
const EXEMPT_RE = /browser-rule:\s*exempt\b\s*(.*)/;

const stripComments = (text) => String(text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1').replace(/^\s*#[^\n]*/gm, '');

// A function that wraps a launch (a test helper): its calls are the launches.
const DEF_RE = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)|^[ \t]*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)\n]*\)\s*(?::\s*[^{\n]+)?\{|\bdef\s+([A-Za-z_]\w*)\s*\(|\bfun\s+([A-Za-z_]\w*)\s*\(/gm;
const NOT_WRAPPERS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'main', 'run', 'setup', 'test', 'it', 'describe', 'constructor']);
/** Python fixture shared by the whole session (or module): its browser is the suite's one. */
const SESSION_FIXTURE_RE = /@pytest\.fixture\(\s*scope\s*=\s*["'](?:session|package|module)["'][^)]*\)\s*$/;

/**
 * What one test file does with browsers (pure).
 * → {launches, sites: [{wrapper|null}], shared, exempt}
 */
export function scanSource(text) {
  const code = stripComments(text);
  const sites = [];
  for (const re of LAUNCH_PATTERNS) {
    for (const m of code.matchAll(new RegExp(re.source, re.flags))) {
      let wrapper = null, defAt = -1;
      for (const d of code.slice(Math.max(0, m.index - 4000), m.index).matchAll(DEF_RE)) {
        const name = d.slice(1).find(Boolean);
        if (name && !NOT_WRAPPERS.has(name)) { wrapper = name; defAt = Math.max(0, m.index - 4000) + d.index; }
      }
      if (wrapper && SESSION_FIXTURE_RE.test(code.slice(Math.max(0, defAt - 200), defAt).trimEnd())) wrapper = null;
      sites.push({ wrapper });
    }
  }
  const ex = EXEMPT_RE.exec(String(text || ''));
  return { launches: sites.length, sites, shared: SHARED_PATTERNS.some(re => re.test(code)), exempt: ex ? (ex[1].trim().slice(0, 160) || 'sans raison') : null };
}

/** Calls of `name` in a source, its definitions excluded (pure). */
export function callCount(text, name) {
  const code = stripComments(text);
  const esc = name.replace(/[$]/g, '\\$');
  const all = (code.match(new RegExp(`(?<![\\w$.])${esc}\\s*\\(`, 'g')) || []).length;
  const defs = (code.match(new RegExp(`(?:\\bfunction\\s+|\\bdef\\s+|\\bfun\\s+)${esc}\\s*\\(`, 'g')) || []).length
    + (code.match(new RegExp(`^[ \\t]*(?:async\\s+)?${esc}\\s*\\([^)\\n]*\\)\\s*(?::[^{\\n]+)?\\{`, 'gm')) || []).length;
  return Math.max(0, all - defs);
}

/**
 * Launches per file once helpers are resolved (pure): a launch inside a helper
 * called from other test files counts once per call, where it is called.
 * `files`: [{file, text}] (every test file). → [{file, launches, shared, exempt, via[]}]
 */
export function resolveLaunches(files) {
  const scans = files.map(f => ({ ...f, s: scanSource(f.text) }));
  const wrappers = new Map();
  for (const f of scans) for (const site of f.s.sites) if (site.wrapper) wrappers.set(site.wrapper, f.file);
  const calledElsewhere = new Map();
  for (const [name, home] of wrappers) {
    const callers = scans.filter(f => f.file !== home).map(f => ({ file: f.file, n: callCount(f.text, name) })).filter(c => c.n > 0);
    if (callers.length) calledElsewhere.set(name, callers);
  }
  return scans.map(f => {
    const own = f.s.sites.filter(site => !site.wrapper || !calledElsewhere.has(site.wrapper)).length;
    const via = [...calledElsewhere].flatMap(([name, callers]) => callers.filter(c => c.file === f.file).map(c => ({ name, n: c.n, from: wrappers.get(name) })));
    return { file: f.file, launches: own + via.reduce((s, v) => s + v.n, 0), shared: f.s.shared, exempt: f.s.exempt, via };
  }).filter(f => f.launches || f.shared || f.exempt);
}

/** A tracked file that belongs to the tests (pure, on its repo-relative path). */
export function isTestPath(f) {
  const p = String(f).replace(/\\/g, '/');
  if (!/\.(?:m?[jt]sx?|cjs|py|kts?|java)$/i.test(p) || /(^|\/)node_modules\//.test(p)) return false;
  const base = p.split('/').pop();
  return /(^|\/)(?:tests?|__tests__|e2e|spec|androidTest)\//i.test(p) || /(?:\.test|\.spec|_test)\.[a-z]+$/i.test(base)
    || /^test_.+\.py$/i.test(base) || /^conftest\.py$/i.test(base) || /^_test_/i.test(base) || /^_regression_browser\.mjs$/.test(base)
    || /(?:playwright|vitest|jest)\.config\./i.test(base) || /global[-_.]?setup/i.test(base);
}

/** A file shared by the whole suite (fixture or setup), not a test of its own (pure). */
const isSharedSetup = (f) => /(^|\/)(?:conftest\.py|global[-_.]?setup[^/]*|fixtures?[^/]*|helpers?[^/]*|setup[^/]*)$/i.test(String(f).replace(/\\/g, '/'));

/**
 * Compliance of one project (pure), from its scanned files
 * [{file, launches, shared, exempt}] and its last ledger observation.
 * `perFile`: each test file is its own suite (the orchestrator's regression.mjs).
 * → {status: 'sans-navigateur'|'conforme'|'non-conforme', reasons[], files[]}
 */
export function classifyProject(files, { perFile = false, observed = null, decl = {} } = {}) {
  const scanned = (files || []).filter(f => !f.exempt);
  const launching = scanned.filter(f => f.launches > 0);
  const total = launching.reduce((s, f) => s + f.launches, 0);
  const sharedUse = scanned.some(f => f.shared);
  const reasons = [];
  if (perFile) {
    for (const f of launching) if (f.launches > 1) reasons.push(`${f.file} : ${f.launches} lancements de navigateur dans une même suite`);
  } else if (launching.length > 1) {
    reasons.push(`${total} lancements de navigateur répartis dans ${launching.length} fichiers de test (${launching.slice(0, 6).map(f => f.file).join(', ')}${launching.length > 6 ? ', …' : ''})`);
  } else if (launching.length === 1 && launching[0].launches > 1) {
    reasons.push(`${launching[0].launches} lancements de navigateur dans ${launching[0].file}`);
  }
  const helpers = new Map();
  for (const f of launching) for (const v of f.via || []) helpers.set(v.name, { from: v.from, files: (helpers.get(v.name)?.files || 0) + 1 });
  if (reasons.length && helpers.size) reasons.push(`lancements faits par ${[...helpers].map(([n, h]) => `${n}() de ${h.from}, appelé dans ${h.files} fichier(s)`).join(', ')}`);
  if (observed && observed.ok === false) reasons.push(`à l’exécution (${String(observed.at || '').slice(0, 10)}) : ${observed.launches} navigateurs lancés par une même commande de tests — ${observed.instancesText || ''}`.trim());
  const status = reasons.length ? 'non-conforme' : (launching.length || sharedUse || observed?.launches ? 'conforme' : 'sans-navigateur');
  const notes = [];
  if (status === 'conforme' && launching.length === 1 && !sharedUse && !isSharedSetup(launching[0].file) && !perFile) notes.push('un seul point de lancement : à confirmer à l’exécution (pas dans un beforeEach ni une fixture par test)');
  if (decl.enforce) notes.push('règle imposée (browser.enforce)');
  else if (decl.shared) notes.push('navigateur partagé déclaré (browser.shared)');
  return { status, reasons, notes, files: launching.map(f => ({ file: f.file, launches: f.launches })), exempt: (files || []).filter(f => f.exempt).map(f => ({ file: f.file, reason: f.exempt })), sharedUse };
}

/** How a non-compliant project is brought into line (pure, French). */
export function fixText(project, c) {
  if (c.status !== 'non-conforme') return '';
  return `${project} : (1) déclarer "browser": {"shared": true} dans .orchestrateur/pipeline.json ; (2) remplacer les lancements (${c.files.map(f => `${f.file} ×${f.launches}`).join(', ') || 'vus à l’exécution'}) par UNE fixture partagée de la suite (globalSetup / fixture de session) qui se connecte à ORCH_BROWSER_CDP s’il est défini (Playwright connectOverCDP, Python connect_over_cdp, Selenium debuggerAddress), sinon lance un seul navigateur fermé à la fin ; un nouveau contexte par test au besoin, jamais un nouveau navigateur ; (3) vérifier que la commande de tests ne lance plus qu’un navigateur, puis "enforce": true.`;
}

function trackedFiles(dir) {
  const r = gitSync(['ls-files', '-z'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return String(r.stdout || '').split('\0').filter(Boolean);
}

/** Static audit of one project copy (read only). */
export function auditProject(dir, { observed = null } = {}) {
  const files = trackedFiles(dir);
  if (!files) return { status: 'hors-git', reasons: ['pas un dépôt git lisible'], notes: [], files: [], exempt: [] };
  const texts = [];
  for (const f of files.filter(isTestPath)) {
    const abs = path.join(dir, f);
    try { if (fs.statSync(abs).size > 2_000_000) continue; texts.push({ file: f, text: fs.readFileSync(abs, 'utf8') }); } catch { continue; }
  }
  const scanned = resolveLaunches(texts);
  let perFile = false;
  try { perFile = /regression\.mjs/.test(JSON.parse(fs.readFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), 'utf8')).testCommand || ''); } catch { /* none */ }
  return classifyProject(scanned, { perFile, observed, decl: readBrowserDecl(dir) });
}

/** Audit of every project of a config.json. → [{project, cwd, ...classification, fix}] */
export function auditFleet(config, { only = null, ledgerText = '' } = {}) {
  const seen = lastObservations(ledgerText);
  return (config?.projects || [])
    .map(p => ({ name: p?.name, dir: p?.path || p?.cwd }))
    .filter(p => p.name && p.dir && (!only || p.name === only))
    .map(p => {
      const observed = seen.get(path.resolve(p.dir).toLowerCase()) || null;
      const c = fs.existsSync(p.dir) ? auditProject(p.dir, { observed }) : { status: 'absent', reasons: ['dossier absent'], notes: [], files: [], exempt: [] };
      return { project: p.name, cwd: p.dir, ...c, fix: fixText(p.name, c) };
    });
}

/** Markdown report (pure, French). */
export function auditMarkdown(rows) {
  const bad = rows.filter(r => r.status === 'non-conforme');
  const ok = rows.filter(r => r.status === 'conforme');
  const lines = ['# Règle du navigateur — audit de la flotte', '', `Une suite de tests = un seul navigateur et une seule session. Non conformes : ${bad.length} ; conformes : ${ok.length} ; sans navigateur : ${rows.filter(r => r.status === 'sans-navigateur').length}.`, ''];
  if (bad.length) {
    lines.push('## Non conformes', '');
    for (const r of bad) lines.push(`- **${r.project}** — ${r.reasons.join(' ; ')}`, `  - Mise en conformité : ${r.fix}`);
    lines.push('');
  }
  if (ok.length) {
    lines.push('## Conformes', '');
    for (const r of ok) lines.push(`- **${r.project}** — ${r.files.map(f => `${f.file} ×${f.launches}`).join(', ') || 'navigateur partagé'}${r.notes.length ? ` (${r.notes.join(' ; ')})` : ''}${r.exempt.length ? ` — exemptés : ${r.exempt.map(e => `${e.file} (${e.reason})`).join(', ')}` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const isMain = (() => { try { return path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url); } catch { return false; } })();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : null; };
  if (cmd === 'audit') {
    const cfgPath = opt('--config') || path.join(ROOT, 'config.json');
    const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    let ledgerText = '';
    const lf = opt('--ledger') || ledgerFile();
    try { if (lf) ledgerText = fs.readFileSync(lf, 'utf8'); } catch { /* none yet */ }
    const rows = auditFleet(config, { only: opt('--project'), ledgerText });
    if (rest.includes('--json')) console.log(JSON.stringify(rows, null, 2));
    else {
      const md = auditMarkdown(rows);
      const out = opt('--md');
      if (out) { fs.writeFileSync(out, md); console.log(`écrit : ${out}`); }
      console.log(md);
    }
    process.exit(rows.some(r => r.status === 'non-conforme') ? 1 : 0);
  } else if (cmd === 'ledger') {
    const lf = ledgerFile();
    let text = '';
    try { text = fs.readFileSync(lf, 'utf8'); } catch { /* empty */ }
    const n = Number(opt('--n')) || 20;
    for (const l of text.trim().split('\n').filter(Boolean).slice(-n)) {
      try { const o = JSON.parse(l); console.log(`${o.at} ${o.ok ? 'OK ' : 'KO '} ${o.launches} navigateur(s) ${o.cwd} — ${o.instancesText || ''}`); } catch { /* skip */ }
    }
  } else {
    console.log('usage : node scripts/browser-rule.mjs audit [--project <p>] [--json] [--md <fichier hors dépôt>] [--config <config.json>] | ledger [--n N]');
    process.exit(cmd ? 64 : 0);
  }
}
