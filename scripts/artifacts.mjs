// ============================================================================
// scripts/artifacts.mjs — what a musician PRODUCED for the user (0.186.0)
// ============================================================================
//
// User request (2026-11-19): « Orchestrateur: dans chaque onglet musicien, un
// panel artefact : tous les liens et les téléchargeables (apk, images créés,
// emails rédigés, ... pas de code source ! ) ».
//
// Sources, read without ever walking a project tree:
//   - the musician's log (and its lanes' logs), read INCREMENTALLY from a bounded
//     tail: links and file paths cited in each turn's final result, files written
//     by its Write tool;
//   - builds/<project>/ of the orchestrator (published APKs), one readdir.
// Each cited file is then checked on the disk (scripts/file-access.mjs: allowed
// roots, secrets, links and short names refused) and must pass `fileVerdict`:
// a WHITELIST of deliverable types (apk, images, videos, sounds, documents), so
// source code is out by construction, plus refused folders (sources, tests,
// dependencies), sensitive data (psyprofile-data, « privé ») and repository docs.
// Pure helpers are exported for the tests; nothing here mutates its input.
// ============================================================================

import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import '../public/turn-core.js';
import { accessFile, pathVerdict, ALLOWED_ROOTS, MEDIA_TYPES } from './file-access.mjs';

const win = path.win32;
const TurnCore = globalThis.TurnCore;

export const KIND_EXTENSIONS = Object.freeze({
  apk: Object.freeze(['apk', 'aab']),
  image: Object.freeze(['png', 'jpg', 'jpeg', 'gif', 'webp']),
  video: Object.freeze(['mp4', 'webm', 'mov', 'mkv']),
  audio: Object.freeze(['wav', 'mp3', 'ogg', 'm4a', 'flac', 'opus']),
  document: Object.freeze(['pdf', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp',
    'epub', 'eml', 'msg', 'md', 'txt', 'srt', 'vtt']),
});
export const KINDS = Object.freeze(['link', ...Object.keys(KIND_EXTENSIONS)]);

const EXT_KIND = Object.freeze(Object.fromEntries(
  Object.entries(KIND_EXTENSIONS).flatMap(([kind, exts]) => exts.map(e => [e, kind]))));
const ALL_EXTS = Object.keys(EXT_KIND);

// Folders whose content is the project's own material (sources, tests, assets of
// the app, dependencies, tooling), never something produced for the user.
const EXCLUDED_DIRS = Object.freeze(new Set(['node_modules', '.git', '.svn', '.hg', '.venv', 'venv', '__pycache__',
  '.gradle', '.idea', '.vscode', '.claude', 'logs', 'src', 'res', 'public', 'assets', 'static', 'scripts', 'test',
  'tests', '__tests__', 'spec', 'fixtures', 'changelog.d', 'vendor', 'third_party']));
// Sensitive data, whatever its type.
const SENSITIVE_SEGMENT = [/^psyprofile-data$/i, /(^|[._-])priv[eé](?=$|[._-])/i];
// Repository documents (what the project is, not what it produced).
const REPO_DOC = /^(readme|changelog|claude|claude\.local|agents|todo_list|user_requirements|tests|license|licence|contributing|memory|security|code_of_conduct|requirements([._-].*)?|robots|cmakelists|notice|authors|copying|known-ko)\.(md|txt)$/i;
const TEXT_DOC_EXT = new Set(['md', 'txt']);

// Links: a link to a code file is source code; sensitive query parameters are dropped.
const CODE_EXT = new Set(`js mjs cjs jsx ts tsx py kt kts java css scss sass less json jsonc yml yaml toml ini gradle
  sh bash ps1 psm1 bat cmd c h cpp hpp cc go rs rb php cs swift scala sql lock env properties xml vue svelte`.split(/\s+/));
const SENSITIVE_PARAM = /^(token|access_token|refresh_token|id_token|key|api_?key|secret|client_secret|password|passwd|pwd|auth|sig|signature)$/i;

export const LOG_WINDOW = 16 * 1024 * 1024;   // first read: the log's tail only
export const MAX_ENTRIES = 600;                // remembered per project (most recent kept)
export const MAX_ITEMS = 300;                  // served per request

const extOf = (name) => {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
};

