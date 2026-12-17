// ============================================================================
// scripts/pipeline-speed.mjs — « vitesse » levers of the full Development (0.143.0)
// ============================================================================
//
// User's « ok » (2026-10-23) to the chef's proposal, measured on six real
// Development runs of one project (304 model calls, 319 min, 27 refusals):
// 4b 119 min / 94 calls, 4a 106 min / 73 calls, Review 41 min / 61 calls,
// Understand + Design replayed by every new run, almost every run stopped on
// « découper » (15 tests or 90 min). Each lever has its own switch
// (pipeline-tuning.mjs), frozen per run; off = the behaviour before 0.143.0.
//
//   limits        — run limits set hot (tests per run, working time), 25 / 150 min
//   redGreen      — small item: test + code in ONE call; the PROGRAM proves the
//                   red (suite run with the code put back as before: it must
//                   fail on the new test, output kept), then the green
//   groupReview   — one Review for 2–3 consecutive items (provisional commit
//                   per item; a defect sends back only its item)
//   reuseContext  — a run citing the previous run of the same request reuses
//                   its comprehension.md / plan.md unless the code diverged
//   targetedTests — each step runs the item's tests and the tests that import
//                   or name the changed files (requirement tests included); the
//                   full suite runs only at Livrer
//   extraTests    — « N declared, N+1 written » accepted (and said) when the
//                   extra test is in the same file as the item's tests
//
// Everything here is plain code: git plumbing, file reading, a deterministic
// import graph. No model, no keyword routing.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { countTestCases } from './item-tests.mjs';
import { attachedCase } from './item-review.mjs';
import { parseTestOutput } from './test-failures.mjs';
import { gitSync } from './git-run.mjs';
import { refineLinks, declaredReaders } from './coverage-map.mjs';

