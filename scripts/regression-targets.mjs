// ============================================================================
// scripts/regression-targets.mjs — targeted non-regression selection (0.72.0)
// ============================================================================
//
// User request (2026-10-11, verbatim): « Implemente une Non-régression ciblée
// pendant le développement, et la complète seulement avant une mise en prod ».
//
// Deterministic selection from the changed files:
//   - a suite covers the files it NAMES (any string such as 'dispatch.mjs' or
//     an import specifier), plus everything its own imports import,
//     transitively — following real `import` statements only, so a hub file
//     merely mentioned in code does not drag the whole repository in;
//   - the HTTP stage covers server.js, the sandbox and the test doubles, the
//     files they name, and their import closure; the browser stage covers
//     public/** and the browser checks (plus server.js itself);
//   - documentation (*.md, docs/**) and a version-only package.json need
//     nothing beyond the always-run base;
//   - a changed file covered by nothing → the FULL run (never a silent gap);
//   - a change to the non-regression tooling (TOOLING_FILES) → the suites that
//     cover it plus TOOLING_SUITES, never the full run (0.73.0, user decision
//     "B"); only a dependency change (FULL_TRIGGERS) still needs the full run;
//   - the base (BASE_SUITES) always runs;
//   - a suite that checks the text of a changed module, or declares
//     `// reads-output-of: <module>`, is a reader: always kept (0.223.0, readerLinks).
// The full run stays mandatory before production (scripts/prod-jump.mjs) —
// except with the idle-time policy (0.142.0, idle-regression.mjs): `noFull`
// never falls back to the full run; a file it would have needed is listed in
// `deferred` and covered later by the full run after the fact, while idle.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import { refineLinks } from './coverage-map.mjs';

/** Fast suites always run in targeted mode (a few seconds in total). */
export const BASE_SUITES = ['_test_repo_hygiene.mjs', '_test_user_requirements.mjs', '_test_delivery_gate.mjs', '_test_targeted_regression.mjs', '_test_regression_perimeters.mjs'];
/** Entry points of the HTTP stage (regression.mjs apiChecks on a sandboxed server). */
export const HTTP_ROOTS = ['server.js', 'scripts/_regression_sandbox.mjs', 'tests/fake_claude/fake_claude.mjs', 'tests/fake_codex/fake_codex.mjs'];
/** The browser stage runs when one of these changes (or anything under public/). */
export const BROWSER_ROOTS = ['scripts/_regression_browser.mjs', 'server.js'];
/** Changes that always need the full run (dependencies). */
export const FULL_TRIGGERS = ['package-lock.json'];
/**
 * The non-regression tooling itself (0.73.0, user decision "B"): a change runs
 * the suites that cover it, plus TOOLING_SUITES, never the full run.
 * regression.mjs also defines the HTTP checks, so it brings the HTTP stage.
 */
export const TOOLING_FILES = ['scripts/regression.mjs', 'scripts/regression-targets.mjs', 'scripts/suite-runner.mjs', 'scripts/delivery-gate.mjs', 'scripts/prod-jump.mjs', 'scripts/express-delivery.mjs'];
export const TOOLING_SUITES = ['_test_failed_suite_output.mjs', '_test_targeted_regression.mjs', '_test_delivery_gate.mjs'];
/**
 * Outside the non-regression scope (0.73.2, user decision 2026-10-12: "Dissocier
 * les code Android des tests, vu qu'aucun ne lui correspondent"): no suite of the
 * full run tests the Android app, so a change there selects nothing and never
 * triggers the full run.
 */