/** 'apk' | 'image' | 'video' | 'audio' | 'document' | null (not a deliverable type). */
export function kindOfFile(name) {
  return EXT_KIND[extOf(win.basename(String(name || '')))] || null;
}

/**
 * Whether a file may be listed as an artifact, from its full path alone.
 * → {ok: true, kind} or {ok: false, reason}. `roots` exists for the tests.
 */
export function fileVerdict(fullPath, { roots = ALLOWED_ROOTS } = {}) {
  const p = String(fullPath || '');
  const base = win.basename(p);
  const kind = kindOfFile(base);
  if (!kind) return { ok: false, reason: 'type non livrable (code source, configuration, données)' };
  const v = pathVerdict(p, { roots });   // on the raw text: « .. » is refused, never resolved
  if (!v.ok) return { ok: false, reason: v.reason };
  const dirs = v.path.split('\\').slice(1, -1);
  if ([...dirs, base].some(s => SENSITIVE_SEGMENT.some(re => re.test(s)))) return { ok: false, reason: 'données sensibles : jamais listées' };
  if (dirs.some(s => EXCLUDED_DIRS.has(s.toLowerCase()))) return { ok: false, reason: 'dossier du code, des tests ou des dépendances' };
  if (TEXT_DOC_EXT.has(extOf(base))) {
    if (base.startsWith('.') || REPO_DOC.test(base)) return { ok: false, reason: 'document du dépôt, pas un livrable' };
    if (dirs.some(s => s.toLowerCase() === '.orchestrateur')) return { ok: false, reason: 'document interne d’une exécution' };
  }
  return { ok: true, kind };
}

/** A cleaned link, or null when it must not be listed (not http(s), code, technical route). */
export function cleanUrl(raw) {
  let s = String(raw || '').trim().replace(/[.,;:!?'"»*_]+$/u, '');
  // A closing parenthesis belongs to the link only when it has its opening one.
  while (s.endsWith(')') && (s.match(/\(/g) || []).length < (s.match(/\)/g) || []).length) s = s.slice(0, -1).replace(/[.,;:!?]+$/, '');
  if (s.startsWith('/downloads/')) return /^\/downloads\/[\w.%/-]+$/.test(s) ? s : null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (CODE_EXT.has(extOf(decodeURIComponent(u.pathname)))) return null;
  const local = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(u.hostname);
  if (local && /^\/api(\/|$)/.test(u.pathname)) return null;
  u.username = ''; u.password = '';
  const kept = [...u.searchParams].filter(([k]) => !SENSITIVE_PARAM.test(k));
  u.search = '';
  for (const [k, v] of kept) u.searchParams.append(k, v);
  return u.toString();
}

const EXT_ALT = ALL_EXTS.join('|');
const PATH_TOKEN = new RegExp(String.raw`(?:[A-Za-z]:[\\/])?(?:[^\s\`"'<>|*?«»()\[\]{}]+[\\/])*[^\s\`"'<>|*?«»()\[\]{}\\/:]+\.(?:${EXT_ALT})(?![A-Za-z0-9])`, 'gi');
const QUOTED = /`([^`\n]{1,400})`|«\s*([^»\n]{1,400}?)\s*»|"([^"\n]{1,400})"|\[\[(?:(?:fichier|file|chemin|path)\s*:\s*)?([^\[\]\n]{1,400})\]\]/g;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\]\[]+/g;
const DOWNLOADS_IN_TEXT = /(?:^|[\s(`"'«])(\/downloads\/[^\s)"'`<>»]+)/g;

/**
 * Links and file paths cited in a text. Paths are resolved against `base`
 * (the project folder); a relative path without base is dropped.
 * → {urls: string[], paths: string[]} (deduplicated, in order of appearance).
 */
