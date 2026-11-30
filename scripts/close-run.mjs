#!/usr/bin/env node
// ============================================================================
// scripts/close-run.mjs — close a paused pipeline run cleanly (Routage v3,
// phase 0 b), and close stale orphaned pauses (0.239.0)
// ============================================================================
//
//   node scripts/close-run.mjs <run> [<run>…] [--reason "…"] [--by utilisateur|chef] [--orphan]
//   node scripts/close-run.mjs --stale [--days N] [--dry-run] [--by …]
//
// A paused run (the chef's Routage included) used to have no exit but an
// answer in the chat, which never reached a paused Routage run. This command
// closes one, from outside any turn:
//   - run.json → status « abandoned » (abandonedBy « commande », or
//     « orpheline » with --orphan / --stale; closed {by, reason, at, work});
//     nothing is undone or deleted in the project;
//   - the project's log gets `system/pipeline_summary` (status abandoned) and
//     `notification/question_resolved`: the pause question is acknowledged,
//     the musician goes back to idle; NO result event (no queue drain, no
//     chef wake-up, no fake end of turn);
//   - postcondition: run.json is re-read; « fait » only if it is terminal.
//   - the run's work is listed (lane branch: exists, commits not integrated;
//     main checkout: items delivered) — never touched.
//
// Refused: a run whose process is alive (3: stop the turn first), a run in a
// parallel lane k ≥ 1 its lane still holds (64: answer « abandonner » with
// --lane k, which frees the lane). A run its lane released is closed here (its
// work stays on its branch). A run left « running » by a dead process
// (orphaned) is paused first, then closed. Already terminal: exit 2.
//
// Stale orphans (user request 2026-11-30, « J'ai toujours psyAI qui clignote
// avec Ta décision »): a paused run nobody holds (process dead, lane not
// holding it, no resume queued, no infrastructure relaunch pending) and
// untouched for STALE_PAUSE_DAYS days is closed « abandonnée — orpheline »
// by the server's orphan sweep (sweep-worker.mjs) or by --stale. Its work is
// never touched: provisional commits are not unfolded, the lane branch is
// kept and listed in the notice to the chef.
//
// Exit codes: 0 closed · 2 already terminal · 3 process alive · 64 usage.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_RE, reclaimOrphanedRun, unfoldBatch, foldText, pidAlive } from './pipeline-engine.mjs';
import { writeFileAtomic } from './atomic-file.mjs';
import { laneHold, readRetries } from './infra-retry.mjs';
import { gitSync } from './git-run.mjs';
import { holderAlive, processStartMs } from './process-identity.mjs';

/** Days without any change after which a paused run nobody holds is closed as orphaned. */
export const STALE_PAUSE_DAYS = 7;
const DAY_MS = 24 * 3600_000;

