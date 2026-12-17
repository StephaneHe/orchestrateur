#!/usr/bin/env node
// ============================================================================
// scripts/lanes.mjs — lanes: parallel tasks of the SAME musician (0.101.0)
// ============================================================================
//
// Design: docs/PLAN-parallel-tasks-same-musician.md. A lane is an execution
// slot of a musician: a working directory, a turn lock, a log, a session file,
// a .pid. Lane 0 is the musician's own checkout with today's file names
// (logs/<p>.jsonl, .session, .pid, .turnlock). Lanes k ≥ 1 are persistent git
// worktrees under <root>/lanes/<project>/<k> (gitignored), with their files
// under logs/lanes/<project>/<k>.*. A task runs on its own branch
// lane/<k>/<task>, created from the tip of the integration branch (the branch
// checked out in the main checkout), and is integrated back at its end:
// merge of the integration branch into the task branch, release from the
// changelog fragments, fast-forward of the main checkout. Never pushed.
// A finished task's branch is kept one week, then deleted (user decision Q2,
// pruneRetainedBranches); integration is a merge, never a squash (Q3).
//
// `maxParallel` (config.json project entry, else defaults.maxParallel),
// default 2 since 0.103.0 (user decision Q1); 1 = exactly the 0.67.0 behaviour.
// Since 0.104.0, a project with a dev instance (`devOf`) defaults to 1: the dev
// goes first, the production orchestrator follows at the next update.
//
// CLI:  node scripts/lanes.mjs status <project> [--json]
//       node scripts/lanes.mjs release <project> <lane>   (frees a lane held
//       by a task waiting for an answer; its work stays on its branch)
//       node scripts/lanes.mjs prune <project> [--dry-run]   (deletes finished
//       task branches older than one week; also run at each lane task start
//       and by the server's hourly sweep)
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { renameRetry } from './atomic-file.mjs';
import { withVersionLink } from './changelog-links.mjs';
import { syncVersionMentions, BARE_VERSION_RE, isBareVersionFile } from './code-delivery.mjs';
import { runReleaseTreeCheck } from './release-tree-check.mjs';
import { refreshTestList, guardTestList, TEST_LIST_FILE } from './test-catalog.mjs';
import { gitSync } from './git-run.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { holderAlive } from './process-identity.mjs';
import { pausedRunEntries } from './run-index.mjs';

export const HARD_CAP = 4;
// User decision Q1 (2026-10-15): « Q1: defaut a 2, et on monitore pour verifier
// si on peut passer a 3. » An explicit `maxParallel: 1` keeps the 0.67.0 path.
export const DEFAULT_MAX_PARALLEL = 2;
const EXCLUDED_FROM_COMMIT = ['.orchestrateur-callback.md', '.claude', '.orchestrateur/runs'];

// User decision (2026-10-15), verbatim: « il ne faudra passer d'abord que
// orchestrateur-dev, on ne passera orchestrateur qu'a la maj suivante ». A
// project that has a dev instance (another entry with `devOf: <it>`) is the
// production orchestrator: it keeps the 0.67.0 path (1) unless its own entry
// sets `maxParallel`; `defaults.maxParallel` does not reach it. Lifted at the
// next update by setting DEV_PILOT_FIRST to false.
export const DEV_PILOT_FIRST = true;

/** { value, source: 'project'|'defaults'|'dev-pilot-first'|'default', why? } */
export function maxParallelInfo(config, project) {
  const clamp = (x) => { const v = Number(x); return Number.isFinite(v) && v >= 1 ? Math.min(HARD_CAP, Math.floor(v)) : 1; };
  if (project?.maxParallel != null) return { value: clamp(project.maxParallel), source: 'project' };
  const dev = DEV_PILOT_FIRST && project?.name ? (config?.projects || []).find(p => p && p.devOf === project.name && p.name !== project.name) : null;
  if (dev) return { value: 1, source: 'dev-pilot-first', why: `${dev.name} passe d'abord aux couloirs ; ${project.name} n'y passera qu'à la mise à jour suivante (décision utilisateur du 2026-10-15)` };
  if (config?.defaults?.maxParallel != null) return { value: clamp(config.defaults.maxParallel), source: 'defaults' };
  return { value: DEFAULT_MAX_PARALLEL, source: 'default' };
}

// User request (2026-10-18), verbatim: « orchestrateur-dev : il faut activer
// P9 », with the 2026-10-15 rule that the dev instance pilots lanes first. P9
// (pipeline runs in lanes) is on for a dev instance (`devOf`) only; any other
// project keeps its pipeline runs in lane 0 (rule `pipeline-pilot`) unless its
// own entry, or `defaults`, sets `pipelineLanes`. Lifted once the pilot is
// judged good, by setting PIPELINE_LANES_PILOT_ONLY to false.
export const PIPELINE_LANES_PILOT_ONLY = true;

/** { value: boolean, source: 'project'|'defaults'|'dev-pilot'|'pilot-only'|'default', why? } */
export function pipelineLanesInfo(config, project) {
  if (typeof project?.pipelineLanes === 'boolean') return { value: project.pipelineLanes, source: 'project' };
  if (typeof config?.defaults?.pipelineLanes === 'boolean') return { value: config.defaults.pipelineLanes, source: 'defaults' };
  if (!PIPELINE_LANES_PILOT_ONLY) return { value: true, source: 'default' };
  if (project?.devOf) return { value: true, source: 'dev-pilot' };
  return { value: false, source: 'pilot-only', why: `${project?.name || 'ce projet'} : pipelines dans la copie principale ; orchestrateur-dev pilote d'abord les pipelines en couloir (décision utilisateur du 2026-10-18)` };
}

export function maxParallelFor(config, project) {
  return maxParallelInfo(config, project).value;
}

/**
 * Directory of lane k. Default `<orchestrator root>/lanes/<project>/<k>`.
 * `lanes.dir` of the project's .orchestrateur/pipeline.json (relative to the
 * project, outside it) moves its lanes, e.g. orchestrateur-dev, whose musician
 * must never write under the production root that dispatches it.
 */
export function laneDir(root, project, k) {
  const name = typeof project === 'string' ? project : project.name;
  const own = typeof project === 'object' && project.path ? laneBase(project.path) : null;
  return own ? path.join(own, String(k)) : path.join(root, 'lanes', name, String(k));
}
export function laneBase(projectPath) {
  const rel = laneConfig(projectPath).lanes?.dir;
  if (typeof rel !== 'string' || !rel.trim() || path.isAbsolute(rel)) return null;
  const base = path.resolve(projectPath, rel);
  const inside = path.relative(path.resolve(projectPath), base);
  return inside === '' || !inside.startsWith('..') ? null : base;          // never inside the repository itself
}

/** Files of a lane. Lane 0 keeps the legacy names, byte for byte. */
export function laneFiles(logsDir, projectName, k) {
  if (!k) return {
    log: path.join(logsDir, `${projectName}.jsonl`), session: path.join(logsDir, `${projectName}.session`),
    pid: path.join(logsDir, `${projectName}.pid`), lock: path.join(logsDir, `${projectName}.turnlock`), task: null,
  };
  const d = path.join(logsDir, 'lanes', projectName);
  return { log: path.join(d, `${k}.jsonl`), session: path.join(d, `${k}.session`), pid: path.join(d, `${k}.pid`),
    lock: path.join(d, `${k}.turnlock`), task: path.join(d, `${k}.task.json`) };
}
export const exclusiveLockFile = (logsDir, p) => path.join(logsDir, `${p}.exclusive`);
export const resourceLockFile = (logsDir, p, key) => path.join(logsDir, 'lanes', p, `res-${String(key).replace(/[^a-z0-9-]/gi, '_')}.lock`);
export const integrateLockFile = (logsDir, p) => path.join(logsDir, `${p}.integrate.lock`);

// ---------- locks (same semantics as the 0.67.0 turn lock) --------------------
export function pidIsAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
export function lockHolder(file, self = process.pid) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Number.isFinite(j.pid) && j.pid !== self && pidIsAlive(j.pid) ? j : null; }
  catch { return null; }
}
/** Exclusive create; a dead owner's lock is taken over. True if held by us. */
export function tryLock(file, info = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...info }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') return true;   // a lock that cannot be written never blocks a turn
      try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) return true; } catch {}
      if (lockHolder(file)) return false;
      try { fs.unlinkSync(file); } catch {}
    }
  }
  return false;
}
export function releaseLock(file) {
  try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file); } catch {}
}
export function readTask(file) { try { return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; } }
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  renameRetry(tmp, file);   // EPERM while another process reads lanes.json (rule 0.74.3)
}

