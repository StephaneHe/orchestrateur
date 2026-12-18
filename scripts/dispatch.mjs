#!/usr/bin/env node
// ============================================================================
// scripts/dispatch.mjs — sub-agent spawn helper
// ============================================================================
//
// Called by the central claude via its Bash tool:
//
//   node scripts/dispatch.mjs <projectName> "<prompt>"
//   node scripts/dispatch.mjs <projectName> --prompt-stdin < /tmp/p.txt
//
// MODE DOUBLE MODEL (0.44.0) — deux models sur la même tâche, puis relecture :
//
//   node scripts/dispatch.mjs <projet> "<demande>" --model <principal> --second-model <second>
//        [--provider claude|codex] [--second-provider claude|codex]   (déduit de l'id : gpt… → codex)
//        [--dual-mode action|judge]                                   (défaut : action)
//
//   Les deux branches tournent EN PARALLÈLE et INDÉPENDAMMENT, chacune dans un
//   git worktree (logs/dual/wt/<projet>/<rôle>), avec son log, sa session et son
//   coût (logs/dual/<run>/). Puis le PRINCIPAL relit les deux résultats dans le
//   vrai dépôt, fusionne la meilleure version et conclut par « ## Synthèse
//   double ». Worktrees et branches git nettoyés ; l'archive reste
//   (diffs, résumés, summary.json). Le dépôt doit être git et propre.
//   - seconde en échec → relecture quand même + avertissement (log et chef) ;
//   - principal en échec → pause avec question (NEEDS_USER_INPUT), jamais de
//     substitution ;
//   - `--dual-mode judge` : deux rapports et une synthèse, rien de fusionné ;
//   - « model explicite = aucun fallback » pour les deux.
//   Codes : 0 relecture faite, 2 pause (principal en échec), 64 refus
//   (pas git, NVIDIA/OpenRouter, flags), 65 dépôt non propre.
//   Détails : scripts/dual-run.mjs et docs/PLAN-pipeline-enforcement.md.
//
// Duties (per CLAUDE.md):
//   1. Resolve the project from config.json (fail loudly if unknown).
//   2. Scrub ANTHROPIC_API_KEY from the child env — subscription auth only.
//   3. Build the argv with verified kebab-case flags (see server.js top
//      for the verification note).
//   4. Append stream-json events to logs/<project>.jsonl.
//   5. Parse events on-the-fly and write logs/<project>.session when we see
//      a session_id. The orchestrator server re-reads sidecars via chokidar.
//   6. Propagate the sub-agent's exit code.
//
// Provider abstraction:
//   • provider="claude" (default) — existing stream-json pipeline, OAuth auth.
//   • provider="codex"            — OpenAI Codex CLI (full-auto quiet mode);
//     plain text output is wrapped in synthetic stream-json events so the
//     viewer pipeline (chokidar → SSE → Musician) works identically.
//     Auth is codex's own OAuth login (`codex login`) — NO API key is ever
//     forwarded, same rule as Claude. No session continuity (Codex has no
//     --resume equivalent); each turn is independent.
//
// ---------------------------------------------------------------------------
// DETERMINISTIC FAILOVER — Claude session limit → NVIDIA cascade (codage-first)
// ---------------------------------------------------------------------------
//
// THIS CODE RUNS WHEN EVERYTHING ELSE IS BROKEN. When the Claude account
// hits its session limit, the conductor (itself a Claude session) is dead
// too — so there is NO intelligence available to react. Every step below is
// therefore plain, boring, side-effect-free-until-it-must-not-be code. No
// LLM in the loop deciding routing, no callback that has to "decide".
//
// WHERE THE FAILOVER GOES (changed 2026-08-31):
//   The operator was unhappy with codex/gpt-5.6-sol, so the failover now
//   routes to NVIDIA's free OpenAI-compatible endpoint
//   (https://integrate.api.nvidia.com/v1) trying an ORDERED, coding-first
//   cascade — the next model is tried ONLY if the previous errored / hit a
//   quota / timed out / returned empty:
//     1. moonshotai/kimi-k3.1-pro
//     2. poolside/laguna-xs-2.1
//     3. nvidia/nemotron-3-ultra-550b-a55b
//     4. minimaxai/minimax-m3.1-flash
//   (model IDs verified against the GET /v1/models snapshot of 2026-12-18.)
//
//   WHY A DIRECT CLIENT AND NOT THE CODEX HARNESS: the clean option would be
//   to keep codex as the agentic harness and point its provider at NVIDIA,
//   preserving tool-use. That is NOT possible here: codex-cli 0.147.0 dropped
//   `wire_api = "chat"` and requires the Responses API, but NVIDIA only
//   exposes chat/completions (`/v1/responses` → 404). So the failover leg
//   speaks OpenAI chat/completions to NVIDIA directly (see runNvidiaFailover).
//   TRADE-OFF, stated honestly: this leg is a SINGLE-SHOT completion — the
//   NVIDIA model returns text/code but cannot run Bash/Edit tools or fire the
//   callback. It is a degraded mode whose only job is to keep the turn from
//   being lost while Claude is out.
//
//   AUTH: NVIDIA_API_KEY is read from I:\orchestrateur\.env (gitignored) and
//   sent ONLY to integrate.api.nvidia.com — never forwarded to any child
//   process. ANTHROPIC_API_KEY / OPENAI_API_KEY / NVIDIA_API_KEY are all
//   scrubbed from the child env. No secret is ever logged.
//
// Flow:
//   1. START OF EVERY DISPATCH — read logs/claude-limited.until.
//      · now <  until  → skip Claude entirely, run the NVIDIA cascade.
//      · now >= until  → delete the flag, run Claude normally. This is the
//        automatic return to Claude at reset time: no operator action, no
//        scheduled job, it just happens on the next dispatch.
//   2. DURING A CLAUDE TURN — scan authoritative output (result event,
//      stderr, assistant text) for the session-limit message.
//   3. ON DETECTION — parse "resets <time>" out of the message, write the
//      absolute reset timestamp to logs/claude-limited.until (fallback:
//      now + 60 min if parsing fails), then replay THE SAME prompt through
//      the NVIDIA cascade. The prompt is kept in memory precisely for this
//      replay: the turn must be re-run from its original text.
//   4. The flag is FLEET-WIDE by design — the limit is global to the
//      Claude account, so every project routes to NVIDIA until reset.
//   5. LAST RESORT: if the entire NVIDIA cascade is down (or the key is
//      missing), the leg falls through once to codex/gpt-5.6-sol (OAuth,
//      restores tool-use) rather than losing the turn. If codex also fails
//      we log and exit cleanly. Never a retry loop: a loop here would hammer
//      dead upstreams with no one watching.
//
// SELF-TEST: `node scripts/dispatch.mjs --test-failover` exercises the NVIDIA
// leg live WITHOUT touching any project log/sidecar or setting the limit flag
// (add --test-failover-all to walk the whole cascade instead of just the first rung).
//
// The nominal Claude path is untouched when no limit is in effect.
//
// NOTE on --bare: NOT used. See server.js top-of-file comment for the
// reasoning (--bare disables OAuth; we want subscription billing). We
// approximate the isolation with --setting-sources project,local +
// --strict-mcp-config + --disable-slash-commands.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { derivedToken } from './local-secret.mjs';
import { readPending, releaseReady, textHash as taskTextHash } from './routage-pending.mjs';
import { armTurnRefresh } from './test-catalog.mjs';
import { listSwarms } from './swarm.mjs';
import { attachedFileNote } from './attach-note.mjs';
import { codexSpawnSpec } from './codex-session.mjs';
import { resumeImpossible } from './context-policy.mjs';
import { readRetries, sweepRetries } from './infra-retry.mjs';
import { relayLaneNote } from './limit-signal.mjs';
import { detectClaudeLimit, verifyLimit, clearLimit as liftClaudeLimit, limitFromEvents } from './claude-limit.mjs';
import { recordUsage } from './usage-budget.mjs';
import { newSpoolId, shouldSpool, spoolQueuePost } from './queue-spool.mjs';
import { USER_ACTION_SENTINEL } from './report-wake.mjs';
import { SANDBOX_DOWN_CODE, isSandboxRefusal } from './codex-sandbox.mjs';
import { codeHead } from './failure-codes.mjs';

// Scientific database keys (0.187.0): out of this process's env from the start,
// so no child (model turn, one-shot call, tests) can inherit them; our modules
// read them from <root>/.env (sci-sources.mjs).
delete process.env.SEMANTIC_SCHOLAR_API_KEY;
delete process.env.OPENALEX_API_KEY;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// DISPATCH_ROOT_FOR_TESTS : racine alternative (config.json, logs/, .env)
// pour les recettes de bout en bout. Le drapeau de limite Claude
// (logs/claude-limited.until) est à l'échelle de la FLOTTE : le simuler dans le
// vrai logs/ ferait basculer tous les musiciens vivants. Jamais posé en
// production ; il ne donne aucun droit de plus (il ne fait que déplacer des
// fichiers que le processus lit déjà).
const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS
  ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS)
  : path.resolve(__dirname, '..');

function die(msg, code = 64) { console.error(`[dispatch] ${msg}`); process.exit(code); }
// Refus de la porte des pipelines (0.56.0) : journalisés pour le relevé de la mise
// en service (logs/pipeline-gate.ndjson), puis même sortie que die().
function gateDie(msg, code, kind) {
  try { fs.appendFileSync(path.join(ROOT, 'logs', 'pipeline-gate.ndjson'), JSON.stringify({ at: new Date().toISOString(), project: argv[0] || null, kind, code, why: String(msg).slice(0, 300) }) + '\n'); } catch { /* jamais bloquant */ }
  die(msg, code);
}

// ---------- argv ------------------------------------------------------------

const argv = process.argv.slice(2);

// Failover self-test hook. Runs the NVIDIA cascade client against the live
// endpoint WITHOUT touching any project log, sidecar, pid file, or the
// fleet limit flag — proving the leg works without simulating a real limit.
// Function decls below are hoisted, so calling here (before they textually
// appear) is safe; runFailoverSelfTest always ends in process.exit().
if (argv.includes('--test-failover')) {
  await runFailoverSelfTest();   // never returns — exits with the test result
}

if (argv.length < 1) die('usage: node scripts/dispatch.mjs <project> "<prompt>" | --prompt-stdin [--callback <project>] [--source <project>] [--model <id>] [--provider claude|codex] [--queue-if-busy|--no-queue-if-busy] [--pool-assign] [--new-session] [--second-model <id> [--second-provider claude|codex] [--dual-mode action|judge]] | --test-failover');

const projectName = argv[0];

// Extract --callback before prompt parsing so it doesn't bleed into the prompt string.
let callbackProject = null;
const cbIdx = argv.indexOf('--callback');
if (cbIdx !== -1) {
  if (cbIdx + 1 >= argv.length) die('--callback requires a project name');
  callbackProject = argv[cbIdx + 1];
  argv.splice(cbIdx, 2);
}

// Extract --source: marks the originating project when a musician sends a callback.
let sourceProject = null;
const srcIdx = argv.indexOf('--source');
if (srcIdx !== -1) {
  if (srcIdx + 1 >= argv.length) die('--source requires a project name');
  sourceProject = argv[srcIdx + 1];
  argv.splice(srcIdx, 2);
}

// ---------------------------------------------------------------------------
// --model / --provider (0.22.0)
// ---------------------------------------------------------------------------
// Avant : pour lancer un musicien sur un autre model, le chef éditait
// `config.json` (set → dispatch → revert). Avec plusieurs chefs c'est une
// écriture concurrente sur un fichier partagé : perte de mise à jour garantie,
// et le hot-reload du serveur tourne dans le vide. Le flag remplace la danse ;
// `config.json` n'a plus à être écrit par un chef. Absent, on retombe
// EXACTEMENT sur l'ancien comportement (`project.model || defaults.model`) :
// rien de ce qui marche aujourd'hui ne casse.
function takeFlagValue(flag) {
  const i = argv.indexOf(flag);
  if (i === -1) return null;
  if (i + 1 >= argv.length) die(`${flag} requires a value`);
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
const modelOverride    = takeFlagValue('--model');
const providerOverride = takeFlagValue('--provider');
// 0.47.0 (phase 2 des pipelines) : nvidia et openrouter passent par codex,
// harnais unique hors Claude — mêmes outils, même journal, aucun repli.
if (providerOverride && !['claude', 'codex', 'nvidia', 'openrouter'].includes(providerOverride)) {
  die(`--provider must be "claude", "codex", "nvidia" or "openrouter" (got "${providerOverride}")`);
}

// ---------------------------------------------------------------------------
// MODE DOUBLE MODEL (0.44.0) — voir scripts/dual-run.mjs
// ---------------------------------------------------------------------------
// Demande utilisateur : « on peut donner 2 models (1 par defaut), et si 2 sont
// precises, on lance la tache sur les 2, puis le 1er relis le tout pour en tirer
// le meilleur des 2 ». `--second-model` déclenche le mode : deux branches
// indépendantes et isolées (worktree git chacune), puis la relecture par le
// principal (`--model`), qui fusionne la meilleure version dans le vrai dépôt.
// Les drapeaux `--dual-branch` / `--dual-cwd` / `--dual-synthesis` sont posés
// par dual-run.mjs pour ses propres lancements, jamais à la main.
const secondModel    = takeFlagValue('--second-model');
const secondProvider = takeFlagValue('--second-provider');
const dualMode       = takeFlagValue('--dual-mode') || 'action';
const dualBranchArg  = takeFlagValue('--dual-branch');
const dualCwdArg     = takeFlagValue('--dual-cwd');
const dualSynthesis  = takeFlagValue('--dual-synthesis');
// 0.47.2 — tour d'ESSAI (outillage, recette) : affiché « 🧪 test en cours »,
// jamais en rouge, même si son processus est arrêté. `ORCH_TEST_LABEL` pour
// les scripts de test qui lancent dispatch.mjs.
const testLabel      = (takeFlagValue('--test') || process.env.ORCH_TEST_LABEL || '').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
// ---------------------------------------------------------------------------
// PIPELINES — phase 3 : le moteur (0.48.0), voir scripts/pipeline-engine.mjs
// ---------------------------------------------------------------------------
//   --pipeline discussion|dev    exécution d'un pipeline (une étape = un tour,
//                                sur le model de SA case de la page Models)
//   --pipeline-resume <run>      reprend une exécution en pause
//   --hors-pipeline "<raison>"   sortie d'urgence (décision n° 1), TRACÉE
//   --pipeline-step / --pipeline-session : posés par le moteur pour ses propres
//   tours d'étape, avec un jeton signé (ORCH_STEP_TOKEN) — jamais à la main.
// Sur un projet EN SERVICE (model-routing.json → enforcement), une demande sans
// --pipeline est classée et part dans le bon pipeline ; un musicien ne peut pas
// y lancer de tour ; une étape ne lance aucun tour.
let pipelineArg         = takeFlagValue('--pipeline');   // dropped for a bare pause answer citing its run (below)
let pipelineResumeArg = takeFlagValue('--pipeline-resume');   // also set by a chef's answer to a process pause (0.133.0)
const pipelineStepArg   = takeFlagValue('--pipeline-step');
// --decided-by code|timeout (0.202.0): a pause answer launched by the code (process
// pause settled by process-pause.mjs) or by the pause timeout (pause-timeout.mjs) — a label of the answer, traced.
const decidedByArg = (() => { const v = takeFlagValue('--decided-by'); return ['code', 'timeout'].includes(v) ? v : null; })();
const pipelineSession   = takeFlagValue('--pipeline-session');
const horsPipelineArg   = takeFlagValue('--hors-pipeline');
// --chef-handoff <run>#<n,…> (0.88.0): a chef turn the Routage handed back to
// the chef (it acts itself), out of the Routage, signed by ORCH_HANDOFF_TOKEN.
const chefHandoffArg    = takeFlagValue('--chef-handoff');
const HANDOFF_TOKEN = process.env.ORCH_HANDOFF_TOKEN || null;
delete process.env.ORCH_HANDOFF_TOKEN;
// --mode micro|leger|complet (0.49.0, micro 2026-12-01) : force le mode du Développement ; sinon la classification.
const pipelineModeArg   = takeFlagValue('--mode');
// Pipelines phase 1: the generic modes (Rédaction « document », Discussion « verification », Recherche « interne »);
// 2026-11-09: Vidéo « montage » (d'après une référence).
if (pipelineModeArg && !['micro', 'leger', 'complet', 'document', 'verification', 'interne', 'montage'].includes(pipelineModeArg)) die(`--mode micro|leger|complet|document|verification|interne|montage (reçu « ${pipelineModeArg} »)`);
// --kind simple|bugfix|mecanique (0.66.0): explicit nature of a dev request;
// otherwise the classifier model decides it (never a keyword guess).
const pipelineKindArg   = takeFlagValue('--kind');
if (pipelineKindArg && !['simple', 'bugfix', 'mecanique'].includes(pipelineKindArg)) die(`--kind simple|bugfix|mecanique (reçu « ${pipelineKindArg} »)`);
// Lanes (0.101.0, scripts/lanes.mjs): --lane <k> sends the request to the task
// held by lane k (answer to its question); --ressources <list> carries what the
// Routage model declared the task needs (closed list, scripts/lane-rules.mjs).
const laneArgRaw        = takeFlagValue('--lane');
if (laneArgRaw != null && !/^[0-9]$/.test(laneArgRaw)) die(`--lane <0-9> (reçu « ${laneArgRaw} »)`);
const LANE_ARG = laneArgRaw != null ? Number(laneArgRaw) : null;
const ressourcesArg     = takeFlagValue('--ressources');
// Requests registry (Routage v3, phase 1, scripts/requests.mjs): --task-id
// r-…#n is the registry's id of this launch; ORCH_REQUEST_ID is set in the
// environment of a chef turn, so the dispatches its Bash tool makes are
// recorded as tasks of its request (user decision 8). Read once, never
// inherited further: a musician's own turn does not belong to the chef's request.
const taskIdArg = takeFlagValue('--task-id');
if (taskIdArg != null && !/^r-\d{8}T\d{6}-[0-9a-f]{6}#\d{1,3}(\.\d{1,2})?$/.test(taskIdArg)) die(`--task-id r-<horodatage>-<hex>#<n> (reçu « ${taskIdArg} »)`);
const REQUEST_FROM_ENV = /^r-\d{8}T\d{6}-[0-9a-f]{6}$/.test(process.env.ORCH_REQUEST_ID || '') ? process.env.ORCH_REQUEST_ID : null;
delete process.env.ORCH_REQUEST_ID;
const STEP_TOKEN = process.env.ORCH_STEP_TOKEN || null;
const TURN_OF    = process.env.ORCH_TURN_PROJECT || null;   // ce dispatch est lancé DEPUIS un tour de ce projet
const TURN_STEP  = process.env.ORCH_TURN_STEP || null;      // … qui est une étape de pipeline
delete process.env.ORCH_STEP_TOKEN; delete process.env.ORCH_TURN_PROJECT; delete process.env.ORCH_TURN_STEP;
// The callback of the launching turn: only a step or a dual branch (which report
// to nobody themselves) hands it on; any other dispatch states its own.
const TURN_CALLBACK = process.env.ORCH_TURN_CALLBACK || null;
delete process.env.ORCH_TURN_CALLBACK;
let PIPE_STEP = null;   // { run, key } : ce processus est un tour d'étape du moteur
if (pipelineStepArg) {
  // 2 digits or more (0.64.1): the engine numbers its 100th step "100-…".
  const m = /^(p-\d{8}T\d{6}-[a-z0-9]{4,8}):(\d{2,6}-[a-z0-9-]{1,40})$/.exec(pipelineStepArg);
  if (!m) die(`--pipeline-step invalide : ${pipelineStepArg}`);
  PIPE_STEP = { run: m[1], key: m[2] };
  // Test-only (0.61.1): an argument refusal through the same die() as the real
  // ones, so the engine's "refused before calling the model" path is testable.
  if (process.env.ORCH_FAKE_STEP_REFUSAL === '1') die(`--pipeline-step refusé (simulation de test) : ${pipelineStepArg}`);
}
if (pipelineSession && !/^[a-z0-9-]{1,40}$/.test(pipelineSession)) die(`--pipeline-session invalide : ${pipelineSession}`);
if (pipelineArg && !/^[a-z][a-z0-9-]{1,30}$/.test(pipelineArg)) die(`--pipeline invalide : ${pipelineArg}`);
if (horsPipelineArg != null && !String(horsPipelineArg).trim()) die('--hors-pipeline exige une raison');
const DUAL_RUN_RE = /^d-\d{8}T\d{6}-[a-z0-9]{4,8}$/;
if (secondProvider && !['claude', 'codex', 'nvidia', 'openrouter'].includes(secondProvider)) die(`--second-provider must be "claude", "codex", "nvidia" or "openrouter" (got "${secondProvider}")`);
if (!['action', 'judge'].includes(dualMode)) die(`--dual-mode must be "action" or "judge" (got "${dualMode}")`);
if (secondModel && !modelOverride) die('--second-model exige un model principal explicite : --model <principal> --second-model <second>');
let DUAL_BRANCH = null;   // { run, role } : ce processus est l'une des deux branches
if (dualBranchArg) {
  const m = /^(d-\d{8}T\d{6}-[a-z0-9]{4,8}):(principal|second)$/.exec(dualBranchArg);
  if (!m) die(`--dual-branch invalide : ${dualBranchArg}`);
  DUAL_BRANCH = { run: m[1], role: m[2] };
}
if (dualSynthesis && !DUAL_RUN_RE.test(dualSynthesis)) die(`--dual-synthesis invalide : ${dualSynthesis}`);

// ---------------------------------------------------------------------------
// --queue-if-busy (0.22.0)
// ---------------------------------------------------------------------------
// Un musicien occupé n'est JAMAIS interrompu par un chef. Jusqu'ici ce script
// spawnait sans regarder le `.pid` de sa cible : deux dispatches rapprochés
// lançaient deux `claude --resume` sur la même session. Quand la file est
// active, on POSTe au serveur qui range dans la file par musicien.
// Par défaut ACTIF quand DISPATCH_SLOT est défini (c'est un chef qui parle) ;
// inactif sinon, pour ne rien changer aux appels manuels/outillés.
// Qui lance ce dispatch ? `DISPATCH_SLOT` ne le dit PAS : le serveur le stampe
// sur le tour de chef qu'il lance LUI-MÊME pour remplir un slot, et le `claude`
// du chef le transmet ensuite à son outil Bash. Les deux cas ont donc le même
// env ; seul un argv les sépare, parce qu'un flag ne s'hérite pas. Sans cette
// distinction, les gardes ci-dessous tuaient le tour de chef que le pool venait
// d'assigner — sortie 65 instantanée, file bloquée (24/09/2026).
// --new-session (0.27.0) : ce tour démarre SANS --resume. L'ancienne session
// n'est pas effacée : son sidecar est archivé (.session.bak-<horodatage>), puis
// le session_id du nouveau tour devient le courant. Usages : études
// indépendantes par des models différents sur un même musicien, ou repartir
// d'un contexte court quand une session est devenue trop longue (et chère).
const newSessionIdx = argv.indexOf('--new-session');
if (newSessionIdx !== -1) argv.splice(newSessionIdx, 1);
const NEW_SESSION = newSessionIdx !== -1;
// --no-escalate (0.159.0): a light Development run never climbs to the full
// mode; what goes beyond its scope becomes a separate request. Also set by
// « pas de montée en complet » in the request (read by the engine).
const noEscalateIdx = argv.indexOf('--no-escalate');
if (noEscalateIdx !== -1) argv.splice(noEscalateIdx, 1);
const NO_ESCALATE = noEscalateIdx !== -1;
// --interface (0.180.0): this Development request touches the interface — the
// engine runs the steps of the Interface pipeline around the Development's own
// (mockup validated first, screens per flow, visual review). Without the flag,
// the classifier model says it (field "interface"), never keywords. Ignored,
// and said, when the switch `interface` is off for the project.
const interfaceIdx = argv.indexOf('--interface');
if (interfaceIdx !== -1) argv.splice(interfaceIdx, 1);
const INTERFACE_FLAG = interfaceIdx !== -1;
// Context calibration (0.99.0, scripts/context-policy.mjs): a musician's
// session is resumed only when the request continues its task. --meme-tache:
// the Routage says so (decided by the model); --resume-session: forced by hand.
const sameTaskIdx = argv.indexOf('--meme-tache');
if (sameTaskIdx !== -1) argv.splice(sameTaskIdx, 1);
const SAME_TASK = sameTaskIdx !== -1;
const resumeSessionIdx = argv.indexOf('--resume-session');
if (resumeSessionIdx !== -1) argv.splice(resumeSessionIdx, 1);
const FORCE_RESUME = resumeSessionIdx !== -1;

const poolAssignIdx = argv.indexOf('--pool-assign');
if (poolAssignIdx !== -1) argv.splice(poolAssignIdx, 1);
const POOL_ASSIGN = poolAssignIdx !== -1;

// ---------------------------------------------------------------------------
// Réveil en RAPPORT SEUL (0.23.1)
// ---------------------------------------------------------------------------
// Passé WAKE_MAX_GEN, le serveur réveille quand même le chef (un résultat
// attendu n'est plus jamais perdu) mais avec DISPATCH_REPORT_ONLY=1. Tout
// dispatch lancé depuis ce tour est REFUSÉ, avant la moindre écriture.
//
// Pourquoi refuser plutôt qu'accepter sans --callback : les deux coupent la
// boucle de réveils, mais le second lancerait encore une 4ᵉ génération de
// travail autonome (commits, push, builds…) dont personne ne ferait le point.
// Refuser rend la fin de chaîne nette : le chef rend compte, l'utilisateur
// décide de la suite. Le tour de chef lui-même (lancé par le serveur avec
// --pool-assign) n'est évidemment pas concerné.
if (process.env.DISPATCH_REPORT_ONLY === '1' && !POOL_ASSIGN) {
  die(`dispatch refusé : ce tour de chef est un réveil en RAPPORT SEUL (chaîne de réveils ` +
    `au maximum). Fais le point à l'utilisateur et propose-lui l'étape suivante — c'est lui ` +
    `qui la lancera (cible demandée : « ${argv[0]} »).`, 65);
}

const noQueueIdx = argv.indexOf('--no-queue-if-busy');
if (noQueueIdx !== -1) argv.splice(noQueueIdx, 1);
// 2026-11-27: the server's wake for waiting end notices (scripts/pending-notices.mjs): nothing left ⇒ no turn.
const noticesOnlyIdx = argv.indexOf('--pending-notices-only');
if (noticesOnlyIdx !== -1) argv.splice(noticesOnlyIdx, 1);
const PENDING_NOTICES_ONLY = noticesOnlyIdx !== -1;
const queueIdx = argv.indexOf('--queue-if-busy');
if (queueIdx !== -1) argv.splice(queueIdx, 1);
const CHEF_SLOT   = Number(process.env.DISPATCH_SLOT || 0) || null;
const CHEF_TICKET = process.env.DISPATCH_TICKET || null;
// Les lancements internes du mode double ne passent jamais par la file : le
// parent tient déjà la place du musicien.
const queueIfBusy = (DUAL_BRANCH || dualSynthesis || PIPE_STEP) ? false : noQueueIdx !== -1 ? false : (queueIdx !== -1 || CHEF_SLOT != null);
// Launched by the server's queue drain (0.144.0): a passing refusal puts the task back at the head.
const FROM_QUEUE = noQueueIdx !== -1 && !DUAL_BRANCH && !dualSynthesis && !PIPE_STEP;
// Une branche ne rend compte à personne : c'est la relecture qui rend compte.
if (DUAL_BRANCH || PIPE_STEP) callbackProject = null;

let prompt = '';
let imagePaths = [];   // populated when server passes attachment paths
let videoPaths = [];   // populated when server passes video paths (Claude API doesn't accept video)
let slotPromptBlocks = {};   // dual-mode pipeline step: one prompt block per placement (0.168.0)

if (argv[1] === '--prompt-stdin') {
  const raw = fs.readFileSync(0, 'utf8');
  // Server sends a JSON envelope when attachments are present; plain text otherwise.
  try {
    const env = JSON.parse(raw);
    if (typeof env.prompt === 'string') {
      prompt = env.prompt;
      if (Array.isArray(env.attachmentPaths)) imagePaths = env.attachmentPaths;
      if (Array.isArray(env.videoPaths))      videoPaths = env.videoPaths;
      // Written by the pipeline engine for a dual-mode step (principal, second,
      // relecture); kept only for a signed pipeline step, checked below.
      if (env.slotPrompts && typeof env.slotPrompts === 'object') {
        slotPromptBlocks = Object.fromEntries(Object.entries(env.slotPrompts)
          .filter(([k, v]) => ['principal', 'second', 'relecture'].includes(k) && typeof v === 'string' && v.trim()));
      }
    } else {
      prompt = raw;
    }
  } catch {
    prompt = raw; // plain text — backward compat
  }
} else if (argv.length >= 2) {
  prompt = argv.slice(1).join(' ');
} else if (pipelineResumeArg) {
  prompt = '';   // la demande est dans l'état de l'exécution reprise
} else {
  die('missing prompt — pass as argv or use --prompt-stdin');
}

if (!prompt.trim() && !imagePaths.length && !videoPaths.length && !pipelineResumeArg) die('empty prompt');

// ---------- config ----------------------------------------------------------

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

// ---------------------------------------------------------------------------
// Garde-fous du pool (0.22.0) — AVANT la résolution du projet, pour que le
// message explique le vrai problème plutôt qu'un « unknown project ».
// ---------------------------------------------------------------------------
const CONDUCTOR = config.conductor || 'chef';
// Un chef ne cible jamais un slot par son nom : le pool s'adresse par son nom
// logique, et c'est le serveur qui choisit le slot. (Les alias `chef-2`/
// `chef-3` arrivent en P0-B ; les refuser dès maintenant évite l'habitude.)
const CHEF_SPEAKING = CHEF_SLOT != null && !POOL_ASSIGN;
if (CHEF_SPEAKING && new RegExp(`^${CONDUCTOR}-\\d+$`).test(projectName)) {
  die(`un chef ne cible jamais un slot (« ${projectName} ») — écris « ${CONDUCTOR} », le serveur choisit`, 65);
}
// Hand-off from the Routage (0.88.0) — checked here, before the P0-B refusal:
// chef-action-deferred.mjs inherits the chef turn's env, DISPATCH_SLOT included,
// so the hand-off looks like a chef speaking. Only a token signed for THIS ref
// lets it through (0.100.1, two hand-offs lost in prod on 2026-10-14).
const pipeEngine = await import('./pipeline-engine.mjs');
// Smart pause menu words (0.122.0): explicit answers, never a keyword classification.
const pauseMenu = await import('./pause-diagnosis.mjs');
const HANDOFF_GRANT = chefHandoffArg != null ? pipeEngine.verifyHandoff(ROOT, chefHandoffArg, HANDOFF_TOKEN) : null;
// Délégation chef → chef : c'est P0-B. Refuser explicitement vaut mieux que
// spawner un second `--resume` sur la session du chef (suicide de tour).
if (CHEF_SPEAKING && projectName === CONDUCTOR && !HANDOFF_GRANT) {
  die('délégation chef → chef non disponible (P0-B) — route vers un musicien ou réponds toi-même' +
    (chefHandoffArg != null ? ' (--chef-handoff : jeton absent ou invalide pour cette référence)' : ''), 65);
}

const project = config.projects.find(p => p.name === projectName);
if (!project) {
  die(`unknown project "${projectName}". Known: ${config.projects.map(p => p.name).join(', ')}`);
}
if (!fs.existsSync(project.path)) {
  die(`project path does not exist: ${project.path}`, 66);
}
if (callbackProject && !config.projects.find(p => p.name === callbackProject)) {
  die(`--callback: unknown project "${callbackProject}". Known: ${config.projects.map(p => p.name).join(', ')}`);
}

// The « Chef » case of the Models page (0.245.0, scripts/chef-model.mjs): the
// model of every ordinary chef turn (slots chef-2 / chef-3 included), read here
// at each turn. Not for a turn routed by the Routage (its steps follow the
// routage.* cases), an engine step, a dual branch, nor a turn given --model or
// --provider; only when the turn runs on Claude. Chosen ⇒ explicit: no fallback.
const chefModelMod = await import('./chef-model.mjs');
const CHEF_CASE = (() => {
  const chefTurn = projectName === CONDUCTOR || new RegExp(`^${CONDUCTOR}-\\d+$`).test(projectName);
  if (!chefTurn || modelOverride || providerOverride || PIPE_STEP || DUAL_BRANCH || dualSynthesis) return null;
  if ((project.provider || config.defaults?.provider || 'claude') !== 'claude') return null;
  const routed = pipeEngine.readEnforcement(ROOT).chef && horsPipelineArg == null && chefHandoffArg == null;
  return routed ? null : chefModelMod.readChefModel(ROOT);
})();
// Le flag gagne sur la config ; sans flag, le comportement historique.
const model    = modelOverride    || CHEF_CASE?.model || project.model    || config.defaults?.model        || 'claude-sonnet-4-6';
const tools    = project.tools    || config.defaults?.allowedTools || 'Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob';
const provider = providerOverride || project.provider || config.defaults?.provider     || 'claude';

// Un `--model` doit appartenir à la famille du provider qui va le recevoir.
// Transmis tel quel, un `claude-*` fait échouer codex (et un `gpt-*` le CLI
// claude) après le démarrage du tour : mieux vaut un refus clair ici, avant la
// moindre écriture de log.
const CLAUDE_MODEL_RE = /^(claude|opus|sonnet|haiku|fable)\b/i;
const OPENAI_MODEL_RE = /^(gpt|o\d|codex)\b/i;
// NVIDIA et OpenRouter : leurs identifiants sont « éditeur/model » ; le model
// est toujours explicite (--model, ou nvidiaModel / openrouterModel du projet).
const HARNESS_PROVIDER = provider === 'nvidia' || provider === 'openrouter';
if (HARNESS_PROVIDER && !modelOverride && !project[`${provider}Model`]) {
  die(`--provider ${provider} : précise le model (--model éditeur/model), il n'y a pas de défaut`, 64);
}
if (HARNESS_PROVIDER && modelOverride && !/^[A-Za-z0-9][A-Za-z0-9._:\/@+~-]{0,159}$/.test(modelOverride)) {
  die(`--model ${modelOverride} : identifiant invalide`, 64);
}
if (modelOverride && provider === 'codex' && CLAUDE_MODEL_RE.test(modelOverride)) {
  die(`--model ${modelOverride} est un model Claude : avec --provider codex, passe un model OpenAI ` +
    `(ex. gpt-6-astra, gpt-5.6-sol) ou omets --model pour le défaut de codex (config.toml)`);
}
if (modelOverride && provider === 'claude' && OPENAI_MODEL_RE.test(modelOverride)) {
  die(`--model ${modelOverride} est un model OpenAI : ajoute --provider codex`);
}

// ---------- pipelines en service : porte d'entrée (phase 3, 0.48.0) ----------
// Avant toute écriture. Les refus sont mécaniques (plan §3.3) : une consigne de
// prompt ne suffit pas.
if (pipelineArg &&!pipeEngine.ENGINE_PIPELINES.includes(pipelineArg)) {
  die(`--pipeline ${pipelineArg} : pipeline inconnu du moteur (connus : ${pipeEngine.ENGINE_PIPELINES.join(', ')})`);
}
const ENFORCEMENT = pipeEngine.readEnforcement(ROOT);
const ENFORCED = pipeEngine.isEnforced(ENFORCEMENT, projectName);
// Routage (0.54.0) : le tour du chef devient une exécution du pipeline Routage
// quand `enforcement.chef` est en service. Aucun musicien ne le lance.
const CHEF_TARGET = projectName === CONDUCTOR || new RegExp(`^${CONDUCTOR}-\\d+$`).test(projectName);
if (pipelineArg === 'routage' && !CHEF_TARGET) gateDie(`--pipeline routage : réservé au tour du chef (« ${CONDUCTOR} »)`, 64, 'routage-musicien');
let CHEF_HANDOFF = null;
if (chefHandoffArg != null) {
  if (!CHEF_TARGET) gateDie(`--chef-handoff : réservé au chef (« ${CONDUCTOR} »)`, 64, 'handoff-musicien');
  CHEF_HANDOFF = HANDOFF_GRANT;
  if (!CHEF_HANDOFF) gateDie('--chef-handoff : jeton absent ou invalide (seul le Routage renvoie une tâche au chef)', 65, 'handoff-jeton');
}
const CHEF_ROUTED = CHEF_TARGET && ENFORCEMENT.chef && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && horsPipelineArg == null && !CHEF_HANDOFF;
if (CHEF_ROUTED && (modelOverride || secondModel)) {
  gateDie(`le tour du chef est en service (pipeline Routage) : les models viennent des cases routage.* de la page Models. ` +
    `Retire --model/--second-model, ou utilise --hors-pipeline "<raison>" (tracé et visible).`, 64, 'model-chef');
}
// 1. Une étape de pipeline ne lance aucun tour (le moteur est seul maître).
if (TURN_STEP) {
  gateDie(`dispatch refusé : ce tour est une étape de pipeline (${TURN_STEP}) — une étape ne lance pas d'autre tour. ` +
    `Si un autre travail est nécessaire, écris-le dans ton artefact : l'utilisateur ou le chef le lancera.`, 65, 'depuis-etape');
}
// 2. Un musicien (pas le chef) ne lance pas de tour sur un projet en service.
const TURN_OF_CHEF = TURN_OF === CONDUCTOR || new RegExp(`^${CONDUCTOR}-\\d+$`).test(TURN_OF || '') || CHEF_SLOT != null;
if (TURN_OF && !TURN_OF_CHEF && ENFORCED && !PIPE_STEP) {
  gateDie(`dispatch refusé : « ${projectName} » est en service (pipelines obligatoires) et ce dispatch vient d'un tour du ` +
    `musicien « ${TURN_OF} ». Seuls le chef, l'utilisateur et le moteur de pipelines lancent un tour sur ce projet.`, 65, 'depuis-musicien');
}
// 3. Lancements internes (étape, branche ou relecture du mode double) sur un
//    projet en service : jeton d'étape signé obligatoire, model conforme.
let STEP_GRANT = null;
if (PIPE_STEP || (ENFORCED && (DUAL_BRANCH || dualSynthesis))) {
  const v = pipeEngine.verifyStepToken(ROOT, STEP_TOKEN);
  if (!v.ok) gateDie(`tour d'étape refusé : ${v.why}`, 65, 'jeton');
  const g = v.payload;
  const allowed = [g.model || null, g.second?.model || null];
  const okModel = DUAL_BRANCH ? allowed.includes(modelOverride || null) : (modelOverride || null) === (g.model || null);
  if (g.project !== projectName) gateDie(`tour d'étape refusé : jeton émis pour « ${g.project} »`, 65, 'jeton');
  if (PIPE_STEP && (g.run !== PIPE_STEP.run || g.key !== PIPE_STEP.key)) gateDie('tour d\'étape refusé : jeton émis pour une autre étape', 65, 'jeton');
  if (!okModel) gateDie(`tour d'étape refusé : model « ${modelOverride || 'défaut'} » ≠ model de la case (« ${g.model || 'défaut du projet'} »)`, 65, 'jeton');
  STEP_GRANT = g;
}
// 0.133.0: the chef's relayed answer ([CHEF_ANSWER], server relay of a
// NEEDS_CHEF_INPUT) to a PROCESS pause goes to that paused run, even on a
// project not in service — the relay carries no --pipeline-resume.
// 0.137.0: a relay of a newer server names what it answers ([RELAIS: pause
// <run> n° <n>] or [RELAIS: question]); the answer then goes to THAT pause
// only — an answer to an ordinary question is never taken for a pause answer,
// and an answer to a pause already settled is dropped (traced), never
// classified as a new request. An older relay (no line) keeps the 0.133.0 rule.
const chefRelay = await import('./chef-relay.mjs');
const RELAY_TAG = chefRelay.relayTag(prompt);
// 2026-12-17: « changer d'approche p-… » sent with --pipeline dev (a Routage task)
// started a NEW run, found no free lane (its lane waited for that very answer) and
// was requeued every ~20 s. A reply that IS a menu word and cites a paused run of
// this project is that run's answer, whatever flag carried it (explicit menu word).
if (pipelineArg && pipelineArg !== 'routage' && !pipelineResumeArg && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && !CHEF_TARGET && horsPipelineArg == null && RELAY_TAG?.kind !== 'question') {
  const said = prompt.replace(chefRelay.RELAY_TAG_STRIP_RE, '').trim();
  const cited = pauseMenu.bareMenuAnswer(said) ? pipeEngine.citedPausedRun(path.join(ROOT, 'logs'), projectName, said) : null;
  if (cited) {
    console.error(`[dispatch] ${projectName} : « ${said.slice(0, 120)} » répond à la pause de ${cited.run} — reprise de cette exécution, pas de nouvelle exécution ${pipelineArg}`);
    pipelineArg = null;
  }
}
const PAUSE_ANSWER_BASE = !pipelineArg && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && !CHEF_TARGET && horsPipelineArg == null;
const IS_CHEF_ANSWER = /^\s*\[CHEF_ANSWER\]/i.test(prompt);
const PIPELINE_RESUME_GIVEN = !!pipelineResumeArg;
/** The process pause a relayed chef answer settles: {run, chefPause}, {stale}, or null. */
function chefAnswerTarget() {
  if (!PAUSE_ANSWER_BASE || PIPELINE_RESUME_GIVEN || !IS_CHEF_ANSWER || RELAY_TAG?.kind === 'question') return null;
  if (RELAY_TAG?.kind === 'pause') return pipeEngine.chefPauseTarget(path.join(ROOT, 'logs'), projectName, RELAY_TAG);
  return pipeEngine.pendingChefPause(path.join(ROOT, 'logs'), projectName);
}
/** A relayed answer that arrived after its pause was settled: traced in the musician's log, no turn. */
function dropStaleChefAnswer(why) {
  const text = `↷ réponse du chef à la pause n° ${RELAY_TAG.n} de ${RELAY_TAG.run} arrivée après coup : ${why} — rien n’est relancé`;
  try { fs.appendFileSync(path.join(ROOT, 'logs', `${projectName}.jsonl`), JSON.stringify({ type: 'system', subtype: 'pipeline_chef_answer_stale', pipeline: { run: RELAY_TAG.run }, n: RELAY_TAG.n, why, text, timestamp: new Date().toISOString() }) + '\n'); } catch {}
  console.log(`[dispatch] ${text}`);
  process.exit(0);
}
let CHEF_PAUSE = chefAnswerTarget();
if (CHEF_PAUSE?.stale) dropStaleChefAnswer(CHEF_PAUSE.stale);
if (CHEF_PAUSE) pipelineResumeArg = CHEF_PAUSE.run;
let PIPE_RESUME = null;    // { run, lane } — paused pipeline run this request resumes (P9)
// 0.137.0: a pause answer that CITES a paused run of this project (« livrer
// sans eux p-… ») answers that run — even when a newer run of the main copy
// hides it, even when the pause waits for the chef. Sent by the chef (its turn,
// its Routage) to a pause waiting for it, with one of its options: the chef's
// decision; otherwise an answer like the user's. Same for --pipeline-resume.
if (!CHEF_PAUSE && PAUSE_ANSWER_BASE && RELAY_TAG?.kind !== 'question') {
  const said = prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').replace(chefRelay.RELAY_TAG_STRIP_RE, '').trim();
  const bare = said.replace(/\bp-\d{8}T\d{6}-[a-z0-9]{4,8}\b/g, ' ').replace(/[\s.!…:,;«»"]+/g, ' ').trim();
  const isPauseReply = !!pauseMenu.matchOptionKey(bare) || /^(reprends|reprendre|on continue|changer (?:de |le )?mod[eè]le?|tester (?:le )?mod[eè]le?)\b/i.test(bare);
  const cited = pipelineResumeArg ? null : isPauseReply ? pipeEngine.citedPausedRun(path.join(ROOT, 'logs'), projectName, said) : null;
  if (cited) pipelineResumeArg = cited.run;
  const byChef = TURN_OF_CHEF || sourceProject === CONDUCTOR;
  if (byChef && pipelineResumeArg && isPauseReply) {
    let st = null;
    try { st = JSON.parse(fs.readFileSync(path.join(ROOT, 'logs', 'runs', pipelineResumeArg, 'run.json'), 'utf8')); } catch { /* unknown run: the engine refuses it */ }
    const t = st?.chefPause?.status === 'pending' ? pipeEngine.chefPauseTarget(path.join(ROOT, 'logs'), projectName, { run: pipelineResumeArg, n: st.chefPause.n }) : {};
    if (t.chefPause) {
      const { parseChefDecision } = await import('./process-pause.mjs');
      if (parseChefDecision(said, t.chefPause).ok) CHEF_PAUSE = t;
    }
  }
}
// A run resumed by the chef (from its turn, its Routage, or its answer to a
// process pause) calls the chef back, even when it forgot --callback
// (2026-10-22). Used by the engine on resumes only (runCallback).
const CHEF_RESUME_CALLBACK = projectName !== CONDUCTOR && (TURN_OF === CONDUCTOR || sourceProject === CONDUCTOR || !!CHEF_PAUSE) ? CONDUCTOR : null;
// 4. Un projet en service ne reçoit pas de model choisi à la main : ce sont les
//    cases de la page Models qui décident (sauf sortie d'urgence tracée).
const AUTO_PIPELINE = ENFORCED && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && horsPipelineArg == null;
if (AUTO_PIPELINE && (modelOverride || secondModel) && !pipelineResumeArg) {
  gateDie(`« ${projectName} » est en service (pipelines obligatoires) : les models viennent des cases de la page Models. ` +
    `Retire --model/--second-model, ou utilise --hors-pipeline "<raison>" (tracé et visible).`, 64, 'model-projet');
}
if ((pipelineArg || pipelineResumeArg) && (PIPE_STEP || DUAL_BRANCH || dualSynthesis)) die('--pipeline est incompatible avec un lancement interne');
if ((pipelineArg || pipelineResumeArg) && (modelOverride || secondModel)) {
  die('--pipeline : les models viennent des cases de la page Models — retire --model/--second-model', 64);
}

// ---------------------------------------------------------------------------
// MODEL EXPLICITE = AUCUN FALLBACK (0.26.0, règle utilisateur)
// ---------------------------------------------------------------------------
// « Si un modèle est précisément demandé, aucun fallback n'est toléré. »
// Un model est explicite quand il arrive par `--model` — y compris depuis une
// file, le pool ou l'API, qui relancent tous dispatch.mjs avec `--model`.
// Dans ce cas : pas de failover NVIDIA, pas de repli codex, pas de défaut
// projet/fleet, et on VÉRIFIE que le CLI sert bien ce model. Indisponible ou
// substitué ⇒ le tour échoue proprement (result is_error, cause explicite), le
// chef est notifié ✕, et rien n'est exécuté par un autre model.
// Sans --model, rien ne change : défauts et failover sur limite comme avant.
// The Chef case is a model chosen on purpose: the same rule applies (0.245.0).
const EXPLICIT_MODEL = modelOverride || CHEF_CASE?.model || null;

/** Le model servi est-il bien celui demandé ? Tolère un suffixe de DATE
 *  (`claude-haiku-4-5` ↔ `claude-haiku-4-5-20251001`), un suffixe entre
 *  crochets (`[1m]`) et un alias nu (`opus`). Surtout PAS un préfixe
 *  quelconque : `claude-opus-5-5` n'est pas `claude-opus-5`. `<synthetic>` =
 *  message fabriqué par le CLI lui-même (notice d'erreur), pas un model. */
function modelMatches(requested, actual) {
  if (!actual || actual === '<synthetic>') return true;
  const norm = (s) => String(s).toLowerCase().replace(/\[.*?\]$/, '').trim();
  const r = norm(requested), a = norm(actual);
  if (a === r) return true;
  const dated = (long, short) => long.startsWith(short) && /^-\d{8}$/.test(long.slice(short.length));
  if (dated(a, r) || dated(r, a)) return true;
  if (/^(opus|sonnet|haiku|fable)$/.test(r)) return a.startsWith(`claude-${r}-`);
  return false;
}

// ---------- paths -----------------------------------------------------------

const LOGS = path.join(ROOT, 'logs');
fs.mkdirSync(LOGS, { recursive: true });

// End of EVERY turn (0.58.0): Routage tasks waiting for a result that is now in
// a log are launched mechanically, without waiting for the chef's wake-up turn
// (which never came for tasks the Routage launched itself: the fleet froze).
// process.exit is only called once the log stream is flushed (endLogAndExit),
// so this turn's own result is visible. Internal step / branch processes are
// part of a parent's turn and do not release.
if (!PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && process.env.ORCH_NO_PENDING_RELEASE !== '1') {
  let pendingReleased = false;
  const releasePending = () => {
    if (pendingReleased) return;
    pendingReleased = true;
    // Runs held by an infrastructure failure, due again (phase 0 a).
    try {
      if (readRetries(LOGS).length) for (const l of sweepRetries({ root: ROOT, logsDir: LOGS }).launched) console.error(`[dispatch] exécution en attente de relance relancée : ${l.run} (${l.project}) — ${l.why}`);
    } catch (e) { console.error(`[dispatch] relance des exécutions en attente (pannes d’infrastructure) : ${e.message}`); }
    // 0.178.0: a swarm whose last member just ended is closed and reported once
    // to the chef (swarm.mjs sweep, detached: this hook cannot wait for it).
    try {
      if (listSwarms(LOGS).length) {
        const c = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'swarm.mjs'), 'sweep'], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
        c.on('error', () => {}); c.unref();
      }
    } catch (e) { console.error(`[dispatch] clôture des essaims : ${e.message}`); }
    // 0.182.0, user rule (2026-11-15): « il faut passer en prod dès qu'une
    // release est dispo, pas besoin de mon accord ». A delivered version of a
    // project with a declared service (restartOnDelivery) is restarted when
    // nobody uses it (service-rollout.mjs sweep, detached).
    try {
      const pj = project?.path ? path.join(project.path, '.orchestrateur', 'pipeline.json') : null;
      if (pj && fs.existsSync(pj) && /"restartOnDelivery"\s*:\s*true/.test(fs.readFileSync(pj, 'utf8'))) {
        const c = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'service-rollout.mjs'), 'sweep', '--project', project.name], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
        c.on('error', () => {}); c.unref();
      }
    } catch (e) { console.error(`[dispatch] mise en service des versions livrées : ${e.message}`); }
    try {
      if (!readPending(LOGS).length) return;
      const r = releaseReady({ root: ROOT, logsDir: LOGS, dispatchScript: fileURLToPath(import.meta.url) });
      for (const l of r.launched) console.error(`[dispatch] tâche en attente ${l.skipped ? `non relancée (${l.skipped})` : `relancée : ${l.projet}${l.reprise ? ` — reprise ${l.reprise}` : ''}`} [${l.label || l.id}]`);
    } catch (e) { console.error(`[dispatch] libération des tâches en attente : ${e.message}`); }
  };
  const realExit = process.exit.bind(process);
  process.exit = (code) => { releasePending(); return realExit(code); };
  process.once('beforeExit', releasePending);
}

