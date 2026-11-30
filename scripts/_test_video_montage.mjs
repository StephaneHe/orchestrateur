#!/usr/bin/env node
// ============================================================================
// scripts/_test_video_montage.mjs — Vidéo, variante « montage d'après une
// référence » (2026-11-09)
// ============================================================================
//
// User agreement (2026-11-09), verbatim: « 7. oui », to « Variante du pipeline
// Vidéo : votre accord pour la créer, avec un plan de montage puis une
// relecture validés par vous ». Covers:
//   1. the criteria of each step (pure rules of video-montage.mjs);
//   2. the stopping points: decisions, the counted review loop and its limit;
//   3. the Models page: one case per model step, « Outil » for the tool step,
//      no case for the user's stopping points; suggestions and recommendations;
//   4. the entries: /montage, --mode montage, the classifier's mode;
//   5. the project's .venv (environment of the steps, tools found in it);
//   6. end to end with the real dispatch.mjs and engine (claude double):
//      chain of steps, pause and resume at both stopping points, the review
//      loop and its limit, the .venv seen by the step turns.
// ffprobe is forced off (ORCH_FFPROBE=none) for determinism.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as V from './video-montage.mjs';
import * as PE from './project-env.mjs';
import * as E from './pipeline-engine.mjs';
import { catalogOf } from './pipeline-catalog.mjs';
import { slotsOf, PIPELINES, stepsOf } from './model-pipelines.mjs';
import { explicitChoice } from './pipeline-observe.mjs';
import { parseClassification } from './pipeline-classify.mjs';
import { OPTION_KEYS, matchOptionKey, diagnosePause, smartMenu, checkMenu } from './pause-diagnosis.mjs';
import { USER_ONLY_PAUSES } from './auto-answer.mjs';
import { routePause } from './process-pause.mjs';
import { createModelRouting } from './model-routing.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-montage-'));
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const noProbe = { ...process.env, ORCH_FFPROBE: 'none' };

