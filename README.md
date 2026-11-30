# orchestrateur (PHOSPHOR/03)

A local Windows dashboard where one "conductor" AI session pilots a fleet of
headless coding agents, one per project, with a live web viewer and an
Android companion app.

`version 0.182.0` · `license MIT` · `platform Windows 10/11` · `Node.js ≥ 20` · `Android 10+ (companion)`

> **Status: active, personal project.** Built and used daily on a single
> Windows machine. Pre-1.0: internal APIs and file formats can still change
> between minor versions.

---

## ⚠ Security first

**The dashboard lets whoever reaches it run commands on the host machine.**
The dispatch API starts sub-agents with `Read,Edit,Write,Bash…` in each
project folder. The server listens on `0.0.0.0:7777`, but a network guard
(first middleware, and on every WebSocket upgrade) only serves loopback
(`127.0.0.0/8`, `::1`) and Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`):
the home LAN gets `403`. The token gate is off by default, so this guard is
the access control. **Never expose the port to the Internet**: no port
forwarding, no public tunnel.

See [Security](#security) for the guard, the token gate and what stays out
of git.

---

## Why

Running several AI coding agents in parallel, one per repository, quickly
becomes a juggling act: which one is working, which one is blocked on a
question, which one hit a usage limit, what did each one actually do?
orchestrateur gives each project its own headless agent and puts a single
conductor session (the "chef") in charge of routing work and answers, with
one screen to watch the whole fleet.

## Screenshots

The captures below come from the isolated test instance, with fictional
fixture projects (`alpha`, `beta`, `omega`…) and a fake agent CLI: no real
project, log or address appears. The dashboard's own interface is in French
(the discussion language is a setting, see [Features](#features)).

![Dashboard overview: the conductor thread with the activity of running agents, the attention band (open questions, lost process, stalled turn) and the Pilotage column with the items to review and one card per agent](docs/screenshots/dashboard-overview.png)

*The main screen. Centre: the conversation with the conductor, then the
agents currently working. Top: the attention band (questions waiting for you,
a lost process, a turn without progress). Right, "Pilotage": what needs
review (failures, open questions, each with a one-click "seen" or "answered"),
then every agent as a card, running turns first.*

| TODO tab of the side panel | Git tab of the side panel |
| --- | --- |
| ![Side panel, TODO tab: every agent's TODO list as read-only checkboxes, open items on top and done items below, each done item showing the agent that ticked it](docs/screenshots/side-panel-todo.png) | ![Side panel, Git tab: an agent's repository drawn as a commit graph with its branches, merges, tags and HEAD, read-only](docs/screenshots/side-panel-git.png) |
| Open items on top ("Non faits"), done items below ("Faits"), newest entry first, with the name of the agent that closed each item. Read-only: only the agents write their list. | One agent's history: a lane per line of development, merges and branch points, branches (HEAD highlighted), tags, short SHA, author and date. Read-only: the server only runs `git log`. |

Regenerate them with `node scripts/readme-screenshots.mjs` (Edge headless,
same isolated instance, stopped at the end).

## Features

What is available as of version 0.182.0 (server) and 1.10.0 (Android app),
grouped by area. Items marked *(switch)* are delivered but off by default:
they are turned on per project or for the whole fleet with
`scripts/pipeline-enforce.mjs`, without redeploying. The full history is in
[`CHANGELOG.md`](CHANGELOG.md); the rules behind each feature are in
[`CLAUDE.md`](CLAUDE.md).

### Fleet and turns

- **One agent per project.** Each project listed in `config.json` gets a
  headless sub-agent. One CLI invocation is one turn; continuity rides
  `--resume <session_id>`, persisted in a per-project sidecar file.
- **Conductor ("chef").** A dedicated project whose session dispatches work,
  relays answers and is woken up when the results it waits for arrive. It
  runs in a small pool of slots fed by a direction queue, so several things
  can ask for it at once.
- **Multiple providers.** Claude Code (`claude -p`), OpenAI Codex
  (`codex exec`), and NVIDIA / OpenRouter models run inside the codex harness,
  so every model can read and write files and run commands. Provider and
  model are chosen per project, per pipeline step or per dispatch
  (`--provider`, `--model`).
- **Explicit model = no fallback.** A model asked for by name is the only one
  that serves the turn; the model really served is verified, and the turn
  fails clearly if it is unavailable. Without an explicit model, a Claude
  usage limit fails over to Codex or NVIDIA-hosted models.
- **Recorded usage limit, verified before it blocks.** A recorded Claude
  limit is probed (one minimal call, at most every 5 minutes) before it
  refuses or queues anything; when the quota is back, queues and wake-ups
  restart at once. A "quota restored" button does the same by hand.
- **Calibrated context.** A session is resumed only for the same task
  (an answer to its question, a follow-up marked as such, a direct dialogue);
  any other request starts a fresh session, the old one archived. A session
  that grew too long restarts with a regenerated task brief.
- **One turn at a time per agent, with a turn id on every log line.** A turn
  lock per agent (the conductor excepted), `stderr` captured as structured
  events, never raw bytes in the logs.
- **Parallel tasks inside one agent ("lanes").** Besides its main checkout,
  an agent can work in persistent git worktrees, one branch per task, merged
  back in order (version and changelog computed at integration from a
  fragment). Tasks that must not run together are held with a documented
  reason. Default: two lanes per project.
- **Swarms** *(switch)*. The tasks of one request for one agent are tracked
  as a group, with a single final report to the conductor. Each member is an
  ordinary task: its project's pipeline, each step's assigned model and
  prompt are kept.
- **Sub-agent isolation** from your global CLI config: project/local
  settings only, no MCP server except the local permission server, no slash
  commands. A new project is trusted and ready to run from its creation.

### Questions, permissions and answers

- **Question protocol.** An agent ends its turn with `NEEDS_USER_INPUT: …`
  (for you) or `NEEDS_CHEF_INPUT: …` (for the conductor, relayed
  automatically, the answer sent back to the agent). A question is kept
  whole, shown as an excerpt with "read more", and can be marked answered
  without relaunching the agent. A question stops waiting as soon as a new
  turn of the same agent opens.
- **Interactive permission requests.** A tool that isn't allowed pauses the
  turn (5 min by default) and shows a 🔐 card with a countdown: allow once,
  always allow (scoped rule, listed and revocable) or deny with a reason.
  The overlay shows the full call (command, diff of a write), a risk tag and
  a plain-language explanation built from the command itself; secrets are
  masked.
- **Permission denials explained.** A refusal is classified (tool not
  granted, path outside the project, command refused by the CLI's safety
  analysis); only the first kind offers "allow", and a handled refusal never
  comes back.
- **Automatic answer when you are away** *(switch in the dashboard)*. After
  15 minutes without activity and 5 minutes of waiting, a designated model
  may answer a pending question, pause or permission request in your place,
  after an independent verification. Mandatory guardrails are always on
  (money, secrets, sending or signing in your name, deletion without a way
  back, publishing a private repository). A restore point is taken first,
  every decision is listed on your return and can be undone, and a backlog
  older than your last visit is never answered.
- **"To review" you can clear.** Failures, stops by the conductor (shown as
  such, with their reason, never as an alarm) and unread results can each be
  marked seen. The acknowledgement is written to the log, so it survives a
  restart and never starts a turn.

### Queues and supervision

- **Per-agent queue.** A message to a busy agent is queued (persisted)
  instead of starting a second session. Each queued task opens a detail view,
  can be edited while it waits, and the queue can be reordered by drag and
  drop (or Alt+↑ / Alt+↓): the server runs it in that order. With lanes, a
  queued task starts as soon as one lane can take it.
- **Nothing queued is lost.** A task refused at launch goes back to the head
  of the queue; an answer to a paused run goes before ordinary tasks; a queue
  held by a lingering process is shown as held and reported after a delay,
  never killed automatically.
- **Honest states.** A process still alive after its result (a background
  task) shows "running", never "ready"; a lane that works makes its agent
  "running"; ghost results replayed by the CLI on resume are ignored
  everywhere; red is reserved for a real incident (dead process, real stall).
- **Conductor alerts** *(switch)*. A failed regression run, a process pause
  nobody received, a stalled or dead turn each wake the conductor once.
- **Fleet tools.** `fleet-status.mjs`, `queue.mjs`, `kill-stalled.mjs`
  (records who stopped the turn and why), `resolve-question.mjs`,
  `close-run.mjs`, `notify.mjs` (callbacks to the conductor, long summaries
  by file).

### Pipelines

- **Nineteen pipelines** on the Models page, each drawn as a diagram of its
  steps, loops and links: development (canonical TDD), discussion, routing
  (the conductor's turn), incident, research, security audit, maintenance,
  new project, data, writing, meeting minutes, images, video, audio,
  operations, files, exploitation, design, and the memory graph.
- **A model per step.** Each step and variant gets a model from a drop-down
  grouped by provider (Anthropic, OpenAI via codex, NVIDIA, OpenRouter, local
  tools such as ffmpeg or a local Whisper), filtered by capability (vision,
  image generation, speech, video). Choices are saved with history.
- **Dual model.** A step can have a principal and a second model: both run in
  parallel, each in its own git worktree, then the principal reviews both
  results and keeps the best of each.
- **A prompt per model slot.** A specific prompt can be attached to the
  principal, the second and the review of each step; it is added after the
  step's own instructions, which keep priority. Suggested prompts can be
  validated or refused one by one.
- **Model suggestions** from a comparative study (versioned data file):
  suggested principal, alternative, confidence and justification per step;
  nothing changes until you apply.
- **Mandatory pipelines.** On the projects put in service, every entry
  (composer, direct message, Android app, CLI, wake-up, relay, terminal) runs
  as a pipeline execution, never as a free turn. The pipeline is chosen by a
  model, by meaning, **never by keywords**; an explicit prefix
  (`/dev /complet /discussion…`) or flag still wins. If classification fails,
  the request is kept and you are asked.
- **Criteria checked in code.** The engine runs each step on its own model
  and verifies the result itself (tests red then green, suite green, files
  really produced, read-only steps unchanged, cited files really read…); a
  refused attempt is rolled back.
- **Full development** runs a TDD loop item by item, with a review and a
  commit per item. Any defect found blocks the delivery and is reported at
  once. A light mode handles small changes and escalates to full when the
  change grows.
- **Delivery by the program** *(switch)*: version bump, changelog entry
  (with its reference line), requirement line, version mentions and commit
  are written by code from the text the model provides; tests that read
  release files run on the final tree before the commit.
- **Pauses that state their cause.** Every pause says what happened and
  offers only choices that act on that cause, each saying what it will do,
  with one recommendation. Process pauses (limits, items set aside) can be
  decided by the conductor *(switch)*; decisions that are yours stay yours.
- **Failures that are not the model's fault.** Launch errors back off
  progressively; infrastructure failures (expired login, usage limit,
  refusal) hold the run and relaunch it automatically when the cause is gone.
- **Generic and light pipelines** *(switches)*: typed operations (git push,
  tag, install on a device, service restart… each with preconditions and its
  effect read back, irreversible ones only with your exact words), file
  handling done by code with a recycle folder, document editing, a one-turn
  "exploitation" lane for small operational tasks, and a "design" pipeline
  that takes real screenshots of the rendered screen (phone and desktop) and
  has a vision model criticise them until no major issue remains.
- **Interface pipeline** *(switch)*. Screens are designed before they are
  coded: the current screens are captured, a mockup of every screen and state
  is written as static pages and captured on phone and desktop, and you
  validate it (if you do not answer within the automatic-answer delay, a
  vision model decides in your place and the decision is traced). The screens
  are then built one user flow at a time, never one detail at a time, and
  reviewed on real screenshots against the mockup before delivery. The same
  steps run alone for a pure redesign and inside the Development pipeline
  when a feature touches the interface; their models and prompts are set once.
- **Media pipelines.** Images, video and audio steps verify the files
  produced; the video pipeline has an editing mode driven by a reference,
  with your validation of the editing plan and of the result.
- **Routing (the conductor's turn).** Understand the request, split it into
  titled unit tasks, classify each task on its own, then dispatch them. Tasks
  ordered "after" another one are released mechanically when it really ends.
  The conductor's own whitelisted actions are run by code, never delegated.
  Lines starting with `TODO:` go straight to the TODO list, without a model.
  Reports are never cut silently.
- **Request registry.** Each request to the conductor is recorded with the
  state of its tasks, reconciled from the logs, with commands to answer,
  retry, fix or cancel.
- **Pipeline gaps.** A request that fits no pipeline is reported with a
  concrete proposal; accepting it adds the task locally.

### Dashboard (web)

- **Live viewer.** Vanilla JS + xterm.js, fed by Server-Sent Events from the
  append-only stream-json logs: conductor thread, attention band, search,
  briefing, a "Projects" status view, four colour palettes, adjustable text
  size (85 % to 150 %), reduced-motion support, phone layout with the same
  menu.
- **Thread filter by agent.** A "Messages de" bar above the conductor thread
  keeps only what belongs to the chosen agent (results, missions, questions,
  relays, replies that take its result into account), decided on data, never
  on words; the choice is remembered.
- **Activity journal per agent.** A timeline of its turns: request, what it
  did, commits, versions, URLs, outcome, duration, cost and model, built from
  the logs with no LLM call. Each entry unfolds to the full request and
  result; pipeline runs show their step timeline. The raw log is one click
  away.
- **Side panel** (full screen on a phone), with tabs:
  - **TODO**: every agent's `TODO_LIST.md`, open items on top. An item opens
    in an overlay; you can add your own notes, reject it, reorder items, send
    it to the conductor to run it, or open a discussion about it. Only agents
    tick their items (`scripts/todo.mjs`).
  - **Git**: each agent's repository as a commit graph (branches, tags,
    merges), read-only: the server only runs `git log`.
  - **Release**: what is ready above the last published version, grouped by
    release, leading to a release note you can copy or download.
  - **Requests**: how each request to the conductor was split into tasks, and
    the progress of each task, even detached.
  - **Memory**: review of the knowledge-graph facts (below).
- **Clickable identifiers.** Any identifier in a message (TODO item, pipeline
  run, queue entry, commit, version, project, file, Models slot) is a link
  that opens an explanation. A cited file opens in a viewer when it is inside
  an allowed folder (also over Tailscale and from the app); text is always
  served as plain text.
- **HTML and Markdown output**, sanitised by an allow-list: a model's HTML
  fragment can never leave its bubble.
- **Attachments.** Images and videos (PNG, JPG, WEBP, GIF, MP4, WEBM, MOV,
  MKV), up to 500 MB per file, by paste, drag and drop or file picker.
- **Read-aloud of the conductor's replies.** Browser speech synthesis, local
  and free: per-reply button, pause / stop bar, optional auto-read, voice and
  speed settings.
- **Discussion language.** A fixed discussion language (default, per project)
  is injected into every prompt; a final answer in the wrong language is
  detected and rephrased, with the original one click away. Code and
  technical docs stay in English.
- **Regression runs visible while they run**: stage, suites done, failures,
  who launched it.
- **API keys section.** NVIDIA and OpenRouter keys stored in the local
  `.env`, with save, test and delete; a value is never returned or logged.
- **Allowed project folders.** A project added from the dashboard must live
  in an allowed folder (`I:\Dev` by default, list editable in the window).
- **`/downloads` page** listing the Android builds and documents of your
  projects, driven by a hot-reloaded `downloads.json`; builds register
  themselves when published.

### Memory (knowledge graph) *(switch)*

- An index built by code from the configuration, decisions, requirement
  register, changelog and run history, with verified provenance for every
  fact and a list of contradictions and stale statements.
- Optional extraction of links by a model: always proposed, never applied
  without your review (validate, correct, expire, reject), never a duplicate,
  and cut off automatically if too many proposals are wrong.
- Queries from the command line (`scripts/kg.mjs`): project sheet, rules in
  force, impact of a file, history of a Models slot, free port.

### Tests, delivery and production

- **Every user request becomes a test**, recorded in
  [`docs/USER_REQUIREMENTS.md`](docs/USER_REQUIREMENTS.md); the same rule is
  injected into every agent's prompt.
- **Targeted regression during development**, selected deterministically
  from the changed files; a delivery commit is refused by a git hook without
  a green report on exactly the committed content.
- **Full regression after the fact** *(switch)*, launched by the program
  while you are inactive, never by an agent; a red run is bisected to the
  faulty commit and a correction is requested once.
- **One verification at a time per project** (suite lock), stale runs stop
  as soon as the tested content changes, results are reused for an identical
  tree.
- **Development and production separated.** Production is frozen on a version
  tag; a jump to a new tag is one command that checks the tests of the
  development, tags a way back, fast-forwards and restarts when the fleet is
  idle.

### Android companion app (1.10.0)

Kotlin + Jetpack Compose, in its own repository since server 0.238.0
(`orchestrateur-android`; this repository keeps its API contract,
[`docs/android-api-contract.json`](docs/android-api-contract.json), checked at every
server delivery). It follows the dashboard feature by feature (the
inventory, with what is still partial, is in
[`docs/ANDROID-PARITY.md`](docs/ANDROID-PARITY.md)): fleet overview and live
states, chat with the conductor (thread filter by agent, whole questions,
attachments, pipeline choice), per-agent detail and journal, queue,
permission requests, pause menus as buttons, automatic-answer switch,
Projects view, pipeline runs, TODO, git graph, releases, requests, memory
review, Models page, settings (language, text size), file viewer with video
playback.

### Security and remote access

- **Network guard**: loopback and Tailscale only; writes coming from another
  web origin are refused, as are WebSocket upgrades from another site.
- **Remote browser.** A dedicated Chrome on another machine of the tailnet
  can be driven through an SSH tunnel restricted to that single port and to
  no command (`scripts/remote-browser.mjs`, setup scripts in `docs/rog/`).
- See [Security](#security) for the details.

## Requirements

| Component | Version / note |
| --- | --- |
| OS | Windows 10/11 (`node-pty` uses ConPTY; `package.json` pins `win32`) |
| Node.js | 20 or later |
| Claude Code CLI | `claude` on `PATH`, logged in with a Max/Pro subscription |
| OpenAI Codex CLI | optional, `codex` on `PATH` |
| NVIDIA / OpenRouter API keys | optional: NVIDIA and OpenRouter models (pipeline steps, failover leg) |
| Android app | optional: JDK 17 + Android SDK to build, device on Android 10+ (minSdk 29) |
| Browser for the regression suite | Microsoft Edge (driven headless by `playwright-core`) |

## Installation

```powershell
git clone https://github.com/StephaneHe/orchestrateur.git
cd orchestrateur
npm install
copy config.example.json config.json   # then list your own projects
```

## Configuration

| File | Role | In git? |
| --- | --- | --- |
| `config.json` | Fleet definition: conductor name, defaults (`model`, `provider`, `allowedTools`), the `projects[]` list (`name`, `path`, optional `tools`, `model`, `codexModel`), and `ui` flags. Hot-reloaded. | no — copy [`config.example.json`](config.example.json) |
| `downloads.json` | Registry of the `/downloads` page (apps and docs). Hot-reloaded; an invalid file is rejected as a whole and the last valid version keeps being served. | yes |
| `.token` | 32-byte hex token for the optional token gate. Generated locally by `start.ps1` or the server. | no |
| `.env` | Optional, holds `NVIDIA_API_KEY` and `OPENROUTER_API_KEY` (written by the "API keys" section). | no |
| `model-routing.json` | Model per pipeline step, history, gap decisions, and which projects/pipelines are in service (`enforcement`). Written by the server and `pipeline-enforce.mjs`. | no |
| `language-settings.json` | Discussion language (default, per project, per model). Written by the server. | no |
| `permission-rules.json` | "Always allow" rules of the interactive permission requests. | no |
| `TODO_LIST.md` | Each project's TODO list (format in `scripts/todo-core.mjs`), shown read-only in the side panel. Not versioned. | no |
| `todo-notes.json` | Your notes on TODO items, by project and item id. Written by the server only. | no |

Environment variables (names and roles only):

| Variable | Role |
| --- | --- |
| `NVIDIA_API_KEY`, `OPENROUTER_API_KEY` | Provider keys (also read from `.env`); removed from the server's environment at boot and never inherited by child processes. |
| `ORCH_ALLOW_CIDRS` | Emergency widening of the network guard (server environment, add-only). |
| `ORCH_REGRESS_JOBS` | Number of test suites run in parallel by `regression.mjs` (default: a quarter of the CPUs, 1 to 4). |
| `CLAUDE_BIN`, `CODEX_BIN` | Override the `claude` / `codex` executables (used by tests). |
| `CODEX_HOME` | Codex configuration directory, honoured when Codex picks its own model. |
| `LOG_POLL_MS` | Log watcher polling interval (default 300 ms). |
| `ANTHROPIC_API_KEY` | **Never used.** Removed from the server and from every child process so billing stays on the subscription. |

Tool permissions: sub-agents get `defaults.allowedTools`
(`Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob`); a project can widen
it with its own `tools`. `--dangerously-skip-permissions` is never used.
`new-project.mjs` also writes the project's `.claude/settings.json` (standard
tools plus `PowerShell`) and marks the workspace as trusted in the CLI's user
config. Without that trust, `claude -p` ignores project-level allow rules.

## Usage

Start the server (preferred: scrubs `ANTHROPIC_API_KEY`, creates `.token`,
prints the URLs and opens the browser):

```powershell
.\start.ps1
# or
npm start          # node server.js
npm run dev        # node --watch server.js
```

Then open `http://127.0.0.1:7777/` (append `?token=<hex>` if the token gate
is enabled).