export function extractFromText(text, { base = null } = {}) {
  const t = String(text || '');
  const urls = [], paths = [];
  const addUrl = (raw) => { const u = cleanUrl(raw); if (u && !urls.includes(u)) urls.push(u); };
  for (const m of t.matchAll(URL_IN_TEXT)) addUrl(m[0]);
  for (const m of t.matchAll(DOWNLOADS_IN_TEXT)) addUrl(m[1]);
  const addPath = (raw) => {
    const s = String(raw || '').trim().replace(/[.,;:!?'"»)]+$/u, '').replace(/:\d+(?::\d+)?$/, '');
    if (!s || s.includes('://') || /(^|[\\/])\.\.([\\/]|$)/.test(s) || /^[\\/]{2}/.test(s) || s.startsWith('/downloads/') || !kindOfFile(s)) return;
    const abs = /^[A-Za-z]:[\\/]/.test(s);
    if (!abs && !base) return;
    if (!abs && /^[\\/]/.test(s)) return;
    const full = abs ? win.normalize(s) : win.join(win.normalize(base), s);
    if (!paths.some(p => p.toLowerCase() === full.toLowerCase())) paths.push(full);
  };
  const noUrls = t.replace(URL_IN_TEXT, ' ');
  for (const m of noUrls.matchAll(QUOTED)) addPath(m[1] ?? m[2] ?? m[3] ?? m[4]);
  for (const m of noUrls.replace(QUOTED, ' ').matchAll(PATH_TOKEN)) addPath(m[0]);
  return { urls, paths };
}

/** Short display name of a link: host + path, without the scheme. */
export function linkName(url) {
  if (url.startsWith('/')) return url;
  try {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname).replace(/\/$/, '');
    return (u.host + p) || url;
  } catch { return url; }
}

const idOf = (key) => crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);

function openOf(kind, real) {
  const ext = extOf(real);
  if (MEDIA_TYPES[`.${ext}`]) return MEDIA_TYPES[`.${ext}`].split('/')[0];
  if (ext === 'pdf') return 'pdf';
  if (['md', 'txt', 'csv', 'srt', 'vtt'].includes(ext)) return 'text';
  return 'download';
}

// ---------------------------------------------------------------------------
// Reading the logs (incremental, bounded)
// ---------------------------------------------------------------------------

/** One parsed log event → artifact references it carries, given the turn it belongs to. */
export function refsOfEvent(ev, { base, turn }) {
  if (!ev || typeof ev !== 'object') return [];
  const at = ev.timestamp || turn?.at || null;
  const origin = { at: turn?.at || at, prompt: turn?.prompt || '', turnId: ev.orch_turn || turn?.turnId || null };
  if (ev.type === 'result') {
    if (TurnCore.isPhantomResult(ev) || typeof ev.result !== 'string') return [];
    const { urls, paths } = extractFromText(ev.result, { base });
    return [...urls.map(url => ({ type: 'link', url, seenAt: at, origin })),
      ...paths.map(p => ({ type: 'file', path: p, seenAt: at, origin, how: 'cité' }))];
  }
  if (ev.type === 'assistant') {
    const out = [];
    for (const b of ev.message?.content || []) {
      if (b?.type !== 'tool_use' || b.name !== 'Write') continue;
      const fp = b.input?.file_path;
      if (typeof fp !== 'string' || !kindOfFile(fp)) continue;
      const abs = /^[A-Za-z]:[\\/]/.test(fp);
      if (!abs && !base) continue;
      out.push({ type: 'file', path: abs ? win.normalize(fp) : win.join(win.normalize(base), fp), seenAt: at, origin, how: 'créé' });
    }
    return out;
  }
  return [];
}

const INTERESTING = (line) => !line.startsWith('{"type":"stream_event"') &&
  (line.includes('"user_prompt"') || line.includes('"result"') || line.includes('"name":"Write"'));

function promptTurn(ev) {
  return {
    at: ev.timestamp || null,
    prompt: TurnCore.summarizePrompt(ev.text || '', 140),
    turnId: ev.orch_turn || null,
  };
}

async function readRange(file, start, end) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(end - start);
    await fh.read(buf, 0, buf.length, start);
    return buf;
  } finally { await fh.close(); }
}

/**
 * The index: per project, what its logs cited (kept between requests), then a
 * fresh look at the disk for each file at every listing.
 * opts: {logsDir, buildsDir, projectsOf() → [{name, path}], roots?, window?}
 */
