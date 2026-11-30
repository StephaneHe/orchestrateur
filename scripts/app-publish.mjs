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
// Rule, applied by the code: every delivered versionCode bump is built and
// published. The automatic rollout (auto-release.mjs) calls ensurePublished on
// the production checkout right after the jump; when the APK cannot be built or
// published the chef is woken with the code APK_BEHIND. /downloads shows the
// version of the APK actually served and the lag (downloads-registry.mjs).
//
// Usage:
//   node scripts/app-publish.mjs status  [--checkout <dir>] [--root <dir>] [--app <name>]   exit 1 when behind
//   node scripts/app-publish.mjs publish [--checkout <dir>] [--root <dir>] [--app <name>] [--apk <file>] [--no-build]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { readApkVersion } from './apk-version.mjs';
import { renameRetry } from './atomic-file.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GRADLE_FILE = path.join('android', 'app', 'build.gradle.kts');
export const APK_OUTPUTS = Object.freeze([
  path.join('android', 'app', 'build', 'outputs', 'apk', 'debug'),
  path.join('android', 'app', 'build', 'outputs', 'apk', 'release'),
]);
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
export function appStatus({ checkout = ROOT, root = ROOT, app = 'orchestrateur' } = {}) {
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

/** Runs `gradlew assembleDebug` in the checkout's android/ folder. Fixed argv, no user input. */
export function runGradle(checkout, { timeoutMs = BUILD_TIMEOUT_MS, logFile = null } = {}) {
  const cwd = path.join(checkout, 'android');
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
export function ensurePublished({ checkout = ROOT, root = ROOT, app = 'orchestrateur', build = runGradle, noBuild = false, logFile = null, now = new Date() } = {}) {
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

function cli() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null; };
  const checkout = path.resolve(opt('--checkout') || ROOT);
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
  console.error('usage: app-publish.mjs status|publish [--checkout <dir>] [--root <dir>] [--app <name>] [--apk <file>] [--no-build]');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli();