Command-line helpers (all in `scripts/`):

```powershell
# One turn on a project (add --callback chef to wake the conductor on completion)
node scripts/dispatch.mjs <project> "Fix the failing test"
node scripts/dispatch.mjs <project> "Review this" --provider codex
node scripts/dispatch.mjs <project> "Start over" --new-session

node scripts/fleet-status.mjs [--json | --stalled]   # fleet state table
node scripts/queue.mjs <project> [--list | --remove <id> | --clear]
node scripts/resolve-question.mjs <project> [--note "answered in chat"]
node scripts/new-project.mjs <name> [--path <dir>]   # register a project, ready to run
node scripts/trust-projects.mjs [<name>...] [--dry-run]   # trust + permissions retrofit
node scripts/kill-stalled.mjs <project> [--reason "…"]   # stop a stalled turn ("stopped by the conductor")
node scripts/notify.mjs <project> --file <summary.md> --source <from>   # post a callback

# Pipelines
node scripts/pipeline-enforce.mjs on|off <project> | --chef | --terminal | --all
node scripts/dispatch.mjs <project> "…" --pipeline dev --mode leger|complet   # explicit choice
node scripts/routage-pending.mjs list | release | drop …   # Routage tasks waiting for another one
node scripts/model-backoff.mjs <run> status|retry|test     # a run backing off after launch errors

# TODO list (agents only: done/start are refused outside a turn)
node scripts/todo.mjs add [--type correction] "<title>" | start <id> | done <id> | list
```