export function createArtifactIndex({ logsDir, buildsDir, projectsOf, roots = ALLOWED_ROOTS, window = LOG_WINDOW }) {
  const state = new Map();     // project → {logs: Map<file, {offset, partial, turn}>, entries: Map<key, ref>}
  const locks = new Map();

  const logsOf = (name) => [path.join(logsDir, `${name}.jsonl`),
    ...[1, 2, 3, 4].map(k => path.join(logsDir, 'lanes', name, `${k}.jsonl`))];

  function remember(st, ref) {
    const key = ref.type === 'link' ? `u:${ref.url}` : `f:${ref.path.toLowerCase()}`;
    st.entries.delete(key);            // re-inserted last: the map stays in order of last citation
    st.entries.set(key, { ...ref, key });
    if (st.entries.size > MAX_ENTRIES) st.entries.delete(st.entries.keys().next().value);
  }

  async function feed(st, file, base) {
    let size;
    try { size = (await fsp.stat(file)).size; } catch { st.logs.delete(file); return; }
    let ls = st.logs.get(file);
    if (ls && size < ls.offset) ls = null;   // log replaced or truncated: read its tail again
    const start = ls ? ls.offset : Math.max(0, size - window);
    if (ls && size === ls.offset) return;
    const buf = await readRange(file, start, size);
    let text = (ls ? ls.partial : '') + buf.toString('utf8').replace(/\u0000+/g, '');
    if (!ls && start > 0) text = text.slice(text.indexOf('\n') + 1);   // cut line at the head
    const nl = text.lastIndexOf('\n');
    let turn = ls?.turn || null;
    for (const line of (nl >= 0 ? text.slice(0, nl) : '').split('\n')) {
      if (!line || !INTERESTING(line)) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'user_prompt') { turn = promptTurn(ev); continue; }
      for (const ref of refsOfEvent(ev, { base, turn })) remember(st, ref);
    }
    st.logs.set(file, { offset: size, partial: nl >= 0 ? text.slice(nl + 1) : text, turn });
  }

  function fileItem(ref) {
    const verdict = fileVerdict(ref.path, { roots });
    if (!verdict.ok) return null;
    const a = accessFile(ref.path, { roots });
    if (a.status !== 'ok') return null;
    const again = fileVerdict(a.path, { roots });   // the real path must pass too
    if (!again.ok) return null;
    return {
      id: idOf(`f:${a.path.toLowerCase()}`), kind: again.kind, name: win.basename(a.path), path: a.path,
      size: a.size, date: a.mtime, open: openOf(again.kind, a.path), how: ref.how, origin: ref.origin,
    };
  }

  async function buildsItems(name) {
    const dir = path.join(buildsDir, name);
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return []; }
    return names.filter(n => kindOfFile(n)).map(n => fileItem({ path: path.join(dir, n), how: 'publié',
      origin: { at: null, prompt: 'publication (builds)', turnId: null } })).filter(Boolean);
  }

  async function compute(project) {
    let st = state.get(project.name);
    if (!st || st.base !== project.path) { st = { base: project.path, logs: new Map(), entries: new Map() }; state.set(project.name, st); }
    for (const f of logsOf(project.name)) await feed(st, f, project.path);
    const items = new Map();
    const put = (it) => { const prev = items.get(it.id); if (!prev || String(it.origin?.at || '') > String(prev.origin?.at || '')) items.set(it.id, it); };
    for (const it of await buildsItems(project.name)) put(it);
    for (const ref of st.entries.values()) {
      if (ref.type === 'link') put({ id: idOf(ref.key), kind: 'link', name: linkName(ref.url), url: ref.url, date: ref.seenAt, origin: ref.origin });
      else { const it = fileItem(ref); if (it) put(it); }
    }
    const sorted = [...items.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const counts = Object.fromEntries(KINDS.map(k => [k, sorted.filter(i => i.kind === k).length]));
    return { project: project.name, items: sorted.slice(0, MAX_ITEMS), counts, total: sorted.length };
  }

  /** → {project, items, counts, total} or null for an unknown project. One computation at a time per project. */
  async function list(name) {
    const project = (projectsOf() || []).find(p => p?.name === name && p.path);
    if (!project) return null;
    const run = (locks.get(name) || Promise.resolve()).catch(() => {}).then(() => compute(project));
    locks.set(name, run);
    return run;
  }

  /** The listed artifact with this id (never a path from the client), or null. */
  async function find(name, id) {
    const l = await list(name);
    return l ? l.items.find(i => i.id === id && i.path) || null : null;
  }

  return { list, find };
}
