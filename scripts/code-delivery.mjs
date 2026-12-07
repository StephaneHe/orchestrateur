// ============================================================================
// scripts/code-delivery.mjs — Livrer done by the program (pipelines phase 0 b)
// ============================================================================
//
// User decision 9 (2026-10-20, « tout comme recommandé » on
// docs/PIPELINES-SYNTHESE.md): « Livraison faite par le programme (version,
// CHANGELOG, commit) au lieu d'un model : mêmes vérifications ». Switch
// `codeDeliver` (pipeline-tuning.mjs).
//
// Measured on the prod logs: 11 Livrer refusals out of 30 (9 « aucun commit
// créé », 2 « version non incrémentée »), one run with 8 identical refusals.
// The model now writes only TEXT — the CHANGELOG entry, the requirement line,
// a summary — in its artefact, and touches no file; this module bumps the
// version files, inserts the CHANGELOG entry, appends the requirement line
// and commits. The engine then runs the very same Livrer criterion as before.
//
// Two shapes:
//   - release (a step with crit 'livrer': Dev, Incident, Maintenance, Audit,
//     Nouveau, Réunion): text from the model, everything else by the code;
//   - commit (a delivery without version: Rédaction, Images, Vidéo, Audio):
//     no model at all, one commit of the changed files.
// A project whose version files the code cannot rewrite keeps the model
// delivery (never a guess): `releasePlan` says why.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { commitWork } from './item-delivery.mjs';
import { withVersionLink } from './changelog-links.mjs';
import { refreshTestList, guardTestList, TEST_LIST_FILE } from './test-catalog.mjs';
import { gitSync } from './git-run.mjs';

const BUMPS = ['patch', 'minor', 'major'];

