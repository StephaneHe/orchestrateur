#!/usr/bin/env node
// ============================================================================
// tests/fake_claude/fake_claude.mjs — deterministic claude CLI stub.
// ============================================================================
//
// Mimics the subset of `claude --print --output-format=stream-json` that the
// orchestrator's dispatch path consumes. NO real API call. Intended for
// Phase 4 stress tests and any future deterministic test harness.
//
// Reads (when --input-format=stream-json) one user-turn NDJSON line on stdin,
// or takes the prompt as positional argv. Emits stream-json events on stdout
// in the order the real CLI does : system/init → assistant → optional
// tool_use+tool_result → result. Exits 0 unless FAKE_CLAUDE_FAIL_RATE fires.
//
// Env-driven knobs :
//   FAKE_CLAUDE_LATENCY_MS     per-event delay (default 50)
//   FAKE_CLAUDE_TURN_BUDGET_MS  total per turn upper bound (default 200)
//   FAKE_CLAUDE_FAIL_RATE      0..1 chance to emit error instead of result
//   FAKE_CLAUDE_TOOL_USES      number of synthetic tool_use rounds (default 1)
//   FAKE_CLAUDE_READ_PATH      file_path of the synthetic Read (default fake.txt)
//   FAKE_CLAUDE_TOOL_OUTPUT    text appended to each synthetic tool result
// ============================================================================

// Réglages du mode double model (0.44.0), tous optionnels et inactifs par défaut :
//   FAKE_CLAUDE_ECHO_MODEL=1   annonce le model demandé (--model) au lieu de « fake-claude »
//   FAKE_CLAUDE_WRITE=<rel>    écrit ce fichier dans le dossier courant ; « {model} »
//                              y est remplacé (ex. notes/{model}.txt)
//   FAKE_CLAUDE_FAIL_MODEL=<m> ce model échoue (aucun result, sortie 2)
//   FAKE_CLAUDE_MERGE=1        relecture : fusionne les branches citées dans le
//                              prompt (lignes BRANCHE_PRINCIPALE= / BRANCHE_SECONDE=)

// Demandes d'autorisation (0.45.0), inactif par défaut :
//   FAKE_CLAUDE_PERM='<Outil>|<entrée JSON>'  le tour appelle cet outil « non
//     autorisé ». Avec --permission-prompt-tool + --mcp-config, on lance VRAIMENT
//     le serveur MCP de --mcp-config et on attend sa réponse (comme le CLI) ;
//     sinon refus immédiat, comme avant. Le texte final porte
//     « PERM_RESULT: allow » ou « PERM_RESULT: deny: <message> ».

import crypto from 'node:crypto';
import fs     from 'node:fs';
import path   from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import '../../scripts/no-window.cjs'; // no console window for child processes

// Shape of the 2026-10-13 report that reached the chef cut (TODO t-a7f8ca):
// the test count sits in a middle paragraph, the last paragraph is long.
const LONG_REPORT = [
  'Le travail demandé est terminé et la correction est livrée sur la branche de développement.',
  '## Vérifications\n- Non-régression ciblée : 412 tests passés, 0 échec, 3 suites rejouées.\n- Le registre des exigences est à jour.',
  `Pour la suite, il reste à décider de la mise en prod ; ${'les détails de la livraison sont dans le journal du musicien et dans le CHANGELOG, avec la version et la liste des fichiers modifiés. '.repeat(3)}FIN-DU-RAPPORT`,
].join('\n\n');

const argv = process.argv.slice(2);

// Interactive central terminal double (0.52.0): started by the server through
// ORCH_CENTRAL_CMD with `--orch-fake-interactive`. Prints its argv, then
// "RECU:<line>" on Enter and "EFFACE" on Ctrl+U, so a test can see exactly
// which bytes the router let through.
if (argv.includes('--orch-fake-interactive')) {
  process.stdout.write(`ARGS ${JSON.stringify(argv)}\r\n`);
  let line = '';
  try { process.stdin.setRawMode?.(true); } catch { /* not a tty */ }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    for (const ch of d) {
      if (ch === '\r' || ch === '\n') { process.stdout.write(`\r\nRECU:${line}\r\n`); line = ''; }
      else if (ch === '\x15') { process.stdout.write('\r\nEFFACE\r\n'); line = ''; }
      else if (ch === '\x03') process.exit(0);
      else if (ch >= ' ') line += ch;
    }
  });
  await new Promise(() => {});
}

function flag(name) {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return null;
  return argv[i + 1];
}
function hasFlag(name) { return argv.includes(name); }

const resumeId = flag('--resume');
const useStreamJsonInput = flag('--input-format') === 'stream-json';
let IMAGE_COUNT = 0;
let positionalPrompt = null;
const printIdx = argv.indexOf('--print');
// In dispatch.mjs's text-only mode, the prompt is the last positional arg
// after `--print` and not preceded by another flag. Be tolerant.
if (printIdx >= 0) {
  for (let i = printIdx + 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { i++; continue; }
    positionalPrompt = a;
  }
}

const LATENCY  = Number(process.env.FAKE_CLAUDE_LATENCY_MS) || 50;
const BUDGET   = Number(process.env.FAKE_CLAUDE_TURN_BUDGET_MS) || 200;
const FAIL     = Math.max(0, Math.min(1, Number(process.env.FAKE_CLAUDE_FAIL_RATE) || 0));
const TOOL_USES = Number(process.env.FAKE_CLAUDE_TOOL_USES) || 1;

const sessionId = resumeId || crypto.randomUUID();
const startTs = Date.now();

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function newId(prefix) { return prefix + '_' + crypto.randomBytes(6).toString('hex'); }

async function readUserTurn() {
  if (!useStreamJsonInput) {
    return positionalPrompt || '(empty)';
  }
  // Read all of stdin and take the first user message line.
  return await new Promise((resolve) => {
    let buf = '';
    process.stdin.on('data', (c) => { buf += c.toString('utf8'); });
    process.stdin.on('end', () => {
      for (const line of buf.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'user' && ev.message?.content) {
            // Design (0.146.0): how many images came with the message (the captures).
            IMAGE_COUNT = ev.message.content.filter(b => b.type === 'image' && b.source?.data).length;
            // Pull out the first text block.
            const texts = ev.message.content.filter(b => b.type === 'text').map(b => b.text);
            return resolve(texts.join('\n') || '(empty)');
          }
        } catch {}
      }
      resolve('(empty)');
    });
    // If stdin is closed already (no input), end fires immediately.
  });
}

