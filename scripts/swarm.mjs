#!/usr/bin/env node
// ============================================================================
// scripts/swarm.mjs — swarm of agents inside ONE musician (0.178.0)
// ============================================================================
//
// User request (2026-11-13), verbatim: « Il faudrait que fable 5.2 se penche sur
// la mise en parallele des process au sein d'un meme musicien, s'il peut
// l'ameliorer, et introduire la notion d'essaim d'agents si ce n'est pas deja le
// cas. Il faut toujours garder les pipelines, et les modeles assignes, et les
// respecter, tout comme les prompts a toutes les étapes. »
//
// A swarm = the tasks of ONE request that go to the SAME musician and can run
// side by side: each member is an ordinary task of that musician, launched by
// dispatch.mjs like any other. That is the whole guarantee asked by the user:
//   - a member goes through the door of dispatch.mjs, so through the pipeline
//     its project is served by (classified by the model of the classifier case
//     when the launcher imposes none);
//   - every step of its run takes the model of ITS case of the Models page and
//     the prompt of its slot (slot-prompts.mjs) — this module never names a
//     model, a provider, a prompt, nor an « off pipeline » flag (checked by
//     `_test_swarm.mjs`, statically and end to end);
//   - each member works in its own lane (git worktree, own branch, own session),
//     waits in the musician's queue while every lane is busy, and is integrated
//     one at a time, as its own release (lanes.mjs).
// What the swarm ADDS is the group: one identity, the state of every member in
// one place, and ONE closing report to the chef when the last member ends.
//
// Sole owner of logs/swarms/<e-…>.json (atomic writes). Never edit by hand.
// Switch: tuning lever `swarm` (pipeline-tuning.mjs), off by default; off =
// nothing registered, nothing written, the tasks leave exactly as before.
//
// CLI:  node scripts/swarm.mjs list [--all] [--json]
//       node scripts/swarm.mjs show <id> [--json]
//       node scripts/swarm.mjs launch <projet> --file <taches.json> [--title "…"]
//       node scripts/swarm.mjs sweep            (closes finished swarms, reports)
//       node scripts/swarm.mjs close <id> [--reason "…"]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, withExclusiveLock } from './atomic-file.mjs';
import { launchTask, dependencyResult, logOffset, taskKey, textHash, titleProblem, ambiguityProblem, readPending } from './routage-pending.mjs';
import { readTuning } from './pipeline-tuning.mjs';
import { maxParallelFor } from './lanes.mjs';

export const SWARM_RE = /^e-\d{8}T\d{6}-[0-9a-f]{6}$/;
export const SWARM_MIN = 2;
export const SWARM_MAX = 8;
/** A swarm nobody closed is expired after this long (its members keep their own state). */
export const SWARM_EXPIRY_MS = 7 * 24 * 3600_000;
/** What a member may carry. Anything about a model, a provider or a prompt is refused, never ignored. */
export const MEMBER_FIELDS = Object.freeze(['titre', 'demande', 'ressources']);
export const FORBIDDEN_FIELDS = Object.freeze(['model', 'modele', 'provider', 'fournisseur', 'second_model', 'secondModel', 'prompt', 'hors_pipeline', 'horsPipeline', 'pipeline', 'mode']);

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const swarmsDir = (logsDir) => path.join(logsDir, 'swarms');
export const swarmFile = (logsDir, id) => path.join(swarmsDir(logsDir), `${id}.json`);

export function newSwarmId(now = new Date()) {
  return `e-${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}`;
}

/** True when the switch is on for this musician (re-read at each call, no restart). */
export function swarmEnabled(root, project) {
  const v = readTuning(root).swarm;
  return v === true || (Array.isArray(v) && v.includes(project));
}
/** Musicians the switch is on for: true (all), a list, or null (off). */
export function swarmScope(root) {
  const v = readTuning(root).swarm;
  return v === true ? true : Array.isArray(v) && v.length ? [...v] : null;
}

/**
 * The paragraph added to the « Découper » step of the Routage while the switch
 * is on. It only tells the model what the orchestrator can do with its tasks;
 * the split itself stays the model's judgement (never keywords).
 */
