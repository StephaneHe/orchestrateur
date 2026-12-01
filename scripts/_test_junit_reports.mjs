#!/usr/bin/env node
// ============================================================================
// scripts/_test_junit_reports.mjs — a red Gradle test command names its failed
// tests, read from Gradle's JUnit XML reports (0.244.2)
// ============================================================================
//
// Incident p-20261201T082639-aaf5b1 (orchestrateur-android, 2026-12-01): the
// command « gradlew testDebugUnitTest -q » only printed « There were failing
// tests. See the report at …/index.html ». The engine named no failed test: it
// refused the Rouge step twice (« l'échec ne cite pas le test ajouté ») then
// paused on SUITE_NO_FAILURE.
//
// Request (chef, 2026-12-01), verbatim: « Le moteur doit lire les rapports JUnit
// XML de Gradle (app/build/test-results/**/TEST-*.xml) pour nommer les tests en
// échec, pour tout projet Android/Gradle. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. a JUnit XML report: failed and errored test cases (class, name, message,
//      entities decoded), passing and skipped ones left out;
//   2. only the reports of a Gradle project, written during the run, under any
//      module's build/test-results;
//   3. the real engine (runPooledTests, real launcher) running a quiet Gradle-like
//      command: its red output names the failed test, which test-failures.mjs
//      reads as « tests » (not « no failure ») and the pause diagnosis no longer
//      reads as SUITE_NO_FAILURE; a non-Gradle project's output is unchanged.
//
//   node scripts/_test_junit_reports.mjs
// ============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../tests/fixture-speed.mjs';
import { parseJunitXml, junitReportFiles, junitFailures, withJunitFailures, isGradleProject, JUNIT_HEADER } from './junit-reports.mjs';
import { parseTestOutput } from './test-failures.mjs';
import { readTestOutput } from './pause-diagnosis.mjs';
import { runPooledTests, suiteFailWhy } from './pipeline-engine.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'junit-reports-'));
process.env.ORCH_SUITE_LOCK_DIR = path.join(tmp, 'locks');
let n = 0;
const ok = (label) => { n++; console.log(`  ✓ ${label}`); };

const QUIET_OUT = [
  '',
  'FAILURE: Build failed with an exception.',
  '',
  '* What went wrong:',
  "Execution failed for task ':app:testDebugUnitTest'.",
  '> There were failing tests. See the report at: file:///I:/Dev/orchestrateur-android/app/build/reports/tests/testDebugUnitTest/index.html',
  '',
  '* Try:',
  '> Run with --scan to get full insights.',
  '',
  'BUILD FAILED in 14s',
  '',
].join('\n');

const REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="fr.orch.app.QueueScreenTest" tests="3" skipped="1" failures="1" errors="0" timestamp="2026-12-01T08:30:00" hostname="pc" time="0.4">
  <properties/>
  <testcase name="shows the queue of the musician" classname="fr.orch.app.QueueScreenTest" time="0.1"/>
  <testcase name="names the waiting task &amp; its &quot;rank&quot;" classname="fr.orch.app.QueueScreenTest" time="0.2">
    <failure message="org.junit.ComparisonFailure: expected:&lt;[2]&gt; but was:&lt;[1]&gt;" type="org.junit.ComparisonFailure">org.junit.ComparisonFailure: expected:&lt;[2]&gt; but was:&lt;[1]&gt;
	at org.junit.Assert.assertEquals(Assert.java:117)</failure>
  </testcase>
  <testcase name="skipped one" classname="fr.orch.app.QueueScreenTest" time="0"><skipped/></testcase>
  <system-out><![CDATA[]]></system-out>
</testsuite>
`;
const ERROR_REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="fr.orch.app.ApiTest" tests="1" failures="0" errors="1">
  <testcase name="readsVersion" classname="fr.orch.app.ApiTest" time="0.01">
    <error type="java.lang.NullPointerException"><![CDATA[java.lang.NullPointerException: version is null
	at fr.orch.app.Api.version(Api.kt:12)]]></error>
  </testcase>
</testsuite>
`;