Main HTTP endpoints: `GET /api/version`, `GET /api/config`,
`GET /api/pupitre` (fleet health snapshot), `GET /api/sse/fleet` (live
stream), `POST /api/dispatch`, `POST /api/notify`,
`POST /api/question/:project/resolve`, `POST /api/ack/:project` (mark seen),
`GET /api/project/:name/journal` (activity journal), `GET /api/pipeline-runs`
(pipeline executions), `GET /api/todo` (TODO lists, read-only),
`GET /api/git-graph[/:project]` (git graphs, read-only), `GET /downloads`.

## Architecture

```
 browser (vanilla JS + xterm)      Android app (Compose)
            │  HTTP + SSE               │  HTTP + SSE
            └──────────────┬────────────┘
                           ▼
        server.js — Node.js, single process, port 7777
        express + express-ws · chokidar log watcher → SSE
        pump: question relay, queue drain, conductor wake-ups
                           │ spawns (argv arrays, sanitised env)
                           ▼
        scripts/dispatch.mjs — one turn per call (gate: pipeline or not)
        scripts/pipeline-engine.mjs — steps, criteria checked in code
        claude -p … --resume <sid>   |   codex exec … (codex, NVIDIA, OpenRouter)
                           │
                           ▼
        logs/<project>.jsonl (append-only stream-json)
        logs/<project>.session (session sidecar, source of truth)
```