// ---------- git ---------------------------------------------------------------
export function git(dir, args, opts = {}) {
  const r = gitSync(args, { cwd: dir, encoding: 'utf8', windowsHide: true, ...opts });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
function identityArgs(dir) {
  return git(dir, ['config', 'user.email']).out ? [] : ['-c', 'user.name=orchestrateur', '-c', 'user.email=orchestrateur@localhost'];
}
export function currentBranch(dir) { const r = git(dir, ['symbolic-ref', '-q', '--short', 'HEAD']); return r.ok ? r.out : null; }

/** Lanes reserved by a task waiting for an answer (state input). */
export function reservedLanes(logsDir, projectName, max) {
  const out = [];
  for (let k = 1; k < Math.max(max, HARD_CAP); k++) {
    const t = readTask(laneFiles(logsDir, projectName, k).task);
    if (t && t.state === 'input') out.push(k);
  }
  return out;
}

/**
 * Creates lane k if needed: `git worktree add --detach`, workspace trust (the
 * CLI ignores permissions.allow in an untrusted folder, 0.30.0), provisioning.
 */
export async function ensureLane({ root, project, k, trust = true }) {
  const dir = laneDir(root, project, k);
  const known = fs.existsSync(path.join(dir, '.git'));
  if (!known) {
    git(project.path, ['worktree', 'prune']);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const r = git(project.path, ['worktree', 'add', '--detach', dir, 'HEAD']);
    if (!r.ok) throw new Error(`git worktree add : ${r.err || r.out}`);
    if (trust) {
      try { (await import('./workspace-trust.mjs')).trustWorkspace(dir); }
      catch (e) { console.error(`[lanes] confiance du dossier ${dir} non posée : ${e.message}`); }
    }
    const reg = path.join(root, 'lanes', project.name, 'lanes.json');
    let j = {}; try { j = JSON.parse(fs.readFileSync(reg, 'utf8')); } catch {}
    j[k] = { lane: k, path: dir, createdAt: new Date().toISOString(), base: git(project.path, ['rev-parse', 'HEAD']).out };
    writeJson(reg, j);
  }
  provisionLane(project.path, dir);
  return { dir, created: !known };
}

/**
 * A worktree has only tracked files. Ignored local files the musician needs
 * (CLAUDE.local.md, .claude/settings*.json, .env*) are copied at every task
 * start; `lanes.copy` / `lanes.link` of .orchestrateur/pipeline.json add more.
 * Only files IGNORED by git are copied: an untracked, non-ignored file would
 * be committed by the integration.
 */
export function provisionLane(mainDir, dir) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(mainDir, '.orchestrateur', 'pipeline.json'), 'utf8')).lanes || {}; } catch {}
  const wanted = new Set(['CLAUDE.local.md', '.claude/settings.json', '.claude/settings.local.json', ...(Array.isArray(cfg.copy) ? cfg.copy : [])]);
  try { for (const f of fs.readdirSync(mainDir)) if (/^\.env/.test(f)) wanted.add(f); } catch {}
  const copied = [];
  for (const rel of wanted) {
    const src = path.join(mainDir, rel);
    if (!/^[\w.\-/]+$/.test(rel) || rel.includes('..') || !fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    if (git(mainDir, ['ls-files', '--error-unmatch', rel]).ok) continue;          // tracked: already in the worktree
    if (!git(mainDir, ['check-ignore', '-q', rel]).ok) continue;                  // untracked and not ignored: never
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(src, path.join(dir, rel));
    copied.push(rel);
  }
  for (const rel of Array.isArray(cfg.link) ? cfg.link : []) {
    const src = path.join(mainDir, rel), dst = path.join(dir, rel);
    if (!/^[\w.\-/]+$/.test(rel) || rel.includes('..') || !fs.existsSync(src) || fs.existsSync(dst)) continue;
    if (!git(mainDir, ['check-ignore', '-q', rel]).ok) continue;
    try { fs.symlinkSync(src, dst, 'junction'); copied.push(`${rel} (lien)`); } catch (e) { console.error(`[lanes] lien ${rel} : ${e.message}`); }
  }
  return copied;
}

/** Archives whatever a lane holds (commits beyond its base, uncommitted changes). */
function archiveLane(logsDir, projectName, dir, name, base) {
  const parts = [];
  if (base) { const d = git(dir, ['diff', '--binary', `${base}`, 'HEAD']); if (d.out) parts.push(d.out); }
  const w = git(dir, ['diff', '--binary', 'HEAD']); if (w.out) parts.push(w.out);
  if (!parts.length) return null;
  const f = path.join(logsDir, 'lanes', projectName, `${name}.diff`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, parts.join('\n') + '\n');
  return f;
}

/** Commits what the task left (local-only files excluded). Returns the new commit or null. */
export function commitLeftovers(dir, message, { verify = false } = {}) {
  commitLeftovers.lastError = '';
  git(dir, ['add', '-A', '--', '.', ...EXCLUDED_FROM_COMMIT.map(p => `:(exclude)${p}`)]);
  if (git(dir, ['diff', '--cached', '--quiet']).ok) return null;
  const r = git(dir, [...identityArgs(dir), 'commit', '-q', ...(verify ? [] : ['--no-verify']), '-m', message]);
  if (!r.ok) { commitLeftovers.lastError = r.err || r.out; return null; }
  return git(dir, ['rev-parse', 'HEAD']).out;
}

/**
 * `lanes.releaseCheck` of .orchestrateur/pipeline.json: argv run in the lane on
 * the release tree (fragments applied, staged) before the release commit, e.g.
 * this repository's targeted regression, so its delivery gate finds a report
 * made on exactly that tree. Placeholders {base} (integration tip) and
 * {version}. Absent ⇒ the project's tests that read the release's files
 * (release-tree-check.mjs), when it has any. Output kept in
 * logs/lanes/<p>/<task>.release-check.log.
 */