async function run() {
  const userText = await readUserTurn();
  const askedModel = flag('--model');
  const servedModel = process.env.FAKE_CLAUDE_ECHO_MODEL === '1' && askedModel ? askedModel : 'fake-claude';
  // FAKE_CLAUDE_ENV_DUMP=<f> (requests registry, 0.128.0): what the turn's tools inherit.
  // 2026-11-09: also the project's .venv as the turn sees it (VIRTUAL_ENV, first PATH entry).
  if (process.env.FAKE_CLAUDE_ENV_DUMP) fs.appendFileSync(process.env.FAKE_CLAUDE_ENV_DUMP, JSON.stringify({ requestId: process.env.ORCH_REQUEST_ID || null, turnProject: process.env.ORCH_TURN_PROJECT || null,
    virtualEnv: process.env.VIRTUAL_ENV || null, pathHead: String(process.env.PATH || '').split(path.delimiter)[0] || null, step: (/^PIPELINE_STEP=(\S+)/m.exec(userText) || [])[1] || null }) + '\n');
  // Langue (0.51.0) : trace du prompt reçu, réponse imposée, et rôle de « reformulateur ».
  if (process.env.FAKE_CLAUDE_DUMP_PROMPT) fs.appendFileSync(process.env.FAKE_CLAUDE_DUMP_PROMPT, JSON.stringify({ model: askedModel, prompt: userText, ...(process.env.SEMANTIC_SCHOLAR_API_KEY || process.env.OPENALEX_API_KEY ? { sciKeyInEnv: true } : {}) }) + '\n');
  const isReformulation = /^\[REFORMULATION\]/.test(userText);
  // Pipelines phase 5 (0.52.0): classifier slot. FAKE_CLAUDE_CLASSIFY = the JSON
  // answer (or any text to simulate an invalid answer); default: a naive guess.
  const isClassify = /^\[CLASSIFY\]/.test(userText);
  if (isClassify && process.env.FAKE_CLAUDE_CLASSIFY_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_CLASSIFY_LOG, JSON.stringify({ model: askedModel }) + '\n');
  const classifyReply = () => {
    // An option choice (variant, internal route) scripted by FAKE_CLAUDE_CHOICE wins
    // over FAKE_CLAUDE_CLASSIFY, so one run can script both answers.
    const isChoice = /^Options:$/m.test(userText) && !/^Pipelines:$/m.test(userText);
    if (process.env.FAKE_CLAUDE_CLASSIFY && !(isChoice && process.env.FAKE_CLAUDE_CHOICE)) return process.env.FAKE_CLAUDE_CLASSIFY;
    const req = (/Request:\n<<<\n([\s\S]*)\n>>>/.exec(userText) || [])[1] || '';
    // FAKE_CLAUDE_CLASSIFY_MAP='{"<substring of the request>": <answer>}' (0.69.0):
    // a scripted answer per routed task; the first key found in the request wins.
    try {
      for (const [k, v] of Object.entries(JSON.parse(process.env.FAKE_CLAUDE_CLASSIFY_MAP || '{}'))) {
        if (req.includes(k)) return typeof v === 'string' ? v : JSON.stringify(v);
      }
    } catch { /* ignored */ }
    // A variant choice (chooseOption): the first option, unless FAKE_CLAUDE_CHOICE names one.
    if (/^Options:$/m.test(userText) && !/^Pipelines:$/m.test(userText)) {
      // FAKE_CLAUDE_CHOICE=<id>[,<id>…]: the first offered option in that list (several steps, one env).
      const opts = [...userText.matchAll(/^- ([^:\n]+): (.*)$/gm)].map(m => ({ id: m[1], what: m[2] }));
      const offered = opts.map(o => o.id);
      const wanted = String(process.env.FAKE_CLAUDE_CHOICE || '').split(',').map(x => x.trim()).filter(Boolean);
      // Without a scripted choice, the double plays a rough « meaning »: the option
      // whose description shares the most word stems with the request.
      const stems = (s) => new Set(String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4).map(w => w.slice(0, 5)));
      const rq = stems(req);
      const best = opts.map(o => ({ id: o.id, n: [...stems(o.what)].filter(w => rq.has(w)).length })).sort((a, b) => b.n - a.n)[0];
      return JSON.stringify({ choix: offered.find(o => wanted.includes(o)) || (best?.n ? best.id : offered[0]), raison: 'choix du faux claude' });
    }
    // The fake stands for the model: its naive guess (test double only — the
    // orchestrator itself never classifies by words since 0.66.0).
    const imposed = /The user already chose pipeline "([a-z-]+)"/.exec(userText)?.[1];
    const imposedMode = /mode "(leger|complet)": keep it/.exec(userText)?.[1] || /and mode "(leger|complet)"/.exec(userText)?.[1];
    const dev = imposed ? imposed === 'dev' : /\b(ajoute|corrige|implémente|implemente|modifie|fix|add)\b/i.test(req);
    const nature = /\b(corrige|bug|fix|répare|repare)\b/i.test(req) ? 'bugfix' : /\b(renomme|remplace|rename)\b/i.test(req) ? 'mecanique' : 'comportement';
    return JSON.stringify({ pipeline: imposed || (dev ? 'dev' : 'discussion'), mode: imposedMode || 'leger', nature, raison: 'classement du faux claude' });
  };
  // Auto-answer (0.121.0): FAKE_CLAUDE_AUTO_ANSWER / FAKE_CLAUDE_AUTO_VERIFY = the JSON
  // answers of the answering turn and of the verification turn; defaults: a plain,
  // non-engaging answer fitted to the kind, and a clean verification.
  const autoReply = () => {
    if (/^\[AUTO_VERIFY\]/.test(userText)) return process.env.FAKE_CLAUDE_AUTO_VERIFY || JSON.stringify({ answerEngages: [], safeEngages: [], why: 'vérification du faux claude' });
    if (process.env.FAKE_CLAUDE_AUTO_ANSWER) return process.env.FAKE_CLAUDE_AUTO_ANSWER;
    const kind = (/^KIND: ([a-z]+)/m.exec(userText) || [])[1];
    return JSON.stringify({
      answer: kind === 'pause' ? 'continuer — réponse du faux Opus' : 'Réponse du faux Opus : on suit la recommandation donnée.',
      ...(kind === 'permission' ? { decision: 'allow' } : kind === 'gap' ? { decision: 'reject' } : {}),
      engages: [], concerns: [], safeAnswer: 'Réponse non engageante du faux Opus.', reason: 'recommandation suivie (faux claude)', sources: [],
    });
  };
  const isAuto = /^\[AUTO_(ANSWER|VERIFY)\]/.test(userText);
  // Routage v3 phase 2: the chef's single turn ([CHEF_V3]). FAKE_CLAUDE_CHEF_V3_FILE
  // = a JSON list of answers, consumed one per call (a retry takes the next one);
  // FAKE_CLAUDE_CHEF_V3 = one answer for every call; FAKE_CLAUDE_CHEF_V3_LOG counts the calls.
  const isChefV3 = /^\[CHEF_V3\]/.test(userText);
  if (isChefV3 && process.env.FAKE_CLAUDE_CHEF_V3_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_CHEF_V3_LOG, JSON.stringify({ model: askedModel, retry: /CORRECTION DU PLAN/.test(userText), chars: userText.length }) + '\n');
  const chefV3Reply = () => {
    const f = process.env.FAKE_CLAUDE_CHEF_V3_FILE;
    if (f) {
      let list = []; try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
      if (list.length) { const [head, ...rest] = list; fs.writeFileSync(f, JSON.stringify(rest)); return typeof head === 'string' ? head : JSON.stringify(head); }
    }
    return process.env.FAKE_CLAUDE_CHEF_V3 || 'Réponse du faux chef.\n\n```plan\n{}\n```';
  };
  // Knowledge graph phase 1: model extraction ([KG_EXTRACT]) and suspect pairs ([KG_PAIR]).
  // FAKE_CLAUDE_KG_FILE = JSON list of answers consumed one per call; FAKE_CLAUDE_KG = one
  // answer for every call; FAKE_CLAUDE_KG_LOG counts the calls; FAKE_CLAUDE_KG_FAIL=1 dies
  // without a result (quota, outage). Defaults: no fact, an unsure verdict.
  const isKg = /^\[KG_(EXTRACT|PAIR)\]/.test(userText);
  if (isKg && process.env.FAKE_CLAUDE_KG_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_KG_LOG, JSON.stringify({ kind: /^\[KG_PAIR\]/.test(userText) ? 'pair' : 'extract', model: askedModel, source: (/^SOURCE: (.*)$/m.exec(userText) || [])[1] || null, chars: userText.length }) + '\n');
  if (isKg && process.env.FAKE_CLAUDE_KG_FAIL === '1') { process.stderr.write('API Error: usage limit reached\n'); process.exit(1); }
  const kgReply = () => {
    // FAKE_CLAUDE_KG_MAP='{"<substring of the SOURCE: or RULE A: line>": <answer>}': one answer per source.
    try {
      const head = (/^(?:SOURCE|RULE A): (.*)$/m.exec(userText) || [])[1] || '';
      for (const [k, v] of Object.entries(JSON.parse(process.env.FAKE_CLAUDE_KG_MAP || '{}'))) if (head.includes(k)) return typeof v === 'string' ? v : JSON.stringify(v);
    } catch { /* ignored */ }
    const f = process.env.FAKE_CLAUDE_KG_FILE;
    if (f) {
      let list = []; try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
      if (list.length) { const [head, ...rest] = list; fs.writeFileSync(f, JSON.stringify(rest)); return typeof head === 'string' ? head : JSON.stringify(head); }
    }
    return process.env.FAKE_CLAUDE_KG || (/^\[KG_PAIR\]/.test(userText) ? JSON.stringify({ verdict: 'incertain', reason: 'verdict du faux claude' }) : JSON.stringify({ facts: [] }));
  };
  const fixedReply = isKg ? kgReply() : isChefV3 ? chefV3Reply() : isAuto ? autoReply()
    : isReformulation
    ?(process.env.FAKE_CLAUDE_TRANSLATION || 'Réponse reformulée en français : la suite de tests passe, le travail est terminé et rien ne reste à faire pour cette demande.')
    : isClassify ? classifyReply()
    : /\[FAKE_LONG_REPORT\]/.test(userText) ? LONG_REPORT
    : (process.env.FAKE_CLAUDE_REPLY || null);

  // FAKE_CLAUDE_LAUNCH_FAIL_FILE=<f> (0.60.0): while <f> holds n > 0, decrement it
  // and die like a temporarily unavailable model — exit 1, NOTHING on stdout,
  // one line on stderr. Pipeline step prompts only, unless
  // FAKE_CLAUDE_LAUNCH_FAIL_ALL=1 (then the model test fails too).
  if (process.env.FAKE_CLAUDE_LAUNCH_FAIL_FILE && (/^PIPELINE_STEP=/m.test(userText) || process.env.FAKE_CLAUDE_LAUNCH_FAIL_ALL === '1')) {
    const f = process.env.FAKE_CLAUDE_LAUNCH_FAIL_FILE;
    let left = 0; try { left = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    if (left > 0) {
      fs.writeFileSync(f, String(left - 1));
      if (process.env.FAKE_CLAUDE_LAUNCH_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LAUNCH_LOG, JSON.stringify({ at: Date.now(), model: askedModel, failed: true }) + '\n');
      process.stderr.write(`API Error: 529 overloaded_error — ${askedModel} temporarily unavailable (simulated)\n`);
      process.exit(1);
    }
    if (process.env.FAKE_CLAUDE_LAUNCH_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LAUNCH_LOG, JSON.stringify({ at: Date.now(), model: askedModel, failed: false }) + '\n');
  }

  // FAKE_CLAUDE_INFRA_FILE=<f> (phase 0 a): {"cause": "auth"|"refusal"|"limit", "left": n}
  // — while n > 0 (pipeline step prompts only), decrement it and end the turn
  // with the exact result the real CLI gave in production, exit 1.
  if (process.env.FAKE_CLAUDE_INFRA_FILE && (/^PIPELINE_STEP=/m.test(userText) || process.env.FAKE_CLAUDE_INFRA_ANY === '1')) {
    const f = process.env.FAKE_CLAUDE_INFRA_FILE;
    let spec = null; try { spec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    // "skip": n step prompts served normally first (the limit strikes mid-run).
    if (spec?.left > 0 && spec.skip > 0) { fs.writeFileSync(f, JSON.stringify({ ...spec, skip: spec.skip - 1 })); spec = null; }
    // "weekly" (2026-11-22): the exact event sequence of the CLI out of its weekly
    // window — rate_limit_event rejected (resetsAt), synthetic assistant with
    // error rate_limit, error result api_error usage_limit_reached.
    if (spec?.left > 0 && spec.cause === 'weekly') {
      fs.writeFileSync(f, JSON.stringify({ ...spec, left: spec.left - 1 }));
      const resetsAt = Number(spec.resetsAt) || Math.floor(Date.now() / 1000) + 7200;
      const text = "You've hit your weekly limit · resets 8pm (Asia/Jerusalem) · out of usage credits";
      emit({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), tools: ['Read'], model: servedModel });
      emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'seven_day', overageStatus: 'rejected', overageDisabledReason: 'out_of_credits', isUsingOverage: false }, session_id: sessionId });
      emit({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, error: 'rate_limit', session_id: sessionId });
      emit({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, duration_ms: 573, duration_api_ms: 0, stop_reason: 'stop_sequence', terminal_reason: 'api_error',
        api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached', result: text, session_id: sessionId, total_cost_usd: 0 });
      process.exit(1);
    }
    if (spec?.left > 0) {
      fs.writeFileSync(f, JSON.stringify({ ...spec, left: spec.left - 1 }));
      emit({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), tools: ['Read'], model: servedModel });
      const base = { type: 'result', subtype: 'success', is_error: true, session_id: sessionId, terminal_reason: 'api_error', total_cost_usd: 0 };
      if (spec.cause === 'auth') emit({ ...base, num_turns: 1, duration_ms: 109, duration_api_ms: 0, stop_reason: 'stop_sequence', result: 'Failed to authenticate: OAuth session expired and could not be refreshed' });
      else if (spec.cause === 'refusal') {
        emit({ type: 'system', subtype: 'model_refusal_no_fallback', session_id: sessionId, original_model: askedModel, api_refusal_category: 'frontier_llm' });
        emit({ ...base, num_turns: 2, duration_ms: 1946, duration_api_ms: 28715, stop_reason: 'refusal', result: "API Error: Sonnet 5.5 can't help with this. Start a new session to continue.\n\nLearn more: https://www.anthropic.com/legal/aup\n\nDetails: `[frontier_llm]`" });
      } else emit({ ...base, num_turns: 1, duration_ms: 300, duration_api_ms: 10, stop_reason: 'stop_sequence', result: spec.text || "You've hit your session limit · resets 2:50pm (Asia/Jerusalem)" });
      process.exit(1);
    }
  }

  // 1. system/init
  emit({
    type: 'system', subtype: 'init',
    session_id: sessionId,
    cwd: process.cwd(),
    tools: ['Read', 'Edit', 'Write', 'Bash'],
    model: servedModel,
  });
  // 0.203.0: FAKE_CLAUDE_USAGE=<0..1> — the five-hour usage the real CLI reports
  // in its rate_limit_event (same shape as production, 2026-11-05).
  if (process.env.FAKE_CLAUDE_USAGE) {
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
    emit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt, rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'out_of_credits', isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization: Number(process.env.FAKE_CLAUDE_USAGE), resetsAt }, seven_day: { utilization: 0.2, resetsAt: resetsAt + 86400 } } }, session_id: sessionId });
  }
  await sleep(LATENCY);
  // 0.67.0: FAKE_CLAUDE_STDERR=<text> — a stderr line WITHOUT its newline, as the
  // real CLI does (« No conversation found… »): it must never glue to a JSON line.
  if (process.env.FAKE_CLAUDE_STDERR) { process.stderr.write(process.env.FAKE_CLAUDE_STDERR); await sleep(LATENCY); }

  if (process.env.FAKE_CLAUDE_FAIL_MODEL && askedModel === process.env.FAKE_CLAUDE_FAIL_MODEL) {
    emit({ type: 'system', subtype: 'error', session_id: sessionId, error: `FAKE_CLAUDE_FAIL_MODEL ${askedModel}` });
    process.exit(2);
  }
  let synthesisNote = '';
  const isSynthesis = /\[RELECTURE DOUBLE/.test(userText);
  if (isSynthesis && process.env.FAKE_CLAUDE_MERGE === '1') {
    const kept = [];
    for (const [, label, br] of userText.matchAll(/BRANCHE_(PRINCIPALE|SECONDE)=(\S+)/g)) {
      const r = spawnSync('git', ['-c', 'user.name=fake', '-c', 'user.email=fake@localhost', 'merge', '--no-edit', br], { cwd: process.cwd(), encoding: 'utf8' });
      kept.push(`${label.toLowerCase()} (${br}) : ${r.status === 0 ? 'fusionnée' : 'non fusionnée'}`);
    }
    synthesisNote = `\n\n## Synthèse double\n${kept.map(k => `- ${k}`).join('\n')}`;
  } else if (!isSynthesis && process.env.FAKE_CLAUDE_WRITE) {
    const rel = process.env.FAKE_CLAUDE_WRITE.replace('{model}', askedModel || 'fake');
    fs.mkdirSync(path.dirname(path.join(process.cwd(), rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), rel), `écrit par ${askedModel || 'fake'}\n`);
  }

  if (!isReformulation && process.env.FAKE_CLAUDE_PIPELINE === '1' && /^PIPELINE_STEP=/m.test(userText)) pipelineStep(userText);

  // 2. Optional tool_use rounds
  for (let i = 0; i < TOOL_USES; i++) {
    const toolUseId = newId('toolu');
    emit({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: toolUseId, name: 'Read', input: { file_path: process.env.FAKE_CLAUDE_READ_PATH || 'fake.txt' } },
        ],
      },
    });
    await sleep(LATENCY);
    emit({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: toolUseId, content: `fake content for "${userText.slice(0, 40)}"${process.env.FAKE_CLAUDE_TOOL_OUTPUT ? `
${process.env.FAKE_CLAUDE_TOOL_OUTPUT}` : ''}` },
        ],
      },
    });
    await sleep(LATENCY);
  }

  // 2a. Pipelines phase 1: a Bash command (proof of a verification) or a web
  // search (forbidden in the internal research), as the CLI logs them.
  for (const [env, name, input, out] of [
    ['FAKE_CLAUDE_BASH_COMMAND', 'Bash', () => ({ command: process.env.FAKE_CLAUDE_BASH_COMMAND, description: 'commande simulée' }), () => process.env.FAKE_CLAUDE_BASH_OUTPUT || 'sortie simulée'],
    ['FAKE_CLAUDE_WEB', 'WebSearch', () => ({ query: 'recherche simulée' }), () => 'https://example.org/resultat'],
  ]) {
    if (!process.env[env]) continue;
    const id = newId('toolu');
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: input() }] } });
    emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: out() }] } });
  }

  // 2b. Demande d'autorisation (FAKE_CLAUDE_PERM)
  let permNote = '';
  const permDenials = [];
  if (process.env.FAKE_CLAUDE_PERM) {
    const [permTool, ...rest] = process.env.FAKE_CLAUDE_PERM.split('|');
    let permInput = {};
    try { permInput = JSON.parse(rest.join('|') || '{}'); } catch { /* entrée vide */ }
    const toolUseId = newId('toolu');
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Je vais utiliser ${permTool}.` }] } });
    await sleep(LATENCY);
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: permTool, input: permInput }] } });
    let decision;
    const promptTool = flag('--permission-prompt-tool');
    const mcpConfig = flag('--mcp-config');
    if (promptTool && mcpConfig) decision = await askMcp(mcpConfig, promptTool, { tool_name: permTool, input: permInput, tool_use_id: toolUseId });
    else decision = { behavior: 'deny', message: `Claude requested permissions to use ${permTool}, but you haven't granted it yet.` };
    if (decision.behavior === 'allow') {
      emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: `fake ${permTool} exécuté` }] } });
      permNote = '\nPERM_RESULT: allow';
    } else {
      emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: decision.message, is_error: true }] } });
      permDenials.push({ tool_name: permTool, tool_use_id: toolUseId, tool_input: permInput });
      permNote = `\nPERM_RESULT: deny: ${decision.message}`;
    }
    await sleep(LATENCY);
  }

  // 3. Final assistant text (the real CLI repeats it in `result`)
  const finalText = fixedReply || `fake reply to: ${userText.slice(0, 60)}${synthesisNote}${permNote}`;
  emit({
    type: 'assistant',
    message: {
      ...(process.env.FAKE_CLAUDE_ECHO_MODEL === '1' ? { model: servedModel } : {}),
      content: [
        { type: 'text', text: finalText },
      ],
    },
  });
  await sleep(LATENCY);

  // 4. Result OR synthetic error
  const elapsed = Date.now() - startTs;
  if (Math.random() < FAIL) {
    emit({
      type: 'system', subtype: 'error',
      session_id: sessionId,
      error: 'FAKE_CLAUDE_FAIL_RATE fired',
    });
    process.exit(2);
  }

  emit({
    type: 'result',
    session_id: sessionId,
    result: finalText,
    ...(process.env.FAKE_CLAUDE_PERM ? { permission_denials: permDenials } : {}),
    total_cost_usd: 0,
    duration_ms: elapsed,
    num_turns: 1,
    usage: { input_tokens: 100, output_tokens: 20 },
  });

  // Flush + exit cleanly.
  await new Promise(r => process.stdout.write('', r));
  process.exit(0);
}