// ---------------------------------------------------------------------------
section('1. Critères de chaque étape (règles pures)');
{
  ok(V.parseTime('01:05') === 65 && V.parseTime(12.5) === 12.5 && V.parseTime('1:02:03') === 3723 && V.parseTime('abc') === null && V.parseTime(-1) === null, 'horodatages : secondes, « mm:ss », « h:mm:ss » ; invalide refusé');
  const D = path.join(T, 'crit');
  fs.mkdirSync(path.join(D, 'rushes'), { recursive: true });
  for (const f of ['ref.mp4', 'rushes/a.mp4', 'rushes/b.mp4']) fs.writeFileSync(path.join(D, f), MP4);
  fs.writeFileSync(path.join(D, 'faux.mp4'), 'pas une vidéo');
  const acq = '## Référence\n- `ref.mp4` (fournie)\n\n## Rushes\n- `rushes/a.mp4`\n- `rushes/b.mp4`\n';
  const a = V.checkAcquisition(acq, { roots: [D], env: noProbe });
  ok(a.ok && a.reference === 'ref.mp4' && a.rushes.length === 2, 'acquisition : une référence et deux rushes ouverts par le code', a.why);
  ok(/Référence/.test(V.checkAcquisition('## Rushes\n- `rushes/a.mp4`\n', { roots: [D], env: noProbe }).why || ''), 'sans référence : refusé');
  ok(/aussi listée comme rush/.test(V.checkAcquisition('## Référence\n- `ref.mp4`\n## Rushes\n- `ref.mp4`\n', { roots: [D], env: noProbe }).why || ''), 'la référence comme rush : refusé');
  ok(!V.checkAcquisition('## Référence\n- `ref.mp4`\n## Rushes\n- `faux.mp4`\n', { roots: [D], env: noProbe }).ok, 'un rush qui n’est pas une vidéo : refusé');
  const rushes = ['rushes/a.mp4', 'rushes/b.mp4'];
  const sort = { rushes: [{ fichier: 'rushes/a.mp4', garder: true, raison: 'net', moments: [{ debut: '00:01', fin: '00:04' }] }, { fichier: 'rushes/b.mp4', garder: false, raison: 'flou' }] };
  const s = V.checkSorting(sort, { rushes });
  ok(s.ok && s.kept.join() === 'rushes/a.mp4', 'tri : chaque rush une fois, une raison, un rush gardé', s.why);
  ok(/non trié/.test(V.checkSorting({ rushes: [sort.rushes[0]] }, { rushes }).why || ''), 'tri : un rush oublié est refusé');
  ok(/deux fois/.test(V.checkSorting({ rushes: [sort.rushes[0], sort.rushes[0], sort.rushes[1]] }, { rushes }).why || ''), 'tri : un rush trié deux fois est refusé');
  ok(/aucun rush gardé/.test(V.checkSorting({ rushes: sort.rushes.map(x => ({ ...x, garder: false })) }, { rushes }).why || ''), 'tri : aucun rush gardé, rien à monter : refusé');
  ok(/moment invalide/.test(V.checkSorting({ rushes: [{ ...sort.rushes[0], moments: [{ debut: '00:05', fin: '00:02' }] }, sort.rushes[1]] }, { rushes }).why || ''), 'tri : un moment dont la fin précède le début est refusé');
  const plan = { duree_cible: '00:06', sequences: [{ rush: 'rushes/a.mp4', debut: 1, fin: 4, role: 'ouverture', transition: 'cut' }, { rush: 'rushes/a.mp4', debut: '00:05', fin: '00:08', role: 'fin' }] };
  const p = V.checkPlan(plan, { kept: s.kept });
  ok(p.ok && p.total === 6 && p.target === 6 && p.sequences === 2, 'plan : durée cible, séquences sur des rushes gardés, total calculé', p.why);
  ok(/pas un rush gardé/.test(V.checkPlan({ ...plan, sequences: [{ rush: 'rushes/b.mp4', debut: 0, fin: 2, role: 'x' }] }, { kept: s.kept }).why || ''), 'plan : un rush écarté au tri est refusé');
  ok(/duree_cible/.test(V.checkPlan({ sequences: plan.sequences }, { kept: s.kept }).why || ''), 'plan : sans durée cible, refusé');
  ok(/role/.test(V.checkPlan({ ...plan, sequences: [{ rush: 'rushes/a.mp4', debut: 0, fin: 2 }] }, { kept: s.kept }).why || ''), 'plan : une séquence sans rôle est refusée');
  ok(/fichier nouveau/.test(V.checkEdited([{ path: 'rushes/a.mp4' }], { reference: 'ref.mp4', rushes }).why || ''), 'montage : un rush présenté comme vidéo montée est refusé');
  ok(/suis les horodatages/.test(V.checkEdited([{ path: 'out.mp4', duration: 30 }], { reference: 'ref.mp4', rushes, planTotal: 6 }).why || '')
    && V.checkEdited([{ path: 'out.mp4', duration: 7.5 }], { reference: 'ref.mp4', rushes, planTotal: 6 }).ok
    && V.checkEdited([{ path: 'out.mp4' }], { reference: 'ref.mp4', rushes, planTotal: 6 }).ok, 'montage : durée mesurée comparée au plan (15 %, au moins 2 s) ; non mesurée sans ffprobe');
  ok(V.planSummary(plan, p).includes('2 séquence(s)') && V.planSummary(plan, p).includes('a.mp4 1 → 4 — ouverture (cut)'), 'le plan montré à l’utilisateur se lit seul (séquences, durée)');
}

