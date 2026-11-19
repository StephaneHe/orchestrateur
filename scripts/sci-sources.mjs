// ============================================================================
// scripts/sci-sources.mjs — scientific databases for the Recherche pipeline (0.187.0)
// ============================================================================
//
// User request (2026-11-19, « vas y »): give the Recherche pipeline direct
// access to free scientific databases (Ai2 Asta / Semantic Scholar, OpenAlex)
// and check EVERY reference cited by the code (Crossref / OpenAlex), a missing
// or inconsistent reference blocking the delivery until it is fixed or removed.
//
// - search:  OpenAlex + Semantic Scholar, merged (title, authors, year, DOI,
//            abstract, open full-text link).
// - verify:  DOI → Crossref, then OpenAlex, then the doi.org handle (existence
//            only); arXiv id → arXiv export API; PMID → OpenAlex; title + year
//            without identifier → OpenAlex then Crossref title search.
//            Found → year, title and first author compared with the record.
//            Every service unreachable → « unverifiable » (said, not blocking).
// - Keys (SEMANTIC_SCHOLAR_API_KEY, OPENALEX_API_KEY) are read from <root>/.env
//   or given by the server: sent ONLY as a header / parameter to their own host,
//   never written to a result, a log or a child environment.
// - Rate limits: one request at a time per host, minimum spacing per host,
//   429 / 5xx retried with back-off (Retry-After honoured, 10 s max).
// - No personal data is sent (generic User-Agent, no mailto).
// - Tests: ORCH_SCI_BASE_URL=http://127.0.0.1:<port> redirects every host to
//   <base>/<service>/…; ORCH_SCI_OFFLINE=1 (or a test root without a base URL)
//   = no network at all, every service « unavailable ».
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

export const SERVICES = {
  openalex: { host: 'https://api.openalex.org', spacingMs: 150 },
  s2: { host: 'https://api.semanticscholar.org', spacingMs: 1100 },
  crossref: { host: 'https://api.crossref.org', spacingMs: 250 },
  arxiv: { host: 'https://export.arxiv.org', spacingMs: 3100 },
  doi: { host: 'https://doi.org', spacingMs: 200 },
};
export const KEY_ENV = { s2: 'SEMANTIC_SCHOLAR_API_KEY', openalex: 'OPENALEX_API_KEY' };
const USER_AGENT = 'orchestrateur-research/1.0 (local research assistant)';
const MAX_REFS = 60;

/** Why the network is not used, or null. Pure (reads the env object given). */
export function offlineReason(env = process.env) {
  if (env.ORCH_SCI_BASE_URL) return null;
  if (env.ORCH_SCI_OFFLINE === '1') return 'hors ligne (instance de test)';
  if (env.DISPATCH_ROOT_FOR_TESTS) return 'hors ligne (racine de test)';
  return null;
}

