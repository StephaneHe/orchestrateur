// ============================================================================
// scripts/project-sites.mjs — the addresses of a project's own sites (0.189.0)
// ============================================================================
//
// User report (2026-11-19): « Je vois, par exemple pour collection_trad, le panel
// Artefacts ne donne pas l'url du site créé en local pour sa gestion. C'est
// necessaire ».
//
// Shown at the head of the « Artefacts » tab, ALWAYS, even when no recent turn
// cites them. Sources, combined by local port:
//   - `.orchestrateur/pipeline.json` → operations.services (check.url, versionUrl,
//     scheduled task named in argv);
//   - the project's README*.md / CLAUDE.md (top level only): local URLs and
//     « port NNNN » mentions;
//   - every local URL cited in the musician's turn results and assistant text,
//     over the WHOLE log history (scanned once, then incrementally; state kept
//     under logs/artifacts-sites/), never tool output (test servers on random
//     ports);
//   - `tailscale serve status --json` (https front → local port) and
//     `tailscale status --json` (MagicDNS name) for the phone address;
//   - `netstat` (bound address) and an HTTP probe (the service answers or not).
// Never a secret: sensitive query parameters, credentials and token-looking
// fragments are dropped (`cleanSiteUrl`). Pure helpers are exported for the
// tests; nothing here mutates its input.
// ============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes

export const ORCHESTRATOR_PORTS = Object.freeze([7777, 7778]);
const MIN_PORT = 1024;
const MAX_PORT = 49151;          // above: Windows ephemeral range (test servers, clients)
const SENSITIVE_PARAM = /^(token|access_token|refresh_token|id_token|key|api_?key|secret|client_secret|password|passwd|pwd|auth|sig|signature|code)$/i;
const SENSITIVE_FRAGMENT = /(token|secret|password|passwd|api_?key|access|auth|sig)/i;
const URL_RE = /https?:\/\/[^\s<>"'`\]\[|]+/g;
const PORT_PHRASE = /\bport\b[^\d\n]{0,20}?(\d{4,5})\b/gi;
const GENERIC_HEADING = /^(usage|utilisation|installation|install|run|running|quick ?start|d[ée]marrage|premier d[ée]marrage|getting started|setup|configuration|commands?|commandes?|lancement|lancer|start|overview|aper[çc]u|stack|environnement|environment|development|d[ée]veloppement)$/i;
const CODE_PATH = /\.(m?js|cjs|ts|css|map|json|py|kt|java|ps1|sh|ya?ml|toml|env|lock)$/i;
const SOURCE_RANK =Object.freeze({ service: 0, doc: 1, log: 2 });

const idOf = (key) => crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);

/** 'loopback' | 'machine' | 'tailnet' | null for a host name, given this PC's names. */
export function hostKind(hostname, { machineNames = [] } = {}) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return null;
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(h)) return 'loopback';
  if (h.endsWith('.ts.net')) return 'tailnet';
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) return 'tailnet';
  if (h.startsWith('fd7a:115c:a1e0:')) return 'tailnet';
  if (machineNames.some(n => n && n.toLowerCase() === h)) return 'machine';
  return null;
}

