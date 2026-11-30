#!/usr/bin/env node
// ============================================================================
// scripts/auto-release.mjs — every release of orchestrateur-dev is tagged and
// goes to production by itself (0.182.0)
// ============================================================================
//
// User rule (2026-11-15, verbatim): « De manière générale, il faut passer en
// prod dès qu'une release est dispo, pas besoin de mon accord ».
//
//   1. The delivery gate (pre-commit hook, delivery-gate.mjs) accepts a
//      delivery commit of the DEV instance (.orchestrateur-instance.json,
//      role "dev") ⇒ `arm`: a watcher is launched detached (Win32_Process
//      Create: it survives the turn and a server restart).
//   2. `watch`: waits until the dev branch of the main checkout holds a commit
//      that introduces that version (a lane's release commit lands on dev only
//      at the fast-forward; an undone commit never lands: the watcher gives up
//      after --timeout-ms, nothing done).
//   3. `rollout`: every release commit of the branch without its tag gets
//      `vX.Y.Z` (annotated, never moved: a tag on another commit is reported);
//      then the NEWEST release is jumped by prod-jump.mjs
//      `--from <dev main checkout> --apply --restart-when-idle`, whose single
//      condition (RELEASE_TESTS_RULE since 0.211.0: one targeted run on the tag).  A refusal WAKES the chef
//      (an end notice « refusé » in the serving register, 0.218.1; notify.mjs only as fallback),
//      never forced. Once per tag (logs/auto-release/<tag>.json). One rollout at a
//      time per instance (logs/auto-release/rollout.lock, 0.227.5): a second one
//      abstains ('busy'); a watcher waits for the running one to finish.
//   4. (0.236.0) after a jump, the companion app's APK is built and published when the
//      published one lags the prod checkout's versionCode (app-publish.mjs); a failure
//      wakes the chef with APK_BEHIND. The rollout's outcome never depends on it.
//
// Never pushes anything (GitHub push stays the user's decision). Disabled by
// ORCH_AUTO_RELEASE=0 (set by suite-runner for every suite) and under
// DISPATCH_ROOT_FOR_TESTS. State and journal: <dev main>/logs/auto-release/.
//
// Usage:
//   node scripts/auto-release.mjs tags [--repo <dir>]            tag the release commits without a tag
//   node scripts/auto-release.mjs rollout [--repo <dir>] [--retry] tag, then jump the newest release
//   node scripts/auto-release.mjs watch --version X.Y.Z [--repo <dir>] [--timeout-ms N] [--interval-ms N]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { launchDetached, reportEnd, projectForDir, registerProcess, closeProcess } from './bg-processes.mjs';
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WATCH_TIMEOUT_MS = 3 * 3600_000;
export const WATCH_INTERVAL_MS = 15_000;
/** Rollout outcomes after which an express release gets its broad check (express-delivery.mjs). */
export const EXPRESS_FOLLOWUP_STATUSES = Object.freeze(['jumped', 'refused', 'in-prod']);
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;

