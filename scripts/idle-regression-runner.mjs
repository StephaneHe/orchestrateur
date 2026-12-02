#!/usr/bin/env node
// ============================================================================
// scripts/idle-regression-runner.mjs — one step of the full non-regression
// after the fact (0.142.0, scripts/idle-regression.mjs)
// ============================================================================
//
// Launched detached by the server's idle sweep (launchRunner), never imported:
//   node scripts/idle-regression-runner.mjs <step.json>
// Runs one full or bisect run of one commit — in the checkout itself when the
// project declares `inPlace` (regression.mjs --ref extracts the commit), else
// in a detached git worktree of the commit, dependency folders linked and the
// project's setup step replayed (0.147.0, copy-setup.mjs; failure = code 71,
// ko `setup:échec`, the tests are not run) — and
// writes {code, ko, report, failures?, ignored?, endedAt} to step.resultFile
// (0.145.0: without a report, `ko` names the failed tests read from the output,
// test-failures.mjs; `ignored` = git-ignored files the output points at,
// clean-copy-check.mjs). Refuses (65) a
// production checkout (prod-guard.mjs), whatever the caller.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { runTestCommandAsync } from './test-process.mjs';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './atomic-file.mjs';
import { isProdRoot } from './prod-guard.mjs';
import { LAUNCHER, isUnusable } from './idle-regression.mjs';
import { addCleanWorktree, removeWorktree, ignoredHints } from './clean-copy-check.mjs';
import { parseTestOutput, compactFailures, koIds } from './test-failures.mjs';
import { withJunitFailures } from './junit-reports.mjs';
import { setupFailures } from './copy-setup.mjs';
import { acquireSuiteLock, suiteLockDir, sharedRoot, projectKey } from './suite-lock.mjs';
import { readTuningValues } from './pipeline-tuning.mjs';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// The command's own output (the log is appended to): read back from `from`, at most 4 MB from its end.
function readSegment(file, from) {
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(from, size - 4 * 1024 * 1024);
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(size - start); fs.readSync(fd, b, 0, b.length, start); return b.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/** One full or bisect run of one commit, result written to step.resultFile. */
export async function runStep(step) {
  fs.mkdirSync(path.dirname(step.logFile), { recursive: true });
  const logFd = fs.openSync(step.logFile, 'a');
  const write = (s) => fs.writeSync(logFd, s);
  const finish = (res) => { writeFileAtomic(step.resultFile, JSON.stringify({ ...res, endedAt: new Date().toISOString() }, null, 2)); };
  let cwd = step.path, lock = null;
  try {
    if (isProdRoot(step.path)) { write(`[idle-regression] refusé : ${step.path} est une prod\n`); finish({ code: 65, ko: null, refused: true }); return 65; }
    if (!step.inPlace) {
      const w = addCleanWorktree(step.path, step.worktree, step.commit, { log: (m) => write(`${m}\n`) });
      write(w.out);
      if (!w.ok) { finish({ code: 70, ko: null, why: 'worktree impossible' }); return 70; } // no `ran`: unusable
      // 0.147.0: setup (postinstall / setupCommand) failed — a named failure, the tests are not run.
      if (w.setup && !w.setup.ok) { finish({ code: 71, ko: koIds({ kind: 'setup' }, 71), failures: setupFailures(w.setup), why: 'préparation de la copie propre en échec' }); return 71; }
      cwd = step.worktree;
    }
    const [cmd, ...args] = step.argv[0] === '__shell__' ? [step.argv[1]] : step.argv;
    const shell = step.argv[0] === '__shell__';
    write(`\n$ ${shell ? cmd : [cmd, ...args].join(' ')}   (cwd ${cwd}, commit ${step.commit})\n`);
    // Suite lock (suite-lock.mjs): never beside another run of this project's tests, complete runs capped
    // machine-wide. The command (regression.mjs) is told it runs under the lock.
    const lockKey = projectKey(step.path);
    let maxFull = 1; try { maxFull = readTuningValues(sharedRoot(step.path)).suiteMax; } catch { /* default */ }
    lock = acquireSuiteLock({ dir: suiteLockDir(), project: lockKey, label: path.basename(sharedRoot(step.path)), who: `non-régression a posteriori ${step.commit?.slice(0, 7) || ''}`,
      full: !step.argv.includes('--only-suites'), maxFull, onWait: (t) => write(`[idle-regression] ${t}\n`) });
    const from = fs.fstatSync(logFd).size;
    const started = Date.now();
    // test-process.mjs (0.194.0): every process the command starts is closed at its end, and named
    // in the log. No timeout of its own here (the idle sweep stops the runner); 0 = none.
    const runOne = async (command, argv, sh) => {
      const r = await runTestCommandAsync({ cwd, command, args: argv, shell: sh, stdio: logFd, timeoutMs: 2 ** 31 - 1,
        env: { ...process.env, ORCH_REGRESS_LAUNCHER: LAUNCHER, ORCH_SUITE_LOCK_HELD: lockKey } });
      if (r.code === 127) write('[idle-regression] la commande n’a pas pu être lancée\n');
      return r.code ?? 1;
    };
    let code = await runOne(cmd, args, shell);
    // Areas' commands of a declared full run (2026-10-29): each runs after it, the first failure code is kept.
    for (const ac of Array.isArray(step.areaCommands) ? step.areaCommands : []) {
      write(`\n$ ${ac}   (zone, cwd ${cwd}, commit ${step.commit})\n`);
      const c3 = await runOne(ac, [], true);
      if (code === 0) code = c3;
    }
    let ko = null, reportRel = null, failures = null, ignored = [];
    if (step.report) {
      const rep = readJson(path.join(cwd, step.report));
      if (rep && Array.isArray(rep.results)) { ko = rep.results.filter(x => x.status === 'KO').map(x => x.id); reportRel = path.join(cwd, step.report); }
    } else {
      // 0.145.0: the failed tests themselves, never just « testCommand ».
      // Gradle (-q) names its failed tests in its JUnit XML reports only (junit-reports.mjs).
      const output = withJunitFailures(readSegment(step.logFile, from), { cwd, since: started, ok: code === 0 });
      const f = parseTestOutput(output, { code });
      ko = koIds(f, code);
      if (code !== 0) {
        failures = compactFailures(f);
        if (!step.inPlace) try { ignored = ignoredHints(step.path, step.worktree, output, f); } catch { /* hints only */ }
      }
    }
    finish({ code, ran: true, ko, report: reportRel, ...(failures ? { failures } : {}), ...(ignored.length ? { ignored } : {}) });
    return code;
  } catch (e) {
    write(`[idle-regression] ${e.stack || e.message}\n`);
    finish({ code: 2, ko: null, why: e.message });
    return 2;
  } finally {
    try { lock?.release(undefined); } catch { /* gone */ }
    if (!step.inPlace) removeWorktree(step.path, step.worktree, { log: (m) => write(`${m}\n`) });
    try { fs.closeSync(logFd); } catch { /* closed */ }
  }
}

/**
 * The end notice of one step (pure). A bisect step is an intermediate step: it asks nothing
 * of anyone, so it closes quietly (ledger only, no wake of the chef, nothing for the user);
 * the conclusion (culprit found / search impossible) is raised by the sweep (raiseRed).
 */
export function endClosure(step, res, code) {
  const short = String(step.commit || '').slice(0, 7);
  const quiet = step.kind === 'bisect' ? { quiet: true } : {};
  if (isUnusable(res)) return {
    outcome: 'failed',
    cause: `infrastructure : essai inexploitable (${step.kind} sur ${short}), préparation en échec (code ${code}${res.why ? `, ${res.why}` : ''}), aucun test lancé`,
    next: `rien à corriger dans le projet : nouvel essai plus tard ; si cela se répète, voir ${step.logFile} et « git worktree list » du projet`,
    ...quiet,
  };
  return {
    outcome: code === 0 ? 'ok' : res.refused ? 'refused' : 'failed',
    cause: code === 0 ? `${step.kind} verte sur ${short}`
      : res.refused ? 'refusée : la cible est une prod'
      : `${step.kind} rouge sur ${short} (code ${code})${res.ko?.length ? ` — KO : ${res.ko.slice(0, 6).join(' ; ')}` : res.why ? ` — ${res.why}` : ''}`,
    next: code === 0 ? 'rien' : 'le balayage d’inactivité cherche le commit fautif et lance la correction (voie Incident) ; voir node scripts/idle-regression.mjs status',
    ...(step.kind === 'bisect' && !res.refused ? quiet : {}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const step = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const code = await runStep(step);
  // 0.217.0: the end notice of the register (supervised by bg-run.mjs).
  let res = {};
  try { res = JSON.parse(fs.readFileSync(step.resultFile, 'utf8')); } catch { /* no result */ }
  const { reportEnd } = await import('./bg-processes.mjs');
  reportEnd(endClosure(step, res, code));
  process.exit(code);
}
