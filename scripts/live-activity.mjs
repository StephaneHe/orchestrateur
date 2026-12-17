// ============================================================================
// scripts/live-activity.mjs — everything that works, per musician, in ONE place
// ============================================================================
//
// User complaint (2026-11-26, verbatim): « J'ai l'impression que ce n'est pas la
// première fois que l'on parle de ce problème : je dois voir tout ce qu'il se
// passe. Ce n'est toujours pas le cas. Ce qui a été fait dans ce sens ne
// suffisait pas ou est défaillant ? » — and: « Je veux pouvoir être sûr de
// savoir s'il y a une activité du premier coup d'oeil ».
//
// At 21:18 three musicians were shown « au repos » while a detached
// verification held 12 queued tasks and a GPU chain, started by a musician
// through `cmd /c`, ran outside every register. Each source had its own panel
// (Requêtes, verification band, background register) and the card read the
// turn log only.
//
// THE rule (collectActivity, read-only): a musician is
//   turn        a turn (main copy or lane) whose dispatch is alive;
//   background  any other live work: a verification, a recorded background
//               process (release, integration, the musician's own detached
//               task through `bg.mjs run`), a running pipeline, an unrecorded
//               long process found by the safety net;
//   waiting     nothing alive, a pipeline paused for a decision;
//   rest        nothing at all.
// The queue held behind live work is said in the headline. Every source is
// read with the identity of its process (pid + start time): a dead runner or a
// reused pid is never « active ».
//
// Safety net (createProcessWatch): a long process that descends from a
// musician's turn and outlives it, or that was started during a turn and names
// the musician's folder (a chain detached through WMI / cmd /c), and is not
// recorded, is shown « non inscrit ». The server feeds it the process table
// asynchronously (proc-tree.mjs listProcessesAsync), never on its loop.
//
// Visible windows (2026-11-30, user complaint of 2026-11-27, verbatim: « Il y a
// des fenetyres dos qui… »): a process of the fleet that owns a visible window
// (proc-tree.mjs listWindowedAsync) is reported at once, with `window: true` and
// its title — recorded or not, young or old, while its turn lives or after — when
// it descends from a turn, was started during one in the musician's folder, or is
// a console program naming that folder (a scheduled task's console). The server
// writes one line in that musician's journal per new window.
//
// Permanent services (2026-12-01, user, verbatim: « Je vois toujours 3 projets en
// "Actif en fond". psyAI, Ayor et Bookhaven. Que sont-ils en train de faire ? »):
// a server or a watchdog of a project is not work. A finding of the net is a
// SERVICE when its command line contains the `process` fragment of a service the
// project declares in .orchestrateur/pipeline.json (operations.services.<name>),
// or, undeclared, when it has lived SERVICE_MIN_AGE_MS and was started by the Task
// Scheduler or listens on a TCP port (it or a descendant). A service never makes
// its musician active: it is listed apart (byProject[p].services: name, state,
// port, since when), and a declared service with no matching process is listed
// « arrêté ». Visible windows stay reported, apart too (byProject[p].windows); the
// window of a service is not activity.
//
// Uniform for the whole fleet (2026-12-01, user, verbatim: « Pourquoi Ayor comme
// service ? Et pourquoi pas Soundhive et vuBox ? »): a declared service is found
// whether or not it has a window and whoever started it — its `process` fragment
// is matched on the command line when the line names the project's folder, when
// the fragment is an absolute path (vuBox-win\server.js), or, for a fragment with
// a path separator, when neither the process nor its ancestors name any folder of
// the fleet (a watchdog started by nssm with a relative script); a declaration with
// a port and no `process` is matched by the port. A declared service started by
// `bg.mjs run` is still a service, not a background task. `tooling: true` marks a
// tooling server (Ayor's review server), `checkout: "prod"` a service of the
// production checkout only (not listed for a checkout whose .orchestrateur-instance.json
// says role dev). Undeclared, a process started by nssm counts like one of the
// Task Scheduler.
//
// Filing (2026-12-16, user, verbatim: « Quelle correction ? Je veux voir tout ce
// qui tourne »): nothing is hidden, only filed under its real owner. What runs in
// a Windows Terminal opened from the explorer is the user's (kind
// `user-terminal`, no project, not counted as work), except what a turn running
// inside that terminal starts, which stays the musician's. A service belongs to the
// project that declares it, else to the one whose folder its command line names,
// before the turn it seems to descend from (Windows reuses the pid of old turns).
// A service declared by a script is recognised when the command RUNS that script
// (directly or through the text command of a shell), not when it only cites it; a
// process naming the script and listening on the declared port is that service
// whatever the form of its command line. One that only cites it stays listed.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { readEntries as readBgEntries, KINDS as BG_KINDS } from './bg-processes.mjs';
import { readJobs as readVerifyJobs } from './verify-job.mjs';
import { holderAliveNoWait, noteProcessStarts } from './process-identity.mjs';
import { listProcessesAsync, listWindowedAsync, listListeningAsync } from './proc-tree.mjs';
import { maxParallelInfo, laneFiles, lockHolder, readTask } from './lanes.mjs';
import { holdsMainCopy } from './queue-requeue.mjs';

