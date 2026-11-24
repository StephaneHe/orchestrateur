// ============================================================================
// scripts/test-scope.mjs — test files a step may modify (0.202.0, lever testsAsked)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle » — lot 3 « Moins de pauses »: « une étape a le droit de modifier un
// test quand la demande porte précisément sur ce test (ou sur un fichier rangé
// sous tests/ qui n'est pas un test, comme un utilitaire) ».
//
// Existing tests stay protected (their fingerprint is compared after the step),
// except two cases decided by the code, never by words:
//   - the request NAMES the file (its path, or its file name when that name is
//     unique among the project's test files);
//   - the file matches the test globs, lives under a test directory (tests/,
//     test/, __tests__/, spec/), and declares no test case (a helper, a fixture
//     builder…), counted by item-tests.mjs.
// Pure apart from `readText`.
// ============================================================================

import path from 'node:path';
import { countTestCases } from './item-tests.mjs';

const TEST_DIR_RE = /(^|\/)(tests?|__tests__|spec)\//i;
const posix = (f) => String(f || '').replace(/\\/g, '/');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The test files the request names explicitly: [{file, why}]. */
export function requestedTestFiles(request, testFiles) {
  const text = posix(request);
  if (!text.trim()) return [];
  const files = [...new Set((testFiles || []).map(posix))];
  const byBase = new Map();
  for (const f of files) byBase.set(path.posix.basename(f).toLowerCase(), (byBase.get(path.posix.basename(f).toLowerCase()) || 0) + 1);
  const out = [];
  for (const f of files) {
    const base = path.posix.basename(f);
    // A path cited whole (any prefix before it: ./, the project folder…).
    if (new RegExp(`(^|[\\s\`'"«(/])${escapeRe(f)}(?=$|[\\s\`'"»),.:;!?])`, 'i').test(text)) { out.push({ file: f, why: `la demande nomme ${f}` }); continue; }
    // Its file name alone, when no other test file has that name.
    if (byBase.get(base.toLowerCase()) === 1 && /\./.test(base) && base.length >= 6
      && new RegExp(`(^|[\\s\`'"«(/])${escapeRe(base)}(?=$|[\\s\`'"»),.:;!?])`, 'i').test(text)) out.push({ file: f, why: `la demande nomme ${base}` });
  }
  return out;
}

/** Files under a test directory that declare no test case (helpers): [{file, why}]. */
export function testHelperFiles(testFiles, readText) {
  const out = [];
  for (const f of [...new Set((testFiles || []).map(posix))]) {
    if (!TEST_DIR_RE.test(f)) continue;
    let s = null;
    try { s = readText(f); } catch { s = null; }
    if (s == null) continue;
    if (countTestCases(s, f) === 0) out.push({ file: f, why: `${f} est rangé sous les tests mais ne déclare aucun test (utilitaire)` });
  }
  return out;
}

/** Both, without duplicates (request first): [{file, why}]. */
export function editableTests({ request, testFiles, readText }) {
  const seen = new Set();
  return [...requestedTestFiles(request, testFiles), ...testHelperFiles(testFiles, readText)].filter(e => (seen.has(e.file) ? false : (seen.add(e.file), true)));
}

/** The line given to the step when some tests may be modified. */
export function editableTestsLine(list) {
  if (!list?.length) return '';
  return `Tests modifiables à cette étape (exception à la protection des tests, décidée par l’orchestrateur) : ${list.slice(0, 12).map(e => `${e.file} — ${e.why}`).join(' ; ')}${list.length > 12 ? ` ; … (+${list.length - 12})` : ''}. Tous les autres tests existants restent protégés.`;
}
