#!/usr/bin/env node
// ============================================================================
// scripts/_test_codex_session_bridge.mjs — codex runs in the user's session when
// its sandbox is down in session 0
// ============================================================================
//
// User request (2026-12-17), verbatim: « Utilises codex sur ma session pour
// passer les tests en attendant. Possible ? »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. sandbox down in session 0 + user logged on: the codex command runs through
//      the interactive-session bridge; output and exit code come back;
//   2. sandbox healthy: the command runs directly, the bridge is not used;
//   3. no user logged on: visible failure with a stable code, nothing runs and
//      nothing is handed to another model;
//   4. the codex arguments are passed unchanged (the sandbox is never disabled);
//   5. no token or key in the task command line, none left on disk, and the
//      Anthropic API key never reaches codex;
//   6. dispatch.mjs (pipeline steps assigned to codex) goes through this module.
//
// Contract of scripts/codex-session.mjs:
//   runCodex({ command, args, cwd, env, input, jobDir, onStdout,
//              sandboxOk, userSession, launch, startTimeoutMs })
//     → { via: 'direct' | 'user-session' | null, code, stderr, errorCode }
//   sandboxOk()   → is the codex sandbox usable from the current session?
//   userSession() → is the user logged on interactively?
//   launch({ file, args }) → start that program in the user's session (default:
//                 an interactive scheduled task); it inherits nothing from here.
// The three are doubles here: no real codex, no real scheduled task.
//
//   node scripts/_test_codex_session_bridge.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bridge-'));

// The codex double: journals what it received, echoes stdin, exits with 7.
const callsFile = path.join(tmp, 'calls.ndjson');
const fake = path.join(tmp, 'fake-codex.mjs');
fs.writeFileSync(fake, `
import fs from 'node:fs';
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), input,
    anthropic: process.env.ANTHROPIC_API_KEY || null, gateway: process.env.ORCH_GATEWAY_TOKEN || null }) + '\\n');
  process.stdout.write('{"type":"turn.completed","echo":' + JSON.stringify(input) + '}\\n');
  process.stderr.write('avertissement du double\\n');
  process.exitCode = 7;
});
`);
const calls = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse) : []);

const GATEWAY = 'jeton-passerelle-fixture-0123456789';
const ANTHROPIC = 'sk-ant-fixture-0123456789';
const ARGS = ['exec', '--approve-for-me', '--skip-git-repo-check', '--json', '-'];
const cwd = path.join(tmp, 'projet');
fs.mkdirSync(cwd);

