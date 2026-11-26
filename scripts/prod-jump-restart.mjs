#!/usr/bin/env node
// ============================================================================
// scripts/prod-jump-restart.mjs — restart production once the fleet is idle,
// in a process that survives the server (0.167.0)
// ============================================================================
//
// Launched DETACHED by `prod-jump.mjs --apply --restart-when-idle` (through
// Win32_Process Create: its parent is WMI, not the chef's turn, so killing the
// server tree on restart does not kill it). Never imported by the server.
//
//   1. every --interval-ms (30 s): run <prod>/scripts/fleet-status.mjs --json;
//      the fleet is idle when no musician other than the chef (config.json →
//      conductor) is LIVE, THINK or STALLED; a failed status check counts as
//      busy. Needs --checks (3) idle checks IN A ROW; gives up after --max-ms
//      (24 h) without restarting anything. 0.191.0: only LIVING work counts (a
//      turn or lane whose process is dead is logged as an orphan, never waited
//      for); after --alert-after-ms (2 h) without a restart, the chef gets a
//      « release non servie » alert with the choice (wait / restart now), again
//      every --alert-every-ms (6 h); a superseded tag stops the wait at once.
//   2. <prod>/scripts/restart-orchestrateur.mjs.
//   3. GET /api/version until it answers; the served version must be the
//      tag's package.json version.
// 0.199.0: when the SERVED server declares `turnsSurviveRestart` (/api/version:
// it spawned its turns detached, and restart-orchestrateur.mjs stops the server
// alone), step 1 is skipped — the restart happens at once, the turns keep
// running and the new server takes them back (scripts/turn-survival.mjs). An
// older served server (turns attached to it) keeps the idle wait.
// Every step goes to --log (one readable line per step). Never runs a test,
// never a non-regression (user rule 0.125.0).
//
// Usage: node scripts/prod-jump-restart.mjs --prod <dir> --tag vX.Y.Z --expect X.Y.Z --log <file>
//   [--interval-ms N] [--checks N] [--max-ms N] [--status-script f] [--restart-script f]
//   [--version-url URL|none] [--no-notify]
// Exit: 0 restarted on the expected version · 2 never idle in time · 3 restart
// failed · 4 server not answering or wrong version after the restart · 5 the
// production left the tag meanwhile (newer jump or rollback): no restart.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';

export const INTERVAL_MS = 30_000;
export const IDLE_CHECKS = 3;
export const MAX_WAIT_MS = 24 * 3600_000;
export const BUSY_STATES = Object.freeze(['live', 'think']);
const VERSION_WAIT_MS = 120_000;

// 0.191.0: first alert to the chef after this long without a restart, then again every ALERT_EVERY_MS.
export const ALERT_AFTER_MS = 2 * 3600_000;
export const ALERT_EVERY_MS = 6 * 3600_000;

/**
 * What one fleet-status row holds alive (0.191.0). A restart kills the server's
 * process tree: only a LIVING process is work at risk. A turn whose process is
 * known dead (main copy `pidAlive === false`, lane `deadInFlight`) is an orphan:
 * reported, never waited for (a dead lane of a musician kept every idle check
 * busy for 20 h). A row without `logState` / `lanes` (older fleet-status) keeps
 * the previous rule: LIVE, THINK or STALLED is busy.
 * Returns { busy: label|null, orphans: [label] } (new values only).
 */
export function workOf(r) {
  const legacy = !('logState' in r) || !Array.isArray(r.lanes);
  const state = String(r.state || '').toLowerCase();
  if (legacy) {
    const busy = r.stalled || BUSY_STATES.includes(state);
    return { busy: busy ? `${r.name} (${r.stalled ? 'STALLED' : state.toUpperCase()})` : null, orphans: [] };
  }
  const mainInFlight = BUSY_STATES.includes(String(r.logState || '').toLowerCase());
  const mainOrphan = mainInFlight && r.pidAlive === false && !r.lingering;
  const deadLanes = r.lanes.filter(l => l && l.deadInFlight);
  const liveLanes = r.lanes.filter(l => l && !l.deadInFlight);
  const mainBusy = (mainInFlight && !mainOrphan) || !!r.lingering;
  const orphans = [
    ...(mainOrphan ? [`${r.name} (processus perdu)`] : []),
    ...deadLanes.map(l => `${r.name} couloir ${l.lane} (processus perdu)`),
  ];
  if (!mainBusy && !liveLanes.length) return { busy: null, orphans };
  // STALLED only when a LIVING part is silent (a dead lane's silence is not).
  const mainStalled = mainBusy && r.stalled && !deadLanes.some(l => l.stalled) && !liveLanes.some(l => l.stalled);
  const stalled = mainStalled || liveLanes.some(l => l.stalled);
  const word = stalled ? 'STALLED' : mainInFlight ? String(r.logState).toUpperCase() : 'LIVE';
  return { busy: `${r.name} (${word}${!mainBusy ? `, couloir ${liveLanes.map(l => l.lane).join(', ')}` : ''})`, orphans };
}

