#!/usr/bin/env node
// Protects: the daily fleet maintenance backs up the chef's memory into its private repository
// (user request 2026-12-16, « inclure les fichiers dans un git privé »):
//  - switch on (fleetMaintenance.chefMemoryBackup: true) and a real pass: the backup runs, and
//    the chef hears nothing when it goes well (committed / unchanged);
//  - a failed backup: the chef is told why (the cause code and the file names, never a secret
//    value or the raw git error), and the rest of the maintenance is still done;
//  - switch absent (default) or a dry run: the memory repository is not touched at all.
// Imports the shipped module scripts/fleet-maintenance.mjs; the backup itself is injected
// (`chefMemoryBackup` option), so no git, no network. Fictitious content only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs';
import * as FM from './fleet-maintenance.mjs';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fm-chefbackup-'));
process.env.ORCH_BROWSER_GUARD_DIR = path.join(T, 'guard-empty'); // never the machine's real registry
const NOW = Date.parse('2026-12-16T07:00:00');
const FAKE_SECRET = 'FAKE-VALUE-0123456789';

const makeRoot = (name, fleetMaintenance) => {
  const root = path.join(T, name);
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  const tmp = path.join(T, `${name}-tmp`);
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [] }));
  fs.writeFileSync(path.join(root, 'model-routing.json'), JSON.stringify({ version: 2, assignments: {}, fleetMaintenance }));
  return { root, tmp };
};
const recorder = (result) => {
  const calls = [];
  const fn = async (...a) => { calls.push(a); if (result instanceof Error) throw result; return result; };
  return { fn, calls };
};
const run = (dir, opts) => FM.runMaintenance({ ...dir, notify: false, now: NOW, ...opts });
const ON = { enabled: true, looseMax: 100_000, chefMemoryBackup: true };

try {
  // The reference: switch off, same moment, same empty fleet.
  const ref = makeRoot('ref', { enabled: true, looseMax: 100_000 });
  const rRef = await run(ref, { chefMemoryBackup: recorder({ status: 'committed' }).fn });

  // 1. Switch on, backup ok: called once, the chef is told nothing more than without a backup.
  for (const status of ['committed', 'unchanged']) {
    const d = makeRoot(`ok-${status}`, ON);
    const b = recorder({ status, commit: 'abc1234' });
    const r = await run(d, { chefMemoryBackup: b.fn });
    assert.equal(b.calls.length, 1, `the backup runs once (${status})`);
    assert.equal(r.text, rRef.text, `no line about the backup when it went well (${status})`);
    assert.equal(FM.worthReporting(r), FM.worthReporting(rRef), `a good backup never makes the pass worth reporting (${status})`);
  }

  // 2. Failure: the chef is told why, the rest of the maintenance is still done.
  const failures = [
    { status: 'blocked', reason: 'not-private', commit: 'abc1234' },
    { status: 'blocked', reason: 'secret', files: ['memory/notes.md'] },
    { status: 'blocked', reason: 'push-failed', detail: `fatal: Authentication failed token=${FAKE_SECRET}` },
    new Error(`backup crashed ${FAKE_SECRET}`),
  ];
  for (const res of failures) {
    const label = res instanceof Error ? 'throw' : res.reason;
    const d = makeRoot(`fail-${label}`, ON);
    const b = recorder(res);
    const r = await run(d, { chefMemoryBackup: b.fn });
    assert.equal(b.calls.length, 1, `the backup was attempted (${label})`);
    assert.equal(FM.worthReporting(r), true, `a failed backup is worth reporting (${label})`);
    assert.ok(r.text.includes('chef-memory') || /mémoire du chef/i.test(r.text), `the text names the memory backup (${label}): ${r.text}`);
    if (!(res instanceof Error)) assert.ok(r.text.includes(res.reason), `the text gives the cause code (${label}): ${r.text}`);
    if (res.files) assert.ok(r.text.includes(res.files[0]), 'the text names the file, never its content');
    assert.ok(!r.text.includes(FAKE_SECRET), `no raw error or secret value in the message (${label})`);
    // The rest of the maintenance is done: the report body, the state file and the journal exist.
    assert.ok(Array.isArray(r.repos) && r.tests, `the other steps ran (${label})`);
    assert.ok(fs.existsSync(path.join(d.root, 'logs', FM.STATE_FILE)), `the pass is recorded (${label})`);
  }

  // 3. Switch absent (default state), or a dry run: the memory repository is not touched.
  const off = makeRoot('off', { enabled: true, looseMax: 100_000 });
  const bOff = recorder({ status: 'committed' });
  await run(off, { chefMemoryBackup: bOff.fn });
  assert.equal(bOff.calls.length, 0, 'switch absent: no backup');

  const dry = makeRoot('dry', ON);
  const bDry = recorder({ status: 'committed' });
  const rDry = await run(dry, { dryRun: true, chefMemoryBackup: bDry.fn });
  assert.equal(bDry.calls.length, 0, 'dry run: no backup');
  assert.equal(rDry.dryRun, true);

  console.log('ok — fleet maintenance chef memory backup');
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
