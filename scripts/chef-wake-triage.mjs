// ============================================================================
// scripts/chef-wake-triage.mjs — fewer useless wakes of the chef (2026-11-28)
// ============================================================================
//
// User decision (2026-11-28, « oui » to the chef's proposal): the chef spends
// ≈ 16 % of the fleet's tokens, a good part of it in useless wakes — the same
// event announced twice (end of the turn AND the register of background
// processes; « FIN DE PROCESSUS » AND « VÉRIFICATION TERMINÉE » of one
// verification; a musician's report AND the end of its turn), alerts already
// handled by a musician in a turn, confirmations that call for nothing (green
// verification, green full run, intermediate production release).
//
// Rules held here (pure, no I/O; server.js applies them in scheduleConductorWake
// and tryFireWake):
//   1. one event ⇒ ONE item of the batch. An item names its event(s) in
//      `events` (structured keys set by the producer — the turn id, the
//      verification id, the release tag —, never read from the words); items
//      sharing one are merged (all reports kept, the most severe outcome wins).
//      An item of an event already reported by a wake that fired is a late
//      duplicate: it goes to the digest unless it is more severe.
//   2. what calls for no decision (`digest` category set by the producer, see
//      DIGEST_CATEGORIES) never wakes the chef: it waits in a digest delivered
//      with the next useful wake, or alone at most once an hour — never lost.
//   3. a failure or refusal, a pause or a question, an action expected of the
//      user, the delivery of a user's request (anything not explicitly marked
//      as digest) wakes the chef at once, as before.
// ============================================================================

/** Digest categories (key → label shown to the chef). Only these may skip a wake. */
export const DIGEST_CATEGORIES = Object.freeze({
  'verification-verte': 'vérification verte, sans suite à donner par toi',
  'full-verte': 'non-régression complète verte',
  'mise-en-prod': 'mise en prod réussie',
  'alerte-prise-en-charge': 'alerte déjà prise en charge par un musicien en tour',
  doublon: 'avis en double d’un événement déjà signalé',
});

/** Oldest digest entry waits at most this long; and at most one digest-only wake per this period. */
export const DIGEST_MAX_WAIT_MS = 60 * 60_000;
/** Digest entries kept (beyond: the oldest are counted, never silently dropped). */
export const DIGEST_MAX = 100;
/** How long an event fired in a wake is remembered for late duplicates. */
export const FIRED_EVENTS_TTL_MS = 6 * 3600_000;

const EVENT_RE = /^(turn|verify|release|idle|bg):[\w.:@/-]{1,160}$/;
const one = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

const validKeys = (raw) => (Array.isArray(raw) ? raw : []).filter(k => typeof k === 'string' && EVENT_RE.test(k));

/**
 * The event keys of an item (structured, validated, unique): `events`, plus
 * `mergeOnly` — keys that merge items of one batch but never make the item a
 * late duplicate. A report posted by notify.mjs names its sending turn that way:
 * a detached process that inherited the turn id posts AFTER the turn ended, and
 * its news must still wake the chef.
 */
export function eventKeysOf(item) {
  return [...new Set([...validKeys(item?.events), ...validKeys(item?.mergeOnly)])];
}
const lateKeysOf = (item) => { const m = new Set(validKeys(item?.mergeOnly)); return validKeys(item?.events).filter(k => !m.has(k)); };

/** Event key helpers for the producers. */
export const turnEvent = (id) => (typeof id === 'string' && /^t-[\w-]{6,64}$/.test(id) ? `turn:${id}` : null);
export const eventList = (...keys) => [...new Set(keys.filter(k => typeof k === 'string' && EVENT_RE.test(k)))];

/** 3 failure/refusal · 2 pause, question, action of the user, chef asked · 1 done. */
export function severityOf(item) {
  if (item?.outcome === 'failed') return 3;
  if (item?.outcome === 'question' || item?.outcome === 'ask_chef' || item?.pipelinePause || item?.awaitingChef || item?.userAction) return 2;
  return 1;
}

