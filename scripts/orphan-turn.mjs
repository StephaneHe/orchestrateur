// Periodic closing of a main-copy (lane 0) turn that died while the server runs.
// Boot-time healing stays in server.js (healOrphanedLogs); this is the stricter
// variant for a live server, where a wrong guess closes a LIVING turn:
//  - only a `.pid` sidecar that exists and is dead counts (no age fallback);
//  - the conductor is never closed (its pool slots share chef.jsonl and chef.pid);
//  - a live lane (logs/lanes/<p>/<k>.pid) means the project is working: skip;
//  - lane/permission/queue markers written to the main log are not turn events:
//    only `system/init` among system events opens a turn.
import fs from 'node:fs';
import path from 'node:path';
import './no-window.cjs';

const TAIL_BYTES = 256 * 1024;

function pidAlive(file) {
  let pid;
  try { pid = Number(fs.readFileSync(file, 'utf8').trim()); } catch { return false; }
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function laneAlive(lanesDir) {
  let names = [];
  try { names = fs.readdirSync(lanesDir); } catch { return false; }
  return names.some(n => n.endsWith('.pid') && pidAlive(path.join(lanesDir, n)));
}

/** Type of the last real turn event of the main log tail (null: none found).
 *  Only the last 256 KiB are read: if they hold just a partial line or ignored
 *  events, null is returned and the turn is not closed (false negative, never
 *  a false wake-up). */
export function lastTurnEventType(logPath) {
  const size = fs.statSync(logPath).size;
  if (size === 0) return null;
  const fd = fs.openSync(logPath, 'r');
  let text;
  try {
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    text = buf.toString('utf8');
  } finally { fs.closeSync(fd); }
  const lines = text.split('\n').filter(s => s.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes('"type":"stream_event"')) continue;
    let ev;
    try { ev = JSON.parse(lines[i]); } catch { continue; }
    if (!ev || typeof ev.type !== 'string' || ev.type === 'notification') continue;
    if (ev.type === 'system' && ev.subtype !== 'init') continue;
    if (ev.type === 'result' && !ev.synthetic && ev.num_turns === 0 && ev.duration_api_ms === 0) continue; // phantom
    if (ev.type === 'user_prompt' && ev.source) continue;
    return ev.type;
  }
  return null;
}

/**
 * Close a dead lane-0 turn: appends ONE synthetic `error_interrupted` result
 * (with `at`) to the log. → {closed, lastType?, synthetic?, why?}.
 */
export function closeDeadMainTurn({ logsDir, project, conductor, minIdleMs = 120_000, now = Date.now() }) {
  if (project === conductor) return { closed: false, why: 'conductor' };
  const logPath = path.join(logsDir, `${project}.jsonl`);
  let stat;
  try { stat = fs.statSync(logPath); } catch { return { closed: false, why: 'no-log' }; }
  if (stat.size === 0 || now - stat.mtimeMs < minIdleMs) return { closed: false, why: 'recent' };
  const pidPath = path.join(logsDir, `${project}.pid`);
  if (!fs.existsSync(pidPath)) return { closed: false, why: 'no-pid' };
  if (pidAlive(pidPath)) return { closed: false, why: 'pid-alive' };
  if (laneAlive(path.join(logsDir, 'lanes', project))) return { closed: false, why: 'lane-alive' };
  const lastType = lastTurnEventType(logPath);
  if (!lastType || lastType === 'result') return { closed: false, why: 'ended' };
  const synthetic = {
    type: 'result', subtype: 'error_interrupted', is_error: true, api_error_status: null,
    duration_ms: 0, duration_api_ms: 0, num_turns: 0,
    result: 'turn interrupted (orchestrator restarted or child crashed)',
    synthetic: true, at: new Date(now).toISOString(),
  };
  fs.appendFileSync(logPath, JSON.stringify(synthetic) + '\n');
  return { closed: true, lastType, synthetic };
}