export function runReleaseCheck(dir, { base, version, logsDir, project, task }) {
  const whole = laneConfig(dir);
  const cfg = whole.lanes || {};
  const argv = cfg.releaseCheck;
  const logFile = () => { const f = path.join(logsDir, 'lanes', project, `${task}.release-check.log`); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; };
  if (!Array.isArray(argv) || !argv.length || !argv.every(a => typeof a === 'string')) {
    if (!whole.testCommand) return { ok: true, ran: false };
    const t = runReleaseTreeCheck(dir, whole, { root: path.dirname(logsDir), who: `${project} · ${task}`, timeoutMs: (Number(whole.testTimeoutMin) || 45) * 60_000 });
    if (!t.ran) return { ok: true, ran: false };
    let file = null;
    try { file = logFile(); fs.writeFileSync(file, `$ ${t.command}\n${t.out || ''}`); } catch {}
    return t.ok ? { ok: true, ran: true, output: file, files: t.files } : { ok: false, ran: true, code: t.code, output: file, files: t.files, why: `tests de l’arbre final rouges (${t.command}, code ${t.code}), voir ${file}` };
  }
  git(dir, ['add', '-A', '--', '.', ...EXCLUDED_FROM_COMMIT.map(p => `:(exclude)${p}`)]);
  const args = argv.map(a => a.replace(/\{base\}/g, base).replace(/\{version\}/g, version));
  const timeout = (Number(cfg.releaseCheckTimeoutMin) || 45) * 60_000;
  const env = { ...process.env };
  for (const v of ['ORCH_TURN_PROJECT', 'ORCH_TURN_ID', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN']) delete env[v];
  // test-process.mjs: nothing the check starts survives it, timeout included (0.194.0).
  const r = runTestCommandSync({ cwd: dir, command: args[0], args: args.slice(1), shell: false, timeoutMs: timeout, env, keep: 16 * 1024 * 1024 });
  const output = r.out || '';
  let file = null;
  try { file = logFile(); fs.writeFileSync(file, `$ ${args.join(' ')}\n${output}`); } catch {}
  if (r.ok) return { ok: true, ran: true, output: file };
  return { ok: false, ran: true, code: r.code, output: file, why: r.timedOut ? `délai dépassé (${Math.round(timeout / 60_000)} min), voir ${file}` : `code ${r.code}, voir ${file}` };
}

/**
 * 0.216.0: a green release check stays valid while the release tree is the same
 * (same task branch, same integration tip ⇒ same tree) and the check command is
 * unchanged: kept in logs/lanes/<p>/<task>.release-check.json and reused, never
 * a red one. Before, an integration that found the main checkout dirty ran the
 * whole check again at each attempt (~35 min, holding the project's suite lock).
 */
const releaseMemoFile = (logsDir, project, task) => path.join(logsDir, 'lanes', project, `${task}.release-check.json`);
export function forgetReleaseCheck(logsDir, project, task) { try { fs.unlinkSync(releaseMemoFile(logsDir, project, task)); } catch {} }
function stagedTree(dir) {
  git(dir, ['add', '-A', '--', '.', ...EXCLUDED_FROM_COMMIT.map(p => `:(exclude)${p}`)]);
  return git(dir, ['write-tree']).out || null;
}
function releaseCheckKey(dir) {
  const cfg = laneConfig(dir);
  return JSON.stringify({ releaseCheck: cfg.lanes?.releaseCheck ?? null, testCommand: cfg.testCommand ?? null });
}
export function memoizedReleaseCheck(dir, args) {
  const file = releaseMemoFile(args.logsDir, args.project, args.task);
  const tree = stagedTree(dir);
  const key = releaseCheckKey(dir);
  let memo = null;
  try { memo = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (tree && memo?.ok === true && memo.tree === tree && memo.key === key) return { ok: true, ran: true, reused: true, tree, output: memo.output || null, at: memo.at };
  const check = runReleaseCheck(dir, args);
  if (check.ok && check.ran && tree) {
    try { writeJson(file, { tree, key, ok: true, version: args.version, base: args.base, output: check.output || null, at: new Date().toISOString() }); } catch {}
  } else if (!check.ok) forgetReleaseCheck(args.logsDir, args.project, args.task);
  return { ...check, tree };
}

/**
 * 0.216.0: files the fast-forward of the task would write (diff of the lane's
 * working tree against the integration tip) that carry local changes in the main
 * checkout (tracked, staged or not, and untracked ones it would overwrite). Pure
 * over git reads.
 */
export function mainBlockingFiles(mainDir, dir, base) {
  const touched = new Set(git(dir, ['diff', '--name-only', base]).out.split('\n').filter(Boolean));
  if (!touched.size) return [];
  const local = new Set([
    ...git(mainDir, ['diff', '--name-only', 'HEAD']).out.split('\n'),
    ...git(mainDir, ['ls-files', '--others', '--exclude-standard']).out.split('\n'),
  ].filter(Boolean));
  return [...touched].filter(f => local.has(f)).sort();
}

/**
 * Waits (no lock of the tests held) until the main checkout has no local change on
 * the files of the task, at most waitMs. The integration branch moving meanwhile
 * ends the wait (`moved`): the caller merges again.
 */
export function waitMainClean({ mainDir, dir, base, integration, waitMs, pollMs = Number(process.env.ORCH_LANE_MAIN_POLL_MS) || 2000,
  heldAfterMs = Infinity, onHeld = () => {} }) {
  const t0 = Date.now();
  const first = mainBlockingFiles(mainDir, dir, base);
  let files = first;
  let told = false;
  while (files.length) {
    if (git(mainDir, ['rev-parse', integration]).out !== base) break;
    if (Date.now() - t0 >= waitMs) return { clean: false, files, waitedMs: Date.now() - t0 };
    // 2026-11-24: a 70-min silent wait on a main checkout held by a paused run. Told once, while waiting.
    if (!told && Date.now() - t0 >= heldAfterMs) { told = true; onHeld({ files, waitedMs: Date.now() - t0 }); }
    sleepSync(pollMs);
    files = mainBlockingFiles(mainDir, dir, base);
  }
  const waitedMs = first.length ? Date.now() - t0 : 0;
  // Clean because the main checkout committed its changes: the release tree is stale, merge again.
  if (git(mainDir, ['rev-parse', integration]).out !== base) return { clean: false, moved: true, files: first, waitedMs };
  return { clean: true, files: first, waitedMs };
}

/** Delay before a lane waiting for the main checkout is told to the chef (ORCH_LANE_HELD_SIGNAL_MS, default 3 min). */
export const laneHeldSignalMs = (env = process.env) => {
  const v = Number(env.ORCH_LANE_HELD_SIGNAL_MS);
  return Number.isFinite(v) && v >= 0 && env.ORCH_LANE_HELD_SIGNAL_MS !== '' ? v : 3 * 60_000;
};

/** The paused run of `project` on its main checkout (lane 0), most recent first, or null. */
export function mainHolderRun(logsDir, project) {
  try {
    return pausedRunEntries(path.join(logsDir, 'runs')).find(e => e.project === project && !e.lane)?.run || null;
  } catch { return null; }
}

/** The chef's notice of a lane held by the main checkout: who holds it and the way out. */
export function mainHeldText({ project, k, task, title, run, files, waitedMs, waitMs }) {
  const min = (ms) => Math.max(1, Math.round(ms / 60_000));
  const what = `[COULOIR BLOQUÉ] ${project}, couloir ${k} — « ${String(title || task).slice(0, 120)} » attend depuis ${min(waitedMs)} min de s'intégrer à la copie principale`;
  const files_ = (files || []).slice(0, 8).join(', ');
  if (run) {
    return `${what}, tenue par l'exécution EN PAUSE ${run} (modifications non commitées sur ${files_}). `
      + `Si sa reprise attend ce couloir, c'est un interblocage. Sortie : reprendre l'exécution (dispatch.mjs ${project} --pipeline-resume ${run} "continuer") `
      + `ou l'abandonner (--pipeline-resume ${run} "abandonner") ; sinon le couloir se met en pause dans ${min(Math.max(0, waitMs - waitedMs))} min, sans rien écraser.`;
  }
  return `${what} : elle a des modifications locales non commitées sur ${files_}, sans exécution en pause connue. `
    + `Sortie : commiter ou abandonner ces modifications ; sinon le couloir se met en pause dans ${min(Math.max(0, waitMs - waitedMs))} min, sans rien écraser.`;
}

/**
 * Crash recovery: the lane's owner died during a task (killed, crashed). Its
 * work is frozen on the task branch and archived, the turn is closed in the
 * lane log, and the lane is reset. Same pattern as dual-run's recoverInterrupted.
 */
export function recoverLane({ logsDir, project, k, dir, dead = false, cause = null, stoppedBy = null }) {
  const files = laneFiles(logsDir, project.name, k);
  const t = readTask(files.task);
  // `dead`: the caller already proved the owner gone (pid reused by another process).
  if (!t || t.state !== 'running' || (!dead && t.pid && pidIsAlive(t.pid) && t.pid !== process.pid)) return null;
  const diff = archiveLane(logsDir, project.name, dir, `${t.task}.interrupted`, t.base);
  commitLeftovers(dir, `wip(lane): tâche interrompue ${t.task}`);
  git(dir, ['checkout', '-q', '--detach']);
  const at = new Date().toISOString();
  const text = `Tâche ${t.task} interrompue (processus ${t.pid} arrêté${cause ? ` — ${cause}` : ''}) : son travail reste sur la branche ${t.branch}${diff ? `, différences archivées dans ${path.basename(diff)}` : ''}.`;
  const result = stoppedBy
    ? { subtype: 'error_killed_by_conductor', stopped_by: stoppedBy, ...(cause ? { reason: cause } : {}) }
    : { subtype: 'error_lane_interrupted' };
  fs.appendFileSync(files.log, JSON.stringify({ orch_turn: t.turn || null, type: 'system', subtype: 'lane_interrupted', lane: k, task: t.task, branch: t.branch, diff, ...(cause ? { cause } : {}), text, timestamp: at }) + '\n'
    + JSON.stringify({ orch_turn: t.turn || null, type: 'result', ...result, is_error: true, num_turns: 0, duration_ms: 0, result: text, timestamp: at }) + '\n');
  try { fs.unlinkSync(files.task); } catch {}
  try { fs.unlinkSync(files.pid); } catch {}
  return { task: t.task, branch: t.branch, diff, text, pid: t.pid ?? null, title: t.title || '', integration: t.integration || null,
    ...(Number(t.wakeGen) > 0 ? { wakeGen: Number(t.wakeGen) } : {}) };
}

/**
 * The main-log marker of a lane task's end (dispatch.mjs finishLane), built from
 * the lane of the turn and finishTask's result. 0.205.0: it carries the
 * integration branch and the wake generation, read by lane-end-wake.mjs. Pure.
 */
export function laneEndMarker({ lane, r, end, run = null, question = null, wakeGen = 0 }) {
  return { type: 'system', subtype: 'lane_task', lane: lane.k, task: r.task || lane.task, branch: r.branch || lane.branch, title: lane.title,
    turnEnd: end, ...(lane.integration ? { integration: lane.integration } : {}), ...(Number(wakeGen) > 0 ? { wakeGen: Number(wakeGen) } : {}),
    ...(lane.promptHash ? { promptHash: lane.promptHash } : {}), ...(run ? { run } : {}),
    state: r.outcome === 'input' ? 'input' : r.outcome === 'paused' ? 'paused' : 'done', outcome: r.outcome,
    ...(r.commit ? { commit: r.commit } : {}), ...(r.version ? { version: r.version } : {}), ...(r.reason ? { reason: r.reason } : {}),
    ...(r.why ? { why: r.why } : {}), ...(r.diff ? { diff: r.diff } : {}), ...(r.files ? { files: r.files } : {}), ...(r.versionEdited ? { versionEdited: true } : {}),
    ...(question != null ? { question } : {}) };
}

/**
 * The main-log marker of the end of a lane TURN, written BEFORE the integration
 * (0.219.0, scripts/report-wake.mjs): the chef awaiting the task is woken with
 * the turn's report at once, not 20–60 min later at the integration's end. Pure.
 */
export function laneTurnEndMarker({ lane, end, report = '', callback = null, turnId = null, limitHeld = false, wakeGen = 0 }) {
  return { type: 'system', subtype: 'lane_turn_end', lane: lane.k, task: lane.task, branch: lane.branch, title: lane.title,
    turnEnd: end, ...(lane.integration ? { integration: lane.integration } : {}), ...(callback ? { callback } : {}),
    ...(turnId ? { turnId } : {}), ...(limitHeld ? { limitHeld: true } : {}), ...(Number(wakeGen) > 0 ? { wakeGen: Number(wakeGen) } : {}),
    report: String(report || '').slice(-12000) };
}

/**
 * The main-log marker of a lane task closed as interrupted (dispatch, reap,
 * recover). 0.205.0: it carries what the chef's wake needs (lane-end-wake.mjs):
 * title, integration branch, archived diff, cause, wake generation. Pure.
 */
export function interruptedMarker(k, rec, extra = {}) {
  return { type: 'system', subtype: 'lane_task', lane: k, task: rec.task, branch: rec.branch, state: 'interrupted',
    ...(rec.title ? { title: rec.title } : {}), ...(rec.integration ? { integration: rec.integration } : {}),
    ...(rec.diff ? { diff: rec.diff } : {}), ...(rec.wakeGen ? { wakeGen: rec.wakeGen } : {}), ...extra, text: rec.text };
}

/** Is the task's dispatch process still the one that started it? (pid reuse aware) */
export function laneTaskAlive(t, { isAlive = pidIsAlive, startOf } = {}) {
  if (!t || !t.pid) return false;
  return holderAlive({ pid: t.pid, since: t.resumedAt || t.startedAt }, { isAlive, ...(startOf ? { startOf } : {}) });
}

/**
 * Lanes whose task is `running` while its process is gone: cheap, no git, no
 * process start time (the server sweep calls it on its loop). A pid alive is
 * trusted here; `reapDeadLanes` checks pid reuse.
 */
export function deadLaneCandidates(logsDir, projectName, { isAlive = pidIsAlive } = {}) {
  const out = [];
  for (let k = 1; k < HARD_CAP; k++) {
    const t = readTask(laneFiles(logsDir, projectName, k).task);
    if (t && t.state === 'running' && !(t.pid && isAlive(t.pid))) out.push(k);
  }
  return out;
}

/**
 * 0.200.0 — user report (2026-11-23) « Pourquoi [projet] a toujours un
 * processus perdu d'affiché ? »: a lane task whose dispatch was killed kept
 * `running` (task file, lane log, `lane_task` of the main log) until that very
 * lane was taken again — « processus perdu » shown, and an alert at every turn
 * of the musician. Each such lane is closed now, the way the next dispatch would
 * (recoverLane: work kept on its branch, turn closed in the lane log, lane
 * freed), with its cause in the main log. Never kills anything; a lane whose
 * lock is held by another living process is left alone.
 */
export function reapDeadLanes({ root, logsDir, project, cause = 'processus du tour disparu sans clôture (tué ou arrêté brutalement) ; clôturée automatiquement',
  stoppedBy = null, lanes = null, isAlive = pidIsAlive, startOf } = {}) {
  const out = [];
  for (let k = 1; k < HARD_CAP; k++) {
    if (lanes && !lanes.includes(k)) continue;
    const f = laneFiles(logsDir, project.name, k);
    const t = readTask(f.task);
    if (!t || t.state !== 'running' || laneTaskAlive(t, { isAlive, startOf })) continue;
    // The lock may still name the dead owner (or its reused pid): take it over.
    const h = lockHolder(f.lock);
    if (h && h.pid !== t.pid) continue;
    if (h) { try { fs.unlinkSync(f.lock); } catch {} }
    if (!tryLock(f.lock, { by: 'lanes.mjs reap' })) continue;
    try {
      const rec = recoverLane({ logsDir, project, k, dir: laneDir(root, project, k), dead: true, cause, stoppedBy });
      if (!rec) continue;
      fs.appendFileSync(path.join(logsDir, `${project.name}.jsonl`), JSON.stringify({ orch_turn: t.turn || null,
        ...interruptedMarker(k, rec, { cause, ...(stoppedBy ? { stopped_by: stoppedBy } : { closedBy: 'orchestrateur' }) }), timestamp: new Date().toISOString() }) + '\n');
      out.push({ lane: k, ...rec });
    } finally { releaseLock(f.lock); }
  }
  return out;
}

/**
 * Task start in lane k ≥ 1 (lane lock held): a dirty lane is archived and
 * reset, then the task branch is created from the integration tip.
 */
export function startTask({ logsDir, project, k, dir, task, turn, title, promptHash = null, wakeGen = 0 }) {
  const files = laneFiles(logsDir, project.name, k);
  const intBranch = currentBranch(project.path);
  if (!intBranch) throw new Error('copie principale sans branche (HEAD détachée)');
  const st = git(dir, ['status', '--porcelain']);
  let orphan = null;
  if (st.out) {
    orphan = archiveLane(logsDir, project.name, dir, `${k}-${Date.now()}.orphan`, null);
    git(dir, ['reset', '-q', '--hard']);
    git(dir, ['clean', '-q', '-fd']);
  }
  const base = git(project.path, ['rev-parse', intBranch]).out;
  const branch = `lane/${k}/${task}`;
  const r = git(dir, ['checkout', '-q', '-B', branch, base]);
  if (!r.ok) throw new Error(`git checkout -B ${branch} : ${r.err}`);
  provisionLane(project.path, dir);
  const t = { task, turn, branch, base, integration: intBranch, lane: k, state: 'running', pid: process.pid, title: String(title || '').slice(0, 140), startedAt: new Date().toISOString(),
    // Fingerprint of the task's request: its end marker keeps it across answers (P9).
    ...(promptHash ? { promptHash } : {}),
    // 0.205.0: wake chain of the turn that launched the task (kept for its chef wake if cut).
    ...(Number(wakeGen) > 0 ? { wakeGen: Number(wakeGen) } : {}) };
  writeJson(files.task, t);
  return { ...t, orphan };
}
/**
 * The task stays parked in its lane, waiting for an answer, without a turn
 * (a pipeline run still paused after « changer le model » / « tester le
 * model »). Nothing is committed: the run resumes on its working tree.
 */
export function holdTask({ logsDir, project, k }) {
  const files = laneFiles(logsDir, project.name, k);
  const t = readTask(files.task);
  if (!t) return null;
  Object.assign(t, { state: 'input', pid: null, pausedAt: new Date().toISOString() });
  writeJson(files.task, t);
  return t;
}
/**
 * The task is abandoned (a pipeline run closed by « abandonner » /
 * « simplifier »): nothing is integrated. Its work is archived and committed
 * on its branch, which is kept (never pruned automatically), and the lane is
 * freed.
 */
export function abandonTask({ logsDir, project, k, dir, title }) {
  const files = laneFiles(logsDir, project.name, k);
  const t = readTask(files.task);
  if (!t) return { outcome: 'nothing', why: 'aucune tâche' };
  const diff = archiveLane(logsDir, project.name, dir, `${t.task}.abandoned`, t.base);
  const commit = commitLeftovers(dir, `wip(lane): tâche abandonnée — ${title || t.title || t.task}`);
  git(dir, ['checkout', '-q', '--detach']);
  try { fs.unlinkSync(files.task); } catch {}
  return { outcome: 'abandoned', task: t.task, branch: t.branch, diff, ...(commit ? { commit: commit.slice(0, 7) } : {}) };
}
/**
 * What a pipeline run needs in a worktree beyond the tracked files (P9): the
 * engine runs the project's test command itself. Installed dependency folders
 * of the main checkout (node_modules, a Python virtualenv) are shared by a
 * junction, as the dual mode does; `local.properties` (Android SDK path) is
 * copied. Only IGNORED, untracked entries; `lanes.link` / `lanes.copy` of
 * pipeline.json still add more. Returns what was provisioned.
 */
export const PIPELINE_LINKS = ['node_modules', '.venv', 'venv'];
export const PIPELINE_COPIES = ['local.properties'];
export function provisionPipelineLane(mainDir, dir) {
  const done = [];
  const ignored = (rel) => fs.existsSync(path.join(mainDir, rel)) && !git(mainDir, ['ls-files', '--error-unmatch', rel]).ok && git(mainDir, ['check-ignore', '-q', rel]).ok;
  for (const rel of PIPELINE_LINKS) {
    const src = path.join(mainDir, rel), dst = path.join(dir, rel);
    if (fs.existsSync(dst) || !ignored(rel) || !fs.statSync(src).isDirectory()) continue;
    try { fs.symlinkSync(src, dst, 'junction'); done.push(`${rel} (lien)`); } catch (e) { console.error(`[lanes] lien ${rel} : ${e.message}`); }
  }
  for (const rel of PIPELINE_COPIES) {
    const src = path.join(mainDir, rel), dst = path.join(dir, rel);
    if (!ignored(rel) || !fs.statSync(src).isFile()) continue;
    try { fs.copyFileSync(src, dst); done.push(rel); } catch (e) { console.error(`[lanes] copie ${rel} : ${e.message}`); }
  }
  return done;
}

/**
 * Paused pipeline runs of a project and the lane each one waits in (P9).
 * A run of lane k ≥ 1 is `held` while lane k still parks its task (state
 * input); lane 0 keeps the legacy rule: only its latest run counts, a newer
 * run in the main checkout supersedes an older pause there. `reclaim(run)`
 * (the engine's reclaimOrphanedRun) first turns the latest main-checkout run
 * left « running » by a dead process into a pause, as latestPausedRun does.
 */
export function pausedPipelineRuns(logsDir, projectName, { max = 300, reclaim = null } = {}) {
  const dir = path.join(logsDir, 'runs');
  let runs = [];
  try { runs = fs.readdirSync(dir).filter(r => /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/.test(r)).sort().reverse().slice(0, max); } catch { return []; }
  const out = [];
  let lane0Seen = false;
  for (const r of runs) {
    let s; try { s = JSON.parse(fs.readFileSync(path.join(dir, r, 'run.json'), 'utf8')); } catch { continue; }
    if (s.project !== projectName) continue;
    const k = Number(s.lane?.k) || 0;
    if (k >= 1) {
      if (s.status !== 'paused') continue;
      const t = readTask(laneFiles(logsDir, projectName, k).task);
      out.push({ run: r, lane: k, task: s.lane.task, branch: s.lane.branch || null, pausedLimit: s.pausedLimit || null, held: !!(t && t.task === s.lane.task && t.state === 'input') });
    } else if (!lane0Seen) {
      lane0Seen = true;
      if (s.status === 'running' && reclaim?.(r)) s.status = 'paused';
      if (s.status === 'paused') out.push({ run: r, lane: 0, pausedLimit: s.pausedLimit || null, orphanedAt: s.orphaned?.at || null, held: true });
    }
  }
  return out;
}

/** The same task continues (answer to its question): the lane keeps its branch. */
export function resumeTask({ logsDir, project, k, turn }) {
  const files = laneFiles(logsDir, project.name, k);
  const t = readTask(files.task);
  if (!t) return null;
  Object.assign(t, { state: 'running', pid: process.pid, turn, resumedAt: new Date().toISOString() });
  writeJson(files.task, t);
  return t;
}

// ---------- changelog fragments → release -------------------------------------
const BUMPS = { patch: 0, minor: 1, major: 2 };
export function bumpVersion(v, bump) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  if (!m) return null;
  let [a, b, c] = m.slice(1).map(Number);
  if (bump === 'major') { a++; b = 0; c = 0; } else if (bump === 'minor') { b++; c = 0; } else c++;
  return `${a}.${b}.${c}`;
}
/**
 * Fragments of changelog.d/. No front matter or no `bump:` line ⇒ patch,
 * flagged `bumpDefaulted`; a `bump:` with any other value ⇒ `invalid` (the
 * integration pauses rather than guess a version).
 */
export function readFragments(dir) {
  const d = path.join(dir, 'changelog.d');
  let names = []; try { names = fs.readdirSync(d).filter(f => f.endsWith('.md')).sort(); } catch {}
  return names.map(f => {
    const text = fs.readFileSync(path.join(d, f), 'utf8').replace(/\r\n/g, '\n');
    const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    const declared = fm && /^\s*bump\s*:\s*(\S*)\s*$/m.exec(fm[1])?.[1];
    const bump = declared ? (BUMPS[declared] !== undefined ? declared : null) : 'patch';
    return { file: `changelog.d/${f}`, bump, body: (fm ? text.slice(fm[0].length) : text).trim(),
      ...(declared ? {} : { bumpDefaulted: true }), ...(declared && bump === null ? { invalid: `bump « ${declared} » (attendu : patch, minor ou major)` } : {}) };
  });
}
/**
 * A lane task cannot know its version, so the version cell (last cell) of its
 * requirements row says « à l'intégration »; the integration writes the release
 * version there (2026-11-28: every lane integration was red on
 * _test_user_requirements.mjs, which wants X.Y.Z in every row). Only a last cell
 * that names the integration and holds no version is rewritten. Pure.
 */
export function fillRequirementVersions(text, version) {
  return String(text).split('\n').map(line => {
    const m = /^(\|.*\|)\s*([^|]*?)\s*\|(\r?)$/.exec(line);
    if (!m || !/int[ée]gration/i.test(m[2]) || /\d+\.\d+\.\d+/.test(m[2])) return line;
    return `${m[1]} ${version} |${m[3]}`;
  }).join('\n');
}
/**
 * Register rows of the tree `dir` as they will read once released: while a
 * changelog.d fragment is pending (a lane task not integrated yet), the version
 * cell naming the integration is filled with a stand-in number. Without a pending
 * fragment (integration branch, release tree) the rows are returned unchanged, so
 * the placeholder is refused there.
 */
export function requirementRowsAsReleased(dir, rows) {
  return readFragments(dir).length ? rows.map(row => fillRequirementVersions(row, '0.0.0')) : [...rows];
}
function laneConfig(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), 'utf8')); } catch { return {}; }
}
function versionFilesOf(cfg) { return Array.isArray(cfg.versionFiles) && cfg.versionFiles.length ? cfg.versionFiles : ['package.json']; }
function versionIn(rel, s) {
  const bare = isBareVersionFile(rel) ? BARE_VERSION_RE.exec(s) : null;
  if (bare) return bare[2];
  const m = /\.json$/.test(rel) ? /"version"\s*:\s*"([^"]+)"/.exec(s) : /versionName\s*=?\s*"([^"]+)"/.exec(s);
  return m ? m[1] : null;
}
/** Bump that takes version a to version b (null when b is not above a). */
export function bumpBetween(a, b) {
  const x = /^(\d+)\.(\d+)\.(\d+)/.exec(String(a || '')), y = /^(\d+)\.(\d+)\.(\d+)/.exec(String(b || ''));
  if (!x || !y) return null;
  const [a1, a2, a3] = x.slice(1).map(Number), [b1, b2, b3] = y.slice(1).map(Number);
  if (b1 !== a1) return b1 > a1 ? 'major' : null;
  if (b2 !== a2) return b2 > a2 ? 'minor' : null;
  return b3 > a3 ? 'patch' : null;
}
/**
 * The text a task added to the CHANGELOG, when it is a plain addition the
 * integrator can turn into a fragment: one new top entry `## [X.Y.Z] - date`
 * (placed above every released entry), or lines added under `## [Unreleased]`.
 * Anything else (an older entry edited, lines removed, two entries) ⇒ null.
 */
export function plainChangelogAddition(before, after) {
  const o = String(before).replace(/\r\n/g, '\n').split('\n'), n = String(after).replace(/\r\n/g, '\n').split('\n');
  let p = 0; while (p < o.length && p < n.length && o[p] === n[p]) p++;
  let s = 0; while (s < o.length - p && s < n.length - p && o[o.length - 1 - s] === n[n.length - 1 - s]) s++;
  if (p + s !== o.length) return null;                                   // something was changed or removed
  const added = n.slice(p, n.length - s);
  if (!added.some(l => l.trim())) return null;
  if (o.slice(0, p).some(l => /^## \[\d/.test(l))) return null;          // below a released entry
  const heads = added.filter(l => /^## /.test(l));
  if (heads.length === 1 && /^## \[\d+\.\d+\.\d+\]/.test(heads[0]) && added.findIndex(l => l.trim()) === added.indexOf(heads[0])) {
    return { kind: 'entry', version: /^## \[([^\]]+)\]/.exec(heads[0])[1], body: added.slice(added.indexOf(heads[0]) + 1).join('\n').trim() };
  }
  if (heads.length === 0 && o.slice(0, p).some(l => /^## \[Unreleased\]/i.test(l))) return { kind: 'unreleased', version: null, body: added.join('\n').trim() };
  return null;
}
/**
 * Rule « changelog.d » (design §2.8, user decision Q4): a lane task never
 * edits the version nor CHANGELOG.md. Run on the task branch once the
 * integration branch is merged into it (`intTip` = that branch's tip): a
 * direct edit that is a plain addition is converted into a fragment (version
 * fields put back, entry moved to changelog.d/), anything else ⇒ {pause}. A
 * task with changes but no fragment gets a generated patch fragment, so each
 * task stays one versioned release. Never touches the main checkout.
 */
export function enforceChangelogRule(dir, { intTip, task, title }) {
  const cfg = laneConfig(dir);
  const changelogRel = cfg.changelog || 'CHANGELOG.md';
  const show = (rel) => {                       // untrimmed: compared and written back byte for byte
    const r = gitSync(['show', `${intTip}:${rel}`], { cwd: dir, encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? r.stdout : null;
  };
  const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { return null; } };
  const touched = new Set(git(dir, ['diff', '--name-only', intTip, 'HEAD']).out.split('\n').filter(Boolean));
  const out = { converted: null, generated: null, edited: [] };
  let taskVersion = null, baseVersion = null;
  const fixes = [];
  for (const rel of versionFilesOf(cfg)) {
    if (!touched.has(rel)) continue;
    const was = show(rel), now = read(rel);
    if (was == null || now == null) continue;
    const a = versionIn(rel, was), b = versionIn(rel, now);
    const codeA = /versionCode\s*=?\s*(\d+)/.exec(was)?.[1], codeB = /versionCode\s*=?\s*(\d+)/.exec(now)?.[1];
    if (a === b && codeA === codeB) continue;                              // other edits of the file are the task's own
    baseVersion = baseVersion || a; taskVersion = taskVersion || b;
    let fixed = isBareVersionFile(rel) ? now.replace(BARE_VERSION_RE, (x, head, v, tail) => `${head}${a}${tail}`)
      : /\.json$/.test(rel) ? now.replace(/("version"\s*:\s*")[^"]+(")/, `$1${a}$2`)
      :now.replace(/(versionName\s*=?\s*")[^"]+(")/, `$1${a}$2`);
    if (codeA && codeB) fixed = fixed.replace(/(versionCode\s*=?\s*)\d+/, `$1${codeA}`);
    fixes.push([rel, fixed]); out.edited.push(rel);
  }
  let addition = null;
  if (touched.has(changelogRel)) {
    const was = show(changelogRel) ?? '', now = read(changelogRel) ?? '';
    if (was !== now) {
      addition = plainChangelogAddition(was, now);
      if (!addition) return { ...out, pause: { reason: 'lane-version-edited', why: `la tâche a modifié ${changelogRel} autrement qu'en ajoutant une entrée en tête : l'intégrateur ne peut pas en tirer un fragment (règle changelog.d) ; rien n'est intégré` } };
      fixes.push([changelogRel, was]); out.edited.push(changelogRel);
    }
  }
  const fragments = readFragments(dir);
  const bad = fragments.find(f => f.invalid);
  if (bad) return { ...out, pause: { reason: 'lane-fragment-invalid', why: `fragment ${bad.file} : ${bad.invalid} ; rien n'est intégré` } };
  const slug = String(task).replace(/[^\w.-]/g, '_');
  if (fixes.length) {
    for (const [rel, text] of fixes) fs.writeFileSync(path.join(dir, rel), text);
    const current = baseVersion || versionFilesOf(cfg).map(rel => versionIn(rel, show(rel) || '')).find(Boolean);
    const bump = bumpBetween(current, taskVersion) || bumpBetween(current, addition?.version) || 'patch';
    const body = addition?.body || (fragments.length ? '' : `### Changed\n\n- ${title || task}`);
    if (body) {
      fs.mkdirSync(path.join(dir, 'changelog.d'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'changelog.d', `${slug}-converted.md`), `---\nbump: ${bump}\n---\n\n${body}\n`);
    }
    commitLeftovers(dir, `chore(lane): direct version/CHANGELOG edit turned into a changelog.d fragment (${title || task})`);
    out.converted = { files: out.edited, bump, from: taskVersion || addition?.version || null };
  } else if (!fragments.length && git(dir, ['rev-list', '--count', `${intTip}..HEAD`]).out !== '0') {
    fs.mkdirSync(path.join(dir, 'changelog.d'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'changelog.d', `${slug}.md`),
      `---\nbump: patch\n---\n\n### Changed\n\n- ${title || task} (entry generated by the integrator: the task wrote no changelog.d fragment)\n`);
    commitLeftovers(dir, `chore(lane): changelog.d fragment generated (${title || task})`);
    out.generated = { bump: 'patch' };
  }
  return out;
}
/**
 * Version assigned at integration time (design §2.8): current version of the
 * integration branch + the highest fragment bump; package.json, gradle
 * versionName/versionCode (versionFiles of pipeline.json), CHANGELOG entry;
 * the fragments are deleted. Returns the new version or null (no fragment).
 */
export function applyFragments(dir, { date = new Date().toISOString().slice(0, 10) } = {}) {
  const frags = readFragments(dir);
  if (!frags.length) return null;
  if (frags.some(f => f.invalid)) return null;
  const bump = frags.map(f => f.bump).sort((x, y) => BUMPS[y] - BUMPS[x])[0];
  const cfg = laneConfig(dir);
  const versionFiles = versionFilesOf(cfg);
  let current = null, next = null;
  for (const rel of versionFiles) {
    const f = path.join(dir, rel);
    if (!fs.existsSync(f)) continue;
    let s = fs.readFileSync(f, 'utf8');
    const bare = isBareVersionFile(rel) ? BARE_VERSION_RE.exec(s) : null;
    if (bare) {
      current = current || bare[2]; next = next || bumpVersion(current, bump);
      s = s.replace(BARE_VERSION_RE, (x, a, v, b) => `${a}${next}${b}`);
    } else if (/\.json$/.test(rel)) {
      const m = /"version"\s*:\s*"([^"]+)"/.exec(s); if (!m) continue;
      current = current || m[1]; next = next || bumpVersion(current, bump);
      s = s.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`);
    } else {
      const m = /versionName\s*=?\s*"([^"]+)"/.exec(s); if (!m) continue;
      current = current || m[1]; next = next || bumpVersion(current, bump);
      s = s.replace(/(versionName\s*=?\s*")[^"]+(")/, `$1${next}$2`).replace(/(versionCode\s*=?\s*)(\d+)/, (x, p, n) => `${p}${Number(n) + 1}`);
    }
    fs.writeFileSync(f, s);
  }
  if (!next) return null;
  const changelog = path.join(dir, cfg.changelog || 'CHANGELOG.md');
  const entry = `## [${next}] - ${date}\n\n${frags.map(f => f.body).join('\n\n')}\n\n`;
  let cl = ''; try { cl = fs.readFileSync(changelog, 'utf8'); } catch {}
  const at = cl.search(/^## \[\d/m);
  fs.writeFileSync(changelog, withVersionLink(at === -1 ? `${cl.replace(/\s*$/, '\n\n')}${entry}` : cl.slice(0, at) + entry + cl.slice(at), next));
  // A declared mention that cannot be updated is judged by the tests of the final tree.
  syncVersionMentions(dir, { ...cfg, versionFiles }, next, { from: current });
  const reqFile = typeof cfg.requirements === 'string' && /^[\w.\-/]+$/.test(cfg.requirements) && !cfg.requirements.includes('..') ? path.join(dir, cfg.requirements) : null;
  if (reqFile && fs.existsSync(reqFile)) {
    const before = fs.readFileSync(reqFile, 'utf8');
    const after = fillRequirementVersions(before, next);
    if (after !== before) fs.writeFileSync(reqFile, after);
  }
  for (const f of frags) fs.rmSync(path.join(dir, f.file), { force: true });
  return { version: next, bump, fragments: frags.map(f => f.file) };
}

// ---------- retention of finished task branches (user decision Q2) -----------
// « On peut eliminer les branches de taches une fois terminees, apres 1
// semaine. » A finished task's branch (integrated, or nothing to integrate) is
// recorded with its tip and deleted by pruneRetainedBranches once a week has
// passed — never before, never a paused/abandoned task's branch (not recorded),
// never a branch whose tip moved since (someone kept working on it). No tags.
export const BRANCH_RETENTION_MS = 7 * 24 * 3600_000;
export const retainedBranchesFile = (logsDir, p) => path.join(logsDir, 'lanes', p, 'retained-branches.json');
export function readRetained(logsDir, p) {
  try { const j = JSON.parse(fs.readFileSync(retainedBranchesFile(logsDir, p), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function retentionMs() {
  const v = Number(process.env.ORCH_LANE_BRANCH_RETENTION_MS);   // tests only
  return Number.isFinite(v) && v >= 0 && process.env.ORCH_LANE_BRANCH_RETENTION_MS !== '' ? v : BRANCH_RETENTION_MS;
}
export function retainBranch(logsDir, p, entry) {
  const list = readRetained(logsDir, p).filter(e => e.branch !== entry.branch);
  list.push(entry);
  writeJson(retainedBranchesFile(logsDir, p), list);
}
/** Deletes the retained branches older than the retention. Returns {deleted, kept, moved, gone}. */
export function pruneRetainedBranches({ logsDir, project, now = Date.now(), retention = retentionMs(), dryRun = false }) {
  const out = { deleted: [], kept: [], moved: [], gone: [] };
  const list = readRetained(logsDir, project.name);
  if (!list.length) return out;
  const remaining = [];
  for (const e of list) {
    const age = now - Date.parse(e.finishedAt);
    if (!(age >= retention)) { out.kept.push(e.branch); remaining.push(e); continue; }
    const tip = git(project.path, ['rev-parse', '-q', '--verify', `refs/heads/${e.branch}`]);
    if (!tip.ok) { out.gone.push(e.branch); continue; }
    if (tip.out !== e.tip) { out.moved.push(e.branch); remaining.push({ ...e, moved: true }); continue; }
    if (dryRun) { out.deleted.push(e.branch); remaining.push(e); continue; }
    const d = git(project.path, ['branch', '-q', '-D', e.branch]);
    if (d.ok) out.deleted.push(e.branch); else { out.kept.push(e.branch); remaining.push(e); }
  }
  if (!dryRun && (out.deleted.length || out.gone.length || out.moved.length)) writeJson(retainedBranchesFile(logsDir, project.name), remaining);
  return out;
}

// ---------- end of task: integration ----------------------------------------
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/**
 * The requirements registry (`requirements` of pipeline.json, e.g.
 * docs/USER_REQUIREMENTS.md) is an append-only table: every delivery adds a
 * line at its end, so two parallel deliveries always "conflict" there (P9).
 * For the integration merge only, that one file uses git's built-in union
 * driver: both sides' lines are kept, nothing is dropped. Any other file keeps
 * the strict rule (a conflict pauses, never -X ours/theirs). The attributes go
 * through `core.attributesFile` of this command: nothing is written in the
 * repository or its configuration.
 */
export function unionMergeArgs(logsDir, projectName, dir) {
  const reg = laneConfig(dir).requirements;
  const regOk = typeof reg === 'string' && /^[\w.\-/]+$/.test(reg) && !reg.includes('..');
  const lines = [...(regOk ? [reg] : []), ...REGENERATED_ON_INTEGRATION.filter(f => f !== reg)].map(f => `/${f} merge=union`);
  const f = path.join(logsDir, 'lanes', projectName, 'merge.attributes');
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, lines.join('\n') + '\n'); } catch { return []; }
  return ['-c', `core.attributesFile=${f.replace(/\\/g, '/')}`];
}

/**
 * 0.189.0 — files the integrator itself rewrites on every release tree: the list
 * of the project's tests (docs/TESTS.md, regenerated by refreshTestList). Every
 * release changes it, so two parallel deliveries ALWAYS conflicted there and the
 * task paused, never reaching the integration branch (two finished tasks of
 * 2026-11-19 stayed off dev and off production). Merged without conflict, then
 * put back to the integration side and regenerated from the merged tree: never
 * the task's work, never a reason to pause.
 */
export const REGENERATED_ON_INTEGRATION = Object.freeze([TEST_LIST_FILE]);
function takeIntegrationSide(dir, integration) {
  for (const f of REGENERATED_ON_INTEGRATION) {
    if (git(dir, ['cat-file', '-e', `${integration}:${f}`]).ok) git(dir, ['checkout', integration, '--', f]);
  }
}

// ---------- integrations that did not reach the integration branch -----------
// 0.189.0: a paused integration is recorded until the branch is integrated (or
// its work is on the integration branch): a finished task is never « delivered »
// silently while it is not there. Read by status / API and re-told to the chef.
export const unintegratedFile = (logsDir, p) => path.join(logsDir, 'lanes', p, 'unintegrated.json');
export function readUnintegrated(logsDir, p) {
  try { const j = JSON.parse(fs.readFileSync(unintegratedFile(logsDir, p), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function recordUnintegrated(logsDir, p, entry) {
  writeJson(unintegratedFile(logsDir, p), [...readUnintegrated(logsDir, p).filter(e => e.branch !== entry.branch), entry]);
}
/**
 * Entries whose branch is still missing from the integration branch (pure on
 * git: a branch merged meanwhile, by hand or otherwise, drops out). Rewrites the
 * file when something dropped out. Returns the remaining entries.
 */
export function pendingUnintegrated({ logsDir, project, integration = null }) {
  const list = readUnintegrated(logsDir, project.name);
  if (!list.length) return [];
  const into = integration || currentBranch(project.path);
  const left = list.filter(e => {
    const tip = git(project.path, ['rev-parse', '-q', '--verify', `refs/heads/${e.branch}`]);
    if (!tip.ok) return true;                       // branch gone: still never integrated, keep telling
    return !git(project.path, ['merge-base', '--is-ancestor', tip.out, into]).ok;
  });
  if (left.length !== list.length) writeJson(unintegratedFile(logsDir, project.name), left);
  return left;
}

/**
 * True when a turn's final text asks something, by the SAME rule as the rest of
 * the system (TurnCore.questionOf: the user sentinel opens a line; the chef
 * sentinel is relayed wherever it stands). A report that merely QUOTES the user
 * sentinel inside a sentence kept the lane « waiting for an answer » while no
 * question was shown anywhere. Pure.
 */
export function turnAsks(text) {
  const t = String(text || '');
  return /^NEEDS_USER_INPUT:/m.test(t) || /NEEDS_CHEF_INPUT:/i.test(t);
}

/**
 * Integrates the task of lane k into the integration branch. Synchronous (it
 * runs in dispatch.mjs after the turn, lane lock still held). Never pushes,
 * never stashes nor overwrites the user's work, never resolves a conflict by
 * -X ours/theirs: a conflict keeps the branch and pauses (design §1.4).
 *
 * outcome: 'input' (question: lane kept for the answer) | 'nothing' |
 *          'integrated' | 'paused'
 */
/** How many times an integration merges again on a moved integration branch before pausing. */
export function integrateMaxMoves(env = process.env) {
  const n = Number(env.ORCH_LANE_INTEGRATE_MAX_MOVES);
  return Number.isInteger(n) && n >= 1 ? n : 10;
}

function waitLane0Idle(logsDir, name, waitMs) {
  const w0 = Date.now();
  while (lockHolder(laneFiles(logsDir, name, 0).lock) && Date.now() - w0 < waitMs) sleepSync(1000);
}

/**
 * Takes lane 0's turn lock at its next free interval (between two of its turns), at most
 * waitMs: while held, no lane 0 turn starts, so the main checkout's head stays still for
 * the integration's last attempt (chef's task t-fccd4b, 2026-11-27). → {held, waitedMs}.
 * The caller releases it (releaseLock only removes our own lock).
 */
export function takeLane0Front(logsDir, name, info, waitMs) {
  const lock = laneFiles(logsDir, name, 0).lock;
  const w0 = Date.now();
  for (;;) {
    if (tryLock(lock, info)) return { held: true, waitedMs: Date.now() - w0 };
    if (Date.now() - w0 >= waitMs) return { held: false, waitedMs: Date.now() - w0 };
    sleepSync(1000);
  }
}

export function finishTask({ logsDir, project, k, dir, turnEnd, title, log = () => {}, waitMs = Number(process.env.ORCH_LANE_INTEGRATE_WAIT_MS) || 30 * 60_000, commitOnInput = true }) {
  const files = laneFiles(logsDir, project.name, k);
  const t = readTask(files.task);
  if (!t) return { outcome: 'nothing', why: 'aucune tâche' };
  if (turnEnd === 'input') {
    // A paused pipeline run keeps its work uncommitted: the engine resumes on
    // the working tree exactly as it left it (P9).
    if (commitOnInput) commitLeftovers(dir, `wip(lane): ${title || t.title || t.task}`);
    Object.assign(t, { state: 'input', pid: null, pausedAt: new Date().toISOString() });
    writeJson(files.task, t);
    return { outcome: 'input', task: t.task, branch: t.branch };
  }
  commitLeftovers(dir, `${turnEnd === 'error' ? 'wip(lane)' : 'chore(lane)'}: ${title || t.title || t.task}`);
  const ahead = git(dir, ['rev-list', '--count', `${t.base}..HEAD`]).out;
  const finish = (outcome, extra = {}) => {
    git(dir, ['checkout', '-q', '--detach']);
    if (outcome === 'integrated' || outcome === 'nothing') {
      const tip = git(project.path, ['rev-parse', `refs/heads/${t.branch}`]).out;
      if (tip) {
        const finishedAt = new Date().toISOString();
        retainBranch(logsDir, project.name, { branch: t.branch, task: t.task, title: t.title || '', outcome, tip, finishedAt,
          deleteAfter: new Date(Date.parse(finishedAt) + retentionMs()).toISOString() });
      }
    }
    try { fs.unlinkSync(files.task); } catch {}
    // 0.189.0: a finished task off the integration branch stays on record until it is there.
    if (outcome === 'paused') {
      recordUnintegrated(logsDir, project.name, { branch: t.branch, task: t.task, title: t.title || '', lane: k, integration: t.integration,
        reason: extra.reason || null, why: extra.why || null, diff: extra.diff || null, at: new Date().toISOString() });
    } else if (outcome === 'integrated') {
      writeJson(unintegratedFile(logsDir, project.name), readUnintegrated(logsDir, project.name).filter(e => e.branch !== t.branch));
    }
    return { outcome, task: t.task, branch: t.branch, ...extra };
  };
  if (ahead === '0') return finish('nothing', { why: 'aucune modification' });
  if (turnEnd === 'error') {
    const diff = archiveLane(logsDir, project.name, dir, t.task, t.base);
    return finish('paused', { reason: 'turn-error', diff, why: `le tour a échoué : rien n'est intégré, le travail reste sur la branche ${t.branch}` });
  }

  const lockF = integrateLockFile(logsDir, project.name);
  let front = null;   // lane 0's lock taken for the last attempt (released in finally)
  const t0 = Date.now();
  while (!tryLock(lockF, { lane: k, task: t.task })) {
    if (Date.now() - t0 > waitMs) return finish('paused', { reason: 'integrate-lock', diff: archiveLane(logsDir, project.name, dir, t.task, t.base), why: 'intégration d’une autre tâche toujours en cours' });
    sleepSync(500);
  }
  try {
    log({ type: 'system', subtype: 'lane_integrate_start', lane: k, task: t.task, branch: t.branch, integration: t.integration });
    // Rule changelog.d (user decision Q4), applied on the task's own changes
    // BEFORE merging the integration branch, so a direct version/CHANGELOG
    // edit never conflicts with releases integrated meanwhile: converted into
    // a fragment, or paused; a task without fragment gets one.
    const rule = enforceChangelogRule(dir, { intTip: git(dir, ['merge-base', 'HEAD', t.integration]).out, task: t.task, title: title || t.title });
    if (rule.pause) {
      log({ type: 'system', subtype: 'lane_version_rule', lane: k, task: t.task, paused: rule.pause.reason, why: rule.pause.why });
      return finish('paused', { ...rule.pause, diff: archiveLane(logsDir, project.name, dir, t.task, t.base) });
    }
    const versionEdited = !!rule.converted;
    if (rule.converted || rule.generated) log({ type: 'system', subtype: 'lane_version_rule', lane: k, task: t.task, ...(rule.converted ? { converted: rule.converted } : { generated: rule.generated }) });
    // The integration branch moving (lane 0 committing during a long release
    // check) is not a failure: merge again on the new head, up to maxMoves times, after
    // lane 0's running turn has ended so the next attempt sees a stable head.
    // The LAST allowed attempt goes in front: it holds lane 0's turn lock, taken at
    // lane 0's next free interval, so lane 0 cannot move the head under it (t-fccd4b).
    const maxMoves = integrateMaxMoves();
    let moves = 0, dirtyWaits = 0;
    const onMoved = () => {
      moves++;
      if (moves > maxMoves) return false;
      log({ type: 'system', subtype: 'lane_integration_moved', lane: k, task: t.task, moves, maxMoves });
      if (moves === maxMoves && k) {
        front = takeLane0Front(logsDir, project.name, { turn: null, integration: t.task, lane: k }, waitMs);
        log({ type: 'system', subtype: 'lane_integration_front', lane: k, task: t.task, held: front.held, waitedMs: front.waitedMs });
      } else {
        waitLane0Idle(logsDir, project.name, waitMs);
      }
      return true;
    };
    for (;;) {
      if (currentBranch(project.path) !== t.integration) {
        return finish('paused', { reason: 'integration-branch-changed', diff: archiveLane(logsDir, project.name, dir, t.task, t.base),
          why: `la copie principale n'est plus sur ${t.integration}` });
      }
      const m = git(dir, [...identityArgs(dir), ...unionMergeArgs(logsDir, project.name, dir), 'merge', '--no-edit', '-q', t.integration]);
      if (!m.ok) {
        const conflicted = git(dir, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
        git(dir, ['merge', '--abort']);
        log({ type: 'system', subtype: 'lane_conflict', lane: k, task: t.task, files: conflicted });
        return finish('paused', { reason: 'conflict', files: conflicted, diff: archiveLane(logsDir, project.name, dir, t.task, t.base),
          why: `conflit avec le travail déjà intégré (${conflicted.join(', ') || m.err.slice(0, 200)})` });
      }
      const mb = git(dir, ['merge-base', 'HEAD', t.integration]).out;
      takeIntegrationSide(dir, t.integration);
      // The release is made on the merged tree, just before the fast-forward, so
      // versions strictly increase in integration order; undone if the ff fails.
      const release = applyFragments(dir);
      if (release) {
        // 0.181.0: the list of the project's tests (docs/TESTS.md) goes into the release commit.
        // 0.182.2 (A3): red docs checks of the project ⇒ the list is put back (guardTestList), the chef told.
        if (refreshTestList(dir).changed) {
          const listCheck = guardTestList(dir);
          if (!listCheck.ok) log({ type: 'system', subtype: 'lane_test_list_refused', lane: k, task: t.task, command: listCheck.command, files: listCheck.files });
        }
        // A lane of an ordinary turn has no dependencies of its own (no-op when already linked).
        provisionPipelineLane(project.path, dir);
      }
      // 0.216.0: the fast-forward would fail on local changes of the main checkout:
      // wait for it to be clean BEFORE the release check, never holding the suite
      // lock (the main checkout's own verification is what makes it clean).
      const onHeld = ({ files, waitedMs }) => {
        const holder = mainHolderRun(logsDir, project.name);
        log({ type: 'system', subtype: 'lane_main_held', lane: k, task: t.task, run: holder, files, waitedMs,
          text: mainHeldText({ project: project.name, k, task: t.task, title: title || t.title || '', run: holder, files, waitedMs, waitMs }) });
      };
      const wait = waitMainClean({ mainDir: project.path, dir, base: mb, integration: t.integration, waitMs, heldAfterMs: laneHeldSignalMs(), onHeld });
      if (wait.waitedMs || !wait.clean) log({ type: 'system', subtype: 'lane_main_dirty_wait', lane: k, task: t.task, files: wait.files, waitedMs: wait.waitedMs, clean: wait.clean, ...(wait.moved ? { moved: true } : {}) });
      if (!wait.clean) {
        git(dir, ['reset', '-q', '--hard']);
        if (wait.moved) { if (onMoved()) continue; break; }           // the integration branch moved: merge again
        return finish('paused', { reason: 'main-dirty', diff: archiveLane(logsDir, project.name, dir, t.task, t.base),
          why: `la copie principale a des modifications locales sur les fichiers de la tâche (${wait.files.slice(0, 8).join(', ')}) ; rien n'est écrasé, contrôle de release non lancé` });
      }
      if (release) {
        const checkArgs = { base: mb, version: release.version, logsDir, project: project.name, task: t.task };
        const check = memoizedReleaseCheck(dir, checkArgs);
        if (!check.ok) {
          git(dir, ['reset', '-q', '--hard']);
          log({ type: 'system', subtype: 'lane_release_check', lane: k, task: t.task, ok: false, code: check.code, output: check.output });
          return finish('paused', { reason: 'release-check', diff: archiveLane(logsDir, project.name, dir, t.task, t.base), why: `contrôle de release en échec (${check.why}) ; rien n'est intégré` });
        }
        if (check.ran) log({ type: 'system', subtype: 'lane_release_check', lane: k, task: t.task, ok: true, output: check.output, ...(check.reused ? { reused: true, tree: check.tree } : {}) });
        // Hooks run on the release commit (e.g. this repository's delivery gate).
        let c = commitLeftovers(dir, `chore(release): v${release.version} (${title || t.title || t.task})`, { verify: true });
        if (!c && check.reused) {
          // The reused check's report may be gone (gate refused): run it for real once.
          forgetReleaseCheck(logsDir, project.name, t.task);
          const again = memoizedReleaseCheck(dir, checkArgs);
          log({ type: 'system', subtype: 'lane_release_check', lane: k, task: t.task, ok: again.ok, output: again.output, rerun: true });
          if (again.ok) c = commitLeftovers(dir, `chore(release): v${release.version} (${title || t.title || t.task})`, { verify: true });
        }
        if (!c) {
          const why = commitLeftovers.lastError || 'commit de version impossible';
          git(dir, ['reset', '-q', '--hard']);
          return finish('paused', { reason: 'release-commit', diff: archiveLane(logsDir, project.name, dir, t.task, t.base), why: `commit de version refusé : ${why.slice(0, 400)}` });
        }
      }
      const ff = git(project.path, ['merge', '--ff-only', '-q', t.branch]);
      if (ff.ok) {
        const commit = git(project.path, ['rev-parse', '--short', 'HEAD']).out;
        log({ type: 'system', subtype: 'lane_integrated', lane: k, task: t.task, commit, version: release?.version || null, ...(versionEdited ? { versionEdited: true } : {}) });
        return finish('integrated', { commit, version: release?.version || null, versionEdited });
      }
      if (release) git(dir, ['reset', '-q', '--hard', 'HEAD~1']);
      // The integration branch moved meanwhile: merge again. The main checkout has
      // local changes on files the task touched: wait for lane 0's turn, never stash.
      const moved = git(project.path, ['rev-parse', t.integration]).out !== mb;
      if (moved) { if (onMoved()) continue; break; }
      dirtyWaits++;
      if (!lockHolder(laneFiles(logsDir, project.name, 0).lock) || dirtyWaits >= 3) {
        return finish('paused', { reason: 'main-dirty', diff: archiveLane(logsDir, project.name, dir, t.task, t.base),
          why: `la copie principale a des modifications locales sur les fichiers de la tâche (${ff.err.slice(0, 200)}) ; rien n'est écrasé` });
      }
      waitLane0Idle(logsDir, project.name, waitMs);
    }
    const frontNote = !front ? ''
      : front.held ? ', la dernière en passant devant le couloir 0 (un autre processus que ses tours a donc commité)'
      : `, le couloir 0 n’a pas laissé d’intervalle libre en ${Math.round(front.waitedMs / 60_000)} min`;
    return finish('paused', { reason: 'retries', diff: archiveLane(logsDir, project.name, dir, t.task, t.base),
      why: `la branche d’intégration a encore bougé après ${maxMoves} nouvelles fusions sur sa nouvelle tête${frontNote} ; rien n'est intégré, relancer l'intégration de ${t.branch}` });
  } finally {
    if (front?.held) releaseLock(laneFiles(logsDir, project.name, 0).lock);
    releaseLock(lockF);
  }
}

// ---------- status (API, CLI) -------------------------------------------------
export function lanesStatus({ root, logsDir, config, project }) {
  const maxInfo = maxParallelInfo(config, project);
  const max = maxInfo.value;
  const lanes = [];
  for (let k = 0; k < Math.max(max, 1); k++) {
    const f = laneFiles(logsDir, project.name, k);
    const holder = lockHolder(f.lock, -1);
    const task = readTask(f.task);
    lanes.push({ lane: k, dir: k ? laneDir(root, project, k) : project.path, exists: k ? fs.existsSync(laneDir(root, project, k)) : true,
      busy: !!holder, turn: holder?.turn || null, pid: holder?.pid || null, task: task ? { id: task.task, title: task.title, branch: task.branch, state: task.state, startedAt: task.startedAt } : null });
  }
  const resources = [];
  try {
    for (const f of fs.readdirSync(path.join(logsDir, 'lanes', project.name)).filter(f => /^res-.*\.lock$/.test(f))) {
      const h = lockHolder(path.join(logsDir, 'lanes', project.name, f), -1);
      if (h) resources.push({ resource: f.replace(/^res-|\.lock$/g, ''), rule: h.rule || null, pid: h.pid, turn: h.turn || null });
    }
  } catch {}
  const ex = lockHolder(exclusiveLockFile(logsDir, project.name), -1);
  const retainedBranches = readRetained(logsDir, project.name).map(e => ({ branch: e.branch, task: e.task, title: e.title, outcome: e.outcome, finishedAt: e.finishedAt, deleteAfter: e.deleteAfter, ...(e.moved ? { moved: true } : {}) }));
  const unintegrated = pendingUnintegrated({ logsDir, project }).map(e => ({ branch: e.branch, task: e.task, title: e.title, reason: e.reason, why: e.why, at: e.at }));
  return { project: project.name, maxParallel: max, maxParallelSource: maxInfo.source, ...(maxInfo.why ? { maxParallelWhy: maxInfo.why } : {}), running: lanes.filter(l => l.busy).length, lanes, resources, retainedBranches, unintegrated,
    exclusive: ex ? { rule: ex.rule || null, text: ex.text || null, pid: ex.pid, turn: ex.turn || null } : null };
}

// ---------- CLI ---------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const LOGS = path.join(ROOT, 'logs');
  const [cmd, name, laneArg] = process.argv.slice(2);
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const project = config.projects.find(p => p.name === name);
  if (!project || !['status', 'release', 'prune', 'recover', 'reap'].includes(cmd)) { console.error('usage: node scripts/lanes.mjs status <projet> [--json] | release <projet> <couloir> | recover <projet> <couloir> | reap <projet> | prune <projet> [--dry-run]'); process.exit(64); }
  if (cmd === 'reap') {
    // 0.200.0: close every lane task of <projet> whose process is gone (server sweep, by hand).
    const r = reapDeadLanes({ root: ROOT, logsDir: LOGS, project });
    for (const x of r) console.log(`couloir ${x.lane} clôturé : ${x.text}`);
    if (!r.length) { console.log(`${project.name} : aucune tâche de couloir au processus disparu`); process.exitCode = 2; }
  } else if (cmd === 'recover') {
    // 0.191.0: close a lane whose turn died (orphan seen STALLED by fleet-status
    // forever) the way the next dispatch would: work kept on its branch and
    // archived, turn closed in the lane log, lane freed. Never kills anything.
    const k = Number(laneArg);
    if (!(k >= 1)) { console.error('couloir ≥ 1 attendu'); process.exit(64); }
    const f = laneFiles(LOGS, project.name, k);
    if (!tryLock(f.lock, { by: 'lanes.mjs recover' })) { console.error(`couloir ${k} : un tour vivant le tient — rien fait`); process.exit(3); }
    try {
      const rec = recoverLane({ logsDir: LOGS, project, k, dir: laneDir(ROOT, project, k) });
      if (!rec) { console.log(`couloir ${k} : aucune tâche interrompue (aucune tâche, ou son processus vit) — rien fait`); process.exitCode = 2; }
      else fs.appendFileSync(path.join(LOGS, `${project.name}.jsonl`), JSON.stringify({ ...interruptedMarker(k, rec), timestamp: new Date().toISOString() }) + '\n');
      if (rec) console.log(`couloir ${k} libéré : ${rec.text}`);
    } finally { releaseLock(f.lock); }
  } else if (cmd === 'prune') {
    const r = pruneRetainedBranches({ logsDir: LOGS, project, dryRun: process.argv.includes('--dry-run') });
    console.log(`${project.name} : ${r.deleted.length} branche(s) ${process.argv.includes('--dry-run') ? 'à supprimer' : 'supprimée(s)'}${r.deleted.length ? ` (${r.deleted.join(', ')})` : ''}, ${r.kept.length} gardée(s) (moins d'une semaine)${r.moved.length ? `, ${r.moved.length} gardée(s) car modifiée(s) depuis la fin de la tâche (${r.moved.join(', ')})` : ''}`);
  } else if (cmd === 'status') {
    const s = lanesStatus({ root: ROOT, logsDir: LOGS, config, project });
    if (process.argv.includes('--json')) console.log(JSON.stringify(s, null, 2));
    else {
      console.log(`${s.project} : ${s.running}/${s.maxParallel} couloir(s) occupé(s)${s.exclusive ? ` — tâche seule en cours (règle ${s.exclusive.rule})` : ''}`);
      if (s.maxParallelWhy) console.log(`  en série : ${s.maxParallelWhy}`);
      for (const l of s.lanes) console.log(`  #${l.lane} ${l.busy ? 'occupé' : 'libre'}${l.task ? ` — ${l.task.state} « ${l.task.title} » (${l.task.branch})` : ''}`);
      for (const r of s.resources) console.log(`  ressource ${r.resource} tenue (règle ${r.rule})`);
      for (const b of s.retainedBranches) console.log(`  branche terminée ${b.branch} — supprimée après ${b.deleteAfter}${b.moved ? ' (modifiée depuis : gardée)' : ''}`);
      for (const u of s.unintegrated) console.log(`  ⚠ NON INTÉGRÉE ${u.branch} « ${u.title} » — ${u.why || u.reason} (depuis ${u.at})`);
    }
  } else {
    const k = Number(laneArg);
    if (!(k >= 1)) { console.error('couloir ≥ 1 attendu'); process.exit(64); }
    const f = laneFiles(LOGS, project.name, k);
    if (!tryLock(f.lock, { by: 'lanes.mjs release' })) { console.error(`couloir ${k} occupé par un tour`); process.exit(2); }
    const t = readTask(f.task);
    if (!t) { releaseLock(f.lock); console.log(`couloir ${k} : aucune tâche`); process.exit(0); }
    const dir = laneDir(ROOT, project, k);
    commitLeftovers(dir, `wip(lane): ${t.title || t.task}`);
    git(dir, ['checkout', '-q', '--detach']);
    fs.unlinkSync(f.task);
    releaseLock(f.lock);
    console.log(`couloir ${k} libéré ; le travail de « ${t.title || t.task} » reste sur la branche ${t.branch}`);
  }
}
