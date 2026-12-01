#!/usr/bin/env node
/**
 * copy-build.mjs — chef post-build hook
 *
 * Copies the latest debug APK from a project's build output into
 * I:\orchestrateur\builds\<project>\ so the Orchestre Android app
 * can download it via SFTP.
 *
 * Usage:
 *   node copy-build.mjs <projectName> [--apk <file>]
 *
 * Refuses (exit 2) an APK whose versionCode is below the published one.
 *
 * APK search paths (tried in order):
 *   I:\Dev\<project>\android\app\build\outputs\apk\debug\*.apk   (projects with android/ subdir, e.g. BookHaven)
 *   I:\Dev\<project>\android\app\build\outputs\apk\release\*.apk
 *   I:\Dev\<project>\app\build\outputs\apk\debug\*.apk            (standard Android projects)
 *   I:\Dev\<project>\app\build\outputs\apk\release\*.apk
 *   orchestrateur (the companion app): never read from its working copy — built at its release
 *   commit in its own git copy by app-publish.mjs (2026-12-01). Other projects: read under the
 *   folder lock (folder-lock.mjs), never while a build or test launched by the orchestrator runs there.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerDownloadApp } from './downloads-register.mjs';
import { readApkVersion } from './apk-version.mjs';
import { ensurePublished } from './app-publish.mjs';
import { takeFolderSync, holderText } from './folder-lock.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Test roots only (never set in prod): orchestrator root and projects root.
const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.join(__dirname, '..');
const DEV_ROOT = process.env.ORCH_DEV_ROOT_FOR_TESTS || 'I:\\Dev';
const BUILDS_ROOT = path.join(ROOT, 'builds');

const project = process.argv[2];
if (!project) {
  console.error('Usage: node copy-build.mjs <projectName>');
  process.exit(1);
}

// Search paths for APK
const searchPaths = project === 'orchestrateur'
  ? [] // built by app-publish.mjs in its own copy, never read here (see below)
  : [
    path.join(DEV_ROOT, project, 'android', 'app', 'build', 'outputs', 'apk', 'debug'),
    path.join(DEV_ROOT, project, 'android', 'app', 'build', 'outputs', 'apk', 'release'),
    path.join(DEV_ROOT, project, 'app', 'build', 'outputs', 'apk', 'debug'),
    path.join(DEV_ROOT, project, 'app', 'build', 'outputs', 'apk', 'release'),
  ];

function findLatestApk(dir) {
  if (!fs.existsSync(dir)) return null;
  const apks = fs.readdirSync(dir)
    .filter(f => f.endsWith('.apk'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(dir, f)).mtime }))
    .sort((a, b) => b.mtime - a.mtime);
  return apks.length ? path.join(dir, apks[0].name) : null;
}

// --apk <file>: publish that APK (0.236.0, e.g. one built in another checkout).
const apkOpt = process.argv.indexOf('--apk');
let apkSrc = apkOpt > 0 && process.argv[apkOpt + 1] ? path.resolve(process.argv[apkOpt + 1]) : null;
if (apkSrc && !fs.existsSync(apkSrc)) { console.error(`[copy-build] APK not found: ${apkSrc}`); process.exit(1); }

// 2026-12-01 (user rule « quand plusieurs process travaillent sur le même dossier, il faut une
// séparation faite par git. ça ne doit pas se reproduire ») — the companion app's APK is never
// taken from its working copy (APK 1.18.0, half-built by concurrent builds there): it is built at
// the release commit in its own git copy by app-publish.mjs.
if (project === 'orchestrateur' && !apkSrc) {
  const r = ensurePublished({ root: ROOT, logFile: path.join(ROOT, 'logs', 'app-publish', 'orchestrateur-gradle.log') });
  console[r.status === 'failed' ? 'error' : 'log'](`[copy-build] orchestrateur : ${r.status} — ${r.why}`);
  process.exit(r.status === 'failed' ? 1 : 0);
}
// Any other project: its build outputs are read while no other process launched by the
// orchestrator works in its folder (a build or a test command there may be writing them).
const projectDir = path.join(DEV_ROOT, project);
let folderLock = null;
if (!apkSrc && fs.existsSync(projectDir)) {
  try {
    folderLock = takeFolderSync({ dir: projectDir, who: `copy-build ${project}`, kind: 'publication', timeoutMs: 30 * 60_000,
      onWait: (t) => console.log(`[copy-build] ${t}`) });
  } catch (e) {
    console.error(`[copy-build] ${e.code === 'FOLDER_BUSY' ? `refused: ${project}'s folder is busy (${holderText(e.holder)}), its APK may be half-built` : e.message}`);
    process.exit(3);
  }
  process.on('exit', () => folderLock?.release());
}
for (const dir of apkSrc ? [] : searchPaths) {
  apkSrc = findLatestApk(dir);
  if (apkSrc) break;
}

if (!apkSrc) {
  console.error(`[copy-build] No APK found for project "${project}" in:\n` +
    searchPaths.map(p => `  ${p}`).join('\n'));
  process.exit(1);
}

const destDir = path.join(BUILDS_ROOT, project);
// Never a downgrade (2026-11-30: the prod checkout's own build output was a 1.x APK of
// 2026-10-09 while 1.15.1 was published): an older versionCode than the published one is refused.
const versionOf = (f) => { try { return readApkVersion(f); } catch { return null; } };
const srcVersion = versionOf(apkSrc);
const pubVersion = fs.existsSync(path.join(destDir, 'latest.apk')) ? versionOf(path.join(destDir, 'latest.apk')) : null;
if (srcVersion && pubVersion && srcVersion.packageName === pubVersion.packageName && srcVersion.versionCode < pubVersion.versionCode) {
  console.error(`[copy-build] refused: ${apkSrc} is ${srcVersion.versionName} (${srcVersion.versionCode}), older than the published ${pubVersion.versionName} (${pubVersion.versionCode}). Build the current version first${project === 'orchestrateur' ? ' (node scripts/app-publish.mjs release)' : ''}.`);
  process.exit(2);
}
fs.mkdirSync(destDir, { recursive: true });

// Destination: timestamped copy + latest.apk symlink/copy
const now = new Date();
const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
const destVersioned = path.join(destDir, `${stamp}.apk`);
const destLatest = path.join(destDir, 'latest.apk');

fs.copyFileSync(apkSrc, destVersioned);
fs.copyFileSync(apkSrc, destLatest);

const sizeMB = (fs.statSync(apkSrc).size / (1024 * 1024)).toFixed(1);
console.log(`[copy-build] ${project}: ${path.basename(apkSrc)} (${sizeMB} MB)`);
console.log(`  → ${destVersioned}`);
console.log(`  → ${destLatest} (latest)`);

// A published APK must have its /downloads card (PitchRoll, 2026-10-31: 404).
if (project !== 'orchestrateur') {
  try {
    const r = registerDownloadApp(ROOT, { name: project, dir: path.join(DEV_ROOT, project) });
    if (r.status === 'added') console.log(`  → ${path.basename(r.file)}: entry "${project}" added (${r.entry.version.file})`);
    else if (r.status === 'invalid') console.warn(`[copy-build] downloads.json not updated: ${r.why}`);
  } catch (e) {
    console.warn(`[copy-build] downloads.json not updated: ${e.message}`);
  }
}