No database: `config.json` + JSONL logs + sidecar files are the whole
persistence layer.

```
server.js              HTTP/WS/SSE server, pump, queue, pool scheduler
ssh-server.js          read-only SFTP access to published builds
src/                   message routing, classifier, interrupt policy
scripts/               dispatch, fleet tools, queue, regression harness
public/                web viewer (app.js, projets.js, vendored xterm, fonts)
templates/project/     scaffold used by new-project.mjs
tests/                 fake claude CLI and fixtures for the test sandbox
docs/                  design docs, specs, design-system handoff
```

Technologies: Node.js, Express, express-ws, chokidar, node-pty, ssh2,
nodemailer; xterm.js 5.5, Chakra Petch and JetBrains Mono (self-hosted);
Kotlin, Jetpack Compose; playwright-core for browser tests.

Further reading: [`docs/project-brief.md`](docs/project-brief.md),
[`CLAUDE.md`](CLAUDE.md) (project rules and invariants),
[`docs/dashboard-status/SYNTHESE.md`](docs/dashboard-status/SYNTHESE.md)
(Projects view).

## Tests and non-regression

```powershell
node scripts/regression.mjs --targeted [--since <tag>]   # during development
node scripts/regression.mjs --ref vX.Y.Z                 # full run on a tag
node scripts/regression.mjs --no-browser    # skip the Edge stage
node scripts/regression.mjs --jobs 1        # suites one at a time (default: in parallel)
node scripts/regression.mjs --compare before.json after.json --md report.md
```

