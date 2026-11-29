// ============================================================================
// scripts/test-process.mjs — a test command leaves NOTHING behind (0.194.0)
// ============================================================================
//
// User request (2026-11-23): « si c'est modifier le pipeline pour que tout
// teste qui lance un navigateur headless le ferme quand il a fini alors c'est
// à Orchestrateur de le faire […] je ne comprends pas pourquoi tu laisses
// rejouer des tests qui ne servent à rien et qui font perdre énormément de
// temps ». Headless browsers left open by a project's tests held the test
// command's output open: the suite never ended (stopped at its 25 min timeout,
// no test failing), the timeout killed only the shell, and the browsers
// survived; the step was then replayed as is, for hours.
//
// The single launcher of a project's test command (engine steps, delivery,
// release-tree check, clean copy, after-the-fact regression, regression.mjs
// suites):
//   - every process the command starts is tracked (process table sampled every
//     few seconds, identity = pid + creation time, so a reused pid is never
//     taken for ours; a process whose parent died stays ours once seen);
//     between samples, two nets: every node process of the command notes the
//     pid of each child it starts (test-process-hook.cjs, through NODE_OPTIONS),
//     and the command runs with its OWN temp folder, so a browser whose profile
//     lives there is recognized by its command line;
//   - the command is over when its own process exits: output still held open
//     after a short grace = a process left behind (`heldOpen`);
//   - at the end, normal or stopped at its timeout, every tracked process
//     still alive is killed and reported (`leftovers`), browsers first;
//   - `leftoverText` names them, with the test that started them;
//   - 0.196.0, browser rule (browser-rule.mjs): the browsers the command
//     launched are counted (`browserRule`: one browser, one session per suite),
//     a declared shared browser is started before it (ORCH_BROWSER_CDP) and
//     killed after it, and a project that enforces the rule gets a red result
//     when the command launched more than one.
// ORCH_TEST_TREE=0 turns the tracking off (plain launch, as before).
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { parseProcessList, listProcesses, listProcessesAsync, createdMs, provenChild, killExact, killProvenTree } from './proc-tree.mjs';
import { BROWSER_NAMES, browserInstances, browserVerdict, instancesText, readBrowserDecl, findBrowserExe, startSharedBrowser, recordObservation, exemptionOf } from './browser-rule.mjs';

export const SAMPLE_MS = Math.max(500, Number(process.env.ORCH_TEST_TREE_SAMPLE_MS) || 5000);
export const GRACE_MS = Math.max(200, Number(process.env.ORCH_TEST_TREE_GRACE_MS) || 3000);
export const trackingOn = (env = process.env) => env.ORCH_TEST_TREE !== '0';

/** Executables of the browsers a test may start (headless or not): browser-rule.mjs, single list. */
export { BROWSER_NAMES };
const NOISE = new Set(['conhost.exe']);
const isBrowser = (p) => BROWSER_NAMES.includes(String(p?.name || '').toLowerCase());

// ── Process table (proc-tree.mjs) ────────────────────────────────────────────
export { parseProcessList, listProcesses, listProcessesAsync };

// ── Tree of one command ──────────────────────────────────────────────────────
// 0.217.1 (incident of 2026-11-26, the user's Chrome windows killed by the
// cleanup): a process is ours only when PROVEN (proc-tree.mjs, provenChild):
// a root this launcher started or a node process of the command noted (with
// the time it was noted: a later holder of a reused pid is never taken), a
// process naming the command's private temp folder, or a child proven against
// a parent already ours. A dead parent never adopts a process born after it
// was last seen alive, nor after a new holder of its pid appeared.

const ROOT_TOLERANCE_MS = 50;

/**
 * Follows one command's tree across samples. Its `known` map (pid → proc +
 * `lastSeen` ms) is the one confined mutable state of this module (a running
 * inventory, by design). `rootUpTo` (ms): the root was ours at that time (right
 * after spawning it); absent, the root is taken when first seen (pure tests).
 */
