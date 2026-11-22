// Chat thread tags (0.182.4) — which musicians each message of the chef thread
// concerns. User report 2026-11-16: « Les tags sur les messages ne sont pas
// exactes du tout. Je vois par exemple très peu de message dédiés à
// Jarvis-career, et aucun ne lui correspond ».
//
// Tags come from DATA attached to the messages, never from a word search in
// free text. The only things read inside a text are identifiers and fixed
// protocol markers written by code:
//   - [[projet:X]] links (identifiers the models are told to write);
//   - p-YYYYMMDDTHHMMSS-xxxxxx run ids (resolved to their run.json project);
//   - [NEEDS_CHEF_INPUT_FROM:X] and a leading "@X " (protocol prefixes);
//   - the wake prompt's "— X ✓" item headers (written by buildWakePrompt);
//   - a closed table of headers written by the orchestrator's own system
//     notifications, keyed by their `source`, when they predate `about`.
// Per message:
//   - musician report / question (source X)        → X;
//   - wake prompt                                  → its musicians;
//   - system notification (pipeline, permission…)  → `about`, run ids, header;
//   - user message                                 → musicians the chef's turn
//     launched tasks for (request registry), @mentions, links;
//   - chef reply                                   → same tasks, the musician it
//     relayed for, the woken musicians, links in the reply.
// Inheritance (0.186.1, user report 2026-11-19 « Et pourquoi ce message (ta
// question) n'est pas taggé [projet] ? »): a chef reply naming no musician gets
// the musicians of the message that opened its turn; a user message naming none
// (no @X, « X : », composer selector, link) that quotes an earlier message
// (composer reply prefix) gets that message's musicians. Named ones win;
// nothing deducible → nothing.
// The pure part (tagEvents) takes the turn → tasks lookup as a function; the
// I/O helpers below build it from logs/requests and logs/runs.

import fs from 'node:fs';
import path from 'node:path';

export const RUN_ID_RE = /\bp-\d{8}T\d{6}-[0-9a-f]{6}\b/g;
const LINK_RE = /\[\[(?:projet|project):([^\]\s|]+)\]\]/gi;
const RELAY_RE = /^\s*\[NEEDS_CHEF_INPUT_FROM:\s*([^\]\s]+)\s*\]/i;
const MENTION_RE = /^\s*@([A-Za-z0-9_.\-]+)(?=\s|$)/;
const WAKE_ITEM_RE = /^— (\S+) [✓✕⇄]/gm;

/** Headers of the orchestrator's own notifications, by source (legacy only:
 *  newer ones carry `about`). Each captures the project name it was built with. */