/** A local site URL without secret, or null (not http(s), not this PC, bad port). */
export function cleanSiteUrl(raw, { machineNames = [] } = {}) {
  let s = String(raw || '').trim().replace(/[.,;:!?'"»*_]+$/u, '');
  while (s.endsWith(')') && (s.match(/\(/g) || []).length < (s.match(/\)/g) || []).length) s = s.slice(0, -1).replace(/[.,;:!?]+$/, '');
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const kind = hostKind(u.hostname, { machineNames });
  if (!kind) return null;
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  u.username = ''; u.password = '';
  const kept = [...u.searchParams].filter(([k]) => !SENSITIVE_PARAM.test(k));
  u.search = '';
  for (const [k, v] of kept) u.searchParams.append(k, v);
  if (u.hash && SENSITIVE_FRAGMENT.test(u.hash)) u.hash = '';
  if (u.hostname === '0.0.0.0') u.hostname = '127.0.0.1';
  return { url: u.toString(), kind, port, scheme: u.protocol.slice(0, -1), host: u.hostname, path: u.pathname + u.search + u.hash };
}

const portOk = (p) => Number.isInteger(p) && p >= MIN_PORT && p <= MAX_PORT;

function cleanLabel(s) {
  return String(s || '')
    .replace(URL_RE, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>|]/g, ' ')
    .replace(/\b(default )?port\b[^\d]{0,10}\d{4,5}/gi, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s:—–-]+|[\s:—–,.-]+$/g, '').trim();
}
const usableName = (s) => s && /\p{Ll}/u.test(s) && s.length >= 3 && s.length <= 70 && !GENERIC_HEADING.test(s);

/**
 * Local URLs and « port NNNN » mentions of a markdown document.
 * → [{port, url|null, scheme, kind, path, name|null, where: 'README.md:12'}]
 */
export function docMentions(text, file, { machineNames = [] } = {}) {
  const out = [];
  let heading = null, fence = false;
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    const h = !fence && /^#{1,6}\s+(.+)$/.exec(line);
    if (h) { heading = cleanLabel(h[1]); return; }
    const table = /^\s*\|.*\|\s*$/.test(line);
    const nameFor = (needle) => {
      if (table) {
        const cell = line.split('|').find(c => c.includes(needle));
        const n = cleanLabel(cell);
        if (usableName(n)) return n;
      }
      return usableName(heading) ? heading : null;
    };
    const where = `${file}:${i + 1}`;
    for (const m of line.matchAll(URL_RE)) {
      const c = cleanSiteUrl(m[0], { machineNames });
      if (c && (portOk(c.port) || c.kind === 'tailnet')) out.push({ ...c, name: nameFor(m[0]), where });
    }
    const noUrls = line.replace(URL_RE, ' ');
    for (const m of noUrls.matchAll(PORT_PHRASE)) {
      const port = Number(m[1]);
      if (portOk(port)) out.push({ port, url: null, scheme: 'http', kind: 'loopback', path: '/', name: nameFor(m[1]), where });
    }
  });
  return out;
}

/** Services declared in `.orchestrateur/pipeline.json` → [{name, port, url, scheme, path, task}] */
export function servicesOf(pipeline, { machineNames = [] } = {}) {
  const services = pipeline?.operations?.services;
  if (!services || typeof services !== 'object') return [];
  const out = [];
  for (const [name, svc] of Object.entries(services)) {
    const argv = Array.isArray(svc?.argv) ? svc.argv.map(String) : [];
    const tn = argv.findIndex(a => /^\/tn$/i.test(a));
    const task = tn >= 0 && argv[tn + 1] ? argv[tn + 1] : null;
    for (const raw of [svc?.check?.url, svc?.versionUrl, svc?.url]) {
      const c = raw && cleanSiteUrl(raw, { machineNames });
      if (c && portOk(c.port)) { out.push({ ...c, name, task }); break; }
    }
  }
  return out;
}

/** Local URLs of one parsed log event (final results and assistant TEXT only). */
export function citedInEvent(ev, { machineNames = [] } = {}) {
  if (!ev || typeof ev !== 'object') return [];
  let texts = [];
  if (ev.type === 'result' && typeof ev.result === 'string') texts = [ev.result];
  else if (ev.type === 'assistant') texts = (ev.message?.content || []).filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text);
  const out = [];
  for (const t of texts) for (const m of t.matchAll(URL_RE)) {
    const c = cleanSiteUrl(m[0], { machineNames });
    if (c && (portOk(c.port) || c.kind === 'tailnet')) out.push(c);
  }
  return out;
}

