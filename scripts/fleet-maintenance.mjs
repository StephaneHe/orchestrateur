#!/usr/bin/env node
// ============================================================================
// scripts/fleet-maintenance.mjs — daily preventive maintenance of the fleet
// (0.203.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle. a moins preuve du contraire je ne crois pas que d'autres modèles
// fassent du aussi bon travail » — lot 5, « Moins d'interruptions »: a daily
// preventive maintenance of the fleet — git gc of the repositories whose loose
// objects exceed a threshold (the 0.193.1 incident: `git hash-object` / `git
// write-tree` taking minutes on a repository without a pack), cleanup of the test
// processes left open — with a report to the chef.
//
// Rules, decided on facts:
//   - a repository is gc'ed only when `git count-objects -v` counts more loose
//     objects than `looseMax`, and never while a turn of its musician lives
//     (logs/<p>.pid, lanes), nor while git itself works there (index.lock,
//     gc.pid): it is then reported « reporté », tried again the next day;
//   - test leftovers: browsers registered by headless-browser.mjs whose owner is
//     dead (reapOrphanBrowsers), and every process whose command line names the
//     private folder of a test command (`%TEMP%\orch-cmd-*`, test-process.mjs)
//     whose launcher is dead — or, for a folder without owner file, older than
//     STALE_CMD_DIR_MS (no test command lives that long). Nothing else is killed;
//   - the turns that crossed a real restart of the server in the last day
//     (restart-survival-check.mjs, read only): reported, anomalies first;
//   - 0.206.0, user decision « oui » (2026-11-24): the morning reconciliation of
//     the tasks the chef handed out (`--callback chef`) against what was really
//     delivered (task-reconcile.mjs): the tasks with neither a report nor a
//     delivery for more than 12 h, in one short list. The pass runs once per
//     local day, from MORNING_HOUR;
//   - one report per run to the chef (source `supervision`), only when something
//     was done, postponed or failed; journal logs/fleet-maintenance.ndjson.
//
// Switch: model-routing.json → fleetMaintenance {enabled, looseMax, since, by},
// `pipeline-enforce.mjs fleet-maintenance on|off [--loose-max N]`. Off = nothing
// runs. The server checks once an hour and starts `run --if-due` detached.
//
// Chef memory backup (user request 2026-12-16): a real (non dry-run) pass also backs up the
// chef's memory into its private repository (chef-memory-backup.mjs), only when the setting
// `fleetMaintenance.chefMemoryBackup` is true (absent = off) AND `fleetMaintenance.enabled` is
// on (the pass itself does not run otherwise). Silent when it succeeds; a failure is reported
// to the chef with its cause code and file names (never a secret value or a raw error) and
// never stops the rest of the pass.
//
// Chef memory pass (user request 2026-12-16): a real pass also runs chef-memory-pass.mjs, only when
// `fleetMaintenance.chefMemoryPass` is true (absent = off), before the backup. One line to the chef
// on a change, a doubt or a refused result; nothing otherwise.
//
//   node scripts/fleet-maintenance.mjs run [--if-due] [--dry-run] [--json]
//   node scripts/fleet-maintenance.mjs status
//   node scripts/fleet-maintenance.mjs chef-backup on|off
//   node scripts/fleet-maintenance.mjs chef-pass on|off
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './atomic-file.mjs';
import { holderAlive } from './process-identity.mjs';
import { killProvenTree } from './proc-tree.mjs';
import { gitSync } from './git-run.mjs';
import { checkSurvival, survivalText } from './restart-survival-check.mjs';
import { reconcileTasks, reconcileText } from './task-reconcile.mjs';

