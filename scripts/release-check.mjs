#!/usr/bin/env node
// ============================================================================
// scripts/release-check.mjs — the condition of a production jump: ONE targeted
// non-regression run on the EXACT content of the tag (0.211.0)
// ============================================================================
//
// User decision (2026-11-25, « oui » to the chef's proposal): the rule of
// 0.167.0 (the last development result of every test since the production is
// green) blocked production on 0.207.1 although the shipped code passed its
// tests. The "last red results" were never product defects: upkeep checks red
// until the list or map is regenerated, the reds WANTED by the Red step of TDD
// recorded as last result, browser / HTTP checks unstable under load.
//
// New rule (RELEASE_TESTS_RULE): the jump (prod-jump --restart-when-idle, so
// auto-release too) is judged on ONE targeted run launched by this module on
// the tag's own tree (a detached git worktree of the dev at the tag), selecting
// the base suites plus every test covering a file changed since the production
// commit (`regression.mjs --targeted --since <prod> --no-full --no-cap`: never
// the full run, nothing dropped by the cap). Only this module's own report
// (report-release-<tag>.json, tree and base checked) counts: a Red-step run of
// TDD never does. A failing HTTP or browser check is replayed once by
// regression.mjs itself (flaky-tests.mjs): green the second time = "unstable",
// listed, never blocking; red twice = blocks.
//
// Tests only: ORCH_RELEASE_CHECK_TIMEOUT_MIN.
// ============================================================================

import './no-window.cjs'; // no console window for child processes
import fs from 'node:fs';
import path from 'node:path';
import { gitSync } from './git-run.mjs';
import { unlinkLinks } from './worktree-remove.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { recordFlaky } from './flaky-tests.mjs';
import { writeFileAtomic } from './atomic-file.mjs';
import { SANDBOX_DOWN_CODE, isSandboxRefusal } from './codex-sandbox.mjs';
import { FAILURE_CODES } from './failure-codes.mjs';

export const RELEASE_TESTS_RULE = [
  'Condition unique du passage en prod (--restart-when-idle, donc auto-release) : UNE non-régression ciblée lancée sur le contenu EXACT du tag (copie de la dev au tag),',
  'socle + tests qui couvrent les fichiers changés depuis le commit de la prod (regression.mjs --targeted --since <prod> --no-full --no-cap), aucun KO hors docs/known-ko.json.',
  'Seul son propre rapport (report-release-<tag>.json, arbre du tag, base = la prod) compte : l’historique du développement et les rouges voulus de l’étape Rouge du TDD ne comptent jamais.',
  'Un parcours HTTP ou navigateur en échec est rejoué une fois : vert au second essai = « instable » (listé, ne bloque pas) ; rouge deux fois = bloque.',
].join(' ');

/** Untracked local files a working copy of the dev needs to run its suites (same list as lanes.copy / lanes.link). */
export const LOCAL_COPY = ['config.json', '.orchestrateur-instance.json', '.token', 'model-routing.json', 'language-settings.json'];
export const LOCAL_LINK = ['node_modules'];
export const DEFAULT_TIMEOUT_MIN = 120;

