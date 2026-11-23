#!/usr/bin/env node
// ============================================================================
// scripts/_test_discussion_followup.mjs — a Discussion that prepares an action
// leads to that action when the user decides it (0.198.0)
// ============================================================================
//
// User request (2026-11-23), verbatim: « Il semblerait que les discussions avec
// un musicien ne permettent pas d'enchainer sur des actions / tâches quand il
// faut. Il faudra y remédier. »
//
// The exact case (production, 2026-11-23): a Discussion ended on a plan and two
// questions; the user answered « oui et oui », then « go pour la correction ».
// Each reply was classified ALONE and became a new Discussion, which modifies
// nothing: the plan was never carried out.
//
// Protected:
//   - the user's direct reply is classified WITH the last Discussion's answer
//     (its « ## Action proposée » first, else its end), by the model;
//   - a reply that decides the action launches the pipeline the model chose,
//     with the decision verbatim and the plan, without going through the chef;
//   - the Discussion is then marked followed up: a later reply never relaunches it;
//   - a reply that does not decide it stays a Discussion; no Discussion = no context;
//   - the Discussion's answer is recorded in run.json and its prompt asks
//     « Je lance ? » when it prepares an action;
//   - the plan, written by a model, never counts as the user's own words.
//
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_discussion_followup.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as FU from './discussion-followup.mjs';
import * as CLS from './pipeline-classify.mjs';
import * as ENG from './pipeline-engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// The answer of the real Discussion (production, 2026-11-23), shortened, no private name.
const REAL_ANSWER = `# Ebook : rendre le fichier définitif

## Réponse courte

**D'accord.** Je refais le fichier ebook avant que vous le re-téléversiez. Rien n'est modifié pour l'instant : il me faut d'abord vos deux réponses, en bas de page.

## Ce que j'ai trouvé

| # | Défaut | Correction proposée |
|---|---|---|
| 1 | Le livre se déclare en français | Déclarer l'anglais |
| 8 | Page de titre : « English -> French » | Mettre « → » |

## Ma recommandation

Corriger les défauts 1 à 9, uniformiser les apostrophes à l'affichage seulement (question 1, choix a), valider avec EPUBCheck (question 2, choix a).

NEEDS_USER_INPUT: Question 1 — apostrophes : (a) courbes partout à l'affichage seulement (recommandé), (b) dans le texte, (c) telles quelles ? Question 2 — EPUBCheck : (a) le télécharger et valider (recommandé), (b) non ?
`;

// ---------------------------------------------------------------------------
section('1. Règles pures : section « Action proposée », mots de l’utilisateur, contexte');
{
  const a = '# R\n\nTexte.\n\n## Action proposée\n\n1. Corriger la flèche.\n2. Valider.\n\n### Détail\nx\n\n## Sources\n- a\n';
  ok(FU.proposalOf(a) === '1. Corriger la flèche.\n2. Valider.\n\n### Détail\nx', 'la section « Action proposée » est lue jusqu’à la section suivante de même niveau', FU.proposalOf(a));
  ok(FU.proposalOf(REAL_ANSWER) === null, 'sans section : aucune proposition (la fin de la réponse servira de contexte)');
  const rec = FU.answerRecord(a);
  ok(rec.text === a.trim() && rec.proposal.startsWith('1. Corriger'), 'run.json garde la réponse et la proposition');
  const req = FU.actionRequest({ reply: 'oui et oui', ctx: { run: 'p-20261123T103259-80e891', answer: REAL_ANSWER, proposal: null } });
  ok(req.startsWith('oui et oui\n') && req.includes('Décision de l’utilisateur (verbatim) : « oui et oui »') && req.includes('valider avec EPUBCheck'), 'la demande lancée porte la décision verbatim et le plan', req.slice(0, 300));
  ok(FU.userPart(req).trim() === 'oui et oui', 'seuls les mots de l’utilisateur comptent comme les siens, jamais le plan écrit par le model');
  const long = 'x'.repeat(9000) + '\nFIN';
  ok(FU.contextExcerpt({ answer: long }).endsWith('FIN') && FU.contextExcerpt({ answer: long }).length < 8200, 'réponse longue : le classement en voit la fin (là où sont les questions)');
  const p = CLS.classificationPrompt('oui et oui', {}, undefined, { run: 'p-x', answer: REAL_ANSWER });
  ok(/REPLY to the agent's previous answer/.test(p) && p.includes('valider avec EPUBCheck') && /"suite":true\|false/.test(p), 'le prompt de classement contient la réponse de la Discussion et demande « suite »');
  ok(!/"suite"/.test(CLS.classificationPrompt('oui et oui')), 'sans Discussion : prompt inchangé');
  ok(CLS.parseClassification('{"pipeline":"discussion","mode":"leger","suite":true,"raison":"r"}').suite === true, '« suite » est lu dans la réponse du model');
  ok(ENG.planSteps('discussion').find(s => s.id === 'repondre') && ENG.DISCUSSION_ONE.role.includes(ENG.PROPOSE_ACTION_RULE) && /Je lance \?/.test(ENG.PROPOSE_ACTION_RULE),
    'la Discussion propose son action et demande explicitement « Je lance ? »');
}

// ---------------------------------------------------------------------------
// Throwaway root, a project in service
// ---------------------------------------------------------------------------
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fu-'));
const P = path.join(T, 'proj');
const LOGS = path.join(T, 'logs');
for (const d of [LOGS, P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
const slots = ['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => `dev.${s}`).concat(['discussion.comprendre', 'discussion.rechercher', 'discussion.repondre']);
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { ...Object.fromEntries(slots.map(s => [s, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])), 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } },
  history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
}));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node --test', testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
const H0 = g('rev-parse', 'HEAD').stdout.trim();
const reset = () => { g('reset', '-q', '--hard', H0); g('clean', '-qfd', '-e', '.orchestrateur'); };
const DUMP = path.join(T, 'prompts.ndjson');
const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', ORCH_TEST_LIST: '0', FAKE_CLAUDE_DUMP_PROMPT: DUMP };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL',
  'FAKE_CLAUDE_CLASSIFY', 'FAKE_CLAUDE_CHOICE', 'FAKE_PIPE_ITEMS', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_ANSWER', 'ORCH_REQUEST_ID']) delete baseEnv[k];
