// ============================================================================
// scripts/suite-runner.mjs — run one node test suite; keep the FULL output of a
// failed one (0.73.0)
// ============================================================================
//
// User request (2026-10-11): "Conserver toute la sortie d'une suite en échec
// dans regression.mjs" — "2. oui". The report only carries the last line of a
// suite; when a suite fails, its whole stdout + stderr is written to a file
// under .regress/ (git-ignored) and the report points to it. Green suites
// write nothing.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTestCommandAsync, leftoverText } from './test-process.mjs';

// Suites started by THIS process and still running: a stale run (0.94.0,
// scripts/stale-run.mjs) stops exactly these, never anything else.
export const liveSuites = new Set();

/**
 * Runs `file` with node in `cwd`; → {code, out, timedOut, leftovers} (stdout + stderr
 * interleaved). Through test-process.mjs (0.194.0): every process the suite starts
 * is closed at its end, timeout included, and named in its output.
 */
export async function runNode(file, cwd, timeoutMs = 300_000, extraEnv = {}) {
  let child = null;
  // ORCH_REGRESS_LIVE=0: a regression a suite starts on its fixtures is not a
  // run of this checkout and stays out of the dashboard (0.119.0).
  // ORCH_AUTO_RELEASE=0: a commit a suite makes never arms a production jump (0.182.0).
  // ORCH_PORT=9 (nothing listens): a notice of a suite never reaches the production,
  // even when the runner inherited its port; a suite or extraEnv sets its own.
  const r = await runTestCommandAsync({ cwd, command: process.execPath, args: [file], shell: false, timeoutMs,
    env: { ...process.env, ANTHROPIC_API_KEY: '', ORCH_REGRESS_LIVE: '0', ORCH_AUTO_RELEASE: '0', ORCH_PORT: '9', ORCH_SCI_OFFLINE: process.env.ORCH_SCI_OFFLINE || '1', ...extraEnv },
    onSpawn: (c) => { child = c; liveSuites.add(c); } });
  if (child) liveSuites.delete(child);
  return { code: r.code, out: r.out, timedOut: r.timedOut, leftovers: r.leftovers || [] };
}

/**
 * The processes a suite left open at its end (closed by test-process.mjs), as one
 * line naming them, or '' (pure). 0.222.0: kept per suite in the report, so a whole
 * run stopped on « processes left open » names the suite instead of nobody.
 */
export function suiteLeftoverText(leftovers) {
  return leftoverText((leftovers || []).filter(l => !l.command));
}

/** Writes the full output of a failed suite; → path of the file. */
export function keepFailedOutput({ dir, suite, code, out, durationS }) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${path.basename(suite).replace(/[^A-Za-z0-9._-]/g, '_')}.log`);
  fs.writeFileSync(f, `# ${suite} — exit ${code}${durationS != null ? ` — ${durationS} s` : ''}\n# full stdout + stderr\n\n${out}`);
  return f;
}

// ---------------------------------------------------------------------------
// Parallel suites (0.74.0, user request "Puis fait E"): the suites stage runs
// up to `jobs` suites at once. Suites listed in SERIAL_SUITES never share the
// machine with another suite: their checks depend on timing, or they work in
// the real repository root (its logs/, queue). They run one by one, alone,
// after the parallel ones. Results are always delivered in the original order.
// ---------------------------------------------------------------------------
export const SERIAL_SUITES = new Set([
  '_test_loop_lag.mjs',            // time the event loop is held, measured against 600 ms
  '_test_chef_answers_never_lost.mjs', // real server.js and a headless browser, timed waits
  '_test_model_backoff.mjs',       // timing windows (back-off waits, 300 ms notice)
  '_test_folder_isolation.mjs',    // real concurrent processes, overlap of their time spans measured
  '_test_chef_pause_deadlocks.mjs', // a signal timed WHILE an 8 s lane wait runs, real dispatch.mjs runs
  '_test_run_index.mjs',           // 1 000 run.json pass measured against ~1 s
  '_test_server_single_instance.mjs', // real server.js and restart script, process kills, waits
  '_test_restart_no_loss.mjs',     // private real server restarted by the restart script, timed waits
  '_test_headless_browser_guard.mjs', // real headless Edge, owner processes killed
  '_test_chef_turn_calls.mjs',     // parallel classification measured against the summed times; detached shadow
  '_test_requests_pending_link.mjs', // detached turns released at the end of another turn (waits)
  '_test_permission_prompt.mjs',   // permission timeouts
  '_test_neutral_stop.mjs',        // heartbeat freshness
  '_test_responses_shim.mjs',      // real codex + Windows sandbox, heavy
  '_test_pool_chef_dispatch.mjs',  // real dispatch.mjs in the repository root
  '_test_pool_p0a.mjs',            // idem
  '_test_queue_api.mjs',           // queue.mjs in the repository root
  '_test_queue_order.mjs',         // own server instance under .regress/ (timed drain)
  '_test_limit_pause_signal.mjs',  // own server instance under .regress/; timed resume
  '_test_lane_queue_drain.mjs',    // own server instance under .regress/ (timed drain through lanes)
  '_test_swarm.mjs',               // members measured running at the same time; detached sweep
  '_test_queue_edit.mjs',          // own server instance under .regress/ (timed drain)
  '_test_stale_run.mjs',           // runs regression.mjs on a private repo, timed stop
  '_test_suite_lock.mjs',          // measures time overlaps between processes
  '_test_parallel_lanes.mjs',      // concurrent turns: overlap and wait timings
  '_test_maxparallel_default.mjs', // concurrent turns: overlap and wait timings
  '_test_dev_pilot_first.mjs',     // concurrent turns: overlap and wait timings
  '_test_lane_pipeline.mjs',       // concurrent pipeline runs: overlap timings
  '_test_dev_pipeline_lanes.mjs',   // concurrent pipeline runs of the dev instance: overlap timings
  '_test_pipeline_corpus.mjs',     // the real corpus replayed end to end; a service polled with a deadline (PIPELINES-SYNTHESE §8.3)
  '_test_hors_pipeline_task.mjs',  // detached task turns awaited with a deadline (failed under parallel load, 0.134.0)
  '_test_phase4b_harness.mjs',     // harness latency capped at 500 ms per turn (547 ms under parallel load, 0.134.0)
  '_test_test_pool.mjs',           // two batches measured as concurrent, real node --test runs (0.201.0)
  '_test_test_process.mjs',        // real leftover processes, timed ends (grace, timeouts) and a real pipeline run (0.194.0)
  '_test_state_writer.mjs',        // publication spacing measured against one second
]);

