#!/usr/bin/env node
// ============================================================================
// scripts/express-delivery.mjs — express lane for small changes (0.185.0)
// ============================================================================
//
// User agreement (2026-11-17), « oui », to the proposal: « une voie express pour
// les petites modifications : seulement les tests des fichiers touchés, quelques
// minutes, puis la production immédiatement. La vérification large passerait
// ensuite, en arrière-plan ». Original complaint, verbatim: « C'est exessivement
// long pour juste rajouter des fichiers à accepter. Ce n'est pas acceptable du
// tout » (PDF attachments: 20-70 min of targeted run with the browser stage,
// then relaunches on unrelated flaky checks).
//
// 1. `expressPlan` decides, by the code only, whether a change is SMALL:
//    no file in a risk zone (RISK_ZONES), at most EXPRESS_LIMITS.codeFiles code
//    files and EXPRESS_LIMITS.codeLines changed lines (tests, docs, Android and
//    a version-only package.json do not count), every changed code file covered
//    DIRECTLY (its dedicated suite, a suite that names or imports it, or a
//    browser/HTTP check that names it or the global it defines), and a small
//    blast radius (EXPRESS_LIMITS.suites suites, EXPRESS_LIMITS.checks checks).
//    Every reason it is not small is listed: the decision is always visible.
// 2. regression.mjs --targeted then runs only: the base suites, the modified
//    suites, the direct suites, and the browser/HTTP checks that cover exactly
//    the changed files (plus the page load they need). Deadline EXPRESS_DEADLINE_MIN.
//    The report says selection.kind = 'express'; delivery gate and prod-jump
//    read it like any targeted report (DEV_TESTS_RULE is unchanged: the
//    express tests are green, and every later red is counted).
// 3. After the release went to production (auto-release.mjs `watch`),
//    `followup` runs the broad check in the background: regression.mjs --ref
//    <release> --perimeters --since <express base> (report
//    report-express-after-<version>.json, counted by DEV_TESTS_RULE: a red
//    blocks the next jump until a green rerun). The full run comes on top,
//    while the user is idle (idle-regression.mjs). A red is NEVER undone
//    silently: the chef is told, and a correction is dispatched to the dev
//    musician; production stays where it is.
//
// Usage:
//   node scripts/express-delivery.mjs plan [--since <ref>] [--repo <dir>] [--json]
//   node scripts/express-delivery.mjs followup --version X.Y.Z [--repo <dir>]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as RT from './regression-targets.mjs';
import { gitSync } from './git-run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** What « small » means, in numbers. */
export const EXPRESS_LIMITS = Object.freeze({ codeFiles: 5, codeLines: 250, suites: 10, checks: 6 });
/** Deadline of an express pass (minutes), unless --timeout-min says otherwise. */
export const EXPRESS_DEADLINE_MIN = RT.EXPRESS_TARGETED_DEADLINE_MIN;
/** Checks every selected browser check needs before it (the page is loaded there). */
export const BROWSER_PREREQ = Object.freeze(['navigateur:load', 'navigateur:sync']);

/**
 * Risk zones: a change touching one of them is never express, whatever its size.
 * Security, permissions, dispatch and the engine, production jump and the test
 * tooling, shared state rules, dependencies.
 */
