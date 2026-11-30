#!/usr/bin/env node
// ============================================================================
// scripts/prod-jump.mjs — the production jump, refused without a FULL green
// non-regression on the jumped version (0.72.0)
// ============================================================================
//
// User request (2026-10-11, verbatim): « Implemente une Non-régression ciblée
// pendant le développement, et la complète seulement avant une mise en prod ».
// During development the targeted run is enough; a version only reaches
// production through this script, which demands a FULL run (every suite, HTTP
// and browser stages) made on exactly the tag's tree, with no KO (except the
// ones listed with their reason in docs/known-ko.json, printed).
//
// Since 0.106.0 (« seul les tests correspondant au perimetre impacte par des
// modifications devront etre lances avant une mise en prod »), a run BY
// PERIMETER is accepted too, when it starts from the production commit and
// ran every suite and stage of the selection recomputed here from the tag's
// own map (scripts/regression-perimeters.mjs).
//
// Since 0.142.0 (user decision 2026-10-23, « la mise en prod ne dépend plus que
// des tests unitaires et les non régression ne servent plus qu'à posteriori »):
// with the idleRegression switch on (read, never written, in the production's
// model-routing.json; or --unit), the jump needs only a GREEN report of the
// task's tests on the tag's tree (any mode: the delivery commit's own report).
// The full run is done after the fact, while idle, on orchestrateur-dev
// (scripts/idle-regression.mjs); its state is printed, never a condition.
//
// Since 0.156.1 (user, 2026-10-30, « Annules les tests et passe en priorite une
// protection contre ca, de maniere a ne rien perdre, mais encore moins du
// temps »): NO test report is a condition any more, whatever the switch. A
// missing or red report is a printed warning; nothing asks to launch a run.
// Nothing is lost: prod-before-<tag> is tagged before the fast-forward and the
// rollback command is printed; the full run follows while idle.
//
// Since 0.167.0 (user, 2026-11-07, « la mise en prod n'est jamais bloquee par
// un test de non regression. Il faut juste que, historiquement, les derniers
// tests passes lors des developpements, ne soient que verts, aucun rouge. »):
// `--apply --restart-when-idle` is the whole jump in ONE command, so the chef
// never writes a wrapper script again. Its single condition is DEV_TESTS_RULE
// (devTestsVerdict: the last development result of every test since the
// current production is green; one red, or no test at all, refuses and names
// it); the full run is printed as information, never awaited. Then the
// prod-before tag and the fast-forward, then prod-jump-restart.mjs, launched
// detached (Win32_Process Create, survives the server restart), restarts the
// server once no musician but the chef is LIVE, THINK or STALLED for 3 checks
// in a row 30 s apart (24 h at most), checks the served version and notifies
// the chef. Journal: <dev>/logs/prod-jump/<tag>-<stamp>.log. Plain --apply is
// unchanged (0.156.1 requirement).
//
// Since 0.211.0 (user decision 2026-11-25, « oui »: the history rule blocked
// production on 0.207.1 on upkeep checks, wanted TDD reds and checks unstable
// under load), the condition of `--restart-when-idle` is RELEASE_TESTS_RULE
// (release-check.mjs): ONE targeted run launched on the tag's exact content,
// HTTP / browser checks replayed once (flaky-tests.mjs). devTestsVerdict stays,
// printed as information on a plain --apply or a plan.
//
// Step 2 of docs/DEV-PROD.md, made mechanical. Without --apply nothing is
// written (plan only). Since 0.182.0 (user, 2026-11-15, « De manière
// générale, il faut passer en prod dès qu'une release est dispo, pas besoin
// de mon accord »), auto-release.mjs runs `--apply --restart-when-idle` by
// itself for every release of the dev; --from defaults to the dev's main
// checkout, and the reports of every copy of the dev (lanes) are read.
//
// Usage (from the dev checkout):
//   node scripts/prod-jump.mjs --tag vX.Y.Z --prod I:\orchestrateur [--from origin|<path>] [--apply]
// Refusals (exit 1): tag unknown, production not clean, a production turn
// running, no fast-forward possible. Never for want of a test report.
// After --apply: the chef restarts the server when the fleet is idle, with the
// user's agreement (never this script), then the non-regression runs on
// orchestrateur-dev. Never in production (0.125.0, user rule).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { launchDetached, projectForDir } from './bg-processes.mjs';
import { fileURLToPath } from 'node:url';
import { readKnownKo, checkUnitReport, findUnitReport } from './delivery-gate.mjs';
import { readSettings as readIdleSettings, readState as readIdleState } from './idle-regression.mjs';
import { gitSync } from './git-run.mjs';
import { RELEASE_TESTS_RULE, ensureReleaseCheck } from './release-check.mjs';
import { recurringUnstable, unstableLines } from './flaky-tests.mjs';

