// _test_folder_isolation.mjs — protects « two processes launched by the orchestrator never
// work in the same folder » (user rule of 2026-12-01: « quand plusieurs process travaillent sur
// le même dossier, il faut une séparation faite par git. ça ne doit pas se reproduire »).
// Incident: APK 1.18.0 of the companion app was published without most of its classes — the
// publication build (app-publish.mjs, a detached task), a musician's build and the pipeline's
// test command ran at the same time in the same checkout (post-mortem
// p-20261201T082639-aaf5b1 of orchestrateur-android).
//
// Protected, on shipped code (folder-lock.mjs, isolated-copy.mjs, suite-lock.mjs, bg-task.mjs,
// bg-processes.mjs, app-publish.mjs, copy-build.mjs, pipeline-engine.mjs), with REAL concurrent
// processes on a temporary git repository:
//   1. the folder lock: taken, refused to a second process, inherited by descendants, taken
//      over from a dead holder, a wait past its deadline names the holder (FOLDER_BUSY);
//   2. the race of the incident is real without the rule: two "builds" started together in the
//      same folder overlap and corrupt each other's output (control);
//   3. a test command (lockedSuiteRun: engine, verify-job) and a detached task (bg-task.mjs)
//      started together on the same folder never overlap, in both orders, and each output is
//      complete;
//   4. a detached task started with --isolate works in its own git copy of the current content
//      (uncommitted change included), never in the folder, and the copy is removed;
//   5. the publication of an APK always builds at the release commit in its own git copy, never
//      publishes an APK of the working copy (even at the right versionCode), the copy is removed;
//      a publication started before the release commit publishes nothing new; copy-build of the
//      app never reads the working copy;
//   6. a detached process never inherits the folders its launcher holds; every command of a
//      pipeline run holds its folder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import * as FL from './folder-lock.mjs';
import { createIsolatedCopy } from './isolated-copy.mjs';
import * as AP from './app-publish.mjs';
import { detachedEnv } from './bg-processes.mjs';
import { gitSync } from './git-run.mjs';
import { buildApk } from '../tests/apk-fixture.mjs';
import { readApkVersion } from './apk-version.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const ok = (c, l, d) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 800)}` : ''}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-folder-iso-'));
const LOCKS = path.join(T, 'locks');
const SUITE_LOCKS = path.join(T, 'suite-locks');
const childEnv = { ...process.env, ORCH_FOLDER_LOCK_DIR: LOCKS, ORCH_SUITE_LOCK_DIR: SUITE_LOCKS };
for (const k of ['ORCH_FOLDER_LOCK_HELD', 'ORCH_SUITE_LOCK_HELD', 'ORCH_BG_REPORT', 'ORCH_BG_PARENT']) delete childEnv[k];

