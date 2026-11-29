// ============================================================================
// scripts/coverage-map.mjs — per-suite coverage map, finer targeted selection
// ============================================================================
//
// User request (2026-11-26, verbatim): « Je vois qu'il y a 139 tests en cours.
// Est-ce que le developpement qui a été fait a vraiment besoin d'autant ? » —
// « Il reste 90 tests à faire, c'est trop long. Arrête les » — « Puis fait
// affiner ». A 65-line change to scripts/dispatch.mjs selected every suite that
// names dispatch.mjs (139), although most never execute the changed lines.
//
// The map: for each suite, the lines of every repository code file it really
// executed (V8 block coverage, NODE_V8_COVERAGE, children included), with the
// git blob of each file at that time. It is recorded by `regression.mjs
// --coverage-map` (the full run after the fact, while idle), in
// `.regress/coverage-map.json` of the MAIN copy (lanes read the same file).
//
// Refinement (used only where the full run after the fact exists, i.e. under
// the idle-time policy): a suite linked to a changed code file is kept only if
// the map shows it executed one of the changed lines — the lines of the diff,
// translated to the version the map saw. Every doubt keeps the suite, said:
// suite absent from the map or changed since, file never seen executed by it
// (a process stopped by force writes no coverage), map version unknown, lines
// changed since the map, file not code, new file. Never a silent drop: the
// caller lists every dropped suite with its reason.
//
// Known limit: a call added since the map (an unchanged suite that now reaches
// the changed lines through new code) is seen only once the map is refreshed;
// the full run after the fact catches it.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import { writeFileAtomic, withExclusiveLock } from './atomic-file.mjs';

export const MAP_VERSION = 1;
export const MAP_NAME = 'coverage-map.json';
const CODE_RE = /\.(mjs|cjs|js)$/i;
const posix = (p) => String(p).replace(/\\/g, '/');

function git(repo, args, opts = {}) {
  const r = gitSync(['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: r.stdout || '' };
}

/** Git blob id of a content (pure): sha1 of « blob <length>\0<bytes> ». */
export function blobSha(content) {
  const b = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
}

/** Sorted line numbers → flat merged pairs [s1, e1, s2, e2…] (pure). */
export function toPairs(lines) {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out = [];
  for (const n of sorted) {
    if (out.length && out[out.length - 1] === n - 1) out[out.length - 1] = n;
    else out.push(n, n);
  }
  return out;
}

/** True when one of `lines` lies in the flat pairs (pure, binary search). */
export function anyInPairs(pairs, lines) {
  for (const n of lines) {
    let lo = 0, hi = pairs.length / 2 - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (n < pairs[2 * mid]) hi = mid - 1;
      else if (n > pairs[2 * mid + 1]) lo = mid + 1;
      else return true;
    }
  }
  return false;
}

/**
 * Executed lines (1-based) of `source` from V8 block coverage `functions` (pure).
 * V8 ranges nest: the innermost range covering a character gives its count, so
 * ranges are applied outer first. A line is executed when one of its
 * non-blank characters has a count above zero.
 */
export function executedLines(source, functions) {
  const n = source.length;
  const cnt = new Int32Array(n);
  const ranges = [];
  let i = 0;
  for (const fn of functions || []) for (const r of fn.ranges || []) ranges.push([r.startOffset, Math.min(r.endOffset, n), r.count, i++]);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1] || a[3] - b[3]);
  for (const [s, e, c] of ranges) if (e > s) cnt.fill(c, s, e);
  const out = [];
  let line = 1, hit = false;
  for (let k = 0; k < n; k++) {
    const ch = source.charCodeAt(k);
    if (ch === 10) { if (hit) out.push(line); line++; hit = false; continue; }
    if (!hit && ch !== 32 && ch !== 9 && ch !== 13 && cnt[k] > 0) hit = true;
  }
  if (hit) out.push(line);
  return out;
}

/** Repository-relative code file a coverage URL stands for (pure): inside `root`, else a copy whose path ends with a repository path of two segments or more. */
export function urlToRepoFile(url, root, files, byBase) {
  if (!String(url).startsWith('file:')) return null;
  let abs;
  try { abs = posix(fileURLToPath(url)); } catch { return null; }
  const r = posix(path.resolve(root)).replace(/\/$/, '');
  const lower = abs.toLowerCase();
  if (lower.startsWith(`${r.toLowerCase()}/`)) {
    const rel = abs.slice(r.length + 1);
    return files.has(rel) ? rel : null;
  }
  let best = null;
  for (const p of byBase.get(path.posix.basename(abs)) || []) {
    if (p.includes('/') && lower.endsWith(`/${p.toLowerCase()}`) && (!best || p.length > best.length)) best = p;
  }
  return best;
}

