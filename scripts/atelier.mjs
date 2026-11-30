// ============================================================================
// scripts/atelier.mjs — « Atelier vocal »: talk a project through, by voice
// ============================================================================
//
// User request of 2026-11-29: « avoir ce qui se rapproche le plus d'une
// discussion orale avec toi. Je voudrais pouvoir te décrire un projet et que tu
// m'aides à le creuser et le façonner », then « fais en sorte qu'il soit facile
// de changer de model ».
//
// Two models:
//   - the VOICE: an OpenAI real-time model (gpt-live-1.1 by default). Its audio
//     goes straight between the browser and OpenAI (WebRTC); the SDP offer is
//     exchanged by this server, which alone reads the OpenAI key (the engine of
//     psyAI, src/openai.mjs, adapted here without depending on that service);
//   - the BACKGROUND: a thinking model (Claude Opus 5.5 by default, Claude via
//     its CLI, OpenAI via codex) that reads the transcript, updates the living
//     project sheet and hands the voice the questions worth asking.
//
// Pure functions first (catalogue, defaults, sheet, prompts, parsing), then the
// few I/O helpers (session files, key file, the SDP exchange). The key is never
// returned, logged, put in an environment or sent anywhere but OpenAI.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeFileAtomic } from './atomic-file.mjs';

// ── Catalogue ───────────────────────────────────────────────────────────────

// `api`: 'live' = POST /v1/live/sessions (JSON), 'realtime' = POST
// /v1/realtime/calls (multipart), the two shapes psyAI already speaks.
export const VOICE_MODELS = Object.freeze([
  Object.freeze({ id: 'gpt-live-1.1', label: 'gpt-live-1.1 (voix Brise)', api: 'live', voice: 'brise' }),
  Object.freeze({ id: 'gpt-live-1', label: 'gpt-live-1 (voix Brise)', api: 'live', voice: 'brise' }),
  Object.freeze({ id: 'gpt-realtime-2', label: 'gpt-realtime-2 (voix Marin)', api: 'realtime', voice: 'marin' }),
]);

export const CLAUDE_BACKGROUNDS = Object.freeze(['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5']);

export const DEFAULT_VOICE = 'gpt-live-1.1';
export const DEFAULT_BACKGROUND = Object.freeze({ provider: 'anthropic', model: 'claude-opus-5-5' });

// The two cases of the Models page (tab « Atelier vocal », model-pipelines.mjs).
export const VOICE_SLOT = 'atelier.voix';
export const BACKGROUND_SLOT = 'atelier.fond';

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

export const voiceModel = (id) => VOICE_MODELS.find(v => v.id === id) || null;

/** The background models offered: the three Claude ones, then the text models codex lists. */
export function backgroundChoices(openaiModels = []) {
  const openai = (Array.isArray(openaiModels) ? openaiModels : [])
    .filter(m => m && typeof m.id === 'string' && MODEL_ID_RE.test(m.id) && !m.unavailable && (m.caps || ['text']).includes('text'))
    .map(m => ({ provider: 'openai', model: m.id, label: `${m.id} · OpenAI (codex)` }));
  return [
    ...CLAUDE_BACKGROUNDS.map(model => ({ provider: 'anthropic', model, label: `${model} · Claude (CLI)` })),
    ...openai,
  ];
}

/** A background choice is valid when Claude knows it, or when it is a well-formed OpenAI id. */
export function validBackground(choice, openaiModels = null) {
  if (!choice || typeof choice !== 'object') return false;
  const { provider, model } = choice;
  if (provider === 'anthropic') return CLAUDE_BACKGROUNDS.includes(model);
  if (provider !== 'openai' || typeof model !== 'string' || !MODEL_ID_RE.test(model)) return false;
  // Known list: the model must be on it. Unknown list (codex cache unreadable): a well-formed id.
  return !Array.isArray(openaiModels) || !openaiModels.length || openaiModels.some(m => m.id === model);
}

