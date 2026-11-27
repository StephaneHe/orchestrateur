#!/usr/bin/env node
// ============================================================================
// scripts/_test_claude_md_index.mjs — CLAUDE.md is a short core plus an index
// of pages read on demand, and no section of the former file was lost (2026-11-26)
// ============================================================================
// User decision (2026-11-26, « 1 et 2 »): CLAUDE.md, loaded by every turn, keeps
// the every-turn rules and one index line per docs/claude/ page. Protected
// (permanent requirement test):
//   1. this repository: every index link exists, every page of docs/claude/ is
//      listed, every heading of the former file (docs/claude/former-sections.json)
//      is a heading of CLAUDE.md or of a listed page;
//   2. the checker itself: a missing page, an unlisted page, a lost heading are
//      reported; the verbatim check finds a moved section and reports a dropped
//      one, whatever the whitespace;
//   3. CLAUDE.md stays short (estimated tokens under a budget): new mechanisms
//      go to a page;
//   4. the list of tests still reads the sections moved to the pages
//      (claudeNotes of test-catalog.mjs).
// No check on the wording itself.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkIndex, judgeIndex, verifyVerbatim, indexedPages, headingsOf, estimateTokens } from './claude-md-index.mjs';
import { claudeNotes, claudeHeadings } from './test-catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

section('1. this repository');
const real = checkIndex(ROOT);
ok(real.ok, 'index complete, every former section has a home', real.problems.join('\n'));
ok(real.links.filter(l => l.startsWith('docs/claude/')).length >= 10, `CLAUDE.md lists its pages (${real.links.length} links)`);
const former = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'claude', 'former-sections.json'), 'utf8'));
ok(former.headings.length >= 130, `former headings frozen (${former.headings.length})`);

section('2. the checker');
const page = '# P\n\n## Alpha (0.1.0)\n\nRule   alpha\nsecond line.\n\n## Beta\n\nRule beta.\n';
const claude = '# Core\n\n## Hard rules\n\nNever X.\n\nIndex:\n- [P](docs/claude/p.md) — read when Y.\n';
const files = { 'docs/claude/p.md': page };
const good = judgeIndex({ claude, files, pagesOnDisk: ['docs/claude/p.md'], formerHeadings: ['Hard rules', 'Alpha (0.1.0)', 'Beta'] });
ok(good.ok, 'a complete layout passes', good.problems.join('\n'));
const missing = judgeIndex({ claude, files: { 'docs/claude/p.md': null }, pagesOnDisk: [], formerHeadings: [] });
ok(missing.problems.some(p => /missing page: docs\/claude\/p\.md/.test(p)), 'a link to a missing page is reported', missing.problems);
const unlisted = judgeIndex({ claude, files, pagesOnDisk: ['docs/claude/p.md', 'docs/claude/q.md'], formerHeadings: [] });
ok(unlisted.problems.some(p => /not listed .*q\.md/.test(p)), 'a page absent from the index is reported', unlisted.problems);
const lost = judgeIndex({ claude, files, pagesOnDisk: ['docs/claude/p.md'], formerHeadings: ['Gamma'] });
ok(lost.problems.some(p => /« Gamma »/.test(p)), 'a former heading found nowhere is reported', lost.problems);
const formerText = '# Old\n\n## Hard rules\n\nNever X.\n\n---\n\n## Alpha (0.1.0)\n\nRule alpha\nsecond   line.\n\n## Beta\n\nRule beta.\n';
ok(verifyVerbatim(formerText, { claude, files }).ok, 'moved sections are found verbatim, whitespace aside');
const dropped = verifyVerbatim(formerText, { claude, files: { 'docs/claude/p.md': page.replace('Rule beta.', 'Rule bet.') } });
ok(!dropped.ok && dropped.missing.join() === 'Beta', 'a changed or dropped section is reported', dropped.missing);
ok(indexedPages('[a](docs/a.md) [b](https://x.org/b.md) [a](docs/a.md) [c](docs\\c.md#x)').join() === 'docs/a.md', 'only local .md links, once', indexedPages('[a](docs/a.md) [b](https://x.org/b.md)'));
ok(headingsOf('## A\n### B\n## C ').join('|') === 'A|C', 'headings of level 2 only');

section('3. CLAUDE.md stays short');
const text = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
const BUDGET = 12_000;
ok(estimateTokens(text) <= BUDGET, `CLAUDE.md ≈ ${estimateTokens(text)} tokens ≤ ${BUDGET} (put a new mechanism in a docs/claude/ page)`);

section('4. the list of tests reads the pages');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-claudemd-'));
const OUT = path.basename(T) + '-outside.md';
try {
  fs.mkdirSync(path.join(T, 'docs', 'claude'), { recursive: true });
  fs.writeFileSync(path.join(T, 'CLAUDE.md'), '# X\n\n- [Queue](docs/claude/q.md) — read when touching the queue.\n- [Out](../' + OUT + ')\n');
  fs.writeFileSync(path.join(T, 'docs', 'claude', 'q.md'), '# Queue\n\n## File par musicien (0.24.1)\n\n- Rule.\n- Recette : `_test_q.mjs`.\n');
  fs.writeFileSync(path.join(path.dirname(T), OUT), '## Outside\n\n- Recette : `_test_q.mjs`.\n');
  const notes = claudeNotes(T);
  ok(/File par musicien/.test(notes) && !/## Outside/.test(notes), 'claudeNotes = CLAUDE.md + listed pages inside the checkout only');
  ok(claudeHeadings(notes, ['_test_q.mjs']).get('_test_q.mjs') === 'File par musicien (0.24.1)', 'a recipe in a page still describes its test');
} finally {
  fs.rmSync(T, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(T), OUT), { force: true });
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
