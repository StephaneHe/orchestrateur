#!/usr/bin/env node
// ============================================================================
// scripts/_test_codex_sandbox_down.mjs — a codex turn that could run no command
// because its sandbox is down is a failure, with a stable code
// ============================================================================
//
// User decision (2026-12-17), verbatim: « Oui » to action 7 of the Codex
// incident post-mortem: « faire échouer explicitement un tour codex dont toutes
// les commandes ont été refusées avec « runner pipe-in », au lieu de le laisser
// se terminer normalement. Donner aussi à cette panne un code stable
// (docs/claude/failure-codes.md), pour qu'une mise en prod refusée nomme la
// cause d'environnement. »
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. a codex turn whose every command is refused (« connecting runner
//      pipe-in ») ends as a FAILURE that names CODEX_SANDBOX_DOWN;
//   2. a turn where a command did run, or that only TALKS about the outage,
//      stays a success;
//   3. the code is in the registry and in docs/claude/failure-codes.md;
//   4. a release refused because of that outage names the code; an ordinary red
//      does not.
// Shipped dispatch.mjs and release-check.mjs, with a codex double (CODEX_BIN):
// the real codex is never run here. The refusal line is the one of 2026-12-17.
//
//   node scripts/_test_codex_sandbox_down.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { FAILURE_CODES } from './failure-codes.mjs';
import { ensureReleaseCheck } from './release-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
const CODE = 'CODEX_SANDBOX_DOWN';
const REFUSAL = '2026-12-17T04:22:47.526787Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"Failed to create unified exec process: timed out after 15000ms connecting runner pipe-in\\")" }';

let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-down-'));

// ── The install the dispatch sees, and the codex double (mode read from a file).
const proj = path.join(tmp, 'projects', 'labo');
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(path.join(tmp, 'projects', 'chef'));
fs.mkdirSync(path.join(tmp, 'logs'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(tmp, 'projects', 'chef') }, { name: 'labo', path: proj }],
}));
const modeFile = path.join(tmp, 'mode');
const fake = path.join(tmp, 'fake-codex.mjs');
fs.writeFileSync(fake, `
import fs from 'node:fs';
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8');
const argv = process.argv.slice(2);
const out = argv[argv.indexOf('--output-last-message') + 1];
const emit = (e) => console.log(JSON.stringify(e));
process.stdin.resume();
process.stdin.on('end', () => {
  emit({ type: 'thread.started', thread_id: 'th-1' });
  emit({ type: 'turn.started' });
  if (mode === 'all-refused' || mode === 'partly-refused') { console.error(${JSON.stringify(REFUSAL)}); console.error(${JSON.stringify(REFUSAL)}); }
  if (mode === 'partly-refused' || mode === 'healthy') emit({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'rg --files', aggregated_output: 'note.txt', exit_code: 0, status: 'completed' } });
  const text = mode === 'talks' ? 'Le journal d’hier contenait « timed out after 15000ms connecting runner pipe-in » ; voici mon analyse.' : 'Voici le compte rendu du travail demandé.';
  emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text } });
  fs.writeFileSync(out, text);
  emit({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 5 } });
});
`);

function turn(mode) {
  fs.writeFileSync(modeFile, mode);
  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: tmp, CODEX_BIN: fake, CODEX_HOME: path.join(tmp, 'codex-home'), ORCH_PERM_DISABLE: '1' };
  for (const k of ['DISPATCH_SLOT', 'DISPATCH_TICKET', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_BIN']) delete env[k];
  const r = spawnSync(process.execPath, [DISPATCH, 'labo', `essai ${mode}`, '--provider', 'codex'], { cwd: tmp, env, encoding: 'utf8', windowsHide: true, timeout: 90_000 });
  const logFile = path.join(tmp, 'logs', 'labo.jsonl');
  const lines = (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  let from = lines.length - 1;
  while (from > 0 && lines[from].type !== 'user_prompt') from--;
  return { status: r.status, out: `${r.stdout}${r.stderr}`, result: lines.slice(from).find(e => e.type === 'result') };
}

console.log('\n── 1. Toutes les commandes refusées : le tour échoue et nomme la panne');
const down = turn('all-refused');
t('le tour a bien un résultat', !!down.result, down.out);
t('il est en échec, jamais un succès normal', down.result?.is_error === true && down.result?.subtype !== 'success', JSON.stringify(down.result));
t(`son résultat porte le code ${CODE}`, String(down.result?.result || '').includes(CODE), down.result?.result);
t('le processus sort en erreur (le lanceur le voit aussi)', down.status !== 0 && down.status !== null, `code ${down.status}`);

console.log('\n── 2. Pas de faux positif');
for (const [mode, label] of [['healthy', 'commandes exécutées'], ['partly-refused', 'une commande a tourné malgré des refus'], ['talks', 'le model ne fait que citer la panne']]) {
  const r = turn(mode);
  t(`${label} : succès, sans le code`, r.result?.is_error === false && !String(r.result?.result).includes(CODE), JSON.stringify(r.result) || r.out);
}

console.log('\n── 3. Code stable enregistré');
const entry = FAILURE_CODES[CODE];
t(`${CODE} est dans le registre avec cause, remède et décideur`, !!(entry?.cause && entry.remedy && entry.decider), JSON.stringify(entry));
t('… et documenté dans docs/claude/failure-codes.md', fs.readFileSync(path.join(ROOT, 'docs', 'claude', 'failure-codes.md'), 'utf8').includes(`\`${CODE}\``));

console.log('\n── 4. La mise en prod refusée nomme la cause d’environnement');
const TREE = 'a'.repeat(40), PROD = 'b'.repeat(40);
function refusal(tag, log) {
  const dev = path.join(tmp, `dev-${tag}`);
  const output = `.regress/suite-output/release-${tag}/worktree/_test_fake_real_codex.mjs.log`;
  fs.mkdirSync(path.dirname(path.join(dev, output)), { recursive: true });
  fs.writeFileSync(path.join(dev, output), log);
  const report = { tree: TREE, mode: 'targeted', selection: { since: PROD }, results: [{ stage: 'suite', id: 'suite:_test_fake_real_codex.mjs', name: '_test_fake_real_codex.mjs', status: 'KO', detail: '✗ le model AGIT : commandes exécutées par codex, fichier réellement modifié', output }] };
  return ensureReleaseCheck({ dev, tag, tree: TREE, prodHead: PROD, run: () => ({ code: 1, out: '', report }) });
}
const env = refusal('v9.0.0', `  ✗ le model AGIT : commandes exécutées par codex, fichier réellement modifié\n${REFUSAL}\n17 ok, 1 KO\n`);
t('refus maintenu (la panne ne laisse rien passer)', env.ok === false, env.why);
t(`le motif du refus porte ${CODE}`, env.why.includes(CODE), env.why);
const real = refusal('v9.0.1', '  ✗ le model AGIT : commandes exécutées par codex, fichier réellement modifié\n17 ok, 1 KO\n');
t('un rouge ordinaire : refus sans ce code', real.ok === false && !real.why.includes(CODE), real.why);

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp dir */ }
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
