// ============================================================================
// scripts/model-routing.mjs — vue « Models par tâche » (0.39.0 → 0.40.0)
// ============================================================================
//
// Demande utilisateur : voir l'enchaînement des tâches et assigner à chacune
// un model (Anthropic, OpenAI, NVIDIA, OpenRouter) dans un menu déroulant.
// 0.40.0 : 13 pipelines (scripts/model-pipelines.mjs) ; une « case » = une
// étape ou une variante d'étape ; capacités par model (vision, génération
// d'image, audio…) et outils locaux réellement installés.
//
// Ce module ne fait QUE le catalogue et l'enregistrement des choix. Rien ici
// n'est lu par dispatch.mjs : le branchement viendra plus tard.
//
// - Les choix vivent dans `model-routing.json` (racine, non versionné), écrit
//   seulement par le serveur, en temp + rename. PAS dans config.json, partagé
//   par plusieurs chefs. L'ancien format (20 types, version 1) est migré à la
//   première lecture ; ce qui n'a pas pu l'être est consigné dans `migration`.
// - Aucune clé n'est lue pour être affichée, journalisée ou copiée. Pour
//   OpenRouter on ne rapporte que « présente (où) / absente ». Les listes
//   NVIDIA et OpenRouter sont publiques : aucune clé n'est envoyée.
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { PIPELINES, LEGACY_MAP, LOCAL_TOOLS, CAPS, slotsOf, applyCustom } from './model-pipelines.mjs';
import { effectiveCustom } from './inert-custom.mjs';
import { renameRetry } from './atomic-file.mjs';
import { voiceCatalogEntries } from './atelier.mjs';
import { withSlotPrompt, pruneSlotPrompts, promptProblem, modelOfPosition, positionsOf, cleanPromptText, POSITION_LABELS } from './slot-prompts.mjs';
import { scanVenvTools } from './project-env.mjs';
import { createSuggestionSource, suggestionStatus, suggestionsMeta, withDecision, withoutDecision, undoProblem } from './prompt-suggestions.mjs';
import { CHEF_MODEL_KEY, chefIncompatibility, choiceOf as chefChoiceOf } from './chef-model.mjs';

export { PIPELINES, LEGACY_MAP, LOCAL_TOOLS, CAPS };

export const SLOTS = slotsOf();
export const PROVIDERS = ['anthropic', 'openai', 'nvidia', 'openrouter', 'local'];
export const LLM_PROVIDERS = ['anthropic', 'openai', 'nvidia', 'openrouter'];
export const PROVIDER_LABELS = { anthropic: 'Anthropic', openai: 'OpenAI', nvidia: 'NVIDIA', openrouter: 'OpenRouter', local: 'Outil local / non-LLM' };

// Aucune liste publique sans clé API côté Anthropic (et aucune clé payante ne
// doit être ajoutée) : on garde les identifiants vérifiés avec la CLI claude.
// Tous lisent les images ; aucun ne génère d'image ni ne traite l'audio.
export const ANTHROPIC_VERIFIED = {
  checkedAt: '2026-10-08',
  // claude-haiku-5-5 : `claude -p "ok" --model claude-haiku-5-5` → modelUsage
  // claude-haiku-5-5, is_error false (revérifié le 2026-10-08 ; la CLI 2.1.283
  // affiche encore « unrecognized_model » sur stderr, sans effet).
  models: [
    'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8',
    'claude-sonnet-5-5', 'claude-sonnet-5',
    // claude-fable-5-2: `claude -p … --model claude-fable-5-2` → modelUsage claude-fable-5-2, is_error false (2026-11-29).
    'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5',
    'claude-haiku-5-5', 'claude-haiku-4-5-20251001',
  ],
};

const NVIDIA_MODELS_URL     = 'https://integrate.api.nvidia.com/v1/models';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
// Ni dialogue ni média utile ici : embeddings, filtres, scores, détecteurs.
const NVIDIA_EXCLUDE = /embed|safety|guard|reward|rerank|retriev|nvclip|detector|topic-control/i;
// Le catalogue NVIDIA ne donne que des identifiants : capacités déduites du nom.
const NVIDIA_CAPS = [
  ['vision',    /vision|vila|neva|kosmos|fuyu|deplot|omni|cosmos-reason|nemotron-parse|vlm|paligemma/i],
  ['video-in',  /cosmos-reason|omni/i],
  ['audio-in',  /omni|parakeet|canary|whisper|asr/i],
  ['audio-out', /tts|fastpitch|magpie|radtts/i],
  ['image-gen', /flux|stable-diffusion|sdxl|sana|edify|bria|consistory/i],
];
const NVIDIA_NOT_TEXT = /deplot|kosmos|fuyu|nemotron-parse|parakeet|canary|fastpitch|magpie|radtts|flux|stable-diffusion|sdxl/i;

// 2026-11-26: NVIDIA's image/video generators are served on ai.api.nvidia.com/v1/genai,
// absent from the /v1/models list above. Only the ones that answered a real minimal
// call with our key are listed (no public list for them). Probed and refused that day:
// flux.1-schnell and flux.1-dev (listed in NVCF, 504 after 5 min, three tries),
// flux.1-kontext-dev (hosted demo accepts only its example images), flux-3-image-klein
// (410), Stable Diffusion 3 / 3.5 / XL / SDXL Turbo, Bria 2.3, ConsiStory, SANA,
// Stable Video Diffusion, Cosmos Predict (404, not offered to this account),
// TRELLIS (text→3D, 500). No video generator is reachable.
export const NVIDIA_GENAI_VERIFIED = {
  checkedAt: '2026-11-26',
  models: [
    { id: 'black-forest-labs/flux.2-klein-4b',
      endpoint: 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b',
      hint: 'texte → image (et retouche), 512 à 1568 px par côté (≈ 1 Mpx), 4 pas au plus ; gratuit pour le prototypage (NVIDIA Developer Program)' },
  ],
};

