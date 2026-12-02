#!/usr/bin/env node
// ============================================================================
// scripts/service-rollout.mjs — a delivered version of a fleet project is put
// in service when nobody uses it (0.182.0)
// ============================================================================
//
// User rule (2026-11-15, verbatim): « De manière générale, il faut passer en
// prod dès qu'une release est dispo, pas besoin de mon accord ».
//
// For the orchestrator itself, see auto-release.mjs. For the other projects:
// a service declared in the project's versioned .orchestrateur/pipeline.json
//
//   "operations": { "services": { "<name>": {
//       "argv": ["node", "scripts/restart.mjs"],         restart command (existing)
//       "check": { "url": "http://127.0.0.1:8080/" },   proof it answers (existing)
//       "restartOnDelivery": true,                       opt-in to this rule
//       "versionUrl": "http://127.0.0.1:8080/api/version", optional: served version (JSON "version",
//       "versionField": "version",                        or the first X.Y.Z of the body)
//       "idleCheck": { "argv": ["node", "scripts/idle.mjs"] } optional: exit 0 = nobody uses it
//   } } }
//
// is restarted on the delivered version with the deferred restart of the
// production jump (waitIdleThenRestart of prod-jump-restart.mjs): 3 idle
// checks in a row 30 s apart (the project's musician is not LIVE, THINK nor
// STALLED, and idleCheck says nobody uses it), 24 h at most; then the check
// URL, then the served version. The chef receives the outcome with the served
// version (notify.mjs). `sweep` is launched detached at the end of every turn
// of a project that declares such a service (dispatch.mjs).
//
// First sweep of a service: its current version is recorded as the baseline,
// nothing is restarted. Later, a different delivered version ⇒ one waiter
// (lock logs/service-rollout/<project>-<service>.lock).
// State: logs/service-rollout.json (this module only). Journal:
// logs/service-rollout/<project>-<service>.log.
//
// A service with "restartOnDelivery": true but no "argv" is never restarted: the
// sweep records it (status "no-argv") and warns the chef once per version; the
// delivery report of a pipeline run says it; `check` lists them (exit 1).
//
// Usage: node scripts/service-rollout.mjs sweep [--project p] | status | check [--project p]
//        node scripts/service-rollout.mjs wait --project p --service s --version X.Y.Z
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { waitIdleThenRestart, busyMusicians } from './prod-jump-restart.mjs';
import { defaultExec, waitForUrl, hasRestartCommand, NO_RESTART_COMMAND, undeliverableServices, noRestartCommandText } from './typed-operations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS || path.resolve(HERE, '..');
const NAME_RE = /^[\w.-]{1,60}$/;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** The services of a pipeline.json that opted in. → [{name, def}] */
export function deliveryServices(cfg) {
  const s = cfg?.operations?.services;
  if (!s || typeof s !== 'object') return [];
  return Object.entries(s).filter(([n, d]) => NAME_RE.test(n) && d && d.restartOnDelivery === true && hasRestartCommand(d))
    .map(([name, def]) => ({ name, def }));
}

// 0.246.1: re-exported for the rollout's callers; the rule lives in typed-operations.mjs.
export { NO_RESTART_COMMAND, undeliverableServices, noRestartCommandText };
/** Declaration problems of every fleet project's services (the `check` command). → [{project, service, text}] */
export function checkDeclarations({ root = ROOT } = {}) {
  const config = readJson(path.join(root, 'config.json')) || { projects: [] };
  const skip = excludedProjects(config);
  return (config.projects || []).filter(p => p.path && !skip.has(p.name)).flatMap(p =>
    undeliverableServices(readJson(path.join(p.path, '.orchestrateur', 'pipeline.json')))
      .map(({ name }) => ({ project: p.name, service: name, text: noRestartCommandText(p.name, name) })));
}

