// ============================================================================
// scripts/doc-site.mjs — the fleet's documents web server (0.192.0)
// ============================================================================
//
// User requests (2026-11-20):
// « Tu viens de me donner accès à un fichier index.html et je peux l'ouvrir quand je click
// dessus. A part que je ne peux l'ouvrir que comme fichier texte. Il faut, quand c'est ce
// genre de fichier, me le servir en http, ou le montrer en html. Il faut que je puisse le
// parcrourir et naviguer s'il contient des liens. »
// « Pour les fichiers index.html et compagnies, peut-être que l'orchestrateur peut avoir un
// serveur web, donc le répertoire racine à servir contiendrait des liens symboliques (ou
// équivalent windows) dans un répertoire spécifique par musicien. Ainsi il y a un serveur
// pour tous les musiciens, et chaque musicien peut facilement exposer ses docs. Toutes les
// documentations, écritures, ... sauf code (équivalent des artefacts en fait) doivent
// apparaitre ici »
//
// Layout: <orchestrator>/docs-site/<project>/<link> where every <link> is a directory
// JUNCTION (created without admin rights, unlike a symbolic link) to a documents folder of
// that project: its docs/ folder, its builds/<project>/ folder, every folder holding a
// deliverable cited by its turns (the artifacts index), every folder of a cited HTML page.
// A nested folder keeps its relative path (out/report → docs-site/p/out/report). The
// project's root folder and the folders of its code are never linked.
//
// Served by ONE http server of the orchestrator process, on its own port (default 7790):
// another origin than the dashboard, so a page never reads its responses or its storage.
// Every HTML page also gets `Content-Security-Policy: sandbox` WITHOUT allow-same-origin
// (opaque origin), `connect-src 'none'`, `form-action 'none'`: no fetch / XHR / WebSocket
// / form anywhere. Read-only (GET / HEAD), files streamed as they are (never executed),
// only the types of SERVED_TYPES, the network guard of the dashboard (loopback +
// Tailscale), every path resolved through OUR junctions only and then checked by
// file-access.mjs (secrets, "..", links below the target, 8.3 names) and by the code
// folder rule. A junction is only ever removed by unlinking IT, never recursively: a
// recursive delete through a junction would empty the project's folder.
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { accessFile, pathVerdict, ALLOWED_ROOTS, MEDIA_TYPES } from './file-access.mjs';
import { EXCLUDED_DIRS, SENSITIVE_SEGMENT } from './artifacts.mjs';

const win = path.win32;

export const DEFAULT_DOC_PORT = 7790;
export const SITE_DIR = 'docs-site';
export const SYNC_EVERY_MS = 10 * 60 * 1000;

/** Types a file may be served with; anything else is 404. Page resources (css, js, fonts) included. */
export const SERVED_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.markdown': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf', '.mkv': 'video/x-matroska',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.ppt': 'application/vnd.ms-powerpoint',
  '.odt': 'application/vnd.oasis.opendocument.text', '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation', '.rtf': 'application/rtf', '.epub': 'application/epub+zip',
  '.apk': 'application/vnd.android.package-archive',
  ...MEDIA_TYPES,
});

/** What a folder listing shows: documents, never page resources (css, js, fonts, json). */
export const LISTED_EXTS = Object.freeze(new Set(['.html', '.htm', '.md', '.markdown', '.txt', '.srt', '.vtt', '.csv',
  '.pdf', '.docx', '.xlsx', '.pptx', '.doc', '.xls', '.ppt', '.odt', '.ods', '.odp', '.rtf', '.epub', '.apk',
  '.svg', '.avif', '.bmp', '.mkv', ...Object.keys(MEDIA_TYPES)]));

// Inside a linked documents folder, the resources of a page (assets/, static/…) are
// served; only the folders of code, tests, dependencies and tooling stay out.
const PAGE_RESOURCE_DIRS = new Set(['public', 'assets', 'static', 'res']);
export const INNER_EXCLUDED = Object.freeze(new Set([...EXCLUDED_DIRS].filter(d => !PAGE_RESOURCE_DIRS.has(d))));