`regression.mjs` runs three stages, with a non-zero exit on any KO:

1. every `scripts/_test_*.mjs` suite, in parallel (timing-sensitive ones run
   alone), except `_test_phase2.mjs` (dead code, real model calls); the full
   output of a failed suite is kept under `.regress/suite-output/`;
2. an **isolated test instance** in `.regress/` on a free port, with
   fixture projects and a fake `claude` CLI (`tests/fake_claude`), exercised
   through its HTTP routes — port 7777 is rewritten and checked absent, so
   production is never contacted;
3. headless browser journeys (thread and input, attention band, queue,
   search, briefing, attachments, real-time updates, mobile layout,
   Projects view, Models page, side panel…).

**Targeted** runs select, deterministically, the base suites plus the suites
and stages that cover the changed files (a changed file covered by nothing
triggers the full run). A git `pre-commit` hook
(`node scripts/delivery-gate.mjs install-hook`) refuses a delivery commit
(version changed) without a green report made on exactly the committed
content. The **full** run can also be left to the program: with the
`idleRegression` switch on, it is launched after the fact while the user is
inactive, a red run is bisected to the faulty commit and a correction is
requested. A jump to production is never blocked by a regression run: it only
requires that the latest result of every test played during development is
green.

Each suite can also run alone, e.g. `node scripts/_test_tools_resolution.mjs`.
`_test_readme_images.mjs` checks that every image of this README exists, is a
light PNG with an English alt text, and that `docs/screenshots/` holds no
unused capture.