// Kill-switch failover : si logs/no-failover existe, aucune bascule de modèle.
const NO_FAILOVER = fs.existsSync(path.join(LOGS, 'no-failover'));

// Une BRANCHE du mode double ne touche à rien de ce qui appartient au musicien :
// ni son log (le pump interpréterait son result comme la fin du tour), ni sa
// session, ni son .pid. Tout va dans logs/dual/<run>/<role>.*, session neuve.
const DUAL_DIR = DUAL_BRANCH ? path.join(LOGS, 'dual', DUAL_BRANCH.run) : null;
if (DUAL_DIR) fs.mkdirSync(DUAL_DIR, { recursive: true });
// Un tour d'ÉTAPE (pipelines, 0.48.0) non plus : son log, son .pid et sa session
// (une par exécution et par groupe/model, plan §2.2) sont sous logs/runs/<run>/.
// La relecture d'un mode double DANS une étape écrit aussi dans le log d'étape.
const STEP_DIR = PIPE_STEP ? path.join(LOGS, 'runs', PIPE_STEP.run) : null;
if (STEP_DIR) fs.mkdirSync(STEP_DIR, { recursive: true });
let logPath     = DUAL_DIR ? path.join(DUAL_DIR, `${DUAL_BRANCH.role}.jsonl`)   : STEP_DIR ? path.join(STEP_DIR, `${PIPE_STEP.key}.jsonl`) : path.join(LOGS, `${projectName}.jsonl`);
// A hand-off turn has its own session (0.100.1): it never resumes the chef's
// session — a pool slot may be running a turn on it — nor replaces its sidecar.
let sessionPath = DUAL_DIR ? path.join(DUAL_DIR, `${DUAL_BRANCH.role}.session`) : STEP_DIR ? path.join(STEP_DIR, `${pipelineSession || PIPE_STEP.key}.session`)
  : CHEF_HANDOFF ? path.join(LOGS, 'runs', CHEF_HANDOFF.run, 'handoff.session') : path.join(LOGS, `${projectName}.session`);
if (CHEF_HANDOFF) { try { fs.mkdirSync(path.dirname(sessionPath), { recursive: true }); } catch {} }
let pidPath     = DUAL_DIR ? path.join(DUAL_DIR, `${DUAL_BRANCH.role}.pid`)     : STEP_DIR ? path.join(STEP_DIR, `${PIPE_STEP.key}.pid`) : path.join(LOGS, `${projectName}.pid`);

// Turn id (0.67.0). The dual-mode review prolongs the turn its parent opened
// (same musician log, no request of its own): it inherits the parent's id.
// Any other dispatch — including one launched from a turn's Bash tool, which
// inherits the variable — is a turn of its own.
const TURN_ID = dualSynthesis && /^t-[\w-]{6,64}$/.test(process.env.ORCH_TURN_ID || '')
  ? process.env.ORCH_TURN_ID
  : `t-${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)}-${crypto.randomBytes(4).toString('hex')}`;
process.env.ORCH_TURN_ID = TURN_ID;
/** Adds `orch_turn` to each JSON line written (cheap string insertion, no re-parse). */
function tagLine(l) {
  if (REQ?.task && /^\s*\{/.test(l) && l.includes('"user_prompt"') && !l.includes('"taskId"')) {
    try { const ev = JSON.parse(l); if (ev.type === 'user_prompt') l = JSON.stringify({ ...ev, ...taskTag(ev) }); } catch {}
  }
  if (!/^\s*\{/.test(l) || l.includes('"orch_turn"')) return l;
  return l.replace(/^(\s*)\{\s*\}?/, (m, sp) => (m.replace(/\s/g, '') === '{}' ? `${sp}{"orch_turn":"${TURN_ID}"}` : `${sp}{"orch_turn":"${TURN_ID}",`));
}
/**
 * The CLI's stderr used to be written raw into the JSONL: invisible to every
 * reader, and a chunk without its newline glued the next JSON line to it (the
 * whole event lost). Each stderr line becomes a `system/stderr` event (0.67.0).
 */
function stderrSink(stream, origin) {
  let tail = '';
  const emit = (line) => { if (line.trim()) stream.write(JSON.stringify({ type: 'system', subtype: 'stderr', origin, text: line.slice(0, 4000), timestamp: new Date().toISOString() }) + '\n'); };
  return {
    push(chunk) {
      const lines = (tail + chunk.toString('utf8')).split(/\r?\n/);
      tail = lines.pop() ?? '';
      for (const l of lines) emit(l);
    },
    flush() { if (tail) { emit(tail); tail = ''; } },
  };
}
function tagTurnLines(stream) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => write(typeof chunk === 'string' ? chunk.split('\n').map(tagLine).join('\n') : chunk, ...rest);
  return stream;
}

let sessionId = null;
if (!DUAL_BRANCH) { try { sessionId = fs.readFileSync(sessionPath, 'utf8').trim() || null; } catch {} }

// Dossier de travail : celui du projet, sauf pour une branche du mode double
// (sa copie isolée — un worktree sous logs/dual/wt/, rien d'autre n'est admis).
let WORK_DIR = project.path;
if (dualCwdArg) {
  const wtRoot = path.resolve(LOGS, 'dual', 'wt') + path.sep;
  const wanted = path.resolve(dualCwdArg);
  if (!DUAL_BRANCH || !wanted.startsWith(wtRoot) || !fs.existsSync(wanted)) die(`--dual-cwd refusé : ${dualCwdArg}`);
  WORK_DIR = wanted;
}
// P9: a step of a run that works in a lane runs in that lane's worktree. The
// lane number comes from the run's state (written by the engine); the folder
// is recomputed here, never read from a file.
let STEP_LANE = null;
if (PIPE_STEP) {
  let st = null; try { st = JSON.parse(fs.readFileSync(path.join(STEP_DIR, 'run.json'), 'utf8')); } catch { /* no state: main checkout */ }
  const k = Number(st?.lane?.k) || 0;
  if (k >= 1 && st.project === projectName) {
    const d = (await import('./lanes.mjs')).laneDir(ROOT, project, k);
    if (!fs.existsSync(path.join(d, '.git'))) die(`tour d'étape : le couloir ${k} de ${projectName} est introuvable (${d})`, 66);
    WORK_DIR = d;
    STEP_LANE = k;
  }
}

// Demandes d'autorisation interactives (0.45.0). Délai de réponse : 5 min par
// défaut, `permissionTimeoutMin` du projet puis de `defaults` (config.json, lu
// seulement), ORCH_PERM_TIMEOUT_MS pour les tests. Désactivables sans
// redéploiement : `defaults.permissionPrompts: false` (ou celui du projet).
const PERMISSION_PROMPTS = process.env.ORCH_PERM_DISABLE !== '1' &&
  (project.permissionPrompts ?? config.defaults?.permissionPrompts ?? true) !== false;
const PERMISSION_TIMEOUT_MS = Number(process.env.ORCH_PERM_TIMEOUT_MS) > 0
  ? Number(process.env.ORCH_PERM_TIMEOUT_MS)
  : Math.round(60_000 * (Number(project.permissionTimeoutMin) > 0 ? Number(project.permissionTimeoutMin)
    : Number(config.defaults?.permissionTimeoutMin) > 0 ? Number(config.defaults.permissionTimeoutMin) : 5));

// ============================================================================
// FAILOVER CORE — deterministic, no IA in the loop. See top-of-file comment.
// ============================================================================

// Fleet-wide flag. Contains a single ISO-8601 timestamp: the moment the
// Claude session limit is expected to reset. Presence alone means nothing —
// only `now < contents` means "limited". An expired flag is deleted on read,
// which is what makes the return to Claude automatic.
const LIMIT_FLAG_PATH = path.join(LOGS, 'claude-limited.until');

// Model used for the failover leg. Explicit per the fleet spec; a project's
// own codexModel (or the config default) still wins if one is configured.
const FAILOVER_CODEX_MODEL = 'gpt-5.6-sol';

// Conservative fallback when the reset time can't be parsed out of the
// message. Long enough to stop hammering a dead account, short enough that
// an over-estimate costs at most one hour of codex routing.
const LIMIT_FALLBACK_MS = 60 * 60 * 1000;

// Never trust a parsed reset further out than this. Guards against a
// misparse pinning the whole fleet on codex for days.
const LIMIT_MAX_MS = 24 * 60 * 60 * 1000;

// Limit phrases and detectClaudeLimit live in scripts/claude-limit.mjs (0.177.0),
// shared with the real-availability check that lifts a stale marker.

/**
 * Extract the reset instant from a limit message.
 * Handles "resets 3pm", "resets at 3:30 PM", "resets at 15:00" and an
 * embedded ISO timestamp. Returns a Date, or null when nothing parses.
 *
 * Times are read as LOCAL time — that is how the CLI prints them.
 */
function parseResetTime(text, now = new Date()) {
  if (typeof text !== 'string' || !text) return null;

  // Form 1: an explicit ISO timestamp — unambiguous, prefer it.
  const isoMatch = /resets?\b[^\n]{0,20}?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)/i.exec(text);
  if (isoMatch) {
    const d = new Date(isoMatch[1].replace(' ', 'T'));
    if (!Number.isNaN(d.getTime())) return clampReset(d, now);
  }

  // Form 2: a wall-clock time, optionally with am/pm.
  const clockMatch = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (clockMatch) {
    let hour = parseInt(clockMatch[1], 10);
    const minute = clockMatch[2] ? parseInt(clockMatch[2], 10) : 0;
    const meridiem = clockMatch[3] ? clockMatch[3].toLowerCase() : null;
    if (Number.isFinite(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      if (meridiem === 'pm' && hour < 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
      if (hour <= 23) {
        const d = new Date(now);
        d.setHours(hour, minute, 0, 0);
        return clampReset(d, now);
      }
    }
  }
  return null;
}

/** Force a parsed reset into a sane window: strictly in the future (a time
 *  already past today means tomorrow), and never beyond LIMIT_MAX_MS. */
function clampReset(date, now = new Date()) {
  let ms = date.getTime();
  if (Number.isNaN(ms)) return null;
  // A wall-clock time earlier than now refers to tomorrow (e.g. "resets 2am"
  // read at 11pm). Reset instants are always ahead of us.
  if (ms <= now.getTime()) ms += 24 * 60 * 60 * 1000;
  const maxMs = now.getTime() + LIMIT_MAX_MS;
  if (ms > maxMs) ms = maxMs;
  return new Date(ms);
}

/**
 * Read the fleet limit flag.
 * Returns a Date while the limit is still in effect, or null.
 * SIDE EFFECT (intended): an expired or unreadable flag is deleted, so the
 * fleet returns to Claude automatically at reset time.
 */
function readClaudeLimitFlag() {
  let raw;
  try { raw = fs.readFileSync(LIMIT_FLAG_PATH, 'utf8').trim(); }
  catch { return null; }                        // no flag = not limited

  const until = new Date(raw);
  if (!raw || Number.isNaN(until.getTime())) {
    // Corrupt flag: refuse to strand the fleet on codex forever.
    console.error(`[FAILOVER] unreadable ${LIMIT_FLAG_PATH} ("${raw}") — clearing, routing Claude normally`);
    clearClaudeLimitFlag();
    return null;
  }
  if (Date.now() >= until.getTime()) {
    console.error(`[FAILOVER] Claude limit expired at ${until.toISOString()} — clearing flag, back to Claude`);
    clearClaudeLimitFlag();
    return null;
  }
  return until;
}

/** What a turn states about the end of a limit: the instant, or that nobody gave one
 *  (the marker then holds a fallback delay, never to be announced as a time). */
const statedEnd = (until, known) => (known
  ? { text: `jusqu'à ${until.toISOString()}`, fields: { limited_until: until.toISOString() } }
  : { text: '(heure de fin inconnue)', fields: { limit_end_unknown: true } });
/** Beside the marker: the instant it holds when that instant is only the fallback. */
const LIMIT_ESTIMATED_PATH = `${LIMIT_FLAG_PATH}.estimated`;
const isEstimatedEnd = (until) => {
  try { return fs.readFileSync(LIMIT_ESTIMATED_PATH, 'utf8') === until.toISOString(); } catch { return false; }
};

/** Persist the reset instant. Returns the Date actually written. */
function writeClaudeLimitFlag(resetAt) {
  const until = resetAt instanceof Date && !Number.isNaN(resetAt.getTime())
    ? resetAt
    : new Date(Date.now() + LIMIT_FALLBACK_MS);   // parsing failed → conservative
  try {
    if (until !== resetAt) fs.writeFileSync(LIMIT_ESTIMATED_PATH, until.toISOString());
    // Temp + rename: a concurrent dispatch must never read a half-written
    // timestamp and conclude the flag is corrupt.
    const tmp = LIMIT_FLAG_PATH + '.tmp';
    fs.writeFileSync(tmp, until.toISOString());
    fs.renameSync(tmp, LIMIT_FLAG_PATH);
  } catch (e) {
    // Even if persisting fails, this dispatch still fails over to codex —
    // we just lose the fleet-wide short-circuit for other projects.
    console.error(`[FAILOVER] could not write ${LIMIT_FLAG_PATH}: ${e.message}`);
  }
  return until;
}

function clearClaudeLimitFlag() {
  try { fs.unlinkSync(LIMIT_FLAG_PATH); } catch {}
}

/** Model the codex LAST-RESORT leg will use — resolved the same way runCodex
 *  does, so the log line never disagrees with what actually runs. */
function failoverCodexModel() {
  return project.codexModel || config.defaults?.codexModel || FAILOVER_CODEX_MODEL;
}

/** Model par défaut de codex, tel que son config.toml le déclare (clé `model`
 *  de premier niveau, avant toute section `[…]`). Sert UNIQUEMENT à tracer dans
 *  le log le model qu'utilisera codex quand on ne lui en passe pas ; null si
 *  illisible. `CODEX_HOME` est respecté comme le fait codex lui-même. */
function readCodexConfigModel() {
  const home = process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.codex');
  try {
    const text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    const top = text.split(/^\s*\[/m)[0];
    const m = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(top);
    return m ? m[1] : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// NVIDIA failover cascade (codage-first) — direct OpenAI-compatible client.
// Not routed through codex: codex 0.147.0 requires the Responses API and
// NVIDIA only serves chat/completions (see top-of-file header for the full
// reasoning). This is a SINGLE-SHOT completion leg — no tool-use, no callback.
// ---------------------------------------------------------------------------

/** Cascade definition. Ordered: model N+1 is tried ONLY if model N fails.
 *  A function (not a const) so the early --test-failover gate can call it
 *  before any module-level const is initialised (no temporal-dead-zone). */
function nvidiaFailoverConfig() {
  return {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    // IDs must exist in GET /v1/models (checked against a snapshot by
    // _test_nvidia_cascade.mjs). Keep the header in sync.
    cascade: [
      'moonshotai/kimi-k3.1-pro',            // 1 — primary coder
      'poolside/laguna-xs-2.1',              // 2 — strong coder (DeepSeek left the catalogue)
      'nvidia/nemotron-3-ultra-550b-a55b',   // 3 — large generalist
      'minimaxai/minimax-m3.1-flash',        // 4 — fast last rung
    ],
    maxTokens: 4096,
    timeoutMs: 120_000,
  };
}

/** Read NVIDIA_API_KEY from process.env first, then I:\orchestrateur\.env.
 *  NEVER logged. Returns the key string or null. */
/** Clé d'un fournisseur : environnement du parent, sinon .env (jamais affichée). */
function loadProviderKey(name) {
  if (process.env[name] && process.env[name].trim()) return process.env[name].trim();
  try {
    const m = new RegExp(`^\\s*${name}\\s*=\\s*(.+)$`, 'm').exec(fs.readFileSync(path.join(ROOT, '.env'), 'utf8'));
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch { return ''; }
}

function loadNvidiaKey() {
  if (process.env.NVIDIA_API_KEY && process.env.NVIDIA_API_KEY.trim()) {
    return process.env.NVIDIA_API_KEY.trim();
  }
  try {
    const raw = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*NVIDIA_API_KEY\s*=\s*(.*)$/.exec(line);
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch {}
  return null;
}

/**
 * One OpenAI-compatible chat/completions call to NVIDIA. Resolves (never
 * rejects) to { ok:true, text, usage, model } or { ok:false, error }.
 * The key rides the Authorization header to integrate.api.nvidia.com only.
 */
function nvidiaChat({ baseUrl, model, messages, apiKey, maxTokens, timeoutMs }) {
  return new Promise((resolve) => {
    let body;
    try { body = JSON.stringify({ model, messages, temperature: 0, max_tokens: maxTokens, stream: false }); }
    catch (e) { resolve({ ok: false, error: `body: ${e.message}` }); return; }
    let req;
    try {
      req = https.request(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { data += c; if (data.length > 8_000_000) { try { req.destroy(); } catch {} } });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            // Truncate + collapse: upstream errors can be verbose, and we log
            // them — must never risk echoing a header/token back out.
            resolve({ ok: false, error: `HTTP ${res.statusCode}: ${data.slice(0, 200).replace(/\s+/g, ' ')}` });
            return;
          }
          try {
            const j = JSON.parse(data);
            const text = j.choices?.[0]?.message?.content ?? '';
            resolve({ ok: true, text, usage: j.usage || null, model: j.model || model });
          } catch (e) { resolve({ ok: false, error: `parse: ${e.message}` }); }
        });
      });
    } catch (e) { resolve({ ok: false, error: `request: ${e.message}` }); return; }
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch {} resolve({ ok: false, error: `timeout after ${timeoutMs}ms` }); });
    req.end(body);
  });
}

