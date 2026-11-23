#!/usr/bin/env node
// ============================================================================
// scripts/_test_readme_never_blocks.mjs — a README never blocks a delivery
// (0.195.1)
// ============================================================================
//
// User decision (2026-11-23), verbatim: « on ne peut pas bloquer une livraison
// à cause d'un README, sors le de la règle sur les tests ».
//
// Real case replayed ([projet], 2026-11-23): `.orchestrateur/pipeline.json`
// lists `versionFiles: ["pyproject.toml", "src/bilingual_kdp/__init__.py",
// "README.md"]`; the README shows the version as a shields.io badge
// `version-1.12.9-blue` and a line « current version **1.12.9** ». The program
// delivery (pipeline traduction and every program delivery) answered « version
// introuvable dans README.md » and refused the 6 /traduction deliveries of the day.
//
// Protected:
//   - README listed in versionFiles: the delivery succeeds, the real version
//     files are bumped, the badge AND the « current version » line follow, all
//     in the release commit;
//   - a README the program cannot update: the delivery still succeeds, with a
//     warning in the result (never a refusal, never a pause);
//   - the real version files stay checked: an unreadable pyproject still refuses;
//   - the engine's Livrer criterion and the « already bumped in the run » rule
//     ignore the README (bumpedInRun);
//   - releasePlan accepts the [projet] declaration (program delivery kept).
//
//   node scripts/_test_readme_never_blocks.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { deliverRelease, releasePlan, versionMentions, isVersionDocument, realVersionFiles, syncDocumentVersion } from './code-delivery.mjs';
import { bumpedInRun } from './pipeline-engine.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-readme-'));
const gitIn = (cwd) => (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });

// The [projet] declaration and README forms, as found on 2026-11-23.
const CFG = { versionFiles: ['pyproject.toml', 'src/bilingual_kdp/__init__.py', 'README.md'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' };
const README = '# Collection trad\n\n![version](https://img.shields.io/badge/version-1.12.9-blue)\n\n## Status\n\n**Active** — current version **1.12.9** (see [CHANGELOG.md](CHANGELOG.md)).\n\n## Versioning\n\nThe version lives in `pyproject.toml` and `src/bilingual_kdp/__init__.py`. Python 3.12.1 or later.\n';

function project(name, readme = README) {
  const R = path.join(T, name);
  fs.mkdirSync(path.join(R, 'src', 'bilingual_kdp'), { recursive: true });
  fs.mkdirSync(path.join(R, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(R, 'pyproject.toml'), '[project]\nname = "bilingual-kdp"\nversion = "1.12.9"\n');
  fs.writeFileSync(path.join(R, 'src', 'bilingual_kdp', '__init__.py'), '__version__ = "1.12.9"\n');
  fs.writeFileSync(path.join(R, 'README.md'), readme);
  fs.writeFileSync(path.join(R, 'CHANGELOG.md'), '# Changelog\n\n## [1.12.9] - 2026-11-22\n\n- before\n');
  fs.writeFileSync(path.join(R, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande |\n|---|---|\n');
  const g = gitIn(R);
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(R, 'texte.md'), 'nouvelle traduction\n');
  return { R, g };
}
const text = { bump: 'patch', changelog: '### Changed\n\n- traduction', requirement: '' };

// ---------------------------------------------------------------------------
section('1. Un README n’est jamais un fichier de version');
{
  ok(isVersionDocument('README.md') && isVersionDocument('docs/readme.txt') && isVersionDocument('README') && !isVersionDocument('pyproject.toml') && !isVersionDocument('docs/INSTALL.md'), 'README reconnu (tout dossier, toute extension), rien d’autre');
  ok(JSON.stringify(realVersionFiles(CFG.versionFiles)) === JSON.stringify(['pyproject.toml', 'src/bilingual_kdp/__init__.py']), 'fichiers de version réels : pyproject et __init__ seulement');
  const { R } = project('plan');
  const p = releasePlan(R, CFG);
  ok(p.ok, `la déclaration de [projet] garde la livraison par le programme (${p.why || 'ok'})`);
  const ms = versionMentions(R, CFG);
  ok(ms.some(m => m.file === 'README.md' && m.soft), 'le README listé dans versionFiles devient une mention « au mieux »');
}

// ---------------------------------------------------------------------------
section('2. Cas réel rejoué : badge et « current version » suivent, livraison acceptée');
{
  const { R, g } = project('real');
  const d = deliverRelease(R, { ...CFG, requirements: null }, text, { date: '2026-11-23', run: 'p-t' });
  ok(d.ok && d.from === '1.12.9' && d.version === '1.12.10', `livraison faite (${d.why || `${d.from} → ${d.version}`})`);
  const readme = g('show', 'HEAD:README.md').stdout;
  ok(/badge\/version-1\.12\.10-blue/.test(readme) && /current version \*\*1\.12\.10\*\*/.test(readme), 'badge `version-1.12.10-blue` et « current version **1.12.10** » dans le commit');
  ok(/Python 3\.12\.1 or later/.test(readme), 'rien d’autre ne change dans le README');
  ok(/version = "1\.12\.10"/.test(g('show', 'HEAD:pyproject.toml').stdout) && /"1\.12\.10"/.test(g('show', 'HEAD:src/bilingual_kdp/__init__.py').stdout), 'pyproject et __init__ montés');
  ok(!d.versionWarning && !g('status', '--porcelain').stdout.trim(), 'aucun avertissement, arbre propre');
}

// ---------------------------------------------------------------------------
section('3. README impossible à mettre à jour : avertissement, jamais de refus');
{
  const { R, g } = project('nomention', '# Collection trad\n\nNo version shown here.\n');
  const d = deliverRelease(R, { ...CFG, requirements: null }, text, { date: '2026-11-23', run: 'p-t' });
  ok(d.ok && d.version === '1.12.10' && d.commit, `livraison acceptée malgré le README (${d.why || d.commit})`);
  ok(/README\.md/.test(d.versionWarning || '') && /pas bloquée/.test(d.versionWarning || ''), `avertissement dans le résultat (${d.versionWarning})`);
  ok(!g('status', '--porcelain').stdout.trim(), 'arbre propre');
  // README missing altogether.
  const m = project('noreadme');
  fs.rmSync(path.join(m.R, 'README.md')); m.g('add', '-A'); m.g('commit', '-q', '-m', 'no readme');
  fs.writeFileSync(path.join(m.R, 'texte2.md'), 'x\n');
  const d2 = deliverRelease(m.R, { ...CFG, requirements: null }, text, { date: '2026-11-23', run: 'p-t' });
  ok(d2.ok && /README\.md/.test(d2.versionWarning || ''), `README absent : livraison faite, avertissement (${d2.why || d2.versionWarning})`);
  // Even a treeCheck run keeps it non-blocking (no README rule among the release checks).
  const p3 = project('treecheck', '# Collection trad\n\nNo version shown here.\n');
  const d3 = deliverRelease(p3.R, { ...CFG, requirements: null }, text, { date: '2026-11-23', run: 'p-t', treeCheck: () => ({ ran: true, ok: true }) });
  ok(d3.ok && d3.versionWarning, 'avec le contrôle de l’arbre final : livraison faite, avertissement');
}

// ---------------------------------------------------------------------------
section('4. Les vrais fichiers de version restent vérifiés');
{
  const { R } = project('badpy');
  fs.writeFileSync(path.join(R, 'pyproject.toml'), '[project]\nname = "bilingual-kdp"\n');
  const p = releasePlan(R, CFG);
  ok(!p.ok && /pyproject\.toml/.test(p.why), `pyproject sans version : refusé, nommé (${p.why})`);
  const d = deliverRelease(R, { ...CFG, requirements: null }, text, { date: '2026-11-23', run: 'p-t' });
  ok(!d.ok && /pyproject\.toml/.test(d.why), `livraison refusée sur le vrai fichier de version (${d.why})`);
}

// ---------------------------------------------------------------------------
section('5. Version déjà montée dans l’exécution : le README n’entre pas dans la règle');
{
  const { R, g } = project('prebump');
  const base = g('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(R, 'pyproject.toml'), '[project]\nname = "bilingual-kdp"\nversion = "1.12.10"\n');
  fs.writeFileSync(path.join(R, 'src', 'bilingual_kdp', '__init__.py'), '__version__ = "1.12.10"\n');
  g('add', '-A'); g('commit', '-q', '-m', 'item');
  const to = g('rev-parse', 'HEAD').stdout.trim();
  const b = bumpedInRun(R, CFG, base, to);
  ok(b && b.from === '1.12.9' && b.to === '1.12.10', `README inchangé : la version montée par l’item compte quand même (${JSON.stringify(b)})`);
}

// ---------------------------------------------------------------------------
section('6. Mise à jour au mieux (pure)');
{
  const r = syncDocumentVersion(README, { from: '1.12.9', to: '1.12.10' });
  ok(r.changed && r.found && !/1\.12\.9[^0-9]/.test(r.text.replace('Python 3.12.1', '')), 'badge et ligne « current version » mis à jour');
  const same = syncDocumentVersion('Version : 2.0.0\n', { from: null, to: '2.0.1' });
  ok(same.text === 'Version : 2.0.1\n', `sans ancienne version : la convention « Version : » (${same.text.trim()})`);
  const none = syncDocumentVersion('# rien\n', { from: '1.0.0', to: '1.0.1' });
  ok(!none.changed && !none.found, 'aucune ligne de version : rien écrit, signalé');
}

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
