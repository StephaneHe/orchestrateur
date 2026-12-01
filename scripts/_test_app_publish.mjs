// _test_app_publish.mjs — protects « the published APK of the companion app never lags its
// code » (0.236.0). User question of 2026-11-30: « quelle est la version de l'App
// Orchestrateur ? est-ce que le numéro est bien suivit sur l'affichage ? » — the code was at
// 1.17.1 (versionCode 48) while builds/orchestrateur/latest.apk, served by /downloads and
// /api/app-update, was still 1.15.1 (46): the 1.16.x / 1.17.x bumps were never built nor
// published, and the /downloads card showed v1.17.1 (read in the gradle).
//
// Protected, on shipped code (scripts/app-publish.mjs, auto-release.mjs, copy-build.mjs,
// downloads-registry.mjs), with APKs built in a temporary folder (tests/apk-fixture.mjs):
//   1. the lag verdict is decided by the versionCode;
//   2. ensurePublished builds the release commit in its own git copy (2026-12-01, user rule « quand
//      plusieurs process travaillent sur le même dossier, il faut une séparation faite par git » —
//      replaces 0.236.0's reuse of an APK found in the working copy, which may be half-built by
//      another build: scripts/_test_folder_isolation.mjs), publishes it (versioned copy +
//      latest.apk), never downgrades, and reports APK_BEHIND when the build fails or produces
//      another version;
//   3. an app release publishes (publishRelease, from the app repo's post-commit hook since
//      0.238.0, user decision of 2026-11-30: « la publication est déclenchée par les releases
//      de l'app, plus par les mises en prod du serveur ») and wakes the chef with APK_BEHIND
//      on failure; a server jump no longer builds nor publishes the APK;
//   4. copy-build.mjs refuses to replace the published APK by an older one, and --apk works;
//   5. the /downloads card shows the version of the APK served and the code's version
//      only when it is ahead;
//   6. APK_BEHIND is a registered failure code.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { buildApk } from '../tests/apk-fixture.mjs';
import * as AP from './app-publish.mjs';
import { gitSync } from './git-run.mjs';
import { cardVersion, createDownloadsRegistry } from './downloads-registry.mjs';
import { FAILURE_CODES } from './failure-codes.mjs';
import { readApkVersion } from './apk-version.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const ok = (c, l, d) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 600)}` : ''}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-app-publish-'));
const gradle = (name, code) => `android {\n    defaultConfig {\n        versionCode = ${code}\n        versionName = "${name}"\n    }\n    buildTypes { debug { versionNameSuffix = "-debug" } }\n}\n`;
function checkout(dir, name, code) {
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, AP.GRADLE_FILE), gradle(name, code));
  return dir;
}
// A git checkout of the app (a publication builds its release commit), its publication root apart.
function gitCheckout(dir, name, code) {
  checkout(dir, name, code);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'app/build\n');
  const g = (...a) => gitSync(['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf8' });
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'release');
  return dir;
}
function putApk(file, name, code) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildApk({ versionName: `${name}-debug`, versionCode: code }));
  return file;
}
const builtPath = (co) => path.join(co, AP.APK_OUTPUTS[0], 'app-debug.apk');

