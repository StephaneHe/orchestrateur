// ============================================================================
// scripts/discussion-followup.mjs — a Discussion that prepares an action can
// lead to that action (0.198.0)
// ============================================================================
//
// User request (2026-11-23), verbatim: « Il semblerait que les discussions avec
// un musicien ne permettent pas d'enchainer sur des actions / tâches quand il
// faut. Il faudra y remédier. »
//
// Seen in production: the user's direct replies to a musician in service
// (« oui et oui », « go pour la correction ») were classified ALONE, without the
// answer they replied to, so each one became a new Discussion, which modifies
// nothing: the validated plan was never carried out.
//
// The fix, by MEANING (never keywords, rule of 0.66.0):
//   - the Discussion's answer proposes its action explicitly (section
//     « ## Action proposée », then « Je lance ? »), recorded in run.json;
//   - the user's next direct message is classified WITH that answer as
//     context; the classifier model says whether the reply decides the
//     prepared action ("suite": true) and which pipeline carries it out;
//   - the action is then launched in that pipeline with the plan and the
//     user's decision verbatim (actionRequest), without the user rephrasing
//     anything nor going through the chef. The Discussion is marked
//     « followed up » so a later reply never relaunches it.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.mjs';

export const PROPOSAL_HEADING = 'Action proposée';
/** How long a Discussion's answer stays the context of the user's next message. */
export const FOLLOWUP_WINDOW_MS = 7 * 24 * 3600_000;
/** What run.json keeps of the answer (the launched task gets it whole up to this). */
export const ANSWER_MAX = 20_000;
/** What the classifier sees of the answer (the proposal first, else the end, where the questions are). */
export const CONTEXT_MAX = 8_000;
const RUN_RE = /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/;
const SCAN_MAX = 400;

/** The text of the « ## Action proposée » section of an answer, or null. */
export function proposalOf(answer) {
  const lines = String(answer || '').split(/\r?\n/);
  const start = lines.findIndex(l => /^#{2,3}\s+action\s+propos[ée]e\b/i.test(l.normalize('NFC').trim()));
  if (start < 0) return null;
  const level = /^(#+)/.exec(lines[start].trim())[1].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => { const m = /^(#+)\s/.exec(l.trim()); return m && m[1].length <= level; });
  const body = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return body || null;
}

/** What run.json keeps of a finished Discussion (engine, at the end of the run). */
export function answerRecord(answer) {
  const text = String(answer || '').trim();
  if (!text) return null;
  const proposal = proposalOf(text);
  return { text: text.slice(0, ANSWER_MAX), ...(text.length > ANSWER_MAX ? { cut: text.length } : {}), ...(proposal ? { proposal: proposal.slice(0, ANSWER_MAX) } : {}) };
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** The latest run of this project (any pipeline, any state), or null. */
export function latestRunOf(logsDir, project) {
  const dir = path.join(logsDir, 'runs');
  let runs = [];
  try { runs = fs.readdirSync(dir).filter(r => RUN_RE.test(r)).sort().reverse(); } catch { return null; }
  for (const r of runs.slice(0, SCAN_MAX)) {
    const s = readJson(path.join(dir, r, 'run.json'));
    if (s && s.project === project) return { run: r, state: s };
  }
  return null;
}

/**
 * The Discussion the user's next message may answer: the project's LATEST run,
 * a finished Discussion, not followed up yet, ended less than a week ago.
 * → { run, answer, proposal } | null. `projectDir`: for a run of an engine
 * older than 0.198.0, its answer is read in the artefacts (reponse.md).
 */
export function followUpContext({ logsDir, project, projectDir = null, now = Date.now() }) {
  const last = latestRunOf(logsDir, project);
  if (!last) return null;
  const s = last.state;
  if (s.pipeline !== 'discussion' || s.status !== 'done' || s.followUp) return null;
  const ended = Date.parse(s.endedAt || s.updatedAt || '');
  if (!Number.isFinite(ended) || now - ended > FOLLOWUP_WINDOW_MS) return null;
  let answer = s.answer?.text || '';
  if (!answer && projectDir) {
    try { answer = fs.readFileSync(path.join(projectDir, '.orchestrateur', 'runs', last.run, 'reponse.md'), 'utf8').trim().slice(0, ANSWER_MAX); } catch { /* no artefact */ }
  }
  if (!answer) return null;
  return { run: last.run, answer, proposal: s.answer?.proposal || proposalOf(answer) };
}

/** The part of the answer the classifier reads (never the whole when it is long). */
export function contextExcerpt(ctx) {
  if (ctx.proposal) return `PROPOSED ACTION (section « ${PROPOSAL_HEADING} » of the answer):\n${ctx.proposal.slice(0, CONTEXT_MAX)}`;
  const a = String(ctx.answer || '');
  return a.length > CONTEXT_MAX ? `[… beginning of the answer omitted …]\n${a.slice(-CONTEXT_MAX)}` : a;
}

/** The classifier's instructions when the message replies to a Discussion (a rule of MEANING). */
export function followUpRule(ctx) {
  return 'CONTEXT: the message below is the user\'s REPLY to the agent\'s previous answer, a Discussion (which modifies nothing). That answer:\n' +
    `<<<\n${contextExcerpt(ctx)}\n>>>\n` +
    'If the reply DECIDES to carry out the action prepared in that answer — approves it, says to go, answers its questions or picks among its options so the work can start, or asks for a change the answer prepared — ' +
    'classify THE ACTION to perform (as if the plan of that answer were the request) and set "suite": true. ' +
    'If the reply asks a new question, refuses, or talks about something else, classify the reply on its own and set "suite": false.\n';
}

export const FOLLOWUP_MARK = '[Orchestrateur — suite de la Discussion';

/**
 * The user's own words in a request: everything before the follow-up mark. The
 * plan after it was written by a model — it never counts as the user's words
 * (an authorization quoted from it would be a model authorizing itself).
 */
export function userPart(request) {
  const s = String(request || '');
  const i = s.indexOf(FOLLOWUP_MARK);
  return i < 0 ? s : s.slice(0, i);
}

/**
 * The request the launched pipeline receives: the user's decision verbatim,
 * then the plan prepared by the Discussion (its answer, verbatim).
 */
export function actionRequest({ reply, ctx }) {
  const plan = ctx.proposal || ctx.answer;
  return `${String(reply).trim()}\n\n` +
    `${FOLLOWUP_MARK} ${ctx.run} : l’utilisateur a décidé d’agir. Exécute l’action préparée ci-dessous, telle que proposée et selon sa décision (verbatim ci-dessus).]\n\n` +
    `Décision de l’utilisateur (verbatim) : « ${String(reply).trim()} »\n\n` +
    `${ctx.proposal ? 'Action proposée par la Discussion' : 'Réponse de la Discussion (plan à exécuter)'} :\n<<<\n${plan}\n>>>` +
    (ctx.proposal && ctx.answer && ctx.answer !== ctx.proposal ? `\n\nRéponse complète de la Discussion, pour le contexte :\n<<<\n${ctx.answer}\n>>>` : '');
}

/** Marks the Discussion as followed up (never relaunched by a later reply). */
export function markFollowedUp(logsDir, run, rec) {
  const f = path.join(logsDir, 'runs', run, 'run.json');
  const s = readJson(f);
  if (!s) return false;
  try { writeFileAtomic(f, JSON.stringify({ ...s, followUp: { at: new Date().toISOString(), ...rec } }, null, 2)); return true; } catch { return false; }
}