export const STATE_FILE = 'fleet-maintenance.json';
export const JOURNAL_FILE = 'fleet-maintenance.ndjson';
const LOCK_FILE = 'fleet-maintenance.lock';
export const DEFAULT_LOOSE_MAX = 2000;
export const LOOSE_BOUNDS = [100, 100_000];
/** « Daily »: a new run once the last one is this old. */
export const DUE_AFTER_MS = 20 * 60 * 60_000;
/** No test command lives this long (its limit is 120 min at most). */
export const STALE_CMD_DIR_MS = 6 * 60 * 60_000;
export const CMD_DIR_RE = /^orch-cmd-/;
/** The daily pass runs in the morning (local time), from this hour. */
export const MORNING_HOUR = 6;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export function cleanSettings(s) {
  const n = Number(s?.looseMax);
  return { enabled: s?.enabled === true, chefMemoryBackup: s?.chefMemoryBackup === true, chefMemoryPass: s?.chefMemoryPass === true, looseMax: Number.isInteger(n) && n >= LOOSE_BOUNDS[0] && n <= LOOSE_BOUNDS[1] ? n : DEFAULT_LOOSE_MAX,
    ...(s?.since ? { since: String(s.since) } : {}), ...(s?.by ? { by: String(s.by) } : {}) };
}
export function readSettings(root) { return cleanSettings(readJson(path.join(root, 'model-routing.json'))?.fleetMaintenance); }
export function writeSettings(root, { enabled, looseMax = null, by }) {
  const file = path.join(root, 'model-routing.json');
  const j = readJson(file) || { version: 2, assignments: {} };
  const cur = cleanSettings(j.fleetMaintenance);
  let lm = cur.looseMax;
  if (looseMax != null) {
    const n = Number(looseMax);
    if (!Number.isInteger(n) || n < LOOSE_BOUNDS[0] || n > LOOSE_BOUNDS[1]) throw new Error(`--loose-max : entier de ${LOOSE_BOUNDS[0]} à ${LOOSE_BOUNDS[1]} attendu (reçu « ${looseMax} »)`);
    lm = n;
  }
  const at = new Date().toISOString();
  const next = { ...j, fleetMaintenance: { enabled: !!enabled, looseMax: lm, chefMemoryBackup: cur.chefMemoryBackup, chefMemoryPass: cur.chefMemoryPass, since: cur.enabled === !!enabled && cur.since ? cur.since : at, by } };
  next.history = [...(Array.isArray(j.history) ? j.history : []), { at, task: 'fleetMaintenance', from: cur.enabled ? 'on' : 'off', to: enabled ? 'on' : 'off', by }].slice(-500);
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', `${file}.${process.pid}.tmp`);
  return readSettings(root);
}
/** Switches the daily backup of the chef's memory (private repository) on or off; everything else is kept. */
export function writeChefBackup(root, on) { return writeChefSwitch(root, 'chefMemoryBackup', on); }
/** Switches the daily pass over the chef's memory on or off. */
export function writeChefPass(root, on) { return writeChefSwitch(root, 'chefMemoryPass', on); }
function writeChefSwitch(root, key, on) {
  const file = path.join(root, 'model-routing.json');
  const j = readJson(file) || { version: 2, assignments: {} };
  const next = { ...j, fleetMaintenance: { ...(j.fleetMaintenance || {}), [key]: !!on } };
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', `${file}.${process.pid}.tmp`);
  return readSettings(root);
}
/** The real backup of the chef's memory (same sources as the script's own CLI). */
async function defaultChefBackup() {
  const { backupChefMemory } = await import('./chef-memory-backup.mjs');
  return backupChefMemory({ memoryDir: path.join(os.homedir(), '.claude', 'projects', 'I--Dev-Chef', 'memory'), chefDir: 'I:\\Dev\\Chef' });
}
/** Runs the backup; never throws. Only the cause code and file names are kept, never a raw error. */
async function runChefBackup(backup) {
  try {
    const o = await backup();
    if (o?.status === 'committed' || o?.status === 'unchanged') return { status: o.status };
    return { status: 'blocked', reason: String(o?.reason || 'unknown'), ...(Array.isArray(o?.files) ? { files: o.files.map(String) } : {}) };
  } catch { return { status: 'blocked', reason: 'backup-crashed' }; }
}
/**
 * The real pass over the chef's memory, in its own process: the server imports this module and must
 * not reach the knowledge index through it. The script exits 1 on a blocked or refused result.
 */
