#!/usr/bin/env node
// ============================================================================
// scripts/_test_auto_release.mjs — every release goes to production by itself
// (0.182.0)
// ============================================================================
//
// User rule (2026-11-15, verbatim): « De manière générale, il faut passer en
// prod dès qu'une release est dispo, pas besoin de mon accord ».
//
//   - orchestrateur-dev: a delivery commit accepted by the delivery gate arms
//     auto-release.mjs; once the version is on the dev branch, the missing
//     version tags are created and prod-jump.mjs runs --from the dev checkout
//     --apply --restart-when-idle; a refusal goes to the chef, never forced;
//   - other projects: a declared service is restarted on the delivered
//     version when nobody uses it, and the report gives the served version
//     (service-rollout.mjs);
//   - nothing is ever pushed.
//
// Only throw-away repositories: the real production is never read nor
// restarted (its scripts are doubles writing markers in a temp folder).
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { releaseCommits, ensureTags, devInstance, armFromHook, rollout, watchThenRollout, defaultJump, defaultWake, watchClosure, refusalText, mainCheckout, ROLLOUT_LOCK_FILE, ROLLOUT_LOCK_MAX_AGE_MS } from './auto-release.mjs';
import { readEntries, audience, deliverNotices } from './bg-processes.mjs';
import { defaultFrom, devCopies } from './prod-jump.mjs';
import { waitIdleThenRestart } from './prod-jump-restart.mjs';
import { deliveryServices, dueRollouts, servedFromBody, excludedProjects, restartWhenIdle, sweep, readState, projectVersion, undeliverableServices, checkDeclarations } from './service-rollout.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 1200)}` : ''}`); };
const section = (t) => console.log(`\n── ${t}`);
const g = (repo, args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], { encoding: 'utf8', windowsHide: true });
const sha = (repo, ref) => g(repo, ['rev-parse', ref]).stdout.trim();
const readJsonFile = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const ENV0 = { ...process.env };
delete ENV0.ORCH_AUTO_RELEASE; delete ENV0.DISPATCH_ROOT_FOR_TESTS;

const R = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-autorel-'));
const D = path.join(R, 'dev'), P = path.join(R, 'prod'), L = path.join(R, 'lane1'), OUT = path.join(R, 'out');
fs.mkdirSync(path.join(D, 'scripts'), { recursive: true }); fs.mkdirSync(OUT);
const w = (dir, f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
const version = (v) => w(D, 'package.json', JSON.stringify({ name: 'fake', version: v }));
w(D, '.gitignore', '.regress/\nlogs/\n.orchestrateur-instance.json\n');
w(D, 'config.json', JSON.stringify({ conductor: 'chef', projects: [] }));
version('1.0.0');
w(D, 'scripts/fleet-status.mjs', `import fs from 'node:fs'; import path from 'node:path';
fs.appendFileSync(path.join(process.env.FAKE_OUT, 'checks'), 'x'); process.stdout.write(JSON.stringify({ fleet: [{ name: 'chef', state: 'live' }, { name: 'm', state: 'idle' }] }));\n`);
w(D, 'scripts/restart-orchestrateur.mjs', `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.env.FAKE_OUT, 'restarted'), process.cwd()); console.log('[restart] up');\n`);
// The suite the reports name must exist in the tag's tree: since 0.180.5 a test absent from it is not counted.
w(D, 'scripts/_test_a.mjs', '// fixture suite\n');
// 0.211.0: the jump's condition is ONE targeted run on the tag's content (release-check.mjs runs
// THIS script in a worktree of the dev at the tag); results come from FAKE_RELEASE_RESULTS.
w(D, 'scripts/regression.mjs', `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const a = process.argv.slice(2), o = (n) => a[a.indexOf(n) + 1];
const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
const results = JSON.parse(process.env.FAKE_RELEASE_RESULTS || '[]');
fs.writeFileSync(o('--out'), JSON.stringify({ at: new Date().toISOString(), tree, mode: 'targeted', selection: { since: o('--since') }, results }));
process.exit(results.some(r => r.status === 'KO') ? 1 : 0);\n`);
g(D, ['init', '-q', '-b', 'dev']); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'v1.0.0']); g(D, ['tag', '-a', 'v1.0.0', '-m', 'v1']);
const V100 = sha(D, 'HEAD');
spawnSync('git', ['clone', '-q', '-b', 'dev', D, P], { windowsHide: true });
w(D, 'a.txt', 'doc only\n'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'docs']);
version('1.1.0'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'release 1.1.0']);
const V110 = sha(D, 'HEAD');
version('1.2.0'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'release 1.2.0']);
const V120 = sha(D, 'HEAD');
g(D, ['worktree', 'add', '-q', '--detach', L, 'HEAD']);
const instance = { instance: 'fake-dev', role: 'dev', branch: 'dev', prodRoot: P };
w(D, '.orchestrateur-instance.json', JSON.stringify(instance));
w(L, '.orchestrateur-instance.json', JSON.stringify(instance));
const report = (dir, f, commit, results) => w(dir, `.regress/${f}`, JSON.stringify({ label: 'worktree', at: new Date().toISOString(), commit, mode: 'targeted', results }));
const res = (name, status) => ({ stage: 'suite', id: `suite:${name}`, name, status });
const notes = [];
const jumpEnv = { ...ENV0, FAKE_OUT: OUT, ORCH_PROD_JUMP_SYNC: '1', ORCH_PROD_JUMP_WAITER_ARGS: JSON.stringify(['--interval-ms', '20', '--version-url', 'none', '--no-notify']) };
const jump = (a) => defaultJump({ ...a, script: path.join(ROOT, 'scripts', 'prod-jump.mjs'), env: jumpEnv });
const notify = ({ text }) => { notes.push(text); return true; };
// 0.218.1: a refusal wakes the chef (end notice in the serving register); notify is the fallback.
const wakes = [];
const wake = (a) => { wakes.push(a); return `b-wake-${wakes.length}`; };