// ---------------------------------------------------------------------------
section('2. Points d’arrêt : décisions, boucle comptée et sa limite');
{
  const G = (point, answer, rounds, max = 3) => V.gateDecision(point, { answer, rounds, max });
  ok(G('plan', null, 0).action === 'ask', 'première visite : pause, question à l’utilisateur');
  ok(G('plan', { key: 'valider', text: '' }, 0).action === 'pass', '« valider le plan » : on continue');
  ok(G('plan', { key: 'corriger', text: 'mets b en premier' }, 0).action === 'redo' && G('plan', { key: 'corriger', text: 'x' }, 0).rounds === 1, '« corriger le plan » + remarques : retour au plan, correction comptée');
  ok(G('relecture', { key: 'corriger', text: '' }, 0).action === 'need-remarks', '« corriger » sans remarque : on redemande quoi corriger, rien n’est refait');
  ok(G('relecture', { key: 'corriger', text: 'x' }, 3).action === 'limit', 'à la limite (3 corrections) : plus de correction, pause « limite »');
  const pr = G('relecture', { key: 'prolonger', text: 'encore la musique' }, 3);
  ok(pr.action === 'redo' && pr.max === 6 && pr.rounds === 4, '« prolonger » + remarques à la limite : 3 corrections de plus, retour au montage');
  ok(G('relecture', { key: 'prolonger', text: 'x' }, 1).action === 'ask', '« prolonger » avant la limite : sans effet, on redemande');
  ok(V.maxRounds({}) === 3 && V.maxRounds({ montage: { maxRelectures: 1 } }) === 1 && V.maxRounds({ montage: { maxRelectures: 9 } }) === 3, 'limite : 3 par défaut, réglable de 1 à 5 (.orchestrateur/pipeline.json → montage.maxRelectures)');
  ok(JSON.stringify(V.POINTS.relecture.redo) === '["monter-plan","controler","relecture"]' && JSON.stringify(V.POINTS.plan.redo) === '["plan","valider-plan"]', 'retours : relecture → montage, vérification, relecture ; plan → plan, validation');
  for (const k of ['valider le plan', 'corriger le plan', 'valider le montage', 'corriger le montage']) ok(OPTION_KEYS[k] === 'resume', `mot de menu « ${k} » : reprend l’exécution`);
  ok(matchOptionKey('corriger le plan : mets b en premier') === 'corriger le plan' && matchOptionKey('corriger le montage') === 'corriger le montage', 'réponse « corriger … : remarques » reconnue');
  const d = diagnosePause({ limit: 'montage_relecture', extra: { point: 'relecture', rounds: 1, max: 3 } });
  const m = smartMenu(d, {});
  ok(d.kind === 'user_decision' && m.options.map(o => o.key).join('|') === 'valider le montage|corriger le montage|abandonner' && !checkMenu(d, m).length, 'menu de la relecture : valider, corriger, abandonner (jamais « continuer » ni « changer le model »)', JSON.stringify(m.options.map(o => o.key)));
  const dl = diagnosePause({ limit: 'montage_plan', extra: { point: 'plan', rounds: 3, max: 3, atLimit: true } });
  ok(smartMenu(dl, {}).options.map(o => o.key).join('|') === 'valider le plan|prolonger|abandonner', 'menu à la limite : valider, prolonger, abandonner');
  ok(USER_ONLY_PAUSES.includes('montage_plan') && USER_ONLY_PAUSES.includes('montage_relecture'), 'jamais de réponse automatique à ces deux points d’arrêt');
  ok(routePause({ limit: 'montage_plan', d, menu: m, pipeline: 'video', lane: 0, history: [], sig: 's', project: 'P', run: 'r', n: 1, aside: [] }).to === 'user', 'jamais tranchés par le chef : toujours l’utilisateur');
}