// The interactive session double: a fresh environment, nothing from the caller.
const launches = [];
const sessionEnv = Object.fromEntries(['SystemRoot', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE']
  .filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
const launch = async (spec) => {
  launches.push(spec);
  spawn(spec.file, spec.args, { env: sessionEnv, windowsHide: true, stdio: 'ignore' });
};

console.log('\n── 1. Bac à sable en panne en session 0 : codex passe par la session de l’utilisateur');
let M = null;
try { M = await import(pathToFileURL(path.join(ROOT, 'scripts', 'codex-session.mjs')).href); }
catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
t('un pont vers la session de l’utilisateur existe (scripts/codex-session.mjs, runCodex)', typeof M?.runCodex === 'function',
  'aucun pont : codex reste inutilisable tant que son bac à sable échoue en session 0');

if (typeof M?.runCodex === 'function') {
  let n = 0;
  const run = async (over = {}) => {
    let out = '';
    const jobDir = path.join(tmp, `job-${++n}`);
    const r = await M.runCodex({
      command: process.execPath, args: [fake, ...ARGS], cwd, input: 'consigne é ✓', jobDir,
      env: { ...process.env, ORCH_GATEWAY_TOKEN: GATEWAY, ANTHROPIC_API_KEY: ANTHROPIC },
      onStdout: (d) => { out += d; },
      sandboxOk: async () => false, userSession: async () => true, launch, startTimeoutMs: 20_000,
      ...over,
    });
    return { ...r, out, jobDir };
  };
  const filesUnder = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')) : []);

  const r = await run();
  t('la commande passe par le pont', r.via === 'user-session' && launches.length === 1, JSON.stringify(r));
  t('la sortie revient', r.out.includes('"turn.completed"') && r.out.includes('consigne é ✓'), r.out);
  t('le code de sortie et la sortie d’erreur reviennent', r.code === 7 && /avertissement du double/.test(r.stderr || ''), JSON.stringify(r));
  const c = calls()[0];
  t('arguments inchangés (bac à sable jamais désactivé)', JSON.stringify(c?.args) === JSON.stringify(ARGS), JSON.stringify(c?.args));
  t('même dossier de travail', !!c && path.resolve(c.cwd).toLowerCase() === path.resolve(cwd).toLowerCase(), c?.cwd);
  t('le jeton de passerelle atteint codex', c?.gateway === GATEWAY);
  t('la clé Anthropic n’atteint jamais codex', !!c && c.anthropic === null);
  const taskLine = JSON.stringify(launches);
  t('aucun jeton ni clé dans la ligne de commande de la tâche', !taskLine.includes(GATEWAY) && !taskLine.includes(ANTHROPIC), taskLine);
  t('aucun jeton ni clé laissé sur disque après le tour', !filesUnder(r.jobDir).some(s => s.includes(GATEWAY) || s.includes(ANTHROPIC)));

  console.log('\n── 2. Bac à sable sain : exécution directe');
  const before = launches.length;
  const d = await run({ sandboxOk: async () => true });
  t('exécution directe, pont non utilisé', d.via === 'direct' && d.code === 7 && launches.length === before && d.out.includes('turn.completed'), JSON.stringify(d));

  console.log('\n── 3. Aucune session utilisateur : échec visible, code stable');
  const ran = calls().length;
  const no = await run({ userSession: async () => false });
  t('code stable CODEX_NO_USER_SESSION', no.errorCode === 'CODEX_NO_USER_SESSION' && no.code !== 0, JSON.stringify(no));
  t('rien n’est exécuté ni lancé', calls().length === ran && launches.length === before);
  const stuck = await run({ launch: async () => {}, startTimeoutMs: 1_000 });
  t('tâche qui ne démarre pas : échec avec code stable, jamais une attente sans fin', stuck.errorCode === 'CODEX_BRIDGE_NO_START' && stuck.code !== 0, JSON.stringify(stuck));
  const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'failure-codes.json'), 'utf8')).codes;
  t('les deux codes sont au registre des causes d’échec', !!registry.CODEX_NO_USER_SESSION && !!registry.CODEX_BRIDGE_NO_START);
}

console.log('\n── 4. Les étapes confiées à codex passent par le pont');
const dispatch = fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8');
t('dispatch.mjs lance codex par codex-session.mjs', /codex-session\.mjs/.test(dispatch));