const lower = (s) => String(s).toLowerCase();
const normal = (p) => win.normalize(String(p)).replace(/^\\\\\?\\/, '').replace(/\\+$/, '');
export const isUnder = (full, root) => {
  const f = lower(normal(full)), r = lower(normal(root));
  return f === r || f.startsWith(`${r}\\`);
};
const sensitive = (seg) => SENSITIVE_SEGMENT.some(re => re.test(seg));
export const isHtmlFile = (p) => /\.html?$/i.test(String(p || ''));
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const encPath = (segs) => segs.map(encodeURIComponent).join('/');

/** Folders a project may expose (its own folder for docs, the orchestrator's builds/<p>). */
export function basesOf(project, buildsDir) {
  return [project.path, buildsDir ? win.join(buildsDir, project.name) : null].filter(Boolean);
}

/**
 * May `folder` be linked for `project`? → {ok, rel} | {ok: false, reason}.
 * Never the project's root, never a folder of its code (EXCLUDED_DIRS on the whole relative
 * path), never a sensitive or refused path. Text only; no disk access.
 */
export function folderVerdict(project, folder, { buildsDir = null, roots = ALLOWED_ROOTS } = {}) {
  const v = pathVerdict(folder, { roots });
  if (!v.ok) return { ok: false, reason: v.reason };
  const builds = buildsDir ? win.join(buildsDir, project.name) : null;
  if (builds && isUnder(v.path, builds)) {
    const rest = win.relative(builds, v.path);
    return { ok: true, rel: rest ? `builds\\${rest}` : 'builds' };
  }
  if (!isUnder(v.path, project.path)) return { ok: false, reason: 'hors du dossier du projet' };
  const rel = win.relative(normal(project.path), normal(v.path));
  if (!rel) return { ok: false, reason: 'dossier racine du projet : jamais exposé en entier' };
  const segs = rel.split('\\');
  if (segs[0] === 'builds') return { ok: false, reason: 'nom réservé' };
  if (segs.some(s => EXCLUDED_DIRS.has(lower(s)))) return { ok: false, reason: 'dossier du code, des tests ou des dépendances' };
  if (segs.some(sensitive)) return { ok: false, reason: 'données sensibles' };
  return { ok: true, rel };
}

/**
 * The links of a project: [{rel, target}], an ancestor covering its descendants, sorted.
 * `folders` are candidates (absolute); refused ones are dropped.
 */
export function linkPlan(project, folders, opts = {}) {
  const cands = [];
  for (const f of folders || []) {
    const v = folderVerdict(project, f, opts);
    if (v.ok) cands.push({ rel: v.rel, target: normal(pathVerdict(f, opts).path) });
  }
  const uniq = [...new Map(cands.map(c => [lower(c.rel), c])).values()].sort((a, b) => a.rel.length - b.rel.length);
  return uniq.filter((c, i) => !uniq.slice(0, i).some(a => isUnder(c.rel, a.rel)))
    .sort((a, b) => a.rel.localeCompare(b.rel));
}