const git = (repo, args) => {
  const r = gitSync(['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};

const safe = (tag) => String(tag).replace(/[^A-Za-z0-9._-]/g, '_');
export const reportName = (tag) => `report-release-${safe(tag)}.json`;
export const reportPath = (dev, tag) => path.join(dev, '.regress', reportName(tag));

/** The argv of the release run (run in the tag's worktree). */
export function releaseArgs({ since, out, timeoutMin = DEFAULT_TIMEOUT_MIN }) {
  return ['scripts/regression.mjs', '--targeted', '--since', since, '--no-express', '--no-full', '--no-cap', '--no-failed-first', '--timeout-min', String(timeoutMin), '--out', out];
}

/** A Red step of TDD (rouge, rouge-vert…) launched this run: its reds are wanted, never a verdict. */
export const isRedStep = (step) => /(^|[-_\d])rouge/i.test(String(step || ''));

/**
 * The verdict of RELEASE_TESTS_RULE on one report. Pure.
 * `same(a, b)`: do two commit names designate the same commit (the base may be written as a ref).
 * → { ok, why, red: [{id, name, detail}], flaky: [{id, name, firstError}], accepted: [{id, reason}], count }
 */
export function releaseVerdict(report, { tree, prodHead, knownKo = [], same = (a, b) => a === b } = {}) {
  const no = (why) => ({ ok: false, why, red: [], flaky: [], accepted: [], count: 0 });
  if (!report) return no('aucune non-régression de mise en prod sur ce tag');
  if (!tree || report.tree !== tree) return no(`rapport fait sur un autre contenu (arbre ${String(report.tree).slice(0, 10)}, attendu ${String(tree).slice(0, 10)})`);
  if (report.stale) return no('non-régression périmée (contenu changé pendant l’exécution)');
  if (report.timeout) return no(`non-régression arrêtée à son délai (${report.timeout.limitMin} min) : passage incomplet`);
  if (isRedStep(report.launchedBy?.step)) return no(`rapport de l’étape Rouge du TDD (${report.launchedBy.step}) : jamais un verdict`);
  if (report.mode !== 'full') {
    if (!['targeted', 'perimeter'].includes(report.mode)) return no(`mode ${report.mode} : seule une ciblée (ou une complète) sur le tag compte`);
    const since = report.selection?.since;
    if (!since || !same(since, prodHead)) return no(`base de la sélection ${String(since).slice(0, 10)} ≠ commit de la prod ${String(prodHead).slice(0, 10)}`);
  }
  const results = Array.isArray(report.results) ? report.results : [];
  const accepted = [], red = [];
  for (const x of results) {
    if (x?.status !== 'KO') continue;
    const known = knownKo.find(k => k.id === x.id);
    if (known) accepted.push({ id: x.id, reason: known.reason }); else red.push({ id: x.id, name: x.name, detail: x.detail || '' });
  }
  const flaky = results.filter(x => x?.status === 'OK' && x.flaky).map(x => ({ id: x.id, name: x.name, firstError: x.flaky.firstError || '' }));
  const okCount = results.filter(x => x?.status === 'OK').length;
  if (!okCount && !red.length) return no('aucun test exécuté dans la non-régression de mise en prod');
  const why = red.length ? `${red.length} test(s) rouge(s) sur le tag : ${red.slice(0, 6).map(t => t.id).join(' ; ')}`
    : `${okCount} test(s) verts sur le contenu exact du tag${flaky.length ? `, dont ${flaky.length} instable(s) (vert au second essai)` : ''}`;
  return { ok: !red.length, why, red, flaky, accepted, count: results.length };
}

/** Reads the report of the release run (null: none or unreadable). */
export function readReleaseReport(dev, tag) {
  try { return JSON.parse(fs.readFileSync(reportPath(dev, tag), 'utf8')); } catch { return null; }
}

/**
 * The refusal reason, led by the environment cause when the output of a red test
 * shows the codex sandbox outage. Same line: the refusal sent to the chef keeps only that one.
 */
function withEnvironmentCause(dev, report, verdict) {
  if (verdict.ok) return verdict;
  const logOfResult = (r) => { try { return fs.readFileSync(path.resolve(dev, r.output), 'utf8'); } catch { return ''; } };
  const hit = verdict.red.filter((t) => {
    const r = report?.results?.find((x) => x.id === t.id);
    return isSandboxRefusal(t.detail) || (!!r?.output && isSandboxRefusal(logOfResult(r)));
  });
  if (!hit.length) return verdict;
  const c = FAILURE_CODES[SANDBOX_DOWN_CODE];
  return { ...verdict, why: `${SANDBOX_DOWN_CODE} — cause d’environnement, pas une régression du code, pour ${hit.map(t => t.id).join(' ; ')} : ${c.cause} Remède : ${c.remedy}. ${verdict.why}` };
}

/** Same commit, as the dev repository sees it (a ref or a short sha is resolved). */
export function sameCommit(dev) {
  const cache = new Map();
  const rev = (c) => { if (!cache.has(c)) cache.set(c, git(dev, ['rev-parse', '-q', '--verify', `${c}^{commit}`]).out || null); return cache.get(c); };
  return (a, b) => !!a && !!b && (a === b || (rev(a) !== null && rev(a) === rev(b)));
}

/** Removes ONE link (junction) without ever touching what it points to (same rule as doc-site.mjs). */
function removeLink(p) {
  try { fs.unlinkSync(p); return true; } catch { /* not a file link */ }
  try { fs.rmdirSync(p); return true; } catch { /* not an empty dir / junction */ }
  return false;
}

/** A detached worktree of the dev at `tag`, provisioned like a lane. → { dir, cleanup() } */
export function prepareWorktree({ dev, tag }) {
  const dir = path.join(dev, '.regress', 'release', safe(tag));
  if (fs.existsSync(dir)) dropWorktree({ dev, dir });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const r = git(dev, ['worktree', 'add', '--detach', dir, `${tag}^{commit}`]);
  if (!r.ok) throw new Error(`copie du tag impossible (git worktree add) : ${r.err}`);
  for (const f of LOCAL_COPY) {
    const src = path.join(dev, f);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, f))) fs.copyFileSync(src, path.join(dir, f));
  }
  for (const f of LOCAL_LINK) {
    const src = path.join(dev, f);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, f))) fs.symlinkSync(src, path.join(dir, f), 'junction');
  }
  return { dir, cleanup: () => dropWorktree({ dev, dir }) };
}