if (typeof M?.runCodex === 'function') {
  const waitFor = async (cond, ms = 30_000) => {
    for (const end = Date.now() + ms; Date.now() < end;) { if (cond()) return true; await new Promise(r => setTimeout(r, 200)); }
    return cond();
  };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const readPid = (f) => (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) || 0 : 0);
  const stop = (pid) => { if (pid && alive(pid)) { try { process.kill(pid); } catch { /* gone */ } } };

  // A codex that never ends, and leaves its pid behind.
  const hang = path.join(tmp, 'hang-codex.mjs');
  fs.writeFileSync(hang, "import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], String(process.pid));\nsetInterval(() => {}, 1000);\n");
  // A codex whose sandbox probe succeeds or fails on demand.
  const probed = path.join(tmp, 'probed-codex.mjs');
  fs.writeFileSync(probed, "process.exitCode = process.argv[2] === 'sandbox' && process.env.FAKE_SANDBOX === 'ok' ? 0 : 1;\n");

  console.log('\n── 5. Commande lancée par dispatch.mjs : codex lui-même, ou le relais');
  const { CODEX_BIN: _override, ...noOverride } = process.env;
  const jobBase = path.join(tmp, 'spawn-spec');
  const spec = (over = {}) => M.codexSpawnSpec({
    command: process.execPath, prefixArgs: [probed], args: ARGS, jobBase, platform: 'win32',
    env: { ...noOverride, FAKE_SANDBOX: 'down' }, ...over,
  });
  const isDirect = (x, command = process.execPath) => x.bridged === false && x.command === command && JSON.stringify(x.args) === JSON.stringify([probed, ...ARGS]);
  const healthy = await spec({ env: { ...noOverride, FAKE_SANDBOX: 'ok' } });
  t('bac à sable sain : codex lancé directement', isDirect(healthy), JSON.stringify(healthy));
  const forced = await spec({ env: { ...noOverride, CODEX_BIN: probed } });
  t('CODEX_BIN imposé : lancé tel quel', isDirect(forced), JSON.stringify(forced));
  const viaCmd = await spec({ command: 'C:\\Windows\\System32\\cmd.exe' });
  t('lancement par cmd.exe : inchangé', isDirect(viaCmd, 'C:\\Windows\\System32\\cmd.exe'), JSON.stringify(viaCmd));
  const elsewhere = await spec({ platform: 'linux' });
  t('hors Windows : inchangé', isDirect(elsewhere), JSON.stringify(elsewhere));
  const down = await spec();
  t('bac à sable en panne : le relais reçoit la commande et les arguments inchangés',
    down.bridged === true && down.command === process.execPath && /codex-session\.mjs$/.test(down.args[0])
    && JSON.stringify(down.args.slice(1)) === JSON.stringify(['--proxy', jobBase, '--', process.execPath, probed, ...ARGS]), JSON.stringify(down));
  t('le tour codex de dispatch.mjs lance la commande choisie par codexSpawnSpec',
    /codexSpawnSpec\(\{/.test(dispatch) && /spawn\(run\.command, run\.args,/.test(dispatch));

  console.log('\n── 6. Le relais réellement lancé (--proxy)');
  // In the proxy process only, \`quser\` and \`powershell\` are doubles: no real
  // scheduled task. PATH is emptied, so a missed double fails instead of running.
  const launched = path.join(tmp, 'launched.ndjson');
  const preload = path.join(tmp, 'fake-session.mjs');
  fs.writeFileSync(preload, [
    "import cp from 'node:child_process';",
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "cp.execFile = (file, args, opts, cb) => {",
    "  if (file === 'quser.exe') { setImmediate(cb, null, process.env.FAKE_LOGGED_ON === '1' ? 'USERNAME\\n>' + os.userInfo().username + ' console 1\\n' : ''); return; }",
    "  if (file !== 'powershell.exe') { setImmediate(cb, new Error('unexpected ' + file), '', ''); return; }",
    "  const script = args[args.length - 1];",
    "  const m = /\"([^\"]+)\" \"([^\"]+)\" \"--runner\" \"([^\"]+)\"/.exec(script);",
    "  if (m) {",
    "    fs.appendFileSync(" + JSON.stringify(launched) + ", JSON.stringify(script) + '\\n');",
    "    const env = JSON.parse(process.env.FAKE_SESSION_ENV);",
    "    cp.spawn(m[1], [m[2], '--runner', m[3]], { env, detached: true, windowsHide: true, stdio: 'ignore' }).unref();",
    "  }",
    "  setImmediate(cb, null, '', '');",
    "};",
    "syncBuiltinESMExports();",
  ].join('\n'));
  const proxyBase = path.join(tmp, 'proxy-jobs');
  const startProxy = (command, { loggedOn = true } = {}) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, path.join(ROOT, 'scripts', 'codex-session.mjs'), '--proxy', proxyBase, '--', ...command], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, PATH: tmp, FAKE_LOGGED_ON: loggedOn ? '1' : '0', FAKE_SESSION_ENV: JSON.stringify(sessionEnv), ORCH_GATEWAY_TOKEN: GATEWAY, ANTHROPIC_API_KEY: ANTHROPIC },
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    child.stdin.on('error', () => {});
    const closed = new Promise(res => child.on('close', code => res({ code, out, err })));
    return { child, closed };
  };
  const launchedLines = () => (fs.existsSync(launched) ? fs.readFileSync(launched, 'utf8').trim().split('\n') : []);
  const jobsLeft = () => (fs.existsSync(proxyBase) ? fs.readdirSync(proxyBase) : []);

  const calledBefore = calls().length;
  const ok = startProxy([process.execPath, fake, ...ARGS]);
  ok.child.stdin.end('consigne du tour é ✓');
  const okr = await ok.closed;
  const seen = calls()[calledBefore];
  t('l’entrée du relais arrive à codex, arguments inchangés', seen?.input === 'consigne du tour é ✓' && JSON.stringify(seen?.args) === JSON.stringify(ARGS), JSON.stringify(seen) + okr.err);
  t('sortie, sortie d’erreur et code de sortie rendus par le relais', okr.code === 7 && okr.out.includes('turn.completed') && okr.err.includes('avertissement du double'), JSON.stringify(okr));
  t('une tâche demandée, sans jeton ni clé dans sa définition', launchedLines().length === 1 && !launchedLines()[0].includes(GATEWAY) && !launchedLines()[0].includes(ANTHROPIC), launchedLines().join(' '));
  t('jeton de passerelle transmis, clé Anthropic jamais', seen?.gateway === GATEWAY && seen?.anthropic === null);
  t('dossier de travail du relais effacé', jobsLeft().length === 0, jobsLeft().join(' '));

  const none = startProxy([process.execPath, fake, ...ARGS], { loggedOn: false });
  none.child.stdin.end('x');
  const nr = await none.closed;
  let event = null;
  try { event = JSON.parse(nr.out.trim().split('\n').pop()); } catch { /* asserted below */ }
  t('personne de connecté : événement turn.failed avec le code stable, sortie en échec',
    nr.code !== 0 && event?.type === 'turn.failed' && /CODEX_NO_USER_SESSION/.test(event?.error?.message || '') && launchedLines().length === 1, JSON.stringify(nr));

  console.log('\n── 7. Tour coupé : codex s’arrête aussi');
  const pidFile = path.join(tmp, 'hang-proxy.pid');
  const cut = startProxy([process.execPath, hang, pidFile]);
  cut.child.stdin.end('x');
  const started = await waitFor(() => readPid(pidFile) > 0);
  const codexPid = readPid(pidFile);
  cut.child.kill();
  await cut.closed;
  t('relais tué : codex, lancé dans l’autre session, est arrêté', started && await waitFor(() => !alive(codexPid)), 'pid ' + codexPid);
  stop(codexPid);

  console.log('\n── 8. Lancement disparu en cours de route');
  const gone = await M.runCodex({
    command: process.execPath, args: [fake], cwd, input: 'x', jobDir: path.join(tmp, 'job-lost'), env: process.env,
    sandboxOk: async () => false, userSession: async () => true, startTimeoutMs: 20_000,
    // Started, then silent for longer than the accepted delay.
    launch: async ({ args }) => {
      const beat = path.join(args[args.length - 1], 'alive');
      fs.writeFileSync(beat, '0');
      const old = new Date(Date.now() - 10 * 60_000);
      fs.utimesSync(beat, old, old);
    },
  });
  t('code stable CODEX_BRIDGE_LOST, jamais une attente sans fin', gone.errorCode === 'CODEX_BRIDGE_LOST' && gone.code !== 0, JSON.stringify(gone));
  const codes = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'failure-codes.json'), 'utf8')).codes;
  t('CODEX_BRIDGE_LOST est au registre des causes d’échec', !!codes.CODEX_BRIDGE_LOST);
}

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp dir */ }
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
