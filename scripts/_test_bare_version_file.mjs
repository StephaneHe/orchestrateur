// scripts/_test_bare_version_file.mjs — a VERSION file holding only a number is read and bumped at delivery
//
// Requirement (2026-12-07): the musician « divers » must deliver without error
// (« oui » to fixing it). Run p-20261206T210715-708290 was refused with
// « version introuvable dans VERSION »: its root VERSION file holds the bare
// line `1.2.2`, and every reader needed the word « version » before the number.
// Protects: a bare VERSION file is read and bumped by the program delivery, the
// engine's Livrer criterion and the lane integration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releasePlan, deliverRelease } from './code-delivery.mjs';
import { readVersion } from './pipeline-engine.mjs';
import { applyFragments, enforceChangelogRule } from './lanes.mjs';
import { gitSync } from './git-run.mjs';

let fail = 0;
const ok = (c, l, d) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barever-'));
const cfg = { versionFiles: ['VERSION'] };
const project = (name, versionText) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'VERSION'), versionText);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n');
  return dir;
};
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

try {
  const cases = [
    ['newline', '1.2.2\n', '1.2.3\n'],
    ['bare', '1.2.2', '1.2.3'],
    ['crlf', '1.2.2\r\n', '1.2.3\r\n'],
    ['leading-v', 'v1.2.2\n', 'v1.2.3\n'],
  ];
  for (const [name, before, after] of cases) {
    const dir = project(name, before);
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 't'], ['config', 'core.autocrlf', 'false'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) gitSync(['-C', dir, ...args], { encoding: 'utf8' });
    const plan = releasePlan(dir, cfg);
    ok(plan.ok === true, `${name}: releasePlan accepts a bare VERSION file`, plan.why);
    ok(readVersion('VERSION', before) === '1.2.2', `${name}: the engine reads the version`, readVersion('VERSION', before));
    const r = deliverRelease(dir, cfg, { bump: 'patch', changelog: '### Fixed\n- x\n' }, { date: '2026-12-07' });
    ok(r.ok === true && r.version === '1.2.3', `${name}: delivery succeeds as 1.2.3`, JSON.stringify(r));
    ok(read(dir, 'VERSION') === after, `${name}: VERSION rewritten, shape kept`, JSON.stringify(read(dir, 'VERSION')));
    ok(read(dir, 'CHANGELOG.md').includes('## [1.2.3] - 2026-12-07'), `${name}: CHANGELOG entry written`);
  }

  // Only a file that is nothing but a version number counts.
  const prose = project('prose', 'released after 1.2.2\n');
  ok(releasePlan(prose, cfg).ok === false, 'a VERSION file holding other text is still not guessed');
  ok(readVersion('notes.txt', '1.2.2\n') === null, 'a bare number in another file is not a version');

  const lane = project('lane', '1.2.2\n');
  fs.mkdirSync(path.join(lane, '.orchestrateur'));
  fs.writeFileSync(path.join(lane, '.orchestrateur', 'pipeline.json'), JSON.stringify(cfg));
  fs.mkdirSync(path.join(lane, 'changelog.d'));
  fs.writeFileSync(path.join(lane, 'changelog.d', 'task.md'), '---\nbump: minor\n---\n\n### Added\n- y\n');
  const a = applyFragments(lane, { date: '2026-12-07' });
  ok(a?.version === '1.3.0' && read(lane, 'VERSION') === '1.3.0\n', 'lane integration bumps a bare VERSION file', JSON.stringify(a));
  // A lane task never edits the version: a direct edit of a bare VERSION file is put back.
  const edit = project('lane-edit', 'v1.2.2\r\n');
  fs.mkdirSync(path.join(edit, '.orchestrateur'));
  fs.writeFileSync(path.join(edit, '.orchestrateur', 'pipeline.json'), JSON.stringify(cfg));
  const run = (...args) => gitSync(['-C', edit, ...args], { encoding: 'utf8' });
  for (const args of [['init', '-q'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 't'], ['config', 'core.autocrlf', 'false'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) run(...args);
  const intTip = run('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(edit, 'VERSION'), 'v1.2.3\r\n');
  run('commit', '-q', '-a', '-m', 'task bumps VERSION');
  const rule = enforceChangelogRule(edit, { intTip, task: 't1', title: 'task' });
  ok(rule.edited.includes('VERSION'), 'lane rule detects a direct edit of a bare VERSION file', JSON.stringify(rule));
  ok(read(edit, 'VERSION') === 'v1.2.2\r\n','lane rule puts the base version back, shape kept', JSON.stringify(read(edit, 'VERSION')));
  ok(rule.converted?.bump === 'patch', 'lane rule turns the edit into a patch fragment', JSON.stringify(rule.converted));
  const once = applyFragments(edit, { date: '2026-12-07' });
  ok(once?.version === '1.2.3' && read(edit, 'VERSION') === 'v1.2.3\r\n', 'the integration bumps only once', JSON.stringify(once));

  // The main branch released while the lane task edited VERSION: its number wins.
  // Same order as the integration: rule on the merge base, merge, then fragments.
  const moved = project('lane-moved', '1.2.2\n');
  fs.mkdirSync(path.join(moved, '.orchestrateur'));
  fs.writeFileSync(path.join(moved, '.orchestrateur', 'pipeline.json'), JSON.stringify(cfg));
  const git = (...args) => gitSync(['-C', moved, ...args], { encoding: 'utf8' });
  for (const args of [['init', '-q'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 't'], ['config', 'core.autocrlf', 'false'], ['add', '-A'], ['commit', '-q', '-m', 'init'], ['branch', '-M', 'main'], ['checkout', '-q', '-b', 'task']]) git(...args);
  fs.writeFileSync(path.join(moved, 'VERSION'), '1.2.3\n');
  git('commit', '-q', '-a', '-m', 'task bumps VERSION');
  git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(moved, 'VERSION'), '1.3.0\n');
  git('commit', '-q', '-a', '-m', 'main releases 1.3.0');
  git('checkout', '-q', 'task');
  const back = enforceChangelogRule(moved, { intTip: git('merge-base', 'HEAD', 'main').stdout.trim(), task: 't2', title: 'task' });
  const merge = git('merge', '--no-edit', '-q', 'main');
  ok(back.edited.includes('VERSION') && merge.status === 0 && read(moved, 'VERSION') === '1.3.0\n', 'the main branch number is not overwritten by the lane one', JSON.stringify({ back, merge: merge.stdout + merge.stderr, version: read(moved, 'VERSION') }));
  const next = applyFragments(moved, { date: '2026-12-07' });
  ok(next?.version === '1.3.1' && read(moved, 'VERSION') === '1.3.1\n', 'the release is made above the main branch number', JSON.stringify(next));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(fail ? 1 : 0);