export const STATES = Object.freeze(['turn', 'background', 'waiting', 'rest']);
/** A process younger than this is not reported by the safety net (a short command). */
export const MIN_UNREGISTERED_AGE_MS = 5 * 60_000;
/** An undeclared long process is recognised as a permanent service only past this age. */
export const SERVICE_MIN_AGE_MS = 60 * 60_000;
/** The Task Scheduler service: a process it started is a scheduled task's. */
const SCHEDULER = /\bsvchost(?:\.exe)?\b.*\s-s\s+Schedule\b/i;
/** A Windows service wrapper: a process it started is a Windows service's. */
const SERVICE_WRAPPER = /(?:^|[\\/\s"])(?:nssm|srvany|winsw)(?:\.exe)?\b/i;
/** Listeners that are never a project's own server (system programs, the tailscale proxy). */
const NOT_A_PROJECT_LISTENER = (p) => /^(?:tailscaled|svchost|lsass|wininit|services|system)(?:\.exe)?$/i.test(String(p.name || ''))
  || /\\windows\\system32\\/i.test(String(p.cmd || ''));
/** Ended turns remembered by the safety net (their detached children are attributed to them). */
export const TURN_MEMORY_MS = 7 * 24 * 3600_000;
/** Processes of the orchestrator itself, never a musician's work. */
const HELPERS = /(?:permission-mcp|dispatch|notify|bg-run|bg-task|kill-stalled|verify-job|chef-action-deferred)\.mjs\b|\\claude(?:\.exe)?\b|[\\/]@anthropic-ai[\\/]|\bcodex(?:\.exe)?\b/i;
const HELPER_NAMES = new Set(['conhost.exe', 'claude.exe', 'codex.exe', 'wmiprvse.exe']);
/** Console programs: a visible window of one of them naming a musician's folder is the fleet's
 * (an editor or a browser opened by the user on that folder is not). */
const CONSOLE_NAMES = new Set(['cmd.exe', 'powershell.exe', 'pwsh.exe', 'node.exe', 'python.exe', 'py.exe', 'bash.exe', 'wsl.exe', 'java.exe', 'gradlew.bat', 'npm.cmd', 'npx.cmd', 'uv.exe', 'ffmpeg.exe']);

const oneLine = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const mtimeIso = (f) => { try { return fs.statSync(f).mtime.toISOString(); } catch { return null; } };
const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };

function readConfig(root) { return readJson(path.join(root, 'config.json')) || { projects: [] }; }

/** A pid file (logs/<p>.pid, logs/lanes/<p>/<k>.pid) whose process is still the one that wrote it. */
function pidFileProcess(file, alive) {
  let pid;
  try { pid = Number(String(fs.readFileSync(file, 'utf8')).trim().split(/\s+/)[0]); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const since = mtimeIso(file);
  return alive({ pid, since }) ? { pid, since } : null;
}

function queueEntries(root, project) {
  const q = readJson(path.join(root, 'logs', 'queue', `${project}.json`));
  return Array.isArray(q) ? q : Array.isArray(q?.queue) ? q.queue : [];
}

/** The lanes of a musician as the lane module records them (main copy = lane 0). */
function laneSlots(logs, cfg, project) {
  const max = Math.max(1, maxParallelInfo(cfg, project).value);
  const out = [];
  for (let k = 0; k < max; k++) {
    const f = laneFiles(logs, project.name, k);
    const holder = lockHolder(f.lock, -1);
    const task = readTask(f.task);
    out.push({ lane: k, busy: !!holder, since: holder?.at || null,
      task: task ? { id: task.task || null, title: task.title || '', state: task.state || null, startedAt: task.startedAt || null } : null });
  }
  return out;
}

// run.json files re-read only when they change: the cache is confined to this module.
const runCache = new Map();
function runRecords(root) {
  const dir = path.join(root, 'logs', 'runs');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => /^p-/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    const f = path.join(dir, n, 'run.json');
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = runCache.get(f);
    if (hit?.key === key) { if (hit.run) out.push(hit.run); continue; }
    const r = readJson(f);
    const run = r && (r.status === 'running' || r.status === 'paused')
      ? { run: r.run || n, project: r.project, pipeline: r.pipeline, mode: r.mode, status: r.status, pid: r.pid, startedAt: r.startedAt || r.createdAt, updatedAt: r.updatedAt, question: r.question || null, lane: r.lane || null }
      : null;
    runCache.set(f, { key, run });
    if (run) out.push(run);
  }
  return out;
}

function since(iso, now) { const t = ms(iso); return t == null ? null : Math.max(0, now - t); }

/**
 * Every live work of the fleet (read-only). → { at, total, items, byProject: {name: {state,
 * headline, items, waiting, queue}} }. `unregistered`: the safety net's findings
 * (createProcessWatch().observe). `alive({pid, since})` for tests.
 */
export function collectActivity(root, { now = Date.now(), unregistered = [], config = null, alive = holderAliveNoWait } = {}) {
  const cfg = config || readConfig(root);
  const names = (cfg.projects || []).map(p => p.name).filter(Boolean);
  const items = [];
  const waiting = [];
  const push = (it) => items.push(Object.freeze({ registered: true, ...it }));
  const logs = path.join(root, 'logs');

  // 1. Turns: main copy and lanes.
  const turnPids = new Map();
  for (const p of names) {
    const t = pidFileProcess(path.join(logs, `${p}.pid`), alive);
    if (t) { push({ id: `turn:${p}`, kind: 'turn', project: p, label: 'tour en cours', pid: t.pid, startedAt: t.since, sinceMs: since(t.since, now) }); turnPids.set(t.pid, p); }
    let lanes = [];
    try { lanes = fs.readdirSync(path.join(logs, 'lanes', p)).filter(f => /^\d+\.pid$/.test(f)); } catch { /* no lanes */ }
    for (const f of lanes) {
      const k = Number(f.split('.')[0]);
      const lt = pidFileProcess(path.join(logs, 'lanes', p, f), alive);
      if (lt) { push({ id: `lane:${p}:${k}`, kind: 'lane-turn', project: p, lane: k, label: `tour du couloir ${k}`, pid: lt.pid, startedAt: lt.since, sinceMs: since(lt.since, now) }); turnPids.set(lt.pid, p); }
    }
  }

  // 2. Detached verifications (queued, waiting for the lock, running) whose runner is alive.
  const jobAlive = (pid) => Number.isInteger(pid) && alive({ pid });
  const jobs = readVerifyJobs(root, { alive: jobAlive, now });
  for (const j of jobs) {
    if (!['queued', 'waiting', 'running'].includes(j.state)) continue;
    const started = j.state === 'running' ? j.startedAt : j.createdAt;
    push({ id: j.id, ref: j.id, kind: 'verify-job', project: j.project, label: `vérification « ${oneLine(j.label || j.command, 120)} »${j.state === 'running' ? '' : ' (en attente de son tour)'}`,
      pid: j.runnerPid || null, startedAt: started, sinceMs: since(started, now), etaAt: j.expectedEndAt || null, verify: { label: oneLine(j.label || j.command, 120), state: j.state } });
  }

  // 3. Recorded background processes (bg-processes.mjs), the musicians' own detached tasks included.
  // A task whose command starts one of its project's declared services is that service, not work.
  const runningDeclared = (unregistered || []).filter(u => u?.service?.declared && u.service.process && Number.isInteger(u.pid));
  const launchesService = (e) => runningDeclared.some(u => u.project === e.project
    && (u.pid === e.pid || (u.under || []).includes(e.pid)) && norm(e.command || e.label).includes(norm(u.service.process)));
  const runsOfBg = new Set();
  for (const e of readBgEntries(root)) {
    if (e.state !== 'running' || !e.pid || !alive({ pid: e.pid, since: e.since })) continue;
    if (e.kind === 'musician-task' && launchesService(e)) continue;
    if (e.kind === 'pipeline-run') { if (e.ref) runsOfBg.add(e.ref); if (turnPids.get(e.pid) === e.project) continue; }
    const what = BG_KINDS[e.kind]?.label || e.kind;
    push({ id: e.id, ref: e.id, kind: e.kind, project: e.project,
      label: e.kind === 'musician-task' ? `tâche détachée « ${oneLine(e.label, 120)} »` : `${what}${e.label && e.label !== what ? ` « ${oneLine(e.label, 120)} »` : ''}`,
      pid: e.pid, startedAt: e.createdAt, sinceMs: since(e.createdAt, now), progress: e.progress?.text || null, progressAt: e.progress?.at || null, etaAt: e.etaAt || null });
  }

  // 4. Pipeline runs: running (alive) = background, unless it is the turn itself; paused = waiting.
  for (const r of runRecords(root)) {
    if (!r.project) continue;
    if (r.status === 'paused') {
      waiting.push(Object.freeze({ id: r.run, ref: r.run, kind: 'pipeline-paused', project: r.project, label: `pipeline ${r.pipeline || ''} en pause — ta décision est attendue`.replace(/\s+/g, ' '), question: oneLine(r.question, 300), sinceMs: since(r.updatedAt, now) }));
      continue;
    }
    if (!Number.isInteger(r.pid) || !alive({ pid: r.pid })) continue;
    if (turnPids.get(r.pid) === r.project) continue;
    push({ id: r.run, ref: r.run, kind: 'pipeline-run', project: r.project, label: `pipeline ${r.pipeline || ''}${r.mode ? ` (${r.mode})` : ''} en cours`, pid: r.pid, startedAt: r.startedAt, sinceMs: since(r.startedAt, now) });
  }

  // 5. The safety net: unrecorded long processes. Permanent services and visible windows are
  // listed apart; a service (window or not) is never activity.
  const services = [];
  const windows = [];
  for (const u of unregistered || []) {
    if (!u?.project && !u?.userTerminal) continue;
    const started = u.created || null;
    if (u.window) windows.push(Object.freeze({ id: `win:${u.pid}`, project: u.project, pid: u.pid, title: oneLine(u.title, 160), cmd: oneLine(u.cmd || u.name, 200),
      service: u.service?.name || null, why: u.why || null, startedAt: started, sinceMs: u.sinceMs ?? since(started, now) }));
    if (u.service) {
      services.push(serviceRow(u, now));
      continue;
    }
    if (u.userTerminal) {
      push({ id: `proc:${u.pid}`, kind: 'user-terminal', project: null, pid: u.pid, window: !!u.window,
        label: `terminal Windows ouvert par toi${u.window ? ' (fenêtre visible)' : ''} : ${oneLine(u.cmd || u.name, 160)}`, startedAt: started, sinceMs: u.sinceMs ?? since(started, now) });
      continue;
    }
    if (u.window) {
      push({ id: `win:${u.pid}`, kind: 'window', project: u.project, registered: false, pid: u.pid, window: true,
        label: `fenêtre visible${u.title ? ` « ${oneLine(u.title, 80)} »` : ''} : ${oneLine(u.cmd || u.name, 140)}`, startedAt: started, sinceMs: u.sinceMs ?? since(started, now) });
      continue;
    }
    push({ id: `proc:${u.pid}`, kind: 'unregistered', project: u.project, registered: false, pid: u.pid,
      label: `processus non inscrit : ${oneLine(u.cmd || u.name, 160)}`, startedAt: started, sinceMs: u.sinceMs ?? since(started, now) });
  }

  const byProject = {};
  const projectsSeen = [...new Set([...names, ...items.map(i => i.project), ...waiting.map(w => w.project), ...services.map(s => s.project), ...windows.map(w => w.project)])].filter(Boolean);
  for (const p of projectsSeen) {
    const mine = items.filter(i => i.project === p);
    const wait = waiting.filter(w => w.project === p);
    const entries = queueEntries(root, p);
    const queue = entries.length;
    const state = mine.some(i => i.kind === 'turn' || i.kind === 'lane-turn') ? 'turn' : mine.length ? 'background' : wait.length ? 'waiting' : 'rest';
    const proj = (cfg.projects || []).find(x => x.name === p);
    let lanes = [];
    try { lanes = proj ? laneSlots(logs, cfg, proj) : []; } catch { /* unreadable lane files: shown as free */ }
    const mainJobs = jobs.filter(j => j.project === p && holdsMainCopy(j, { now, alive: jobAlive }));
    const mainJob = mainJobs.find(j => j.state === 'running') || mainJobs[0] || null;
    const occupancy = occupancyOf({ lanes, mainJob, queue: entries, now });
    byProject[p] = Object.freeze({ state, headline: headlineOf(state, mine, wait, queue), items: mine, waiting: wait, queue, occupancy,
      services: services.filter(s => s.project === p), windows: windows.filter(w => w.project === p) });
  }
  // 2026-12-01 (« Il faut faire la différence entre les services lancés sur le serveur […] et les
  // musiciens qui tournent ») : the services have their own count, never added to `total`.
  const serviceCounts = Object.freeze({ running: services.filter(s => s.state === 'running').length, stopped: services.filter(s => s.state !== 'running').length });
  // The user's own terminal is listed but is not a musician's work: not counted.
  const total = items.filter(i => i.kind !== 'user-terminal').length;
  return { at: new Date(now).toISOString(), total, items, waiting, services, serviceCounts, windows, byProject };
}

/** One permanent service as shown (pure): name, state, port, since when, how it was known. */
export function serviceRow(u, now = Date.now()) {
  const s = u.service || {};
  const running = s.state !== 'stopped' && Number.isInteger(u.pid);
  const started = running ? u.created || null : null;
  return Object.freeze({
    id: `svc:${u.project}:${s.name || u.pid}`, project: u.project, name: s.name || u.name || 'service',
    state: running ? 'running' : 'stopped', declared: !!s.declared, tooling: !!s.tooling, port: Number.isInteger(s.port) ? s.port : null,
    ports: Array.isArray(s.ports) ? s.ports : [], task: s.task || null, why: s.why || null, health: s.health || null,
    pid: running ? u.pid : null, window: !!u.window, cmd: running ? oneLine(u.cmd || u.name, 200) : null,
    startedAt: started, sinceMs: running ? (u.sinceMs ?? since(started, now)) : null,
  });
}

// ---------------------------------------------------------------------------
// Permanent services declared by the projects (.orchestrateur/pipeline.json)
// ---------------------------------------------------------------------------

const portOfUrl = (u) => { try { const x = new URL(String(u)); return Number(x.port) || null; } catch { return null; } };
/** The service's health page (check.url, else versionUrl), http(s) only — shown as a link. */
const healthUrlOf = (d) => [d.check?.url, d.versionUrl].map((u) => {
  try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
}).find(Boolean) || null;

/**
 * The services a project declares (pure): operations.services.<name> →
 * [{name, process, port, task, tooling, checkout}]. `process`: a fragment of the service's
 * command line (e.g. "scripts/psyai-service.mjs"); `port`: declared, else that of check.url /
 * versionUrl; `task`: the scheduled task named after /TN in argv; `tooling`: a tooling server,
 * not the product; `checkout: "prod"`: listed for the production checkout only.
 */
export function declaredServicesOf(pipeline) {
  const services = pipeline?.operations?.services;
  if (!services || typeof services !== 'object') return [];
  return Object.entries(services).filter(([, d]) => d && typeof d === 'object').map(([name, d]) => {
    const argv = Array.isArray(d.argv) ? d.argv.map(String) : [];
    const tn = argv.findIndex(a => /^\/tn$/i.test(a));
    const port = Number.isInteger(d.port) ? d.port : portOfUrl(d.check?.url) || portOfUrl(d.versionUrl) || null;
    return Object.freeze({ name, process: typeof d.process === 'string' && d.process.trim() ? d.process.trim() : null, port, task: tn >= 0 ? argv[tn + 1] || null : null,
      tooling: d.tooling === true, checkout: d.checkout === 'prod' ? 'prod' : null, health: healthUrlOf(d) });
  });
}

/** Is this project folder a development checkout (its .orchestrateur-instance.json says role dev)? */
const isDevCheckout = (dir) => readJson(path.join(dir, '.orchestrateur-instance.json'))?.role === 'dev';

// Parsed declarations re-read only when pipeline.json changes: confined cache.
const declCache = new Map();
/** { project: [declared services] } read from each project's .orchestrateur/pipeline.json. */
export function readDeclaredServices(projects) {
  const out = {};
  for (const p of projects || []) {
    const dir = p?.path || p?.cwd;
    if (!p?.name || !dir) continue;
    const f = path.join(dir, '.orchestrateur', 'pipeline.json');
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = declCache.get(f);
    const all = hit?.key === key ? hit.list : declaredServicesOf(readJson(f));
    if (hit?.key !== key) declCache.set(f, { key, list: all });
    const list = all.some(d => d.checkout === 'prod') && isDevCheckout(dir) ? all.filter(d => d.checkout !== 'prod') : all;
    if (list.length) out[p.name] = list;
  }
  return out;
}

/** The script a command line runs, for an undeclared service's name (pure). */
export function scriptNameOf(cmd, fallback = 'service') {
  const m = String(cmd || '').match(/[^\s"'\\/]+\.(?:mjs|cjs|js|py|cmd|bat|ps1|jar)\b/gi);
  return m ? m[m.length - 1] : fallback;
}

// User request (2026-11-27, verbatim): « Il faudra aussi penser, après tout ce qui est en
// ligne, à un affichage clair sur le dashboard et dans la page du musicien, de l'occupation
// des files… » — which lanes are taken (by which task, since when), which detached
// verification holds the main checkout, and the queued tasks with their state.
/**
 * Occupancy of one musician (pure). `lanes`: [{lane, busy, since, task}] (lane 0 = main
 * checkout); `mainJob`: the verify-job record holding the main checkout or null; `queue`:
 * the raw queue entries in order. A lane is taken when a turn holds it or a task is parked
 * in it (waiting for an answer, paused). A queued task is « held » when it carries `heldBy`,
 * « ready » otherwise.
 */
export function occupancyOf({ lanes = [], mainJob = null, queue = [], now = Date.now() } = {}) {
  const laneRows = lanes.map(l => Object.freeze({
    lane: l.lane, taken: !!(l.busy || l.task), turn: !!l.busy,
    task: l.task ? Object.freeze({ id: l.task.id || null, title: oneLine(l.task.title, 160), state: l.task.state || null }) : null,
    sinceMs: since(l.task?.startedAt || l.since, now),
  }));
  const mainCopy = mainJob ? Object.freeze({
    job: mainJob.id, label: oneLine(mainJob.label || mainJob.command, 160), delivery: !!mainJob.commit,
    state: ['queued', 'waiting', 'running'].includes(mainJob.state) ? mainJob.state : 'delivered',
    sinceMs: since(mainJob.state === 'running' ? mainJob.startedAt : mainJob.state === 'done' ? mainJob.endedAt : mainJob.createdAt, now),
  }) : null;
  const tasks = queue.map((e, i) => Object.freeze({
    id: e.id || null, position: i + 1, head: oneLine(e.prompt, 140),
    state: e.heldBy ? 'held' : 'ready', hold: e.heldBy?.kind || null,
    ref: e.heldBy?.job || e.heldBy?.run || null,
    why: e.heldBy ? oneLine(e.heldBy.why || e.heldBy.kind, 300) : null,
    pauseReply: !!e.pauseReply, sinceMs: since(e.enqueuedAt, now),
  }));
  return Object.freeze({
    lanes: laneRows, mainCopy, queue: tasks,
    counts: Object.freeze({ lanes: laneRows.length, taken: laneRows.filter(l => l.taken).length,
      ready: tasks.filter(t => t.state === 'ready').length, held: tasks.filter(t => t.state === 'held').length }),
  });
}

/** The one-line headline of a card (pure). */
export function headlineOf(state, items, waiting, queue) {
  const tasks = `${queue} tâche${queue > 1 ? 's' : ''}`;
  const verify = items.find(i => i.kind === 'verify-job');
  if (queue > 0 && state === 'background') {
    return verify ? `file retenue par la vérification « ${verify.verify?.label || verify.label} », ${tasks}` : `file retenue par ${items[0].label}, ${tasks}`;
  }
  if (state === 'turn') return `${items.find(i => i.kind === 'turn' || i.kind === 'lane-turn').label}${items.length > 1 ? ` + ${items.length - 1} en fond` : ''}${queue ? ` · ${tasks} en file` : ''}`;
  if (state === 'background') return `${items[0].label}${items.length > 1 ? ` + ${items.length - 1} autre${items.length > 2 ? 's' : ''}` : ''}`;
  if (state === 'waiting') return waiting[0].label;
  return 'au repos';
}

// ---------------------------------------------------------------------------
// Safety net: long processes of a musician that nobody recorded
// ---------------------------------------------------------------------------

const norm = (s) => String(s || '').replace(/\//g, '\\').toLowerCase();
/** Does a command line name the folder `dir` (with a boundary, so genIA never matches genIA2)? */
export function namesDir(cmd, dir) {
  const c = norm(cmd), d = norm(dir).replace(/\\+$/, '');
  if (!d) return false;
  let i = c.indexOf(d);
  while (i >= 0) {
    const next = c[i + d.length];
    if (next === undefined || /[\\"'\s]/.test(next)) return true;
    i = c.indexOf(d, i + 1);
  }
  return false;
}

const SCRIPT_FILE = /\.(?:m?js|cjs|ts|py|pyw|rb|ps1|sh|jar|bat|cmd)(?=["'\s]|$)/i;
// Programs that run the script they are given (an editor or a viewer does not).
const RUNNERS = /^(?:node|nodemon|tsx|ts-node|electron|deno|bun|python[\d.]*|pythonw|py|uv|ruby|java|javaw|powershell|pwsh|bash|sh|cmd|pm2)(?:\.exe|\.cmd)?$/i;
const VALUE_FLAGS = /^(?:-r|--require|--import|--loader|--experimental-loader)$/;

const SHELLS = /^(?:bash|sh|powershell|pwsh|cmd)(?:\.exe)?$/i;
// Flags after which what follows is a text (shell command, code) or a module, not the script to run.
const TEXT_FLAGS = [
  [/^(?:bash|sh)(?:\.exe)?$/i, /^-[a-z]*c$/],
  [/^(?:powershell|pwsh)(?:\.exe)?$/i, /^-(?:c|com|comm|comma|comman|command)$/i],
  [/^cmd(?:\.exe)?$/i, /^\/[ck]$/i],
  [/^(?:node|tsx|ts-node|bun|deno)(?:\.exe|\.cmd)?$/i, /^(?:-e|-p|-pe|-c|--eval|--print|--check)(?:=.*)?$/],
  [/^(?:python[\d.]*|pythonw|py)(?:\.exe)?$/i, /^-[cm]$/],
  [/^ruby(?:\.exe)?$/i, /^-[ec]$/],
];
// Words a shell command may put before the program it starts.
const SHELL_PREFIX = /^\s*(?:(?:exec|nohup|call|env)\s+|start(?:\s+""|\s+\/\w+)*\s+|[A-Za-z_]\w*=\S*\s+)+/;

// PowerShell without -Command or -File reads its first positional argument as a command text.
const POWERSHELL = /^(?:powershell|pwsh)(?:\.exe)?$/i;
const PS_FILE_FLAG = /^-f(?:i|il|ile)?$/i;
const PS_VALUE_FLAG = /^-(?:ex\w*|ep|w|wi\w*|wd|wo\w*|v\w*|inp\w*|if|o\w*|config\w*|psc\w*|settings\w*|custom\w*)$/i;

/** Index of the token opening the implicit command of a PowerShell line, or -1. (pure) */
function implicitCommandAt(tokens) {
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i].text;
    if (!/^-|^\/[a-z]+$/i.test(t)) return i;
    if (PS_FILE_FLAG.test(t)) return -1;
    if (PS_VALUE_FLAG.test(t)) i++; // its value is not the command
  }
  return -1;
}

const tokensOf = (cmd) => [...String(cmd || '').matchAll(/"[^"]*"|'[^']*'|\S+/g)].map(m => ({ text: m[0].replace(/^["']|["']$/g, ''), end: m.index + m[0].length }));
const programOf = (token) => token.replace(/\//g, '\\').split('\\').pop();
/** The text command of a shell without its wrapping quotes (a quoted program followed by arguments is kept). */
const unwrap = (text) => (/^(["']).*\1$/s.test(text) && !/^(?:"[^"]*"|'[^']*')\s/.test(text) ? text.slice(1, -1) : text);
/** The simple commands of a shell text, split on the separators outside quotes. */
const commandsOf = (text) => (text.match(/(?:"[^"]*"|'[^']*'|[^;&|"'\n])+/g) || []).map(c => c.replace(SHELL_PREFIX, ''));

/** Does a command line RUN the declared script, or only cite it? (pure) */
function runsScript(cmd, excerpt) {
  if (!SCRIPT_FILE.test(excerpt)) return true; // not a script file: the excerpt is all there is to go by
  const tokens = tokensOf(cmd);
  const at = norm(cmd).indexOf(norm(excerpt));
  if (!tokens.length || at < 0) return false;
  if (at < tokens[0].end) return true; // the script is the program itself
  const program = programOf(tokens[0].text);
  if (!RUNNERS.test(program)) return false;
  const textFlag = TEXT_FLAGS.find(([p]) => p.test(program))?.[1];
  const flag = textFlag ? tokens.findIndex((t, i) => i > 0 && textFlag.test(t.text)) : -1;
  const runsText = (from) => commandsOf(unwrap(String(cmd).slice(from).trim())).some(c => runsScript(c, excerpt));
  if (flag > 0 && !tokens.slice(1, flag).some(t => SCRIPT_FILE.test(t.text))) {
    return SHELLS.test(program) && runsText(tokens[flag].end);
  }
  const implicit = flag < 0 && POWERSHELL.test(program) ? implicitCommandAt(tokens) : -1;
  if (implicit > 0) return runsText(tokens[implicit - 1].end);
  const script = tokens.find((t, i) => i > 0 && SCRIPT_FILE.test(t.text) && !VALUE_FLAGS.test(tokens[i - 1].text));
  return !script || at < script.end;
}

/** The looser reading (a script handed as an argument to a runner): what it accepts stays visible. (pure) */
function takesScript(cmd, excerpt) {
  if (!SCRIPT_FILE.test(excerpt)) return true; // not a script file: the excerpt is all there is to go by
  const tokens = [...norm(cmd).matchAll(/"[^"]*"|\S+/g)].map(m => ({ text: m[0].replace(/"/g, ''), end: m.index + m[0].length }));
  const at = norm(cmd).indexOf(norm(excerpt));
  if (!tokens.length || at < tokens[0].end) return true; // the script is the program itself
  if (!RUNNERS.test(tokens[0].text.split('\\').pop())) return false;
  const script = tokens.find((t, i) => i > 0 && SCRIPT_FILE.test(t.text) && !VALUE_FLAGS.test(tokens[i - 1].text));
  return !script || at < script.end;
}

/**
 * The safety net. observe({processes, turns, registeredPids, now}) → [{pid, project, name, cmd,
 * created, sinceMs, why}]. An element of the user’s own terminal has `project: null` and
 * `userTerminal: true`: it is no musician’s work.
 * `processes`: the table (proc-tree.mjs: pid, ppid, created, name, cmd);
 * `turns`: [{project, pid, startedAt, endedAt}] alive now or ended; `registeredPids`: pids of
 * recorded work (their descendants are theirs). The watch remembers the turns it saw and the
 * processes it attributed, so an orphan stays attributed after its turn has ended.
 * State is confined to the returned object (it IS the memory of the net); `state()` / `restore()`
 * let the server keep it across restarts.
 */
export function createProcessWatch({ projects = [], minAgeMs = MIN_UNREGISTERED_AGE_MS } = {}) {
  const turns = new Map();       // `${project}:${pid}:${startedAt}` → {project, pid, startedAt, endedAt}
  const attributed = new Map();  // `${pid}:${created}` → {project, why, fromTurn}
  const dirs = projects.filter(p => p?.name && p?.path).map(p => ({ name: p.name, dir: p.path }));

  function observe({ processes = [], turns: seen = [], registeredPids = [], windows = [], declared = {}, listening = new Map(), now = Date.now() } = {}) {
    for (const t of seen) {
      if (!t?.project || !t.pid) continue;
      const k = `${t.project}:${t.pid}:${t.startedAt}`;
      const prev = turns.get(k);
      turns.set(k, { project: t.project, pid: t.pid, startedAt: t.startedAt, endedAt: t.endedAt || prev?.endedAt || null });
    }
    for (const [k, t] of turns) if (t.endedAt && now - ms(t.endedAt) > TURN_MEMORY_MS) turns.delete(k);
    const byPid = new Map(processes.map(p => [p.pid, p]));
    const created = (p) => ms(String(p.created || '').replace(/(\.\d{3})\d+/, '$1'));
    const registered = new Set(registeredPids);
    // Proven parent: alive in this table and created before the child (a stale ppid is not a parent).
    const parentOf = (p) => { const q = byPid.get(p.ppid); return q && created(q) != null && created(p) != null && created(q) <= created(p) ? q : null; };
    const ancestors = (p) => { const out = []; let q = parentOf(p); const seenPids = new Set(); while (q && !seenPids.has(q.pid)) { seenPids.add(q.pid); out.push(q); q = parentOf(q); } return out; };
    // The user's own terminal: a WindowsTerminal.exe started by the explorer.
    const isUserTerminal = (p) => /^windowsterminal\.exe$/i.test(p.name || '') && /^explorer\.exe$/i.test(parentOf(p)?.name || '');
    const inUserTerminal = (p) => ancestors(p).some(isUserTerminal);
    // Whose a finding is: the user's when in their terminal, unless a turn started it. No project:
    // it was the user's when seen there, and stays so once the terminal's tab is closed.
    const ownerOf = (p, c) => (!c.project || (inUserTerminal(p) && !c.inTurn && !c.fromTurn) ? { project: null, userTerminal: true } : { project: c.project });
    const liveTurnPid = new Map([...turns.values()].filter(t => !t.endedAt).map(t => [t.pid, t]));
    // Is this process the live turn holding its pid? The turns remembered here are never closed and
    // Windows reuses pids: in the user's terminal, one created after the turn started is not it.
    const isTurn = (p) => { const t = liveTurnPid.get(p.pid); return !!t && (!inUserTerminal(p) || created(p) <= ms(t.startedAt)); };
    // The live turn a process descends from. In the user's terminal only a turn running INSIDE it
    // counts: a turn's pid held by the terminal, anything above it, or a later shell or program of
    // it is a reused pid.
    const turnAbove = (p, anc = ancestors(p), own = inUserTerminal(p)) => anc.find(a => isTurn(a) && (!own || inUserTerminal(a)));
    const classify = (p) => {
      const key = `${p.pid}:${p.created}`;
      if (attributed.has(key)) return attributed.get(key);
      const anc = ancestors(p);
      const own = inUserTerminal(p);
      const turnAnc = turnAbove(p, anc, own);
      if (turnAnc) return { project: liveTurnPid.get(turnAnc.pid).project, why: 'descend d’un tour', inTurn: true };
      const c = created(p);
      for (const d of dirs) {
        if (!namesDir(p.cmd, d.dir)) continue;
        const during = [...turns.values()].some(t => t.project === d.name && c != null && c >= ms(t.startedAt) && (!t.endedAt || c <= ms(t.endedAt)));
        if (during) return { project: d.name, why: 'lancé pendant un tour, dans le dossier du musicien' };
      }
      // Under a reused pid in the terminal: nobody's turn, still listed, as the user's.
      if (own && anc.some(a => liveTurnPid.has(a.pid) && inUserTerminal(a))) return { project: null, why: 'terminal ouvert par l’utilisateur' };
      return null;
    };
    const found = new Map();
    // A visible window of the fleet is reported at once, recorded or not, during its turn or not.
    const titleOf = new Map((windows || []).filter(w => Number.isInteger(w?.pid)).map(w => [w.pid, String(w.title || '')]));
    const windowed = [];
    for (const p of processes) {
      if (!titleOf.has(p.pid)) continue;
      const c = classify(p) || (CONSOLE_NAMES.has(String(p.name).toLowerCase())
        ? dirs.filter(d => namesDir(p.cmd, d.dir)).map(d => ({ project: d.name, why: 'console dans le dossier du musicien' }))[0]
        : null);
      if (!c) continue;
      const age = created(p) != null ? now - created(p) : 0;
      const owner = ownerOf(p, c);
      windowed.push(Object.freeze({ pid: p.pid, ...owner, name: p.name, cmd: oneLine(p.cmd, 300), created: p.created, sinceMs: age,
        why: c.why === 'descend d’un tour' ? 'ouverte par un tour' : c.why, window: true, title: oneLine(titleOf.get(p.pid), 160) }));
    }
    const windowPids = new Set(windowed.map(w => w.pid));
    for (const p of processes) {
      if (windowPids.has(p.pid)) continue;
      if (isTurn(p) || registered.has(p.pid)) continue;
      if (HELPER_NAMES.has(String(p.name).toLowerCase()) || HELPERS.test(p.cmd || '')) continue;
      if (ancestors(p).some(a => registered.has(a.pid))) continue;
      const c = classify(p);
      if (!c) continue;
      // Remembered once seen (the turn may end before the next table).
      attributed.set(`${p.pid}:${p.created}`, { project: c.project, why: c.why === 'descend d’un tour' ? 'resté après la fin de son tour' : c.why, fromTurn: !!(c.inTurn || c.fromTurn) });
      if (c.inTurn) continue; // the turn itself is the activity while it lives
      found.set(p.pid, { p, c: attributed.get(`${p.pid}:${p.created}`) });
    }
    // Forget attributions of processes gone from the table.
    const present = new Set(processes.map(p => `${p.pid}:${p.created}`));
    for (const k of attributed.keys()) if (!present.has(k)) attributed.delete(k);
    const out = [];
    // A shell of the user's terminal (its direct child) never stands for what runs under it.
    const isPrompt = (p) => { const q = parentOf(p); return !!q && isUserTerminal(q); };
    for (const { p, c } of found.values()) {
      const age = created(p) != null ? now - created(p) : 0;
      if (age < minAgeMs) continue;
      // Only the top of a reported tree: its children are part of the same work (in the user's
      // terminal, where turns and the user's own programs mix, only those of the same owner; once
      // its tab is closed, a program of the user never stands for a musician's, nor the reverse).
      const owner = ownerOf(p, c).project;
      const own = inUserTerminal(p);
      if (ancestors(p).some(a => found.has(a.pid) && now - (created(a) ?? now) >= minAgeMs
        && (own ? !isPrompt(a) && ownerOf(a, found.get(a.pid).c).project === owner : !found.get(a.pid).c.project === !owner))) continue;
      out.push(Object.freeze({ pid: p.pid, ...ownerOf(p, c), name: p.name, cmd: oneLine(p.cmd, 300), created: p.created, sinceMs: age, why: c.why }));
    }
    // What the user's terminals run directly, listed whatever the turns remembered say.
    const listed = new Set(out.map(o => o.pid));
    const terminal = processes.filter(p => !windowPids.has(p.pid) && !listed.has(p.pid) && !registered.has(p.pid)
      && !HELPER_NAMES.has(String(p.name).toLowerCase()) && !HELPERS.test(p.cmd || '')
      && created(p) != null && now - created(p) >= minAgeMs && parentOf(p) && isUserTerminal(parentOf(p)))
      .map(p => Object.freeze({ pid: p.pid, project: null, userTerminal: true, name: p.name, cmd: oneLine(p.cmd, 300), created: p.created, sinceMs: now - created(p), why: 'terminal ouvert par l’utilisateur' }));
    const recorded = (p) => [p, ...ancestors(p)].some(q => registered.has(q.pid));
    // Whose a process that only cites a service's script is: the user's when in their terminal, unless a turn started it.
    const citingOwner = (p) => { const c = classify(p); return c ? ownerOf(p, c) : inUserTerminal(p) ? { project: null, userTerminal: true } : null; };
    const inLiveTurn = (p) => !!turnAbove(p);
    // A server running deeper in those terminals, in a project folder, is listed even when no turn
    // covered its start: the top listener not already standing under a listed program of a project.
    const ownPorts = (p) => (listening && listening.get(p.pid)) || [];
    const inFolder = (p) => [p, ...ancestors(p)].some(q => dirs.some(d => namesDir(q.cmd, d.dir)));
    const shown = new Set([...listed, ...terminal.map(t => t.pid), ...windowPids]);
    // The port is tested first: ancestors are walked only for what listens.
    const serves = (p) => ownPorts(p).length > 0 && !shown.has(p.pid) && inUserTerminal(p) && !isPrompt(p) && !isTurn(p)
      && !recorded(p) && inFolder(p)
      && !HELPER_NAMES.has(String(p.name).toLowerCase()) && !HELPERS.test(p.cmd || '')
      && created(p) != null && now - created(p) >= Math.max(minAgeMs, SERVICE_MIN_AGE_MS)
      && !classify(p)?.inTurn && !classify(p)?.fromTurn;
    const listeners = processes.filter(serves);
    const covers = (a) => listeners.includes(a) || (isPrompt(a) ? shown.has(a.pid) && ownPorts(a).length > 0 : listed.has(a.pid) && inFolder(a));
    const deeper = listeners.filter(p => !ancestors(p).some(covers))
      .map(p => Object.freeze({ pid: p.pid, project: null, userTerminal: true, name: p.name, cmd: oneLine(p.cmd, 300), created: p.created, sinceMs: now - created(p), why: 'terminal ouvert par l’utilisateur' }));
    return withServices([...windowed, ...out, ...terminal, ...deeper], { processes, byPid, ancestors, created, isPrompt, citingOwner, recorded, inLiveTurn, declared, listening, now });
  }

  /**
   * Marks the permanent services among the findings and adds the declared ones the net did not
   * attribute (running: the top process matching `process` and naming the project's folder;
   * else « arrêté » when a `process` is declared).
   */
  function withServices(findings, { processes, byPid, ancestors, created, isPrompt, citingOwner, recorded, inLiveTurn, declared, listening, now }) {
    const dirOf = new Map(dirs.map(d => [d.name, d.dir]));
    const absolute = (f) => /^(?:[a-z]:[\\/]|\\\\)/i.test(f);
    const namesFleetDir = (q) => dirs.some(x => namesDir(q.cmd, x.dir));
    const portsOf = (p) => {
      const tree = processes.filter(q => q.pid === p.pid || ancestors(q).some(a => a.pid === p.pid));
      return [...new Set(tree.flatMap(q => (listening && listening.get(q.pid)) || []))].sort((a, b) => a - b);
    };
    const names = (p, d) => !!d.process && norm(p.cmd).includes(norm(d.process));
    // Whose service a command line naming the script is: absolute script or the project's folder,
    // else a relative script outside every folder of the fleet (cwd unknown: a Windows service's).
    const provesProject = (p, d, project) => absolute(d.process) || namesDir(p.cmd, dirOf.get(project) || '');
    const fitsProject = (p, d, project) => provesProject(p, d, project)
      || (/[\\/]/.test(d.process) && ![p, ...ancestors(p)].some(namesFleetDir));
    // Listening on the declared port proves the server whatever the form of its command line. A
    // descendant's port counts unless that descendant is itself recognised as this service.
    const servesPort = (p, d, project) => !!d.port && processes.some(q => ((listening && listening.get(q.pid)) || []).includes(d.port)
      && (q.pid === p.pid || (ancestors(q).some(a => a.pid === p.pid) && !(names(q, d) && fitsProject(q, d, project)))));
    const runsDeclared = (p, d, project) => names(p, d) && (runsScript(p.cmd, d.process) || servesPort(p, d, project));
    const takesDeclared = (p, d) => names(p, d) && takesScript(p.cmd, d.process);
    // The command line alone proves whose service it is.
    const provenBy = (p, d, project) => runsDeclared(p, d, project) && provesProject(p, d, project);
    const matches = (p, d, project, runs = runsDeclared) => runs(p, d, project) && fitsProject(p, d, project);
    const declaredSvc = (d, ports, extraWhy = '') => ({ name: d.name, declared: true, process: d.process, port: d.port ?? ports[0] ?? null, ports, task: d.task,
      tooling: !!d.tooling, health: d.health || null, why: `service ${d.tooling ? 'd’outillage ' : ''}déclaré${extraWhy}` });
    const under = (p) => Object.freeze(ancestors(p).map(a => a.pid));
    // A port-only declaration: the listener, unless it is a system program or a proxy (tailscale serve
    // listens for a project without being it) or names another folder of the fleet.
    const listenerOf = (port, project) => processes.find(p => ((listening && listening.get(p.pid)) || []).includes(port)
      && !NOT_A_PROJECT_LISTENER(p)
      && ((chain) => chain.some(q => namesDir(q.cmd, dirOf.get(project) || '')) || !chain.some(namesFleetDir))([p, ...ancestors(p)])) || null;
    const serviceOf = (f) => {
      const p = byPid.get(f.pid);
      if (!p) return null;
      const ports = portsOf(p);
      // Declared: by the project it was attributed to, else by any project the command line proves.
      const own = (declared[f.project] || []).find(d => matches(p, d, f.project));
      if (own) return { project: f.project, service: declaredSvc(own, ports) };
      for (const [project, list] of Object.entries(declared)) {
        const d = list.find(x => provenBy(p, x, project));
        if (d) return { project, service: declaredSvc(d, ports) };
      }
      // In the user's terminal, the listener of a port-only declaration is that declared service, and
      // so is the silent launcher standing above it and nothing else that listens (one line for both).
      const ownPorts = (listening && listening.get(p.pid)) || [];
      if (f.userTerminal) {
        const launches = (q, project, port) => !ownPorts.length && ports.every(x => x === port) && !isPrompt(p) && ancestors(q).some(a => a.pid === p.pid)
          && (!namesFleetDir(p) || namesDir(p.cmd, dirOf.get(project) || ''));
        for (const [project, list] of Object.entries(declared)) {
          const d = list.find(x => { const q = !x.process && x.port ? listenerOf(x.port, project) : null; return !!q && (q.pid === p.pid || launches(q, project, x.port)); });
          if (d) return { project, service: declaredSvc(d, ports, ` (à l’écoute du port ${d.port})`) };
        }
      }
      const age = created(p) != null ? now - created(p) : 0;
      if (age < SERVICE_MIN_AGE_MS) return null;
      const anc = ancestors(p);
      const sched = anc.some(a => SCHEDULER.test(a.cmd || ''));
      const wrapped = !sched && anc.some(a => SERVICE_WRAPPER.test(a.cmd || a.name || ''));
      if (!sched && !wrapped && !ports.length) return null;
      // A shell of the user's terminal is a server only for a port it listens on itself.
      if (f.userTerminal && isPrompt(p) && !ownPorts.length) return null;
      // Undeclared: the project whose folder the command line names, else the attributed one.
      // In the user's terminal a relative command takes the folder of the closest parent naming one.
      const chain = f.userTerminal ? [p, ...anc] : [p];
      const holder = chain.find(q => dirs.some(d => namesDir(q.cmd, d.dir)));
      const named = holder ? dirs.filter(d => namesDir(holder.cmd, d.dir)) : [];
      if (f.userTerminal && !named.length) return null; // the user's own, of no project
      const project = named.some(d => d.name === f.project) ? f.project : named[0]?.name ?? f.project;
      const port = (f.userTerminal ? ownPorts[0] : null) ?? ports[0] ?? null; // its own port before a child's
      return { project, service: { name: scriptNameOf(p.cmd, p.name), declared: false, port, ports,
        why: sched ? 'lancé par une tâche planifiée' : wrapped ? 'lancé par un service Windows' : `à l’écoute du port ${port}` } };
    };
    const marked = findings.map(f => {
      const s = serviceOf(f);
      if (!s) return f;
      const { userTerminal, ...rest } = f;
      return Object.freeze({ ...rest, project: s.project, under: under(byPid.get(f.pid)), service: Object.freeze(s.service) });
    });
    const seenSvc = new Set(marked.filter(f => f.service?.declared).map(f => `${f.project}:${f.service.name}`));
    const seenPid = new Set(marked.map(f => f.pid));
    const extra = [];
    for (const [project, list] of Object.entries(declared || {})) {
      for (const d of list) {
        if ((!d.process && !d.port) || seenSvc.has(`${project}:${d.name}`)) continue;
        const hits = d.process ? processes.filter(p => matches(p, d, project)) : [listenerOf(d.port, project)].filter(Boolean);
        const top = hits.find(p => !ancestors(p).some(a => hits.includes(a)));
        if (top && seenPid.has(top.pid)) continue;
        if (top) {
          const ports = portsOf(top);
          extra.push(Object.freeze({ pid: top.pid, project, name: top.name, cmd: oneLine(top.cmd, 300), created: top.created,
            sinceMs: created(top) != null ? now - created(top) : 0, why: 'service déclaré', under: under(top),
            service: Object.freeze(declaredSvc(d, ports, d.process ? '' : ` (à l’écoute du port ${d.port})`)) }));
        } else {
          extra.push(Object.freeze({ pid: null, project, name: d.name, why: 'service déclaré',
            service: Object.freeze({ ...declaredSvc(d, []), port: d.port, state: 'stopped', why: d.process ? 'aucun processus ne correspond' : `personne n’écoute le port ${d.port}` }) }));
        }
      }
    }
    // What the user's terminal runs under a listed declared service is that service, not another
    // one, unless it is itself another declared service or another project's.
    const all = [...marked, ...extra];
    const declaredKey = (f) => (f.service?.declared ? `${f.project}:${f.service.name}` : null);
    const declaredAt = new Map(all.filter(f => declaredKey(f) && f.pid != null).map(f => [f.pid, f]));
    const projectsOf = (f) => (f.project ? [f.project] : dirs.filter(d => namesDir(byPid.get(f.pid)?.cmd, d.dir)).map(d => d.name));
    const partOf = (f, svc) => (declaredKey(f) ? declaredKey(f) === declaredKey(svc) : !projectsOf(f).length || projectsOf(f).includes(svc.project));
    const fromTerminal = new Set(findings.filter(f => f.userTerminal && !f.window).map(f => f.pid));
    const kept = all.filter(f => !fromTerminal.has(f.pid)
      || !ancestors(byPid.get(f.pid)).some(a => declaredAt.has(a.pid) && partOf(f, declaredAt.get(a.pid))));
    // A process that only cites a service's script is not that service, but it stays visible.
    // One line per tree: nothing is added under a listed process, nor above a service it launched.
    // A shell of the user's terminal stands for nothing it runs.
    const listed = new Set(kept.map(f => f.pid));
    const launchers = new Set(kept.flatMap(f => (f.service ? f.under || [] : [])));
    const isUp = (project, d) => kept.some(f => f.project === project && f.service?.name === d.name && Number.isInteger(f.pid));
    // Beside a running server, the net's own rules hold: a live turn stands for its processes,
    // and a short command is not reported. With no server, what cites it was shown and stays.
    const brief = (p) => inLiveTurn(p) || (created(p) != null && now - created(p) < minAgeMs);
    const represented = (p) => listed.has(p.pid) || launchers.has(p.pid) || recorded(p) || ancestors(p).some(a => listed.has(a.pid) && !isPrompt(a));
    const citing = Object.entries(declared || {}).flatMap(([project, list]) => processes
      // The command line is tested first: ancestors are walked only for what names a script.
      .filter(p => list.some(d => names(p, d)) && !represented(p)
        && list.some(d => matches(p, d, project, takesDeclared) && !matches(p, d, project) && !(isUp(project, d) && brief(p))))
      .map(p => ({ p, project })));
    const citingPids = new Set(citing.map(c => c.p.pid));
    const cited = [...new Map(citing.filter(c => !ancestors(c.p).some(a => citingPids.has(a.pid))).map(c => [c.p.pid, c])).values()]
      .map(({ p, project }) => {
        const owner = citingOwner(p);
        return Object.freeze({ pid: p.pid, ...(owner?.userTerminal ? { project: null, userTerminal: true } : { project: owner?.project || project }),
          name: p.name, cmd: oneLine(p.cmd, 300), created: p.created, sinceMs: created(p) != null ? now - created(p) : 0, why: 'cite le script d’un service' });
      });
    return [...kept, ...cited];
  }
  const state = () => ({ turns: [...turns.values()], attributed: [...attributed] });
  const restore = (s) => {
    for (const t of s?.turns || []) if (t?.project && t.pid) turns.set(`${t.project}:${t.pid}:${t.startedAt}`, t);
    for (const [k, v] of s?.attributed || []) if (k && v && typeof v === 'object' && 'project' in v) attributed.set(k, v); // project null: the user's
  };
  return { observe, state, restore };
}

/** The turns the safety net needs, read from the pid files (alive now). */
export function liveTurns(root, { config = null, alive = holderAliveNoWait } = {}) {
  const cfg = config || readConfig(root);
  const out = [];
  const logs = path.join(root, 'logs');
  for (const p of (cfg.projects || []).map(x => x.name).filter(Boolean)) {
    const t = pidFileProcess(path.join(logs, `${p}.pid`), alive);
    if (t) out.push({ project: p, pid: t.pid, startedAt: t.since, endedAt: null });
    let lanes = [];
    try { lanes = fs.readdirSync(path.join(logs, 'lanes', p)).filter(f => /^\d+\.pid$/.test(f)); } catch { /* none */ }
    for (const f of lanes) { const lt = pidFileProcess(path.join(logs, 'lanes', p, f), alive); if (lt) out.push({ project: p, pid: lt.pid, startedAt: lt.since, endedAt: null }); }
  }
  return out;
}

/** Pids of recorded work (their descendants belong to them). */
export function registeredPids(root) {
  const pids = [];
  for (const e of readBgEntries(root)) if (e.state === 'running' && e.pid) pids.push(e.pid);
  for (const j of readVerifyJobs(root, { alive: () => true })) if (['queued', 'waiting', 'running'].includes(j.state) && j.runnerPid) pids.push(j.runnerPid);
  return pids;
}

/**
 * One pass of the safety net (the server, every minute): the process table read
 * asynchronously (never on the event loop), then observe(). → findings, or null
 * when the table could not be read (the previous findings are kept by the caller).
 */
export async function scanUnregistered(root, watch, { config = null, now = Date.now(), listProcesses = listProcessesAsync, listWindows = listWindowedAsync, listListening = listListeningAsync, track = (_name, fn) => fn() } = {}) {
  const [table, windows, listening] = await Promise.all([listProcesses({ after: now - 1 }), listWindows(), listListening()]);
  if (!table) return null;
  const processes = Array.isArray(table) ? table : table.processes || [];
  // After the await: its own tracked section, or a block here would have no name.
  return track('sweepActivityWatch/observe', () => {
    noteProcessStarts(processes);
    const cfg = config || readConfig(root);
    const declared = readDeclaredServices((cfg.projects || []).map(p => ({ name: p.name, path: p.path || p.cwd })));
    return watch.observe({ processes, turns: liveTurns(root, { config }), registeredPids: registeredPids(root), windows: windows || [], declared, listening: listening || new Map(), now: Date.now() });
  });
}

/** The journal line a musician receives for a new visible window of its own (pure). */
export function windowNotice(finding, { now = Date.now() } = {}) {
  const what = finding.title ? `« ${oneLine(finding.title, 120)} » (${finding.name}, pid ${finding.pid})` : `${finding.name} (pid ${finding.pid})`;
  return {
    type: 'notification', subtype: 'console_window',
    consoleWindow: { pid: finding.pid, name: finding.name, title: finding.title || '', why: finding.why },
    text: `🪟 Fenêtre visible ouverte par ton travail : ${what} — ${finding.why}. Lance tes tâches détachées par bg.mjs run (sans fenêtre). Commande : ${oneLine(finding.cmd, 200)}`,
    timestamp: new Date(now).toISOString(),
  };
}