try {
  section('1. Releases et tags : chaque release depuis la prod reçoit son tag, aucun tag déplacé');
  const rels = releaseCommits(D, 'refs/heads/dev');
  ok(rels.map(r => r.version).join() === '1.2.0,1.1.0,1.0.0' && rels[0].commit === V120, 'releases = commits qui changent la version (le commit de doc ne compte pas), la plus récente d’abord', JSON.stringify(rels));
  ok(mainCheckout(L) === path.resolve(D) && devInstance(L)?.main === path.resolve(D) && devInstance(L)?.prod === path.resolve(P), 'depuis un couloir : copie principale et prod de l’instance de dev retrouvées');
  ok(devInstance(P) === null, 'la prod (sans instance « dev ») n’est jamais une source de mise en prod');
  g(D, ['tag', '-a', 'v1.1.0', V100, '-m', 'wrong']);
  const t = ensureTags(D, 'refs/heads/dev', { since: V100 });
  ok(t.created.map(x => x.tag).join() === 'v1.2.0' && sha(D, 'v1.2.0^{commit}') === V120, 'tag manquant posé sur le commit de version', JSON.stringify(t));
  ok(t.conflicts.some(x => x.tag === 'v1.1.0') && sha(D, 'v1.1.0^{commit}') === V100, 'un tag existant sur un autre commit n’est jamais déplacé, il est signalé');
  ok(!t.created.some(x => x.tag === 'v1.0.0') && !t.conflicts.some(x => x.tag === 'v1.0.0'), 'les releases déjà en prod ne sont pas retouchées');
  g(D, ['tag', '-d', 'v1.1.0']); g(D, ['tag', '-d', 'v1.2.0']);

  section('2. Le contrôle de livraison arme la mise en prod (instance de dev seulement)');
  const launched = [];
  const launch = (a) => { launched.push(a); return { ok: true }; };
  ok(armFromHook({ repo: L, version: '1.2.0', env: ENV0, launch }).armed && launched[0]?.main === path.resolve(D) && launched[0]?.version === '1.2.0', 'commit de version accepté dans un couloir ⇒ veilleur lancé sur la copie principale');
  ok(!armFromHook({ repo: P, version: '1.2.0', env: ENV0, launch }).armed, 'dans la prod : rien');
  ok(!armFromHook({ repo: L, version: '1.2.0', env: { ...ENV0, ORCH_AUTO_RELEASE: '0' }, launch }).armed && launched.length === 1, 'ORCH_AUTO_RELEASE=0 (posé pour toute suite) : rien');
  // The real hook path: delivery-gate.mjs pre-commit with a green report on the staged tree.
  const H = path.join(R, 'hookrepo');
  fs.mkdirSync(path.join(H, 'scripts'), { recursive: true });
  for (const f of ['delivery-gate.mjs', 'auto-release.mjs', 'git-run.mjs', 'no-window.cjs', 'bg-processes.mjs', 'atomic-file.mjs', 'process-identity.mjs']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(H, 'scripts', f));
  w(H, '.gitignore', '.regress/\nlogs/\n.orchestrateur-instance.json\n');
  w(H, 'package.json', JSON.stringify({ name: 'h', version: '1.0.0' }));
  g(H, ['init', '-q', '-b', 'dev']); g(H, ['add', '-A']); g(H, ['commit', '-q', '-m', 'init']);
  w(H, '.orchestrateur-instance.json', JSON.stringify({ ...instance, prodRoot: P }));
  w(H, 'package.json', JSON.stringify({ name: 'h', version: '1.0.1' })); g(H, ['add', '-A']);
  const tree = g(H, ['write-tree']).stdout.trim();
  w(H, '.regress/report-x.json', JSON.stringify({ label: 'worktree', at: new Date().toISOString(), tree, commit: sha(H, 'HEAD'), mode: 'targeted', results: [res('_test_a.mjs', 'OK')] }));
  const LAUNCH_LOG = path.join(OUT, 'launch.ndjson');
  const hook = spawnSync(process.execPath, [path.join(H, 'scripts', 'delivery-gate.mjs'), 'pre-commit', '--repo', H], { encoding: 'utf8', windowsHide: true, env: { ...ENV0, ORCH_AUTO_RELEASE_LAUNCH_LOG: LAUNCH_LOG } });
  const armed = fs.existsSync(LAUNCH_LOG) ? fs.readFileSync(LAUNCH_LOG, 'utf8') : '';
  ok(hook.status === 0 && /LIVRAISON AUTORISÉE/.test(hook.stderr) && /mise en prod automatique armée/.test(hook.stderr) && /"version":"1\.0\.1"/.test(armed), 'hook pre-commit : livraison autorisée ⇒ mise en prod automatique armée pour la version indexée', `${hook.stderr}\n${armed}`);
  fs.rmSync(path.join(H, '.regress'), { recursive: true });
  const refused = spawnSync(process.execPath, [path.join(H, 'scripts', 'delivery-gate.mjs'), 'pre-commit', '--repo', H], { encoding: 'utf8', windowsHide: true, env: { ...ENV0, ORCH_AUTO_RELEASE_LAUNCH_LOG: LAUNCH_LOG } });
  ok(refused.status === 1 && fs.readFileSync(LAUNCH_LOG, 'utf8') === armed, 'livraison refusée par le contrôle ⇒ rien n’est armé');

  section('3. Mise en prod : tags posés, prod-jump --from la dev, refus signalé au chef, jamais forcé');
  ok(defaultFrom(L) === path.resolve(D), 'prod-jump : --from par défaut = copie principale de la dev (le tag n’est pas sur GitHub)');
  ok(devCopies(D).map(p => path.resolve(p)).includes(path.resolve(L)), 'prod-jump lit aussi les rapports des couloirs');
  // The history (a lane report) is green: it no longer decides (0.211.0); the run on the tag is red.
  report(L, 'report-green.json', V120, [res('_test_a.mjs', 'OK')]);
  jumpEnv.FAKE_RELEASE_RESULTS = JSON.stringify([res('_test_a.mjs', 'KO')]);
  let r = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump, notify, wake, log: () => {} });
  ok(r.status === 'refused' && r.tag === 'v1.2.0' && sha(P, 'HEAD') === V100, 'ciblée sur le tag rouge (historique vert) ⇒ refus, prod intacte', JSON.stringify({ status: r.status, out: r.out }));
  ok(wakes.length === 1 && notes.length === 0 && r.woken === 'b-wake-1' && wakes[0].tag === 'v1.2.0' && wakes[0].prod === P && /REFUSÉE/.test(wakes[0].text) && /_test_a\.mjs/.test(wakes[0].text) && /rien n'a été forcé/.test(wakes[0].text),
    'refus : le chef est RÉVEILLÉ (avis de fin), avec sa cause — pas une simple notification', JSON.stringify(wakes[0]?.text));
  ok(sha(D, 'v1.1.0^{commit}') === V110 && sha(D, 'v1.2.0^{commit}') === V120, 'les tags des releases depuis la prod sont posés même si la mise en prod est refusée');
  ok(rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump, notify, wake, log: () => {} }).status === 'done-before' && wakes.length === 1, 'une seule tentative par tag (pas de boucle de refus)');
  const rf = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump: () => ({ code: 1, out: '  - rouge' }), notify, wake: () => null, log: () => {}, retry: true });
  ok(rf.status === 'refused' && rf.woken === null && notes.length === 1 && /REFUSÉE/.test(notes[0]), 'registre impossible à écrire ⇒ repli : notification au chef (jamais le silence)', JSON.stringify({ s: rf.status, notes }));
  jumpEnv.FAKE_RELEASE_RESULTS = JSON.stringify([res('_test_a.mjs', 'OK')]);
  r = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump, notify, wake, log: () => {}, retry: true });
  ok(r.status === 'jumped' && sha(P, 'HEAD') === V120 && sha(P, 'prod-before-v1.2.0^{commit}') === V100, 'tests verts ⇒ prod avancée sur la release la plus récente, point de retour posé', `${r.status}\n${r.out}`);
  ok(fs.existsSync(path.join(OUT, 'restarted')), 'redémarrage par l’attente de prod-jump quand la flotte est au repos');
  ok(g(D, ['remote']).stdout.trim() === '' && !/['"]push['"]/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'auto-release.mjs'), 'utf8') + fs.readFileSync(path.join(ROOT, 'scripts', 'service-rollout.mjs'), 'utf8')), 'aucun push : le code de mise en prod n’appelle jamais git push');
  ok(rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump, notify, wake, log: () => {} }).status === 'in-prod', 'release déjà en prod : rien');
  ok(rollout({ main: D, prod: P, env: { ...ENV0, ORCH_AUTO_RELEASE: '0' }, jump, notify }).status === 'disabled', 'coupé par ORCH_AUTO_RELEASE=0');
  ok(/rollout --retry/.test(refusalText({ tag: 'v9', code: 1, out: '  - x' })), 'le message de refus dit comment relancer');

  section('3b. Refus : réveil du chef par le registre des processus de fond de la prod (0.218.1)');
  // Chef's request (2026-11-27): « un REFUS de mise en prod doit réveiller le chef (CALLBACK_WAKE /
  // registre de fin de la 0.217.0), pas seulement notify.mjs » — v0.216.0..v0.217.2 refused for 12 h, unseen.
  const id = defaultWake({ prod: P, main: D, tag: 'v9.9.9', text: 'Mise en prod automatique de v9.9.9 REFUSÉE\n  - _test_x.mjs', code: 1 });
  const ent = id && readEntries(P).find(e => e.id === id);
  ok(ent && ent.state === 'closed' && ent.closure.outcome === 'refused' && ent.delivery?.pending && ent.closure.chefWakeKey === 'release-refused:v9.9.9' && /_test_x\.mjs/.test(ent.notice.text),
    'le refus est inscrit et clos « refusé » dans le registre de la prod (avis en attente, clé de réveil par tag, cause complète)', JSON.stringify(ent));
  const aud = ent && audience(ent, ent.closure, { conductor: 'chef' });
  ok(aud?.user === true && aud?.chef === true, 'son avis va au fil de l’utilisateur ET réveille le chef', JSON.stringify(aud));
  const woke = [];
  await deliverNotices(P, { conductor: 'chef', userLine: () => {}, wakeChef: (it) => woke.push(it), wakeMusician: () => {}, musicianLine: () => {} }, { entries: [ent] });
  ok(woke.length === 1 && woke[0].key === 'release-refused:v9.9.9' && woke[0].outcome === 'failed', 'livré par le serveur : un réveil du chef (CALLBACK_WAKE), une fois par tag', JSON.stringify(woke));
  ok(watchClosure({ status: 'refused', tag: 'v9.9.9', woken: id }, '9.9.9').quiet === true && watchClosure({ status: 'refused', tag: 'v9.9.9', code: 1, out: 'x' }, '9.9.9').quiet !== true,
    'le veilleur ne réveille pas une 2ᵉ fois pour le même refus (sauf si le réveil n’a pas pu être inscrit)');
  section('4. Veilleur : attend que la version arrive sur dev ; commit annulé ⇒ rien');
  let clock = 0;
  const lines = [];
  const wt = await watchThenRollout({ main: D, prod: P, version: '9.9.9', timeoutMs: 60_000, intervalMs: 15_000, sleep: async (ms) => { clock += ms; }, now: () => clock, env: ENV0, jump: () => { throw new Error('no jump'); }, notify, wake, log: (l) => lines.push(l) });
  ok(wt.status === 'timeout' && /jamais arrivée/.test(lines.join()), 'version jamais arrivée (commit de couloir annulé) ⇒ abandon sans rien faire');
  version('1.3.0'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'release 1.3.0']);
  const wr = await watchThenRollout({ main: D, prod: P, version: '1.3.0', sleep: async () => {}, env: ENV0, jump, notify, wake, log: () => {} });
  ok(wr.status === 'jumped' && sha(P, 'HEAD') === sha(D, 'HEAD') && sha(D, 'v1.3.0^{commit}') === sha(D, 'HEAD'), 'version arrivée sur dev ⇒ tag puis mise en prod', JSON.stringify({ s: wr.status, out: wr.out }));

  section('4b. Une seule mise en prod à la fois (0.227.5)');
  // Chef's request (2026-11-29): v0.227.2 was launched twice (watcher 20:53:07, rollout --retry 20:53:24);
  // both prod-jumps shared .regress/release/v0.227.2 ⇒ « non-régression périmée », refused.
  version('1.4.0'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'release 1.4.0']);
  const LOCK = path.join(D, 'logs', 'auto-release', ROLLOUT_LOCK_FILE);
  const CLAIM = path.join(D, 'logs', 'auto-release', 'v1.4.0.json');
  const jumps = [];
  let inner = null;
  // The second launch arrives WHILE the first jump runs (same instance, live pid): it must abstain.
  const nested = (a) => { jumps.push(a.tag); inner = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, retry: true, jump: (b) => { jumps.push(`inner:${b.tag}`); return { code: 0, out: '' }; }, notify, wake, log: () => {} }); return { code: 0, out: '' }; };
  const first = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, jump: nested, notify, wake, log: () => {} });
  ok(first.status === 'jumped' && inner?.status === 'busy' && jumps.join() === 'v1.4.0', 'second lancement (même --retry) pendant une mise en prod en cours ⇒ « busy », aucun second prod-jump', JSON.stringify({ first: first.status, inner: inner?.status, jumps }));
  ok(fs.existsSync(CLAIM) && readJsonFile(CLAIM)?.code === 0, '--retry refusé pour cause de mise en prod en cours n’efface pas la trace de la première', fs.existsSync(CLAIM) ? fs.readFileSync(CLAIM, 'utf8') : 'absente');
  ok(!fs.existsSync(LOCK), 'verrou rendu à la fin de la mise en prod');
  // Another tag is excluded just as well: one lock per instance, not per tag.
  fs.writeFileSync(LOCK, JSON.stringify({ pid: 999999, tag: 'v1.3.9', at: new Date().toISOString() }));
  const busy = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, retry: true, jump: (a) => { jumps.push(a.tag); return { code: 0, out: '' }; }, notify, wake, log: () => {}, lockOptions: { alive: () => true } });
  ok(busy.status === 'busy' && busy.holder?.tag === 'v1.3.9' && jumps.length === 1 && fs.existsSync(CLAIM), 'verrou tenu par la mise en prod d’un autre tag ⇒ « busy », rien lancé, trace intacte', JSON.stringify(busy));
  // A really live holder for the CLI (it checks pids for real): this test's own process.
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, tag: 'v1.3.9', at: new Date().toISOString() }));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'auto-release.mjs'), 'rollout', '--retry', '--repo', D], { encoding: 'utf8', windowsHide: true, env: ENV0 });
  ok(cli.status === 75 && /déjà en cours/.test(cli.stdout) && fs.existsSync(CLAIM), 'en ligne de commande : rollout --retry pendant une mise en prod ⇒ code 75, message clair, rien effacé', `${cli.status}\n${cli.stdout}${cli.stderr}`);
  const dead = rollout({ main: D, prod: P, branch: 'dev', env: ENV0, retry: true, jump: (a) => { jumps.push(a.tag); return { code: 0, out: '' }; }, notify, wake, log: () => {}, lockOptions: { alive: () => false } });
  ok(dead.status === 'jumped' && jumps.length === 2 && !fs.existsSync(LOCK), 'verrou d’un processus mort ⇒ repris, mise en prod lancée');
  fs.writeFileSync(LOCK, JSON.stringify({ pid: 999999, tag: 'v1.3.9', at: new Date(Date.now() - ROLLOUT_LOCK_MAX_AGE_MS - 60_000).toISOString() }));
  ok(rollout({ main: D, prod: P, branch: 'dev', env: ENV0, retry: true, jump: () => ({ code: 0, out: '' }), notify, wake, log: () => {}, lockOptions: { alive: () => true } }).status === 'jumped', 'verrou plus vieux que la durée maximale (pid réutilisé) ⇒ repris');
  // The watcher of a newer release waits for the running rollout, then leaves.
  fs.writeFileSync(LOCK, JSON.stringify({ pid: 999999, tag: 'v1.3.9', at: new Date().toISOString() }));
  let naps = 0;
  const wl = [];
  const waited = await watchThenRollout({ main: D, prod: P, version: '1.4.0', retry: true, sleep: async () => { if (++naps === 3) fs.unlinkSync(LOCK); }, env: ENV0, jump: () => ({ code: 0, out: '' }), notify, wake, log: (l) => wl.push(l), lockOptions: { alive: () => true } });
  ok(waited.status === 'jumped' && naps === 3 && wl.filter(l => /attend la fin/.test(l)).length === 1, 'veilleur : release prête pendant une autre mise en prod ⇒ attend sa fin, puis part (une ligne de journal, pas une par essai)', JSON.stringify({ s: waited.status, naps, wl }));
  fs.writeFileSync(LOCK, JSON.stringify({ pid: 999999, tag: 'v1.3.9', at: new Date().toISOString() }));
  let t2 = 0;
  const gaveUp = await watchThenRollout({ main: D, prod: P, version: '1.4.0', retry: true, busyWaitMs: 60_000, intervalMs: 15_000, sleep: async (ms) => { t2 += ms; }, now: () => t2, env: ENV0, jump: () => { throw new Error('no jump'); }, notify, wake, log: () => {}, lockOptions: { alive: () => true } });
  const gc = watchClosure(gaveUp, '1.4.0');
  ok(gaveUp.status === 'busy' && gc.outcome === 'abandoned' && !gc.quiet && /autre mise en prod/.test(gc.cause), 'attente trop longue ⇒ abandon signalé (avis de fin), rien lancé', JSON.stringify(gc));
  fs.unlinkSync(LOCK);

  section('5. Attente de redémarrage remplacée par une release plus récente');
  let restarted = false;
  const sup = await waitIdleThenRestart({ check: () => ({ idle: true, busy: [] }), restart: () => { restarted = true; return { ok: true, out: '' }; }, version: null, log: () => {}, superseded: () => 'la prod n’est plus sur v1', intervalMs: 1, sleep: async () => {} });
  ok(sup.code === 5 && !restarted, 'la prod a quitté le tag pendant l’attente ⇒ aucun redémarrage pour une version périmée (code 5)');

  section('6. Autres projets : service redémarré au repos sur la version livrée, version servie rapportée');
  const svc = { argv: ['node', 'restart.mjs'], check: { url: 'http://x/' }, restartOnDelivery: true, versionUrl: 'http://x/api/version' };
  ok(deliveryServices({ operations: { services: { web: svc, other: { argv: ['x'] } } } }).map(s => s.name).join() === 'web', 'seuls les services déclarés « restartOnDelivery » sont concernés');
  ok(dueRollouts({ project: 'p', version: '2.0.0', services: [{ name: 'web' }], state: {} })[0].action === 'baseline', 'premier passage : version actuelle notée, aucun redémarrage');
  ok(dueRollouts({ project: 'p', version: '2.0.0', services: [{ name: 'web' }], state: { p: { web: { version: '1.0.0' } } } })[0].action === 'restart'
    && !dueRollouts({ project: 'p', version: '2.0.0', services: [{ name: 'web' }], state: { p: { web: { version: '2.0.0' } } } }).length, 'nouvelle version livrée ⇒ redémarrage ; même version ⇒ rien');
  ok(servedFromBody('{"version":"2.0.0"}') === '2.0.0' && servedFromBody('build 3.1.4 ok') === '3.1.4', 'version servie lue (JSON ou texte)');
  ok([...excludedProjects({ conductor: 'chef', projects: [{ name: 'orchestrateur-dev', devOf: 'orchestrateur' }] })].sort().join() === 'chef,orchestrateur,orchestrateur-dev', 'l’orchestrateur et sa dev passent par auto-release, pas par ce balayage');
  const seq = [true, false, false, false];
  let n = 0, execs = [];
  const exec = (argv) => { execs.push(argv.join(' ')); return { code: 0, out: 'ok' }; };
  const reported = [];
  const sr = await restartWhenIdle({ project: 'p', dir: R, service: 'web', def: svc, version: '2.0.0', log: () => {}, scan: (name) => ({ name, state: seq[Math.min(n++, seq.length - 1)] ? 'live' : 'idle' }), exec,
    probe: async (url) => ({ ok: true, status: 200, body: url.endsWith('/api/version') ? '{"version":"2.0.0"}' : 'up' }), notify: (t) => reported.push(t), timing: { intervalMs: 1, sleep: async () => {} } });
  ok(sr.status === 'served' && sr.served === '2.0.0' && n === 4 && execs.join() === 'node restart.mjs', 'musicien occupé ⇒ attente ; 3 contrôles au repos ⇒ redémarrage par la commande déclarée', JSON.stringify(sr));
  ok(/version servie 2\.0\.0/.test(reported[0] || ''), 'rapport au chef : version servie', reported[0]);
  n = 0; execs = [];
  const idleSvc = { ...svc, idleCheck: { argv: ['node', 'idle.mjs'] } };
  const usedOnce = (argv) => { execs.push(argv.join(' ')); return { code: argv[1] === 'idle.mjs' && execs.filter(x => x === 'node idle.mjs').length === 1 ? 1 : 0, out: '' }; };
  const ir = await restartWhenIdle({ project: 'p', dir: R, service: 'web', def: idleSvc, version: '2.0.0', log: () => {}, scan: (name) => ({ name, state: 'idle' }), exec: usedOnce,
    probe: async () => ({ ok: true, status: 200, body: '{"version":"2.0.0"}' }), timing: { intervalMs: 1, sleep: async () => {} } });
  ok(ir.status === 'served' && execs.filter(x => x === 'node idle.mjs').length === 4, 'service utilisé (idleCheck non nul) ⇒ pas de redémarrage tant que quelqu’un l’utilise');
  const nv = await restartWhenIdle({ project: 'p', dir: R, service: 'web', def: { ...svc, versionUrl: undefined }, version: '2.0.0', log: () => {}, scan: (name) => ({ name, state: 'idle' }), exec,
    probe: async () => ({ ok: true, status: 200, body: 'up' }), timing: { intervalMs: 1, sleep: async () => {} } });
  ok(nv.status === 'restarted' && /NON vérifiable/.test(nv.text), 'sans versionUrl : redémarré, et le rapport dit que la version servie n’est pas vérifiable');
  // sweep: baseline first, then a new delivered version launches one waiter.
  const TR = path.join(R, 'troot'), PJ = path.join(R, 'proj');
  w(PJ, 'package.json', JSON.stringify({ name: 'proj', version: '1.0.0' }));
  w(PJ, '.orchestrateur/pipeline.json', JSON.stringify({ operations: { services: { web: svc } } }));
  w(TR, 'config.json', JSON.stringify({ conductor: 'chef', projects: [{ name: 'proj', path: PJ }] }));
  const waiters = [];
  const s1 = sweep({ root: TR, logsDir: path.join(TR, 'logs'), launch: (a) => { waiters.push(a); return { ok: true }; } });
  ok(s1[0]?.action === 'baseline' && !waiters.length && readState(path.join(TR, 'logs')).proj.web.version === '1.0.0', 'balayage : version de départ notée sans redémarrage');
  w(PJ, 'package.json', JSON.stringify({ name: 'proj', version: '1.1.0' }));
  sweep({ root: TR, logsDir: path.join(TR, 'logs'), launch: (a) => { waiters.push(a); return { ok: true }; } });
  ok(waiters.length === 1 && waiters[0].version === '1.1.0' && projectVersion(PJ) === '1.1.0', 'balayage : version livrée ⇒ une attente de redémarrage lancée');

  section('6a. Service « restartOnDelivery » SANS commande de relance (0.246.1) : signalé, jamais en silence');
  // Chef request (2026-12-01): « un service déclaré avec "restartOnDelivery": true mais SANS argv est aujourd'hui ignoré
  // en silence à la livraison […] Fais-le signaler » (tuteurMaths-site delivered 1.5.0 → 1.8.0, still serving 1.4.0).
  const noArgv = { check: { url: 'http://x/' }, restartOnDelivery: true, versionUrl: 'http://x/api/version' };
  ok(undeliverableServices({ operations: { services: { site: noArgv, ok: svc, emptyArgv: { ...noArgv, argv: [] }, off: { check: {} } } } }).map(s => s.name).join() === 'site,emptyArgv'
    && !deliveryServices({ operations: { services: { site: noArgv } } }).length, 'détection : restartOnDelivery sans argv (absent ou vide) ; un service sans restartOnDelivery n’est pas concerné');
  const TN = path.join(R, 'troot-noargv'), PN = path.join(R, 'proj-noargv');
  w(PN, 'package.json', JSON.stringify({ name: 'site', version: '1.5.0' }));
  w(PN, '.orchestrateur/pipeline.json', JSON.stringify({ operations: { services: { 'site-web': noArgv } } }));
  w(TN, 'config.json', JSON.stringify({ conductor: 'chef', projects: [{ name: 'siteproj', path: PN }] }));
  const warned = [], nWaiters = [];
  const sweepN = () => sweep({ root: TN, logsDir: path.join(TN, 'logs'), launch: (a) => { nWaiters.push(a); return { ok: true }; }, warn: (a) => warned.push(a) });
  const n1 = sweepN();
  ok(n1.length === 1 && n1[0].action === 'no-argv' && n1[0].warned && warned.length === 1 && !nWaiters.length
    && /service site-web déclaré restartOnDelivery sans commande de relance : non relancé/.test(warned[0].text) && /1\.5\.0/.test(warned[0].text), `livraison : le chef est prévenu (« ${warned[0]?.text} »)`);
  const st1 = readState(path.join(TN, 'logs')).siteproj?.['site-web'];
  ok(st1?.status === 'no-argv' && st1.version === '1.5.0' && /non relancé/.test(st1.why), 'trace dans l’état des relances (logs/service-rollout.json) : statut no-argv, version, raison');
  sweepN();
  ok(warned.length === 1, 'même version : prévenu une seule fois, pas à chaque fin de tour');
  w(PN, 'package.json', JSON.stringify({ name: 'site', version: '1.8.0' }));
  sweepN();
  ok(warned.length === 2 && /1\.8\.0/.test(warned[1].text), 'nouvelle version livrée, toujours sans commande : prévenu de nouveau');
  w(PN, '.orchestrateur/pipeline.json', JSON.stringify({ operations: { services: { 'site-web': { ...noArgv, argv: ['node', 'restart.mjs'] } } } }));
  sweepN();
  ok(nWaiters.length === 1 && nWaiters[0].version === '1.8.0' && warned.length === 2, 'commande ajoutée : la version livrée jamais mise en service est relancée aussitôt');
  w(PN, '.orchestrateur/pipeline.json', JSON.stringify({ operations: { services: { 'site-web': noArgv } } }));
  const decl = checkDeclarations({ root: TN });
  ok(decl.length === 1 && decl[0].project === 'siteproj' && decl[0].service === 'site-web' && /sans commande de relance/.test(decl[0].text), 'contrôle des déclarations (service-rollout.mjs check) : le service est listé');
  ok(/undeliverableServices\(readJson\(path\.join\(cwd, '\.orchestrateur', 'pipeline\.json'\)\)\)/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8'))
    && /\*\*Services\*\*/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8')), 'rapport de livraison d’une exécution de pipeline : section « Services » avec l’avertissement');

  section('6b. Projet Python (exigence 2026-11-20) : version lue, livraison détectée, service redémarré');
  const PY = path.join(R, 'pyproj'), TP = path.join(R, 'troot-py');
  w(PY, 'pyproject.toml', '[project]\nname = "bilingual-kdp"\nversion = "1.9.1"  # current\ndependencies = ["lxml"]\n\n[tool.pytest.ini_options]\nversion = "0.0.1"\n');
  w(PY, '.orchestrateur/pipeline.json', JSON.stringify({ operations: { services: { dash: svc } } }));
  w(TP, 'config.json', JSON.stringify({ conductor: 'chef', projects: [{ name: 'pyproj', path: PY }] }));
  ok(projectVersion(PY) === '1.9.1', 'pyproject.toml [project].version lu (pas la clé d’une autre section)', projectVersion(PY));
  const pyWaiters = [];
  const launchPy = (a) => { pyWaiters.push(a); return { ok: true }; };
  const p1 = sweep({ root: TP, logsDir: path.join(TP, 'logs'), launch: launchPy });
  ok(p1[0]?.action === 'baseline' && p1[0].version === '1.9.1' && !pyWaiters.length, 'projet Python : version de départ notée sans redémarrage');
  w(PY, 'pyproject.toml', '[project]\nname = "bilingual-kdp"\nversion = "1.9.2"\n');
  sweep({ root: TP, logsDir: path.join(TP, 'logs'), launch: launchPy });
  ok(pyWaiters.length === 1 && pyWaiters[0].version === '1.9.2' && pyWaiters[0].service === 'dash', 'projet Python : nouvelle version livrée ⇒ redémarrage du service quand personne ne l’utilise', JSON.stringify(pyWaiters));
  w(PY, 'pyproject.toml', '[tool.poetry]\nname = "kdp"\nversion = "2.0.0"\n');
  ok(projectVersion(PY) === '2.0.0', 'pyproject.toml [tool.poetry].version lu');
  w(PY, 'pyproject.toml', '[project]\nname = "bilingual-kdp"\ndynamic = ["version"]\n');
  w(PY, 'setup.cfg', '[metadata]\nname = kdp\nversion = 3.1.0\n');
  ok(projectVersion(PY) === '3.1.0', 'version dynamique ⇒ setup.cfg [metadata].version');
  w(PY, 'setup.cfg', '[metadata]\nversion = attr: bilingual_kdp.__version__\n');
  w(PY, 'src/aaa_other/__init__.py', '__version__ = "9.9.9"\n');
  w(PY, 'src/bilingual_kdp/__init__.py', '"""Pkg."""\n__version__: str = "3.2.0"\n');
  ok(projectVersion(PY) === '3.2.0', '« attr: » ⇒ __version__ du paquet du projet (src/<nom>/__init__.py), avant les autres paquets');

  section('7. Branchements');
  const src = (f) => fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
  ok(/armAutoRelease\(repo\)/.test(src('delivery-gate.mjs')) && /if \(v\.ok\) await armAutoRelease/.test(src('delivery-gate.mjs')), 'contrôle de livraison : armement seulement après acceptation');
  ok(/service-rollout\.mjs'\), 'sweep'/.test(src('dispatch.mjs')), 'fin de tour (dispatch.mjs) : balayage des services livrés');
  ok(/ORCH_AUTO_RELEASE: '0'/.test(src('suite-runner.mjs')), 'aucune suite ne peut armer une vraie mise en prod');
  // 0.196.0: through wmiCreateScript (no-window.cjs), the same Win32_Process Create with a hidden window.
  // 0.217.0: through THE launch of background processes (recorded in the production checkout).
  ok(/launchDetached\(prod, \{ kind: 'auto-release'/.test(src('auto-release.mjs').split('export function launchWatcher')[1] || '')
    && /wmiCreateScript\(cmd\)/.test(src('bg-processes.mjs').split('export function launchDetached')[1] || '')
    && /Win32_Process -MethodName Create/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'no-window.cjs'), 'utf8')), 'le veilleur part par Win32_Process Create (survit au tour et au redémarrage)');
} finally {
  g(D, ['worktree', 'remove', '--force', L]);
  if (!process.env.KEEP_AUTOREL_TMP) fs.rmSync(R, { recursive: true, force: true }); else console.log('tmp:', R);
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