Every feature request from the user is pinned by an automated test and
recorded in [`docs/USER_REQUIREMENTS.md`](docs/USER_REQUIREMENTS.md) (date,
verbatim request, test). The same rule is injected into every sub-agent's
prompt and shipped in the project template.
The project rule is to tag the current state before a change and compare
the before/after reports, so any regression is visible and revertible.

## Deployment

- **Windows services** (survive logoff and reboot): `scripts/install-services.cmd`,
  run as administrator, registers the server and its watchdog with NSSM
  (`nssm.exe` expected in `tools/`). Edit the paths at the top of the script
  for your machine.
- **Restart**: `node scripts/restart-orchestrateur.mjs`.
- **Development and production** (see [`docs/DEV-PROD.md`](docs/DEV-PROD.md)):
  production runs from its own checkout, frozen on a version tag; development
  continues in an independent clone (branch `dev`), whose live instance only
  runs in the test sandbox (`node scripts/regression.mjs --keep --no-suites
  --no-browser --port 7778`). Production moves by **jumps**: tag `vX.Y.Z` in
  the dev, then
  `node scripts/prod-jump.mjs --tag vX.Y.Z --prod <production checkout>`
  checks everything (production clean, no turn running, fast-forward, latest
  development test results green) and prints the plan; `--apply` tags
  `prod-before-vX.Y.Z` and fast-forwards; `--restart-when-idle` then restarts
  the server once the fleet is idle and checks the version served. Rollback:
  `git reset --hard prod-before-vX.Y.Z`, restart. Regression runs are never
  launched in the production checkout.
