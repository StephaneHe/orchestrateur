#!/usr/bin/env node
// ============================================================================
// scripts/test-catalog.mjs — the list of a project's non-regression tests,
// each with the feature it protects (0.181.0)
// ============================================================================
// User request (2026-11-15, verbatim): « Fable 5.2 a fait une liste des tests de
// non regression de orchestrateur et en a enlevé certains. Je veux une liste des
// tests de non regressions qui contient une description de la fonctionalité
// testée. Fais en une page web temporaire. En parallèle, chaque projet doit avoir
// cette liste disponible quelque part »
//
// - discoverTests: this orchestrator (suites scripts/_test_*.mjs, HTTP and
//   browser journeys, Android JVM tests) or any project (test files by name or
//   by declared test cases, tracked by git).
// - Description, never invented: CLAUDE.md section citing the test > header of
//   the test file > request of docs/USER_REQUIREMENTS.md > test case names >
//   « à décrire ».
// - docs/TESTS.md (TEST_LIST_FILE) is deterministic (no date, no result): it
//   only changes when the tests change. Kept up to date at every delivery:
//   deliverRelease (code-delivery.mjs), lane release (lanes.mjs), end of an
//   ordinary turn that moved HEAD (dispatch.mjs, armTurnRefresh).
//
// CLI:
//   node scripts/test-catalog.mjs write <dir> [--commit] [--name <p>]
//   node scripts/test-catalog.mjs page  <dir> --out <file.md> [--html <file.html>]
//   node scripts/test-catalog.mjs fleet [--config <config.json>] [--commit] [--dry-run] [--skip a,b]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TEST_LIST_FILE = 'docs/TESTS.md';
export const TO_DESCRIBE = 'à décrire';
const MAX_FILES = 3000;
const CODE_EXT = /\.(m?[jt]sx?|cjs|py|kt|kts|java|go|cs|rs|dart|swift|rb|php)$/i;
const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|out|\.venv|venv|__pycache__|\.gradle|fixtures?|__snapshots__|__fixtures__|testdata|\.git)(\/|$)/i;

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

const read = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch { return null; } };
const unescape = (s) => String(s).replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, ' ');
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const t = oneLine(s); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t; };

// ---------- header of a test file --------------------------------------------

