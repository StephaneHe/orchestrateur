// ============================================================================
// scripts/context-policy.mjs — the context sent with each model request is
// calibrated to what the task needs (0.99.0)
// ============================================================================
//
// User request (2026-10-13, TODO t-182fa2): « Il faut qu'on mette en place une
// gestion plus fine des contextes : a chaque requete, il faut que soit fait un
// travail sur le context necessaire et minimal a envoyer a chaque requete vers
// un model. » Precision (2026-10-14): « Le model au moment de faire le travail
// […] n'a pas besoin de connaitre tout le context du projet la plus part du
// temps, sauf cas particulier qu'il faut identifier. […] mais pas fiorcement
// l'historique, par exemple, de tous les developpements differents. Sauf
// peut-etre si ces developpements font parti de la meme tache initiale ».
//
// What a request carries, besides the project's own CLAUDE.md (always loaded
// by the CLI from the project directory):
//   1. the RESUMED SESSION — every earlier exchange of that session. It is the
//      big one: a musician resuming its single session re-sends the history of
//      all its past developments (measured: ~920k tokens on one turn);
//   2. the prompt and the rules dispatch.mjs appends to it.
//
// Ordinary musician turn (sessionDecision):
//   - the session is resumed only when the request CONTINUES the task of the
//     session: the musician is waiting for an answer to its own question (state
//     `input`, or a question to the chef answered by `[CHEF_ANSWER]`), the
//     Routage marked the task « meme_tache » (decided by the model, never by
//     keywords), or the user talks to the musician directly (a dialogue);
//   - any other request (a new task from the chef's Routage, from the queue…)
//     starts a FRESH session: the task text is autonomous (the Decomposer must
//     make it so), the project's CLAUDE.md is loaded, the code is on disk;
//   - a continuation whose session is too long (last request over
//     CONTEXT_MAX_TOKENS) starts fresh too, with the context of the current
//     task regenerated from the log (taskBrief): its requests and answers only.
// Pipeline step (stepSessionGroup): ONE session per run, item and model for the
// TDD steps (4a/4b/4c, user decision 2026-11-25: the project context is not
// reloaded at every step), per reviewed group for the review (a fresh eye), and a
// session of its own for Livrer — item 3 no longer re-reads the
// exchanges of items 1 and 2: the plan, the test list and the code on disk carry what it needs.
// Rules appended to a step's prompt (stepRules): only those the step can use.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../public/turn-core.js';   // sets globalThis.TurnCore (questionOf)
import { writeFileAtomic } from './atomic-file.mjs';
const TurnCore = globalThis.TurnCore;

export const CONTEXT_MAX_TOKENS_DEFAULT = 150_000;
// A big continuation idle for longer than this has lost its prompt cache: resuming it
// rewrites the whole context, so it starts fresh instead.
export const SESSION_MAX_IDLE_SECONDS_DEFAULT = 3600;
export const SESSION_IDLE_MIN_TOKENS_DEFAULT = 80_000;
export function contextMaxTokens(env = process.env) {
  const n = Number(env.ORCH_CONTEXT_MAX_TOKENS);
  return Number.isFinite(n) && n >= 1000 ? n : CONTEXT_MAX_TOKENS_DEFAULT;
}

/** Size of the context sent with the LAST model request seen in the log lines (tokens), or null. */
export function lastContextTokens(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (typeof l !== 'string' || !l.includes('"assistant"') || !l.includes('"usage"')) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    const u = e?.type === 'assistant' ? e.message?.usage : null;
    if (!u) continue;
    const n = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (n > 0) return n;
  }
  return null;
}

/** Timestamp of the last MAIN model call (assistant event) in the log lines, or null. Sub-agent events are ignored. */
export function lastCallAt(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (typeof l !== 'string' || !l.includes('"assistant"')) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e?.type !== 'assistant' || e.parent_tool_use_id || typeof e.timestamp !== 'string') continue;
    return e.timestamp;
  }
  return null;
}

