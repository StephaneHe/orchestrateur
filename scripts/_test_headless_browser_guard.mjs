#!/usr/bin/env node
// ============================================================================
// scripts/_test_headless_browser_guard.mjs — no orphan headless browser (0.195.0)
// ============================================================================
//
// User request (2026-11-22, « 1. oui »), after headless browsers left by dead
// test runs kept the USB disk busy: « Tes propres tests navigateur (étage
// navigateur de regression.mjs, Edge ou Chrome sans écran) ferment toujours
// leur navigateur et suppriment leur profil temporaire en fin de test, y
// compris en cas d'échec ou d'arrêt. Aucun navigateur orphelin ne doit
// survivre au processus de test. »
//
// Protected (user requirement, never weakened without the user's agreement),
// with a REAL headless Edge:
//   1. normal end: close() ⇒ browser process gone, temporary profile removed,
//      registry entry removed;
//   2. failure: the test process throws (uncaught exception) ⇒ same, at exit;
//   3. stop: the test process is killed alone (no tree kill, no exit handler)
//      ⇒ the detached guard kills the browser and removes its profile;
//   4. leftovers of a run whose guard died with it are reaped by the next
//      launch: browser killed, profile removed;
//   5. the browser stage of regression.mjs and the Design capture launch
//      through launchHeadless and close through it in a finally.
//
//   node scripts/_test_headless_browser_guard.mjs
//
// browser-rule: exempt tests the headless launcher itself (one browser per scenario, owners killed on purpose)
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, label, extra) => { if (c) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${extra !== undefined ? `\n      ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`); } };
const section = (t) => console.log(`\n${t}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms, step = 250) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const gone = (pid, profile) => !alive(pid) && !(profile && fs.existsSync(profile));

const GUARD = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-browser-guard-test-'));
process.env.ORCH_BROWSER_GUARD_DIR = GUARD;
process.env.ORCH_BROWSER_GUARD_POLL_MS = '300';
const HB = pathToFileURL(path.join(ROOT, 'scripts', 'headless-browser.mjs')).href;
const PW = pathToFileURL(createRequire(path.join(ROOT, 'package.json')).resolve('playwright-core')).href;
const { launchHeadless } = await import(HB);
const pwMod = await import(PW);
const chromium = pwMod.chromium || pwMod.default.chromium;
const stray = [];

/** A separate test process that launches Edge, prints {pid, profile}, then `then` (throw | wait). */
function owner(then, { guard = true } = {}) {
  const script = path.join(GUARD, `owner-${then}-${Date.now()}.mjs`);
  fs.writeFileSync(script, `const { launchHeadless } = await import(${JSON.stringify(HB)});
const pw = await import(${JSON.stringify(PW)}); const chromium = pw.chromium || pw.default.chromium;
const h = await launchHeadless(chromium, { channel: 'msedge' }, { guard: ${guard} });
const p = await (await h.browser.newContext()).newPage(); await p.setContent('<b>x</b>');
console.log(JSON.stringify({ pid: h.pid, profile: h.profile }));
${then === 'throw' ? "setTimeout(() => { throw new Error('test en échec'); }, 300);" : 'setInterval(() => {}, 1e6);'}
`);
  const c = spawn(process.execPath, [script], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve) => {
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; const m = /\{"pid".*\}/.exec(buf); if (m) resolve({ child: c, ...JSON.parse(m[0]) }); });
    c.on('exit', () => resolve({ child: c, pid: null, exited: true, out: buf }));
  });
}

try {
  section('1. Fin normale : navigateur fermé, profil supprimé');
  const h = await launchHeadless(chromium, { channel: 'msedge' });
  stray.push(h.pid);
  ok(h.pid > 0 && h.profile && fs.existsSync(h.profile), `Edge lancé (pid ${h.pid}), profil temporaire connu`);
  ok(fs.readdirSync(GUARD).some(n => n.endsWith('.json')), 'inscrit au registre des navigateurs gardés');
  const page = await (await h.browser.newContext()).newPage();
  await page.setContent('<p>ok</p>');
  await h.close();
  ok(await until(() => gone(h.pid, h.profile), 10_000), 'après close() : processus disparu, profil supprimé');
  ok(await until(() => !fs.readdirSync(GUARD).some(n => n.endsWith('.json')), 5_000), 'entrée du registre retirée');

  section('2. Échec : le processus de test lève une exception');
  const o2 = await owner('throw');
  stray.push(o2.pid);
  ok(o2.pid > 0, `navigateur du test en échec : pid ${o2.pid}`, o2.out);
  await until(() => o2.child.exitCode !== null, 20_000);
  ok(await until(() => gone(o2.pid, o2.profile), 15_000), 'à la sortie en erreur : navigateur fermé, profil supprimé');

  section('3. Arrêt : le processus de test est tué seul');
  const o3 = await owner('wait');
  stray.push(o3.pid);
  ok(o3.pid > 0 && alive(o3.pid), `navigateur vivant (pid ${o3.pid}) sous un test en cours`);
  spawnSync('taskkill', ['/PID', String(o3.child.pid), '/F'], { stdio: 'ignore' });
  ok(await until(() => gone(o3.pid, o3.profile), 20_000), 'test tué (sans son arbre) : le gardien arrête le navigateur et supprime le profil');

  section('4. Restes d’un test dont le gardien est mort aussi : repris au lancement suivant');
  const o4 = await owner('wait', { guard: false });
  stray.push(o4.pid);
  spawnSync('taskkill', ['/PID', String(o4.child.pid), '/F'], { stdio: 'ignore' });
  await until(() => o4.child.exitCode !== null, 10_000);
  await sleep(1500);
  const left = { browser: alive(o4.pid), profile: !!o4.profile && fs.existsSync(o4.profile) };
  ok(left.browser || left.profile, `sans gardien, le test tué laisse des restes (navigateur vivant : ${left.browser}, profil sur le disque : ${left.profile})`);
  const logs = [];
  const h5 = await launchHeadless(chromium, { channel: 'msedge' }, { log: (l) => logs.push(l) });
  stray.push(h5.pid);
  ok(await until(() => gone(o4.pid, o4.profile), 15_000), 'lancement suivant : l’orphelin est arrêté et son profil supprimé', logs);
  ok(logs.some(l => /orphelin/.test(l) && l.includes(String(o4.pid))), 'et c’est dit', logs);
  await h5.close();

  section('5. Branchements');
  const rb = fs.readFileSync(path.join(ROOT, 'scripts', '_regression_browser.mjs'), 'utf8');
  ok(/launchHeadless\(chromium/.test(rb) && !/chromium\.launch\(/.test(rb) && /finally \{\s*await handle\.close\(\)/.test(rb), 'étage navigateur de regression.mjs : lancé par launchHeadless, fermé dans le finally');
  const ds = fs.readFileSync(path.join(ROOT, 'scripts', 'design.mjs'), 'utf8');
  ok(/launchHeadless\(pw\.chromium/.test(ds) && !/chromium\.launch\(/.test(ds) && /await b\.close\(\)/.test(ds), 'capture du Design : même lancement gardé');
} finally {
  for (const pid of stray) if (pid && alive(pid)) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(500);
  fs.rmSync(GUARD, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
