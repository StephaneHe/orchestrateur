#!/usr/bin/env node
// ============================================================================
// scripts/app-publish.mjs — the published APK never lags the app's code (0.236.0)
// ============================================================================
//
// Incident (2026-11-30): the companion app's code was at 1.17.1 (versionCode 48)
// in dev and in prod, but builds/orchestrateur/latest.apk — what /downloads and
// /api/app-update serve — was still 1.15.1 (46) of 2026-11-21: the 1.16.x and
// 1.17.x bumps were delivered and never built nor published, and nothing said so.
//
// Rule, applied by the code: every released versionCode bump is built and
// published; when the APK cannot be built or published the chef is woken with the
// code APK_BEHIND. /downloads shows the version of the APK actually served and the
// lag (downloads-registry.mjs).
//
// 0.238.0 — the app has its own repository (user decision of 2026-11-30, « oui »):
// I:\Dev\orchestrateur-android (ORCH_ANDROID_ROOT), gradle project at its root. The
// publication follows the APP's releases, no longer the server's jumps: the app repo's
// post-commit hook (tools/release-hook.mjs there) runs `release` on the serving
// orchestrator, detached through bg.mjs, after a commit that raises versionCode.
//
// Usage:
//   node scripts/app-publish.mjs status  [--checkout <app repo>] [--root <dir>] [--app <name>]   exit 1 when behind
//   node scripts/app-publish.mjs publish [--checkout <app repo>] [--root <dir>] [--app <name>] [--apk <file>] [--no-build]
//   node scripts/app-publish.mjs release [--checkout <app repo>] [--root <dir>]   publish + tell the chef (APK_BEHIND wakes it)
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { readApkVersion } from './apk-version.mjs';
import { renameRetry } from './atomic-file.mjs';
import { gitSync } from './git-run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The companion app's own repository (0.238.0). */
export const APP_REPO = path.resolve(process.env.ORCH_ANDROID_ROOT || 'I:\\Dev\\orchestrateur-android');
export const GRADLE_FILE = path.join('app', 'build.gradle.kts');
export const APK_OUTPUTS = Object.freeze([
  path.join('app', 'build', 'outputs', 'apk', 'debug'),
  path.join('app', 'build', 'outputs', 'apk', 'release'),
]);
/** Marker the app repo's release hook looks for before calling `release` (older servers lack it). */
export const RELEASE_COMMAND = 'release';
export const BUILD_TIMEOUT_MS = 30 * 60_000;

/** {versionName, versionCode} of a build.gradle(.kts) text, or null. */
export function gradleVersionOf(text) {
  const name = /versionName(?![A-Za-z])\s*=?\s*["']([^"']+)["']/.exec(String(text || ''))?.[1];
  const code = /versionCode\s*=?\s*(\d+)/.exec(String(text || ''))?.[1];
  return name && code ? { versionName: name, versionCode: Number(code) } : null;
}

/** A version name without its build-type suffix (« 1.17.1-debug » → « 1.17.1 »). */
export const baseVersionName = (n) => String(n || '').replace(/-(debug|release)$/i, '');

/**
 * Pure verdict: is the published APK behind the code? The versionCode decides
 * (it is what the app's update check compares, 0.183.0).
 * → { behind, why }
 */
export function apkLag({ code, published }) {
  if (!code) return { behind: false, why: 'version du code illisible' };
  if (!published) return { behind: true, why: `aucune APK publiée, code en ${code.versionName} (${code.versionCode})` };
  if (!Number.isInteger(published.versionCode)) return { behind: true, why: `version de l'APK publiée illisible, code en ${code.versionName} (${code.versionCode})` };
  if (published.versionCode < code.versionCode) {
    return { behind: true, why: `APK publiée ${baseVersionName(published.versionName)} (${published.versionCode}) en retard sur le code ${code.versionName} (${code.versionCode})` };
  }
  return { behind: false, why: `APK publiée ${baseVersionName(published.versionName)} (${published.versionCode}) à jour` };
}

const safeApkVersion = (file) => { try { return readApkVersion(file); } catch { return null; } };

/** Version of the app's code in a checkout, or null. */
export function codeVersion(checkout) {
  try { return gradleVersionOf(fs.readFileSync(path.join(checkout, GRADLE_FILE), 'utf8')); } catch { return null; }
}

export const publishedApkPath = (root, app) => path.join(root, 'builds', app, 'latest.apk');

/** Code version, published version and verdict for one checkout and one publication root. */
export function appStatus({ checkout = APP_REPO, root = ROOT, app = 'orchestrateur' } = {}) {
  const code = codeVersion(checkout);
  const file = publishedApkPath(root, app);
  const published = fs.existsSync(file) ? safeApkVersion(file) || { versionName: null, versionCode: null } : null;
  return { app, checkout, root, code, published, ...apkLag({ code, published }) };
}