/** The version a project delivers: package.json, else versionName of the app's gradle file, else Python metadata. */
export function projectVersion(dir) {
  const pkg = readJson(path.join(dir, 'package.json'));
  if (pkg?.version) return String(pkg.version);
  for (const f of ['app/build.gradle.kts', 'app/build.gradle', 'build.gradle.kts', 'build.gradle']) {
    try { const m = fs.readFileSync(path.join(dir, f), 'utf8').match(/versionName\s*=?\s*["']([^"']+)["']/); if (m) return m[1]; } catch { /* next */ }
  }
  return pythonVersion(dir);
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

/** Pure: `key = value` of one [section] of a TOML / INI text (first match, quotes removed). */
export function sectionValue(text, section, key) {
  let inside = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const h = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (h) { inside = h[1] === section; continue; }
    if (!inside) continue;
    const m = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[=:]\\s*(.+)$`).exec(line);
    if (m) return m[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return null;
}

const VERSION_LIKE = /^\d+(?:\.\d+)*(?:[-+.]?[\w.]+)?$/;
const PY_INIT_RE = /^__version__\s*(?::\s*\w+\s*)?=\s*["']([^"'\s]+)["']/m;
const PY_SKIP_DIRS = /^(?:\.|_|tests?$|venv$|env$|node_modules$|build$|dist$|docs?$)/i;

/**
 * Version of a Python project (0.191.1, signalled by a Python project whose
 * service never restarted): pyproject.toml [project].version, then
 * [tool.poetry].version, then setup.cfg [metadata].version, then
 * `__version__` of a package's __init__.py (src/<pkg>/ or <pkg>/, the
 * pyproject's own name first). A dynamic or `attr:` version falls through.
 */
export function pythonVersion(dir) {
  const pyproject = readText(path.join(dir, 'pyproject.toml'));
  for (const section of ['project', 'tool.poetry']) {
    const v = sectionValue(pyproject, section, 'version');
    if (v && VERSION_LIKE.test(v)) return v;
  }
  const cfg = sectionValue(readText(path.join(dir, 'setup.cfg')), 'metadata', 'version');
  if (cfg && VERSION_LIKE.test(cfg)) return cfg;
  const own = (sectionValue(pyproject, 'project', 'name') || sectionValue(pyproject, 'tool.poetry', 'name') || '').replace(/-/g, '_');
  for (const base of [path.join(dir, 'src'), dir]) {
    let names = [];
    try { names = fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory() && !PY_SKIP_DIRS.test(e.name)).map(e => e.name).sort(); } catch { continue; }
    const ordered = own && names.includes(own) ? [own, ...names.filter(n => n !== own)] : names;
    for (const n of ordered) {
      const m = PY_INIT_RE.exec(readText(path.join(base, n, '__init__.py')) || '');
      if (m) return m[1];
    }
  }
  return null;
}

/** Pure: what a sweep does for one project. → [{service, version, action: 'baseline'|'restart'}] */
export function dueRollouts({ project, version, services, state }) {
  if (!version) return [];
  return services.map(({ name }) => {
    const known = state?.[project]?.[name];
    if (!known) return { service: name, version, action: 'baseline' };
    // Recorded while it had no restart command: the version it names was never put in service.
    if (known.status === NO_RESTART_COMMAND) return { service: name, version, action: 'restart' };
    return known.version === version ? null : { service: name, version, action: 'restart' };
  }).filter(Boolean);
}

/** Pure: the version a service serves, from its version URL's body. */
export function servedFromBody(body, field = 'version') {
  try { const v = JSON.parse(body)?.[field]; if (v) return String(v); } catch { /* not JSON */ }
  const m = String(body || '').match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/);
  return m ? m[0] : null;
}

const stateFile = (logsDir) => path.join(logsDir, 'service-rollout.json');
export const readState = (logsDir) => readJson(stateFile(logsDir)) || {};
/** Copy-on-write update of one service's record (only writer of the state file). */
export function recordService(logsDir, project, service, rec) {
  const st = readState(logsDir);
  const next = { ...st, [project]: { ...(st[project] || {}), [service]: { ...(st[project]?.[service] || {}), ...rec } } };
  fs.mkdirSync(logsDir, { recursive: true });
  const tmp = `${stateFile(logsDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, stateFile(logsDir));
  return next;
}

const lockFile = (logsDir, p, s) => path.join(logsDir, 'service-rollout', `${p}-${s}.lock`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Projects whose rule is handled elsewhere: the orchestrator and its dev instance (auto-release.mjs). */
export function excludedProjects(config) {
  const out = new Set([config?.conductor || 'chef']);
  for (const p of config?.projects || []) if (p.devOf) { out.add(p.name); out.add(p.devOf); }
  return out;
}

/** The chef is told (once per service and version) of a service that cannot be restarted. */
export function notifyChef({ root = ROOT, project, text }) {
  spawnSync(process.execPath, [path.join(root, 'scripts', 'notify.mjs'), 'chef', text, '--source', 'service-rollout', '--about', project], { cwd: root, windowsHide: true, timeout: 60_000 });
}

/** One sweep: baselines recorded, a waiter launched per service due, a service without restart command reported. */
export function sweep({ root = ROOT, logsDir = path.join(root, 'logs'), only = null, launch = launchWaiter, warn = notifyChef } = {}) {
  const config = readJson(path.join(root, 'config.json')) || { projects: [] };
  const skip = excludedProjects(config);
  const done = [];
  for (const p of config.projects || []) {
    if (skip.has(p.name) || (only && p.name !== only) || !p.path) continue;
    const cfg = readJson(path.join(p.path, '.orchestrateur', 'pipeline.json'));
    const services = deliveryServices(cfg);
    const broken = undeliverableServices(cfg);
    if (!services.length && !broken.length) continue;
    const version = projectVersion(p.path);
    for (const { name } of broken) {
      const known = readState(logsDir)?.[p.name]?.[name];
      const text = noRestartCommandText(p.name, name, version);
      const already = known?.status === NO_RESTART_COMMAND && (known.version || null) === (version || null);
      if (!already) {
        recordService(logsDir, p.name, name, { version, at: new Date().toISOString(), status: NO_RESTART_COMMAND, why: text });
        warn({ root, project: p.name, service: name, text });
      }
      done.push({ project: p.name, service: name, version, action: NO_RESTART_COMMAND, warned: !already, text });
    }
    for (const d of dueRollouts({ project: p.name, version, services, state: readState(logsDir) })) {
      if (d.action === 'baseline') { recordService(logsDir, p.name, d.service, { version: d.version, at: new Date().toISOString(), status: 'baseline' }); done.push({ project: p.name, ...d }); continue; }
      const lf = lockFile(logsDir, p.name, d.service);
      const holder = readJson(lf);
      if (holder?.pid && alive(holder.pid)) { done.push({ project: p.name, ...d, action: 'waiting', pid: holder.pid }); continue; }
      fs.mkdirSync(path.dirname(lf), { recursive: true });
      const r = launch({ root, project: p.name, service: d.service, version: d.version });
      done.push({ project: p.name, ...d, launched: !!r.ok });
    }
  }
  return done;
}

/** Detached waiter (survives the turn that delivered). */
export function launchWaiter({ root, project, service, version }) {
  const c = spawn(process.execPath, [path.join(HERE, 'service-rollout.mjs'), 'wait', '--project', project, '--service', service, '--version', version],
    { cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ...(root !== ROOT ? { DISPATCH_ROOT_FOR_TESTS: root } : {}) } });
  c.on('error', () => {}); c.unref();
  return { ok: true };
}

/** Is the project in use? Its musician (and lanes) busy, or its idleCheck says so. → {idle, busy, error?} */
export function projectIdle({ name, dir, def, scan, exec = defaultExec }) {
  let busy = [];
  try { busy = busyMusicians([scan(name)], '\u0000'); } catch (e) { return { idle: false, busy: [], error: `état du musicien illisible : ${e.message}` }; }
  if (def.idleCheck?.argv?.length) {
    const r = exec(def.idleCheck.argv, { cwd: dir, timeoutMs: 120_000 });
    if (r.code !== 0) busy = [...busy, `service utilisé (idleCheck code ${r.code})`];
  }
  return { idle: !busy.length, busy };
}

async function httpGet(url, timeoutMs) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return { ok: r.ok, status: r.status, body: await r.text() };
  } catch (e) { return { ok: false, why: e.message }; }
}

