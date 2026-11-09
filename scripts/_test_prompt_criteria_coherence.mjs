#!/usr/bin/env node
// ============================================================================
// scripts/_test_prompt_criteria_coherence.mjs — a step's instructions and its
// criterion say the same thing (0.170.1)
// ============================================================================
//
// User, verbatim (2026-11-09): « Corriges les defauts du code » — the three
// defects listed in docs/PROMPTS-PROPOSES.md (v0.169.1):
//   1. Incident: the step that writes the reproducing test offered the
//      DEJA_COUVERT exception, refused by its own criterion (Development only,
//      decision Q10 « A »). The prompt and the pause menu now say it is refused.
//   2. Internal research: the sources line asked for URLs, while only file paths
//      count for its criterion.
//   3. Dual mode in a pipeline step: the branch was told « commite dans cette
//      copie » and « n'écris PAS le fichier ARTEFACT= », the step the opposite;
//      the synthesis was told to commit at every step. Now each branch writes the
//      step's artefact in ITS copy (same relative place, git-ignored) and commits
//      only when the step says so; the synthesis follows the step's rules.
//      Checked on every step of every pipeline that can run in dual mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Engine from './pipeline-engine.mjs';
import { CATALOG_PIPELINES, catalogSteps } from './pipeline-catalog.mjs';
import { branchPrompt, synthesisPrompt } from './dual-run.mjs';
import { smartMenu } from './pause-diagnosis.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = 'I:/fixture/proj';
const RUN = 'p-20261109T100000-abc123';
const ART_DIR = `${PROJ}/.orchestrateur/runs/${RUN}`;
const WT = 'I:/fixture/logs/dual/wt/proj/second';
const cfg = { testCommand: 'npm test', testGlobs: ['test/**'], changelog: 'CHANGELOG.md', versionFiles: ['package.json'] };
const ctxOf = (pipeline, extra = {}) => ({ run: RUN, pipeline, mode: 'complet', artDir: ART_DIR, cfg, root: ROOT, cwd: PROJ, limits: {}, tuning: {}, ...extra });
const stepOf = (pipeline, id) => {
  const s = (pipeline === 'discussion' ? Engine.planSteps('discussion') : catalogSteps(pipeline)).find(x => x.id === id);
  assert.ok(s, `step ${pipeline}.${id} not found`);
  return s;
};
const dev = Engine.devCatalog({ mode: 'complet', kind: 'bugfix' });

// ---------------------------------------------------------------------------
test('1. Incident: the reproducing test step never offers DEJA_COUVERT, which its criterion refuses', () => {
  const inc = stepOf('incident', 'corriger-rouge');
  const p = Engine.stepPrompt(ctxOf('incident'), inc);
  assert.ok(!/DEJA_COUVERT/.test(p), `the Incident prompt offers DEJA_COUVERT:\n${p}`);
  assert.match(p, /reproduire|reproduit/i, 'the Incident prompt says the test must reproduce the defect');
  assert.equal(typeof Engine.acceptsCovered, 'function', 'one predicate shared by the prompt and the criterion');
  assert.equal(Engine.acceptsCovered(inc), false, 'criterion: refused in Incident');
  assert.equal(Engine.acceptsCovered(dev.rouge), true, 'criterion: accepted in Development (Q10 « A »)');
});

test('1b. Development keeps decision Q10 « A »: the exception is still offered there', () => {
  const p = Engine.stepPrompt(ctxOf('dev', { item: { n: 1, text: 'double', declared: 1 } }), dev.rouge);
  assert.match(p, /DEJA_COUVERT/);
  assert.match(Engine.stepPrompt(ctxOf('dev'), dev['rouge-vert']), /DEJA_COUVERT/);
});

test('1c. the pause menu of a passing test follows the same rule', () => {
  const d = { kind: 'test_passes', cause: 'le nouveau test passe déjà', repeated: true };
  const text = (m) => JSON.stringify(m.options);
  assert.ok(!/DEJA_COUVERT/.test(text(smartMenu(d, { coveredAllowed: false }))), 'Incident pause: no DEJA_COUVERT');
  assert.match(text(smartMenu(d, {})), /DEJA_COUVERT/, 'Development pause: unchanged');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'pipeline-engine.mjs'), 'utf8');
  assert.match(src, /coveredAllowed:/, 'the engine tells the menu whether the step accepts it');
});