/** Defaults set on the Models page, else the built-in ones. `routing` = model-routing.json. */
export function atelierDefaults(routing) {
  const a = routing?.assignments || {};
  const v = a[VOICE_SLOT];
  const b = a[BACKGROUND_SLOT];
  return {
    voice: v?.provider === 'openai' && voiceModel(v.model) ? v.model : DEFAULT_VOICE,
    background: b && validBackground({ provider: b.provider, model: b.model }) ? { provider: b.provider, model: b.model } : { ...DEFAULT_BACKGROUND },
  };
}

/** The entries the Models page catalogue adds to OpenAI: the voices, only for the atelier's voice case. */
export const voiceCatalogEntries = () => VOICE_MODELS.map(v => ({ id: v.id, label: `${v.label} — temps réel, Atelier vocal`, caps: ['voice-live'] }));

// ── The living project sheet ────────────────────────────────────────────────

export const SHEET_SECTIONS = Object.freeze([
  Object.freeze({ id: 'but', label: 'But', single: true }),
  Object.freeze({ id: 'utilisateurs', label: 'Utilisateurs' }),
  Object.freeze({ id: 'contraintes', label: 'Contraintes' }),
  Object.freeze({ id: 'idees', label: 'Idées' }),
  Object.freeze({ id: 'questions', label: 'Questions ouvertes' }),
  Object.freeze({ id: 'decisions', label: 'Décisions' }),
]);
const LIST_SECTIONS = SHEET_SECTIONS.filter(s => !s.single).map(s => s.id);
const ITEM_MAX = 600;
const ITEMS_MAX = 60;

export const emptySheet = () => ({ titre: '', but: '', utilisateurs: [], contraintes: [], idees: [], questions: [], decisions: [] });

const cleanText = (s, max = ITEM_MAX) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const sameItem = (a, b) => a.toLowerCase() === b.toLowerCase();
const uniqueItems = (list) => list.reduce((acc, x) => (x && !acc.some(y => sameItem(x, y)) ? [...acc, x] : acc), []);

/** Any value → a well-formed sheet (unknown fields dropped, texts bounded). */
export function normalizeSheet(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    titre: cleanText(r.titre, 120),
    but: cleanText(r.but, 1200),
    ...Object.fromEntries(LIST_SECTIONS.map(id => [id, uniqueItems((Array.isArray(r[id]) ? r[id] : []).map(x => cleanText(x))).slice(0, ITEMS_MAX)])),
  };
}

/**
 * Applies the background's patch: `{titre?, but?, ajouter:{section:[…]}, retirer:{section:[…]}}`.
 * Returns a new sheet; the one received is never changed.
 */
export function applySheetPatch(sheet, patch) {
  const base = normalizeSheet(sheet);
  if (!patch || typeof patch !== 'object') return base;
  const add = patch.ajouter && typeof patch.ajouter === 'object' ? patch.ajouter : {};
  const remove = patch.retirer && typeof patch.retirer === 'object' ? patch.retirer : {};
  const lists = Object.fromEntries(LIST_SECTIONS.map(id => {
    const gone = (Array.isArray(remove[id]) ? remove[id] : []).map(x => cleanText(x)).filter(Boolean);
    const kept = base[id].filter(x => !gone.some(g => sameItem(g, x)));
    const added = (Array.isArray(add[id]) ? add[id] : []).map(x => cleanText(x));
    return [id, uniqueItems([...kept, ...added]).slice(0, ITEMS_MAX)];
  }));
  return normalizeSheet({
    ...base,
    ...lists,
    titre: cleanText(patch.titre, 120) || base.titre,
    but: cleanText(patch.but, 1200) || base.but,
  });
}

