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
import { spawn, spawnSync, execFile } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { BROWSER_NAMES, browserInstances, browserVerdict, instancesText, readBrowserDecl, findBrowserExe, startSharedBrowser, recordObservation } from './browser-rule.mjs';

export const SAMPLE_MS = Math.max(500, Number(process.env.ORCH_TEST_TREE_SAMPLE_MS) || 5000);
export const GRACE_MS = Math.max(200, Number(process.env.ORCH_TEST_TREE_GRACE_MS) || 3000);
export const trackingOn = (env = process.env) => env.ORCH_TEST_TREE !== '0';

/** Executables of the browsers a test may start (headless or not): browser-rule.mjs, single list. */
export { BROWSER_NAMES };
const NOISE = new Set(['conhost.exe']);
const isBrowser = (p) => BROWSER_NAMES.includes(String(p?.name || '').toLowerCase());

// ── Process table ────────────────────────────────────────────────────────────
const PS_LIST = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,CommandLine | ForEach-Object { '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId,$_.ParentProcessId,$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }),$_.Name,(\"$($_.CommandLine)\" -replace '[\\r\\n|]',' ') }";
const listArgv = () => (process.platform === 'win32'
  ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]]
  : ['ps', ['-A', '-o', 'pid=,ppid=,etimes=,comm=,args=']]);

/** Parses the listing (pure). → [{pid, ppid, created, name, cmd}] */
export function parseProcessList(text, { platform = process.platform, now = Date.now() } = {}) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (platform === 'win32') {
      const [pid, ppid, created, name, ...rest] = line.split('|');
      const p = Number(pid), pp = Number(ppid);
      if (!Number.isInteger(p) || p <= 0) continue;
      out.push({ pid: p, ppid: Number.isInteger(pp) ? pp : 0, created: created || '', name: name || '', cmd: rest.join('|').trim().slice(0, 400) });
    } else {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
      if (!m) continue;
      // etimes has a 1 s grain: rounded to the second so two listings agree.
      const created = new Date(Math.floor((now - Number(m[3]) * 1000) / 1000) * 1000).toISOString();
      out.push({ pid: Number(m[1]), ppid: Number(m[2]), created, name: path.basename(m[4]), cmd: m[5].slice(0, 400) });
    }
  }
  return out;
}

/** The machine's process table, synchronously; null when it cannot be read. */
export function listProcesses() {
  const [exe, args] = listArgv();
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) return null;
  return parseProcessList(r.stdout);
}

// One listing shared by every async caller that only needs a table taken after `after`
// (parallel suites ending together read the table once).
let inflight = null;
/** The process table, asynchronously, taken at or after `after` (ms); null when unreadable. */
export function listProcessesAsync({ after = 0 } = {}) {
  if (inflight && inflight.started >= after) return inflight.promise;
  const [exe, args] = listArgv();
  const started = Date.now();
  const promise = new Promise((resolve) => {
    execFile(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      resolve(err || !stdout ? null : parseProcessList(stdout));
    });
  });
  inflight = { started, promise };
  promise.then(() => { if (inflight?.promise === promise) setTimeout(() => { if (inflight?.promise === promise) inflight = null; }, 0); });
  return promise;
}

// ── Tree of one command (pure) ───────────────────────────────────────────────
/**
 * The processes of the tree rooted at `rootPid`, in the table `procs`, plus the
 * children of any process already known as ours (`known`: Map pid → proc), even
 * when the parent between them has died. A pid whose current creation time is
 * not the known one is someone else's (reused pid), and so are its children.
 * → Map pid → proc (the tree members present in `procs`, root included)
 */
export function treeOf(procs, rootPid, known = new Map()) {
  const byPid = new Map((procs || []).map(p => [p.pid, p]));
  const anc = new Map();
  for (const [pid, k] of known) {
    const cur = byPid.get(pid);
    if (!cur || cur.created === k.created) anc.set(pid, k);
  }
  const root = byPid.get(rootPid);
  if (root && (!known.has(rootPid) || known.get(rootPid).created === root.created)) anc.set(rootPid, root);
  const members = new Map();
  for (const [pid] of anc) if (byPid.get(pid)?.created === anc.get(pid).created) members.set(pid, byPid.get(pid));
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs || []) {
      if (members.has(p.pid) || p.pid === p.ppid || p.pid <= 4) continue;
      const parent = anc.get(p.ppid);
      if (!parent) continue;
      if (parent.created && p.created && p.created < parent.created) continue;
      if (anc.has(p.pid) && anc.get(p.pid).created !== p.created) continue;
      members.set(p.pid, p);
      anc.set(p.pid, p);
      grew = true;
    }
  }
  return members;
}

/**
 * Follows one command's tree across samples. Its `known` map is the one
 * confined mutable state of this module (a running inventory, by design).
 */