/** The deferred restart of one service, then the check and the served version. */
export async function restartWhenIdle({ project, dir, service, def, version, log, scan, exec = defaultExec, probe, notify, timing = {} }) {
  const verify = async () => {
    if (def.check?.url) {
      const c = await waitForUrl(def.check.url, { timeoutSec: Number(def.check.timeoutSec) || 60, contains: def.check.contains || null, ...(probe ? { probe } : {}) });
      if (!c.ok) return { ok: false, why: c.why || 'le service ne répond pas' };
    }
    if (!def.versionUrl) return { ok: true, served: null };
    const v = await (probe || httpGet)(def.versionUrl, 5000);
    return { ok: true, served: v.ok ? servedFromBody(v.body, def.versionField || 'version') : null };
  };
  let verified = null;
  const res = await waitIdleThenRestart({
    expect: null,
    check: () => projectIdle({ name: project, dir, def, scan, exec }),
    restart: () => { const r = exec(def.argv, { cwd: dir, timeoutMs: 10 * 60_000 }); return { ok: r.code === 0, out: r.out.slice(-800) || `code ${r.code}` }; },
    version: null,
    log,
    ...timing,
  });
  if (res.code === 0) verified = await verify();
  const served = verified?.served || null;
  const status = res.code !== 0 ? (res.code === 2 ? 'never-idle' : 'restart-failed') : !verified.ok ? 'check-failed'
    : !def.versionUrl ? 'restarted' : served === version ? 'served' : 'wrong-version';
  const text = {
    'never-idle': `${project} : service ${service} PAS redémarré — jamais au repos en 24 h ; la version ${version} est livrée mais pas en service.`,
    'restart-failed': `${project} : service ${service} — ÉCHEC du redémarrage (version ${version}) ; voir le journal.`,
    'check-failed': `${project} : service ${service} redémarré mais ne répond pas (${verified?.why}) ; version livrée ${version}.`,
    restarted: `${project} : service ${service} redémarré au repos sur la version livrée ${version} — version servie NON vérifiable (déclarer « versionUrl »).`,
    served: `${project} : service ${service} redémarré au repos — version servie ${served}.`,
    'wrong-version': `${project} : service ${service} redémarré, mais version servie ${served || 'illisible'} au lieu de ${version}.`,
  }[status];
  log(text);
  if (notify) notify(text);
  return { status, served, text, code: res.code };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const logsDir = path.join(ROOT, 'logs');
  if (argv[0] === 'sweep') { for (const d of sweep({ only: opt('--project') })) console.log(JSON.stringify(d)); return; }
  if (argv[0] === 'status') { console.log(JSON.stringify(readState(logsDir), null, 2)); return; }
  if (argv[0] === 'check') {
    const issues = checkDeclarations().filter(i => !opt('--project') || i.project === opt('--project'));
    for (const i of issues) console.log(`⚠ ${i.text}`);
    if (!issues.length) console.log('déclarations des services : aucun service restartOnDelivery sans commande de relance');
    process.exit(issues.length ? 1 : 0);
  }
  if (argv[0] !== 'wait') { console.error('usage: service-rollout.mjs sweep [--project p] | status | check [--project p] | wait --project p --service s --version X.Y.Z'); process.exit(64); }
  const project = opt('--project'), service = opt('--service'), version = opt('--version');
  const config = readJson(path.join(ROOT, 'config.json')) || { projects: [] };
  const p = (config.projects || []).find(x => x.name === project);
  const def = p && deliveryServices(readJson(path.join(p.path, '.orchestrateur', 'pipeline.json'))).find(s => s.name === service)?.def;
  if (!def) { console.error(`[service-rollout] service ${service} de ${project} non déclaré (restartOnDelivery)`); process.exit(64); }
  const lf = lockFile(logsDir, project, service);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  try { fs.writeFileSync(lf, JSON.stringify({ pid: process.pid, version, at: new Date().toISOString() }), { flag: 'wx' }); }
  catch { const h = readJson(lf); if (h?.pid && alive(h.pid)) return; fs.writeFileSync(lf, JSON.stringify({ pid: process.pid, version, at: new Date().toISOString() })); }
  const logFile = path.join(logsDir, 'service-rollout', `${project}-${service}.log`);
  const log = (l) => fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${l}\n`);
  const { scanProject } = await import('./fleet-status-core.mjs');
  try {
    log(`version livrée ${version} : redémarrage de ${service} quand personne ne l'utilise (processus ${process.pid})`);
    const r = await restartWhenIdle({ project, dir: p.path, service, def, version, log, scan: (n) => ({ name: n, ...scanProject(n, logsDir) }),
      notify: (text) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'notify.mjs'), 'chef', text, '--source', 'service-rollout', '--about', project], { cwd: ROOT, windowsHide: true, timeout: 60_000 }) });
    // Not restarted (never idle, restart failed): the version stays due, the next sweep retries.
    recordService(logsDir, project, service, r.code === 0 ? { version, at: new Date().toISOString(), status: r.status, served: r.served }
      : { lastAttempt: { version, at: new Date().toISOString(), status: r.status } });
  } finally { try { fs.unlinkSync(lf); } catch { /* gone */ } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