/** The keys, from <root>/.env then the environment given. Values stay in memory. */
export function readSciKeys(root, env = process.env) {
  const out = {};
  let lines = [];
  try { lines = fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/); } catch { /* no .env */ }
  for (const [svc, name] of Object.entries(KEY_ENV)) {
    const line = lines.map(l => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(l)).filter(m => m && m[1] === name && m[2].trim()).pop();
    const v = line ? line[2].trim().replace(/^["']|["']$/g, '') : String(env[name] || '').trim();
    if (v) out[svc] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// HTTP with per-host spacing and retries (process-wide state, confined here)
// ---------------------------------------------------------------------------
const nextSlot = new Map();   // mutable on purpose: the rate limiter of this process
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function urlFor(service, p, env) {
  const base = env.ORCH_SCI_BASE_URL ? `${env.ORCH_SCI_BASE_URL.replace(/\/$/, '')}/${service}` : SERVICES[service].host;
  return `${base}${p}`;
}

async function throttle(service) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(service) || 0);
  nextSlot.set(service, at + SERVICES[service].spacingMs);
  if (at > now) await sleep(at - now);
}

/**
 * GET a service. Returns { ok, status, json|text } or { ok: false, error } when
 * the service could not be reached (network, timeout, 429/5xx after retries).
 */
async function get(service, p, { env = process.env, headers = {}, fetchImpl = globalThis.fetch, timeoutMs = 15_000, retries = 2, text = false } = {}) {
  const off = offlineReason(env);
  if (off) return { ok: false, unreachable: true, error: off };
  let last = null;
  for (let i = 0; i <= retries; i++) {
    await throttle(service);
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(urlFor(service, p, env), { headers: { 'user-agent': USER_AGENT, accept: text ? 'application/atom+xml,text/xml,*/*' : 'application/json', ...headers }, signal: ctl.signal });
      if (r.status === 429 || r.status >= 500) {
        last = `HTTP ${r.status}`;
        const ra = Number(r.headers?.get?.('retry-after'));
        if (i < retries) await sleep(Math.min(10_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500 * (i + 1)));
        continue;
      }
      if (r.status === 401 || r.status === 403) return { ok: false, unreachable: true, status: r.status, error: `accès refusé (HTTP ${r.status})` };
      if (r.status === 404) return { ok: false, status: 404, notFound: true };
      if (!r.ok) return { ok: false, unreachable: true, status: r.status, error: `HTTP ${r.status}` };
      return text ? { ok: true, status: r.status, text: await r.text() } : { ok: true, status: r.status, json: await r.json() };
    } catch (e) {
      last = e.name === 'AbortError' ? 'délai dépassé' : (e.cause?.code || e.message);
    } finally { clearTimeout(t); }
  }
  return { ok: false, unreachable: true, error: last || 'injoignable' };
}

// ---------------------------------------------------------------------------
// Records (pure)
// ---------------------------------------------------------------------------
const clean = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
export const normDoi = (d) => String(d || '').trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').replace(/[.,;:)\]»>]+$/, '').toLowerCase();

function abstractFromIndex(inv) {
  if (!inv || typeof inv !== 'object') return '';
  const words = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos || []) words[p] = w;
  return words.filter(Boolean).join(' ');
}

export function fromOpenAlex(w) {
  if (!w) return null;
  return {
    title: clean(w.title || w.display_name),
    authors: (w.authorships || []).map(a => clean(a.author?.display_name)).filter(Boolean),
    year: Number(w.publication_year) || null,
    doi: w.doi ? normDoi(w.doi) : null,
    venue: clean(w.primary_location?.source?.display_name) || null,
    abstract: clean(abstractFromIndex(w.abstract_inverted_index)),
    oaUrl: w.best_oa_location?.pdf_url || w.best_oa_location?.landing_page_url || w.open_access?.oa_url || null,
    url: w.id || null,
    citations: Number(w.cited_by_count) || 0,
    from: ['openalex'],
  };
}

export function fromS2(p) {
  if (!p) return null;
  return {
    title: clean(p.title),
    authors: (p.authors || []).map(a => clean(a.name)).filter(Boolean),
    year: Number(p.year) || null,
    doi: p.externalIds?.DOI ? normDoi(p.externalIds.DOI) : null,
    venue: clean(p.venue) || null,
    abstract: clean(p.abstract),
    oaUrl: p.openAccessPdf?.url || null,
    url: p.url || (p.paperId ? `https://www.semanticscholar.org/paper/${p.paperId}` : null),
    citations: Number(p.citationCount) || 0,
    from: ['s2'],
  };
}

export function fromCrossref(m) {
  if (!m) return null;
  const year = m.issued?.['date-parts']?.[0]?.[0] || m.published?.['date-parts']?.[0]?.[0] || m['published-print']?.['date-parts']?.[0]?.[0] || m['published-online']?.['date-parts']?.[0]?.[0];
  return {
    title: clean([].concat(m.title || [])[0]),
    authors: (m.author || []).map(a => clean(a.family ? `${a.given || ''} ${a.family}` : a.name)).filter(Boolean),
    year: Number(year) || null,
    doi: m.DOI ? normDoi(m.DOI) : null,
    venue: clean([].concat(m['container-title'] || [])[0]) || null,
    abstract: clean(m.abstract),
    oaUrl: null,
    url: m.URL || null,
    from: ['crossref'],
  };
}