export function sheetMarkdown(sheet) {
  const s = normalizeSheet(sheet);
  const lines = [`# Fiche projet — ${s.titre || 'sans titre'}`, ''];
  for (const sec of SHEET_SECTIONS) {
    lines.push(`## ${sec.label}`, '');
    if (sec.single) lines.push(s.but || '_(à préciser)_', '');
    else lines.push(...(s[sec.id].length ? s[sec.id].map(x => `- ${x}`) : ['_(rien pour l’instant)_']), '');
  }
  return lines.join('\n');
}

// ── Transcript ──────────────────────────────────────────────────────────────

const ROLES = new Set(['user', 'assistant']);
export const TRANSCRIPT_MAX = 4000;

/** Merges new fragments: consecutive pieces of one speaker form one turn. Returns a new list. */
export function appendTranscript(transcript, fragments, now = Date.now()) {
  const list = Array.isArray(transcript) ? transcript : [];
  return (Array.isArray(fragments) ? fragments : []).reduce((acc, f) => {
    if (!f || !ROLES.has(f.role) || typeof f.text !== 'string' || !f.text) return acc;
    const text = f.text.slice(0, 4000);
    const last = acc[acc.length - 1];
    if (last && last.role === f.role && !f.final && !last.closed) {
      return [...acc.slice(0, -1), { ...last, text: (last.text + text).slice(0, 20_000) }];
    }
    return [...acc, { role: f.role, text, at: new Date(now).toISOString(), ...(f.final ? { closed: true } : {}) }];
  }, list).slice(-TRANSCRIPT_MAX);
}

/** Closes the current turn of a speaker (the next fragment starts a new one). */
export const closeTurn = (transcript) => (transcript.length ? [...transcript.slice(0, -1), { ...transcript[transcript.length - 1], closed: true }] : transcript);

export function transcriptText(transcript, { maxChars = Infinity } = {}) {
  const text = (Array.isArray(transcript) ? transcript : [])
    .map(t => `${t.role === 'user' ? 'Vous' : 'Voix'} : ${String(t.text).replace(/\s+/g, ' ').trim()}`)
    .join('\n');
  return text.length > maxChars ? `[…début coupé…]\n${text.slice(-maxChars)}` : text;
}

// ── Prompts ─────────────────────────────────────────────────────────────────

export function voiceInstructions(sheet) {
  const s = normalizeSheet(sheet);
  const filled = SHEET_SECTIONS.some(sec => (sec.single ? s.but : s[sec.id].length));
  return [
    'Tu es la voix d’un atelier où l’utilisateur décrit un projet à voix haute. Tu parles français, naturellement, avec des phrases courtes, comme dans une vraie conversation.',
    'Ton rôle : l’aider à creuser et à façonner son idée. Écoute, reformule brièvement, puis pose UNE question à la fois. Ne fais pas de longs exposés, ne liste pas d’options sans qu’on te le demande.',
    'Un collègue qui réfléchit en silence (« le fond ») lit la conversation et t’envoie des notes commençant par [FOND] : des trous, des contradictions, des questions à creuser. Pose-les au bon moment, avec tes mots, quand une pause naturelle arrive ; ne les lis jamais mot à mot et ne mentionne pas le fond.',
    'Une fiche projet (but, utilisateurs, contraintes, idées, questions ouvertes, décisions) se remplit à l’écran. Si l’utilisateur veut corriger la fiche, prends acte simplement : le fond la mettra à jour.',
    'Quand l’utilisateur dit qu’il a fini, résume en deux phrases et rappelle-lui qu’il peut confier la fiche au chef avec le bouton de la page.',
    ...(filled ? ['', 'Fiche actuelle (reprise d’une session précédente) :', sheetMarkdown(s)] : []),
  ].join('\n');
}

const PROMPT_MAX = 24_000;

/**
 * The background's turn: the fleet (names only, plus the files it asked to read
 * last time), the sheet, the transcript. Bounded: the prompt rides a command line.
 */