/** Musicians that keep the restart waiting: anyone but the chef whose LIVING work is LIVE, THINK or STALLED. */
export function busyMusicians(fleet, conductor = 'chef') {
  return fleetWork(fleet, conductor).busy;
}

/** { busy: [label], orphans: [label] } for the whole fleet, chef excluded. */
export function fleetWork(fleet, conductor = 'chef') {
  const rows = (Array.isArray(fleet) ? fleet : []).filter(r => r && r.name !== conductor).map(workOf);
  return { busy: rows.map(w => w.busy).filter(Boolean), orphans: rows.flatMap(w => w.orphans) };
}

/** The chef's alert when an installed release is still not served (pure). */
export function notServedText({ expect, waitedMs, busy, orphans = [], restartCommand }) {
  const h = Math.floor(waitedMs / 3600_000), m = Math.floor((waitedMs % 3600_000) / 60_000);
  return [
    `RELEASE NON SERVIE depuis ${h} h ${String(m).padStart(2, '0')} : ${expect ? `la version ${expect} est` : 'la nouvelle version est'} installée en prod, mais le serveur n'a pas redémarré, car la flotte n'est jamais au repos (3 contrôles d'affilée à 30 s).`,
    `Retiennent le redémarrage (tours vivants, qu'un redémarrage arrêterait) : ${busy.length ? busy.join(', ') : 'aucun au dernier contrôle'}.`,
    ...(orphans.length ? [`Ignorés (processus déjà mort, rien à perdre) : ${orphans.join(', ')}.`] : []),
    'Choix :',
    '1. attendre — rien à faire : le redémarrage part tout seul dès que la flotte est au repos (recommandé si les tours listés finissent bientôt) ;',
    `2. redémarrer maintenant — arrête les tours listés : ${restartCommand || 'restart-orchestrateur.mjs'}`,
    'Aucun tour n\'est interrompu sans ta décision.',
  ].join('\n');
}

const childEnv = () => {
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_REQUEST_ID']) delete env[k];
  return env;
};

/** One status check → { idle, busy, error? }. */
export function fleetCheck({ prod, statusScript, conductor }) {
  const r = spawnSync(process.execPath, [statusScript, '--json'], { cwd: prod, env: childEnv(), encoding: 'utf8', timeout: 120_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return { idle: false, busy: [], error: `fleet-status a échoué (code ${r.status}) : ${String(r.stderr || '').trim().slice(-300)}` };
  try {
    const { busy, orphans } = fleetWork(JSON.parse(r.stdout).fleet, conductor);
    return { idle: !busy.length, busy, orphans };
  } catch (e) { return { idle: false, busy: [], error: `sortie de fleet-status illisible : ${e.message}` }; }
}

// node:http without keep-alive (agent: false): a pooled fetch socket still open at
// process.exit() aborts node on Windows (UV_HANDLE_CLOSING assertion).
function versionInfo(url, token) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve(null); }
    const req = http.get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, agent: false, headers: token ? { 'X-Orchestrator-Token': token } : {} }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; });
      res.on('end', () => { if (res.statusCode !== 200) return resolve(null); try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(3000, () => { req.destroy(); resolve(null); });
  });
}
async function servedVersion(url, token) { return (await versionInfo(url, token))?.version || null; }

/**
 * The whole wait-then-restart. Every effect is injected so the tests never
 * touch the real production: check() → {idle, busy, error?}, restart() →
 * {ok, out}, version() → string|null, log(line).
 */
