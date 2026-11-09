// ============================================================================
// scripts/slot-prompts.mjs — one prompt per model PLACEMENT of a case (0.168.0)
// ============================================================================
//
// User request (2026-11-08): « Je veux pouvoir associer un prompt specific a
// chaque modele, meme s'il y en a plus d'un sur une etape, chacun doit pouvoir
// avoir un prompt separe. S'il y a deux, dont un utilse deux fois, il faut donc
// qu'il y ai 3 prompts distincts. »
//
// A case of the Models page runs its model(s) in up to three placements:
//   - principal  : the main model (or the project default when none is chosen);
//   - second     : the optional second model (dual mode);
//   - relecture  : with a second, the principal runs AGAIN to read both results
//                  and keep the best — the principal model "used twice".
// The key is the placement (case + position), never the model id: two
// placements with the same model have two independent prompts.
//
// Stored in model-routing.json → `slotPrompts[<case>][<position>] = {text, at,
// by, model}` (`model` = "provider:model" when the text was written, so the page
// can say the model has changed since). Pure functions: every writer returns a
// new object, never mutates its input.
//
// The placement prompt is ADDED to the step instructions, in a delimited block,
// after the step contract: the contract, its criteria and the guardrails the
// code imposes stay in charge (the block says so). An empty prompt adds nothing.
// ============================================================================

export const POSITIONS = Object.freeze(['principal', 'second', 'relecture']);
export const POSITION_LABELS = Object.freeze({
  principal: 'Principal',
  second: 'Second',
  relecture: 'Relecture (par le principal)',
});
export const PROMPT_MAX = 8000;

const fmt = (a) => (a?.provider && a?.model ? `${a.provider}:${a.model}` : null);

/** Placements a case has now: principal always; second and relecture with a second model. */
export function positionsOf(assignment) {
  return assignment?.second?.model ? POSITIONS : POSITIONS.slice(0, 1);
}

/** "provider:model" running a placement (relecture = the principal), or null (project default). */
export function modelOfPosition(assignment, position) {
  if (position === 'second') return fmt(assignment?.second);
  return fmt(assignment);
}

/** Normalised prompt text: newlines kept, trailing blanks removed; null if empty. */
export function cleanPromptText(text) {
  if (typeof text !== 'string') return null;
  const t = text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
  return t ? t : null;
}

/** Validation of a write request; returns the reason or null. */
export function promptProblem(position, text) {
  if (!POSITIONS.includes(position)) return `emplacement inconnu : ${position} (attendu : ${POSITIONS.join(', ')})`;
  if (text != null && typeof text !== 'string') return 'texte attendu';
  if (typeof text === 'string' && text.length > PROMPT_MAX) return `prompt trop long (${text.length} caractères, maximum ${PROMPT_MAX})`;
  return null;
}

/**
 * New routing data with the prompt of (slot, position) set — or removed when
 * the text is empty. `model` = "provider:model" running the placement now.
 */
export function withSlotPrompt(data, slotId, position, text, { model = null, by = 'dashboard', at = new Date().toISOString() } = {}) {
  const all = data?.slotPrompts && typeof data.slotPrompts === 'object' ? data.slotPrompts : {};
  const cur = all[slotId] || {};
  const clean = cleanPromptText(text);
  const { [position]: _old, ...rest } = cur;
  const nextSlot = clean ? { ...rest, [position]: { text: clean, at, by: String(by || 'dashboard').slice(0, 40), model } } : rest;
  const { [slotId]: _s, ...others } = all;
  return { ...data, slotPrompts: Object.keys(nextSlot).length ? { ...others, [slotId]: nextSlot } : others };
}

/**
 * Placements that no longer exist for this assignment lose their prompt (second
 * removed ⇒ second and relecture go). Returns {data, removed: [position…]}.
 */