export function createTracker(rootPid, { marker = '', since = '' } = {}) {
  const known = new Map();
  const mark = marker ? marker.toLowerCase().replace(/\//g, '\\') : '';
  // Processes started by THIS launcher (`addRoot`), known by pid before any sample:
  // one that dies before the first sample still has its children recognized
  // (created after it was started; `since` keeps a 2 s margin for clock grain).
  const roots = new Map(rootPid ? [[rootPid, since]] : []);
  return {
    rootPid,
    addRoot(pid) { if (pid && !roots.has(pid)) roots.set(pid, since); },
    observe(procs) {
      if (!procs) return new Map();
      const present = new Set(procs.map(p => p.pid));
      for (const [pid, at] of roots) if (!known.has(pid) && !present.has(pid) && at) known.set(pid, { pid, ppid: 0, created: at, name: '', cmd: '' });
      for (const [pid] of roots) if (pid !== rootPid && present.has(pid) && !known.has(pid)) {
        const p = procs.find(x => x.pid === pid);
        if (!since || p.created >= since) known.set(pid, p);
      }
      // A process whose command line names the command's private temp folder is
      // ours even if its parent died unseen (a browser's profile lives there).
      if (mark) for (const p of procs) if (!known.has(p.pid) && String(p.cmd || '').toLowerCase().replace(/\//g, '\\').includes(mark)) known.set(p.pid, p);
      const m = treeOf(procs, rootPid, known);
      for (const [pid, p] of m) known.set(pid, p);
      return m;
    },
    known: () => new Map(known),
  };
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

/** Leftovers in reading order (pure): browsers first, then the rest; console hosts dropped. */
export function describeLeftovers(alive, known, { exclude = [] } = {}) {
  const list = [...alive.values()].filter(p => !exclude.includes(p.pid) && !NOISE.has(String(p.name).toLowerCase()))
    .map(p => ({ pid: p.pid, name: p.name, browser: isBrowser(p), headless: /--headless\b/.test(p.cmd || ''), owner: ownerOf(p, known), cmd: String(p.cmd || '').slice(0, 200) }));
  return [...list.filter(x => x.browser), ...list.filter(x => !x.browser)];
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

/** Kills the given pids, each only if the table still shows it with the same creation time. → pids killed */
export function killMembers(members, procs) {
  const byPid = new Map((procs || []).map(p => [p.pid, p]));
  const pids = [...members.values()].filter(p => byPid.get(p.pid)?.created === p.created).map(p => p.pid).filter(p => p !== process.pid);
  if (!pids.length) return [];
  if (process.platform === 'win32') {
    for (let i = 0; i < pids.length; i += 40) {
      spawnSync('taskkill', ['/F', '/T', ...pids.slice(i, i + 40).flatMap(p => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore', timeout: 30_000 });
    }
  } else {
    for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  return pids;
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
  return { ...base, ORCH_TEST_PIDS: pidsFile, NODE_OPTIONS: opts.includes(HOOK) ? opts : `${opts} --require "${HOOK}"`.trim() };
}
// Forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape.
export const HOOK = fileURLToPath(new URL('./test-process-hook.cjs', import.meta.url)).replace(/\\/g, '/');
const privateTmpOn = (env) => env.ORCH_TEST_PRIVATE_TMP !== '0';
// A missing hook would make every node process of the command fail to start (partial copy of the scripts).
const hookOn = (env) => env.ORCH_TEST_HOOK !== '0' && !/\s/.test(HOOK) && fs.existsSync(HOOK);
/** Pids noted by the hook (pure on the file's text). */
export const notedPids = (text) => [...new Set(String(text || '').split(/\r?\n/).map(l => Number(l.split(' ')[0])).filter(n => Number.isInteger(n) && n > 0))];
function addNoted(tracker, file) {
  if (!tracker || !file) return;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const pid of notedPids(text)) tracker.addRoot(pid);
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
function prepareBrowsers(cwd, env, base) {
  const decl = cwd ? readBrowserDecl(cwd) : { shared: false, enforce: false, exe: null };
  if (!base) return { decl, shared: null, error: null, inherited: !!env.ORCH_BROWSER_CDP, accounted: null, env: {} };
  const accounted = path.join(base, 'browsers.log');
  const inherited = !!env.ORCH_BROWSER_CDP;
  let shared = null, error = null;
  if (decl.shared && !inherited && env.ORCH_SHARED_BROWSER !== '0') {
    const s = startSharedBrowser({ exe: findBrowserExe(env, decl.exe), profile: path.join(base, 'shared-browser'), env });
    if (s.error) error = s.error; else shared = s;
  }
  return { decl, shared, error, inherited, accounted, env: { ...(shared ? shared.env : {}), ORCH_BROWSER_ACCOUNTED: accounted } };
}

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
  const verdict = browserVerdict(instances, { enforced: prep.decl.enforce, shared: !!(prep.shared || prep.inherited || prep.decl.shared) });
  const up = process.env.ORCH_BROWSER_ACCOUNTED;
  if (up && up !== prep.accounted && instances.length) { try { fs.appendFileSync(up, instances.map(i => `${i.pid}\n`).join('')); } catch { /* outer gone */ } }
  if (instances.length || prep.shared || prep.error) {
    recordObservation({ at: new Date().toISOString(), cwd: cwd || process.cwd(), command: String(command || '').slice(0, 300), ok: verdict.ok, launches: verdict.launches,
      profiles: verdict.profiles, shared: verdict.shared, enforced: verdict.enforced, sharedError: prep.error || null, instancesText: instancesText(instances), instances: instances.slice(0, 10) }, env);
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
try{if(c.pid)fs.writeFileSync(s.file+'.pid',String(c.pid))}catch(e){}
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
  const prep = prepareBrowsers(cwd, env, track ? dir : null);
  const child = spawn(process.execPath, ['-e', RUNNER, spec], { cwd, env: { ...(tmp ? privateTempEnv(env, tmp, pids) : env), ...prep.env }, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  const tracker = track ? createTracker(child.pid, { marker: tmp || '', since: new Date(t0 - 2000).toISOString() }) : null;
  let nextTick = t0 + tickMs, nextSample = t0 + Math.min(1000, sampleMs), res = null, cmdPid = null;
  const alive = () => { try { process.kill(child.pid, 0); return true; } catch { return false; } };
  for (;;) {
    if (tracker && !cmdPid) { try { cmdPid = Number(fs.readFileSync(`${file}.pid`, 'utf8')) || null; if (cmdPid) tracker.addRoot(cmdPid); } catch { /* not yet */ } }
    if (fs.existsSync(file)) { try { res = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being renamed */ } if (res) break; }
    if (!alive() && !fs.existsSync(file)) break;
    // Net under the runner's own timeout (a frozen runner).
    if (Date.now() - t0 > timeoutMs + 20_000) { res = { code: null, out: '', timedOut: true }; break; }
    if (tracker && Date.now() >= nextSample) { nextSample = Date.now() + sampleMs; addNoted(tracker, pids); tracker.observe(listProcesses()); }
    if (onTick && Date.now() >= nextTick) { nextTick += tickMs; try { onTick(Date.now() - t0); } catch { /* never breaks the run */ } }
    sleepSync(pollMs);
  }
  let leftovers = [];
  if (tracker) {
    if (!cmdPid) { try { cmdPid = Number(fs.readFileSync(`${file}.pid`, 'utf8')) || null; if (cmdPid) tracker.addRoot(cmdPid); } catch { /* never started */ } }
    addNoted(tracker, pids);
    const procs = listProcesses();
    const members = tracker.observe(procs);
    leftovers = describeLeftovers(members, tracker.known(), { exclude: [child.pid] });
    killMembers(members, procs);
  } else if (alive()) {
    try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else child.kill('SIGKILL'); } catch { /* gone */ }
  }
  const br = judgeBrowsers(prep, tracker, pids, { cwd, env, command: shell ? command : [command, ...args].join(' ') });
  removeDir(dir);
  if (!res) res = { code: null, out: 'le processus de test s’est arrêté sans bilan', timedOut: false };
  const out = String(res.out || '') + (leftovers.length ? `\n[orchestrateur] processus restés ouverts après les tests, fermés : ${leftoverText(leftovers)}\n` : '') + br.note;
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
    const prep = prepareBrowsers(cwd, env, base);
    try {
      c = spawn(shell ? command : (command === 'node' ? process.execPath : command), shell ? [] : args,
        { cwd, env: { ...(tmp ? privateTempEnv(env, tmp, pids) : env), ...prep.env }, shell, windowsHide: true, stdio: stdio != null ? ['ignore', stdio, stdio] : ['ignore', 'pipe', 'pipe'] });
    } catch (e) { prep.shared?.close(); if (base) removeDir(base); resolve({ ok: false, code: 127, out: String(e.message), ms: 0, timedOut: false, heldOpen: false, leftovers: [], leftoverText: '' }); return; }
    onSpawn?.(c);
    if (stdio == null) { c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); }
    const tracker = track ? createTracker(c.pid, { marker: tmp || '', since: new Date(t0 - 2000).toISOString() }) : null;
    let sampling = false;
    const sampler = tracker ? setInterval(() => {
      if (sampling) return;
      sampling = true;
      listProcessesAsync({ after: Date.now() - sampleMs / 2 }).then(p => { addNoted(tracker, pids); tracker.observe(p); }).finally(() => { sampling = false; });
    }, sampleMs) : null;
    if (tracker) listProcessesAsync({ after: Date.now() }).then(p => tracker.observe(p));
    let done = false, exitCode = null, timedOut = false, heldOpen = false;
    const fin = async () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      let leftovers = [];
      if (tracker) {
        const procs = await listProcessesAsync({ after: Date.now() });
        addNoted(tracker, pids);
        const members = tracker.observe(procs);
        leftovers = describeLeftovers(members, tracker.known(), { exclude: timedOut ? [] : [c.pid] });
        killMembers(members, procs);
      } else if (timedOut) {
        try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else c.kill('SIGKILL'); } catch { /* gone */ }
      }
      const br = judgeBrowsers(prep, tracker, pids, { cwd, env, command: shell ? command : [command, ...args].join(' ') });
      if (base) removeDir(base);
      const note = (leftovers.length ? `\n[orchestrateur] processus restés ouverts après les tests, fermés : ${leftoverText(leftovers)}\n` : '') + br.note;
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