/** `tailscale serve status --json` → [{front: 'https://name:8444/', frontPort, target}] (target = local port). */
export function serveMappings(serveJson) {
  const out = [];
  for (const [hostPort, cfg] of Object.entries(serveJson?.Web || {})) {
    const m = /^(.+):(\d+)$/.exec(hostPort);
    if (!m) continue;
    const frontPort = Number(m[2]);
    const isHttps = !!serveJson?.TCP?.[m[2]]?.HTTPS;
    const proxy = cfg?.Handlers?.['/']?.Proxy;
    const t = proxy && /^https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\]):(\d+)/i.exec(proxy);
    if (!t) continue;
    const scheme = isHttps ? 'https' : 'http';
    const dflt = isHttps ? 443 : 80;
    out.push({ front: `${scheme}://${m[1]}${frontPort === dflt ? '' : `:${frontPort}`}/`, frontPort, target: Number(t[1]), host: m[1] });
  }
  return out;
}

/** `netstat -ano` → Map<port, Set<'all'|'loopback'|'tailnet'|'other'>> of listening TCP sockets. */
export function listeners(netstatText) {
  const map = new Map();
  for (const line of String(netstatText || '').split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTEN/i.exec(line);
    if (!m) continue;
    const addr = m[1].replace(/^\[|\]$/g, '');
    const kind = addr === '0.0.0.0' || addr === '::' ? 'all'
      : (addr === '::1' || addr.startsWith('127.')) ? 'loopback'
        : hostKind(addr) === 'tailnet' ? 'tailnet' : 'other';
    const port = Number(m[2]);
    map.set(port, new Set([...(map.get(port) || []), kind]));
  }
  return map;
}

/**
 * The site list from every source (pure).
 * input: {project, services, docs, cited: [{...clean, firstAt, lastAt}], serve, listening: Map|null,
 *         dnsName, probes: Map<port, boolean>}
 */