function git(cwd, args, opts = {}) {
  const r = gitSync(['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || '').trim() };
}
const posix = (f) => String(f).replace(/\\/g, '/');
const LOCAL_ONLY = (f) => /^\.orchestrateur\/runs\/|^\.claude\//.test(posix(f));

/** The values a run uses, said in its tuning event (only those of the levers on). */
export function valuesText(t, v) {
  const parts = [];
  if (t?.limits) parts.push(`limites ${v.items} tests et ${v.runMin} min par exécution`);
  if (t?.groupReview) parts.push(`relecture groupée par ${v.reviewBatch} items`);
  if (t?.redGreen) parts.push(`test + code en un appel jusqu’à ${v.redGreenMaxTests} test(s) annoncé(s)`);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// extraTests — « N tests annoncés, N+1 écrits »
// ---------------------------------------------------------------------------
/**
 * A refused item-tests verdict (checkItemTests) that the lever accepts: one
 * test more than declared, every added test in ONE file. → {file, declared,
 * written} or null (the refusal stands).
 */
export function toleratedExtra(v) {
  if (!v || v.ok || !v.checked || !Number.isInteger(v.declared)) return null;
  const files = Object.keys(v.added?.perFile || {});
  if (v.written !== v.declared + 1 || files.length !== 1) return null;
  return { file: files[0], declared: v.declared, written: v.written };
}
export function toleratedText(t, n) {
  return `item ${n} : ${t.written} tests écrits pour ${t.declared} annoncé(s) — accepté (levier extraTests) : le test en plus est dans le même fichier (${t.file})`;
}

// ---------------------------------------------------------------------------
// redGreen — file swaps for the red proof
// ---------------------------------------------------------------------------
/**
 * Puts `files` back as they are in snapshot `snap` (Map file → blob hash, the
 * engine's snapshot(): every blob was written with `hash-object -w`); a file
 * absent from `snap` is removed. Returns the files it could not restore.
 */
export function restoreFromSnapshot(cwd, files, snap) {
  const failed = [];
  for (const f of files) {
    const abs = path.join(cwd, f);
    if (!snap.has(f)) { try { fs.rmSync(abs, { force: true }); } catch { failed.push(f); } continue; }
    const r = gitSync(['-C', cwd, 'cat-file', 'blob', snap.get(f)], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) { failed.push(f); continue; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, r.stdout);
  }
  return failed;
}

/** Does the failing output cite one of the test files (its name or one of its test titles)? */
export function failureCites(cwd, testFiles, out) {
  const text = String(out || '');
  for (const f of testFiles) {
    const name = path.basename(f).replace(/\.[^.]+$/, '').replace(/\.(test|spec)$/, '');
    if (name && text.includes(name)) return true;
    let s = ''; try { s = fs.readFileSync(path.join(cwd, f), 'utf8'); } catch {}
    for (const m of s.matchAll(/\b(?:test|it|describe)\s*\(\s*(['"`])(.{3,120}?)\1/g)) if (text.includes(m[2])) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// targetedTests — which tests a change touches
// ---------------------------------------------------------------------------
/** Steps of the TDD loop that run targeted tests; Livrer and the start precondition run the full suite. */
export const TARGET_STEPS = new Set(['rouge', 'vert', 'refactor', 'rouge-vert']);
const CODE_EXT = /\.(m?js|cjs|mts|cts|ts|tsx|jsx)$/i;
const IMPORT_RE = /(?:\bimport\s+(?:[^'"`]*?\sfrom\s+)?|\bimport\s*\(\s*|\brequire\s*\(\s*|\bexport\s+[^'"`]*?\sfrom\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
/** Files a project never needs to test (registry, docs, versions): they never force the full suite. */
function isNeutral(f, cfg) {
  const p = posix(f);
  if (/\.md$/i.test(p) || p.startsWith('docs/')) return true;
  if ((cfg.versionFiles || []).includes(p)) return true;
  return [cfg.changelog || 'CHANGELOG.md', cfg.requirements].filter(Boolean).includes(p);
}
/**
 * A document, never production code: a Markdown file, the changelog or the
 * requirements register. Adding one does not turn an already covered item into new code.
 */
export function isDocument(f, cfg = {}) {
  const p = posix(f);
  return /\.md$/i.test(p) || [cfg.changelog || 'CHANGELOG.md', cfg.requirements].filter(Boolean).includes(p);
}
/**
 * Upkeep files every delivery writes by rule (version files, root package.json,
 * changelog, requirements registry, docs): their readers are searched strictly
 * (readsProjectFile), never by a mere mention of their name.
 */
export function isUpkeep(f, cfg = {}) {
  const p = posix(f);
  if (p === 'package.json' || isNeutral(p, cfg)) return true;
  return (Array.isArray(cfg.areas) ? cfg.areas : []).some(a => (a?.versionFiles || []).map(posix).includes(p));
}
function resolveImport(cwd, fromFile, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(posix(fromFile)), spec));
  if (base.startsWith('..')) return null;
  for (const c of [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}.ts`, `${base}/index.mjs`, `${base}/index.js`]) {
    try { if (fs.statSync(path.join(cwd, c)).isFile()) return c; } catch {}
  }
  return null;
}
/** Files reached by the real relative imports of `file`, transitively (bounded). */
export function importClosure(cwd, file, cache = new Map(), limit = 400) {
  const seen = new Set();
  const stack = [posix(file)];
  while (stack.length && seen.size < limit) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!CODE_EXT.test(f)) continue;
    let deps = cache.get(f);
    if (!deps) {
      let s = ''; try { s = fs.readFileSync(path.join(cwd, f), 'utf8'); } catch {}
      deps = [...s.matchAll(IMPORT_RE)].map(m => resolveImport(cwd, f, m[2])).filter(Boolean);
      cache.set(f, deps);
    }
    for (const d of deps) if (!seen.has(d)) stack.push(d);
  }
  return seen;
}

/**
 * Import distance from `file` to every file its relative imports reach (pure
 * reads, bounded): the test itself is 0, what it imports directly is 1.
 * → Map<file, depth>
 */
export function importDepths(cwd, file, cache = new Map(), limit = 400) {
  const depth = new Map([[posix(file), 0]]);
  const queue = [posix(file)];
  while (queue.length && depth.size < limit) {
    const f = queue.shift();
    if (!CODE_EXT.test(f)) continue;
    let deps = cache.get(f);
    if (!deps) {
      let s = ''; try { s = fs.readFileSync(path.join(cwd, f), 'utf8'); } catch {}
      deps = [...s.matchAll(IMPORT_RE)].map(m => resolveImport(cwd, f, m[2])).filter(Boolean);
      cache.set(f, deps);
    }
    for (const d of deps) if (!depth.has(d)) { depth.set(d, depth.get(f) + 1); queue.push(d); }
  }
  return depth;
}

/** Files changed since `from` (committed or not), untracked included, run artefacts excluded. */
export function changedSince(cwd, from) {
  const tracked = git(cwd, ['diff', '--name-only', from]).out.split('\n');
  const untracked = git(cwd, ['ls-files', '-o', '--exclude-standard']).out.split('\n');
  return [...new Set([...tracked, ...untracked].map(posix).filter(f => f && !LOCAL_ONLY(f)))].sort();
}

// Script suites by convention (what regression-files.mjs runs): they declare no test case,
// yet each file is a suite. Fixtures, data and « _regression* » helpers are not.
const SCRIPT_SUITE_RE = /^scripts\/_test_[^/]+\.mjs$/;

/** The project's runnable test files: under its test globs AND a script suite or declaring at least one test case. */
export function runnableTests(cwd, isTest) {
  const files = git(cwd, ['ls-files', '-c', '-o', '--exclude-standard']).out.split('\n').map(posix).filter(f => f && !LOCAL_ONLY(f) && isTest(f));
  return [...new Set(files)].filter((f) => {
    let s = ''; try { s = fs.readFileSync(path.join(cwd, f), 'utf8'); } catch { return false; }
    return SCRIPT_SUITE_RE.test(f) || countTestCases(s, f) > 0;
  }).sort();
}

/** Test files cited by the requirements registry (« tests d'exigence »). */
export function requirementTests(cwd, cfg, tests) {
  if (!cfg.requirements) return new Set();
  let s = ''; try { s = fs.readFileSync(path.join(cwd, cfg.requirements), 'utf8'); } catch { return new Set(); }
  return new Set(tests.filter(t => s.includes(t) || s.includes(path.basename(t))));
}

const JS_RUNNER_RE = /^(?:npx\s+(?:--no-install\s+)?)?(jest|vitest(?:\s+run)?|mocha)(?=\s|$)/;
// Same form as the release-tree check's vitest command (release-tree-check.mjs mainCommand).
const PYTEST_RE = /^(\S*python[\d.]*(?:\.exe)?)\s+-m\s+pytest(?:\s|$)/i;
// Options of node / test runners that take their value as the NEXT word.
const VALUE_OPTIONS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--test-reporter', '--test-reporter-destination',
  '--test-concurrency', '--test-timeout', '--test-name-pattern', '--test-skip-pattern', '--env-file', '--conditions', '-C', '--config', '-c',
  '--reporter', '--environment', '--project', '--testTimeout', '--pool', '--dir', '--root']);
/**
 * A test command line without its positional paths or globs (pure): the program,
 * its sub-command (`vitest run`) and its options, values included.
 * « node --test --import ./test/setup.ts "test/**\/*.test.ts" » → « node --test --import ./test/setup.ts ».
 */
export function optionsOnly(command) {
  const words = String(command).trim().match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const keep = words.slice(0, 1);
  let i = 1;
  if (words[1] === 'run' && /vitest$/.test(words[0])) { keep.push('run'); i = 2; }
  for (; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-')) continue;
    keep.push(w);
    if (!w.includes('=') && VALUE_OPTIONS.has(w) && i + 1 < words.length) keep.push(words[++i]);
  }
  return keep.join(' ');
}

/**
 * The command that runs only `files`: `targetedTestCommand` of
 * .orchestrateur/pipeline.json (« {files} » replaced), else, for a Node
 * project whose test script is `node … --test`, that script with the files.
 * → {command} | {why} (no targeting: the full suite runs, said).
 */
export function targetedCommand(cwd, cfg, files) {
  if (files.some(f => /["'`&|<>^%$;\r\n]/.test(f))) return { why: 'un nom de fichier de test contient un caractère spécial' };
  const list = files.map(f => (/\s/.test(f) ? `"${f}"` : f)).join(' ');
  let command = null;
  if (typeof cfg.targetedTestCommand === 'string' && cfg.targetedTestCommand.includes('{files}')) command = cfg.targetedTestCommand.replace('{files}', list);
  else {
    let script = null;
    const tc = String(cfg.testCommand || '').trim();
    if (/^npm(\.cmd)?\s+(run\s+)?test$/.test(tc)) {
      try { script = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts?.test || null; } catch {}
    } else if (/^node\s/.test(tc)) script = tc;
    // The script's own paths or globs (« node --test "tests/*.test.mjs" ») would run the whole
    // suite beside the files (0.194.0): only its options are kept.
    if (script && /^node\s/.test(script.trim()) && /(^|\s)--test(\s|$)/.test(script) && !/[&|;<>]/.test(script)) command = `${optionsOnly(script.trim())} ${list}`;
    // 0.194.0: an npm script that runs jest, vitest or mocha takes the files too (the
    // runner reached through npx: node_modules/.bin is on the PATH of npm scripts only).
    else if (script && !/[&|;<>]/.test(script) && JS_RUNNER_RE.test(script.trim())) {
      const m = JS_RUNNER_RE.exec(script.trim());
      command = `npx ${m[1] === 'vitest' ? 'vitest run' : m[1]} ${optionsOnly(`x ${script.trim().slice(m[0].length)}`).slice(2)}`.replace(/\s+$/, '') + ` ${list}`;
    }
    // Deduced like « node --test » (2026-10-29): pytest takes the files, Gradle takes classes;
    // 0.194.0: whatever the interpreter (a project's .venv).
    else if (PYTEST_RE.test(tc) && !/[&|;<>]/.test(tc)) command = `${PYTEST_RE.exec(tc)[1]} -m pytest -q ${list}`;
    // 0.194.0: the test task may be followed by options (« testDebugUnitTest -q "-Dorg.gradle…" »).
    else if (/(^|[\\/\s])gradlew(\.bat)?\s+(?:-\S+\s+|"-[^"]*"\s+)*:?[\w:-]*[tT]est\w*(?=\s|$)(?:\s+(?:-\S+|"-[^"]*"))*\s*$/.test(tc) && !/[&|;<>]/.test(tc)) {
      const classes = [...new Set(files.map(f => path.posix.basename(posix(f)).replace(/\.[^.]+$/, '')).filter(Boolean))];
      command = `${tc} ${classes.map(c => `--tests "*.${c}"`).join(' ')}`;
    }
  }
  if (!command) return { why: 'commande de tests ciblés inconnue : déclarer « targetedTestCommand » (avec {files}) dans .orchestrateur/pipeline.json' };
  // cmd.exe stops at 8191 characters.
  if (command.length > 7500) return { why: `trop de fichiers de test sélectionnés (${files.length}) pour une seule commande` };
  return { command };
}

/** Default bound of the reader search (`citedTestsMax` of .orchestrateur/pipeline.json): beyond, the zone's whole suite runs. */
export const CITED_TESTS_MAX = 25;
const READ_CAP = 1 << 20;
const MAX_SEARCHED = 500;
export const citedTestsMax = (cfg) => (Number.isInteger(cfg?.citedTestsMax) && cfg.citedTestsMax > 0 ? cfg.citedTestsMax : CITED_TESTS_MAX);
const citedMax = citedTestsMax;
const tooManyReaders = (n, max) => `${n} tests lisent les fichiers modifiés (au-delà du seuil citedTestsMax = ${max}) : suite entière de la zone`;
export function readTexts(cwd, tests) {
  return new Map(tests.map(t => { let s = ''; try { s = fs.readFileSync(path.join(cwd, t), 'utf8').slice(0, READ_CAP); } catch {} return [t, s]; }));
}
/**
 * Tests whose text cites a file by its relative path or its file name — a
 * pytest that opens a .kt or an .html, a release test that reads CHANGELOG.md:
 * imports never see these. Bounded textual search. → Map test → reason
 */
export function readersOf(tests, texts, files, { strict = () => false } = {}) {
  const out = new Map();
  // A file named only in a comment is not read (0.197.0, psyAI: 50 requirement tests whose header
  // says « Requirement of … (docs/USER_REQUIREMENTS.md) » counted as readers of the registry).
  const code = new Map(tests.map(t => [t, codeOnly(texts.get(t) || '')]));
  for (const f of [...new Set(files.map(posix))].slice(0, MAX_SEARCHED)) {
    const base = path.posix.basename(f);
    if (!base) continue;
    // the name must stand alone: « theme.html » does not cite « dark_theme.html »
    const re = new RegExp(`(?:^|[^\\w.-])(?:${escRe(f)}|${escRe(base)})(?![\\w-])`);
    const reads = strict(f) ? (s) => readsProjectFile(s, f) : (s) => re.test(s);
    for (const t of tests) if (t !== f && !out.has(t) && reads(code.get(t))) out.set(t, `lit ${f}`);
  }
  return out;
}
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A call that WRITES the file it is given (a fixture of the test's own temporary project).
const WRITE_CALL_RE = /(?:\b(?:write\w*|put|wr?|append\w*|copyFile\w*|cpSync|rename\w*|commit)|\.write_text|\.write_bytes)\s*\(/i;
// A call that opens the file it is given (« .includes('package.json') » is not one).
const READ_CALL_RE = /(?:read|open|load|exists|stat|resolve|require|import|^file$|^path$|^url$)/i;
// A path anchored at the project (« path.join(ROOT, 'docs', 'X.md') », « path.join(HERE, '..', 'X') »,
// « ROOT / "X" » in Python), never at a temporary project (« path.join(P, 'package.json') »).
const ANCHORED_RE = /([\w$.]+(?:\(\))?)\s*((?:[,/]\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`$\n]*`)\s*)*)[,/]\s*$/;
// Named as the project's root (a temporary project is « P », « dir », « repo »…).
const isProjectAnchor = (a) => /root|__dirname|__file__|dirname|parent|cwd\(\)/i.test(a) || /^(?:REPO|HERE|BASE|PROJECT|DIR)[A-Z_]*$/.test(a);
const relPath = (segs) => segs.flatMap(s => s.split(/[/\\]+/)).filter(s => s && s !== '.').join('/').replace(/^(?:\.\.\/)+/, '');
/**
 * Does this code (comments removed) read the project's own file `f`? (2026-11-27,
 * orchestrateur-dev: 127 of 272 suites « read » package.json, CHANGELOG.md or the
 * registry because they write or read a file of that name in their temporary
 * project, pass it in a list or quote it in a message — every delivery ran the
 * whole suite.) Pure. A read is a string literal holding the file's path that is
 * either the first argument of a call (« readFileSync('CHANGELOG.md' »,
 * « new URL('../docs/X.md', import.meta.url) », « open("CHANGELOG.md") ») or the
 * end of a path built from a project anchor (ROOT, REPO, HERE, __dirname,
 * process.cwd()…), never on a line that writes it.
 */
export function readsProjectFile(code, f) {
  const want = relPath([posix(f)]);
  if (!want) return false;
  const lit = new RegExp(`(['"\`])((?:[^'"\`\\n]*[/\\\\])?${escRe(path.posix.basename(want))})\\1`, 'g');
  const text = String(code);
  return text.split('\n').some((raw) => {
    const line = raw.replace(/\\\\/g, '\\');
    return [...line.matchAll(lit)].some((m) => {
      const before = line.slice(0, m.index);
      if (WRITE_CALL_RE.test(before)) return false;
      const call = /([\w$]+)\s*\(\s*$/.exec(before);
      if (call) return READ_CALL_RE.test(call[1]) && relPath([m[2]]) === want;
      // « const CL = 'CHANGELOG.md' » then « readFileSync(CL) »: the constant is what is read.
      const named = /(?:^\s*|\b(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
      if (named) {
        const uses = new RegExp(`([\\w$]+)\\s*\\(\\s*${escRe(named[1])}(?![\\w$])`, 'g');
        return relPath([m[2]]) === want && [...text.matchAll(uses)].some(c => READ_CALL_RE.test(c[1]));
      }
      const a = ANCHORED_RE.exec(before);
      if (!a || !isProjectAnchor(a[1])) return false;
      const segs = [...a[2].matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)].map(s => s[1] ?? s[2] ?? s[3]);
      return relPath([...segs, m[2]]) === want;
    });
  });
}

/**
 * A source text without its comments (pure): block comments, and lines that
 * are only a comment (`//`, `#`, ` * `). A trailing comment after code stays —
 * removing it would need a tokenizer (« 'http://…' » is not a comment).
 */
export function codeOnly(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter(l => !/^\s*(?:\/\/|#|\*)/.test(l)).join('\n');
}

/**
 * Where a targeted selection comes from, for the step's text (2026-11-28: « dont 140 d'exigence »
 * read as the cause, while 97 of the tests were there for one changed hub). Counts the selected
 * tests per changed file that linked them (`via`), largest first. Pure.
 */
export function selectionCauses(sel, max = 3) {
  const per = new Map();
  for (const t of sel?.files || []) for (const f of sel.via?.[t] || []) per.set(f, (per.get(f) || 0) + 1);
  const top = [...per].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max);
  return top.length ? `surtout ${top.map(([f, n]) => `${n} par ${f}`).join(', ')}` : '';
}

/** Lines added or removed in `file` since `from` (working tree included), or null when unknown. */
export function changedLinesOf(cwd, file, from) {
  if (!from) return null;
  const r = git(cwd, ['diff', '-U0', from, '--', file]);
  if (!r.ok) return null;
  return r.out.split('\n').filter(l => /^[+-]/.test(l) && !/^(?:\+\+\+|---)\s/.test(l)).map(l => l.slice(1));
}

/**
 * Readers of the requirements registry kept only for THEIR OWN line (2026-11-28, user:
 * « Pourquoi l'orchestrateur-dev en est à faire 141 tests ? »): a requirement test reads the
 * registry to find its own row, so a change of the registry selects it only when a changed
 * line of the registry names it — never because the registry changes in general (same
 * principle as the upkeep files, 0.219.1). A test that checks the whole registry declares it
 * (`// reads-output-of: docs/USER_REQUIREMENTS.md`) and stays. Doubt (no `from`, git
 * failed) keeps every reader. Returns a new Map; `readers` is not modified.
 */
export function ownRegistryReaders(cwd, cfg, from, texts, readers) {
  if (!cfg?.requirements || !readers.size) return readers;
  const reg = posix(cfg.requirements);
  const lines = changedLinesOf(cwd, reg, from);
  if (!lines) return readers;
  const names = (t) => [t, path.posix.basename(t)];
  const own = (t) => lines.some(l => names(t).some(n => l.includes(n))) || declaredReaders(texts.get(t) || '').map(posix).includes(reg);
  return new Map([...readers].filter(([t, why]) => why !== `lit ${reg}` || own(t)));
}

/**
 * Tests to run for a change since `from`: the changed test files, then every
 * test whose import closure reaches a changed file or whose text names it.
 * A changed code file reached by no test, or no known command ⇒ the full suite.
 * → {targeted:true, command, files, reasons, requirement, total} | {targeted:false, why}
 */
export function selectTargetedTests({ cwd, cfg, from, isTest, lean = false, include = [] }) {
  return selectForChanged({ cwd, cfg, changed: changedSince(cwd, from), isTest, lean, include, from });
}

/**
 * Test files a failing run names (pure): the file a failed test reports, or the
 * file that declares a failed test's title. Read from the runner's report, never guessed.
 */
export function failingTestFiles(tests, texts, out, code = 1) {
  const f = parseTestOutput(out, { code });
  if (f.kind !== 'tests') return [];
  const hit = new Set();
  for (const t of f.failed) {
    const file = t.file ? posix(t.file).replace(/^file:\/+/, '').replace(/:\d+(?::\d+)?$/, '') : '';
    for (const x of tests) {
      if (file && (file === x || file.endsWith(`/${x}`))) hit.add(x);
      else if (t.name && t.name.length >= 3 && (texts.get(x) || '').includes(t.name)) hit.add(x);
    }
  }
  return [...hit].sort();
}

/**
 * Cap of the lean selection (2026-11-27, p-20261126T225926-c2a62e: a change of a few scripts
 * linked 199 suites that NAME them — ~1 h 30 of tests for a 30 min step, stopped at its deadline
 * twice). `.orchestrateur/pipeline.json` → `targetedMax` (1 to 200), else LEAN_MAX_TESTS.
 */
export const LEAN_MAX_TESTS = 15;
export function leanMax(cfg = {}) {
  const n = Number(cfg?.targetedMax);
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : LEAN_MAX_TESTS;
}

/**
 * Tests dropped by the cap (pure: reads `reasons` / `via`, returns the list). Never dropped:
 * `keep` (failing at the Incident, changed tests, readers) and the dedicated test of a changed
 * file (`_test_<name>`). The others, closest first: imports it, names it, indirect; then the
 * test linked to more changed files; then by name. → [{file, reason}]
 */
export function capLinkedTests({ reasons, via, keep, sources, max }) {
  const stems = sources.map(s => path.posix.basename(posix(s)).replace(/\.[^.]+$/, '').replace(/-/g, '_')).filter(Boolean);
  const dedicated = (t) => stems.some(s => path.posix.basename(posix(t)).startsWith(`_test_${s}`));
  const fixed = [...reasons.keys()].filter(t => keep.has(t) || dedicated(t));
  const rank = (why) => /indirectement/.test(why) ? 2 : /^importe /.test(why) ? 0 : 1;
  const rest = [...reasons].filter(([t]) => !fixed.includes(t))
    .sort((a, b) => rank(a[1]) - rank(b[1]) || (via.get(b[0])?.length || 0) - (via.get(a[0])?.length || 0) || a[0].localeCompare(b[0]));
  const room = Math.max(0, max - fixed.length);
  return rest.slice(room).map(([file]) => ({ file, reason: `plafond de ${max} tests ciblés dépassé — reporté à la non-régression complète a posteriori` }));
}

/** Same selection for a given list of changed files (the bench reads them from real commits, read-only).
 *  `others`: changed files outside this zone, searched only for the tests that read them.
 *  `include`: test files that always run (the tests that failed when an Incident opened). */
export function selectForChanged({ cwd, cfg, changed, isTest, tests = null, lean = false, others = [], include = [], from = null }) {
  // Files of a declared area are tested by that area's own command, never by the main suite
  // (but a main test that reads one of them still runs).
  if (Array.isArray(cfg.areas) && cfg.areas.length) {
    others = [...others, ...changed.filter(f => cfg.areas.some(a => inArea(a, f)))];
    changed = changed.filter(f => !cfg.areas.some(a => inArea(a, f)));
  }
  tests = tests || runnableTests(cwd, isTest);
  if (!tests.length) return { targeted: false, why: 'aucun fichier de test reconnu' };
  const sources = changed.filter(f => !isTest(f) && !isNeutral(f, cfg));
  const reasons = new Map();
  // via: the changed files that linked each test (0.201.0, test-pool.mjs: part of its cache key).
  const via = new Map();
  const add = (t, why, src = null) => {
    if (!reasons.has(t)) reasons.set(t, why);
    if (src) via.set(t, [...new Set([...(via.get(t) || []), src])]);
  };
  for (const f of include) if (tests.includes(f)) add(f, 'test en échec à l’ouverture de l’incident');
  for (const f of changed) if (tests.includes(f)) add(f, 'test de l’item (modifié)');
  const cache = new Map();
  const texts = readTexts(cwd, tests);
  // Tests that READ a changelog, registry, version or doc file, or a file of another zone (post-mortem A4).
  const readers = ownRegistryReaders(cwd, cfg, from, texts,
    readersOf(tests, texts, [...changed.filter(f => !isTest(f) && isNeutral(f, cfg)), ...others.filter(f => !isTest(f))], { strict: f => isUpkeep(f, cfg) }));
  const uncovered = [];
  const indirect = new Set();
  for (const src of sources) {
    let hit = false;
    // lean (0.197.0, user decision « psyAI : je valide tes propositions »): a test is linked to a
    // changed file DIRECTLY — it imports it itself, or names it — requirement tests included.
    // Tests that reach it only through other modules (84 of 98 at psyAI, via its server) run
    // only when the file has no direct test, the nearest ones; the rest is left to the full
    // after-the-fact run. Without lean: the whole import closure, as before.
    const far = [];
    for (const t of tests) {
      const depth = (lean ? importDepths(cwd, t, cache) : null)?.get(src);
      if (lean ? depth === 1 : importClosure(cwd, t, cache).has(src)) { add(t, `importe ${src}`, src); hit = true; continue; }
      const s = texts.get(t);
      if (s.includes(src) || s.includes(path.posix.basename(src))) { add(t, `nomme ${src}`, src); hit = true; continue; }
      if (depth > 1) far.push([t, depth]);
    }
    if (lean && far.length) {
      const nearest = hit ? Infinity : Math.min(...far.map(([, d]) => d));
      for (const [t, d] of far) {
        if (d === nearest) { add(t, `importe ${src} (indirectement, niveau ${d})`, src); hit = true; }
        else indirect.add(t);
      }
    }
    // lean: a class name is not an import path (.kt…): tests naming the class count.
    if (!hit && lean) {
      const stem = path.posix.basename(src).replace(/\.[^.]+$/, '');
      const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = stem.length >= 3 ? new RegExp('\\b' + esc + '\\b') : null;
      if (re) for (const t of tests) if (re.test(texts.get(t))) { add(t, `nomme la classe ${stem}`, src); hit = true; }
    }
    if (!hit && fs.existsSync(path.join(cwd, src))) uncovered.push(src);
  }
  for (const t of reasons.keys()) { readers.delete(t); indirect.delete(t); }
  for (const t of readers.keys()) indirect.delete(t);
  const max = citedMax(cfg);
  if (readers.size > max) return { targeted: false, why: tooManyReaders(readers.size, max) };
  for (const [t, why] of readers) add(t, why, why.replace(/^lit /, ''));
  // 2026-11-26 (« Puis fait affiner »), lean only (the full run after the fact covers the rest):
  // a test linked to changed code is kept only if the coverage map shows it executes a changed line.
  let refined = null;
  if (lean && from) {
    const keep = new Set([...include, ...changed, ...readers.keys()].filter(t => reasons.has(t)));
    const srcSet = new Set(sources);
    const links = new Map([...via].filter(([t]) => !keep.has(t)).map(([t, fs_]) => [t, new Set(fs_.filter(f => srcSet.has(f)))]).filter(([, s]) => s.size));
    for (const t of reasons.keys()) if (!keep.has(t) && !links.has(t)) keep.add(t);
    const before = reasons.size;
    const r = refineLinks({ repo: cwd, since: from, links, keep });
    // Never refined down to nothing: no suite would check the step at all.
    const all = before > 0 && r.dropped.length >= before;
    if (!all) for (const d of r.dropped) { reasons.delete(d.test); via.delete(d.test); }
    refined = { used: r.used && !all, before, kept: reasons.size, mapAt: r.map?.at || null, ageText: r.ageText || null, dropped: all ? [] : r.dropped, files: r.files,
      ...(all ? { why: 'aucune suite n’exécute les lignes modifiées d’après la carte : sélection habituelle gardée' } : {}) };
  }
  const refinedOut = refined ? { refined } : {};
  // lean: bounded like the targeted regression's cap (regression-targets.mjs capSuites);
  // what is dropped runs in the full after-the-fact run, listed, never silent.
  const capped = lean ? capLinkedTests({ reasons, via, keep: new Set([...include, ...changed, ...readers.keys()]), sources, max: leanMax(cfg) }) : [];
  for (const c of capped) { reasons.delete(c.file); via.delete(c.file); indirect.add(c.file); }
  // lean (lever targetedTests): a changed file no test reaches no longer forces the
  // full suite at each step — the full run happens once, after the fact (idle regression).
  if (uncovered.length && !lean) return { targeted: false, why: `fichier modifié couvert par aucun test : ${uncovered.slice(0, 4).join(', ')}` };
  const files = [...reasons.keys()].sort();
  const deferred = indirect.size ? { deferred: [...indirect].sort(), ...(capped.length ? { capped } : {}) } : {};
  if (!files.length && lean) return { targeted: true, empty: true, command: null, files, reasons: {}, requirement: [], total: tests.length, uncovered, ...deferred, ...refinedOut };
  if (!files.length) return { targeted: false, why: 'aucun test touché par les fichiers modifiés' };
  const cmd = targetedCommand(cwd, cfg, files);
  if (!cmd.command) return { targeted: false, why: cmd.why };
  const req = requirementTests(cwd, cfg, files);
  return { targeted: true, command: cmd.command, files, reasons: Object.fromEntries(reasons), via: Object.fromEntries(files.filter(t => via.has(t)).map(t => [t, via.get(t)])), requirement: [...req], total: tests.length, ...(uncovered.length ? { uncovered } : {}), ...deferred, ...refinedOut };
}

// ---------------------------------------------------------------------------
// areas — optional zones of .orchestrateur/pipeline.json (2026-10-29)
// ---------------------------------------------------------------------------
// Local glob (no import from the engine, which imports this module).
export function areaGlob(g) {
  const s = posix(g).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\/\*\*$/, '/\u0001').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(`^${s}$`);
}
const inArea = (a, f) => (a.paths || []).some(g => areaGlob(g).test(posix(f)));
/**
 * Which test commands a change needs when the project declares `areas`:
 * only the areas touched by the diff run their own command; a file outside
 * every area keeps the main suite. Without `areas`: the main suite, as before.
 * → {commands: [{area|null, command}], versionFiles}
 */
export function selectAreaTests({ cwd, cfg, changed, lean = false }) {
  const areas = Array.isArray(cfg.areas) ? cfg.areas : [];
  const files = changed.map(posix).filter(f => f && !LOCAL_ONLY(f));
  const touched = new Map();
  let mainTouched = !areas.length;
  for (const f of files) {
    const a = areas.find(x => inArea(x, f));
    if (a) touched.set(a.name, a);
    // docs, changelog, registry and main version files never make the main suite run on their own
    else if (!isNeutral(f, cfg)) mainTouched = true;
  }
  if (!touched.size) mainTouched = true;
  // A zone the diff does not touch still runs when one of its tests READS a changed file
  // (post-mortem A4: a pytest of the server zone reading an .html of the android zone).
  const readersBy = new Map();
  if (areas.length) {
    const anyGlobs = [...(cfg.mainTestGlobs || cfg.testGlobs || []), ...areas.flatMap(a => a.testGlobs || [])];
    const all = runnableTests(cwd, f => anyGlobs.some(g => areaGlob(g).test(posix(f))));
    const texts = readTexts(cwd, all);
    for (const [t, why] of readersOf(all, texts, files.filter(f => !all.includes(f)), { strict: f => isUpkeep(f, cfg) })) {
      const a = areas.find(x => inArea(x, t));
      const key = a ? a.name : null;
      if (!readersBy.has(key)) readersBy.set(key, new Map());
      readersBy.get(key).set(t, why);
    }
  }
  const readersWhy = (m) => `${[...m].slice(0, 3).map(([t, w]) => `${t} ${w}`).join(' ; ')}${m.size > 3 ? ` (+${m.size - 3})` : ''}`;
  // the main suite does its own targeting (runMainSuite → selectForChanged, area files as readers only)
  if (!mainTouched && readersBy.has(null)) mainTouched = true;
  const commands = [];
  const versionFiles = [];
  const addVersions = (v) => { for (const x of v || []) if (!versionFiles.includes(x)) versionFiles.push(x); };
  if (mainTouched) { commands.push({ area: null, command: cfg.testCommand, ...(readersBy.has(null) ? { why: readersWhy(readersBy.get(null)) } : {}) }); addVersions(cfg.versionFiles); }
  for (const a of areas) {
    const isTouched = touched.has(a.name);
    const readers = readersBy.get(a.name);
    if (!isTouched && !readers) continue;
    const own = files.filter(f => inArea(a, f));
    const isT = (f) => inArea(a, f) && (a.testGlobs || []).some(g => areaGlob(g).test(posix(f)));
    // targeting only under the lever (lean): otherwise the area's whole testCommand runs
    const sel = !lean ? { targeted: false } : selectForChanged({ cwd, changed: own, isTest: isT, lean, others: files.filter(f => !inArea(a, f)),
      cfg: { testCommand: a.testCommand, targetedTestCommand: a.targetedTestCommand, testGlobs: a.testGlobs, versionFiles: a.versionFiles, changelog: cfg.changelog, requirements: cfg.requirements, citedTestsMax: cfg.citedTestsMax } });
    // targeted when known; an area whose selection is empty runs nothing (lean)
    const command = sel.targeted ? sel.command : a.testCommand;
    const why = !sel.targeted && sel.why ? sel.why : (readers && !isTouched ? readersWhy(readers) : null);
    commands.push({ area: a.name, command, ...(sel.targeted ? { files: sel.files } : {}), ...(why ? { why } : {}) });
    if (isTouched) addVersions(a.versionFiles);
  }
  return { commands, versionFiles };
}

/** cfg with the areas' test globs merged into testGlobs (so their tests count as tests); the main ones stay in mainTestGlobs. */
export function withAreaTestGlobs(cfg) {
  if (!cfg || !Array.isArray(cfg.areas) || !cfg.areas.length || cfg.mainTestGlobs) return cfg;
  const extra = cfg.areas.flatMap(a => a?.testGlobs || []);
  return { ...cfg, mainTestGlobs: cfg.testGlobs || [], testGlobs: [...new Set([...(cfg.testGlobs || []), ...extra])] };
}

// ---------------------------------------------------------------------------
// reuseContext — Understand + Design of the previous run of the same request
// ---------------------------------------------------------------------------
const RUN_CITED_RE = /\bp-\d{8}T\d{6}-[0-9a-f]{6}\b/g;
/** Run ids cited by a request (identifiers, never words), most recent first. */
export function citedRuns(text) {
  return [...new Set(String(text || '').match(RUN_CITED_RE) || [])].sort().reverse();
}
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }

/**
 * Has the code diverged since the previous run ended? Its last commit must be
 * an ancestor of the current base, and the commits since may only touch
 * documentation, version files, CHANGELOG or the requirements registry.
 */
export function divergence(cwd, cfg, prevEnd, base) {
  if (!prevEnd) return 'fin de l’exécution précédente inconnue';
  if (prevEnd === base) return null;
  if (!git(cwd, ['merge-base', '--is-ancestor', prevEnd, base]).ok) return `le dernier commit de l’exécution précédente (${prevEnd.slice(0, 7)}) n’est plus dans l’historique`;
  const files = git(cwd, ['diff', '--name-only', prevEnd, base]).out.split('\n').map(posix).filter(Boolean);
  const code = files.filter(f => !isNeutral(f, cfg) && !LOCAL_ONLY(f));
  return code.length ? `code modifié depuis : ${code.slice(0, 5).join(', ')}${code.length > 5 ? ` (+${code.length - 5})` : ''}` : null;
}

/**
 * The previous run whose understanding and plan this one may reuse: cited by
 * the request, same project, full Development, both artefacts accepted, and
 * the code not diverged since. → {run, dir, end, why} | {none, why, tried}
 */
export function findReusableRun({ logsDir, request, project, run, dirs, cfg, cwd, base }) {
  const tried = [];
  for (const id of citedRuns(request)) {
    if (id === run) continue;
    const st = readJson(path.join(logsDir, 'runs', id, 'run.json'));
    const no = (why) => tried.push({ run: id, why });
    if (!st || st.project !== project) { no('exécution introuvable pour ce projet'); continue; }
    if (st.pipeline !== 'dev' || st.mode !== 'complet') { no('pas un Développement complet'); continue; }
    if (!['comprendre', 'concevoir'].every(s => (st.steps || []).some(x => x.id === s && ['ok', 'skipped'].includes(x.status)))) { no('compréhension ou plan non validés'); continue; }
    const dir = dirs.map(d => path.join(d, '.orchestrateur', 'runs', id)).find(d => ['comprehension.md', 'plan.md'].every(f => fs.existsSync(path.join(d, f))));
    if (!dir) { no('artefacts comprehension.md / plan.md introuvables'); continue; }
    const end = (st.releases || []).at(-1)?.commit || st.lastDelivered || st.base || null;
    const div = divergence(cwd, cfg, end, base);
    if (div) { no(`le code a divergé (${div})`); continue; }
    return { run: id, dir, end, request: String(st.request || '').slice(0, 300) };
  }
  return { none: true, why: tried.length ? tried.map(t => `${t.run} : ${t.why}`).join(' ; ') : 'aucune exécution citée par la demande', tried };
}

// ---------------------------------------------------------------------------
// groupReview — batch of items reviewed together
// ---------------------------------------------------------------------------
/**
 * Items of a batch review and their findings: every entry must name its item
 * (`{"item": n, "text": "…"}`) when the batch holds several items.
 * → {ok, byItem: {n: {items:[], fixes:[]}}} | {ok:false, why}
 */
export function attributeFindings(raw, groups) {
  let j;
  try { j = JSON.parse(String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return { ok: false, why: 'revue.json n’est pas un JSON valide' }; }
  const byItem = Object.fromEntries(groups.map(g => [g, { items: [], fixes: [] }]));
  const bad = [];
  const take = (list, kind) => {
    for (const x of Array.isArray(list) ? list : []) {
      const n = x && typeof x === 'object' ? Number(x.item) : NaN;
      const g = groups.length === 1 ? groups[0] : groups.includes(n) ? n : null;
      let s = String(typeof x === 'string' ? x : x?.text || '').replace(/\s+/g, ' ').trim();
      if (x && typeof x === 'object' && Number.isInteger(x.tests) && !/\(\s*tests?\s*:/i.test(s)) s = `(tests: ${x.tests}) ${s}`;
      if (!s) continue;
      if (g == null) { bad.push(s.slice(0, 80)); continue; }
      byItem[g][kind].push(s.slice(0, 400));
    }
  };
  take(j?.items, 'items');
  take(j?.hors_tdd, 'fixes');
  if (bad.length) return { ok: false, why: `revue.json : relecture groupée des items ${groups.join(', ')} — chaque entrée doit nommer son item, {"item": <n>, "text": "…"} ; sans item valide : ${bad.slice(0, 3).join(' ; ')}` };
  return { ok: true, byItem };
}

/**
 * Cases a grouped Review attaches to item `g`: inserted right after the last
 * case already started (checked), never before it — the items of a batch are
 * all started, and their numbers must not shift (insertAttachedCases puts them
 * right after the group, which would renumber the batch's later items).
 */
export function insertAfterStarted(md, g, defects) {
  const lines = String(md || '').replace(/\s*$/, '').split(/\r?\n/);
  let last = -1;
  for (let i = 0; i < lines.length; i++) if (/^\s*[-*]\s+\[(x|X)\]\s+.+$/.test(lines[i])) last = i;
  const at = last >= 0 ? last + 1 : lines.length;
  return [...lines.slice(0, at), ...defects.map(d => attachedCase(g, d)), ...lines.slice(at)].join('\n') + '\n';
}

/**
 * Longest prefix of the batch's commits (in commit order) whose items are all
 * reviewed without defect: what can be delivered now.
 * seq = [{commit, group}], reviewed = Set of groups. → {commit, groups} | null
 */
export function deliverablePrefix(seq, reviewed) {
  let n = 0;
  for (const s of seq) { if (!reviewed.has(s.group)) break; n++; }
  // A commit shared by several items (put back together) is delivered whole or not at all.
  while (n > 0 && n < seq.length && seq[n].commit === seq[n - 1].commit) n--;
  if (!n) return null;
  const last = seq[n - 1].commit;
  const groups = [...new Set(seq.slice(0, n).map(s => s.group))];
  // A group whose later commit is not in the prefix is not delivered yet.
  const after = new Set(seq.slice(n).map(s => s.group));
  return { commit: last, groups: groups.filter(g => !after.has(g)) };
}