export function fromArxivAtom(xml) {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(String(xml || ''))?.[1];
  if (!entry) return null;
  const title = clean(/<title[^>]*>([\s\S]*?)<\/title>/.exec(entry)?.[1]);
  if (!title || /^error$/i.test(title)) return null;
  return {
    title,
    authors: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map(m => clean(m[1])),
    year: Number(/<published>(\d{4})/.exec(entry)?.[1]) || null,
    doi: null, venue: 'arXiv', abstract: clean(/<summary[^>]*>([\s\S]*?)<\/summary>/.exec(entry)?.[1]),
    oaUrl: null, url: clean(/<id>([\s\S]*?)<\/id>/.exec(entry)?.[1]) || null, from: ['arxiv'],
  };
}

/** Merges two lists by DOI, then by normalized title. Pure: returns new objects. */
export function mergeResults(...lists) {
  const out = [];
  const keyOf = (r) => r.doi || `t:${words(r.title).join(' ')}`;
  for (const r of lists.flat().filter(x => x?.title)) {
    const i = out.findIndex(o => keyOf(o) === keyOf(r));
    if (i < 0) { out.push({ ...r }); continue; }
    const o = out[i];
    out[i] = { ...o, doi: o.doi || r.doi, abstract: o.abstract || r.abstract, oaUrl: o.oaUrl || r.oaUrl, venue: o.venue || r.venue,
      citations: Math.max(o.citations || 0, r.citations || 0), from: [...new Set([...o.from, ...r.from])] };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Search (for the musicians: engine pre-run and sci-search.mjs)
// ---------------------------------------------------------------------------
/**
 * @returns {Promise<{query, results, services: {openalex, s2}}>} services: 'ok' or the reason.
 */
export async function searchWorks(query, { limit = 8, keys = {}, env = process.env, fetchImpl } = {}) {
  const q = clean(query).slice(0, 300);
  const n = Math.max(1, Math.min(25, Number(limit) || 8));
  if (!q) return { query: q, results: [], services: { openalex: 'requête vide', s2: 'requête vide' } };
  const oaKey = keys.openalex ? `&api_key=${encodeURIComponent(keys.openalex)}` : '';
  const [oa, s2] = await Promise.all([
    get('openalex', `/works?search=${encodeURIComponent(q)}&per-page=${n}${oaKey}`, { env, fetchImpl }),
    get('s2', `/graph/v1/paper/search?query=${encodeURIComponent(q)}&limit=${n}&fields=title,authors,year,externalIds,abstract,openAccessPdf,url,venue,citationCount`,
      { env, fetchImpl, headers: keys.s2 ? { 'x-api-key': keys.s2 } : {} }),
  ]);
  const status = (r) => (r.ok ? 'ok' : r.notFound ? 'ok' : `indisponible (${r.error || `HTTP ${r.status}`})`);
  const results = mergeResults(
    oa.ok ? (oa.json?.results || []).map(fromOpenAlex) : [],
    s2.ok ? (s2.json?.data || []).map(fromS2) : [],
  ).slice(0, n * 2);
  return { query: q, results, services: { openalex: status(oa), s2: `${status(s2)}${keys.s2 ? '' : ' — sans clé'}` } };
}

/** Markdown of a search (the musician reads it). Pure. */
export function resultsMarkdown(searches) {
  const L = [];
  for (const s of searches) {
    L.push(`## Requête : ${s.query}`, '', `Services : OpenAlex ${s.services.openalex} · Semantic Scholar ${s.services.s2}`, '');
    if (!s.results.length) { L.push('_Aucun résultat._', ''); continue; }
    for (const r of s.results) {
      const authors = r.authors.length > 3 ? `${r.authors.slice(0, 3).join(', ')} et al.` : r.authors.join(', ');
      L.push(`- **${r.title}** — ${authors || 'auteurs inconnus'} (${r.year || 's.d.'})${r.venue ? `, ${r.venue}` : ''}`);
      L.push(`  - DOI : ${r.doi ? `https://doi.org/${r.doi}` : '—'}${r.oaUrl ? ` · texte intégral ouvert : ${r.oaUrl}` : ' · texte intégral ouvert : non trouvé'}${r.url && !r.doi ? ` · ${r.url}` : ''}${r.citations ? ` · citée ${r.citations} fois` : ''}`);
      if (r.abstract) L.push(`  - Résumé : ${r.abstract.slice(0, 600)}${r.abstract.length > 600 ? '…' : ''}`);
    }
    L.push('');
  }
  return L.join('\n');
}

// ---------------------------------------------------------------------------
// References in a text (pure)
// ---------------------------------------------------------------------------
const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>\]\)»`|]+)/g;
const ARXIV_RE = /(?:arxiv\.org\/(?:abs|pdf|html)\/|arXiv:\s?)(\d{4}\.\d{4,5})(?:v\d+)?/gi;
const PMID_RE = /(?:pubmed\.ncbi\.nlm\.nih\.gov\/|PMID:?\s*)(\d{5,9})/gi;
const URL_RE = /https?:\/\/[^\s)\]>»"']+/g;
const SCHOLARLY_HOST = /(^|\.)(doi\.org|arxiv\.org|ncbi\.nlm\.nih\.gov|openalex\.org|semanticscholar\.org)$/i;
const TITLE_RE = /[«“"]\s*([^«»“”"]{12,300}?)\s*[»”"]|\*([^*\n]{12,300})\*|_([^_\n]{12,300})_/;
const YEAR_RE = /\b(19[5-9]\d|20[0-4]\d)\b/;

/** Words of a title, normalized (accents, case, punctuation), 3 letters or more. */
export function words(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
}
/** Share of the cited title's words found in the record's title (0..1). */
export function titleMatch(cited, record) {
  const a = words(cited); const b = new Set(words(record));
  if (!a.length || !b.size) return 1;
  return a.filter(w => b.has(w)).length / a.length;
}
const foldName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The cited first author's surname: « Rao et al. », « Rao & Smith », « Rao (2026) », « Rao, A., … (2026) ». */
export function citedSurname(line) {
  const t = String(line).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  const m = /(?:^|[\s(\[*>-])([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,40})(?:\s+(?:et al\.?|and colleagues)|\s*(?:&|\band\b|\bet\b)\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]+(?:,|\s*\(|\s+\d{4})|\s*\((?:19|20)\d{2}\)|,\s*(?:19|20)\d{2}\b|,\s+[A-Z]\.)/u.exec(t);
  if (!m) return null;
  if (/^(The|Les?|La|Une?|Des|Dans|Selon|Voir|See|In|On|And|Et|Source|Sources|Article|Étude|Etude|Study|Review|Revue|DOI|Résumé)$/i.test(m[1])) return null;
  return m[1];
}

/**
 * Every reference of a markdown text: one entry per scholarly identifier
 * (DOI, arXiv, PMID), plus title + year lines without identifier nor web link.
 * Code blocks are skipped. Pure.
 */
export function extractReferences(md) {
  const refs = [];
  let fence = false;
  for (const [i, raw] of String(md || '').split(/\r?\n/).entries()) {
    if (/^\s*```/.test(raw)) { fence = !fence; continue; }
    if (fence || !raw.trim()) continue;
    const line = raw.trim();
    const ids = [];
    for (const m of line.matchAll(DOI_RE)) {
      const doi = normDoi(m[1]);
      if (/^10\.48550\/arxiv\./i.test(doi)) ids.push({ arxiv: doi.replace(/^10\.48550\/arxiv\./i, '') });
      else ids.push({ doi });
    }
    for (const m of line.matchAll(ARXIV_RE)) if (!ids.some(x => x.arxiv === m[1])) ids.push({ arxiv: m[1] });
    for (const m of line.matchAll(PMID_RE)) ids.push({ pmid: m[1] });
    const unique = ids.filter((x, k) => ids.findIndex(y => JSON.stringify(y) === JSON.stringify(x)) === k);
    const title = (TITLE_RE.exec(line.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')) || []).slice(1).find(Boolean) || null;
    const bare = line.replace(URL_RE, ' ').replace(DOI_RE, ' ').replace(/\d{4}\.\d{4,5}/g, ' ');
    const years = [...bare.matchAll(new RegExp(YEAR_RE.source, 'g'))].map(m => Number(m[1]));
    const year = Number(/\(((?:19|20)\d{2})[a-z]?\)/.exec(bare)?.[1]) || years[0] || null;
    const surname = citedSurname(line);
    // Several identifiers on one line: their metadata cannot be told apart, only existence is checked.
    const detail = unique.length === 1 ? { title, year, years, surname } : {};
    for (const id of unique) refs.push({ line: i + 1, text: line.slice(0, 300), ...id, ...detail });
    if (!unique.length && title && year && words(title).length >= 4) {
      const webLinks = (line.match(URL_RE) || []).filter(u => { try { return !SCHOLARLY_HOST.test(new URL(u).hostname); } catch { return true; } });
      if (!webLinks.length) refs.push({ line: i + 1, text: line.slice(0, 300), titleOnly: true, title, year, years, surname });
    }
  }
  return refs;
}