export function backgroundPrompt({ sheet, transcript, fleet = [], readings = [], asked = [] }) {
  const head = [
    'Tu es « le fond » d’un atelier vocal : l’utilisateur décrit un projet à une voix (un autre model) qui lui parle. Toi, tu ne parles pas : tu lis la transcription et tu réfléchis.',
    'Ta tâche à chaque tour :',
    '1. Mettre à jour la fiche projet d’après ce qui a été DIT (rien d’inventé). Une correction de l’utilisateur (« non, retire… », « en fait… ») remplace l’ancienne entrée.',
    '2. Repérer les trous, les contradictions et les questions qui méritent d’être creusées, et en confier au plus deux à la voix, formulées comme elle pourrait les poser.',
    '3. Si un projet existant de la flotte est concerné, tu peux demander à lire sa documentation au tour suivant (champ "lire").',
    'Réponds UNIQUEMENT par un objet JSON, sans texte autour :',
    '{"fiche":{"titre":"<court, facultatif>","but":"<facultatif>","ajouter":{"utilisateurs":[],"contraintes":[],"idees":[],"questions":[],"decisions":[]},"retirer":{"<section>":["<texte exact à retirer>"]}},"pour_la_voix":["<question ou remarque à glisser>"],"lire":["<nom de projet de la flotte>"]}',
    'Laisse vide ce qui ne change pas. N’ajoute pas à "pour_la_voix" une question déjà posée (voir la liste ci-dessous) ou à laquelle la fiche répond.',
    '',
    `Projets de la flotte : ${fleet.length ? fleet.join(', ') : '(aucun)'}`,
  ];
  const docs = readings.flatMap(r => ['', `Documentation de ${r.project} (${r.file}) :`, r.text]);
  const already = asked.length ? ['', 'Déjà transmis à la voix :', ...asked.slice(-12).map(q => `- ${q}`)] : [];
  const sheetPart = ['', 'Fiche actuelle :', sheetMarkdown(sheet)];
  const fixed = [...head, ...docs, ...already, ...sheetPart, '', 'Transcription (la plus récente en dernier) :', ''].join('\n');
  return fixed + transcriptText(transcript, { maxChars: Math.max(2000, PROMPT_MAX - fixed.length) });
}

/** The background's answer → `{patch, forVoice, read}`; never throws. */
export function parseBackground(text, fleet = []) {
  const s = typeof text === 'string' ? text : '';
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, why: 'réponse sans JSON' };
  let j;
  try { j = JSON.parse(s.slice(start, end + 1)); } catch { return { ok: false, why: 'JSON illisible' }; }
  const forVoice = (Array.isArray(j.pour_la_voix) ? j.pour_la_voix : []).map(x => cleanText(x, 400)).filter(Boolean).slice(0, 2);
  const read = (Array.isArray(j.lire) ? j.lire : []).filter(n => fleet.includes(n)).slice(0, 2);
  return { ok: true, patch: j.fiche && typeof j.fiche === 'object' ? j.fiche : null, forVoice, read };
}

/** The note the voice receives (data channel), see voiceInstructions. */
export const voiceNote = (items) => `[FOND] À glisser dans la conversation quand ce sera naturel : ${items.join(' / ')}`;

// ── Fleet documentation (asked by the background, by project name) ──────────

const DOC_FILES = ['README.md', 'CLAUDE.md'];
const DOC_MAX = 3000;

/** First lines of a fleet project's README (else CLAUDE.md). `projects` = config.json projects. */
export function readProjectDoc(projects, name) {
  const p = (projects || []).find(x => x.name === name);
  if (!p?.cwd) return null;
  for (const file of DOC_FILES) {
    try {
      const text = fs.readFileSync(path.join(p.cwd, file), 'utf8');
      return { project: name, file, text: text.slice(0, DOC_MAX) };
    } catch { /* next file */ }
  }
  return null;
}

// ── Sessions on disk (logs/atelier/, gitignored with logs/) ──────────────────