// Long but ISOLATED suites (audit of 2026-11-29, « réduire le temps en série »). They used to
// be in SERIAL_SUITES only because they ran long or hit the 300 s cap under parallel load
// (0.134.0 to 0.186.0), never for a shared resource: each works in its own mkdtemp root
// (DISPATCH_ROOT_FOR_TESTS), listens on port 0, runs the fake claude with private state,
// launches its own headless browser if any, and asserts no wall-clock bound. They now run in
// the parallel pool with their own cap (SUITE_TIMEOUT_MS), started first, longest first, so the
// longest never ends up last. Value = median duration alone, in seconds (recent reports).
// A suite with a timing assertion, a fixed port, a real server or the real repository root
// stays in SERIAL_SUITES.
export const ISOLATED_HEAVY_SUITES = Object.freeze(new Map([
  ['_test_pipeline_speed.mjs', 402],
  ['_test_pipeline_gates.mjs', 242],
  ['_test_aside_rework.mjs', 183],
  ['_test_item_delivery.mjs', 181],
  ['_test_interface.mjs', 177],
  ['_test_release_prebump.mjs', 167],
  ['_test_design.mjs', 94],
  ['_test_pipeline_catalog.mjs', 89],
  ['_test_smart_pause.mjs', 80],
  ['_test_tests_per_item.mjs', 76],
  ['_test_code_deliver.mjs', 76],
  ['_test_item_review.mjs', 75],
  ['_test_defect_blocks.mjs', 67],
  ['_test_loop_guard.mjs', 66],
  ['_test_pipeline_engine.mjs', 59],
  ['_test_pipeline_media.mjs', 59],
]));

// Suites known to run close to the default 300 s cap even alone get their own
// cap (0.148.0): _test_pipeline_gates.mjs took 231 to 292 s over the last
// releases and was killed at 300 s, alone, with all its checks green so far.
// 0.149.1: the after-the-fact full run of 6a111c2 killed two more at 300 s with
// every check green so far; measured alone: _test_pipeline_speed.mjs 283 s,
// _test_item_delivery.mjs 224 s.
// 0.159.6: _test_release_prebump.mjs was killed at 300 s, every check green so
// far, in the after-the-fact full runs of 1751f54, c40e6d7, e6208c8 and da317d9
// (green alone, 177 to 262 s); the bisect then blamed an Android-only commit.
// 0.161.1: the after-the-fact full run of ba196c3 killed _test_item_review.mjs
// and _test_pipeline_catalog.mjs at 300 s mid-run; green alone in 173 s and 146 s.
// 0.162.3: the after-the-fact full run of ed2f763 killed _test_pipeline_gates.mjs
// at 600 s (65 of 66 checks green, 288 s a week earlier, 569 s the run before) and
// _test_tests_per_item.mjs at 300 s (18 of 19 green; 220 s alone). Measured alone the
// same day: _test_pipeline_gates.mjs 768 s (240 s in 0.138.0). The bisect then
// blamed a commit that touches neither. Both suites slowed down steadily.
// 0.165.1: the after-the-fact full run of 0ee567b killed _test_aside_rework.mjs at
// 300 s (234 s alone) and _test_pipeline_speed.mjs at 600 s, every check green so far.
// Not a slowdown of the code: _test_pipeline_media.mjs takes the same time alone at
// 0b09680 (101, 114 s) and at 0ee567b (109 s).
export const SUITE_TIMEOUT_MS = Object.freeze({
  '_test_pipeline_gates.mjs': 1_200_000,
  '_test_tests_per_item.mjs': 600_000,
  '_test_aside_rework.mjs': 600_000,
  '_test_loop_guard.mjs': 600_000,
  '_test_pipeline_speed.mjs': 1_200_000,
  '_test_item_delivery.mjs': 600_000,
  '_test_release_prebump.mjs': 600_000,
  '_test_item_review.mjs': 600_000,
  '_test_pipeline_catalog.mjs': 600_000,
  // 0.186.0: killed at 300 s in a targeted run with 4 suites in parallel; 265 s alone, all 91 checks green.
  '_test_interface.mjs': 600_000,
  // 0.194.0: ~180 s alone (real processes, a real pipeline run, process-table reads).
  '_test_test_process.mjs': 600_000,
  // 2026-11-29: out of SERIAL_SUITES, in the parallel pool; each one reached 297 to 301 s under
  // parallel load before it was serialised (0.162.1, 0.165.1), so it gets the same room as the others.
  '_test_defect_blocks.mjs': 600_000,
  '_test_design.mjs': 600_000,
  '_test_pipeline_engine.mjs': 600_000,
  '_test_pipeline_media.mjs': 600_000,
  '_test_code_deliver.mjs': 600_000,
  '_test_smart_pause.mjs': 600_000,
});