export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/@+~-]{0,159}$/;
export const SLOT_RE = /^[a-z0-9-]+(\.[a-z0-9-]+){1,2}$/;
export const HISTORY_MAX = 500;

/** Capacités d'un model OpenRouter, d'après ses modalités publiées. */
function openrouterCaps(m) {
  const a = m.architecture || {};
  const inp = a.input_modalities || ['text'];
  const out = a.output_modalities || ['text'];
  const caps = [];
  const tools = Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools');
  if (out.includes('text') && tools) caps.push('text');
  if (inp.includes('image')) caps.push('vision');
  if (inp.includes('video')) caps.push('video-in');
  if (inp.includes('audio')) caps.push('audio-in');
  if (out.includes('image')) caps.push('image-gen');
  if (out.includes('audio')) caps.push('audio-out');
  return caps;
}

function nvidiaCaps(id) {
  const caps = NVIDIA_NOT_TEXT.test(id) ? [] : ['text'];
  for (const [cap, re] of NVIDIA_CAPS) if (re.test(id)) caps.push(cap);
  return caps;
}

// Fournisseurs dotés d'un harnais d'agent (lire, écrire, exécuter, permissions
// par projet, traçage system/init). NVIDIA et OpenRouter : outillage en
// construction (docs/PLAN-pipeline-enforcement.md, phase « Outillage ») — ils
// restent proposés, mais seulement pour les étapes de jugement.
// 0.47.0 (phase 2) : NVIDIA et OpenRouter tournent dans codex (harnais unique
// hors Claude) — NVIDIA par la passerelle Responses → chat du serveur,
// OpenRouter en direct. Vérifié réellement le 2026-10-08 (lecture, écriture,
// commandes, journal identique, aucun repli). La règle « en construction »
// reste pour tout futur fournisseur mis à false.
export const AGENT_HARNESS = { anthropic: true, openai: true, nvidia: true, openrouter: true };
export const HARNESS_PENDING_MSG = 'outillage d’agent en construction : NVIDIA et OpenRouter ne peuvent pas encore lire, écrire ni exécuter — étapes de jugement seulement';

/** Une case accepte-t-elle ce model / cet outil ? Renvoie null si oui, sinon la raison. */
export function incompatibility(need, provider, entry, slot, harness = AGENT_HARNESS) {
  if (need.llm === 'text' && slot && !slot.judge && harness[provider] === false) return HARNESS_PENDING_MSG;
  if (provider === 'local') {
    if (!need.local?.length) return 'aucun outil local ne convient à cette étape';
    if (!entry) return null;
    if (!entry.caps.some(c => need.local.includes(c))) return 'cet outil ne sait pas faire cette étape';
    if (!entry.installed) return 'outil non installé sur cette machine';
    return null;
  }
  if (!need.llm) return 'cette étape demande un outil local, pas un LLM';
  if (!entry) return null;
  if (!entry.caps?.includes(need.llm)) return `pas de capacité « ${CAPS[need.llm]} »`;
  return null;
}

/**
 * @param {object} o
 * @param {string} o.root       racine de l'orchestrateur (model-routing.json, .env, scripts/dispatch.mjs)
 * @param {string} o.cacheFile  cache du catalogue (logs/, non versionné)
 * @param {Function} [o.fetch]  injectable pour les tests
 * @param {object} [o.env]      process.env par défaut
 * @param {Function} [o.which]  (bins, pyModules) → Promise<{bins:Set, py:Set}>, injectable
 */
/**
 * Règles de l'étude comparative (data/model-recommendations.json, 0.46.0),
 * appliquées au catalogue servi. Idempotent : le catalogue en cache peut être
 * décoré plusieurs fois.
 * - retirés : absents des menus (un choix existant reste affiché « obsolète ») ;
 * - dominés : gardés, marqués avec la raison et la source ;
 * - annoncés : visibles mais non sélectionnables tant qu'ils ne sont pas dans
 *   la vraie liste (ex. models_cache.json de codex) — dès qu'ils y sont, c'est
 *   l'entrée réelle qui est servie, sélectionnable.
 */
export function decorateCatalog(cat, rules) {
  if (!cat?.providers || !rules) return cat;
  const removed = new Set((rules.remove || []).map(x => `${x.provider}|${x.model}`));
  for (const [p, src] of Object.entries(cat.providers)) {
    if (!Array.isArray(src?.models)) continue;
    src.models = src.models.filter(m => !removed.has(`${p}|${m.id}`) && !(m.announced && src.models.some(o => o !== m && o.id === m.id)));
    for (const d of rules.dominated || []) {
      if (d.provider !== p) continue;
      const e = src.models.find(m => m.id === d.model);
      if (e) e.dominated = { by: d.by, reason: d.reason, source: d.source };
    }
    for (const a of rules.announced || []) {
      if (a.provider !== p || src.models.some(m => m.id === a.model)) continue;
      src.models.push({ id: a.model, label: `${a.model} — annoncé, pas encore disponible dans codex`, caps: ['text'], announced: { note: a.note, source: a.source }, unavailable: true });
    }
  }
  cat.removed = rules.remove || [];
  return cat;
}