/** Where the output log of a release run (path relative to the tag's copy) lives once kept in the dev. */
export function rescuedOutputPath(output, tag) {
  const m = /^\.regress\/suite-output\/(.+)$/.exec(String(output || '').split(path.sep).join('/'));
  return m ? `.regress/suite-output/release-${safe(tag)}/${m[1]}` : null;
}

/**
 * The failed suites' full output lives in the tag's copy, removed right after the run: it is copied
 * into the dev and the report's `output` paths are rewritten to the kept copy, so a refusal stays
 * diagnosable (v0.244.1: the report cited a log of the removed copy). A log that could not be kept
 * is marked `outputLost` in the report instead of pointing at nothing. → { copied, remapped, lost, error }
 */
export function rescueSuiteOutputs({ dev, dir, tag }) {
  const so = path.join(dir, '.regress', 'suite-output');
  let error = null, copied = false;
  if (fs.existsSync(so)) {
    try { fs.cpSync(so, path.join(dev, '.regress', 'suite-output', `release-${safe(tag)}`), { recursive: true }); copied = true; } catch (e) { error = e.message; }
  }
  const report = readReleaseReport(dev, tag);
  if (!report || !Array.isArray(report.results)) return { copied, remapped: 0, lost: 0, error };
  let remapped = 0, lost = 0;
  const results = report.results.map((r) => {
    if (!r?.output) return r;
    const kept = rescuedOutputPath(r.output, tag);
    if (kept && fs.existsSync(path.join(dev, kept))) { remapped++; return { ...r, output: kept }; }
    if (fs.existsSync(path.join(dev, r.output))) return r;
    lost++;
    return { ...r, outputLost: `log de la copie du tag non rapatrié${error ? ` (${error})` : ''} : ${r.output}` };
  });
  if (remapped || lost) {
    try { writeFileAtomic(reportPath(dev, tag), JSON.stringify({ ...report, results }, null, 2)); } catch (e) { error = error || e.message; }
  }
  return { copied, remapped, lost, error };
}

