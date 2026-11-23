#!/usr/bin/env node
// ============================================================================
// scripts/_test_limit_never_refusal.mjs — a usage limit is never a refusal nor
// an item failure: the run waits for the reset and resumes by itself; a process
// question that reaches the user carries what is needed to decide
// ============================================================================
//
// User report (2026-11-22), after three runs hit Claude's weekly limit
// (« You've hit your weekly limit · resets 8pm (Asia/Jerusalem) · out of usage
// credits ») and set their items aside « refusé par les vérifications
// automatiques » or paused « refusée 2 fois », then asked « Cause non établie
// par le code : You've hit your weekly limit… » with « relancer l’étape /
// abandonner »: « tu ne me donnes pas les infos suivantes pour te répondre. soit
// tu corriges le processus et tu me donnes à partir de maintenant plus d'info,
// soit tu y réponds seul ».
//
// Protected:
//   1. detection, on the EXACT production events (rate_limit_event rejected
//      with resetsAt, synthetic assistant error rate_limit, error result
//      api_error usage_limit_reached): a limit with its reset instant, whatever
//      the wording (weekly, session, other providers' quotas); never on a good
//      answer that merely quotes the words;
//   2. a Development run (complete mode, real dispatch.mjs + engine) hit by the
//      weekly limit in the middle of its items: no item set aside, no attempt
//      counted, no defect, no question (no NEEDS_USER_INPUT / NEEDS_CHEF_INPUT),
//      nothing sent to the chef; paused « infra » with the reset time; relaunched
//      after the reset by the registry, then finished with all its items;
//   3. a limit with no known reset time is retried every 30 min with no end
//      (never handed to the user); the awaiting chef is not woken by the hold;
//   4. a question that reaches the user states the real cause in plain words
//      (step named, message quoted) and the effect of EACH answer.
//
//   node scripts/_test_limit_never_refusal.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';
import * as IP from './infra-retry.mjs';
import { infraFailure } from './model-backoff.mjs';
import { limitFromEvents, detectClaudeLimit } from './claude-limit.mjs';
import { readBranchLog } from './dual-run.mjs';
import { awaitedWake } from './fleet-status-core.mjs';
import { diagnosePause, smartMenu, fixMenu, menuQuestion } from './pause-diagnosis.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const WEEKLY = "You've hit your weekly limit · resets 8pm (Asia/Jerusalem) · out of usage credits";
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-limit-hold-'));
const notes = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { try { notes.push(JSON.parse(b)); } catch { notes.push({ raw: b }); } res.end('{}'); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));