/** Does this item wake the chef now? → { now, why, category? }. */
export function wakeNow(item) {
  const sev = severityOf(item);
  if (sev === 3) return { now: true, why: 'échec ou refus' };
  if (sev === 2) return { now: true, why: item?.userAction ? 'action attendue de l’utilisateur' : 'pause ou question' };
  const category = typeof item?.digest === 'string' && DIGEST_CATEGORIES[item.digest] ? item.digest : null;
  if (!category) return { now: true, why: 'résultat à rapporter (livraison, compte rendu)' };
  return { now: false, why: DIGEST_CATEGORIES[category], category };
}

const OUTCOME_BY_SEVERITY = { 3: 'failed', 2: null, 1: 'done' };

/** Two items of one event → one item (new object; all distinct reports kept). */
export function mergeItems(base, extra) {
  const reports = [...new Set([base.report, extra.report].map(r => String(r || '').trim()).filter(Boolean))];
  const sevBase = severityOf(base), sevExtra = severityOf(extra);
  const top = sevExtra > sevBase ? extra : base;
  const outcome = OUTCOME_BY_SEVERITY[Math.max(sevBase, sevExtra)] || top.outcome;
  return Object.freeze({
    ...base,
    outcome,
    summary: top.summary || base.summary || extra.summary || '',
    report: reports.join('\n\n— même événement, autre avis —\n'),
    events: eventList(...lateKeysOf(base), ...lateKeysOf(extra)),
    mergeOnly: eventList(...validKeys(base.mergeOnly), ...validKeys(extra.mergeOnly)).filter(k => !lateKeysOf(base).includes(k) && !lateKeysOf(extra).includes(k)),
    mergedKeys: [...new Set([...(base.mergedKeys || [base.key]), extra.key])],
    ...(base.userAction || extra.userAction ? { userAction: base.userAction || extra.userAction } : {}),
    ...(base.pipelinePause || extra.pipelinePause ? { pipelinePause: true } : {}),
    awaitingChef: !!(base.awaitingChef || extra.awaitingChef),
    wakeGen: Math.max(Number(base.wakeGen) || 0, Number(extra.wakeGen) || 0),
    // The merged item wakes when either part does.
    digest: base.digest && extra.digest ? base.digest : null,
  });
}

/** Adds an item to a batch, merged into an item of the same event if any. → { list, mergedInto }. */
export function addToBatch(list, item) {
  const keys = new Set(eventKeysOf(item));
  const i = keys.size ? list.findIndex(x => eventKeysOf(x).some(k => keys.has(k))) : -1;
  if (i < 0) return { list: [...list, item], mergedInto: null };
  return { list: list.map((x, j) => (j === i ? mergeItems(x, item) : x)), mergedInto: list[i].key };
}

/** firedEvents: { [eventKey]: { at, severity } }. A late duplicate: same event, not more severe. */
export function lateDuplicate(item, firedEvents, now = Date.now()) {
  const sev = severityOf(item);
  return lateKeysOf(item).some(k => {
    const f = firedEvents?.[k];
    return f && now - f.at < FIRED_EVENTS_TTL_MS && f.severity >= sev;
  });
}

/** Remembers the events of the items of a fired wake (new object, expired keys pruned). */
export function rememberFired(firedEvents, items, now = Date.now()) {
  const out = {};
  for (const [k, f] of Object.entries(firedEvents || {})) if (f && now - f.at < FIRED_EVENTS_TTL_MS) out[k] = f;
  for (const it of items) for (const k of eventKeysOf(it)) out[k] = { at: now, severity: Math.max(severityOf(it), out[k]?.severity || 0) };
  return out;
}