/**
 * The failover leg: walk the NVIDIA cascade, emit Claude-schema events so the
 * viewer/reducer/callback pipeline is unaffected, and exit. If the whole
 * cascade is down (or the key is missing) fall through ONCE to codex/gpt-5.6-sol
 * (OAuth, tool-use) as the absolute last resort. Terminates the process.
 */
async function runNvidiaFailover() {
  const cfg    = nvidiaFailoverConfig();
  const apiKey = loadNvidiaKey();
  const fakeSid = `nvidia-${crypto.randomUUID()}`;

  if (!apiKey) {
    console.error('[FAILOVER] NVIDIA_API_KEY not found in env or .env — last resort codex/gpt-5.6-sol');
    try {
      logStream.write(JSON.stringify({
        type: 'system', subtype: 'failover-note',
        note: 'nvidia_key_missing', to: `codex/${FAILOVER_CODEX_MODEL}`,
        timestamp: new Date().toISOString(),
      }) + '\n');
    } catch {}
    runCodex(true);
    return;
  }

  logStream.write(JSON.stringify({
    type: 'system', subtype: 'init', session_id: fakeSid,
    provider: 'nvidia', failover: true,
    model: cfg.cascade[0], cascade: cfg.cascade,
    timestamp: new Date().toISOString(),
  }) + '\n');

  const messages = [
    { role: 'system', content:
        'You are a coding assistant acting as a FAILOVER for a headless agent whose primary model is temporarily unavailable. '
      + `You are working on the project at ${project.path}. In this failover mode you CANNOT execute shell commands or edit files — `
      + 'answer with concrete, complete code and clear step-by-step instructions the operator can apply directly. Prioritise correctness.' },
    { role: 'user', content: prompt },
  ];

  for (let i = 0; i < cfg.cascade.length; i++) {
    const model = cfg.cascade[i];
    console.error(`[FAILOVER] NVIDIA cascade ${i + 1}/${cfg.cascade.length}: ${model} for ${projectName}`);
    const r = await nvidiaChat({ baseUrl: cfg.baseUrl, model, messages, apiKey, maxTokens: cfg.maxTokens, timeoutMs: cfg.timeoutMs });

    if (r.ok && r.text && r.text.trim()) {
      logStream.write(JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: r.text }] },
        provider: 'nvidia', model, timestamp: new Date().toISOString(),
      }) + '\n');
      logStream.write(JSON.stringify({
        type: 'result', subtype: 'success', is_error: false,
        result: r.text, session_id: fakeSid, num_turns: 1,
        usage: r.usage
          ? { input_tokens: r.usage.prompt_tokens ?? 0, output_tokens: r.usage.completion_tokens ?? 0 }
          : {},
        provider: 'nvidia', model, failover: true, cascade_index: i,
        timestamp: new Date().toISOString(),
      }) + '\n');
      console.error(`[FAILOVER] NVIDIA ${model} answered ${projectName} (cascade rung ${i + 1})`);
      try { fs.unlinkSync(pidPath); } catch {}
      endLogAndExit(0);
      return;
    }

    console.error(`[FAILOVER] NVIDIA ${model} failed for ${projectName}: ${r.error || 'empty response'} — advancing cascade`);
    try {
      logStream.write(JSON.stringify({
        type: 'system', subtype: 'failover-note',
        note: 'nvidia_model_failed', model,
        error: (r.error || 'empty response').slice(0, 200),
        timestamp: new Date().toISOString(),
      }) + '\n');
    } catch {}
  }

  // Every NVIDIA rung is down. One last rung — codex/gpt-5.6-sol via OAuth —
  // restores tool-use rather than losing the turn outright.
  console.error(`[FAILOVER] entire NVIDIA cascade failed for ${projectName} — last resort codex/${FAILOVER_CODEX_MODEL}`);
  try {
    logStream.write(JSON.stringify({
      type: 'system', subtype: 'failover-note',
      note: 'nvidia_cascade_exhausted', to: `codex/${FAILOVER_CODEX_MODEL}`,
      timestamp: new Date().toISOString(),
    }) + '\n');
  } catch {}
  runCodex(true);
}

/**
 * Self-test for the NVIDIA leg. Hits the live endpoint but touches NO project
 * log / sidecar / pid file and NEVER sets the limit flag. Exits 0 if at least
 * one probed model answered, 1 otherwise. Never prints the key.
 */
async function runFailoverSelfTest() {
  const cfg    = nvidiaFailoverConfig();
  const apiKey = loadNvidiaKey();
  console.error('[test-failover] NVIDIA failover self-test — no project logs touched, no limit flag set');
  if (!apiKey) { console.error('[test-failover] FAIL: NVIDIA_API_KEY not found in env or .env'); process.exit(1); }
  console.error(`[test-failover] key loaded (length=${apiKey.length}); cascade = ${cfg.cascade.join(' -> ')}`);

  // Default: probe only the primary rung — enough to prove the leg.
  // --test-failover-all walks every rung so an operator can check the lot.
  // maxTokens is generous: several cascade models are REASONING models that
  // spend hidden tokens before emitting visible content — a tiny cap makes
  // them return empty (finish_reason "length"), which is a false negative.
  const all = process.argv.includes('--test-failover-all');
  const models = all ? cfg.cascade : [cfg.cascade[0]];
  const messages = [{ role: 'user', content: 'Reply with the single word PONG and nothing else.' }];

  let anyOk = false;
  for (const model of models) {
    const t0 = Date.now();
    const r = await nvidiaChat({ baseUrl: cfg.baseUrl, model, messages, apiKey, maxTokens: 256, timeoutMs: 90_000 });
    const ms = Date.now() - t0;
    const text = (r.text || '').trim();
    // Match the real leg: ok transport + empty content counts as a failure.
    if (r.ok && text) { anyOk = true; console.error(`[test-failover] OK   ${model} (${ms}ms): ${JSON.stringify(text.slice(0, 40))}`); }
    else               console.error(`[test-failover] FAIL ${model} (${ms}ms): ${r.ok ? 'empty content' : r.error}`);
  }
  process.exit(anyOk ? 0 : 1);
}

// ---------- musicien occupé ⇒ file, jamais un second --resume ---------------
//
// Deux `claude --resume` sur la même session, c'est au mieux deux tours qui
// s'écrasent, au pire une session corrompue. Le serveur possède déjà une file
// par musicien (`dispatchQueue`) : on la lui confie plutôt que de spawner.
// Serveur injoignable ⇒ ancien comportement + avertissement explicite : la
// file est un confort, pas un point de panne.

function pidAliveFor(name) {
  const p = path.join(LOGS, `${name}.pid`);
  try {
    const st = fs.statSync(p);
    if (Date.now() - st.mtimeMs > 12 * 60 * 60 * 1000) return null;   // sidecar périmé
    const pid = Number(fs.readFileSync(p, 'utf8').trim());
    if (!Number.isFinite(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); return pid; }
    catch (e) { return e.code === 'EPERM' ? pid : null; }
  } catch { return null; }
}

function postQueueIfBusy(extra = {}, route = '/api/dispatch') {
  return new Promise((resolve) => {
    let token;
    try { token = fs.readFileSync(path.join(ROOT, '.token'), 'utf8').trim(); }
    catch { return resolve(null); }
    // --no-escalate travels in the queued text itself: the engine reads the phrase.
    const queued = NO_ESCALATE ? `${prompt}\n\n(Pas de montée en complet.)` : prompt;
    const payload = { project: projectName, prompt: queued, queueIfBusy: true, ...extra };
    if (callbackProject)   payload.callback = callbackProject;
    if (sourceProject)     payload.source   = sourceProject;
    // The entry keeps who asked: once drained, no chef turn is left to tell it.
    else if (TURN_OF_CHEF && projectName !== CONDUCTOR) payload.source = CONDUCTOR;
    if (modelOverride)     payload.model    = modelOverride;
    if (providerOverride)  payload.provider = providerOverride;
    // --new-session voyage avec l'entrée de file : il prendra effet au lancement.
    if (NEW_SESSION)       payload.newSession = true;
    // The context decision is taken when the turn really runs (0.99.0).
    if (SAME_TASK)         payload.sameTask = true;
    if (FORCE_RESUME)      payload.resumeSession = true;
    // L'origine (quel tour de chef attend ce résultat) voyage avec l'entrée de
    // file : une demande qui patiente ne doit pas perdre à qui elle répond.
    if (CHEF_SLOT != null) payload.slot   = CHEF_SLOT;
    if (CHEF_TICKET)       payload.ticket = CHEF_TICKET;
    if (imagePaths.length) payload.attachmentPaths = imagePaths;
    if (videoPaths.length) payload.videoPaths      = videoPaths;
    // Déjà observée ici : le serveur ne la compte pas une seconde fois.
    if (obsId)             payload.obsId           = obsId;
    // Mode double : la demande garde ses deux models en file d'attente.
    if (secondModel)       payload.secondModel     = secondModel;
    if (secondProvider)    payload.secondProvider  = secondProvider;
    if (secondModel)       payload.dualMode        = dualMode;
    // Pipelines (0.48.0) : la demande garde son pipeline en file d'attente.
    if (pipelineArg)       payload.pipeline        = pipelineArg;
    if (pipelineResumeArg) payload.pipelineResume  = pipelineResumeArg;
    // A resume queued by the chef keeps calling it back once drained.
    if (pipelineResumeArg && !callbackProject && CHEF_RESUME_CALLBACK) payload.callback = CHEF_RESUME_CALLBACK;
    if (horsPipelineArg != null) payload.horsPipeline = horsPipelineArg;
    if (pipelineModeArg)   payload.pipelineMode    = pipelineModeArg;
    // Lanes (0.101.0): affinity, declared resources and the rule that made it wait.
    if (LANE_ARG != null)  payload.lane            = LANE_ARG;
    if (ressourcesArg)     payload.ressources      = ressourcesArg;
    if (QUEUE_EXCLUSIVE)   payload.exclusive       = QUEUE_EXCLUSIVE;
    if (REQ?.task)         payload.taskId          = REQ.task;
    // 0.148.0: an answer to a pause passes before the ordinary tasks of the queue.
    if (!extra.heldBy && queuedPauseReply()) payload.pauseReply = true;
    // 0.212.0 (scripts/queue-spool.mjs): a server restarting or answering an
    // error never loses the task — it is written to logs/queue-spool/ and the
    // server queues it at boot. The id travels from the first try: a post the
    // server took but answered late is not queued twice.
    payload.spoolId = newSpoolId();
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    // Only where the task was lost before: a drained head (--no-queue-if-busy)
    // or a hold sent back to the queue. Elsewhere the dispatch still waits on
    // its turn lock and runs the task itself, as before.
    const spoolIt = (why) => {
      if (!FROM_QUEUE && route !== '/api/queue-held') return done(null);
      try {
        spoolQueuePost(LOGS, { route, payload });
        console.error(`[dispatch] ${projectName} : ${why} — tâche gardée sur disque (logs/queue-spool/${payload.spoolId}.json), remise en file par le serveur à son démarrage`);
        if (REQ?.task) { try { REQ.mod.ackTask(LOGS, REQ.task, { where: 'queue', queueId: null }); REQ.handed = true; } catch {} }
        done({ ok: true, queued: true, spooled: true, id: payload.spoolId, ...(extra.heldBy ? { held: true } : {}) });
      } catch (e) {
        console.error(`[dispatch] ${projectName} : ${why} ; mise en attente sur disque impossible : ${e.message}`);
        done(null);
      }
    };
    const body = Buffer.from(JSON.stringify(payload));
    const req = http.request({
      hostname: '127.0.0.1', port: Number(process.env.ORCH_PORT) || 7777, path: route, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orchestrator-Token': token,
        'Content-Length': body.length,
      },
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        if (res.statusCode !== 202 && res.statusCode !== 200) return shouldSpool(res.statusCode) ? spoolIt(`le serveur répond ${res.statusCode}`) : done(null);
        let r = null; try { r = JSON.parse(buf); } catch {}
        // Acknowledgement of a registered task (phase 1): queued, or handed to the server.
        if (REQ?.task && (r?.queued || r?.direct)) { try { REQ.mod.ackTask(LOGS, REQ.task, r.queued ? { where: 'queue', queueId: r.id || null } : { where: 'server', pid: r.pid || null }); REQ.handed = true; } catch {} }
        done(r);
      });
    });
    req.on('error', (e) => spoolIt(`serveur injoignable (${e.code || e.message})`));
    req.setTimeout(5000, () => { try { req.destroy(); } catch {} spoolIt('pas de réponse du serveur en 5 s'); });
    req.end(body);
  });
}

/**
 * 0.148.0: is this dispatch an answer to a paused pipeline run? The chef's relay
 * of a pause, --pipeline-resume (also set by [CHEF_ANSWER]), the lane resume
 * decided above, or a menu word while a run of this project waits for it. Such
 * an answer queued behind a busy lane goes before the ordinary tasks: queued at
 * the end, the paused run stayed paused for hours (production, 2026-10-26).
 */
function queuedPauseReply() {
  if (RELAY_TAG?.kind === 'question') return false;
  if (pipelineResumeArg || CHEF_PAUSE || PIPE_RESUME || RELAY_TAG?.kind === 'pause') return true;
  if (!pausedReplyKind(prompt)) return false;
  try { return lanesMod.pausedPipelineRuns(LOGS, projectName).some(c => c.held); } catch { return false; }
}

/**
 * 0.144.0 (scripts/queue-requeue.mjs): a task launched from the queue (or with
 * --queue-if-busy) that its lane cannot take right now goes back to the queue —
 * at the head when it came from it — instead of being refused and lost. Called
 * before anything is written to the musician's log; returns only when the
 * server cannot take it back (then the old visible refusal follows).
 */
async function holdInQueue(heldBy, { direct = false } = {}) {
  if (!FROM_QUEUE && !queueIfBusy && !direct) return;
  const RQ = await import('./queue-requeue.mjs');
  const r = await postQueueIfBusy({ heldBy, ...(FROM_QUEUE ? { front: true } : {}) }, '/api/queue-held');
  if (!r?.queued || !r.held) { console.error(`[dispatch] ${projectName} : ${heldBy.why} — serveur injoignable ou antérieur à 0.144.0 (redémarrage nécessaire), la tâche ne peut pas être remise en file`); return; }
  try { fs.appendFileSync(path.join(LOGS, `${projectName}.jsonl`), JSON.stringify({ orch_turn: TURN_ID, ...RQ.heldEvent(heldBy, { front: FROM_QUEUE, title: prompt }), queueId: r.id || null, ...(REQ?.task ? { taskId: REQ.task } : {}), timestamp: new Date().toISOString() }) + '\n'); } catch {}
  console.log(`[dispatch] ${projectName} — ${heldBy.why} ; remise ${FROM_QUEUE ? 'en tête de' : 'dans la'} file (${r.id || '?'})`);
  process.exit(0);
}

/**
 * 0.232.0 (queue-requeue.mjs verifyBlocker): the hold of a task from the queue (or
 * --queue-if-busy) while a detached verification or a delivery uses the main
 * checkout, or null. Such a task never takes lane 0: a free worktree lane takes it,
 * otherwise it goes back to the queue, held, with the job named. An answer to a
 * pause, a chef answer and the turn's own end notices are never held.
 */
let verifyHoldOf = null;   // () => hold | null, set by loadVerifyHold for an eligible task
async function loadVerifyHold() {
  const eligible = (FROM_QUEUE || queueIfBusy) && projectName !== CONDUCTOR && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis
    && !PENDING_NOTICES_ONLY && !pipelineResumeArg && !CHEF_PAUSE && !PIPE_RESUME && !/^\s*\[CHEF_ANSWER\]/i.test(prompt);
  if (!eligible) { verifyHoldOf = null; return; }
  try {
    const [{ readJobs }, RQ] = await Promise.all([import('./verify-job.mjs'), import('./queue-requeue.mjs')]);
    // Re-read at each call: the lane wait below polls it until the job ends.
    verifyHoldOf = () => { try { return RQ.verifyBlocker({ jobs: readJobs(ROOT), project: projectName }); } catch { return null; } };
  } catch (e) { verifyHoldOf = null; console.error(`[dispatch] ${projectName} : vérifications illisibles (${e.message}) — aucune retenue`); }
}
const verifyHoldNow = () => (verifyHoldOf ? verifyHoldOf() : null);

// ---------- requests registry (Routage v3, phase 1) --------------------------
// User decisions 1 and 8 (2026-10-19, docs/ROUTAGE-SYNTHESE.md §3.4): a chef
// turn is a request of logs/requests/ (created, or continued by
// ORCH_REQUEST_ID: answer, retry); a dispatch launched from it is one of its
// tasks, acknowledged once its user_prompt is written (`taskId`). Recording
// only: nothing here changes the turn, except refusing a second launch of the
// same --task-id (already in the log or in the queue).
let REQ = null;   // { mod, request, chef?: {offset}, task?: 'r-…#n', ack?, handed? }
let backoffMod = null;
if (!PIPE_STEP && !DUAL_BRANCH && !dualSynthesis) {
  let mod = null;
  try { mod = await import('./requests.mjs'); } catch (e) { console.error(`[dispatch] registre des demandes indisponible : ${e.message}`); }
  if (mod && taskIdArg && !CHEF_TARGET) {
    const seen = mod.taskSeen(LOGS, projectName, taskIdArg);
    const p = mod.parseTaskId(taskIdArg);
    const t = mod.findTask(mod.readRequest(LOGS, p.request), taskIdArg);
    if (seen || (t?.ack?.where === 'log' && (t.attempt || 1) === p.attempt)) {
      die(`--task-id ${taskIdArg} : déjà lancée (${seen?.where === 'queue' ? `en file, ${seen.queueId || '?'}` : 'demande déjà écrite dans le journal'}) — second lancement refusé ; voir node scripts/requests.mjs show ${p.request}`, 65);
    }
    if (t) REQ = { mod, request: p.request, task: taskIdArg };
    else console.error(`[dispatch] --task-id ${taskIdArg} : inconnue du registre — le tour part sans y être inscrit`);
  } else if (mod) {
    try {
      if (CHEF_TARGET) {
        const known = REQUEST_FROM_ENV && mod.readRequest(LOGS, REQUEST_FROM_ENV);
        const r = known || mod.createRequest(LOGS, { project: projectName, text: prompt, source: sourceProject, callback: callbackProject,
          kind: mod.requestKind({ source: sourceProject, text: prompt, handoff: !!CHEF_HANDOFF }), chefMode: ENFORCEMENT.chef ? 'routage' : 'off' });
        let offset = 0; try { offset = fs.statSync(path.join(LOGS, `${projectName}.jsonl`)).size; } catch {}
        mod.startTurn(LOGS, r.id, { turn: TURN_ID, log: path.join(LOGS, `${projectName}.jsonl`), offset });
        REQ = { mod, request: r.id, chef: { offset } };
        process.env.ORCH_REQUEST_ID = r.id;
        // Routage v3 phase 2, SHADOW: the single chef turn runs detached next to
        // this real turn, for a new message of the user only; it writes only
        // logs/chef-shadow/ and changes nothing here (chef-turn.mjs).
        if (!known && r.kind === 'message' && !CHEF_HANDOFF) {
          try {
            const tun = await import('./pipeline-tuning.mjs');
            if (tun.readChefV3(ROOT).shadow) (await import('./chef-turn.mjs')).spawnShadow({ root: ROOT, request: r.id, text: prompt });
          } catch (e) { console.error(`[dispatch] tour v3 en ombre non lancé : ${e.message}`); }
        }
        try { backoffMod = await import('./model-backoff.mjs'); } catch {}
      } else if (REQUEST_FROM_ENV && mod.readRequest(LOGS, REQUEST_FROM_ENV)) {
        const t = mod.addTask(LOGS, REQUEST_FROM_ENV, { projet: projectName, demande: prompt, launch: { callback: callbackProject, source: sourceProject,
          pipeline: pipelineArg || null, pipelineMode: pipelineModeArg || null, horsPipeline: horsPipelineArg ?? null, newSession: !!NEW_SESSION } });
        REQ = { mod, request: REQUEST_FROM_ENV, task: t.id };
      }
    } catch (e) { console.error(`[dispatch] registre des demandes : ${e.message} (le tour continue)`); REQ = null; }
  }
  if (REQ?.task) {
    try { REQ.mainOffset = fs.statSync(path.join(LOGS, `${projectName}.jsonl`)).size; } catch { REQ.mainOffset = 0; }
  }
  if (REQ) {
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      // Launches made by this process's exit hooks (pending tasks, infra retries) are not this request's.
      delete process.env.ORCH_REQUEST_ID;
      try {
        if (REQ.chef) {
          const log = path.join(LOGS, `${projectName}.jsonl`);
          const result = REQ.mod.turnResult(log, TURN_ID, REQ.chef.offset);
          const c = result && !result.is_error ? 0 : (code || 1);
          REQ.mod.finishTurn(LOGS, REQ.request, { turn: TURN_ID, result, code: code || 0, infra: backoffMod?.infraFailure({ code: c, log: { result } }) || null });
        } else if (REQ.task && !REQ.ack && !REQ.handed) {
          REQ.mod.failTask(LOGS, REQ.task, { code: 'lancement', why: `dispatch.mjs s’est arrêté (code ${code ?? '?'}) avant d’écrire la demande` });
        }
      } catch (e) { console.error(`[dispatch] registre des demandes, fin du tour : ${e.message}`); }
    };
    const prevExit = process.exit;
    process.exit = (code) => { settle(code ?? process.exitCode ?? 0); return prevExit(code); };
    process.once('beforeExit', () => settle(process.exitCode ?? 0));
  }
}
/** `taskId` on the task's user_prompt (the acknowledgement, phase 1). */
function taskTag(ev) {
  if (!REQ?.task || ev?.type !== 'user_prompt') return {};
  if (!REQ.ack) {
    REQ.ack = { where: 'log', log: logPath, offset: REQ.mainOffset, hash: taskTextHash(String(ev.text || '')), turn: TURN_ID, pid: process.pid };
    try { REQ.mod.ackTask(LOGS, REQ.task, REQ.ack); } catch (e) { console.error(`[dispatch] accusé de réception de ${REQ.task} : ${e.message}`); }
  }
  return { taskId: REQ.task };
}

// ---------- pipelines, phase 1 : observation (0.41.0) ------------------------
//
// Toute entrée est classée (pipeline + mode) et journalisée, SANS rien changer
// au tour. Lancé par le serveur, l'entrée est déjà observée (ORCH_OBS_ID).
// La variable est retirée de l'environnement : sinon l'outil Bash du tour en
// hériterait et les dispatches que le chef lance ne seraient plus observés.
const OBS_ID_FROM_SERVER = process.env.ORCH_OBS_ID || '';
delete process.env.ORCH_OBS_ID;
let obsId = OBS_ID_FROM_SERVER;
if (!obsId) {
  try {
    const obs = await import('./pipeline-observe.mjs');
    const rec = obs.createObserver({ logsDir: LOGS }).record({
      entry: 'dispatch-cli', project: projectName, text: prompt,
      caller: obs.projectFromCwd(process.cwd(), config.projects) || 'humain/script',
      extra: { fromAgent: !!process.env.CLAUDECODE },
      // 0.57.0 : chef routé ou projet en service → la lacune se décide après
      // lecture du contexte (Routage) ou classement par model, pas ici.
      deferGap: !!(CHEF_ROUTED || ENFORCED),
    });
    obsId = rec.id;
  } catch { /* l'observation ne bloque jamais un dispatch */ }
}

// Lanes (0.101.0): with maxParallel > 1, a busy lane 0 no longer means a busy
// musician — the lane acquisition below decides (and queues if it must).
const lanesMod = await import('./lanes.mjs');
const LANES_MAX = (!DUAL_BRANCH && !dualSynthesis && !PIPE_STEP && projectName !== CONDUCTOR) ? lanesMod.maxParallelFor(config, project) : 1;
let QUEUE_EXCLUSIVE = null;   // justification carried by a queue entry (lane rule that made it wait)
if (LANE_ARG != null && LANES_MAX <= 1 && LANE_ARG !== 0) die(`--lane ${LANE_ARG} : ${projectName} n'a pas de couloirs parallèles (maxParallel = 1)`);
if (queueIfBusy && projectName !== CONDUCTOR && LANES_MAX <= 1) {
  const busyPid = pidAliveFor(projectName);
  if (busyPid) {
    const r = await postQueueIfBusy();
    if (r?.queued) {
      console.log(`[dispatch] ${projectName} a un tour en cours — mis en file derrière lui (position ${r.position ?? r.queueLength})`);
      process.exit(0);
    }
    if (r?.direct) {
      console.log(`[dispatch] ${projectName} s'est libéré — lancé par le serveur (pid=${r.pid})`);
      process.exit(0);
    }
    console.error(`[dispatch] ATTENTION : ${projectName} a un tour en cours (pid=${busyPid}) et le serveur est injoignable — on attend la fin de ce tour (verrou de tour)`);
  }
}

// ---------- verrou de tour (0.67.0) -------------------------------------------
// Two turns of the same musician ran at once (queue drain with
// --no-queue-if-busy, two dispatches in the same second, a check made on the
// CLI's .pid written only minutes later): their lines interleaved in one log —
// the « Demande non visible » entries, JSON lines broken in two — and both
// resumed the same session. One musician, one turn: an exclusive lock file,
// taken before anything is written, released at exit, taken over when its
// owner is dead. A dispatch finding it held waits (or queues, as asked).
// The conductor is exempt: its pool runs several turns on purpose.
const TURN_LOCK = (!DUAL_BRANCH && !dualSynthesis && !PIPE_STEP && projectName !== CONDUCTOR) ? path.join(LOGS, `${projectName}.turnlock`) : null;
function pidIsAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function turnLockHolder() {
  try { const j = JSON.parse(fs.readFileSync(TURN_LOCK, 'utf8')); return Number.isFinite(j.pid) && j.pid !== process.pid && pidIsAlive(j.pid) ? j : null; }
  catch { return null; }
}
function tryTurnLock() {
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(TURN_LOCK, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, turn: TURN_ID, at: new Date().toISOString() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') return true;   // a lock that cannot be written never blocks a turn
      if (turnLockHolder()) return false;
      try { fs.unlinkSync(TURN_LOCK); } catch {}   // owner dead (killed, crashed): take over
    }
  }
  return false;
}
if (TURN_LOCK && LANES_MAX <= 1) {
  const WAIT_MAX = Number(process.env.ORCH_TURN_LOCK_WAIT_MS) || 4 * 3600_000;
  const POLL = Number(process.env.ORCH_TURN_LOCK_POLL_MS) || 1000;
  let got = tryTurnLock();
  if (!got && queueIfBusy) {
    const r = await postQueueIfBusy();
    if (r?.queued) { console.log(`[dispatch] ${projectName} a un tour en cours — mis en file derrière lui (position ${r.position ?? r.queueLength})`); process.exit(0); }
  }
  // A wake for waiting notices never waits: the turn in progress, or the next one, takes them.
  if (!got && PENDING_NOTICES_ONLY) { console.log(`[dispatch] ${projectName} : un tour est en cours — les avis de fin attendent le prochain tour (jamais en file)`); process.exit(0); }
  if (!got) {
    const holder = turnLockHolder();
    console.error(`[dispatch] ${projectName} : un autre tour est en cours (pid=${holder?.pid ?? '?'}, tour ${holder?.turn ?? '?'}) — attente de sa fin avant de commencer`);
    const t0 = Date.now();
    while (!(got = tryTurnLock()) && Date.now() - t0 < WAIT_MAX) await new Promise(r => setTimeout(r, POLL));
    if (!got) console.error(`[dispatch] ${projectName} : verrou toujours tenu après ${Math.round(WAIT_MAX / 60000)} min — le tour démarre quand même`);
  }
  process.on('exit', () => {
    try { if (JSON.parse(fs.readFileSync(TURN_LOCK, 'utf8')).pid === process.pid) fs.unlinkSync(TURN_LOCK); } catch {}
  });
}