/** The raw request path → decoded segments, or null for anything that is not a plain way down. */
export function parseSitePath(rawUrl) {
  const s = String(rawUrl || '').split(/[?#]/)[0];
  if (!s.startsWith('/')) return null;
  const parts = s.slice(1).split('/');
  const dir = parts[parts.length - 1] === '';
  let segs;
  try { segs = (dir ? parts.slice(0, -1) : parts).map(decodeURIComponent); } catch { return null; }
  if (segs.some(x => !x || x === '.' || x === '..' || /[\\/:*?"<>|\0-\x1f]/.test(x) || /[.\s]$/.test(x))) return null;
  return { segments: segs, dir };
}

/** http://host:port/ of the documents site as seen by the client that asked. */
export function siteOrigin(hostname, port) {
  const h = String(hostname || '127.0.0.1');
  return `http://${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}:${port}`;
}

/** Address of a site path (segments below the root). */
export function siteUrl(hostname, port, segments = [], { dir = false } = {}) {
  const p = encPath(segments);
  return `${siteOrigin(hostname, port)}/${p}${dir && p ? '/' : ''}`;
}

/** Headers of every response. HTML pages are sandboxed in an opaque origin. */
export function siteHeaders({ origin, kind }) {
  const common = {
    // No Cross-Origin-Resource-Policy: a sandboxed page has an opaque origin, so its own
    // CSS and images would count as cross-origin and be blocked. Access is the network guard.
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  };
  if (kind === 'pdf') return Object.freeze(common);   // the browser's PDF viewer refuses a sandboxed document
  const page = kind === 'page';
  const csp = page ? [
    'sandbox allow-scripts allow-popups allow-modals allow-downloads',
    "default-src 'none'",
    `script-src ${origin} 'unsafe-inline'`, `style-src ${origin} 'unsafe-inline'`,
    `img-src ${origin} data: blob:`, `media-src ${origin} data: blob:`, `font-src ${origin} data:`,
    `frame-src ${origin}`, "connect-src 'none'", "form-action 'none'", "base-uri 'none'", `frame-ancestors ${origin}`,
  ] : kind === 'listing'
    ? ['sandbox', "default-src 'none'", "style-src 'unsafe-inline'", "form-action 'none'", "base-uri 'none'"]
    : ['sandbox', "default-src 'none'", "style-src 'unsafe-inline'", `img-src ${origin} data:`, `media-src ${origin}`];
  return Object.freeze({ ...common, 'Content-Security-Policy': csp.join('; ') });
}

/** A folder listing: our own HTML, no script. `entries`: [{name, dir, size?}]. */
export function listingHtml({ title, segments, entries, note = '' }) {
  const up = segments.length ? `<li><a href="../">⬑ dossier parent</a></li>` : '';
  const rows = entries.map(e => `<li><a href="${esc(encodeURIComponent(e.name))}${e.dir ? '/' : ''}">${e.dir ? '📁' : '📄'} ${esc(e.name)}${e.dir ? '/' : ''}</a></li>`).join('');
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${esc(title)}</title><style>body{font:15px system-ui,sans-serif;margin:1.5rem;max-width:60rem;background:#111;color:#eee}` +
    `a{color:#ffb000;text-decoration:none}a:hover{text-decoration:underline}li{margin:.35rem 0;list-style:none}ul{padding:0}` +
    `.n{color:#999;font-size:.9em}</style><h1>${esc(title)}</h1>${note ? `<p class="n">${esc(note)}</p>` : ''}` +
    `<ul>${up}${rows || '<li class="n">Rien à afficher.</li>'}</ul></html>`;
}

const readLinkTarget = (p) => {
  try { return normal(fs.realpathSync.native(p)); } catch { return null; }
};

/** Removes ONE link (junction or symbolic link) without ever touching what it points to. */
export function removeLink(p) {
  try { fs.unlinkSync(p); return true; } catch {}
  try { fs.rmdirSync(p); return true; } catch {}
  return false;
}

/** Empties a folder of OUR tree: links unlinked, empty real folders removed. Never recursive delete. */
function removeTree(dir) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = win.join(dir, e.name);
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) removeLink(p);
    else if (st.isDirectory()) removeTree(p);
  }
  try { fs.rmdirSync(dir); } catch {}
}

/** The links present under docs-site/<project>: [{rel, linkPath, target}]. */
export function existingLinks(projDir) {
  const out = [];
  const walk = (dir, rel) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = win.join(dir, e.name), r = rel ? `${rel}\\${e.name}` : e.name;
      let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) out.push({ rel: r, linkPath: p, target: readLinkTarget(p) });
      else if (st.isDirectory()) walk(p, r);
    }
  };
  walk(projDir, '');
  return out;
}

/**
 * Brings docs-site/<project> to `plan` ∪ the still-valid existing links (a link exposed on
 * demand stays). A link whose target vanished or no longer passes the rule is unlinked.
 * → {created: [rel], removed: [rel], errors: [{rel, error}]}
 */