const dispatch = (args, env = {}) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 240_000, windowsHide: true }); return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }; };
const runs = () => { try { return fs.readdirSync(path.join(LOGS, 'runs')).filter(r => ENG.RUN_RE.test(r)).sort(); } catch { return []; } };
const state = (r) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', r, 'run.json'), 'utf8'));
const classifyPrompts = () => { try { return fs.readFileSync(DUMP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).prompt).filter(p => /^\[CLASSIFY\]/.test(p)); } catch { return []; } };
const go = (args, env) => { const k0 = runs().length, c0 = classifyPrompts().length; const r = dispatch(args, env); return { ...r, newRuns: runs().slice(k0), classify: classifyPrompts().slice(c0) }; };
const DECIDES = { pipeline: 'dev', mode: 'leger', nature: 'bugfix', raison: 'l’utilisateur valide le plan de la Discussion', suite: true };
const ASKS = { pipeline: 'discussion', mode: 'leger', raison: 'nouvelle question', suite: false };

// The exact production case: a Discussion run of an engine older than 0.198.0 (no
// `answer` in run.json), its answer only in the artefacts.
const OLD = 'p-20261123T103259-80e891';
fs.mkdirSync(path.join(LOGS, 'runs', OLD), { recursive: true });
fs.writeFileSync(path.join(LOGS, 'runs', OLD, 'run.json'), JSON.stringify({ run: OLD, project: 'P', pipeline: 'discussion', mode: 'leger', status: 'done', request: 'il faut que le fichier soit parfait',
  createdAt: new Date(Date.now() - 600_000).toISOString(), endedAt: new Date(Date.now() - 300_000).toISOString() }));
fs.mkdirSync(path.join(P, '.orchestrateur', 'runs', OLD), { recursive: true });
fs.writeFileSync(path.join(P, '.orchestrateur', 'runs', OLD, 'reponse.md'), REAL_ANSWER);