async function defaultChefPass({ root }) {
  const { execFile } = await import('node:child_process');
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'chef-memory-pass.mjs');
  // The root override is only for a root other than this checkout (tests).
  const own = path.resolve(root) === path.resolve(path.dirname(script), '..');
  const env = own ? process.env : { ...process.env, DISPATCH_ROOT_FOR_TESTS: root };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [script, 'run'], { env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { reject(err || new Error('unreadable result')); }
    });
  });
}
/** Runs the pass; never throws, and never reports a raw error. */
async function runChefPass(pass, root) {
  try { return await pass({ root }); } catch { return { status: 'blocked', reason: 'pass-crashed', changed: [], doubts: [] }; }
}
const chefPassNews = (p) => !!p && (p.changed?.length > 0 || p.doubts?.length > 0 || p.status === 'blocked' || p.status === 'rejected');
function chefPassLine(p) {
  const parts = [
    p.changed?.length ? `${p.changed.length} fichier(s) modifié(s) (${p.changed.join(', ')})${p.links ? `, ${p.links} lien(s) créé(s)` : ''}` : null,
    p.status === 'blocked' || p.status === 'rejected' ? `rien de changé — ${p.reason}` : null,
    p.doubts?.length ? `doutes : ${p.doubts.join(' ; ')}` : null,
  ];
  return `- passe mémoire du chef : ${parts.filter(Boolean).join(' — ')}`.replace(/\s+/g, ' ').replace(/^ /, '');
}
export function describeSettings(s) {
  return `fleetMaintenance : ${s.enabled ? 'allumée' : 'coupée'} — une fois par jour, le matin : git gc des dépôts de plus de ${s.looseMax} objets non regroupés, nettoyage des processus de test restés ouverts, rapprochement des tâches confiées par le chef avec ce qui a été livré, rapport au chef` +
    `${s.since ? ` — depuis ${s.since}${s.by ? ` (${s.by})` : ''}` : ''}`;
}

// ---------------------------------------------------------------------------
// State, due
// ---------------------------------------------------------------------------
export const readState = (logsDir) => readJson(path.join(logsDir, STATE_FILE)) || {};
/**
 * Due once per local day, from MORNING_HOUR (0.206.0: « chaque matin », the
 * reconciliation of the chef's tasks rides this pass): no run yet today and the
 * local hour reached. DUE_AFTER_MS stays a floor between two runs.
 */
export function isDue(state, now = Date.now(), { morningHour = MORNING_HOUR } = {}) {
  if (new Date(now).getHours() < morningHour) return false;
  const last = Date.parse(state?.lastRun?.at || '');
  if (!Number.isFinite(last)) return true;
  return new Date(last).toDateString() !== new Date(now).toDateString() || now - last >= DUE_AFTER_MS;
}

// ---------------------------------------------------------------------------
// Repositories
// ---------------------------------------------------------------------------
/** `git count-objects -v` output → {count, sizeKiB, inPack, packs} (pure). */
export function parseCountObjects(text) {
  const v = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-z-]+):\s*(\d+)/.exec(line.trim());
    if (m) v[m[1]] = Number(m[2]);
  }
  return Number.isFinite(v.count) ? { count: v.count, sizeKiB: v.size ?? null, inPack: v['in-pack'] ?? null, packs: v.packs ?? null } : null;
}

const pidAlive = (pid) => holderAlive({ pid: Number(pid) });
/** Is a turn of this musician alive (main checkout or a lane)? */
export function turnAlive(logsDir, project, { alive = pidAlive } = {}) {
  const pids = [];
  const main = Number(String(readFileSafe(path.join(logsDir, `${project}.pid`))).trim());
  if (Number.isInteger(main) && main > 0) pids.push(main);
  try {
    for (const n of fs.readdirSync(path.join(logsDir, 'lanes', project))) {
      if (!n.endsWith('.pid')) continue;
      const p = Number(String(readFileSafe(path.join(logsDir, 'lanes', project, n))).trim());
      if (Number.isInteger(p) && p > 0) pids.push(p);
    }
  } catch { /* no lanes */ }
  return pids.some(p => alive(p));
}
function readFileSafe(f) { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }

