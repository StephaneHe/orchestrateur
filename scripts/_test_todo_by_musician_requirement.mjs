#!/usr/bin/env node
// ============================================================================
// scripts/_test_todo_by_musician_requirement.mjs — protects the user request
// of 2026-11-24 « orchestrateur : je voudrais que les todo lists soient
// classées par musicien » in docs/USER_REQUIREMENTS.md: the registry line
// exists (date, verbatim request, version) and every test it cites exists.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };

const REQUEST = 'je voudrais que les todo lists soient classées par musicien';
const registry = fs.readFileSync(path.join(ROOT, 'docs', 'USER_REQUIREMENTS.md'), 'utf8');
const line = registry.split('\n').find(l => l.startsWith('|') && l.includes(REQUEST));

ok(!!line, 'the registry has a line quoting the request verbatim');
const cells = (line || '').split('|').map(s => s.trim());
ok(cells[1] === '2026-11-24', 'the line is dated 2026-11-24');
ok(/^\d+\.\d+\.\d+$/.test(cells[cells.length - 2] || ''), 'the line carries a version');

const refs = [...(line || '').matchAll(/`(suite|http|nav):([^`]+)`/g)].map(m => ({ kind: m[1], id: m[2] }));
ok(refs.length > 0, 'the line cites at least one test');
ok(refs.some(r => r.kind === 'suite' && r.id === '_test_todo_by_musician_requirement.mjs'),
  'the line cites this suite');

for (const r of refs.filter(x => x.kind === 'suite')) {
  ok(fs.existsSync(path.join(ROOT, 'scripts', r.id)), `cited test exists: ${r.kind}:${r.id}`);
}

// The request is about what the user sees: the line must keep citing the browser
// walks of the TODO panel, and those walks must still be declared.
const walks = fs.readFileSync(path.join(ROOT, 'scripts', '_regression_browser.mjs'), 'utf8');
for (const id of ['todo-panel', 'todo-item-drag']) {
  ok(refs.some(r => r.kind === 'nav' && r.id === id), `the line cites the browser walk nav:${id}`);
  ok(walks.includes(`check(B, '${id}',`), `browser walk exists: nav:${id}`);
}

console.log(`\n${pass} ok, ${fail} ko`);
process.exit(fail ? 1 : 0);