/** Newest APK built in a checkout, with its version, or null. */
export function builtApk(checkout) {
  const found = APK_OUTPUTS.flatMap((rel) => {
    const dir = path.join(checkout, rel);
    try {
      return fs.readdirSync(dir).filter(f => f.endsWith('.apk')).map(f => path.join(dir, f));
    } catch { return []; }
  }).map(file => ({ file, mtime: fs.statSync(file).mtimeMs, version: safeApkVersion(file) }))
    .filter(a => a.version)
    .sort((a, b) => b.version.versionCode - a.version.versionCode || b.mtime - a.mtime);
  return found[0] ? { file: found[0].file, ...found[0].version } : null;
}

/** Runs `gradlew assembleDebug` at the root of the app repository. Fixed argv, no user input. */
export function runGradle(checkout, { timeoutMs = BUILD_TIMEOUT_MS, logFile = null } = {}) {
  const cwd = checkout;
  // A .bat cannot be spawned without a shell (Node ≥ 20 refuses it): cmd.exe /c with fixed arguments.
  const r = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/c', 'gradlew.bat', 'assembleDebug', '--console=plain'], { cwd, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 })
    : spawnSync('./gradlew', ['assembleDebug', '--console=plain'], { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (logFile) { try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, out); } catch { /* log only */ } }
  return { ok: r.status === 0, code: r.status, error: r.error?.message || null, tail: out.slice(-1500) };
}

const stampOf = (d) => d.toISOString().replace(/[:.]/g, '-').slice(0, 19);

/**
 * Copies one APK to builds/<app>/: a versioned copy, then latest.apk replaced by rename
 * (the server may be serving it). Refuses a downgrade of the published APK.
 */
export function publishApk({ apk, root = ROOT, app = 'orchestrateur', now = new Date() }) {
  const version = safeApkVersion(apk);
  if (!version) return { ok: false, why: `APK illisible : ${apk}` };
  const latest = publishedApkPath(root, app);
  const current = fs.existsSync(latest) ? safeApkVersion(latest) : null;
  if (current && Number.isInteger(current.versionCode) && version.versionCode < current.versionCode) {
    return { ok: false, why: `refus de rétrograder : ${apk} est ${version.versionName} (${version.versionCode}), l'APK publiée est ${current.versionName} (${current.versionCode})` };
  }
  const dir = path.dirname(latest);
  fs.mkdirSync(dir, { recursive: true });
  const versioned = path.join(dir, `${app}-v${baseVersionName(version.versionName)}-${stampOf(now)}.apk`);
  fs.copyFileSync(apk, versioned);
  const tmp = `${latest}.tmp-${process.pid}`;
  fs.copyFileSync(apk, tmp);
  renameRetry(tmp, latest);
  return { ok: true, version, versioned, latest };
}

/**
 * Makes the published APK match the checkout's code: nothing when it already does;
 * otherwise reuses an APK already built at that exact versionCode, or builds one,
 * then publishes it. `build` is injected by the tests.
 * → { status: 'up-to-date'|'published'|'failed', code?: 'APK_BEHIND', why, ... }
 */
export function ensurePublished({ checkout = APP_REPO, root = ROOT, app = 'orchestrateur', build = runGradle, noBuild = false, logFile = null, now = new Date() } = {}) {
  const st = appStatus({ checkout, root, app });
  if (!st.code) return { status: 'failed', code: 'APK_BEHIND', why: `version du code illisible (${path.join(checkout, GRADLE_FILE)})` };
  if (!st.behind) return { status: 'up-to-date', why: st.why, version: st.code };
  const matches = (b) => b && b.versionCode === st.code.versionCode;
  let built = builtApk(checkout);
  let gradle = null;
  if (!matches(built)) {
    if (noBuild) return { status: 'failed', code: 'APK_BEHIND', why: `${st.why} ; aucune APK construite en ${st.code.versionCode} et construction désactivée` };
    gradle = build(checkout, { logFile });
    built = builtApk(checkout);
    if (!gradle.ok || !matches(built)) {
      const what = gradle.ok ? `l'APK construite est en ${built ? built.versionCode : '?'}, pas en ${st.code.versionCode}` : `construction en échec (code ${gradle.code ?? '?'}${gradle.error ? `, ${gradle.error}` : ''})`;
      return { status: 'failed', code: 'APK_BEHIND', why: `${st.why} ; ${what}`, tail: gradle.tail || '' };
    }
  }
  const p = publishApk({ apk: built.file, root, app, now });
  if (!p.ok) return { status: 'failed', code: 'APK_BEHIND', why: `${st.why} ; ${p.why}` };
  return { status: 'published', why: `APK ${baseVersionName(p.version.versionName)} (${p.version.versionCode}) publiée`, built: !!gradle, ...p };
}