const DEV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const git = (repo, args) => {
  const r = gitSync(['-C', repo, '-c', 'user.name=orchestrateur', '-c', 'user.email=orchestrateur@localhost', ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};

/**
 * Files tracked in production (`prodHead`) that the tag stops tracking AND
 * ignores (e.g. TODO_LIST.md, 0.74.2): the fast-forward would delete them from
 * the production disk, so the jump puts them back from prod-before-<tag>.
 * A file the tag deletes without ignoring it is a real deletion: not kept.
 */
export function keptOnDisk({ dev = DEV, prodHead, commit }) {
  if (!prodHead || !commit || !git(dev, ['cat-file', '-e', `${prodHead}^{commit}`]).ok) return [];
  const gone = git(dev, ['diff', '--name-only', '--diff-filter=D', prodHead, commit]).out.split('\n').filter(Boolean);
  return gone.filter(f => git(dev, ['check-ignore', '-q', '--no-index', f]).ok);
}

/** `git status --porcelain -z` of a checkout → [{ code, path }] (a rename gives its new path), or null when git fails. */
export function dirtyEntries(repo) {
  const r = gitSync(['-C', repo, 'status', '--porcelain', '-z', '--untracked-files=normal'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  const parts = String(r.stdout || '').split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const code = parts[i].slice(0, 2);
    out.push({ code, path: parts[i].slice(3) });
    if (/[RC]/.test(code)) i++; // with -z, a rename's source is the next field
  }
  return out;
}

const dirtyLabel = (code) => code === '??' ? 'non suivi' : /U|AA|DD/.test(code) ? 'en conflit' : /D/.test(code) ? 'supprimé'
  : /R/.test(code) ? 'renommé' : /A/.test(code) ? 'ajouté' : 'modifié';

/** One line naming the blocking files: « android/ (non suivi), a.txt (modifié), +3 autre(s) ». */
export function describeDirty(entries, max = 10) {
  const shown = entries.slice(0, max).map(e => `${e.path} (${dirtyLabel(e.code)})`).join(', ');
  return entries.length > max ? `${shown}, +${entries.length - max} autre(s)` : shown;
}

// 0.240.1 (incident 2026-11-30): v0.238.0 stopped tracking android/ (the app left for its own
// repository); the fast-forward deleted its tracked files but its untracked and formerly ignored
// content (201 MB: build outputs, emulator captures, local.properties — the android/.gitignore went
// with the folder) stayed in production, and the jump to v0.239.1 was refused as « modifications
// non commitées ». Such a rest is moved (never deleted) into the production's ignored logs/.
export const LEFTOVERS_DIR = 'logs/prod-jump-leftovers';

/** An untracked path some commit of HEAD's history deleted tracked content from: the rest of a removed folder or file. */
export function isRemovedLeftover(repo, entry) {
  if (entry.code !== '??') return false;
  const p = entry.path.replace(/\/$/, '');
  return !!p && git(repo, ['log', '-1', '--format=%H', '--diff-filter=D', 'HEAD', '--', p]).out !== '';
}

/** Can the production hold leftovers without making itself dirty (LEFTOVERS_DIR ignored by git)? */
export function leftoversIgnored(prod) {
  return git(prod, ['check-ignore', '-q', '--no-index', `${LEFTOVERS_DIR}/x`]).ok;
}

/** Moves each leftover path into <prod>/LEFTOVERS_DIR/<tag>-<stamp>/<path>; never deletes. → { ok, moved: [{path, to}], err? } */
export function tidyLeftovers({ prod, tag, paths = [], stamp = new Date().toISOString().replace(/[:.]/g, '-') }) {
  if (!paths.length) return { ok: true, moved: [] };
  if (!leftoversIgnored(prod)) return { ok: false, moved: [], err: `${LEFTOVERS_DIR} n'est pas ignoré par git dans la prod : rien déplacé` };
  const base = path.join(prod, ...LEFTOVERS_DIR.split('/'), `${tag}-${stamp}`);
  const moved = [];
  for (const p of paths) {
    const rel = p.replace(/\/$/, '');
    const to = path.join(base, ...rel.split('/'));
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(path.join(prod, ...rel.split('/')), to);
      moved.push({ path: rel, to });
    } catch (e) { return { ok: false, moved, err: `${rel} : ${e.message}` }; }
  }
  return { ok: true, moved };
}

/** Idle-time policy on for the jump: --unit, or the switch of the production (read only). */
export function unitPolicy({ prod, unit = false } = {}) {
  if (unit) return { on: true, why: '--unit' };
  const s = prod ? readIdleSettings(prod) : null;
  const on = !!s?.enabled && (!s.projects || s.projects.some(p => /^orchestrateur/.test(p)));
  return { on, why: on ? `interrupteur idleRegression de la prod (depuis ${s.since})` : null };
}

/** State of the full runs after the fact (prod's logs/idle-regression.json, read only), for the printout. */
export function posterioriState(prod) {
  try {
    const st = readIdleState(path.join(prod, 'logs'));
    const p = Object.entries(st.projects).find(([n]) => /^orchestrateur/.test(n))?.[1] || null;
    if (!p) return 'aucune non-régression a posteriori encore faite';
    const green = p.lastGreen ? `dernière complète verte ${p.lastGreen.commit.slice(0, 7)} (${p.lastGreen.at})` : 'aucune complète verte';
    return p.red ? `${green} ; ROUGE sur ${p.red.commit.slice(0, 7)} (${(p.red.ko || []).slice(0, 4).join(', ')}) — correction ${p.red.fix ? 'lancée' : 'à lancer pendant l’inactivité'}` : green;
  } catch { return 'état illisible'; }
}

// 0.167.0, user rule (2026-11-07): « la mise en prod n'est jamais bloquee par
// un test de non regression. Il faut juste que, historiquement, les derniers
// tests passes lors des developpements, ne soient que verts, aucun rouge. »
export const DEV_TESTS_RULE = [
  'Condition unique du passage en prod (--restart-when-idle) : pour chaque test (clé « étage:nom », ex. suite:_test_x.mjs, http:<parcours>),',
  'son DERNIER résultat enregistré pendant le développement depuis la production actuelle est vert.',
  'Sources (dossier .regress de la dev) : les rapports report-*.json dont le commit testé descend du commit de la prod (ou l’est) et est un ancêtre du tag (ou l’est),',
  'plus les KO de .regress/history.ndjson dont le rapport a été écrasé depuis, terminés entre la date du commit de la prod et celle du tag.',
  'Exclus : les complètes et bissections a posteriori (report-idle-*), information seulement ; NA ne compte ni vert ni rouge ; un KO de docs/known-ko.json est accepté et affiché ;',
  'un test absent de l’arbre du tag (renommé ou supprimé : fichier de suite, identifiant ou libellé du parcours) n’est pas compté et est affiché ; un test identifié par son id (« étage:id ») garde son historique quand son libellé change.',
  'Refus : un seul dernier résultat rouge, ou aucun test enregistré dans cette fenêtre.',
].join(' ');

const testKey = (stage, name) => `${stage}:${name}`.slice(0, 160);

// 0.180.5 (incident 2026-11-15: the jump to v0.180.4 refused on two checks
// renamed in v0.180.0, « 19 pipelines » → « 20 pipelines », whose old red result
// was still counted): a test is identified by its stable id when the report has
// one, and a test that no longer exists in the tag's tree (renamed or removed)
// is not counted, only listed. A test that exists is never ignored.
const STAGE_SOURCES = { http: 'scripts/regression.mjs', navigateur: 'scripts/_regression_browser.mjs' };

/** Source of the stage at the commit, with string escapes undone (null: the file is absent there). */
function stageSource(dev, commit, file, cache) {
  if (!cache.has(file)) {
    const r = git(dev, ['show', `${commit}:${file}`]);
    cache.set(file, r.ok ? r.out.replace(/\\(['"`\\])/g, '$1') : null);
  }
  return cache.get(file);
}

/**
 * Does the test still exist at `commit`? key = « stage:id » (stable) or « stage:name » (history, maybe cut at 160).
 * suite: its file under scripts/; http, navigateur: its id (or its label) in the stage's script; any other stage: yes.
 */
export function testExistsAt({ dev = DEV, commit, key, byId = false, cache = new Map() }) {
  const i = key.indexOf(':');
  const stage = key.slice(0, i), rest = key.slice(i + 1);
  if (stage === 'suite') return git(dev, ['cat-file', '-e', `${commit}:scripts/${rest}`]).ok;
  const file = STAGE_SOURCES[stage];
  if (!file) return true;
  const src = stageSource(dev, commit, file, cache);
  if (src == null) return false;
  if (byId ? new RegExp(`['"\`]${rest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`).test(src) : src.includes(rest)) return true;
  // A computed id or label ('projets-' + id, `… → ${dir}`): whenever its literal start
  // is in the script, the test is presumed to exist — never ignore a red on a guess.
  for (const m of src.matchAll(/(['"])([^'"\n]{3,})\1\s*\+|`([^`$\n]{3,})\$\{/g)) if (rest.startsWith(m[2] ?? m[3])) return true;
  return false;
}

/**
 * The verdict of DEV_TESTS_RULE. → { ok, count, green, red: [{key, at, source}], gone: [{key, status, source}], accepted, why }
 * Pure apart from reading <dev>/.regress and asking git about ancestry and the tag's tree.
 */
export function devTestsVerdict({ dev = DEV, prodHead, commit, knownKo = readKnownKo(dev), extraDirs = [] } = {}) {
  const dir = path.join(dev, '.regress');
  const anc = new Map();
  const isAnc = (a, b) => {
    const k = `${a}..${b}`;
    if (!anc.has(k)) anc.set(k, a === b || git(dev, ['merge-base', '--is-ancestor', a, b]).ok);
    return anc.get(k);
  };
  const inWindow = (c) => !!c && git(dev, ['cat-file', '-e', `${c}^{commit}`]).ok && isAnc(prodHead, c) && isAnc(c, commit);
  const date = (c) => Date.parse(git(dev, ['log', '-1', '--format=%cI', c]).out) || 0;
  const last = new Map();
  const put = (key, status, at, source) => { const cur = last.get(key); if (!cur || cur.at <= at) last.set(key, { key, status, at, source }); };
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^report-.*\.json$/.test(f) && !f.startsWith('report-idle-')); } catch { /* none */ }
  const reportAt = new Map();
  const idOfName = new Map(); // « stage:name » (as history.ndjson writes it) → stable « stage:id »
  const stableId = (x) => (typeof x.id === 'string' && x.id.startsWith(`${x.stage}:`) ? x.id.slice(0, 160) : null);
  const keyOf = (x) => stableId(x) || testKey(x.stage, x.name);
  const parsed = [];
  for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    reportAt.set(`.regress/${f}`, r.at || null);
    for (const x of r.results || []) if (x && stableId(x)) idOfName.set(testKey(x.stage, x.name), stableId(x));
    parsed.push([f, r]);
  }
  // 0.182.0: the reports written in the other copies of the dev (lanes: their
  // release checks run there), same ancestry window; their history stays out.
  for (const extra of extraDirs) {
    const d = path.join(extra, '.regress');
    if (path.resolve(d) === path.resolve(dir)) continue;
    let more = [];
    try { more = fs.readdirSync(d).filter(f => /^report-.*\.json$/.test(f) && !f.startsWith('report-idle-')); } catch { /* none */ }
    for (const f of more) {
      let r; try { r = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); } catch { continue; }
      for (const x of r.results || []) if (x && stableId(x)) idOfName.set(testKey(x.stage, x.name), stableId(x));
      parsed.push([`${path.basename(extra)}/${f}`, r, d, f]);
    }
  }
  for (const [label, r, d = dir, f = label] of parsed) {
    if (!inWindow(r.commit)) continue;
    const at = Date.parse(r.at) || fs.statSync(path.join(d, f)).mtimeMs;
    for (const x of r.results || []) if (x && (x.status === 'OK' || x.status === 'KO')) put(keyOf(x), x.status, at, label);
  }
  const from = date(prodHead), to = date(commit);
  let lines = [];
  try { lines = fs.readFileSync(path.join(dir, 'history.ndjson'), 'utf8').split('\n').filter(Boolean); } catch { /* none */ }
  for (const l of lines) {
    let h; try { h = JSON.parse(l); } catch { continue; }
    const rep = String(h.report || '').replace(/\\/g, '/');
    if (!Array.isArray(h.ko) || !h.ko.length || /report-idle-/.test(rep)) continue;
    if (h.reportAt && reportAt.get(rep) === h.reportAt) continue; // already read from its report
    const at = Date.parse(h.endedAt || h.updatedAt || 0) || 0;
    if (at < from || at > to) continue;
    for (const k of h.ko) { const n = String(k).slice(0, 160); put(idOfName.get(n) || n, 'KO', at, `history.ndjson ${h.id || ''}`.trim()); }
  }
  const ids = new Set(idOfName.values());
  const cache = new Map(), gone = [];
  for (const t of [...last.values()]) {
    if (testExistsAt({ dev, commit, key: t.key, byId: ids.has(t.key), cache })) continue;
    last.delete(t.key);
    gone.push({ key: t.key, status: t.status, source: t.source });
  }
  const accepted = [], red = [];
  for (const t of last.values()) {
    if (t.status !== 'KO') continue;
    const known = knownKo.find(k => k.id === t.key);
    if (known) accepted.push({ id: t.key, reason: known.reason }); else red.push({ key: t.key, at: new Date(t.at).toISOString(), source: t.source });
  }
  const count = last.size, green = [...last.values()].filter(t => t.status === 'OK').length;
  const why = !count ? `aucun test enregistré pendant le développement entre la prod (${String(prodHead).slice(0, 7)}) et ${String(commit).slice(0, 7)}`
    : red.length ? `${red.length} test(s) dont le dernier résultat est rouge : ${red.slice(0, 6).map(t => `${t.key} (${t.source}, ${t.at})`).join(' ; ')}`
      : `${count} test(s), dernier résultat vert pour chacun`;
  const goneWhy = gone.length ? ` — ${gone.length} test(s) absent(s) du tag (renommé ou supprimé), non compté(s) : ${gone.slice(0, 4).map(t => `${t.key.slice(0, 70)} (${t.status})`).join(' ; ')}` : '';
  return { ok: count > 0 && !red.length, count, green, red, gone, accepted, why: why + goneWhy };
}

/** Every working copy of the dev repository (main checkout and lanes), for their reports. */
export function devCopies(dev = DEV) {
  const r = git(dev, ['worktree', 'list', '--porcelain']);
  return r.ok ? r.out.split('\n').filter(l => l.startsWith('worktree ')).map(l => path.resolve(l.slice(9).trim())) : [];
}

/**
 * Where the jump fetches the tag by default (0.182.0): the dev's main
 * checkout. Release tags are never pushed to GitHub without the user's
 * authorisation, so `origin` does not have them.
 */
export function defaultFrom(dev = DEV) {
  const r = git(dev, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const common = r.ok && r.out ? path.resolve(r.out) : null;
  return common && path.basename(common) === '.git' ? path.dirname(common) : path.resolve(dev);
}

/** Launch prod-jump-restart.mjs detached from this process tree (Win32_Process Create). */
export function launchRestartWaiter({ prod, tag, expect, log, sync = process.env.ORCH_PROD_JUMP_SYNC === '1', extra = [] }) {
  // The waiter that ships with this prod-jump (--dev only names the checkout whose tests are read).
  const script = path.join(DEV, 'scripts', 'prod-jump-restart.mjs');
  const args = [script, '--prod', prod, '--tag', tag, '--expect', expect || '', '--log', log, ...extra];
  // Tests only: run it in the foreground (WMI would drop the test environment).
  if (sync) {
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000 });
    return { ok: r.status === 0, code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  }
  // The chef is a child of the server and the restart kills the server's tree: only a
  // WMI-created process survives it — THE launch of background processes does that, and
  // records it in the production checkout, whose (restarted) server delivers its end notice.
  try {
    const w = launchDetached(prod, { kind: 'prod-jump-restart', project: projectForDir(prod, prod, 'orchestrateur'), label: `redémarrage de la prod sur ${tag}`,
      ref: tag, scriptPath: script, args: args.slice(1) });
    return { ok: w.ok, code: w.ok ? 0 : 1, out: w.out };
  } catch (e) { return { ok: false, code: 1, out: e.message }; }
}

/** Version written in the tag's package.json (what the restarted server must serve). */
export function tagVersion({ dev = DEV, tag }) {
  try { return JSON.parse(git(dev, ['show', `${tag}:package.json`]).out).version || null; } catch { return null; }
}

/** The rollback printed before and after the jump (the tag is created before the fast-forward). */
export function rollbackCommand({ prod, tag }) {
  return `git -C ${prod} reset --hard prod-before-${tag}`;
}

/**
 * Everything that must hold before the jump; → { ok, problems, warnings, plan, report, keep }
 * 0.156.1 (user, 2026-10-30): « Annules les tests et passe en priorite une
 * protection contre ca, de maniere a ne rien perdre, mais encore moins du
 * temps ». A missing or red test report NEVER blocks the jump and no run is
 * ever asked for: it is a warning. Nothing is lost: prod-before-<tag> is
 * tagged before the fast-forward, and the full run happens after the fact,
 * while idle (idle-regression.mjs). Clean prod, no running turn and
 * fast-forward only still block.
 */
export function preflight({ dev = DEV, prod, tag, from = 'origin', turnLock = null, unit = false } = {}) {
  const problems = [], warnings = [];
  const tree = git(dev, ['rev-parse', `${tag}^{tree}`]).out;
  const commit = git(dev, ['rev-parse', `${tag}^{commit}`]).out;
  if (!tree || !commit) problems.push(`tag ${tag} inconnu dans la dev`);
  let report = null;
  const policy = unitPolicy({ prod, unit });
  if (tree) {
    const knownKo = readKnownKo(dev);
    const found = findUnitReport(dev, tree, { knownKo });
    const v = found ? checkUnitReport(found.r, { tree, knownKo }) : { ok: false, reasons: [], accepted: [] };
    report = { file: found?.f || null, accepted: v.accepted, mode: found?.r.mode || null, green: !!found && v.ok, unit: policy.on, why: policy.why };
    if (!found) warnings.push(`aucun rapport de tests sur ${tag} : avertissement seulement, la non-régression a posteriori (pendant l’inactivité) s’en charge`);
    else if (!v.ok) warnings.push(`rapport de tests non vert sur ${tag} (${path.basename(found.f)}) : ${v.reasons.slice(0, 3).map(r => r.replace(/\s*—\s*relancer.*$/, '')).join(' ; ')} — avertissement seulement, la non-régression a posteriori s’en charge`);
  }
  let keep = [], leftovers = [];
  if (!prod || !fs.existsSync(path.join(prod, '.git'))) problems.push(`dépôt de prod introuvable : ${prod}`);
  else {
    // 0.240.1: the blocking files are named on the problem's own line (the refusal sent to the chef keeps only that line).
    const entries = dirtyEntries(prod);
    if (!entries) problems.push('état git de la prod illisible (git status a échoué)');
    else {
      const rest = entries.filter(e => isRemovedLeftover(prod, e));
      const dirty = entries.filter(e => !rest.includes(e));
      if (dirty.length) problems.push(`la prod a des modifications non commitées (${dirty.length}) : ${describeDirty(dirty)} — à commiter ou à ranger hors de la prod, jamais supprimer sans accord`);
      if (rest.length && !leftoversIgnored(prod)) problems.push(`la prod a des restes non suivis de dossiers retirés (${describeDirty(rest)}) et ${LEFTOVERS_DIR} n'y est pas ignoré : les ranger à la main`);
      else if (rest.length) {
        leftovers = rest.map(e => e.path.replace(/\/$/, ''));
        warnings.push(`restes non suivis de dossier(s) retiré(s) par une version précédente : ${describeDirty(rest)} — rangés (déplacés, jamais supprimés) dans ${LEFTOVERS_DIR}/ avant l'avance rapide`);
      }
    }
    const lock = turnLock || path.join(prod, 'logs', 'orchestrateur.turnlock');
    if (fs.existsSync(lock)) problems.push(`un tour de l'orchestrateur est en cours (${lock}) : attendre qu'il finisse`);
    if (commit) {
      const head = git(prod, ['rev-parse', 'HEAD']).out;
      const known = git(prod, ['cat-file', '-e', `${commit}^{commit}`]).ok;
      if (known && !git(prod, ['merge-base', '--is-ancestor', head, commit]).ok) problems.push(`pas d'avance rapide possible : la prod (${head.slice(0, 7)}) n'est pas un ancêtre de ${tag}`);
      // The tag is usually not in production yet: check from the dev side too.
      if (!known) {
        if (!git(dev, ['cat-file', '-e', `${head}^{commit}`]).ok) problems.push(`pas d'avance rapide vérifiable : le commit de la prod (${head.slice(0, 7)}) est inconnu de la dev (git fetch prod, puis le fusionner dans dev)`);
        else if (!git(dev, ['merge-base', '--is-ancestor', head, commit]).ok) problems.push(`pas d'avance rapide possible : la prod (${head.slice(0, 7)}) n'est pas un ancêtre de ${tag}`);
      }
      keep = keptOnDisk({ dev, prodHead: head, commit });
    }
  }
  const plan = jumpPlan({ prod, tag, from, keep, leftovers, unit: policy.on });
  return { ok: !problems.length, problems, warnings, plan, report, tree, commit, keep, leftovers };
}

// 0.125.0, user rule (2026-10-20): « Aucune non regression ne doit se lancer
// sur orchestrateur. C'etait une regle. Uniquement sur orchestrateur-dev ».
// The jump never prescribes nor runs a non-regression in production.
export const AFTER_APPLY = 'Reste : redémarrage par le chef quand la flotte est au repos, puis non-régression sur orchestrateur-dev.';
// 0.142.0: the full run is not prescribed after the jump: the program runs it while idle.
export const AFTER_APPLY_UNIT = 'Reste : redémarrage par le chef quand la flotte est au repos. La non-régression complète tourne a posteriori, pendant l’inactivité, sur orchestrateur-dev (idle-regression.mjs) — jamais en prod.';

/** The printed plan: git steps in production, then the restart; no test there. */
export function jumpPlan({ prod, tag, from = 'origin', keep = [], leftovers = [], unit = false }) {
  return [
    `git -C ${prod} tag -a prod-before-${tag} -m "production before the jump to ${tag}"`,
    `git -C ${prod} fetch ${from} tag ${tag}`,
    ...leftovers.map(p => `ranger ${p} (reste non suivi d'un dossier retiré) : déplacé dans ${LEFTOVERS_DIR}/${tag}-<horodatage>/, jamais supprimé`),
    `git -C ${prod} merge --ff-only ${tag}`,
    ...keep.map(f => `remettre ${f} sur le disque (n'est plus suivi par git depuis ${tag}) : contenu de prod-before-${tag}:${f}`),
    `ranger les restes non suivis des dossiers que ${tag} retire (déplacés dans ${LEFTOVERS_DIR}/, jamais supprimés), pour que la prod reste propre`,
    unit ? 'redémarrage par le chef quand la flotte est au repos ; la non-régression complète tourne a posteriori, pendant l’inactivité, sur orchestrateur-dev (jamais en prod)'
      : 'redémarrage par le chef quand la flotte est au repos, puis non-régression sur orchestrateur-dev (jamais en prod)',
  ];
}

/**
 * The plan's git steps (tag, fetch, leftovers of earlier removals moved, fast-forward), then the
 * kept files, then the leftovers of what the tag removes moved; never restarts anything.
 */
export function applyJump({ prod, tag, from = 'origin', keep = [], leftovers = [], stamp = new Date().toISOString().replace(/[:.]/g, '-') }) {
  const steps = [
    ['tag', ['tag', '-a', `prod-before-${tag}`, '-m', `production before the jump to ${tag}`]],
    ['fetch', ['fetch', from, 'tag', tag, '--no-tags']],
    ['ranger', null],
    ['merge', ['merge', '--ff-only', tag]],
  ];
  const tidied = [];
  for (const [name, args] of steps) {
    if (!args) {
      const t = tidyLeftovers({ prod, tag, paths: leftovers, stamp });
      tidied.push(...t.moved);
      if (!t.ok) return { ok: false, step: name, err: t.err, tidied };
      continue;
    }
    const r = git(prod, args);
    if (!r.ok) return { ok: false, step: name, err: r.err, tidied };
  }
  const restored = [];
  for (const f of keep) {
    const to = path.join(prod, f);
    if (fs.existsSync(to)) continue;
    const r = gitSync(['-C', prod, 'show', `prod-before-${tag}:${f}`], { windowsHide: true });
    if (r.status !== 0) return { ok: false, step: `keep ${f}`, err: String(r.stderr || '') };
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, r.stdout);
    restored.push(f);
  }
  // The jump is done: a failure here only leaves the rest for the next jump's preflight, which tidies it.
  const rest = (dirtyEntries(prod) || []).filter(e => isRemovedLeftover(prod, e)).map(e => e.path.replace(/\/$/, ''));
  const after = tidyLeftovers({ prod, tag, paths: rest, stamp });
  tidied.push(...after.moved);
  return { ok: true, restored, tidied, ...(after.ok ? {} : { tidyError: after.err }) };
}

export const USAGE = `usage: prod-jump.mjs --tag vX.Y.Z --prod <chemin du dépôt de prod> [--from <chemin>|origin] [--unit] [--apply [--restart-when-idle]]

Depuis 0.182.0, chaque release de la dev part en prod d'elle-même (auto-release.mjs, armé par le contrôle de livraison) ;
--from vaut par défaut la copie principale de la dev (les tags ne sont jamais poussés sur GitHub sans accord).

Passage en prod complet, UNE commande (le chef n'écrit plus de script) :
  node I:\\Dev\\orchestrateur-dev\\scripts\\prod-jump.mjs --tag vX.Y.Z --prod I:\\orchestrateur --apply --restart-when-idle
  1. condition unique (0.211.0) : UNE non-régression ciblée lancée sur le contenu exact du tag (copie de la dev au tag),
     socle + tests des fichiers changés depuis la prod ; un parcours HTTP / navigateur rouge est rejoué une fois
     (vert au 2ᵉ essai = instable, listé, ne bloque pas) ; un rouge ⇒ refus, le test est cité ; l'historique ne compte plus ;
  2. la non-régression complète est affichée pour information, jamais attendue ni exigée ; aucun test n'est lancé sur la prod ;
  3. tag prod-before-vX.Y.Z, fetch du tag, merge --ff-only ;
  4. processus détaché (survit à l'arrêt du serveur) : redémarrage par restart-orchestrateur.mjs quand aucun musicien
     autre que le chef n'est LIVE, THINK ou STALLED, 3 contrôles d'affilée à 30 s d'écart, 24 h au plus ;
     puis version servie vérifiée, chef prévenu ;
  journal : logs/prod-jump/<tag>-<horodatage>.log de la dev (chemin affiché).
Sans --apply : plan seulement. --apply seul : bond sans redémarrage (comportement 0.156.1).`;

async function main() {
  const tag = opt('--tag'), prod = opt('--prod');
  if (argv.includes('--help') || argv.includes('-h')) { console.log(USAGE); return; }
  if (!tag || !prod) { console.error(USAGE); process.exit(64); }
  const dev = path.resolve(opt('--dev') || DEV);
  const from = opt('--from') || defaultFrom(dev);
  const release = argv.includes('--restart-when-idle');
  const p = preflight({ dev, prod: path.resolve(prod), tag, from, unit: argv.includes('--unit') });
  for (const a of p.report?.accepted || []) console.log(`KO accepté (docs/known-ko.json) : ${a.id} — ${a.reason}`);
  let verdict = null;
  const unstable = recurringUnstable(path.join(dev, '.regress'));
  if (p.commit && fs.existsSync(path.join(path.resolve(prod), '.git'))) {
    const prodHead = git(path.resolve(prod), ['rev-parse', 'HEAD']).out;
    if (release) {
      // 0.211.0 (user decision 2026-11-25): ONE targeted run on the tag's exact content, never the history.
      console.log(`[prod-jump] définition : ${RELEASE_TESTS_RULE}`);
      if (!p.problems.length) {
        verdict = ensureReleaseCheck({ dev, tag, tree: p.tree, prodHead, knownKo: readKnownKo(dev), log: (l) => console.log(`[prod-jump] ${l}`) });
        for (const a of verdict.accepted) console.log(`KO accepté (docs/known-ko.json) : ${a.id} — ${a.reason}`);
        console.log(`[prod-jump] non-régression de mise en prod (${verdict.ran ? 'lancée' : 'déjà verte, réutilisée'}, ${path.basename(verdict.reportFile)}) : ${verdict.ok ? 'VERTE' : 'ROUGE'} — ${verdict.why}`);
        for (const f of verdict.flaky) console.log(`[prod-jump] instable (vert au 2ᵉ essai, ne bloque pas) : ${f.id} — 1ᵉʳ échec : ${f.firstError.slice(0, 160)}`);
        if (!verdict.ok) p.problems.push(`non-régression de mise en prod non verte : ${verdict.why}`);
      }
    } else {
      verdict = devTestsVerdict({ dev, prodHead, commit: p.commit, extraDirs: devCopies(dev) });
      console.log(`[prod-jump] derniers tests de développement (information) : ${verdict.ok ? 'VERTS' : 'NON VERTS'} — ${verdict.why}`);
    }
  } else if (release) p.problems.push('non-régression de mise en prod impossible (tag ou dépôt de prod introuvable)');
  console.log(`[prod-jump] parcours instables récurrents (14 jours, information) :\n${unstableLines(unstable).join('\n')}`);
  if (p.problems.length) {
    console.error(`[prod-jump] MISE EN PROD REFUSÉE (${tag}) :`);
    // Continuation lines stay indented: auto-release's refusal text keeps a bullet and its indented lines.
    for (const x of p.problems) console.error(`  - ${String(x).replace(/\n/g, '\n    ')}`);
    process.exit(1);
  }
  if (p.report.green) console.log(`[prod-jump] ${tag} : tests verts (${path.basename(p.report.file)}, mode ${p.report.mode}) — information, jamais une condition`);
  for (const w of p.warnings) console.log(`[prod-jump] AVERTISSEMENT : ${w}`);
  console.log(`[prod-jump] non-régression a posteriori (information, jamais une condition) : ${posterioriState(path.resolve(prod))}`);
  console.log(p.plan.map((s, i) => `  ${i + 1}. ${s}`).join('\n'));
  console.log(`[prod-jump] retour arrière : ${rollbackCommand({ prod: path.resolve(prod), tag })}`);
  if (!argv.includes('--apply')) { console.log('[prod-jump] plan seulement (ajouter --apply ; chaque release part en prod d’elle-même par auto-release.mjs)'); return; }
  const r = applyJump({ prod: path.resolve(prod), tag, from, keep: p.keep, leftovers: p.leftovers });
  for (const m of r.tidied || []) console.log(`[prod-jump] rangé (reste non suivi d'un dossier retiré, déplacé, rien supprimé) : ${m.path} → ${m.to}`);
  if (!r.ok) { console.error(`[prod-jump] échec à l'étape ${r.step} : ${r.err}`); process.exit(1); }
  for (const f of r.restored) console.log(`[prod-jump] ${f} remis sur le disque (non suivi par git, contenu de prod-before-${tag})`);
  if (r.tidyError) console.log(`[prod-jump] AVERTISSEMENT : restes non suivis non rangés (${r.tidyError}) ; le prochain bond les rangera avant l'avance rapide`);
  if (!release) {
    console.log(`[prod-jump] prod avancée sur ${tag} (retour : ${rollbackCommand({ prod: path.resolve(prod), tag })}). ${p.report.unit ? AFTER_APPLY_UNIT : AFTER_APPLY}`);
    return;
  }
  console.log(`[prod-jump] prod avancée sur ${tag} (retour : ${rollbackCommand({ prod: path.resolve(prod), tag })}).`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const log = path.resolve(opt('--log') || path.join(dev, 'logs', 'prod-jump', `${tag}-${stamp}.log`));
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const expect = tagVersion({ dev, tag });
  fs.appendFileSync(log, [
    `[${new Date().toISOString()}] passage en prod ${tag} (version ${expect || '?'}) demandé par prod-jump --restart-when-idle`,
    `[${new Date().toISOString()}] condition : ${RELEASE_TESTS_RULE}`,
    `[${new Date().toISOString()}] non-régression de mise en prod : VERTE — ${verdict.why} (${verdict.reportFile})`,
    ...verdict.flaky.map(f => `[${new Date().toISOString()}] instable (vert au 2ᵉ essai) : ${f.id}`),
    `[${new Date().toISOString()}] parcours instables récurrents : ${unstable.length ? unstable.slice(0, 10).map(x => `${x.key.slice(0, 80)} (${x.total})`).join(' ; ') : 'aucun'}`,
    `[${new Date().toISOString()}] non-régression a posteriori (information, jamais une condition) : ${posterioriState(path.resolve(prod))}`,
    `[${new Date().toISOString()}] tag prod-before-${tag} posé, fetch et merge --ff-only faits ; retour : ${rollbackCommand({ prod: path.resolve(prod), tag })}`,
  ].join('\n') + '\n');
  // Test hooks only (forwarded verbatim to the waiter): never used by the chef.
  const extra = (process.env.ORCH_PROD_JUMP_WAITER_ARGS ? JSON.parse(process.env.ORCH_PROD_JUMP_WAITER_ARGS) : []).map(String);
  const w = launchRestartWaiter({ prod: path.resolve(prod), tag, expect, log, extra });
  if (!w.ok) {
    fs.appendFileSync(log, `[${new Date().toISOString()}] ÉCHEC du lancement de l’attente détachée (code ${w.code}) : ${w.out.slice(-400)}\n`);
    console.error(`[prod-jump] la prod est sur ${tag} mais l’attente détachée n’a pas démarré (code ${w.code}) : ${w.out.slice(-400)} — journal ${log}`);
    process.exit(3);
  }
  console.log(`[prod-jump] redémarrage confié à un processus détaché : il attend que la flotte soit au repos (3 contrôles à 30 s, 24 h au plus), redémarre, vérifie la version servie et prévient le chef. Journal : ${log}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
