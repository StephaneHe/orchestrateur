// ============================================================================
// scripts/prompt-suggestions.mjs — suggested placement prompts (0.170.0)
// ============================================================================
//
// User request (2026-11-09): « Rajoutes ces promptes comme suggestion que je
// peux valider ou non sur la page Models » — the 281 prompts proposed in
// 0.169.1 (docs/PROMPTS-PROPOSES.md, docs/prompts-proposes.json).
//
// Source: docs/prompts-proposes.json, versioned and shipped with the code,
// `slotPrompts[<case>][<position>] = {text, model, why, sources}` plus a
// `sources` dictionary. Decisions live in model-routing.json →
// `suggestionDecisions[<case>][<position>] = {decision, hash, at, by, …}`,
// written atomically by model-routing.mjs, never in config.json.
//
// A decision is tied to the HASH of the suggested text: a suggestion already
// validated or refused never comes back after an update of the file, unless
// its text changes. A suggestion is NEVER sent to a model: the engine only reads
// `slotPrompts` of model-routing.json (activeSlotPrompts); a suggestion reaches
// it only once validated, through the ordinary prompt write. Pure functions:
// nothing here mutates its input.
// ============================================================================

import fs from 'node:fs';
import crypto from 'node:crypto';
import { POSITIONS, cleanPromptText, PROMPT_MAX } from './slot-prompts.mjs';

export const DECISIONS = Object.freeze(['validated', 'refused']);
/** Undo of a decision accepted this long after it (the page offers it for a few seconds). */
export const UNDO_WINDOW_MS = 2 * 60 * 1000;

export const hashOf = (text) => crypto.createHash('sha1').update(cleanPromptText(text) || '').digest('hex').slice(0, 16);

/** Validated, frozen suggestions of a parsed file; invalid entries are skipped and named. */
export function parseSuggestions(json) {
  const problems = [];
  const sources = json?.sources && typeof json.sources === 'object' ? json.sources : {};
  const out = {};
  for (const [slot, poss] of Object.entries(json?.slotPrompts || {})) {
    for (const [pos, v] of Object.entries(poss || {})) {
      const text = cleanPromptText(v?.text);
      if (!POSITIONS.includes(pos) || !text || text.length > PROMPT_MAX) { problems.push(`${slot}.${pos}`); continue; }
      const entry = Object.freeze({
        text,
        hash: hashOf(text),
        model: typeof v.model === 'string' ? v.model : null,
        why: typeof v.why === 'string' ? v.why : '',
        sources: Object.freeze((Array.isArray(v.sources) ? v.sources : [])
          .filter(id => sources[id]).map(id => Object.freeze({ id, title: String(sources[id].title || id), url: sources[id].url || null }))),
      });
      out[slot] = { ...(out[slot] || {}), [pos]: entry };
    }
  }
  return Object.freeze({ slots: Object.freeze(out), problems: Object.freeze(problems) });
}

/** File reader re-reading on mtime change; a broken file serves no suggestion (and says why). */
export function createSuggestionSource(file) {
  let cache = { mtime: null, value: parseSuggestions({}), error: null };
  return function read() {
    let st;
    try { st = fs.statSync(file); } catch { return { ...cache.value, error: 'fichier des suggestions absent' }; }
    if (cache.mtime === st.mtimeMs) return { ...cache.value, error: cache.error };
    try {
      cache = { mtime: st.mtimeMs, value: parseSuggestions(JSON.parse(fs.readFileSync(file, 'utf8'))), error: null };
    } catch (e) {
      cache = { mtime: st.mtimeMs, value: parseSuggestions({}), error: `fichier des suggestions illisible : ${e.message}` };
    }
    return { ...cache.value, error: cache.error };
  };
}

/**
 * State of one suggestion for one placement:
 *   'validated' | 'refused' — decided for THIS text (hash);
 *   'applied'   — the placement prompt already is this text (nothing to decide);
 *   'pending'   — to show.
 * Whether the placement exists now (second model chosen) is the page's business.
 */
export function suggestionStatus(sugg, decision, currentText) {
  if (!sugg) return null;
  if (decision && decision.hash === sugg.hash && DECISIONS.includes(decision.decision)) return decision.decision;
  if (cleanPromptText(currentText) === sugg.text) return 'applied';
  return 'pending';
}

/** Light view for the page (no text): status and model it was written for, per placement. */
export function suggestionsMeta(slots, routing) {
  const out = {};
  for (const [slot, poss] of Object.entries(slots || {})) {
    out[slot] = Object.fromEntries(Object.entries(poss).map(([pos, s]) => [pos, {
      status: suggestionStatus(s, routing?.suggestionDecisions?.[slot]?.[pos], routing?.slotPrompts?.[slot]?.[pos]?.text),
      writtenFor: s.model,
    }]));
  }
  return out;
}

/** New routing data with a decision recorded for (slot, position). */
export function withDecision(data, slot, pos, record) {
  const all = data?.suggestionDecisions || {};
  return { ...data, suggestionDecisions: { ...all, [slot]: { ...(all[slot] || {}), [pos]: record } } };
}

/** New routing data without the decision of (slot, position). */
export function withoutDecision(data, slot, pos) {
  const all = data?.suggestionDecisions || {};
  const { [pos]: _d, ...rest } = all[slot] || {};
  const { [slot]: _s, ...others } = all;
  return { ...data, suggestionDecisions: Object.keys(rest).length ? { ...others, [slot]: rest } : others };
}

/** Why an undo is refused now, or null. */
export function undoProblem(decision, currentText, now = Date.now()) {
  if (!decision) return 'aucune décision à annuler';
  if (now - Date.parse(decision.at) > UNDO_WINDOW_MS) return 'délai d’annulation dépassé';
  if (decision.decision === 'validated' && cleanPromptText(currentText) !== decision.wrote) return 'le prompt a été modifié depuis : annulation impossible';
  return null;
}