try {
  // ── 1. one report ────────────────────────────────────────────────────────
  {
    const r = parseJunitXml(REPORT);
    assert.equal(r.tests, 3);
    assert.equal(r.failures.length, 1);
    assert.deepEqual(r.failures[0], { classname: 'fr.orch.app.QueueScreenTest', name: 'names the waiting task & its "rank"', message: 'org.junit.ComparisonFailure: expected:<[2]> but was:<[1]>' });
    const e = parseJunitXml(ERROR_REPORT);
    assert.equal(e.failures.length, 1);
    assert.equal(e.failures[0].name, 'readsVersion');
    assert.match(e.failures[0].message, /NullPointerException: version is null/);
    assert.equal(parseJunitXml('<testsuite tests="1"><testcase name="a" classname="b"/></testsuite>').failures.length, 0);
    ok('rapport JUnit : échecs et erreurs lus (classe, nom, message, entités décodées), tests verts et ignorés laissés');
  }

  // ── 2. which reports ─────────────────────────────────────────────────────
  const proj = path.join(tmp, 'android');
  const results = path.join(proj, 'app', 'build', 'test-results', 'testDebugUnitTest');
  fs.mkdirSync(results, { recursive: true });
  fs.mkdirSync(path.join(proj, 'app', 'src', 'test', 'java', 'fr', 'orch', 'app'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'settings.gradle.kts'), 'rootProject.name = "android"\ninclude(":app")\n');
  const old = path.join(results, 'TEST-fr.orch.app.OldTest.xml');
  fs.writeFileSync(old, REPORT.replace(/QueueScreenTest/g, 'OldTest'));
  const past = new Date(Date.now() - 3_600_000);
  fs.utimesSync(old, past, past);
  fs.writeFileSync(path.join(results, 'TEST-fr.orch.app.QueueScreenTest.xml'), REPORT);
  fs.writeFileSync(path.join(results, 'output.bin'), 'x');
  assert.equal(isGradleProject(proj), true);
  assert.equal(isGradleProject(tmp), false);
  const since = Date.now() - 60_000;
  assert.deepEqual(junitReportFiles(proj, { since }).map(f => path.basename(f)), ['TEST-fr.orch.app.QueueScreenTest.xml']);
  assert.equal(junitReportFiles(proj).length, 2);
  const jf = junitFailures(proj, { since });
  assert.equal(jf.failures.length, 1);
  assert.equal(jf.failures[0].report, 'app/build/test-results/testDebugUnitTest/TEST-fr.orch.app.QueueScreenTest.xml');
  ok('seuls les rapports écrits pendant la commande (build/test-results de chaque module), jamais un ancien rapport');

  const out = withJunitFailures(QUIET_OUT, { cwd: proj, since });
  assert.ok(out.startsWith(QUIET_OUT) && out.includes(JUNIT_HEADER));
  assert.ok(!out.includes('OldTest'));
  assert.equal(withJunitFailures(QUIET_OUT, { cwd: proj, since, ok: true }), QUIET_OUT);
  assert.equal(withJunitFailures(QUIET_OUT, { cwd: tmp, since }), QUIET_OUT);
  assert.equal(withJunitFailures(out, { cwd: proj, since }), out);
  const before = parseTestOutput(QUIET_OUT, { code: 1 });
  assert.notEqual(before.kind, 'tests');
  const f = parseTestOutput(out, { code: 1 });
  assert.equal(f.kind, 'tests');
  assert.equal(f.runner, 'gradle');
  assert.deepEqual(f.failed.map(t => t.name), ['fr.orch.app.QueueScreenTest > names the waiting task & its "rank"']);
  assert.match(f.failed[0].error, /expected:<\[2\]> but was:<\[1\]>/);
  assert.deepEqual(f.counts, { total: 3, failed: 1, passed: 2 });
  ok('sortie complétée : test-failures.mjs nomme le test en échec (Gradle), sans rien changer à un projet non Gradle ni à une commande verte');

  // ── 3. the real engine ───────────────────────────────────────────────────
  // A quiet Gradle-like command: writes its JUnit report, prints only « There were failing tests ».
  const fake = path.join(proj, 'fake-gradlew.mjs');
  fs.writeFileSync(fake, [
    "import fs from 'node:fs';",
    `fs.writeFileSync(${JSON.stringify(path.join(results, 'TEST-fr.orch.app.ApiTest.xml'))}, ${JSON.stringify(ERROR_REPORT)});`,
    `process.stderr.write(${JSON.stringify(QUIET_OUT)});`,
    'process.exit(1);',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(proj, 'app', 'src', 'test', 'java', 'fr', 'orch', 'app', 'ApiTest.kt'), 'class ApiTest { @Test fun readsVersion() {} }\n');
  const runDir = path.join(tmp, 'run'); fs.mkdirSync(runDir);
  const cfg = { testCommand: 'node fake-gradlew.mjs', testTimeoutMin: 2 };
  const ctx = { root: tmp, projectName: 'android', run: 'p-test', cwd: proj, cfg, runDir, testEnv: { ...process.env }, stepKey: '04-rouge', tuning: {} };
  const t = runPooledTests(ctx, { files: ['app/src/test/java/fr/orch/app/ApiTest.kt'], via: {}, command: 'node fake-gradlew.mjs' });
  assert.equal(t.ok, false);
  assert.ok(t.out.includes('There were failing tests'), t.out);
  assert.ok(t.out.includes('fr.orch.app.ApiTest > readsVersion FAILED'), t.out);
  assert.ok(t.out.includes('ApiTest'), 'the Rouge check (name of the added test file cited by the failure) now finds it');
  const ft = parseTestOutput(t.out, { code: t.code });
  assert.equal(ft.kind, 'tests');
  assert.ok(ft.failed.some(x => x.name === 'fr.orch.app.ApiTest > readsVersion'), JSON.stringify(ft.failed));
  const why = suiteFailWhy('la suite échoue encore', cfg.testCommand, t);
  assert.match(why, /test\(s\) en échec/);
  assert.match(why, /readsVersion/);
  const read = readTestOutput(t.out);
  assert.ok(read && read.kind !== 'no_failure', JSON.stringify(read));
  ok('moteur réel : la commande Gradle silencieuse nomme le test en échec (lu dans son rapport JUnit), plus de SUITE_NO_FAILURE');

  // Non-Gradle project: the engine leaves the output as it is.
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(path.join(plain, 'build', 'test-results'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'build', 'test-results', 'TEST-x.xml'), ERROR_REPORT);
  fs.writeFileSync(path.join(plain, 'fail.mjs'), "process.stderr.write('boom\\n'); process.exit(1);\n");
  const t2 = runPooledTests({ ...ctx, cwd: plain, projectName: 'plain', cfg: { testCommand: 'node fail.mjs', testTimeoutMin: 2 } }, { files: ['fail.mjs'], via: {}, command: 'node fail.mjs' });
  assert.equal(t2.ok, false);
  assert.ok(!t2.out.includes(JUNIT_HEADER), t2.out);
  ok('projet non Gradle : sortie inchangée');

  console.log(`\n${n} vérifications OK`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
}