const git = (repo, args) => {
  const r = gitSync(['-C', repo, '-c', 'user.name=orchestrateur', '-c', 'user.email=orchestrateur@localhost', ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const versionAt = (repo, rev) => {
  const r = git(repo, ['show', `${rev}:package.json`]);
  try { return r.ok ? JSON.parse(r.out).version || null : null; } catch { return null; }
};

/** The main checkout of a repository or of one of its worktrees (lanes share the .git). */
export function mainCheckout(dir) {
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!r.ok || !r.out) return path.resolve(dir);
  const common = path.resolve(r.out);
  return path.basename(common) === '.git' ? path.dirname(common) : path.resolve(dir);
}

/** The dev instance this checkout belongs to, or null (prod, other clones, test repos). */
export function devInstance(dir) {
  const main = mainCheckout(dir);
  const inst = readJson(path.join(main, '.orchestrateur-instance.json'));
  if (!inst || inst.role !== 'dev' || !inst.prodRoot) return null;
  const prod = path.resolve(inst.prodRoot);
  if (prod === main) return null;
  return { main, prod, branch: inst.branch || 'dev', name: inst.instance || path.basename(main) };
}

/** Why auto-release is off in this environment, or null. */
export function disabledReason(env = process.env) {
  if (env.ORCH_AUTO_RELEASE === '0') return 'ORCH_AUTO_RELEASE=0';
  if (env.DISPATCH_ROOT_FOR_TESTS) return 'DISPATCH_ROOT_FOR_TESTS';
  return null;
}

/**
 * Release commits of `ref` (first parent), newest first: the commits whose
 * package.json version differs from their parent's. → [{commit, version}]
 */
export function releaseCommits(repo, ref, { max = 200 } = {}) {
  const list = git(repo, ['log', '--first-parent', '--format=%H', `-n${max}`, ref, '--', 'package.json']);
  if (!list.ok) return [];
  const out = [];
  for (const c of list.out.split('\n').filter(Boolean)) {
    const v = versionAt(repo, c);
    if (!v || !VERSION_RE.test(v)) continue;
    if (versionAt(repo, `${c}^`) === v) continue;
    out.push({ commit: c, version: v });
  }
  return out;
}

/**
 * Tags every release commit of `ref` lacking vX.Y.Z; never moves an existing
 * tag. `since` (the production commit): releases already in production are
 * history, left as they are.
 */
export function ensureTags(repo, ref, { max = 200, since = null } = {}) {
  const created = [], existing = [], conflicts = [];
  const seen = new Set();
  const known = since && git(repo, ['cat-file', '-e', `${since}^{commit}`]).ok;
  for (const { commit, version } of releaseCommits(repo, ref, { max })) {
    if (known && git(repo, ['merge-base', '--is-ancestor', commit, since]).ok) break;
    const tag = `v${version}`;
    if (seen.has(tag)) continue; // an older commit with the same version: the newest one is the release
    seen.add(tag);
    const at = git(repo, ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
    if (at.ok && at.out) { (at.out === commit ? existing : conflicts).push({ tag, commit, ...(at.out !== commit ? { taggedCommit: at.out } : {}) }); continue; }
    const r = git(repo, ['tag', '-a', tag, commit, '-m', `release ${tag}`]);
    if (r.ok) created.push({ tag, commit }); else conflicts.push({ tag, commit, error: r.err.slice(0, 300) });
  }
  return { created, existing, conflicts };
}

const stateDir = (main) => path.join(main, 'logs', 'auto-release');
const stamp = () => new Date().toISOString();
function journal(main, line) {
  try { fs.mkdirSync(stateDir(main), { recursive: true }); fs.appendFileSync(path.join(stateDir(main), 'journal.log'), `[${stamp()}] ${line}\n`); } catch { /* journal is best effort */ }
}

/** Default jump: the release's own prod-jump.mjs, the whole jump in one command. */
export function defaultJump({ main, prod, tag, script = path.join(main, 'scripts', 'prod-jump.mjs'), env = process.env }) {
  const childEnv = { ...env };
  for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_REQUEST_ID']) delete childEnv[k];
  const r = spawnSync(process.execPath, [script, '--tag', tag, '--prod', prod, '--from', main, '--dev', main, '--apply', '--restart-when-idle'],
    // 0.211.0: the jump now runs the targeted release check on the tag (release-check.mjs, up to ~2 h).
    { cwd: main, env: childEnv, encoding: 'utf8', windowsHide: true, timeout: 3 * 3600_000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/** Default notification: production notify.mjs to the chef (the chef lives in production). */
export function defaultNotify({ prod, text }) {
  const r = spawnSync(process.execPath, [path.join(prod, 'scripts', 'notify.mjs'), 'chef', text, '--source', 'auto-release'], { cwd: prod, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return r.status === 0;
}

/**
 * 0.218.1 — a refusal WAKES the chef: it is recorded and closed at once (outcome « refusé »)
 * in the register of background processes of the serving orchestrator, whose server delivers
 * it (line in the user's thread + CALLBACK_WAKE of the chef). notify.mjs alone only wrote a
 * line: v0.216.0 to v0.217.2 were refused for 12 h and nobody saw it (2026-11-27).
 * Whoever calls rollout (the watcher, `rollout --retry` by hand) gets the same wake; the key
 * `release-refused:<tag>` keeps it to one per tag. → the entry id, or null (fall back to notify).
 */
export function defaultWake({ prod, main, tag, text, code }) {
  try {
    const e = registerProcess(prod, { kind: 'auto-release', project: projectForDir(prod, main, path.basename(main)), label: `refus de mise en prod de ${tag}`, ref: tag, pid: process.pid, chefWakeKey: `release-refused:${tag}` });
    const c = closeProcess(prod, e.id, { outcome: 'refused', cause: `${tag} refusée par prod-jump (code ${code ?? '?'}) : la prod reste où elle est, rien n'a été forcé`,
      next: 'corriger la cause, puis node I:\\Dev\\orchestrateur-dev\\scripts\\auto-release.mjs rollout --retry (jamais forcé)', details: text, chefWakeKey: `release-refused:${tag}` }, { by: 'auto-release' });
    return c?.state === 'closed' ? e.id : null;
  } catch { return null; }
}

/** Text sent to the chef when the automatic jump is refused (the cause, then what to do). */
export function refusalText({ tag, code, out }) {
  const reasons = String(out || '').split('\n').filter(l => /^\s+- |REFUSÉE|échec|ÉCHEC/.test(l)).slice(0, 8).join('\n') || String(out || '').slice(-800);
  return [`Mise en prod automatique de ${tag} REFUSÉE par prod-jump (code ${code}) — rien n'a été forcé, la prod reste où elle est.`,
    reasons,
    `La release suivante retentera d'elle-même ; relance à la main après correction : node I:\\Dev\\orchestrateur-dev\\scripts\\auto-release.mjs rollout --retry`].join('\n');
}

/** A rollout lock older than this is stale whatever its pid says (the jump itself is capped at 3 h; Windows reuses pids). */
export const ROLLOUT_LOCK_MAX_AGE_MS = 4 * 3600_000;
/** How long a watcher whose release is ready waits for another rollout to finish before giving up. */
export const ROLLOUT_BUSY_WAIT_MS = 4 * 3600_000;
export const ROLLOUT_LOCK_FILE = 'rollout.lock';
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * 0.227.5 — one rollout at a time per dev instance, whatever the tag: v0.227.2 was jumped twice
 * (watcher at 20:53:07, `rollout --retry` at 20:53:24) and both prod-jumps shared
 * .regress/release/v0.227.2 ⇒ « non-régression périmée », refused. Two tags would share the
 * prod checkout just as badly, hence one lock for the instance, not one per tag.
 * → { ok: true, release(), tookOver? } | { ok: false, holder }
 */
export function acquireRolloutLock(main, { tag = null, pid = process.pid, alive = pidAlive, now = () => Date.now() } = {}) {
  const file = path.join(stateDir(main), ROLLOUT_LOCK_FILE);
  fs.mkdirSync(stateDir(main), { recursive: true });
  const take = () => {
    try { fs.writeFileSync(file, JSON.stringify({ pid, tag, at: new Date(now()).toISOString() }), { flag: 'wx' }); return true; }
    catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  };
  const release = () => { try { if (readJson(file)?.pid === pid) fs.unlinkSync(file); } catch { /* already gone */ } };
  if (take()) return { ok: true, release };
  const holder = readJson(file);
  const age = holder?.at ? now() - Date.parse(holder.at) : (() => { try { return now() - fs.statSync(file).mtimeMs; } catch { return 0; } })();
  // An unreadable lock younger than a minute is still being written: held.
  const stale = age > ROLLOUT_LOCK_MAX_AGE_MS || (holder ? !(holder.pid && alive(holder.pid)) : age > 60_000);
  if (!stale) return { ok: false, holder };
  try { fs.unlinkSync(file); } catch { /* taken over by someone else */ }
  return take() ? { ok: true, release, tookOver: holder || {} } : { ok: false, holder: readJson(file) };
}

/**
 * Tags the branch, then jumps its newest release once. Effects injected for
 * the tests. → { status: 'disabled'|'no-release'|'in-prod'|'busy'|'done-before'|'jumped'|'refused', tag?, … }
 * 'busy': another rollout of this instance is running; nothing touched (not even the claim of --retry).
 */
export function rollout({ main, prod, branch = 'dev', retry = false, env = process.env, jump = defaultJump, notify = defaultNotify, wake = defaultWake, publish = defaultPublish, apkWake = defaultApkWake, log = (l) => journal(main, l), lockOptions = {}, quietBusy = false }) {
  const off = disabledReason(env);
  if (off) return { status: 'disabled', why: off };
  const ref = `refs/heads/${branch}`;
  const tags = ensureTags(main, ref, { since: git(prod, ['rev-parse', 'HEAD']).out || null });
  for (const t of tags.created) log(`tag ${t.tag} posé sur ${t.commit.slice(0, 7)}`);
  for (const t of tags.conflicts) log(`tag ${t.tag} NON posé sur ${t.commit.slice(0, 7)} : ${t.error || `existe déjà sur ${String(t.taggedCommit).slice(0, 7)}`}`);
  const newest = releaseCommits(main, ref, { max: 50 })[0];
  if (!newest) return { status: 'no-release', tags };
  const tag = `v${newest.version}`;
  if (git(prod, ['merge-base', '--is-ancestor', newest.commit, 'HEAD']).ok) { log(`${tag} déjà en prod`); return { status: 'in-prod', tag, tags }; }
  const lock = acquireRolloutLock(main, { tag, ...lockOptions });
  if (!lock.ok) {
    if (!quietBusy) log(`${tag} : une mise en prod est déjà en cours (${lock.holder?.tag || '?'}, pid ${lock.holder?.pid ?? '?'}) — rien lancé${retry ? ', --retry sans effet' : ''}`);
    return { status: 'busy', tag, tags, holder: lock.holder || null };
  }
  if (lock.tookOver) log(`${tag} : verrou de mise en prod abandonné repris (${lock.tookOver.tag || '?'}, pid ${lock.tookOver.pid ?? '?'})`);
  try { return rolloutLocked({ main, prod, newest, tag, tags, retry, env, jump, notify, wake, log, publish, apkWake }); }
  finally { lock.release(); }
}

/**
 * Default APK publication after a jump: the prod checkout's own app-publish.mjs (the tag's
 * code), as a child, only for a checkout that has the companion app. → its JSON result or null.
 */
export function defaultPublish({ prod }) {
  const script = path.join(prod, 'scripts', 'app-publish.mjs');
  if (!fs.existsSync(path.join(prod, 'android', 'app', 'build.gradle.kts')) || !fs.existsSync(script)) return null;
  const r = spawnSync(process.execPath, [script, 'publish', '--checkout', prod, '--root', prod],
    { cwd: prod, encoding: 'utf8', windowsHide: true, timeout: 40 * 60_000, maxBuffer: 16 * 1024 * 1024 });
  try { return JSON.parse(String(r.stdout || '').trim()); }
  catch { return { status: 'failed', code: 'APK_BEHIND', why: `app-publish.mjs sans résultat lisible (code ${r.status ?? '?'}${r.error ? `, ${r.error.message}` : ''})`, tail: String(r.stderr || '').slice(-1500) }; }
}

/** The chef's line about a publication outcome. */
export function apkNotice(r, { tag = '' } = {}) {
  if (r.status === 'published') return `[app] ${tag ? `${tag} : ` : ''}${r.why} sur /downloads (latest.apk), proposée par la vérification de mise à jour de l'app.`;
  return `[app] APK_BEHIND → ${tag ? `${tag} : ` : ''}${r.why}. Remède : construire puis publier (node scripts/app-publish.mjs publish dans la prod).${r.tail ? `\n\nFin de la sortie de Gradle :\n${String(r.tail).slice(-600)}` : ''}`;
}

/** APK_BEHIND wakes the chef like a refusal (register of the serving orchestrator), once per tag. */
export function defaultApkWake({ prod, main, tag, text }) {
  try {
    const e = registerProcess(prod, { kind: 'auto-release', project: projectForDir(prod, main, path.basename(main)), label: `APK de l'app non publiée pour ${tag}`, ref: tag, pid: process.pid, chefWakeKey: `apk-behind:${tag}` });
    const c = closeProcess(prod, e.id, { outcome: 'failed', cause: `APK_BEHIND : l'APK publiée de l'app reste en retard sur son code après la mise en prod de ${tag}`,
      next: 'construire puis publier : node I:\\orchestrateur\\scripts\\app-publish.mjs publish', details: text, chefWakeKey: `apk-behind:${tag}` }, { by: 'auto-release' });
    return c?.state === 'closed' ? e.id : null;
  } catch { return null; }
}

/**
 * 0.236.0 — every delivered versionCode bump of the app is built and published (incident of
 * 2026-11-30: code 1.17.1, APK served 1.15.1). Runs on the prod checkout, now at the tag.
 * Never changes the rollout's outcome: every error is reported, none thrown.
 */
export function publishAfterJump({ prod, main, tag, publish = defaultPublish, notify = defaultNotify, apkWake = defaultApkWake, log = () => {} }) {
  let r;
  try { r = publish({ prod, main, tag }); } catch (e) { r = { status: 'failed', code: 'APK_BEHIND', why: e.message }; }
  if (!r) return null;
  if (r.status === 'up-to-date') { log(`${tag} : APK de l'app déjà à jour (${r.why})`); return r; }
  const text = apkNotice(r, { tag });
  if (r.status === 'published') { log(`${tag} : ${r.why}`); notify({ prod, text }); return r; }
  const woken = apkWake({ prod, main, tag, text });
  log(`${tag} : APK_BEHIND — ${r.why} — ${woken ? `chef réveillé (${woken})` : (notify({ prod, text }) ? 'chef prévenu par notification' : 'chef non prévenu')}`);
  return { ...r, woken };
}

function rolloutLocked({ main, prod, newest, tag, tags, retry, env, jump, notify, wake, log, publish, apkWake }) {
  fs.mkdirSync(stateDir(main), { recursive: true });
  const claim = path.join(stateDir(main), `${tag}.json`);
  if (retry) { try { fs.unlinkSync(claim); } catch { /* none */ } }
  try { fs.writeFileSync(claim, JSON.stringify({ tag, commit: newest.commit, startedAt: stamp(), pid: process.pid }), { flag: 'wx' }); }
  catch { log(`${tag} : mise en prod déjà tentée (${claim}) — --retry pour recommencer`); return { status: 'done-before', tag, tags }; }
  log(`${tag} : mise en prod automatique (prod-jump --from ${main} --apply --restart-when-idle)`);
  const r = jump({ main, prod, tag, env });
  const record = { tag, commit: newest.commit, startedAt: readJson(claim)?.startedAt, endedAt: stamp(), code: r.code, out: String(r.out || '').slice(-4000) };
  fs.writeFileSync(claim, JSON.stringify(record, null, 2));
  if (r.code === 0) {
    log(`${tag} : prod avancée, redémarrage confié à l'attente détachée de prod-jump (elle prévient le chef avec la version servie)`);
    const app = publishAfterJump({ prod, main, tag, publish, notify, apkWake, log });
    return { status: 'jumped', tag, tags, out: r.out, app };
  }
  const text = refusalText({ tag, code: r.code, out: r.out });
  const woken = wake({ prod, main, tag, text, code: r.code });
  if (woken) { log(`${tag} : REFUSÉ (code ${r.code}) — chef réveillé (avis de fin ${woken})`); return { status: 'refused', tag, tags, code: r.code, out: r.out, notified: true, woken }; }
  // Fallback only (register unwritable): a line for the chef, without a wake.
  const sent = notify({ prod, text });
  log(`${tag} : REFUSÉ (code ${r.code}) — ${sent ? 'chef prévenu par notification (réveil impossible)' : 'notification au chef impossible'}`);
  return { status: 'refused', tag, tags, code: r.code, out: r.out, notified: !!sent, woken: null };
}

/**
 * Waits until `version` is on the dev branch, then rolls out. 0.227.5: while another rollout of
 * the instance runs ('busy'), waits for it (up to busyWaitMs), then rolls out the newest release.
 */
export async function watchThenRollout({ main, prod, branch = 'dev', version, timeoutMs = WATCH_TIMEOUT_MS, intervalMs = WATCH_INTERVAL_MS, busyWaitMs = ROLLOUT_BUSY_WAIT_MS, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), ...rest }) {
  const log = rest.log || ((l) => journal(main, l));
  const start = now();
  let busySince = null;
  for (;;) {
    if (releaseCommits(main, `refs/heads/${branch}`, { max: 50 }).some(c => c.version === version)) {
      const r = rollout({ main, prod, branch, ...rest, log, quietBusy: busySince !== null });
      if (r.status !== 'busy') return r;
      if (busySince === null) { busySince = now(); log(`v${version} : attend la fin de la mise en prod en cours avant de partir`); }
      if (now() - busySince + intervalMs > busyWaitMs) { log(`v${version} : la mise en prod en cours (${r.holder?.tag || '?'}) dure depuis plus de ${Math.round(busyWaitMs / 60_000)} min : abandon, rien lancé`); return r; }
      await sleep(intervalMs);
      continue;
    }
    if (now() - start + intervalMs > timeoutMs) { log(`v${version} jamais arrivée sur ${branch} en ${Math.round(timeoutMs / 60_000)} min (commit annulé ?) : rien fait`); return { status: 'timeout', version }; }
    await sleep(intervalMs);
  }
}

/**
 * 0.217.0 — the closure of the watcher (one end notice: user's thread, chef woken).
 * A no-op (already in production, already tried, switched off) is quiet: ledger only.
 */
export function watchClosure(r, version) {
  const tag = r.tag || `v${version}`;
  if (r.status === 'jumped') return { outcome: 'ok', cause: `${tag} : prod avancée sur la release ; son redémarrage est confié à l’attente de redémarrage (suivie à part, avec son propre avis de fin)`, next: 'attendre l’avis de fin du redémarrage de la prod (version servie)' };
  // The refusal already woke the chef (its own end notice): the watcher's closure stays quiet.
  if (r.status === 'refused' && r.woken) return { outcome: 'refused', quiet: true, cause: `${tag} refusée : avis de fin ${r.woken} (chef réveillé)` };
  if (r.status === 'refused') return { outcome: 'refused', cause: `${tag} refusée par prod-jump (code ${r.code ?? '?'}) : ${String(r.out || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 400)}`, next: 'corriger la cause, puis node scripts/auto-release.mjs rollout --retry (jamais forcé)' };
  if (r.status === 'busy') return { outcome: 'abandoned', cause: `${tag} non lancée : une autre mise en prod (${r.holder?.tag || '?'}, pid ${r.holder?.pid ?? '?'}) n’a pas fini dans le délai d’attente`, next: 'quand elle sera finie : node scripts/auto-release.mjs rollout (jamais deux à la fois)' };
  if (r.status === 'timeout') return { outcome: 'abandoned', cause: `v${version} jamais arrivée sur la branche de dev en ${Math.round(WATCH_TIMEOUT_MS / 60_000)} min (commit de version annulé ?)`, next: 'vérifier le commit de version ; rien n’a été fait sur la prod' };
  return { outcome: 'ok', quiet: true, cause: `rien à faire (${r.status}${r.tag ? ` ${r.tag}` : ''})` };
}

/** Launches `watch` detached through THE launch of background processes (recorded, supervised, Win32_Process Create). */
export function launchWatcher({ main, version, script = path.join(HERE, 'auto-release.mjs'), prod = devInstance(main)?.prod || main }) {
  // Tests only: record the launch instead of creating a real detached process.
  if (process.env.ORCH_AUTO_RELEASE_LAUNCH_LOG) {
    fs.appendFileSync(process.env.ORCH_AUTO_RELEASE_LAUNCH_LOG, JSON.stringify({ main, version }) + '\n');
    return { ok: true, out: 'test' };
  }
  // Recorded in the SERVING orchestrator (the production checkout): its server delivers the end notice.
  try {
    const r = launchDetached(prod, { kind: 'auto-release', project: projectForDir(prod, main, path.basename(main)), label: `mise en prod de v${version}`,
      ref: `v${version}`, scriptPath: script, args: ['watch', '--version', version, '--repo', main] });
    return { ok: r.ok, out: r.out };
  } catch (e) { return { ok: false, out: e.message }; }
}

/**
 * Called by the delivery gate once it ACCEPTED a delivery commit of version
 * `version` in `repo`. → { armed, why }
 */
export function armFromHook({ repo, version, env = process.env, launch = launchWatcher }) {
  const off = disabledReason(env);
  if (off) return { armed: false, why: off };
  const inst = devInstance(repo);
  if (!inst) return { armed: false, why: 'pas une instance de dev' };
  if (!version || !VERSION_RE.test(version)) return { armed: false, why: `version illisible « ${version} »` };
  if (!fs.existsSync(path.join(inst.prod, '.git'))) return { armed: false, why: `prod introuvable : ${inst.prod}` };
  const r = launch({ main: inst.main, version });
  journal(inst.main, `v${version} : commit de version accepté par le contrôle de livraison (${repo}) — veilleur ${r.ok ? 'lancé' : `NON lancé : ${r.out}`}`);
  return { armed: !!r.ok, why: r.ok ? `v${version} partira en prod dès qu'elle sera sur ${inst.branch}` : r.out, main: inst.main };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const cmd = argv[0];
  const inst = devInstance(path.resolve(opt('--repo', path.resolve(HERE, '..'))));
  if (!inst) { console.error('[auto-release] pas une instance de dev (.orchestrateur-instance.json, role "dev")'); process.exit(64); }
  if (cmd === 'tags') { console.log(JSON.stringify(ensureTags(inst.main, `refs/heads/${inst.branch}`, { since: git(inst.prod, ['rev-parse', 'HEAD']).out || null }), null, 2)); return; }
  if (cmd === 'rollout') {
    const r = rollout({ main: inst.main, prod: inst.prod, branch: inst.branch, retry: argv.includes('--retry') });
    console.log(`[auto-release] ${r.status}${r.tag ? ` ${r.tag}` : ''}${r.why ? ` — ${r.why}` : ''}${r.out ? `\n${r.out}` : ''}`);
    if (r.status === 'busy') console.log(`[auto-release] une mise en prod est déjà en cours (${r.holder?.tag || '?'}, pid ${r.holder?.pid ?? '?'}) : rien lancé ; relance quand elle sera finie`);
    process.exit(r.status === 'refused' ? 1 : r.status === 'busy' ? 75 : 0);
  }
  if (cmd === 'watch') {
    const version = opt('--version');
    const lock = path.join(stateDir(inst.main), `watch-${version}.lock`);
    fs.mkdirSync(stateDir(inst.main), { recursive: true });
    const holder = readJson(lock);
    if (holder?.pid && holder.pid !== process.pid) { try { process.kill(holder.pid, 0); journal(inst.main, `v${version} : veilleur déjà actif (pid ${holder.pid})`); reportEnd({ outcome: 'ok', quiet: true, cause: `veilleur déjà actif (pid ${holder.pid})` }); return; } catch { /* dead: take over */ } }
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: stamp() }));
    try {
      const r = await watchThenRollout({ main: inst.main, prod: inst.prod, branch: inst.branch, version,
        timeoutMs: Number(opt('--timeout-ms', WATCH_TIMEOUT_MS)), intervalMs: Number(opt('--interval-ms', WATCH_INTERVAL_MS)) });
      console.log(`[auto-release] ${r.status}${r.tag ? ` ${r.tag}` : ''}`);
      reportEnd(watchClosure(r, version));
      // 0.185.0: a release delivered by the express lane gets its broad check now, in this
      // detached process (express-delivery.mjs); a red asks for a correction, never a rollback.
      if (EXPRESS_FOLLOWUP_STATUSES.includes(r.status)) {
        try {
          const { followupForVersion } = await import('./express-delivery.mjs');
          await followupForVersion({ inst, version, log: (l) => journal(inst.main, `express : ${l}`) });
        } catch (e) { journal(inst.main, `express : vérification après coup impossible : ${e.message}`); }
      }
    } finally { try { fs.unlinkSync(lock); } catch { /* gone */ } }
    return;
  }
  console.error('usage: auto-release.mjs tags | rollout [--retry] | watch --version X.Y.Z  [--repo <dir>]');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
