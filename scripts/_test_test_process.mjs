#!/usr/bin/env node
// ============================================================================
// scripts/_test_test_process.mjs — a test command leaves nothing behind; a suite
// that never ends is diagnosed, not replayed; targeted tests deduced (0.194.0)
// ============================================================================
//
// User request (2026-11-23): « si c'est modifier le pipeline pour que tout teste
// qui lance un navigateur headless le ferme quand il a fini alors c'est à
// Orchestrateur de le faire […] je ne comprends pas pourquoi tu laisses rejouer
// des tests qui ne servent à rien et qui font perdre énormément de temps ».
// A project's tests left headless browsers open: the suite never ended (stopped
// at its 25 min timeout, no test failing), the browsers survived, and whole runs
// replayed the same step for hours.
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. pure rules: process tree across a dead parent, reused pid excluded,
//      leftovers named with the test that started them, « stuck » suite;
//   2. real processes, sync and async launchers: a detached process holding the
//      output → the command ends within seconds, the process is named and
//      killed; a hung command → stopped at its timeout, every process killed; an
//      orphan never sampled → found by the command's private temp folder;
//      regression.mjs's suite runner the same;
//   3. every launcher of a test command goes through test-process.mjs;
//   4. diagnosis: cause « lingering_process », no « relancer l’étape » nor
//      « allonger le délai »; the chef may settle it; a run cut at its deadline
//      while the command itself still ran (its tree = work in progress) is a
//      timeout, never « corriger la fermeture » (0.219.4);
//   5. real dispatch.mjs + engine: a step whose suite is held open by a leftover
//      process pauses after ONE attempt (never replayed), the process is dead;
//   6. targeted command deduced without the script's own globs, for a .venv
//      pytest, vitest/jest, Gradle with options; report and declaration tool.
//
//   node scripts/_test_test_process.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as TP from './test-process.mjs';
import * as E from './pipeline-engine.mjs';
import * as S from './pipeline-speed.mjs';
import * as TT from './targeted-tests.mjs';
import { runNode } from './suite-runner.mjs';
import { diagnosePause, smartMenu, fixMenu, checkMenu, OPTION_KEYS } from './pause-diagnosis.mjs';
import { PROCESS_KINDS, CHEF_KEYS } from './process-pause.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-testproc-'));

// A « test » that starts a detached long-lived process (a browser) sharing its output, then exits.
const leakScript = (pidFile, { exitCode = 0, profile = false } = {}) => {
  const f = path.join(T, `leak-${Math.random().toString(36).slice(2)}.cjs`);
  fs.writeFileSync(f, `const os=require('os'),fs=require('fs');
const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)','--',${profile ? "'--headless','--user-data-dir='+os.tmpdir()+'\\\\\\\\prof'" : "'--headless'"}],{stdio:${profile ? "'ignore'" : "'inherit'"},detached:true,windowsHide:true});
c.unref();fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));console.log('✔ fake test (1ms)');process.exitCode=${exitCode};`);
  return f;
};
const readPid = (f) => Number(fs.readFileSync(f, 'utf8'));