/**
 * Compares a cited reference with the record found. Pure: the problems, or [].
 * Lenient on purpose (a false block costs a whole step): a year is wrong only if
 * NO year of the line is within one year of the record; authors are wrong only
 * if the line names someone and NO real author's surname appears in it; a title
 * that differs counts only when the authors do not confirm the record (a quoted
 * passage is not a title).
 */
export function compareRecord(ref, rec) {
  const problems = [];
  if (!rec) return problems;
  const years = ref.years?.length ? ref.years : ref.year ? [ref.year] : [];
  if (years.length && rec.year && !years.some(y => Math.abs(y - rec.year) <= 1)) problems.push(`année ${ref.year || years[0]} citée, ${rec.year} dans la base`);
  const line = ` ${foldName(ref.text || '').replace(/[^a-z0-9]+/g, ' ')} `;
  const families = (rec.authors || []).map(a => foldName(a).split(/[\s,.]+/).filter(Boolean).pop()).filter(f => f && f.length >= 2);
  const authorNamed = families.some(f => line.includes(` ${f.replace(/[^a-z0-9]+/g, ' ')} `));
  if (ref.surname && families.length && !authorNamed) problems.push(`aucun des auteurs réels (${rec.authors.slice(0, 4).join(', ')}${rec.authors.length > 4 ? '…' : ''}) n’est cité — « ${ref.surname} » ne l’est pas`);
  if (ref.title && rec.title && titleMatch(ref.title, rec.title) < 0.5 && !authorNamed) problems.push(`titre cité « ${ref.title.slice(0, 90)} » ≠ titre réel « ${rec.title.slice(0, 90)} »`);
  return problems;
}