export function createTracker(rootPid, { marker = '', since = '', rootUpTo = null, known: initial = null } = {}) {
  const known = new Map(initial || []);
  const mark = marker ? marker.toLowerCase().replace(/\//g, '\\') : '';
  const sinceMs = since ? createdMs(since) : -Infinity;
  // Pids proven ours at a time (`upTo`, ms): started by THIS launcher or noted by the hook.
  const roots = new Map(rootPid ? [[rootPid, Number.isFinite(rootUpTo) ? rootUpTo : null]] : []);
  const resolved = new Set();
  const acceptRoot = (p, upTo) => upTo == null || (createdMs(p.created) <= upTo + ROOT_TOLERANCE_MS && !(createdMs(p.created) < sinceMs));
  return {
    rootPid,
    /** `upTo` (ms) is required: a pid without the time it was ours proves nothing. */
    addRoot(pid, upTo) { if (pid && Number.isFinite(upTo) && !roots.has(pid)) roots.set(pid, upTo); },
    observe(procs) {
      if (!procs) return new Map();
      const at = Number.isFinite(procs.takenAt) ? procs.takenAt : Date.now();
      const byPid = new Map(procs.map(p => [p.pid, p]));
      for (const [pid, upTo] of roots) {
        if (resolved.has(pid)) continue;
        const p = byPid.get(pid);
        // Noted after this listing began: it may not be in it yet; judged on a later one.
        if (!p && Number.isFinite(upTo) && at < upTo) continue;
        resolved.add(pid);
        if (p) { if (acceptRoot(p, upTo)) known.set(pid, { ...p, lastSeen: at }); continue; }
        // Gone before the first sample: its children born while it was ours stay recognizable.
        if (!known.has(pid)) known.set(pid, { pid, ppid: 0, created: '', name: '', cmd: '', lastSeen: Number.isFinite(upTo) ? upTo : -Infinity });
      }
      // A process whose command line names the command's private temp folder is
      // ours even if its parent died unseen (a browser's profile lives there).
      if (mark) for (const p of procs) if (known.get(p.pid)?.created !== p.created && String(p.cmd || '').toLowerCase().replace(/\//g, '\\').includes(mark)) known.set(p.pid, { ...p, lastSeen: at });
      for (let grew = true; grew;) {
        grew = false;
        for (const p of procs) {
          if (known.get(p.pid)?.created === p.created) continue;
          if (!provenChild(p, known.get(p.ppid), byPid, { sinceMs })) continue;
          known.set(p.pid, { ...p, lastSeen: at });
          grew = true;
        }
      }
      const members = new Map();
      for (const p of procs) {
        const k = known.get(p.pid);
        if (k && k.created && k.created === p.created) { known.set(p.pid, { ...k, lastSeen: at }); members.set(p.pid, p); }
      }
      return members;
    },
    known: () => new Map(known),
  };
}

/**
 * The members of `rootPid`'s tree in `procs` given what is already `known` as
 * ours (pure: works on a copy). → Map pid → proc
 */
export function treeOf(procs, rootPid, known = new Map()) {
  return createTracker(rootPid, { known }).observe(procs);
}

/** The test file (or command) a leftover belongs to: its nearest ancestor that names one (pure). */
export function ownerOf(p, known) {
  const seen = new Set();
  for (let cur = known.get(p.ppid); cur && !seen.has(cur.pid); cur = known.get(cur.ppid)) {
    seen.add(cur.pid);
    if (isBrowser(cur) || NOISE.has(String(cur.name).toLowerCase())) continue;
    const m = /([\w@./\\-]*(?:\.test|\.spec|_test)\.[A-Za-z]+|[\w@./\\-]*\btests?[\\/][\w@./\\-]+\.[A-Za-z]+)/.exec(cur.cmd || '');
    if (m) return m[1].replace(/\\/g, '/').replace(/^.*?\b(tests?\/)/, '$1');
  }
  return null;
}

/**
 * Leftovers in reading order (pure): browsers first, then the rest; console hosts dropped.
 * `command`: pid of the test command itself — flagged `command: true` when still alive
 * (it was cut at its deadline, so its tree is work in progress, not processes left behind).
 */
export function describeLeftovers(alive, known, { exclude = [], command = null } = {}) {
  const list = [...alive.values()].filter(p => !exclude.includes(p.pid) && !NOISE.has(String(p.name).toLowerCase()))
    .map(p => ({ pid: p.pid, name: p.name, browser: isBrowser(p), headless: /--headless\b/.test(p.cmd || ''), owner: ownerOf(p, known), cmd: String(p.cmd || '').slice(0, 200),
      ...(command != null && p.pid === command ? { command: true } : {}) }));
  return [...list.filter(x => x.browser), ...list.filter(x => !x.browser)];
}

/**
 * True when a run stopped at its timeout while the test command itself was still
 * running and no browser is among what was closed (pure): the processes closed are
 * the tests in progress (a long regression run cut at 30 min, run
 * p-20261127T131756-bcc958), not processes a finished test left open.
 */
export function cutAtDeadline(t) {
  const lg = t?.leftovers || [];
  // Without the command flag (its pid not seen among the leftovers), plain processes at
  // the deadline are still the tests in progress unless the output was held open.
  return !!t?.timedOut && lg.length > 0 && !hasBrowser(lg) && (lg.some(l => l.command) || !t.heldOpen);
}

/**
 * Leftovers that prove a leak (pure): processes that kept the output open after the
 * command exited, or a browser still alive. Plain processes alive when the command is
 * stopped at its DEADLINE are the tests still running at that instant, not a leak
 * (2026-11-27, p-20261126T225926-c2a62e: 199 suites for 30 min, the serial suite then
 * running killed with its children and diagnosed « never closed »; alone it closes all).
 */
export function leakedLeftovers(t) {
  const lg = Array.isArray(t?.leftovers) ? t.leftovers : [];
  return lg.length > 0 && !cutAtDeadline(t) && (!!t.heldOpen || !!t.timedOut || hasBrowser(lg));
}

/** Line appended to the output when processes were closed (French, discussion language). */
function closedNote(leftovers, timedOut) {
  if (!leftovers.length) return '';
  return cutAtDeadline({ timedOut, leftovers })
    ? `\n[orchestrateur] délai atteint, commande de tests encore en cours : processus arrêtés : ${leftoverText(leftovers)}\n`
    : `\n[orchestrateur] processus restés ouverts après les tests, fermés : ${leftoverText(leftovers)}\n`;
}

/**
 * One sentence naming the leftovers (pure), in French (discussion language):
 * « chrome.exe ×6 (headless, lancé par tests/x.test.mjs), node.exe ×1 ».
 */
export function leftoverText(leftovers) {
  if (!leftovers?.length) return '';
  const groups = new Map();
  for (const l of leftovers) {
    const k = `${l.name}|${l.owner || ''}|${l.headless ? 'h' : ''}`;
    groups.set(k, { ...l, n: (groups.get(k)?.n || 0) + 1 });
  }
  return [...groups.values()].map(g => `${g.name} ×${g.n}${g.headless || g.owner ? ` (${[g.headless ? 'headless' : '', g.owner ? `lancé par ${g.owner}` : ''].filter(Boolean).join(', ')})` : ''}`).join(', ');
}

/** True when a leftover is a browser (pure). */
export const hasBrowser = (leftovers) => (leftovers || []).some(l => l.browser);

/**
 * Kills exactly the given members, each only if the table still shows it with
 * the same creation time. Never `/T` (0.217.1): taskkill's tree follows stale
 * parent ids and reached the user's own Chrome. → pids killed
 */
export function killMembers(members, procs, { kill = null } = {}) {
  const byPid = new Map((procs || []).map(p => [p.pid, p]));
  const pids = [...members.values()].filter(p => p.created && byPid.get(p.pid)?.created === p.created).map(p => p.pid).filter(p => p !== process.pid);
  return killExact(pids, { kill });
}

/**
 * The command's environment with its own temp folder (pure): TEMP, TMP, TMPDIR.
 * What a test leaves there (a browser profile) is cleaned with it, and a process
 * that names it is recognized as the command's. The machine-wide suite locks
 * (suite-lock.mjs, under the temp folder by default) stay where they are.
 */
export function privateTempEnv(env, tmp, pidsFile = null) {
  const base = { ...env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, ORCH_SUITE_LOCK_DIR: env.ORCH_SUITE_LOCK_DIR || path.join(os.tmpdir(), 'orchestrateur-suite-locks') };
  if (!pidsFile) return base;
  // Every node process of the command notes the children it starts (test-process-hook.cjs).
  const opts = String(env.NODE_OPTIONS || '');
  return { ...base, ORCH_TEST_PIDS: pidsFile, NODE_OPTIONS: withOwnHook(opts) };
}
// Another copy's hook (an outer launcher from another checkout: the production
// verify-job running the dev's tests, a lane or release worktree) would load
// first, claim the process and note pids in its own format (an older one has no
// time: nothing proven, every leftover missed). This command's file is ours, so
// any other test-process hook is dropped and ours added once.
const FOREIGN_HOOK = /(?:^|\s)(?:--require|-r)(?:\s+|=)(?:"[^"]*test-process-hook\.cjs"|'[^']*test-process-hook\.cjs'|[^\s"']*test-process-hook\.cjs)(?=\s|$)/g;
/** NODE_OPTIONS with exactly one test-process hook, this copy's (pure). */
export function withOwnHook(opts, hook = HOOK) {
  const rest = String(opts || '').replace(FOREIGN_HOOK, ' ').replace(/\s+/g, ' ').trim();
  return `${rest} --require "${hook}"`.trim();
}
// Forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape.
export const HOOK = fileURLToPath(new URL('./test-process-hook.cjs', import.meta.url)).replace(/\\/g, '/');
const privateTmpOn = (env) => env.ORCH_TEST_PRIVATE_TMP !== '0';
// A missing hook would make every node process of the command fail to start (partial copy of the scripts).
const hookOn = (env) => env.ORCH_TEST_HOOK !== '0' && !/\s/.test(HOOK) && fs.existsSync(HOOK);
/** Pids noted by the hook (pure on the file's text). */
export const notedPids = (text) => [...new Set(String(text || '').split(/\r?\n/).map(l => Number(l.split(' ')[0])).filter(n => Number.isInteger(n) && n > 0))];
/**
 * Pids noted by the hook WITH the time they were noted (« pid ppid ms », pure):
 * a line without its time proves nothing and is skipped. → [{pid, at}]
 */
export function notedRoots(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const [pid, , at] = line.split('\t')[0].trim().split(' ').map(Number);
    if (Number.isInteger(pid) && pid > 0 && Number.isFinite(at) && at > 0) out.push({ pid, at });
  }
  return out;
}
/** « pid ms » written by the runner for the command it spawned (pure). → {pid, at} | null */
export function parsePidFile(text) {
  const [pid, at] = String(text || '').trim().split(/\s+/).map(Number);
  return Number.isInteger(pid) && pid > 0 && Number.isFinite(at) ? { pid, at } : null;
}
// The final listing decides what is left behind: an unreadable table (busy WMI)
// would leave every leftover alive and unnamed, so it is read again before giving up.
const FINAL_LIST_TRIES = 4;
const FINAL_LIST_PAUSE_MS = 1500;
function finalListSync() {
  for (let i = 0; i < FINAL_LIST_TRIES; i++) {
    const procs = listProcesses();
    if (procs) return procs;
    sleepSync(FINAL_LIST_PAUSE_MS);
  }
  return null;
}
async function finalListAsync() {
  for (let i = 0; i < FINAL_LIST_TRIES; i++) {
    const procs = await listProcessesAsync({ after: Date.now() });
    if (procs) return procs;
    await new Promise(r => setTimeout(r, FINAL_LIST_PAUSE_MS));
  }
  return null;
}
const unreadNote = '\n[orchestrateur] table des processus illisible à la fin des tests : processus restés ouverts non vérifiés\n';
function addNoted(tracker, file) {
  if (!tracker || !file) return;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const r of notedRoots(text)) tracker.addRoot(r.pid, r.at);
}
function removeDir(dir) {
  for (let i = 0; i < 3; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { sleepSync(500); }
  }
}

// ── Browser rule (0.196.0, browser-rule.mjs) ─────────────────────────────────
/**
 * Before the command: the project's declaration, the shared browser when it is
 * declared and no outer command already gives one, and the file where inner
 * test commands write the browsers they counted (never counted twice).
 * `base`: the command's own folder (null when the tree is not tracked).
 */
function prepareBrowsers(cwd, env, base, exempt = null) {
  const declared = cwd ? readBrowserDecl(cwd) : { shared: false, enforce: false, exe: null };
  // 0.221.0: an exempt suite launches its own browsers: no shared one, nothing enforced.
  const decl = exempt ? { ...declared, shared: false, enforce: false } : declared;
  const inherited = !exempt && !!env.ORCH_BROWSER_CDP;
  if (!base) return { decl, exempt, shared: null, error: null, inherited, accounted: null, env: {} };
  const accounted = path.join(base, 'browsers.log');
  let shared = null, error = null;
  if (decl.shared && !inherited && env.ORCH_SHARED_BROWSER !== '0') {
    const s = startSharedBrowser({ exe: findBrowserExe(env, decl.exe), profile: path.join(base, 'shared-browser'), env });
    if (s.error) error = s.error; else shared = s;
  }
  return { decl, exempt, shared, error, inherited, accounted, env: { ...(shared ? shared.env : {}), ORCH_BROWSER_ACCOUNTED: accounted } };
}

/** The command's environment (pure); an exempt suite never sees an outer shared browser. */
function commandEnv(env, prep) {
  const { ORCH_BROWSER_CDP: _cdp, ORCH_BROWSER_WS: _ws, ...own } = env;
  return { ...(prep.exempt ? own : env), ...prep.env };
}

/** Said at the top of an exempt suite's output (never silent; its last line stays the suite's own summary). */
const exemptNote = (prep) => (prep.exempt ? `[orchestrateur] règle du navigateur : suite exemptée (${prep.exempt})\n` : '');

/**
 * After the command: its browser launches judged against the rule, told to the
 * outer command, written to the ledger. → {verdict, note} (verdict null untracked)
 */
function judgeBrowsers(prep, tracker, pidsFile, { cwd, command, env = process.env }) {
  prep.shared?.close();
  if (!tracker || !prep.accounted) return { verdict: null, note: '' };
  const read = (f) => { try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
  const inner = notedPids(read(prep.accounted));
  const instances = browserInstances({ known: tracker.known(), noted: read(pidsFile), exclude: [...inner, ...(prep.shared ? prep.shared.pids : [])], ownerOf });
  const judged = browserVerdict(instances, { enforced: prep.decl.enforce, shared: !!(prep.shared || prep.inherited || prep.decl.shared) });
  const verdict = prep.exempt ? { ...judged, ok: true, text: '', exempt: prep.exempt } : judged;
  const up = process.env.ORCH_BROWSER_ACCOUNTED;
  // 0.221.0: what was counted or provided at this level AND below. With three
  // levels (verification → suite → a test project's command), the outer one
  // used to count the innermost browsers again.
  const told = [...inner, ...instances.map(i => i.pid), ...(prep.shared ? prep.shared.pids : [])];
  if (up && up !== prep.accounted && told.length) { try { fs.appendFileSync(up, told.map(pid => `${pid}\n`).join('')); } catch { /* outer gone */ } }
  if (instances.length || prep.shared || prep.error) {
    recordObservation({ at: new Date().toISOString(), cwd: cwd || process.cwd(), command: String(command || '').slice(0, 300), ok: verdict.ok, launches: verdict.launches,
      profiles: verdict.profiles, shared: verdict.shared, enforced: verdict.enforced, sharedError: prep.error || null, ...(prep.exempt ? { exempt: prep.exempt } : {}),
      instancesText: instancesText(instances), instances: instances.slice(0, 10) }, env);
  }
  const notes = [];
  if (prep.error && prep.decl.shared) notes.push(`navigateur partagé non démarré : ${prep.error}`);
  if (!verdict.ok) notes.push(verdict.text);
  return { verdict, note: notes.map(n => `\n[orchestrateur] ${n}\n`).join('') };
}
/** A result made red by an enforced rule (pure). */
const ruleRed = (v) => !!(v && v.enforced && !v.ok);

// ── Synchronous launcher (engine and the sync checks) ────────────────────────
// The command runs in a small node child that writes its result to a file; this
// process polls it (synchronously, so callers are unchanged), emits ticks and
// samples the tree. The child stays alive after writing its result so the tree
// is still whole for the final sample; it is killed with the rest.
const RUNNER = `(()=>{const cp=require('node:child_process'),fs=require('node:fs');const s=JSON.parse(process.argv[1]);
let out='';const add=d=>{out+=d;if(out.length>400000)out=out.slice(-200000)};let done=false,exitCode=null;
const fin=(r)=>{if(done)return;done=true;fs.writeFileSync(s.file+'.tmp',JSON.stringify({...r,out:out.slice(-s.keep)}));fs.renameSync(s.file+'.tmp',s.file);setTimeout(()=>process.exit(0),s.linger)};
let c;try{c=cp.spawn(s.cmd,s.args||[],{shell:s.shell,windowsHide:true,env:process.env,stdio:['ignore','pipe','pipe']})}catch(e){out+=String(e.message);fin({code:127});return}
try{if(c.pid)fs.writeFileSync(s.file+'.pid',c.pid+' '+Date.now())}catch(e){}
c.stdout.on('data',add);c.stderr.on('data',add);c.on('error',e=>{out+='\\n'+e.message;fin({code:127})});
setTimeout(()=>fin({code:null,timedOut:true}),s.to);
c.on('exit',(code,sig)=>{exitCode=code==null?(sig?1:null):code;setTimeout(()=>fin({code:exitCode,heldOpen:true}),s.grace)});
c.on('close',(code)=>fin({code:exitCode==null?code:exitCode}));})();`;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs a test command and leaves nothing behind.
 * `command` (a shell string, shell: true) or `command` + `args` (argv, shell: false).
 * → {ok, code, out, ms, timedOut, heldOpen, leftovers[], leftoverText}
 */
export function runTestCommandSync({ cwd, command, args = [], shell = true, env = process.env, timeoutMs = 10 * 60_000, keep = 12_000,
  onTick = null, tickMs = 30_000, pollMs = 300, sampleMs = SAMPLE_MS, graceMs = GRACE_MS, track = trackingOn(env) } = {}) {
  const t0 = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-cmd-'));
  noteOwner(dir);
  const file = path.join(dir, 'status.json');
  const spec = JSON.stringify({ cmd: shell ? command : (command === 'node' ? process.execPath : command), args: shell ? [] : args, shell, to: timeoutMs, file, grace: graceMs, keep, linger: 120_000 });
  const tmp = track && privateTmpOn(env) ? path.join(dir, 'tmp') : null;
  if (tmp) fs.mkdirSync(tmp);
  const pids = tmp && hookOn(env) ? path.join(dir, 'pids.log') : null;
  const prep = prepareBrowsers(cwd, env, track ? dir : null, exemptionOf(cwd, command, shell ? [] : args));
  const child = spawn(process.execPath, ['-e', RUNNER, spec], { cwd, env: commandEnv(tmp ? privateTempEnv(env, tmp, pids) : env, prep), stdio: 'ignore', windowsHide: true });
  const spawnedAt = Date.now();
  child.on('error', () => {});
  child.unref();
  const tracker = track ? createTracker(child.pid, { marker: tmp || '', since: new Date(t0 - 2000).toISOString(), rootUpTo: spawnedAt }) : null;
  let nextTick = t0 + tickMs, nextSample = t0 + Math.min(1000, sampleMs), res = null, cmdPid = null;
  const alive = () => { try { process.kill(child.pid, 0); return true; } catch { return false; } };
  const readCmdPid = () => {
    try { const r = parsePidFile(fs.readFileSync(`${file}.pid`, 'utf8')); if (r) { cmdPid = r.pid; tracker.addRoot(r.pid, r.at); } } catch { /* not yet */ }
  };
  for (;;) {
    if (tracker && !cmdPid) readCmdPid();
    if (fs.existsSync(file)) { try { res = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being renamed */ } if (res) break; }
    if (!alive() && !fs.existsSync(file)) break;
    // Net under the runner's own timeout (a frozen runner).
    if (Date.now() - t0 > timeoutMs + 20_000) { res = { code: null, out: '', timedOut: true }; break; }
    if (tracker && Date.now() >= nextSample) { nextSample = Date.now() + sampleMs; addNoted(tracker, pids); tracker.observe(listProcesses()); }
    if (onTick && Date.now() >= nextTick) { nextTick += tickMs; try { onTick(Date.now() - t0); } catch { /* never breaks the run */ } }
    sleepSync(pollMs);
  }
  let leftovers = [], unread = false;
  if (tracker) {
    if (!cmdPid) readCmdPid();
    addNoted(tracker, pids);
    const procs = finalListSync();
    unread = !procs;
    const members = tracker.observe(procs);
    leftovers = describeLeftovers(members, tracker.known(), { exclude: [child.pid], command: cmdPid });
    killMembers(members, procs);
  } else if (alive()) {
    try { killProvenTree(child.pid, { notAfter: spawnedAt }); } catch { /* gone */ }
  }
  const br = judgeBrowsers(prep, tracker, pids, { cwd, env, command: shell ? command : [command, ...args].join(' ') });
  removeDir(dir);
  if (!res) res = { code: null, out: 'le processus de test s’est arrêté sans bilan', timedOut: false };
  const out = exemptNote(prep) + String(res.out || '') + closedNote(leftovers, !!res.timedOut) + (unread ? unreadNote : '') + br.note;
  return { ok: res.code === 0 && !res.timedOut && !ruleRed(br.verdict), code: res.code, out: out.slice(-keep), ms: Date.now() - t0, timedOut: !!res.timedOut, heldOpen: !!res.heldOpen, leftovers, leftoverText: leftoverText(leftovers), browserRule: br.verdict };
}

/** 0.203.0: who owns this private folder — the daily maintenance (fleet-maintenance.mjs) cleans what a dead launcher left. */
function noteOwner(dir) {
  try { fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, since: new Date().toISOString() })); } catch { /* cleaned by age */ }
}