// ---------- settings, read at every launch (no restart) ----------------------
// <root>/session-policy.json (local, gitignored): { version, enabled, maxIdleSeconds,
// idleMinTokens, maxTokens }. Absent or damaged: the defaults, with a trace. `enabled: false`
// brings back the earlier rules (no idle rule, the chef out of the thresholds).
// ORCH_CONTEXT_MAX_TOKENS stays the first source of the ceiling. Command:
// node scripts/context-policy.mjs settings [set <key> <value>] [--root <dir>]
export const SETTINGS_FILE = 'session-policy.json';
export const SETTINGS_DEFAULTS = Object.freeze({ enabled: true, maxIdleSeconds: SESSION_MAX_IDLE_SECONDS_DEFAULT,
  idleMinTokens: SESSION_IDLE_MIN_TOKENS_DEFAULT, maxTokens: CONTEXT_MAX_TOKENS_DEFAULT });
const SETTING_RULES = Object.freeze({
  enabled: { parse: (v) => v === true || v === 'true' || v === 'on' ? true : v === false || v === 'false' || v === 'off' ? false : undefined, says: 'true ou false' },
  maxIdleSeconds: { parse: (v) => int(v, 60), says: 'un entier de secondes ≥ 60' },
  idleMinTokens: { parse: (v) => int(v, 1000), says: 'un entier de tokens ≥ 1000' },
  maxTokens: { parse: (v) => int(v, 1000), says: 'un entier de tokens ≥ 1000' },
});
function int(v, min) {
  const n = typeof v === 'number' ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= min ? n : undefined;
}

/** Validate one setting: → { ok:true, value } | { ok:false, why } */
export function validateSetting(key, value) {
  const rule = SETTING_RULES[key];
  if (!rule) return { ok: false, why: `réglage inconnu : ${key} (connus : ${Object.keys(SETTING_RULES).join(', ')})` };
  const v = rule.parse(value);
  return v === undefined ? { ok: false, why: `${key} : valeur invalide « ${value} » (attendu : ${rule.says})` } : { ok: true, value: v };
}

/**
 * The effective settings and where each comes from. → { settings, origin: { key: 'défaut' |
 * 'fichier' | 'ORCH_CONTEXT_MAX_TOKENS' }, problem: null | string, file: 'absent' | 'lu' | 'endommagé' }
 * (problem: file damaged or holding an invalid value, ignored for the defaults).
 */
