// ============================================================================
// scripts/delivery-stale-review.mjs — stale tests reviewed before a DIRECT
// delivery's verification (0.223.0)
// ============================================================================
//
// Chef's task (2026-11-28), after the user's question « avec ce qui est déjà dans
// la queue et va passer en prod, ça n'arrivera plus n'est-ce pas ? » about the
// refusal of v0.222.0 (`_test_parallel_suites.mjs` stale since the new report
// format, not seen before the production check): the review of tests before
// verification (0.220.0, stale-tests.mjs) only ran inside the pipelines. It now
// runs too for a task outside any pipeline, when its delivery is verified
// (verify-job.mjs with --commit, main checkout), with the SAME step and the SAME
// case of the Models page (`dev.relecture-tests`, Sonnet when empty):
//   1. scope (no AI): the uncommitted change against HEAD, the existing tests
//      that depend on it (staleScope) and the READERS of the changed modules
//      (regression-targets.mjs readerLinks: a test that checks a module's text
//      or declares `// reads-output-of:`);
//   2. review (AI, read-only: Read, Grep, Glob only): the same instructions as
//      the pipeline step, answered as the same JSON {"invalides": [...]};
//   3. trial (the program, no AI): the listed tests and the readers, really run
//      through the project's targeted test command. Red ⇒ the verification is
//      red at once, nothing is committed, and the musician is woken with the
//      list: in a direct task the musician is its own correction pass.
// A review that cannot be made (model unavailable, timeout, invalid answer) is
// said in the verification's output and never blocks: the trial of the readers
// and the verification itself still run.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import * as Stale from './stale-tests.mjs';
import * as Speed from './pipeline-speed.mjs';
import { readerLinks, referenceGraph, repoFiles } from './regression-targets.mjs';
import { globToRegExp } from './regression-perimeters.mjs';
import { runTestCommandSync } from './test-process.mjs';
import { resolveClaudeBin } from './language.mjs';

export const REVIEW_TIMEOUT_MS = 10 * 60_000;
export const REVIEW_MAX_TURNS = 40;
/** Above this, the diff is not put in the prompt: the model reads the listed files itself. */
export const MAX_DIFF_CHARS = 200_000;
export const MAX_LISTED_TESTS = 300;
export const READ_ONLY_TOOLS = 'Read,Grep,Glob';


/** The project's versioned pipeline config, or null (no test globs: nothing to review). */
export function projectConfig(cwd) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(cwd, '.orchestrateur', 'pipeline.json'), 'utf8'));
    return Array.isArray(cfg?.testGlobs) && cfg.testGlobs.length ? cfg : null;
  } catch { return null; }
}

/**
 * The model of the review: the case `dev.relecture-tests` of the Models page, else the
 * step's default (Sonnet), exactly like the pipeline step. `resolveCase` is the engine's.
 * → { slot, model, provider, source }
 */
export function reviewModel(routing, resolveCase) {
  const r = resolveCase(routing?.assignments || {}, [Stale.REVIEW_SLOT]);
  return r.source === 'project-default' ? { ...r, model: Stale.REVIEW_MODEL, provider: 'claude', source: 'step-default' } : r;
}