export function swarmRule(scope) {
  if (!scope) return null;
  const who = scope === true ? 'chaque musicien' : `les musiciens ${scope.join(', ')}`;
  return `ESSAIM (travail en parallèle au sein d’un même musicien) : ${who} peut mener plusieurs tâches à la fois, chacune dans sa propre copie du projet, puis intégrées une à une. Quand le message demande à un même projet plusieurs travaux INDÉPENDANTS (ils ne modifient pas les mêmes fichiers et aucun n’a besoin du résultat d’un autre), rends une tâche par travail, au plus ${SWARM_MAX} pour un même projet : elles partiront ensemble et forment un essaim. Ne coupe jamais en deux un travail qui forme un tout, et relie par « apres » toute tâche qui a besoin du résultat d’une autre : mieux vaut une tâche de moins qu’un conflit de fusion. Chaque tâche suit son pipeline, avec les models et les prompts de ses étapes : tu ne choisis ni l’un ni l’autre. Si une tâche a besoin d’une ressource qui ne se partage pas, déclare-la dans « ressources » (liste fermée : "serveur" = elle lance un serveur sur un port fixe ; "appareil" = elle installe ou lance sur un appareil Android ; "base" = base de données partagée ; "migration" = migration de schéma ; "poste" = elle touche au poste : services, tâches planifiées, installations globales) : l’orchestrateur fera alors attendre les tâches qui se gêneraient.`;
}

/**
 * Pure. Groups the tasks a Routage is about to launch into swarms: the tasks
 * of one project form a swarm when there are at least two of them, the switch
 * is on for that project and the project has lanes.
 *   tasks: [{ n, projet, titre, demande, apres? }]
 *   enabled(projet) → boolean ; lanes(projet) → number of lanes
 * → [{ project, members: [n, …] }]
 */
export function planSwarms(tasks, { enabled = () => false, lanes = () => 1 } = {}) {
  const by = new Map();
  for (const t of tasks || []) {
    if (!t || typeof t.projet !== 'string' || !Number.isInteger(t.n)) continue;
    by.set(t.projet, [...(by.get(t.projet) || []), t.n]);
  }
  return [...by.entries()]
    .filter(([project, ns]) => ns.length >= SWARM_MIN && enabled(project) && lanes(project) >= 2)
    .map(([project, ns]) => ({ project, members: ns.slice(0, SWARM_MAX), ...(ns.length > SWARM_MAX ? { beyond: ns.slice(SWARM_MAX) } : {}) }));
}

/** null when the members of a `launch` are valid, else the reason (French). Pure. */
export function membersProblem(members) {
  if (!Array.isArray(members)) return '« taches » doit être une liste';
  if (members.length < SWARM_MIN) return `un essaim compte au moins ${SWARM_MIN} tâches (reçu ${members.length}) : une tâche seule se lance par dispatch.mjs`;
  if (members.length > SWARM_MAX) return `${members.length} tâches (au plus ${SWARM_MAX} par essaim)`;
  for (const [i, m] of members.entries()) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return `tâche ${i + 1} : un objet {"titre", "demande"} est attendu`;
    const bad = Object.keys(m).filter(k => FORBIDDEN_FIELDS.includes(k));
    if (bad.length) return `tâche ${i + 1} : champ(s) ${bad.join(', ')} refusé(s) — un membre d’essaim suit le pipeline de son projet, avec les models et les prompts de la page Models ; rien ne se choisit ici`;
    const unknown = Object.keys(m).filter(k => !MEMBER_FIELDS.includes(k));
    if (unknown.length) return `tâche ${i + 1} : champ(s) inconnu(s) ${unknown.join(', ')} (acceptés : ${MEMBER_FIELDS.join(', ')})`;
    const why = titleProblem(m.titre);
    if (why) return `tâche ${i + 1} : ${why}`;
    if (typeof m.demande !== 'string' || m.demande.trim().length < 10) return `tâche ${i + 1} : « demande » manquante (la demande complète et autonome de cette tâche)`;
    if (m.ressources != null && (!Array.isArray(m.ressources) || !m.ressources.every(r => typeof r === 'string'))) return `tâche ${i + 1} : « ressources » doit être une liste`;
  }
  return ambiguityProblem(members.map(m => ({ ...m, projet: 'essaim' })));
}