export const LEGACY_HEADERS = Object.freeze({
  permission: /^\[AUTORISATION EN ATTENTE\]\s+(\S+)\s/,
  'service-rollout': /^(\S+) : service\s/,
  'lane-integration': /^\[INTÉGRATION EN PAUSE\]\s+([^,\s]+),/,
  'pipeline-defect': /^\[DÉFAUT — ([^\s—]+) — /,
  pipeline: /^\[PIPELINE — ([^\s—]+) — /,
  'pipeline-limit': /^\[PIPELINE — ([^\s—]+) — /,
  'pipeline-chef-pause': /^\[PIPELINE — ([^\s—]+) — /,
});

/** lower-case name → canonical fleet name, the chef excluded. */
export function fleetIndex(names, conductor = 'chef') {
  const c = String(conductor || '').toLowerCase();
  const m = new Map();
  for (const n of names || []) {
    const s = String(n || '');
    if (s && s.toLowerCase() !== c) m.set(s.toLowerCase(), s);
  }
  return m;
}

const canon = (idx, name) => idx.get(String(name || '').trim().toLowerCase()) || null;

/** Canonical names of every [[projet:X]] link in `text`. */
export function linkedProjects(text, idx) {
  const out = [];
  for (const m of String(text || '').matchAll(LINK_RE)) {
    const n = canon(idx, m[1]);
    if (n) out.push(n);
  }
  return out;
}

/** The musician a protocol prefix names: [NEEDS_CHEF_INPUT_FROM:X] or "@X ". */
export function prefixProject(text, idx) {
  const t = String(text || '');
  const r = RELAY_RE.exec(t) || MENTION_RE.exec(t);
  return r ? canon(idx, r[1]) : null;
}

// Reply-quote prefixes written by the composers (protocol, never typed by hand):
// web « Je réponds à ton message précédent :\n> …\n\n », Android « > [chef|moi] …\n\n »
// (one line, newlines folded, 120 chars).
const WEB_QUOTE_RE = /^Je réponds à ton message précédent :\n((?:> [^\n]*\n)+)\n/;
const ANDROID_QUOTE_RE = /^> \[(?:chef|moi)\] ([^\n]*)\n\n/;
// Fixed prefixes written by the web composer when it targets a musician
// (TurnCore.answerPrefix, talkToChefAbout) — the dashboard's « selector ».
const SELECTOR_RE = /^(?:Réponse pour|À propos de) ([A-Za-z0-9_.\-]+)(?=\s)/;
// « X : … » — a leading fleet name followed by a colon (0.186.1).
const NAME_COLON_RE = /^([A-Za-z0-9_.\-]+)\s*:\s/;
const QUOTE_KEY_MIN = 8;
const QUOTE_KEY_MAX = 80;

/** { quote, body }: the quoted text of a reply prefix (null when none) and the
 *  user's own words after it. */
export function splitReplyQuote(text) {
  const t = String(text || '').replace(/^\s+/, '');
  const w = WEB_QUOTE_RE.exec(t);
  if (w) return { quote: w[1].split('\n').map(l => l.replace(/^> ?/, '')).join('\n'), body: t.slice(w[0].length) };
  const a = ANDROID_QUOTE_RE.exec(t);
  if (a) return { quote: a[1], body: t.slice(a[0].length) };
  return { quote: null, body: t };
}

/** Comparable form of a message: sentinel dropped, spaces folded, lower case. */
function flat(s) {
  return String(s || '').replace(/NEEDS_USER_INPUT:/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Key a quote is looked up by: its start, without the « … » of a cut quote. */
export function quoteKey(quote) {
  const k = flat(quote).replace(/…$/, '').trim().slice(0, QUOTE_KEY_MAX).trim();
  return k.length >= QUOTE_KEY_MIN ? k : null;
}

/** Musicians the user names in a message of their own: protocol prefix (@X,
 *  relay), composer selector, « X : » prefix, [[projet:X]] links. */
export function namedProjects(body, idx) {
  const t = String(body || '').replace(/^\s+/, '');
  const out = [];
  const p = prefixProject(t, idx);
  if (p) out.push(p);
  const sel = SELECTOR_RE.exec(t);
  if (sel) { const n = canon(idx, sel[1]); if (n) out.push(n); }
  const nc = NAME_COLON_RE.exec(t);
  if (nc) { const n = canon(idx, nc[1]); if (n) out.push(n); }
  return [...out, ...linkedProjects(t, idx)];
}

/** Musicians of a wake prompt: its item headers « — X ✓ », written by the
 *  server's buildWakePrompt (protocol lines, one per woken result). */
export function wakeProjects(ev, idx) {
  return [...String(ev?.text || '').matchAll(WAKE_ITEM_RE)].map(m => canon(idx, m[1])).filter(Boolean);
}

/** Musicians a system notification is about. */
export function systemProjects(ev, idx, runProject = () => null) {
  const out = [];
  const about = Array.isArray(ev?.about) ? ev.about : [ev?.about, ev?.project];
  for (const a of about) { const n = canon(idx, a); if (n) out.push(n); }
  const text = String(ev?.text || '');
  for (const m of text.matchAll(RUN_ID_RE)) { const n = canon(idx, runProject(m[0])); if (n) out.push(n); }
  if (!out.length) {
    const re = LEGACY_HEADERS[ev?.source];
    const m = re ? re.exec(text) : null;
    const n = m ? canon(idx, m[1]) : null;
    if (n) out.push(n);
  }
  return out;
}

function sourceProject(source, idx) {
  const s = String(source || '');
  const short = /^shortcut(?:→|->)(.+)$/.exec(s);
  return canon(idx, short ? short[1] : s);
}

const uniq = (a) => [...new Set(a)].sort((x, y) => x.localeCompare(y, 'fr', { sensitivity: 'base' }));

function lastText(ev) {
  let t = '';
  for (const b of ev?.message?.content || []) if (b?.type === 'text' && b.text?.trim()) t = b.text.trim();
  return t;
}

/**
 * Tags for a chef log, event by event. Returns { tags, wakeTurns }: `tags[i]`
 * is the sorted list of musicians for events[i] when it is a message of the
 * thread (user_prompt, musician notification, chef result), else undefined;
 * `wakeTurns` holds the orch_turn ids opened by a wake. Pure: reads nothing.
 *   turnTasks(orchTurn) → musicians the turn launched tasks for.
 */
export function tagEvents(events, { idx, turnTasks = () => [], runProject = () => null } = {}) {
  const turns = new Map();
  const turn = (id) => {
    if (!turns.has(id)) turns.set(id, { opened: false, wake: [], prefix: [] });
    return turns.get(id);
  };
  events.forEach((ev, i) => {
    if (ev?.type !== 'user_prompt' || !ev.orch_turn) return;
    const t = turn(ev.orch_turn);
    if (t.opened) return;
    t.opened = true;
    t.openIdx = i;
    if (ev.source === 'wake') { t.isWake = true; t.wake = wakeProjects(ev, idx); }
    const p = prefixProject(ev.text, idx);
    if (p) t.prefix = [p];
  });
  const launched = (id) => (turnTasks(id) || []).map(n => canon(idx, n)).filter(Boolean);
  const tags = new Array(events.length);
  const replyText = new Map();
  // Messages already tagged, in thread order: { text (flat), tags } — a quoted
  // reply finds the message it quotes here (0.186.1).
  const seen = [];
  const quoted = (quote) => {
    const key = quoteKey(quote);
    if (!key) return null;
    for (let k = seen.length - 1; k >= 0; k--) if (seen[k].text.includes(key)) return seen[k].tags;
    return null;
  };
  events.forEach((ev, i) => {
    if (!ev) return;
    tagOne(ev, i);
    if (tags[i] === undefined) return;
    const text = ev.type === 'result'
      ? `${replyText.get(ev.orch_turn) || ''}\n${typeof ev.result === 'string' ? ev.result : ''}`
      : ev.type === 'user_prompt' ? splitReplyQuote(ev.text).body : ev.text;
    seen.push({ text: flat(text), tags: tags[i] });
  });
  function tagOne(ev, i) {
    if (ev.type === 'assistant' && ev.orch_turn) {
      const t = lastText(ev);
      if (t) replyText.set(ev.orch_turn, t);
      return;
    }
    if (ev.type === 'user_prompt' && typeof ev.text === 'string') {
      const own = sourceProject(ev.source, idx);
      if (own) { tags[i] = [own]; return; }
      if (ev.source === 'wake') { tags[i] = uniq(wakeProjects(ev, idx)); return; }
      if (ev.source) { tags[i] = uniq([...systemProjects(ev, idx, runProject), ...linkedProjects(ev.text, idx)]); return; }
      // The user's own words name the musician; otherwise a reply to a quoted
      // message inherits that message's musicians (0.186.1).
      const { quote, body } = splitReplyQuote(ev.text);
      const named = namedProjects(body, idx);
      const inherited = named.length || quote == null ? [] : (quoted(quote) || linkedProjects(quote, idx));
      tags[i] = uniq([...named, ...inherited, ...(ev.orch_turn ? launched(ev.orch_turn) : [])]);
      return;
    }
    if (ev.type === 'notification' && (ev.subtype === 'musician_done' || ev.subtype === 'musician_question')) {
      const own = sourceProject(ev.source, idx);
      tags[i] = own ? [own] : uniq(systemProjects(ev, idx, runProject));
      return;
    }
    if (ev.type === 'result' && ev.orch_turn) {
      const t = turns.get(ev.orch_turn) || { wake: [], prefix: [] };
      const cited = uniq([...launched(ev.orch_turn), ...t.prefix, ...t.wake,
        ...linkedProjects(replyText.get(ev.orch_turn) || ev.result || '', idx)]);
      // A reply that names no musician answers the message that opened its
      // turn: it inherits that message's musicians (0.186.1).
      tags[i] = cited.length || t.openIdx == null ? cited : (tags[t.openIdx] || []);
    }
  }
  const wakeTurns = new Set([...turns].filter(([, t]) => t.isWake).map(([id]) => id));
  return { tags, wakeTurns };
}

/**
 * Canonical fleet name for a filter value, any case (« VuBox » → « vuBox »),
 * or null when it names no musician. Pure.
 */
export function resolveProject(idx, name) {
  return canon(idx, name);
}

/** True when `tags` (one message's musicians) contain `project`, any case. */
export function taggedWith(tags, project) {
  const p = String(project || '').trim().toLowerCase();
  return !!p && Array.isArray(tags) && tags.some(t => String(t).toLowerCase() === p);
}

/**
 * Number of thread messages of `events` tagged with `project` (wake prompts are
 * not shown, so not counted). Lets a filtered history widen its window until it
 * holds enough messages of that musician (0.186.2). Pure.
 */
export function countTagged(events, tags, project) {
  let n = 0;
  events.forEach((ev, i) => {
    if (tags[i] === undefined) return;
    if (ev.type === 'user_prompt' && ev.source === 'wake') return;
    if (taggedWith(tags[i], project)) n++;
  });
  return n;
}

// ---------- I/O helpers (server) -------------------------------------------

const REQ_FILE_RE = /^r-(\d{8})T\d{6}-[0-9a-f]{6}\.json$/;

/**
 * orch_turn → musicians its request launched tasks for, from logs/requests,
 * for requests created on or after `sinceMs` (minus one day). `cache` (a Map,
 * owned by the caller) keeps each file's parsed turns keyed by mtime.
 */
export function requestTurnTasks(logsDir, { sinceMs = 0, cache = new Map(), conductor = 'chef' } = {}) {
  const dir = path.join(logsDir, 'requests');
  const from = new Date(Math.max(0, sinceMs - 86_400_000)).toISOString().slice(0, 10).replace(/-/g, '');
  const byTurn = new Map();
  // 0.193.0: finished requests move to archive/<YYYY-MM>/ after a day; the months
  // that can hold requests on or after `from` are read too (the open dir first).
  const files = [];
  try { for (const f of fs.readdirSync(dir)) files.push(path.join(dir, f)); } catch { return byTurn; }
  const fromMonth = `${from.slice(0, 4)}-${from.slice(4, 6)}`;
  try {
    for (const month of fs.readdirSync(path.join(dir, 'archive')).filter(x => /^\d{4}-\d{2}$/.test(x) && x >= fromMonth).sort()) {
      try { for (const f of fs.readdirSync(path.join(dir, 'archive', month))) files.push(path.join(dir, 'archive', month, f)); } catch { /* unreadable month */ }
    }
  } catch { /* no archive yet */ }
  for (const file of files) {
    const m = REQ_FILE_RE.exec(path.basename(file));
    if (!m || m[1] < from) continue;
    let st; try { st = fs.statSync(file); } catch { continue; }
    let hit = cache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs) {
      let r = null; try { r = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being written */ }
      hit = { mtimeMs: st.mtimeMs, turns: [], projects: [] };
      if (r && r.project === conductor) {
        hit.turns = (r.turns || []).map(t => t?.turn).filter(Boolean);
        hit.projects = [...new Set((r.tasks || []).map(t => t?.projet).filter(Boolean))];
      }
      cache.set(file, hit);
    }
    for (const t of hit.turns) byTurn.set(t, hit.projects);
  }
  return byTurn;
}

/** run id → its run.json project (cached; a run never changes project). */
export function runProjectReader(logsDir, cache = new Map()) {
  return (run) => {
    if (!/^p-\d{8}T\d{6}-[0-9a-f]{6}$/.test(String(run || ''))) return null;
    if (cache.has(run)) return cache.get(run);
    let p = null;
    try { p = JSON.parse(fs.readFileSync(path.join(logsDir, 'runs', run, 'run.json'), 'utf8')).project || null; } catch { /* unknown run */ }
    if (p) cache.set(run, p);
    return p;
  };
}