export const SESSION_ID_RE = /^at-\d{8}T\d{6}-[0-9a-f]{6}$/;

export function newSessionId(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  return `at-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

export function newSession({ id, voice, background, now = new Date() }) {
  return {
    id, createdAt: now.toISOString(), updatedAt: now.toISOString(),
    voice, background, sheet: emptySheet(), transcript: [], forVoice: [],
    usage: { voiceSeconds: 0, backgroundRuns: 0, backgroundByModel: {} },
    handoff: null,
  };
}

export function createSessionStore(dir) {
  const file = (id) => path.join(dir, `${id}.json`);
  return {
    dir,
    read(id) {
      if (!SESSION_ID_RE.test(String(id))) return null;
      try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; }
    },
    write(session) {
      fs.mkdirSync(dir, { recursive: true });
      const next = { ...session, updatedAt: new Date().toISOString() };
      writeFileAtomic(file(session.id), JSON.stringify(next, null, 1));
      return next;
    },
    list() {
      let names = [];
      try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return []; }
      return names.map(n => this.read(n.slice(0, -5))).filter(Boolean)
        .map(s => ({ id: s.id, titre: s.sheet?.titre || '', createdAt: s.createdAt, updatedAt: s.updatedAt, voice: s.voice, background: s.background, voiceSeconds: s.usage?.voiceSeconds || 0, handoff: s.handoff }))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
  };
}

/** Minutes of voice, as shown on the page: the session's cost. */
export const voiceMinutes = (seconds) => Math.round((Number(seconds) || 0) / 6) / 10;

/** What the chef receives: the sheet, then the complete transcript. */
export function handoffDocument(session) {
  return [
    sheetMarkdown(session.sheet),
    '---',
    `Atelier vocal ${session.id} — voix ${session.voice}, fond ${session.background?.model} — ${voiceMinutes(session.usage?.voiceSeconds)} min de voix`,
    '',
    '## Transcription complète',
    '',
    transcriptText(session.transcript) || '_(vide)_',
    '',
  ].join('\n');
}

export function handoffPrompt(session) {
  const title = normalizeSheet(session.sheet).titre || 'un projet';
  return `Atelier vocal : l’utilisateur vous confie « ${title} ». La fiche projet et la transcription complète de la discussion sont dans la pièce jointe. ` +
    'Lisez-la, puis créez le projet ou lancez les tâches qu’elle appelle ; demandez à l’utilisateur ce qui reste à trancher (questions ouvertes de la fiche).';
}

// ── OpenAI key (server side only) ───────────────────────────────────────────

// Shape only, no network: the value always travels in a header.
const KEY_SHAPE = /^sk-[\x21-\x7e]{37,509}$/;

/**
 * Candidate files, in order: ORCH_ATELIER_KEY_FILE (tests), the orchestrator's
 * secrets/ folder, then psyAI's key file (the place it already uses). The test
 * instance (offline catalogue) only reads the environment's file.
 */
export function keyFiles({ root, env = process.env }) {
  if (env.ORCH_ATELIER_KEY_FILE) return [env.ORCH_ATELIER_KEY_FILE];
  if (env.MODEL_CATALOG_FIXTURES) return [];
  return [path.join(root, 'secrets', 'openai.key'), 'I:\\psyprofile-data\\psyai\\openai.key'];
}

/** Read on demand by this process only: never to the environment, a child, a log or a response. */
export function loadOpenAiKey(files) {
  for (const f of files) {
    try {
      const k = fs.readFileSync(f, 'utf8').trim();
      if (KEY_SHAPE.test(k)) return { key: k, source: f };
    } catch { /* next file */ }
  }
  return null;
}

/** What the page may know about the key: present or not, and from which kind of place. */
export function keyStatus(files) {
  const k = loadOpenAiKey(files);
  if (!k) return { present: false };
  return { present: true, source: /psyai/i.test(k.source) ? 'psyAI' : 'secrets' };
}

// ── SDP exchange (adapted from psyAI src/openai.mjs) ────────────────────────

export class VoiceApiError extends Error {
  constructor(status, code) {
    super(`OpenAI answered ${status}`);
    this.status = status;
    this.code = code;
  }
}

// OpenAI's own text is never shown: it may echo part of the key, and it is in English.
export function describeVoiceError({ status, code }) {
  if (status === undefined) return 'OpenAI n’a pas répondu (réseau coupé ou délai dépassé) : la session vocale n’a pas pu s’ouvrir.';
  if (status === 401) return `OpenAI a refusé la clé d’API (erreur 401${code ? `, ${code}` : ''}) : elle est absente, expirée ou révoquée.`;
  if (status === 403) return 'OpenAI a refusé l’accès (erreur 403) : cette clé n’a pas accès à ce modèle vocal.';
  if (status === 404) return 'Modèle vocal introuvable chez OpenAI (erreur 404) : choisissez une autre voix.';
  if (status === 429) return code === 'insufficient_quota' ? 'Le crédit du compte OpenAI est épuisé (erreur 429).' : 'OpenAI reçoit trop de demandes (erreur 429) : réessayez dans un moment.';
  if (status >= 500) return `OpenAI est indisponible (erreur ${status}) : réessayez dans un moment.`;
  return `OpenAI a refusé la session vocale (erreur ${status}).`;
}

const REQUEST_TIMEOUT_MS = 20_000;
const CALL_ID = /^[\w-]+$/;

const readErrorCode = async (response) => {
  try {
    const code = JSON.parse(await response.text())?.error?.code;
    return /^\w+$/.test(code) ? code : undefined;
  } catch { return undefined; }
};

/** The request body of a live session (shape of psyAI's buildSessionRequest, without delegation). */
export const liveSessionBody = ({ model, voice, instructions, sdp }) => ({
  session: { model, instructions, audio: { output: { voice } } },
  transport: { type: 'webrtc', sdp },
});

/** The session part of a realtime call; input transcription on, so the page gets the user's words. */
export const realtimeSessionBody = ({ model, voice, instructions }) => ({
  type: 'realtime', model, instructions,
  audio: { input: { transcription: { model: 'gpt-4o-transcribe' } }, output: { voice } },
});

/** Browser offer → OpenAI answer. The key goes in the Authorization header and nowhere else. */
export async function exchangeOffer({ key, voice, sdp, instructions, baseUrl = 'https://api.openai.com', fetchImpl = fetch }) {
  const v = voiceModel(voice);
  if (!v) throw new VoiceApiError(400, 'unknown_voice');
  let response;
  try {
    if (v.api === 'realtime') {
      const form = new FormData();
      form.set('sdp', sdp);
      form.set('session', JSON.stringify(realtimeSessionBody({ model: v.id, voice: v.voice, instructions })));
      response = await fetchImpl(`${baseUrl}/v1/realtime/calls`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form,
        // Following a redirect to another origin would drop or leak the Authorization header.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'manual',
      });
      if (!response.ok) throw new VoiceApiError(response.status, await readErrorCode(response));
      const id = response.headers.get('location')?.split('/').pop();
      if (!id || !CALL_ID.test(id)) throw new VoiceApiError(502, undefined);
      return { id, sdp: await response.text(), api: 'realtime' };
    }
    response = await fetchImpl(`${baseUrl}/v1/live/sessions`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(liveSessionBody({ model: v.id, voice: v.voice, instructions, sdp })),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'manual',
    });
  } catch (e) {
    if (e instanceof VoiceApiError) throw e;
    throw new VoiceApiError(undefined, undefined);
  }
  if (!response.ok) throw new VoiceApiError(response.status, await readErrorCode(response));
  const result = await response.json();
  return { id: result?.session?.id, sdp: result?.transport?.sdp, api: 'live' };
}