// ---------- registry -----------------------------------------------------------
export function readSwarm(logsDir, id) { return SWARM_RE.test(String(id)) ? readJson(swarmFile(logsDir, id)) : null; }
export function listSwarms(logsDir, { all = false } = {}) {
  let names = [];
  try { names = fs.readdirSync(swarmsDir(logsDir)).filter(f => SWARM_RE.test(f.replace(/\.json$/, ''))).sort(); } catch { return []; }
  return names.map(f => readJson(path.join(swarmsDir(logsDir), f))).filter(s => s && (all || !s.closedAt));
}
function writeSwarm(logsDir, sw) {
  fs.mkdirSync(swarmsDir(logsDir), { recursive: true });
  writeFileAtomic(swarmFile(logsDir, sw.id), JSON.stringify(sw, null, 2));
  return sw;
}
/**
 * Registers a swarm. `members`: [{ n, titre, demande, after: {projet, offset,
 * key, hash, since}, waiting? (launched later, after another task), pipeline? }].
 * `after` is the anchor routage-pending uses to recognise the END of a task in
 * the musician's log (position at launch + fingerprint of its whole text).
 */
export function registerSwarm(logsDir, { project, title = null, origin = {}, members, lanes = null, now = new Date() }) {
  const sw = {
    id: newSwarmId(now), project, title: title ? String(title).replace(/\s+/g, ' ').trim().slice(0, 140) : null,
    origin, lanes, createdAt: now.toISOString(),
    members: members.map(m => ({ n: m.n, titre: m.titre || null, head: String(m.demande || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      after: m.after, ...(m.waiting ? { waiting: true } : {}), ...(m.pipeline ? { pipeline: m.pipeline } : {}), ...(m.ressources?.length ? { ressources: m.ressources } : {}) })),
  };
  return writeSwarm(logsDir, sw);
}

// ---------- state of the members ------------------------------------------------
export const MEMBER_STATES = Object.freeze(['attend', 'en_file', 'lancée', 'question', 'terminée', 'échec']);
const FINAL = new Set(['terminée', 'échec']);

function queuedHashes(logsDir, project) {
  const q = readJson(path.join(logsDir, 'queue', `${project}.json`));
  return new Set((Array.isArray(q) ? q : []).map(e => textHash(String(e?.prompt || ''))));
}
/** State of one member, read where the task really is (log, lane marker, queue, pending tasks). */
export function memberState(logsDir, sw, m, { queued = null, pending = null } = {}) {
  const info = {};
  const r = m.after ? dependencyResult(logsDir, m.after, info) : null;
  if (r) {
    return { state: r.is_error ? 'échec' : 'terminée', at: r.timestamp || null, ...(r.lane != null ? { lane: r.lane } : {}), ...(r.outcome ? { outcome: r.outcome } : {}),
      ...(r.pipeline?.run ? { run: r.pipeline.run } : {}), ...(r.is_error ? { why: String(r.result || r.subtype || '').replace(/\s+/g, ' ').slice(0, 300) } : {}) };
  }
  if (info.held) return { state: 'question', ...(info.held.run ? { run: info.held.run } : {}) };
  if ((queued || queuedHashes(logsDir, sw.project)).has(m.after?.hash)) return { state: 'en_file' };
  if (m.waiting && (pending || readPending(logsDir)).some(p => p.run === sw.origin?.run && p.n === m.n)) return { state: 'attend' };
  return { state: 'lancée' };
}
/** The swarm with the state of each member and the counts. Read-only. */
export function swarmStatus(logsDir, sw) {
  const queued = queuedHashes(logsDir, sw.project), pending = readPending(logsDir);
  // A closed swarm keeps what was read when it closed: the logs are not read again.
  const members = sw.members.map(m => ({ n: m.n, titre: m.titre, head: m.head, ...(m.pipeline ? { pipeline: m.pipeline } : {}),
    ...(sw.closedAt && m.final ? m.final : memberState(logsDir, sw, m, { queued, pending })) }));
  const counts = Object.fromEntries(MEMBER_STATES.map(s => [s, members.filter(m => m.state === s).length]));
  const finished = members.every(m => FINAL.has(m.state));
  return { id: sw.id, project: sw.project, title: sw.title, origin: sw.origin, lanes: sw.lanes, createdAt: sw.createdAt, closedAt: sw.closedAt || null,
    ...(sw.closed ? { closed: sw.closed } : {}), total: members.length, counts, finished, members };
}
const STATE_WORD = { attend: 'attend une autre tâche', en_file: 'en file', 'lancée': 'en cours', question: 'attend une réponse', 'terminée': 'terminée', 'échec': 'en échec' };
export function statusLine(st) {
  const parts = MEMBER_STATES.filter(s => st.counts[s]).map(s => `${st.counts[s]} ${STATE_WORD[s]}`);
  return `essaim ${st.id} — ${st.project} : ${st.counts['terminée']}/${st.total} terminée(s)${parts.length ? ` (${parts.join(', ')})` : ''}`;
}
/** Closing report sent once to the chef. Plain French, one line per member. */
export function summaryText(st) {
  const lines = st.members.map(m => `- ${m.n}. « ${m.titre || m.head} » : ${STATE_WORD[m.state]}${m.outcome ? ` (${m.outcome}${m.lane != null ? `, couloir ${m.lane}` : ''})` : ''}${m.run ? ` — exécution ${m.run}` : ''}${m.why ? ` — ${m.why}` : ''}`);
  const failed = st.counts['échec'];
  return `[ESSAIM ${st.id}] ${st.project}${st.title ? ` — ${st.title}` : ''} : ${st.total} tâche(s) menées en parallèle, ${st.counts['terminée']} terminée(s)${failed ? `, ${failed} en échec` : ''}.\n${lines.join('\n')}\nChaque tâche a suivi son pipeline, avec les models et les prompts de ses étapes ; chaque tâche a son propre compte rendu.${failed ? ' Les tâches en échec gardent leur travail sur leur branche : rien n’a été écrasé.' : ''}`;
}

function postNotify(root, project, text, source) {
  return new Promise((resolve) => {
    let token = '';
    try { token = fs.readFileSync(path.join(root, '.token'), 'utf8').trim(); } catch {}
    const body = Buffer.from(JSON.stringify({ project, text, source }));
    const req = http.request({ hostname: '127.0.0.1', port: Number(process.env.ORCH_PORT) || 7777, path: '/api/notify', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'X-Orchestrator-Token': token } },
    (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', () => resolve(null));
    req.setTimeout(4000, () => { try { req.destroy(); } catch {} resolve(null); });
    req.end(body);
  });
}

/**
 * Closes every swarm whose members are all over (or that expired) and reports
 * each one ONCE to the chef. `notify(text, swarm)` is injectable for the tests.
 * The file is rewritten BEFORE the report: two sweeps never report twice.
 */
export async function sweepSwarms({ root, logsDir = path.join(root, 'logs'), now = Date.now(), notify = null } = {}) {
  const closed = [];
  for (const sw of listSwarms(logsDir)) {
    const st = swarmStatus(logsDir, sw);
    const expired = now - Date.parse(sw.createdAt) > SWARM_EXPIRY_MS;
    if (!st.finished && !expired) continue;
    // Read again and written under a lock: two turns ending together report once.
    const final = withExclusiveLock(path.join(swarmsDir(logsDir), '.lock'), () => {
      const again = readSwarm(logsDir, sw.id);
      if (!again || again.closedAt) return null;
      return writeSwarm(logsDir, { ...again, closedAt: new Date(now).toISOString(), closed: { by: 'code', why: st.finished ? 'toutes les tâches sont finies' : 'expiré', counts: st.counts },
        members: again.members.map(m => { const s = st.members.find(x => x.n === m.n); return { ...m, final: s ? { state: s.state, ...(s.outcome ? { outcome: s.outcome } : {}), ...(s.lane != null ? { lane: s.lane } : {}), ...(s.run ? { run: s.run } : {}), ...(s.why ? { why: s.why } : {}) } : null }; }) });
    }, { what: 'registre des essaims' });
    if (!final) continue;
    const text = summaryText({ ...st, closedAt: final.closedAt });
    const conductor = readJson(path.join(root, 'config.json'))?.conductor || 'chef';
    let sent = null;
    try { sent = notify ? await notify(text, final) : await postNotify(root, conductor, text, 'swarm'); } catch { sent = null; }
    closed.push({ id: sw.id, project: sw.project, finished: st.finished, counts: st.counts, sent });
  }
  return { closed };
}
/** Closes one swarm by hand (its members are untouched). */
export function closeSwarm(logsDir, id, { by = 'chef', reason = '' } = {}) {
  const sw = readSwarm(logsDir, id);
  if (!sw) return { ok: false, code: 2, why: `essaim ${id} introuvable` };
  if (sw.closedAt) return { ok: false, code: 2, why: `essaim ${id} déjà clos (${sw.closedAt})` };
  writeSwarm(logsDir, { ...sw, closedAt: new Date().toISOString(), closed: { by, why: String(reason || 'clos à la main').slice(0, 300) } });
  return { ok: true };
}

/**
 * Launches a swarm on ONE musician: each member leaves through dispatch.mjs
 * (routage-pending launchTask: report to the chef, queued when no lane is free),
 * with nothing but its text — the door of dispatch.mjs chooses the pipeline, the
 * engine takes the models and prompts of the Models page.
 * → { ok, swarm?, launched?, why?, code? }
 */
export function launchSwarm({ root, logsDir = path.join(root, 'logs'), project, members, title = null, dispatchScript, launch = launchTask, by = 'cli' }) {
  const config = readJson(path.join(root, 'config.json')) || {};
  const proj = (config.projects || []).find(p => p.name === project);
  if (!proj) return { ok: false, code: 64, why: `projet inconnu : ${project}` };
  if (project === (config.conductor || 'chef')) return { ok: false, code: 64, why: 'le chef n’a pas d’essaim : il a déjà son propre pool de tours' };
  if (!swarmEnabled(root, project)) return { ok: false, code: 64, why: `essaim coupé pour ${project} (interrupteur : node scripts/pipeline-enforce.mjs tuning swarm on ${project})` };
  const why = membersProblem(members);
  if (why) return { ok: false, code: 64, why };
  const lanes = maxParallelFor(config, proj);
  if (lanes < 2) return { ok: false, code: 64, why: `${project} n’a qu’un couloir (maxParallel = 1) : ses tâches partiraient l’une après l’autre — lance-les par dispatch.mjs, ou donne-lui des couloirs` };
  const launched = members.map((m, i) => {
    const rec = launch(root, { projet: project, titre: m.titre, demande: m.demande, ...(m.ressources?.length ? { ressources: m.ressources } : {}) }, dispatchScript);
    return { n: i + 1, titre: m.titre, demande: m.demande, ressources: m.ressources || [], pid: rec.pid,
      after: { projet: project, offset: rec.offset, key: rec.key || taskKey(m.demande), hash: rec.hash || textHash(m.demande), since: rec.at } };
  });
  const lost = launched.filter(l => !l.pid);
  const sw = registerSwarm(logsDir, { project, title, origin: { kind: 'cli', by }, members: launched, lanes });
  return { ok: !lost.length, swarm: sw, launched, ...(lost.length ? { code: 1, why: `lancement impossible pour : ${lost.map(l => `tâche ${l.n}`).join(', ')}` } : {}) };
}

/**
 * Called by the Routage's Dispatcher once its tasks are launched or parked:
 * registers one swarm per musician that received several of them (switch on,
 * lanes available). `done`: launch records ({n, projet, offset, key, hash, at});
 * `waiting`: tasks parked behind another one ({n, projet}).
 */
export function registerFromRoutage({ root, logsDir = path.join(root, 'logs'), run, tasks, done = [], waiting = [], title = null }) {
  const config = readJson(path.join(root, 'config.json')) || {};
  const byName = (n) => (config.projects || []).find(p => p.name === n);
  const scope = swarmScope(root);
  if (!scope) return [];
  const involved = [...done.map(d => d.n), ...waiting.map(w => w.n)];
  const units = (tasks || []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => involved.includes(t.n) && t.projet !== (config.conductor || 'chef'));
  const plan = planSwarms(units, { enabled: (p) => scope === true || scope.includes(p), lanes: (p) => { const pr = byName(p); return pr ? maxParallelFor(config, pr) : 1; } });
  return plan.map(({ project, members }) => registerSwarm(logsDir, {
    project, title, origin: { kind: 'routage', run }, lanes: maxParallelFor(config, byName(project)),
    members: members.map(n => {
      const t = units.find(u => u.n === n), d = done.find(x => x.n === n);
      return { n, titre: t.titre, demande: t.demande, pipeline: t.served ? t.pipeline : null, ressources: t.ressources || [],
        after: { projet: project, offset: d ? d.offset : logOffset(logsDir, project), key: d?.key || taskKey(t.demande), hash: d?.hash || textHash(t.demande), since: d?.at || new Date().toISOString() },
        ...(d ? {} : { waiting: true }) };
    }),
  }));
}

/** Open swarms of the fleet, for the chef's context and the API. Read-only. */
export function openSwarms(logsDir) { return listSwarms(logsDir).map(sw => swarmStatus(logsDir, sw)); }

// ---------- CLI -----------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const LOGS = path.join(ROOT, 'logs');
  const argv = process.argv.slice(2);
  const flag = (f) => argv.includes(f);
  const opt = (f) => { const i = argv.indexOf(f); return i !== -1 ? argv[i + 1] : null; };
  const cmd = argv[0];
  const usage = () => { console.error('usage: node scripts/swarm.mjs list [--all] [--json] | show <id> [--json] | launch <projet> --file <taches.json> [--title "…"] | sweep | close <id> [--reason "…"]'); process.exit(64); };
  if (cmd === 'list') {
    const all = listSwarms(LOGS, { all: flag('--all') }).map(sw => swarmStatus(LOGS, sw));
    if (flag('--json')) console.log(JSON.stringify(all, null, 2));
    else if (!all.length) console.log('aucun essaim en cours');
    else for (const st of all) console.log(`${statusLine(st)}${st.closedAt ? ` — clos ${st.closedAt}` : ''}`);
  } else if (cmd === 'show') {
    const sw = readSwarm(LOGS, argv[1]);
    if (!sw) { console.error(`essaim ${argv[1] || '?'} introuvable`); process.exit(2); }
    const st = swarmStatus(LOGS, sw);
    if (flag('--json')) console.log(JSON.stringify(st, null, 2));
    else { console.log(statusLine(st)); for (const m of st.members) console.log(`  ${m.n}. « ${m.titre || m.head} » — ${STATE_WORD[m.state]}${m.outcome ? ` (${m.outcome})` : ''}${m.lane != null ? `, couloir ${m.lane}` : ''}${m.run ? `, exécution ${m.run}` : ''}`); }
  } else if (cmd === 'launch') {
    const file = opt('--file');
    if (!argv[1] || !file) usage();
    const j = readJson(path.resolve(file));
    if (!j) { console.error(`fichier illisible ou JSON invalide : ${file}`); process.exit(64); }
    const r = launchSwarm({ root: ROOT, project: argv[1], members: Array.isArray(j) ? j : j.taches, title: opt('--title') || (Array.isArray(j) ? null : j.titre) || null,
      dispatchScript: path.join(path.dirname(fileURLToPath(import.meta.url)), 'dispatch.mjs'), by: process.env.ORCH_TURN_PROJECT || 'cli' });
    if (!r.swarm) { console.error(`[essaim] refusé : ${r.why}`); process.exit(r.code || 64); }
    console.log(`[essaim] ${r.swarm.id} — ${argv[1]} : ${r.launched.length} tâche(s) lancée(s), ${r.swarm.lanes} couloir(s) ; les autres attendent en file et partent dès qu’un couloir se libère`);
    for (const l of r.launched) console.log(`  ${l.n}. « ${l.titre} »${l.pid ? '' : ' — NON LANCÉE'}`);
    if (!r.ok) { console.error(`[essaim] ${r.why}`); process.exit(r.code || 1); }
  } else if (cmd === 'sweep') {
    const r = await sweepSwarms({ root: ROOT, logsDir: LOGS });
    console.log(r.closed.length ? r.closed.map(c => `essaim ${c.id} (${c.project}) clos — compte rendu ${c.sent ? 'envoyé au chef' : 'non envoyé (serveur injoignable)'}`).join('\n') : 'aucun essaim à clore');
  } else if (cmd === 'close') {
    const r = closeSwarm(LOGS, argv[1], { by: process.env.ORCH_TURN_PROJECT || 'cli', reason: opt('--reason') || '' });
    if (!r.ok) { console.error(r.why); process.exit(r.code); }
    console.log(`essaim ${argv[1]} clos ; ses tâches ne sont pas touchées`);
  } else usage();
}