/** Links removed FIRST (a forced removal would follow the junction and empty node_modules), then the worktree. */
export function dropWorktree({ dev, dir }) {
  for (const f of LOCAL_LINK) { const p = path.join(dir, f); if (fs.existsSync(p) || fs.lstatSync(p, { throwIfNoEntry: false })) removeLink(p); }
  // Any link a suite made inside the copy too: a single one left would be followed by git.
  if (unlinkLinks(dir).failed.length) return;
  git(dev, ['worktree', 'remove', '--force', dir]);
  git(dev, ['worktree', 'prune']);
  if (fs.existsSync(dir) && !LOCAL_LINK.some(f => fs.lstatSync(path.join(dir, f), { throwIfNoEntry: false }))) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * The release run: a worktree of the dev at the tag, `regression.mjs --targeted --since <prod>` in it,
 * report written to <dev>/.regress/report-release-<tag>.json. → { code, out, report, timedOut }
 */
export function runReleaseCheck({ dev, tag, prodHead, timeoutMin = Number(process.env.ORCH_RELEASE_CHECK_TIMEOUT_MIN) || DEFAULT_TIMEOUT_MIN, log = () => {} }) {
  const out = reportPath(dev, tag);
  try { fs.rmSync(out, { force: true }); } catch { /* none */ }
  const wt = prepareWorktree({ dev, tag });
  log(`non-régression de mise en prod : copie du tag ${tag} dans ${wt.dir}, ciblée depuis la prod ${String(prodHead).slice(0, 7)}`);
  try {
    const env = { ...process.env };
    for (const k of ['ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_REQUIRE_EXECUTION', 'ORCH_SUITE_LOCK_HELD']) delete env[k];
    env.ORCH_REGRESS_LAUNCHER = `mise en prod de ${tag}`;
    const res = runTestCommandSync({ cwd: wt.dir, command: 'node', args: releaseArgs({ since: prodHead, out, timeoutMin }), shell: false, env,
      timeoutMs: (timeoutMin + 10) * 60_000, keep: 20_000, onTick: (ms) => log(`non-régression de mise en prod en cours depuis ${Math.round(ms / 60_000)} min`), tickMs: 5 * 60_000 });
    const rescue = rescueSuiteOutputs({ dev, dir: wt.dir, tag });
    if (rescue.error) log(`logs des suites de la copie du tag non rapatriés : ${rescue.error}`);
    const report = readReleaseReport(dev, tag);
    if (report) recordFlaky(path.join(dev, '.regress'), (report.results || []).filter(x => x?.flaky), { label: `release ${tag}` });
    return { code: res.code, out: res.out || '', report, timedOut: !!res.timedOut };
  } finally { wt.cleanup(); }
}

/**
 * The whole condition: reuse a GREEN release report on exactly this tree and base, otherwise run it.
 * → { ...releaseVerdict, ran, reportFile, code? }
 */
export function ensureReleaseCheck({ dev, tag, tree, prodHead, knownKo = [], log = () => {}, run = runReleaseCheck }) {
  const same = sameCommit(dev);
  const prev = releaseVerdict(readReleaseReport(dev, tag), { tree, prodHead, knownKo, same });
  if (prev.ok) return { ...prev, ran: false, reportFile: reportPath(dev, tag) };
  const r = run({ dev, tag, prodHead, log });
  // The runner has rescued the outputs into the dev: the report on disk names the kept copies.
  const report = readReleaseReport(dev, tag) || r.report;
  const v = withEnvironmentCause(dev, report, releaseVerdict(r.report, { tree, prodHead, knownKo, same }));
  const tail = r.report ? '' : ` (code ${r.code}${r.timedOut ? ', délai dépassé' : ''}) : ${String(r.out).trim().split('\n').slice(-4).join(' | ').slice(0, 400)}`;
  return { ...v, why: v.why + tail, ran: true, code: r.code, reportFile: reportPath(dev, tag) };
}