// Suites that assert a wall-clock cap on a spawned process and failed ALONE on
// a loaded machine (_test_phase4b_harness.mjs: max=515 ms, cap 500 ms, after-the-
// fact run of acf03ed, although already serial). One re-run decides: a real
// regression fails twice, a load spike does not. The re-run is announced in the
// kept output; the cap in the suite itself is not loosened.
export const RETRY_ONCE_SUITES = new Set(['_test_phase4b_harness.mjs']);

/** Default parallelism: ORCH_REGRESS_JOBS, else a quarter of the CPUs, 1 to 4. */
export function defaultJobs(env = process.env, cpus = os.cpus().length) {
  const n = Number(env.ORCH_REGRESS_JOBS);
  if (Number.isInteger(n) && n >= 1) return n;
  return Math.max(1, Math.min(4, Math.floor(cpus / 4)));
}

/**
 * Runs tasks [{name, run: () => Promise<any>}] with at most `jobs` at once;
 * tasks whose name is in `serial` run afterwards, one by one, alone.
 * The parallel ones start by decreasing `weight` (name → seconds; unknown = 0,
 * original order among equals): the longest suites start first.
 * onResult(index, value) is called in the ORIGINAL order, as soon as every
 * earlier task is done. → values in the original order.
 */
export async function runPool(tasks, { jobs = 1, serial = new Set(), weight = ISOLATED_HEAVY_SUITES, onResult = () => {} } = {}) {
  const values = new Array(tasks.length), done = new Array(tasks.length).fill(false);
  let next = 0;
  const flush = () => { while (next < tasks.length && done[next]) { onResult(next, values[next]); next++; } };
  const finish = (i, v) => { values[i] = v; done[i] = true; flush(); };
  const w = (i) => weight.get(tasks[i].name) || 0;
  const parallel = tasks.map((t, i) => i).filter(i => !serial.has(tasks[i].name)).sort((a, b) => w(b) - w(a) || a - b);
  const serialIdx = tasks.map((t, i) => i).filter(i => serial.has(tasks[i].name));
  let cursor = 0;
  const worker = async () => { while (cursor < parallel.length) { const i = parallel[cursor++]; finish(i, await tasks[i].run()); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, parallel.length)) }, worker));
  for (const i of serialIdx) finish(i, await tasks[i].run());
  return values;
}

/**
 * Runs one suite. → {code, ok, tail, durationS, out, outputFile}; outputFile
 * is set only when the suite failed (its full output is then on disk).
 */
export async function runSuite(file, cwd, { failedOutputDir, timeoutMs, env = {} } = {}) {
  const t0 = Date.now();
  let r = await runNode(file, cwd, timeoutMs ?? SUITE_TIMEOUT_MS[path.basename(file)], env);
  if (r.code !== 0 && RETRY_ONCE_SUITES.has(path.basename(file))) {
    const first = r.out;
    r = await runNode(file, cwd, timeoutMs ?? SUITE_TIMEOUT_MS[path.basename(file)], env);
    r.out = `${first}
--- first attempt failed (timing-sensitive suite), re-run once ---
${r.out}`;
  }
  const durationS = Math.round((Date.now() - t0) / 1000);
  const tail = r.out.trim().split('\n').slice(-1)[0] || '';
  const ok = r.code === 0;
  const outputFile = !ok && failedOutputDir ? keepFailedOutput({ dir: failedOutputDir, suite: file, code: r.code, out: r.out, durationS }) : null;
  return { code: r.code, ok, tail, durationS, out: r.out, outputFile, leftovers: suiteLeftoverText(r.leftovers) };
}