// ---------------------------------------------------------------------------
// Verification (network)
// ---------------------------------------------------------------------------
async function lookupDoi(doi, o) {
  const enc = encodeURIComponent(doi);
  const cr = await get('crossref', `/works/${enc}`, o);
  if (cr.ok) return { rec: fromCrossref(cr.json?.message), via: 'Crossref' };
  const oa = await get('openalex', `/works/doi:${enc}${o.keys?.openalex ? `?api_key=${encodeURIComponent(o.keys.openalex)}` : ''}`, o);
  if (oa.ok) return { rec: fromOpenAlex(oa.json), via: 'OpenAlex' };
  // DataCite and others: the handle exists, the metadata is not ours to read.
  const h = await get('doi', `/api/handles/${enc}`, o);
  if (h.ok && Number(h.json?.responseCode) === 1) return { rec: null, via: 'doi.org (existence seulement)' };
  if (cr.unreachable && oa.unreachable && h.unreachable) return { unreachable: `${cr.error || '?'} / ${oa.error || '?'}` };
  return { notFound: true };
}

async function lookupArxiv(id, o) {
  const r = await get('arxiv', `/api/query?id_list=${encodeURIComponent(id)}&max_results=1`, { ...o, text: true });
  if (r.ok) { const rec = fromArxivAtom(r.text); return rec ? { rec, via: 'arXiv' } : { notFound: true }; }
  return r.notFound ? { notFound: true } : { unreachable: r.error };
}

async function lookupPmid(id, o) {
  const r = await get('openalex', `/works/pmid:${encodeURIComponent(id)}`, o);
  if (r.ok) return { rec: fromOpenAlex(r.json), via: 'OpenAlex' };
  return r.notFound ? { notFound: true } : { unreachable: r.error };
}

