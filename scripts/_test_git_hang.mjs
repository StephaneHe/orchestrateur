#!/usr/bin/env node
// ============================================================================
// scripts/_test_git_hang.mjs — a git launched by the orchestrator can never
// freeze a turn: time limit, closed stdin, real binary, clear error (0.192.3)
// ============================================================================
//
// Incident (2026-11-22, collection_trad, twice): `git write-tree` (« tests
// ciblés » step) then `git hash-object -w --stdin-paths` (start of a resumed
// run) stayed 5 to 11 min, the turn went STALLED until the chef killed git.
//
// Request (user, 2026-11-23), verbatim: « Chaque appel git de l'orchestrateur
// doit avoir un délai et une entrée fermée, et s'il échoue, l'erreur doit
// remonter clairement au lieu de figer le tour. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. no script of the orchestrator spawns git directly: everything goes
//      through scripts/git-run.mjs (static scan);
//   2. a git that never answers is stopped at its limit, WITH what it started
//      (grandchild holding the pipes), the result says so in plain words, the
//      reporters are told, and the call returns;
//   3. git's stdin is closed (end of input at once) unless input is given;
//   4. the Git for Windows launcher (Git\cmd\git.exe) is replaced by the real
//      binary; limits per command, overridable by env;
//   5. the engine: a git that does not answer makes snapshot() throw a clear
//      GitFailure, and a pipeline turn ends with `system/git_timeout` and an
//      error result `error_git` in the musician's log, instead of freezing;
//   6. snapshot() writes only the objects the store lacks (an existing loose
//      object is not « refreshed »: the cause of the minutes), a new file's
//      object is written (restore needs it);
//   7. the suite lock's content identity writes nothing in the repository and
//      follows the content (same ⇒ same, changed ⇒ different, .claude ignored);
//      worktreeTree seeded from the checkout's index gives the true tree.
//
//   node scripts/_test_git_hang.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync, gitSubcommand, gitTimeoutMs, realGitPath, onGitTimeout, gitCommand, DEFAULT_TIMEOUT_MS, LONG_TIMEOUT_MS } from './git-run.mjs';
import { snapshot, runPipeline } from './pipeline-engine.mjs';
import { contentFingerprint } from './suite-lock.mjs';
import { worktreeTree } from './item-review.mjs';
import { worktreeTree as gateTree } from './delivery-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 600)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-git-hang-'));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const realGit = (cwd, ...a) => spawnSync(gitCommand()[0], ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

// A fake git: `hang` never answers and starts a grandchild that holds the
// pipes; `stdin` reports the bytes read until end of input.
const fake = path.join(tmp, 'fake-git.mjs');
fs.writeFileSync(fake, `import fs from 'node:fs'; import { spawn } from 'node:child_process';
const mode = process.env.FAKE_GIT_MODE || 'hang';
if (process.argv.includes('--grandchild')) { setInterval(() => {}, 1e6); }
else if (mode === 'stdin') { let n = 0; process.stdin.on('data', d => n += d.length).on('end', () => { process.stdout.write('eof ' + n + '\\n'); }); }
else { const c = spawn(process.execPath, [process.argv[1], '--grandchild'], { stdio: 'inherit' }); fs.writeFileSync(process.env.FAKE_GIT_PIDS, process.pid + ' ' + c.pid); setInterval(() => {}, 1e6); }
`);
const withFake = (env, fn) => {
  const saved = { ...process.env };
  Object.assign(process.env, { ORCH_GIT_BIN: JSON.stringify([process.execPath, fake]) }, env);
  try { return fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
};

try {
  // -------------------------------------------------------------------------
  section('1. Aucun script ne lance git directement');
  {
    const files = [...fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => f.endsWith('.mjs') && !f.startsWith('_test_') && f !== 'git-run.mjs').map(f => path.join('scripts', f)),
      ...fs.readdirSync(ROOT).filter(f => /\.m?js$/.test(f)), ...fs.readdirSync(path.join(ROOT, 'src')).filter(f => f.endsWith('.mjs')).map(f => path.join('src', f))];
    const direct = /\b(?:spawnSync|spawn|execFileSync|execFile|execSync|exec)\(\s*['"`]git(?:\.exe)?['"`\s]/;
    const bad = files.filter(f => fs.existsSync(path.join(ROOT, f)) && direct.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    ok(bad.length === 0, `${files.length} fichiers : aucun appel direct à git hors de git-run.mjs`, bad);
  }

  // -------------------------------------------------------------------------
  section('2. Un git qui ne répond jamais est arrêté, avec ce qu’il a lancé');
  {
    const pidsFile = path.join(tmp, 'pids.txt');
    const seen = [];
    const stop = onGitTimeout(f => seen.push(f));
    const t0 = Date.now();
    const r = withFake({ FAKE_GIT_MODE: 'hang', FAKE_GIT_PIDS: pidsFile, ORCH_GIT_TIMEOUT_MS: '1500' }, () => gitSync(['-C', tmp, 'write-tree'], { encoding: 'utf8' }));
    const ms = Date.now() - t0;
    stop();
    ok(r.timedOut === true && r.status === null, 'le résultat dit « délai dépassé » (status null, timedOut)', { status: r.status, timedOut: r.timedOut });
    ok(ms < 40_000, `l’appel rend la main (${ms} ms pour un délai de 1,5 s)`);
    ok(/\[orchestrateur\] git ne répond plus : « git -C .* write-tree »/.test(r.stderr) && /arrêté après 2 s/.test(r.stderr), 'stderr dit clairement quelle commande, où, et après combien de temps', r.stderr);
    ok(seen.length === 1 && seen[0].args.includes('write-tree') && seen[0].cwd === tmp, 'les rapporteurs enregistrés sont prévenus', seen);
    const [gitPid, grandPid] = fs.readFileSync(pidsFile, 'utf8').trim().split(' ').map(Number);
    const deadline = Date.now() + 10_000;
    while ((alive(gitPid) || alive(grandPid)) && Date.now() < deadline) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},200)']);
    ok(!alive(gitPid), 'le git bloqué est tué');
    ok(!alive(grandPid), 'ce qu’il avait lancé (qui tenait ses sorties) est tué aussi');
  }

  // -------------------------------------------------------------------------
  section('3. Entrée standard fermée');
  {
    const r = withFake({ FAKE_GIT_MODE: 'stdin', ORCH_GIT_TIMEOUT_MS: '20000' }, () => gitSync(['status'], { encoding: 'utf8' }));
    ok(r.status === 0 && /^eof 0\b/.test(r.stdout) && !r.timedOut, 'sans input : fin d’entrée immédiate (eof 0)', { status: r.status, out: r.stdout, err: r.stderr });
    const r2 = withFake({ FAKE_GIT_MODE: 'stdin', ORCH_GIT_TIMEOUT_MS: '20000' }, () => gitSync(['hash-object', '--stdin-paths'], { input: 'a\nb\n', encoding: 'utf8' }));
    ok(r2.status === 0 && /^eof 4\b/.test(r2.stdout), 'avec input : reçu puis fermé (eof 4)', r2.stdout);
    const r3 = withFake({ FAKE_GIT_MODE: 'stdin', ORCH_GIT_TIMEOUT_MS: '20000' }, () => gitSync(['status'], { encoding: 'utf8', stdio: 'inherit' }));
    ok(r3.status === 0 && !r3.timedOut, 'même avec stdio « inherit » demandé, l’entrée n’est jamais celle du parent', r3.status);
  }

  // -------------------------------------------------------------------------
  section('4. Vrai binaire, délais par commande');
  {
    const exists = (f) => f.replace(/\\/g, '/') === 'C:/Program Files/Git/mingw64/bin/git.exe';
    ok(realGitPath('C:\\Program Files\\Git\\cmd\\git.exe', exists).replace(/\\/g, '/') === 'C:/Program Files/Git/mingw64/bin/git.exe', 'le lanceur Git\\cmd\\git.exe → mingw64\\bin\\git.exe');
    ok(realGitPath('C:\\Program Files\\Git\\bin\\git.exe', exists).replace(/\\/g, '/') === 'C:/Program Files/Git/mingw64/bin/git.exe', 'le lanceur Git\\bin\\git.exe aussi');
    ok(realGitPath('/usr/bin/git', () => false) === '/usr/bin/git', 'un autre chemin reste tel quel');
    ok(gitSubcommand(['-C', 'x', '-c', 'a=b', 'write-tree']) === 'write-tree' && gitSubcommand(['--no-pager', 'commit', '-m', 'x']) === 'commit', 'la sous-commande est lue après les options globales');
    ok(gitTimeoutMs(['-C', 'x', 'write-tree'], {}) === DEFAULT_TIMEOUT_MS && gitTimeoutMs(['-C', 'x', 'commit'], {}) === LONG_TIMEOUT_MS, 'délai court par défaut, long pour une commande qui lance des hooks');
    ok(gitTimeoutMs(['write-tree'], { ORCH_GIT_TIMEOUT_MS: '5000' }) === 5000 && gitTimeoutMs(['push'], { ORCH_GIT_LONG_TIMEOUT_MS: '7000' }) === 7000, 'réglables par l’environnement');
    if (process.platform === 'win32') {
      const bin = gitCommand()[0];
      ok(!/[\\/]cmd[\\/]git\.exe$/i.test(bin), `git résolu sans le lanceur : ${bin}`);
    }
  }

  // -------------------------------------------------------------------------
  section('5. Moteur : erreur claire au lieu d’un tour figé');
  {
    const repo = path.join(tmp, 'repo5');
    fs.mkdirSync(repo);
    realGit(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    realGit(repo, 'add', '-A'); realGit(repo, 'commit', '-q', '-m', 'a');
    let err = null;
    withFake({ FAKE_GIT_MODE: 'hang', FAKE_GIT_PIDS: path.join(tmp, 'pids5.txt'), ORCH_GIT_TIMEOUT_MS: '1500' }, () => { try { snapshot(repo); } catch (e) { err = e; } });
    ok(err && err.gitFailure === true && err.timedOut === true, 'snapshot() lève une GitFailure (jamais une empreinte vide ou fausse)', err && err.message);
    ok(err && /Impossible de .* : git ne répond plus/.test(err.message), 'le message dit ce qui n’a pas pu être fait et pourquoi', err && err.message);

    const logsDir = path.join(tmp, 'logs5');
    fs.mkdirSync(logsDir);
    const log = path.join(logsDir, 'p5.jsonl');
    const code = await withFake({ FAKE_GIT_MODE: 'hang', FAKE_GIT_PIDS: path.join(tmp, 'pids5b.txt'), ORCH_GIT_TIMEOUT_MS: '1500' }, () => runPipeline({
      root: tmp, logsDir, project: { name: 'p5', path: repo }, projectName: 'p5', prompt: 'Pourquoi ?', pipeline: 'discussion', mode: null,
      dispatchScript: path.join(HERE, 'dispatch.mjs'), promptForLog: 'Pourquoi ?', testLabel: 'git figé' }));
    const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
    const timeout = events.find(e => e.subtype === 'git_timeout');
    const result = events.filter(e => e.type === 'result').pop();
    ok(code === 1, `le tour se termine (code ${code})`);
    ok(timeout && /git ne répond plus/.test(timeout.text), 'system/git_timeout écrit dans le journal du musicien', events.map(e => e.subtype || e.type));
    ok(result && result.subtype === 'error_git' && result.is_error === true && /git ne répond plus/.test(result.result) && /continuer/.test(result.result), 'result error_git : la cause et la reprise, en clair', result);
  }

  // -------------------------------------------------------------------------
  section('6. snapshot() n’écrit que les objets absents');
  {
    const repo = path.join(tmp, 'repo6');
    fs.mkdirSync(repo);
    realGit(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'old.txt'), 'old content\n');
    realGit(repo, 'add', '-A'); realGit(repo, 'commit', '-q', '-m', 'old');
    const oldHash = realGit(repo, 'rev-parse', 'HEAD:old.txt').stdout.trim();
    const objFile = path.join(repo, '.git', 'objects', oldHash.slice(0, 2), oldHash.slice(2));
    const past = new Date('2020-01-01T00:00:00Z');
    fs.chmodSync(objFile, 0o644); fs.utimesSync(objFile, past, past); fs.chmodSync(objFile, 0o444);
    fs.writeFileSync(path.join(repo, 'new.txt'), 'brand new content\n');
    const snap = snapshot(repo);
    ok(snap.get('old.txt') === oldHash, 'empreinte d’un fichier inchangé = son objet existant');
    ok(fs.statSync(objFile).mtimeMs === past.getTime(), 'l’objet existant n’est pas « rafraîchi » (date inchangée)', new Date(fs.statSync(objFile).mtimeMs).toISOString());
    const newHash = snap.get('new.txt');
    ok(newHash && realGit(repo, 'cat-file', '-e', newHash).status === 0, 'l’objet d’un nouveau fichier est écrit (la restauration le relit)');
    ok(realGit(repo, 'cat-file', 'blob', newHash).stdout === 'brand new content\n', 'son contenu est relisible');
  }

  // -------------------------------------------------------------------------
  section('7. Empreinte du verrou de suite, arbre depuis l’index');
  {
    const repo = path.join(tmp, 'repo7');
    fs.mkdirSync(repo);
    realGit(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    realGit(repo, 'add', '-A'); realGit(repo, 'commit', '-q', '-m', 'a');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b untracked\n');
    const count = () => realGit(repo, 'count-objects').stdout.trim();
    const before = count();
    const f1 = contentFingerprint(repo);
    ok(/^fp:[0-9a-f]{40}$/.test(f1), 'une empreinte du contenu', f1);
    ok(count() === before, 'aucun objet écrit dans le dépôt', { before, after: count() });
    ok(contentFingerprint(repo) === f1, 'même contenu ⇒ même empreinte');
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'settings.local.json'), '{}');
    ok(contentFingerprint(repo) === f1, '.claude/ (local à la machine) ne compte pas');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b changed\n');
    ok(contentFingerprint(repo) !== f1, 'contenu changé ⇒ autre empreinte');

    fs.rmSync(path.join(repo, '.claude'), { recursive: true, force: true }); // the gate's tree keeps .claude, worktreeTree drops it
    const idx = path.join(tmp, 'wt7.idx');
    const t = worktreeTree(repo, idx);
    ok(t && t === gateTree(repo), 'worktreeTree (index du dépôt en point de départ) = l’arbre réel de la copie', { t, gate: gateTree(repo) });
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