/**
 * Executed lines per repository code file, from a NODE_V8_COVERAGE directory
 * (one JSON per node process; union across processes). Sources are read in `root`.
 * → Map<file, number[]>
 */
export function collectCoverage(dir, root, files) {
  const set = new Set([...files].map(posix).filter(f => CODE_RE.test(f)));
  const byBase = new Map();
  for (const f of set) { const b = path.posix.basename(f); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const perFile = new Map();
  const sources = new Map();
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return perFile; }
  for (const name of names) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    for (const s of j.result || []) {
      const rel = urlToRepoFile(s.url, root, set, byBase);
      if (!rel) continue;
      if (!sources.has(rel)) { try { sources.set(rel, fs.readFileSync(path.join(root, rel), 'utf8')); } catch { sources.set(rel, null); } }
      const src = sources.get(rel);
      if (src == null) continue;
      const lines = executedLines(src, s.functions);
      if (!perFile.has(rel)) perFile.set(rel, new Set());
      const acc = perFile.get(rel);
      for (const l of lines) acc.add(l);
    }
  }
  return new Map([...perFile].map(([f, s]) => [f, [...s]]));
}

/** Path of the shared map: `.regress/coverage-map.json` of the main copy (a lane shares its git common dir). */
export function mapPath(repo) {
  const r = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const common = r.ok ? r.out.trim() : '';
  const main = common && path.basename(common) === '.git' ? path.dirname(common) : repo;
  return path.join(main, '.regress', MAP_NAME);
}

export function readMap(repo, file = mapPath(repo)) {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    return m && m.version === MAP_VERSION && m.suites && typeof m.suites === 'object' ? m : null;
  } catch { return null; }
}

/**
 * Records suite entries in the shared map (under a lock, atomic write).
 * `entries`: [{suite, suiteBlob, files: Map<file, {blob, lines:number[]}>}]. Blobs
 * absent from the object database are written (`hash-object -w`) so a later diff can read them.
 */
export function recordSuites(repo, entries, { at = new Date().toISOString(), ref = null, file = mapPath(repo) } = {}) {
  if (!entries.length) return 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withExclusiveLock(`${file}.lock`, () => {
    const map = readMap(repo, file) || { version: MAP_VERSION, suites: {} };
    const suites = { ...map.suites };
    for (const e of entries) {
      suites[e.suite] = { at, ...(ref ? { ref } : {}), blob: e.suiteBlob,
        files: Object.fromEntries([...e.files].map(([f, v]) => [f, { blob: v.blob, lines: toPairs(v.lines) }])) };
    }
    writeFileAtomic(file, JSON.stringify({ version: MAP_VERSION, updatedAt: at, suites }));
    return entries.length;
  }, { what: 'carte de couverture' });
}

/**
 * Order in which a `--coverage-map` run plays its suites (2026-11-28): the full run after
 * the fact is stopped before its end almost every time (user back, musician busy), so it
 * starts with what the map lacks — suites absent from it, then suites changed since their
 * entry (`blobOf(suite)` differs), then the oldest entries; alphabetical inside each group.
 * Each interrupted run then extends the map instead of replaying the same first suites. Pure.
 */
export function refreshOrder(map, suites, blobOf) {
  const entries = map?.suites || {};
  const rank = (s) => {
    const e = entries[`scripts/${s}`];
    if (!e) return [0, ''];
    let blob = null; try { blob = blobOf(s); } catch { /* unreadable: treat as changed */ }
    return blob && e.blob === blob ? [2, e.at || ''] : [1, e.at || ''];
  };
  const ranked = suites.map(s => ({ s, r: rank(s) }));
  return ranked.sort((a, b) => a.r[0] - b.r[0] || a.r[1].localeCompare(b.r[1]) || a.s.localeCompare(b.s)).map(x => x.s);
}

/** Age of the map in words, for the texts that say why a refinement did or did not apply (pure). */
export function mapAgeText(map, now = Date.now()) {
  if (!map) return 'carte de couverture absente : aucune suite enregistrée à ce jour (elle se remplit pendant la non-régression complète a posteriori, suite par suite)';
  const n = Object.keys(map.suites || {}).length;
  const at = Date.parse(map.updatedAt || '');
  if (!Number.isFinite(at)) return `carte de couverture : ${n} suite(s), date inconnue`;
  const h = Math.max(0, Math.round((now - at) / 3_600_000));
  return `carte de couverture du ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC (il y a ${h < 48 ? `${h} h` : `${Math.round(h / 24)} j`}), ${n} suite(s)`;
}