async function lookupTitle(ref, o) {
  const q = encodeURIComponent(ref.title.slice(0, 250));
  const fits = (rec) => rec && titleMatch(ref.title, rec.title) >= 0.8 && titleMatch(rec.title, ref.title) >= 0.6 && (!ref.year || !rec.year || Math.abs(ref.year - rec.year) <= 1);
  const oa = await get('openalex', `/works?filter=title.search:${q}&per-page=5`, o);
  if (oa.ok) { const hit = (oa.json?.results || []).map(fromOpenAlex).find(fits); if (hit) return { rec: hit, via: 'OpenAlex' }; }
  const cr = await get('crossref', `/works?query.bibliographic=${q}&rows=5`, o);
  if (cr.ok) { const hit = (cr.json?.message?.items || []).map(fromCrossref).find(fits); if (hit) return { rec: hit, via: 'Crossref' }; }
  if (!oa.ok && !cr.ok && oa.unreachable && cr.unreachable) return { unreachable: `${oa.error} / ${cr.error}` };
  return { notFound: true };
}

const refLabel = (r) => (r.doi ? `DOI ${r.doi}` : r.arxiv ? `arXiv ${r.arxiv}` : r.pmid ? `PMID ${r.pmid}` : `« ${String(r.title).slice(0, 80)} » (${r.year})`);

/**
 * Verifies every reference of a text.
 * @returns {Promise<{refs, bad, unverifiable, checked, skipped}>}
 *   bad: [{label, line, why}] (blocking); unverifiable: services unreachable (not blocking).
 */
export async function verifyReferences(md, { keys = {}, env = process.env, fetchImpl, budgetMs = 240_000 } = {}) {
  const all = extractReferences(md);
  const refs = all.slice(0, MAX_REFS);
  const o = { keys, env, fetchImpl };
  const t0 = Date.now();
  const cache = new Map();
  const checked = []; const bad = []; const unverifiable = [];
  for (const ref of refs) {
    const label = refLabel(ref);
    if (Date.now() - t0 > budgetMs) { unverifiable.push({ label, line: ref.line, why: 'temps de vérification épuisé' }); continue; }
    const key = ref.doi ? `d:${ref.doi}` : ref.arxiv ? `a:${ref.arxiv}` : ref.pmid ? `p:${ref.pmid}` : `t:${words(ref.title).join(' ')}:${ref.year}`;
    if (!cache.has(key)) cache.set(key, await (ref.doi ? lookupDoi(ref.doi, o) : ref.arxiv ? lookupArxiv(ref.arxiv, o) : ref.pmid ? lookupPmid(ref.pmid, o) : lookupTitle(ref, o)));
    const r = cache.get(key);
    if (r.unreachable) { unverifiable.push({ label, line: ref.line, why: `service indisponible : ${r.unreachable}` }); continue; }
    if (r.notFound) {
      bad.push({ label, line: ref.line, why: ref.titleOnly ? 'introuvable dans OpenAlex et Crossref (ajoute son DOI ou son lien, ou retire-la)' : 'introuvable (identifiant inexistant)' });
      continue;
    }
    const problems = compareRecord(ref, r.rec);
    if (problems.length) bad.push({ label, line: ref.line, why: `incohérente avec ${r.via} : ${problems.join(' ; ')}` });
    else checked.push({ label, line: ref.line, via: r.via });
  }
  const skipped = all.length - refs.length;
  return { refs: refs.length, bad, unverifiable, checked, skipped };
}

/** Refusal text for the engine (pure). */
export function refusalText(artefact, v) {
  const lines = v.bad.slice(0, 12).map(b => `- ligne ${b.line} — ${b.label} : ${b.why}`);
  return `${artefact} : ${v.bad.length} référence(s) introuvable(s) ou incohérente(s), vérifiées par l’orchestrateur dans Crossref / OpenAlex / arXiv — corrige chacune (DOI, titre, auteurs, année exacts) ou retire-la :\n${lines.join('\n')}${v.bad.length > 12 ? `\n… et ${v.bad.length - 12} autre(s)` : ''}`;
}