export async function waitIdleThenRestart({ expect, check, restart, version, log, survives = async () => false, superseded = () => null, alert = null, restartCommand = null, alertAfterMs = ALERT_AFTER_MS, alertEveryMs = ALERT_EVERY_MS, intervalMs = INTERVAL_MS, checks = IDLE_CHECKS, maxMs = MAX_WAIT_MS, versionWaitMs = VERSION_WAIT_MS, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now() }) {
  const start = now();
  let streak = 0, n = 0, nextAlert = start + alertAfterMs, alerts = 0;
  let keeps = false;
  try { keeps = !!(await survives()); } catch { keeps = false; }
  if (keeps) {
    log('le serveur en service garde les tours en vie à travers un redémarrage (turnsSurviveRestart) : redémarrage sans attendre l’inactivité ; les tours en cours continuent et sont repris par le nouveau serveur');
  } else {
  log(`attente de l’inactivité : ${checks} contrôles d’affilée sans tour vivant (hors chef) LIVE, THINK ou STALLED, toutes les ${Math.round(intervalMs / 1000)} s, ${Math.round(maxMs / 3600_000)} h au plus ; un tour au processus mort est ignoré ; alerte au chef après ${Math.round(alertAfterMs / 60_000)} min`);
  for (;;) {
    // 0.191.0: a newer jump (or a rollback) makes this wait pointless at once,
    // not only once the fleet is idle (two waiters used to poll side by side).
    const early = n ? superseded() : null;
    if (early) { log(`REMPLACÉ : ${early} — attente arrêtée, aucun redémarrage par ce processus`); return { code: 5, checks: n, alerts }; }
    n++;
    const c = check();
    streak = c.idle ? streak + 1 : 0;
    const orphans = c.orphans?.length ? ` ; ignorés (processus mort) : ${c.orphans.join(', ')}` : '';
    log(`contrôle ${n} : ${c.error ? `ÉCHEC — ${c.error}` : c.idle ? 'flotte au repos' : `occupé — ${c.busy.join(', ')}`}${orphans} (${streak}/${checks} d’affilée)`);
    if (streak >= checks) break;
    if (alert && now() >= nextAlert) {
      alerts++;
      nextAlert = now() + alertEveryMs;
      const text = notServedText({ expect, waitedMs: now() - start, busy: c.busy || [], orphans: c.orphans || [], restartCommand });
      log(`alerte au chef n° ${alerts} : release non servie depuis ${Math.round((now() - start) / 60_000)} min`);
      try { alert(text); } catch (e) { log(`alerte au chef impossible : ${e.message}`); }
    }
    if (now() - start + intervalMs > maxMs) {
      log(`ABANDON : flotte jamais au repos ${checks} fois d’affilée en ${Math.round(maxMs / 3600_000)} h — aucun redémarrage ; la prod est déjà sur le tag, le redémarrage reste à faire`);
      return { code: 2, checks: n, alerts };
    }
    await sleep(intervalMs);
  }
  }
  // 0.182.0: releases jump by themselves; a newer jump (or a rollback) made
  // while this one waited owns the restart: never restart for a stale tag.
  const newer = superseded();
  if (newer) { log(`REMPLACÉ : ${newer} — aucun redémarrage par ce processus`); return { code: 5, checks: n, alerts }; }
  log('redémarrage : restart-orchestrateur.mjs');
  const r = restart();
  if (!r.ok) { log(`ÉCHEC du redémarrage : ${r.out}`); return { code: 3, checks: n }; }
  log(`redémarrage fait : ${r.out.split('\n').filter(Boolean).slice(-1)[0] || 'ok'}`);
  if (!version) { log('version servie : non vérifiée (--version-url none)'); return { code: 0, checks: n, served: null }; }
  const until = now() + versionWaitMs;
  let served = null;
  while (!(served = await version()) && now() < until) await sleep(Math.min(2000, intervalMs));
  if (!served) { log('ÉCHEC : le serveur ne répond pas à /api/version après le redémarrage'); return { code: 4, checks: n, served }; }
  if (expect && served !== expect) { log(`ÉCHEC : version servie ${served}, attendue ${expect}`); return { code: 4, checks: n, served }; }
  log(`version servie après le redémarrage : ${served}${expect ? ' (attendue)' : ''}`);
  return { code: 0, checks: n, served };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (k, d = null) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const prod = opt('--prod'), tag = opt('--tag'), logFile = opt('--log');
  if (!prod || !tag || !logFile) { console.error('usage: prod-jump-restart.mjs --prod <dir> --tag vX.Y.Z --expect X.Y.Z --log <file> [...]'); process.exit(64); }
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = (line) => { const l = `[${new Date().toISOString()}] ${line}`; fs.appendFileSync(logFile, l + '\n'); console.log(l); };
  let conductor = 'chef';
  try { conductor = JSON.parse(fs.readFileSync(path.join(prod, 'config.json'), 'utf8')).conductor || 'chef'; } catch { /* default */ }
  const statusScript = opt('--status-script', path.join(prod, 'scripts', 'fleet-status.mjs'));
  const restartScript = opt('--restart-script', path.join(prod, 'scripts', 'restart-orchestrateur.mjs'));
  const url = opt('--version-url', 'http://127.0.0.1:7777/api/version');
  let token = null;
  try { token = fs.readFileSync(path.join(prod, '.token'), 'utf8').trim() || null; } catch { /* gate off */ }
  log(`passage en prod ${tag} : processus détaché ${process.pid} (prod ${prod})`);
  const res = await waitIdleThenRestart({
    expect: opt('--expect'),
    check: () => fleetCheck({ prod, statusScript, conductor }),
    restart: () => {
      const r = spawnSync(process.execPath, [restartScript], { cwd: prod, env: childEnv(), encoding: 'utf8', timeout: 300_000, windowsHide: true });
      return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim().slice(-800) || `code ${r.status}` };
    },
    version: url === 'none' ? null : () => servedVersion(url, token),
    survives: url === 'none' ? async () => false : async () => (await versionInfo(url, token))?.turnsSurviveRestart === true,
    superseded: () => {
      const rev = (ref) => (gitSync(['-C', prod, 'rev-parse', ref], { encoding: 'utf8', windowsHide: true }).stdout || '').trim();
      const head = rev('HEAD'), mine = rev(`${tag}^{commit}`);
      return head && mine && head !== mine ? `la prod n'est plus sur ${tag} (HEAD ${head.slice(0, 7)} : passage plus récent ou retour arrière)` : null;
    },
    log,
    restartCommand: `node "${restartScript}"`,
    alert: argv.includes('--no-notify') ? null : (text) => {
      const n = spawnSync(process.execPath, [path.join(prod, 'scripts', 'notify.mjs'), 'chef', `prod-jump ${tag} — ${text}\nJournal : ${logFile}`, '--source', 'prod-jump'], { cwd: prod, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true });
      if (n.status !== 0) throw new Error(`notify.mjs code ${n.status}`);
    },
    alertAfterMs: Number(opt('--alert-after-ms', ALERT_AFTER_MS)),
    alertEveryMs: Number(opt('--alert-every-ms', ALERT_EVERY_MS)),
    intervalMs: Number(opt('--interval-ms', INTERVAL_MS)),
    checks: Number(opt('--checks', IDLE_CHECKS)),
    maxMs: Number(opt('--max-ms', MAX_WAIT_MS)),
  });
  const verdict = res.code === 0 ? `TERMINÉ : ${tag} en service${res.served ? ` (version servie ${res.served})` : ''}`
    : res.code === 5 ? `REMPLACÉ : la prod a quitté ${tag} pendant l'attente ; le passage le plus récent redémarre et dit la version servie`
    : `ARRÊTÉ (code ${res.code}) : voir le journal ; retour arrière : git -C ${prod} reset --hard prod-before-${tag} puis restart-orchestrateur.mjs`;
  log(verdict);
  // 0.217.0: supervised by bg-run.mjs ⇒ ONE end notice (user's thread, chef WOKEN), not a plain notification.
  const { reportEnd } = await import('./bg-processes.mjs');
  const reported = reportEnd({
    outcome: res.code === 0 ? 'ok' : res.code === 5 ? 'stopped' : 'failed',
    cause: verdict, details: `Journal : ${logFile}`,
    next: res.code === 0 ? 'rien : la release est servie' : res.code === 5 ? 'rien : le passage le plus récent dit la version servie' : `lire le journal ; retour arrière : git -C ${prod} reset --hard prod-before-${tag} puis restart-orchestrateur.mjs`,
  });
  if (!reported && !argv.includes('--no-notify')) {
    const n = spawnSync(process.execPath, [path.join(prod, 'scripts', 'notify.mjs'), 'chef', `prod-jump ${tag} — ${verdict} — journal : ${logFile}`, '--source', 'prod-jump'], { cwd: prod, env: childEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true });
    log(n.status === 0 ? 'chef prévenu (notify.mjs)' : `notification au chef impossible (code ${n.status})`);
  }
  process.exit(res.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