// ---------------------------------------------------------------------------
section('3. Page Models : une case par étape, « Outil », points d’arrêt sans case');
{
  const video = PIPELINES.find(p => p.id === 'video');
  const steps = Object.fromEntries(stepsOf(video).map(s => [s.id, s]));
  const slots = slotsOf().filter(s => s.pipeline === 'video').map(s => s.id);
  for (const id of ['reference', 'style', 'rushes', 'plan', 'monter-plan', 'controler']) ok(slots.includes(`video.${id}`), `case video.${id}`);
  ok(!slots.includes('video.valider-plan') && !slots.includes('video.relecture') && steps['valider-plan'].user && steps.relecture.user, 'points d’arrêt (vous) : aucune case de model');
  ok(steps.controler.tool && steps.controler.need.llm === null && steps.controler.need.local.includes('media-check'), 'Vérifier : étape faite par un outil (aucun LLM, outils de contrôle seulement)');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'models.js'), 'utf8');
  ok(/data-kind="tool"[^>]*>Outil</.test(js) && /s\.tool \? "Outil de l’étape"/.test(js) && /data-kind="user"/.test(js), 'la carte d’une étape-outil affiche « Outil », celle d’un point d’arrêt « vous »');
  const cat = catalogOf('video');
  ok(cat.modes.montage.join() === V.MONTAGE_PLAN.join() && cat.modes.complet.join() === 'acquerir,analyser,monter,verifier,livrer', 'mode montage : son plan ; les autres modes gardent le plan d’avant');
  for (const id of ['reference', 'style', 'rushes', 'plan', 'monter-plan']) {
    const st = cat.steps.find(s => s.id === id);
    ok(st && st.role && st.checks && st.chain[0] === `video.${id}`, `étape ${id} : contrat (rôle) et critère vérifié par l’orchestrateur`);
  }
  ok(['valider-plan', 'controler', 'relecture'].every(id => cat.steps.find(s => s.id === id)?.kind === 'code'), 'validation, vérification par l’outil et relecture : exécutées par le programme');
  const sugg = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'prompts-proposes.json'), 'utf8')).slotPrompts;
  ok(['reference', 'style', 'rushes', 'plan', 'monter-plan'].every(id => sugg[`video.${id}`]?.principal?.text) && !sugg['video.controler'], 'suggestions de prompt pour les nouvelles cases de model (aucune pour l’outil)');
  const reco = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model-recommendations.json'), 'utf8')).slots;
  ok(reco['video.controler']?.principal?.provider === 'local' && ['reference', 'style', 'rushes', 'plan', 'monter-plan'].every(id => reco[`video.${id}`]), 'recommandations de la page Models pour les 6 cases');
}

// ---------------------------------------------------------------------------
section('4. Entrées : /montage, --mode montage, mode choisi par le model de classement');
{
  const e = explicitChoice({ text: '/montage monte mes prises comme cette vidéo' });
  ok(e.pipeline === 'video' && e.mode === 'montage' && e.explicit, 'préfixe /montage → Vidéo, mode montage');
  const choices = PIPELINES.filter(p => ['video', 'discussion', 'dev'].includes(p.id));
  ok(parseClassification('{"pipeline":"video","mode":"montage","raison":"r"}', {}, choices)?.mode === 'montage', 'le model de classement peut choisir le mode « montage » (par le sens)');
  ok(parseClassification('{"pipeline":"discussion","mode":"montage","raison":"r"}', {}, choices)?.mode === 'complet', '« montage » hors Vidéo : ramené au mode ordinaire');
  ok(E.pipelineLabel('video', 'montage') === 'Montage vidéo — d’après une référence' && E.pipelineLabel('video', 'complet') === 'Montage vidéo', 'libellé de la variante (pipeline renommé « Montage vidéo », 2026-11-30)');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', 'x', '--mode', 'n-importe'], { encoding: 'utf8', env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: T } });
  ok(/montage/.test(r.stderr + r.stdout), '--mode accepte « montage » (et le dit dans son aide)');
}

