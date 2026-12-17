// ============================================================================
// scripts/codex-health.mjs — health probe of the codex sandbox
// ============================================================================
//
// User request (2026-12-17): « agir pour que ça ne se reproduise pas ». The
// codex sandbox was down in session 0 for a day and nothing said so until the
// prod rollout refused ten versions. The server now runs the command that failed
// (`codex sandbox cmd /c ver`) itself, in its own context (session 0, the
// account of the fleet), and tells the chef once per outage. State:
// <logsDir>/codex-health.json {down, since, error}, so a restart does not repeat
// the alert. A codex that is not installed is not an outage.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { resolveCodexBin } from './pipeline-classify.mjs';
import { listProcessesAsync, provenTree, killExact } from './proc-tree.mjs';
import { writeFileAtomic } from './atomic-file.mjs';

export const DEFAULT_PROBE_TIMEOUT_MS = 60_000; // codex itself gives up on the runner after 15 s
const STATE_FILE = 'codex-health.json';
const ARGS = Object.freeze(['sandbox', 'cmd', '/c', 'ver']);

function command(bin, env) {
  if (/\.(mjs|cjs|js)$/i.test(bin)) return [process.execPath, [bin, ...ARGS]];
  if (/\.(cmd|bat)$/i.test(bin)) return [env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', bin, ...ARGS]];
  return [bin, [...ARGS]];
}

/** The launcher is only a wrapper: the whole proven tree is stopped, never `/T`. */
async function stopProbe(child) {
  try { killExact(provenTree(await listProcessesAsync(), child.pid).map(p => p.pid)); } catch { /* listing failed */ }
  try { child.kill(); } catch { /* gone */ }
}

/** → { status: 'ok' | 'down' | 'absent', error } */
export function probeCodexSandbox({ cwd, env = process.env, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS }) {
  const [cmd, args] = command(resolveCodexBin(env), env);
  // Billing rule: no child ever gets the Anthropic API key.
  const { ANTHROPIC_API_KEY: _dropped, ...childEnv } = env;
  return new Promise((resolve) => {
    let output = '', done = false, timer = null; // confined to this probe
    const finish = (status, error = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status, error });
    };
    let child;
    try { child = spawn(cmd, args, { cwd, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { finish(e.code === 'ENOENT' ? 'absent' : 'down', e.message); return; }
    const collect = (d) => { output = (output + d).slice(-4000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (e) => finish(e.code === 'ENOENT' ? 'absent' : 'down', e.message));
    child.on('close', (code) => finish(code === 0 ? 'ok' : 'down', code === 0 ? '' : (output.trim().slice(-500) || `code de sortie ${code}`)));
    timer = setTimeout(() => {
      finish('down', `aucune réponse en ${Math.round(timeoutMs / 1000)} s`);
      stopProbe(child);
    }, timeoutMs);
  });
}

export const alertText = (error) => [
  '[ALERTE] Bac à sable codex hors service en session 0 (serveur, chef, musiciens, vérifications de mise en prod).',
  `Erreur reçue : ${error}`,
  'Contournement : les tours codex lancés par dispatch.mjs passent par la session Windows de l’utilisateur s’il est connecté (écran verrouillé accepté) ; sinon ils échouent (CODEX_NO_USER_SESSION), sans autre model.',
  'Remède probable : un redémarrage du PC (à demander à l’utilisateur). Vérifier ensuite, en session 0 : codex sandbox cmd /c ver',
].join('\n');

const readState = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** One probe; `enqueue` gets ONE chef message per outage. */
export async function sweepCodexHealth({ logsDir, env = process.env, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, log = () => {}, enqueue }) {
  const file = path.join(logsDir, STATE_FILE);
  const cwd = path.join(logsDir, 'codex-health-cwd'); // empty folder: the sandbox sets ACLs on its cwd
  fs.mkdirSync(cwd, { recursive: true });
  const { status, error } = await probeCodexSandbox({ cwd, env, timeoutMs });
  if (status === 'absent') return { status };
  const wasDown = readState(file)?.down === true;
  if (status === 'ok') {
    if (wasDown) {
      writeFileAtomic(file, JSON.stringify({ down: false, since: new Date().toISOString() }));
      log('[codex-health] bac à sable codex rétabli');
    }
    return { status };
  }
  if (!wasDown) {
    const text = alertText(error);
    // Alert first: a failed enqueue leaves the state untouched, so it is retried.
    enqueue({ text, displayText: 'alerte : bac à sable codex hors service (session 0)' });
    writeFileAtomic(file, JSON.stringify({ down: true, since: new Date().toISOString(), error }));
    log(`[codex-health] bac à sable codex hors service : ${error}`);
  }
  return { status, error };
}