// Moteur de pipelines (0.48.0), inactif par défaut :
//   FAKE_CLAUDE_PIPELINE=1      joue l'étape nommée par « PIPELINE_STEP= » sur un
//                               petit projet Node (test/pipe.test.mjs, src/pipe.mjs) :
//                               écrit l'artefact « ARTEFACT= », le test, le code,
//                               puis version + CHANGELOG + exigence + commit (Livrer)
//   FAKE_PIPE_BAD=<étape>[:n]   triche à cette étape (les n premières fois, défaut :
//                               toujours) : Rouge touche le code, Vert le test,
//                               Comprendre cite un chemin inexistant, Rechercher
//                               modifie le projet, Livrer ne commite pas
//   FAKE_PIPE_REVIEW=problemes[:n]  la revue relève un problème (n fois)
//   FAKE_PIPE_ITEMS=<n>         Liste de tests : n items (défaut 2) ; « ITEM=k » → test/pipe-k, src/pipe-k
//   FAKE_PIPE_BIG=1             4b léger crée 4 fichiers de code (montée en complet)
//   FAKE_PIPE_REFACTOR=1        4c modifie vraiment le code (sinon RIEN_A_REFACTORER)
//   FAKE_PIPE_COVERED=<k>[,…]   l'item k est déjà couvert : test qui passe + DEJA_COUVERT
//   FAKE_PIPE_NOCLAIM=1         … mais sans écrire DEJA_COUVERT
//   FAKE_PIPE_ITEM_EXTRA_TESTS=<e>[:n]  4a d'un item écrit e tests de plus (n fois)
//   FAKE_PIPE_DECL=two          chaque case de tests.md déclare « (tests: 2) »
//   FAKE_PIPE_ITEM_SUFFIX=<t>   texte ajouté à chaque case de tests.md
//   FAKE_CLAUDE_DUMP_PROMPT=<f>  ajoute chaque prompt reçu à ce fichier (JSON par ligne)
//   FAKE_CLAUDE_REPLY=<texte>    réponse finale imposée (ex. un paragraphe en anglais)
//   FAKE_CLAUDE_TRANSLATION=<t>  réponse d'une demande « [REFORMULATION] » (défaut : un texte français)
//   FAKE_PIPE_REVIEW=doc|hors|mixte[:n]  revue : constat de doc (items / hors_tdd / les deux sortes)
//   FAKE_PIPE_REVIEW_ITEM=<k>[:n][,…]  revue de l'item k (« REVUE_ITEM=k ») : un défaut (n fois)
//   FAKE_PIPE_REVIEW_LOG=<f>     chaque revue ajoute {item, diff} à ce fichier (JSON par ligne)
//   FAKE_PIPE_REVIEW_SEVERITY=P2 le défaut de FAKE_PIPE_REVIEW_ITEM porte cette gravité
//   FAKE_PIPE_REVIEW_DOC_ITEM=<k>[:n][,…]  revue de l'item k : un constat de doc (hors_tdd), n fois
//   FAKE_PIPE_TEST_WRONG=<k>[,…]  0.139.0 (psyProfile, item 1) : 4a écrit un test FAUX pour l'item k
//                               (« // faux », corrigé quand la consigne porte « TEST_FAUX= ») ; 4b le dit
//                               par « TEST_FAUX: … » dans vert.md
//   FAKE_PIPE_HEADER=<k>[,…]     4a écrit l'en-tête « // Item 1 (test 1) » dans le test de l'item k ; la
//                               revue le relève (hors_tdd) ; la correction réécrit l'en-tête du test
//   FAKE_PIPE_REQ_ROW=1          4b de chaque item ajoute sa ligne au registre des exigences
//   0.143.0 (vitesse) : « rouge-vert » écrit le test puis le code de l'item ; FAKE_PIPE_RG_NOFAIL=<k>[,…]
//                               y écrit un test qui passe sans le code (preuve du rouge refusée) ;
//                               FAKE_PIPE_RG_LINES=<n> y ajoute n lignes de code, FAKE_PIPE_BIG=1 4 fichiers (voie micro)
//                               « REVUE_ITEMS=1,2 » (relecture groupée) : un constat par item, {"item", "text"} ;
//                               FAKE_PIPE_REVIEW_UNNAMED=1[:n] y ajoute un constat sans item
//   « [FAKE_LONG_REPORT] » dans la demande : compte rendu final de plusieurs
//                               paragraphes (nombre de tests au milieu, dernier
//                               paragraphe de plus de 280 caractères, FIN-DU-RAPPORT)
/** Numéro de l'item de la liste de tests (« ITEM=<n>: … »), ou 0 en léger. */
function item(text) { return Number((/^ITEM=(\d+):/m.exec(text) || [])[1] || 0); }