// ---------------------------------------------------------------------------
section('2. Le cas exact : « oui et oui » après le plan de la Discussion lance l’action');
{
  const ctx = FU.followUpContext({ logsDir: LOGS, project: 'P', projectDir: P });
  ok(ctx?.run === OLD && ctx.answer.includes('EPUBCheck'), 'la dernière Discussion (moteur antérieur) est retrouvée avec sa réponse');
  const r = go(['oui et oui'], { FAKE_CLAUDE_CLASSIFY_MAP: JSON.stringify({ 'oui et oui': DECIDES }) });
  ok(r.classify.length >= 1 && r.classify[0].includes('valider avec EPUBCheck') && /REPLY to the agent's previous answer/.test(r.classify[0]), 'le model de classement a lu la réponse de la Discussion', r.classify[0]?.slice(0, 400));
  const run = r.newRuns[0];
  const s = run ? state(run) : null;
  ok(s?.pipeline === 'dev' && s.classification?.suite === true && s.classification.followUpOf === OLD, 'l’action part dans le pipeline choisi (Développement), sans passer par le chef', JSON.stringify(s?.classification || r.out.slice(-600)));
  const demande = run ? fs.readFileSync(path.join(P, '.orchestrateur', 'runs', run, 'demande.md'), 'utf8') : '';
  ok(demande.includes('oui et oui') && demande.includes('Décision de l’utilisateur (verbatim) : « oui et oui »') && demande.includes('valider avec EPUBCheck'), 'la tâche reçoit la décision verbatim et le plan', demande.slice(0, 400));
  ok(state(OLD).followUp?.pipeline === 'dev', 'la Discussion est marquée « suivie »');
  const log = fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const up = log.filter(e => e.type === 'user_prompt' && !e.source).pop();
  ok(up?.text === 'oui et oui', 'le fil montre la réponse de l’utilisateur telle quelle (pas le plan recopié)', up?.text?.slice(0, 200));
  reset();
}

// ---------------------------------------------------------------------------
section('3. Une réponse suivante ne relance jamais la même Discussion');
{
  ok(FU.followUpContext({ logsDir: LOGS, project: 'P', projectDir: P }) === null, 'la dernière exécution est l’action lancée : plus de contexte de Discussion');
  // Even if the Discussion were still the latest run, once followed up it is never relaunched.
  const T3 = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fu3-'));
  fs.mkdirSync(path.join(T3, 'runs', OLD), { recursive: true });
  fs.writeFileSync(path.join(T3, 'runs', OLD, 'run.json'), JSON.stringify(state(OLD)));
  ok(FU.followUpContext({ logsDir: T3, project: 'P', projectDir: P }) === null, 'Discussion déjà suivie : jamais relancée par une autre réponse');
  fs.rmSync(T3, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('4. Nouvelle Discussion qui propose une action : la réponse qui n’agit pas reste une Discussion, la suivante lance');
{
  const answer = '# Réponse\n\nLe titre a une flèche tapée au clavier (`package.json`).\n\n## Action proposée\n\nRemplacer « -> » par « → » dans la page de titre, puis vérifier.\n\n## Sources\n- `package.json`\n\nNEEDS_USER_INPUT: Je lance ? (recommandé)';
  const d = go(['/discussion la page de titre est-elle correcte ?'], { FAKE_PIPE_ANSWER: answer });
  const drun = d.newRuns[0];
  const ds = drun ? state(drun) : null;
  ok(ds?.pipeline === 'discussion' && ds.answer?.proposal?.includes('Remplacer « -> »'), 'la Discussion garde sa réponse et son « Action proposée » dans run.json', JSON.stringify(ds?.answer || d.out.slice(-500)));
  const stepPrompts = fs.readFileSync(DUMP, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).prompt).filter(p => /^PIPELINE_STEP=repondre/m.test(p));
  ok(stepPrompts.some(p => p.includes('Je lance ?')), 'la consigne de l’étape Répondre demande de proposer « Je lance ? »');
  const q = go(['et pour le sommaire ?'], { FAKE_CLAUDE_CLASSIFY_MAP: JSON.stringify({ 'et pour le sommaire': ASKS }) });
  const qs = q.newRuns[0] ? state(q.newRuns[0]) : null;
  ok(q.classify[0]?.includes('Remplacer « -> »') && qs?.pipeline === 'discussion' && !qs.classification?.suite, 'une nouvelle question, contexte lu, reste une Discussion', JSON.stringify(qs?.classification));
  ok(!state(drun).followUp, 'la Discussion n’est pas marquée suivie par une simple question');
  // The question's own Discussion is now the latest one: answering « vas-y » to IT launches.
  const l = go(['vas-y'], { FAKE_CLAUDE_CLASSIFY_MAP: JSON.stringify({ 'vas-y': DECIDES }) });
  const ls = l.newRuns[0] ? state(l.newRuns[0]) : null;
  ok(ls?.pipeline === 'dev' && ls.classification?.followUpOf === q.newRuns[0], '« vas-y » à la dernière Discussion lance l’action', JSON.stringify(ls?.classification || l.out.slice(-500)));
  reset();
}

// ---------------------------------------------------------------------------
section('5. Sans Discussion récente : aucun contexte, « suite » du model ignoré');
{
  const T2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fu2-'));
  ok(FU.followUpContext({ logsDir: T2, project: 'P' }) === null, 'aucune exécution : aucun contexte');
  fs.mkdirSync(path.join(T2, 'runs', 'p-20261101T000000-aaaaaa'), { recursive: true });
  fs.writeFileSync(path.join(T2, 'runs', 'p-20261101T000000-aaaaaa', 'run.json'), JSON.stringify({ project: 'P', pipeline: 'discussion', status: 'done', endedAt: '2026-11-01T00:00:00Z', answer: { text: 'a' } }));
  ok(FU.followUpContext({ logsDir: T2, project: 'P', now: Date.parse('2026-11-20T00:00:00Z') }) === null, 'Discussion de plus d’une semaine : aucun contexte');
  ok(FU.followUpContext({ logsDir: T2, project: 'P', now: Date.parse('2026-11-02T00:00:00Z') })?.answer === 'a', 'Discussion récente : contexte');
  fs.mkdirSync(path.join(T2, 'runs', 'p-20261101T010000-bbbbbb'), { recursive: true });
  fs.writeFileSync(path.join(T2, 'runs', 'p-20261101T010000-bbbbbb', 'run.json'), JSON.stringify({ project: 'P', pipeline: 'dev', status: 'paused' }));
  ok(FU.followUpContext({ logsDir: T2, project: 'P', now: Date.parse('2026-11-02T00:00:00Z') }) === null, 'une exécution plus récente que la Discussion : aucun contexte');
  const v = await CLS.classifyEntry({ root: T, logsDir: T2, text: 'oui', project: 'P', oneShot: async () => ({ ok: true, text: JSON.stringify(DECIDES) }) });
  ok(v.pipeline === 'dev' && !v.suite && !v.followUpOf, 'sans contexte, « suite » d’un model n’est jamais retenu');
}

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
