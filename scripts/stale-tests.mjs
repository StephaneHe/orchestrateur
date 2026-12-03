// ============================================================================
// scripts/stale-tests.mjs — tests invalidated by a change, before verification
// ============================================================================
//
// User decision (2026-11-26): an AI review of the diff and its tests, then real
// test runs without AI, then ONE correction pass, then the normal verification.
// This module holds the deterministic parts: which tests depend on a change,
// which red results the correction pass may take over, and the guard on the
// tests of the user requirements registry. It never writes anything.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { gitSync } from './git-run.mjs';
import { changedSince, runnableTests, importClosure, importDepths, readTexts, readersOf, failingTestFiles } from './pipeline-speed.mjs';
import { parseTestOutput } from './test-failures.mjs';
import { countTestCases } from './item-tests.mjs';

export const STALE_STEP_IDS = Object.freeze(['relecture-tests', 'essai-tests', 'corriger-tests']);
export const REVIEW_MODEL = 'claude-sonnet-5-5';
export const REVIEW_FILE = 'relecture-tests.json';
export const TRIAL_FILE = 'essai-tests.json';
export const FIX_FILE = 'corriger-tests.md';
export const REMOVED_HEADING = 'Tests supprimés';
/** The review's case on the Models page, for the pipeline step and the delivery verification alike. */
export const REVIEW_SLOT = 'dev.relecture-tests';
/** The review's instructions (French: read by the model), shared by both callers. */
export const REVIEW_ROLE = 'Ton rôle : RELECTURE DES TESTS, en lecture seule. Lis le diff du changement en cours (git diff, fichiers nouveaux compris) et les tests qui en dépendent, puis liste les tests probablement INVALIDÉS par ce changement : signature, message ou comportement attendu qui a changé, couverture manquante d’un fichier neuf.';
export const REVIEW_JSON = '{"invalides": [{"test": "chemin/relatif/du/test", "raison": "…"}]}';
const DEFAULT_REGISTRY = 'docs/USER_REQUIREMENTS.md';
const CODE_RE = /\.(m?js|cjs|mts|cts|ts|tsx|jsx|kt|kts|java|py|go|rs|cs|swift|c|cc|cpp|h)$/i;
export const isCodeFile = (f) => CODE_RE.test(f);