try {
  // -------------------------------------------------------------------------
  section('1. Détection sur les événements exacts de la prod (p-20261122T170551-b6941e, étape « détecter »)');
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
  const prodEvents = [
    { type: 'system', subtype: 'init', model: 'claude-opus-5-5' },
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'seven_day', overageStatus: 'rejected', overageDisabledReason: 'out_of_credits', isUsingOverage: false } },
    { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: WEEKLY }] }, error: 'rate_limit' },
    { type: 'result', subtype: 'success', is_error: true, num_turns: 1, api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached', terminal_reason: 'api_error', result: WEEKLY },
  ];
  const f = path.join(T, 'step.jsonl');
  fs.writeFileSync(f, prodEvents.map(e => JSON.stringify(e)).join('\n') + '\n');
  const log = readBranchLog(f);
  const inf = infraFailure({ code: 1, log, stderr: '' });
  ok(inf?.cause === 'limit' && Date.parse(inf.until) === resetsAt * 1000, `limite reconnue, heure de reprise exacte lue dans rate_limit_event (${JSON.stringify(inf)})`);
  ok(infraFailure({ code: 1, log: { result: { is_error: true, result: WEEKLY } } })?.cause === 'limit', 'le texte seul de la limite hebdomadaire suffit aussi');
  ok(detectClaudeLimit(WEEKLY) && detectClaudeLimit("You've hit your Opus weekly limit · resets Nov 25") && !detectClaudeLimit("You're approaching your weekly limit"), 'drapeau de flotte : limite hebdomadaire reconnue, simple avertissement ignoré');
  ok(limitFromEvents(prodEvents)?.window === 'seven_day' && limitFromEvents([{ type: 'result', is_error: false, result: 'ok' }]) === null, 'lecture structurée : fenêtre « seven_day », rien sur un tour normal');
  for (const [txt, who] of [["You've hit your usage limit. Upgrade to Pro", 'codex'], ['insufficient_quota: You exceeded your current quota', 'OpenAI'], ['429 Insufficient credits. Add more using https://openrouter.ai/settings/credits', 'OpenRouter']])
    ok(infraFailure({ code: 1, log: { result: { is_error: true, result: txt } } })?.cause === 'limit', `autre fournisseur (${who}) : limite, pas un refus`);
  ok(infraFailure({ code: 0, log: { result: { is_error: false, result: `La doc cite « ${WEEKLY} ».` } } }) === null, 'une bonne réponse qui cite ces mots n’est jamais une limite');

  // -------------------------------------------------------------------------
  section('2. Rejeu de p-20261122T140027-e5f48f : limite hebdomadaire en plein Développement complet');
  const P = path.join(T, 'proj');
  for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude', maxParallel: 1 },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
  }));
  fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
    version: 2, history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
    assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-opus-5-5' }])) },
  }));
  const { spawnSync } = await import('node:child_process');
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
  fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
  fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');

  const INFRA = path.join(T, 'infra.json');
  // Comprendre, Concevoir, Liste de tests, then item 1's first step: served; the limit strikes after (several tries).
  fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 6, skip: 4, resetsAt }));
  const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
    ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_INFRA_FILE: INFRA, ORCH_CLAUDE_PROBE_MS: '1',
    ORCH_BACKOFF_STEP_MS: '1', ORCH_BACKOFF_MAX_TIERS: '1', FAKE_PIPE_ITEMS: '3', ORCH_PIPE_CRITERIA_ATTEMPTS: '2', ORCH_PIPE_GREEN_ATTEMPTS: '2' };
  for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|TURN_ID|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_(BAD|REVIEW|BIG|REFACTOR)/.test(k)) delete baseEnv[k];
  const LOGS = path.join(T, 'logs');
  const logOf = () => { try { return fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  const runState = (run) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', run, 'run.json'), 'utf8'));
  const dispatch = (args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: baseEnv, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const t = setTimeout(() => c.kill(), 300_000);
    c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
  });
  const n0 = logOf().length, k0 = notes.length;
  const r = await dispatch(['Ajoute la multiplication par deux, trois et quatre', '--pipeline', 'dev', '--mode', 'complet', '--callback', 'chef']);
  const evs = logOf().slice(n0);
  const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const st = run ? runState(run) : null;
  const res = evs.filter(e => e.type === 'result').pop();
  ok(r.code === 2 && st?.status === 'paused' && st.pausedLimit === 'infra' && st.infra?.cause === 'limit', `en pause « limite » (${st?.status} / ${st?.pausedLimit} / ${st?.infra?.cause}, code ${r.code})`, r.out.slice(-1200));
  ok(st && Date.parse(st.infra?.until) === resetsAt * 1000, `heure de reprise = réinitialisation annoncée par le CLI (${st?.infra?.until})`);
  ok(st && !(st.aside || []).length, `aucun item mis de côté (${JSON.stringify(st?.aside || [])})`);
  ok(st && !st.steps.some(s => s.status === 'refused' || s.status === 'failed'), `aucun essai compté comme refus ni échec (${st?.steps.map(s => `${s.id}:${s.status}`).join(', ')})`);
  ok(st && st.steps.filter(s => s.status === 'infra').length === 1, 'un seul appel bloqué par la limite, aucun nouvel essai à l’aveugle');
  ok(!evs.some(e => e.subtype === 'pipeline_defect'), 'aucun défaut signalé');
  const txt = (res?.result || '') + evs.filter(e => e.type === 'assistant').map(e => JSON.stringify(e.message?.content || '')).join('');
  ok(res && res.limit_hold === true && !/NEEDS_(USER|CHEF)_INPUT/.test(txt) && !st.question, 'aucune question, ni à l’utilisateur ni au chef', res?.result);
  ok(/limite d’utilisation de Claude est atteinte/.test(res?.result || '') && /Reprise\*\* : automatique le /.test(res?.result || '') && /Aucune décision n’est attendue/.test(res?.result || '') && !/vérifications automatiques de l’orchestrateur a/.test(res?.result || ''),
    'message : la limite, l’heure de reprise, aucune décision attendue', res?.result);
  ok(notes.length === k0, `rien n’est envoyé au chef (${notes.length - k0} notification(s))`, JSON.stringify(notes.slice(k0)).slice(0, 600));
  ok(awaitedWake({ expected: 'chef', conductor: 'chef', name: 'P', newState: 'unread', ev: res }) === null, 'le chef qui attend l’exécution n’est pas réveillé par la mise en attente');
  ok(st?.steps.some(s => s.status === 'ok'), 'les étapes faites avant la limite restent validées');
  const held = IP.readRetries(LOGS).find(e => e.run === run);
  ok(held?.cause === 'limit' && Date.parse(held.retryAt) >= resetsAt * 1000, `inscrite au registre des relances, après la réinitialisation (${held?.retryAt})`);
  const env1 = { ...process.env };
  ok(!IP.dueRetries(LOGS, { now: resetsAt * 1000 - 60_000, env: env1 }).due.some(d => d.run === run) && IP.dueRetries(LOGS, { now: resetsAt * 1000 + 120_000, env: env1 }).due.some(d => d.run === run),
    'relance due après la réinitialisation, pas avant');
  // The reset passes: the fleet marker would be lifted by the first successful turn; the fake serves again.
  fs.writeFileSync(INFRA, JSON.stringify({ cause: 'weekly', left: 0 }));
  try { fs.rmSync(path.join(LOGS, 'claude-limited.until'), { force: true }); } catch {}
  IP.sweepRetries({ root: T, now: resetsAt * 1000 + 120_000, env: { ...baseEnv } });
  const t = Date.now() + 240_000;
  let fin = null;
  while (Date.now() < t) { try { fin = runState(run); if (fin.status !== 'paused' && fin.status !== 'running') break; } catch {} await sleep(400); }
  ok(fin?.status === 'done', `relancée d’elle-même, l’exécution se termine (${fin?.status} ${fin?.pausedLimit || ''})`, JSON.stringify(fin?.steps?.slice(-4)));
  ok(fin && !(fin.aside || []).length && (fin.itemsDone || 0) >= 3, `tous les items faits, aucun mis de côté (${fin?.itemsDone} item(s))`);

  // -------------------------------------------------------------------------
  section('3. Limite sans heure connue : relances toutes les 30 min, sans fin, jamais une question');
  const L2 = path.join(T, 'logs2'); fs.mkdirSync(path.join(L2, 'runs', 'p-20261122T000000-aaaaaa'), { recursive: true });
  fs.writeFileSync(path.join(L2, 'runs', 'p-20261122T000000-aaaaaa', 'run.json'), JSON.stringify({ status: 'paused', pausedLimit: 'infra' }));
  const t0 = Date.parse('2026-11-22T10:00:00Z');
  IP.holdForRetry(L2, { run: 'p-20261122T000000-aaaaaa', project: 'P', cause: 'limit', now: t0 });
  let now = t0, last = null;
  for (let i = 0; i < 6; i++) {
    const e = IP.readRetries(L2)[0];
    now = Date.parse(e.retryAt) + 1000;
    IP.sweepRetries({ root: T, logsDir: L2, now, launch: () => ({ pid: null }) });
    last = IP.readRetries(L2)[0];
  }
  ok(last?.tries === 6 && last.retryAt && Date.parse(last.retryAt) - now === 30 * 60_000, `6 relances, la suivante dans 30 min (${last?.tries} essais, prochain ${last?.retryAt})`);
  IP.holdForRetry(L2, { run: 'p-20261122T000000-aaaaaa', project: 'P', cause: 'exit', now: t0 });
  for (let i = 0; i < 4; i++) { const e = IP.readRetries(L2)[0]; if (!e.retryAt) break; IP.sweepRetries({ root: T, logsDir: L2, now: Date.parse(e.retryAt) + 1000, launch: () => ({ pid: null }) }); }
  ok(IP.readRetries(L2)[0].retryAt === null, 'inchangé pour une sortie sans résultat : 3 relances puis la main à l’utilisateur');

  // -------------------------------------------------------------------------
  section('4. Une question qui monte à l’utilisateur dit la cause en clair et l’effet de chaque réponse');
  const prodPause = { limit: 'criteria', step: { id: 'detecter', label: 'détecter' }, why: WEEKLY };
  const dl = diagnosePause(prodPause);
  ok(dl.kind === 'limit', `le motif exact de la prod est reconnu comme une limite d’utilisation, plus « cause non établie » (${dl.kind})`, dl.cause);
  const opaque = { limit: 'criteria', step: { id: 'detecter', label: 'détecter' }, why: 'xq-77 status=EBADF0 aborted' };
  const d = diagnosePause(opaque);
  const menu = fixMenu(d, smartMenu(d, {}));
  const q = menuQuestion('Projet', d, menu);
  ok(/^Projet en pause — répondez /.test(q) && /je recommande « /.test(q.slice(0, 200)), 'les réponses et la recommandation d’abord', q);
  ok(/l’étape « détecter »/.test(q) && /« xq-77 status=EBADF0 aborted »/.test(q), 'la cause en clair : l’étape nommée et le message exact cité', q);
  ok(menu.options.every(o => q.includes(`« ${o.key} » : `)) && /Effet de chaque réponse/.test(q), `l’effet de chaque réponse est dit (${menu.options.map(o => o.key).join(', ')})`, q);
  ok(new RegExp(`Pourquoi « ${menu.recommend.key} » : `).test(q), 'et pourquoi la réponse recommandée', q);
} finally {
  srv.close();
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
