#!/usr/bin/env node
// ============================================================================
// scripts/_test_prod_lag.mjs — production more than 6 h behind dev is shown
// on the dashboard (0.218.1)
// ============================================================================
//
// Chef's request (2026-11-27), after v0.216.0..v0.217.2 were refused for 12 h
// unseen: « tant que la prod est en retard de plus de 6 h sur la dev, le
// tableau de bord doit l'afficher ». Protects: the lag is the age of the
// oldest release tag of the dev branch that production does not hold; the
// production server finds its dev instance among the project folders; past
// 6 h the snapshot carries a banner text, shown by the system banner.
//
// Throw-away repositories only (OS temp dir).
//   node scripts/_test_prod_lag.mjs
// ============================================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { lagVerdict, devInstanceFor, pendingReleases, prodLag, lagText, PROD_LAG_HOURS } from './prod-lag.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = 3600_000;

test('verdict: oldest release not in production decides, 6 h threshold', () => {
  const now = Date.parse('2026-11-27T06:00:00Z');
  assert.equal(PROD_LAG_HOURS, 6);
  assert.equal(lagVerdict([], { now }).late, false);
  const v = lagVerdict([{ tag: 'v0.217.2', at: now - 7 * H }, { tag: 'v0.216.0', at: now - 14 * H }], { now });
  assert.equal(v.late, true);
  assert.equal(v.oldest, 'v0.216.0');
  assert.equal(v.newest, 'v0.217.2');
  assert.equal(v.pending, 2);
  assert.equal(v.hours, 14);
  assert.match(lagText(v), /prod en retard de 14 h sur la dev — 2 releases pas en service \(de v0\.216\.0 à v0\.217\.2\)/);
  const fresh = lagVerdict([{ tag: 'v1.0.1', at: now - 2 * H }], { now });
  assert.equal(fresh.late, false);
  assert.equal(lagText(fresh), null);
});

test('real repositories: tags of dev not in production, found from the project folders', () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-lag-'));
  try {
    const D = path.join(T, 'dev'), P = path.join(T, 'prod'), X = path.join(T, 'other');
    const g = (dir, args, env = {}) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
    fs.mkdirSync(D); fs.mkdirSync(X);
    const at = (iso) => ({ GIT_COMMITTER_DATE: iso, GIT_AUTHOR_DATE: iso });
    fs.writeFileSync(path.join(D, 'f.txt'), '1');
    g(D, ['init', '-q', '-b', 'dev']); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'v1'], at('2026-11-26T00:00:00Z')); g(D, ['tag', '-a', 'v1.0.0', '-m', 'r'], at('2026-11-26T00:00:00Z'));
    spawnSync('git', ['clone', '-q', '-b', 'dev', D, P], { windowsHide: true });
    fs.writeFileSync(path.join(D, 'f.txt'), '2'); g(D, ['commit', '-qam', 'v1.1'], at('2026-11-26T10:00:00Z')); g(D, ['tag', '-a', 'v1.1.0', '-m', 'r'], at('2026-11-26T10:00:00Z'));
    fs.writeFileSync(path.join(D, 'f.txt'), '3'); g(D, ['commit', '-qam', 'v1.2'], at('2026-11-26T20:00:00Z')); g(D, ['tag', '-a', 'v1.2.0', '-m', 'r'], at('2026-11-26T20:00:00Z'));
    fs.writeFileSync(path.join(D, '.orchestrateur-instance.json'), JSON.stringify({ instance: 'fake-dev', role: 'dev', branch: 'dev', prodRoot: P }));
    fs.writeFileSync(path.join(X, '.orchestrateur-instance.json'), JSON.stringify({ role: 'dev', prodRoot: path.join(T, 'elsewhere') }));
    const dev = devInstanceFor(P, [P, X, D]);
    assert.equal(dev?.dir, path.resolve(D), 'the dev instance whose prodRoot is this production');
    assert.equal(devInstanceFor(P, [X]), null);
    const rel = pendingReleases({ prodRoot: P, devDir: D, branch: 'dev' });
    assert.deepEqual(rel.map(r => r.tag).sort(), ['v1.1.0', 'v1.2.0'], 'v1.0.0 is in production');
    const now = Date.parse('2026-11-27T06:00:00Z');
    const v = prodLag({ root: P, dirs: [X, D], now });
    assert.equal(v.late, true);
    assert.equal(v.oldest, 'v1.1.0');
    assert.equal(v.hours, 20);
    assert.equal(v.dev, 'fake-dev');
    spawnSync('git', ['-C', P, 'pull', '-q', '--ff-only'], { windowsHide: true });
    const after = prodLag({ root: P, dirs: [D], now });
    assert.equal(after.late, false, 'production caught up: no banner');
    assert.equal(after.pending, 0);
    assert.equal(prodLag({ root: P, dirs: [X], now }), null, 'no dev instance: nothing');
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
});

test('wiring: the server sends the lag in the snapshot and /api/version, the banner shows it', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const salle = fs.readFileSync(path.join(ROOT, 'public', 'salle.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'salle.css'), 'utf8');
  assert.match(server, /prodLag: prodLagState,/);
  assert.match(server, /\[SURVIVAL_CAPABILITY\]: true, prodLag: prodLagState/);
  assert.match(server, /setInterval\(refreshProdLag,/);
  assert.match(salle, /snap\?\.prodLag\?\.late && snap\.prodLag\.text/);
  assert.match(salle, /kind: "prod-late"/);
  assert.match(css, /\.sysbanner\[data-kind="prod-late"\]/);
});
