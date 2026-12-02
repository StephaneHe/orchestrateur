#!/usr/bin/env node
// User requirement 2026-12-02: `regression.mjs --help` once started a real full run.
// Protects: --help / -h prints the usage and exits 0 without running anything; an
// unknown option is refused with exit 64 before any suite or sandbox starts.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'regression.mjs');
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK ' : 'KO '} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failed++;
};
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 20000, windowsHide: true });

for (const h of ['--help', '-h']) {
  const r = run([h]);
  check(`${h} exits 0 quickly`, r.status === 0, `status=${r.status} signal=${r.signal}`);
  check(`${h} prints the usage`, /regression\.mjs/.test(r.stdout) && /--targeted/.test(r.stdout), r.stdout.slice(0, 200));
  check(`${h} starts nothing`, !/état testé : |contenu testé :/.test(r.stdout + r.stderr) && !r.error, String(r.error || ''));
}

const bad = run(['--no-such-option']);
check('unknown option exits 64', bad.status === 64, `status=${bad.status} signal=${bad.signal}`);
check('unknown option is named', /--no-such-option/.test(bad.stderr), bad.stderr.slice(0, 200));

process.exit(failed ? 1 : 0);
