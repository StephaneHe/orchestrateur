#!/usr/bin/env node
// ============================================================================
// scripts/claude-md-index.mjs — CLAUDE.md is a short core plus an index of
// pages read on demand (2026-11-26)
// ============================================================================
// User decision (2026-11-26, « 1 et 2 »): CLAUDE.md is loaded in full by every
// turn, so it keeps the rules that apply to every turn and an index of
// docs/claude/*.md pages; nothing may be lost on the way.
//
//   check   [--root <dir>]                 every index link exists, every page of
//                                          docs/claude/ is in the index, every
//                                          heading of the former file is still a
//                                          heading of CLAUDE.md or a listed page
//   verify  --baseline <file|git-ref>      the former file's sections, verbatim
//                                          (whitespace aside), are in CLAUDE.md or
//                                          a listed page
//   measure [--baseline <file|git-ref>]    size of CLAUDE.md in chars and estimated
//                                          tokens (chars / 4), before and after
//
// The headings of the former file are frozen in docs/claude/former-sections.json.
// No check on the wording itself: only that each section still has a home.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';

export const PAGES_DIR = path.join('docs', 'claude');
export const FORMER_SECTIONS = path.join(PAGES_DIR, 'former-sections.json');

/** Local Markdown links of a text to .md files, in order, unique, '/'-separated (pure). */
export function indexedPages(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/\]\(([^)\s#]+\.md)\)/g)) {
    const rel = m[1].replace(/\\/g, '/');
    if (/^[a-z]+:/i.test(rel) || out.includes(rel)) continue;
    out.push(rel);
  }
  return Object.freeze(out);
}

/** `## ` headings of a Markdown text, trimmed (pure). */
export function headingsOf(text) {
  return Object.freeze(String(text || '').split(/\r?\n/).filter(l => /^## /.test(l)).map(l => l.slice(3).trim()));
}

/** `## ` sections of a Markdown text → [{heading, body}] (pure). */
export function sectionsOf(text) {
  const out = [];
  for (const l of String(text || '').split(/\r?\n/)) {
    if (/^## /.test(l)) { out.push({ heading: l.slice(3).trim(), lines: [l] }); continue; }
    if (out.length) out[out.length - 1].lines.push(l);
  }
  return Object.freeze(out.map(s => Object.freeze({ heading: s.heading, body: s.lines.join('\n') })));
}

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();
// A section's own text, without the `---` separator that may close it.
const sectionText = (body) => squash(body.replace(/\n-{3,}\s*$/, ''));

export const estimateTokens = (text) => Math.round(String(text || '').length / 4);

/**
 * Judge an index layout (pure). `files` maps a '/'-separated path → its text
 * (null = missing); `pagesOnDisk` lists the .md files under docs/claude/.
 */
export function judgeIndex({ claude, files, pagesOnDisk, formerHeadings }) {
  const problems = [];
  const links = indexedPages(claude);
  for (const rel of links) if (files[rel] == null) problems.push(`index link to a missing page: ${rel}`);
  const pageLinks = new Set(links.filter(l => l.startsWith('docs/claude/')));
  for (const rel of pagesOnDisk) if (!pageLinks.has(rel)) problems.push(`page not listed in the CLAUDE.md index: ${rel}`);
  const present = new Set([claude, ...links.map(l => files[l])].flatMap(t => headingsOf(t)));
  for (const h of formerHeadings || []) if (!present.has(h)) problems.push(`section of the former CLAUDE.md found nowhere: « ${h} »`);
  return Object.freeze({ ok: problems.length === 0, problems: Object.freeze(problems), links, headings: present.size });
}

/** Every former section, verbatim (whitespace aside), in CLAUDE.md or a listed page (pure). */
export function verifyVerbatim(former, { claude, files }) {
  const texts = [claude, ...indexedPages(claude).map(l => files[l] || '')].map(squash);
  const missing = sectionsOf(former).filter(s => !texts.some(t => t.includes(sectionText(s.body)))).map(s => s.heading);
  return Object.freeze({ ok: missing.length === 0, sections: sectionsOf(former).length, missing: Object.freeze(missing) });
}

const readOr = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

/** What judgeIndex needs, read from a checkout. */
export function loadLayout(root) {
  const claude = readOr(path.join(root, 'CLAUDE.md')) || '';
  const dir = path.join(root, PAGES_DIR);
  const pagesOnDisk = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => `docs/claude/${f}`) : [];
  const files = Object.fromEntries(indexedPages(claude).map(rel => [rel, readOr(path.join(root, ...rel.split('/')))]));
  const former = JSON.parse(readOr(path.join(root, FORMER_SECTIONS)) || '{"headings":[]}');
  return { claude, files, pagesOnDisk, formerHeadings: former.headings || [] };
}

export function checkIndex(root) { return judgeIndex(loadLayout(root)); }

/** Former CLAUDE.md: a file path, or a git ref of the checkout. */
export function readBaseline(root, ref) {
  if (fs.existsSync(path.resolve(root, ref))) return fs.readFileSync(path.resolve(root, ref), 'utf8');
  const r = gitSync(['show', `${ref}:CLAUDE.md`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`cannot read CLAUDE.md at ${ref}: ${String(r.stderr || '').trim()}`);
  return r.stdout;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
  const root = path.resolve(opt('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  if (cmd === 'check') {
    const r = checkIndex(root);
    console.log(`${r.links.length} index link(s), ${r.headings} heading(s) reachable`);
    for (const p of r.problems) console.log(`  ✗ ${p}`);
    console.log(r.ok ? 'OK: index complete, every former section has a home' : `${r.problems.length} problem(s)`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'verify') {
    const ref = opt('--baseline');
    if (!ref) { console.error('usage: verify --baseline <file|git-ref>'); return 64; }
    const r = verifyVerbatim(readBaseline(root, ref), loadLayout(root));
    console.log(`${r.sections} section(s) in the former file, ${r.missing.length} not found verbatim`);
    for (const h of r.missing) console.log(`  ✗ « ${h} »`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'measure') {
    const now = loadLayout(root).claude;
    const ref = opt('--baseline');
    const before = ref ? readBaseline(root, ref) : null;
    const row = (label, t) => console.log(`${label.padEnd(8)} ${String(t.length).padStart(8)} chars  ≈ ${String(estimateTokens(t)).padStart(6)} tokens  ${t.split('\n').length} lines`);
    if (before != null) row('before', before);
    row('after', now);
    if (before != null) console.log(`saved    ≈ ${estimateTokens(before) - estimateTokens(now)} tokens per turn (${Math.round(100 * (1 - now.length / before.length))} %)`);
    return 0;
  }
  console.error('usage: claude-md-index.mjs check | verify --baseline <file|git-ref> | measure [--baseline <file|git-ref>]  [--root <dir>]');
  return 64;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