// ---------------------------------------------------------------------------
section('5. Environnement du projet (.venv)');
{
  const P0 = path.join(T, 'venv-proj');
  const bin = path.join(P0, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'), '');
  ok(PE.venvOf(P0)?.bin === bin && PE.venvOf(path.join(T, 'nulle-part')) === null, '.venv du projet repéré (son python) ; aucun sans .venv');
  const env0 = Object.freeze({ Path: ['C:\\x', bin].join(';'), PYTHONHOME: 'C:\\py' });
  const e1 = PE.withProjectEnv(env0, P0, { platform: 'win32' });
  ok(e1.Path.split(';')[0] === bin && e1.Path.split(';').filter(p => p === bin).length === 1 && e1.VIRTUAL_ENV === path.join(P0, '.venv') && !('PYTHONHOME' in e1) && !('PATH' in e1),
    'environnement d’une étape : le .venv en tête du PATH (une fois), VIRTUAL_ENV posé, PYTHONHOME retiré', JSON.stringify(e1));
  ok(env0.PYTHONHOME === 'C:\\py' && env0.Path.startsWith('C:\\x'), 'l’environnement reçu n’est jamais modifié (copie)');
  ok(PE.withProjectEnv({ PATH: '/usr/bin' }, path.join(T, 'nulle-part')).PATH === '/usr/bin', 'sans .venv : environnement inchangé');
  const runs = [];
  const scan = await PE.scanVenvTools([P0, path.join(T, 'nulle-part')], { bins: ['yt-dlp', 'ffmpeg'], pyMods: ['cv2', 'faster_whisper'],
    run: async (cmd, args) => { runs.push(cmd); return 'cv2\n'; } });
  ok(scan.bins.has('yt-dlp') && !scan.bins.has('ffmpeg') && scan.py.has('cv2') && !scan.py.has('faster_whisper') && runs[0] === path.join(bin, process.platform === 'win32' ? 'python.exe' : 'python'),
    'outils cherchés dans le .venv : exécutables de son dossier, modules par SON python (pas celui du système)');
  const Rt = path.join(T, 'routing-root');
  fs.mkdirSync(Rt, { recursive: true });
  const mr = createModelRouting({ root: Rt, cacheFile: path.join(Rt, 'cat.json'), env: { CODEX_HOME: Rt }, fetch: async () => { throw new Error('offline'); },
    which: async () => ({ bins: new Set(), py: new Set() }), projectDirs: () => [P0],
    venvScan: (dirs, o) => PE.scanVenvTools(dirs, { ...o, run: async () => 'cv2' }) });
  const local = (await mr.getCatalog({ refresh: true }))?.providers?.local?.models || null;
  if (local) {
    const yt = local.find(t => t.id === 'yt-dlp'), cv = local.find(t => t.id === 'opencv'), ff = local.find(t => t.id === 'ffmpeg');
    ok(yt?.installed && /environnement du projet venv-proj/.test(yt.label) && cv?.installed && !ff?.installed, 'page Models : un outil du .venv d’un projet est « installé » (et dit où)', JSON.stringify([yt, cv, ff]));
  } else ok(false, 'catalogue des outils locaux lisible', Object.keys(mr).join(','));
}

// ---------------------------------------------------------------------------
section('6. De bout en bout : enchaînement, deux points d’arrêt, boucle de relecture et sa limite, .venv');
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });
fs.mkdirSync(path.join(T, 'logs'), { recursive: true });
fs.mkdirSync(path.join(T, 'chef'), { recursive: true });
function repo(cfg = {}) {
  const dir = path.join(T, 'P');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
  fs.writeFileSync(path.join(dir, '.gitignore'), '.venv/\n');
  fs.mkdirSync(path.join(dir, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], ...cfg }));
  const vb = path.join(dir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
  fs.mkdirSync(vb, { recursive: true });
  fs.writeFileSync(path.join(vb, process.platform === 'win32' ? 'python.exe' : 'python'), '');
  g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: path.join(T, 'P') }] }));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({ version: 2, history: [], enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES },
  assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, 'video.plan': { provider: 'anthropic', model: 'claude-opus-5-5' } } }));