- **Android app**: its own repository (`orchestrateur-android`), `./gradlew
  assembleDebug` (JDK 17). The APK lands in `app/build/outputs/apk/debug/`. In the
  app, enter the server URL and, only if the token gate is on, the token. A release
  of the app (versionCode raised) has the orchestrator publish its APK on
  `/downloads` (`node scripts/app-publish.mjs release`).
- **Publishing builds to `/downloads`**: `node scripts/copy-build.mjs <Project>`,
  then add the app to `downloads.json`.

## Versioning and changelog

[Semantic Versioning](https://semver.org/), still in `0.x`. The server
version is in `package.json`, exposed by `GET /api/version` and shown in the
dashboard footer; the Android app has its own `versionName`/`versionCode`.
Every release has a matching entry in [`CHANGELOG.md`](CHANGELOG.md)
(Keep a Changelog format; Android entries up to 0.237.0, the app has its own
changelog since).

## Roadmap

The live list is each project's local `TODO_LIST.md` (not versioned since
0.74.2), shown read-only in the dashboard's side panel. Open topics include:

- free a conductor slot as soon as its turn exits without a result (today it
  waits for the lost-process sweep);
- route the other files the server may read while they are written through
  the retrying atomic write (`scripts/atomic-file.mjs`);
- per-commit details (changed files, diff) in the git tab, read-only;
- mobile and `/pupitre` follow-ups, metrics, accessibility.

