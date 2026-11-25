#!/usr/bin/env node
// Targeted test command of this repo (0.157.0): the pipeline engine's
// `targetedTestCommand` gives the selected test FILES as paths
// (`.orchestrateur/pipeline.json` → `{files}`); regression.mjs only takes
// `--only-suites a,b` (basenames). This launcher keeps the scripts/_test_*.mjs
// among them and runs only those suites, without the HTTP and browser stages.
// The report it writes (.regress/report-*.json, on the exact tree) is the one
// the pre-commit delivery gate reads. Fixtures and sandbox files (tests/**,
// _regression*.mjs) are not suites: the engine selects the suites that reach
// them anyway.
//
// ORCH_REQUIRE_EXECUTION=1 (user requirement 2026-11-24): the caller wants a
// proof of execution, so "nothing ran" is a tooling error (exit 70), never
// green. Proof = the suite is OK or KO in the report of THIS run.
//
// Usage: node scripts/regression-files.mjs [--dry-run] <file>...
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Paths → suite basenames regression.mjs accepts (scripts/_test_*.mjs only, deduplicated). */
export function suitesOf(files) {
  const out = [];
  for (const f of files) {
    const p = String(f).replace(/\\/g, '/');
    const base = path.posix.basename(p);
    const dir = path.posix.dirname(p);
    if (!/^_test_[\w.-]+\.mjs$/.test(base)) continue;
    if (dir !== '.' && !/(^|\/)scripts$/.test(dir)) continue;
    if (!out.includes(base)) out.push(base);
  }
  return out;
}

/** argv of the regression.mjs run for `suites`. */
export function regressionArgv(suites) {
  return [path.join(HERE, 'regression.mjs'), '--only-suites', suites.join(','), '--no-browser'];
}

/** Exit code of a run that required a proof of execution and did not get it. */
export const TOOLING_EXIT = 70;

/** Requested suites the report does not show as played (OK or KO). */
export function unplayedSuites(suites, report) {
  const played = new Set((report?.results || []).filter(r => r.status === 'OK' || r.status === 'KO').map(r => r.id));
  return suites.filter(s => !played.has(`suite:${s}`));
}

const toolingError = (why) => console.log(`[regression-files] erreur d'outillage : ${why}`);

/** Runs regression.mjs on its own report file, then checks every suite was played. */
function runWithProof(suites) {
  const { ORCH_REQUIRE_EXECUTION: _notInherited, ...env } = process.env;
  const dir = path.join(HERE, '..', '.regress');
  const own = path.join(dir, `report-launch-${process.pid}.json`);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(own, { force: true });
  const r = spawnSync(process.execPath, [...regressionArgv(suites), '--out', own], { stdio: 'inherit', windowsHide: true, env });
  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(own, 'utf8'));
    fs.renameSync(own, path.join(dir, 'report-worktree.json')); // where the delivery gate expects it
  } catch { /* no report: every suite is unplayed */ }
  const missing = unplayedSuites(suites, report);
  if (!missing.length) return r.status ?? 1;
  toolingError(`suites demandées non jouées : ${missing.join(', ')}`);
  return r.status || TOOLING_EXIT;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const suites = suitesOf(args.filter(a => a !== '--dry-run'));
  const proof = process.env.ORCH_REQUIRE_EXECUTION === '1';
  if (proof && (dry || !suites.length)) {
    toolingError(suites.length ? `--dry-run, rien exécuté (prévues : ${suites.join(', ')})` : 'aucune suite scripts/_test_*.mjs parmi les fichiers reçus, rien exécuté');
    process.exit(TOOLING_EXIT);
  }
  if (!suites.length) {
    console.log('[regression-files] aucune suite scripts/_test_*.mjs parmi les fichiers reçus : rien à lancer');
    process.exit(0);
  }
  const argv = regressionArgv(suites);
  console.log(`[regression-files] suites : ${suites.join(', ')}`);
  if (dry) { console.log(JSON.stringify([process.execPath, ...argv])); process.exit(0); }
  if (proof) process.exit(runWithProof(suites));
  const r = spawnSync(process.execPath, argv, { stdio: 'inherit', windowsHide: true });
  process.exit(r.status ?? 1);
}