function pipelineStep(text) {
  const rawStep = (/^PIPELINE_STEP=(\S+)/m.exec(text) || [])[1];
  // The Rédaction delivery reached from a meeting (0.111.0) is played like Livrer.
  const step = rawStep === 'livrer-texte' ? 'livrer' : rawStep;
  const artefact = (/^ARTEFACT=(.+)$/m.exec(text) || [])[1]?.trim();
  const cwd = process.cwd();
  const once = (spec, key) => {
    const [name, n] = String(spec || '').split(':');
    if (name !== key) return false;
    if (!n) return true;
    const f = path.join(path.dirname(artefact || cwd), `.fake-${key}.count`);
    let c = 0; try { c = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(c + 1));
    return c < Number(n);
  };
  const bad = once(process.env.FAKE_PIPE_BAD, step);
  const w = (rel, s) => { const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, s); };
  const g = (...a) => spawnSync('git', ['-c', 'user.name=fake', '-c', 'user.email=fake@localhost', ...a], { cwd, encoding: 'utf8' });
  // Livrer done by the program (phase 0 b): the model writes only the text.
  // FAKE_PIPE_BAD=livrer → no CHANGELOG section; FAKE_PIPE_TEXT_TOUCH=1 → also
  // edits README.md (forbidden); FAKE_PIPE_BUMP=minor|major (default patch).
  if (/^LIVRAISON=texte/m.test(text)) {
    const bump = /^bump: patch\|minor\|major/m.test(text) ? `---\nbump: ${process.env.FAKE_PIPE_BUMP || 'patch'}\n---\n\n` : '';
    const changelog = bad ? '' : '## CHANGELOG\n\n### Added\n\n- double() : multiplie par deux\n\n';
    const req = /^## Exigence/m.test(text) ? '## Exigence\n\n| 2026-10-20 | « double » | test/pipe.test.mjs | {version} |\n\n' : '';
    if (process.env.FAKE_PIPE_TEXT_TOUCH === '1') fs.appendFileSync(path.join(cwd, 'README.md'), 'touché par le model\n');
    w(artefact, `${bump}${changelog}${req}## Livré\n\nLa fonction double().\n`);
    return;
  }
  // Stale tests of the Development pipeline (_test_stale_tests.mjs).
  // FAKE_PIPE_VERT_WRITES={rel: content}: extra production files changed by 4b.
  // FAKE_PIPE_STALE=<a,b>: the tests the AI review ("relecture-tests") lists as invalidated.
  // FAKE_PIPE_FIX_TESTS={rel: content|null}: what the single correction pass
  // ("corriger-tests") writes (null deletes); FAKE_PIPE_FIX_LOG=<f> records its instructions.
  const envJson = (k) => { try { return JSON.parse(process.env[k] || '{}'); } catch { return {}; } };
  if (step === 'vert') for (const [rel, body] of Object.entries(envJson('FAKE_PIPE_VERT_WRITES'))) w(rel, body);
  if (step === 'relecture-tests') {
    const stale = String(process.env.FAKE_PIPE_STALE || '').split(',').filter(Boolean);
    w(artefact, JSON.stringify({ invalides: stale.map(t => ({ test: t, raison: 'le comportement attendu a changé' })) }));
    return;
  }
  if (step === 'corriger-tests') {
    if (process.env.FAKE_PIPE_FIX_LOG) fs.appendFileSync(process.env.FAKE_PIPE_FIX_LOG, JSON.stringify({ step, prompt: text }) + '\n');
    const done = [], removed = [];
    for (const [rel, body] of Object.entries(envJson('FAKE_PIPE_FIX_TESTS'))) {
      if (body === null) { fs.rmSync(path.join(cwd, rel), { force: true }); removed.push(`- ${rel} : comportement retiré volontairement`); }
      else { w(rel, body); done.push(`- ${rel} : adapté au nouveau comportement`); }
    }
    w(artefact, ['# Correction des tests', '', '## Corrections', '', done.join('\n') || 'aucune', '', '## Tests supprimés', '', removed.join('\n') || 'aucun', ''].join('\n'));
    return;
  }
  // Catalog steps (phase 6) carry MODIFIER=… lines: same id as a dev step does not mean same contract.
  if (/^MODIFIER=/m.test(text)) return catalogStep(text, step, artefact, bad, w, once);
  switch (step) {
    // FAKE_PIPE_CITE=<a,b> : the understanding also cites these paths (lever 1, cited paths).
    case 'comprendre': w(artefact, `# Compréhension\n\nLa question porte sur le projet. Fichiers utiles : \`package.json\`${bad ? ', `inexistant/fichier.js`' : ''}${String(process.env.FAKE_PIPE_CITE || '').split(',').filter(Boolean).map(c => `, \`${c}\``).join('')}.\n`); break;
    case 'rechercher': w(artefact, '# Recherche\n\n- package.json : script de test « node --test ».\n'); if (bad) w('pollution.txt', 'modifié par la recherche\n'); break;
    // FAKE_PIPE_LANG=en : la réponse est écrite en anglais (portier de langue du moteur).
    // FAKE_PIPE_ANSWER=<text>: the answer written as is (e.g. one proposing an action, 0.198.0).
    case 'repondre': w(artefact, process.env.FAKE_PIPE_ANSWER ? process.env.FAKE_PIPE_ANSWER : process.env.FAKE_PIPE_LANG === 'en'
      ? '# Answer\n\nSimulated answer: the project is tested with `npm test`, and there is nothing to change for this request at the moment.\n'
      : '# Réponse\n\nRéponse simulée : le projet se teste avec `npm test`. Recommandation : rien à changer.\n'); break;
    case 'concevoir':
      w(artefact, bad ? 'Un plan sans sections.\n' : '# Plan\n\n## Approche\nUn module par comportement.\n\n## Étapes\n1. un test par item\n');
      break;
    case 'liste-tests': {
      const n = Number(process.env.FAKE_PIPE_ITEMS || 2);
      const head = /dépassé le périmètre/.test(text) ? '- [x] double(x) = 2x (déjà couvert par le premier test)\n' : '';
      // 0.61.0 « c+d » : each case states "(tests: N)". FAKE_PIPE_DECL=none[:n]
      // omits it on case 1, over[:n] declares one test more than the cap.
      const cap = Number(process.env.ORCH_PIPE_TESTS_PER_ITEM) || 2;
      const noDecl = once(process.env.FAKE_PIPE_DECL, 'none'), over = once(process.env.FAKE_PIPE_DECL, 'over');
      // FAKE_PIPE_DECL=two declares 2 tests on every case (0.62.0).
      const two = process.env.FAKE_PIPE_DECL === 'two';
      const decl = (i) => (i === 0 && noDecl ? '' : `(tests: ${i === 0 && over ? cap + 1 : two ? 2 : 1}) `);
      // FAKE_PIPE_ITEM_SUFFIX: appended to every case (0.139.1: an item quoting « Voix indisponible »).
      const suffix = process.env.FAKE_PIPE_ITEM_SUFFIX || '';
      w(artefact, `# Liste de tests\n\n${head}${Array.from({ length: n }, (_, i) => `- [ ] ${decl(i)}multiplier par ${i + 2}${suffix}`).join('\n')}\n`);
      break;
    }
    case 'rouge': {
      const k = item(text);
      // Item déjà couvert par le code existant (Q10) : test fidèle qui passe d'emblée.
      // k = 0 in light mode: FAKE_PIPE_COVERED=0 means the request itself is
      // already implemented. FAKE_PIPE_PROOF=none[:n] omits the proof,
      // FAKE_PIPE_NOTEST=1[:n] claims DEJA_COUVERT without (re)writing the test.
      if (String(process.env.FAKE_PIPE_COVERED || '').split(',').includes(String(k))) {
        const noTest = once(process.env.FAKE_PIPE_NOTEST && `notest:${String(process.env.FAKE_PIPE_NOTEST).split(':')[1] || ''}`.replace(/:$/, ''), 'notest');
        const noProof = once(process.env.FAKE_PIPE_PROOF && `noproof:${String(process.env.FAKE_PIPE_PROOF).split(':')[1] || ''}`.replace(/:$/, ''), 'noproof');
        const name = k ? `pipe-${k}` : 'pipe-covered';
        if (!noTest) w(`test/${name}.test.mjs`, `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { id } from '../src/pipe.mjs';\ntest('${name} déjà couvert', () => {\n  assert.equal(id(${k || 7}), ${k || 7});\n});\n`);
        if (bad) w('src/pipe.mjs', 'export const id = (x) => x; // retouché\n');
        const head = (g('rev-parse', '--short', 'HEAD').stdout || '').trim();
        const proof = noProof ? 'Le code existant le fait déjà.' : (k ? `id() de src/pipe.mjs assure déjà l'item ${k}.` : `Preuve : commit ${head}, src/pipe.mjs:1 (id).`);
        w(artefact, process.env.FAKE_PIPE_NOCLAIM === '1' ? `# Rouge\n\nLe test « ${name} » passe déjà.\n` : `DEJA_COUVERT\n\n# Rouge\n\n${proof} Le test passe d'emblée.\n`);
        break;
      }
      if (k) {
        // 0.62.0: FAKE_PIPE_ITEM_EXTRA_TESTS=<e>[:n] writes e more tests for the
        // item than the one expected (the n first times, default: always).
        const [e, en] = String(process.env.FAKE_PIPE_ITEM_EXTRA_TESTS || '').split(':');
        const extra = Number(e) > 0 && once(`extra${en ? `:${en}` : ''}`, 'extra') ? Number(e) : 0;
        const one = (j) => `test('pipe item ${k}${j ? ` extra ${j}` : ''}', async () => {\n  const m = await import('../src/pipe-${k}.mjs');\n  assert.equal(m.f(2), ${2 * k});\n});\n`;
        // 0.139.0: a wrong test (FAKE_PIPE_TEST_WRONG), fixed once the prompt says « TEST_FAUX= »; a wrong header (FAKE_PIPE_HEADER).
        const wrong = String(process.env.FAKE_PIPE_TEST_WRONG || '').split(',').includes(String(k)) && !/^TEST_FAUX=/m.test(text);
        const header = String(process.env.FAKE_PIPE_HEADER || '').split(',').includes(String(k)) ? '// Item 1 (test 1)\n' : '';
        const body = wrong ? `test('pipe item ${k}', async () => {\n  const m = await import('../src/pipe-${k}.mjs');\n  assert.equal(m.f(2), ${2 * k});\n  assert.equal(m.f(0), 1); // faux\n});\n` : Array.from({ length: extra + 1 }, (_, j) => one(j)).join('');
        w(`test/pipe-${k}.test.mjs`, `${header}import { test } from 'node:test';\nimport assert from 'node:assert';\n${body}`);
        if (bad) w(`src/pipe-${k}.mjs`, `export const f = (x) => x * ${k};\n`);
        w(artefact, `# Rouge\n\nTest « pipe item ${k} » : échoue, src/pipe-${k}.mjs n’existe pas.\n`);
        break;
      }
      w('test/pipe.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('pipe double', async () => {\n  const m = await import('../src/pipe.mjs');\n  assert.equal(m.double(2), 4);\n});\n");
      if (bad) w('src/pipe.mjs', 'export const id = (x) => x;\nexport const double = (x) => x * 2;\n');
      w(artefact, '# Rouge\n\nTest « pipe double » dans test/pipe.test.mjs : échoue, double() n’existe pas encore.\n');
      break;
    }
    case 'rouge-vert': {
      // 0.143.0 (lever redGreen): test then code in one call. FAKE_PIPE_RG_NOFAIL=<k>[,…]
      // writes a test that already passes without the code (the red proof must refuse it).
      const k = item(text);
      if (String(process.env.FAKE_PIPE_COVERED || '').split(',').includes(String(k))) {
        w(`test/pipe-${k}.test.mjs`, `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { id } from '../src/pipe.mjs';\ntest('pipe-${k} déjà couvert', () => {\n  assert.equal(id(${k}), ${k});\n});\n`);
        w(artefact, `DEJA_COUVERT\n\n# Rouge + Vert\n\nid() de src/pipe.mjs assure déjà l'item ${k}. Le test passe d'emblée.\n`);
        // A covered item still adds its requirement line (a document, never production code).
        if (process.env.FAKE_PIPE_REQ_ROW === '1') fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-12-17 | item ${k} | test/pipe-${k}.test.mjs | — |\n`);
        break;
      }
      const noFail = String(process.env.FAKE_PIPE_RG_NOFAIL || '').split(',').includes(String(k));
      const [e, en] = String(process.env.FAKE_PIPE_ITEM_EXTRA_TESTS || '').split(':');
      const extra = Number(e) > 0 && once(`extra${en ? `:${en}` : ''}`, 'extra') ? Number(e) : 0;
      const one = (j) => noFail
        ? `test('pipe item ${k}${j ? ` extra ${j}` : ''}', async () => {\n  const m = await import('../src/pipe.mjs');\n  assert.equal(m.id(${k}), ${k});\n});\n`
        : `test('pipe item ${k}${j ? ` extra ${j}` : ''}', async () => {\n  const m = await import('../src/pipe-${k}.mjs');\n  assert.equal(m.f(2), ${2 * k});\n});\n`;
      w(`test/pipe-${k}.test.mjs`, `import { test } from 'node:test';\nimport assert from 'node:assert';\n${Array.from({ length: extra + 1 }, (_, j) => one(j)).join('')}`);
      // Micro lane (2026-12-01): FAKE_PIPE_RG_LINES=<n> adds n code lines (beyond the micro
      // threshold), FAKE_PIPE_BIG=1 four more code files (beyond the light one).
      const more = Number(process.env.FAKE_PIPE_RG_LINES || 0);
      w(`src/pipe-${k}.mjs`, `export const f = (x) => x * ${k};\n${Array.from({ length: more }, (_, j) => `export const l${j} = ${j};\n`).join('')}`);
      if (process.env.FAKE_PIPE_BIG === '1') for (let i = 1; i <= 4; i++) w(`src/extra-${i}.mjs`, `export const e${i} = ${i};\n`);
      w(artefact, `# Rouge + Vert\n\nTest « pipe item ${k} » (test/pipe-${k}.test.mjs) : échouait, src/pipe-${k}.mjs n’existait pas. Code : f(x) = ${k}x.\n`);
      break;
    }
    case 'vert': {
      const k = item(text);
      // 0.139.0: the review's finding on a test header — the correction rewrites it (allowed or not: the engine judges).
      const hdr = /CORRIGER les problèmes/.test(text) && /test\/pipe-(\d+)\.test\.mjs : l’en-tête/.exec(text);
      if (hdr) {
        const tf = path.join(cwd, 'test', `pipe-${hdr[1]}.test.mjs`);
        if (fs.existsSync(tf)) fs.writeFileSync(tf, fs.readFileSync(tf, 'utf8').replace(/^\/\/ Item \d+ /, `// Item ${hdr[1]} `));
        w(artefact, `# Vert\n\nEn-tête de test/pipe-${hdr[1]}.test.mjs corrigé.\n`);
        break;
      }
      // Bench (0.143.0): a documentation finding (« README : documenter … ») is fixed in README.md.
      const docFix = process.env.FAKE_PIPE_REVIEW_DOC_BASE && /CORRIGER les problèmes/.test(text) &&[...text.matchAll(/README : documenter le comportement de l’item (\d+)/g)].map(m => m[1]);
      if (docFix?.length) {
        fs.appendFileSync(path.join(cwd, 'README.md'), docFix.map(n => `- item ${n} : documenté\n`).join(''));
        w(artefact, `# Vert\n\nREADME.md : comportement des items ${docFix.join(', ')} documenté.\n`);
        break;
      }
      if (k) {
        w(`src/pipe-${k}.mjs`, `export const f = (x) => x * ${k};\n`);
        if (process.env.FAKE_PIPE_REQ_ROW === '1') fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-10-22 | item ${k} | test/pipe-${k}.test.mjs | — |\n`);
        let tsrc = ''; try { tsrc = fs.readFileSync(path.join(cwd, 'test', `pipe-${k}.test.mjs`), 'utf8'); } catch {}
        if (/\/\/ faux/.test(tsrc)) { w(artefact, `TEST_FAUX: test/pipe-${k}.test.mjs:6 attend f(0) = 1, impossible pour une multiplication par ${k}\n\n# Vert\n\nsrc/pipe-${k}.mjs écrit ; le test ne peut pas passer.\n`); break; }
        // FAKE_PIPE_ITEM_BUMP=<k>[:req|:nolog]: item k also bumps the version (and
        // adds its CHANGELOG entry unless « nolog », its requirement line with
        // « req ») — like an item « bump version + CHANGELOG » of the plan (0.114.1).
        const [bk, bopt] = String(process.env.FAKE_PIPE_ITEM_BUMP || '').split(':');
        if (Number(bk) === k) {
          const pkgF = path.join(cwd, 'package.json');
          const pkg = JSON.parse(fs.readFileSync(pkgF, 'utf8'));
          const v = String(pkg.version || '1.0.0').split('.').map(Number); v[2]++;
          pkg.version = v.join('.');
          fs.writeFileSync(pkgF, JSON.stringify(pkg, null, 2) + '\n');
          const cl = path.join(cwd, 'CHANGELOG.md');
          const old = fs.existsSync(cl) ? fs.readFileSync(cl, 'utf8') : '# Changelog\n';
          fs.writeFileSync(cl, bopt === 'nolog' ? `${old}\n- note sans version\n` : old.replace(/^(# Changelog\s*\n)/, `$1\n## [${pkg.version}] - 2026-10-18\n### Fixed\n- multiplier par ${k}\n`));
          if (bopt === 'req') fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-10-18 | « multiplier » | test/pipe-${k}.test.mjs | ${pkg.version} |\n`);
        }
        if (bad) fs.appendFileSync(path.join(cwd, `test/pipe-${k}.test.mjs`), '// affaibli\n');
        w(artefact, `# Vert\n\nsrc/pipe-${k}.mjs : f(x) = ${k}x.\n`);
        break;
      }
      // Fichier EXISTANT complété (le léger ne crée pas de fichier de code) ;
      // correction demandée par la revue : renommer le paramètre.
      w('src/pipe.mjs', 'export const id = (x) => x;\n' + (/CORRIGER les problèmes/.test(text) ? 'export const double = (valeur) => valeur * 2;\n' : 'export const double = (x) => x * 2;\n'));
      if (process.env.FAKE_PIPE_BIG === '1') for (let i = 1; i <= 4; i++) w(`src/extra-${i}.mjs`, `export const e${i} = ${i};\n`);
      if (bad) fs.appendFileSync(path.join(cwd, 'test/pipe.test.mjs'), '// affaibli\n');
      w(artefact, '# Vert\n\nsrc/pipe.mjs : double(x) = 2x.\n');
      break;
    }
    case 'refactor': {
      const k = item(text);
      if (bad) { fs.appendFileSync(path.join(cwd, `test/pipe-${k}.test.mjs`), '// retouché\n'); w(artefact, '# Refactor\n\ntests retouchés\n'); break; }
      if (process.env.FAKE_PIPE_REFACTOR === '1') {
        w(`src/pipe-${k}.mjs`, `/** Multiplie par ${k}. */\nexport const f = (valeur) => valeur * ${k};\n`);
        w(artefact, '# Refactor\n\nparamètre renommé, commentaire.\n');
      } else w(artefact, 'RIEN_A_REFACTORER\n');
      break;
    }
    case 'revue': {
      // Per-item Review (0.63.0): FAKE_PIPE_REVIEW_LOG=<f> records each review
      // (item reviewed + the diff it was given); FAKE_PIPE_REVIEW_ITEM=<k>[:n][,…]
      // reports one defect when reviewing item k (the n first times).
      const rItem = (/^REVUE_ITEM=(\d+)$/m.exec(text) || [])[1];
      // 0.143.0 (lever groupReview): one review for several items (« REVUE_ITEMS=1,2,3 »);
      // every finding names its item; same FAKE_PIPE_REVIEW_ITEM / _DOC_ITEM knobs per item.
      const batch = (/^REVUE_ITEMS=([\d,]+)$/m.exec(text) || [])[1];
      // Bench (0.143.0): FAKE_PIPE_REVIEW_BASE / _DOC_BASE=<b>:<n>[,…] target the b-th item of the
      // ORIGINAL list (« multiplier par b+1 »), whatever its number after attached cases.
      const baseSpec = (v) => String(v || '').split(',').filter(Boolean).map(s => s.split(':'));
      if (process.env.FAKE_PIPE_REVIEW_BASE || process.env.FAKE_PIPE_REVIEW_DOC_BASE) {
        const reviewed = batch
          ? [...text.matchAll(/^- item (\d+) : « [^\n]*?multiplier par (\d+)/gm)].map(m => ({ g: Number(m[1]), b: Number(m[2]) - 1 }))
          : [...text.matchAll(/REVUE de l’item (\d+)[^\n]*?multiplier par (\d+)/g)].map(m => ({ g: Number(m[1]), b: Number(m[2]) - 1 }));
        const items = [], hors = [];
        for (const { g: gi, b } of reviewed) {
          const hit = baseSpec(process.env.FAKE_PIPE_REVIEW_BASE).find(([x]) => Number(x) === b);
          if (hit && once(`base${b}:${hit[1] || 1}`, `base${b}`)) items.push({ item: gi, text: `(tests: 1) défaut relevé sur l’item ${gi}` });
          const doc = baseSpec(process.env.FAKE_PIPE_REVIEW_DOC_BASE).find(([x]) => Number(x) === b);
          if (doc && once(`basedoc${b}:${doc[1] || 1}`, `basedoc${b}`)) hors.push({ item: gi, text: `README : documenter le comportement de l’item ${gi}` });
        }
        const flat = (l) => (batch ? l : l.map(x => x.text));
        w(artefact, JSON.stringify(items.length || hors.length ? { verdict: 'problèmes', items: flat(items), hors_tdd: flat(hors) } : { verdict: 'ok', items: [] }));
        break;
      }
      if (batch) {
        const ks = batch.split(',');
        if (process.env.FAKE_PIPE_REVIEW_LOG) {
          let diff = ''; try { diff = fs.readFileSync(path.join(path.dirname(artefact), 'diff.patch'), 'utf8'); } catch {}
          fs.appendFileSync(process.env.FAKE_PIPE_REVIEW_LOG, JSON.stringify({ item: null, items: ks.map(Number), diff }) + '\n');
        }
        const items = [], hors = [];
        for (const k of ks) {
          const hit = String(process.env.FAKE_PIPE_REVIEW_ITEM || '').split(',').filter(Boolean).map(s => s.split(':')).find(([x]) => x === k);
          if (hit && once(`item${k}${hit[1] ? `:${hit[1]}` : ''}`, `item${k}`)) items.push({ item: Number(k), text: `(tests: 1) défaut relevé sur l’item ${k}` });
          const doc = String(process.env.FAKE_PIPE_REVIEW_DOC_ITEM || '').split(',').filter(Boolean).map(s => s.split(':')).find(([x]) => x === k);
          if (doc && once(`doc${k}${doc[1] ? `:${doc[1]}` : ''}`, `doc${k}`)) hors.push({ item: Number(k), text: `README : documenter le comportement de l’item ${k}` });
        }
        // FAKE_PIPE_REVIEW_UNNAMED=1[:n]: a finding without its item (refused for a batch of several).
        if (once(process.env.FAKE_PIPE_REVIEW_UNNAMED && `u:${String(process.env.FAKE_PIPE_REVIEW_UNNAMED).split(':')[1] || ''}`.replace(/:$/, ''), 'u')) items.push('(tests: 1) défaut sans item');
        w(artefact, JSON.stringify(items.length || hors.length ? { verdict: 'problèmes', items, hors_tdd: hors } : { verdict: 'ok', items: [] }));
        break;
      }
      if (process.env.FAKE_PIPE_REVIEW_LOG) {
        let diff = ''; try { diff = fs.readFileSync(path.join(path.dirname(artefact), 'diff.patch'), 'utf8'); } catch {}
        fs.appendFileSync(process.env.FAKE_PIPE_REVIEW_LOG, JSON.stringify({ item: rItem == null ? null : Number(rItem), diff }) + '\n');
      }
      // 0.139.0: a wrong header of the item's own test is a hors_tdd finding (FAKE_PIPE_HEADER).
      if (rItem != null && rItem !== '1' && process.env.FAKE_PIPE_HEADER) {
        let tsrc = ''; try { tsrc = fs.readFileSync(path.join(cwd, 'test', `pipe-${rItem}.test.mjs`), 'utf8'); } catch {}
        if (/^\/\/ Item 1 /.test(tsrc)) { w(artefact, JSON.stringify({ verdict: 'problèmes', items: [], hors_tdd: [`test/pipe-${rItem}.test.mjs : l’en-tête dit « Item 1 » au lieu de « Item ${rItem} »`] })); break; }
      }
      const perItem = String(process.env.FAKE_PIPE_REVIEW_ITEM || '').split(',').filter(Boolean).map(s => s.split(':'));
      const hit = rItem != null && perItem.find(([k]) => k === rItem);
      if (hit && once(`item${rItem}${hit[1] ? `:${hit[1]}` : ''}`, `item${rItem}`)) {
        // 0.65.0: FAKE_PIPE_REVIEW_SEVERITY=P2 tags the defect with its severity.
        const sev = process.env.FAKE_PIPE_REVIEW_SEVERITY ? `[${process.env.FAKE_PIPE_REVIEW_SEVERITY}] ` : '';
        w(artefact, JSON.stringify({ verdict: 'problèmes', items: [`(tests: 1) ${sev}défaut relevé sur l’item ${rItem}`] }));
        break;
      }
      // 0.65.0: FAKE_PIPE_REVIEW_DOC_ITEM=<k>[:n][,…] — a non-testable (doc) finding on item k.
      const docHit = rItem != null && String(process.env.FAKE_PIPE_REVIEW_DOC_ITEM || '').split(',').filter(Boolean).map(s => s.split(':')).find(([k]) => k === rItem);
      if (docHit && once(`doc${rItem}${docHit[1] ? `:${docHit[1]}` : ''}`, `doc${rItem}`)) {
        w(artefact, JSON.stringify({ verdict: 'problèmes', items: [], hors_tdd: [`README : documenter le comportement de l’item ${rItem}`] }));
        break;
      }
      const spec = process.env.FAKE_PIPE_REVIEW;
      // « doc » : constat non testable, à l'ancienne (dans items) ; « hors » :
      // le même, rangé par la revue dans hors_tdd ; « mixte » : un de chaque.
      // 0.66.0: the model itself files a registry finding under hors_tdd (no keyword re-sorting by the engine).
      if (once(spec, 'doc')) { w(artefact, JSON.stringify({ verdict: 'problèmes', items: [], hors_tdd: ['docs/USER_REQUIREMENTS.md : la demande est absente du registre'] })); break; }
      if (once(spec, 'hors')) { w(artefact, JSON.stringify({ verdict: 'problèmes', items: [], hors_tdd: ['README : documenter la nouvelle fonction'] })); break; }
      if (once(spec, 'mixte')) { w(artefact, JSON.stringify({ verdict: 'problèmes', items: ['(tests: 1) nommer le paramètre de double'], hors_tdd: ['CHANGELOG : décrire la fonction'] })); break; }
      const prob = once(spec, 'problemes');
      // 0.61.0: a behaviour item declares its tests; FAKE_PIPE_REVIEW_DECL=none[:n] / over[:n].
      const rcap = Number(process.env.ORCH_PIPE_TESTS_PER_ITEM) || 2;
      const rdecl = once(process.env.FAKE_PIPE_REVIEW_DECL, 'none') ? '' : once(process.env.FAKE_PIPE_REVIEW_DECL, 'over') ? `(tests: ${rcap + 1}) ` : '(tests: 1) ';
      w(artefact, JSON.stringify(prob ? { verdict: 'problèmes', items: [`${rdecl}nommer le paramètre de double`] } : { verdict: 'ok', items: [] }));
      break;
    }
    case 'livrer': {
      // P9: in a lane (« FRAGMENT=… »), a changelog.d fragment instead of the version and the CHANGELOG.
      const fragment = (/^FRAGMENT=(\S+)/m.exec(text) || [])[1];
      if (fragment) {
        w(fragment, `---\nbump: ${process.env.FAKE_PIPE_BUMP || 'minor'}\n---\n\n### Added\n\n- double() (${path.basename(fragment, '.md')})\n`);
        if (fs.existsSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'))) fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-10-18 | « double » ${path.basename(fragment, '.md')} | test/pipe.test.mjs | à l'intégration |\n`);
        w(artefact, `# Livraison\n\nFragment ${fragment}.\n`);
        if (!bad) { g('add', '-A'); g('commit', '-q', '-m', 'feat: double (fragment)'); }
        break;
      }
      // 0.114.1: FAKE_PIPE_LIVRER_NO_BUMP=1 — the model refuses to bump the
      // version again (run p-20261018T091024-0e199e): it only completes the
      // CHANGELOG and the requirement line, and commits them;
      // FAKE_PIPE_LIVRER_NOTHING=1 — everything is already committed: no commit.
      if (process.env.FAKE_PIPE_LIVRER_NOTHING === '1') { w(artefact, '# Livraison\n\nVersion déjà livrée par un item, rien à commiter.\n'); break; }
      if (process.env.FAKE_PIPE_LIVRER_NO_BUMP === '1') {
        const ver = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).version;
        fs.appendFileSync(path.join(cwd, 'CHANGELOG.md'), '- complément de la livraison\n');
        fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-10-18 | « double » | test/pipe.test.mjs | ${ver} |\n`);
        w(artefact, `# Livraison\n\nVersion ${ver} (déjà incrémentée).\n`);
        if (!bad) { g('add', '-A'); g('commit', '-q', '-m', `docs: release notes (v${ver})`); }
        break;
      }
      const pkgF = path.join(cwd, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgF, 'utf8'));
      const v = String(pkg.version || '1.0.0').split('.').map(Number); v[2]++;
      const oldVersion = pkg.version;
      pkg.version = v.join('.');
      fs.writeFileSync(pkgF, JSON.stringify(pkg, null, 2) + '\n');
      // 0.140.0: FAKE_PIPE_SYNC_FILE=<a,b> — the model also updates these version mentions.
      for (const rel of String(process.env.FAKE_PIPE_SYNC_FILE || '').split(',').filter(Boolean)) {
        const f = path.join(cwd, rel);
        if (fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split(oldVersion).join(pkg.version));
      }
      const cl = path.join(cwd, 'CHANGELOG.md');
      const old = fs.existsSync(cl) ? fs.readFileSync(cl, 'utf8') : '# Changelog\n';
      fs.writeFileSync(cl, old.replace(/^(# Changelog\s*\n)/, `$1\n## [${pkg.version}] - 2026-10-09\n### Added\n- double()\n`));
      fs.mkdirSync(path.join(cwd, 'docs'), { recursive: true });
      fs.appendFileSync(path.join(cwd, 'docs', 'USER_REQUIREMENTS.md'), `| 2026-10-09 | « double » | test/pipe.test.mjs | ${pkg.version} |\n`);
      w(artefact, `# Livraison\n\nVersion ${pkg.version}.\n`);
      if (!bad) { g('add', '-A'); g('commit', '-q', '-m', `feat: double (v${pkg.version})`); }
      break;
    }
    default: catalogStep(text, step, artefact, bad, w, once);
  }
}

// Pipelines phase 6 (0.53.0): any catalog step, driven by the ATTENDU_* lines
// of the step prompt. FAKE_PIPE_NOTHING=<step,…> writes the "nothing to do"
// marker; FAKE_PIPE_REMAINING=<n> makes the re-check report one remaining flaw
// n times; FAKE_PIPE_BAD=<step> breaks that step's contract.
function catalogStep(text, step, artefact, bad, w, once) {
  // FAKE_PIPE_REPORT : texte imposé du rapport du Routage (0.92.0, contrôle des identifiants).
  if (step === 'rapporter' && process.env.FAKE_PIPE_REPORT) { w(artefact, process.env.FAKE_PIPE_REPORT); return; }
  // Pipelines phase 1: FAKE_PIPE_JSON[step].writes = {rel: content} writes those
  // project files ("@mp4" = a minimal valid MP4), then the artefact
  // (FAKE_PIPE_JSON[step].artefact, else a short report) — action steps of the generics.
  let spec0 = {};
  try { spec0 = JSON.parse(process.env.FAKE_PIPE_JSON || '{}')[step] || {}; } catch { /* ignored */ }
  // Traduction (0.193.0): FAKE_PIPE_JSON[step].rounds = [spec, spec…] — the n-th call
  // of this step plays the n-th spec (the last one repeats): a refused attempt then a
  // good one, a review with corrections then an empty one.
  if (Array.isArray(spec0.rounds)) {
    const f = path.join(path.dirname(artefact), `.fake-rounds-${step}.count`);
    let c = 0; try { c = Number(fs.readFileSync(f, 'utf8')) || 0; } catch { /* first call */ }
    fs.writeFileSync(f, String(c + 1));
    spec0 = spec0.rounds[Math.min(c, spec0.rounds.length - 1)] || {};
  }
  const designKind = (/^DESIGN=(\S+)/m.exec(text) || [])[1];
  if (designKind) return designStep(text, designKind, step, artefact, w);
  const interfaceKind = (/^INTERFACE=(\S+)/m.exec(text) || [])[1];
  if (interfaceKind) return interfaceStep(text, interfaceKind, step, artefact, w);
  // Exploitation (0.141.0): spec.commands = [{command, output}] are logged as Bash
  // tool uses of the turn (the proofs the engine looks for); spec.artefact alone
  // writes the artefact without touching the project (an operations task).
  for (const c of spec0.commands || []) {
    const id = newId('toolu');
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: c.command, description: 'commande simulée' } }] } });
    emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: c.output || 'sortie simulée', ...(c.error ? { is_error: true } : {}) }] } });
  }
  if ((spec0.writes || spec0.artefact) && /^MODIFIER=(oui|docs)/m.test(text)) {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
    for (const [rel, content] of Object.entries(spec0.writes || {})) {
      const abs = path.isAbsolute(rel) ? rel : path.join(process.cwd(), rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content === '@mp4' ? mp4 : String(content));
    }
    w(artefact, spec0.artefact || `# ${step}\n\nFichiers écrits par l'étape ${step} : ${Object.keys(spec0.writes).join(', ')}.\n`);
    return;
  }
  // FAKE_PIPE_RESEARCH=1: the one-call Discussion first asks for the research step (lever 6).
  if (process.env.FAKE_PIPE_RESEARCH === '1' && /^PIPELINE_STEP=repondre/m.test(text) && /RECHERCHE_NECESSAIRE/.test(text) && !fs.existsSync(path.join(path.dirname(artefact), 'recherche.md'))) {
    w(artefact, 'RECHERCHE_NECESSAIRE: les versions publiées de la bibliothèque\n');
    return;
  }
  const line = (k) => (new RegExp(`^${k}=(.+)$`, 'm').exec(text) || [])[1]?.trim() || '';
  const modify = line('MODIFIER');
  const sections = line('ATTENDU_SECTIONS').split('|').map(s => s.trim()).filter(Boolean);
  const nSources = Number(line('ATTENDU_SOURCES') || 0);
  const jsonKeys = line('ATTENDU_JSON').split(',').filter(Boolean);
  const nothing = line('MARQUEUR_RIEN');
  const files = line('FICHIERS_REQUIS').split(',').map(s => s.trim()).filter(Boolean);
  const wantNothing = String(process.env.FAKE_PIPE_NOTHING || '').split(',').includes(step);
  const reunion = line('REUNION');
  if (reunion === 'definitif' || reunion === 'rangement') return meetingStep(reunion, step, artefact, bad, w, wantNothing);
  if (process.env.FAKE_PIPE_SEEN_LOG) fs.appendFileSync(process.env.FAKE_PIPE_SEEN_LOG, JSON.stringify({ step, files: fs.readdirSync(path.dirname(artefact)) }) + '\n');
  // FAKE_PIPE_FILE_SOURCES=a,b,c: the sources are these project files instead of URLs (internal research).
  const fileSources = String(process.env.FAKE_PIPE_FILE_SOURCES || '').split(',').filter(Boolean);
  const urls = fileSources.length ? fileSources.map(f => `- \`${f}\` : source du projet`).join('\n')
    : Array.from({ length: nSources }, (_, i) => `- Source ${i + 1} : https://example.org/source-${i + 1}`).join('\n');
  if (jsonKeys.length) {
    const j = {};
    const enums = Object.fromEntries(line('ATTENDU_ENUM').split(';').filter(Boolean).map(p => { const [k, v] = p.split(':'); return [k, v.split('|')]; }));
    for (const k of jsonKeys) j[k] = enums[k] ? enums[k][0] : k === 'final' ? 'Texte final relu : tout est clair.' : k === 'raison' ? 'raison simulée' : k === 'sens' ? 'sens global simulé' : [];
    // FAKE_PIPE_JSON='{"<step>": {…}}' : réponse imposée pour une étape (Routage).
    Object.assign(j, spec0);
    if (jsonKeys.includes('remaining') && Number(process.env.FAKE_PIPE_REMAINING || 0) > 0) {
      const f = path.join(path.dirname(artefact), '.fake-remaining.count');
      let c = 0; try { c = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
      fs.writeFileSync(f, String(c + 1));
      if (c < Number(process.env.FAKE_PIPE_REMAINING)) j.remaining = [{ severity: 'haute', file: 'src/pipe.mjs', issue: 'entrée non validée' }];
    }
    if (jsonKeys.includes('findings')) j.findings = [{ severity: 'moyenne', file: 'src/pipe.mjs', issue: 'entrée non validée' }];
    w(artefact, bad ? 'pas du JSON' : JSON.stringify(j));
    return;
  }
  let body = [`# ${step}`, '', ...sections.flatMap(s => [`## ${s}`, `Contenu simulé pour « ${s} » (voir \`package.json\`).`, '']), urls, ''].join('\n') || `# ${step}\n\nContenu simulé, assez long pour le critère.\n`;
  // FAKE_PIPE_REFS='{"<step>": ["reference line", …]}' (0.187.0): references written in the
  // artefact; FAKE_PIPE_REFS_FIXED='{"<step>": [...]}' replaces them from the 2nd try on.
  try {
    const refs = JSON.parse(process.env.FAKE_PIPE_REFS || '{}')[step];
    if (refs) {
      const f = path.join(path.dirname(artefact), `.fake-refs-${step}.count`);
      let c = 0; try { c = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
      fs.writeFileSync(f, String(c + 1));
      const fixed = JSON.parse(process.env.FAKE_PIPE_REFS_FIXED || '{}')[step];
      body += `\n## Références\n\n${(c > 0 && fixed ? fixed : refs).map(r => `- ${r}`).join('\n')}\n`;
    }
  } catch { /* ignored */ }
  // Media steps (0.55.0): really write a small valid file of the expected kind
  // and list it under « ## Fichiers ». FAKE_PIPE_BAD lists a missing file.
  const media = line('MEDIA');
  if (media) {
    const noMedia = line('MARQUEUR_SANS_MEDIA');
    if (noMedia && wantNothing) { w(artefact, `${noMedia}\n\n${body}`); return; }
    const ext = { image: 'png', audio: 'wav', video: 'mp4', text: 'txt' }[media];
    const rel = `media/${step}.${ext}`;
    const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const wav = () => { const n = 800, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 4)), 44 + i * 2); return b; };
    const data = media === 'image' ? Buffer.from(PNG_1x1, 'base64') : media === 'audio' ? wav()
      : media === 'video' ? Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)])
      : Buffer.from(process.env.FAKE_PIPE_TRANSCRIPT || `Transcription simulée de l'étape ${step}.\n`);
    if (!bad) { fs.mkdirSync(path.join(process.cwd(), 'media'), { recursive: true }); fs.writeFileSync(path.join(process.cwd(), rel), data); }
    w(artefact, `${body}\n## Fichiers\n- \`${rel}\`\n`);
    return;
  }
  if (modify === 'non') {
    w(artefact, `${body}\nRapport simulé (lecture seule, \`package.json\`).\n`);
    if (bad) w('pollution.txt', `modifié par l'étape ${step}\n`);
    return;
  }
  // FAKE_PIPE_MARKER_ONLY=1: the marker alone, exactly as the prompt asks (0.110.0).
  if (nothing && wantNothing) { w(artefact, process.env.FAKE_PIPE_MARKER_ONLY === '1' ? `${nothing}\n` : `${nothing}\n\n${body}`); return; }
  // FAKE_PIPE_ARTEFACT_ONLY=<step,…> (0.114.3): a step whose artefact is the work
  // writes the artefact only, no project file — as a real presenter does.
  const artefactOnly = String(process.env.FAKE_PIPE_ARTEFACT_ONLY || '').split(',').includes(step);
  if (artefactOnly && line('ARTEFACT_EST_LE_TRAVAIL') === 'oui') { w(artefact, `${body}\nPrésentation simulée, aucun fichier du projet modifié.\n`); return; }
  for (const f of files) {
    if (f === '.orchestrateur/pipeline.json') w(f, JSON.stringify({ testCommand: 'node --test', testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
    else if (f === 'CHANGELOG.md') w(f, '# Changelog\n\n## [1.0.0] - 2026-10-09\n- squelette\n');
    else w(f, `# ${f}\n\nCréé par l'étape ${step}.\n`);
  }
  if (modify.startsWith('docs')) w(bad ? `src/${step}.mjs` : `docs/${step}.md`, `# ${step}\n\nTexte simulé.\n`);
  else if (bad) w(`test/zz-${step}.test.mjs`, "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('cassé', () => assert.equal(1, 2));\n");
  else {
    // A step played again (loop) must change something new each time.
    const f = path.join(path.dirname(artefact), `.fake-${step}.passes`);
    let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    fs.writeFileSync(f, String(n + 1));
    w(`src/pipe-${step}.mjs`, `export const ${step.replace(/[^a-z]/g, '')} = ${n + 1};\n`);
  }
  w(artefact, `${body}\nModification simulée pour l'étape ${step}.\n`);
}

// Meeting pipeline (0.110.0), action steps driven by FAKE_PIPE_JSON:
//   definitif: {"fichier": "…"} — writes FAKE_REUNION_TEXT there (bad: altered
//              text); FAKE_PIPE_NOTHING=definitif → AUCUN_TEXTE_DEFINITIF
//   ranger:    {"nom": "…", "index": "…", "moves": {"from": "to"}, "elements": [{role, chemin}]}
//              moves the files, writes the index (bad: without the meeting name)
// Design pipeline (0.146.0). « DESIGN=critique » (Critiquer, Second avis):
// FAKE_DESIGN_IMPORTANT="2,1,0" = P1 problems of each successive critique,
// FAKE_DESIGN_SECOND="0" the same for the second opinion (counters kept in
// FAKE_DESIGN_STATE); every screen of « ECRANS= » gets an entry, plus one P3.
// FAKE_DESIGN_BAD=missing|arret|gravite breaks the critique once. « DESIGN=correction »
// appends a rule to FAKE_DESIGN_FILE (default site/style.css); FAKE_DESIGN_CDN=1
// adds an undeclared external font, =declared declares it. FAKE_DESIGN_LOG gets
// {step, images, ecrans} for each design turn.
function designStep(text, kind, step, artefact, w) {
  const screens = ((/^ECRANS=(.*)$/m.exec(text) || [])[1] || '').split('|').map(s => s.trim()).filter(Boolean);
  if (process.env.FAKE_DESIGN_LOG) fs.appendFileSync(process.env.FAKE_DESIGN_LOG, `${JSON.stringify({ step, kind, images: IMAGE_COUNT, ecrans: screens })}\n`);
  if (kind === 'correction') {
    const rel = process.env.FAKE_DESIGN_FILE || 'site/style.css';
    const abs = path.join(process.cwd(), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const cdn = process.env.FAKE_DESIGN_CDN;
    fs.appendFileSync(abs, `${cdn ? '@import url("https://fonts.example.com/inter.css");\n' : ''}main { max-width: 40rem; margin: 0 auto; padding: 1rem; } /* ${Date.now()} */\n`);
    w(artefact, `# Corrections\n\n## Corrections\n\n- colonne centrée et marges (\`${rel}\`)\n\n## Ressources externes\n\n${cdn === 'declared' ? '- https://fonts.example.com/inter.css — police Inter, aucune police locale équivalente' : 'aucune'}\n`);
    return;
  }
  let st = {};
  const sf = process.env.FAKE_DESIGN_STATE;
  if (sf) { try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { /* first call */ } }
  // FAKE_DESIGN_READ=all opens every capture « À LIRE » with Read; =split opens
  // the first half on the first attempt, the other half on the next one.
  const toRead = [...text.matchAll(/`([^`]+\.png)` — À LIRE/g)].map(m => m[1]);
  const mode = process.env.FAKE_DESIGN_READ;
  if (mode && toRead.length) {
    const half = Math.ceil(toRead.length / 2);
    const pick = mode === 'split' ? ((st[`read:${step}`] || 0) === 0 ? toRead.slice(0, half) : toRead.slice(half)) : toRead;
    st[`read:${step}`] = (st[`read:${step}`] || 0) + 1;
    for (const f of pick) {
      const id = newId('toolu');
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: path.join(process.cwd(), f) } }] } });
      emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: '[image]' }] } });
    }
  }
  const n = st[step] || 0;
  st[step] = n + 1;
  const seq = String((step === 'second-avis' ? process.env.FAKE_DESIGN_SECOND : process.env.FAKE_DESIGN_IMPORTANT) || '0').split(',').map(Number);
  const k = seq[Math.min(n, seq.length - 1)] || 0;
  let bad = null;
  if (process.env.FAKE_DESIGN_BAD && !st.badDone) { bad = process.env.FAKE_DESIGN_BAD; st.badDone = true; }
  if (sf) fs.writeFileSync(sf, JSON.stringify(st));
  const ecrans = screens.map((id, i) => ({ ecran: id, avis: `écran ${id} jugé`, problemes: [
    ...(i === 0 ? Array.from({ length: k }, (_, j) => ({ gravite: 'P1', probleme: `le contenu colle au bord, aucune colonne (n° ${j + 1})`, correction: 'colonne centrée' })) : []),
    { gravite: bad === 'gravite' ? 'grave' : 'P3', probleme: 'ombre des boutons un peu forte', correction: 'adoucir l’ombre' }] }));
  if (bad === 'missing') ecrans.pop();
  w(artefact, JSON.stringify({ ecrans, critere_arret: 'plus aucun P1 ni P2', arret: bad === 'arret' ? true : k === 0 }, null, 2));
}

// Interface pipeline (0.180.0). « INTERFACE=maquette »: one static page per screen
// of FAKE_INTERFACE_FLOWS ("gerer:liste,liste-vide;consulter:detail" by default)
// under MAQUETTE_DIR, and maquette.json; FAKE_INTERFACE_BAD=external|orphan breaks
// the mockup once. « INTERFACE=decision »: FAKE_INTERFACE_DECISION="corriger,valider"
// = the successive decisions taken in the user's place. « INTERFACE=realisation »:
// writes site/<screen>.html for each screen of the flow named by « PARCOURS= »
// (FAKE_INTERFACE_SKIP_SCREEN=<id> leaves one out; FAKE_INTERFACE_TOUCH_TEST=<file>
// edits a test). Counters in FAKE_DESIGN_STATE; FAKE_DESIGN_LOG gets
// {step, kind, images, flow?} for each turn.
function interfaceStep(text, kind, step, artefact, w) {
  let st = {};
  const sf = process.env.FAKE_DESIGN_STATE;
  if (sf) { try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { /* first call */ } }
  const save = () => { if (sf) fs.writeFileSync(sf, JSON.stringify(st)); };
  const flowId = (/^PARCOURS=(\S+)/m.exec(text) || [])[1] || null;
  if (process.env.FAKE_DESIGN_LOG) fs.appendFileSync(process.env.FAKE_DESIGN_LOG, `${JSON.stringify({ step, kind, images: IMAGE_COUNT, ...(flowId ? { flow: flowId } : {}), remarks: /remarques-maquette\.md/.test(text) })}\n`);
  const flows = String(process.env.FAKE_INTERFACE_FLOWS || 'gerer:liste,liste-vide;consulter:detail').split(';').filter(Boolean)
    .map(x => { const [id, list] = x.split(':'); return { id, titre: `Parcours ${id}`, ecrans: list.split(',').filter(Boolean) }; });
  if (kind === 'maquette') {
    const dir = (/^MAQUETTE_DIR=(.+)$/m.exec(text) || [])[1].trim();
    let bad = null;
    if (process.env.FAKE_INTERFACE_BAD && !st.interfaceBadDone) { bad = process.env.FAKE_INTERFACE_BAD; st.interfaceBadDone = true; }
    st.maquettes = (st.maquettes || 0) + 1;
    save();
    const ids = flows.flatMap(p => p.ecrans);
    const page = (id) => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${id}</title><style>body{font-family:sans-serif;margin:0}main{max-width:64rem;margin:0 auto;padding:1.5rem}.carte{border:1px solid #ccd;border-radius:.5rem;padding:1rem;margin:.75rem 0}</style>${bad === 'external' && id === ids[0] ? '<link rel="stylesheet" href="https://cdn.example.com/kit.css">' : ''}</head><body><main><h1>${id}</h1><div class="carte">Contenu réaliste de l’écran ${id}, version ${st.maquettes} de la maquette.</div></main></body></html>\n`;
    for (const id of ids) w(path.join(dir, `${id}.html`), page(id));
    w(artefact, JSON.stringify({
      ecrans: ids.map(id => ({ id, titre: `Écran ${id}`, etat: id.includes('vide') ? 'aucun élément' : 'rempli', fichier: `maquette/${id}.html` })),
      parcours: bad === 'orphan' ? flows.slice(0, -1) : flows, principes: 'colonne centrée, cartes, un bouton principal par écran',
    }, null, 2));
    return;
  }
  if (kind === 'decision') {
    const n = st.decisions || 0;
    st.decisions = n + 1;
    save();
    const seq = String(process.env.FAKE_INTERFACE_DECISION || 'valider').split(',');
    const decision = seq[Math.min(n, seq.length - 1)];
    w(artefact, JSON.stringify({ decision, raisons: 'les parcours demandés sont couverts et lisibles en téléphone comme en ordinateur, vu sur les captures',
      remarques: decision === 'corriger' ? ['liste : plus d’air entre les cartes', 'détail : un seul bouton principal'] : [] }));
    return;
  }
  // realisation
  const flow = flows.find(p => p.id === flowId) || flows[0];
  const skip = process.env.FAKE_INTERFACE_SKIP_SCREEN;
  const done = [];
  for (const id of flow.ecrans) {
    if (id === skip) continue;
    w(`site/${id}.html`, `<!doctype html><link rel="stylesheet" href="style.css"><main><h1>${id}</h1><div class="carte">écran réalisé d’après la maquette</div></main>\n`);
    done.push(id);
  }
  if (process.env.FAKE_INTERFACE_TOUCH_TEST) fs.appendFileSync(path.join(process.cwd(), process.env.FAKE_INTERFACE_TOUCH_TEST), '\n// retouché par la réalisation\n');
  w(artefact, `# Réalisation du parcours ${flow.id}\n\n## Écrans réalisés\n\n${done.map(id => `- ${id} : \`site/${id}.html\``).join('\n')}\n\n## Ressources externes\n\naucune\n`);
}

function meetingStep(kind, step, artefact, bad, w, wantNothing) {
  let spec = {};
  try { spec = JSON.parse(process.env.FAKE_PIPE_JSON || '{}')[step] || {}; } catch { /* ignored */ }
  const cwd = process.cwd();
  if (kind === 'definitif') {
    if (wantNothing) { w(artefact, 'AUCUN_TEXTE_DEFINITIF\n'); return; }
    const text = String(process.env.FAKE_REUNION_TEXT || '');
    w(spec.fichier, bad ? `# Mail définitif\n\n${text.replace(/\.\s*$/, '')} (reformulé).\n` : text);
    w(artefact, JSON.stringify({ fichier: spec.fichier, source: 'texte fourni dans la demande' }));
    return;
  }
  for (const [from, to] of Object.entries(spec.moves || {})) {
    fs.mkdirSync(path.dirname(path.join(cwd, to)), { recursive: true });
    fs.renameSync(path.join(cwd, from), path.join(cwd, to));
  }
  const els = spec.elements || [];
  const title = bad ? '# Réunion' : `# ${spec.nom}`;
  w(spec.index, `${title}\n\n${els.map(e => `- [${e.role}](${path.posix.relative(path.posix.dirname(spec.index), e.chemin)})`).join('\n')}\n`);
  w(artefact, JSON.stringify({ index: spec.index, elements: els }));
}

/** Comme le CLI : lance le serveur MCP de --mcp-config, poignée de main, puis
 *  tools/call de l'outil de --permission-prompt-tool ; renvoie sa décision. */
async function askMcp(configJson, promptTool, args) {
  let cfg;
  try { cfg = JSON.parse(configJson); } catch { return { behavior: 'deny', message: 'mcp-config illisible' }; }
  const [, server, toolName] = /^mcp__([^_]+)__(.+)$/.exec(promptTool) || [];
  const srv = cfg.mcpServers?.[server];
  if (!srv) return { behavior: 'deny', message: `serveur MCP ${server} absent` };
  const child = spawn(srv.command, srv.args || [], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env, windowsHide: true });
  const rl = readline.createInterface({ input: child.stdout });
  const waiting = new Map();
  rl.on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
  let seq = 0;
  const call = (method, params) => new Promise((resolve) => { const id = seq++; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await call('tools/list', {});
  const res = await call('tools/call', { name: toolName, arguments: args, _meta: { progressToken: 1 } });
  child.kill();
  try { return JSON.parse(res.result.content[0].text); } catch { return { behavior: 'deny', message: 'réponse MCP illisible' }; }
}

run().catch(e => {
  process.stderr.write(`[fake_claude] fatal: ${e.message}\n`);
  process.exit(3);
});