const gitOut = (cwd, args) => {
  const r = gitSync(['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};
const filesAt = (cwd, ref) => new Set((gitOut(cwd, ['ls-tree', '-r', '--name-only', ref]) || '').split('\n').filter(Boolean));
const readNow = (cwd, f) => { try { return fs.readFileSync(path.join(cwd, f), 'utf8'); } catch { return null; } };
const isDoc = (f, cfg) => /\.md$/i.test(f) || f.startsWith('docs/') || (cfg.versionFiles || []).includes(f)
  || [cfg.changelog || 'CHANGELOG.md', cfg.requirements].filter(Boolean).includes(f);

/**
 * What a change since `from` puts at stake.
 * dependents: tests that already existed, untouched, and import or name a
 *   modified file (the only red results the correction pass may take over);
 * direct: tests importing or naming a modified file themselves;
 * uncovered: new code files no test reaches.
 */
export function staleScope({ cwd, cfg, from, isTest }) {
  const changed = changedSince(cwd, from);
  const sources = changed.filter(f => !isTest(f) && !isDoc(f, cfg) && fs.existsSync(path.join(cwd, f)));
  const none = { changed, sources, dependents: [], direct: [], uncovered: [], via: {} };
  if (!sources.length) return none;
  const tests = runnableTests(cwd, isTest);
  const texts = readTexts(cwd, tests);
  const atFrom = filesAt(cwd, from);
  const cache = new Map();
  const links = sources.map((src) => {
    const named = readersOf(tests, texts, [src]);
    const reach = tests.filter(t => named.has(t) || importClosure(cwd, t, cache).has(src));
    return { src, reach, direct: reach.filter(t => named.has(t) || importDepths(cwd, t, cache).get(src) === 1) };
  });
  const touched = new Set(changed);
  const uniq = (list) => [...new Set(list)].sort();
  // via: the modified sources that link each test (part of the per-file test cache key, test-pool.mjs).
  const via = {};
  for (const l of links) for (const t of l.reach) via[t] = [...new Set([...(via[t] || []), l.src])].sort();
  return {
    ...none,
    via,
    dependents: uniq(links.flatMap(l => l.reach)).filter(t => atFrom.has(t) && !touched.has(t)),
    direct: uniq(links.flatMap(l => l.direct)),
    uncovered: links.filter(l => !l.reach.length && !atFrom.has(l.src) && isCodeFile(l.src)).map(l => l.src),
  };
}

export const needsStalePass = (scope) => scope.dependents.length > 0 || scope.uncovered.length > 0;

/**
 * The failing files of a red run when EVERY failure belongs to a test the
 * correction pass takes over; null as soon as one failure is anything else.
 */
export function toleratedFailures({ cwd, isTest, out, code, tolerable }) {
  const parsed = parseTestOutput(out, { code });
  if (parsed.kind !== 'tests' || !parsed.failed.length) return null;
  if ((parsed.counts?.failed ?? 0) > parsed.failed.length) return null;
  const tests = runnableTests(cwd, isTest);
  const files = failingTestFiles(tests, readTexts(cwd, tests), out, code);
  const allowed = new Set(tolerable);
  return files.length && files.every(f => allowed.has(f)) ? files : null;
}

const ASSERTION_RES = [/\bassert\w*(?:\.\w+)*\s*\(/g, /\bexpect\s*\(/g, /^\s*assert\s/gm, /\b(?:ok|t)\s*\(/g];
const SKIP_RE = /\.(?:skip|todo)\b|\bskip\s*:\s*true|@Ignore\b|@pytest\.mark\.skip/g;
const count = (text, re) => (text.match(re) || []).length;
const assertions = (text) => ASSERTION_RES.reduce((n, re) => n + count(text, re), 0);

/** Why a test file got weaker (pure), or null. `after` null = deleted. */
export function weakening(file, before, after) {
  if (after == null) return 'supprimé';
  const a = assertions(before), b = assertions(after);
  if (b < a) return `${a} → ${b} assertion(s)`;
  const c = countTestCases(before, file), d = countTestCases(after, file);
  if (d < c) return `${c} → ${d} cas de test`;
  return count(after, SKIP_RE) > count(before, SKIP_RE) ? 'cas de test désactivé(s)' : null;
}

/**
 * Tests of the requirements registry (as it was at `from`: editing the registry
 * escapes nothing) deleted or weakened since. → [{ file, why }]
 */
export function weakenedRequirementTests({ cwd, cfg, from, isTest }) {
  const registry = gitOut(cwd, ['show', `${from}:${cfg.requirements || DEFAULT_REGISTRY}`]);
  if (!registry) return [];
  // Only a file modified or deleted since `from` can have been weakened: one
  // diff lists them, instead of one `git show` per cited test.
  const touched = gitOut(cwd, ['diff', '--no-renames', '--diff-filter=MDT', '--name-only', '-z', from]) || '';
  return touched.split('\0')
    .filter(f => f && isTest(f) && (registry.includes(f) || registry.includes(path.posix.basename(f))))
    .map((file) => {
      const before = gitOut(cwd, ['show', `${from}:${file}`]);
      return { file, why: before == null ? null : weakening(file, before.replace(/\r\n/g, '\n'), readNow(cwd, file)) };
    })
    .filter(x => x.why);
}

/** Test files present at `from` and gone now. */
export function deletedTests({ cwd, from, isTest }) {
  return [...filesAt(cwd, from)].filter(f => isTest(f) && !fs.existsSync(path.join(cwd, f))).sort();
}

/** Lines of a « ## <heading> » section (pure), or null when absent. */
export function sectionLines(text, heading) {
  const lines = String(text || '').split(/\r?\n/);
  const start = lines.findIndex(l => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).filter(l => l.trim());
}

/** The review's list (pure): [{test, raison}], or null when the artefact is not valid. */
export function parseReview(text) {
  let j;
  try { j = JSON.parse(String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return null; }
  if (!Array.isArray(j?.invalides) || !j.invalides.every(x => x && typeof x.test === 'string' && x.test.trim())) return null;
  return j.invalides.map(x => ({ test: x.test.trim().replace(/\\/g, '/'), raison: String(x.raison || '').slice(0, 400) }));
}

/** Item test counts shifted by what the correction pass added or removed (pure). */
export function shiftedBase(base, before, after) {
  if (!base) return base;
  const files = [...new Set([...Object.keys(base), ...Object.keys(before), ...Object.keys(after)])];
  return Object.fromEntries(files.map(f => [f, (Number(base[f]) || 0) + (Number(after[f]) || 0) - (Number(before[f]) || 0)]));
}