// ── Asynchronous launcher (regression suites, after-the-fact runner) ────────
/**
 * Same contract, without blocking the event loop. `stdio`: an fd that receives
 * stdout and stderr (the output is then not collected), else output collected.
 * `onSpawn(child)`: the started process (stale-run stops exactly these).
 * → Promise<{ok, code, out, ms, timedOut, heldOpen, leftovers[], leftoverText}>
 */
export function runTestCommandAsync({ cwd, command, args = [], shell = false, env = process.env, timeoutMs = 300_000, stdio = null, keep = Infinity,
  onSpawn = null, sampleMs = SAMPLE_MS, graceMs = GRACE_MS, track = trackingOn(env) } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    let c;
    const base = track && privateTmpOn(env) ? fs.mkdtempSync(path.join(os.tmpdir(), 'orch-cmd-')) : null;
    const tmp = base ? path.join(base, 'tmp') : null;
    if (base) noteOwner(base);
    if (tmp) fs.mkdirSync(tmp);
    const pids = tmp && hookOn(env) ? path.join(base, 'pids.log') : null;
    const prep = prepareBrowsers(cwd, env, base, exemptionOf(cwd, command, shell ? [] : args));
    if (prep.exempt) { if (stdio != null) { try { fs.writeSync(stdio, exemptNote(prep)); } catch { /* closed */ } } else out = exemptNote(prep); }
    try {
      c = spawn(shell ? command : (command === 'node' ? process.execPath : command), shell ? [] : args,
        { cwd, env: commandEnv(tmp ? privateTempEnv(env, tmp, pids) : env, prep), shell, windowsHide: true, stdio: stdio != null ? ['ignore', stdio, stdio] : ['ignore', 'pipe', 'pipe'] });
    } catch (e) { prep.shared?.close(); if (base) removeDir(base); resolve({ ok: false, code: 127, out: String(e.message), ms: 0, timedOut: false, heldOpen: false, leftovers: [], leftoverText: '' }); return; }
    const spawnedAt = Date.now();
    onSpawn?.(c);
    if (stdio == null) { c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); }
    const tracker = track ? createTracker(c.pid, { marker: tmp || '', since: new Date(t0 - 2000).toISOString(), rootUpTo: spawnedAt }) : null;
    let sampling = false;
    const sampler = tracker ? setInterval(() => {
      if (sampling) return;
      sampling = true;
      addNoted(tracker, pids);
      listProcessesAsync({ after: Date.now() - sampleMs / 2 }).then(p => { tracker.observe(p); }).finally(() => { sampling = false; });
    }, sampleMs) : null;
    if (tracker) listProcessesAsync({ after: Date.now() }).then(p => tracker.observe(p));
    let done = false, exitCode = null, timedOut = false, heldOpen = false;
    const fin = async () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      let leftovers = [], unread = false;
      if (tracker) {
        // Notes read BEFORE the listing: a pid noted after it began waits for a later one.
        addNoted(tracker, pids);
        const procs = await finalListAsync();
        unread = !procs;
        const members = tracker.observe(procs);
        leftovers = describeLeftovers(members, tracker.known(), { exclude: timedOut ? [] : [c.pid], command: c.pid });
        killMembers(members, procs);
      } else if (timedOut) {
        try { killProvenTree(c.pid, { notAfter: spawnedAt }); } catch { /* gone */ }
      }
      const br = judgeBrowsers(prep, tracker, pids, { cwd, env, command: shell ? command : [command, ...args].join(' ') });
      if (base) removeDir(base);
      const note = closedNote(leftovers, timedOut) + (unread ? unreadNote : '') + br.note;
      if (note && stdio != null) { try { fs.writeSync(stdio, note); } catch { /* closed */ } }
      const text = stdio != null ? '' : `${out}${note}`;
      resolve({ ok: exitCode === 0 && !timedOut && !ruleRed(br.verdict), code: timedOut ? null : exitCode, out: Number.isFinite(keep) ? text.slice(-keep) : text, ms: Date.now() - t0, timedOut, heldOpen, leftovers, leftoverText: leftoverText(leftovers), browserRule: br.verdict });
    };
    const timer = setTimeout(() => { timedOut = true; fin(); }, timeoutMs);
    c.on('error', (e) => { out += `\n${e.message}`; exitCode = 127; fin(); });
    c.on('exit', (code, sig) => {
      exitCode = code == null ? (sig ? 1 : null) : code;
      setTimeout(() => { if (!done) { heldOpen = true; fin(); } }, graceMs);
    });
    c.on('close', (code) => { if (exitCode == null) exitCode = code; fin(); });
  });
}

/**
 * A suite that did not end by itself with no failing test named (pure): it was
 * stopped at its timeout, or its output stayed held by a process it left behind.
 * Replaying it as is would end the same way.
 */
export function suiteStuck(t, failingNamed = false) {
  if (!t || failingNamed) return false;
  return !!t.timedOut || (!!t.heldOpen && (t.leftovers || []).length > 0 && t.code !== 0);
}