try {
  // ---------------------------------------------------------------------------
  section('1. Règles pures : arbre, orphelin, pid réutilisé, nom des restes, suite bloquée');
  {
    const procs = [
      { pid: 100, ppid: 1, created: '2026-11-23T10:00:00.0Z', name: 'node.exe', cmd: 'node runner' },
      { pid: 101, ppid: 100, created: '2026-11-23T10:00:01.0Z', name: 'cmd.exe', cmd: 'cmd /c npm test' },
      { pid: 102, ppid: 101, created: '2026-11-23T10:00:02.0Z', name: 'node.exe', cmd: 'node --test tests/browser.test.mjs' },
      { pid: 103, ppid: 102, created: '2026-11-23T10:00:03.0Z', name: 'chrome.exe', cmd: 'chrome --headless --user-data-dir=X' },
      { pid: 200, ppid: 1, created: '2026-11-23T09:00:00.0Z', name: 'chrome.exe', cmd: 'chrome (user)' },
    ];
    const tr = TP.createTracker(100);
    ok([...tr.observe(procs).keys()].sort().join() === '100,101,102,103', 'arbre suivi : la commande et ce qu’elle a lancé, jamais un autre navigateur', [...tr.observe(procs).keys()]);
    // The test process dies: chrome's parent is gone; still ours.
    const later = procs.filter(p => p.pid !== 102 && p.pid !== 101 && p.pid !== 100);
    const m = tr.observe(later);
    ok(m.has(103) && !m.has(200), 'parent mort : le navigateur reste rattaché à la commande (vu une fois)');
    // Pid 103 reused by another program: not ours.
    const reused = [{ pid: 103, ppid: 1, created: '2026-11-23T11:00:00.0Z', name: 'notepad.exe', cmd: '' }, { pid: 300, ppid: 103, created: '2026-11-23T11:00:01.0Z', name: 'x.exe', cmd: '' }];
    const m2 = TP.treeOf(reused, 100, tr.known());
    ok(!m2.has(103) && !m2.has(300), 'pid réutilisé (autre heure de création) : ni lui ni ses enfants ne sont touchés');
    // A pid noted by the hook after a listing began is judged on a later listing,
    // never taken as "gone before any sample" on that one (missed leftovers, 2026-11-26).
    const at = Date.parse('2026-11-23T10:00:05.0Z');
    const late = TP.createTracker(100, { since: '2026-11-23T09:59:00.0Z' });
    late.addRoot(500, at);
    const before = Object.assign([procs[0]], { takenAt: at - 1000 });
    late.observe(before);
    const det = { pid: 500, ppid: 102, created: '2026-11-23T10:00:04.9Z', name: 'node.exe', cmd: 'node -e x' };
    const after = Object.assign([procs[0], det], { takenAt: at + 1000 });
    ok(late.observe(after).has(500), 'pid noté après le début d’un relevé : jugé sur le relevé suivant, reconnu');
    const marker = TP.createTracker(999, { marker: 'C:\\Temp\\orch-cmd-x\\tmp' });
    ok(marker.observe([{ pid: 400, ppid: 77, created: '2026-11-23T10:00:00Z', name: 'chrome.exe', cmd: 'chrome --user-data-dir=C:/Temp/orch-cmd-x/tmp/prof' }]).has(400), 'orphelin jamais vu : reconnu par le dossier temporaire privé de la commande');
    const left = TP.describeLeftovers(new Map([[103, procs[3]], [101, procs[1]]]), new Map(procs.map(p => [p.pid, p])));
    ok(left[0].name === 'chrome.exe' && left[0].browser && left[0].headless && left[0].owner === 'tests/browser.test.mjs', 'reste nommé : navigateur d’abord, headless, lancé par le test', left);
    ok(/chrome\.exe ×1 \(headless, lancé par tests\/browser\.test\.mjs\)/.test(TP.leftoverText(left)), `texte : « ${TP.leftoverText(left)} »`);
    ok(TP.suiteStuck({ timedOut: true }) && TP.suiteStuck({ heldOpen: true, code: 1, leftovers: [{}] }) && !TP.suiteStuck({ timedOut: true }, true) && !TP.suiteStuck({ heldOpen: true, code: 0, leftovers: [{}] }),
      'suite bloquée = délai dépassé ou sortie gardée ouverte, sans test en échec nommé ; verte = jamais');
    const env = TP.privateTempEnv({ TEMP: 'A', PATH: 'p' }, 'B');
    ok(env.TEMP === 'B' && env.TMP === 'B' && env.PATH === 'p' && /orchestrateur-suite-locks$/.test(env.ORCH_SUITE_LOCK_DIR), 'dossier temporaire privé ; les verrous de suite restent communs à la machine');
    ok(TP.notedPids('12 5\n12 5\n40 12\nx\n').join() === '12,40', 'pids notés par le crochet des processus node de la commande');
    const he = TP.privateTempEnv({ NODE_OPTIONS: '--max-old-space-size=4096' }, 'B', 'P');
    ok(he.ORCH_TEST_PIDS === 'P' && he.NODE_OPTIONS.startsWith('--max-old-space-size=4096 --require') && TP.privateTempEnv(he, 'C', 'Q').NODE_OPTIONS === he.NODE_OPTIONS, 'crochet ajouté aux options de node, une seule fois, options existantes gardées');
    const foreign = TP.withOwnHook('--max-old-space-size=4096 --require "I:/orchestrateur/scripts/test-process-hook.cjs" -r C:/x/test-process-hook.cjs --trace-warnings', 'D:/dev/scripts/test-process-hook.cjs');
    ok(foreign === '--max-old-space-size=4096 --trace-warnings --require "D:/dev/scripts/test-process-hook.cjs"', 'crochet d’une autre copie (vérification lancée par la prod) remplacé par celui-ci, autres options gardées', foreign);
    ok(TP.parseProcessList('12|4|2026-11-23T10:00:00.0000000Z|chrome.exe|chrome --headless\n', { platform: 'win32' })[0].name === 'chrome.exe', 'lecture de la table des processus (Windows)');
  }

  // ---------------------------------------------------------------------------
  section('2. Vrais processus : rien ne survit à une commande de tests');
  {
    const p1 = path.join(T, 'p1.pid');
    let t0 = Date.now();
    const r = TP.runTestCommandSync({ cwd: T, command: process.execPath, args: [leakScript(p1)], shell: false, timeoutMs: 120_000, sampleMs: 1000 });
    ok(r.ok && r.code === 0 && Date.now() - t0 < 30_000, `sortie gardée ouverte par un processus détaché : la commande finit quand même (${Date.now() - t0} ms), son code gardé`, r);
    ok(r.heldOpen && r.leftovers.some(l => l.headless) && /fermés/.test(r.out), `processus resté ouvert nommé dans la sortie (${r.leftoverText})`, r.out);
    ok(!alive(readPid(p1)), 'il a été fermé');

    // An outer launcher from another copy (the production verify-job running these
    // tests, 2026-11-26) already put ITS hook in NODE_OPTIONS: an older format that
    // claims the process and notes pids without their time. Leftovers must still be found.
    const oldHookDir = path.join(T, 'other-copy');
    fs.mkdirSync(oldHookDir, { recursive: true });
    const oldHook = path.join(oldHookDir, 'test-process-hook.cjs').replace(/\\/g, '/');
    fs.writeFileSync(oldHook, `const f=process.env.ORCH_TEST_PIDS;if(f&&!global.__orchTestPidsHook){global.__orchTestPidsHook=true;const cp=require('child_process'),fs=require('fs');const o=cp.spawn;cp.spawn=function(...a){const c=o.apply(this,a);try{fs.appendFileSync(f,c.pid+' '+process.pid+'\\n')}catch{}return c};try{require('module').syncBuiltinESMExports()}catch{}}`);
    const p1b = path.join(T, 'p1b.pid');
    const rb = TP.runTestCommandSync({ cwd: T, command: process.execPath, args: [leakScript(p1b)], shell: false, timeoutMs: 120_000, sampleMs: 1000,
      env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${oldHook}"`.trim(), ORCH_TEST_PIDS: path.join(T, 'outer-pids.log') } });
    ok(rb.leftovers.some(l => l.headless) && !alive(readPid(p1b)), `crochet ancien d’une autre copie déjà chargé : le processus resté ouvert est quand même trouvé et fermé (${rb.leftoverText})`, rb);

    const p2 = path.join(T, 'p2.pid');
    t0 = Date.now();
    const hang = `"${process.execPath}" -e "require('fs').writeFileSync(process.argv[1],String(require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}).pid));setInterval(()=>{},1000)" "${p2}"`;
    const h = TP.runTestCommandSync({ cwd: T, command: hang, timeoutMs: 4000, sampleMs: 1000 });
    ok(h.timedOut && !h.ok && Date.now() - t0 < 30_000, `commande bloquée : arrêtée à son délai (${Date.now() - t0} ms)`, h);
    ok(fs.existsSync(p2) && !alive(readPid(p2)) && h.leftovers.length >= 2, `à son délai, tout l’arbre est fermé, pas seulement le shell (${h.leftoverText})`, h);
    // 0.219.4: the command itself still running at its deadline is flagged — its tree was work
    // in progress, not processes left behind; a command that exited is never flagged.
    ok(h.leftovers.filter(l => l.command).length === 1 && TP.cutAtDeadline(h) && /encore en cours/.test(h.out) && !/restés ouverts/.test(h.out),
      'délai atteint, commande encore en cours : marquée, la sortie dit « encore en cours », jamais « restés ouverts »', h.leftovers);
    ok(!r.leftovers.some(l => l.command) && !TP.cutAtDeadline(r), 'commande terminée, processus laissé derrière : jamais marqué « en cours »', r.leftovers);

    const p3 = path.join(T, 'p3.pid');
    const o = TP.runTestCommandSync({ cwd: T, command: process.execPath, args: [leakScript(p3, { profile: true })], shell: false, timeoutMs: 60_000, sampleMs: 600_000 });
    ok(o.ok && o.leftovers.length === 1 && !alive(readPid(p3)), 'orphelin né et abandonné entre deux relevés : retrouvé par le dossier temporaire privé et fermé', o);

    const p4 = path.join(T, 'p4.pid');
    const a = await TP.runTestCommandAsync({ cwd: T, command: process.execPath, args: [leakScript(p4, { exitCode: 1 })], timeoutMs: 120_000, sampleMs: 1000 });
    ok(a.code === 1 && a.heldOpen && a.leftovers.length === 1 && !alive(readPid(p4)), 'lanceur asynchrone (non-régression a posteriori) : même règle, code gardé', a);

    const p5 = path.join(T, 'p5.pid');
    const n = await runNode(leakScript(p5), T, 120_000);
    ok(n.code === 0 && n.leftovers?.length === 1 && !alive(readPid(p5)), 'suites de regression.mjs : un processus laissé par une suite est fermé', n);
  }

  // ---------------------------------------------------------------------------
  section('3. Chaque lanceur d’une commande de tests passe par test-process.mjs');
  {
    for (const f of ['pipeline-engine.mjs', 'clean-copy-check.mjs', 'release-tree-check.mjs', 'test-catalog.mjs', 'idle-regression-runner.mjs', 'suite-runner.mjs', 'lanes.mjs', 'pipeline-onboard.mjs']) {
      const src = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
      ok(/from '\.\/test-process\.mjs'/.test(src) && !/spawnSync\((command|testCommand|a\.shell)/.test(src), `${f} : lancement par test-process.mjs`);
    }
    const eng = fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8');
    ok(!/TICK_CHILD/.test(eng) && /runTestCommandSync\(\{ cwd, command, env, timeoutMs/.test(eng), 'moteur : plus de lanceur à lui (l’ancien ne tuait que le shell)');
  }

  // ---------------------------------------------------------------------------
  section('4. Diagnostic : processus resté ouvert, jamais « relancer » ni « allonger »');
  {
    const leftovers = [{ pid: 1, name: 'chrome.exe', browser: true, headless: true, owner: 'tests/browser.test.mjs' }];
    const test = { ok: false, code: null, timedOut: true, ms: 1_500_000, out: '✔ a (1ms)\n', leftovers };
    const named = 'ℹ tests 1\nℹ pass 0\nℹ fail 1\n\n✖ failing tests:\n\ntest at test/a.test.mjs:3:1\n✖ adds (1.1ms)\n  AssertionError [ERR_ASSERTION]: 2 == 3\n';
    ok(E.testStuck(test) && !E.testStuck({ ...test, out: named }) && !E.testStuck({ ...test, timedOut: false, code: 0, ok: true }), 'suite bloquée reconnue ; un vrai échec nommé ne l’est pas, une suite verte non plus');
    const why = E.suiteFailWhy('la suite échoue encore', 'npm test', test);
    ok(/chrome\.exe/.test(why) && /fermés/.test(why) && /telle quelle/.test(why), 'motif de l’étape : le processus resté ouvert est nommé', why);
    ok(E.incidentStartOutcome({ ...test, timedOut: false, heldOpen: true, code: 1 }).red === false, 'départ d’un Incident bloqué par un processus : ne « reproduit » pas le problème');
    const d = diagnosePause({ limit: 'criteria', step: { id: 'vert' }, why, testOutput: test.out, test: { code: null, timedOut: true, ms: 1_500_000, leftovers } });
    ok(d.kind === 'lingering_process' && /chrome\.exe/.test(d.cause) && /tests\/browser\.test\.mjs/.test(d.cause), 'cause « lingering_process », processus et test nommés', d);
    const menu = fixMenu(d, smartMenu(d, { step: { id: 'vert' } }));
    const keys = menu.options.map(o => o.key);
    ok(!checkMenu(d, menu).length && menu.recommend.key === 'corriger la fermeture' && !keys.includes('relancer l’étape') && !keys.includes('allonger le délai') && !keys.includes('continuer'),
      `choix : ${keys.join(', ')} — ni relancer, ni allonger le délai`, keys);
    ok(keys.every(k => OPTION_KEYS[k]) && menu.options.find(o => o.key === 'corriger la fermeture')?.effect?.message, 'mot du menu reconnu ; consigne précise transmise à l’étape');
    ok(PROCESS_KINDS.includes('lingering_process') && CHEF_KEYS.includes('corriger la fermeture'), 'pause de processus : le chef peut la trancher');

    // Run p-20261127T131756-bcc958 (2026-11-27): a delivery check of 126 suites cut at 30 min.
    // The processes closed (cmd.exe ×1, node.exe ×4, git.exe ×1) were the run in progress, the
    // command itself among them; no test leaked anything. Diagnosed as a timeout, never
    // « corriger la fermeture » of a test that does not exist.
    const inFlight = [{ pid: 10, name: 'cmd.exe', command: true }, { pid: 11, name: 'node.exe', cmd: 'node scripts/regression-files.mjs' },
      { pid: 12, name: 'node.exe', cmd: 'node scripts/_test_lane_pipeline.mjs' }, { pid: 13, name: 'git.exe', cmd: 'git worktree add' }];
    const cut = { ok: false, code: null, timedOut: true, ms: 1_801_184, out: '  ok  [suite] _test_lane_end_wake.mjs — 51 ok, 0 échec(s) (13 s, exit 0)\n', leftovers: inFlight };
    ok(TP.cutAtDeadline(cut) && !TP.cutAtDeadline({ ...cut, leftovers: [...inFlight, leftovers[0]] }) && !TP.cutAtDeadline({ ...cut, timedOut: false, heldOpen: true }),
      'coupée au délai = délai + commande encore en cours, sans navigateur ; un navigateur ou une sortie gardée ouverte restent des processus restés ouverts');
    const whyCut = E.suiteFailWhy('la suite échoue après la livraison', 'node scripts/regression-files.mjs', cut);
    ok(/encore à son délai/.test(whyCut) && !/restés ouverts/.test(whyCut), 'motif : commande encore en cours à son délai, pas « restés ouverts »', whyCut);
    const dc = diagnosePause({ limit: 'criteria', step: { id: 'livrer' }, why: whyCut, testOutput: cut.out, test: { code: null, timedOut: true, ms: cut.ms, leftovers: inFlight } });
    ok(dc.kind === 'suite_timeout' && /30 min/.test(dc.cause) && dc.evidence.some(e => /encore en cours au délai/.test(e.text) && /git\.exe/.test(e.text)),
      `cause « délai dépassé » (${dc.kind}), processus en cours cités en preuve`, dc);
    const mc = fixMenu(dc, smartMenu(dc, { step: { id: 'livrer' } }));
    ok(!checkMenu(dc, mc).length && !mc.options.some(o => o.key === 'corriger la fermeture'), `choix sans « corriger la fermeture » : ${mc.options.map(o => o.key).join(', ')}`);
  }

  // ---------------------------------------------------------------------------
  section('5. Bout en bout : une étape dont la suite est gardée ouverte n’est jamais rejouée');
  {
    const R = path.join(T, 'root');
    fs.mkdirSync(path.join(R, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(R, 'chef'));
    const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });
    const dir = path.join(R, 'P');
    for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const runs = path.join(T, 'gate-runs.txt'), leakPid = path.join(T, 'gate-leak.pid');
    // Green at the start; once a test file is added, the « suite » starts a detached process sharing its
    // output and exits 1 without naming any failing test (a browser left open by a new test).
    fs.writeFileSync(path.join(dir, 'gate.cjs'), `const fs=require('fs'),cp=require('child_process');fs.appendFileSync(${JSON.stringify(runs)},'x\\n');
const n=fs.readdirSync('test').length;
if(n<=1){process.exit(cp.spawnSync(process.execPath,['--test'],{stdio:'inherit'}).status)}
const c=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)','--','--headless'],{stdio:'inherit',detached:true,windowsHide:true});c.unref();
fs.writeFileSync(${JSON.stringify(leakPid)},String(c.pid));console.log('running…');process.exitCode=1;`);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module' }, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
    fs.writeFileSync(path.join(dir, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
    fs.writeFileSync(path.join(dir, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
    fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node gate.cjs', testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md', scanCommands: [] }));
    g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(R, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
      projects: [{ name: 'chef', path: path.join(R, 'chef') }, { name: 'P', path: dir }] }));
    fs.writeFileSync(path.join(R, 'model-routing.json'), JSON.stringify({ version: 2, history: [], enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES },
      assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } } }, null, 2));
    const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: R, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9',
      ORCH_PIPE_PROGRESS_MS: '200', ORCH_AUTO_RELEASE: '0', ORCH_TEST_LIST: '0', ORCH_TEST_TREE_SAMPLE_MS: '1000' };
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME', 'GITLEAKS_BIN', 'ORCH_REQUEST_ID']) delete env[k];
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', 'ajoute une fonction double', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--test', 'processus resté ouvert'],
      { env, encoding: 'utf8', timeout: 300_000, windowsHide: true });
    const evs = fs.readFileSync(path.join(R, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
    const st = run ? JSON.parse(fs.readFileSync(path.join(R, 'logs', 'runs', run, 'run.json'), 'utf8')) : null;
    const stuck = evs.find(e => e.subtype === 'pipeline_suite_stuck');
    ok(st?.status === 'paused' && !!stuck, `exécution en pause dès la suite bloquée (${st?.status}, ${Math.round((Date.now() - t0) / 1000)} s)`, `${r.stdout}${r.stderr}`.slice(-1500));
    ok(stuck?.pipeline?.attempt === 1, `l’étape n’a été essayée qu’une fois (essai ${stuck?.pipeline?.attempt}), jamais rejouée telle quelle`, stuck);
    const n = fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0;
    ok(n === 2, `la suite a tourné 2 fois : départ + l’essai (${n})`);
    ok(st?.diagnosis?.kind === 'lingering_process' && !(st?.diagnosis?.options || []).some(o => o.key === 'relancer l’étape'), `pause : cause « processus resté ouvert » (${st?.diagnosis?.kind})`, st?.diagnosis);
    ok(evs.some(e => e.subtype === 'pipeline_leftover_processes' && /fermés par l’orchestrateur/.test(e.text)), 'journal du musicien : processus fermés, nommés');
    ok(fs.existsSync(leakPid) && !alive(readPid(leakPid)), 'le processus laissé par la suite est mort');
  }

  // ---------------------------------------------------------------------------
  section('6. Tests ciblés : déduits sans les motifs de la suite entière ; rapport et déclaration');
  {
    const K = path.join(T, 'k');
    fs.mkdirSync(path.join(K, 'tests'), { recursive: true });
    const pkg = (test) => fs.writeFileSync(path.join(K, 'package.json'), JSON.stringify({ name: 'k', scripts: { test } }));
    pkg('node --test "tests/*.test.mjs"');
    ok(S.targetedCommand(K, { testCommand: 'npm test' }, ['tests/a.test.mjs']).command === 'node --test tests/a.test.mjs', 'motif de la suite retiré : seul le fichier choisi tourne');
    pkg('node --test --import ./test/setup.ts "test/**/*.test.ts"');
    ok(S.targetedCommand(K, { testCommand: 'npm test' }, ['test/a.test.ts']).command === 'node --test --import ./test/setup.ts test/a.test.ts', 'options gardées, valeurs comprises');
    pkg('vitest run tests/unit tests/integration');
    ok(S.targetedCommand(K, { testCommand: 'npm test' }, ['tests/unit/a.test.ts']).command === 'npx vitest run tests/unit/a.test.ts', 'vitest : déduit, par npx');
    ok(S.targetedCommand(K, { testCommand: '.venv\\Scripts\\python.exe -m pytest' }, ['tests/test_a.py']).command === '.venv\\Scripts\\python.exe -m pytest -q tests/test_a.py', 'pytest d’un .venv : déduit');
    const gr = S.targetedCommand(K, { testCommand: '.\\gradlew.bat testDebugUnitTest -q "-Dorg.gradle.java.home=C:/jdk"' }, ['app/src/test/FooTest.kt']).command;
    ok(gr === '.\\gradlew.bat testDebugUnitTest -q "-Dorg.gradle.java.home=C:/jdk" --tests "*.FooTest"', 'Gradle avec options après la tâche : déduit', gr);
    pkg('node scripts/run-tests.mjs');
    fs.mkdirSync(path.join(K, 'scripts'));
    fs.writeFileSync(path.join(K, 'scripts', 'run-tests.mjs'), 'const files = process.argv.slice(2);\n');
    ok(TT.targetedStatus(K, { testCommand: 'npm test' }).status === 'missing' && TT.suggestTargeted(K, { testCommand: 'npm test' })?.command === 'node scripts/run-tests.mjs {files}',
      'lanceur à soi (cas psyAI) : non déduit, commande proposée par le rapport');
    const pj = '{\n  "testCommand": "npm test",\n  "testGlobs": ["tests/**"],\n  "operations": { "x": ["a", "b"] }\n}\n';
    const w = TT.withTargetedLine(pj, 'node scripts/run-tests.mjs {files}');
    ok(JSON.parse(w).targetedTestCommand === 'node scripts/run-tests.mjs {files}' && w.includes('"operations": { "x": ["a", "b"] }'), 'déclaration : une ligne ajoutée, le reste du fichier intact', w);
    // Declaration on a real repository: refused while a run is paused, then checked and committed.
    g0(K);
    fs.writeFileSync(path.join(K, 'tests', 'a.test.mjs'), "import { test } from 'node:test';\ntest('a', () => {});\n");
    fs.writeFileSync(path.join(K, 'scripts', 'run-tests.mjs'), "import { spawnSync } from 'node:child_process';\nprocess.exit(spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit' }).status);\n");
    fs.mkdirSync(path.join(K, '.orchestrateur'));
    fs.writeFileSync(path.join(K, '.orchestrateur', 'pipeline.json'), pj);
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'add', '-A'], { cwd: K });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'init'], { cwd: K });
    const L = path.join(T, 'klogs');
    fs.mkdirSync(path.join(L, 'runs', 'p-1'), { recursive: true });
    fs.writeFileSync(path.join(L, 'runs', 'p-1', 'run.json'), JSON.stringify({ project: 'k', status: 'paused' }));
    const busy = TT.declareTargeted({ dir: K, project: 'k', command: 'node scripts/run-tests.mjs {files}', logsDir: L });
    ok(!busy.ok && busy.busy && /en pause/.test(busy.why), 'projet avec une exécution en pause : refusé, rien écrit', busy);
    fs.writeFileSync(path.join(L, 'runs', 'p-1', 'run.json'), JSON.stringify({ project: 'k', status: 'done' }));
    ok(!TT.declareTargeted({ dir: K, project: 'k', command: 'node scripts/run-tests.mjs', logsDir: L }).ok, 'commande sans {files} : refusée');
    const done = TT.declareTargeted({ dir: K, project: 'k', command: 'node scripts/run-tests.mjs {files}', logsDir: L });
    const head = spawnSync('git', ['show', '--stat', '--format=%s', 'HEAD'], { cwd: K, encoding: 'utf8' }).stdout;
    ok(done.ok && done.probe === 'tests/a.test.mjs' && /declare targetedTestCommand/.test(head) && /pipeline\.json/.test(head) && !/run-tests/.test(head.split('\n').slice(1).join('\n')),
      'vérifiée sur un fichier de test, puis commit de ce seul fichier (aucun push)', { done, head });
    ok(TT.targetedStatus(K, JSON.parse(fs.readFileSync(path.join(K, '.orchestrateur', 'pipeline.json'), 'utf8'))).status === 'declared', 'le rapport la voit déclarée');
  }
} finally {
  try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* best effort */ }
}

function g0(dir) { spawnSync('git', ['init', '-q'], { cwd: dir }); }

console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
