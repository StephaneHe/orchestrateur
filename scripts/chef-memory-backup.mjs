#!/usr/bin/env node
// ============================================================================
// scripts/chef-memory-backup.mjs — versions the chef's memory files in a
// dedicated PRIVATE repository (user request 2026-12-16).
//
// Whitelist only: <memoryDir>/*.md, and from the chef folder CLAUDE.md,
// ETAT_COURANT.md, TODO_LIST.md and docs/chef/. Originals are only read.
// Before any push: visibility checked private, secrets scanned; otherwise
// status `blocked` (the caller tells the chef). Never a forced push. No model.
// A commit on demand = a call with `message`.
//
//   node scripts/chef-memory-backup.mjs run [--message "<text>"]
//   node scripts/chef-memory-backup.mjs init --before <copy> [--resume]
// <copy> holds memory/, docs-chef/, CLAUDE.md, ETAT_COURANT.md, TODO_LIST.md (state before the cleanup).
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import { writeFileAtomic } from './atomic-file.mjs';

export const DEFAULT_REPO_DIR = 'I:\\Dev\\chef-memory';
export const DEFAULT_REMOTE = 'https://github.com/StephaneHe/chef-memory.git';
export const DEFAULT_SLUG = 'StephaneHe/chef-memory';
const GH_TIMEOUT_MS = 60_000; // a hung gh must not freeze the caller; timeout => not private => no push
const CHEF_FILES = ['CLAUDE.md', 'ETAT_COURANT.md', 'TODO_LIST.md'];
const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/, /sk-ant-[A-Za-z0-9_-]{20,}/,
  /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /xox[baprs]-[A-Za-z0-9-]{10,}/,
  // Generic formats: a named credential assigned a value of 8+ characters, and bearer tokens.
  /\b[\w.-]*(?:api[_-]?key|secret|passwd|password|pwd|token|mots?[ _-]de[ _-]passe)[\w.-]*(?:\*\*|__)?["'`]?\s*[:=](?:\*\*|__)?\s*["'`]?[^\s"'`<>,;]{8,}/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/, /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/, /\bAIza[0-9A-Za-z_-]{35}/,
  // More common formats: OpenAI keys, GitLab and npm tokens, JWTs, a password inside a connection URL.
  /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/, /\bglpat-[A-Za-z0-9_-]{20,}/, /\bnpm_[A-Za-z0-9]{36}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@]*:[^\s@\/]{3,}@[^\s\/]+/i,
];

const listFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(p) : [p];
  });
};

/** The whitelist as [source, relative destination] pairs. */
// docsDir: two sources store the chef documents in different folders; the repository path is always docs-chef/
export function whitelist({ memoryDir, chefDir, docsDir = path.join(chefDir, 'docs', 'chef') }) {
  const mem = fs.existsSync(memoryDir) ? fs.readdirSync(memoryDir).filter(f => f.endsWith('.md')) : [];
  return [
    ...mem.map(f => [path.join(memoryDir, f), path.posix.join('memory', f)]),
    ...CHEF_FILES.filter(f => fs.existsSync(path.join(chefDir, f))).map(f => [path.join(chefDir, f), f]),
    ...listFiles(docsDir).map(p => [p, path.posix.join('docs-chef', path.relative(docsDir, p).split(path.sep).join('/'))]),
  ];
}

export function findSecrets(pairs) {
  return pairs.filter(([src]) => { const t = fs.readFileSync(src, 'utf8'); return SECRET_PATTERNS.some(re => re.test(t)); })
    .map(([, rel]) => rel);
}

/**
 * Files whose lines ADDED by commits not yet on the remote hold a secret (a secret removed from the
 * files since is still in the history that would be pushed). Names only, never values.
 */
export function findSecretsInUnpushed(repoDir) {
  const o = gitSync(['-C', repoDir, '-c', 'core.quotepath=false', 'log', '-p', '--format=', '--no-color', 'HEAD', '--not', '--remotes=origin'], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }); // diffs of notes can exceed the 1 MiB default
  if (o.status !== 0) return { error: o.stderr || String(o.error || '') };
  const files = new Set(); // local accumulator, confined to this parse
  let current = ''; // cursor on the file of the diff being read, confined to this loop
  for (const line of o.stdout.split('\n')) {
    const h = /^\+\+\+ b\/([^\t]+)/.exec(line); // git appends a tab after a name holding spaces
    if (h) { current = h[1]; continue; }
    if (line.startsWith('+') && SECRET_PATTERNS.some(re => re.test(line.slice(1)))) files.add(current);
  }
  return { files: [...files] };
}

const GITLEAKS_FIXED_PATH = 'I:\\tools\\gitleaks\\gitleaks.exe';
const SCAN_TIMEOUT_MS = 120_000;
const GITLEAKS_SECRETS_EXIT = 2; // reserved: "leaks found"; any other non-zero code is a tool failure

/**
 * The real search: gitleaks (GITLEAKS_BIN, then the fixed location) on a staging copy of the whitelist,
 * with the default rules only (no inherited config or ignore file, `gitleaks:allow` ignored), plus the
 * regular expressions. Any failure (tool absent, exit code, unreadable report, timeout) is { error }.
 */
export async function scanWithGitleaks(pairs, { fixedPath = GITLEAKS_FIXED_PATH, timeoutMs = SCAN_TIMEOUT_MS } = {}) {
  const bin = [process.env.GITLEAKS_BIN, fixedPath].find(f => f && fs.existsSync(f));
  if (!bin) return { error: 'tool-absent' };
  const { spawnSync } = await import('node:child_process');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-scan-'));
  try {
    const root = path.join(stage, 'files');
    for (const [src, rel] of pairs) {
      const dst = path.join(root, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, fs.readFileSync(src));
    }
    const cfg = path.join(stage, 'config.toml');
    const ignoreDir = path.join(stage, 'ignore');
    const report = path.join(stage, 'report.json');
    fs.mkdirSync(ignoreDir);
    fs.writeFileSync(cfg, '[extend]\nuseDefault = true\n');
    const args = ['dir', root, '--config', cfg, '--gitleaks-ignore-path', ignoreDir, '--ignore-gitleaks-allow', '--no-banner', '--redact',
      '--exit-code', String(GITLEAKS_SECRETS_EXIT), '--report-format', 'json', '--report-path', report];
    // A .cmd/.bat needs cmd.exe; stdio ignored so a killed wrapper cannot hold a pipe open.
    const batch = /\.(cmd|bat)$/i.test(bin);
    const o = spawnSync(batch ? 'cmd.exe' : bin, batch ? ['/c', bin, ...args] : args, { stdio: 'ignore', windowsHide: true, timeout: timeoutMs });
    if (o.error || o.status === null || (o.status !== 0 && o.status !== GITLEAKS_SECRETS_EXIT)) return { error: 'tool-failed' };
    let leaks = [];
    if (o.status === GITLEAKS_SECRETS_EXIT || fs.existsSync(report)) {
      try { leaks = JSON.parse(fs.readFileSync(report, 'utf8')); } catch { return { error: 'report-unreadable' }; }
      if (!Array.isArray(leaks)) return { error: 'report-unreadable' };
    }
    if (o.status === GITLEAKS_SECRETS_EXIT && !leaks.length) return { error: 'report-unreadable' };
    const flagged = new Set(leaks.map(l => path.relative(root, String(l?.File || '')).split(path.sep).join('/')));
    return { files: [...new Set([...flagged, ...findSecrets(pairs)])] };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** True only when GitHub says the repository is private (needs `gh`). */
export async function ghIsPrivate(slug = DEFAULT_SLUG) {
  const { spawnSync } = await import('node:child_process');
  const o = spawnSync('gh', ['api', `repos/${slug}`, '--jq', '.private'], { encoding: 'utf8', windowsHide: true, timeout: GH_TIMEOUT_MS });
  return o.status === 0 && o.stdout.trim() === 'true';
}

/** "owner/repo" of a GitHub remote URL (https or ssh form); null for anything else. */
export function slugFromRemote(remote) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(remote).trim());
  return m ? m[1] : null;
}

const INIT_STATE = 'chef-memory-init.json'; // under .git: never versioned
const INIT_MESSAGES = ['chef memory: state before the cleanup', 'chef memory: current state'];
const initStatePath = (repoDir) => path.join(repoDir, '.git', INIT_STATE);
const readInitState = (repoDir) => { try { return JSON.parse(fs.readFileSync(initStatePath(repoDir), 'utf8')); } catch { return null; } };

export async function backupChefMemory({ repoDir = DEFAULT_REPO_DIR, memoryDir, chefDir, docsDir, remote = DEFAULT_REMOTE,
  checkPrivate = (slug) => (slug ? ghIsPrivate(slug) : false), message = `chef memory backup ${new Date().toISOString().slice(0, 10)}`,
  gitleaksFixedPath, scanTimeoutMs,
  // Set by initChefMemory only: initStep passes the incomplete-init guard, allowEmpty commits an identical
  // state, pushOnly sends the existing commits without touching the working tree.
  initStep = false, allowEmpty = false, pushOnly = false,
  // Injectable scanner: returns { files } or { error }; a throw or an error means the search is impossible.
  scanSecrets = (p) => scanWithGitleaks(p, { ...(gitleaksFixedPath ? { fixedPath: gitleaksFixedPath } : {}), ...(scanTimeoutMs ? { timeoutMs: scanTimeoutMs } : {}) }) }) {
  const git = (...args) => gitSync(['-C', repoDir, ...args], { encoding: 'utf8' });
  // An absent source is a mistake (wrong path, moved folder, missing disk), never a deliberate deletion.
  // A memory folder without any .md note counts as missing too: an emptied folder would otherwise wipe the repository.
  const hasNotes = fs.existsSync(memoryDir) && fs.readdirSync(memoryDir).some(f => f.endsWith('.md'));
  const missingSources = [hasNotes ? null : memoryDir, fs.existsSync(chefDir) ? null : chefDir].filter(Boolean);
  if (missingSources.length) return { status: 'blocked', reason: 'source-missing', files: missingSources };
  // An ordinary backup on an unfinished initialisation would put the current state before the old one.
  if (!initStep && fs.existsSync(initStatePath(repoDir)) && readInitState(repoDir)?.phase !== 'done') return { status: 'blocked', reason: 'init-incomplete' };
  const pairs = whitelist({ memoryDir, chefDir, ...(docsDir ? { docsDir } : {}) });
  // A search that cannot run is never read as "no secret": distinct reason, no raw error reported.
  const scan = await Promise.resolve().then(() => scanSecrets(pairs)).catch(() => ({ error: true }));
  if (!scan || scan.error !== undefined || !Array.isArray(scan.files)) return { status: 'blocked', reason: 'scan-failed', step: 'files' };
  if (scan.files.length) return { status: 'blocked', reason: 'secret', files: scan.files };

  // An existing non-empty folder without .git is not ours: we would `git init` it and empty it below.
  if (fs.existsSync(repoDir) && !fs.existsSync(path.join(repoDir, '.git')) && fs.readdirSync(repoDir).length > 0) {
    return { status: 'blocked', reason: 'repo-dir-foreign', files: [repoDir] };
  }
  fs.mkdirSync(repoDir, { recursive: true });
  // A failing git step must never be read as "nothing changed": report it, naming the step.
  const failed = (step, o) => ({ status: 'blocked', reason: 'git-failed', step, detail: o.stderr || String(o.error || '') });
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    const i = gitSync(['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    if (i.status !== 0) return failed('init', i);
  }
  const hasOrigin = git('remote', 'get-url', 'origin').status === 0;
  const rm = git('remote', hasOrigin ? 'set-url' : 'add', 'origin', remote);
  if (rm.status !== 0) return failed('remote', rm);

  // Empty the working tree (keep .git) so `add -A` can only ever see the whitelist copy:
  // a stray file would otherwise be committed without passing through findSecrets.
  for (const e of pushOnly ? [] : fs.readdirSync(repoDir)) if (e !== '.git') fs.rmSync(path.join(repoDir, e), { recursive: true, force: true });
  for (const [src, rel] of pushOnly ? [] : pairs) {
    const dst = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    // Not copyFileSync: it keeps the source mtime, and with the same size git's stat cache can then miss a changed file.
    fs.writeFileSync(dst, fs.readFileSync(src));
  }
  // Rebuild the index from the content: a same-size file rewritten within one timestamp tick must not be missed by the stat cache.
  if (!pushOnly) fs.rmSync(path.join(repoDir, '.git', 'index'), { force: true });
  const add = pushOnly ? null : git('add', '-A');
  if (add && add.status !== 0) return failed('add', add);
  const st = pushOnly ? null : git('status', '--porcelain');
  if (st && st.status !== 0) return failed('status', st);
  const dirty = !pushOnly && (allowEmpty || st.stdout.trim() !== '');
  if (dirty) {
    const c = git('-c', 'user.name=chef-memory-backup', '-c', 'user.email=chef-memory-backup@localhost', 'commit', ...(allowEmpty ? ['--allow-empty'] : []), '-m', message);
    if (c.status !== 0) return { status: 'blocked', reason: 'commit-failed', detail: c.stderr };
  }
  const rp = git('rev-parse', 'HEAD');
  if (rp.status !== 0) return failed('rev-parse', rp);
  const head = rp.stdout.trim();
  // An unreachable remote is not fatal here: the push below reports it as push-failed.
  const ls = git('ls-remote', 'origin', 'refs/heads/main');
  const remoteHead = ls.status === 0 ? (ls.stdout || '').split(/\s+/)[0] : '';
  if (!dirty && head === remoteHead) return { status: 'unchanged', commit: head };

  const leaked = findSecretsInUnpushed(repoDir);
  if (leaked.error !== undefined) return { status: 'blocked', reason: 'scan-failed', step: 'history', commit: head };
  if (leaked.files.length) return { status: 'blocked', reason: 'secret', files: leaked.files, commit: head };

  let isPrivate = false;
  try { isPrivate = (await checkPrivate(slugFromRemote(remote))) === true; } catch { isPrivate = false; }
  if (!isPrivate) return { status: 'blocked', reason: 'not-private', commit: head };
  const p = git('push', 'origin', 'HEAD:main');
  if (p.status !== 0) return { status: 'blocked', reason: 'push-failed', commit: head, detail: p.stderr };
  return { status: 'committed', commit: head };
}

/**
 * Initialises the repository with exactly two commits: the state before the cleanup (`before`),
 * then the current one (`now`). Refuses when any history exists. The phase is recorded before each
 * step, and `resume` reads what is already committed from the local history, so a killed process
 * can be completed: missing commits are added, existing ones pushed, never rewritten.
 */
export async function initChefMemory({ repoDir = DEFAULT_REPO_DIR, before, now, remote = DEFAULT_REMOTE, checkPrivate, resume = false }) {
  const git = (...args) => gitSync(['-C', repoDir, ...args], { encoding: 'utf8' });
  const hasGit = () => fs.existsSync(path.join(repoDir, '.git'));
  const log = hasGit() ? git('log', '--reverse', '--format=%s') : null;
  const committed = log?.status === 0 ? log.stdout.split('\n').filter(Boolean) : [];
  if (resume) {
    const s = readInitState(repoDir);
    // Without a state file, only a repository pointing at this remote with an init commit is resumable.
    const known = s ? s.remote === remote && s.phase !== 'done'
      : committed.length > 0 && git('remote', 'get-url', 'origin').stdout.trim() === remote;
    const isInitHistory = committed.length <= INIT_MESSAGES.length && committed.every((m, i) => m === INIT_MESSAGES[i]);
    if (!known || !isInitHistory) return { status: 'blocked', reason: 'init-resume-invalid' };
  } else {
    if (committed.length) return { status: 'blocked', reason: 'init-refused' };
    const ls = gitSync(['ls-remote', remote], { encoding: 'utf8' });
    // An unreachable remote is never read as an empty one.
    if (ls.status !== 0) return { status: 'blocked', reason: 'init-remote-unreachable' };
    if (ls.stdout.trim() !== '') return { status: 'blocked', reason: 'init-refused' };
  }
  // The repository is created here so the state exists before anything can fail; a foreign folder is left to the backup to refuse.
  if (!hasGit() && !(fs.existsSync(repoDir) && fs.readdirSync(repoDir).length > 0)) {
    fs.mkdirSync(repoDir, { recursive: true });
    gitSync(['init', '-b', 'main', repoDir], { encoding: 'utf8' });
  }
  const record = (phase) => { if (hasGit()) writeFileAtomic(initStatePath(repoDir), JSON.stringify({ phase, remote })); };
  const steps = [['before', before], ['current', now]].map(([phase, src], i) => ({ phase, src, message: INIT_MESSAGES[i] }));
  const pending = committed.length < steps.length ? steps.slice(committed.length) : [{ ...steps[1], pushOnly: true }];
  let last = null; // result of the latest step, read after the sequential loop
  for (const { phase, src, message, pushOnly = false } of pending) {
    record(phase);
    last = await backupChefMemory({ repoDir, remote, checkPrivate, message, ...src, initStep: true, allowEmpty: phase === 'current' && !pushOnly, pushOnly });
    if (last.status === 'blocked') {
      return { status: 'blocked', reason: 'init-incomplete', phase, cause: last.reason, ...(last.files ? { files: last.files } : {}) };
    }
  }
  record('done');
  return last;
}

const USAGE = 'usage: chef-memory-backup.mjs run [--message "<text>"] | init --before <copy> [--resume]';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
  const option = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const now = { memoryDir: path.join(os.homedir(), '.claude', 'projects', 'I--Dev-Chef', 'memory'), chefDir: 'I:\\Dev\\Chef' };
  const copy = option('--before');
  if (!['run', 'init'].includes(command) || (command === 'init' && (!copy || copy.startsWith('--')))) {
    console.error(USAGE);
    process.exit(2);
  }
  const message = option('--message');
  const r = command === 'init'
    ? await initChefMemory({
      before: { memoryDir: path.join(copy, 'memory'), chefDir: copy, docsDir: path.join(copy, 'docs-chef') },
      now, resume: argv.includes('--resume'),
    })
    : await backupChefMemory({ ...now, ...(message ? { message } : {}) });
  if (command === 'init' || r.status !== 'unchanged') console.log(JSON.stringify(r));
  process.exit(r.status === 'blocked' ? 1 : 0);
}