/** Threshold in days: ORCH_STALE_PAUSE_DAYS (> 0) or STALE_PAUSE_DAYS. */
export function staleDays(env = process.env) {
  const n = Number(env.ORCH_STALE_PAUSE_DAYS);
  return Number.isFinite(n) && n > 0 ? n : STALE_PAUSE_DAYS;
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const runFile = (logsDir, run) => path.join(logsDir, 'runs', run, 'run.json');

/** Last moment the paused run changed (pause written, orphaned, relaunched), in ms; 0 when unknown. */
export function pausedSince(state) {
  return Math.max(0, ...[state?.updatedAt, state?.orphaned?.at, state?.endedAt, state?.createdAt].map(t => Date.parse(t || '') || 0));
}

/** A queued task that would resume this run (explicit resume, relayed answer, or a head held by it). */
function queuedResume(logsDir, project, run) {
  const q = readJson(path.join(logsDir, 'queue', `${project}.json`));
  const list = Array.isArray(q) ? q : (Array.isArray(q?.entries) ? q.entries : []);
  return list.find(e => e && (e.pipelineResume === run || String(e.prompt || '').includes(run))) || null;
}

/**
 * The run's work, read only: a lane run → its branch, whether it still exists,
 * and the commits it holds that its integration branch does not; a main-checkout
 * run → the items it delivered. `worth`: work not delivered that may deserve a
 * resume (commits left on the branch).
 */
export function workOf({ root, state }) {
  const k = Number(state?.lane?.k) || 0;
  const delivered = Array.isArray(state?.delivered) ? state.delivered.length : 0;
  if (k < 1) return Object.freeze({ where: 'main', delivered, worth: false });
  const branch = state.lane.branch || null;
  const integration = state.lane.integration || null;
  const proj = (readJson(path.join(root, 'config.json'))?.projects || []).find(p => p.name === state.project);
  let exists = null, ahead = null, tip = null;
  if (branch && proj?.path) {
    const g = (args) => gitSync(['-C', proj.path, ...args], { encoding: 'utf8' });
    const t = g(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    exists = t.status === 0;
    if (exists) {
      tip = t.stdout.trim().slice(0, 7);
      if (integration) {
        const c = g(['rev-list', '--count', `${integration.replace(/^heads\//, '')}..refs/heads/${branch}`]);
        ahead = c.status === 0 ? Number(c.stdout.trim()) || 0 : null;
      }
    }
  }
  return Object.freeze({ where: 'lane', lane: k, branch, integration, exists, tip, ahead, delivered, worth: !!(exists && (ahead == null || ahead > 0)) });
}

/** One line describing the work of a closed run (French, for the logs and the chef). */
export function workText(w) {
  if (!w) return '';
  if (w.where === 'main') return `copie principale, ${w.delivered} item(s) livré(s) — rien d'autre à reprendre hors de la demande elle-même`;
  if (!w.branch) return `couloir ${w.lane}, branche inconnue`;
  if (w.exists === false) return `branche ${w.branch} absente du dépôt`;
  if (w.exists == null) return `branche ${w.branch} (non vérifiée)`;
  const ahead = w.ahead == null ? 'commits non comptés' : w.ahead === 0 ? `rien de plus que ${w.integration}` : `${w.ahead} commit(s) non intégré(s) dans ${w.integration}`;
  return `branche ${w.branch} conservée (${w.tip}, ${ahead})`;
}

/**
 * Closes one paused run. `orphan`: closed by the stale-orphan rule (or the
 * chef's --orphan): never unfolds anything. → { code, run, project, text, work? }
 * with code 0 closed · 2 already terminal · 3 alive · 64 refused/unknown.
 */
export function closePausedRun({ root, logsDir = path.join(root, 'logs'), run, by = 'utilisateur', reason = null, orphan = false, now = Date.now(), alive = pidAlive }) {
  const file = runFile(logsDir, run);
  const read = () => readJson(file);
  let state = read();
  if (!state) return { code: 64, run, text: `exécution inconnue (${path.relative(root, file)} absent)` };
  if (state.status === 'running') {
    if (alive(state.pid)) return { code: 3, run, project: state.project, text: `${run} (${state.project}) tourne encore (processus ${state.pid}) : arrête d'abord le tour (kill-stalled.mjs ${state.project} --by ${by}), puis relance cette commande.` };
    state = reclaimOrphanedRun(logsDir, run, { alive }) || read();
  }
  if (state.status !== 'paused') return { code: 2, run, project: state.project, text: `${run} (${state.project}) est déjà terminée (${state.status}) : rien à faire.` };
  // 2026-11-26: a lane run its lane no longer holds can no longer be answered
  // (« abandonner » --lane k is refused, 65): close it here, its work stays on
  // its branch and nothing in git is touched.
  const hold = laneHold(logsDir, state);
  const laneGone = hold === 'released';
  if (hold === 'waiting' || hold === 'closing') {
    return { code: 64, run, project: state.project, text: `${run} attend dans le couloir ${state.lane.k} de ${state.project} : réponds « abandonner » avec --lane ${state.lane.k} (dispatch.mjs ${state.project} "abandonner" --lane ${state.lane.k}), ce qui libère le couloir.` };
  }
  const work = workOf({ root, state });

  // Grouped Review (0.143.0): unreviewed provisional commits of the run go back to the work tree.
  // Never for an orphan: its work is left exactly where it is.
  let unfolded = false;
  if (state.batch?.seq?.length && !laneGone && !orphan) {
    const proj = (readJson(path.join(root, 'config.json'))?.projects || []).find(p => p.name === state.project);
    // 0.185.3: never when another turn committed on top during the pause.
    unfolded = unfoldBatch(proj?.path, state, { checkHead: true });
  }
  const at = new Date(now).toISOString();
  const question = state.question || null;
  const closed = { by, reason, at, pausedLimit: state.pausedLimit || null, ...(orphan ? { orphan: true, pausedSince: new Date(pausedSince(state)).toISOString() } : {}), work };
  const next = { ...state, status: 'abandoned', abandonedBy: orphan ? 'orpheline' : 'commande', closed, endedAt: at, updatedAt: at, ...(unfolded ? { fold: unfolded } : {}) };
  writeFileAtomic(file, JSON.stringify(next, null, 2));

  const what = orphan ? `exécution ${run} abandonnée — orpheline (${by})${reason ? ` : ${reason}` : ''}` : `exécution ${run} close par commande (${by})${reason ? ` : ${reason}` : ''}`;
  const ev = (e) => JSON.stringify({ ...e, timestamp: at });
  fs.appendFileSync(path.join(logsDir, `${state.project}.jsonl`), [
    ev({ type: 'system', subtype: 'pipeline_summary', pipeline: { run, pipeline: state.pipeline, mode: state.mode, status: 'abandoned' }, closed,
      text: `${what} — rien n'est annulé dans le projet, ce qui est déjà livré reste livré${laneGone ? ` — couloir ${state.lane.k} déjà libéré, travail laissé sur la branche ${state.lane.branch || '?'}` : ''} — ${workText(work)}${unfolded ? ` — ${foldText(unfolded)}` : ''}` }),
    ev({ type: 'notification', subtype: 'question_resolved', question, note: what, by, run }),
  ].join('\n') + '\n');

  const after = read();
  if (after?.status !== 'abandoned') return { code: 1, run, project: state.project, text: `${run} : postcondition non remplie (statut relu : ${after?.status})` };
  return { code: 0, run, project: state.project, pipeline: state.pipeline || null, work, unfolded, text: `✓ ${what}. Statut relu : abandoned. Question de la pause acquittée dans ${state.project}. ${workText(work)}.${unfolded ? ` ${foldText(unfolded)}` : ''}` };
}

/**
 * Paused runs that the stale-orphan rule closes, and the ones it leaves with
 * the reason. Read only. `states`: optional [{ run, state }] (the sweep's run
 * index), otherwise logs/runs is listed. → { due: [{run, project, days}], kept: [{run, project, why}] }
 */
export function staleOrphanRuns({ logsDir, now = Date.now(), days = staleDays(), alive = pidAlive, startOf = processStartMs, states = null }) {
  let list = states;
  if (!list) {
    let names = [];
    try { names = fs.readdirSync(path.join(logsDir, 'runs')).filter(n => RUN_RE.test(n)); } catch { names = []; }
    list = names.map(run => ({ run, state: readJson(runFile(logsDir, run)) }));
  }
  const retrying = new Set(readRetries(logsDir).map(e => e.run));
  const due = [], kept = [];
  for (const { run, state } of list) {
    if (state?.status !== 'paused' || !state.project) continue;
    const since = pausedSince(state);
    const age = since ? (now - since) / DAY_MS : Infinity;
    if (age < days) continue;
    const base = { run, project: state.project, days: Math.floor(age) };
    // The pause was written by the run's own process: a live process with that pid that started
    // after the pause is another one (Windows reuses pids: two runs of 2026-10 looked alive).
    if (holderAlive({ pid: state.pid, since: since ? new Date(since).toISOString() : null }, { isAlive: alive, startOf })) { kept.push({ ...base, why: `processus ${state.pid} vivant` }); continue; }
    const hold = laneHold(logsDir, state);
    if (hold === 'waiting') { kept.push({ ...base, why: `le couloir ${state.lane.k} la tient encore : « abandonner » avec --lane ${state.lane.k}` }); continue; }
    if (hold === 'closing') { kept.push({ ...base, why: `un tour vivant tient le couloir ${state.lane.k}` }); continue; }
    if (hold !== 'released' && retrying.has(run)) { kept.push({ ...base, why: 'relance d’infrastructure programmée' }); continue; }
    if (queuedResume(logsDir, state.project, run)) { kept.push({ ...base, why: 'une reprise attend dans la file' }); continue; }
    due.push(base);
  }
  return { due, kept };
}

/** The notice to the chef for the runs just closed (French). */
export function staleNoticeText(closed, kept = [], days = staleDays()) {
  const L = [`Exécutions orphelines closes d'office (en pause sans processus depuis plus de ${days} jours) : ${closed.length}. Statut « abandonnée — orpheline », plus de « TA DÉCISION » ; rien n'est annulé, aucun travail n'est touché.`, ''];
  for (const c of closed) L.push(`- ${c.project} · ${c.run} (${c.pipeline || 'pipeline'}, ${c.days} j) — ${workText(c.work)}`);
  const worth = closed.filter(c => c.work?.worth);
  L.push('', worth.length
    ? `Travail non livré qui mérite peut-être une reprise (branche conservée, à intégrer ou relancer si la demande reste voulue) : ${worth.map(c => `${c.project} ${c.work.branch}`).join(' ; ')}.`
    : 'Aucun travail non livré à reprendre (aucune branche de couloir avec des commits non intégrés).');
  if (kept.length) L.push('', `Laissées en pause : ${kept.map(k => `${k.project} ${k.run} (${k.why})`).join(' ; ')}.`);
  return L.join('\n');
}

/**
 * The stale-orphan rule: closes every due run. → { closed, kept, failed, text }
 * (text null when nothing was closed). `dryRun`: nothing written, the work still listed.
 */
export function closeStaleRuns({ root, logsDir = path.join(root, 'logs'), now = Date.now(), days = staleDays(), alive = pidAlive, startOf = processStartMs, states = null, dryRun = false, by = 'orchestrateur' }) {
  const { due, kept } = staleOrphanRuns({ logsDir, now, days, alive, startOf, states });
  const closed = [], failed = [];
  for (const d of due) {
    if (dryRun) {
      const state = readJson(runFile(logsDir, d.run));
      closed.push({ ...d, pipeline: state?.pipeline || null, work: workOf({ root, state }) });
      continue;
    }
    try {
      const r = closePausedRun({ root, logsDir, run: d.run, by, orphan: true, now, alive,
        reason: `orpheline : en pause sans processus depuis ${d.days} jours (règle des ${days} jours)` });
      if (r.code === 0) closed.push({ ...d, pipeline: r.pipeline, work: r.work });
      else if (r.code !== 2) failed.push({ ...d, why: r.text });
    } catch (e) { failed.push({ ...d, why: e.message }); }
  }
  return { closed, kept, failed, dryRun, text: closed.length ? staleNoticeText(closed, kept, days) : null };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(here, '..');
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const reason = String(opt('--reason') || '').trim().slice(0, 500) || null;
  const by = String(opt('--by') || 'utilisateur').trim().slice(0, 40);
  if (argv.includes('--stale')) {
    const days = Number(opt('--days')) > 0 ? Number(opt('--days')) : staleDays();
    const r = closeStaleRuns({ root: ROOT, days, by, dryRun: argv.includes('--dry-run') });
    console.log(r.text || `[close-run] aucune exécution orpheline en pause depuis plus de ${days} jours.${r.kept.length ? ` Laissées : ${r.kept.map(k => `${k.run} (${k.why})`).join(' ; ')}` : ''}`);
    if (r.dryRun && r.closed.length) console.log('\n(essai : rien n’a été écrit)');
    for (const f of r.failed) console.error(`[close-run] ${f.run} : ${f.why}`);
    process.exit(r.failed.length ? 1 : 0);
  }
  const runs = argv.filter(a => RUN_RE.test(a));
  if (!runs.length) {
    console.error('usage: node scripts/close-run.mjs <p-AAAAMMJJTHHMMSS-xxxxxx> [<run>…] [--reason "…"] [--by utilisateur|chef] [--orphan]\n       node scripts/close-run.mjs --stale [--days N] [--dry-run]');
    process.exit(64);
  }
  let worst = 0;
  for (const run of runs) {
    const r = closePausedRun({ root: ROOT, run, by, reason, orphan: argv.includes('--orphan') });
    (r.code === 0 || r.code === 2 ? console.log : console.error)(`[close-run] ${r.text}`);
    if (r.code !== 0) worst = runs.length === 1 ? r.code : Math.max(worst, r.code === 2 ? 0 : r.code);
  }
  process.exit(worst);
}