// Start of a top-level static import or re-export (never `import(` nor `import.meta`).
const TOP_IMPORT_START_RE = /^(?:import\s*[\w${*'"]|export\s*(?:\*|\{[^}]*\}?)\s*(?:from\b|$|[\w,\s]))/;
const STATEMENT_END_RE = /(?:\bfrom\s*['"][^'"]*['"]|^\s*import\s*['"][^'"]*['"])\s*;?\s*(?:\/\/.*)?$/;
/** 1-based numbers of the lines of top-level import / re-export declarations, multi-line ones included (pure). */
export function importLineSet(text) {
  const lines = String(text).split('\n');
  const out = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!TOP_IMPORT_START_RE.test(lines[i])) continue;
    if (/^export\b/.test(lines[i]) && !/\bfrom\b/.test(lines.slice(i, i + 30).join('\n').split(';')[0])) continue;
    let j = i;
    while (j < lines.length - 1 && !STATEMENT_END_RE.test(lines[j]) && j - i < 50) j++;
    for (let k = i; k <= j; k++) out.add(k + 1);
    i = j;
  }
  return out;
}
/**
 * Touched lines without the top-level import declarations (2026-11-28, measured on
 * p-20261128T125647-4de969: one import added to pipeline-engine.mjs kept 27 suites that ran
 * no other changed line). Every importer « executes » a module's import lines when it loads
 * it; a broken import is seen by any kept suite that loads the module, and by the full run
 * after the fact. Only imports changed: every touched line stays (doubt). Pure.
 */
export function withoutImportLines(touched, oldText) {
  const imports = importLineSet(oldText);
  const body = new Set([...touched].filter(n => !imports.has(n)));
  return body.size ? body : new Set(touched);
}

/** Header line a suite writes to declare that it reads a module's output or a whole file (report, format, schema, registry). */
export const READS_OUTPUT_RE = /^\s*\/\/\s*reads-output-of:\s*(.+?)\s*$/gm;

/** Modules or files a suite declares it reads as a whole (`// reads-output-of: a, b`). Pure. */
export function declaredReaders(src) {
  return [...String(src || '').matchAll(READS_OUTPUT_RE)].flatMap(m => m[1].split(/[,\s]+/)).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
}

/** Writes into the object database the blobs of `absFiles` that are missing there (best effort). */
export function ensureBlobs(repo, absFiles) {
  for (const f of absFiles) {
    let content;
    try { content = fs.readFileSync(f); } catch { continue; }
    if (git(repo, ['cat-file', '-e', blobSha(content)]).ok) continue;
    git(repo, ['hash-object', '-w', '--stdin'], { input: content, encoding: 'utf8' });
  }
}

/** Hunks of a `git diff -U0` (pure): [{oldStart, oldCount, newStart, newCount}]. */
export function parseHunks(diff) {
  const out = [];
  for (const m of String(diff).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    out.push({ oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4] });
  }
  return out;
}

/**
 * Lines of the OLD version a change touches (pure): the replaced or deleted
 * lines, plus — for a pure insertion, or when the touched lines are all blank —
 * the nearest non-blank line above and below (the code around the insertion).
 */
export function touchedOldLines(hunks, oldText) {
  const lines = String(oldText).split('\n');
  const blank = (n) => n < 1 || n > lines.length || !lines[n - 1].trim();
  const out = new Set();
  for (const h of hunks) {
    const own = [];
    for (let k = 0; k < h.oldCount; k++) own.push(h.oldStart + k);
    for (const n of own) out.add(n);
    if (own.every(blank)) {
      const top = h.oldCount ? h.oldStart - 1 : h.oldStart;
      const bottom = h.oldCount ? h.oldStart + h.oldCount : h.oldStart + 1;
      for (let n = top; n >= 1; n--) if (!blank(n)) { out.add(n); break; }
      for (let n = bottom; n <= lines.length; n++) if (!blank(n)) { out.add(n); break; }
    }
  }
  return out;
}

/**
 * Translates lines of version B into version A through the hunks of `diff A B`
 * (pure). A line inside a hunk did not exist in A: it is counted in `unknown`.
 */
export function translateLines(lines, hunks) {
  const mapped = new Set();
  let unknown = 0;
  for (const L of lines) {
    let delta = 0, inside = false;
    for (const h of hunks) {
      const newEnd = h.newStart + h.newCount - 1;
      if (h.newCount > 0 && L >= h.newStart && L <= newEnd) { inside = true; break; }
      if (h.newCount > 0 ? newEnd < L : h.newStart < L) delta += h.newCount - h.oldCount;
    }
    if (inside) unknown++;
    else mapped.add(L - delta);
  }
  return { mapped, unknown };
}

/**
 * Refines a selection with the map.
 * `links`: Map<test path, Set<changed file>> — the changed files that linked each
 * test; `keep`: tests kept whatever the map says (modified, base, readers…).
 * Only tests whose every link is a precise « does not execute the changed lines »
 * are dropped.
 * → {used, map: {at}, kept: Set, dropped: [{test, reason}], files: [{file, precise, why}]}
 */