// ---------- lanes: parallel tasks of the same musician (0.101.0) -------------
// User request (2026-10-15): « Il faut que ce soit assez fin (d'ou la question
// sur git) pour que les taches d'un meme musicien puissent s'activer en
// parallele. Sauf pour certains cas particuliers sont detectes, ils doivent
// alors etre justifies et documentes. » With maxParallel > 1 the single turn
// lock becomes one lock per lane (scripts/lanes.mjs): lane 0 is the musician's
// checkout, lanes ≥ 1 are git worktrees, each task on its own branch,
// integrated at its end. A rule of scripts/lane-rules.mjs that keeps a task
// serial is written to the musician's log (system/lane_exclusive) and travels
// with its queue entry: justified, never silent.
let LANE = null;           // { k, dir?, task?, branch?, title, rule }
let laneMainLog = () => {};
if (TURN_LOCK && LANES_MAX > 1) {
  const rulesMod = await import('./lane-rules.mjs');
  const WAIT_MAX = Number(process.env.ORCH_TURN_LOCK_WAIT_MS) || 4 * 3600_000;
  const POLL = Number(process.env.ORCH_TURN_LOCK_POLL_MS) || 1000;
  const files = (k) => lanesMod.laneFiles(LOGS, projectName, k);
  laneMainLog = (ev) => { try { fs.appendFileSync(files(0).log, JSON.stringify({ orch_turn: TURN_ID, ...taskTag(ev), ...ev, timestamp: new Date().toISOString() }) + '\n'); } catch {} };
  const title = prompt.replace(/\s+/g, ' ').trim().slice(0, 140);
  const declared = rulesMod.parseResources(ressourcesArg);
  if (declared.unknown.length) console.error(`[dispatch] --ressources : ${declared.unknown.join(', ')} inconnu(s), ignoré(s) (liste fermée : ${rulesMod.DECLARED_RESOURCES.join(', ')})`);
  const sameTask = SAME_TASK || FORCE_RESUME || /^\s*\[CHEF_ANSWER\]/i.test(prompt);
  // 0.200.0: a lane task whose process is gone is closed at every turn of the
  // musician, not only when that very lane is taken again.
  try {
    for (const r of lanesMod.reapDeadLanes({ root: ROOT, logsDir: LOGS, project })) console.error(`[dispatch] ${projectName} : couloir ${r.lane} clôturé — ${r.text}`);
  } catch (e) { console.error(`[dispatch] ${projectName} : clôture des couloirs au processus disparu : ${e.message}`); }
  const reserved = lanesMod.reservedLanes(LOGS, projectName, LANES_MAX);
  // P9: a reply to a paused pipeline run (« continuer », « accepter »,
  // « abandonner »…, or --pipeline-resume) goes back to the lane that holds it;
  // a run paused in the main checkout resumes there. Several candidates and no
  // --lane ⇒ refused, never guessed.
  const pipelineish = !!(pipelineArg || pipelineResumeArg || AUTO_PIPELINE) && horsPipelineArg == null;
  if (pipelineish && !pipelineArg) {
    // 0.137.0: the chef's answer to an ordinary question never answers a pause.
    const kind = pipelineResumeArg ? 'resume' : RELAY_TAG?.kind === 'question' ? null : pausedReplyKind(prompt);
    let cands = kind && !pipelineResumeArg ? lanesMod.pausedPipelineRuns(LOGS, projectName, { reclaim: (r) => pipeEngine.reclaimOrphanedRun(LOGS, r) }) : [];
    if (pipelineResumeArg) {
      // An explicit run: its own state says where it works (any paused run of
      // the main checkout, not only the latest; the engine checks the rest).
      let st = null; try { st = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', pipelineResumeArg, 'run.json'), 'utf8')); } catch { /* unknown run: the engine refuses it */ }
      if (st?.status === 'running') st = pipeEngine.reclaimOrphanedRun(LOGS, pipelineResumeArg) || st;
      const k = Number(st?.lane?.k) || 0;
      if (st && st.project === projectName && st.status === 'paused') {
        if (k >= 1) {
          const t = lanesMod.readTask(lanesMod.laneFiles(LOGS, projectName, k).task);
          // 0.239.0: « abandonner » a run its lane released closes it (abandon traced, branch kept and listed).
          if (!(t && t.task === st.lane.task && t.state === 'input') && pausedReplyKind(prompt) === 'abandonner') {
            const { closePausedRun } = await import('./close-run.mjs');
            const r = closePausedRun({ root: ROOT, logsDir: LOGS, run: pipelineResumeArg, by: sourceProject || 'utilisateur', orphan: true, reason: 'couloir libéré, close par « abandonner »' });
            (r.code === 0 ? console.log : console.error)(`[dispatch] ${r.text}`);
            process.exit(r.code === 0 ? 0 : 65);
          }
          if (!(t && t.task === st.lane.task && t.state === 'input')) die(`--pipeline-resume ${pipelineResumeArg} : le couloir ${k} ne tient plus cette exécution (libéré) ; son travail est sur la branche ${st.lane.branch || '?'} — rien n'est repris ; pour la clore (abandon tracé, branche conservée) : node scripts/close-run.mjs ${pipelineResumeArg} --orphan --by chef`, 65);
        }
        cands = [{ run: pipelineResumeArg, lane: k, held: true }];
      }
    } else {
      cands = cands.filter(c => c.held && (kind !== 'tout supprimer' || c.pausedLimit === 'doutes'));
      if (LANE_ARG != null) cands = cands.filter(c => c.lane === LANE_ARG);
    }
    if (cands.length > 1) die(`plusieurs exécutions de ${projectName} sont en pause (${cands.map(c => `${c.run} couloir ${c.lane}`).join(', ')}) : précise laquelle avec --lane <n> ou --pipeline-resume <exécution> — jamais deviné`, 64);
    PIPE_RESUME = cands[0] || null;
  }
  await loadVerifyHold();
  const decision = rulesMod.decide({
    project, conductor: CONDUCTOR, direct: rulesMod.isDirectDialogue({ sourceProject, laneArg: LANE_ARG, pipelineResume: !!PIPE_RESUME, turnOf: TURN_OF, fromQueue: FROM_QUEUE, poolAssign: POOL_ASSIGN }),
    laneArg: PIPE_RESUME?.lane >= 1 ? PIPE_RESUME.lane : LANE_ARG,
    ...(PIPE_RESUME?.lane >= 1 ? { laneWhy: `reprise de l'exécution ${PIPE_RESUME.run}, en pause dans le couloir ${PIPE_RESUME.lane}` } : {}),
    pipelineResumeLane0: PIPE_RESUME?.lane === 0 ? PIPE_RESUME.run : null,
    sameTask: sameTask && !PIPE_RESUME,
    sameTaskLanes: sameTask ? reserved : [],
    pipeline: pipelineish,
    ...(() => { const pl = lanesMod.pipelineLanesInfo(config, project); return { pipelineLanes: pl.value, pipelineLanesWhy: pl.why || null }; })(),
    dual: !!secondModel, resources: declared.list,
    // A turn running in lane 0 explains its own uncommitted changes.
    mainDirtyMatters: !lanesMod.lockHolder(files(0).lock),
  });
  if (decision.mode === 'ambiguous') die(`plusieurs couloirs de ${projectName} attendent une réponse (${decision.lanes.join(', ')}) : précise lequel avec --lane <n> — jamais deviné`, 64);
  if (decision.mode === 'lane' && !(decision.lane >= 0 && decision.lane < LANES_MAX)) die(`--lane ${decision.lane} : ${projectName} a ${LANES_MAX} couloirs (0 à ${LANES_MAX - 1})`, 64);
  if (decision.mode === 'lane' && decision.lane >= 1 && !lanesMod.readTask(files(decision.lane).task)) die(`--lane ${decision.lane} : aucune tâche dans ce couloir`, 64);
  const held = [];
  const releaseAll = () => { for (const f of held.splice(0)) lanesMod.releaseLock(f); };
  process.on('exit', releaseAll);
  const ruleInfo = { turn: TURN_ID, rule: decision.rule || null, text: decision.rule ? rulesMod.ruleText(decision.rule, decision.evidence) : null };
  const exFile = lanesMod.exclusiveLockFile(LOGS, projectName);
  const attempt = () => {
    if (decision.mode === 'alone') {
      if (!lanesMod.tryLock(exFile, ruleInfo)) { const h = lanesMod.lockHolder(exFile); return { rule: h?.rule || decision.rule, text: `une autre tâche doit tourner seule : ${h?.text || h?.rule || '?'}` }; }
      if (!held.includes(exFile)) held.push(exFile);
      const busy = [...Array(LANES_MAX).keys()].filter(k => lanesMod.lockHolder(files(k).lock));
      if (busy.length) return { rule: decision.rule, text: `${ruleInfo.text} ; elle attend la fin des couloirs ${busy.join(', ')}` };
    } else {
      const h = lanesMod.lockHolder(exFile);
      if (h) return { rule: h.rule, text: `une tâche qui doit tourner seule est en cours : ${h.text || h.rule}` };
    }
    const taken = [];
    for (const r of decision.resources) {
      const f = lanesMod.resourceLockFile(LOGS, projectName, r.key);
      if (!lanesMod.tryLock(f, { turn: TURN_ID, rule: r.rule, text: rulesMod.ruleText(r.rule, r.evidence) })) {
        for (const x of taken) lanesMod.releaseLock(x);
        return { rule: r.rule, resource: r.key, text: `${rulesMod.ruleText(r.rule, r.evidence)} ; ressource « ${r.key} » tenue par une autre tâche` };
      }
      taken.push(f);
    }
    const candidates = decision.mode === 'parallel' ? [...Array(LANES_MAX).keys()].filter(k => !reserved.includes(k))
      // P9: worktree lanes first; lane 0 last, and only while it is clean.
      : decision.mode === 'pipeline' ? [...[...Array(LANES_MAX).keys()].filter(k => k >= 1 && !reserved.includes(k)), ...(decision.lane0 ? [0] : [])]
      : decision.mode === 'lane' ? [decision.lane] : [0];
    // 0.232.0: the main checkout under verification is never taken from the queue.
    const vh = candidates.includes(0) ? verifyHoldNow() : null;
    for (const k of vh ? candidates.filter(c => c !== 0) : candidates) {
      if (lanesMod.tryLock(files(k).lock, { turn: TURN_ID })) { held.push(...taken, files(k).lock); return { lane: k }; }
    }
    for (const x of taken) lanesMod.releaseLock(x);
    if (vh) return { verifying: vh, text: vh.why };
    if (decision.mode === 'pipeline') return { capacity: true, text: `aucun couloir libre pour une exécution de pipeline de ${projectName} (${candidates.length ? 'tous occupés' : 'couloirs en attente d’une réponse'}${decision.lane0 ? '' : ', copie principale modifiée'})` };
    if (decision.mode === 'parallel') return { capacity: true, text: `tous les couloirs libres de ${projectName} sont occupés (${candidates.length}/${LANES_MAX})` };
    return { rule: decision.rule, text: `${ruleInfo.text} ; le couloir ${candidates[0]} est occupé` };
  };
  let got = attempt();
  if (got.lane == null && PENDING_NOTICES_ONLY) { releaseAll(); console.log(`[dispatch] ${projectName} : ${got.text} — les avis de fin attendent le prochain tour (jamais en file)`); process.exit(0); }
  if (got.lane == null) {
    if (got.verifying) {
      // 0.232.0: back to the queue, held while the verification uses the main checkout
      // (returns only when the server cannot take it: then it waits below, polling).
      releaseAll();
      console.error(`[dispatch] ${projectName} : ${got.text}`);
      await holdInQueue(got.verifying);
    } else if (got.rule) {
      QUEUE_EXCLUSIVE = { rule: got.rule, text: got.text, ...(got.resource ? { resource: got.resource } : {}), doc: `${rulesMod.DOC} §3` };
      laneMainLog({ type: 'system', subtype: 'lane_exclusive', rule: got.rule, scope: rulesMod.RULE_BY_ID[got.rule]?.scope || null,
        resource: got.resource || null, text: got.text, detectedBy: 'lane-rules', doc: `${rulesMod.DOC} §3`, title });
    }
    console.error(`[dispatch] ${projectName} : ${got.rule ? `⛓ en série — ${got.text} (règle ${got.rule})` : got.text}`);
    if (queueIfBusy) {
      releaseAll();
      // 0.178.0: no lane and no rule = capacity. The server is told so, and never
      // spawns this task again at once (it would find the same lanes busy).
      const r = await postQueueIfBusy(got.rule ? {} : { noLane: true });
      if (r?.queued) { console.log(`[dispatch] ${projectName} — mis en file (position ${r.position ?? r.queueLength})${got.rule ? `, justification : règle ${got.rule}` : ''}`); process.exit(0); }
      if (r?.direct) { console.log(`[dispatch] ${projectName} — lancé par le serveur (pid=${r.pid})`); process.exit(0); }
      console.error(`[dispatch] ${projectName} : serveur injoignable — attente sur place`);
    } else if (FROM_QUEUE) {
      // 0.144.0: a drained head that finds no lane goes back to the head of the
      // queue (waiting here, it died after WAIT_MAX and was lost).
      releaseAll();
      await holdInQueue({ kind: 'capacity', lane: 0, durable: false, why: got.text });
    }
    const t0 = Date.now();
    while ((got = attempt()).lane == null) {
      if (Date.now() - t0 > WAIT_MAX) die(`${projectName} : toujours en attente après ${Math.round(WAIT_MAX / 60000)} min (${got.text}) — tour non lancé`, 75);
      await new Promise(r => setTimeout(r, POLL));
    }
  }
  const k = got.lane;
  // promptHash: lets a Routage task waiting for this one recognise its end in
  // the musician's log, where the lane's end marker is written (P9).
  LANE = { k, title, rule: decision.rule || null, evidence: decision.evidence || null, promptHash: taskTextHash(prompt) };
  if (k >= 1) {
    const { dir } = await lanesMod.ensureLane({ root: ROOT, project, k,
      // a test root never touches the real ~/.claude.json
      trust: !process.env.DISPATCH_ROOT_FOR_TESTS || !!process.env.ORCH_CLAUDE_JSON });
    if (pipelineish) {
      const pv = lanesMod.provisionPipelineLane(project.path, dir);
      if (pv.length) console.log(`[dispatch] couloir ${k} : ${pv.join(', ')} (exécution de pipeline)`);
      // 0.147.0: the project's setup step (postinstall / setupCommand) — files it
      // generates are ignored by git, so absent from the lane until it runs.
      const su = (await import('./copy-setup.mjs')).runCopySetup(dir, { stamp: true, logFile: path.join(path.dirname(files(k).log), `${k}.setup.log`) });
      if (su.ran && su.ok) console.log(`[dispatch] couloir ${k} : préparation « ${su.command} » faite (${su.log || 'sans journal'})`);
      else if (su.ran) {
        const text = `Préparation du couloir ${k} en échec — « ${su.command} » (${su.source}) : ${su.reason}. Les tests de cette exécution tourneront sans les fichiers qu'elle génère. Sortie : ${su.log || '(non journalisée)'}`;
        console.error(`[dispatch] ${text}`);
        laneMainLog({ type: 'system', subtype: 'lane_setup_failed', lane: k, command: su.command, source: su.source, code: su.code, log: su.log || null, tail: su.tail || [], text });
      }
    }
    const rec = lanesMod.recoverLane({ logsDir: LOGS, project, k, dir });
    if (rec) laneMainLog(lanesMod.interruptedMarker(k, rec));
    const prev = lanesMod.readTask(files(k).task);
    const resumed = decision.mode === 'lane' && prev?.state === 'input';
    const t = resumed ? lanesMod.resumeTask({ logsDir: LOGS, project, k, turn: TURN_ID })
      : lanesMod.startTask({ logsDir: LOGS, project, k, dir, task: TURN_ID, turn: TURN_ID, title, promptHash: LANE.promptHash,
        wakeGen: Number(process.env.DISPATCH_WAKE_GEN || 0) });
    // An answer continues the task: its end is the end of the ORIGINAL request.
    Object.assign(LANE, { dir, task: t.task, branch: t.branch, integration: t.integration, resumed, ...(resumed && t.promptHash ? { promptHash: t.promptHash } : {}) });
    try {
      const pr = lanesMod.pruneRetainedBranches({ logsDir: LOGS, project });
      if (pr.deleted.length) laneMainLog({ type: 'system', subtype: 'lane_branches_pruned', branches: pr.deleted, text: `Branches de tâches terminées depuis plus d'une semaine supprimées : ${pr.deleted.join(', ')}` });
    } catch (e) { console.error(`[dispatch] nettoyage des branches de tâches : ${e.message}`); }
    logPath = files(k).log; sessionPath = files(k).session; pidPath = files(k).pid; WORK_DIR = dir;
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    sessionId = null;
    try { sessionId = fs.readFileSync(sessionPath, 'utf8').trim() || null; } catch {}
    if (!resumed && sessionId) {
      // A new task never resumes the previous task's session (0.99.0 rule).
      try { fs.renameSync(sessionPath, `${sessionPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`); } catch {}
      sessionId = null;
    }
    laneMainLog({ type: 'system', subtype: 'lane_task', lane: k, task: t.task, branch: t.branch, state: 'running', title: t.title || title, resumed,
      ...(t.orphan ? { orphanDiff: t.orphan } : {}), ...(QUEUE_EXCLUSIVE ? { waited: QUEUE_EXCLUSIVE } : {}) });
  }
  console.log(`[dispatch] ${projectName} : couloir ${k}${k ? ` (${LANE.branch})` : ' (copie principale)'}${decision.rule ? ` — règle ${decision.rule}` : ''}`);
}

// 0.232.0: a musician without lanes (or a lane 0 taken just before a verification
// started) — a task from the queue never writes in the main checkout under
// verification: back to the queue, held (queue-requeue.mjs verifyBlocker).
if (TURN_LOCK && !(LANE && LANE.k >= 1)) {
  if (!verifyHoldOf) await loadVerifyHold();
  const vh = verifyHoldNow();
  if (vh) await holdInQueue(vh);
}

// 0.181.0: a delivery made outside the program's Livrer (ordinary turn, Livrer by
// the model) keeps the project's test list (docs/TESTS.md) up to date: when the
// turn moved HEAD of the main copy, the list is regenerated and committed alone.
// Lanes k ≥ 1 get it in their release commit (lanes.mjs); the chef never codes.
if (!CHEF_TARGET && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && !(LANE && LANE.k > 0) && process.env.ORCH_TEST_LIST !== '0') {
  const refreshTests = armTurnRefresh(WORK_DIR, { log: (m) => console.error(`[dispatch] ${projectName} : ${m}`) });
  const prevExit = process.exit;
  process.exit = (code) => { refreshTests(); return prevExit(code); };
  process.once('beforeExit', () => refreshTests());
}

// ---------- pipelines (0.48.0) : délégation au moteur -------------------------
// Ici, après la file (comme le mode double) : un musicien occupé a reçu la
// demande en file, avec son pipeline, et ce processus est déjà sorti.
// 0.137.0: a relayed answer may have waited for the turn lock: its pause must
// still be the one waiting (someone else may have settled it meanwhile).
if (RELAY_TAG?.kind === 'pause' && CHEF_PAUSE && !CHEF_PAUSE.stale) {
  const again = chefAnswerTarget();
  if (again?.stale) dropStaleChefAnswer(again.stale);
}
let pipelineBypass = null;   // trace d'un tour qui ne passe PAS par un pipeline
if (horsPipelineArg != null && !PIPE_STEP) {
  pipelineBypass = { reason: String(horsPipelineArg).replace(/\s+/g, ' ').trim().slice(0, 300), by: 'hors-pipeline', enforced: ENFORCED || (CHEF_TARGET && ENFORCEMENT.chef) };
}
// usage-budget.mjs, user decision 2026-11-28 (point 1): a task outside any pipeline
// launched by the chef (or drained from the queue with its source) is a full turn —
// postponed like a heavy run. The user's own requests, pause answers and
// [CHEF_ANSWER] are never postponed (taskPriority 'urgent' / excluded here).
if (pipelineBypass && !CHEF_TARGET && !DUAL_BRANCH && !dualSynthesis && !CHEF_PAUSE && !(LANE && LANE.k >= 1)
    && (TURN_OF_CHEF || FROM_QUEUE || queueIfBusy) && !/^\s*\[CHEF_ANSWER\]/i.test(prompt)) {
  try {
    const UB = await import('./usage-budget.mjs');
    const settings = UB.readSettings(ROOT);
    if (settings.enabled) {
      const priority = UB.taskPriority({ source: sourceProject || (TURN_OF_CHEF ? CONDUCTOR : null), pauseReply: queuedPauseReply() });
      if (priority !== 'urgent') {
        const d = UB.budgetDecision({ settings, priority, heavy: true, usage: UB.readUsage(LOGS), heavyRunning: UB.liveHeavy(LOGS, { exceptPid: process.pid }).length });
        if (d.action === 'defer') await holdInQueue(UB.budgetHold(d), { direct: TURN_OF_CHEF });
        UB.registerHeavy(LOGS, { project: projectName, pipeline: UB.BYPASS_PIPELINE, priority });
      }
    }
  } catch { /* never blocking */ }
}
// ---------- « Discuter avec le chef » (0.96.0) --------------------------------
// A USER message to the chef starting with /chef-discussion (explicit choice,
// placed by the TODO panel) runs the Routage in its discussion mode: no
// Decomposer/Dispatcher step, so nothing is ever launched. Checked before the
// TODO capture, so a « TODO: » line quoted from the item is never captured.
let CHEF_DISCUSSION = false;
if (CHEF_TARGET && !sourceProject && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && !CHEF_HANDOFF && horsPipelineArg == null) {
  const d = (await import('./chef-discussion.mjs')).chefDiscussion(prompt);
  if (d.on && d.text) { CHEF_DISCUSSION = true; prompt = d.text; }
}
// ---------- « TODO: » lines of a user message (0.84.0) -----------------------
// User request: « Dans ma requete, si je commence par TODO: , alors ce qui suit
// doit etre ajoute dans la todo list. Ce doit etre une fonctionalite codee dans
// le routeur. » Done here by code, before any routing and without a model: a
// user message to the chef (no --source: not a callback, relay or wake) has
// its « TODO: » lines added to the chef's TODO_LIST.md (scripts/todo-capture.mjs);
// the rest is routed as usual, told what was captured. Nothing else ⇒ the turn
// ends here.
if (CHEF_TARGET && !CHEF_DISCUSSION && !sourceProject && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && !CHEF_HANDOFF) {
  const cap = await import('./todo-capture.mjs');
  const { todos, rest } = cap.splitTodoLines(prompt);
  if (todos.length) {
    const chefProject = config.projects.find(p => p.name === CONDUCTOR);
    const chefLog = (ev) => { try { fs.appendFileSync(path.join(LOGS, `${projectName}.jsonl`), JSON.stringify({ orch_turn: TURN_ID, ...ev, timestamp: new Date().toISOString() }) + '\n'); } catch {} };
    let added = [], error = null;
    try {
      if (!chefProject?.path) throw new Error(`projet « ${CONDUCTOR} » sans dossier dans config.json`);
      added = cap.captureTodos(chefProject.path, todos);
    } catch (e) { error = e.message; }
    const text = error
      ? `✕ TODO non ajouté${todos.length > 1 ? 's' : ''} (${error}) :\n${todos.map(t => `- ${t}`).join('\n')}`
      : cap.captureText(added, `${CONDUCTOR}/TODO_LIST.md`);
    chefLog({ type: 'system', subtype: 'todo_capture', items: added, ...(error ? { error, lines: todos } : {}), list: `${CONDUCTOR}/TODO_LIST.md` });
    console.log(`[dispatch] ${text.split('\n')[0]}`);
    if (!rest && !error) {
      // Only TODO lines: the turn ends here, no model involved.
      chefLog({ type: 'user_prompt', text: prompt, ...(testLabel ? { test: { label: testLabel } } : {}) });
      chefLog({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
      chefLog({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_ms: 1, duration_api_ms: 1,
        stop_reason: 'end_turn', todo_capture: true, result: text });
      process.exit(0);
    }
    // A failed write never loses the lines: the whole message goes on, with the reason.
    prompt = error ? `${prompt}\n\n[Routeur] ${text}` : `${rest}\n\n[Routeur] ${text}`;
  }
}
// Routage v3 phase 0 b: an answer to a paused Routage run of the chef reaches
// that run. The Routage branch below used to start a NEW run for every message,
// « continuer » and « abandonner » included, so a paused run of the chef stayed
// paused for good. The run is the one cited with the answer, or --pipeline-resume,
// or the chef's latest Routage run when it is paused (a newer run supersedes
// an older pause: never guessed among several).
if (CHEF_ROUTED && !CHEF_DISCUSSION) {
  const reply = prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').trim();
  // Only a bare menu answer (optionally with the run id) is a pause answer:
  // « Arrête le tour de Q », « Abandonne la tâche de P » are requests to route.
  const bare = reply.replace(/\bp-\d{8}T\d{6}-[a-z0-9]{4,8}\b/g, '').replace(/[\s.!…:,;«»"]+/g, ' ').trim();
  const menuKey = pauseMenu.matchOptionKey(bare);
  const isMenu = /^(continue|continuer|reprends|reprendre|on continue|accepter?|abandonner|abandonne|annuler|simplifier|changer (?:de |le )?mod[eè]le?|tester (?:le )?mod[eè]le?)$/i.test(bare)
    || (!!menuKey && menuKey.length >= bare.length - 1);
  const chefOption = isMenu && menuKey && pauseMenu.OPTION_KEYS[menuKey] === 'resume' && menuKey !== 'continuer' ? menuKey : null;
  const resume = isMenu && /^(continue|continuer|reprends|reprendre|on continue)$/i.test(bare);
  const accept = isMenu && /^accept/i.test(bare);
  const other = isMenu ? pauseAnswer(bare) : null;
  const target = pipelineResumeArg || (isMenu ? chefPausedRun(projectName, reply) : null);
  if (target) {
    let st = null;
    try { st = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', target, 'run.json'), 'utf8')); } catch { /* unknown run */ }
    if (st?.status === 'running') st = pipeEngine.reclaimOrphanedRun(LOGS, target) || st;
    if (st && st.project === projectName && st.pipeline === 'routage' && st.status === 'paused') {
      if (other) process.exit(await pipeEngine.answerPausedRun({ logsDir: LOGS, project, projectName, run: target, answer: other, promptForLog: prompt, sourceProject, callbackProject, testLabel }));
      process.exit(await pipeEngine.runPipeline({
        root: ROOT, logsDir: LOGS, project, projectName, prompt, promptForLog: prompt, pipeline: 'routage', mode: st.mode, resumeRun: target,
        acceptDefects: accept, pauseOption: chefOption, classification: null, callbackProject: null, sourceProject, obsId, testLabel,
        ticket: CHEF_TICKET || null, slot: CHEF_SLOT, dispatchScript: fileURLToPath(import.meta.url),
      }));
    }
    if (pipelineResumeArg) die(`--pipeline-resume ${pipelineResumeArg} : aucune exécution du Routage de ${projectName} en pause sous cet identifiant (${st ? `${st.project}, ${st.pipeline}, ${st.status}` : 'inconnue'})`, 64);
  }
}
if (CHEF_ROUTED || CHEF_DISCUSSION) {
  // Demande (message, question d'un musicien) ou réveil apportant des résultats.
  // 0.96.0: a discussion runs the Routage even when the chef is not routed:
  // that is what guarantees, by code, that nothing is dispatched.
  const mode = CHEF_DISCUSSION ? 'discussion' : (sourceProject === 'wake' || /^\s*\[CALLBACK_WAKE/.test(prompt)) ? 'callback' : 'demande';
  process.exit(await pipeEngine.runPipeline({
    root: ROOT, logsDir: LOGS, project, projectName,
    prompt: imagePaths.length || videoPaths.length
      ? `${prompt}\n\nPièces jointes (à lire avec l'outil Read) :\n${[...imagePaths, ...videoPaths].map(p => `- ${p}`).join('\n')}`
      : prompt,
    promptForLog: prompt, pipeline: 'routage', mode, classification: null,
    callbackProject: null, sourceProject, obsId, testLabel,
    ticket: CHEF_TICKET || null, slot: CHEF_SLOT,
    dispatchScript: fileURLToPath(import.meta.url),
  }));
}
if (!PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && (pipelineArg || pipelineResumeArg || AUTO_PIPELINE)) {
  let pipe = pipelineArg, resumeRun = pipelineResumeArg, classification = null, mode = pipelineModeArg, acceptDefects = false, deleteDoubts = false, pauseOption = null;
  let chefDecision = null;
  // 0.133.0: the chef settles a process pause with ONE of the options offered
  // to it; anything else (another word, NEEDS_USER_INPUT) hands it to the user.
  if (CHEF_PAUSE) {
    const { parseChefDecision } = await import('./process-pause.mjs');
    const dec = parseChefDecision(prompt, CHEF_PAUSE.chefPause);
    if (!dec.ok) {
      process.exit(await pipeEngine.handChefPauseToUser({ logsDir: LOGS, projectName, run: CHEF_PAUSE.run, why: dec.why, promptForLog: prompt, sourceProject, logFile: logPath, eventTag: taskTag }));
    }
    chefDecision = { key: dec.key, reason: dec.reason };
    if (pauseMenu.OPTION_KEYS[dec.key] === 'abandon') {
      process.exit(await pipeEngine.answerPausedRun({ logsDir: LOGS, project, projectName, run: CHEF_PAUSE.run, answer: dec.key, promptForLog: prompt, sourceProject, callbackProject, chefCallback: CHEF_RESUME_CALLBACK, testLabel, eventTag: taskTag,
        logFile: logPath, cwd: WORK_DIR, chefDecision }));
    }
    if (dec.key !== 'continuer') pauseOption = dec.key;
  }
  // 0.113.2: the Routage launches every answer to a paused run with
  // --pipeline-resume — « simplifier » included (user report 2026-10-18: it
  // resumed the run instead of closing it). A reply that IS one of the pause's
  // other choices is that choice, whatever flag carried it.
  if (resumeRun && !pipe) {
    const said = prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').trim();
    const answer = pauseAnswer(said);
    const k = pauseMenu.matchOptionKey(said);
    if (k && pauseMenu.OPTION_KEYS[k] === 'resume' && k !== 'continuer') pauseOption = k;
    // 0.137.0: « accepter » / « tout supprimer » with the run named (cited or --pipeline-resume).
    if (k === 'accepter') acceptDefects = true;
    if (k === 'tout supprimer') {
      let pausedFor = null;
      try { pausedFor = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', resumeRun, 'run.json'), 'utf8')).pausedLimit; } catch { /* unreadable: not a doubts pause */ }
      if (pausedFor === 'doutes') deleteDoubts = true;
    }
    if (answer) {
      process.exit(await pipeEngine.answerPausedRun({ logsDir: LOGS, project, projectName, run: resumeRun, answer, promptForLog: prompt, sourceProject, callbackProject, chefCallback: CHEF_RESUME_CALLBACK, testLabel, eventTag: taskTag }));
    }
  }
  if (!pipe && !resumeRun) {
    // Réponse « continuer » à une exécution en pause : on la reprend. With lanes
    // (P9), the paused run was found before the lane choice (PIPE_RESUME).
    // 0.137.0: an answer of the chef to an ordinary question ([RELAIS: question]) is not a pause answer.
    const paused = RELAY_TAG?.kind === 'question' ? null : LANES_MAX > 1 ? (PIPE_RESUME?.run || null) : latestPausedRun(projectName);
    const reply = prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').trim();
    if (paused && /^(continue|continuer|reprends|reprendre|on continue|oui|go|vas-y)\b/i.test(reply)) resumeRun = paused;
    // 0.65.0: « accepter » — the user explicitly accepts the remaining review
    // defects; the run resumes and delivers, the defects are recorded.
    if (paused && /^accept/i.test(reply)) { resumeRun = paused; acceptDefects = true; }
    // 0.122.0: a choice of the smart pause menu that resumes the run (« corriger le test »,
    // « découper », « ajuster le critère »…): the engine applies its effect first.
    const menuKey = paused ? pauseMenu.matchOptionKey(reply) : null;
    if (menuKey && pauseMenu.OPTION_KEYS[menuKey] === 'resume') { resumeRun = paused; if (menuKey !== 'continuer') pauseOption = menuKey; }
    // 0.110.0: « tout supprimer » — the meeting run also deletes the files in doubt (engine: only after a « doutes » pause).
    if (paused && /^tout\s+supprimer\b/i.test(reply)) {
      let pausedFor = null;
      try { pausedFor = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', paused, 'run.json'), 'utf8')).pausedLimit; } catch { /* unreadable: not a doubts pause */ }
      if (pausedFor === 'doutes') { resumeRun = paused; deleteDoubts = true; }
    }
    // Les autres choix proposés par la pause font vraiment quelque chose.
    const answer = paused ? pauseAnswer(reply) : null;
    if (answer) {
      const code = await pipeEngine.answerPausedRun({ logsDir: LOGS, project, projectName, run: paused, answer, promptForLog: prompt, sourceProject, callbackProject, chefCallback: CHEF_RESUME_CALLBACK, testLabel, eventTag: taskTag,
        logFile: logPath, cwd: WORK_DIR });
      if (LANE && LANE.k >= 1) {
        // The run stays paused (lane kept for the next answer), or it is closed
        // and nothing is integrated (work kept on its branch, lane freed).
        if (code === 2) lanesMod.holdTask({ logsDir: LOGS, project, k: LANE.k });
        else {
          const r = lanesMod.abandonTask({ logsDir: LOGS, project, k: LANE.k, dir: LANE.dir, title: LANE.title });
          laneMainLog({ type: 'system', subtype: 'lane_task', lane: LANE.k, task: r.task || LANE.task, branch: r.branch || LANE.branch, title: LANE.title,
            state: 'abandoned', outcome: r.outcome, run: paused, ...(r.diff ? { diff: r.diff } : {}), promptHash: LANE.promptHash,
            text: `Exécution ${paused} arrêtée (« ${answer} ») : rien n'est intégré ; le travail reste sur la branche ${r.branch || LANE.branch}.` });
        }
      }
      process.exit(code);
    }
  }
  const pipeNotes = [];
  let kind = pipelineKindArg || null;
  let followUpCtx = null;
  // A request the classifier model could not classify is KEPT (never lost,
  // never classified by keywords — 0.66.0) until the user answers the pause:
  // « continuer » retries the model, an explicit prefix (/dev /léger…) chooses,
  // « abandonner » drops it.
  const PENDING_CLS = path.join(LOGS, `${projectName}.a-classer.json`);
  const readPendingCls = () => { try { const a = JSON.parse(fs.readFileSync(PENDING_CLS, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
  const writePendingCls = (a) => { if (a.length) fs.writeFileSync(PENDING_CLS, JSON.stringify(a, null, 2)); else { try { fs.rmSync(PENDING_CLS, { force: true }); } catch {} } };
  // logPath: the lane's log when the run works in a lane (P9); lane 0: logs/<p>.jsonl.
  const musicianLog = (ev) => { try { fs.appendFileSync(logPath, JSON.stringify({ orch_turn: TURN_ID, ...taskTag(ev), ...ev, timestamp: new Date().toISOString() }) + '\n'); } catch {} };
  const endTurn = (text, { paused = false } = {}) => {
    musicianLog({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
    musicianLog({ type: 'result', subtype: paused ? 'success' : 'success', is_error: false, num_turns: 1, duration_ms: 1, duration_api_ms: 1, stop_reason: 'end_turn',
      ...(paused ? { classification_pending: true } : {}), result: text });
  };
  let retriedPending = null;
  if (!pipe && !resumeRun) {
    const pendingCls = readPendingCls();
    const reply = prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').trim();
    if (pendingCls.length) {
      const prefixOnly = /^(\/[\p{L}-]+\s*)+$/u.test(reply);
      if (/^(continue|continuer|reprends|reprendre|r[ée]essa(ie|yer)|oui|go|vas-y)\b/i.test(reply) || prefixOnly) {
        retriedPending = pendingCls[0];
        musicianLog({ type: 'user_prompt', text: prompt, ...(sourceProject ? { source: sourceProject } : {}), ...(callbackProject ? { callback: callbackProject } : {}) });
        prompt = prefixOnly ? `${reply} ${retriedPending.prompt}` : retriedPending.prompt;
      } else if (/^(abandonner|abandonne|abandon|annuler|annule)\b/i.test(reply)) {
        writePendingCls(pendingCls.slice(1));
        musicianLog({ type: 'user_prompt', text: prompt, ...(sourceProject ? { source: sourceProject } : {}) });
        endTurn(`■ Demande abandonnée à votre demande, sans avoir été traitée : « ${String(pendingCls[0].prompt).slice(0, 200)} ».`);
        await laneExit(0, { end: 'done' });
      }
    }
  }
  // 0.144.0: a NEW run from the queue never starts in a checkout a paused run
  // left dirty — it waits for that run's end at the head of the queue (checked
  // before the classifier model is called: no call per retry).
  const holdable = !resumeRun && !CHEF_PAUSE && (FROM_QUEUE || queueIfBusy) && !(LANE && LANE.k >= 1) && !/^\s*\[CHEF_ANSWER\]/i.test(prompt);
  if (holdable) {
    const RQ = await import('./queue-requeue.mjs');
    const pausedRun = lanesMod.pausedPipelineRuns(LOGS, projectName).find(c => c.lane === 0) || null;
    const h = pausedRun ? RQ.startBlocker({ pausedRun, dirty: pipeEngine.uncommittedFiles(WORK_DIR) }) : null;
    if (h) await holdInQueue(h);
  }
  // 0.203.0 (usage-budget.mjs, user decision of 2026-11-24, lot 5): a heavy
  // non-urgent run waits in its queue while too many heavy turns run, and near
  // the 5-hour Claude limit a non-urgent task is postponed instead of being
  // stopped mid-work. Decided once, as soon as the pipeline is known (before the
  // classifier when the task names it: no model call per retry). Switch off =
  // nothing read, nothing written.
  let budgetDone = false;
  // Kept in the run (state.budgetPriority): the engine re-checks the window before each next step.
  let budgetPriority = null;
  const budgetGate = async () => {
    if (budgetDone || !pipe || resumeRun || projectName === CONDUCTOR) return;
    budgetDone = true;
    try {
      const UB = await import('./usage-budget.mjs');
      const settings = UB.readSettings(ROOT);
      if (!settings.enabled) return;
      // The chef launches with `--callback chef` and no `--source`: its turn is the fact.
      const priority = UB.taskPriority({ source: sourceProject || (TURN_OF_CHEF ? CONDUCTOR : null), pauseReply: queuedPauseReply(), chefAnswer: /^\s*\[CHEF_ANSWER\]/i.test(prompt) });
      const heavy = UB.isHeavy(pipe);
      if (heavy) budgetPriority = priority;
      const d = UB.budgetDecision({ settings, priority, heavy, usage: UB.readUsage(LOGS), heavyRunning: heavy ? UB.liveHeavy(LOGS, { exceptPid: process.pid }).length : 0 });
      // A chef launch can wait in the queue even without --queue-if-busy.
      const canWait = holdable || (TURN_OF_CHEF && !CHEF_PAUSE && !(LANE && LANE.k >= 1));
      if (d.action === 'defer' && canWait) await holdInQueue(UB.budgetHold(d), { direct: TURN_OF_CHEF });
      if (heavy) UB.registerHeavy(LOGS, { project: projectName, pipeline: pipe, priority });
    } catch { /* never blocking */ }
  };
  await budgetGate();
  // Explicit --pipeline dev without its mode or nature: the model decides them.
  if (!resumeRun && (!pipe || (pipe === 'dev' && (!mode || !kind)))) {
    // Phase 5 (0.52.0), 0.66.0: classification by the MEANING, by the model of
    // the routage.classifier slot — no keyword fallback.
    const { classifyEntry } = await import('./pipeline-classify.mjs');
    // 0.198.0: a direct reply of the user (or one relayed by the chef) to the project's
    // last Discussion is classified WITH that answer: the model says whether it decides
    // the action the Discussion prepared (user request 2026-11-23).
    if (!pipe && (!sourceProject || /^\s*\[CHEF_ANSWER\]/i.test(prompt))) {
      try { followUpCtx = (await import('./discussion-followup.mjs')).followUpContext({ logsDir: LOGS, project: projectName, projectDir: project.path }); } catch { followUpCtx = null; }
    }
    const c = await classifyEntry({ root: ROOT, logsDir: LOGS, text: prompt, project: projectName, entry: sourceProject ? `source:${sourceProject}` : 'dispatch',
      fixed: { ...(pipe ? { pipeline: pipe } : {}), ...(mode ? { mode } : {}), ...(kind ? { kind } : {}) }, context: followUpCtx });
    if (c.failed) {
      // Model unavailable, slot empty or invalid answer: a pause with a question,
      // the request kept — never a classification by keywords.
      const pend = readPendingCls().filter(p => p.prompt !== prompt);
      writePendingCls([{ prompt, at: new Date().toISOString(), why: c.why, ...(sourceProject ? { source: sourceProject } : {}) }, ...pend]);
      if (!retriedPending) musicianLog({ type: 'user_prompt', text: prompt, ...(sourceProject ? { source: sourceProject } : {}), ...(callbackProject ? { callback: callbackProject } : {}) });
      const q = `${projectName} en pause — répondez « continuer » (réessayer le classement), un préfixe explicite comme « /dev /léger » ou « /discussion » (je l’applique à la demande gardée), ou « abandonner » : la demande n’a pas pu être classée par le model (${c.why}).`;
      endTurn(`⏸ Je n’ai pas pu classer cette demande : ${c.why}.\n\nLe classement se fait par le sens, par le model de la case « routage.classifier » de la page Models, jamais par mots-clés. La demande est gardée, rien n’a été lancé.\n\n- « continuer » : je réessaie le classement (par exemple après avoir choisi un model pour cette case) ;\n- « /dev », « /dev /léger », « /discussion »… : vous choisissez vous-même le pipeline, je l’applique à la demande gardée ;\n- « abandonner » : j’oublie cette demande.\n\nNEEDS_USER_INPUT: ${q}`, { paused: true });
      if (LANE && LANE.k >= 1) {
        // Nothing ran in the lane: it is freed (the request waits in
        // .a-classer.json). The server reads lane 0's log only, so the question
        // goes to the chef and to the musician's log as a marker.
        laneMainLog({ type: 'system', subtype: 'lane_task', lane: LANE.k, task: LANE.task, branch: LANE.branch, title: LANE.title, state: 'input', outcome: 'classification_pending', question: q });
        await notifyConductor(`[CLASSEMENT EN ATTENTE] ${q}`, 'pipeline-classify', callbackProject || CONDUCTOR);
      }
      await laneExit(2, { end: 'done' });
    }
    if (retriedPending) writePendingCls(readPendingCls().filter(p => p.prompt !== retriedPending.prompt));
    classification = { pipeline: c.pipeline, mode: c.mode, kind: c.kind || null, confidence: c.confidence || 'explicite', classifier: c.classifier,
      ...(c.raison ? { raison: c.raison } : {}),
      // 0.180.0: a Development request that touches the interface (the classifier's word, by meaning).
      ...(c.interface ? { interface: true } : {}),
      // Pipelines phase 1: the operations named by the classifier (the engine then skips « Préparer »).
      ...(c.operations ? { operations: c.operations, ...(c.autorisation ? { autorisation: c.autorisation } : {}) } : {}),
      // 0.198.0: the reply decides the action of a Discussion.
      ...(c.suite ? { suite: true, followUpOf: c.followUpOf } : {}) };
    if (!kind && c.kind) kind = c.kind;
    // A gap is reported by the MODEL (« lacune »), never detected on words (0.66.0).
    if (c.lacune) {
      try {
        const obs = await import('./pipeline-observe.mjs');
        const key = `model:${crypto.createHash('sha1').update(String(prompt)).digest('hex').slice(0, 16)}`;
        obs.createObserver({ logsDir: LOGS }).record({ entry: 'signalement', project: projectName, text: prompt, caller: 'porte',
          gap: { key, reason: 'aucun-pipeline', why: `le model de classement ne trouve aucun pipeline pour cette demande d’action : ${c.raison || ''}`.trim(),
            proposal: { kind: 'pipeline', text: c.lacune } } });
      } catch { /* jamais bloquant */ }
    }
  }
  if (!pipe && !resumeRun && classification) {
    const c = classification;
    // The Exploitation lane is in service wherever the classifier may choose it (its switch, 0.141.0).
    if (pipeEngine.pipelineServed(ENFORCEMENT, c.pipeline)) {
      pipe = c.pipeline;
      if (!mode) mode = c.mode;
    } else {
      // Aucun tour hors pipeline (phase 5) : un pipeline pas encore en service
      // n'est pas disponible — règle utilisateur « inclassable = Discussion ».
      // La Discussion ne modifie rien ; elle dit comment relancer en /dev.
      pipe = 'discussion';
      classification.served = 'discussion';
      classification.notInService = c.pipeline;
      pipeNotes.push(`pipeline « ${c.pipeline} » pas encore en service — traité en Discussion (rien n'est modifié). Pour agir : relancer avec /dev (ou le sélecteur « Développement »).`);
    }
  }
  // 0.198.0: the reply decides the action a Discussion prepared — that action is launched
  // in the pipeline the model chose, with the plan and the decision verbatim.
  let actionPrompt = null;
  if (!resumeRun && followUpCtx && classification?.suite && pipe && pipe !== 'discussion') {
    const FU = await import('./discussion-followup.mjs');
    actionPrompt = FU.actionRequest({ reply: prompt.replace(/^\s*\[CHEF_ANSWER\]\s*/i, ''), ctx: followUpCtx });
    FU.markFollowedUp(LOGS, followUpCtx.run, { pipeline: pipe, mode: mode || null, reply: prompt.slice(0, 2000), by: sourceProject || 'utilisateur' });
    // Shown with the run's user_prompt (modeNote) and kept in run.json (classification.followUpOf).
    pipeNotes.push(`suite de la Discussion ${followUpCtx.run} : l’action préparée est lancée avec votre décision`);
  }
  if (NEW_SESSION) pipeNotes.push('--new-session sans effet : chaque exécution a ses propres sessions, par étape et par model');
  // --pipeline dev sans --mode : c'est le model de classement qui a choisi (Q9 : hésitation → léger, dans sa consigne).
  if (pipe === 'dev' && !mode && classification?.mode) mode = classification.mode;
  // 0.144.0: a dirty tree nobody explains would refuse this run — the task is
  // kept at the head of the queue and the chef alerted (durable), never lost.
  if (holdable && pipe && !resumeRun && pipeEngine.pipelineNeeds(pipe, mode).clean) {
    const h = (await import('./queue-requeue.mjs')).startBlocker({ dirty: pipeEngine.uncommittedFiles(WORK_DIR), needsClean: true, lane: LANE?.k || 0 });
    if (h) await holdInQueue(h);
  }
  await budgetGate();
  if (pipe || resumeRun) {
    const code = await pipeEngine.runPipeline({
      root: ROOT, logsDir: LOGS, project, projectName,
      prompt: (imagePaths.length || videoPaths.length
        ? `${actionPrompt || prompt}\n\nPièces jointes (à lire avec l'outil Read) :\n${[...imagePaths, ...videoPaths].map(p => `- ${p}`).join('\n')}`
        : actionPrompt || prompt) + (classification?.notInService
        ? `\n\n[Note de l'orchestrateur : cette demande relève du pipeline « ${classification.notInService} », pas encore en service sur ce projet. ` +
          'Elle est traitée en Discussion : ne modifie rien ; si elle demande une action, termine ta réponse en disant à l’utilisateur de la relancer avec /dev.]'
        : ''),
      promptForLog: prompt, pipeline: pipe, resumeRun, classification, mode, kind, acceptDefects, deleteDoubts, pauseOption, chefDecision, decidedBy: decidedByArg, noEscalate: NO_ESCALATE,
      interface: INTERFACE_FLAG || classification?.interface === true,
      ...(pipeNotes.length ? { modeNote: pipeNotes.join(' ; ') } : {}),
      callbackProject, chefCallback: CHEF_RESUME_CALLBACK, sourceProject, obsId, testLabel, budgetPriority,
      dispatchScript: fileURLToPath(import.meta.url),
      // P9: the run works in the lane acquired above (worktree, task branch).
      cwd: WORK_DIR, logFile: logPath, pidFile: pidPath, eventTag: taskTag,
      ...(LANE && LANE.k >= 1 ? { lane: { k: LANE.k, task: LANE.task, branch: LANE.branch, integration: LANE.integration } } : {}),
    });
    await laneExit(code);
  }
}

/** Ends a pipeline turn; in a lane ≥ 1 the task is integrated, kept for its answer or freed first (P9). */
async function laneExit(code, opts = {}) {
  if (LANE && LANE.k >= 1) {
    try { await finishLane(code, opts); } catch (e) { console.error(`[dispatch] intégration du couloir ${LANE.k} : ${e.message}`); }
  }
  process.exit(code);
}

/**
 * Which answer to a paused pipeline run this message is, or null: the replies
 * offered by the pause message, which the pipeline branch above acts on
 * (explicit menu words, not a keyword classification).
 */
function pausedReplyKind(text) {
  const reply = String(text || '').replace(/^\s*\[CHEF_ANSWER\]\s*/i, '').trim();
  if (/^(continue|continuer|reprends|reprendre|on continue|oui|go|vas-y)\b/i.test(reply)) return 'continuer';
  if (/^accept/i.test(reply)) return 'accepter';
  if (/^tout\s+supprimer\b/i.test(reply)) return 'tout supprimer';
  if (pauseMenu.KEEPING_KEYS.includes(pauseMenu.matchOptionKey(reply))) return pauseMenu.matchOptionKey(reply);
  if (/^(abandonner|abandonne|abandon|annuler|annule|arr[eê]te)\b/i.test(reply)) return 'abandonner';
  if (/^simplifi/i.test(reply)) return 'simplifier';
  if (/^changer?\s+(de\s+|le\s+)?mod[eè]le?/i.test(reply)) return 'changer le model';
  if (/^tester?(\s+(le|du|un)\s+mod[eè]le?)?\b/i.test(reply)) return 'tester le model';
  return pauseMenu.matchOptionKey(reply);
}

/** Posts a message to the chef through the server (never blocks the turn more than 4 s). */
function notifyConductor(text, source, to = CONDUCTOR, about = projectName) {
  // 0.199.0: the server may be restarting while this turn runs — the message is
  // then spooled and delivered when it is back (scripts/notify-spool.mjs).
  return import('./notify-spool.mjs').then(({ postNotifyOrSpool }) => postNotifyOrSpool({ root: ROOT, payload: { project: to, source, text, ...(about ? { about } : {}) } }))
    .then(() => undefined, () => undefined);
}

/** Dernière exécution EN PAUSE de ce projet (logs/runs/<run>/run.json), ou null. */
/** The pause menu choices other than « continuer » / « accepter » (explicit answers, not keyword routing). */
function pauseAnswer(reply) {
  // Keeping answers first: « arrêter en conservant … » must never read as « arrête » (a folding close).
  const key = pauseMenu.matchOptionKey(reply);
  if (pauseMenu.KEEPING_KEYS.includes(key)) return key;
  return /^(abandonner|abandonne|abandon|annuler|annule|arr[eê]te)\b/i.test(reply) ? 'abandonner'
    : /^simplifi/i.test(reply) ? 'simplifier'
    : /^changer?\s+(de\s+|le\s+)?mod[eè]le?/i.test(reply) ? 'changer le model'
    : /^tester?(\s+(le|du|un)\s+mod[eè]le?)?\b/i.test(reply) ? 'tester le model'
    : null;
}

/** The chef's paused Routage run an answer targets: the one cited with it, else the latest Routage run if paused (or orphaned). */
function chefPausedRun(name, reply) {
  const runsDir = path.join(LOGS, 'runs');
  const read = (r) => { try { return JSON.parse(fs.readFileSync(path.join(runsDir, r, 'run.json'), 'utf8')); } catch { return null; } };
  for (const id of reply.match(/\bp-\d{8}T\d{6}-[a-z0-9]{4,8}\b/g) || []) {
    const s = read(id);
    if (s?.project === name && s.pipeline === 'routage') return id;
  }
  let runs = [];
  try { runs = fs.readdirSync(runsDir).filter(r => pipeEngine.RUN_RE.test(r)).sort().reverse(); } catch { return null; }
  for (const r of runs.slice(0, 400)) {
    const s = read(r);
    if (!s || s.project !== name || s.pipeline !== 'routage') continue;
    return s.status === 'paused' || s.status === 'running' ? r : null;
  }
  return null;
}

function latestPausedRun(name) {
  try {
    const dir = path.join(LOGS, 'runs');
    const runs = fs.readdirSync(dir).filter(r => /^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/.test(r)).sort().reverse();
    for (const r of runs.slice(0, 50)) {
      let s; try { s = JSON.parse(fs.readFileSync(path.join(dir, r, 'run.json'), 'utf8')); } catch { continue; }
      if (s.project !== name) continue;
      // An orphaned run (« running », process dead) is paused first (0.114.0).
      if (s.status === 'running' && pipeEngine.reclaimOrphanedRun(LOGS, r)) return r;
      return s.status === 'paused' ? r : null;
    }
  } catch { /* aucun dossier */ }
  return null;
}

// ---------- mode double model (0.44.0) : délégation à dual-run.mjs ------------
// Ici, après la file : un musicien occupé a reçu la demande en file (avec ses
// deux models) et ce processus est déjà sorti. Dans une étape de pipeline, le
// mode double écrit dans le log de l'étape et sa relecture garde le jeton.
// Immutability principle (user rule 2026-11-03): every turn that writes code, any
// provider — code-writing pipeline steps and ordinary musician turns, not review or
// other judge/artefact steps (scripts/code-principles.mjs, data/code-principles.md).
// A dual run gets it once, from its parent: an action run hands it to both branches
// and to the synthesis (which writes the final code); a judge run writes no code.
let CODE_PRINCIPLES = '';
if (!CHEF_TARGET && !DUAL_BRANCH && !dualSynthesis) {
  const cp = await import('./code-principles.mjs');
  if (PIPE_STEP ? cp.writesCode(PIPE_STEP.key) : true) CODE_PRINCIPLES = cp.codePrinciplesRule();
  // Browser rule (user rule 2026-11-23, « tous les musiciens doivent appliquer cette
  // règle »): one browser, one session per test suite — every turn that writes tests
  // or code (scripts/browser-rule.mjs, data/browser-test-rule.md). Same carrier.
  const br = await import('./browser-rule.mjs');
  if (PIPE_STEP ? br.writesTests(PIPE_STEP.key, cp.writesCode) : true) CODE_PRINCIPLES += br.browserTestRule();
}
if (secondModel && !DUAL_BRANCH && !dualSynthesis) {
  const { runDual } = await import('./dual-run.mjs');
  const code = await runDual({
    root: ROOT, logsDir: LOGS, config, projectName, prompt: dualMode === 'action' ? prompt + CODE_PRINCIPLES : prompt, promptForLog: prompt,
    // In a lane (P9) the two branches start from the lane's worktree, and their
    // own worktrees are kept apart from those of the other lanes.
    project: STEP_LANE ? { ...project, path: WORK_DIR } : project, ...(STEP_LANE ? { wtScope: `lane${STEP_LANE}` } : {}),
    imagePaths, videoPaths,
    principal: { model: modelOverride, provider },
    second: { model: secondModel, provider: secondProvider || null },
    mode: dualMode, callbackProject, sourceProject, obsId,
    dispatchScript: fileURLToPath(import.meta.url),
    ...(PIPE_STEP ? {
      logFile: logPath, pidFile: pidPath, sessionFile: sessionPath,
      synthesisArgs: ['--pipeline-step', `${PIPE_STEP.run}:${PIPE_STEP.key}`, ...(pipelineSession ? ['--pipeline-session', pipelineSession] : [])],
      childEnvExtra: { ...(STEP_TOKEN ? { ORCH_STEP_TOKEN: STEP_TOKEN } : {}), ...(TURN_CALLBACK ? { ORCH_TURN_CALLBACK: TURN_CALLBACK } : {}) },
      stepPrompt: true,
      slotPrompts: slotPromptBlocks,
    } : {}),
  });
  process.exit(code);
}

// ---------- --new-session : archivage de la session courante -----------------
// ICI et pas plus tôt : si le musicien était occupé, la demande vient de
// partir en file (avec newSession) et ce processus est déjà sorti — rien ne
// doit être archivé avant que le tour ne tourne vraiment. Seulement pour
// claude : codex n'a pas de session, archiver ferait repartir à zéro le
// PROCHAIN tour claude sans que personne ne l'ait demandé.
let archivedSession = null;
if (NEW_SESSION && provider === 'claude') {
  if (sessionId) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    archivedSession = `${sessionPath}.bak-${stamp}`;
    try {
      fs.renameSync(sessionPath, archivedSession);
      console.log(`[dispatch] --new-session : session ${sessionId} archivée → ${path.basename(archivedSession)}`);
    } catch (e) {
      die(`--new-session : archivage de ${sessionPath} impossible (${e.message}) — tour annulé plutôt que de reprendre l'ancienne session`, 66);
    }
  }
  sessionId = null;          // ⇒ pas de --resume : le CLI ouvre une session neuve
} else if (NEW_SESSION) {
  console.log(`[dispatch] --new-session ignoré avec --provider ${provider} (pas de session à reprendre)`);
}

// ---------- calibrated context (0.99.0, scripts/context-policy.mjs) ----------
// An ordinary musician turn resumes its session only when the request
// continues the session's task; otherwise it starts fresh, without the history
// of the other developments. A continuation whose session grew too long starts
// fresh too, with the current task's context regenerated from the log. Not for
// a chef hand-off, steps (own block below), dual branches, codex. The main chef's
// renewal brings the restoration block (below); a chef slot gets only its own summary.
let contextDecision = null;
let contextTrace = null;   // what user_prompt.context records (cause, size, age, thresholds)
let regeneratedBrief = '';
// Resume packet of an automatic renewal (scripts/session-handoff.mjs): saved before the sidecar
// is archived; while no turn succeeded with it, every turn injects the same packet again.
const handoff = await import('./session-handoff.mjs');
let handoffPending = null;  // the packet this turn carries (acknowledged when the turn succeeds)
if (provider === 'claude' && !NEW_SESSION && !DUAL_BRANCH) {
  handoffPending = handoff.readPending(sessionPath);
  if (handoffPending) {
    regeneratedBrief = handoffPending.brief;
    contextDecision = { resume: !!sessionId, regenerate: true, cause: handoffPending.cause,
      reason: `paquet de reprise du ${handoffPending.createdAt} pas encore remis par un tour réussi : réinjecté` };
    contextTrace = { resume: !!sessionId, reason: contextDecision.reason, ...(handoffPending.cause ? { cause: handoffPending.cause } : {}),
      handoff: { pending: true, createdAt: handoffPending.createdAt, sourceSession: handoffPending.sourceSession } };
    console.log(`[dispatch] contexte : ${contextDecision.reason}`);
  }
}
/**
 * Automatic renewal: save the packet, then archive the sidecar. A packet that cannot be saved
 * postpones the renewal (old session resumed, said in the trace); an archive that fails cancels the turn (66).
 */
function renewSession(label) {
  try {
    handoffPending = handoff.savePending(sessionPath, { sourceSession: sessionId, cause: contextDecision.cause || null, brief: regeneratedBrief }).packet;
    contextTrace = contextTrace && { ...contextTrace, handoff: { pending: true, createdAt: handoffPending.createdAt, sourceSession: handoffPending.sourceSession } };
  } catch (e) {
    console.error(`[dispatch] ${label} : paquet de reprise impossible à enregistrer (${e.message}) — renouvellement différé, session reprise`);
    contextDecision = { ...contextDecision, resume: true, regenerate: false, reason: `${contextDecision.reason} — renouvellement différé (paquet de reprise impossible à enregistrer)` };
    contextTrace = contextTrace && { ...contextTrace, resume: true, deferred: true };
    regeneratedBrief = '';
    return;
  }
  archivedSession = `${sessionPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try { fs.renameSync(sessionPath, archivedSession); } catch (e) {
    die(`${label} : archivage de ${sessionPath} impossible (${e.message}) — tour annulé plutôt que de reprendre l'ancienne session`, 66);
  }
  sessionId = null;
}
// The chef and its slots follow the size / idle thresholds too: their conversation is
// continuous, so a chef turn always continues its task (sameTask). A hand-off turn has its own session.
// Settings switched off (session-policy.json, enabled: false): the earlier rules, the chef out of them.
let sessionRulesOn = true;
try { sessionRulesOn = (await import('./context-policy.mjs')).readSessionSettings(ROOT).settings.enabled; } catch { /* defaults: on */ }
if (provider === 'claude' && !NEW_SESSION && !CHEF_HANDOFF && !handoffPending
    && (sessionRulesOn || (projectName !== CONDUCTOR && !CHEF_TARGET))
    && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && sessionId) {
  try {
    const cp = await import('./context-policy.mjs');
    const fsc = await import('./fleet-status-core.mjs');
    const { lines } = fsc.tailLines(logPath);   // the lane's log (lane 0: logs/<p>.jsonl)
    const st = fsc.deriveState(lines);
    ({ decision: contextDecision, trace: contextTrace } = cp.decideFromLines(lines, {
      forceResume: FORCE_RESUME, sameTask: SAME_TASK || CHEF_TARGET, source: sourceProject || null,
      prompt, state: st.state, awaitingChef: !!st.awaitingChef,
    }, { root: ROOT }));
    if (contextDecision.regenerate) regeneratedBrief = cp.taskBrief(lines, { cause: contextDecision.cause });
    if (!contextDecision.resume && contextDecision.regenerate) renewSession('contexte calibré');
    else if (!contextDecision.resume) {
      // A new task: no packet to carry (the task text is autonomous).
      archivedSession = `${sessionPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { fs.renameSync(sessionPath, archivedSession); } catch (e) {
        die(`contexte calibré : archivage de ${sessionPath} impossible (${e.message}) — tour annulé plutôt que de reprendre l'ancienne session`, 66);
      }
      sessionId = null;
    }
    console.log(`[dispatch] contexte : ${contextDecision.resume ? 'session reprise' : 'session neuve'} — ${contextDecision.reason}`);
  } catch (e) {
    // The policy never blocks a turn: on any error, the turn resumes as before.
    console.error(`[dispatch] contexte calibré indisponible (${e.message}) — session reprise`);
    contextDecision = null;
  }
}

// ---------- pipeline step: reuse of the previous step's session -------------
// Steps sharing a session group resume it (user decision 2026-11-25). A session
// past the existing length threshold is archived: the step starts fresh (its
// prompt and artefacts carry what it needs).
if (provider === 'claude' && PIPE_STEP && !DUAL_BRANCH && sessionId && !handoffPending) {
  try {
    const cp = await import('./context-policy.mjs');
    const logs = fs.readdirSync(STEP_DIR).filter(f => f.endsWith('.jsonl')).map(f => {
      const file = path.join(STEP_DIR, f);
      return { mtimeMs: fs.statSync(file).mtimeMs, text: fs.readFileSync(file, 'utf8') };
    });
    const lines = cp.sessionLines(logs, sessionId);
    // A step of the same session group always continues its task: only size and idle age can end it.
    ({ decision: contextDecision, trace: contextTrace } = cp.decideFromLines(lines, { sameTask: true }, { root: ROOT }));
    if (!contextDecision.resume) {
      if (contextDecision.regenerate) regeneratedBrief = cp.taskBrief(lines, { cause: contextDecision.cause });
      renewSession('session d’étape'); // never returns on an archive failure (66)
      console.log(`[dispatch] session d'étape : ${contextDecision.reason}`);
    }
  } catch (e) {
    console.error(`[dispatch] longueur de la session d'étape illisible (${e.message}) — session reprise`);
    contextDecision = null; regeneratedBrief = '';
  }
}

// ---------- règle de fin de tour : pas d'attente sur l'arrière-plan (0.24.1) --
//
// Un tour `claude -p` se termine au `result` et ses tâches d'arrière-plan sont
// TUÉES avec lui (`system/task_notification` status "stopped"). Deux musiciens
// ont fini leur tour sur « je reprends dès que le banc/le déploiement se
// termine » (TranslateOverlay, vuBox, 25/09) : le process est mort, personne
// n'a repris, et la notification résiduelle a en plus produit un result
// fantôme au tour suivant. La consigne s'ajoute à tout dispatch de musicien
// (pas au chef : c'est un routeur, il ne lance pas ce genre de process).
function backgroundRule(notifyTo) {
  return `\n\n---\nRÈGLE DE FIN DE TOUR : ton tour s'arrête à ta dernière réponse et toute tâche d'arrière-plan ` +
    `(run_in_background, « & », Start-Job) est alors TUÉE — personne ne reprendra « quand elle aura fini ». ` +
    `Ne termine donc JAMAIS un tour en comptant sur un process d'arrière-plan. Soit tu l'exécutes en ` +
    `avant-plan et tu attends son résultat dans ce tour ; soit, s'il est trop long (entraînement, génération, ` +
    `script long), tu le lances DÉTACHÉ et INSCRIT, OBLIGATOIREMENT par : node "${path.join(ROOT, 'scripts', 'bg.mjs')}" run ` +
    `--label "<ce que c'est>" [--eta-min <durée estimée en minutes>] -- <ta commande> ` +
    `(jamais cmd /c, Start-Process ni un lancement par WMI seuls : une tâche non inscrite est signalée « non inscrite » sur ta carte). ` +
    `bg.mjs lance SANS FENÊTRE : n'ouvre jamais de fenêtre de console (ni start, ni cmd /k) ; ` +
    `une fenêtre visible ouverte par ton travail est signalée sur ta carte et dans ton journal. ` +
    `Elle survit à ton tour, s'affiche sur ta carte (quoi, depuis quand, avancement, fin estimée ; avancement : ` +
    `node "${path.join(ROOT, 'scripts', 'bg.mjs')}" progress <id> "<texte>"), et sa fin te réveille et prévient « ${notifyTo} » ` +
    `(journal : logs/bg-processes/<id>.log de l'orchestrateur ; aucun notify.mjs à ajouter) — dis-le explicitement dans ta réponse.` +
    // 2026-12-01 (« Je vois toujours 3 projets en "Actif en fond"… »): a permanent service is not work.
    `\nSERVICE PERMANENT (serveur, gardien, qui ne finit jamais) : ce n'est pas une tâche ; lance-le sans fenêtre par ` +
    `node "${path.join(ROOT, 'scripts', 'bg.mjs')}" service -- <commande> et déclare-le dans .orchestrateur/pipeline.json ` +
    `(operations.services.<nom> : "process" = un extrait de sa ligne de commande, "port") : il s'affiche alors comme service ` +
    `(état, port, depuis quand), jamais comme « actif en fond ». Un serveur d'outillage (qui sert des brouillons, des aperçus) ` +
    `se déclare de même, avec "tooling": true ; jamais par bg.mjs run.` +
    // 2026-11-24 (« Ne plus attendre en boucle »): a long verification never keeps a turn alive.
    `\nVÉRIFICATION LONGUE (tests, non-régression ciblée, build) : jamais de boucle d'attente (sleep, Monitor, sondage). ` +
    `Lance-la DÉTACHÉE : node "${path.join(ROOT, 'scripts', 'verify-job.mjs')}" launch ${projectName} [--label "<quoi>"] ` +
    `[--commit "<message de commit>"] [--callback ${notifyTo}] -- <commande> (--callback si tu dois rendre compte à « ${notifyTo} »), ` +
    `puis TERMINE ton tour aussitôt. ` +
    `Une seule vérification lourde à la fois par projet (les suivantes attendent leur tour, visibles dans le tableau de bord). ` +
    `À la fin, l'orchestrateur commite (si --commit, vérification verte et contenu inchangé) et te réveille avec le résultat ` +
    `(--wake chef pour réveiller le chef à ta place). Dans une copie de couloir, commite toi-même avant et lance sans --commit.`;
}

// ---------- règle des exigences utilisateur (0.36.0) ------------------------
//
// Règle utilisateur, pour toute la flotte : « à partir du moment où je fais une
// demande spécifique à propos d'une fonctionnalité, il faut rajouter un test de
// non-régression pour plus tard ». Même mécanisme que la règle de fin de tour :
// dans le prompt de chaque musicien, jamais dans le texte affiché.
// 0.142.0 (idle-regression.mjs): with the switch on, the task's tests only —
// never a full run before nor after: the program runs it later, while idle.
// The text with the switch off is the previous one, word for word. A pipeline
// step keeps the value its run froze when it started.
const IdleReg = await import('./idle-regression.mjs');
const UNIT_DELIVERY = (() => {
  try {
    if (PIPE_STEP) {
      const st = JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', PIPE_STEP.run, 'run.json'), 'utf8'));
      if (typeof st.idleRegression === 'boolean') return st.idleRegression;
    }
    const s = IdleReg.readSettings(ROOT);
    return IdleReg.enabledFor(s, projectName) || (!!project?.devOf && IdleReg.enabledFor(s, project.devOf));
  } catch { return false; }
})();
function userRequirementsRule() {
  if (typeof UNIT_DELIVERY !== 'undefined' && UNIT_DELIVERY) return IdleReg.requirementsRuleText(true);
  return `\n\n---\nRÈGLE DES EXIGENCES UTILISATEUR : toute demande de l'utilisateur concernant une fonctionnalité ` +
    `(comportement voulu, réglage, correction signalée) doit être protégée par un TEST AUTOMATISÉ ajouté à la ` +
    `suite de non-régression du projet, rejouée à chaque évolution, et tracée dans docs/USER_REQUIREMENTS.md ` +
    `(date, demande verbatim, test associé). Crée ce fichier et la suite s'ils n'existent pas. Avant toute ` +
    `modification, rejoue cette suite ; après, rejoue-la et signale tout échec. Un test d'exigence utilisateur ne ` +
    `peut être ni supprimé ni affaibli sans l'accord explicite de l'utilisateur (demande-le par NEEDS_USER_INPUT).`;
}

// ---------- commandes simples (0.37.0) ---------------------------------------
//
// En mode non interactif, l'analyse de sécurité du CLI refuse sans recours les
// commandes PowerShell qu'elle ne sait pas valider (91 refus relevés sur la
// flotte : opérations multiples, $( ), script, .NET…). Autoriser l'outil n'y
// change rien : on réduit la source.
function simpleCommandsRule() {
  return `\n\n---\nCOMMANDES : préfère l'outil Bash, ou des commandes PowerShell simples — une commande par appel, ` +
    `sans sous-expression $( ), ni tableau @( ), ni bloc de script { }, ni chemin calculé, ni appel .NET. ` +
    `Sinon le CLI refuse l'appel en mode non interactif, sans recours possible.`;
}

// ---------- Stale test runs are stopped, not awaited (0.94.0) ----------------
// User, 2026-10-14: « si un test est detecte comme inutile, on aurait pu
// l'arreter pour ne pas perdre de temps et commencer l'autre ? Si oui, il faut
// en faire une regle ». A run on content changed since its start proves
// nothing about the content to deliver. Only the run the musician started
// itself may be stopped: never a shared process, a server or another turn.
function staleTestRule() {
  return `\n\n---\nTEST PÉRIMÉ : si tu modifies le contenu testé pendant qu'un test ou une non-régression que TU as ` +
    `lancé tourne encore, son résultat est périmé. Arrête-le immédiatement (TaskStop, ou taskkill /T de SON PID) et ` +
    `relance-le sur le contenu final, au lieu d'attendre sa fin. N'arrête JAMAIS autre chose que ce lancement : ni un ` +
    `serveur (7777 ou autre), ni un processus partagé, ni le tour d'un autre musicien.`;
}

// ---------- Authorisation requests explained (0.78.0) ------------------------
function permissionExplainRule(langName) {
  return `\n\n---\nAUTORISATIONS : pour chaque appel Bash, PowerShell ou Monitor, renseigne toujours le champ ` +
    `« description » de l'outil, en ${langName}, en une phrase : ce que fait la commande et pourquoi tu en as besoin ` +
    `(ex. « Lance la non-régression ciblée pour vérifier la correction avant le commit »). Si l'appel demande une ` +
    `autorisation, c'est cette phrase que l'utilisateur lit, à côté de la commande, pour décider.`;
}

// ---------- TODO list (0.75.0) -----------------------------------------------
// The dashboard shows each musician's TODO_LIST.md read-only, with the name of
// the musician next to each done item. That name is recorded by todo.mjs from
// this turn's ORCH_TURN_PROJECT: a line ticked by hand has no name.
function todoRule() {
  const todo = path.join(ROOT, 'scripts', 'todo.mjs').replace(/\\/g, '/');
  return `\n\n---\nTODO LIST : ta liste est TODO_LIST.md à la racine de ton projet (affichée en lecture seule à ` +
    `l'utilisateur). Ajoute, démarre et coche tes items avec cette commande, jamais en éditant les cases à la main : ` +
    `node "${todo}" add [--type projet|fonctionnalite|correction|autre] "<titre>" · ` +
    `node "${todo}" start <id> · node "${todo}" done <id> (ou --match "<extrait du titre>") · ` +
    `node "${todo}" list. Elle date l'entrée et enregistre ton nom au moment où tu coches.`;
}

// ---------- Identifier marks (0.107.0) ---------------------------------------
// User request (2026-10-16): « il faut que toutes references a un identifiant
// quelconque soit un lien qui ouvre un overlay qui decrit ou explique ce qu'est
// cet identifiant ». The web client (public/id-links.js) links what it
// recognises; the marks make every identifier recognisable, whatever its form.
// Prose for the reader only: a mark inside JSON, code or a command would
// corrupt it, hence the explicit exclusions.
const ID_MARK_STEPS = new Set(['rapporter', 'repondre']);
function idRefRule() {
  return `\n\n---\nIDENTIFIANTS : dans le texte que tu écris pour l'utilisateur ou le chef (réponse, rapport, résumé, question), ` +
    `encadre chaque identifiant cité par des doubles crochets pour que le tableau de bord en fasse un lien explicatif : ` +
    `[[t-1a2b3c]] (item TODO), [[p-20261016T101500-a1b2c3]] (exécution de pipeline), [[q-…]] (file d'attente), ` +
    `[[attente:75627914]] (tâche du Routage en attente), [[commit:3e3b51b]], [[v0.105.0]], [[projet:nom]], ` +
    `[[fichier:scripts/dispatch.mjs]], [[case:routage.classifier]] (case de la page Models). Le préfixe (todo, run, queue, ` +
    `attente, commit, version, projet, fichier, case) est facultatif quand la forme suffit. Garde le titre à côté ` +
    `([[t-1a2b3c]] « titre »). JAMAIS de crochets dans du JSON, du code, une commande, un message de commit, un fichier ` +
    `écrit ou une valeur lue par un programme (projet, pipeline, identifiant d'un champ) : là, l'identifiant reste nu.`;
}

/** Lanes (0.101.0): the musician works in a parallel lane, on a task branch. */
function laneRule() {
  return `\n\n---\nCOULOIR PARALLÈLE : tu travailles dans le couloir ${LANE.k} de ${projectName}, une copie isolée du dépôt (git worktree) : ` +
    `${LANE.dir.replace(/\\/g, '/')}, sur la branche ${LANE.branch}. D'autres tâches de ce musicien tournent peut-être en même temps dans d'autres copies. ` +
    `Reste dans ce dossier (n'écris jamais dans ${project.path.replace(/\\/g, '/')}), commite ton travail sur cette branche, ne pousse rien. ` +
    `NE MODIFIE NI le numéro de version (package.json, build.gradle) NI CHANGELOG.md : écris à la place un fragment changelog.d/${LANE.task}.md ` +
    `qui commence par « ---\\nbump: patch|minor|major\\n--- » suivi des sections Keep a Changelog (### Added, ### Fixed…). ` +
    `Dans la ligne que tu ajoutes au registre des exigences, la colonne version vaut « à l'intégration » : l'orchestrateur y écrit la version attribuée. ` +
    `À la fin de ton tour, l'orchestrateur intègre la branche dans ${LANE.integration} et attribue lui-même la version. ` +
    `Dans ton compte rendu, n'écris donc jamais que c'est « livré », « en prod » ou « intégré » : écris « prêt à intégrer (branche ${LANE.branch}) » ; ` +
    `l'orchestrateur confirme l'intégration au chef, ou lui signale qu'elle n'a pas pu se faire. ` +
    `Si tu poses une question (NEEDS_USER_INPUT / NEEDS_CHEF_INPUT), précise que la réponse doit être envoyée avec « --lane ${LANE.k} ».`;
}

// ---------- callback injection ----------------------------------------------

// 2026-11-27 (chef): end notices that arrived while this musician was busy go to the next
// turn of its main session (shown in the thread too), never to a queued turn of their own.
if (!PIPE_STEP && !DUAL_BRANCH && !dualSynthesis && projectName !== CONDUCTOR && !(LANE && LANE.k >= 1)) {
  const PN = await import('./pending-notices.mjs');
  const notices = PN.takeNotices(LOGS, projectName);
  if (notices.length) prompt = prompt + PN.noticesBlock(notices);
  else if (PENDING_NOTICES_ONLY) {
    console.log(`[dispatch] ${projectName} : aucun avis de fin en attente (déjà reçu par un autre tour) — pas de tour`);
    process.exit(0);
  }
} else if (PENDING_NOTICES_ONLY) {
  console.log(`[dispatch] ${projectName} : réveil pour avis de fin hors de la session principale — pas de tour`);
  process.exit(0);
}
// promptForLog = original prompt shown in the viewer (no boilerplate).
// prompt       = what actually reaches claude (with injected callback instruction).
const promptForLog = prompt;
// Calibrated context (0.99.0): a session too long to resume is replaced by the
// current task's context, regenerated from the log — sent to the model only.
// The MAIN chef (no slot, or slot 1) gets its last exchanges as a section of the restoration block instead.
const MAIN_CHEF = projectName === CONDUCTOR && provider === 'claude' && !PIPE_STEP && !DUAL_BRANCH && !dualSynthesis
  && !CHEF_HANDOFF && (CHEF_SLOT == null || CHEF_SLOT === 1);
if (regeneratedBrief && !MAIN_CHEF) prompt = `${regeneratedBrief}\n\n${prompt}`;
if (callbackProject) {
  // 0.37.2 — le résumé passe par un FICHIER. L'ancienne consigne (variable
  // shell multi-ligne RESUME="…" puis printf | node notify.mjs --stdin) était
  // refusée par l'analyse de sécurité du CLI en mode non interactif, et le
  // texte long tombait en plus sur la limite de 2 Ko de /api/notify (500).
  // Write dans le dossier du projet (toujours autorisé), puis une commande
  // simple ; notify.mjs supprime le fichier après l'envoi.
  const notifyPath = path.join(ROOT, 'scripts', 'notify.mjs').replace(/\\/g, '/');
  // In a lane, the file goes in the lane's folder (always writable, never committed).
  const cbFile = path.join(WORK_DIR, '.orchestrateur-callback.md').replace(/\\/g, '/');
  prompt = prompt + `\n\n---\nUne fois ta tâche terminée — ou si tu as un point important à signaler en cours de route — envoie un résumé au projet « ${callbackProject} » en DEUX étapes, sans variable shell, heredoc, printf ni pipe (le CLI refuse ces commandes) :\n\n  1. Écris le résumé complet (markdown, tableaux et accents permis, pas de limite de taille gênante) avec l'outil Write dans le fichier :\n     ${cbFile}\n  2. Lance exactement cette commande Bash :\n     node "${notifyPath}" ${callbackProject} --file "${cbFile}" --source ${projectName}\n\nnotify.mjs supprime le fichier après l'envoi (ne le commite pas). Adapte le contenu au contexte : ce que tu as accompli, découvert, ou la question que tu poses. Si l'utilisateur doit faire lui-même quelque chose (étapes manuelles, vérification, réglage), écris pour chaque étape une ligne qui commence par « ${USER_ACTION_SENTINEL} » : le chef est alors prévenu qu'une action de l'utilisateur est attendue.`;
}
// Seul `prompt` (ce que reçoit claude) porte la règle ; `promptForLog` reste le
// texte d'origine, donc le fil et le panneau n'affichent pas ce bloc.
const promptBeforeRules = prompt;
if (projectName !== CONDUCTOR) prompt = prompt + backgroundRule(callbackProject || CONDUCTOR);
if (projectName !== CONDUCTOR) prompt = prompt + userRequirementsRule();
if (projectName !== CONDUCTOR) prompt = prompt + simpleCommandsRule();
if (projectName !== CONDUCTOR) prompt = prompt + todoRule();
if (projectName !== CONDUCTOR) prompt = prompt + staleTestRule();
if (LANE && LANE.k >= 1) prompt = prompt + laneRule();
// Calibrated context (0.99.0): a pipeline step gets only the rules it can use
// (scripts/context-policy.mjs, stepRules) — not the TODO rule of a whole turn,
// nor the requirements rule at a step that writes neither tests nor delivery.
if (PIPE_STEP && projectName !== CONDUCTOR) {
  const { stepRules } = await import('./context-policy.mjs');
  const keep = new Set(stepRules(PIPE_STEP.key.replace(/^\d+-/, '')));
  const RULE_TEXT = { background: () => backgroundRule(callbackProject || CONDUCTOR), requirements: userRequirementsRule,
    commands: simpleCommandsRule, todo: todoRule, stale: staleTestRule };
  prompt = promptBeforeRules + ['background', 'requirements', 'commands', 'todo', 'stale'].filter(r => keep.has(r)).map(r => RULE_TEXT[r]()).join('');
}

// ---------- langue de discussion (0.51.0) ------------------------------------
// Demande utilisateur : « La langue de la discussion doit pouvoir etre fixee et
// tu dois t'y tenir. » Une consigne écrite une fois (CLAUDE.md du chef) n'a pas
// suffi : le chef dérivait vers l'anglais au fil d'un long contexte anglais.
// La consigne part donc à la FIN de CHAQUE tour (chef, slots, musiciens, étapes,
// branches et relecture du mode double, codex/NVIDIA/OpenRouter), là où elle
// pèse le plus. Un model qui maîtrise mal la langue choisie travaille en
// anglais ; sa sortie destinée à l'utilisateur est reformulée (portier, plus bas).
const langMod = await import('./language.mjs');
const LANG_TARGET = langMod.languageFor(ROOT, projectName);
const LANG_MODEL = modelOverride || (provider === 'claude' ? model
  : provider === 'codex' ? (project.codexModel || config.defaults?.codexModel || 'gpt (config codex)')
  : project[`${provider}Model`] || '');
const LANG_WORK = langMod.workingLanguage(ROOT, LANG_MODEL, LANG_TARGET);
// 0.78.0 — user request: « une demande d'autorisation donne la commande à
// autoriser. Il faut aussi donner une explication de celle-ci ». The tool
// call's `description` is shown to the user next to the command when the call
// needs an authorisation: ask for it, in the discussion language.
// 0.107.0 — identifier marks: every turn whose text reaches the reader (not a
// dual branch, not a pipeline step that writes machine-read artefacts).
if (!DUAL_BRANCH && (!PIPE_STEP || ID_MARK_STEPS.has(PIPE_STEP.key.replace(/^\d+-/, '')))) prompt = prompt + idRefRule();
prompt = prompt + CODE_PRINCIPLES;
// How to ask the user (user, 2026-11-05): every musician turn and pipeline step, any
// provider (scripts/question-rule.mjs, data/question-rule.md). The chef routes questions.
if (!CHEF_TARGET) prompt = prompt + (await import('./question-rule.mjs')).questionRule();
if (projectName !== CONDUCTOR) prompt = prompt + permissionExplainRule(langMod.LANGS[LANG_TARGET]?.name || 'français');
prompt = prompt + langMod.languageRule(LANG_TARGET, LANG_WORK.working);
// Le portier ne vérifie que ce qui est destiné à l'utilisateur : ni une branche
// du mode double, ni un tour d'étape (le moteur vérifie le résultat final).
const LANG_GATE = !DUAL_BRANCH && !PIPE_STEP;

// Restoration of the main chef's fresh session (chef-state.mjs): the block reaches the
// model only, at the head of the prompt; the thread's `user_prompt` stays the original text.
let restoreTrace = null;
let alertTrace = null; // vanished items reported in this prompt (count, size)
let restoreOffset = null; // chef log size at launch: recorded once a turn ends well
if (MAIN_CHEF) {
  try {
    const cs = await import('./chef-state.mjs');
    restoreOffset = cs.logOffset(LOGS, CONDUCTOR);
    let restoreBlock = ''; // goes first; the alerts follow it
    const analyses = []; // texts the classifier could not analyse: kept as alerts
    const compressed = !!sessionId && cs.compressedSinceDelivery(LOGS, CONDUCTOR);
    // A pending resume packet: the renewal's turn failed (maybe after a new session id was written): restore again.
    const reason = handoffPending && sessionId ? `session-${handoffPending.cause || 'renewal'}-retry`
      : sessionId ? 'compaction' : NEW_SESSION ? 'new-session'
      : contextDecision && !contextDecision.resume && contextDecision.cause ? `session-${contextDecision.cause}` : 'no-session';
    let questions = null; // null: the block falls back to the sentinel-only reading; also marks answered ones for the watch
    if (!sessionId || compressed || handoffPending) {
      try { questions = await cs.openQuestionsAfterAnswers({ root: ROOT, logsDir: LOGS, conductor: CONDUCTOR, onIncomplete: x => analyses.push(x) }); } catch { /* classifier unavailable */ }
      let promises = null; // null: the block falls back to every owed promise, finished or not
      try { promises = await cs.openPromises({ root: ROOT, logsDir: LOGS, conductor: CONDUCTOR, config, onIncomplete: x => analyses.push(x) }); } catch { /* classifier unavailable */ }
      const block = cs.buildRestoration({ root: ROOT, config, conductor: CONDUCTOR, reason, questions, promises, exchanges: regeneratedBrief });
      restoreBlock = block;
      restoreTrace = { reason, size: block.length };
    }
    if (regeneratedBrief && !restoreBlock) prompt = `${regeneratedBrief}\n\n${prompt}`; // never lost: no block carried it
    // Items that vanished from their sources without proof of resolution: alerted at every turn until acknowledged (after the restoration block, if any).
    const alertText = cs.renderAlerts(cs.checkDisappearances({ root: ROOT, logsDir: LOGS, conductor: CONDUCTOR, config, analyses, openNow: questions }).alerts);
    prompt = restoreBlock + alertText + prompt;
    if (alertText) alertTrace = { count: (alertText.match(/^- /gm) || []).length, size: alertText.length };
  } catch (e) {
    console.error(`[dispatch] restauration du chef : ${e.message}`);
    if (regeneratedBrief && !prompt.includes(regeneratedBrief)) prompt = `${regeneratedBrief}\n\n${prompt}`;
  }
}

// ---------- env scrub -------------------------------------------------------

const env = { ...process.env };
// Subscription/OAuth auth only — NEVER forward a provider API key to a child.
// Claude rides the Max/Pro OAuth session (~/.claude/), codex rides its own
// OAuth login (`codex login`). Forwarding a key would silently move billing
// off the subscription. Guards anthropics/claude-code#39903.
delete env.ANTHROPIC_API_KEY;
delete env.OPENAI_API_KEY;
// The NVIDIA key is used ONLY by our own https client (runNvidiaFailover),
// sent ONLY to integrate.api.nvidia.com. It must never reach a child process
// (a codex last-resort spawn rides its own OAuth). loadNvidiaKey reads it from
// the parent process.env / .env, so scrubbing the child copy is harmless here.
delete env.NVIDIA_API_KEY;
// Même règle pour la clé OpenRouter (0.43.0) : seuls nos modules la lisent,
// depuis .env ; aucun fils (claude, codex) n'en hérite.
delete env.OPENROUTER_API_KEY;
// Scientific databases (0.187.0): read from .env by our own modules only.
delete env.SEMANTIC_SCHOLAR_API_KEY;
delete env.OPENALEX_API_KEY;
// Un dispatch lancé PAR ce tour n'est pas un essai : le marquage ne se transmet pas.
delete env.ORCH_TEST_LABEL;
// Pipelines (0.48.0) : le tour sait de quel projet il est, et s'il est une
// étape. Un dispatch.mjs lancé depuis ce tour est jugé là-dessus (refus).
env.ORCH_TURN_PROJECT = projectName;
// 2026-11-26: what this turn launches (verify-job.mjs) inherits its callback, so
// the end of the chain still wakes the chef — never one from another turn.
const handedCallback = callbackProject || (PIPE_STEP || DUAL_BRANCH ? TURN_CALLBACK : null);
if (handedCallback) env.ORCH_TURN_CALLBACK = handedCallback; else delete env.ORCH_TURN_CALLBACK;
// 0.219.0: notify.mjs tells the server a report comes from a lane turn (its end wakes the chef anyway).
if (LANE && LANE.k >= 1) env.ORCH_TURN_LANE = String(LANE.k); else delete env.ORCH_TURN_LANE;
// 0.142.0: the targeted run of this turn never falls back to the full one.
if (UNIT_DELIVERY) env.ORCH_UNIT_DELIVERY = '1'; else delete env.ORCH_UNIT_DELIVERY;
if (PIPE_STEP || STEP_GRANT) env.ORCH_TURN_STEP = PIPE_STEP ? `${PIPE_STEP.run}:${PIPE_STEP.key}` : `${STEP_GRANT.run}:${STEP_GRANT.key}`;
else delete env.ORCH_TURN_STEP;
delete env.ORCH_STEP_TOKEN;

// ---------- shared log setup ------------------------------------------------

// « Je veux qu'il y ait toutes les logs » (0.67.0): every line this turn writes
// carries the same `orch_turn`, so the activity journal attributes it to THIS
// turn even when another writer's lines land in between, or when the turn's
// tail is written after its result (failover leg, background task, own error).
const logStream = tagTurnLines(fs.createWriteStream(logPath, { flags: 'a' }));
logStream.write(`\n`); // ensure boundary from previous turn

/**
 * Close the log and exit — WAITING for the buffered writes to reach disk.
 *
 * `process.exit()` does not flush pending WriteStream data. Calling it right
 * after `logStream.end()` silently truncated whatever was written in the last
 * few milliseconds of the turn: the synthetic `result`, and — worse — the
 * entire `failover` audit trail plus the codex output, since those are all
 * emitted immediately before exit. Observed in testing: the turn ran, the
 * console showed [FAILOVER], and the JSONL held nothing.
 *
 * We therefore exit from the stream's finish callback, with a 2 s ceiling so
 * a wedged stream can never hang a dispatch.
 */
/** The CLI writes `result` without a timestamp: stamp it (0.58.0), so every
 *  turn end can be dated (Routage dependencies, journal, supervision). */
function stampResultLine(l) {
  if (!/"type"\s*:\s*"result"/.test(l) || /"timestamp"\s*:/.test(l)) return l;
  try { const ev = JSON.parse(l); if (ev.type !== 'result') return l; ev.timestamp = new Date().toISOString(); return JSON.stringify(ev); }
  catch { return l; }
}

function endLogAndExit(code) {
  let exited = false;
  const go = async () => {
    if (exited) return;
    exited = true;
    if (LANE && LANE.k >= 1) {
      try { await finishLane(code); } catch (e) { console.error(`[dispatch] intégration du couloir ${LANE.k} : ${e.message}`); }
    }
    process.exit(code);
  };
  // Deliberately NOT unref'd: the timer must hold the event loop open long
  // enough for the flush to land, otherwise Node would exit 0 on its own.
  const guard = setTimeout(go, 2000);
  try { logStream.end(() => { clearTimeout(guard); go(); }); }
  catch { clearTimeout(guard); go(); }
}

/**
 * End of a turn in lane k ≥ 1 (0.101.0): a question keeps the lane for the
 * answer; otherwise the task branch is integrated (scripts/lanes.mjs
 * finishTask). Every outcome is written to the lane log and, as a one-line
 * marker, to the musician's log; a paused integration is reported to the chef.
 */
async function finishLane(code, opts = {}) {
  // 0.217.0: the integration is a recorded process (scripts/bg-processes.mjs): its end gives
  // ONE end notice (user's thread, chef woken); a dispatch that dies here is closed by the safety net.
  let BG = null, bg = null;
  try { BG = await import('./bg-processes.mjs'); bg = BG.registerProcess(path.dirname(LOGS), { kind: 'lane-integration', project: projectName, label: LANE.title, ref: `couloir ${LANE.k}`, pid: process.pid }); } catch (e) { console.error(`[dispatch] registre des processus de fond : ${e.message}`); }
  let res = null;
  try {
    const st = fs.statSync(logPath);
    const fd = fs.openSync(logPath, 'r');
    const len = Math.min(st.size, 4 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    for (const l of buf.toString('utf8').split('\n')) {
      if (!l.includes(TURN_ID) || !l.includes('"result"')) continue;
      try { const e = JSON.parse(l); if (e.type === 'result' && e.orch_turn === TURN_ID) res = e; } catch {}
    }
  } catch {}
  const text = String(res?.result || '');
  // A paused pipeline run ends its turn with code 2 and a question (P9): the
  // lane is kept for the answer, its work left uncommitted for the engine.
  const pipelinePaused = !!(res && !res.is_error && res.pipeline_paused);
  const asked = res && !res.is_error && (code === 0 || pipelinePaused) && lanesMod.turnAsks(text);
  // A limit hold asks nothing but is no failure: the lane is kept for the relaunch, nothing told to the chef.
  const limitHeld = pipelinePaused && !!res.limit_hold;
  const end = opts.end || (asked || limitHeld ? 'input' : !res || res.is_error || code !== 0 ? 'error' : 'done');
  const notifySpoolMod = await import('./notify-spool.mjs').catch(() => null);
  const laneLog = (ev) => {
    try { fs.appendFileSync(logPath, JSON.stringify({ orch_turn: TURN_ID, ...ev, timestamp: new Date().toISOString() }) + '\n'); } catch {}
    // finishTask waits synchronously: the lane_main_held notice goes through the spool (the server delivers it within 30 s).
    if (ev.subtype === 'lane_main_held' && notifySpoolMod) {
      try { notifySpoolMod.spoolNotify(LOGS, { project: CONDUCTOR, source: 'lane-integration', text: ev.text, about: projectName }); } catch {}
    }
  };
  // 0.219.0: the end of the TURN is told before the integration (release check, 20–60 min):
  // the server wakes the awaiting chef with this report now (scripts/report-wake.mjs).
  laneMainLog(lanesMod.laneTurnEndMarker({ lane: LANE, end, report: text, callback: callbackProject, turnId: TURN_ID, limitHeld,
    wakeGen: Number(process.env.DISPATCH_WAKE_GEN) || 0 }));
  const r = lanesMod.finishTask({ logsDir: LOGS, project, k: LANE.k, dir: LANE.dir, turnEnd: end, title: LANE.title, log: laneLog, commitOnInput: !pipelinePaused });
  const marker = lanesMod.laneEndMarker({ lane: LANE, r, end, run: res?.pipeline?.run, question: end === 'input' && !limitHeld ? text.slice(-600) : null,
    wakeGen: Number(process.env.DISPATCH_WAKE_GEN) || 0 });
  if (r.outcome === 'paused') laneLog({ type: 'system', subtype: 'lane_integration_paused', lane: LANE.k, task: marker.task, branch: marker.branch, reason: r.reason, why: r.why, diff: r.diff || null });
  // A limit stops a lane turn in the lane's own journal: say it in the main one too.
  const note = relayLaneNote(res, LANE.k, logPath);
  if (note) laneMainLog({ ...note, timestamp: new Date().toISOString() });
  laneMainLog(marker);
  const say = r.outcome === 'integrated' ? `intégrée (${r.commit}${r.version ? `, v${r.version}` : ''})`
    : r.outcome === 'nothing' ? 'rien à intégrer' : r.outcome === 'input' ? `en attente d'une réponse (--lane ${LANE.k})` : `intégration en pause : ${r.why}`;
  console.log(`[dispatch] ${projectName} couloir ${LANE.k} : tâche ${say}`);
  const pausedText = r.outcome === 'paused' ? `[INTÉGRATION EN PAUSE] ${projectName}, couloir ${LANE.k} — « ${LANE.title.slice(0, 120)} » : NON INTÉGRÉE — ce travail n'est PAS sur ${LANE.integration}, donc pas livré ni en prod, quoi qu'en dise le compte rendu du musicien. Cause : ${r.why}. Le travail reste sur la branche ${r.branch}${r.diff ? ` (différences : ${r.diff})` : ''}. Rien n'a été écrasé ni poussé. À faire : fusionner cette branche dans ${LANE.integration} (conflit à résoudre) ou la relancer ; liste des branches non intégrées : node scripts/lanes.mjs status ${projectName}.` : null;
  if (bg) {
    // The end notice replaces the plain notifications of 0.189.0 ([INTÉGRATION EN PAUSE], [INTÉGRÉE]).
    const closure = r.outcome === 'integrated' ? { outcome: 'ok', cause: `intégrée sur ${LANE.integration} (${r.commit}${r.version ? `, v${r.version}` : ''})` }
      : r.outcome === 'paused' ? { outcome: 'paused', cause: `NON INTÉGRÉE (pas livrée ni en prod) : ${r.why}`, details: pausedText,
        next: `fusionner la branche ${r.branch} dans ${LANE.integration} ou relancer la tâche ; node scripts/lanes.mjs status ${projectName}`,
        // Same key as the lane marker's wake (scripts/lane-end-wake.mjs): one wake of the chef, not two.
        chefWakeKey: `lane-end:${projectName}:${marker.task}:paused:${r.reason || ''}` }
      : { outcome: 'ok', quiet: true, cause: r.outcome === 'input' ? 'en attente d’une réponse à la question du tour' : 'rien à intégrer' };
    try { BG.closeProcess(path.dirname(LOGS), bg.id, closure); } catch (e) { console.error(`[dispatch] clôture du registre : ${e.message}`); }
  } else if (r.outcome === 'paused') {
    // 0.189.0: said plainly — the musician's own report may already say « livré ».
    await notifyConductor(pausedText, 'lane-integration');
  } else if (r.outcome === 'integrated') {
    await notifyConductor(`[INTÉGRÉE] ${projectName}, couloir ${LANE.k} — « ${LANE.title.slice(0, 120)} » : sur ${LANE.integration} (${r.commit}${r.version ? `, v${r.version}` : ''}).`, 'lane-integration');
  }
}

// Synthetic "user_prompt" event so the viewer can show what was asked before
// any real stream-json event arrives.
const userPromptEvent = { type: 'user_prompt', text: promptForLog, timestamp: new Date().toISOString() };
if (imagePaths.length) userPromptEvent.attachmentPaths = imagePaths;
if (sourceProject) userPromptEvent.source = sourceProject;
// CALLBACK WAKE (0.20.0) — record the EXPECTATION, additively.
//
// `--callback <chef>` already tells the musician "report back to chef" by
// injecting prose into its prompt (below), but nothing ever recorded that the
// chef is *waiting*. Stamping it on the turn's opening event makes the
// expectation durable (it lives in the musician's own log, so it survives a
// server restart) and unambiguous (it belongs to THIS turn, not to the project).
// The server's watcher reads it back to decide whether a finished turn should
// wake the chef for a synthesis.
if (callbackProject) userPromptEvent.callback = callbackProject;
// Wake generation of the turn that spawned us. A chef turn started BY a wake
// runs with DISPATCH_WAKE_GEN=n in its environment; its Bash tool inherits it,
// so any dispatch.mjs the chef launches from that turn stamps the same n here.
// Past WAKE_MAX_GEN the watcher wakes in report-only mode, whose dispatches
// are refused above — that is the anti-loop bound, carried by the data.
const inheritedWakeGen = Number(process.env.DISPATCH_WAKE_GEN || 0);
if (Number.isFinite(inheritedWakeGen) && inheritedWakeGen > 0) {
  userPromptEvent.wakeGen = inheritedWakeGen;
}
// Diagnostic en une ligne : le tour de chef dit lui-même qu'il est en rapport seul.
if (POOL_ASSIGN && process.env.DISPATCH_REPORT_ONLY === '1') userPromptEvent.reportOnly = true;
if (testLabel) userPromptEvent.test = { label: testLabel };
// Langue du tour : cible, langue de travail du model, et pourquoi.
userPromptEvent.lang = { target: LANG_TARGET, working: LANG_WORK.working, model: LANG_MODEL || null, reliable: LANG_WORK.reliable, source: LANG_WORK.source };

/**
 * Portier de langue (0.51.0) : vérifie le texte final destiné à l'utilisateur ;
 * en cas d'écart, écrit l'événement du journal, puis la version reformulée
 * (message synthétique marqué `lang`, l'original y reste consultable), et
 * renvoie le texte à mettre dans le result. Jamais bloquant : une erreur rend
 * le texte tel quel.
 */
let lastAssistantTextSeen = '';
async function gateFinalText(text) {
  if (!LANG_GATE || !text || !String(text).trim()) return { text };
  try {
    const g = await langMod.languageGate(ROOT, { text, target: LANG_TARGET, working: LANG_WORK.working, model: LANG_MODEL, project: projectName });
    for (const e of g.events) logStream.write(JSON.stringify({ ...e, timestamp: new Date().toISOString() }) + '\n');
    if (g.lang) {
      logStream.write(JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: g.text }] },
        lang: g.lang, timestamp: new Date().toISOString() }) + '\n');
      const { original, ...meta } = g.lang;
      return { text: g.text, lang: meta };
    }
  } catch (e) { console.error(`[dispatch] portier de langue : ${e.message}`); }
  return { text };
}
// Trace du --new-session : ce tour ne reprend PAS la session précédente.
if (restoreTrace) userPromptEvent.restore = restoreTrace;
if (alertTrace) userPromptEvent.chefAlerts = alertTrace;
if (NEW_SESSION && provider === 'claude') {
  userPromptEvent.newSession = true;
  if (archivedSession) userPromptEvent.archivedSession = path.basename(archivedSession);
}
// Trace of the Chef case of the Models page (0.245.0): this turn asked for that model.
if (CHEF_CASE && EXPLICIT_MODEL === CHEF_CASE.model && !modelOverride) userPromptEvent.chefModel = { model: CHEF_CASE.model, source: 'chef-case' };
// Trace of the calibrated context (0.99.0): resumed or fresh, and why.
if (contextDecision) {
  userPromptEvent.context = { ...(contextTrace || { resume: contextDecision.resume, reason: contextDecision.reason }),
    ...(regeneratedBrief ? { regenerated: true } : {}) };
  if (!contextDecision.resume && archivedSession) userPromptEvent.archivedSession = path.basename(archivedSession);
}
// POOL (0.22.0) — stampage d'origine, même mécanisme que wakeGen.
//
// Deux cas, distingués par la CIBLE et non par une seconde variable :
//   · cible = le chef  ⇒ ce tour EST la consommation d'un ticket de la file :
//     on stampe `ticket`/`slot`. C'est le log qui prouve « pris par CHEF n »,
//     jamais la réponse HTTP.
//   · cible = un musicien ⇒ `DISPATCH_SLOT`/`DISPATCH_TICKET` ont été hérités
//     de l'env du chef via son outil Bash : c'est le tour de chef qui ATTEND
//     ce résultat. On stampe `callbackSlot`/`callbackTicket` pour que le point
//     revienne au bon chef (exploité en P0-B).
// A hand-off turn consumes no pool ticket: its inherited slot/ticket are the
// Routage turn's, already closed by that turn's result.
if (CHEF_SLOT != null && !CHEF_HANDOFF) {
  if (projectName === CONDUCTOR) {
    userPromptEvent.slot = CHEF_SLOT;
    if (CHEF_TICKET) userPromptEvent.ticket = CHEF_TICKET;
  } else {
    userPromptEvent.callbackSlot = CHEF_SLOT;
    if (CHEF_TICKET) userPromptEvent.callbackTicket = CHEF_TICKET;
  }
}
// Mode double : une branche trace son rôle ; la relecture prolonge le tour que
// le parent a ouvert (pas de second user_prompt, un seul tour au journal).
if (DUAL_BRANCH) userPromptEvent.dual = { run: DUAL_BRANCH.run, role: DUAL_BRANCH.role, model, provider, modelSource: STEP_GRANT ? 'pipeline' : EXPLICIT_MODEL ? 'flag' : 'project' };
// Traçabilité par étape (plan §3.1) : exécution, étape, model et sa source.
if (PIPE_STEP) userPromptEvent.pipelineStep = { run: PIPE_STEP.run, key: PIPE_STEP.key, model, provider, modelSource: EXPLICIT_MODEL ? 'pipeline' : 'project-default' };
// Tour hors pipeline : la raison est écrite, donc visible (décision n° 1).
if (pipelineBypass) userPromptEvent.pipelineBypass = pipelineBypass;
if (CHEF_HANDOFF) userPromptEvent.chefHandoff = CHEF_HANDOFF;
// Lanes (0.101.0): which lane runs this turn, and the rule that pinned it.
if (LANE) userPromptEvent.lane = { lane: LANE.k, ...(LANE.branch ? { branch: LANE.branch, task: LANE.task } : {}), ...(LANE.rule ? { rule: LANE.rule } : {}), ...(LANE.resumed ? { resumed: true } : {}) };
if (dualSynthesis) {
  logStream.write(JSON.stringify({
    type: 'system', subtype: 'dual_review_start', dual: { run: dualSynthesis, role: 'relecture' },
    model, provider, modelSource: EXPLICIT_MODEL ? 'flag' : 'project',
    text: `relecture par le principal ${model}`, timestamp: new Date().toISOString(),
  }) + '\n');
} else {
  logStream.write(JSON.stringify(userPromptEvent) + '\n');
  if (pipelineBypass) {
    logStream.write(JSON.stringify({ type: 'system', subtype: 'pipeline_bypass', ...pipelineBypass,
      text: `hors pipeline : ${pipelineBypass.reason}`, timestamp: new Date().toISOString() }) + '\n');
  }
}

/**
 * Échec d'un tour à model EXPLICITE (règle « aucun fallback »). Écrit la
 * décision (system/fallback_refused) puis un result is_error qui clôt le tour.
 * Volontairement PAS `synthetic` : un result synthétique est traité comme
 * « clos par le système » et n'émet ni notification ni réveil — or le chef
 * DOIT recevoir ce ✕. `model_unavailable` sert au serveur à ne pas drainer la
 * file tout de suite derrière (le balayage de secours le fera, jamais sous
 * limite). `duration_api_ms` est omis exprès : ce result ne doit jamais
 * ressembler à un « result fantôme » (0 tour / 0 ms).
 */
/** Marqueur posé par kill-stalled.mjs juste avant de tuer ce tour. Consommé. */
function killedByConductor(since) {
  const p = path.join(LOGS, `${projectName}.killed`);
  try {
    const st = fs.statSync(p);
    fs.unlinkSync(p);
    return st.mtimeMs >= since - 1000;
  } catch { return false; }
}

/** « 5 min 03 s », « 42 s ». */
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min${s % 60 ? ` ${String(s % 60).padStart(2, '0')} s` : ''}` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/**
 * Échec d'un fournisseur, lisible tel quel (0.47.2) : « ✕ échec : NVIDIA 504
 * après 5 min », plutôt qu'un message brut ou, pire, un « processus perdu ».
 * La durée vient de la passerelle quand elle la donne (« après 5 min 00 s »),
 * sinon c'est la durée du tour.
 */
function providerFailureText(label, msg, elapsedMs) {
  const s = String(msg || '');
  const code = (/\bHTTP (\d{3})\b/.exec(s) || /\b(4\d\d|5\d\d)\b/.exec(s) || [])[1];
  const after = (/après (\d+ (?:min|s|h)[^—)\n]*)/.exec(s) || [])[1];
  const when = after ? after.trim() : fmtDur(elapsedMs);
  if (code) return `✕ échec : ${label} ${code} après ${when}`;
  const short = s.replace(/\s+/g, ' ').trim().slice(0, 160);
  return `✕ échec : ${label}${short ? ` — ${short}` : ''} (après ${when})`;
}

let explicitFailed = false;
function failExplicitModel(reason, extra = {}) {
  if (explicitFailed) return;
  explicitFailed = true;
  const { headline, ...rest } = extra;
  extra = rest;
  const fromChefCase = !modelOverride && CHEF_CASE?.model === EXPLICIT_MODEL;
  const cause = `${headline ? `${headline} — ` : ''}model demandé ${EXPLICIT_MODEL} indisponible : ${reason} — aucun fallback (règle utilisateur)` +
    (fromChefCase ? ` — ${chefModelMod.chefFailureHint(EXPLICIT_MODEL)}` : '');
  if (fromChefCase) extra = { ...extra, chefCase: true };
  console.error(`[dispatch] fallback refusé : model explicite ${EXPLICIT_MODEL} — ${reason}`);
  try {
    logStream.write(JSON.stringify({
      type: 'system', subtype: 'fallback_refused',
      model_requested: EXPLICIT_MODEL, provider, reason, ...extra,
      text: `fallback refusé : model explicite ${EXPLICIT_MODEL}`,
      timestamp: new Date().toISOString(),
    }) + '\n');
    logStream.write(JSON.stringify({
      type: 'result', subtype: 'error_model_unavailable', is_error: true,
      model_unavailable: true, model_requested: EXPLICIT_MODEL, provider,
      result: cause, num_turns: 0,
      ...(sessionId ? { session_id: sessionId } : {}),
      timestamp: new Date().toISOString(),
    }) + '\n');
  } catch {}
  try { fs.unlinkSync(pidPath); } catch {}
  endLogAndExit(1);
}

/**
 * codex ne dit PAS dans son flux --json quel model il a servi. Sa « rollout »
 * (~/.codex/sessions/AAAA/MM/JJ/rollout-…-<thread_id>.jsonl) le consigne : on
 * la relit après le tour. Résultat : ok=true (que le model demandé), ok=false
 * + served (un autre model a servi), ok=null + why (introuvable / pas de champ
 * model — rien n'est prouvé, on le journalise sans faire échouer le tour).
 * Les sous-threads (ex. `guardian` en codex-auto-review) ont leur propre
 * fichier : ils ne sont pas confondus avec le thread principal.
 */
function verifyCodexRollout(threadId, requested, codexHome) {
  if (!threadId) return { ok: null, why: 'thread_id inconnu (codex n’a pas émis thread.started)' };
  const home = codexHome || process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.codex');
  const days = new Set();
  for (const back of [0, 1]) {
    const d = new Date(Date.now() - back * 86_400_000);
    for (const [y, m, dd] of [[d.getFullYear(), d.getMonth() + 1, d.getDate()], [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]]) {
      days.add(path.join(home, 'sessions', String(y), String(m).padStart(2, '0'), String(dd).padStart(2, '0')));
    }
  }
  let file = null;
  for (const dir of days) {
    try {
      const hit = fs.readdirSync(dir).find(f => f.endsWith(`-${threadId}.jsonl`));
      if (hit) { file = path.join(dir, hit); break; }
    } catch { /* jour absent */ }
  }
  if (!file) return { ok: null, why: `rollout du thread ${threadId} introuvable` };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { ok: null, why: `rollout illisible : ${e.message}` }; }
  const served = [...new Set([...text.matchAll(/"model"\s*:\s*"([^"]+)"/g)].map(m => m[1]))];
  if (!served.length) return { ok: null, why: 'aucun champ model dans la rollout', file };
  const other = served.find(s => !modelMatches(requested, s));
  return other ? { ok: false, served: other, file } : { ok: true, served: served[0], file };
}

/**
 * Tue l'arbre d'un processus fils (Windows : taskkill /T /F, comme le serveur).
 * `now` : the child has not started any tool yet (system/init). taskkill takes
 * ~2 s to start on a machine with ~1 500 processes, long enough for a wrong
 * model to begin working, so the child itself is terminated at once; its only
 * descendant then (the MCP server) exits when its stdin closes.
 */
function killTree(child, { now = false } = {}) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    if (now) { try { child.kill('SIGKILL'); } catch {} }
  } else {
    try { child.kill('SIGKILL'); } catch {}
  }
}

// ============================================================================
// PROVIDER BRANCH
// ============================================================================

/**
 * Run the turn through the OpenAI Codex CLI.
 *
 * @param {boolean} isFailover  true when reached from the Claude failover
 *        path. Only changes logging, the default model, and the exit
 *        behaviour on failure — there is NO second failover level.
 */
async function runCodex(isFailover = false) {

  // ── Codex path ─────────────────────────────────────────────────────────────
  //
  // The OpenAI Codex CLI (@openai/codex) has its own non-interactive mode,
  // `codex exec --json`, whose event schema is NOT Claude's stream-json. We
  // run it and translate every event into the Claude schema (see the mapper
  // below) so the rest of the pipeline (chokidar → SSE → Musician state
  // machine → fleet-status) is unaffected.
  //
  // Limitations vs Claude:
  //   • No session continuity. `codex exec resume <thread_id>` exists but is
  //     not wired up; each turn is independent.
  //   • Auth is codex's own OAuth (`codex login`, ~/.codex/auth.json).
  //     No API key is forwarded — both ANTHROPIC_API_KEY and OPENAI_API_KEY
  //     are scrubbed from the child env.

  /**
   * Locate the codex CLI and return how to spawn it: { cmd, prefixArgs }.
   *
   * WHY THIS IS NOT JUST "return 'codex.cmd'":
   * Since the BatBadBut fix (Node ≥18.20.2/20.12/21.7, and every Node 24),
   * `spawn()` with `shell: false` THROWS EINVAL on a `.cmd`/`.bat` target.
   * The previous implementation returned `codex.cmd` (or a bare `codex`
   * PATH lookup that resolves to `.cmd` via PATHEXT), so the codex path
   * could not start at all on this machine — the failover would have died
   * on an uncaught EINVAL at the exact moment it was needed.
   *
   * Resolution order, safest first:
   *   1. CODEX_BIN — explicit operator override (test stubs use this).
   *   2. The package's own `codex.js`, run as `node codex.js`. Argv stays an
   *      array, no shell is involved, so nothing in the prompt can be
   *      interpreted as a command. This is the path we want.
   *   3. A real `codex.exe` — also spawnable directly.
   *   4. `.cmd` wrapper via cmd.exe — last resort, see the note below.
   *
   * npm bin dirs are discovered from PATH as well as the usual locations,
   * because a custom npm prefix (here: I:\npm-global) is invisible to a
   * hardcoded %APPDATA%\npm list.
   */
  function resolveCodexBin() {
    const fromEnv = process.env.CODEX_BIN;
    if (fromEnv) return classifyCodexBin(fromEnv);
    if (process.platform !== 'win32') return { cmd: 'codex', prefixArgs: [] };

    // Candidate npm bin directories, in priority order.
    const dirs = [];
    const home = process.env.USERPROFILE || process.env.HOME;
    if (home) {
      dirs.push(path.join(home, 'AppData', 'Roaming', 'npm'), path.join(home, '.local', 'bin'));
    }
    for (const p of (process.env.PATH || '').split(path.delimiter)) {
      if (p && p.trim()) dirs.push(p.trim());
    }
    try {
      for (const u of fs.readdirSync('C:\\Users', { withFileTypes: true })) {
        if (!u.isDirectory()) continue;
        if (u.name === 'Public' || u.name === 'Default' || u.name.startsWith('All ')) continue;
        dirs.push(`C:\\Users\\${u.name}\\AppData\\Roaming\\npm`);
      }
    } catch {}

    const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

    // Pass 1 — the JS entry point (safest).
    for (const d of dirs) {
      const js = path.join(d, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (isFile(js)) return { cmd: process.execPath, prefixArgs: [js] };
    }
    // Pass 2 — a native executable.
    for (const d of dirs) {
      const exe = path.join(d, 'codex.exe');
      if (isFile(exe)) return { cmd: exe, prefixArgs: [] };
    }
    // Pass 3 — the .cmd shim.
    for (const d of dirs) {
      const cmdFile = path.join(d, 'codex.cmd');
      if (isFile(cmdFile)) return classifyCodexBin(cmdFile);
    }
    return { cmd: 'codex', prefixArgs: [] };
  }

  /** Turn an explicit binary path into a safe spawn descriptor. */
  function classifyCodexBin(bin) {
    if (/\.(mjs|js|cjs)$/i.test(bin)) return { cmd: process.execPath, prefixArgs: [bin] };
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
      // LAST RESORT. A batch shim cannot be spawned directly (EINVAL), so it
      // must go through cmd.exe. `/d /s /c` plus wrapping the whole command
      // line in one extra pair of quotes is the documented-safe form, and
      // windowsVerbatimArguments stops Node from re-quoting on top of ours.
      // Prefer the .js route above whenever it exists — the prompt is
      // attacker-shaped text and we do not want it near a command line.
      return { cmd: process.env.ComSpec || 'cmd.exe', prefixArgs: ['/d', '/s', '/c', bin], viaCmd: true };
    }
    return { cmd: bin, prefixArgs: [] };
  }

  const codexBinInfo = resolveCodexBin();
  // Choix du model (0.25.1). Avant : `… || 'gpt-4o'` codé en dur — sans
  // codexModel configuré (le cas du poste), tout dispatch codex partait sur
  // gpt-4o, en ignorant `--model` ET le défaut de ~/.codex/config.toml.
  //   · tour codex demandé : --model > project.codexModel > defaults.codexModel
  //     > rien (codex lit alors SON config.toml) ;
  //   · leg de failover : INCHANGÉ — codexModel configuré > FAILOVER_CODEX_MODEL.
  //     Le `--model` d'un dispatch Claude qui bascule en failover est un model
  //     Claude : il ne doit jamais atteindre codex.
  // Harnais (0.47.0) : NVIDIA et OpenRouter tournent DANS codex, avec leur
  // fournisseur déclaré par -c model_providers.* (NVIDIA via la passerelle du
  // serveur, qui traduit Responses → chat/completions ; OpenRouter en direct).
  const harness = !isFailover && HARNESS_PROVIDER ? provider : null;
  const runLabel = harness || 'codex';
  const { model: codexModel, source: codexModelSource } = isFailover
    ? (project.codexModel || config.defaults?.codexModel
        ? { model: project.codexModel || config.defaults.codexModel, source: project.codexModel ? 'project' : 'defaults' }
        : { model: FAILOVER_CODEX_MODEL, source: 'failover' })
    : modelOverride          ? { model: modelOverride,              source: 'flag' }
    : harness                ? { model: project[`${harness}Model`], source: 'project' }   // jamais codexModel pour NVIDIA / OpenRouter
    : project.codexModel     ? { model: project.codexModel,         source: 'project' }
    : config.defaults?.codexModel ? { model: config.defaults.codexModel, source: 'defaults' }
    : { model: null, source: 'codex-config' };
  // Pour la trace seulement : quand on laisse codex choisir, on écrit dans le
  // log ce que son config.toml désigne, pour que le chef puisse le vérifier.
  const loggedCodexModel = codexModel || readCodexConfigModel() || 'défaut codex (config.toml illisible)';
  const fakeSid    = `codex-${crypto.randomUUID()}`;

  const codexWeb = /\b(WebSearch|WebFetch)\b/.test(tools);
  // Correspondance des outils du projet avec le bac à sable codex (plan §2.7) :
  // sans Edit/Write/Bash, le projet est en lecture seule.
  const canWrite = /\b(Edit|Write|Bash)\b/.test(tools);
  const harnessCfg = [];
  let harnessError = null;
  if (harness === 'openrouter') {
    const key = loadProviderKey('OPENROUTER_API_KEY');
    if (!key) harnessError = 'clé OpenRouter absente (page Models → Clés API)';
    else env.OPENROUTER_API_KEY = key;   // ce fils seulement : codex en a besoin pour appeler OpenRouter
    harnessCfg.push('-c', 'model_provider=openrouter',
      '-c', 'model_providers.openrouter.name="OpenRouter"',
      // ORCH_OPENROUTER_BASE_URL : faux OpenRouter local de la suite de tests.
      '-c', `model_providers.openrouter.base_url="${process.env.ORCH_OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}"`,
      '-c', 'model_providers.openrouter.wire_api="responses"',
      '-c', 'model_providers.openrouter.env_key="OPENROUTER_API_KEY"');
  } else if (harness === 'nvidia') {
    try { env.ORCH_GATEWAY_TOKEN = derivedToken(ROOT, 'gateway'); } catch (e) { harnessError = `jeton de passerelle indisponible : ${e.message}`; }
    harnessCfg.push('-c', 'model_provider=orchnv',
      '-c', 'model_providers.orchnv.name="NVIDIA (passerelle de l\'orchestrateur)"',
      '-c', `model_providers.orchnv.base_url="http://127.0.0.1:${process.env.ORCH_PORT || 7777}/api/llm-gateway/${codexWeb ? 'nvidia-web' : 'nvidia'}/v1"`,
      '-c', 'model_providers.orchnv.wire_api="responses"',
      '-c', 'model_providers.orchnv.env_key="ORCH_GATEWAY_TOKEN"');
  }
  // Les commandes du model ne voient jamais la clé ni le jeton (codex les
  // exclut déjà par motif *KEY*/*TOKEN* ; vérifié réellement le 2026-10-08).
  if (harness) harnessCfg.push('-c', 'shell_environment_policy.exclude=["OPENROUTER_API_KEY","ORCH_GATEWAY_TOKEN","NVIDIA_API_KEY"]');

  logStream.write(JSON.stringify({
    type: 'system', subtype: 'init', session_id: fakeSid,
    provider: runLabel, ...(harness ? { harness: 'codex' } : {}), failover: isFailover || undefined,
    model: loggedCodexModel, modelSource: codexModelSource,
    sandbox: canWrite ? 'workspace-write' : 'read-only',
    webSearch: harness === 'nvidia' ? (codexWeb ? 'web_fetch (passerelle)' : 'aucun (projet sans outils web)')
      : harness === 'openrouter' ? 'aucun (OpenRouter : pas de recherche web dans codex)'
      : codexWeb ? 'live' : 'défaut codex (projet sans outils web)',
    timestamp: new Date().toISOString(),
  }) + '\n');
  if (harnessError) {
    if (EXPLICIT_MODEL) { failExplicitModel(harnessError); return; }
    logStream.write(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: harnessError, session_id: fakeSid, provider: runLabel, num_turns: 1, timestamp: new Date().toISOString() }) + '\n');
    try { fs.unlinkSync(pidPath); } catch {}
    endLogAndExit(1);
    return;
  }

  // Where codex writes its final assistant message. Authoritative source for
  // the synthetic `result` text — more reliable than reassembling it from the
  // event stream. Removed once read.
  const lastMsgPath = path.join(LOGS, `${projectName}.codex-last.txt`);
  try { fs.unlinkSync(lastMsgPath); } catch {}

  // ── Invocation (codex-cli 0.147.0, verified against `codex exec --help`) ──
  //
  // `codex exec` is the non-interactive mode. Flag notes, each one learned the
  // hard way from the real CLI:
  //   • The old `--approval-mode full-auto` / `--quiet` pair NO LONGER EXISTS.
  //     Passing it made codex exit 2 immediately ("unexpected argument").
  //   • `--approve-for-me` is its replacement: auto-approval routed through
  //     the workspace-write sandbox.
  //   • `-s/--sandbox` is MUTUALLY EXCLUSIVE with `--approve-for-me` ("cannot
  //     be used with"). --approve-for-me already implies workspace-write, so
  //     we must NOT pass -s alongside it.
  //   • `--dangerously-bypass-approvals-and-sandbox` is the codex equivalent
  //     of --dangerously-skip-permissions. FLEET RULE: never used.
  //   • `--skip-git-repo-check` is required — several fleet projects are not
  //     git repositories and codex otherwise refuses to run.
  //   • `--json` emits JSONL events (mapped to the Claude schema below).
  //   • Prompt goes through STDIN with the `-` placeholder: no argv length
  //     limit, and nothing in the prompt can ever reach a command line.
  // RECHERCHE WEB (0.27.0). `codex exec` n'a pas de --search (drapeau de la
  // TUI seulement) ; la clé de config `web_search` (disabled|cached|indexed|
  // live, vérifiée sur codex-cli 0.154.0) l'active. On suit le même opt-in par
  // projet que côté Claude : un projet dont les `tools` accordent le web
  // (WebFetch/WebSearch) a la recherche live ; sinon on ne passe rien et codex
  // garde son défaut. La recherche est un outil côté serveur OpenAI : le bac à
  // sable workspace-write ne la bloque pas, et aucune clé n'est transmise.
  const codexArgs = [
    'exec',
    ...(codexModel ? ['--model', codexModel] : []),   // absent ⇒ codex applique son config.toml
    ...harnessCfg,
    // La recherche live est un outil côté serveur OpenAI : seulement pour codex/OpenAI.
    ...(codexWeb && !harness ? ['-c', 'web_search=live'] : []),
    // --approve-for-me implique workspace-write ; sans outil d'écriture : lecture seule.
    ...(canWrite ? ['--approve-for-me'] : ['-s', 'read-only']),
    '--skip-git-repo-check',
    '--json',
    '--cd', WORK_DIR,
    '--output-last-message', lastMsgPath,
    // Images are natively supported here, unlike the old path which dropped
    // them silently — matters when a failover replays a turn that had attachments.
    ...imagePaths.flatMap(p => ['--image', p]),
    '-',   // read the prompt from stdin
  ];

  // spawn() can THROW synchronously (EINVAL on a batch shim, ENOENT on a bad
  // override) rather than emitting 'error'. On the failover leg an uncaught
  // throw here would kill the dispatch with no result event and no clean
  // exit — precisely the crash-when-everything-is-broken case this feature
  // exists to prevent. Requirement: log it, close the turn, exit. No retry.
  let codexChild;
  try {
    // Sandbox down in session 0: the same command runs in the user's session.
    const run = await codexSpawnSpec({ command: codexBinInfo.cmd, prefixArgs: codexBinInfo.prefixArgs, args: codexArgs, env, jobBase: path.join(LOGS, 'codex-bridge') });
    if (run.bridged) logStream.write(JSON.stringify({ type: 'system', subtype: 'codex_user_session', text: 'bac à sable codex en panne en session 0 : codex lancé dans la session de l’utilisateur', timestamp: new Date().toISOString() }) + '\n');
    codexChild = spawn(run.command, run.args, {
      cwd: WORK_DIR,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],   // stdin carries the prompt
      shell: false,
      windowsHide: true,
      ...(codexBinInfo.viaCmd ? { windowsVerbatimArguments: true } : {}),
    });
  } catch (err) {
    const where = isFailover ? '[FAILOVER] codex fallback' : '[dispatch/codex] codex';
    console.error(`${where} could not be spawned (${codexBinInfo.cmd}): ${err.message} — giving up (no retry loop)`);
    logStream.write(JSON.stringify({
      type: 'result', subtype: 'error', is_error: true,
      result: `codex spawn failed: ${err.message}`,
      session_id: fakeSid, usage: {},
      provider: runLabel, failover: isFailover || undefined,
      timestamp: new Date().toISOString(),
    }) + '\n');
    try { fs.unlinkSync(pidPath); } catch {}
    endLogAndExit(1);
    return;
  }
  try { fs.writeFileSync(pidPath, String(codexChild.pid)); } catch {}

  // 0.47.2 — BATTEMENTS. codex n'écrit rien tant que le fournisseur génère
  // (NVIDIA par la passerelle : plusieurs minutes par appel). Sans signe de
  // vie, la supervision prenait ce silence pour un « sans progrès » rouge. Le
  // battement dit « j'attends le fournisseur depuis N » ; la supervision ne
  // compte le silence qu'à partir du dernier battement (fleet-status-core).
  const PROVIDER_LABEL = { nvidia: 'NVIDIA', openrouter: 'OpenRouter', codex: 'OpenAI (codex)' }[runLabel] || runLabel;
  const HEARTBEAT_MS = Number(process.env.ORCH_HEARTBEAT_MS) > 0 ? Number(process.env.ORCH_HEARTBEAT_MS) : 30_000;
  let codexLastOutAt = Date.now();
  const codexStartedAt = Date.now();
  const heartbeat = setInterval(() => {
    const waited = Date.now() - codexLastOutAt;
    if (waited < HEARTBEAT_MS) return;
    try {
      logStream.write(JSON.stringify({
        type: 'system', subtype: 'heartbeat', provider: runLabel,
        waitingMs: waited, intervalMs: HEARTBEAT_MS,
        text: `en attente de ${PROVIDER_LABEL} depuis ${fmtDur(waited)}`,
        timestamp: new Date().toISOString(),
      }) + '\n');
    } catch {}
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  // Feed the prompt and close stdin so codex stops waiting for more input.
  // Videos and documents (0.184.0) are not --image: name them in the prompt.
  const codexInput = videoPaths.length ? `${prompt}\n\n${videoPaths.map(attachedFileNote).join('\n\n')}` : prompt;
  try { codexChild.stdin.end(codexInput); } catch {}

  // ── codex --json → Claude stream-json mapping ──────────────────────────────
  //
  // The two schemas are NOT compatible, and everything downstream (the log
  // reducer in server.js, fleet-status.mjs, the viewer, the chef's callback)
  // only understands Claude's. Writing codex events through raw would leave
  // the panel stuck with no `result` — the failover would "work" while the
  // fleet stayed visibly blocked. So we translate.
  //
  // Real codex 0.147.0 event shapes (captured live, not guessed):
  //   {"type":"thread.started","thread_id":"…"}
  //   {"type":"turn.started"}
  //   {"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"…"}}
  //   {"type":"turn.completed","usage":{"input_tokens":N,"output_tokens":N,…}}
  // and on failure:
  //   {"type":"item.completed","item":{"type":"error","message":"…"}}
  //   {"type":"error","message":"…"}
  //   {"type":"turn.failed","error":{"message":"…"}}
  //
  // NOTE: the codex thread_id is deliberately NOT written to
  // logs/<project>.session. That sidecar feeds `claude --resume`; putting a
  // codex id there would corrupt the Claude session on the way back from a
  // failover.

  let codexStdoutTail = '';
  let codexFinalText  = '';   // accumulated agent_message text (fallback)
  let codexErrorMsg   = null; // first hard error seen
  let codexTurnFailed = false;
  let codexUsage      = null;
  let codexThreadId   = null;
  // Sandbox outage: the turn's counters, confined to this run.
  let codexRefusals = 0, codexRan = 0, codexStderrTail = '';
  const countRefusal = (text) => { if (isSandboxRefusal(text)) codexRefusals++; };

  function writeAssistant(blocks) {
    if (!blocks.length) return;
    logStream.write(JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: blocks },
      provider: runLabel, timestamp: new Date().toISOString(),
    }) + '\n');
  }

  /** Translate one codex event into zero or more Claude-schema events. */
  function mapCodexEvent(ev) {
    switch (ev.type) {
      case 'thread.started':
        // The system/init that puts the panel in `live` was already written
        // before the spawn (so a codex that dies instantly still shows a
        // started turn). Here we only record the thread id, which is echoed
        // on the final result for traceability.
        codexThreadId = ev.thread_id || null;
        return;

      case 'item.completed': {
        const item = ev.item || {};
        switch (item.type) {
          case 'agent_message':
            if (item.text) {
              codexFinalText = item.text;
              writeAssistant([{ type: 'text', text: item.text }]);
            }
            return;
          case 'reasoning':
            if (item.text) writeAssistant([{ type: 'thinking', thinking: item.text }]);
            return;
          case 'command_execution':
            if (isSandboxRefusal(item.aggregated_output)) codexRefusals++; else codexRan++;
            writeAssistant([{
              type: 'tool_use', id: item.id || 'codex-cmd', name: 'Bash',
              input: { command: item.command ?? '', status: item.status },
            }]);
            return;
          case 'file_change':
            writeAssistant([{
              type: 'tool_use', id: item.id || 'codex-edit', name: 'Edit',
              input: { changes: item.changes ?? item },
            }]);
            return;
          case 'mcp_tool_call':
          case 'web_search':
            writeAssistant([{
              type: 'tool_use', id: item.id || `codex-${item.type}`, name: item.type,
              input: item,
            }]);
            return;
          case 'error':
            // Non-fatal notice (codex emits these as warnings too). Surface it,
            // but let turn.failed / exit code decide whether the turn errored.
            if (item.message) writeAssistant([{ type: 'text', text: `[codex] ${item.message}` }]);
            return;
          default:
            // Unknown item kind: keep it visible rather than dropping it.
            if (item.text) writeAssistant([{ type: 'text', text: item.text }]);
            return;
        }
      }

      case 'error':
        if (!codexErrorMsg) codexErrorMsg = extractCodexError(ev.message);
        return;

      case 'turn.failed':
        codexTurnFailed = true;
        if (!codexErrorMsg) codexErrorMsg = extractCodexError(ev.error?.message ?? ev.error);
        return;

      case 'turn.completed':
        if (ev.usage) codexUsage = ev.usage;
        return;

      default:
        return;   // turn.started and anything future: nothing to emit
    }
  }

  /** codex nests the upstream API error as a JSON string. Pull out the human part. */
  function extractCodexError(raw) {
    if (raw == null) return null;
    const s = typeof raw === 'string' ? raw : JSON.stringify(raw);
    try {
      const parsed = JSON.parse(s);
      return parsed?.error?.message || parsed?.message || s;
    } catch { return s; }
  }

  codexChild.stdout.on('data', (chunk) => {
    codexLastOutAt = Date.now();
    codexStdoutTail += chunk.toString('utf8');
    const lines = codexStdoutTail.split(/\r?\n/);
    codexStdoutTail = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); }
      catch {
        // Not JSONL (a banner, a warning) — preserve it as plain text.
        writeAssistant([{ type: 'text', text: line }]);
        continue;
      }
      try { mapCodexEvent(ev); }
      catch (e) { debugCodex(`event map failed: ${e.message}`); }
    }
  });

  function debugCodex(msg) { console.error(`[dispatch/codex] ${msg}`); }

  // codex's stderr (progress chatter, API errors) is journaled as JSON events
  // (0.67.0): visible, and never mixed raw into the event stream.
  const codexStderr = stderrSink(logStream, 'codex');
  codexChild.stderr.on('data', (chunk) => {
    codexStderr.push(chunk);
    process.stderr.write(chunk);
    const lines = (codexStderrTail + chunk.toString('utf8')).split(/\r?\n/);
    codexStderrTail = lines.pop() ?? '';
    lines.forEach(countRefusal);
  });
  const codexStderrEnded = new Promise((resolve) => codexChild.stderr.once('end', resolve));
  codexChild.stderr.on('end', () => codexStderr.flush());

  codexChild.on('error', (err) => {
    // Terminal for this turn. On the failover leg this is the second and
    // LAST provider — we log loudly and let finishCodex exit. No retry.
    if (isFailover) {
      console.error(`[FAILOVER] codex fallback also failed to spawn for ${projectName}: ${err.message} — giving up (no retry loop)`);
    } else {
      console.error(`[dispatch/codex] spawn error: ${err.message}`);
    }
  });

  let codexDone = false;
  async function finishCodex(code, signal) {
    if (codexDone) return;
    codexDone = true;
    clearInterval(heartbeat);
    // 'exit' may precede the last stderr chunk, where codex logs its refusals;
    // bounded wait, a surviving grandchild could hold the pipe open.
    await Promise.race([codexStderrEnded, new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
    countRefusal(codexStderrTail);

    // Drain a trailing partial line (no newline before EOF).
    if (codexStdoutTail.trim()) {
      let ev = null;
      try { ev = JSON.parse(codexStdoutTail); } catch {}
      if (ev) { try { mapCodexEvent(ev); } catch {} }
      else writeAssistant([{ type: 'text', text: codexStdoutTail }]);
      codexStdoutTail = '';
    }

    // The final message file is authoritative; fall back to the last
    // agent_message we saw, then to the error text.
    let finalText = '';
    try { finalText = fs.readFileSync(lastMsgPath, 'utf8').trim(); } catch {}
    if (!finalText) finalText = codexFinalText.trim();
    try { fs.unlinkSync(lastMsgPath); } catch {}

    // A turn is an error if codex said so OR the process failed. Both are
    // checked: turn.failed can appear with exit 0 in principle, and a crash
    // can kill codex before it emits any event at all.
    // Sandbox down: commands were refused and none ran — never a normal success.
    const sandboxDown = codexRefusals > 0 && codexRan === 0;
    const isErr = codexTurnFailed || !!codexErrorMsg
      || (code !== 0 && code !== null) || !!signal || sandboxDown;

    if (isErr && !finalText) finalText = codexErrorMsg || `codex exited with code ${code}${signal ? ` (signal ${signal})` : ''}`;

    // Harnais NVIDIA / OpenRouter : le model est toujours explicite. Une erreur
    // d'API (model inconnu, limite, fournisseur injoignable) n'a aucun repli :
    // fallback_refused, puis la pause côté chef (décision n° 8).
    // 0.47.2 : l'échec se lit tel quel (« ✕ échec : NVIDIA 504 après 5 min »),
    // jamais comme un processus perdu.
    const failHead = isErr && !signal && !sandboxDown ? providerFailureText(PROVIDER_LABEL, codexErrorMsg, Date.now() - codexStartedAt) : null;
    if (harness && (codexTurnFailed || codexErrorMsg) && !signal) {
      try { fs.unlinkSync(lastMsgPath); } catch {}
      if (EXPLICIT_MODEL) { failExplicitModel(`${harness} : ${codexErrorMsg || 'tour codex en échec'}`, { thread_id: codexThreadId, headline: failHead }); return; }
    }
    if (failHead && !/^✕ échec/.test(finalText)) finalText = `${failHead}${finalText ? ` — ${finalText}` : ''}`;
    // The code leads the result: pause messages and reports keep the head of it.
    if (sandboxDown) finalText = `${codeHead(SANDBOX_DOWN_CODE)}${finalText ? `\n\n${finalText}` : ''}`;

    // Model EXPLICITE (hors failover) : codex a-t-il servi CE model ?
    if (!isFailover && EXPLICIT_MODEL) {
      const v = verifyCodexRollout(codexThreadId, EXPLICIT_MODEL);
      if (v.ok === false) {
        failExplicitModel(`codex a servi « ${v.served} » au lieu du model demandé (rollout ${path.basename(v.file)})`,
          { model_served: v.served, thread_id: codexThreadId });
        return;
      }
      try {
        logStream.write(JSON.stringify({
          type: 'system', subtype: v.ok ? 'model_verified' : 'model_unverified',
          model_requested: EXPLICIT_MODEL, provider: runLabel,
          ...(v.ok ? { model_served: v.served } : { reason: v.why }),
          timestamp: new Date().toISOString(),
        }) + '\n');
      } catch {}
    }

    // Portier de langue (0.51.0) : texte final destiné à l'utilisateur.
    let resultLang = null;
    if (!isErr && !isFailover) { const g = await gateFinalText(finalText); finalText = g.text; resultLang = g.lang || null; }

    // THE event everything downstream keys on: server.js's reducer, the
    // viewer's panel state, fleet-status.mjs and the chef's callback all
    // look for a Claude-shaped `result`. Without it the panel never leaves
    // `live`, whatever codex actually did.
    logStream.write(JSON.stringify({
      type: 'result',
      subtype: isErr ? 'error' : 'success',
      is_error: isErr,
      result: finalText,
      ...(sandboxDown ? { failureCode: SANDBOX_DOWN_CODE } : {}),
      ...(resultLang ? { lang: resultLang } : {}),
      session_id: fakeSid,
      thread_id: codexThreadId,
      num_turns: 1,
      usage: codexUsage
        ? { input_tokens: codexUsage.input_tokens ?? 0, output_tokens: codexUsage.output_tokens ?? 0 }
        : {},
      provider: runLabel,
      ...(harness ? { harness: 'codex' } : {}),
      model: loggedCodexModel,
      failover: isFailover || undefined,
      timestamp: new Date().toISOString(),
    }) + '\n');
    try { fs.unlinkSync(pidPath); } catch {}
    // END OF THE LINE. Codex is the last provider we try — whatever happened
    // here, we exit. A retry loop would pound a dead account unattended.
    if (isFailover) {
      if (isErr) console.error(`[FAILOVER] codex fallback FAILED for ${projectName} (code=${code} signal=${signal || 'none'}) — turn lost, giving up (no retry loop)`);
      else       console.error(`[FAILOVER] codex fallback completed ${projectName} via ${loggedCodexModel}`);
    }
    if (signal) { console.error(`[dispatch/codex] killed by ${signal}`); endLogAndExit(128); return; }
    endLogAndExit(sandboxDown ? code || 1 : code ?? 1);
  }
  codexChild.on('exit',  (c, s) => finishCodex(c, s));
  codexChild.on('close', (c, s) => finishCodex(c, s));

}

/**
 * Run the turn through Claude (nominal path).
 *
 * Unchanged from the original implementation except for the session-limit
 * watch: output is scanned for exhaustion, and if the turn dies from it we
 * hand the SAME prompt to runCodex(true) instead of exiting.
 */
// Pure: true when the prompt cannot safely travel as a command-line argument.
const ARGV_PROMPT_MAX = 12_000;
function promptTooLongForArgv(text) {
  return String(text || '').length > ARGV_PROMPT_MAX;
}

function runClaude() {

  // ── Claude path (original) ─────────────────────────────────────────────────

  // When images are present we use --input-format stream-json so we can embed
  // base64 image content blocks in the user message. The claude CLI has no
  // --image flag (verified against v2.1.113); stream-json input is the only way.
  // Videos are not supported as content blocks by the Claude API; they are
  // referenced as text (path) so the sub-agent knows a video exists on disk.
  // A long prompt goes the same way: Windows refuses a command line beyond
  // 32 767 characters (spawn throws, the turn died without a result), and each
  // quote of the prompt is escaped into two characters.
  const useStreamJsonInput = imagePaths.length > 0 || videoPaths.length > 0 || promptTooLongForArgv(prompt);

  const args = [
    '--print',
    ...(useStreamJsonInput ? [] : [prompt]),  // prompt as positional arg in text-only mode
    '--output-format', 'stream-json',
    '--verbose',                              // required with stream-json
    '--include-partial-messages',
    '--allowed-tools', tools,
    '--model', model,
    '--setting-sources', 'project,local',     // skip global user settings
    '--strict-mcp-config',                    // no MCP servers but ours (permissions, below)
    '--disable-slash-commands',               // no skills leaking in
  ];
  if (useStreamJsonInput) args.push('--input-format', 'stream-json');
  if (sessionId) args.push('--resume', sessionId);
  // 0.45.0 — demandes d'autorisation interactives : au lieu de refuser sur-le-
  // champ un outil non autorisé, le CLI demande à notre serveur MCP local
  // (permission-mcp.mjs), qui attend la décision de l'utilisateur. Le seul
  // serveur MCP du tour (--strict-mcp-config reste) ; son outil est masqué au
  // model (--disallowed-tools : vérifié, le CLI l'appelle quand même).
  if (PERMISSION_PROMPTS) {
    args.push(
      '--mcp-config', JSON.stringify({ mcpServers: { orch: { type: 'stdio', command: process.execPath, args: [path.join(__dirname, 'permission-mcp.mjs')] } } }),
      '--permission-prompt-tool', 'mcp__orch__approve',
      '--disallowed-tools', 'mcp__orch__approve',
    );
    Object.assign(env, {
      ORCH_ROOT: ROOT,
      ORCH_PERM_URL: `http://127.0.0.1:${process.env.ORCH_PORT || 7777}`,
      ORCH_PERM_PROJECT: projectName,
      ORCH_PERM_TIMEOUT_MS: String(PERMISSION_TIMEOUT_MS),
      ORCH_PERM_MODEL: model,
      ORCH_PERM_CWD: WORK_DIR,
      ORCH_PERM_LOG: logPath,
      ...(DUAL_BRANCH ? { ORCH_PERM_BRANCH: DUAL_BRANCH.role } : {}),
    });
    // Le CLI n'attend pas un outil MCP indéfiniment : marge au-delà du délai.
    if (!env.MCP_TOOL_TIMEOUT) env.MCP_TOOL_TIMEOUT = String(PERMISSION_TIMEOUT_MS + 5 * 60_000);
  }

  // CLAUDE_BIN env opt-in: when set, spawn that binary instead of `claude`.
  // Used by Phase 4.B/4.C harness to swap in the deterministic fake_claude
  // stub. If the value ends in `.mjs` or `.js`, prepend node so the file
  // runs without needing a #! shebang on Windows.
  //
  // Path resolution fallback: when server.js runs as a Windows service under
  // LocalSystem, the user-level PATH is NOT inherited and `spawn('claude',
  // ...)` fails with ENOENT (-4058) — observed 2026-05-13 after NSSM install.
  // We probe a list of well-known install paths and pick the first that exists.
  function resolveClaudeBin() {
    const fromEnv = process.env.CLAUDE_BIN;
    if (fromEnv) return fromEnv;
    if (process.platform !== 'win32') return 'claude';
    // Under LocalSystem (Windows service), USERPROFILE points at the system
    // profile, not the human user — so the env-derived candidates miss the
    // real install location. We also probe every C:\Users\<name>\.local\bin\
    // so the service works regardless of which user installed claude.
    const candidates = [];
    const home = process.env.USERPROFILE || process.env.HOME;
    if (home) {
      candidates.push(
        path.join(home, '.local', 'bin', 'claude.exe'),
        path.join(home, '.local', 'bin', 'claude.cmd'),
        path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd'),
        path.join(home, 'AppData', 'Local', 'Programs', 'claude', 'claude.exe'),
      );
    }
    // Scan C:\Users\*\.local\bin\claude.exe so service contexts find it too.
    try {
      for (const u of fs.readdirSync('C:\\Users', { withFileTypes: true })) {
        if (!u.isDirectory()) continue;
        if (u.name === 'Public' || u.name === 'Default' || u.name.startsWith('All ')) continue;
        candidates.push(
          `C:\\Users\\${u.name}\\.local\\bin\\claude.exe`,
          `C:\\Users\\${u.name}\\.local\\bin\\claude.cmd`,
        );
      }
    } catch {}
    candidates.push('C:\\Program Files\\Claude\\claude.exe');
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) return c; } catch {}
    }
    return 'claude';  // last resort — PATH lookup
  }
  const claudeBin = resolveClaudeBin();
  let spawnCmd, spawnArgs;
  if (claudeBin && /\.(mjs|js|cjs)$/i.test(claudeBin)) {
    spawnCmd  = process.execPath;
    spawnArgs = [claudeBin, ...args];
  } else {
    spawnCmd  = claudeBin;
    spawnArgs = args;
  }
  let child;
  try {
    child = spawn(spawnCmd, spawnArgs, {
      cwd: WORK_DIR,          // project CLAUDE.md and .claude/ load from here
      env,
      stdio: [useStreamJsonInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
  } catch (err) {
    // A synchronous spawn failure used to leave the request without any result:
    // the musician stayed « en cours » until someone noticed.
    console.error(`[dispatch] spawn failed: ${err.message}`);
    logStream.write(JSON.stringify({
      type: 'result', subtype: 'error_spawn', is_error: true,
      result: `✕ lancement impossible : ${err.message}`,
      usage: {}, timestamp: new Date().toISOString(),
    }) + '\n');
    endLogAndExit(1);
    return;
  }

  // Record the claude child PID so fleet-status.mjs can check if a stalled
  // turn's process is still alive. Removed on clean exit below.
  try { fs.writeFileSync(pidPath, String(child.pid)); } catch {}

  // ---------- event parsing → session sidecar + instrumentation --------------
  //
  // Patch 1.1: line-splitter accepts both `\n` and `\r\n` endings (the previous
  // version split only on `\n`, so any chunk delivering a CRLF-ended line left
  // a trailing `\r` that broke JSON.parse silently — observed events lost).
  //
  // Patch 1.2: the `'data'` handler MUST be O(1). It only appends bytes to the
  // log stream and pushes complete lines into an in-memory queue; a separate
  // drainer scheduled on `setImmediate` does the JSON.parse work. This decouples
  // child stdout flow from the cost of parsing, so a slow consumer (heavy line)
  // can never fill the OS pipe buffer and stall the child.
  //
  // Patch 1.7 (dispatch side): note the wall-clock timestamp of the first
  // stream-json event and the eventual `result`. These are appended to the
  // instrumentation log on lifecycle close so server-side reporting can
  // compute first_event_ms / turn_total_ms without parsing the full log.

  let newSessionId        = null;
  let stdoutTail          = '';
  let firstEventAtMs      = null;
  let resultAtMs          = null;
  let tokensInputCached   = null;
  let tokensOutputCached  = null;
  const dispatchStartedAt = Date.now();

  // ---------- session-limit watch (failover trigger) -------------------------
  //
  // We only ever act on this if the turn ALSO failed (non-zero exit or an
  // error result). That conjunction is what keeps a musician who merely
  // *writes about* rate limits from triggering a spurious failover.

  let limitDetected = false;
  let limitResetAt  = null;
  let limitEvidence = '';
  let resultIsError = false;
  let resumeFailed = false;    // the resumed session cannot be used (pipeline step)
  let modelMismatch = null;   // { actual, where } si le CLI sert un autre model que le --model explicite
  let stderrTail    = '';

  /** Record the first credible limit sighting; later ones can't override it. */
  function noteLimitEvidence(text) {
    if (limitDetected || typeof text !== 'string' || !text) return;
    if (!detectClaudeLimit(text)) return;
    limitDetected = true;
    limitEvidence = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    limitResetAt  = parseResetTime(text);
  }
  /** The CLI's structured limit signal (rate_limit_event rejected, api_error
   *  usage_limit_reached): exact reset instant, whatever the wording (2026-11-22). */
  function noteStructuredLimit(ev) {
    const l = limitFromEvents([ev]);
    if (!l) return;
    if (l.until) limitResetAt = new Date(l.until);
    if (!limitDetected) { limitDetected = true; limitEvidence = String(l.evidence || 'limite d’utilisation').replace(/\s+/g, ' ').trim().slice(0, 300); }
  }

  const lineQueue = [];
  let drainerScheduled = false;

  function scheduleDrain() {
    if (drainerScheduled) return;
    drainerScheduled = true;
    setImmediate(processLineQueue);
  }

  function processLineQueue() {
    drainerScheduled = false;
    // Cap work per tick so a giant burst doesn't starve the event loop.
    // 256 lines/tick is generous; the tail of the queue picks up next tick.
    let budget = 256;
    while (lineQueue.length && budget-- > 0) {
      const line = lineQueue.shift();
      if (!line || !line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (firstEventAtMs == null) firstEventAtMs = Date.now();
      if (ev.type === 'result' && ev.is_error && resumeImpossible(ev.result, ...(ev.errors || []))) resumeFailed = true;
      if (!newSessionId && typeof ev.session_id === 'string' && ev.session_id.length > 0) {
        newSessionId = ev.session_id;
        try { fs.writeFileSync(sessionPath, newSessionId); } catch {}
      }
      // Model EXPLICITE : on vérifie ce que le CLI sert VRAIMENT. system/init
      // arrive avant tout travail — une substitution y est arrêtée net ; chaque
      // message assistant porte aussi son model (`<synthetic>` exclu). Pas
      // `modelUsage` du result : il est cumulé sur toute la session reprise et
      // liste aussi les appels annexes (Haiku), il ne prouve rien pour CE tour.
      // 0.182.0 (faux arrêt, 2026-11-15) : un message d'un sous-agent (outil
      // Agent, `parent_tool_use_id` renseigné) tourne sur le model de l'agent,
      // pas celui du tour : jamais jugé ici.
      if (EXPLICIT_MODEL && !modelMismatch && !ev.parent_tool_use_id) {
        const served = ev.type === 'system' && ev.subtype === 'init' ? ev.model
          : ev.type === 'assistant' ? ev.message?.model : null;
        if (served && !modelMatches(EXPLICIT_MODEL, served)) {
          modelMismatch = { actual: served, where: ev.type === 'assistant' ? 'message assistant' : 'system/init' };
          killTree(child, { now: modelMismatch.where === 'system/init' });
        }
      }
      if (ev.type === 'rate_limit_event' || ev.type === 'result' || ev.type === 'assistant') noteStructuredLimit(ev);
      // 0.203.0: the five-hour usage the CLI reports, kept for usage-budget.mjs.
      if (ev.type === 'rate_limit_event') recordUsage(LOGS, ev.rate_limit_info);
      if (ev.type === 'result') {
        resultAtMs = Date.now();
        if (ev.is_error || (typeof ev.subtype === 'string' && ev.subtype.startsWith('error'))) {
          resultIsError = true;
        }
        // Authoritative fields only — never tool_result payloads, which can
        // legitimately contain the words "rate limit" from a file the agent read.
        noteLimitEvidence(typeof ev.result === 'string' ? ev.result : '');
        noteLimitEvidence(typeof ev.subtype === 'string' ? ev.subtype : '');
        noteLimitEvidence(typeof ev.error === 'string' ? ev.error : (ev.error?.message || ''));
        const u = ev.usage || ev.message?.usage;
        if (u) {
          if (typeof u.input_tokens  === 'number') tokensInputCached  = u.input_tokens;
          if (typeof u.output_tokens === 'number') tokensOutputCached = u.output_tokens;
        }
      } else if (ev.type === 'assistant') {
        // The CLI often surfaces the limit notice as the final assistant text.
        for (const b of ev.message?.content || []) {
          if (b?.type === 'text') { noteLimitEvidence(b.text); if (b.text?.trim()) lastAssistantTextSeen = b.text; }
        }
      }
    }
    if (lineQueue.length) scheduleDrain();
  }

  // Portier de langue (0.51.0) : le result final est RETENU le temps de vérifier
  // sa langue (et de le reformuler au besoin), pour que le pump, les questions,
  // le fil du chef et le journal voient tous la bonne version. Hors portier,
  // les octets partent tels quels, comme avant.
  let heldResultLine = null;
  let gateReleased = false;
  child.stdout.on('data', (chunk) => {
    stdoutTail += chunk.toString('utf8');
    const lines = stdoutTail.split(/\r?\n/);   // Patch 1.1: CRLF-tolerant
    stdoutTail = lines.pop() ?? '';
    if (lines.length) {
      for (const l of lines) {
        // Lines are written whole (0.58.0) so a CLI `result` can be stamped.
        if (!LANG_GATE || gateReleased) logStream.write(stampResultLine(l) + '\n');
        else {
          if (/"type"\s*:\s*"result"/.test(l) && !/"num_turns"\s*:\s*0\b/.test(l)) {
            if (heldResultLine) logStream.write(stampResultLine(heldResultLine) + '\n');   // un result précédent n'était pas le dernier
            heldResultLine = l;
          } else logStream.write(l + '\n');
        }
        lineQueue.push(l);
      }
      scheduleDrain();
    }
  });

  async function releaseHeldResult() {
    if (!LANG_GATE) { if (stdoutTail) { logStream.write(stampResultLine(stdoutTail) + '\n'); stdoutTail = ''; } return; }
    if (gateReleased) return;
    gateReleased = true;
    if (stdoutTail) { logStream.write(stampResultLine(stdoutTail) + '\n'); stdoutTail = ''; }
    const line = heldResultLine;
    heldResultLine = null;
    if (!line) return;
    let ev;
    try { ev = JSON.parse(line); } catch { logStream.write(line + '\n'); return; }
    if (!ev.timestamp) ev.timestamp = new Date().toISOString();
    const isErr = !!ev.is_error || (typeof ev.subtype === 'string' && ev.subtype.startsWith('error')) || !!ev.synthetic;
    if (!isErr) {
      const text = typeof ev.result === 'string' && ev.result.trim() ? ev.result : lastAssistantTextSeen;
      const g = await gateFinalText(text);
      if (g.lang) { ev.result = g.text; ev.lang = g.lang; }
    }
    logStream.write(JSON.stringify(ev) + '\n');
  }

  const claudeStderr = stderrSink(logStream, 'claude');
  child.stderr.on('end', () => claudeStderr.flush());
  child.stderr.on('data', (chunk) => {
    claudeStderr.push(chunk);
    process.stderr.write(chunk);
    // A bare CLI failure (limit hit before any stream-json event) shows up
    // only here. Keep a bounded tail — stderr can be large on a crash loop.
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
    noteLimitEvidence(stderrTail);
  });

  child.on('error', (err) => {
    console.error(`[dispatch] spawn error: ${err.message}`);
  });

  // Patch 1.4: idempotent lifecycle teardown. Both `exit` and `close` may fire
  // (in either order, both with reasonable timing); this guarantees we do the
  // flush + sidecar cleanup exactly once.
  let lifecycleClosed = false;
  async function lifecycleEnd(code, signal) {
    if (lifecycleClosed) return;
    lifecycleClosed = true;
    // Portier : `exit` peut précéder les derniers octets de stdout — on attend la
    // fin du flux (3 s au plus) pour ne retenir aucun result tardif.
    // Since 0.58.0 stdout is written line by line in both modes: wait for the
    // end of the stream as well, so the last line is not left in the buffer.
    if (!child.stdout.readableEnded) await new Promise(r => { child.stdout.once('end', r); setTimeout(r, 3000); });
    // Drain any pending queued lines before we shut the log so we don't lose
    // a final `result` observation (which may carry the limit message).
    try { processLineQueue(); } catch {}
    // Le result retenu par le portier de langue part maintenant (reformulé au besoin).
    try { await releaseHeldResult(); } catch (e) { console.error(`[dispatch] portier de langue : ${e.message}`); }

    // Did this turn die because the Claude account is exhausted? Requires
    // BOTH a limit message and an actual failure — see noteLimitEvidence.
    const turnFailed  = (code !== 0 && code !== null) || !!signal || resultIsError;
    const doFailover  = limitDetected && turnFailed;

    // On failover the codex leg keeps writing to this same stream, so the
    // close is deferred to finishCodex (via endLogAndExit).
    try { fs.unlinkSync(pidPath); } catch {}
    // Patch 1.7: append the instrumentation record. Best-effort; never blocks
    // exit and never throws. The trace id, interrupt flag, and time-since-last
    // are propagated from server.js via env vars so each line is self-contained.
    try {
      const instrPath = path.join(LOGS, `instrumentation-${new Date().toISOString().slice(0, 10)}.ndjson`);
      const turnTotalMs = resultAtMs ? (resultAtMs - dispatchStartedAt) : null;
      const firstEventMs = firstEventAtMs ? (firstEventAtMs - dispatchStartedAt) : null;
      const tslRaw = process.env.DISPATCH_TIME_SINCE_LAST_MS;
      const timeSinceLastMs = tslRaw ? Number(tslRaw) : null;
      const record = {
        ts: new Date().toISOString(),
        trace_id: process.env.DISPATCH_TRACE_ID || null,
        project: projectName,
        pid: child.pid,
        dispatch_started_at: new Date(dispatchStartedAt).toISOString(),
        first_event_ms: firstEventMs,
        turn_total_ms: turnTotalMs,
        tokens_input:  tokensInputCached,
        tokens_output: tokensOutputCached,
        interrupt_requested: process.env.DISPATCH_INTERRUPTED === '1',
        time_since_last_dispatch_ms: Number.isFinite(timeSinceLastMs) ? timeSinceLastMs : null,
        exit_code: code ?? null,
        exit_signal: signal ?? null,
        claude_limited: doFailover || undefined,
      };
      fs.appendFileSync(instrPath, JSON.stringify(record) + '\n');
    } catch {}

    // ---------- ARRÊT PAR LE CHEF (kill-stalled, 0.31.0) --------------------
    // kill-stalled clôt lui-même le tour (result error_killed_by_conductor).
    // Rien d'autre ici : ni « model indisponible », ni bascule, ni repli — sinon
    // l'arrêt volontaire passait pour un échec.
    if (killedByConductor(dispatchStartedAt)) { endLogAndExit(1); return; }

    // A step whose resume is impossible is replayed once in a fresh session
    // (sessionId is then null, so it cannot loop).
    if (PIPE_STEP && sessionId && turnFailed && !signal && (resumeFailed || resumeImpossible(stderrTail))) {
      console.error(`[dispatch] reprise de la session ${sessionId} impossible : nouvel essai en session neuve`);
      logStream.write(JSON.stringify({ type: 'system', subtype: 'session_resume_failed', session_id_asked: sessionId,
        text: 'reprise de la session impossible : étape relancée en session neuve', timestamp: new Date().toISOString() }) + '\n');
      try { fs.unlinkSync(sessionPath); } catch {}
      sessionId = null;
      runClaude();
      return;
    }

    if (!turnFailed && restoreOffset !== null && resultAtMs != null) {
      try { (await import('./chef-state.mjs')).markDelivered(LOGS, CONDUCTOR, restoreOffset); } catch {}
    }
    // Only a successful turn acknowledges the resume packet it carried.
    if (!turnFailed && handoffPending && resultAtMs != null) {
      try { handoff.acknowledge(sessionPath); } catch (e) { console.error(`[dispatch] paquet de reprise non acquitté (${e.message}) : réinjecté au tour suivant`); }
    }
    // 0.177.0: Claude has just answered, so a recorded limit is stale.
    if (!turnFailed && !limitDetected && resultAtMs != null) {
      const lifted = liftClaudeLimit(LOGS, { by: `dispatch:${projectName}`, reason: 'tour Claude réussi' });
      if (lifted.cleared) console.error(`[LIMIT] marker until ${lifted.until} lifted: a Claude turn succeeded`);
    }

    // ---------- MODEL EXPLICITE : jamais de repli (0.26.0) -------------------
    if (EXPLICIT_MODEL) {
      if (modelMismatch) {
        failExplicitModel(`le CLI a servi « ${modelMismatch.actual} » (${modelMismatch.where}) au lieu du model demandé — tour arrêté`,
          { model_served: modelMismatch.actual });
        return;
      }
      if (doFailover) {
        // Le compte EST limité : on pose quand même le drapeau de flotte, pour
        // que les dispatches SANS model explicite continuent de basculer.
        const until = writeClaudeLimitFlag(limitResetAt);
        const end = statedEnd(until, !!limitResetAt);
        failExplicitModel(`limite de session Claude ${end.text}`, { ...end.fields, evidence: limitEvidence });
        return;
      }
      if (turnFailed && resultAtMs == null && !signal) {
        // Le CLI est mort sans result (ex. model inconnu refusé au démarrage) :
        // on clôt le tour avec la cause plutôt que de laisser le panneau figé.
        const why = (stderrTail || '').replace(/\s+/g, ' ').trim().slice(-300) || `code ${code}`;
        failExplicitModel(`le CLI claude a échoué sans result (${why})`);
        return;
      }
    }

    // ---------- FAILOVER HANDOFF -------------------------------------------
    //
    // Claude is out of budget. Persist the fleet-wide flag so every OTHER
    // project short-circuits straight to codex from now until reset, then
    // replay THIS turn's original prompt through codex. `prompt` still holds
    // it (callback instruction included) — that is why we keep it around.
    if (doFailover) {
      const until = writeClaudeLimitFlag(limitResetAt);
      if (NO_FAILOVER) {
        console.error(`[NO-FAILOVER] Claude limited until ${until.toISOString()} — model switch DISABLED (logs/no-failover). Turn stops; resume on Claude after reset.`);
        try { logStream.write(JSON.stringify({ type:'system', subtype:'limited-no-failover', reason:'claude_session_limit', limited_until: until.toISOString(), timestamp:new Date().toISOString() }) + '\n'); } catch {}
        // Close the turn so the dashboard doesn't stay pinned on "le chef
        // répond…". `is_error && synthetic` is already understood as → idle by
        // every reducer; this does NOT fabricate a successful answer.
        try { logStream.write(JSON.stringify({ type:'result', is_error:true, synthetic:true, subtype:'error_limited', result:`Claude limité ${statedEnd(until, !!limitResetAt).text}`, ...(sessionId ? { session_id: sessionId } : {}), timestamp:new Date().toISOString() }) + '\n'); } catch {}
        endLogAndExit(1);
        return;
      }
      console.error(`[FAILOVER] Claude limited until ${until.toISOString()}, routing ${projectName} -> NVIDIA cascade`);
      if (!limitResetAt) {
        console.error(`[FAILOVER] reset time not parseable from the limit message — assuming +60 min (conservative fallback)`);
      }
      console.error(`[FAILOVER] evidence: ${limitEvidence}`);
      try {
        logStream.write(JSON.stringify({
          type: 'system', subtype: 'failover',
          from: 'claude', to: 'nvidia-cascade',
          reason: 'claude_session_limit',
          limited_until: until.toISOString(),
          reset_parsed: !!limitResetAt,
          evidence: limitEvidence,
          timestamp: new Date().toISOString(),
        }) + '\n');
      } catch {}
      // NVIDIA cascade is the failover leg; it falls through to codex only as a
      // last resort. Either way it always terminates the process.
      runNvidiaFailover();
      return;
    }

    if (signal) {
      console.error(`[dispatch] sub-agent killed by ${signal}`);
      endLogAndExit(128);
      return;
    }
    endLogAndExit(code ?? 1);
  }

  child.on('exit', (code, signal) => lifecycleEnd(code, signal));
  child.on('close', (code, signal) => lifecycleEnd(code, signal));

  // ---------- stream-json stdin (images) --------------------------------------

  if (useStreamJsonInput) {
    // Build a user message with image content blocks followed by the text prompt.
    // Videos cannot be sent as content blocks (Claude API limitation); they are
    // referenced by path in a text block so the sub-agent knows they exist.
    const EXT_TO_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
    const content = [];
    for (const imgPath of imagePaths) {
      const ext = path.extname(imgPath).slice(1).toLowerCase();
      const mediaType = EXT_TO_MIME[ext] || 'image/png';
      const data = fs.readFileSync(imgPath).toString('base64');
      content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
    }
    // videoPaths also carries the document attachments (0.184.0): PDF, DOCX,
    // TXT, MD, XLSX, CSV — referenced by path and read with the Read tool.
    for (const vidPath of videoPaths) {
      content.push({ type: 'text', text: attachedFileNote(vidPath) });
    }
    if (prompt.trim()) content.push({ type: 'text', text: prompt });
    const msg = JSON.stringify({ type: 'user', message: { role: 'user', content } });
    child.stdin.end(msg + '\n');
  }

} // end runClaude

// ============================================================================
// PROVIDER DISPATCH — startup short-circuit
// ============================================================================
//
// Runs at the very start of every dispatch. Three outcomes, all deterministic:
//   • project is configured for codex        → codex, no failover logic at all
//   • Claude flagged limited and not expired → NVIDIA cascade (skip Claude)
//   • otherwise                              → Claude, nominal path untouched
//
// readClaudeLimitFlag() deletes an expired flag as a side effect, so the
// third case is also the automatic return to Claude at reset time.

if (provider === 'codex' || HARNESS_PROVIDER) {
  runCodex(false);
} else {
  let limitedUntil = readClaudeLimitFlag();
  if (limitedUntil) {
    // 0.177.0: the marker is checked against the real account before it refuses
    // or reroutes this turn (one minimal call, at most once per interval for the
    // whole machine). A quota reset early by the user lifts it here.
    const v = await verifyLimit(LOGS, { env: process.env, model, by: `dispatch:${projectName}` });
    if (!v.limited) {
      console.error(`[LIMIT] marker until ${limitedUntil.toISOString()} lifted: Claude answers again — routing Claude normally`);
      try { logStream.write(JSON.stringify({ type: 'system', subtype: 'claude_limit_lifted', reason: 'quota_available', limited_until: limitedUntil.toISOString(), timestamp: new Date().toISOString() }) + '\n'); } catch {}
      limitedUntil = null;
    } else if (v.probed) {
      console.error(`[LIMIT] real check: ${v.status} (${v.why || ''}) — marker kept until ${limitedUntil.toISOString()}`);
    }
  }
  // The recorded limit as this turn states it (null when there is none).
  const recordedEnd = limitedUntil && statedEnd(limitedUntil, !isEstimatedEnd(limitedUntil));
  if (limitedUntil && EXPLICIT_MODEL) {
    // Model demandé explicitement et Claude limité : ni NVIDIA ni codex.
    failExplicitModel(`limite de session Claude active ${recordedEnd.text}`, recordedEnd.fields);
  } else if (limitedUntil && NO_FAILOVER) {
    console.error(`[NO-FAILOVER] Claude limited until ${limitedUntil.toISOString()} — skipping dispatch (no model switch).`);
    try { logStream.write(JSON.stringify({ type:'system', subtype:'limited-no-failover', reason:'claude_session_limit_active', limited_until: limitedUntil.toISOString(), timestamp:new Date().toISOString() }) + '\n'); } catch {}
    // Close the turn (see lifecycleEnd guard above) so a prompt received during
    // a limited window doesn't leave the chef pinned on "le chef répond…".
    try { logStream.write(JSON.stringify({ type:'result', is_error:true, synthetic:true, subtype:'error_limited', result:`Claude limité ${recordedEnd.text}`, ...(sessionId ? { session_id: sessionId } : {}), timestamp:new Date().toISOString() }) + '\n'); } catch {}
    endLogAndExit(1);
  } else if (limitedUntil) {
    console.error(`[FAILOVER] Claude limited until ${limitedUntil.toISOString()}, routing ${projectName} -> NVIDIA cascade`);
    try {
      logStream.write(JSON.stringify({
        type: 'system', subtype: 'failover',
        from: 'claude', to: 'nvidia-cascade',
        reason: 'claude_session_limit_active',
        limited_until: limitedUntil.toISOString(),
        timestamp: new Date().toISOString(),
      }) + '\n');
    } catch {}
    runNvidiaFailover();
  } else {
    runClaude();
  }
}