export const RISK_ZONES = Object.freeze([
  { re: /^(server\.js|ssh-server\.js|start\.ps1)$/, why: 'serveur (garde réseau, jeton, toutes les routes)' },
  { re: /^scripts\/(dispatch|pipeline-engine|pipeline-classify|pipeline-catalog[\w-]*|chef-turn|lanes|lane-rules|lane-capacity|swarm|requests|routage-pending|model-backoff|infra-retry|claude-limit)\.mjs$/, why: 'dispatch, moteur des pipelines, routage' },
  { re: /^scripts\/(network-guard|file-access|project-roots|api-keys|local-secret|workspace-trust|responses-gateway|permission-[\w-]+|auto-answer|typed-operations|remote-browser|notify-source)\.mjs$/, why: 'sécurité, autorisations' },
  { re: /^public\/(permission[\w-]*|html-render|turn-core)\.js$/, why: 'autorisations, assainissement, règles d’état partagées serveur/client' },
  { re: /^data\/auto-answer-guardrails\.json$|^docs\/known-ko\.json$/, why: 'garde-fous, KO acceptés' },
  { re: /^scripts\/(prod-jump|prod-jump-restart|prod-guard|auto-release|delivery-gate|restart-orchestrateur|regression|regression-targets|regression-perimeters|suite-runner|suite-lock|stale-run|idle-regression|idle-regression-runner|_regression_sandbox|_regression_browser|express-delivery)\.mjs$/, why: 'mise en prod et outillage des tests' },
  { re: /^\.orchestrateur\//, why: 'déclaration des pipelines du projet' },
  { re: /^tests\/fake_(claude|codex)\//, why: 'doublures des models (instance de test et suites du moteur)' },
  { re: /^package-lock\.json$/, why: 'dépendances' },
]);

const DOC_RE = /(^docs\/|\.md$|^\.gitignore$|^LICENSE)/i;
const SUITE_RE = /^scripts\/_test_[^/]+\.mjs$/;
const TEST_SUPPORT_RE = /^tests\//;
const CHECK_RE = /\bcheck\(\s*(?:'([\w-]+)'|"([\w-]+)"|([A-Z]\w*))\s*,\s*['"`]([^'"`\n]+)['"`]/g;
const GLOBAL_RE = /(?:globalThis|window)\.([A-Z]\w+)\s*=/g;

const git = (repo, args) => {
  const r = gitSync(['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
};

/** Risk zone of a file, or null. */
export function riskOf(file) {
  return RISK_ZONES.find(z => z.re.test(file)) || null;
}

/** Checks of a stage script: [{id: 'stage:id', text}] — text = the source up to the next check. */
export function checkBlocks(src) {
  const vars = new Map([...src.matchAll(/\bconst ([A-Z]\w*) = '([\w-]+)'/g)].map(m => [m[1], m[2]]));
  const hits = [...src.matchAll(CHECK_RE)];
  return hits.map((m, i) => {
    const stage = m[1] || m[2] || vars.get(m[3]) || m[3];
    return { id: `${stage}:${m[4]}`, text: src.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : undefined) };
  }).filter(b => b.id.startsWith('http:') || b.id.startsWith('navigateur:'));
}

/** Globals a browser file defines (window.X = / globalThis.X =). */
export function globalsOf(src) {
  return [...new Set([...String(src).matchAll(GLOBAL_RE)].map(m => m[1]))];
}

/** Checks covering `file`: their block names its base name or one of its globals. */
export function checksCovering(file, blocks, globals = []) {
  const base = path.posix.basename(file);
  const words = globals.map(g => new RegExp(`\\b${g}\\b`));
  return blocks.filter(b => b.text.includes(base) || words.some(w => w.test(b.text))).map(b => b.id);
}

/**
 * The decision, pure. Inputs:
 *   changed: [file]; lines: {file: n}; versionOnlyPkg: bool;
 *   suites: [scripts/_test_x.mjs]; refs: {suite → Set(files it names or imports)};
 *   blocks: [{id, text}]; globals: {file → [names]}.
 * → { small, why: [reasons it is not], suites: [{file, reasons}], checks: [{id, reasons}], stats }
 */
export function decideExpress({ changed, lines = {}, versionOnlyPkg = false, suites = [], refs = {}, blocks = [], globals = {}, limits = EXPRESS_LIMITS }) {
  const why = [];
  const picked = new Map();
  const checks = new Map();
  const add = (map, k, r) => map.set(k, [...(map.get(k) || []), r]);
  for (const b of RT.BASE_SUITES) if (suites.some(s => s.endsWith(`/${b}`))) add(picked, b, 'socle (toujours exécuté)');
  const base = picked.size;
  let codeFiles = 0, codeLines = 0, direct = 0;
  for (const f of changed) {
    const z = riskOf(f);
    if (z) { why.push(`${f} : zone à risque (${z.why})`); continue; }
    if (RT.OUT_OF_SCOPE.some(o => o.re.test(f))) continue;
    if (f === 'package.json') { if (!versionOnlyPkg) why.push('package.json modifié au-delà du numéro de version (dépendances, scripts)'); continue; }
    if (DOC_RE.test(f)) continue;
    if (SUITE_RE.test(f)) { add(picked, path.posix.basename(f), `suite modifiée : ${f}`); continue; }
    // Test support (fixtures, doubles) is test code: its suites run, it does not make a change bigger.
    if (!TEST_SUPPORT_RE.test(f)) { codeFiles++; codeLines += Number(lines[f]) || 0; }
    const stem = path.posix.basename(f).replace(/\.[^.]+$/, '').replace(/-/g, '_');
    const covering = suites.filter(s => s !== f && (path.posix.basename(s).startsWith(`_test_${stem}`) || refs[s]?.has(f)));
    for (const s of covering) { add(picked, path.posix.basename(s), `teste directement ${f}`); }
    const cks = checksCovering(f, blocks, globals[f] || []);
    for (const c of cks) add(checks, c, `couvre ${f}`);
    if (!covering.length && !cks.length) why.push(`${f} : aucun test direct (ni suite qui le nomme ou l’importe, ni parcours qui le nomme)`);
    direct += covering.length;
  }
  if (codeFiles > limits.codeFiles) why.push(`${codeFiles} fichiers de code modifiés (au plus ${limits.codeFiles})`);
  if (codeLines > limits.codeLines) why.push(`${codeLines} lignes de code modifiées (au plus ${limits.codeLines}, tests et docs non comptés)`);
  const extra = picked.size - base - [...picked.values()].filter(r => r.every(x => x.startsWith('suite modifiée'))).length;
  if (extra > limits.suites) why.push(`${extra} suites touchées directement (au plus ${limits.suites}) : changement à large impact`);
  if (checks.size > limits.checks) why.push(`${checks.size} parcours HTTP ou navigateur touchés (au plus ${limits.checks}) : changement à large impact`);
  if (!codeFiles && !why.length && picked.size === base) why.push('rien à tester en express (documentation ou version seulement) : la ciblée habituelle suffit');
  if ([...checks.keys()].some(c => c.startsWith('navigateur:'))) for (const p of BROWSER_PREREQ) if (!checks.has(p)) checks.set(p, ['prérequis des parcours navigateur (page chargée)']);
  return {
    small: !why.length, why,
    suites: [...picked].map(([file, reasons]) => ({ file, reasons })).sort((a, b) => a.file.localeCompare(b.file)),
    checks: [...checks].map(([id, reasons]) => ({ id, reasons })),
    stats: { codeFiles, codeLines, suites: picked.size, checks: checks.size, direct },
  };
}

/** Changed lines per file since `since` (numstat), untracked files counted whole. */
export function changedLines(repo, since = 'HEAD') {
  const out = {};
  for (const l of git(repo, ['diff', '--numstat', since]).out.split('\n').filter(Boolean)) {
    const [a, d, f] = l.split('\t');
    out[f] = (Number(a) || 0) + (Number(d) || 0);
  }
  for (const f of git(repo, ['ls-files', '-o', '--exclude-standard']).out.split('\n').filter(Boolean)) {
    try { out[f] = fs.readFileSync(path.join(repo, f), 'utf8').split('\n').length; } catch { /* unreadable */ }
  }
  return out;
}

/** The plan for the working copy of `repo` (reads git and the files). */
export function expressPlan(repo, changed, { since = 'HEAD', files = RT.repoFiles(repo) } = {}) {
  const graph = RT.referenceGraph(repo, files);
  const suites = files.filter(f => SUITE_RE.test(f));
  const refs = Object.fromEntries(suites.map(s => { const n = graph.get(s); return [s, new Set(n ? [...n.mentions, ...n.imports] : [])]; }));
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return ''; } };
  const blocks = ['scripts/regression.mjs', 'scripts/_regression_browser.mjs'].flatMap(f => checkBlocks(read(f)));
  const globals = Object.fromEntries(changed.filter(f => /^public\/.+\.js$/.test(f)).map(f => [f, globalsOf(read(f))]));
  const pkg = changed.includes('package.json') && RT.versionOnlyPackageChange(repo, since);
  const baseCommit = git(repo, ['rev-parse', since]).out || null;
  return { ...decideExpress({ changed, lines: changedLines(repo, since), versionOnlyPkg: pkg, suites, refs, blocks, globals }), baseCommit };
}

/** Is the express lane available here? Only where the broad check will follow (dev instance, auto-release on). */
export function expressAvailable({ repo, env = process.env, devInstance }) {
  if (env.ORCH_EXPRESS === '0') return { on: false, why: 'ORCH_EXPRESS=0' };
  if (env.ORCH_EXPRESS === '1') return { on: true, why: 'ORCH_EXPRESS=1' };
  if (env.ORCH_AUTO_RELEASE === '0' || env.DISPATCH_ROOT_FOR_TESTS) return { on: false, why: 'mise en prod automatique coupée ici : la vérification large ne suivrait pas' };
  if (!devInstance(repo)) return { on: false, why: 'pas une instance de dev : la vérification large ne suivrait pas' };
  return { on: true, why: 'instance de dev, vérification large après la mise en prod' };
}

/** Console lines of the decision (always printed: visible). */
export function planLines(plan) {
  if (!plan.small) return [`=== Voie EXPRESS : non — ${plan.why.length} raison(s) :`, ...plan.why.map(w => `   - ${w}`)];
  return [`=== Voie EXPRESS : OUI — petit changement (${plan.stats.codeFiles} fichier(s) de code, ${plan.stats.codeLines} ligne(s), aucune zone à risque, chaque fichier testé directement)`,
    ...plan.suites.map(s => `   suite ${s.file} — ${s.reasons.slice(0, 3).join(' ; ')}`),
    ...(plan.checks.length ? plan.checks.map(c => `   parcours ${c.id} — ${c.reasons.slice(0, 2).join(' ; ')}`) : ['   aucun parcours HTTP ni navigateur ne nomme ces fichiers : instance de test non lancée']),
    '   ensuite, en arrière-plan après la mise en prod : vérification large par périmètre, puis la complète pendant l’inactivité ; un rouge ⇒ correction, jamais de retour en arrière silencieux'];
}

// ---------------------------------------------------------------------------
// After the release: the broad check, in the background
// ---------------------------------------------------------------------------

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** The express report made on `tree` in one of `dirs` (.regress/report-*.json), or null. */
export function findExpressReport(dirs, tree) {
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(d, '.regress')).filter(f => /^report-.*\.json$/.test(f)); } catch { continue; }
    for (const f of files) {
      const r = readJson(path.join(d, '.regress', f));
      if (r && r.tree === tree && r.selection?.kind === 'express') return { file: path.join(d, '.regress', f), report: r };
    }
  }
  return null;
}

/** Every working copy of the repository (main checkout and lanes): where an express report may be. */
export function workingCopies(main) {
  const r = git(main, ['worktree', 'list', '--porcelain']);
  const list = r.ok ? r.out.split('\n').filter(l => l.startsWith('worktree ')).map(l => path.resolve(l.slice(9).trim())) : [];
  return list.length ? list : [main];
}

/** Text of the correction sent to the dev musician (and of the chef's notice). */
export function correctionText({ version, ko, report }) {
  return [`[VÉRIFICATION APRÈS LIVRAISON EXPRESS ROUGE] v${version} est en production après la voie express ; la vérification large qui a suivi est rouge.`,
    `Tests en échec : ${ko.slice(0, 12).join(' ; ')}${ko.length > 12 ? ` (+${ko.length - 12})` : ''}.`,
    `Rapport : ${report}.`,
    'Corrige la cause et livre un correctif. Jamais de retour en arrière silencieux : la version reste en prod tant que l’utilisateur ne décide pas autrement. La prochaine mise en prod est bloquée tant que ces tests ne repassent pas verts.'].join('\n');
}

/** Default broad run: the release's own regression.mjs, per perimeter from the express base, on the release commit. */
export function defaultBroadRun({ main, commit, base, version, env = process.env }) {
  const out = path.join('.regress', `report-express-after-${version}.json`);
  const childEnv = { ...env, ORCH_REGRESS_LAUNCHER: `vérification large après la livraison express v${version}` };
  for (const k of ['ANTHROPIC_API_KEY', 'ORCH_UNIT_DELIVERY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_REQUEST_ID']) delete childEnv[k];
  const r = spawnSync(process.execPath, [path.join(main, 'scripts', 'regression.mjs'), '--ref', commit, '--perimeters', '--since', base, '--out', out],
    { cwd: main, env: childEnv, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status, report: path.join(main, out) };
}

/** Default correction: the production dispatch.mjs to the dev musician (queued if busy). */
export function defaultDispatch({ prod, musician, text }) {
  const r = spawnSync(process.execPath, [path.join(prod, 'scripts', 'dispatch.mjs'), musician, text, '--source', 'express-followup', '--queue-if-busy'],
    { cwd: prod, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  return r.status === 0 || r.status === null;
}

/**
 * After the release `version` (commit `commit`) went out: if it was delivered
 * by the express lane, run the broad check; red ⇒ chef notified + correction
 * dispatched. Effects injected for the tests.
 * → { status: 'not-express'|'green'|'red', report?, ko? }
 */
export function followup({ main, prod, musician, version, commit, dirs = [main], run = defaultBroadRun, notify, dispatch = defaultDispatch, log = () => {} }) {
  const tree = git(main, ['rev-parse', `${commit}^{tree}`]).out;
  const found = tree ? findExpressReport(dirs, tree) : null;
  if (!found) { log(`v${version} : livrée par la voie habituelle, pas de vérification après coup à lancer`); return { status: 'not-express' }; }
  const base = found.report.express?.baseCommit || found.report.selection?.baseCommit || `${commit}^`;
  log(`v${version} : livrée en EXPRESS (${path.basename(found.file)}) — vérification large par périmètre depuis ${String(base).slice(0, 7)}, en arrière-plan`);
  const r = run({ main, commit, base, version });
  const rep = readJson(r.report);
  const ko = (rep?.results || []).filter(x => x.status === 'KO').map(x => x.id);
  if (r.code === 0 && rep && !ko.length) { log(`v${version} : vérification large VERTE (${rep.counts?.OK ?? '?'} OK) — la complète suivra pendant l’inactivité`); return { status: 'green', report: r.report }; }
  const list = ko.length ? ko : [`regression.mjs code ${r.code}${rep ? '' : ', rapport absent'}`];
  const text = correctionText({ version, ko: list, report: r.report });
  log(`v${version} : vérification large ROUGE (${list.length}) — chef prévenu, correction demandée à ${musician}`);
  const sent = notify?.({ prod, text });
  const asked = dispatch({ prod, musician, text });
  if (!sent) log(`v${version} : notification au chef impossible`);
  if (!asked) log(`v${version} : correction NON lancée vers ${musician}`);
  return { status: 'red', report: r.report, ko: list, notified: !!sent, dispatched: !!asked };
}

/**
 * Follow-up of `version` for a dev instance, at most once per version
 * (logs/auto-release/express-<version>.json). Called by auto-release.mjs once
 * the release went out. → the followup result, or {status: 'done-before'}.
 */
export async function followupForVersion({ inst, version, log = () => {}, ...effects }) {
  const AR = await import('./auto-release.mjs');
  const rel = AR.releaseCommits(inst.main, `refs/heads/${inst.branch}`, { max: 50 }).find(c => c.version === version);
  if (!rel) { log(`v${version} absente de ${inst.branch} : pas de vérification après coup`); return { status: 'absent' }; }
  const dir = path.join(inst.main, 'logs', 'auto-release');
  fs.mkdirSync(dir, { recursive: true });
  const claim = path.join(dir, `express-${version}.json`);
  try { fs.writeFileSync(claim, JSON.stringify({ version, commit: rel.commit, startedAt: new Date().toISOString(), pid: process.pid }), { flag: 'wx' }); }
  catch { log(`v${version} : vérification après coup déjà faite ou en cours (${claim})`); return { status: 'done-before' }; }
  const r = followup({ main: inst.main, prod: inst.prod, musician: inst.name, version, commit: rel.commit, dirs: workingCopies(inst.main), notify: AR.defaultNotify, log, ...effects });
  fs.writeFileSync(claim, JSON.stringify({ version, commit: rel.commit, endedAt: new Date().toISOString(), ...r }, null, 2));
  return r;
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const repo = path.resolve(opt('--repo', ROOT));
  if (argv[0] === 'plan') {
    const since = opt('--since', 'HEAD');
    const plan = expressPlan(repo, RT.changedFiles(repo, since), { since });
    if (argv.includes('--json')) console.log(JSON.stringify(plan, null, 2)); else console.log(planLines(plan).join('\n'));
    return;
  }
  if (argv[0] === 'followup') {
    const AR = await import('./auto-release.mjs');
    const inst = AR.devInstance(repo);
    if (!inst) { console.error('[express] pas une instance de dev'); process.exit(64); }
    const r = await followupForVersion({ inst, version: opt('--version'), log: (l) => console.log(`[express] ${l}`) });
    process.exit(r.status === 'red' ? 1 : r.status === 'absent' ? 64 : 0);
  }
  console.error('usage: express-delivery.mjs plan [--since <ref>] [--json] | followup --version X.Y.Z  [--repo <dir>]');
  process.exit(64);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
