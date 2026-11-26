#!/usr/bin/env node
// Static guard of the register of background processes (0.217.0, user request
// 2026-11-26: « il faut que ce soit une structure de l'orchestrateur qui le force,
// pas seulement une revue du code actuel. Il faut que ce soit un passage obligé »).
// Fails when a script starts a registered background script (verify-job, auto-release
// watcher, prod restart waiter, idle-time runner, deferred chef action) outside
// launchDetached, or when a NEW detached launch / Win32_Process Create appears that is
// neither recorded nor listed in NOT_RECORDED with the reason its end cannot be silent.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BG_SCRIPTS, NOT_RECORDED, KINDS } from './bg-processes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let fails = 0, passes = 0;
const ok = (c, m, extra) => { if (c) { passes++; console.log(`  ✓ ${m}`); } else { fails++; console.log(`  ✗ ${m}${extra ? `\n      ${String(extra).slice(0, 2000)}` : ''}`); } };
const section = (t) => console.log(`\n${t}`);

/** Detached launches of a source: `detached: true`, wmiCreateScript, Win32_Process Create. */
export function detachedLaunches(text) {
  return (text.match(/detached:\s*true/g) || []).length + (text.match(/wmiCreateScript\(/g) || []).length + (text.match(/-MethodName Create/g) || []).length;
}
/** Direct starts of a registered background script (a spawn/fork/exec whose call names it). */
export function bypasses(text, scripts = BG_SCRIPTS) {
  const out = [];
  const re = /\b(spawn|spawnSync|fork|execFile|execFileSync|exec|execSync)\s*\(/g;
  let m;
  while ((m = re.exec(text))) {
    const window = text.slice(m.index, m.index + 400).split(/;\s*\n/)[0];
    const hit = scripts.find(s => window.includes(s));
    if (hit) out.push({ call: m[1], script: hit, line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

const files = [path.join(ROOT, 'server.js'),
  ...fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => /\.(mjs|cjs)$/.test(f) && !/^_test_|^_regression/.test(f)).map(f => path.join(ROOT, 'scripts', f)),
  ...(fs.existsSync(path.join(ROOT, 'src')) ? fs.readdirSync(path.join(ROOT, 'src')).filter(f => f.endsWith('.mjs')).map(f => path.join(ROOT, 'src', f)) : [])];
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

section('1. Les scripts de fond ne démarrent que par launchDetached');
{
  const found = [];
  for (const f of files) {
    if (/scripts\/bg-(processes|run)\.mjs$/.test(rel(f))) continue;
    for (const b of bypasses(fs.readFileSync(f, 'utf8'))) found.push(`${rel(f)}:${b.line} ${b.call}(… ${b.script} …)`);
  }
  ok(found.length === 0, `aucun lancement direct de ${BG_SCRIPTS.join(', ')}`, found.join('\n      '));
  ok(Object.values(KINDS).filter(k => k.script).every(k => fs.existsSync(path.join(ROOT, 'scripts', k.script))), 'chaque type inscrit nomme un script qui existe');
}

section('2. Tout lancement détaché est inscrit, ou justifié');
{
  const wrong = [];
  for (const f of files) {
    const n = detachedLaunches(fs.readFileSync(f, 'utf8'));
    const allowed = NOT_RECORDED[rel(f)]?.count || 0;
    if (n !== allowed) wrong.push(`${rel(f)} : ${n} lancement(s) détaché(s), ${allowed} justifié(s) dans NOT_RECORDED — passe par launchDetached, ou ajoute la raison`);
  }
  ok(wrong.length === 0, 'chaque fichier a exactement ses lancements détachés justifiés', wrong.join('\n      '));
  ok(Object.values(NOT_RECORDED).every(v => typeof v.why === 'string' && v.why.length > 20), 'chaque exception dit pourquoi sa fin ne peut pas être silencieuse');
}

section('3. Le contrôle détecte un contournement');
{
  const evil = `const c = spawn(process.execPath, [path.join(HERE, 'verify-job.mjs'), 'run', id], { detached: true, stdio: 'ignore' });\nc.unref();`;
  ok(bypasses(evil).length === 1 && bypasses(evil)[0].script === 'verify-job.mjs', 'spawn direct de verify-job.mjs : détecté');
  ok(detachedLaunches(evil) === 1, 'spawn détaché nouveau : compté (donc refusé sans justification)');
  ok(detachedLaunches(`spawnSync('powershell.exe', ['-Command', wmiCreateScript(cmd)])`) === 1, 'Win32_Process Create par wmiCreateScript : compté');
  ok(bypasses(`launchDetached(root, { kind: 'verify-job', args: ['run', id] })`).length === 0, 'le passage par launchDetached n’est pas un contournement');
}

console.log(`\n${passes} OK, ${fails} KO`);
process.exit(fails ? 1 : 0);