try {
  console.log('1. verdict by versionCode');
  ok(JSON.stringify(AP.gradleVersionOf(gradle('1.17.1', 48))) === '{"versionName":"1.17.1","versionCode":48}', 'gradle : versionName et versionCode lus (versionNameSuffix ignoré)');
  const lag = AP.apkLag({ code: { versionName: '1.17.1', versionCode: 48 }, published: { versionName: '1.15.1-debug', versionCode: 46 } });
  ok(lag.behind && /1\.15\.1 \(46\).*1\.17\.1 \(48\)/.test(lag.why), 'cas réel du 30/11 : 1.15.1 (46) publiée, code 1.17.1 (48) ⇒ en retard', lag);
  ok(!AP.apkLag({ code: { versionName: '1.17.1', versionCode: 48 }, published: { versionName: '1.17.1-debug', versionCode: 48 } }).behind, 'même versionCode ⇒ à jour');
  ok(AP.apkLag({ code: { versionName: '1.0.0', versionCode: 1 }, published: null }).behind, 'aucune APK publiée ⇒ en retard');

  console.log('2. ensurePublished');
  const co = gitCheckout(path.join(T, 'prod'), '1.17.1', 48);
  const coRoot = path.join(T, 'prod-root');
  putApk(AP.publishedApkPath(coRoot, 'orchestrateur'), '1.15.1', 46);
  ok(AP.appStatus({ checkout: co, root: coRoot }).behind, 'appStatus : 1.15.1 publiée sous un code 1.17.1 ⇒ en retard');
  let builds = 0;
  const fakeBuild = (name, code, okBuild = true) => (dir) => { builds++; if (okBuild) putApk(builtPath(dir), name, code); return { ok: okBuild, code: okBuild ? 0 : 1, tail: okBuild ? '' : 'BUILD FAILED' }; };
  // An old APK in the build output (the prod checkout's 2026-10-09 one): never reused.
  putApk(builtPath(co), '1.0.0', 30);
  let r = AP.ensurePublished({ checkout: co, root: coRoot, build: fakeBuild('1.17.1', 48), now: new Date('2026-11-30T12:00:00Z') });
  ok(r.status === 'published' && builds === 1 && r.built, 'APK construite absente à la bonne version ⇒ construction, puis publication', r);
  ok(readApkVersion(AP.publishedApkPath(coRoot, 'orchestrateur')).versionCode === 48, 'latest.apk porte désormais 48');
  ok(fs.existsSync(path.join(coRoot, 'builds', 'orchestrateur', 'orchestrateur-v1.17.1-2026-11-30T12-00-00.apk')), 'copie versionnée orchestrateur-v1.17.1-<date>.apk');
  r = AP.ensurePublished({ checkout: co, root: coRoot, build: fakeBuild('9.9.9', 99) });
  ok(r.status === 'up-to-date' && builds === 1, 'déjà à jour ⇒ ni construction ni publication', r);

  const co2 = gitCheckout(path.join(T, 'prod2'), '1.18.0', 49);
  const co2Root = path.join(T, 'prod2-root');
  putApk(AP.publishedApkPath(co2Root, 'orchestrateur'), '1.17.1', 48);
  putApk(builtPath(co2), '1.18.0', 49);
  const before2 = builds;
  r = AP.ensurePublished({ checkout: co2, root: co2Root, build: fakeBuild('1.18.0', 49) });
  ok(r.status === 'published' && r.built && builds === before2 + 1 && r.isolated && !r.isolated.startsWith(co2 + path.sep), 'APK au bon versionCode dans la copie de travail ⇒ jamais reprise : construite au commit dans sa propre copie (2026-12-01)', r);

  const co3 = gitCheckout(path.join(T, 'prod3'), '1.19.0', 50);
  const co3Root = path.join(T, 'prod3-root');
  putApk(AP.publishedApkPath(co3Root, 'orchestrateur'), '1.17.1', 48);
  r = AP.ensurePublished({ checkout: co3, root: co3Root, build: fakeBuild('x', 0, false) });
  ok(r.status === 'failed' && r.code === 'APK_BEHIND' && /construction en échec/.test(r.why), 'construction en échec ⇒ APK_BEHIND', r);
  r = AP.ensurePublished({ checkout: co3, root: co3Root, build: fakeBuild('1.18.9', 49) });
  ok(r.status === 'failed' && r.code === 'APK_BEHIND' && /pas en 50/.test(r.why), 'APK construite à une autre version ⇒ APK_BEHIND, rien publié', r);
  ok(readApkVersion(AP.publishedApkPath(co3Root, 'orchestrateur')).versionCode === 48, 'la publication précédente reste servie');
  const down = AP.publishApk({ apk: putApk(path.join(T, 'old.apk'), '1.0.0', 10), root: co3Root });
  ok(!down.ok && /rétrograder/.test(down.why), 'publishApk refuse de rétrograder', down);

  console.log('3. publication by an app release, never by a server jump');
  const notes = [], wakes = [];
  const notify = ({ text }) => { notes.push(text); return true; };
  const apkWake = async ({ text }) => { wakes.push(text); return 'b-1'; };
  r = await AP.publishRelease({ checkout: co, root: co, publish: () => ({ status: 'published', why: 'APK 1.17.1 (48) publiée' }), notify, apkWake });
  ok(r.status === 'published' && notes.length === 1 && /app 1\.17\.1 \(48\).*1\.17\.1 \(48\) publiée/.test(notes[0]) && !wakes.length, 'publiée ⇒ le chef en est informé, sans réveil', notes);
  r = await AP.publishRelease({ checkout: co, root: co, publish: () => ({ status: 'failed', code: 'APK_BEHIND', why: 'construction en échec' }), notify, apkWake });
  ok(r.woken === 'b-1' && wakes.length === 1 && /^\[app\] APK_BEHIND → app 1\.17\.1 \(48\)/.test(wakes[0]), 'échec ⇒ chef réveillé avec APK_BEHIND', wakes);
  r = await AP.publishRelease({ checkout: co, root: co, publish: () => { throw new Error('boom'); }, notify, apkWake });
  ok(r.code === 'APK_BEHIND' && wakes.length === 2, 'une exception devient APK_BEHIND, jamais une erreur', r);
  const before = notes.length + wakes.length;
  r = await AP.publishRelease({ checkout: co, root: co, publish: () => ({ status: 'up-to-date', why: 'à jour' }), notify, apkWake });
  ok(r.status === 'up-to-date' && notes.length + wakes.length === before, 'déjà à jour ⇒ rien à dire au chef');
  // The real default on a git checkout with an uncommitted tracked change: refused, the chef woken.
  const G = checkout(path.join(T, 'apprepo'), '1.17.1', 48);
  const git = (...a) => gitSync(['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: G, encoding: 'utf8' });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'init');
  ok(Array.isArray(AP.uncommittedAppChanges(G)) && AP.uncommittedAppChanges(G).length === 0, 'copie propre ⇒ aucun changement non commité');
  fs.appendFileSync(path.join(G, AP.GRADLE_FILE), '// wip\n');
  r = await AP.publishRelease({ checkout: G, root: G, notify, apkWake });
  ok(r.code === 'APK_BEHIND' && /non commité/.test(r.why) && !fs.existsSync(AP.publishedApkPath(G, 'orchestrateur')), 'copie de l\'app modifiée ⇒ rien construit ni publié, APK_BEHIND', r);
  // The app repo is the default checkout; the CLI knows the release command the app's hook calls.
  ok(AP.APP_REPO === path.resolve(process.env.ORCH_ANDROID_ROOT || 'I:\\Dev\\orchestrateur-android'), 'dépôt de l\'app par défaut : I:\\Dev\\orchestrateur-android (ORCH_ANDROID_ROOT)', AP.APP_REPO);
  ok(AP.GRADLE_FILE === path.join('app', 'build.gradle.kts') && AP.APK_OUTPUTS[0] === path.join('app', 'build', 'outputs', 'apk', 'debug'), 'gradle et sorties lus à la racine du dépôt de l\'app');
  const cliHelp = spawnSync(process.execPath, [path.join(HERE, 'app-publish.mjs')], { encoding: 'utf8', windowsHide: true });
  ok(cliHelp.status === 64 && /status\|publish\|release/.test(cliHelp.stderr), 'CLI : commande release disponible', cliHelp.stderr);
  const src = fs.readFileSync(path.join(HERE, 'auto-release.mjs'), 'utf8');
  ok(!/app-publish|publishAfterJump|ensurePublished/.test(src.replace(/^\/\/.*$/gm, '')), 'auto-release : un bond du serveur ne construit ni ne publie plus l\'APK');

  console.log('4. copy-build: no downgrade, --apk');
  const R = path.join(T, 'root');
  putApk(path.join(R, 'builds', 'Demo', 'latest.apk'), '1.17.1', 48);
  const DEV = path.join(T, 'dev');
  putApk(path.join(DEV, 'Demo', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'), '1.0.0', 30);
  fs.writeFileSync(path.join(R, 'downloads.json'), JSON.stringify({ apps: [{ name: 'Demo' }], docs: [] }));
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: R, ORCH_DEV_ROOT_FOR_TESTS: DEV };
  let cb = spawnSync(process.execPath, [path.join(HERE, 'copy-build.mjs'), 'Demo'], { env, encoding: 'utf8', windowsHide: true });
  ok(cb.status === 2 && /older than the published/.test(cb.stderr), 'APK plus ancienne que la publiée ⇒ refus (exit 2)', cb.stderr);
  ok(readApkVersion(path.join(R, 'builds', 'Demo', 'latest.apk')).versionCode === 48, 'la publiée reste en 48');
  const newer = putApk(path.join(T, 'elsewhere', 'app-debug.apk'), '1.18.0', 49);
  cb = spawnSync(process.execPath, [path.join(HERE, 'copy-build.mjs'), 'Demo', '--apk', newer], { env, encoding: 'utf8', windowsHide: true });
  ok(cb.status === 0 && readApkVersion(path.join(R, 'builds', 'Demo', 'latest.apk')).versionCode === 49, '--apk <fichier> : cette APK est publiée', cb.stderr);

  console.log('5. /downloads card');
  let v = cardVersion({ codeVersion: '1.17.1', apk: { ok: true, versionName: '1.15.1-debug', versionCode: 46 } });
  ok(v.version === '1.15.1' && v.behind === '1.17.1', 'cas réel : la carte montre v1.15.1 (servie) et le code en 1.17.1', v);
  v = cardVersion({ codeVersion: '1.17.1', apk: { ok: true, versionName: '1.17.1-debug', versionCode: 48 } });
  ok(v.version === '1.17.1' && v.behind === null, 'à jour : v1.17.1, aucun retard', v);
  v = cardVersion({ codeVersion: '2.0.0', apk: null });
  ok(v.version === '2.0.0' && v.behind === null, 'aucune APK : version du code (carte « APK pas encore publié »)', v);
  const B = path.join(T, 'reg');
  putApk(path.join(B, 'builds', 'orchestrateur', 'latest.apk'), '1.15.1', 46);
  fs.writeFileSync(path.join(B, 'downloads.json'), JSON.stringify({ apps: [{ name: 'orchestrateur', version: { file: path.join(co3, AP.GRADLE_FILE) } }], docs: [] }));
  const e = createDownloadsRegistry({ file: path.join(B, 'downloads.json'), buildsDir: path.join(B, 'builds') }).entries()[0];
  ok(e.version === '1.15.1' && e.behind === '1.19.0' && e.codeVersion === '1.19.0', 'registre : version de l\'APK servie, retard du code signalé', e);
  const server = fs.readFileSync(path.join(HERE, '..', 'server.js'), 'utf8');
  ok(/e\.behind \? `[^`]*app-behind[^`]*APK pas encore publiée/.test(server), 'server.js : la carte affiche le retard (« APK pas encore publiée »)');

  console.log('6. failure code');
  ok(FAILURE_CODES.APK_BEHIND && FAILURE_CODES.APK_BEHIND.decider === 'chef', 'APK_BEHIND enregistré (décide : chef)', FAILURE_CODES.APK_BEHIND);
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(fail ? `\n${fail} échec(s)` : '\nOK');
process.exit(fail ? 1 : 0);
