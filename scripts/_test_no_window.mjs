// No console window for any process the orchestrator or its tests start (0.196.0).
// User request (2026-11-23): « Il y a plein de fenetres node qui s'ouvrent et se
// ferment, de quoi s'agit-il ? », then « ok » to the fix. Protects:
//   1. every tracked file that uses child_process loads scripts/no-window.cjs
//      (static check: a new launch can't forget it);
//   2. every Win32_Process Create goes through wmiCreateScript (hidden window);
//   3. the patch: windowsHide true by default for every call shape, an explicit
//      false kept, the caller's options never mutated, ESM named imports follow,
//      node children get the patch through NODE_OPTIONS.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

const require = createRequire(import.meta.url);
const NW = require('./no-window.cjs');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'scripts', 'no-window.cjs');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };

// ── 1. static: every launcher loads the patch ────────────────────────────────
const tracked = execFileSync('git', ['ls-files', '*.mjs', '*.js', '*.cjs'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter(Boolean)
  .filter(f => !f.startsWith('public/') && !f.startsWith('docs/') && f !== 'scripts/no-window.cjs');
const LOAD_RE = /(?:^import\b[^\n]*?from\s*|^import\s*|\brequire\(\s*)['"]([^'"]*no-window\.cjs)['"]/m;
ok('chaque fichier qui utilise child_process charge no-window.cjs', () => {
  const missing = [];
  let users = 0;
  for (const f of tracked) {
    let text;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
    if (!text.includes('child_process')) continue;
    users++;
    const m = text.match(LOAD_RE);
    if (!m || path.resolve(path.dirname(path.join(ROOT, f)), m[1]) !== TARGET) missing.push(f);
  }
  assert.ok(users > 100, `trop peu de fichiers trouvés (${users}) : le contrôle ne voit plus le dépôt`);
  assert.deepEqual(missing, [], `fichiers qui lancent des processus sans charger scripts/no-window.cjs :\n${missing.join('\n')}`);
});

ok('tout Win32_Process Create passe par wmiCreateScript (fenêtre cachée)', () => {
  const raw = [];
  let users = 0;
  for (const f of tracked) {
    if (f.startsWith('scripts/_test_')) continue;
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if (/\bwmiCreateScript\(/.test(text)) users++;
    // The musicians' prompt shows such a command for THEM to run (« DÉTACHÉ (PowerShell : … »): text, not a launch.
    const lines = text.split(/\r?\n/).filter(l => /Win32_Process\s+-MethodName\s+Create/.test(l) && !/DÉTACHÉ/.test(l));
    if (lines.length) raw.push(f);
  }
  assert.deepEqual(raw, [], `lancement WMI sans wmiCreateScript :\n${raw.join('\n')}`);
  // 0.217.0: every detached background launch goes through launchDetached (scripts/bg-processes.mjs),
  // the one remaining caller of wmiCreateScript (auto-release, engine, production jump, verifications).
  assert.ok(users >= 1 && /\bwmiCreateScript\(/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'bg-processes.mjs'), 'utf8')), `lanceur WMI détaché attendu (launchDetached) : ${users}`);
});

ok('wmiCreateScript : fenêtre cachée, apostrophes échappées', () => {
  const s = NW.wmiCreateScript(`"C:\\node.exe" "x.mjs" --say 'hi'`);
  assert.match(s, /Win32_ProcessStartup -ClientOnly -Property @\{ShowWindow=\[uint16\]0\}/);
  assert.match(s, /ProcessStartupInformation=\$si/);
  assert.ok(s.includes(`--say ''hi''`), s);
});

// ── 2. the patch, pure ───────────────────────────────────────────────────────
ok('windowsHide par défaut pour chaque forme d’appel', () => {
  const cb = () => {};
  const cases = [
    ['spawn', ['node'], 1], ['spawn', ['node', ['a']], 2], ['spawn', ['node', ['a'], { cwd: 'x' }], 2],
    ['spawn', ['node', { cwd: 'x' }], 1], ['spawn', ['node', undefined, { cwd: 'x' }], 2],
    ['spawnSync', ['node', ['a'], { encoding: 'utf8' }], 2], ['execFileSync', ['git', ['status']], 2],
    ['execFile', ['git', ['status'], cb], 2], ['execFile', ['git', cb], 1], ['execFile', ['git', ['s'], { cwd: 'x' }, cb], 2],
    ['exec', ['dir'], 1], ['exec', ['dir', cb], 1], ['exec', ['dir', { cwd: 'x' }, cb], 1], ['execSync', ['dir', { stdio: 'pipe' }], 1],
    ['fork', ['x.mjs'], 1], ['fork', ['x.mjs', ['a'], { silent: true }], 2],
  ];
  for (const [kind, args, i] of cases) {
    const out = NW.hiddenArgs(kind, args, false, {});
    assert.equal(out[i].windowsHide, true, `${kind} ${JSON.stringify(args)}`);
    if (typeof args.at(-1) === 'function') assert.equal(typeof out.at(-1), 'function', `${kind}: rappel gardé en dernier`);
    for (const k of Object.keys(args[i] && typeof args[i] === 'object' ? args[i] : {})) assert.equal(out[i][k], args[i][k], `${kind}: option ${k} gardée`);
  }
});

ok('un windowsHide:false explicite est gardé ; les options reçues ne sont jamais modifiées', () => {
  const opts = Object.freeze({ windowsHide: false, cwd: 'x' });
  const out = NW.hiddenArgs('spawn', ['node', ['a'], opts], true, { NODE_OPTIONS: '' });
  assert.equal(out[2].windowsHide, false);
  assert.notEqual(out[2], opts);
  const env = Object.freeze({ A: '1' });
  const o2 = Object.freeze({ env });
  const out2 = NW.hiddenOptions(o2, true, {});
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(out2.env.A, '1');
  assert.ok(out2.env.NODE_OPTIONS.includes(NW.SELF));
  assert.equal(NW.withSelf(NW.withSelf('--max-old-space-size=99')), `--max-old-space-size=99 --require "${NW.SELF}"`);
});

// ── 3. the patch, live ───────────────────────────────────────────────────────
ok('appel réel : le lanceur reçoit windowsHide (CJS et import nommé ESM)', () => {
  const probe = `
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const cp = require('node:child_process');
    const seen = [];
    for (const k of ['spawn', 'spawnSync', 'execFileSync']) { const o = cp[k]; cp[k] = (...a) => { seen.push([k, a.find(x => x && typeof x === 'object' && !Array.isArray(x))]); return o.call(cp, process.execPath, ['-e', '0'], { stdio: 'ignore' }); }; }
    // This child already got the patch through NODE_OPTIONS: load it again over the recorder.
    delete require.cache[${JSON.stringify(TARGET)}]; global.__orchNoWindow = false;
    require(${JSON.stringify(TARGET)});
    const esm = await import('node:child_process');
    esm.spawnSync('x', ['y']);
    cp.execFileSync('x', { cwd: '.' });
    cp.spawn('x', ['y'], { windowsHide: false });
    console.log(JSON.stringify(seen.map(([k, o]) => [k, o && o.windowsHide])));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), [['spawnSync', true], ['execFileSync', true], ['spawn', false]]);
});

ok('un enfant node reçoit le correctif par NODE_OPTIONS, même avec un env explicite', () => {
  const r = spawnSync(process.execPath, ['-e', 'console.log(String(global.__orchNoWindow)+"|"+process.env.NODE_OPTIONS)'],
    { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(r.status, 0, r.stderr);
  const [loaded, opts] = r.stdout.trim().split('|');
  assert.equal(loaded, 'true');
  // The patch that is active here: ours, unless this process already got another
  // copy's through NODE_OPTIONS (a --ref snapshot run by the main checkout) — that
  // one loaded first, so it is the one handed to children.
  const inherited = /--require "([^"]*\/no-window\.cjs)"/.exec(String(process.env.NODE_OPTIONS || ''))?.[1];
  const active = inherited && fs.existsSync(inherited) ? inherited : NW.SELF;
  assert.ok(opts.includes(`--require "${active}"`), opts);
});

console.log(`no-window : ${n} contrôles OK`);