export function pruneSlotPrompts(data, slotId, assignment) {
  const cur = data?.slotPrompts?.[slotId];
  if (!cur) return { data, removed: [] };
  const keep = new Set(positionsOf(assignment));
  const removed = Object.keys(cur).filter(p => !keep.has(p));
  if (!removed.length) return { data, removed };
  const nextSlot = Object.fromEntries(Object.entries(cur).filter(([p]) => keep.has(p)));
  const { [slotId]: _s, ...others } = data.slotPrompts;
  return { data: { ...data, slotPrompts: Object.keys(nextSlot).length ? { ...others, [slotId]: nextSlot } : others }, removed };
}

/** Prompts a removal would take away (for the confirmation), as [{position, text}]. */
export function promptsLostBy(slotPrompts, slotId, nextAssignment) {
  const cur = slotPrompts?.[slotId] || {};
  const keep = new Set(positionsOf(nextAssignment));
  return Object.entries(cur).filter(([p, v]) => !keep.has(p) && v?.text).map(([position, v]) => ({ position, text: v.text }));
}

/**
 * Prompts of the placements that run for a step whose case resolved to `slot`
 * (resolveCase of the engine) with `assignment`. Only non-empty ones, each with
 * the model running it now and the model it was written for.
 */
export function activeSlotPrompts(slotPrompts, slot, assignment) {
  const cur = slotPrompts?.[slot] || {};
  return positionsOf(assignment)
    .filter(p => cur[p]?.text)
    .map(p => ({ slot, position: p, text: cur[p].text, model: modelOfPosition(assignment, p), writtenFor: cur[p].model || null, at: cur[p].at || null }));
}

/** The delimited block appended to the step instructions; '' for no prompt. */
export function slotPromptBlock(entry) {
  if (!entry?.text) return '';
  const who = `${POSITION_LABELS[entry.position] || entry.position}${entry.model ? `, model ${entry.model.split(':').slice(1).join(':')}` : ', model par défaut du projet'}`;
  return [
    '',
    `--- PROMPT DE L’EMPLACEMENT « ${who} » (case ${entry.slot}), écrit par l’utilisateur sur la page Models ---`,
    entry.text,
    '--- fin du prompt de l’emplacement ---',
    'Ce prompt s’AJOUTE aux consignes de l’étape ci-dessus. Il ne remplace ni le contrat de l’étape, ni ses critères, ni les règles imposées par l’orchestrateur : en cas de conflit, ce sont eux qui priment.',
  ].join('\n');
}

/** The prompt of one position among the active ones, or null. */
export function promptFor(entries, position) {
  return (entries || []).find(e => e.position === position) || null;
}

/**
 * Cases whose model is called DIRECTLY, not by a pipeline step (0.174.0, user
 * decision 2026-11-09 « B. Les faire passer par le même branchement que les
 * autres étapes, si ca ne gene pas leur execution, ou leur objectif »). Each one
 * was examined and none is hindered: the block comes after the call's own
 * contract, which keeps priority, and the code still parses and checks the answer.
 */
export const DIRECT_CALL_SLOTS = Object.freeze(['routage.classifier', 'routage.chef', 'kg.extraire', 'kg.juger']);

/**
 * Placement prompt of a direct call: one model, so the principal placement only.
 * `routing` = model-routing.json; `model` = "provider:model" actually called (the
 * case's, or the caller's default). → { block: '' when none, trace: [] | [entry] }
 */
export function directCallPrompt(routing, slot, { model = null } = {}) {
  const placed = activeSlotPrompts(routing?.slotPrompts, slot, routing?.assignments?.[slot] || null);
  const entry = promptFor(placed, 'principal');
  const used = entry ? { ...entry, model: model || entry.model } : null;
  return { block: slotPromptBlock(used), trace: traceOf(used ? [used] : []) };
}

/** Trace kept in the run journal: what text guided which model, per placement. */
export function traceOf(entries) {
  return (entries || []).map(e => ({ position: e.position, slot: e.slot, model: e.model, text: e.text, chars: e.text.length,
    ...(e.writtenFor && e.writtenFor !== e.model ? { writtenFor: e.writtenFor } : {}) }));
}