const ENVDUMP = path.join(T, 'env.ndjson');
const PROMPTS = path.join(T, 'prompts.ndjson');
const SPEC = JSON.stringify({
  reference: { writes: { 'media/ref.mp4': '@mp4', 'rushes/a.mp4': '@mp4', 'rushes/b.mp4': '@mp4' },
    artefact: '# Acquisition\n\n## Référence\n- `media/ref.mp4` (fournie par l’utilisateur)\n\n## Rushes\n- `rushes/a.mp4` (carte SD)\n- `rushes/b.mp4` (carte SD)\n' },
  rushes: { rushes: [{ fichier: 'rushes/a.mp4', garder: true, raison: 'net, proche du style', moments: [{ debut: '00:01', fin: '00:04', note: 'plan large' }] }, { fichier: 'rushes/b.mp4', garder: true, raison: 'mouvement', moments: [] }] },
  plan: { duree_cible: '00:06', sequences: [{ rush: 'rushes/a.mp4', debut: '00:01', fin: '00:04', role: 'ouverture', transition: 'cut' }, { rush: 'rushes/b.mp4', debut: 0, fin: 3, role: 'chute', transition: 'fondu' }] },
});
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', ORCH_FFPROBE: 'none',
  FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', FAKE_PIPE_JSON: SPEC, FAKE_CLAUDE_ENV_DUMP: ENVDUMP, FAKE_CLAUDE_DUMP_PROMPT: PROMPTS };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME', 'VIRTUAL_ENV']) delete baseEnv[k];
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
let RUN = null;
function say(args) {
  const n0 = logOf().length;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args, '--test', 'montage vidéo'], { env: baseEnv, encoding: 'utf8', timeout: 240_000, windowsHide: true });
  const evs = logOf().slice(n0);
  RUN = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run || RUN;
  const st = RUN ? JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', RUN, 'run.json'), 'utf8')) : null;
  return { code: r.status, out: `${r.stdout}${r.stderr}`, evs, st, result: evs.filter(e => e.type === 'result').pop()?.result || '' };
}
const ids = (st) => (st?.steps || []).map(s => `${s.id}:${s.status}`).join(' ');

