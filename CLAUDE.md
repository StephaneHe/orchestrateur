# Claude Code Orchestrator — CLAUDE.md

Local Windows dashboard. One interactive central Claude session pilots N
headless `claude -p` sub-agents, one per personal project in `I:\Dev`.
Full context: `docs/project-brief.md`. Design system: PHOSPHOR/03,
`docs/AI Agent Orchestration Dashboard-handoff/`.

---

## How this file is organised (2026-11-26)

User decision (2026-11-26, « 1 et 2 »): this file is loaded in full by every turn, so it
keeps only what applies to every turn — the fleet rules, the hard rules, the question
protocol, the stack, the invariants, the conventions, the mandatory passages and the
do-nots. Everything else (how each mechanism works, its history, its test recipes) lives in
the pages below, read on demand: **open the page whose line matches what you are about to
touch before changing it.** No rule was dropped: `node scripts/claude-md-index.mjs check`
verifies that every link below exists, that every page under `docs/claude/` is listed here,
and that every section of the former file is still a heading here or in a listed page.
A new mechanism gets its section in the matching page (or a new page listed here), not in
this file; only a rule that applies to every turn belongs here.

Index (one line per page: what it covers — when to read it):

- [Prod and dev instances, prod jumps, automatic release](docs/claude/dev-prod.md) — read before tagging, releasing, touching prod-jump/auto-release, or anything about the prod checkout.
- [Turns, logs, queue, questions, callbacks, Claude limit](docs/claude/turns-queue.md) — read when touching dispatch.mjs turn lifecycle, logs, the per-musician queue, questions or callbacks.
- [Parallel lanes of one musician, swarms, lane integration](docs/claude/lanes.md) — read when touching lanes.mjs, lane-rules, lane capacity, swarms or lane integration.
- [Non-regression: targeted, full a posteriori, locks, test commands, browsers](docs/claude/testing.md) — read before running or changing tests, regression.mjs, the delivery gate, suites, or test tooling.
- [Dispatch: providers, models, sessions, context, language, code principles, new projects](docs/claude/dispatch.md) — read when touching dispatch.mjs options, provider/model choice, sessions, language rule, injected rules or new-project.mjs.
- [Dashboard UI: panels, journal, text size, HTML output, ids, files, TTS, permissions UI, chef thread, artefacts, attachments](docs/claude/dashboard.md) — read when touching public/*, a panel, a tab, the chef thread or any route that feeds the UI.
- [The /downloads page: adding an app or a document (hot reload)](docs/claude/downloads.md) — read when publishing an APK or editing downloads.json.
- [Models page: per-step models, dual model, slot prompts, suggestions](docs/claude/models.md) — read when touching model-routing, model-pipelines, the Models page, dual-run or slot prompts.
- [Mandatory pipelines: observation, harness, engine, entries, full Development, rollout, no keyword routing](docs/claude/pipelines-core.md) — read when touching pipeline-engine.mjs, the gate in dispatch.mjs, classification or the TDD Development pipeline.
- [Pipeline catalogue: other pipelines, media, video montage, meeting, exploitation, design, interface, translation, research](docs/claude/pipelines-catalog.md) — read when adding or changing a catalogue pipeline or its checks.
- [Pipeline pauses, launch errors, infrastructure failures, chef decisions, callbacks of runs](docs/claude/pipelines-pauses.md) — read when touching pauses, pause-diagnosis, back-off, infra retry, chef pauses or pause relays.
- [Stable failure codes](docs/claude/failure-codes.md) — read when adding or changing a pause cause, a verify-job outcome, a lane non-integration reason or an automatic remedy.
- [Pipeline overhaul and levers: switches, generics, set-aside items, program delivery, speed, loops, head guard](docs/claude/pipelines-tuning.md) — read when touching pipeline-tuning levers, generic pipelines, item delivery, code delivery or the run head guard.
- [Chef routing (Routage): tasks, actions, handoff, pending tasks, requests registry, v3](docs/claude/routing.md) — read when touching the Routage pipeline, chef turns, routage-pending, the requests registry or chef-turn.mjs.
- [Interactive permission requests and automatic answers while the user is away](docs/claude/permissions-auto-answer.md) — read when touching permission-mcp/permission-store, permission rules or auto-answer.mjs.
- [Server runtime: single instance, restart survival, sweeps, server logs, git calls, consoles, security review](docs/claude/server-runtime.md) — read when touching server.js boot/restart, sweeps, server logs, git-run.mjs, no-window.cjs or request origin checks.
- [Knowledge graph (Memory tab)](docs/claude/kg.md) — read when touching kg.mjs, the Memory tab or its switches.
- [Android companion app parity and updates; remote Chrome on another machine](docs/claude/android-remote.md) — read when touching ANDROID-PARITY.md, the app's API contract, app-publish / app updates or remote-browser.mjs.

Other references: `docs/DEV-PROD.md` (dev/prod workflow), `docs/USER_REQUIREMENTS.md`
(requirements register), `docs/ANDROID-PARITY.md`, `docs/TESTS.md` (generated list of
tests), the `docs/*-SYNTHESE.md` and `docs/PLAN-*.md` design documents.

---

## Règles standing du fleet (instaurées 2026-04-30)

Ce dépôt est le **serveur Node.js** (`server.js` + `public/`). L'**app Android compagnon** a son propre dépôt depuis 0.238.0 (`I:\Dev\orchestrateur-android`, musicien `orchestrateur-android`, décision de l'utilisateur du 2026-11-30) : sa version, son CHANGELOG et ses tests y vivent ; ici restent son contrat d'API (`docs/android-api-contract.json`) et la liste de parité.

**1 — Versioning.** Toute release/build doit avoir un numéro visible et incrémenté.

- **Node** : champ `version` dans `package.json`. Doit être à la fois :
  - exposé via `GET /api/version` (token-gated comme le reste), et
  - affiché dans le footer du dashboard (`public/index.html`, alimenté par `/api/version` au chargement).
- **Android** : dans le dépôt de l'app (`app/build.gradle.kts`, `versionName` + `versionCode` +1 strict, affiché dans l'UI) ; sa release fait publier l'APK sur `/downloads` (`app-publish.mjs release`).
- **Bump** : `patch` (fix), `minor` (feature), `major` (breaking change). Démarrage à `1.0.0` pour les nouveaux artefacts ; ce projet a commencé sous `0.x` et n'est pas remis à `1.0.0` rétroactivement.

**2 — Changelog.** `CHANGELOG.md` à la racine, format [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

- Sections : `Added`, `Changed`, `Fixed`, `Removed`, `Deprecated`, `Security`.
- En-tête entrée : `## [X.Y.Z] - YYYY-MM-DD`.
- **Couplage strict** : aucune release sans bump de version **ET** entrée changelog correspondante. Jusqu'à 0.237.0 les changements de l'app y étaient préfixés `(android)` ; depuis 0.238.0 l'app a son propre `CHANGELOG.md`.

---

## Hard rules (non-negotiable)

- **Never forward `ANTHROPIC_API_KEY` to any child `claude` process.**
  The server deletes it from its own `process.env` at boot *and* again
  from the per-spawn env. Billing must ride the Max/Pro OAuth session
  (`~/.claude/`). Guards anthropics/claude-code#39903.
- **Never use `--dangerously-skip-permissions` as a default.** Sub-agents
  run `--allowed-tools "Read,Edit,Write,Bash"`. Wider scopes are
  per-project opt-in in `config.json`.
- **`logs/` and `.token` are always gitignored.** Never commit, never
  cloud-sync. stream-json events embed file content, tokens, secrets.
- **Projects live in `I:\Dev`** (default allowed folder; the list is
  `config.json` → `projectRoots`, set in « + Projet », 0.179.0). Code/data on `I:` only. `C:\` is
  tooling (`~/.claude/`, `~/.netrc`, system). Logs stay on `I:`.
- **Token gate is mandatory.** Every HTTP route and every WS upgrade
  requires the 32-byte hex token from `./.token` via either
  `?token=<hex>` query param or `X-Orchestrator-Token` header.
  Browser-side WS upgrades must use the query param (browsers can't
  set custom headers on WS).
- **Binding is `0.0.0.0` + network guard: loopback and Tailscale only**
  (0.59.0, user decision 2026-10-09 « Protection puis redémarrage »). The
  token gate is off since 2026-09-07, so the guard is the access control:
  `scripts/network-guard.mjs`, first middleware (`// [1] Network guard` in
  `server.js`) and in `wsVerifyClient`, serves only remote addresses in
  `127.0.0.0/8`, `::1`, `100.64.0.0/10`, `fd7a:115c:a1e0::/48`; the home LAN
  gets 403. No portproxy. Emergency widening only via `ORCH_ALLOW_CIDRS`
  (server env, add-only). Test: `scripts/_test_network_guard.mjs`, HTTP
  `network-guard`.
- **Validate project names/paths against the `config.json` allowlist**
  before interpolating into any spawn. Pass argv as an array — never
  shell-concat.
- **Answer routing is the central Claude's job, not the UI.** When a
  sub-agent is in `needs_user_input`, the central must name the target
  project explicitly in its dispatch call. If the user's reply is
  ambiguous (multiple panels blocked, or name not stated), the central
  must ask the user to clarify before dispatching — never guess.

---

## Question protocol (musicians → user OR chef)

Musicians can route questions to two addressees. The orchestrator's
pump detects sentinel prefixes in the musician's final assistant text
and forwards automatically.

### `NEEDS_USER_INPUT: <question>`

Use when the question requires the user :
- Personal preference (which technology, design choice, name)
- Authorization for an irreversible action (deploy, push origin,
  delete, send email)
- Choice between options where no option is objectively better
- Credentials or secrets the musician doesn't have
- Discovery of an incident the user must know about

The viewer detects this sentinel and shows the project panel in
`needs_user_input` state. The user replies via the chat ; the central
relays.

### `NEEDS_CHEF_INPUT: <question>`

Use when the question requires the conductor (chef) :
- Architectural decision spanning multiple projects / musicians
- Coordination with another musician (need info outside this project's
  domain)
- Application of a transverse policy (security, org-wide convention)
- A synthesis you cannot make alone (cross-project context)

Routing :
1. Pump detects `NEEDS_CHEF_INPUT:` in the musician's final assistant
   text or `result.result` field.
2. Pump auto-dispatches chef with prompt :
   `[NEEDS_CHEF_INPUT_FROM:<musician>] <question>` and a brief
   instruction to answer with `[ANSWER] …` or redirect to user with
   `NEEDS_USER_INPUT: …`.
3. Chef's next result event lands ; pump walks back chef's log to find
   the `[NEEDS_CHEF_INPUT_FROM:` marker, extracts the musician name,
   strips chef's `[ANSWER]` prefix, dispatches the cleaned response
   back to the musician with `[CHEF_ANSWER] …`.
4. The musician resumes via `--resume <session_id>` with the chef's
   decision in hand.

Dedupe is by `(musician, first-100-chars-of-question)` for
musician→chef, and by the prompt that opened the chef's turn for
chef→musician (0.137.0: only a chef turn OPENED by the marker is relayed,
never its answers to the user). In-memory only ; server restart may
re-relay the last chef answer at most once.

### Tie-breaker

If a musician is uncertain which addressee, default to user. The user
is the ultimate authority ; the chef is a delegate. Chef receiving a
question that should have been for the user can redirect by responding
with `NEEDS_USER_INPUT: <reformulated>` instead of `[ANSWER]`.

### Examples

| Question | Addressee |
|----------|-----------|
| `getUserData` vs `fetchUser` for a function name | none (decide yourself) |
| "Deploy to prod now ?" | user (irreversible) |
| "Tailwind or MUI ?" | user (preference) |
| "Where is the API X documented across projects ?" | chef (cross-project) |
| "Should I follow the org-wide PII logging policy ?" | chef (transverse policy) |
| "This migration touches project Y, should Y go first ?" | chef (coordination) |
| "I broke the build, rollback ?" | self if obvious, user otherwise |
| "You told me approach A but I see it's inefficient. Change ?" | user (revises a prior user decision) |

---

## Stack (locked)

| Area          | Choice                                       |
| ------------- | -------------------------------------------- |
| Server        | Node.js 20+, single process, single port 7777 |
| PTY bridge    | `node-pty` (ConPTY — native, no WSL)         |
| HTTP + WS     | `express` + `express-ws`                     |
| Log watcher   | `chokidar` → SSE                             |
| Viewer        | Vanilla JS + `@xterm/xterm` 5.5 (self-hosted) |
| Fonts         | Chakra Petch + JetBrains Mono (self-hosted)  |
| Bootstrap     | `start.ps1` (sanitizes env, starts server)   |

---

## Architecture invariants

- One Node process, one port 7777 for the dashboard and its API. No microservices. (Same
  process, second port: the documents site, 0.192.0, a separate origin on purpose.)
- Sub-agents are headless. One `claude -p` invocation = one turn.
  Session continuity via `--resume <session_id>`. Never fake interactivity
  with a per-project pty.
- Stable log filename per project, append-only: `logs/<project>.jsonl`.
  Never pipe through `tail`/`head`, never truncate.
- Session persistence is **dual**: in-memory `Map<project, session_id>`
  in the server, plus sidecar `logs/<project>.session` on disk. Sidecar
  is source of truth; memory is a cache. Sidecar updates on every
  successful dispatch.
- Question protocol: sub-agent ends its final assistant text with a
  literal line `NEEDS_USER_INPUT: <question>`. Viewer detects → panel
  transitions to `needs_user_input`. Central relays the user's reply
  with a new `claude -p "<answer>" --resume <sid>` call, naming the
  target project explicitly.
- **Sub-agent isolation (important nuance vs brief §5)**: the brief
  originally said `--bare`, but `--bare` disables OAuth and requires
  `ANTHROPIC_API_KEY`. To preserve subscription billing AND isolate
  sub-agents from global user config, we instead pass:
  - `--setting-sources project,local` (skips user-level hooks, skills,
    plugins, global settings)
  - `--strict-mcp-config` (blocks all MCP servers except the one we pass:
    since 0.45.0, only the local permission server `permission-mcp.mjs`)
  - `--disable-slash-commands` (no skills/slash commands)
  This satisfies the intent of "no global config leakage" while
  keeping OAuth auth working. Project CLAUDE.md and project `.claude/`
  still auto-discover from the spawn `cwd`. Documented at the top of
  `server.js` and `scripts/dispatch.mjs`.

---

## Design system (from `docs/AI Agent Orchestration Dashboard-handoff/`)

- PHOSPHOR/03 — Agent Orchestration Cockpit.
- Palettes: `amber` (default), `matrix`, `ghost`, `crimson` via
  `body[data-palette=…]`.
- Fonts: Chakra Petch (UI), JetBrains Mono (terminal & code).
- Panel states (wire exactly these strings to DOM `data-state`):
  `idle | live | input | done | error`.
- Event-type rendering spec (from prototype CSS, do not deviate):
  `text` default prose · `thinking` dim italic collapsed ·
  `tool_use` cyan badge + args preview · `tool_result` monospace block
  collapsed > N lines · `error` red, sticky.
- Read the prototype source directly — do not screenshot.

---

## Conventions

- ES modules (`"type": "module"`), Node 20+.
- No frameworks on the viewer.
- Build argv arrays; never shell-concat user-provided strings.
- Comments explain non-obvious WHY only; names do the rest.
- Prefer editing over creating files.
- **Secret scan before any push**: gitleaks is installed outside the PATH,
  `I:\tools\gitleaks\gitleaks.exe` (v8.30.1). Scan the commits about to be
  pushed: `I:\tools\gitleaks\gitleaks.exe git --log-opts="<last pushed>..<tag
  or HEAD>" --redact -v .` — push only on « no leaks found ».

---

## Rules for every turn (summary; details in the pages)

**Prod and dev** ([dev-prod.md](docs/claude/dev-prod.md)).
- Prod = musician `orchestrateur`, `I:\orchestrateur`, port 7777, frozen on a tag. Dev =
  `orchestrateur-dev`, `I:\Dev\orchestrateur-dev`, branch `dev`, port 7778, an independent
  clone (never a worktree); remote `prod` is fetch-only. A live dev instance only runs in the
  sandbox (`node scripts/regression.mjs --keep --no-suites --no-browser --port 7778`).
- **Never a non-regression run in prod** (0.125.0), user rule of 2026-10-20: « Aucune non
  regression ne doit se lancer sur orchestrateur. C'etait une regle. Uniquement sur
  orchestrateur-dev ». `regression.mjs` refuses a prod root (exit 65, `prod-guard.mjs`).
- Every release goes to prod by itself (`auto-release.mjs`, launched by the pre-commit hook
  after a version commit; `prod-jump.mjs --apply --restart-when-idle`, judged on a targeted
  run of the exact tag, `release-check.mjs`). Never jump by hand from a musician turn.
  **No push** without the user's explicit agreement.
- `TODO_LIST.md` is not versioned.

**Tests and delivery** ([testing.md](docs/claude/testing.md)).
- During a task: only the tests of the task, those covering the changed files (requirement
  tests included) and the fast base: `node scripts/regression.mjs --targeted [--since <ref>]`.
  Never the full run: the program runs it a posteriori, while the user is idle.
- Delivery: write version, `CHANGELOG.md` and docs **before** the final targeted run, then
  `git add -A` and commit: the `pre-commit` hook (`delivery-gate.mjs`) refuses a version
  commit without a green report on exactly the indexed tree. Never `--no-verify`. In a lane:
  no version/CHANGELOG edit, a `changelog.d/<task>.md` fragment instead
  ([lanes.md](docs/claude/lanes.md)).
- Every user request about a feature becomes a test and a line of
  `docs/USER_REQUIREMENTS.md` (date, verbatim request, test, version; private project names
  replaced by « [projet] »). A requirement test is never removed or weakened without the
  user's explicit agreement.
- A new route or feature adds its journey to `regression.mjs` (HTTP) and/or
  `_regression_browser.mjs`. A new suite: a header saying what it protects, imports shipped
  code (never a copy), is mapped in `scripts/regression-perimeters.json`
  (`node scripts/regression-perimeters.mjs check --suggest`), goes to `SERIAL_SUITES` if
  time-sensitive or writing outside its temp dir; engine suites import
  `tests/fixture-speed.mjs`; a suite that looks at the real install goes through
  `tests/real-config.mjs` (never reads the real model-routing.json, language-settings.json,
  permission-rules.json).
- If you change content while a test you launched is running, stop it and relaunch on the
  final content. Long checks: `verify-job.mjs launch`, never a wait loop
  ([turns-queue.md](docs/claude/turns-queue.md)).
- A new dashboard feature adds its line to `docs/ANDROID-PARITY.md`; every new `/api` route is
  on the app's API contract (`docs/android-api-contract.json`, a copy of the app repo's) or listed
  there; a contract route is never removed or stripped of a contract field while the app uses it
  ([android-remote.md](docs/claude/android-remote.md)).

**Mandatory passages** — one owner each; never a second path (details in the linked page).
- git → `scripts/git-run.mjs` (`gitSync`, `gitBinary`) ([server-runtime.md](docs/claude/server-runtime.md)).
- Removing a worktree (code or by hand) → `scripts/worktree-remove.mjs` (`removeWorktreeSafely`,
  `unlinkLinks`; CLI `node scripts/worktree-remove.mjs <wt>`), never a bare `git worktree remove`:
  git follows a junction and empties its target (dev `node_modules`, 2026-11-30)
  ([server-runtime.md](docs/claude/server-runtime.md)).
- Two processes launched by the orchestrator never work in the same folder (user rule
  2026-12-01): work defined by a commit (publication, tag check) → its own git copy,
  `scripts/isolated-copy.mjs` (`createIsolatedCopy`); work on the live folder (tests, builds,
  detached tasks) → `scripts/folder-lock.mjs` (`takeFolderSync` / `withFolderSync`, through
  `suite-lock.mjs` for tests), waits, folder lock BEFORE suite lock
  ([server-runtime.md](docs/claude/server-runtime.md)).
- Any file using `child_process` loads `scripts/no-window.cjs`; every `Win32_Process Create`
  goes through `wmiCreateScript` ([server-runtime.md](docs/claude/server-runtime.md)).
- A test command → `scripts/test-process.mjs`; a headless browser → `scripts/headless-browser.mjs`
  (`launchHeadless`); killing in a test/browser cleanup → `scripts/proc-tree.mjs`, never
  `taskkill /T` there ([testing.md](docs/claude/testing.md)).
- A background process → `launchDetached` of `scripts/bg-processes.mjs` (or `NOT_RECORDED`
  with its reason); a turn launched by the server is detached
  ([turns-queue.md](docs/claude/turns-queue.md), [server-runtime.md](docs/claude/server-runtime.md)).
- Server diagnostics → `scripts/server-log.mjs`, never `appendFileSync`; a sweep that reads
  logs, `run.json` or the registry → the sweep worker; a walk of `logs/runs/` →
  `scripts/run-index.mjs` ([server-runtime.md](docs/claude/server-runtime.md)).
- A file the server may be reading → `renameRetry` / `writeFileAtomic`
  (`scripts/atomic-file.mjs`); `config.json` written by the server → `atomicWriteJson`.
- File access allowlist → `scripts/file-access.mjs` only; artefacts →
  `scripts/artifacts.mjs` (never a code type in its whitelist); HTML output → the
  `html-render.js` whitelist (never an active tag or event attribute); docs site: never
  `allow-same-origin` / `connect-src`, a junction is removed by `removeLink` only
  ([dashboard.md](docs/claude/dashboard.md)).
- A question → `TurnCore.questionOf`, shown by `Salle.questionHtml` / `questionShort`; never a
  one-line regex or `slice` on a question ([turns-queue.md](docs/claude/turns-queue.md)).
- A notify from a turn → `postNotifyOrSpool`; a server message to the chef → source
  `supervision`; a system notification passes `about`; never write a `user_prompt` without
  `source` from a locally reachable route; a `user_prompt` outside `musicianLog` →
  `eventTag` ([dashboard.md](docs/claude/dashboard.md), [routing.md](docs/claude/routing.md)).
- A CHANGELOG version header → `withVersionLink` (`scripts/changelog-links.mjs`); a file
  rewritten at every release → `REGENERATED_ON_INTEGRATION`; a lane end marker →
  `laneEndMarker` / `interruptedMarker` (end of a lane TURN, before the integration →
  `laneTurnEndMarker`); "should this report wake the chef?" → `scripts/report-wake.mjs`
  ([turns-queue.md](docs/claude/turns-queue.md)); "is this musician free for its queue?" → `laneRoom`;
  a new lane exception rule → registry + §3 of the plan + case in `_test_lane_rules.mjs`
  ([lanes.md](docs/claude/lanes.md)).
- Engine: every pause → `pauseWith`; every `reset --soft` → `safeSoftReset`; an automatic
  commit on a project copy → `AUTO_COMMITS` with its mark; a new code-writing step →
  `CODE_WRITING_STEPS`; a new direct-call case → `directCallPrompt`; a new sensitive zone →
  `RISK_ZONES` of `express-delivery.mjs`; typed operations → the single registry
  `scripts/typed-operations.mjs` ([pipelines-tuning.md](docs/claude/pipelines-tuning.md),
  [pipelines-pauses.md](docs/claude/pipelines-pauses.md), [models.md](docs/claude/models.md)).
- **No keyword routing**: every routing or classification decision is made by the model of
  case `routage.classifier` (explicit prefixes, flags, menu words and sentinels excepted)
  ([pipelines-core.md](docs/claude/pipelines-core.md)).
- An explicit `--model` means no fallback of any kind ([dispatch.md](docs/claude/dispatch.md)).
- Files owned by a module are never edited by hand: `logs/requests/`, `routage-pending.json`,
  `logs/queue/*.json` (`queue.mjs`), `logs/swarms/`, `logs/bg-processes/`,
  `logs/pending-notices/` (`pending-notices.mjs`), KG `facts.jsonl`,
  `TODO_LIST.md` (`todo.mjs`), `~/.claude.json` (`workspace-trust.mjs`)
  ([routing.md](docs/claude/routing.md), [kg.md](docs/claude/kg.md)).
- The auto-answer guardrails are never changed without a new explicit user decision
  ([permissions-auto-answer.md](docs/claude/permissions-auto-answer.md)).
- UI: every `font-size` in `rem`; animations stay under the global
  `prefers-reduced-motion` rule; never reintroduce the "parked" notion
  ([dashboard.md](docs/claude/dashboard.md)).
- New code files: comments in English. A change of `server.js`, a route, a sweep or
  `public/turn-core.js` needs a server restart (done by the chef); `dispatch.mjs`, the engine
  and CLI scripts are active at once.

---

## Do-not

- No React / Vue / Svelte.
- No truncation of stream-json.
- No database. `config.json` + JSONL + sidecar files = full persistence.
- Don't resurrect Claude Agent SDK, native subagents, Agent Teams, or
  Cowork (all rejected in brief).
- Don't add log rotation, multi-machine, or Telegram — deferred. Log rotation
  exception: logs/server-debug.log (20 MiB) and logs/server-crash.log (5 MiB),
  3 generations, by `scripts/server-log.mjs` only (user decision 2026-11-24:
  « j'autorise une rotation des journaux du serveur seulement »). The rule stays
  for everything else: never a `logs/<project>.jsonl`, never a manual archive.
- Don't disable the network guard (loopback + Tailscale) or the token gate.

---

## Conductor (runtime) — moved

The conductor's runtime instructions (routing, dispatch, supervision)
now live in `I:\Dev\Chef\CLAUDE.md`. The **Chef** is a separate project
in `config.json` with `cwd = I:\Dev\Chef`, so its Claude session no
longer accidentally edits this server's code. This file covers the
dashboard itself; Chef covers how to orchestrate the fleet.

If you are a Claude working **on this project** (fixing a server bug,
touching `public/app.js`, etc.), you are not the conductor. The
conductor is a separate process running in Chef.

---

## Run

    npm install
    .\start.ps1        # preferred: unsets API key, prints tokenized URL
    # or:  npm start
    # Dashboard: http://127.0.0.1:7777/?token=<hex>
    # Over Tailscale: http://<ts-ip>:7777/?token=<hex>