function git(cwd, args) {
  const r = gitSync(['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || '').trim() };
}

// Version formats the code rewrites — the ones readVersion() of the engine reads:
// JSON "version", versionName, `version = "…"`, Python `__version__ = "…"` and a bare VERSION file.
// A root VERSION file holding nothing but the number (optional « v », newline).
export const BARE_VERSION_RE = /^(\uFEFF?\s*v?)(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(\s*)$/;
export const isBareVersionFile = (f) => /^version$/i.test(f);
const FORMATS = [
  { test: isBareVersionFile, re: BARE_VERSION_RE },
  { test: (f) => /\.json$/i.test(f), re: /("version"\s*:\s*")([^"]+)(")/ },
  { test: () => true, re: /(versionName\s*=?\s*["'])([^"']+)(["'])/ },
  { test: () => true, re: /^(version\s*=\s*["'])([0-9][^"'\s]*)(["'])/m },
  // Python module constant, optional annotation (`__version__: str = "1.2.3"`).
  { test: (f) => /\.pyi?$/i.test(f), re: /^(__version__\s*(?::\s*\w+\s*)?=\s*["'])([^"'\s]+)(["'])/m },
];
function versionSlot(file, text) {
  for (const f of FORMATS) {
    if (!f.test(file)) continue;
    const m = f.re.exec(text);
    if (m) return { re: f.re, version: m[2] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Version MENTIONS (0.140.0): other places that show the project's version.
// Prod run of 2026-10-23: package.json went to 1.9.0, the README still said
// « - **Version** : `1.8.1` », a requirement test of the project checked both,
// and « corriger le code » relaunched the very same program delivery, twice.
// Declared in .orchestrateur/pipeline.json → `versionMentions`: a path (the
// README convention, else the first `version … X.Y.Z` line) or
// {file, regex} with ONE capture group = the version. Plus, undeclared, the
// README convention: a line starting with « Version » (bullet, bold allowed).
// ---------------------------------------------------------------------------
const README_VERSION_RE = /^([ \t]*(?:[-*+][ \t]+)?(?:\*\*|__)?version(?:\*\*|__)?[ \t]*(?:\*\*|__)?[ \t]*[:=][ \t]*(?:\*\*|__)?[ \t]*`?v?)(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/im;
const GENERIC_VERSION_RE = /^(.*?\bversion\b[^\n0-9]{0,40}?v?)(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/im;
const SEMVER = /^\d+\.\d+\.\d+/;

// ---------------------------------------------------------------------------
// A README never blocks a delivery (0.195.1). User decision of 2026-11-23:
// « on ne peut pas bloquer une livraison à cause d'un README, sors le de la
// règle sur les tests ». A document listed in `versionFiles` ([projet]:
// README.md with a badge `version-X.Y.Z` and « current version **X.Y.Z** »)
// made every program delivery fail (6 /traduction runs on 2026-11-23). A README
// is now a SOFT mention: updated at best, a warning when it cannot be, never a
// refusal nor a pause. The real version files (pyproject, package.json,
// __init__, gradle…) stay checked.
// ---------------------------------------------------------------------------
/**
 * A README (any folder, any extension), never a real version file. Only the
 * README: another declared mention (docs/INSTALL.md…) keeps its 0.140.0 rule.
 */
export function isVersionDocument(file) {
  const base = String(file || '').replace(/\\/g, '/').split('/').pop() || '';
  return /^readme(\.[\w.-]+)?$/i.test(base);
}
/** The version files the program checks and rewrites: documents left out. */
export function realVersionFiles(files) {
  return (Array.isArray(files) ? files : []).filter(f => !isVersionDocument(f));
}

/** Mentions to keep equal to the version: [{file, re, declared, soft}] (never a real version file). */
export function versionMentions(cwd, cfg = {}) {
  const own = new Set(realVersionFiles(cfg.versionFiles).map(f => f.replace(/\\/g, '/').toLowerCase()));
  const out = [];
  const seen = new Set();
  const push = (file, re, declared) => {
    const k = file.replace(/\\/g, '/').toLowerCase();
    if (own.has(k) || seen.has(k)) return;
    seen.add(k); out.push({ file: file.replace(/\\/g, '/'), re, declared, soft: isVersionDocument(file) });
  };
  for (const m of Array.isArray(cfg.versionMentions) ? cfg.versionMentions : []) {
    if (typeof m === 'string' && m.trim()) push(m.trim(), null, true);
    else if (m && typeof m.file === 'string') {
      let re = null;
      try { re = m.regex ? new RegExp(m.regex, String(m.flags || 'm').replace(/[^imsu]/g, '')) : null; } catch { re = 'invalid'; }
      push(m.file, re, true);
    }
  }
  // A document listed among the version files is a mention (soft), not a version file.
  for (const f of cfg.versionFiles || []) if (isVersionDocument(f)) push(String(f), null, true);
  let names = []; try { names = fs.readdirSync(cwd); } catch { /* no folder */ }
  const readme = names.find(n => /^readme(\.md|\.markdown|\.txt)?$/i.test(n));
  if (readme) {
    let s = ''; try { s = fs.readFileSync(path.join(cwd, readme), 'utf8'); } catch {}
    if (README_VERSION_RE.test(s)) push(readme, null, false);
  }
  return out;
}

/** Where the version sits in a mention's text: {index, value, line} | null. */
function mentionSlot(text, re) {
  if (re === 'invalid') return null;
  if (re) {
    const m = re.exec(text);
    if (!m || m[1] == null) return null;
    const at = m.index + m[0].indexOf(m[1]);
    return { index: at, value: m[1], line: text.slice(0, at).split('\n').length };
  }
  const m = README_VERSION_RE.exec(text) || GENERIC_VERSION_RE.exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  return { index: at, value: m[2], line: text.slice(0, at).split('\n').length };
}

/**
 * Writes `version` in every mention. → { updated: [file], stale: [{file, line?, found?, why}] }
 * A declared mention the program cannot find stays stale, named precisely.
 */
/**
 * A document's version, at best (pure): every line naming « version » that shows
 * the old version gets the new one (badge `version-X.Y.Z-blue`, « current
 * version **X.Y.Z** », « Version : X.Y.Z »…); without the old version known, the
 * « Version : » convention or the declared regex. → {text, changed, found}
 * (found = the new version is shown on a version line once done).
 */
export function syncDocumentVersion(text, { from = null, to, re = null } = {}) {
  const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const onLine = (v) => new RegExp(`(^|[^0-9.])v?${esc(v)}(?![0-9]|\\.[0-9])`);
  let out = String(text);
  if (from && from !== to) {
    const old = new RegExp(`(^|[^0-9.])(v?)${esc(from)}(?![0-9]|\\.[0-9])`, 'g');
    out = out.split('\n').map(l => (/version/i.test(l) ? l.replace(old, (x, a, v) => `${a}${v}${to}`) : l)).join('\n');
  }
  if (out === text && re !== 'invalid') {
    const slot = re ? mentionSlot(out, re) : (() => {
      const m = README_VERSION_RE.exec(out);
      return m ? { index: m.index + m[1].length, value: m[2] } : null;
    })();
    const core = slot && SEMVER.exec(slot.value)?.[0];
    if (core && core !== to) out = out.slice(0, slot.index) + to + out.slice(slot.index + core.length);
  }
  const declared = re && re !== 'invalid' ? mentionSlot(out, re) : null;
  const found = (declared && SEMVER.exec(declared.value)?.[0] === to) || out.split('\n').some(l => /version/i.test(l) && onLine(to).test(l));
  return { text: out, changed: out !== text, found };
}

export function syncVersionMentions(cwd, cfg, version, { from = null } = {}) {
  const updated = [], stale = [], warnings = [];
  for (const m of versionMentions(cwd, cfg)) {
    const f = path.join(cwd, m.file);
    if (m.soft) {
      // A document never blocks the delivery: updated at best, otherwise a warning.
      let s;
      try { s = fs.readFileSync(f, 'utf8'); } catch { warnings.push({ file: m.file, why: 'fichier introuvable' }); continue; }
      try {
        const r = syncDocumentVersion(s, { from, to: version, re: m.re });
        if (r.changed) { fs.writeFileSync(f, r.text); updated.push(m.file); }
        if (!r.found) warnings.push({ file: m.file, why: `version ${version} non écrite (aucune ligne de version reconnue${from ? ` affichant ${from}` : ''})` });
      } catch (e) { warnings.push({ file: m.file, why: `mise à jour impossible : ${e.message}` }); }
      continue;
    }
    let s;
    try { s = fs.readFileSync(f, 'utf8'); } catch { stale.push({ file: m.file, why: 'fichier introuvable' }); continue; }
    const slot = mentionSlot(s, m.re);
    if (!slot) { stale.push({ file: m.file, why: m.re === 'invalid' ? 'expression « regex » invalide dans pipeline.json' : 'mention de version introuvable dans le fichier' }); continue; }
    if (slot.value === version) continue;
    if (!SEMVER.test(slot.value)) { stale.push({ file: m.file, line: slot.line, found: slot.value, why: `« ${slot.value} » n’est pas un numéro de version` }); continue; }
    fs.writeFileSync(f, s.slice(0, slot.index) + version + s.slice(slot.index + slot.value.length));
    updated.push(m.file);
  }
  return { updated, stale, warnings };
}

/** One line for the report: the documents whose version could not be written (never blocking). */
export function versionWarningText(warnings, version) {
  if (!warnings?.length) return '';
  return `⚠ version ${version} non mise à jour dans ${warnings.map(w => `${w.file} (${w.why})`).join(' ; ')} — avertissement seulement, la livraison n’est pas bloquée`;
}

/** One line naming every stale mention (file, line, value found, expected). */
export function staleText(stale, version) {
  return stale.map(x => `${x.file}${x.line ? ` ligne ${x.line}` : ''}${x.found ? ` (« ${x.found} » au lieu de « ${version} »)` : ''} : ${x.why}`).join(' ; ');
}

/**
 * After a red suite: tracked lines that still show the old version next to the
 * word « version » (version files, CHANGELOG, the requirement register, lockfiles excluded).
 */
export function staleVersionHints(cwd, from, to, cfg = {}) {
  if (!from || !to || from === to) return [];
  const r = git(cwd, ['grep', '-n', '-I', '-F', '-e', from, '--', '.', ':!node_modules', ':!*.lock', ':!package-lock.json', ':!npm-shrinkwrap.json',
    `:!${cfg.changelog || 'CHANGELOG.md'}`, ...(cfg.requirements ? [`:!${cfg.requirements}`] : []), ...(cfg.versionFiles || []).map(v => `:!${v}`), ':!changelog.d']);
  if (!r.ok) return [];
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return r.out.split('\n').map(l => /^([^:]+):(\d+):(.*)$/.exec(l)).filter(Boolean)
    .filter(m => /version/i.test(m[3]) && new RegExp(`(^|[^0-9.])v?${esc}(?![0-9])`).test(m[3]))
    .slice(0, 10).map(m => ({ file: m[1], line: Number(m[2]), found: from, text: m[3].trim().slice(0, 160), why: `affiche encore ${from}` }));
}

export function bumpVersion(v, bump) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
  if (!m) return null;
  let [a, b, c] = m.slice(1).map(Number);
  if (bump === 'major') { a++; b = 0; c = 0; } else if (bump === 'minor') { b++; c = 0; } else c++;
  return `${a}.${b}.${c}`;
}

/**
 * Can the code deliver this release? → { ok: true } | { ok: false, why }.
 * Every version file must exist and carry a semver the code can rewrite;
 * corrections left for the delivery (old paused runs, 0.50.1) need a model.
 */
export function releasePlan(cwd, cfg, { deliveryFixes = [], lane = null } = {}) {
  if (deliveryFixes.length) return { ok: false, why: 'des corrections de documentation sont à faire pendant la livraison (exécution d’un ancien moteur)' };
  if (lane) return { ok: true };
  for (const vf of realVersionFiles(cfg.versionFiles)) {
    let txt; try { txt = fs.readFileSync(path.join(cwd, vf), 'utf8'); } catch { return { ok: false, why: `fichier de version ${vf} illisible` }; }
    const slot = versionSlot(vf, txt);
    if (!slot || !/^\d+\.\d+\.\d+/.test(slot.version)) return { ok: false, why: `format de version de ${vf} non pris en charge par le programme` };
  }
  return { ok: true };
}

const SECTION_RE = /^##\s+(changelog|exigence|livr[eé])\s*$/gim;
/**
 * The model's text: front matter `bump:` then sections « ## CHANGELOG »,
 * « ## Exigence », « ## Livré ». → { bump, changelog, requirement, summary } | { error }
 */
export function parseDeliveryText(text, { needBump = true, needRequirement = false } = {}) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  const fm = /^\s*---\n([\s\S]*?)\n---\n?/.exec(s);
  const declared = fm && /^\s*bump\s*:\s*(\S+)\s*$/m.exec(fm[1])?.[1];
  const body = fm ? s.slice(fm[0].length) : s;
  const sections = {};
  const heads = [...body.matchAll(SECTION_RE)];
  heads.forEach((h, i) => {
    const key = /^changelog$/i.test(h[1]) ? 'changelog' : /^exigence$/i.test(h[1]) ? 'requirement' : 'summary';
    sections[key] = body.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : undefined).trim();
  });
  if (needBump && !BUMPS.includes(declared)) return { error: `en-tête « ---\\nbump: patch|minor|major\\n--- » manquant ou invalide (reçu « ${declared || '—'} »)` };
  if (!sections.changelog) return { error: 'section « ## CHANGELOG » absente ou vide : écris l’entrée (### Added, ### Fixed…), sans la ligne de version' };
  if (/^##\s+\[/m.test(sections.changelog)) return { error: 'la section « ## CHANGELOG » ne doit pas contenir la ligne « ## [X.Y.Z] - date » : le programme l’écrit' };
  if (needRequirement && !sections.requirement) return { error: 'section « ## Exigence » absente ou vide : écris la ligne à ajouter au registre des exigences' };
  return { bump: BUMPS.includes(declared) ? declared : null, changelog: sections.changelog, requirement: sections.requirement || '', summary: sections.summary || '' };
}

function insertChangelogEntry(file, version, body, date) {
  let cl = ''; try { cl = fs.readFileSync(file, 'utf8'); } catch { cl = '# Changelog\n\n'; }
  const eol = cl.includes('\r\n') ? '\r\n' : '\n';
  const entry = `## [${version}] - ${date}\n\n${body.trim()}\n\n`.replace(/\n/g, eol);
  const at = cl.search(/^## \[\d/m);
  fs.writeFileSync(file, withVersionLink(at === -1 ? `${cl.replace(/\s*$/, `${eol}${eol}`)}${entry}` : cl.slice(0, at) + entry + cl.slice(at), version));
}

/** Contents of the files a release may write ([rel, text|null]), to put back if it is refused. */
function readReleaseFiles(cwd, cfg) {
  // The list of tests is regenerated before the final-tree check: put back with the rest when it is red.
  const rels = [cfg.changelog || 'CHANGELOG.md', ...(cfg.requirements ? [cfg.requirements] : []), ...(cfg.versionFiles || []), ...versionMentions(cwd, cfg).map(m => m.file), TEST_LIST_FILE];
  return [...new Set(rels)].map((rel) => {
    try { return [rel, fs.readFileSync(path.join(cwd, rel), 'utf8')]; } catch { return [rel, null]; }
  });
}
function restoreReleaseFiles(cwd, saved) {
  for (const [rel, text] of saved) {
    if (text === null) fs.rmSync(path.join(cwd, rel), { force: true });
    else fs.writeFileSync(path.join(cwd, rel), text);
  }
}

/** No version file: the entry goes under « ## [Unreleased] » (created above the releases if absent). */
function addUnreleased(file, body) {
  const cl = fs.readFileSync(file, 'utf8');
  const eol = cl.includes('\r\n') ? '\r\n' : '\n';
  const text = `${body.trim()}${eol}${eol}`.replace(/\r?\n/g, eol);
  const m = /^## \[Unreleased\][^\n]*\n/im.exec(cl);
  if (m) { const at = m.index + m[0].length; fs.writeFileSync(file, `${cl.slice(0, at)}${eol}${text}${cl.slice(at).replace(/^\r?\n/, '')}`); return; }
  const at = cl.search(/^## \[/m);
  const block = `## [Unreleased]${eol}${eol}${text}`;
  fs.writeFileSync(file, at === -1 ? `${cl.replace(/\s*$/, `${eol}${eol}`)}${block}` : cl.slice(0, at) + block + cl.slice(at));
}

/** Appends the requirement line(s) after the last table row of the register (or at its end). */
export function appendRequirement(file, text) {
  let s = ''; try { s = fs.readFileSync(file, 'utf8'); } catch { /* new register */ }
  const eol = s.includes('\r\n') ? '\r\n' : '\n';
  const lines = s.split(/\r?\n/);
  const add = String(text).trim().split(/\r?\n/);
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*\|/.test(lines[i])) { last = i; break; }
  if (last >= 0) lines.splice(last + 1, 0, ...add);
  else { while (lines.length && lines.at(-1) === '') lines.pop(); lines.push(...add, ''); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join(eol).replace(new RegExp(`(${eol})*$`), eol));
}

const subjectOf = (changelog) => (String(changelog).split('\n').map(l => l.replace(/^[-*]\s+/, '').trim()).find(l => l && !/^#/.test(l)) || '').replace(/\s+/g, ' ').slice(0, 90);

/**
 * Writes the release and commits it.
 *   prebump: {from, to} — the version was already bumped by an item of the run
 *   versionBase: commit the run's version is measured from (prebump only)
 *   lane: {fragment} — in a lane, a changelog.d fragment instead (0.102.0)
 *   only: the run's own files; the commit carries just these plus the CHANGELOG,
 *     register, version files and version mentions (null = everything changed)
 *   treeCheck: (cwd) → {ran, ok, code, out, command} — tests on the final tree,
 *     before the commit; red ⇒ no commit, release files put back, the work stays
 * → { ok, version, commit, noCommit?, files } | { ok: false, why }
 */
export function deliverRelease(cwd, cfg, text, { prebump = null, versionBase = null, lane = null, date = new Date().toISOString().slice(0, 10), run = '', gateCheck = null, only = null, treeCheck = null, testListGuard = null } = {}) {
  const cl = path.join(cwd, cfg.changelog || 'CHANGELOG.md');
  const req = cfg.requirements ? path.join(cwd, cfg.requirements) : null;
  const saved = treeCheck && !lane ? readReleaseFiles(cwd, cfg) : null;
  let version = null, from = null;
  if (lane) {
    fs.mkdirSync(path.dirname(path.join(cwd, lane.fragment)), { recursive: true });
    fs.writeFileSync(path.join(cwd, lane.fragment), `---\nbump: ${text.bump || 'patch'}\n---\n\n${text.changelog.trim()}\n`);
    if (req) appendRequirement(req, text.requirement.replace(/\{version\}/g, 'à l’intégration'));
  } else if (prebump) {
    version = prebump.to; from = prebump.from || null;
    let cur = ''; try { cur = fs.readFileSync(cl, 'utf8'); } catch {}
    if (!cur.includes(`## [${version}]`)) insertChangelogEntry(cl, version, text.changelog.replace(/\{version\}/g, version), date);
    else fs.writeFileSync(cl, withVersionLink(cur, version));
    const reqDone = req && versionBase && git(cwd, ['diff', '--name-only', `${versionBase}..HEAD`, '--', cfg.requirements]).out;
    if (req && !reqDone) appendRequirement(req, text.requirement.replace(/\{version\}/g, version));
  } else {
    const files = realVersionFiles(cfg.versionFiles);
    for (const vf of files) {
      const f = path.join(cwd, vf);
      let s = fs.readFileSync(f, 'utf8');
      const slot = versionSlot(vf, s);
      if (!slot) return { ok: false, why: `version introuvable dans ${vf}` };
      from = from || slot.version;
      version = version || bumpVersion(slot.version, text.bump);
      s = s.replace(slot.re, (m, a, v, b) => `${a}${version}${b}`);
      if (/versionName/.test(s)) s = s.replace(/(versionCode\s*=?\s*)(\d+)/, (m, a, n) => `${a}${Number(n) + 1}`);
      fs.writeFileSync(f, s);
    }
    if (version) insertChangelogEntry(cl, version, text.changelog.replace(/\{version\}/g, version), date);
    else if (fs.existsSync(cl)) addUnreleased(cl, text.changelog);
    if (req) appendRequirement(req, text.requirement.replace(/\{version\}/g, version || ''));
  }
  // Every other mention of the version follows it, or the step fails naming the file.
  let mentions = [], versionWarnings = [];
  if (!lane && version) {
    const sync = syncVersionMentions(cwd, cfg, version, { from });
    mentions = sync.updated;
    versionWarnings = sync.warnings;
    if (sync.stale.length) {
      return { ok: false, version, from, staleVersion: sync.stale,
        why: `mention(s) de version pas à jour après le passage à ${version} : ${staleText(sync.stale, version)} — le programme n’a pas pu l’écrire (déclarer l’emplacement dans .orchestrateur/pipeline.json → versionMentions, ou confier la livraison au model)` };
    }
  }
  // 0.209.1: the list of tests is regenerated BEFORE the final-tree check — the requirement line just
  // written changes it, and a check that reads it (_test_test_catalog.mjs) failed on the stale list,
  // « code 1 » with no test named (p-20261125T014128-3d1c29 and many deliveries before it).
  let listed = refreshTestList(cwd);
  if (saved) {
    const t = treeCheck(cwd);
    if (t?.ran && !t.ok) {
      const staleHints = staleVersionHints(cwd, from, version, cfg);
      restoreReleaseFiles(cwd, saved);
      // 0.197.0: a run stopped at its time limit says so, with its duration (never a bare tail of ✔ lines).
      const stop = t.timedOut ? `, arrêtée à son délai après ${Math.max(1, Math.round((t.ms || 0) / 60_000))} min, code null — suite trop longue / délai dépassé` : '';
      return { ok: false, version, from, changed: [], staleHints, test: { ok: false, code: t.code, out: t.out, ms: t.ms, timedOut: !!t.timedOut, heldOpen: !!t.heldOpen, leftovers: t.leftovers || [] },
        why: `la suite échoue après la livraison (${t.command}${stop}) — commit refusé, version et CHANGELOG remis comme avant, le travail reste dans la copie :\n${String(t.out).slice(-1500)}` };
    }
  }
  // 0.182.2 (A3): the project's docs checks run on the new list first; red ⇒ list put back, chef told, release still goes.
  const listCheck = listed.changed && !testListGuard?.skip ? guardTestList(cwd, testListGuard || {}) : null;
  if (listCheck && !listCheck.ok) listed = { ...listed, changed: false, refused: listCheck };
  const subject = subjectOf(text.changelog);
  const message = lane
    ? `docs(changelog): fragment for ${path.basename(lane.fragment, '.md')}${subject ? ` — ${subject}` : ''}`
    : `chore(release): ${version ? `v${version}` : 'delivery'}${subject ? ` — ${subject}` : ''}`;
  const commitMessage = `${message}\n\nDelivered by the orchestrator (pipeline run ${run}): version, CHANGELOG and commit written by the program.`;
  // `only` (the run's own files) gains the files the release itself wrote.
  const paths = Array.isArray(only)
    ? [...new Set([...only, ...[cfg.changelog || 'CHANGELOG.md', ...(cfg.requirements ? [cfg.requirements] : []), ...(cfg.versionFiles || []), ...mentions, ...(listed.changed ? [listed.file] : []), ...(lane ? [lane.fragment] : [])].filter(f => fs.existsSync(path.join(cwd, f)))])]
    : null;
  let c = commitWork(cwd, commitMessage, paths);
  // The pre-commit delivery gate wants a green report for the exact release tree,
  // which only exists once the project's checks ran on it: run them, retry once.
  if (!c.ok && gateCheck && /delivery-gate/.test(String(c.err))) {
    try { gateCheck(cwd); } catch {}
    c = commitWork(cwd, commitMessage, paths);
  }
  if (!c.ok) {
    // Keep the hook's whole report and the files left uncommitted: a bare first line
    // made the pause read "the step modified no file" (runs of 26-27/10).
    // -z: exact paths; a rename/copy entry is followed by its origin path, skipped.
    const parts = git(cwd, ['status', '--porcelain', '-z']).out.split('\0').filter(Boolean);
    const changed = [];
    for (let i = 0; i < parts.length; i++) {
      changed.push(parts[i].slice(3));
      if (/^[RC]/.test(parts[i])) i++;
    }
    const reason = String(c.err).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 12).join(' | ');
    return { ok: false, version, from, changed, why: `commit impossible : ${reason}` };
  }
  return { ok: true, version, from, mentions, commit: c.commit || null, noCommit: !!c.empty,
    ...(versionWarnings.length ? { versionWarnings, versionWarning: versionWarningText(versionWarnings, version) } : {}),
    ...(listed.refused ? { testListRefused: listed.refused } : {}) };
}

/** A delivery without version (Rédaction, media): one commit of what changed. */
export function deliverCommit(cwd, { title = '', run = '' } = {}) {
  const c = commitWork(cwd, `docs: ${String(title || 'delivery').replace(/\s+/g, ' ').slice(0, 90)}\n\nDelivered by the orchestrator (pipeline run ${run}): commit written by the program.`);
  if (!c.ok) return { ok: false, why: `commit impossible : ${String(c.err).split('\n')[0]}` };
  if (c.empty) return { ok: false, why: 'rien à commiter' };
  return { ok: true, commit: c.commit };
}