let dir = repo();
let x = say(['monte mes deux prises comme la vidéo de référence', '--pipeline', 'video', '--mode', 'montage']);
ok(x.code === 2 && x.st?.mode === 'montage' && x.st.pausedLimit === 'montage_plan' && ids(x.st) === 'reference:ok style:ok rushes:ok plan:ok', `enchaînement jusqu’au plan, puis pause « plan de montage » (${ids(x.st)})`, x.out.slice(-1500));
ok(/valider le plan/.test(x.result) && /corriger le plan/.test(x.result) && /2 séquence\(s\)/.test(x.result) && /plan-montage\.json/.test(x.result), 'question claire : le plan résumé, son fichier, « valider le plan » ou « corriger le plan »', x.result.slice(0, 1500));
ok(x.evs.some(e => e.type === 'user_prompt' && /d’après une référence/.test(JSON.stringify(e.pipeline || {}))) || x.evs.some(e => e.subtype === 'pipeline_start' && /d’après une référence/.test(e.text)), 'frise : « Montage vidéo — d’après une référence »');
ok(x.st.steps.find(s => s.id === 'plan')?.served === 'claude-opus-5-5', 'le plan est écrit par le model de sa case (video.plan)');
const envs = fs.readFileSync(ENVDUMP, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.step);
const venvBin = path.join(dir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
ok(envs.length >= 4 && envs.every(e => e.virtualEnv === path.join(dir, '.venv') && path.resolve(e.pathHead || '') === path.resolve(venvBin)), 'chaque tour d’étape voit le .venv du projet (VIRTUAL_ENV, en tête du PATH)', JSON.stringify(envs.slice(0, 2)));
ok(fs.readFileSync(PROMPTS, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(p => /PIPELINE_STEP=/.test(p.prompt)).every(p => /ENV_PROJET=.*\.venv/.test(p.prompt)), 'la consigne de chaque étape nomme l’environnement du projet');

x = say(['corriger le plan']);
ok(x.code === 2 && x.st.pausedLimit === 'montage_plan' && /sans dire quoi/.test(x.result) && !x.st.steps.filter(s => s.id === 'plan')[1], '« corriger le plan » sans remarque : on redemande quoi corriger, le plan n’est pas refait', x.result.slice(0, 600));
x = say(['corriger le plan : mets la prise b en ouverture']);
ok(x.code === 2 && x.st.pausedLimit === 'montage_plan' && x.st.steps.filter(s => s.id === 'plan').length === 2 && x.st.montage?.plan?.rounds === 1, 'corriger le plan (avec remarques) : retour au plan, refait, nouvelle pause', ids(x.st));
ok(fs.readFileSync(path.join(dir, '.orchestrateur', 'runs', RUN, 'remarques-plan.md'), 'utf8').includes('prise b en ouverture') && x.st.resumeMessages?.some(m => /prise b en ouverture/.test(m.text)), 'les remarques de l’utilisateur sont transmises à l’étape refaite');
x = say(['valider le plan']);
ok(x.code === 2 && x.st.pausedLimit === 'montage_relecture' && /monter-plan:ok controler:ok$/.test(ids(x.st)), `« valider le plan » : montage, vérification par l’outil, puis pause « relecture » (${ids(x.st)})`, x.out.slice(-1200));
const ctl = JSON.parse(fs.readFileSync(path.join(dir, '.orchestrateur', 'runs', RUN, 'controle.json'), 'utf8'));
ok(ctl.fichier === 'media/monter-plan.mp4' && ctl.outil === null && /ffprobe introuvable/.test(ctl.mesure) && ctl.duree_plan === 6, 'vérification par l’outil : rapport (fichier, durée du plan ; sans ffprobe, dit tel quel)', JSON.stringify(ctl));
ok(/valider le montage/.test(x.result) && /corriger le montage/.test(x.result) && /media\/monter-plan\.mp4/.test(x.result), 'relecture : la vidéo à regarder, « valider le montage » ou « corriger le montage »', x.result.slice(0, 800));
x = say(['corriger le montage : la musique couvre la voix']);
ok(x.code === 2 && x.st.pausedLimit === 'montage_relecture' && x.st.steps.filter(s => s.id === 'monter-plan').length === 2 && x.st.montage.relecture.rounds === 1, 'corriger le montage : retour au montage, vérification, nouvelle relecture (correction 1/3)', ids(x.st));
ok(x.evs.some(e => e.subtype === 'pipeline_loop' && /correction 1\/3/.test(e.text)), 'la boucle de relecture est comptée et tracée');
x = say(['valider le montage']);
ok(x.code === 0 && x.st.status === 'done' && /relecture:ok livrer:ok$/.test(ids(x.st)), `« valider le montage » : livré (${ids(x.st)})`, x.out.slice(-1200));
ok(/Montage validé/.test(x.result) && /après 1 correction/.test(x.result) && g(dir, 'log', '-1', '--format=%s').stdout.trim() !== 'init', 'résultat : montage validé par vous, après 1 correction ; livré en un commit', x.result.slice(0, 600));

// The limit of the review loop (montage.maxRelectures = 1), then « prolonger ».
RUN = null;
dir = repo({ montage: { maxRelectures: 1 } });
x = say(['monte mes prises comme la référence', '--pipeline', 'video', '--mode', 'montage']);
x = say(['valider le plan']);
x = say(['corriger le montage : plus court']);
ok(x.code === 2 && x.st.montage.relecture.rounds === 1 && x.st.pausedLimit === 'montage_relecture', 'limite 1 : une correction faite');
x = say(['corriger le montage : encore plus court']);
ok(x.code === 2 && x.st.pausedLimit === 'montage_relecture' && /limite : 1 correction\)/.test(x.result) && /« \*\*prolonger\*\* »/.test(x.result) && !/« \*\*corriger le montage\*\* »/.test(x.result) && x.st.steps.filter(s => s.id === 'monter-plan').length === 2,
  'limite atteinte : plus de correction, pause qui propose « valider le montage », « prolonger » ou « abandonner »', x.result.slice(0, 1200));
x = say(['prolonger : encore plus court']);
ok(x.code === 2 && x.st.montage.relecture.max === 4 && x.st.montage.relecture.rounds === 2 && x.st.steps.filter(s => s.id === 'monter-plan').length === 3, '« prolonger » + remarques : corrections de plus accordées, retour au montage', JSON.stringify(x.st.montage));
x = say(['abandonner']);
ok(x.st.status === 'abandoned', '« abandonner » : l’exécution est close, rien n’est livré', x.st.status);

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