const git = (cwd, ...a) => gitSync(['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });
function repo(name, files) {
  const dir = path.join(T, name);
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const worktrees = (dir) => git(dir, 'worktree', 'list', '--porcelain').stdout.split('\n').filter(l => l.startsWith('worktree ')).length;

// A fake build: empties out/, writes N "classes" slowly, then "dexes" (counts what it finds).
// Two of them in the same folder at once delete each other's classes: the incident, in small.
const BUILD = path.join(T, 'fake-build.mjs');
fs.writeFileSync(BUILD, `import fs from 'node:fs';
const [name, events] = process.argv.slice(2);
const log = (w) => fs.appendFileSync(events, JSON.stringify({ name, w, t: Date.now(), cwd: process.cwd() }) + '\\n');
log('start');
fs.rmSync('out', { recursive: true, force: true }); fs.mkdirSync('out', { recursive: true });
for (let i = 0; i < 25; i++) { fs.writeFileSync('out/C' + i + '.class', name); await new Promise(r => setTimeout(r, 30)); }
const found = fs.readdirSync('out').filter(f => fs.readFileSync('out/' + f, 'utf8') === name).length;
log('end'); fs.appendFileSync(events, JSON.stringify({ name, w: 'dex', classes: found }) + '\\n');
`);
const readEvents = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const span = (ev, name) => ({ start: ev.find(e => e.name === name && e.w === 'start')?.t, end: ev.find(e => e.name === name && e.w === 'end')?.t, classes: ev.find(e => e.name === name && e.w === 'dex')?.classes, cwd: ev.find(e => e.name === name && e.w === 'start')?.cwd });
const overlap = (a, b) => a.start < b.end && b.start < a.end;
const waitFor = async (pred, ms = 30_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(100); } return false; };
const exited = (c) => new Promise(r => { if (c.exitCode !== null) r(c.exitCode); else c.on('exit', (code) => r(code)); });

// A test command under the suite lock (what the engine and verify-job run), in a child process.
function suiteRunner(cwd, name, events) {
  const code = `import { lockedSuiteRun } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'suite-lock.mjs')).href)};
import { spawnSync } from 'node:child_process';
const r = lockedSuiteRun({ root: ${JSON.stringify(T)}, cwd: ${JSON.stringify(cwd)}, who: 'commande de test ${name}', key: '${name}', full: false },
  ({ heldEnv }) => spawnSync(process.execPath, [${JSON.stringify(BUILD)}, '${name}', ${JSON.stringify(events)}], { cwd: ${JSON.stringify(cwd)}, env: { ...process.env, ...heldEnv }, stdio: 'inherit' }).status);
process.exit(r ?? 1);`;
  return spawn(process.execPath, ['--input-type=module', '-e', code], { env: childEnv, stdio: 'ignore', windowsHide: true });
}
// A musician's detached task, through the real supervisor script.
function bgTask(cwd, name, events, { isolate = false, root = path.join(T, 'orch') } = {}) {
  return spawn(process.execPath, [path.join(HERE, 'bg-task.mjs'), '--cwd', cwd, ...(isolate ? ['--isolate'] : []), '--', process.execPath, BUILD, name, events],
    { env: { ...childEnv, ORCH_BG_ROOT: root, ORCH_BG_ID: `b-test-${name}` }, stdio: 'ignore', windowsHide: true });
}

try {
  console.log('1. the folder lock');
  const R = repo('r1', { 'a.txt': 'a\n' });
  const sub = path.join(R, 'deep', 'er'); fs.mkdirSync(sub, { recursive: true });
  ok(path.resolve(FL.folderOf(sub)).toLowerCase() === path.resolve(R).toLowerCase(), 'le dossier d’un sous-dossier est la racine de sa copie git');
  const a = FL.tryTakeFolder({ dir: R, who: 'A', kind: 'test', lockDir: LOCKS, env: {} });
  ok(a.ok && !a.held, 'premier processus : dossier pris');
  const b = FL.tryTakeFolder({ dir: sub, who: 'B', kind: 'test', lockDir: LOCKS, env: {} });
  ok(!b.ok && b.holder?.who === 'A', 'second processus sur le même dossier : refusé, le détenteur est nommé', b);
  const h = FL.tryTakeFolder({ dir: R, who: 'enfant', lockDir: LOCKS, env: FL.envWithHeld({}, a.key) });
  ok(h.ok && h.held, 'un descendant du détenteur (ORCH_FOLDER_LOCK_HELD) n’attend jamais son ancêtre');
  let err = null;
  try { FL.takeFolderSync({ dir: R, who: 'C', lockDir: LOCKS, env: {}, pollMs: 50, timeoutMs: 300 }); } catch (e) { err = e; }
  ok(err?.code === 'FOLDER_BUSY' && /occupé par A/.test(err.message), 'attente au-delà du délai : FOLDER_BUSY, détenteur nommé', err?.message);
  a.release();
  ok(!FL.folderHolder(R, { lockDir: LOCKS }), 'libéré à la fin');
  fs.mkdirSync(LOCKS, { recursive: true });
  fs.writeFileSync(FL.lockFileOf(LOCKS, FL.folderKey(R)), JSON.stringify({ pid: 999999, who: 'mort', since: new Date().toISOString() }));
  const d = FL.tryTakeFolder({ dir: R, who: 'D', lockDir: LOCKS, env: {} });
  ok(d.ok, 'détenteur mort : verrou repris, rien n’est tué', d);
  d.release();
  const env0 = { A: '1' };
  const env1 = FL.envWithHeld(env0, 'k1');
  ok(env0.ORCH_FOLDER_LOCK_HELD === undefined && FL.heldKeys(FL.envWithHeld(env1, 'k2')).join() === 'k1,k2', 'envWithHeld ne modifie jamais son argument');

  console.log('2. the race of the incident, without the rule (control)');
  const R2 = repo('r2', { 'a.txt': 'a\n' });
  const ev2 = path.join(T, 'ev2.jsonl');
  // The damage takes two forms: a build loses classes, or (Windows) it dies writing into the out/
  // the other one is deleting (EPERM/ENOENT) — its exit time then stands for its missing 'end'.
  const raw = ['X', 'Y'].map(n => {
    const c = spawn(process.execPath, [BUILD, n, ev2], { cwd: R2, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const err = [];
    c.stderr.on('data', (d) => err.push(d));
    return exited(c).then((code) => ({ code, at: Date.now(), err: Buffer.concat(err).toString().trim().split('\n').slice(0, 2).join(' | ') }));
  });
  const [cx, cy] = await Promise.all(raw);
  const e2 = readEvents(ev2);
  const runOf = (name, c) => { const s = span(e2, name); return { ...s, end: s.end ?? c.at, code: c.code, crashed: c.code !== 0, err: c.code !== 0 ? c.err : undefined }; };
  const x = runOf('X', cx), y = runOf('Y', cy);
  const damaged = [x, y].some(b => (b.crashed && /EPERM|ENOENT|EBUSY|ENOTEMPTY|EACCES/.test(b.err)) || b.classes < 25);
  ok(x.start && y.start && overlap(x, y) && damaged, 'deux builds lancés ensemble sans verrou se chevauchent et l’un perd des classes ou plante (cas réel de l’APK 1.18.0)', { x, y });

  console.log('3. a test command and a detached task on the same folder never overlap');
  for (const order of [['test', 'tâche'], ['tâche', 'test']]) {
    const R3 = repo(`r3-${order[0]}`, { 'a.txt': 'a\n' });
    const ev = path.join(T, `ev3-${order[0]}.jsonl`);
    const start = (who) => who === 'test' ? suiteRunner(R3, 'TEST', ev) : bgTask(R3, 'TACHE', ev);
    const first = start(order[0]);
    const firstName = order[0] === 'test' ? 'TEST' : 'TACHE';
    ok(await waitFor(() => readEvents(ev).some(e => e.name === firstName && e.w === 'start')), `${order[0]} démarre`);
    const second = start(order[1]);
    const codes = await Promise.all([exited(first), exited(second)]);
    const e3 = readEvents(ev), t = span(e3, 'TEST'), k = span(e3, 'TACHE');
    ok(codes.every(c => c === 0), `les deux finissent bien (codes ${codes.join(', ')})`);
    ok(t.start && k.start && !overlap(t, k), `${order[0]} d’abord : la ${order[1] === 'test' ? 'commande de test' : 'tâche détachée'} attend la fin, aucun chevauchement`, { t, k });
    ok(t.classes === 25 && k.classes === 25, 'chaque build trouve toutes ses classes', { t: t.classes, k: k.classes });
    ok(!FL.folderHolder(R3, { lockDir: LOCKS }), 'dossier libéré après les deux');
  }
  const bgLog = fs.readFileSync(path.join(T, 'orch', 'logs', 'bg-processes', 'b-test-TACHE.log'), 'utf8');
  ok(/dossier occupé, en attente : commande de test TEST/.test(bgLog), 'la tâche détachée dit dans son journal qui occupe le dossier', bgLog.slice(0, 600));

  console.log('4. --isolate: the detached task works in its own git copy');
  const R4 = repo('r4', { 'a.txt': 'a\n', '.orchestrateur/pipeline.json': JSON.stringify({ lanes: { dir: '../r4-lanes' } }) });
  fs.writeFileSync(path.join(R4, 'a.txt'), 'modifié\n');
  fs.writeFileSync(path.join(R4, 'nouveau.txt'), 'non suivi\n');
  const holder = FL.tryTakeFolder({ dir: R4, who: 'build en cours', lockDir: LOCKS, env: {} });
  const ev4 = path.join(T, 'ev4.jsonl');
  const iso = bgTask(R4, 'ISO', ev4, { isolate: true });
  ok(await exited(iso) === 0, 'tâche --isolate terminée sans attendre le dossier occupé');
  const s4 = span(readEvents(ev4), 'ISO');
  ok(s4.cwd && path.resolve(s4.cwd).toLowerCase() !== path.resolve(R4).toLowerCase() && /r4-lanes[\\/]_isolated/.test(s4.cwd), 'travail dans sa propre copie, à côté des couloirs du projet, jamais dans le dossier', s4.cwd);
  ok(!fs.existsSync(path.join(R4, 'out')) && s4.classes === 25, 'rien écrit dans la copie de travail, build complet dans la copie');
  ok(!fs.existsSync(s4.cwd) && worktrees(R4) === 1, 'copie supprimée à la fin (worktree-remove.mjs)', s4.cwd);
  holder.release();
  const snap = createIsolatedCopy({ checkout: R4, root: T, label: 'snap', snapshot: true });
  ok(snap.ok && fs.readFileSync(path.join(snap.dir, 'a.txt'), 'utf8') === 'modifié\n' && fs.existsSync(path.join(snap.dir, 'nouveau.txt')), 'copie « contenu courant » : modification non commitée et fichier non suivi inclus', snap);
  ok(git(R4, 'status', '--porcelain').stdout.includes('a.txt') && !git(R4, 'stash', 'list').stdout.trim(), 'la copie de travail n’est pas touchée (aucun stash écrit)');
  snap.remove();

  console.log('5. the APK publication builds at the release commit, in its own copy');
  const gradle = (name, code) => `android {\n    defaultConfig {\n        versionCode = ${code}\n        versionName = "${name}"\n    }\n}\n`;
  const AR = repo('app', { [AP.GRADLE_FILE]: gradle('1.18.0', 49), '.gitignore': 'app/build\nlocal.properties\n' });
  fs.writeFileSync(path.join(AR, 'local.properties'), 'sdk.dir=C\\:/sdk\n');
  const ROOT = path.join(T, 'orch-root');
  const put = (file, name, code) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buildApk({ versionName: `${name}-debug`, versionCode: code })); return file; };
  put(AP.publishedApkPath(ROOT, 'orchestrateur'), '1.17.1', 48);
  // The working copy holds a half-built APK at the RIGHT versionCode (what a concurrent build leaves).
  const wcApk = put(path.join(AR, AP.APK_OUTPUTS[0], 'app-debug.apk'), '1.18.0', 49);
  const wcBytes = fs.readFileSync(wcApk);
  let seen = null;
  const build = (dir) => {
    seen = { dir, local: fs.existsSync(path.join(dir, 'local.properties')), gradle: fs.readFileSync(path.join(dir, AP.GRADLE_FILE), 'utf8') };
    // Meanwhile a musician's build rewrites the working copy: must not matter.
    put(wcApk, '1.18.0', 49);
    put(path.join(dir, AP.APK_OUTPUTS[0], 'app-debug.apk'), '1.18.0', 49);
    fs.writeFileSync(path.join(dir, 'marker.txt'), 'isolated');
    return { ok: true, code: 0, tail: '' };
  };
  let r = AP.ensurePublished({ checkout: AR, root: ROOT, build, now: new Date('2026-12-01T10:00:00Z') });
  ok(r.status === 'published' && seen && path.resolve(seen.dir).toLowerCase() !== path.resolve(AR).toLowerCase(), 'construite dans sa propre copie, jamais dans la copie de travail (même avec une APK au bon versionCode là)', { r, seen });
  ok(seen?.local, 'local.properties (ignoré, emplacement du SDK) copié dans la copie de build');
  ok(r.commit === git(AR, 'rev-parse', 'HEAD').stdout.trim(), 'au commit de release (HEAD)', r);
  ok(r.copyRemoved && !fs.existsSync(r.isolated) && worktrees(AR) === 1, 'copie de build supprimée après la publication', r);
  ok(readApkVersion(AP.publishedApkPath(ROOT, 'orchestrateur')).versionCode === 49, 'latest.apk = l’APK construite au commit');
  r = AP.ensurePublished({ checkout: AR, root: ROOT, build: () => { throw new Error('ne doit pas construire'); } });
  ok(r.status === 'up-to-date', 'déjà publiée ⇒ rien', r);
  // Publication started BEFORE the release commit (the incident's trigger): versionCode bumped, not committed.
  fs.writeFileSync(path.join(AR, AP.GRADLE_FILE), gradle('1.18.1', 50));
  r = AP.ensurePublished({ checkout: AR, root: ROOT, build: () => { throw new Error('ne doit pas construire'); } });
  ok(r.status === 'up-to-date' && r.version.versionCode === 49, 'publication lancée avant le commit de release : version lue au commit, rien de neuf publié', r);
  git(AR, 'commit', '-q', '-am', 'release 1.18.1');
  r = AP.ensurePublished({ checkout: AR, root: ROOT, build: (dir) => { seen = { dir }; return { ok: false, code: 1, tail: 'BUILD FAILED' }; } });
  ok(r.status === 'failed' && r.code === 'APK_BEHIND' && !fs.existsSync(seen.dir) && worktrees(AR) === 1, 'construction en échec : APK_BEHIND, copie quand même supprimée', r);
  r = AP.ensurePublished({ checkout: AR, root: ROOT, noBuild: true });
  ok(r.status === 'failed' && /jamais publiée/.test(r.why), 'sans construction : jamais l’APK de la copie de travail', r);
  r = AP.ensurePublished({ checkout: path.join(T, 'pas-git'), root: ROOT, build: () => { throw new Error('non'); } });
  ok(r.status === 'failed' && /dépôt git/.test(r.why), 'hors dépôt git : refus (aucune copie git séparée possible)', r);
  // copy-build of the app: never the working copy's APK (put one at a higher versionCode there).
  put(wcApk, '9.9.9', 99);
  const before = fs.readFileSync(AP.publishedApkPath(ROOT, 'orchestrateur'));
  const cb = spawnSync(process.execPath, [path.join(HERE, 'copy-build.mjs'), 'orchestrateur'],
    { env: { ...childEnv, DISPATCH_ROOT_FOR_TESTS: ROOT, ORCH_ANDROID_ROOT: AR }, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  ok(Buffer.compare(before, fs.readFileSync(AP.publishedApkPath(ROOT, 'orchestrateur'))) === 0 && worktrees(AR) === 1,
    'copy-build orchestrateur : l’APK de la copie de travail (99) n’est jamais publiée ; construction au commit dans sa copie', `${cb.status} ${cb.stdout} ${cb.stderr}`);
  void wcBytes;

  console.log('6. inheritance and pipeline commands');
  const de = detachedEnv({ ORCH_FOLDER_LOCK_HELD: 'k', KEEP: '1' }, { env: { X: '2' } });
  ok(de.ORCH_FOLDER_LOCK_HELD === undefined && de.KEEP === '1' && de.X === '2', 'un processus détaché n’hérite jamais des dossiers tenus par son lanceur');
  const eng = fs.readFileSync(path.join(HERE, 'pipeline-engine.mjs'), 'utf8');
  ok(/function runCommand\([^)]*\) \{[\s\S]{0,400}withFolderSync\(/.test(eng), 'moteur : chaque commande d’une exécution (build, contrôles, scanners) tient son dossier');
  ok(/withFolderSync\(\{ dir: cwd, who: `réparation/.test(eng), 'moteur : la réparation (npm/pip install) tient son dossier');
  const sl = fs.readFileSync(path.join(HERE, 'suite-lock.mjs'), 'utf8');
  ok(/folder: cwd/.test(sl) && /takeFolderSync\(\{ dir: folder/.test(sl), 'suite-lock : toute commande de test (moteur, verify-job, liste des tests) tient son dossier, avant le verrou de suite');
  ok(/folder: REPO/.test(fs.readFileSync(path.join(HERE, 'regression.mjs'), 'utf8')), 'regression.mjs tient le dossier testé');
} finally {
  try { for (const d of fs.readdirSync(T)) { if (fs.existsSync(path.join(T, d, '.git'))) git(path.join(T, d), 'worktree', 'prune'); } } catch { /* cleanup */ }
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(fail ? `\n${fail} échec(s)` : '\nOK');
process.exit(fail ? 1 : 0);