export function syncProjectLinks(siteRoot, project, plan, opts = {}) {
  const projDir = win.join(siteRoot, project.name);
  const created = [], removed = [], errors = [];
  fs.mkdirSync(projDir, { recursive: true });
  const valid = (l) => l.target && fs.existsSync(l.target) && (() => {
    const v = folderVerdict(project, l.target, opts);
    return v.ok && lower(v.rel) === lower(l.rel);
  })();
  for (const l of existingLinks(projDir)) {
    if (valid(l)) continue;
    if (removeLink(l.linkPath)) removed.push(l.rel);
  }
  const have = existingLinks(projDir);
  for (const p of plan) {
    if (have.some(h => isUnder(p.rel, h.rel))) continue;          // already covered
    if (!fs.existsSync(p.target)) continue;
    const linkPath = win.join(projDir, p.rel);
    try {
      // Links below the new one are now covered by it: unlink them first.
      for (const h of have.filter(h => isUnder(h.rel, p.rel))) if (removeLink(h.linkPath)) removed.push(h.rel);
      if (fs.existsSync(linkPath)) removeTree(linkPath);
      fs.mkdirSync(win.dirname(linkPath), { recursive: true });
      fs.symlinkSync(p.target, linkPath, 'junction');
      created.push(p.rel);
    } catch (e) { errors.push({ rel: p.rel, error: e.message }); }
  }
  return { created, removed, errors };
}

/**
 * Which file or folder a site path designates.
 * → {status: 'root'} | {status: 'site-dir', path, segments} | {status: 'ok', path, type, kind}
 *   | {status: 'dir', path} | {status: 'redirect', location} | {status: 'denied'|'missing', reason}
 */
export function resolveSitePath(siteRoot, parsed, { projects, buildsDir = null, roots = ALLOWED_ROOTS } = {}) {
  if (!parsed) return { status: 'missing', reason: 'adresse invalide' };
  const segs = parsed.segments;
  if (!segs.length) return { status: 'root' };
  const project = (projects || []).find(p => p && p.name === segs[0] && p.path);
  if (!project) return { status: 'missing', reason: 'musicien inconnu' };
  let cur = win.join(siteRoot, project.name), target = null, linkRel = '', i = 1;
  if (!fs.existsSync(cur)) return { status: 'missing', reason: 'aucun document exposé' };
  for (; i < segs.length && !target; i++) {
    const next = win.join(cur, segs[i]);
    let st; try { st = fs.lstatSync(next); } catch { return { status: 'missing', reason: 'introuvable' }; }
    linkRel = linkRel ? `${linkRel}\\${segs[i]}` : segs[i];
    if (st.isSymbolicLink()) {
      target = readLinkTarget(next);
      if (!target) return { status: 'missing', reason: 'dossier exposé disparu' };
      cur = target;
    } else if (st.isDirectory()) cur = next;
    else return { status: 'denied', reason: 'fichier étranger au site' };
  }
  const withSlash = () => ({ status: 'redirect', location: `${encodeURIComponent(segs[segs.length - 1])}/` });
  if (!target) return parsed.dir ? { status: 'site-dir', path: cur } : withSlash();
  // The junction must still be one we may have made for THIS project, at this place.
  const fv = folderVerdict(project, target, { buildsDir, roots });
  if (!fv.ok || lower(fv.rel) !== lower(linkRel)) return { status: 'denied', reason: 'lien non reconnu' };
  const inner = segs.slice(i);
  if (inner.some(s => INNER_EXCLUDED.has(lower(s)) || sensitive(s))) return { status: 'denied', reason: 'dossier du code ou données sensibles' };
  const a = accessFile(inner.length ? win.join(target, ...inner) : target, { roots });
  if (a.status === 'refused') return { status: 'denied', reason: a.reason };
  if (a.status === 'missing') return { status: 'missing', reason: 'introuvable' };
  if (!isUnder(a.path, target)) return { status: 'denied', reason: 'hors du dossier exposé' };
  if (a.status === 'directory') return parsed.dir ? { status: 'dir', path: a.path } : withSlash();
  if (parsed.dir) return { status: 'missing', reason: 'introuvable' };
  const ext = lower(win.extname(a.path));
  const type = SERVED_TYPES[ext];
  if (!type) return { status: 'missing', reason: 'type de fichier non servi (code ou inconnu)' };
  return { status: 'ok', path: a.path, type, size: a.size, kind: isHtmlFile(a.path) ? 'page' : ext === '.pdf' ? 'pdf' : 'file' };
}