export function readSessionSettings(root = null, env = process.env) {
  let file = {}, problem = null, state = root ? 'absent' : 'non lu';
  if (root) {
    let raw = null;
    try { raw = fs.readFileSync(path.join(root, SETTINGS_FILE), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') problem = `${SETTINGS_FILE} illisible (${e.code}) : valeurs par défaut`; }
    if (raw !== null) {
      state = 'lu';
      try { const j = JSON.parse(raw); file = j && typeof j === 'object' && !Array.isArray(j) ? j : (problem = `${SETTINGS_FILE} endommagé : valeurs par défaut`, {}); }
      catch { problem = `${SETTINGS_FILE} endommagé (JSON illisible) : valeurs par défaut`; }
    }
  }
  const pairs = Object.entries(SETTINGS_DEFAULTS).map(([k, d]) => {
    if (!(k in file)) return [k, d, 'défaut'];
    const v = validateSetting(k, file[k]);
    if (!v.ok) { problem = [problem, `${v.why} : valeur par défaut`].filter(Boolean).join(' ; '); return [k, d, 'défaut']; }
    return [k, v.value, 'fichier'];
  });
  const envMax = Number(env.ORCH_CONTEXT_MAX_TOKENS);
  const withEnv = pairs.map(([k, v, o]) => k === 'maxTokens' && Number.isFinite(envMax) && envMax >= 1000 ? [k, envMax, 'ORCH_CONTEXT_MAX_TOKENS'] : [k, v, o]);
  return { settings: Object.fromEntries(withEnv.map(([k, v]) => [k, v])), origin: Object.fromEntries(withEnv.map(([k, , o]) => [k, o])), problem,
    file: problem && state === 'lu' ? 'endommagé' : state };
}

/** Write one valid setting (atomic); an invalid one is refused and nothing is written. */
export function setSessionSetting(root, key, value) {
  const v = validateSetting(key, value);
  if (!v.ok) return v;
  let file = {};
  try { const j = JSON.parse(fs.readFileSync(path.join(root, SETTINGS_FILE), 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) file = j; } catch { /* absent or damaged: rewritten whole */ }
  const kept = Object.fromEntries(Object.entries(file).filter(([k, x]) => k in SETTINGS_DEFAULTS && validateSetting(k, x).ok));
  writeFileAtomic(path.join(root, SETTINGS_FILE), JSON.stringify({ version: 1, ...kept, [key]: v.value }, null, 2) + '\n');
  return { ok: true, value: v.value };
}

/**
 * The thresholds a decision is taken with (the ceiling honours ORCH_CONTEXT_MAX_TOKENS). With a
 * root, the settings file applies; switched off, the idle rule is off (the earlier rules).
 */
export function effectiveThresholds(env = process.env, root = null) {
  if (!root) return { maxIdleSeconds: SESSION_MAX_IDLE_SECONDS_DEFAULT, idleMinTokens: SESSION_IDLE_MIN_TOKENS_DEFAULT, maxTokens: contextMaxTokens(env) };
  const { settings: s } = readSessionSettings(root, env);
  return { maxIdleSeconds: s.enabled ? s.maxIdleSeconds : Infinity, idleMinTokens: s.idleMinTokens, maxTokens: s.maxTokens, ...(s.enabled ? {} : { enabled: false }) };
}

/** What user_prompt.context records: cause, observed size, age and effective thresholds. */
export function decisionTrace(decision, { contextTokens = null, lastCallAt: at = null, now = Date.now(), thresholds = effectiveThresholds(), settings = null } = {}) {
  const ms = at == null ? NaN : Date.parse(at);
  const idleSeconds = Number.isFinite(ms) && ms <= now ? Math.round((now - ms) / 1000) : null;
  const shown = Number.isFinite(thresholds.maxIdleSeconds) ? thresholds : { ...thresholds, maxIdleSeconds: null };
  return { resume: decision.resume, reason: decision.reason, ...(decision.cause ? { cause: decision.cause } : {}),
    ...(decision.exception ? { exception: decision.exception } : {}), contextTokens, lastCallAt: at, idleSeconds, thresholds: shown,
    ...(settings ? { thresholdsOrigin: settings.origin, settingsFile: settings.file, ...(settings.problem ? { settingsProblem: settings.problem } : {}) } : {}) };
}

/**
 * Observe a session's log lines and decide: → { decision, trace } (trace = user_prompt.context fields).
 * `options` are the sessionDecision inputs that do not come from the log (forceResume, sameTask, source, prompt, state…).
 * With `root`, the thresholds come from the settings file, read now (a change applies to the next launch).
 */
export function decideFromLines(lines, options = {}, { env = process.env, now = Date.now(), root = null } = {}) {
  const contextTokens = lastContextTokens(lines), at = lastCallAt(lines), thresholds = effectiveThresholds(env, root);
  const settings = root ? readSessionSettings(root, env) : null;
  const decision = sessionDecision({ hasSession: true, ...options, contextTokens, lastCallAt: at, now,
    maxTokens: thresholds.maxTokens, maxIdleSeconds: thresholds.maxIdleSeconds, idleMinTokens: thresholds.idleMinTokens });
  return { decision, trace: decisionTrace(decision, { contextTokens, lastCallAt: at, now, thresholds, settings }) };
}

/**
 * Resume the musician's session, or start a fresh one?
 * → { resume, regenerate, reason } (reason in French: it is shown in the log).
 */
export function sessionDecision({ hasSession, forceNew = false, forceResume = false, sameTask = false, source = null,
  prompt = '', state = null, awaitingChef = false, contextTokens = null, maxTokens = CONTEXT_MAX_TOKENS_DEFAULT,
  lastCallAt = null, now = Date.now(), maxIdleSeconds = SESSION_MAX_IDLE_SECONDS_DEFAULT, idleMinTokens = SESSION_IDLE_MIN_TOKENS_DEFAULT } = {}) {
  if (!hasSession) return { resume: false, regenerate: false, reason: 'aucune session à reprendre' };
  if (forceNew) return { resume: false, regenerate: false, reason: 'session neuve demandée (--new-session)' };
  const why = forceResume ? 'reprise demandée (--resume-session)'
    : sameTask ? 'suite de la même tâche (marquée « meme_tache » par le Routage)'
    : state === 'input' ? 'réponse à la question que le musicien a posée'
    : /^\s*\[CHEF_ANSWER\]/.test(String(prompt)) || awaitingChef ? 'réponse du chef à la question du musicien'
    : !source ? 'dialogue direct de l’utilisateur avec le musicien'
    : null;
  if (!why) return { resume: false, regenerate: false, reason: `nouvelle tâche (venue de ${source}) : contexte minimal, sans l’historique des autres développements` };
  if (contextTokens != null && contextTokens > maxTokens) {
    return { resume: false, regenerate: true, cause: 'size', reason: `${why}, mais la session est trop longue (${contextTokens} tokens > ${maxTokens}) : session neuve, contexte de la tâche régénéré` };
  }
  // Idle age: unknown (missing, invalid or future timestamp) never rotates a session.
  const callMs = lastCallAt == null ? NaN : typeof lastCallAt === 'number' ? lastCallAt : Date.parse(lastCallAt);
  const idleSeconds = Number.isFinite(callMs) && callMs <= now ? (now - callMs) / 1000 : null;
  const idleApplies = contextTokens != null && contextTokens >= idleMinTokens && idleSeconds != null && idleSeconds > maxIdleSeconds;
  if (idleApplies && forceResume) {
    return { resume: true, regenerate: false, exception: 'resume-session', reason: `${why} : exception à la règle d’inactivité (${Math.round(idleSeconds)} s > ${maxIdleSeconds} s, ${contextTokens} tokens), session reprise malgré le cache expiré` };
  }
  if (idleApplies) {
    return { resume: false, regenerate: true, cause: 'idle', reason: `${why}, mais la session est inactive depuis ${Math.round(idleSeconds)} s (> ${maxIdleSeconds} s, ${contextTokens} tokens) : cache expiré, session neuve, contexte de la tâche régénéré` };
  }
  return { resume: true, regenerate: false, reason: why };
}

const clip = (s, max) => { const t = String(s || '').trim(); return t.length <= max ? t : `${t.slice(0, max)}\n⚠ [tronqué par l’orchestrateur : ${max} caractères sur ${t.length}]`; };

/**
 * The current task's context, regenerated from the musician's log when its
 * session is too long to resume: its last turns (request and answer), never
 * the rest of the session. Deterministic, no model.
 */
export function taskBrief(lines, { turns = 3, perText = 4000, cause = 'size' } = {}) {
  const evs = [];
  for (const l of lines) { if (typeof l !== 'string' || !l.startsWith('{')) continue; try { evs.push(JSON.parse(l)); } catch { /* skip */ } }
  const out = [];
  let cur = null;
  for (const e of evs) {
    if (e.type === 'user_prompt' && typeof e.text === 'string') { cur = { request: e.text, answer: '' }; out.push(cur); }
    else if (cur && e.type === 'result' && typeof e.result === 'string' && !(e.num_turns === 0 && e.duration_api_ms === 0)) cur.answer = e.result;
  }
  const last = out.slice(-turns);
  if (!last.length) return '';
  const why = cause === 'idle' ? 'la session précédente était inactive depuis plus d’une heure (cache expiré)' : 'la session précédente était trop longue';
  // The pending question is never cut: the clip above would drop its end.
  const q = TurnCore.questionOf(last[last.length - 1].answer);
  return [`[CONTEXTE RÉGÉNÉRÉ PAR L’ORCHESTRATEUR — ${why} ; voici seulement la tâche en cours]`,
    ...last.map((t, i) => `### Échange ${i + 1}/${last.length}\n**Demande :**\n${clip(t.request, perText)}\n\n**Réponse :**\n${clip(t.answer || '(pas de réponse)', perText)}`),
    ...(q ? [`### Question en attente (texte complet)\n${q}`] : []),
    '[FIN DU CONTEXTE RÉGÉNÉRÉ — la demande actuelle suit]'].join('\n\n');
}

// TDD steps work on ONE item: their session is the item's, not the run's.
const ITEM_STEPS = new Set(['rouge', 'vert', 'refactor', 'rouge-vert']);

/** Session group of a pipeline step: per run (as before) + per item / reviewed group / delivery. */
export function stepSessionGroup({ step, model = null, item = null, reviewGroup = null }) {
  const m = (model || 'defaut').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30);
  const scope = ITEM_STEPS.has(step.id) && item?.n != null ? `-i${item.n}`
    : step.id === 'revue' && reviewGroup != null ? `-g${reviewGroup}`
    : '';
  const group = step.id === 'livrer' ? 'livrer' : ITEM_STEPS.has(step.id) ? 'code' : step.group;
  return `${group}${scope}-${m}`.replace(/-+$/, '').slice(0, 40).replace(/-+$/, '');
}

/**
 * Lines of the step log that last used this session (logs: [{ mtimeMs, text }]),
 * newest first. A step log is per step, a session spans several of them.
 */
export function sessionLines(logs, sessionId) {
  const hit = [...logs].sort((a, b) => b.mtimeMs - a.mtimeMs).find(l => l.text.includes(sessionId));
  return hit ? hit.text.split('\n') : [];
}

// What the CLI says when the session itself cannot be resumed. Any other failure
// (launch, limit, refusal) keeps its own handling.
const RESUME_IMPOSSIBLE = /No conversation found with session ID|prompt is too long/i;
export function resumeImpossible(...texts) {
  return texts.some(t => typeof t === 'string' && RESUME_IMPOSSIBLE.test(t));
}

/** Rules dispatch.mjs appends to a step's prompt: only the ones the step can use. */
const RULES_ALL = ['background', 'requirements', 'commands', 'todo', 'stale'];
// Steps of the Development and Discussion pipelines, whose needs are known.
// Any other step (catalogue pipelines) keeps every rule: never under-inform.
const CALIBRATED_STEPS = new Set(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'rouge-vert', 'revue', 'livrer', 'rechercher', 'repondre']);
export function stepRules(stepId) {
  if (!stepId || !CALIBRATED_STEPS.has(stepId)) return RULES_ALL;
  const rules = ['background', 'commands'];
  if (['liste-tests', 'rouge', 'vert', 'refactor', 'rouge-vert', 'livrer'].includes(stepId)) rules.push('stale');
  if (['liste-tests', 'rouge', 'rouge-vert', 'livrer'].includes(stepId)) rules.push('requirements');
  return rules;
}

// ---------- command: node scripts/context-policy.mjs settings [set <key> <value>] [--root <dir>] ----------
const SELF = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = at >= 0 ? path.resolve(args[at + 1] || '.') : path.resolve(path.dirname(SELF), '..');
  const [cmd, sub, key, value] = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  const show = () => {
    const { settings, origin, problem, file } = readSessionSettings(root);
    console.log(`fichier ${path.join(root, SETTINGS_FILE)} : ${file}`);
    for (const k of Object.keys(SETTINGS_DEFAULTS)) console.log(`${k} = ${settings[k]} (${origin[k]})`);
    if (problem) console.log(`attention : ${problem}`);
  };
  if (cmd !== 'settings' || (sub && sub !== 'set')) {
    console.error('usage : context-policy.mjs settings [set <clé> <valeur>] [--root <dossier>]');
    process.exit(64);
  }
  if (!sub) { show(); process.exit(0); }
  const r = setSessionSetting(root, key, value);
  if (!r.ok) { console.error(r.why); process.exit(65); }
  console.log(`${key} = ${r.value} écrit dans ${path.join(root, SETTINGS_FILE)} (appliqué au prochain lancement)`);
  show();
}