// ---------------------------------------------------------------------------
test('2. Internal research: the sources line asks for file paths, never URLs', () => {
  for (const id of ['explorer', 'lire-interne', 'synthetiser-interne']) {
    const p = Engine.stepPrompt(ctxOf('recherche', { mode: 'interne' }), stepOf('recherche', id));
    assert.ok(!/URL|https?:\/\//.test(p), `${id}: the prompt asks for URLs:\n${p}`);
    assert.match(p, /source\(s\) distincte\(s\) du projet/, `${id}: the sources line names project files`);
  }
  // The criterion counts the same thing: three cited files pass, three URLs do not.
  const files = '- `scripts/a.mjs`\n- `scripts/b.mjs`\n- `docs/c.md`\n';
  const urls = '- https://a.example\n- https://b.example\n- https://c.example\n';
  assert.equal(Engine.countSources(files, { files: true, urls: false }), 3);
  assert.equal(Engine.countSources(urls, { files: true, urls: false }), 0);
  // The web research keeps its URLs.
  assert.match(Engine.stepPrompt(ctxOf('recherche'), stepOf('recherche', 'rechercher')), /URL/);
});

// ---------------------------------------------------------------------------
const stepCtx = (step) => ({ artefact: { from: `${ART_DIR}/${step.artefact}`, to: `${WT}/.orchestrateur/runs/${RUN}/${step.artefact}` } });
const tail = (text) => text.slice(text.indexOf('[MODE DOUBLE'));

test('3. Dual mode, action step: the branch writes its own artefact and does not commit', () => {
  const p = Engine.stepPrompt(ctxOf('dev', { item: { n: 1, text: 'double', declared: 1 } }), dev.vert);
  assert.match(p, /Ne commite pas/);
  const b = branchPrompt(p, 'second', 'd-20261109T100000-abcd', 'action', stepCtx(dev.vert));
  assert.ok(!b.includes('commite dans cette copie'), `contrary commit instruction:\n${tail(b)}`);
  assert.ok(!/N'écris PAS le fichier ARTEFACT/.test(b), 'contrary artefact instruction');
  assert.ok(b.includes(`ARTEFACT=${WT}/.orchestrateur/runs/${RUN}/vert.md`), 'ARTEFACT= points to the branch copy');
  assert.ok(!b.includes(`${ART_DIR}/vert.md`), 'the real artefact path is never given to a branch');
  assert.match(tail(b), /ne commite pas/i);
  assert.ok(!/N'écris PAS le fichier ARTEFACT/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'dual-run.mjs'), 'utf8')), 'runDual no longer appends the contrary line');
});

test('3b. Dual mode, judge step: the branch writes its own artefact, modifies nothing else', () => {
  const rep = stepOf('discussion', 'repondre');
  const p = Engine.stepPrompt(ctxOf('discussion'), rep);
  const b = branchPrompt(p, 'second', 'd-20261109T100000-abcd', 'judge', stepCtx(rep));
  assert.ok(b.includes(`dans ${WT}/.orchestrateur/runs/${RUN}/reponse.md`) && !b.includes(`${ART_DIR}/reponse.md`), 'the step instruction « Écris … dans <artefact> » now holds for the branch');
  assert.ok(!/n'écris pas|N'écris PAS/i.test(tail(b)), `contrary artefact instruction:\n${tail(b)}`);
});

test('3c. Dual mode synthesis of a step: no commit unless the step says so, writes the real artefact', () => {
  const branches = [{ role: 'principal', provider: 'claude', model: 'm1', ok: true, gitBranch: 'dual/x/principal', artefact: 'I:/d/principal.artefact.vert.md' },
    { role: 'second', provider: 'claude', model: 'm2', ok: true, gitBranch: 'dual/x/second', artefact: 'I:/d/second.artefact.vert.md' }];
  const p = Engine.stepPrompt(ctxOf('dev', { item: { n: 1, text: 'double', declared: 1 } }), dev.vert);
  const s = synthesisPrompt({ prompt: p, run: 'd-x', mode: 'action', dir: 'I:/d', branches, failed: [], testCommand: 'npm test', step: { artefact: `${ART_DIR}/vert.md` } });
  const own = s.slice(s.indexOf('### Branche'));
  assert.ok(!/commite le résultat final/.test(own), `the synthesis is told to commit at a step that forbids it:\n${own}`);
  assert.ok(!/git merge/.test(own), 'merging would commit');
  assert.ok(own.includes('I:/d/second.artefact.vert.md'), 'the synthesis reads each branch artefact');
  assert.ok(own.includes(`${ART_DIR}/vert.md`), 'the synthesis writes the real artefact');
  const rep = stepOf('discussion', 'repondre');
  const sj = synthesisPrompt({ prompt: Engine.stepPrompt(ctxOf('discussion'), rep), run: 'd-x', mode: 'judge', dir: 'I:/d', branches, failed: [], step: { artefact: `${ART_DIR}/reponse.md` } });
  const ownJ = sj.slice(sj.indexOf('### Branche'));
  assert.ok(!/ne modifie aucun fichier\. Écris le rapport final/.test(ownJ), 'judge synthesis: « modify no file » vs « write the artefact »');
  assert.ok(ownJ.includes(`${ART_DIR}/reponse.md`));
  assert.match(ownJ, /Synthèse double/);
});

test('3d. Dual mode outside a pipeline: unchanged', () => {
  assert.ok(branchPrompt('fais X', 'second', 'd-x', 'action').includes('commite dans cette copie'));
  const s = synthesisPrompt({ prompt: 'fais X', run: 'd-x', mode: 'action', dir: 'I:/d', branches: [], failed: [], testCommand: null });
  assert.ok(s.includes('commite le résultat final') && s.includes('git merge'));
});

test('3e. every step that can run in dual mode: no contrary instruction to the branch or the synthesis', () => {
  const steps = [];
  for (const s of Object.values(Engine.devCatalog({ mode: 'complet', kind: 'bugfix' }))) if (!s.marker) steps.push(['dev', s]);
  for (const s of [...Engine.planSteps('discussion'), Engine.DISCUSSION_ONE, Engine.DISCUSSION_VERIFY]) steps.push(['discussion', s]);
  for (const p of CATALOG_PIPELINES) {
    let list = [];
    try { list = catalogSteps(p); } catch { continue; }
    for (const s of list) if (s.artefact && s.chain?.length && s.kind !== 'code' && !s.handler) steps.push([p, s]);
  }
  let checked = 0;
  for (const [pipeline, step] of steps) {
    let p;
    try { p = Engine.stepPrompt(ctxOf(pipeline, { item: { n: 1, text: 'item', declared: 1 } }), step); } catch { continue; }
    const mode = step.judge || step.kind === 'judge' ? 'judge' : 'action';
    const b = branchPrompt(p, 'second', 'd-x', mode, stepCtx(step));
    const where = `${pipeline}.${step.id}`;
    assert.ok(!b.includes('commite dans cette copie'), `${where}: branch told to commit`);
    assert.ok(!/N'écris PAS le fichier ARTEFACT/.test(b), `${where}: branch told not to write the artefact`);
    assert.ok(!b.includes(`${ART_DIR}/${step.artefact}`), `${where}: branch given the real artefact`);
    const s = synthesisPrompt({ prompt: p, run: 'd-x', mode, dir: 'I:/d', branches: [], failed: [], testCommand: 'npm test', step: { artefact: `${ART_DIR}/${step.artefact}` } });
    const own = s.slice(s.indexOf("Demande d'origine") + p.length);
    assert.ok(!/commite le résultat final/.test(own), `${where}: synthesis told to commit`);
    assert.ok(own.includes(`${ART_DIR}/${step.artefact}`), `${where}: synthesis not told to write the artefact`);
    checked++;
  }
  assert.ok(checked >= 40, `only ${checked} steps checked`);
});
