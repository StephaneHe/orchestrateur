#!/usr/bin/env node
// ============================================================================
// scripts/_test_prod_tracked_untouched.mjs — new-project.mjs never dirties the prod checkout
// ============================================================================
//
// User requirement (2026-11-30, via the chef): the v0.238.0 jump was refused
// (« la prod a des modifications non commitées ») because `node
// scripts/new-project.mjs orchestrateur-android`, run in I:\orchestrateur,
// added an entry to downloads.json, tracked by git there. « Corrige
// new-project.mjs pour qu'il ne modifie jamais un fichier suivi de la prod
// (downloads.json, et vérifie config.json / model-routing.json et les autres
// qu'il écrit) … test de non-régression qui échoue si un fichier suivi de la
// prod est modifié. »
//
// Protects: a production root (ORCH_PROD_ROOTS names a temporary git repository
// holding a copy of the real downloads.json, .gitignore and templates/) keeps
// `git status --porcelain` empty after new-project.mjs on an Android project;
// the card goes to the gitignored downloads.local.json and is served merged;
// config.json / model-routing.json are gitignored; the companion app is
// recognised behind the existing « orchestrateur » card; the safety net puts
// back a tracked file a script changed anyway. The real install is only read.
//
//   node scripts/_test_prod_tracked_untouched.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import { registerDownloadApp } from './downloads-register.mjs';
import { createDownloadsRegistry, LOCAL_DOWNLOADS_FILE } from './downloads-registry.mjs';
import { snapshotProd, enforceProdClean, porcelain } from './prod-tracked-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
let fails = 0, n = 0;
const ok = (c, msg) => { n++; if (c) console.log(`  ok  ${msg}`); else { fails++; console.log(`  KO  ${msg}`); } };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-tracked-'));
const ROOT = path.join(TMP, 'prod');
const DEV = path.join(TMP, 'dev');
const git = (args) => gitSync(['-C', ROOT, '-c', 'user.name=test', '-c', 'user.email=test@localhost', ...args], { encoding: 'utf8' });
const prodEnv = { ...process.env, ORCH_PROD_ROOTS: ROOT, DISPATCH_ROOT_FOR_TESTS: ROOT };
delete prodEnv.ORCH_CLAUDE_JSON;

const APP_PLUGIN = 'plugins {\n    alias(libs.plugins.android.application)\n}\n';
function androidProject(name) {
  const P = path.join(DEV, name);
  fs.mkdirSync(path.join(P, 'app'), { recursive: true });
  fs.writeFileSync(path.join(P, 'app', 'build.gradle.kts'), APP_PLUGIN + 'android { defaultConfig { versionCode = 2\n versionName = "1.4.0" } }\n');
  return P;
}