/** One digest entry from a wake item. */
export function digestEntry(item, category, now = Date.now()) {
  return Object.freeze({
    key: item.key, source: item.source, category, at: now,
    summary: one(item.summary || String(item.report || '').split('\n')[0], 300),
    events: eventKeysOf(item),
  });
}

/** Adds an entry to the digest (merged on a shared event; capped, overflow counted). → { digest, dropped }. */
export function addToDigest(digest, entry) {
  const keys = new Set(entry.events || []);
  const i = keys.size ? digest.findIndex(d => (d.events || []).some(k => keys.has(k))) : -1;
  const next = i < 0 ? [...digest, entry]
    : digest.map((d, j) => (j === i ? Object.freeze({ ...d, summary: entry.summary || d.summary, events: eventList(...d.events, ...entry.events), merged: (d.merged || 1) + 1 }) : d));
  const dropped = Math.max(0, next.length - DIGEST_MAX);
  return { digest: dropped ? next.slice(dropped) : next, dropped };
}

/** Is a digest-only wake due? Oldest entry waited an hour, and no digest went out in the last hour. */
export function digestDue(digest, { now = Date.now(), lastDigestAt = 0 } = {}) {
  if (!digest?.length) return false;
  const oldest = Math.min(...digest.map(d => d.at || now));
  return now - oldest >= DIGEST_MAX_WAIT_MS && now - (lastDigestAt || 0) >= DIGEST_MAX_WAIT_MS;
}

/** When the next digest-only check should run (ms from now). */
export function digestDelay(digest, { now = Date.now(), lastDigestAt = 0 } = {}) {
  if (!digest?.length) return null;
  const oldest = Math.min(...digest.map(d => d.at || now));
  return Math.max(1000, oldest + DIGEST_MAX_WAIT_MS - now, (lastDigestAt || 0) + DIGEST_MAX_WAIT_MS - now);
}

const releaseTag = (d) => (d.events || []).map(k => /^release:(.+)$/.exec(k)?.[1]).find(Boolean) || null;

/**
 * Lines of the digest. Successful releases are folded into ONE line that keeps
 * the final served version (the intermediate ones are only listed).
 */
export function digestLines(digest, { dropped = 0 } = {}) {
  const releases = digest.filter(d => d.category === 'mise-en-prod');
  const others = digest.filter(d => d.category !== 'mise-en-prod');
  const lines = others.map(d => `• ${d.source} — ${DIGEST_CATEGORIES[d.category] || d.category}${d.merged > 1 ? ` (${d.merged} avis)` : ''} : ${d.summary}`);
  if (releases.length) {
    const tags = [...new Set(releases.map(releaseTag).filter(Boolean))];
    const last = releases[releases.length - 1];
    lines.push(`• mises en prod réussies${tags.length ? ` : ${tags.join(', ')}` : ''} — version finale : ${releaseTag(last) || '?'} (${last.summary})`);
  }
  if (dropped > 0) lines.push(`• (+ ${dropped} entrée(s) plus ancienne(s) du récapitulatif, visibles dans le fil de l’utilisateur)`);
  return lines;
}

/** The section appended to a useful wake ('' when the digest is empty). */
export function digestBlock(digest, opts = {}) {
  if (!digest?.length) return '';
  return [
    '',
    `Récapitulatif (${digest.length} avis sans décision à prendre, pour information ; n’en parle à l’utilisateur que si c’est utile) :`,
    ...digestLines(digest, opts),
  ].join('\n');
}

/** The prompt of a digest-only wake (at most one an hour). */
export function buildDigestPrompt(digest, opts = {}) {
  return [
    `[RÉCAPITULATIF n=${digest.length}]`,
    'Avis de la dernière heure qui ne demandent aucune décision (aucun réveil n’a eu lieu pour eux). Ne relance rien : '
      + 'réponds en une ligne, sauf si l’un d’eux contredit ce que tu sais (alors dis-le à l’utilisateur).',
    ...digestLines(digest, opts),
  ].join('\n');
}
