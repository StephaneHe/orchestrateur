// ============================================================================
// scripts/run-head-guard.mjs — a pipeline run never moves a branch back over
// commits it did not make (0.185.3)
// ============================================================================
//
// Incident (2026-11-18, accepted « oui » 2026-11-19): a run was paused; a turn
// outside the pipeline made 4 commits on the same copy; the answer « livrer
// sans eux » then closed the run with a soft reset to the run's last delivered
// commit — the 4 commits left the branch and their files were listed as the
// run's own « modifications non enregistrées ».
//
// Rules enforced here, by the code:
//   - when a run pauses, the HEAD it leaves is recorded (`state.pausedHead`);
//   - before a run resumes or closes, HEAD must still be that commit (runs
//     paused by an older engine: one of the commits the run itself recorded);
//     otherwise `headMoved` reports the foreign commits and the caller touches
//     nothing in git;
//   - a soft reset only ever goes to an ANCESTOR of HEAD (`safeSoftReset`).
// ============================================================================

import { spawnSync } from 'node:child_process';

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').replace(/\s+$/, '') };
}

export const currentHead = (cwd) => git(cwd, ['rev-parse', 'HEAD']).out || null;

/** True when `a` is `b` or one of its ancestors. */
export function isAncestor(cwd, a, b) {
  if (!a || !b) return false;
  return a === b || git(cwd, ['merge-base', '--is-ancestor', a, b]).ok;
}

/** Commits the run itself recorded (fallback for a run paused before 0.185.3). */
export function ownedCommits(state) {
  const s = state || {};
  return [s.base, s.lastDelivered, ...(s.delivered || []).map(d => d?.commit), ...(s.releases || []).map(r => r?.commit), ...(s.batch?.seq || []).map(b => b?.commit)]
    .filter(c => typeof c === 'string' && /^[0-9a-f]{7,40}$/i.test(c));
}

/** The HEAD(s) a paused run may find when it resumes or closes. */
export function expectedHeads(state) {
  return state?.pausedHead ? [state.pausedHead] : ownedCommits(state);
}

/**
 * null when HEAD is a commit the paused run expects; otherwise what moved:
 * { head, expected, commits: [{sha, subject}], diverged } — `commits` are the
 * commits on top of the expected HEAD that the run did not make.
 */
export function headMoved(cwd, state) {
  const head = currentHead(cwd);
  const expected = expectedHeads(state);
  if (!head || !expected.length) return null;
  if (expected.some(e => head === e || head.startsWith(e) || e.startsWith(head))) return null;
  // Older runs: the run's own commit closest to HEAD (fewest commits between).
  const distance = (e) => Number(git(cwd, ['rev-list', '--count', `${e}..${head}`]).out) || 0;
  const from = state?.pausedHead
    || expected.filter(e => isAncestor(cwd, e, head)).map(e => ({ e, d: distance(e) })).sort((a, b) => a.d - b.d)[0]?.e
    || null;
  const diverged = !from || !isAncestor(cwd, from, head);
  const commits = diverged ? [] : git(cwd, ['log', '--format=%H%x09%s', '-n', '50', `${from}..${head}`]).out
    .split('\n').filter(Boolean).map(l => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; });
  return { head, expected: from || expected[0], commits, diverged };
}

/** French explanation shown to the user / chef (the engine's messages are French). */
export function movedText(mv) {
  const list = mv.commits.slice(0, 10).map(c => `${c.sha.slice(0, 7)} « ${c.subject.slice(0, 100)} »`).join(' ; ');
  return mv.diverged
    ? `la branche n’est plus sur le commit laissé par l’exécution à sa pause (${String(mv.expected).slice(0, 7)}, HEAD actuel ${mv.head.slice(0, 7)}, historique divergent)`
    : `la branche a avancé depuis la pause : ${mv.commits.length} commit(s) qui ne sont pas de cette exécution (${list}${mv.commits.length > 10 ? ' ; …' : ''})`;
}

/** Soft reset to `target` only when it is an ancestor of HEAD. → true when HEAD is (now) `target`. */
export function safeSoftReset(cwd, target) {
  const head = currentHead(cwd);
  if (!target || head === target) return true;
  if (!isAncestor(cwd, target, head)) return false;
  return git(cwd, ['reset', '-q', '--soft', target]).ok;
}