const NOISE = /^(={3,}|-{3,}|\*{3,}|#{3,}|eslint|@ts-|@vitest|@jest|prettier|istanbul|noinspection|SPDX|Copyright|-\*- coding)/i;

/** First meaningful comment of a test file → {title, body} | null (pure). */
export function headerOf(text, file = '') {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  let i = 0;
  if (lines[0]?.startsWith('#!')) i++;
  const py = /\.py$/i.test(file);
  const out = [];
  const skipBlank = () => { while (i < lines.length && !lines[i].trim()) i++; };
  skipBlank();
  if (py) {
    while (i < lines.length && /^\s*#/.test(lines[i])) out.push(lines[i++].replace(/^\s*#+\s?/, ''));
    skipBlank();
    const m = /^\s*[rRuU]?("""|''')([\s\S]*?)\1/.exec(lines.slice(i).join('\n'));
    if (!out.some(l => l.trim() && !NOISE.test(l.trim())) && m) out.splice(0, out.length, ...m[2].split('\n'));
  } else {
    const grab = (from) => {
      const acc = []; let j = from;
      if (/^\s*\/\*/.test(lines[j] || '')) {
        for (; j < lines.length; j++) {
          acc.push(lines[j].replace(/^\s*\/\*+\s?/, '').replace(/\*+\/\s*$/, '').replace(/^\s*\*\s?/, ''));
          if (/\*\//.test(lines[j])) break;
        }
      } else while (j < lines.length && /^\s*\/\//.test(lines[j])) acc.push(lines[j++].replace(/^\s*\/\/+\s?/, ''));
      return acc;
    };
    out.push(...grab(i));
    if (!out.some(l => l.trim() && !NOISE.test(l.trim()))) {
      // Kotlin / Java / C#: the doc comment sits after package and imports.
      for (let j = i; j < Math.min(lines.length, 120); j++) {
        if (/^\s*\/\*\*/.test(lines[j])) { out.splice(0, out.length, ...grab(j)); break; }
        if (/^\s*(class|object|internal|public|describe|test|it)\b/.test(lines[j])) break;
      }
    }
  }
  const kept = out.map(l => l.replace(/\s+$/, '')).filter(l => !NOISE.test(l.trim()));
  const paras = kept.join('\n').split(/\n\s*\n/).map(p => oneLine(p)).filter(Boolean);
  if (!paras.length) return null;
  let title = paras[0];
  // « scripts/_test_x.mjs — what it protects (0.31.0) » → « what it protects (0.31.0) »
  const base = path.basename(file);
  if (base && title.includes(base)) title = title.slice(title.indexOf(base) + base.length).replace(/^[\s:—–-]+/, '');
  title = title.replace(/^Test\s+[\d.A-Za-z+ ]+\s*[—–-]\s*/, (m) => m.length < 30 ? '' : m);
  if (!title) title = paras[1] || '';
  return title ? { title: clip(title, 240), body: clip(paras.slice(1).join(' '), 600) } : null;
}

/** Names of the test cases declared in a test file (pure). */
export function caseNamesOf(text, file = '') {
  const src = String(text || '');
  const names = [];
  const add = (s) => { const t = oneLine(unescape(s)); if (t && !names.includes(t)) names.push(t); };
  if (/\.py$/i.test(file)) for (const m of src.matchAll(/^\s*(?:async\s+)?def\s+(test_\w+)/gm)) add(m[1].replace(/^test_/, '').replace(/_/g, ' '));
  else if (/\.go$/i.test(file)) for (const m of src.matchAll(/^func\s+(Test\w+)\s*\(/gm)) add(m[1]);
  else if (/\.(kt|kts|java|cs)$/i.test(file)) {
    for (const m of src.matchAll(/fun\s+`([^`]+)`\s*\(/g)) add(m[1]);
    for (const m of src.matchAll(/(?:@Test|\[(?:Fact|Test|TestMethod|Theory)\])[\s\S]{0,120}?(?:fun|void|Task|async\s+Task)\s+(\w+)\s*\(/g)) add(m[1]);
  } else for (const m of src.matchAll(/(?:^|[\s;(])(?:test|it|describe|suite)(?:\.(?:only|skip|each\([^)]*\)))?\(\s*(['"`])((?:(?!\1)[^\\]|\\.){2,200}?)\1/g)) add(m[2]);
  return names;
}

const TEST_NAME = /(^|\/)(test_[^/]+\.py|[^/]+_test\.(py|go)|[^/]+\.(test|spec)\.[^/]+|[^/]+Tests?\.(kt|java|cs)|_test_[^/]+\.mjs)$/i;
const TEST_DIR = /(^|\/)(tests?|__tests__|spec|src\/test|src\/androidTest|src\/commonTest|src\/jvmTest)\//i;

/** Is this tracked file a test file? (pure apart from reading it when needed) */
export function isTestFile(rel, text) {
  if (!CODE_EXT.test(rel) || SKIP_DIR.test(rel)) return false;
  if (TEST_NAME.test(rel)) return true;
  if (!TEST_DIR.test(rel)) return false;
  return caseNamesOf(text ?? '', rel).length > 0;
}

// ---------- sources of descriptions ------------------------------------------

/** Rows of docs/USER_REQUIREMENTS.md → [{line, date, request, version, refs: [token]}] (pure). */
export function parseRegistry(text) {
  const rows = [];
  String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach((l, n) => {
    if (!/^\s*\|/.test(l) || /^\s*\|\s*:?-{2,}/.test(l)) return;
    const cells = l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
    if (cells.length < 3 || /^date$/i.test(cells[0])) return;
    const refs = [];
    for (const c of cells.slice(2)) for (const m of c.matchAll(/`([^`]+)`/g)) refs.push(m[1].trim());
    if (!refs.length) return;
    rows.push({ line: n + 1, date: cells[0], request: cells[1], version: cells[cells.length - 1], refs });
  });
  return rows;
}

/**
 * `## ` heading of CLAUDE.md under which each file name is cited (pure).
 * A citation on a « Recette » line (the tests that protect the section) wins
 * over a mere mention; otherwise the first mention.
 */
export function claudeHeadings(text, names) {
  const want = new Set(names);
  const recipe = new Map(), any = new Map();
  let heading = null, inRecipe = false;
  for (const l of String(text || '').split(/\r?\n/)) {
    const h = /^#{2,3}\s+(.+?)\s*$/.exec(l);
    if (h) { heading = h[1].replace(/[`*]/g, ''); inRecipe = false; continue; }
    if (!heading) continue;
    // A « Recette(s) : » item may wrap over the following indented lines.
    if (/^\s*-\s/.test(l) || !l.trim()) inRecipe = false;
    if (/Recettes?\b|Vérifier\s*:/.test(l)) inRecipe = true;
    for (const m of l.matchAll(/[\w.@-]+\.(?:m?[jt]sx?|cjs|py|kt|java|go|cs)/g)) {
      if (!want.has(m[0])) continue;
      if (inRecipe && !recipe.has(m[0])) recipe.set(m[0], heading);
      if (!any.has(m[0])) any.set(m[0], heading);
    }
  }
  return new Map([...any, ...recipe]);
}

// ---------- discovery --------------------------------------------------------

const isOrchestrator = (root) => fs.existsSync(path.join(root, 'scripts', 'regression.mjs')) && fs.existsSync(path.join(root, 'scripts', '_regression_browser.mjs'));

/** HTTP or browser journeys declared in the stage script → [{id, label}] (pure). */
export function journeysOf(src, stage) {
  const q = `'((?:[^'\\\\]|\\\\.)*)'`;
  const found = [];
  const seen = new Set();
  const push = (id, label) => { if (!seen.has(id)) { seen.add(id); found.push({ id, label: oneLine(unescape(label)) }); } };
  if (stage === 'http') for (const m of src.matchAll(new RegExp(`check\\(S, '([a-z0-9-]+)', ${q}`, 'g'))) push(m[1], m[2]);
  else {
    for (const m of src.matchAll(new RegExp(`check\\(B, '([a-z0-9-]+)', ${q}`, 'g'))) push(m[1], m[2]);
    for (const m of src.matchAll(new RegExp(`\\bpv\\('([a-z0-9-]+)', ${q}`, 'g'))) push(`projets-${m[1]}`, `Projets · ${m[2]}`);
    for (const m of src.matchAll(new RegExp(`\\bv031\\('([a-z0-9-]+)', ${q}`, 'g'))) push(m[1], m[2]);
  }
  return found;
}

function trackedFiles(root) {
  const r = git(root, ['ls-files', '-z']);
  if (!r.ok) return null;
  return r.out.split('\0').filter(Boolean);
}

/** Generic test files of a project → [{file, text}] (tracked by git). */
function genericTestFiles(root, files, { under = null } = {}) {
  const out = [];
  for (const rel of files) {
    if (out.length >= MAX_FILES) break;
    if (under && !rel.startsWith(under)) continue;
    if (!CODE_EXT.test(rel) || SKIP_DIR.test(rel)) continue;
    if (!TEST_NAME.test(rel) && !TEST_DIR.test(rel)) continue;
    const text = read(path.join(root, rel));
    if (text == null || !isTestFile(rel, text)) continue;
    out.push({ file: rel, text });
  }
  return out;
}

/**
 * The tests of a project, grouped → { kind, groups: [{key, title, note?, tests: [{stage, id, name, file?, label?, header?, cases?, excluded?}]}] }
 */
export function discoverTests(root) {
  const files = trackedFiles(root);
  if (isOrchestrator(root)) {
    const regSrc = read(path.join(root, 'scripts', 'regression.mjs')) || '';
    const excluded = {};
    for (const m of regSrc.matchAll(/'(_test_[\w.-]+\.mjs)':\s*'([^']+)'/g)) excluded[m[1]] = m[2];
    const suites = fs.readdirSync(path.join(root, 'scripts')).filter(f => /^_test_.*\.mjs$/.test(f)).sort().map(f => {
      const text = read(path.join(root, 'scripts', f)) || '';
      return { stage: 'suite', id: `suite:${f}`, name: f, file: `scripts/${f}`, header: headerOf(text, f), cases: caseNamesOf(text, f), ...(excluded[f] ? { excluded: excluded[f] } : {}) };
    });
    const http = journeysOf(regSrc, 'http').map(j => ({ stage: 'http', id: `http:${j.id}`, name: j.id, label: j.label }));
    const nav = journeysOf(read(path.join(root, 'scripts', '_regression_browser.mjs')) || '', 'nav').map(j => ({ stage: 'navigateur', id: `navigateur:${j.id}`, name: j.id, label: j.label }));
    const jvm = files ? genericTestFiles(root, files, { under: 'android/' }).map(t => ({ stage: 'jvm', id: `file:${t.file}`, name: path.basename(t.file), file: t.file, header: headerOf(t.text, t.file), cases: caseNamesOf(t.text, t.file) })) : [];
    return { kind: 'orchestrator', groups: [
      { key: 'suite', title: 'Suites (`scripts/_test_*.mjs`)', tests: suites },
      { key: 'http', title: 'Parcours HTTP (instance de test isolée, `scripts/regression.mjs`)', tests: http },
      { key: 'navigateur', title: 'Parcours navigateur (Edge headless, `scripts/_regression_browser.mjs`)', tests: nav },
      ...(jvm.length ? [{ key: 'jvm', title: 'Tests JVM de l’app Android (`android/`, hors non-régression du serveur)', tests: jvm }] : []),
    ].filter(g => g.tests.length) };
  }
  if (!files) return { kind: 'generic', groups: [] };
  const tests = genericTestFiles(root, files).map(t => ({ stage: 'file', id: `file:${t.file}`, name: path.basename(t.file), file: t.file, header: headerOf(t.text, t.file), cases: caseNamesOf(t.text, t.file) }));
  const byDir = new Map();
  for (const t of tests) {
    const d = path.posix.dirname(t.file);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(t);
  }
  const groups = [...byDir.keys()].sort().map(d => ({ key: d, title: `\`${d === '.' ? '(racine)' : d}/\``, tests: byDir.get(d) }));
  return { kind: 'generic', groups };
}

// ---------- catalogue --------------------------------------------------------

/** Registry rows that reference a test (pure). */
function requirementsOf(t, rows) {
  const keys = t.stage === 'suite' ? [`suite:${t.name}`]
    : t.stage === 'http' ? [`http:${t.name}`]
      : t.stage === 'navigateur' ? [`nav:${t.name}`]
        : [t.file, t.name, `suite:${t.name}`];
  return rows.filter(r => r.refs.some(ref => keys.includes(ref) || (t.file && ref.endsWith(`/${t.name}`))));
}

/** The feature a test protects, and where that sentence comes from (pure). */
export function describeTest(t, { heading = null, reqs = [] } = {}) {
  if (t.label) return { description: t.label, source: 'libellé du parcours' };
  if (heading) return { description: heading, source: 'CLAUDE.md', ...(t.header?.title ? { detail: t.header.title } : {}) };
  if (t.header?.title) return { description: t.header.title, source: 'en-tête du test' };
  if (reqs.length) return { description: `« ${clip(reqs[0].request.replace(/^«\s*|\s*»$/g, ''), 220)} »`, source: 'registre des exigences' };
  if (t.cases?.length) return { description: `Cas vérifiés : ${clip(t.cases.slice(0, 8).join(' ; '), 300)}${t.cases.length > 8 ? ` (+${t.cases.length - 8})` : ''}`, source: 'noms des cas de test' };
  return { description: TO_DESCRIBE, source: null };
}

/** Latest known result of each test id, from <root>/.regress/report-*.json → Map(id → {status, at, detail, report}). */
export function latestResults(root) {
  const dir = path.join(root, '.regress');
  const last = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^report-.*\.json$/.test(f)); } catch { return last; }
  for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const at = Date.parse(r.at) || 0;
    for (const x of r.results || []) {
      if (!x || !x.stage) continue;
      const id = typeof x.id === 'string' && x.id.startsWith(`${x.stage}:`) ? x.id : `${x.stage}:${x.name}`;
      const cur = last.get(id);
      if (!cur || cur.at < at) last.set(id, { status: x.status, at, detail: oneLine(x.detail || '').slice(0, 160), report: f });
    }
  }
  return last;
}

/** Everything the list shows → { project, kind, groups: [{title, tests: [{…, description, source, reqs}]}], count, toDescribe } */
export function buildCatalog(root, { name = path.basename(root), results = null } = {}) {
  const found = discoverTests(root);
  const rows = parseRegistry(read(path.join(root, 'docs', 'USER_REQUIREMENTS.md')) || '');
  const all = found.groups.flatMap(g => g.tests);
  const headings = claudeHeadings(read(path.join(root, 'CLAUDE.md')) || '', all.filter(t => t.file).map(t => t.name));
  const groups = found.groups.map(g => ({ ...g, tests: g.tests.map(t => {
    const reqs = requirementsOf(t, rows);
    const d = describeTest(t, { heading: headings.get(t.name) || null, reqs });
    return { ...t, ...d, reqs, ...(results ? { result: results.get(t.id) || null } : {}) };
  }) }));
  const tests = groups.flatMap(g => g.tests);
  return { project: name, kind: found.kind, groups, count: tests.length, toDescribe: tests.filter(t => t.description === TO_DESCRIBE).length };
}

// ---------- rendering --------------------------------------------------------

const cell = (s) => oneLine(s).replace(/\|/g, '/');
const STATUS = { OK: '✅ vert', KO: '❌ rouge', NA: '— non applicable' };
const fmtDate = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '');

function reqText(reqs) {
  if (!reqs.length) return '—';
  return reqs.slice(0, 3).map(r => `ligne ${r.line} (${cell(r.date)}, v${cell(r.version).replace(/^v/, '')}) : « ${cell(clip(r.request.replace(/^«\s*|\s*»$/g, ''), 160))} »`).join(' ; ') + (reqs.length > 3 ? ` ; +${reqs.length - 3}` : '');
}

/**
 * Markdown of the list. Without `results` it is deterministic (docs/TESTS.md).
 * extra: { intro?: string, removed?: [{name, why, at?}], pending?: [{name, why}] }
 */
export function renderMarkdown(cat, { results = false, extra = {} } = {}) {
  const L = [];
  L.push(`# Tests de non-régression — ${cat.project}`, '');
  L.push(extra.intro || `Liste générée par l’orchestrateur (\`scripts/test-catalog.mjs\`), tenue à jour à chaque livraison : ne pas l’éditer à la main. Chaque ligne dit la fonctionnalité que le test protège. Source de la description : section de CLAUDE.md qui cite le test, en-tête du fichier de test, demande du registre \`docs/USER_REQUIREMENTS.md\`, ou noms des cas de test ; « ${TO_DESCRIBE} » quand rien de cela n’existe (rien n’est inventé).`, '');
  const parts = cat.groups.map(g => `${g.tests.length} ${g.key === 'suite' ? 'suites' : g.key === 'http' ? 'parcours HTTP' : g.key === 'navigateur' ? 'parcours navigateur' : g.key === 'jvm' ? 'tests JVM Android' : `dans ${g.title.replace(/`/g, '')}`}`);
  L.push(`**${cat.count} tests**${parts.length > 1 ? ` : ${parts.join(', ')}` : ''}. À décrire : ${cat.toDescribe}.`, '');
  if (!cat.count) L.push('Aucun test trouvé dans le dépôt.', '');
  for (const g of cat.groups) {
    L.push(`## ${g.title}`, '');
    L.push(results ? '| Test | Fonctionnalité protégée | Exigence (registre) | Dernier résultat |' : '| Test | Fonctionnalité protégée | Exigence (registre) |');
    L.push(results ? '|---|---|---|---|' : '|---|---|---|');
    for (const t of g.tests) {
      const name = t.file && g.key !== 'suite' && g.key !== 'jvm' ? t.file : t.name;
      const desc = cell(t.description) + (t.detail ? ` — ${cell(clip(t.detail, 200))}` : '') + (t.excluded ? ` **(exclue de la non-régression : ${cell(t.excluded)})**` : '');
      const res = t.result ? `${STATUS[t.result.status] || cell(t.result.status)} — ${fmtDate(t.result.at)}` : 'aucun résultat enregistré';
      L.push(`| \`${cell(name)}\` | ${desc} | ${reqText(t.reqs)} |${results ? ` ${res} |` : ''}`);
    }
    L.push('');
  }
  if (extra.removed?.length) {
    L.push('## Tests retirés', '');
    L.push('| Test | Ce qu’il vérifiait | Retiré | Raison |', '|---|---|---|---|');
    for (const r of extra.removed) L.push(`| \`${cell(r.name)}\` | ${cell(r.what || '—')} | ${cell(r.at || '')} | ${cell(r.why)} |`);
    L.push('');
  }
  if (extra.pending?.length) {
    L.push('## En attente de votre décision', '');
    L.push('| Test | Ce qu’il vérifie | Pourquoi il est discuté |', '|---|---|---|');
    for (const r of extra.pending) L.push(`| \`${cell(r.name)}\` | ${cell(r.what || '—')} | ${cell(r.why)} |`);
    L.push('');
  }
  return L.join('\n');
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Self-contained HTML page of the list (filter box, status colours), for a browser. */
export function renderHtml(cat, { extra = {}, generatedAt = '' } = {}) {
  const md = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const rows = (g) => g.tests.map(t => {
    const st = t.result?.status || '';
    const res = t.result ? `${STATUS[st] || esc(st)}<br><small>${esc(fmtDate(t.result.at))}</small>` : '<small>aucun</small>';
    const reqs = t.reqs.length ? t.reqs.map(r => `<div class="req">ligne ${r.line} · ${esc(r.date)} · v${esc(String(r.version).replace(/^v/, ''))}<br>« ${esc(clip(r.request.replace(/^«\s*|\s*»$/g, ''), 260))} »</div>`).join('') : '—';
    return `<tr data-st="${esc(st)}"><td><code>${esc(t.name)}</code></td><td>${md(t.description)}${t.detail ? `<br><small>${esc(t.detail)}</small>` : ''}${t.excluded ? ` <strong>(exclue : ${esc(t.excluded)})</strong>` : ''}${t.source ? `<br><small class="src">source : ${esc(t.source)}</small>` : ''}</td><td>${reqs}</td><td class="st">${res}</td></tr>`;
  }).join('');
  const table = (head, body) => `<div class="wrap"><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const sections = cat.groups.map(g => `<h2>${md(g.title)} <small>(${g.tests.length})</small></h2>${table(['Test', 'Fonctionnalité protégée', 'Exigence (registre)', 'Dernier résultat'], rows(g))}`).join('');
  const removed = extra.removed?.length ? `<h2>Tests retirés</h2>${table(['Test', 'Ce qu’il vérifiait', 'Retiré', 'Raison'], extra.removed.map(r => `<tr><td><code>${esc(r.name)}</code></td><td>${md(r.what || '—')}</td><td>${esc(r.at || '')}</td><td>${md(r.why)}</td></tr>`).join(''))}` : '';
  const pending = extra.pending?.length ? `<h2>En attente de votre décision</h2>${table(['Test', 'Ce qu’il vérifie', 'Pourquoi il est discuté'], extra.pending.map(r => `<tr><td><code>${esc(r.name)}</code></td><td>${md(r.what || '—')}</td><td>${md(r.why)}</td></tr>`).join(''))}` : '';
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tests de non-régression — ${esc(cat.project)}</title><style>
body{font:15px/1.45 system-ui,sans-serif;margin:0;padding:12px;background:#111;color:#eee}h1{font-size:1.3rem}h2{font-size:1.1rem;margin-top:1.6em}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid #333;padding:6px;vertical-align:top;text-align:left}th{background:#222;position:sticky;top:0}
code{color:#ffcf70;word-break:break-all}small{color:#999}.req{font-size:.85em;margin-bottom:4px}tr[data-st=KO] .st{color:#ff6b6b}tr[data-st=OK] .st{color:#7dd87d}
input{width:100%;padding:8px;font-size:1rem;background:#222;color:#eee;border:1px solid #444;box-sizing:border-box}@media(max-width:700px){td,th{font-size:.85rem}}
</style></head><body><h1>Tests de non-régression — ${esc(cat.project)}</h1>
<p>${md(extra.intro || '')}</p><p><strong>${cat.count} tests</strong> · à décrire : ${cat.toDescribe}${generatedAt ? ` · page générée le ${esc(generatedAt)}` : ''}</p>
<input id="q" type="search" placeholder="Filtrer (nom, fonctionnalité, demande…)" aria-label="Filtrer les tests">
${removed}${pending}${sections}
<script>document.getElementById('q').addEventListener('input',e=>{const q=e.target.value.toLowerCase();for(const tr of document.querySelectorAll('tbody tr'))tr.hidden=q&&!tr.textContent.toLowerCase().includes(q)})</script>
</body></html>`;
}

// ---------- keeping docs/TESTS.md up to date -----------------------------------

/** Does this project have any test? (cheap enough for a delivery) */
export const hasTests = (root) => buildCatalog(root).count > 0;

/**
 * Rewrites <root>/docs/TESTS.md when it differs from the tests on disk.
 * create: write it even when absent (initial generation, end-of-turn hook);
 * otherwise only an existing list is refreshed (delivery paths, fixtures untouched).
 * → { changed, file, count, toDescribe } | { skipped: reason }
 */
export function refreshTestList(root, { create = false, name } = {}) {
  try {
    if (process.env.ORCH_TEST_LIST === '0') return { skipped: 'ORCH_TEST_LIST=0' };
    // A test root (fixtures, clones of real projects) never gets a list written, unless asked.
    if (process.env.DISPATCH_ROOT_FOR_TESTS && process.env.ORCH_TEST_LIST !== '1') return { skipped: 'racine de test' };
    const file = path.join(root, TEST_LIST_FILE);
    const exists = fs.existsSync(file);
    if (!exists && !create) return { skipped: 'liste absente (création seulement à la première génération)' };
    const cat = buildCatalog(root, { name: projectNameOf(root) }); // the folder name: same text from every caller
    if (!cat.count && !exists) return { skipped: 'aucun test' };
    const md = renderMarkdown(cat) + '\n';
    if (exists && read(file) === md) return { changed: false, file: TEST_LIST_FILE, count: cat.count, toDescribe: cat.toDescribe };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, md);
    return { changed: true, file: TEST_LIST_FILE, count: cat.count, toDescribe: cat.toDescribe };
  } catch (e) {
    return { skipped: `erreur : ${e.message}` };
  }
}

/** Project name shown in the list: the folder's name (a lane worktree is named after its project). */
function projectNameOf(root) {
  const m = /[\\/]lanes[\\/]([^\\/]+)[\\/]\d+[\\/]?$/.exec(root);
  return m ? m[1] : path.basename(path.resolve(root));
}

/** Commits docs/TESTS.md alone (hooks run, never --no-verify). → { ok, commit?, err? } */
export function commitTestList(root, message = 'docs(tests): refresh the list of non-regression tests') {
  const add = git(root, ['add', '--', TEST_LIST_FILE]);
  if (!add.ok) return { ok: false, err: add.err };
  if (git(root, ['diff', '--cached', '--quiet', '--', TEST_LIST_FILE]).ok) return { ok: true, empty: true };
  const id = git(root, ['config', 'user.email']).out ? [] : ['-c', 'user.name=orchestrateur', '-c', 'user.email=orchestrateur@localhost'];
  const c = git(root, [...id, 'commit', '-q', '-m', `${message}\n\nGenerated by the orchestrator (scripts/test-catalog.mjs).`, '--', TEST_LIST_FILE]);
  if (!c.ok) return { ok: false, err: c.err || c.out };
  return { ok: true, commit: git(root, ['rev-parse', '--short', 'HEAD']).out };
}

/**
 * End of an ordinary turn (dispatch.mjs): if the turn moved HEAD (a delivery
 * outside the program's Livrer), refresh docs/TESTS.md and commit it alone.
 * Returns the function to call at exit (test roots: see refreshTestList).
 */
export function armTurnRefresh(cwd, { create = true, log = () => {} } = {}) {
  const start = git(cwd, ['rev-parse', 'HEAD']);
  if (!start.ok) return () => null;
  let done = false;
  return () => {
    if (done) return null;
    done = true;
    try {
      const head = git(cwd, ['rev-parse', 'HEAD']).out;
      if (!head || head === start.out) return null;
      if (git(cwd, ['status', '--porcelain', '--', TEST_LIST_FILE]).out) return null; // someone is editing it
      const r = refreshTestList(cwd, { create });
      if (!r.changed) return r;
      const c = commitTestList(cwd);
      log(c.ok ? `liste des tests mise à jour (${r.count} tests, ${TEST_LIST_FILE}${c.commit ? `, commit ${c.commit}` : ''})` : `liste des tests écrite mais non commitée : ${String(c.err).split('\n')[0]}`);
      return { ...r, commit: c };
    } catch (e) { log(`liste des tests : ${e.message}`); return null; }
  };
}

// ---------- CLI --------------------------------------------------------------

function flag(argv, name) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'write') {
    const dir = path.resolve(argv[1] || '.');
    const r = refreshTestList(dir, { create: true, name: flag(argv, '--name') });
    console.log(JSON.stringify(r));
    if (r.changed && argv.includes('--commit')) console.log(JSON.stringify(commitTestList(dir)));
    return r.skipped && !/aucun test/.test(r.skipped) ? 1 : 0;
  }
  if (cmd === 'page') {
    const dir = path.resolve(argv[1] || '.');
    const extraFile = flag(argv, '--extra');
    const extra = extraFile ? JSON.parse(fs.readFileSync(extraFile, 'utf8')) : {};
    const cat = buildCatalog(dir, { name: flag(argv, '--name'), results: latestResults(dir) });
    const out = flag(argv, '--out');
    if (out) fs.writeFileSync(out, renderMarkdown(cat, { results: true, extra }) + '\n');
    const html = flag(argv, '--html');
    if (html) fs.writeFileSync(html, renderHtml(cat, { extra, generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') }));
    console.log(JSON.stringify({ count: cat.count, toDescribe: cat.toDescribe, out, html }));
    return 0;
  }
  if (cmd === 'fleet') {
    const cfgFile = flag(argv, '--config') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const skip = new Set(String(flag(argv, '--skip') || '').split(',').filter(Boolean));
    const report = [];
    for (const p of cfg.projects || []) {
      if (skip.has(p.name) || !p.path || !fs.existsSync(p.path)) { report.push({ project: p.name, skipped: skip.has(p.name) ? 'ignoré (--skip)' : 'dossier absent' }); continue; }
      if (argv.includes('--dry-run')) { const c = buildCatalog(p.path, { name: p.name }); report.push({ project: p.name, count: c.count, toDescribe: c.toDescribe }); continue; }
      const r = refreshTestList(p.path, { create: true });
      const c = r.changed && argv.includes('--commit') ? commitTestList(p.path, 'docs(tests): list of non-regression tests with the feature each one protects') : null;
      report.push({ project: p.name, ...r, ...(c ? { commit: c } : {}) });
    }
    console.log(JSON.stringify(report, null, 1));
    return 0;
  }
  console.error('usage: test-catalog.mjs write <dir> [--commit] | page <dir> --out f.md [--html f.html] [--extra extra.json] | fleet [--config f] [--commit] [--dry-run] [--skip a,b]');
  return 64;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error(e); process.exit(1); });
}