/** The repositories of the fleet: one entry per git directory (config.json order). */
export function fleetRepos(config) {
  const seen = new Set();
  const out = [];
  for (const p of config?.projects || []) {
    if (!p?.path || !fs.existsSync(path.join(p.path, '.git'))) continue;
    let key; try { key = fs.realpathSync(p.path).toLowerCase(); } catch { continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ project: p.name, dir: p.path });
  }
  return out;
}

/** What to do with one repository (pure). */
export function repoAction({ count, busy, gitBusy, looseMax }) {
  if (count == null) return 'unreadable';
  if (count <= looseMax) return 'ok';
  if (busy) return 'postponed-turn';
  if (gitBusy) return 'postponed-git';
  return 'gc';
}

const gitBusyIn = (dir) => ['index.lock', 'gc.pid', 'HEAD.lock'].some(f => fs.existsSync(path.join(dir, '.git', f)));
const countOf = (dir) => { const r = gitSync(['count-objects', '-v'], { cwd: dir, encoding: 'utf8' }); return r.status === 0 ? parseCountObjects(r.stdout) : null; };

export function maintainRepos({ config, logsDir, looseMax, dryRun = false, now = Date.now() }) {
  const out = [];
  for (const r of fleetRepos(config)) {
    const before = countOf(r.dir);
    const action = repoAction({ count: before?.count ?? null, busy: turnAlive(logsDir, r.project), gitBusy: gitBusyIn(r.dir), looseMax });
    const e = { project: r.project, action, before: before?.count ?? null };
    if (action === 'gc' && !dryRun) {
      const t0 = Date.now();
      const g = gitSync(['gc', '--quiet'], { cwd: r.dir, encoding: 'utf8' });
      e.ms = Date.now() - t0;
      e.after = countOf(r.dir)?.count ?? null;
      if (g.status !== 0) { e.action = 'failed'; e.why = String(g.stderr || `code ${g.status}`).replace(/\s+/g, ' ').trim().slice(0, 300); }
    }
    out.push(e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Test processes left open
// ---------------------------------------------------------------------------
/** Private folders of test commands whose launcher is gone. */
export function staleCmdDirs({ tmp = os.tmpdir(), now = Date.now(), ownerAlive = holderAlive } = {}) {
  let names = [];
  try { names = fs.readdirSync(tmp).filter(n => CMD_DIR_RE.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    const dir = path.join(tmp, n);
    let st; try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    const owner = readJson(path.join(dir, 'owner.json'));
    const stale = owner ? !ownerAlive(owner) : now - st.mtimeMs > STALE_CMD_DIR_MS;
    if (stale) out.push({ dir, owner: owner?.pid || null });
  }
  return out;
}

/** Processes naming one of these folders in their command line (pure). */
export function processesNaming(procs, dirs, { self = process.pid } = {}) {
  const keys = dirs.map(d => d.toLowerCase());
  return procs.filter(p => p.pid !== self && keys.some(k => String(p.cmd || '').toLowerCase().includes(k)));
}

// 0.217.1: the process (same identity as in the listing) and its proven descendants, never `/T`.
const killTree = (pid, proc, procs) => killProvenTree(pid, { procs, created: proc?.created || null });

export async function cleanTestLeftovers({ dryRun = false, tmp = os.tmpdir(), listProcesses = null, kill = killTree } = {}) {
  const res = { browsers: [], processes: [], dirs: [] };
  if (!dryRun) {
    try { res.browsers = (await import('./headless-browser.mjs')).reapOrphanBrowsers().map(b => ({ pid: b.browserPid, killed: b.killed, profile: b.removed })); } catch { /* registry absent */ }
  }
  const stale = staleCmdDirs({ tmp });
  if (!stale.length) return res;
  let procs = [];
  try { procs = listProcesses ? listProcesses() : (await import('./test-process.mjs')).listProcesses(); } catch { procs = []; }
  const named = processesNaming(procs, stale.map(s => s.dir));
  for (const p of named) {
    res.processes.push({ pid: p.pid, name: p.name });
    if (!dryRun) kill(p.pid, p, procs);
  }
  for (const s of stale) {
    res.dirs.push(path.basename(s.dir));
    if (!dryRun && CMD_DIR_RE.test(path.basename(s.dir))) { try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch { /* busy: next day */ } }
  }
  return res;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
/** Something worth telling the chef? (pure) */
export const worthReporting = (r) => r.repos.some(x => x.action !== 'ok') || r.tests.browsers.length > 0 || r.tests.processes.length > 0 ||
  (r.survival?.boots || []).some(b => b.turns.length > 0) || (r.followUp?.flagged?.length || 0) > 0 || r.chefBackup?.status === 'blocked' || chefPassNews(r.chefPass);

export function reportText(r) {
  const L = [`[MAINTENANCE FLOTTE] passage du ${r.at.slice(0, 16).replace('T', ' ')}${r.dryRun ? ' (essai, rien n’est fait)' : ''}`];
  const by = (a) => r.repos.filter(x => x.action === a);
  const gc = by('gc');
  if (gc.length) L.push(r.dryRun ? `- git gc à faire : ${gc.map(x => `${x.project} (${x.before} objets non regroupés)`).join(', ')}` : `- git gc : ${gc.map(x => `${x.project} (${x.before} → ${x.after ?? '?'} objets non regroupés, ${Math.round((x.ms || 0) / 1000)} s)`).join(', ')}`);
  const post = [...by('postponed-turn'), ...by('postponed-git')];
  if (post.length) L.push(`- reportés à demain : ${post.map(x => `${x.project} (${x.before} objets ; ${x.action === 'postponed-turn' ? 'tour en cours' : 'git occupé'})`).join(', ')}`);
  const failed = [...by('failed'), ...by('unreadable')];
  if (failed.length) L.push(`- en échec : ${failed.map(x => `${x.project} (${x.why || 'lecture des objets impossible'})`).join(', ')}`);
  const t = r.tests;
  if (t.browsers.length) L.push(`- navigateurs de test orphelins fermés : ${t.browsers.length} (pid ${t.browsers.map(b => b.pid).join(', ')})`);
  if (t.processes.length) L.push(`- processus de test restés ouverts ${r.dryRun ? 'à fermer' : 'fermés'} : ${t.processes.length} (${t.processes.map(p => `${p.name} ${p.pid}`).join(', ')})`);
  if (t.dirs.length) L.push(`- dossiers temporaires de tests ${r.dryRun ? 'à supprimer' : 'supprimés'} : ${t.dirs.length}`);
  L.push(`- dépôts sous le seuil (${r.looseMax}) : ${by('ok').length}`);
  // 0.199.0 check: did the turns survive the real restarts of the last day?
  const crossed = (r.survival?.boots || []).filter(b => b.turns.length);
  if (crossed.length) {
    L.push(`- survie des tours aux redémarrages du serveur (24 h) : ${r.survival.ok ? 'tous repris' : '⚠ ANOMALIE'}`);
    for (const line of survivalText({ boots: crossed }).split('\n')) L.push(`  ${line}`);
  }
  // 0.206.0: the chef's tasks with neither a report nor a delivery.
  const follow = reconcileText(r.followUp, { now: Date.parse(r.at) });
  if (follow) L.push(follow);
  if (r.chefBackup?.status === 'blocked') L.push(`- sauvegarde de la mémoire du chef (chef-memory) : échec — ${r.chefBackup.reason}${r.chefBackup.files?.length ? ` (${r.chefBackup.files.join(', ')})` : ''}`);
  if (chefPassNews(r.chefPass)) L.push(chefPassLine(r.chefPass));
  return L.join('\n');
}

function takeLock(logsDir) {
  const f = path.join(logsDir, LOCK_FILE);
  const mine = JSON.stringify({ pid: process.pid, since: new Date().toISOString() });
  try { fs.writeFileSync(f, mine, { flag: 'wx' }); return true; } catch {
    if (holderAlive(readJson(f))) return false;
    try { fs.rmSync(f, { force: true }); fs.writeFileSync(f, mine, { flag: 'wx' }); return true; } catch { return false; }
  }
}

export async function runMaintenance({ root, ifDue = false, dryRun = false, notify = true, now = Date.now(), tmp = os.tmpdir(), morningHour = MORNING_HOUR, chefMemoryBackup = defaultChefBackup, chefMemoryPass = defaultChefPass }) {
  const logsDir = path.join(root, 'logs');
  const settings = readSettings(root);
  if (ifDue && !settings.enabled) return { skipped: 'coupée' };
  if (ifDue && !isDue(readState(logsDir), now, { morningHour })) return { skipped: new Date(now).getHours() < morningHour ? 'pas encore le matin' : 'déjà faite aujourd’hui' };
  if (!takeLock(logsDir)) return { skipped: 'un autre passage est en cours' };
  try {
    const config = readJson(path.join(root, 'config.json')) || { projects: [] };
    const r = { at: new Date(now).toISOString(), dryRun, looseMax: settings.looseMax,
      repos: maintainRepos({ config, logsDir, looseMax: settings.looseMax, dryRun, now }),
      tests: await cleanTestLeftovers({ dryRun, tmp }),
      survival: (() => { try { return checkSurvival({ root, hours: 26, now }); } catch { return null; } })(),
      followUp: (() => { try { return reconcileTasks({ root, logsDir, config, now, dryRun }); } catch (e) { return { error: e.message, flagged: [] }; } })() };
    // Before the backup, so that the backup covers what the pass wrote.
    if (!dryRun && settings.chefMemoryPass) r.chefPass = await runChefPass(chefMemoryPass, root);
    // Off by default, never in a dry run; a failure is reported but never stops the rest.
    if (!dryRun && settings.chefMemoryBackup) r.chefBackup = await runChefBackup(chefMemoryBackup);
    r.text = reportText(r);
    r.reported = false;
    if (!dryRun) {
      if (notify && worthReporting(r)) {
        try {
          const { postNotifyOrSpool } = await import('./notify-spool.mjs');
          const s = await postNotifyOrSpool({ root, payload: { project: 'chef', text: r.text, source: 'supervision' } });
          r.reported = !!(s.delivered || s.spooled);
        } catch { /* the journal keeps it */ }
      }
      const file = path.join(logsDir, STATE_FILE);
      writeFileAtomic(file, JSON.stringify({ lastRun: { at: r.at, reported: r.reported, repos: r.repos, tests: r.tests, survivalOk: r.survival?.ok ?? null } }, null, 2), `${file}.${process.pid}.tmp`);
      try { fs.appendFileSync(path.join(logsDir, JOURNAL_FILE), JSON.stringify({ at: r.at, repos: r.repos, tests: r.tests, followUp: r.followUp?.flagged?.map(f => f.id) || [], reported: r.reported }) + '\n'); } catch { /* never blocking */ }
    }
    return r;
  } finally {
    try { fs.rmSync(path.join(logsDir, LOCK_FILE), { force: true }); } catch {}
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'status';
  if (cmd === 'status') {
    console.log(describeSettings(readSettings(ROOT)));
    const s = readState(path.join(ROOT, 'logs'));
    console.log(s.lastRun ? `dernier passage : ${s.lastRun.at}${s.lastRun.reported ? ' (rapporté au chef)' : ''}` : 'aucun passage');
    process.exit(0);
  }
  if (cmd === 'chef-backup' && ['on', 'off'].includes(argv[1])) {
    writeChefBackup(ROOT, argv[1] === 'on');
    console.log(`sauvegarde de la mémoire du chef : ${argv[1] === 'on' ? 'allumée' : 'coupée'}`);
    process.exit(0);
  }
  if (cmd === 'chef-pass' && ['on', 'off'].includes(argv[1])) {
    writeChefPass(ROOT, argv[1] === 'on');
    console.log(`passe quotidienne sur la mémoire du chef : ${argv[1] === 'on' ? 'allumée' : 'coupée'}`);
    process.exit(0);
  }
  if (cmd !== 'run') { console.error('usage: node scripts/fleet-maintenance.mjs run [--if-due] [--dry-run] [--json] | status | chef-backup on|off | chef-pass on|off'); process.exit(64); }
  const r = await runMaintenance({ root: ROOT, ifDue: argv.includes('--if-due'), dryRun: argv.includes('--dry-run') });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else console.log(r.skipped ? `rien à faire : ${r.skipped}` : r.text);
  process.exit(0);
}