export function mergeSites({ project, services = [], docs = [], cited = [], serve = [], listening = null, dnsName = null, probes = new Map() }) {
  const ownOrchestrator = /^orchestrateur/i.test(String(project || ''));
  const byPort = new Map();
  const frontToTarget = new Map(serve.map(s => [`${s.host.toLowerCase()}:${s.frontPort}`, s.target]));
  const slot = (port) => {
    if (!byPort.has(port)) byPort.set(port, { port, names: [], schemes: [], paths: new Set(), phoneCited: [], sources: [], lastCitedAt: null, task: null });
    return byPort.get(port);
  };
  const add = (m, source) => {
    let port = m.port;
    if (m.kind === 'tailnet' && m.host) {
      const t = frontToTarget.get(`${m.host.toLowerCase()}:${port}`);
      if (t) port = t;
      else if (/\.ts\.net$/i.test(m.host) || !portOk(port)) return;   // a tailnet address with no local service known
    }
    if (!portOk(port) || (!ownOrchestrator && ORCHESTRATOR_PORTS.includes(port))) return;
    const s = slot(port);
    if (m.name) s.names.push({ name: m.name, rank: SOURCE_RANK[source.kind] });
    if (m.kind !== 'tailnet' || port === m.port) { if (m.scheme) s.schemes.push(m.scheme); }
    if (m.kind === 'machine' || (m.kind === 'tailnet' && port === m.port)) s.phoneCited.push(m.url);
    if (m.url && m.kind !== 'tailnet') {
      const p = m.path || '/';
      const bare = p.replace(/\/+$/, '') || '/';
      const technical = /^\/api(\/|$)|^\/(healthz?|isalive|version)\b/i.test(p) || CODE_PATH.test(p.split(/[?#]/)[0]);
      if (!technical && bare !== '/' && ![...s.paths].some(x => (x.replace(/\/+$/, '') || '/') === bare)) s.paths.add(p);
    }
    if (m.task) s.task = m.task;
    if (source.at && (!s.lastCitedAt || source.at > s.lastCitedAt)) s.lastCitedAt = source.at;
    if (!s.sources.some(x => x.kind === source.kind && x.label === source.label)) s.sources.push(source);
  };
  for (const sv of services) add(sv, { kind: 'service', label: sv.task ? `service « ${sv.name} » (tâche planifiée ${sv.task})` : `service « ${sv.name} »` });
  for (const d of docs) add(d, { kind: 'doc', label: d.where.replace(/:\d+$/, '') });
  for (const c of cited) add(c, { kind: 'log', label: 'cité dans un tour', at: c.lastAt || null });

  const sites = [...byPort.values()].map(s => {
    const best = s.names.slice().sort((a, b) => a.rank - b.rank)[0];
    const scheme = s.schemes.includes('https') && !s.schemes.includes('http') ? 'https' : 'http';
    const url = `${scheme}://127.0.0.1:${s.port}/`;
    const bound = listening ? listening.get(s.port) || null : null;
    const served = serve.find(x => x.target === s.port);
    let phoneUrl = null, phoneHow = null, phoneNote = null;
    if (served) { phoneUrl = served.front; phoneHow = 'tailscale serve (https, tailnet)'; }
    else if (bound && dnsName && (bound.has('all') || bound.has('tailnet'))) { phoneUrl = `http://${dnsName}:${s.port}/`; phoneHow = 'réseau Tailscale (vérifié : écoute sur le réseau)'; }
    else if (bound && bound.has('loopback')) phoneNote = 'écoute seulement sur ce PC (127.0.0.1) : à publier avec tailscale serve pour le téléphone';
    else if (dnsName && s.phoneCited.length) { phoneUrl = `http://${dnsName}:${s.port}/`; phoneHow = 'réseau Tailscale (cité, non vérifié)'; }
    else if (dnsName) { phoneUrl = `http://${dnsName}:${s.port}/`; phoneHow = 'réseau Tailscale (non vérifié : seulement si le service écoute sur le réseau)'; }
    const probe = probes.get(s.port);
    const state = probe === true ? 'up' : probe === false ? 'down' : (listening ? (bound ? 'up' : 'down') : 'unknown');
    const paths = [...s.paths].slice(0, 4).map(p => ({ url: `${scheme}://127.0.0.1:${s.port}${p}`, path: p }));
    const rank = Math.min(...s.sources.map(x => SOURCE_RANK[x.kind]));
    return {
      id: idOf(`site:${s.port}`), port: s.port, name: best?.name || `${project} — port ${s.port}`, url, paths,
      phoneUrl, phoneHow, phoneNote, state, listen: bound ? [...bound] : null, task: s.task,
      sources: s.sources, lastCitedAt: s.lastCitedAt, rank,
    };
  });
  return sites.sort((a, b) => a.rank - b.rank || (a.state === 'up' ? 0 : 1) - (b.state === 'up' ? 0 : 1) || a.port - b.port);
}

// ---------------------------------------------------------------------------
// I/O: docs, log history (persisted), tailscale, netstat, probes
// ---------------------------------------------------------------------------

function run(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** Any HTTP answer (whatever the status) = the service answers. */
export function probeUrl(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const lib = url.startsWith('https:') ? https : http;
      const req = lib.get(url, { timeout: timeoutMs, rejectUnauthorized: false }, (res) => { res.resume(); end(true); req.destroy(); });
      req.on('timeout', () => { req.destroy(); end(false); });
      req.on('error', () => end(false));
    } catch { end(false); }
  });
}

const HOST_MARK = /(127\.\d+\.\d+\.\d+|localhost|0\.0\.0\.0|\[::1\]|\.ts\.net|\/\/100\.\d+\.\d+\.\d+)[:/]/i;

/**
 * Index of project sites. opts: {logsDir, stateDir, projectsOf() → [{name, path}],
 * env?: {netstat(), tailscaleServe(), tailscaleStatus(), probe(url)} (tests), firstScanWaitMs?}
 */
export function createSiteIndex({ logsDir, stateDir, projectsOf, env = {}, firstScanWaitMs = 2000 }) {
  const cache = { netstat: null, serve: null, status: null };
  const docsCache = new Map();
  const scans = new Map();
  const probeCache = new Map();
  const machine = os.hostname();

  const sys = {
    netstat: env.netstat || (() => run('netstat', ['-ano', '-p', 'TCP']).then(a => run('netstat', ['-ano', '-p', 'TCPv6']).then(b => (a || b) ? `${a || ''}\n${b || ''}` : null))),
    tailscaleServe: env.tailscaleServe || (() => run('tailscale', ['serve', 'status', '--json']).then(t => { try { return t ? JSON.parse(t) : null; } catch { return null; } })),
    tailscaleStatus: env.tailscaleStatus || (() => run('tailscale', ['status', '--json']).then(t => { try { return t ? JSON.parse(t) : null; } catch { return null; } })),
    probe: env.probe || probeUrl,
  };
  async function cached(key, ttl, fn) {
    const c = cache[key];
    if (c && Date.now() - c.at < ttl) return c.value;
    const value = await fn().catch(() => null);
    cache[key] = { at: Date.now(), value };
    return value;
  }

  async function machineInfo() {
    const st = await cached('status', 5 * 60_000, sys.tailscaleStatus);
    const dnsName = st?.Self?.DNSName ? String(st.Self.DNSName).replace(/\.$/, '') : null;
    const names = [machine, st?.Self?.HostName, dnsName ? dnsName.split('.')[0] : null].filter(Boolean);
    return { dnsName, machineNames: [...new Set(names.map(n => n.toLowerCase()))] };
  }

  async function readDocs(project, machineNames) {
    let names = [];
    try { names = (await fsp.readdir(project.path)).filter(n => /^(readme[\w.-]*\.md|claude\.md)$/i.test(n)); } catch { names = []; }
    const files = [...names.map(n => ({ file: n, full: path.join(project.path, n) })),
      { file: '.orchestrateur/pipeline.json', full: path.join(project.path, '.orchestrateur', 'pipeline.json') }];
    const docs = [], services = [];
    for (const f of files) {
      let st;
      try { st = await fsp.stat(f.full); } catch { continue; }
      const key = `${f.full}|${st.mtimeMs}|${st.size}|${machineNames.join(',')}`;
      let parsed = docsCache.get(f.full);
      if (!parsed || parsed.key !== key) {
        const text = await fsp.readFile(f.full, 'utf8').catch(() => '');
        let value;
        if (f.file.endsWith('.json')) { let j = null; try { j = JSON.parse(text); } catch { j = null; } value = { services: servicesOf(j, { machineNames }) }; }
        else value = { docs: docMentions(text, f.file, { machineNames }) };
        parsed = { key, value };
        docsCache.set(f.full, parsed);
      }
      docs.push(...(parsed.value.docs || []));
      services.push(...(parsed.value.services || []));
    }
    return { docs, services };
  }

  const stateFile = (name) => path.join(stateDir, `${name.replace(/[^\w.-]/g, '_')}.json`);
  const logsOf = (name) => [path.join(logsDir, `${name}.jsonl`), ...[1, 2, 3, 4].map(k => path.join(logsDir, 'lanes', name, `${k}.jsonl`))];

  async function scanFile(state, file, machineNames) {
    let size;
    try { size = (await fsp.stat(file)).size; } catch { return false; }
    const prev = state.logs[file];
    let start = prev && prev.offset <= size ? prev.offset : 0;
    if (start === size) return false;
    const stream = fs.createReadStream(file, { start, end: size - 1, highWaterMark: 1 << 20 });
    let rest = Buffer.alloc(0);
    for await (const chunk of stream) {
      let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let from = 0, nl;
      while ((nl = buf.indexOf(10, from)) >= 0) {
        const head = buf.toString('utf8', from, Math.min(nl, from + 48));
        if (head.includes('"type":"result"') || head.includes('"type":"assistant"')) {
          const line = buf.toString('utf8', from, nl);
          if (HOST_MARK.test(line)) {
            let ev = null;
            try { ev = JSON.parse(line); } catch { ev = null; }
            const at = ev?.timestamp || null;
            for (const c of citedInEvent(ev, { machineNames })) {
              const key = c.url;
              const old = state.cited[key];
              state.cited[key] = { ...c, firstAt: old?.firstAt || at, lastAt: at || old?.lastAt || null, count: (old?.count || 0) + 1 };
            }
          }
        }
        from = nl + 1;
      }
      start += from;
      rest = buf.subarray(from);
      if (rest.length > 64 * 1024 * 1024) { start += rest.length; rest = Buffer.alloc(0); }   // pathological line: skipped
    }
    state.logs[file] = { offset: start };
    return true;
  }

  function scanHistory(name, machineNames) {
    const running = scans.get(name);
    if (running) return running;
    const p = (async () => {
      let state;
      try { state = JSON.parse(await fsp.readFile(stateFile(name), 'utf8')); } catch { state = null; }
      if (!state || state.version !== 1 || (state.machineNames || []).join(',') !== machineNames.join(',')) state = { version: 1, machineNames, logs: {}, cited: {} };
      let changed = false;
      for (const f of logsOf(name)) changed = (await scanFile(state, f, machineNames)) || changed;
      if (changed) {
        await fsp.mkdir(stateDir, { recursive: true });
        const tmp = `${stateFile(name)}.${process.pid}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(state));
        await fsp.rename(tmp, stateFile(name)).catch(async () => { await fsp.unlink(tmp).catch(() => {}); });
      }
      return state;
    })().finally(() => scans.delete(name));
    scans.set(name, p);
    return p;
  }

  async function probes(ports) {
    const out = new Map();
    await Promise.all(ports.map(async (port) => {
      const c = probeCache.get(port);
      if (c && Date.now() - c.at < 20_000) { out.set(port, c.up); return; }
      const up = await sys.probe(`http://127.0.0.1:${port}/`).catch(() => false);
      probeCache.set(port, { at: Date.now(), up });
      out.set(port, up);
    }));
    return out;
  }

  /** → {sites, historyScan: 'à jour' | 'en cours', dnsName} or null for an unknown project. */
  async function list(name) {
    const project = (projectsOf() || []).find(p => p?.name === name && p.path);
    if (!project) return null;
    const { dnsName, machineNames } = await machineInfo();
    const scan = scanHistory(name, machineNames);
    let timer = null;
    // A first scan of a long history goes on in the background; the answer does not wait for it.
    const waited = Promise.race([scan.catch(() => null), new Promise(r => { timer = setTimeout(() => r(null), firstScanWaitMs); })])
      .finally(() => clearTimeout(timer));
    const [docsAll, serveJson, netstatText, history] = await Promise.all([
      readDocs(project, machineNames),
      cached('serve', 60_000, sys.tailscaleServe),
      cached('netstat', 15_000, sys.netstat),
      waited,
    ]);
    let cited = history ? Object.values(history.cited) : [];
    if (!history) { try { cited = Object.values(JSON.parse(await fsp.readFile(stateFile(name), 'utf8')).cited || {}); } catch { cited = []; } }
    const serve = serveMappings(serveJson);
    const listening = netstatText ? listeners(netstatText) : null;
    const draft = mergeSites({ project: name, ...docsAll, cited, serve, listening, dnsName });
    const sites = mergeSites({ project: name, ...docsAll, cited, serve, listening, dnsName, probes: await probes(draft.map(s => s.port)) });
    return { sites, historyScan: history ? 'à jour' : 'en cours', dnsName };
  }

  return { list };
}