export const OUT_OF_SCOPE = [{ re: /^android\//, reason: 'code Android : hors périmètre de la non-régression' }];
/**
 * Cap on the suites chosen only because they cover a changed file (2026-10-26,
 * p-20261026T090638-774755: one script change selected 69 suites, 20-30 min per
 * pass). It applies only with `noFull` (the idle-time policy): what is dropped
 * is then covered by the full run after the fact. Only suites that name or
 * import a changed file directly, or are its dedicated test, are kept, the
 * closest first; the rest is listed in `dropped`, never silent. The base and
 * tooling suites count toward the cap but are never dropped.
 */
export const MAX_COVERING_SUITES = 15;
const DOC_RE = /(^docs\/|\.md$|^\.gitignore$|^LICENSE)/i;
const CODE_RE = /\.(mjs|js|cjs)$/i;
const REF_RE = /[\w.-]+\.(?:mjs|cjs|js|json|html|css)\b/g;
// Real module imports: `from 'x'`, `import 'x'`, dynamic `import('x')`.
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"`]([^'"`\n]+\.(?:mjs|cjs|js))['"`]/g;

function git(repo, args) {
  const r = gitSync(['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? (r.stdout || '') : '';
}

/** Tracked + untracked (not ignored) files, forward slashes. */
export function repoFiles(repo) {
  return [...new Set(git(repo, ['ls-files', '-co', '--exclude-standard']).split('\n').map(s => s.trim()).filter(Boolean))];
}

/** Files changed against `since` (default HEAD: the uncommitted work), untracked included. */
export function changedFiles(repo, since = 'HEAD') {
  const diff = git(repo, ['diff', '--name-only', since]).split('\n');
  const untracked = git(repo, ['ls-files', '-o', '--exclude-standard']).split('\n');
  return [...new Set([...diff, ...untracked].map(s => s.trim()).filter(Boolean))].sort();
}

/** file → { mentions: Set<file>, imports: Set<file> } for every code file. */
export function referenceGraph(repo, files = repoFiles(repo)) {
  const set = new Set(files);
  const byBase = new Map();
  for (const f of files) { const b = path.posix.basename(f); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const graph = new Map();
  for (const f of files) {
    if (!CODE_RE.test(f)) continue;
    let src = '';
    try { src = fs.readFileSync(path.join(repo, f), 'utf8'); } catch { continue; }
    const mentions = new Set(), imports = new Set();
    for (const m of src.matchAll(REF_RE)) for (const t of byBase.get(m[0]) || []) if (t !== f) mentions.add(t);
    for (const m of src.matchAll(IMPORT_RE)) {
      if (!m[1].startsWith('.')) continue; // packages are not repository files
      const t = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      if (set.has(t)) imports.add(t);
    }
    graph.set(f, { mentions, imports });
  }
  return graph;
}

/** Import closure of `roots` (roots included). */
export function importClosure(graph, roots) {
  const seen = new Set(roots), stack = [...roots];
  while (stack.length) {
    const f = stack.pop();
    for (const r of graph.get(f)?.imports || []) if (!seen.has(r)) { seen.add(r); stack.push(r); }
  }
  return seen;
}

/** What a root covers: itself, the files it names, and the import closure of its own imports. */
export function coverageOf(graph, root) {
  const node = graph.get(root) || { mentions: new Set(), imports: new Set() };
  return new Set([root, ...node.mentions, ...importClosure(graph, [...node.imports])]);
}

/** Closeness of a suite to a changed file: -1 dedicated test (`_test_<name>`), 0 names/imports it, 1 transitive only. */
export function closeness(suite, file, direct) {
  const stem = path.posix.basename(file).replace(/\.[^.]+$/, '').replace(/-/g, '_');
  if (suite.startsWith(`_test_${stem}`)) return -1;
  return direct.has(file) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Readers of a module's text or output (0.223.0)
// ---------------------------------------------------------------------------
// 2026-11-28 (chef, after the refusal of v0.222.0): `_test_parallel_suites.mjs` checks
// the shape of the report entry WRITTEN by regression.mjs by reading its source; the
// 0.222.0 change of that entry selected 139 covering suites and the cap of 15 dropped
// this one, so the stale test was only seen by the production check. A suite that
// checks the text of a changed module, or declares that it reads its output, is now
// a READER of that module for the change: never capped, never dropped by the coverage
// map (which cannot see a file read as text), so the delivery run plays it too.

/** Header line a suite writes to declare that it reads a module's output (its report, format, schema). */
export const READS_OUTPUT_RE = /^\s*\/\/\s*reads-output-of:\s*(.+?)\s*$/gm;
/** Length of a fragment of a changed line that, found in a suite's checks, makes it a reader. */
export const READER_FRAGMENT = 30;
// Lines of a suite that check text (regex `.test(`, `.includes(`, …): only there a fragment counts.
const CHECK_LINE_RE = /\.(?:test|includes|match|search|indexOf|startsWith|endsWith)\(/;
const normText = (s) => String(s).replace(/\\(.)/g, '$1').replace(/\s+/g, ' ');
// A fragment of keywords and punctuation only (« ; } catch { return false; } }) ») says nothing of what a suite checks.
const JS_KEYWORDS_RE = /\b(?:catch|return|false|true|null|undefined|const|let|var|if|else|try|await|async|function|new|typeof|of|in|for)\b/g;
const meaningful = (w) => w.replace(JS_KEYWORDS_RE, '').replace(/\W/g, '').length >= 8;

/** Modules a suite declares it reads the output of (`// reads-output-of: a, b`). Pure. */
export function declaredReaders(src) {
  return [...String(src || '').matchAll(READS_OUTPUT_RE)].flatMap(m => m[1].split(/[,\s]+/)).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
}

/**
 * The first fragment (READER_FRAGMENT characters) of a changed line that a suite's check
 * lines contain, regex escapes removed, or null. Pure. `changedLines`: added or removed lines.
 */
export function checkedFragment(suiteSrc, changedLines, { width = READER_FRAGMENT } = {}) {
  const checks = String(suiteSrc || '').split(/\r?\n/).filter(l => CHECK_LINE_RE.test(l)).map(normText).join('\n');
  if (!checks) return null;
  for (const raw of changedLines || []) {
    const l = normText(raw).trim();
    if (l.length < width || l.startsWith('//')) continue;
    for (let i = 0; i + width <= l.length; i++) { const w = l.slice(i, i + width); if (checks.includes(w) && meaningful(w)) return w; }
  }
  return null;
}

/** Added and removed lines of each file against `since` (untracked: all its lines). → Map<file, [line]> */
export function changedLinesByFile(repo, files, since = 'HEAD') {
  const out = new Map(files.map(f => [f, []]));
  if (!files.length) return out;
  let cur = null;
  for (const l of git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', since, '--', ...files]).split('\n')) {
    const h = /^\+\+\+ b\/(.+)$/.exec(l);
    if (h) { cur = out.has(h[1]) ? h[1] : null; continue; }
    if (/^(---|\+\+\+) /.test(l)) continue;
    if (cur && /^[-+]/.test(l)) out.get(cur).push(l.slice(1));
  }
  // A deleted file has no `+++ b/` header: its removed lines are found again under `--- a/`.
  for (const f of files) {
    if (out.get(f).length) continue;
    try { out.set(f, fs.readFileSync(path.join(repo, f), 'utf8').split(/\r?\n/)); } catch { /* deleted */ }
    if (!out.get(f).length) out.set(f, git(repo, ['show', `${since}:${f}`]).split('\n'));
  }
  return out;
}

/**
 * Readers among `suites` of the changed code files. → Map<suite path, [{file, why}]>
 * A suite reads F when it declares `// reads-output-of: F`, or when it names F and one of
 * its check lines contains a fragment of a line changed in F.
 */
export function readerLinks(repo, changed, { since = 'HEAD', suites, graph, read = (f) => fs.readFileSync(path.join(repo, f), 'utf8') } = {}) {
  const code = changed.filter(f => CODE_RE.test(f) && !suites.includes(f));
  const links = new Map();
  if (!code.length) return links;
  const texts = new Map();
  const textOf = (s) => { if (!texts.has(s)) { try { texts.set(s, read(s)); } catch { texts.set(s, ''); } } return texts.get(s); };
  let lines = null;
  for (const s of suites) {
    const declared = declaredReaders(textOf(s));
    for (const f of code) {
      let why = null;
      if (declared.includes(f) || declared.includes(path.posix.basename(f))) why = `lit la sortie de ${f} (déclaré dans la suite)`;
      else if (graph?.get(s)?.mentions?.has(f)) {
        lines = lines || changedLinesByFile(repo, code, since);
        const frag = checkedFragment(textOf(s), lines.get(f));
        if (frag) why = `vérifie le texte modifié de ${f} (« ${frag.trim()} »)`;
      }
      if (why) links.set(s, [...(links.get(s) || []), { file: f, why }]);
    }
  }
  return links;
}

// ---------------------------------------------------------------------------
// Own tests of a changed file (2026-11-29)
// ---------------------------------------------------------------------------
// Chef's decision (2026-11-29, after the refusal of v0.227.0): « le plafond de 15 suites de
// la ciblée doit toujours garder les tests propres à un fichier modifié (ex. android/,
// docs/ANDROID-PARITY.md) ». The 0.227.0 change of android/ and of the parity document
// selected `_test_android_parity.mjs` only as a covering suite, the cap dropped it, and its
// red was first seen by the production check. A suite is the OWN test of a changed file when
// it is named after it (`_test_<stem>.mjs`, code files) or declares it
// (`// owns: android/, docs/ANDROID-PARITY.md` — a path, a folder ending in `/`, or `dir/**`);
// it runs for that file even when the file is a document or out of scope, and is never capped
// nor dropped by the coverage-map refinement (its reason does not start with « couvre »).
export const OWNS_RE = /^\s*\/\/\s*owns:\s*(.+?)\s*$/gm;

/** Paths a suite declares it owns (`// owns: a, dir/`). Pure. */
export function declaredOwned(src) {
  return [...String(src || '').matchAll(OWNS_RE)].flatMap(m => m[1].split(/[,\s]+/)).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
}

/** True when `file` (repo-relative, posix) is designated by an `owns` entry. Pure. */
export function ownsFile(entry, file) {
  const e = entry.replace(/\/\*\*$/, '/');
  return e.endsWith('/') ? file.startsWith(e) : file === e;
}

/**
 * Own suites of the changed files. → Map<suite basename, [changed file]>.
 * `textOf(suite path)` reads a suite (injected by the tests).
 */
export function ownSuites(changed, suites, textOf) {
  const out = new Map();
  const add = (s, f) => out.set(s, [...(out.get(s) || []), f]);
  const declared = suites.map(s => [s, declaredOwned(textOf(s))]);
  for (const f of changed) {
    const stem = path.posix.basename(f).replace(/\.[^.]+$/, '').replace(/-/g, '_');
    for (const [s, owned] of declared) {
      const k = path.posix.basename(s);
      if (k === f || s === f) continue;
      if ((CODE_RE.test(f) && k === `_test_${stem}.mjs`) || owned.some(e => ownsFile(e, f))) add(k, f);
    }
  }
  return out;
}

/**
 * Applies the cap. `picked`: Map<suite, Set<reason>> (mutated); `rank`: Map<suite, closeness>
 * for the suites chosen by coverage; `weight(suite)`: direct references (more = more integrated).
 * Transitive suites (closeness 1) are always dropped, then the farthest beyond the cap.
 * → dropped [{file, reason}].
 */
export function capSuites(picked, rank, weight) {
  const covering = [...picked].filter(([k, why]) => rank.has(k) && [...why].every(w => w.startsWith('couvre ')))
    .sort((a, b) => rank.get(a[0]) - rank.get(b[0]) || weight(b[0]) - weight(a[0]) || a[0].localeCompare(b[0]));
  const room = Math.max(0, MAX_COVERING_SUITES - (picked.size - covering.length));
  const dropped = [];
  covering.forEach(([k], i) => {
    const transitive = rank.get(k) > 0;
    if (!transitive && i < room) return;
    picked.delete(k);
    dropped.push({ file: k, reason: `${transitive ? 'couverture transitive seulement (n’importe ni ne nomme le fichier modifié)' : `plafond de ${MAX_COVERING_SUITES} suites ciblées dépassé`} — reportée à la non-régression complète a posteriori` });
  });
  return dropped;
}

/** Default deadline (minutes) of a targeted pass under the idle-time policy (`noFull`). */
export const DEFAULT_TARGETED_DEADLINE_MIN = 25;
/** Deadline (minutes) of an express pass (0.185.0, same value as EXPRESS_DEADLINE_MIN of express-delivery.mjs). */
export const EXPRESS_TARGETED_DEADLINE_MIN = 10;
/**
 * Deadline of a targeted pass, in minutes (null = none). An explicit value (`--timeout-min`,
 * ORCH_REGRESS_TIMEOUT_MIN) wins; the default applies only under `noFull`, where the selection is
 * capped: without it the selection is not capped and a long but healthy pass must not be cut.
 */
export function targetedDeadlineMin({ targeted, timeoutMin, envMin, noFull, express = false } = {}) {
  if (!targeted) return null;
  const n = Number(timeoutMin || envMin);
  if (n > 0) return n;
  // 0.185.0: an express pass (express-delivery.mjs) is a few minutes by design.
  if (express) return EXPRESS_TARGETED_DEADLINE_MIN;
  return noFull ? DEFAULT_TARGETED_DEADLINE_MIN : null;
}

/** What the report keeps of a selection, and what the console prints. */
export function selectionSummary(sel) {
  return { suites: sel.suites || null, http: sel.http ?? true, browser: sel.browser ?? true, ...(sel.deferred ? { deferred: sel.deferred } : {}), ...(sel.dropped?.length ? { dropped: sel.dropped } : {}) };
}
export function selectionLines(sel) {
  return [...(sel.deferred || []), ...(sel.dropped || [])].map(o => `   ${o.file} — ${o.reason}`);
}

/**
 * Account of a run stopped by its deadline (never « code null, no KO »):
 * suites passed, failed, and not played (planned minus finished).
 */
export function timeoutBilan({ planned = [], results = [], limitMin }) {
  const done = results.filter(r => r.stage === 'suite');
  const passed = done.filter(r => r.status === 'OK').map(r => r.name);
  const failed = done.filter(r => r.status === 'KO').map(r => r.name);
  const seen = new Set(done.map(r => r.name));
  return { limitMin, passed, failed, notRun: planned.filter(n => !seen.has(n)) };
}
export function timeoutLines(b) {
  return [`DÉLAI DÉPASSÉ (${b.limitMin} min) — ${b.passed.length} suite(s) passée(s), ${b.failed.length} échouée(s)${b.failed.length ? ` (${b.failed.join(', ')})` : ''}, ${b.notRun.length} non jouée(s) ou interrompue(s)${b.notRun.length ? ` (${b.notRun.join(', ')})` : ''}`];
}

/** True when package.json differs from `since` only by its "version" field. */
export function versionOnlyPackageChange(repo, since = 'HEAD') {
  let before = null, after = null;
  try { before = JSON.parse(git(repo, ['show', `${since}:package.json`])); } catch { return false; }
  try { after = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')); } catch { return false; }
  delete before.version; delete after.version;
  return JSON.stringify(before) === JSON.stringify(after);
}

/**
 * Selection for a set of changed files.
 * → { full: false, suites: [{file, reasons}], http, browser, reasons: {http, browser}, docsOnly, outOfScope: [{file, reason}] }
 *   | { full: true, reason }
 * With `noFull` (0.142.0): never `full`; `deferred: [{file, reason}]` instead.
 */
export function selectTargets(repo, changed, { since = 'HEAD', files = repoFiles(repo), noFull = false, cap = true, refine = refineLinks } = {}) {
  const graph = referenceGraph(repo, files);
  const suites = files.filter(f => /^scripts\/_test_[^/]+\.mjs$/.test(f));
  const coverage = new Map(suites.map(s => [s, coverageOf(graph, s)]));
  const httpCover = new Set(HTTP_ROOTS.filter(f => files.includes(f)).flatMap(r => [...coverageOf(graph, r), ...importClosure(graph, [r])]));
  const picked = new Map();
  const rank = new Map();
  const coverLinks = new Map();   // suite path → changed files it covers (for the coverage-map refinement)
  const add = (s, why) => { const k = path.posix.basename(s); if (!picked.has(k)) picked.set(k, new Set()); picked.get(k).add(why); };
  for (const b of BASE_SUITES) if (suites.some(s => s.endsWith(`/${b}`))) add(b, 'socle (toujours exécuté)');
  let http = false, browser = false;
  const httpWhy = new Set(), browserWhy = new Set(), docsOnly = [], outOfScope = [], deferred = [];
  const fullOr = (file, reason) => { if (!noFull) return { full: true, reason }; deferred.push({ file, reason: `${reason} — reportée à la non-régression complète a posteriori (inactivité)` }); return null; };
  for (const f of changed) {
    const oos = OUT_OF_SCOPE.find(o => o.re.test(f));
    if (oos) { outOfScope.push({ file: f, reason: oos.reason }); continue; }
    if (FULL_TRIGGERS.includes(f)) { const r = fullOr(f, `${f} modifié (dépendances)`); if (r) return r; continue; }
    if (TOOLING_FILES.includes(f)) {
      for (const s of TOOLING_SUITES) if (suites.some(x => x.endsWith(`/${s}`))) add(s, `outillage de la non-régression : ${f}`);
      if (f === 'scripts/regression.mjs') { http = true; httpWhy.add(`${f} (définit les parcours HTTP)`); }
    }
    if (f === 'package.json') {
      if (versionOnlyPackageChange(repo, since)) { docsOnly.push(f); continue; }
      const r = fullOr(f, 'package.json modifié au-delà du numéro de version (dépendances, scripts)'); if (r) return r; continue;
    }
    if (DOC_RE.test(f)) { docsOnly.push(f); continue; }
    let covered = TOOLING_FILES.includes(f);   // its TOOLING_SUITES were added above
    for (const [s, cov] of coverage) if (cov.has(f)) {
      covered = true;
      // A modified suite runs itself and is never capped: otherwise the pass stays green on a test it never played.
      if (s === f) { add(s, `suite modifiée : ${f}`); continue; }
      add(s, `couvre ${f}`);
      if (!coverLinks.has(s)) coverLinks.set(s, new Set());
      coverLinks.get(s).add(f);
      const k = path.posix.basename(s), c = closeness(k, f, new Set([...graph.get(s).mentions, ...graph.get(s).imports]));
      rank.set(k, Math.min(rank.get(k) ?? 9, c));
    }
    if (httpCover.has(f)) { http = true; httpWhy.add(f); covered = true; }
    if (f.startsWith('public/') || BROWSER_ROOTS.includes(f)) { browser = true; http = true; browserWhy.add(f); httpWhy.add(f); covered = true; }
    if (!covered) { const r = fullOr(f, `${f} n'est couvert par aucune suite ni aucun étage : non-régression complète`); if (r) return r; }
  }
  // 0.223.0: a reader of a changed module's text or output is never capped nor refined away
  // (its reason does not start with « couvre »).
  for (const [s, ls] of readerLinks(repo, changed.filter(f => !OUT_OF_SCOPE.some(o => o.re.test(f))), { since, suites, graph })) for (const l of ls) add(s, l.why);
  // 2026-11-29: the own test of a changed file — documents and out-of-scope files included — always runs.
  const readSuite = (s) => { try { return fs.readFileSync(path.join(repo, s), 'utf8'); } catch { return ''; } };
  for (const [s, fs_] of ownSuites(changed, suites, readSuite)) for (const f of fs_) add(s, `test propre de ${f}`);
  const weight = (k) => { const n = graph.get(suites.find(x => x.endsWith(`/${k}`))); return n ? new Set([...n.mentions, ...n.imports]).size : 0; };
  // 2026-11-26 (« Puis fait affiner »), under `noFull` only (the full run after the fact covers
  // the rest), and never with `cap: false`: a suite chosen only because it covers changed code
  // stays only if the coverage map shows it executes a changed line (coverage-map.mjs).
  let refined = null;
  const refineDropped = [];
  if (noFull && cap && refine) {
    const links = new Map();
    for (const [s, set] of coverLinks) {
      const why = picked.get(path.posix.basename(s));
      if (why && [...why].every(w => w.startsWith('couvre '))) links.set(s, new Set([...set].filter(f => CODE_RE.test(f))));
    }
    for (const [s, set] of links) if (!set.size) links.delete(s);
    const before = picked.size;
    const r = refine({ repo, since, links });
    if (r.dropped.length < links.size || !links.size) {
      for (const d of r.dropped) { picked.delete(path.posix.basename(d.test)); refineDropped.push({ file: path.posix.basename(d.test), reason: `${d.reason} — reportée à la non-régression complète a posteriori` }); }
    }
    refined = { used: r.used && refineDropped.length > 0, before, kept: picked.size, mapAt: r.map?.at || null, files: r.files, dropped: refineDropped.length };
  }
  // 0.211.0: `cap: false` (--no-cap, the production jump's run): never the full run, nothing dropped either.
  const dropped = [...refineDropped, ...(noFull && cap ? capSuites(picked, rank, weight) : [])];
  return {
    full: false,
    dropped,
    suites: [...picked].map(([file, why]) => ({ file, reasons: [...why] })).sort((a, b) => a.file.localeCompare(b.file)),
    http, browser, reasons: { http: [...httpWhy], browser: [...browserWhy] }, docsOnly, outOfScope,
    ...(noFull ? { deferred } : {}),
    ...(refined ? { refined } : {}),
  };
}