/** Tracked files changed in the app repo (an APK built there would carry them), or null when git cannot tell. */
export function uncommittedAppChanges(checkout) {
  const r = gitSync(['status', '--porcelain', '--untracked-files=no'], { cwd: checkout, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return String(r.stdout || '').split('\n').map(l => l.trim()).filter(Boolean);
}

/** The chef's line about a publication outcome. */
export function apkNotice(r, { release = '' } = {}) {
  if (r.status === 'published') return `[app] ${release ? `${release} : ` : ''}${r.why} sur /downloads (latest.apk), proposée par la vérification de mise à jour de l'app.`;
  return `[app] APK_BEHIND → ${release ? `${release} : ` : ''}${r.why}. Remède : construire puis publier (node I:\\orchestrateur\\scripts\\app-publish.mjs release).${r.tail ? `\n\nFin de la sortie de Gradle :\n${String(r.tail).slice(-600)}` : ''}`;
}

/** A line for the chef through the serving orchestrator's notify.mjs. */
export function defaultNotify({ root, text }) {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'notify.mjs'), 'chef', text, '--source', 'app-publish'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return r.status === 0;
}

/** APK_BEHIND wakes the chef: an end notice « échoué » in the serving register, once per release. → entry id or null. */
export async function defaultApkWake({ root, checkout, release, text }) {
  try {
    const { registerProcess, closeProcess, projectForDir } = await import('./bg-processes.mjs');
    const key = `apk-behind:${release}`;
    const e = registerProcess(root, { kind: 'auto-release', project: projectForDir(root, checkout, path.basename(checkout)), label: `APK de l'app non publiée pour ${release}`, ref: release, pid: process.pid, chefWakeKey: key });
    const c = closeProcess(root, e.id, { outcome: 'failed', cause: `APK_BEHIND : l'APK publiée de l'app reste en retard sur la release ${release}`,
      next: 'construire puis publier : node I:\\orchestrateur\\scripts\\app-publish.mjs release', details: text, chefWakeKey: key }, { by: 'app-publish' });
    return c?.state === 'closed' ? e.id : null;
  } catch { return null; }
}

/**
 * 0.238.0 — publication of an app release (called by the app repo's post-commit hook through
 * bg.mjs, or by hand). Published → the chef is told; failure → APK_BEHIND wakes the chef (a
 * notification when the register cannot be written). Never throws.
 * → the ensurePublished result plus `woken`, or { status: 'failed', code: 'APK_BEHIND', … }.
 */
export async function publishRelease({ checkout = APP_REPO, root = ROOT, publish = null, notify = defaultNotify, apkWake = defaultApkWake, log = () => {} } = {}) {
  const code = codeVersion(checkout);
  const release = code ? `app ${code.versionName} (${code.versionCode})` : 'app';
  let r;
  try {
    const dirty = publish ? [] : uncommittedAppChanges(checkout);
    if (dirty && dirty.length) r = { status: 'failed', code: 'APK_BEHIND', why: `copie de l'app modifiée (${dirty.length} fichier(s) suivi(s) non commité(s), ex. ${dirty[0]}) : une APK construite là ne serait pas la release` };
    else r = publish ? publish({ checkout, root }) : ensurePublished({ checkout, root, logFile: path.join(root, 'logs', 'app-publish', 'orchestrateur-gradle.log') });
  } catch (e) { r = { status: 'failed', code: 'APK_BEHIND', why: e.message }; }
  if (r.status === 'up-to-date') { log(`${release} : APK déjà à jour (${r.why})`); return r; }
  const text = apkNotice(r, { release });
  if (r.status === 'published') { log(`${release} : ${r.why}`); notify({ root, text }); return r; }
  const woken = await apkWake({ root, checkout, release, text });
  log(`${release} : APK_BEHIND — ${r.why} — ${woken ? `chef réveillé (${woken})` : (notify({ root, text }) ? 'chef prévenu par notification' : 'chef non prévenu')}`);
  return { ...r, woken };
}

async function cli() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null; };
  const checkout = path.resolve(opt('--checkout') || APP_REPO);
  const root = path.resolve(opt('--root') || ROOT);
  const app = opt('--app') || 'orchestrateur';
  if (cmd === 'status') {
    const s = appStatus({ checkout, root, app });
    console.log(JSON.stringify(s, null, 2));
    process.exit(s.behind ? 1 : 0);
  }
  if (cmd === 'publish') {
    const apk = opt('--apk');
    const r = apk ? publishApk({ apk: path.resolve(apk), root, app })
      : ensurePublished({ checkout, root, app, noBuild: rest.includes('--no-build'), logFile: path.join(root, 'logs', 'app-publish', `${app}-gradle.log`) });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok === false || r.status === 'failed' ? 1 : 0);
  }
  if (cmd === RELEASE_COMMAND) {
    const r = await publishRelease({ checkout, root, log: (l) => console.error(`[app-publish] ${l}`) });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.status === 'failed' ? 1 : 0);
  }
  console.error('usage: app-publish.mjs status|publish|release [--checkout <app repo>] [--root <dir>] [--app <name>] [--apk <file>] [--no-build]');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli();