export function createModelRouting({ root, cacheFile, fetch: fetchImpl = globalThis.fetch, env = process.env, which, venvScan = scanVenvTools, projectDirs = null, catalogRules = () => null, suggestionsFile = null } = {}) {
  const routingFile = path.join(root, 'model-routing.json');
  // Suggested placement prompts (0.170.0): versioned file, shown on the page only.
  const readSuggestions = createSuggestionSource(suggestionsFile || path.join(root, 'docs', 'prompts-proposes.json'));
  // Instance de non-régression : listes lues dans des fichiers, aucun réseau.
  const fixturesDir = env.MODEL_CATALOG_FIXTURES || null;
  let catalog = null;          // dernier catalogue servi
  let refreshing = null;       // promesse en cours (une seule à la fois)

  // ── Enregistrement ─────────────────────────────────────────────────────────
  function emptyRouting() { return { version: 2, updatedAt: null, assignments: {}, history: [] }; }

  /** Ancien format (0.39.0, clés = 20 types) → cases des pipelines. */
  function migrate(old) {
    const at = new Date().toISOString();
    const data = { version: 2, updatedAt: at, assignments: {}, history: Array.isArray(old.history) ? old.history : [] };
    const mapped = [], lost = [];
    for (const [key, a] of Object.entries(old.assignments || {})) {
      const targets = LEGACY_MAP[key];
      if (!targets || !a?.provider || !a?.model) { lost.push({ from: key, model: a ? `${a.provider}:${a.model}` : null, reason: targets ? 'affectation illisible' : 'type de tâche sans équivalent' }); continue; }
      for (const slot of targets) {
        data.assignments[slot] = { provider: a.provider, model: a.model, at };
        data.history.push({ at, task: slot, from: null, to: `${a.provider}:${a.model}`, by: `migration 0.40.0 (${key})` });
      }
      mapped.push({ from: key, to: targets, model: `${a.provider}:${a.model}` });
    }
    if (data.history.length > HISTORY_MAX) data.history = data.history.slice(-HISTORY_MAX);
    data.migration = { at, fromVersion: 1, mapped, lost };
    return data;
  }

  function readRouting() {
    let j;
    try { j = JSON.parse(fs.readFileSync(routingFile, 'utf8')); } catch { return emptyRouting(); }
    if (!j || typeof j !== 'object') return emptyRouting();
    if (j.version !== 2) {
      const m = migrate(j);
      try {
        fs.copyFileSync(routingFile, `${routingFile}.v1-bak`);
        writeRouting(m);
      } catch { /* lecture seule : on sert quand même la version migrée */ }
      return m;
    }
    // Tous les champs sont conservés (custom, gapDecisions…) : une écriture ne
    // doit jamais perdre ce qu'une autre fonction a enregistré.
    return {
      ...j,
      version: 2,
      updatedAt: j.updatedAt || null,
      assignments: j.assignments && typeof j.assignments === 'object' ? j.assignments : {},
      history: Array.isArray(j.history) ? j.history : [],
    };
  }

  /** Pipelines et cases effectifs : le code + les ajouts acceptés (custom). */
  function effective(data = readRouting()) {
    // Decision 7 (switch inertCleanup): inert additions are hidden from the page too.
    const pipelines = applyCustom(effectiveCustom(data));
    return { pipelines, slots: slotsOf(pipelines) };
  }

  // 0.66.0: no more keywords from accepted gaps — a gap accepted becomes a
  // pipeline (or an attachment) DESCRIBED in words the classifier model reads
  // (« Quand il s’applique »), never a keyword list matched against requests.

  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const clean = (t, n = 160) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

  /**
   * Décision sur une lacune signalée (règle utilisateur du 2026-10-08) :
   * « Accepter » applique la proposition (ou l'alternative) à la structure
   * locale, puis l'utilisateur choisit le model de la nouvelle case ; « Rejeter »
   * la retire de la liste. `gap` vient du journal d'observation, jamais du client.
   */
  function decideGap(gap, decision, { choice = 'primary', by = 'dashboard', reason = null } = {}) {
    if (!gap?.key) return { ok: false, status: 404, error: 'lacune inconnue' };
    const data = readRouting();
    data.gapDecisions = data.gapDecisions || {};
    if (data.gapDecisions[gap.key]) return { ok: false, status: 409, error: 'lacune déjà traitée' };
    const at = new Date().toISOString();
    if (decision === 'reject') {
      data.gapDecisions[gap.key] = { decision: 'rejected', at, by: clean(by, 40), ...(reason ? { reason: clean(reason, 300) } : {}) };
      data.updatedAt = at;
      writeRouting(data);
      return { ok: true, status: 200, decision: 'rejected' };
    }
    if (decision !== 'accept') return { ok: false, status: 400, error: 'décision inconnue' };
    const prop = choice === 'alternative' ? gap.alternative : gap.proposal;
    if (!prop?.kind) return { ok: false, status: 400, error: 'aucune proposition à appliquer' };
    const cur = effective(data);
    const custom = data.custom = data.custom || {};
    const head = clean(gap.entries?.[0]?.head || gap.why, 120);
    let applied;
    if (prop.kind === 'pipeline') {
      // A gap proposed by the model carries no id: one is derived from its key.
      let id = String(prop.id || `x-${String(gap.key).replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`).toLowerCase();
      if (!SLUG_RE.test(id)) return { ok: false, status: 400, error: 'identifiant de pipeline invalide' };
      for (let i = 2; cur.pipelines.some(p => p.id === id); i++) id = `${String(prop.id).slice(0, 36)}-${i}`;
      const label = clean(prop.label || prop.text || id, 60);
      custom.pipelines = custom.pipelines || [];
      custom.pipelines.push({
        id, label, icon: '✦',
        purpose: `Ajouté depuis une lacune signalée et acceptée : « ${head} ».`,
        when: `${prop.text ? `${clean(prop.text, 300)} — ` : ''}demandes du type « ${head} ».`,
        flow: [
          { id: 'cadrer', n: '1', title: 'Cadrer', what: 'Préciser ce qui est attendu et comment le vérifier.', example: head, judge: true },
          { id: 'realiser', n: '2', title: 'Réaliser', what: 'Faire le travail demandé.', example: head },
          { id: 'verifier', n: '3', title: 'Vérifier', what: 'Contrôler le résultat contre ce qui a été cadré.', example: head, returns: [{ to: 'realiser', label: 'à reprendre → retour à 2' }] },
          { id: 'livrer', n: '4', title: 'Livrer', what: 'Remettre le résultat, au bon endroit.', example: head },
        ],
      });
      applied = { kind: 'pipeline', pipeline: id, slot: `${id}.realiser`, label };
    } else if (prop.kind === 'rattachement') {
      if (!cur.pipelines.some(p => p.id === prop.pipeline)) return { ok: false, status: 400, error: 'pipeline cible inconnu' };
      custom.attach = custom.attach || [];
      custom.attach.push({ pipeline: prop.pipeline, when: `« ${head} »` });
      applied = { kind: 'rattachement', pipeline: prop.pipeline, slot: cur.slots.find(x => x.pipeline === prop.pipeline)?.id || null };
    } else if (prop.kind === 'variante' || prop.kind === 'etape') {
      const p = cur.pipelines.find(x => x.id === prop.pipeline);
      const steps = p ? p.flow.flatMap(n => (n.kind === 'loop' ? n.steps : [n])) : [];
      const target = steps.find(x => x.id === (prop.kind === 'variante' ? prop.step : prop.after));
      if (!p || !target) return { ok: false, status: 400, error: 'étape cible inconnue' };
      const id = String(prop.id || '').toLowerCase();
      if (!SLUG_RE.test(id)) return { ok: false, status: 400, error: 'identifiant invalide' };
      const label = clean(prop.label || id, 60);
      if (prop.kind === 'variante') {
        if ((target.variants || []).some(v => v.id === id)) return { ok: false, status: 409, error: 'variante déjà présente' };
        custom.variants = custom.variants || [];
        custom.variants.push({ pipeline: p.id, step: target.id, variant: { id, label, what: clean(prop.what || head) } });
        applied = { kind: 'variante', pipeline: p.id, slot: `${p.id}.${target.id}.${id}`, label };
      } else {
        if (steps.some(x => x.id === id)) return { ok: false, status: 409, error: 'étape déjà présente' };
        custom.steps = custom.steps || [];
        custom.steps.push({ pipeline: p.id, after: target.id, step: { id, n: `${target.n}+`, title: label, what: clean(prop.what || head), example: head } });
        applied = { kind: 'etape', pipeline: p.id, slot: `${p.id}.${id}`, label };
      }
    } else {
      return { ok: false, status: 400, error: `sorte de proposition inconnue : ${prop.kind}` };
    }
    data.gapDecisions[gap.key] = { decision: 'accepted', choice, at, by: clean(by, 40), applied };
    data.history.push({ at, task: applied.slot || applied.pipeline, from: null, to: `lacune acceptée : ${prop.text || prop.kind}`.slice(0, 200), by: clean(by, 40) });
    if (data.history.length > HISTORY_MAX) data.history = data.history.slice(-HISTORY_MAX);
    data.updatedAt = at;
    writeRouting(data);
    return { ok: true, status: 200, decision: 'accepted', applied };
  }

  function gapDecisions() { return readRouting().gapDecisions || {}; }

  function writeRouting(data) {
    const tmp = `${routingFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    // The engine reads this file before every step: a reader holding it makes
    // the rename fail with EPERM on Windows, so the rename is retried.
    renameRetry(tmp, routingFile);
  }

  function fmt(a) { return a ? `${a.provider}:${a.model}` : null; }

  /**
   * `choice` = null → valeur héritée (étape, puis défaut du projet). Sinon
   * `{provider, model}`. Renvoie `{ok, status, error?, assignment?, changed?}`.
   */
  /**
   * `role` = 'principal' (défaut) ou 'second' (0.44.0, mode double model :
   * « on peut donner 2 models (1 par defaut) »). Le second exige un principal
   * sur la même case ; retirer le principal retire aussi le second.
   */
  function setAssignment(slotId, choice, by, role = 'principal') {
    if (role !== 'principal' && role !== 'second') return { ok: false, status: 400, error: `rôle inconnu : ${role}` };
    const slot = effective().slots.find(s => s.id === slotId);
    if (!slot) return { ok: false, status: 404, error: `case inconnue : ${slotId}` };
    let next = null;
    if (choice) {
      const { provider, model } = choice;
      if (!PROVIDERS.includes(provider)) return { ok: false, status: 400, error: `fournisseur inconnu : ${provider}` };
      if (typeof model !== 'string' || !MODEL_ID_RE.test(model)) return { ok: false, status: 400, error: 'identifiant de model invalide' };
      if (provider === 'openrouter' && !openrouterKey().present) {
        return { ok: false, status: 409, error: 'clé OpenRouter non configurée' };
      }
      const cat = catalog?.providers?.[provider];
      const entry = cat?.models?.find(m => m.id === model);
      // Liste connue et non vide : le model doit y figurer. Liste vide (source
      // injoignable) : on accepte un identifiant bien formé plutôt que bloquer.
      if (cat && cat.models.length && !entry) {
        return { ok: false, status: 400, error: `absent de la liste ${PROVIDER_LABELS[provider]} : ${model}` };
      }
      if (entry?.unavailable) return { ok: false, status: 409, error: `${model} : annoncé, pas encore disponible dans codex` };
      const why = incompatibility(slot.need, provider, entry, slot);
      const pending = why === HARNESS_PENDING_MSG;
      if (why) return { ok: false, status: pending || (provider === 'local' && entry && !entry.installed) ? 409 : 400, error: `incompatible avec « ${slot.label} » : ${why}` };
      next = { provider, model };
    }
    const data = readRouting();
    const cur = data.assignments[slotId] || null;
    const who = typeof by === 'string' ? by.slice(0, 40) : 'dashboard';
    const at = new Date().toISOString();
    if (role === 'second') {
      if (next && !cur) return { ok: false, status: 409, error: 'choisissez d’abord le model principal de cette case' };
      const prevSecond = cur?.second || null;
      if (fmt(prevSecond) === fmt(next)) return { ok: true, status: 200, assignment: cur, changed: false, updatedAt: data.updatedAt };
      if (next) cur.second = { ...next, at };
      else if (cur) delete cur.second;
      data.history.push({ at, task: slotId, role: 'second', from: fmt(prevSecond), to: fmt(next), by: who });
      if (data.history.length > HISTORY_MAX) data.history = data.history.slice(-HISTORY_MAX);
      data.updatedAt = at;
      // A placement removed takes its prompt with it (the page confirms first).
      const pruned = pruneSlotPrompts(data, slotId, data.assignments[slotId] || null);
      writeRouting(pruned.data);
      const sameModel = !!(next && cur && next.provider === cur.provider && next.model === cur.model);
      return { ok: true, status: 200, assignment: data.assignments[slotId] || null, changed: true, updatedAt: at, removedPrompts: pruned.removed, ...(sameModel ? { warning: 'principal et second identiques : le mode double n’apporte presque rien' } : {}) };
    }
    const prev = cur ? { provider: cur.provider, model: cur.model } : null;
    if (fmt(prev) === fmt(next)) return { ok: true, status: 200, assignment: cur, changed: false, updatedAt: data.updatedAt };
    if (next) data.assignments[slotId] = { ...next, at, ...(cur?.second ? { second: cur.second } : {}) };
    else {
      if (cur?.second) data.history.push({ at, task: slotId, role: 'second', from: fmt(cur.second), to: null, by: `${who} (principal retiré)` });
      delete data.assignments[slotId];
    }
    data.history.push({ at, task: slotId, from: fmt(prev), to: fmt(next), by: who });
    if (data.history.length > HISTORY_MAX) data.history = data.history.slice(-HISTORY_MAX);
    data.updatedAt = at;
    // A model change keeps the placement's prompt (the page says it was written
    // for another model); the principal removed takes the second's placements.
    const pruned = pruneSlotPrompts(data, slotId, data.assignments[slotId] || null);
    writeRouting(pruned.data);
    return { ok: true, status: 200, assignment: data.assignments[slotId] || null, changed: true, updatedAt: at, removedPrompts: pruned.removed };
  }

  /**
   * The « Chef » case (0.245.0, scripts/chef-model.mjs): the model of every
   * ordinary chef turn, independent of the routage.* cases and of the fleet
   * default. `choice` null = back to the default. Only models able to hold the
   * chef's role are accepted (400 with the reason otherwise).
   */
  function setChefModel(choice, by) {
    let next = null;
    if (choice) {
      const { provider, model } = choice;
      if (!PROVIDERS.includes(provider)) return { ok: false, status: 400, error: `fournisseur inconnu : ${provider}` };
      if (typeof model !== 'string' || !MODEL_ID_RE.test(model)) return { ok: false, status: 400, error: 'identifiant de model invalide' };
      const cat = catalog?.providers?.[provider];
      const entry = cat?.models?.find(m => m.id === model) || null;
      const why = chefIncompatibility(provider, model, entry);
      if (why) return { ok: false, status: 400, error: `ne peut pas tenir le rôle du chef : ${why}` };
      if (cat && cat.models.length && !entry) return { ok: false, status: 400, error: `absent de la liste ${PROVIDER_LABELS[provider]} : ${model}` };
      next = { provider, model };
    }
    const data = readRouting();
    const cur = chefChoiceOf(data);
    if (fmt(cur) === fmt(next)) return { ok: true, status: 200, chefModel: cur, changed: false, updatedAt: data.updatedAt };
    const at = new Date().toISOString();
    const who = typeof by === 'string' ? by.slice(0, 40) : 'dashboard';
    const { [CHEF_MODEL_KEY]: _old, ...rest } = data;
    const history = [...data.history, { at, task: 'chef', from: fmt(cur), to: fmt(next), by: who }].slice(-HISTORY_MAX);
    const written = { ...rest, ...(next ? { [CHEF_MODEL_KEY]: { ...next, at, by: who } } : {}), history, updatedAt: at };
    writeRouting(written);
    return { ok: true, status: 200, chefModel: chefChoiceOf(written), changed: true, updatedAt: at };
  }

  /**
   * Prompt of one model placement of a case (0.168.0, scripts/slot-prompts.mjs).
   * `text` empty or null removes it. The placement must exist now: second and
   * relecture only with a second model.
   */
  function setSlotPrompt(slotId, position, text, by) {
    const slot = effective().slots.find(s => s.id === slotId);
    if (!slot) return { ok: false, status: 404, error: `case inconnue : ${slotId}` };
    const why = promptProblem(position, text);
    if (why) return { ok: false, status: 400, error: why };
    const data = readRouting();
    const a = data.assignments[slotId] || null;
    if (!positionsOf(a).includes(position)) return { ok: false, status: 409, error: 'cet emplacement n’existe pas : choisissez d’abord un second model pour cette case' };
    const prev = data.slotPrompts?.[slotId]?.[position]?.text || null;
    const at = new Date().toISOString();
    const who = typeof by === 'string' ? by.slice(0, 40) : 'dashboard';
    const next = withSlotPrompt(data, slotId, position, text, { model: modelOfPosition(a, position), by: who, at });
    const now = next.slotPrompts?.[slotId]?.[position] || null;
    if ((now?.text || null) === prev && (!now || now.model === data.slotPrompts?.[slotId]?.[position]?.model)) {
      return { ok: true, status: 200, prompt: now, changed: false, updatedAt: data.updatedAt };
    }
    const history = [...data.history, { at, task: slotId, role: `prompt:${position}`, from: prev ? `${prev.length} caractères` : null, to: now ? `${now.text.length} caractères` : null, by: who }].slice(-HISTORY_MAX);
    writeRouting({ ...next, history, updatedAt: at });
    return { ok: true, status: 200, prompt: now, changed: true, updatedAt: at };
  }

  /**
   * Suggestions of one case (0.170.0): text, justification, sources, model it
   * was written for, status, decision — per position present in the file.
   */
  function suggestionDetail(slotId) {
    const data = readRouting();
    if (!effective(data).slots.some(s => s.id === slotId)) return { ok: false, status: 404, error: `case inconnue : ${slotId}` };
    const sugg = readSuggestions();
    const poss = sugg.slots[slotId] || {};
    const positions = Object.fromEntries(Object.entries(poss).map(([pos, s]) => {
      const d = data.suggestionDecisions?.[slotId]?.[pos] || null;
      return [pos, { text: s.text, why: s.why, sources: s.sources, writtenFor: s.model,
        status: suggestionStatus(s, d, data.slotPrompts?.[slotId]?.[pos]?.text), decision: d && d.hash === s.hash ? { decision: d.decision, at: d.at, by: d.by, edited: !!d.edited } : null }];
    }));
    const history = data.history.filter(e => e.task === slotId && String(e.role || '').startsWith('suggestion:')).reverse();
    return { ok: true, status: 200, slot: slotId, positions, history, error: sugg.error || null };
  }

  /**
   * Decision on a suggestion: 'validate' (the possibly edited text becomes the
   * placement prompt through the ordinary write; an existing different prompt is
   * replaced only with `replace: true`), 'refuse' (prompt untouched), 'undo'
   * (last decision of the placement, within UNDO_WINDOW_MS).
   */
  function decideSuggestion(slotId, position, { action, text = null, replace = false, by = 'dashboard' } = {}) {
    const data = readRouting();
    if (!effective(data).slots.some(s => s.id === slotId)) return { ok: false, status: 404, error: `case inconnue : ${slotId}` };
    const sugg = readSuggestions().slots[slotId]?.[position];
    if (!sugg) return { ok: false, status: 404, error: 'aucune suggestion pour cet emplacement' };
    const a = data.assignments[slotId] || null;
    const who = typeof by === 'string' ? by.slice(0, 40) : 'dashboard';
    const at = new Date().toISOString();
    const cur = data.slotPrompts?.[slotId]?.[position] || null;
    const decision = data.suggestionDecisions?.[slotId]?.[position] || null;
    const log = (to) => [...data.history, { at, task: slotId, role: `suggestion:${position}`, from: null, to, by: who }].slice(-HISTORY_MAX);
    const label = POSITION_LABELS[position] || position;
    if (action === 'undo') {
      const why = undoProblem(decision, cur?.text);
      if (why) return { ok: false, status: 409, error: why };
      let next = withoutDecision(data, slotId, position);
      if (decision.decision === 'validated') {
        const { [position]: _p, ...rest } = next.slotPrompts?.[slotId] || {};
        const restored = decision.previous ? { ...rest, [position]: decision.previous } : rest;
        const { [slotId]: _s, ...others } = next.slotPrompts || {};
        next = { ...next, slotPrompts: Object.keys(restored).length ? { ...others, [slotId]: restored } : others };
      }
      writeRouting({ ...next, history: log(`suggestion ${decision.decision === 'validated' ? 'validée' : 'refusée'} : annulée (${label})`), updatedAt: at });
      return { ok: true, status: 200, undone: decision.decision };
    }
    if (decision && decision.hash === sugg.hash) return { ok: false, status: 409, error: `suggestion déjà ${decision.decision === 'validated' ? 'validée' : 'refusée'}` };
    if (action === 'refuse') {
      const next = withDecision(data, slotId, position, { decision: 'refused', hash: sugg.hash, at, by: who });
      writeRouting({ ...next, history: log(`suggestion refusée (${label})`), updatedAt: at });
      return { ok: true, status: 200, decision: 'refused' };
    }
    if (action !== 'validate') return { ok: false, status: 400, error: `action inconnue : ${action}` };
    if (!positionsOf(a).includes(position)) return { ok: false, status: 409, error: 'cet emplacement n’existe pas : choisissez d’abord un second model pour cette case' };
    const finalText = cleanPromptText(text == null ? sugg.text : text);
    const why = promptProblem(position, finalText);
    if (why || !finalText) return { ok: false, status: 400, error: why || 'texte vide : utilisez « Refuser » pour écarter la suggestion' };
    // A prompt the user wrote is never replaced without an explicit choice.
    if (cur?.text && cur.text !== finalText && replace !== true) return { ok: false, status: 409, error: 'un prompt existe déjà pour cet emplacement : confirmez son remplacement', existing: true };
    const edited = finalText !== sugg.text;
    let next = withSlotPrompt(data, slotId, position, finalText, { model: modelOfPosition(a, position), by: `suggestion ${who}`.slice(0, 40), at });
    next = withDecision(next, slotId, position, { decision: 'validated', hash: sugg.hash, at, by: who, edited, wrote: finalText, previous: cur });
    writeRouting({ ...next, history: log(`suggestion validée${edited ? ' (modifiée)' : ''} (${label})${cur?.text ? ', ancien prompt remplacé' : ''}`), updatedAt: at });
    return { ok: true, status: 200, decision: 'validated', edited, replaced: !!cur?.text, prompt: next.slotPrompts[slotId][position] };
  }

  function view(historyN = 50) {
    const data = readRouting();
    const eff = effective(data);
    return {
      pipelines: eff.pipelines,
      slots: eff.slots,
      caps: CAPS,
      agentHarness: AGENT_HARNESS,
      harnessPending: HARNESS_PENDING_MSG,
      assignments: data.assignments,
      chefModel: chefChoiceOf(data),
      slotPrompts: data.slotPrompts || {},
      suggestions: suggestionsMeta(readSuggestions().slots, data),
      updatedAt: data.updatedAt,
      history: data.history.slice(-historyN).reverse(),
      historyTotal: data.history.length,
      migration: data.migration || null,
    };
  }

  // ── Clés : présence seulement ──────────────────────────────────────────────
  function dotEnvHas(name) {
    try {
      const raw = fs.readFileSync(path.join(root, '.env'), 'utf8');
      return raw.split(/\r?\n/).some(l => {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(l);
        return m && m[1] === name && m[2].trim().replace(/^["']|["']$/g, '').length > 0;
      });
    } catch { return false; }
  }

  function openrouterKey() {
    const where = [];
    if (env.OPENROUTER_API_KEY && String(env.OPENROUTER_API_KEY).trim()) where.push('variable d’environnement OPENROUTER_API_KEY');
    if (dotEnvHas('OPENROUTER_API_KEY')) where.push('.env de l’orchestrateur');
    return { present: where.length > 0, where };
  }

  // ── Sources des listes ─────────────────────────────────────────────────────
  function anthropicSource() {
    return {
      models: ANTHROPIC_VERIFIED.models.map(id => ({ id, label: id, caps: ['text', 'vision'] })),
      source: `liste vérifiée avec la CLI claude (${ANTHROPIC_VERIFIED.checkedAt}) — pas de liste publique sans clé API`,
      fetchedAt: ANTHROPIC_VERIFIED.checkedAt,
    };
  }

  function codexHome() { return env.CODEX_HOME || path.join(os.homedir(), '.codex'); }

  async function openaiSource() {
    const file = path.join(fixturesDir || codexHome(), 'models_cache.json');
    try {
      const j = JSON.parse(await fsp.readFile(file, 'utf8'));
      const list = (Array.isArray(j.models) ? j.models : [])
        .filter(m => m && typeof m.slug === 'string' && MODEL_ID_RE.test(m.slug))
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map(m => ({
          id: m.slug,
          label: m.slug + (m.visibility === 'hide' ? ' (masqué dans codex)' : ''),
          hint: typeof m.description === 'string' ? m.description.slice(0, 120) : undefined,
          caps: ['text', ...((m.input_modalities || []).includes('image') ? ['vision'] : [])],
        }));
      return {
        // The real-time voices of the Atelier vocal: only its voice case accepts them (cap voice-live).
        models: [...list, ...voiceCatalogEntries()],
        source: 'models_cache.json de codex (génération d’image, STT et TTS d’OpenAI : seulement via OpenRouter, sans clé OpenAI payante)',
        fetchedAt: j.fetched_at || null,
      };
    } catch (e) {
      return { models: [], source: 'models_cache.json de codex', fetchedAt: null, error: `lecture impossible (${e.code || e.message})` };
    }
  }

  /** Cascade du failover NVIDIA, lue dans dispatch.mjs (une seule source). */
  function nvidiaCascade() {
    try {
      const src = fs.readFileSync(path.join(root, 'scripts', 'dispatch.mjs'), 'utf8');
      const body = /function nvidiaFailoverConfig\(\)[\s\S]*?cascade:\s*\[([\s\S]*?)\]/.exec(src);
      if (!body) return [];
      return [...body[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(id => MODEL_ID_RE.test(id));
    } catch { return []; }
  }

  async function getJson(url) {
    if (fixturesDir) {
      const name = url === NVIDIA_MODELS_URL ? 'nvidia.json' : 'openrouter.json';
      return JSON.parse(await fsp.readFile(path.join(fixturesDir, name), 'utf8'));
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10_000);
    try {
      const r = await fetchImpl(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  async function nvidiaSource() {
    const cascade = nvidiaCascade();
    let live = [], error;
    try {
      const j = await getJson(NVIDIA_MODELS_URL);
      live = (Array.isArray(j.data) ? j.data : []).map(m => m?.id).filter(id => typeof id === 'string' && MODEL_ID_RE.test(id) && !NVIDIA_EXCLUDE.test(id));
    } catch (e) { error = `liste NVIDIA injoignable (${e.message})`; }
    const liveSet = new Set(live);
    const models = cascade.map((id, i) => ({
      id,
      label: `${id} — failover n° ${i + 1}` + (live.length && !liveSet.has(id) ? ' (absent du catalogue NVIDIA)' : ''),
      cascade: i + 1,
      missing: live.length > 0 && !liveSet.has(id),
      caps: nvidiaCaps(id),
    }));
    for (const id of live.sort()) {
      if (cascade.includes(id)) continue;
      const caps = nvidiaCaps(id);
      if (caps.length) models.push({ id, label: id, caps });
    }
    for (const g of NVIDIA_GENAI_VERIFIED.models) {
      if (models.some(m => m.id === g.id)) continue;
      models.push({ id: g.id, label: `${g.id} — génération (ai.api.nvidia.com)`, caps: nvidiaCaps(g.id), endpoint: g.endpoint, hint: g.hint });
    }
    return {
      models,
      source: `cascade du failover (dispatch.mjs) + liste publique integrate.api.nvidia.com (capacités déduites du nom) + générateurs d’images vérifiés le ${NVIDIA_GENAI_VERIFIED.checkedAt} (ai.api.nvidia.com/v1/genai)`,
      fetchedAt: new Date().toISOString(),
      ...(error ? { error } : {}),
    };
  }

  async function openrouterSource() {
    const key = openrouterKey();
    let models = [], error, total = 0;
    try {
      const j = await getJson(OPENROUTER_MODELS_URL);
      const all = Array.isArray(j.data) ? j.data : [];
      total = all.length;
      // Texte : seulement les models qui savent appeler des outils (agents).
      // Média : tout model qui a la capacité, outils ou pas.
      models = all
        .filter(m => typeof m?.id === 'string' && MODEL_ID_RE.test(m.id))
        .map(m => ({ id: m.id, label: m.id, caps: openrouterCaps(m) }))
        .filter(m => m.caps.length)
        .sort((a, b) => a.id.localeCompare(b.id));
    } catch (e) { error = `liste OpenRouter injoignable (${e.message})`; }
    return {
      models,
      total,
      filter: 'models à outils, ou dotés d’une capacité média',
      source: 'liste publique openrouter.ai (sans clé)',
      fetchedAt: new Date().toISOString(),
      keyPresent: key.present,
      keyWhere: key.where,
      disabled: !key.present,
      ...(error ? { error } : {}),
    };
  }

  /** Cherche les exécutables et modules Python des outils locaux. */
  function defaultWhich(bins, pyMods) {
    const run = (cmd, args) => new Promise(resolve => {
      execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => resolve(err ? null : String(stdout)));
    });
    const finder = process.platform === 'win32' ? 'where' : 'which';
    return Promise.all([
      Promise.all(bins.map(b => run(finder, [b]).then(out => (out && out.trim() ? b : null)))),
      run('python', ['-c', `import importlib.util as u;print(','.join(m for m in ${JSON.stringify(pyMods)} if u.find_spec(m)))`]),
    ]).then(([found, py]) => ({ bins: new Set(found.filter(Boolean)), py: new Set((py || '').trim().split(',').filter(Boolean)) }));
  }

  /** Project folders of config.json (their .venv may hold tools). */
  function configProjectDirs() {
    try { return (JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).projects || []).map(p => p?.path).filter(p => typeof p === 'string'); } catch { return []; }
  }

  async function localSource() {
    let found;
    try {
      if (fixturesDir) {
        const j = JSON.parse(await fsp.readFile(path.join(fixturesDir, 'local-tools.json'), 'utf8'));
        found = { bins: new Set(j.bins || []), py: new Set(j.py || []) };
      } else {
        found = await (which || defaultWhich)(LOCAL_TOOLS.filter(t => t.bin).map(t => t.bin), LOCAL_TOOLS.filter(t => t.py).map(t => t.py));
      }
    } catch { found = { bins: new Set(), py: new Set() }; }
    // 2026-11-09 (montage d'après une référence): a tool installed only in a
    // project's .venv is installed too — the steps of that project use it.
    let venv = { bins: new Set(), py: new Set(), where: {} };
    // A test that injects `which` stays hermetic unless it gives the folders too.
    if (!fixturesDir && (!which || projectDirs)) {
      try {
        venv = await venvScan(projectDirs ? projectDirs() : configProjectDirs(), { bins: LOCAL_TOOLS.filter(t => t.bin).map(t => t.bin), pyMods: LOCAL_TOOLS.filter(t => t.py).map(t => t.py) });
      } catch { /* no venv seen: the system tools only */ }
    }
    const models = LOCAL_TOOLS.map(t => {
      const system = t.always === true || (t.always === 'win32' && process.platform === 'win32')
        || (t.bin && found.bins.has(t.bin)) || (t.py && found.py.has(t.py)) || false;
      const inVenv = !system && ((t.bin && venv.bins.has(t.bin)) || (t.py && venv.py.has(t.py)));
      const where = inVenv ? (venv.where[t.bin || t.py] || []).map(d => path.basename(d)) : [];
      const installed = system || !!inVenv;
      return { id: t.id, label: t.label + (installed ? (inVenv ? ` (environnement du projet ${where.join(', ')})` : '') : ' (non installé)'), caps: t.caps, installed, ...(inVenv ? { venv: where } : {}) };
    });
    return {
      models,
      source: 'outils détectés sur cette machine (PATH, modules Python, et l’environnement .venv de chaque projet), plus la synthèse vocale intégrée',
      fetchedAt: new Date().toISOString(),
    };
  }

  function readCache() {
    try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return null; }
  }
  function writeCache(c) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(c));
      fs.renameSync(tmp, cacheFile);
    } catch {}
  }

  /** Reconstruit tout. Une source injoignable garde sa dernière liste connue. */
  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const prev = catalog || readCache();
      const [openai, nvidia, openrouter, local] = await Promise.all([openaiSource(), nvidiaSource(), openrouterSource(), localSource()]);
      const keep = (name, fresh) => (!fresh.error || !prev?.providers?.[name]?.models?.length)
        ? fresh
        : { ...prev.providers[name], error: fresh.error, stale: true };
      const next = {
        schema: 2,
        builtAt: new Date().toISOString(),
        providers: {
          anthropic: anthropicSource(),
          openai: keep('openai', openai),
          nvidia: keep('nvidia', nvidia),
          openrouter: { ...keep('openrouter', openrouter), keyPresent: openrouter.keyPresent, keyWhere: openrouter.keyWhere, disabled: openrouter.disabled },
          local,
        },
      };
      writeCache(next);
      catalog = decorateCatalog(next, catalogRules());
      return catalog;
    })();
    try { return await refreshing; } finally { refreshing = null; }
  }

  async function getCatalog({ refresh: force = false } = {}) {
    if (force) return refresh();
    if (!catalog) {
      const c = readCache();
      // Cache d'avant 0.40.0 : pas de capacités ni d'outils locaux → on refait.
      // A cache built before a verified NVIDIA generator was added is rebuilt too.
      const genaiKnown = NVIDIA_GENAI_VERIFIED.models.every(g => c?.providers?.nvidia?.models?.some(m => m.id === g.id));
      if (c?.providers && c.schema === 2 && genaiKnown) catalog = c;
      else return refresh();
    }
    // La présence de la clé et la liste codex sont relues à chaque fois : peu coûteux.
    const key = openrouterKey();
    catalog.providers.openrouter = { ...catalog.providers.openrouter, keyPresent: key.present, keyWhere: key.where, disabled: !key.present };
    catalog.providers.openai = await openaiSource().then(o => (o.models.length ? o : catalog.providers.openai));
    catalog.providers.anthropic = anthropicSource();
    return decorateCatalog(catalog, catalogRules());
  }

  return { view, setAssignment, setChefModel, setSlotPrompt, suggestionDetail, decideSuggestion, getCatalog, refresh, openrouterKey, routingFile, readRouting, effective, decideGap, gapDecisions };
}