/** The review prompt (French: read by the model). Pure. */
export function reviewPrompt({ jobId = null, scope, readers = [], diff = '', newFiles = [] }) {
  const L = [`[RELECTURE DES TESTS — vérification de livraison${jobId ? ` ${jobId}` : ''}, tâche hors pipeline]`, Stale.REVIEW_ROLE];
  L.push(`Tu n’as que la lecture (${READ_ONLY_TOOLS}) : ne modifie AUCUN fichier. Réponds UNIQUEMENT par ce JSON : ${Stale.REVIEW_JSON} (liste vide si aucun).`);
  const deps = scope.dependents || [];
  L.push(`Tests existants, non modifiés, qui importent ou nomment un fichier modifié (${deps.length}) :\n${deps.length ? deps.slice(0, MAX_LISTED_TESTS).map(t => `- ${t}`).join('\n') + (deps.length > MAX_LISTED_TESTS ? `\n- … et ${deps.length - MAX_LISTED_TESTS} autre(s)` : '') : '- aucun'}`);
  if (readers.length) L.push(`Tests qui vérifient le texte d’un fichier modifié ou lisent sa sortie (détection du programme, ils seront lancés quoi qu’il arrive) :\n${readers.map(r => `- ${r.test} : ${r.why}`).join('\n')}`);
  if (scope.uncovered?.length) L.push(`Fichiers de code neufs qu’aucun test n’atteint :\n${scope.uncovered.map(f => `- ${f}`).join('\n')}`);
  if (newFiles.length) L.push(`Fichiers nouveaux (à lire toi-même) :\n${newFiles.map(f => `- ${f}`).join('\n')}`);
  L.push(diff.length > MAX_DIFF_CHARS
    ? `Le diff (${diff.length} caractères) est trop long pour ce message : lis toi-même les fichiers modifiés : ${(scope.sources || []).join(', ')}.`
    : `Diff du changement (git diff HEAD, code hors tests et docs) :\n\`\`\`diff\n${diff}\n\`\`\``);
  return L.join('\n\n');
}

/** The read-only one-shot review through the claude CLI (subscription, isolated). → {ok, text} | {ok:false, why} */
export function claudeReview({ cwd, prompt, model, env = process.env, timeoutMs = REVIEW_TIMEOUT_MS }) {
  const bin = resolveClaudeBin(env);
  const args = ['--print', '--output-format', 'stream-json', '--model', model,
    '--setting-sources', 'project,local', '--strict-mcp-config', '--disable-slash-commands',
    '--allowed-tools', READ_ONLY_TOOLS, '--disallowed-tools', 'Edit,Write,Bash,NotebookEdit',
    '--max-turns', String(REVIEW_MAX_TURNS), '--verbose'];
  const childEnv = { ...env };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_SUITE_LOCK_HELD']) delete childEnv[k];
  const isJs = /\.(mjs|js|cjs)$/i.test(bin);
  // The prompt goes through stdin: a diff easily exceeds the Windows command-line limit.
  const r = spawnSync(isJs ? process.execPath : bin, isJs ? [bin, ...args] : args, { cwd, env: childEnv, input: prompt, encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) return { ok: false, why: r.error.code === 'ETIMEDOUT' ? 'délai dépassé' : r.error.message };
  let text = '', isErr = false;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'result') { text = typeof ev.result === 'string' ? ev.result : text; isErr = !!ev.is_error; }
  }
  if (r.status !== 0 || isErr || !text.trim()) return { ok: false, why: (isErr ? text : r.stderr || `code ${r.status}`).replace(/\s+/g, ' ').slice(0, 300) };
  return { ok: true, text: text.trim() };
}