Known limitations: Windows only; some scripts still assume the author's
install paths and need adjusting; no automatic cleanup of `attachments/`.

## Security

- **Network guard.** `scripts/network-guard.mjs` serves only loopback and
  Tailscale addresses (HTTP, WebSocket and the SFTP port); everything else
  gets `403`. A write request or a WebSocket upgrade whose `Origin` is
  another site is refused.
  `ORCH_ALLOW_CIDRS` (server environment) can only add ranges. There is no
  port proxy.
- **Token gate.** `TOKEN_GATE_ENABLED = false` in `server.js` is a
  deliberate choice behind the network guard. Set it to `true` to require
  the token from `.token` on every HTTP route and WebSocket upgrade, sent as
  `?token=<hex>` or the `X-Orchestrator-Token` header.
- **Read-only views.** The git tab has no write route (the server only runs
  `git log`). TODO lists are ticked only by the agents (`scripts/todo.mjs`);
  from the dashboard you can only add your own notes, reorder, and reject an
  item.
- **Files.** A cited file is served only from an allowed folder, as plain
  text or as a download; links, junctions and secrets are refused. A new
  project must live in an allowed folder.
- **Out of git**: `logs/`, `attachments/`, `builds/`, `.token`, `.env`,
  `secrets/`, `config.json` and UI screenshots. Logs embed file contents and
  conversation text; never sync them to a cloud folder.
- **Billing**: `ANTHROPIC_API_KEY` is stripped from every child process; the
  Claude CLI runs on your subscription's OAuth session.
- **Inputs**: project names and paths are validated against `config.json`
  before any spawn, and arguments are always passed as arrays, never
  concatenated into a shell command.
- **Reporting a vulnerability**: please use GitHub's private vulnerability
  reporting on this repository, or open an issue without exploit details
  and ask for a private contact.

## Contributing

This is a personal tool, but issues and pull requests are welcome. Please
keep to the conventions in [`CLAUDE.md`](CLAUDE.md) (ES modules, no
front-end framework, no database), run `node scripts/regression.mjs
--targeted` before submitting (the full run before a release), and add a
[`CHANGELOG.md`](CHANGELOG.md) entry with the version bump.

## License

[MIT](LICENSE) © 2026 Stéphane Hercot.

## Author

Stéphane Hercot — [@StephaneHe](https://github.com/StephaneHe).