try {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.mkdirSync(DEV, { recursive: true });
  for (const f of ['downloads.json', '.gitignore']) fs.copyFileSync(path.join(REPO, f), path.join(ROOT, f));
  fs.cpSync(path.join(REPO, 'templates'), path.join(ROOT, 'templates'), { recursive: true });
  git(['init', '-q']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'prod tag']);
  fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: {}, projects: [] }, null, 2));
  fs.writeFileSync(path.join(ROOT, 'model-routing.json'), '{}\n');
  const committed = fs.readFileSync(path.join(ROOT, 'downloads.json'), 'utf8');

  console.log('1. the files new-project.mjs writes in the orchestrator root are gitignored, except downloads.json');
  {
    ok(JSON.stringify(porcelain(ROOT)) === '[]', `fresh prod clean with config.json, model-routing.json present (${JSON.stringify(porcelain(ROOT))})`);
    for (const f of ['config.json', 'model-routing.json', LOCAL_DOWNLOADS_FILE, `${LOCAL_DOWNLOADS_FILE}.tmp`, 'logs/x.jsonl']) {
      ok(git(['check-ignore', '-q', f]).status === 0, `${f} gitignored`);
    }
    ok(git(['ls-files', '--error-unmatch', 'downloads.json']).status === 0, 'downloads.json is tracked (the incident\'s file)');
  }

  console.log('2. new-project.mjs on an Android project in a production root: prod stays clean');
  {
    const P = androidProject('Phoney');
    const r = spawnSync(process.execPath, [path.join(__dirname, 'new-project.mjs'), 'Phoney', '--path', P], { env: prodEnv, encoding: 'utf8', windowsHide: true });
    ok(r.status !== 66, `not a write failure (exit ${r.status}) ${String(r.stderr).slice(-300)}`);
    ok(!/REFUSÉ/.test(r.stderr), 'safety net not triggered: nothing tracked was written');
    ok(JSON.stringify(porcelain(ROOT)) === '[]', `git status --porcelain empty (${JSON.stringify(porcelain(ROOT))})`);
    ok(fs.readFileSync(path.join(ROOT, 'downloads.json'), 'utf8') === committed, 'downloads.json byte-identical');
    ok(/downloads\.local\.json entry "Phoney" — created/.test(r.stdout), 'new-project reports the local entry');
    const local = JSON.parse(fs.readFileSync(path.join(ROOT, LOCAL_DOWNLOADS_FILE), 'utf8'));
    ok(local.apps.some(a => a.name === 'Phoney' && a.version.file === path.join(P, 'app', 'build.gradle.kts')), 'entry in downloads.local.json');
    const reg = createDownloadsRegistry({ file: path.join(ROOT, 'downloads.json'), buildsDir: path.join(ROOT, 'builds') });
    const cards = reg.entries();
    const card = cards.find(c => c.name === 'Phoney');
    ok(card && card.version === '1.4.0', `card served from the overlay (version ${card && card.version})`);
    ok(cards.findIndex(c => c.name === 'Phoney') === cards.filter(c => c.apk).length - 1, 'overlay apps come after the main file\'s');
    ok(registerDownloadApp(ROOT, { name: 'Phoney', dir: P }, { env: prodEnv }).status === 'exists', 'second run: exists (overlay read)');
  }

  console.log('3. orchestrateur-android replay: the existing « orchestrateur » card stands for it');
  {
    const real = JSON.parse(committed).apps.find(a => a.name === 'orchestrateur');
    const appDir = real && path.dirname(path.dirname(real.version.file));
    ok(!!real && /orchestrateur-android/i.test(appDir), `the orchestrateur card reads its version in the app repo (${appDir})`);
    if (appDir && fs.existsSync(real.version.file)) {
      const r = registerDownloadApp(ROOT, { name: 'orchestrateur-android', dir: appDir }, { env: prodEnv });
      ok(r.status === 'exists' && r.as === 'orchestrateur', `status ${r.status} as ${r.as}`);
      ok(!JSON.parse(fs.readFileSync(path.join(ROOT, LOCAL_DOWNLOADS_FILE), 'utf8')).apps.some(a => a.name === 'orchestrateur-android'), 'no dead second card');
    }
  }

  console.log('4. safety net: a tracked file changed anyway is put back and reported');
  {
    const snap = snapshotProd(ROOT, { env: prodEnv });
    ok(!!snap, 'snapshot taken in a production root');
    fs.appendFileSync(path.join(ROOT, 'downloads.json'), '\n');
    fs.writeFileSync(path.join(ROOT, 'stray.txt'), 'x');
    const res = enforceProdClean(snap);
    ok(res.restored.includes('downloads.json'), `tracked file restored (${res.restored})`);
    ok(res.kept.includes('stray.txt'), 'new untracked file reported, not deleted');
    ok(fs.readFileSync(path.join(ROOT, 'downloads.json'), 'utf8') === committed, 'downloads.json back to the committed state');
    fs.rmSync(path.join(ROOT, 'stray.txt'));
    ok(snapshotProd(ROOT, { env: { ...process.env, ORCH_PROD_ROOTS: '' } }) === null, 'no snapshot outside production');
  }

  console.log('5. dev root (not production): downloads.json itself gets the entry, as before');
  {
    const D = path.join(TMP, 'devroot');
    fs.mkdirSync(D);
    fs.writeFileSync(path.join(D, 'downloads.json'), committed);
    const P = androidProject('DevOnly');
    const r = registerDownloadApp(D, { name: 'DevOnly', dir: P }, { env: { ...process.env, ORCH_PROD_ROOTS: '' } });
    ok(r.status === 'added' && !r.local && JSON.parse(fs.readFileSync(path.join(D, 'downloads.json'), 'utf8')).apps.some(a => a.name === 'DevOnly'), 'entry in downloads.json');
    ok(!fs.existsSync(path.join(D, LOCAL_DOWNLOADS_FILE)), 'no overlay in dev');
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${n - fails}/${n} ok`);
process.exit(fails ? 1 : 0);