const gitOut = (cwd, args) => {
  const r = gitSync(['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? String(r.stdout || '') : '';
};

/**
 * The whole pass, synchronous (it runs inside the verification's suite lock).
 * deps (tests): review({cwd, prompt, model, env}) → {ok, text}|{ok:false, why}; runTrial({cwd, command, env}) → {ok, code, out}.
 * → { ran, skipped?, model?, listed, readers, reviewWhy?, trial: null | {files, command, ok, code, failing, out}, lines }
 */
export function deliveryStaleReview({ cwd, cfg = projectConfig(cwd), model = null, jobId = null, env = process.env, timeoutMs = REVIEW_TIMEOUT_MS, trialTimeoutMs = 30 * 60_000 }, deps = {}) {
  const lines = ['=== Relecture des tests avant la vérification de livraison (même étape que les pipelines, case dev.relecture-tests)'];
  const none = (why) => ({ ran: false, skipped: why, listed: [], readers: [], trial: null, lines: [...lines, `   rien à relire : ${why}`] });
  if (!cfg) return none('projet sans « testGlobs » dans .orchestrateur/pipeline.json');
  const isTest = (f) => (cfg.testGlobs || []).some(g => globToRegExp(g).test(f));
  const scope = Stale.staleScope({ cwd, cfg, from: 'HEAD', isTest });
  if (!scope.sources.length) return none('aucun fichier de code modifié (hors tests et docs)');
  const tests = Speed.runnableTests(cwd, isTest);
  const files = repoFiles(cwd);
  const links = readerLinks(cwd, scope.changed, { since: 'HEAD', suites: tests, graph: referenceGraph(cwd, files) });
  const readers = [...links].flatMap(([test, ls]) => ls.map(l => ({ test, why: l.why })));
  if (!Stale.needsStalePass(scope) && !readers.length) return none('aucun test existant ne dépend du changement');
  let listed = [], reviewWhy = null;
  if (!model) reviewWhy = 'modèle de la case non résolu';
  else if (model.provider !== 'claude') reviewWhy = `la case ${model.slot} désigne ${model.provider}:${model.model}, que la vérification de livraison n’appelle pas (seulement Claude)`;
  else {
    const diff = gitOut(cwd, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', ...scope.sources]);
    const tracked = new Set(gitOut(cwd, ['ls-files', '-c']).split('\n').map(s => s.trim()));
    const prompt = reviewPrompt({ jobId, scope, readers, diff, newFiles: scope.sources.filter(f => !tracked.has(f)) });
    const r = (deps.review || claudeReview)({ cwd, prompt, model: model.model, env, timeoutMs });
    const parsed = r.ok ? Stale.parseReview(r.text) : null;
    if (parsed) listed = parsed;
    else reviewWhy = r.ok ? `réponse non conforme (« ${String(r.text).slice(0, 120)} »)` : r.why;
  }
  lines.push(reviewWhy ? `   relecture IA NON faite (${model?.model || '—'}) : ${reviewWhy} — l’essai des lecteurs et la vérification continuent`
    : `   relecture IA (${model.model}) : ${listed.length} test(s) probablement invalidé(s)${listed.length ? '' : ' (aucun)'}`);
  for (const x of listed) lines.push(`     - ${x.test} : ${x.raison}`);
  if (readers.length) lines.push(`   lecteurs des fichiers modifiés (programme) : ${readers.length}`, ...readers.map(r => `     - ${r.test} : ${r.why}`));
  const toRun = [...new Set([...listed.map(x => x.test), ...readers.map(r => r.test)])].filter(f => tests.includes(f)).sort();
  if (!toRun.length) return { ran: true, model, listed, readers, reviewWhy, trial: null, lines: [...lines, '   essai : aucun test à lancer'] };
  const t = Speed.targetedCommand(cwd, cfg, toRun);
  if (!t.command) return { ran: true, model, listed, readers, reviewWhy, trial: null, lines: [...lines, `   essai NON fait : ${t.why} (la vérification qui suit les couvre si elle les choisit)`] };
  lines.push(`   essai par le programme : ${toRun.length} test(s) — ${t.command}`);
  const res = (deps.runTrial || ((o) => runTestCommandSync({ ...o, shell: true, timeoutMs: trialTimeoutMs, keep: 200_000 })))({ cwd, command: t.command, env });
  const ok = !!res.ok;
  const failing = ok ? [] : Speed.failingTestFiles(tests, Speed.readTexts(cwd, tests), String(res.out || ''), res.code ?? 1);
  lines.push(ok ? '   essai : VERT' : `   essai : ROUGE${failing.length ? ` (${failing.join(', ')})` : ''} — vérification arrêtée, rien n’est commité : corrige ces tests (ou justifie leur suppression dans le CHANGELOG), puis relance la vérification`);
  return { ran: true, model, listed, readers, reviewWhy, trial: { files: toRun, command: t.command, ok, code: res.code ?? null, failing, out: String(res.out || '') }, lines };
}

/** What the job record keeps of the pass (no output). Pure. */
export function reviewSummary(r) {
  if (!r) return null;
  return { ran: !!r.ran, ...(r.skipped ? { skipped: r.skipped } : {}), model: r.model?.model || null, listed: r.listed, readers: r.readers.map(x => x.test),
    ...(r.reviewWhy ? { reviewWhy: r.reviewWhy } : {}), trial: r.trial ? { files: r.trial.files, ok: r.trial.ok, failing: r.trial.failing } : null };
}