/** Entries shown in a listing of a folder inside a linked target (documents and folders only). */
async function targetEntries(dir, roots) {
  let ents = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  return ents.filter(e => {
    if (e.name.startsWith('.') || sensitive(e.name)) return false;
    if (!pathVerdict(win.join(dir, e.name), { roots }).ok) return false;
    if (e.isDirectory()) return !INNER_EXCLUDED.has(lower(e.name));
    return e.isFile() && LISTED_EXTS.has(lower(win.extname(e.name)));
  }).map(e => ({ name: e.name, dir: e.isDirectory() }))
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'fr'));
}

async function siteDirEntries(dir) {
  let ents = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  return ents.filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => ({ name: e.name, dir: true }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** One byte range of a "Range: bytes=a-b" header, or null (whole file). */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  if (start > end || start >= size) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

/**
 * The documents site: links, http handler, and the URL of a cited file.
 * `foldersOf(project)` → candidate folders (async; e.g. those of the artifacts index).
 */
export function createDocSite({ root, buildsDir = null, projectsOf, foldersOf = async () => [], isAllowed = () => true,
  roots = ALLOWED_ROOTS, log = () => {} }) {
  const siteRoot = win.join(root, SITE_DIR);
  const opts = () => ({ buildsDir, roots });
  const projects = () => (projectsOf() || []).filter(p => p && p.name && p.path && /^[\w.-]+$/.test(p.name));
  let port = null;
  const lastSync = new Map();

  function defaultFolders(p) {
    return [win.join(p.path, 'docs'), buildsDir ? win.join(buildsDir, p.name) : null].filter(Boolean);
  }

  async function syncProject(p) {
    let extra = [];
    try { extra = await foldersOf(p); } catch (e) { log(`[doc-site] ${p.name} : dossiers des artefacts illisibles (${e.message})`); }
    const plan = linkPlan(p, [...defaultFolders(p), ...(extra || [])], opts());
    const r = syncProjectLinks(siteRoot, p, plan, opts());
    lastSync.set(p.name, Date.now());
    if (r.created.length || r.removed.length || r.errors.length) {
      log(`[doc-site] ${p.name} : +${r.created.join(', +') || '0'} −${r.removed.join(', −') || '0'}${r.errors.length ? ` erreurs ${JSON.stringify(r.errors)}` : ''}`);
    }
    return r;
  }

  /** Every project, one at a time; projects gone from the fleet lose their folder. */
  async function syncAll() {
    fs.mkdirSync(siteRoot, { recursive: true });
    const list = projects();
    for (const p of list) await syncProject(p);
    let dirs = [];
    try { dirs = fs.readdirSync(siteRoot, { withFileTypes: true }); } catch {}
    for (const d of dirs) if (d.isDirectory() && !list.some(p => p.name === d.name)) removeTree(win.join(siteRoot, d.name));
  }

  /**
   * The site path of a file of a project (its folder linked on demand when it may be).
   * → segments below the root, or null.
   */
  function exposeFile(absPath) {
    const file = normal(absPath);
    const p = projects().filter(x => isUnder(file, x.path) || (buildsDir && isUnder(file, win.join(buildsDir, x.name))))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!p) return null;
    const projDir = win.join(siteRoot, p.name);
    const find = () => existingLinks(projDir).find(l => l.target && isUnder(file, l.target));
    let link = find();
    if (!link) {
      const plan = linkPlan(p, [win.dirname(file)], opts());
      if (!plan.length) return null;
      try { syncProjectLinks(siteRoot, p, plan, opts()); } catch { return null; }
      link = find();
      if (!link) return null;
    }
    const inner = win.relative(link.target, file);
    return [p.name, ...link.rel.split('\\'), ...(inner ? inner.split('\\') : [])];
  }

  /** URL of a cited file as the dashboard's client reaches it (same host), or null. */
  function urlOf(absPath, hostname) {
    if (!port) return null;
    const segs = exposeFile(absPath);
    if (!segs) return null;
    const v = resolveSitePath(siteRoot, { segments: segs, dir: false }, { projects: projects(), ...opts() });
    return v.status === 'ok' ? siteUrl(hostname, port, segs) : null;
  }

  function projectUrl(name, hostname) {
    return port && projects().some(p => p.name === name) && fs.existsSync(win.join(siteRoot, name))
      ? siteUrl(hostname, port, [name], { dir: true }) : null;
  }

  async function handle(req, res) {
    const origin = siteOrigin(String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, ''), port);
    const send = (code, kind, body, extra = {}) => {
      res.writeHead(code, { ...siteHeaders({ origin, kind }), ...extra });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (!isAllowed(req.socket?.remoteAddress)) return send(403, 'listing', 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'listing', 'Method Not Allowed', { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' });
    const parsed = parseSitePath(req.url);
    const q = String(req.url || '').includes('?') ? new URLSearchParams(String(req.url).split('?')[1]) : new URLSearchParams();
    const forceList = q.has('liste');
    const html = (title, segments, entries, note) => send(200, 'listing', listingHtml({ title, segments, entries, note }), { 'Content-Type': 'text/html; charset=utf-8' });
    const v = resolveSitePath(siteRoot, parsed, { projects: projects(), ...opts() });
    if (v.status === 'root') {
      const names = projects().map(p => p.name).filter(n => fs.existsSync(win.join(siteRoot, n))).sort((a, b) => a.localeCompare(b, 'fr'));
      const withDocs = [];
      for (const n of names) if ((await siteDirEntries(win.join(siteRoot, n))).length) withDocs.push({ name: n, dir: true });
      return html('Documents des musiciens', [], withDocs, 'Documentation, écrits, maquettes, PDF, images… de chaque musicien. Jamais de code source.');
    }
    if (v.status === 'redirect') return send(301, 'listing', '', { Location: v.location });
    if (v.status === 'denied') return send(403, 'listing', v.reason || 'refusé', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (v.status === 'missing') return send(404, 'listing', v.reason || 'introuvable', { 'Content-Type': 'text/plain; charset=utf-8' });
    const segs = parsed.segments;
    const title = `Documents — ${segs.join(' / ')}`;
    if (v.status === 'site-dir') {
      if (segs.length === 1 && Date.now() - (lastSync.get(segs[0]) || 0) > 2 * 60 * 1000) {
        const p = projects().find(x => x.name === segs[0]);
        if (p) syncProject(p).catch(() => {});
      }
      return html(title, segs, await siteDirEntries(v.path));
    }
    if (v.status === 'dir') {
      if (!forceList) {
        const idx = resolveSitePath(siteRoot, { segments: [...segs, 'index.html'], dir: false }, { projects: projects(), ...opts() });
        if (idx.status === 'ok') return streamFile(idx);
      }
      return html(title, segs, await targetEntries(v.path, roots));
    }
    return streamFile(v);

    function streamFile(f) {
      const range = req.headers.range ? parseRange(req.headers.range, f.size) : null;
      if (range?.invalid) return send(416, f.kind, '', { 'Content-Range': `bytes */${f.size}` });
      const head = { 'Content-Type': f.type, 'Accept-Ranges': 'bytes' };
      if (!f.kind || f.kind === 'file') {
        const ext = lower(win.extname(f.path));
        if (!LISTED_EXTS.has(ext) && !/^(text|image|font)\/|javascript|json/.test(f.type)) head['Content-Disposition'] = 'attachment';
      }
      const start = range ? range.start : 0, end = range ? range.end : f.size - 1;
      res.writeHead(range ? 206 : 200, {
        ...siteHeaders({ origin, kind: f.kind }), ...head, 'Content-Length': String(Math.max(0, end - start + 1)),
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${f.size}` } : {}),
      });
      if (req.method === 'HEAD' || f.size === 0) return res.end();
      fs.createReadStream(f.path, { start, end }).on('error', () => res.destroy()).pipe(res);
    }
  }

  /** Starts the http server; resolves with the bound port, or null (port taken: the site is off). */
  function listen(wanted, host = '0.0.0.0') {
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        handle(req, res).catch((e) => { try { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('erreur'); } catch {} log(`[doc-site] ${e.message}`); });
      });
      server.on('error', (e) => { log(`[doc-site] port ${wanted} indisponible (${e.code || e.message}) : site des documents coupé`); resolve(null); });
      server.on('clientError', (_e, socket) => { try { socket.destroy(); } catch {} });
      server.listen(wanted, host, () => { port = server.address().port; resolve(port); });
    });
  }

  return {
    siteRoot, syncAll, syncProject, exposeFile, urlOf, projectUrl, handle, listen,
    get port() { return port; },
  };
}