export function refineLinks({ repo, since, links, keep = new Set(), map = readMap(repo) }) {
  const files = [...new Set([...links.values()].flatMap(s => [...s]))].sort();
  if (!map) {
    return { used: false, kept: new Set(links.keys()), dropped: [], map: null,
      ageText: mapAgeText(null), files: files.map(f => ({ file: f, precise: false, why: mapAgeText(null) })) };
  }
  const blobCache = new Map();
  const currentBlob = (t) => {
    if (!blobCache.has(t)) { try { blobCache.set(t, blobSha(fs.readFileSync(path.join(repo, t)))); } catch { blobCache.set(t, null); } }
    return blobCache.get(t);
  };
  const diffCache = new Map();
  const hunksBetween = (a, b) => {
    const k = `${a}..${b}`;
    if (!diffCache.has(k)) {
      const ok = git(repo, ['cat-file', '-e', a]).ok;
      diffCache.set(k, ok ? parseHunks(git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', a, b]).out) : null);
    }
    return diffCache.get(k);
  };
  // Per changed file: its since-version blob and the lines of that version the change touches.
  const perFile = new Map();
  const fileInfo = [];
  for (const f of files) {
    if (!CODE_RE.test(f)) { fileInfo.push({ file: f, precise: false, why: 'pas un fichier de code exécuté par node' }); continue; }
    const sinceBlob = git(repo, ['rev-parse', '--verify', '--quiet', `${since}:${f}`]).out.trim();
    if (!sinceBlob) { fileInfo.push({ file: f, precise: false, why: `nouveau fichier (absent de ${since})` }); continue; }
    const old = git(repo, ['cat-file', 'blob', sinceBlob]).out;
    const all = touchedOldLines(parseHunks(git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', since, '--', f]).out), old);
    const touched = withoutImportLines(all, old);
    perFile.set(f, { sinceBlob, touched });
    fileInfo.push({ file: f, precise: true, why: `${touched.size} ligne(s) de ${since} touchée(s)${touched.size < all.size ? ` (hors ${all.size - touched.size} ligne(s) d’import)` : ''}` });
  }
  const kept = new Set();
  const dropped = [];
  for (const [t, srcs] of links) {
    if (keep.has(t)) { kept.add(t); continue; }
    const entry = map.suites[t];
    let keepWhy = null;
    const notRun = [];
    for (const f of srcs) {
      const pf = perFile.get(f);
      if (!pf) { keepWhy = `${f} : finesse impossible`; break; }
      if (!entry) { keepWhy = 'suite absente de la carte'; break; }
      if (entry.blob !== currentBlob(t)) { keepWhy = 'suite modifiée depuis la carte'; break; }
      const fe = entry.files?.[f];
      if (!fe) { keepWhy = `aucune exécution de ${f} relevée (processus arrêté de force, ou simple mention)`; break; }
      let lines = pf.touched;
      if (fe.blob !== pf.sinceBlob) {
        const h = hunksBetween(fe.blob, pf.sinceBlob);
        if (!h) { keepWhy = `version de ${f} vue par la carte introuvable`; break; }
        const tr = translateLines(pf.touched, h);
        if (tr.unknown) { keepWhy = `lignes de ${f} modifiées depuis la carte`; break; }
        lines = tr.mapped;
      }
      if (anyInPairs(fe.lines, lines)) { keepWhy = `exécute les lignes modifiées de ${f}`; break; }
      notRun.push(f);
    }
    if (keepWhy) kept.add(t);
    else dropped.push({ test: t, reason: `n’exécute aucune ligne modifiée de ${notRun.join(', ')} (carte de couverture du ${String(entry.at).slice(0, 10)})` });
  }
  return { used: true, map: { at: map.updatedAt || null }, ageText: mapAgeText(map), kept, dropped, files: fileInfo };
}

/** Console lines of a refinement (never silent). */
export function refineLines(r, before) {
  if (!r) return [];
  const head = r.used
    ? `   Finesse (${r.ageText || `carte de couverture${r.map?.at ? ` du ${String(r.map.at).slice(0, 10)}` : ''}`}) : ${before - r.dropped.length} suite(s) retenue(s) sur ${before}, ${r.dropped.length} écartée(s) — laissée(s) à la non-régression complète a posteriori`
    : `   Finesse : non appliquée — ${r.files[0]?.why || 'carte de couverture absente'} ; sélection habituelle`;
  return [head, ...r.files.filter(f => !f.precise).map(f => `     ${f.file} — sans finesse : ${f.why} (sélection habituelle pour ce fichier)`)];
}
