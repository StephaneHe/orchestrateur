#!/usr/bin/env node
// ============================================================================
// scripts/_test_todo_list_not_dirt.mjs — a modified, uncommitted TODO_LIST.md
// never holds a musician's queue (2026-12-02)
// ============================================================================
//
// Defect seen on agent-local and jellyfin (2026-12-02): the hold « la copie
// principale a 1 fichier(s) non commité(s) qu'aucune exécution en pause
// n'explique (TODO_LIST.md) » blocked the queue. TODO_LIST.md is kept up to
// date by the musician every turn (fleet rule), so its sole modification is
// not dirt. Protected (shipped code: queue-requeue.mjs treeDirt,
// pipeline-engine.mjs uncommittedFiles): TODO_LIST.md alone leaves the tree
// « clean » for both; any other file next to it still counts; a similarly
// named file elsewhere (docs/TODO_LIST.md) still counts.
// ============================================================================

import './no-window.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { treeDirt } from './queue-requeue.mjs';
import { uncommittedFiles } from './pipeline-engine.mjs';
import { gitSync } from './git-run.mjs';

let fails = 0, n = 0;
const ok = (c, m) => { n++; if (c) console.log(`  ok  ${m}`); else { fails++; console.log(`  KO  ${m}`); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-dirt-'));
try {
  const repo = path.join(root, 'agent-local');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  const g = (...a) => gitSync(['-C', repo, ...a], { encoding: 'utf8', windowsHide: true });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'TODO_LIST.md'), '- a\n');
  fs.writeFileSync(path.join(repo, 'docs', 'TODO_LIST.md'), '- doc\n');
  g('add', '-A'); g('commit', '-qm', 'init');

  fs.writeFileSync(path.join(repo, 'TODO_LIST.md'), '- a\n- b\n');
  ok(treeDirt(repo).length === 0, `treeDirt : TODO_LIST.md modifié seul = copie propre (${JSON.stringify(treeDirt(repo))})`);
  ok(uncommittedFiles(repo).length === 0, 'uncommittedFiles : TODO_LIST.md modifié seul = copie propre');

  fs.writeFileSync(path.join(repo, 'autre.mjs'), 'export {}\n');
  ok(treeDirt(repo).length === 1 && treeDirt(repo)[0].endsWith('autre.mjs'), 'treeDirt : un autre fichier compte toujours');
  ok(uncommittedFiles(repo).length === 1, 'uncommittedFiles : un autre fichier compte toujours');
  fs.rmSync(path.join(repo, 'autre.mjs'));

  fs.writeFileSync(path.join(repo, 'docs', 'TODO_LIST.md'), '- doc\n- x\n');
  ok(treeDirt(repo).length === 1, 'treeDirt : docs/TODO_LIST.md (autre fichier) compte toujours');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${n - fails} ok, ${fails} KO`);
process.exit(fails ? 1 : 0);
