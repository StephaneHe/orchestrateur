// ============================================================================
// scripts/junit-reports.mjs — failed tests read from Gradle's JUnit XML reports
// (0.244.2)
// ============================================================================
//
// Incident p-20261201T082639-aaf5b1 (orchestrateur-android, 2026-12-01): the test
// command « gradlew testDebugUnitTest -q » only printed « There were failing
// tests. See the report at …/index.html ». The engine, which names failed tests
// from the command's output (test-failures.mjs), named none: it refused the
// Rouge step twice (« l'échec ne cite pas le test ajouté ») then paused on
// SUITE_NO_FAILURE. Gradle always writes one JUnit XML file per test class
// (<module>/build/test-results/<task>/TEST-<class>.xml): a red test command of a
// Gradle project gets the failed tests of the reports written during the run
// appended to its output, in Gradle's own console form (« Class > test FAILED »),
// so every reader of test-failures.mjs names them.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

const GRADLE_FILES = ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle', 'gradlew', 'gradlew.bat'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.gradle', '.regress', '.idea', '.orchestrateur', 'src']);
const MAX_DEPTH = 5;
const MAX_REPORTS = 2000;
const MAX_FAILED = 50;
// Clock slack between the run's start and the report's mtime (coarse file-system times).
const SLACK_MS = 2000;

export const JUNIT_HEADER = '[orchestrateur] tests en échec lus dans les rapports JUnit XML de Gradle (build/test-results) :';

/** Is `cwd` a Gradle project (a Gradle build file or wrapper at its root)? */
export function isGradleProject(cwd) {
  if (!cwd) return false;
  return GRADLE_FILES.some(f => { try { return fs.statSync(path.join(cwd, f)).isFile(); } catch { return false; } });
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
const attrs = (s) => Object.fromEntries([...String(s || '').matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map(m => [m[1], decode(m[2])]));
const oneLine = (s, n = 200) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * Failed test cases of one JUnit XML text (pure).
 * → { tests, failures: [{ classname, name, message }] }
 */
export function parseJunitXml(xml) {
  const text = String(xml || '');
  const failures = [];
  let tests = 0;
  for (const m of text.matchAll(/<testsuite\b([^>]*)>/g)) { const n = Number(attrs(m[1]).tests); if (Number.isFinite(n)) tests += n; }
  for (const m of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[2] || '';
    const bad = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (!bad) continue;
    const a = attrs(m[1]), b = attrs(bad[2]);
    const detail = decode((bad[3] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
    failures.push({ classname: a.classname || '', name: a.name || '', message: oneLine(b.message || detail || b.type || '') });
  }
  return { tests, failures };
}

/** JUnit XML report files under `cwd` (any module's build/test-results), written at or after `since` (ms). */
export function junitReportFiles(cwd, { since = 0 } = {}) {
  const out = [];
  const walk = (dir, depth, inResults) => {
    if (out.length >= MAX_REPORTS) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (inResults) { walk(p, depth + 1, true); continue; }
        if (SKIP_DIRS.has(e.name) || depth >= MAX_DEPTH) continue;
        if (e.name === 'test-results' && path.basename(dir) === 'build') walk(p, depth + 1, true);
        else walk(p, depth + 1, false);
      } else if (inResults && /^TEST-.+\.xml$/i.test(e.name)) {
        try { if (fs.statSync(p).mtimeMs >= since - SLACK_MS) out.push(p); } catch { /* gone */ }
      }
    }
  };
  walk(cwd, 0, false);
  return out.sort();
}

/**
 * Failed tests of the JUnit reports written by a run (since `since`).
 * → { reports, tests, failures: [{ classname, name, message, report }] }
 */
export function junitFailures(cwd, { since = 0 } = {}) {
  const reports = junitReportFiles(cwd, { since });
  let tests = 0;
  const failures = [];
  for (const f of reports) {
    let xml = ''; try { xml = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const r = parseJunitXml(xml);
    tests += r.tests;
    for (const x of r.failures) failures.push({ ...x, report: path.relative(cwd, f).split(path.sep).join('/') });
  }
  return { reports: reports.length, tests, failures };
}

/** The lines appended to the output, in Gradle's console form (pure). '' when nothing failed. */
export function junitFailureText({ tests, failures }) {
  if (!failures?.length) return '';
  const lines = [JUNIT_HEADER];
  for (const f of failures.slice(0, MAX_FAILED)) {
    lines.push(`${f.classname || '?'} > ${f.name || '?'} FAILED`);
    if (f.message) lines.push(`    ${f.message}`);
  }
  if (failures.length > MAX_FAILED) lines.push(`    … et ${failures.length - MAX_FAILED} autre(s)`);
  if (tests > 0) lines.push(`${tests} tests completed, ${failures.length} failed`);
  return lines.join('\n');
}

/**
 * A red test command's output, with the failed tests of a Gradle project's JUnit
 * reports (written since `since`) appended. Unchanged when the command passed,
 * when `cwd` is not a Gradle project, or when no fresh report names a failure.
 */
export function withJunitFailures(out, { cwd, since = 0, ok = false } = {}) {
  const text = String(out ?? '');
  if (ok || !isGradleProject(cwd) || text.includes(JUNIT_HEADER)) return text;
  let extra = '';
  try { extra = junitFailureText(junitFailures(cwd, { since })); } catch { return text; }
  return extra ? `${text}${text && !text.endsWith('\n') ? '\n' : ''}${extra}\n` : text;
}
