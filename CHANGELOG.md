# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This project ships two artefacts that share a single changelog: the Node.js
server/dashboard and the Android companion app. Entries are prefixed
`(server)` or `(android)` when the scope is one-sided.

## [Unreleased]

## [0.255.6] - 2026-12-19

### Fixed
- The identifier resolver (`scripts/id-resolve.mjs`, `/api/identify`) reads f-, k-, s- (knowledge graph), n- (notes and notifications) and r- (requests registry) identifiers besides t- and h-. The patterns come from the producing modules (single source of truth) and are served to the dashboard as vocabulary. A well-formed but unknown identifier stays « inconnu », keeps its type and shows a clear « ne le trouve pas » message.
- `public/id-links.js` turns every recognised identifier (t-, h-, f-, k-, s-, n-, r-) into a link of the right type once the server vocabulary is loaded, with no false links in ordinary text (short words, hyphenated compounds, code, URLs, wrong lengths). Without the vocabulary only t- is linked: the browser holds no copy of the patterns.
- Behaviours 6 to 10 were already provided by the existing code (commits 9415e62, 71051cb); the tests added here (`_test_id_kinds.mjs`) document them and protect them. The intermediate commits of items 6 to 10 contain tests only.

## [0.255.5] - 2026-12-19

### Fixed
- Clicking a TODO item whose id is derived (`h-` + 10 hex) no longer shows « Identifiant inconnu »: the id resolver now recognises every id that `todo-core` produces (explicit `t-` and derived `h-`), using the single pattern `TODO_ID_RE` exported by `scripts/todo-core.mjs` instead of a duplicated one.
- An explicit `<!-- id:… -->` comment stays the id of its TODO item even when text follows the comment on the line, so the item's identifier no longer changes into a derived `h-` id when text is appended.

## [0.255.4] - 2026-12-18

### Fixed
- The Claude → NVIDIA failover cascade no longer lists models that left the NVIDIA catalogue: rank 1 `moonshotai/kimi-k3` → `moonshotai/kimi-k3.1-pro`, rank 2 `deepseek-ai/deepseek-v4-pro-0813` → `poolside/laguna-xs-2.1`, rank 4 `deepseek-ai/deepseek-v4-flash-0731` → `minimaxai/minimax-m3.1-flash`; rank 3 (`nvidia/nemotron-3-ultra-550b-a55b`) is unchanged. Order and logic of the cascade are untouched.
- New regression suite `_test_nvidia_cascade.mjs`: fails if any cascade rank is missing from a snapshot of the NVIDIA catalogue.

### Fixed
- The non-regression suite "Models par tâche" (model-routing) now expects the new rank 1 of the Claude → NVIDIA failover cascade (`moonshotai/kimi-k3.1-pro`) instead of the retired `moonshotai/kimi-k3`; the "missing" flagging check is kept, fed by explicit test data instead of a catalogue entry that no longer exists.
- Other tests and docs that still named the old NVIDIA ids are aligned with the current cascade; the cascade logic and order in `dispatch.mjs` are unchanged.

## [0.255.3] - 2026-12-17

### Fixed
- (server) A codex turn (pipeline step or plain dispatch, nvidia / openrouter harness included) whose
  commands were all refused because the codex sandbox is down (« connecting runner pipe-in ») now ends
  as a failure with the stable code `CODEX_SANDBOX_DOWN`, instead of a normal success.
- (server) A production rollout refused because of that outage starts its reason with
  `CODEX_SANDBOX_DOWN` (environment cause, not a code regression).

## [0.255.2] - 2026-12-17

### Fixed
- (server) Full Development with the « test + code in one call » lever: an item already covered by the
  existing code that also adds its requirement line (a Markdown document, the changelog or the
  requirements register — never production code) is accepted in that one call. It used to be refused
  (« the test passes without the code »), and the item went back through the Red step: one model call
  and one suite run more per such item. Its normal review stays.
- (server) A pause answer is recognised whatever apostrophe (' ’ ‘ ` ´ ʼ), quotes, case or spacing it
  was typed with. A bare menu answer that cites a paused run of the project (« changer d'approche p-… »)
  resumes that run even when it came with `--pipeline` (a Routage task). It used to start a new run,
  find no free lane (the lane waited for that very answer) and be requeued at the head every ~20 s.

## [0.255.1] - 2026-12-17

### Fixed
- (server) A second opinion skipped because its model is down no longer leaves the `second-avis.json` it
  may have written before failing: every skip path (empty case, same model, outage, session limit,
  infrastructure failure) removes it, so the next steps (fix, re-check) never read a half-written opinion.
  The suite now covers the outage after writing, the session limit and the infrastructure failure (no
  replacement, no pause), the design second opinion (empty case or same model: skipped) and another model
  of the same family chosen on purpose (runs normally).
- (server) The idle after-the-fact non-regression no longer kills a stranger when it stops: the recorded
  supervisor pid could be dead and reused after a server restart, and its whole proven tree was killed
  (a suite of a delivery check was cut mid-run, exit 1 with no output, in run p-20261217T154731-be0839).
  The stop now kills only a process created by the launch (`killTree(pid, { notAfter })`).
- (server) `_test_idle_regression.mjs` uses its own suite and folder lock directories: a real
  after-the-fact run of another project holding the machine-wide slot made its end-to-end section wait
  past its 60 s and fail.

## [0.255.0] - 2026-12-17

### Added
- (server) When the codex Windows sandbox is down in session 0 (`timed out after 15000ms connecting runner
  pipe-in`, openai/codex #37722), codex turns launched by `dispatch.mjs` (pipeline steps and the real codex
  test of the production check) run in the logged-on user's Windows session through a throw-away interactive
  scheduled task: same command and arguments, sandbox kept, no secret on the task command line. Locked screen
  or disconnected session accepted; no user logged on: `CODEX_NO_USER_SESSION`, never another model
  (`scripts/codex-session.mjs`).
## [0.254.0] - 2026-12-17

### Changed
- (server) A second opinion is never replaced by another model (audit and design « second avis » steps). The step is skipped, and the run goes on without pause, when its case is empty and the project's default model is of the first pass's family, when its case names the same model as the first pass, or when its model is down (failed turn, unavailable, infrastructure failure, launch back-off spent). The skip is shown in the musician's log, the chef is told, and the final result says it with the reason. A different model of the same family chosen on the Models page stays accepted.

### Fixed
- (server) Automatic substitutions that could hand the second opinion to the first pass's model are closed: an empty case falling back to the project's default model, and the failover of a session limit (including a first review run on codex). When a second-opinion step with an empty case does run, its turn now names the project's default model, so no failover can replace it (this needs a default model configured for the project or the fleet).

## [0.253.1] - 2026-12-17

### Fixed
- (server) A pipeline run in a lane no longer has its delivery step refused by the requirements register test. The new line of `docs/USER_REQUIREMENTS.md` carries « à l’intégration » until the integration assigns the version; the test now accepts that placeholder only while a `changelog.d/` fragment is pending. On the integrated branch and on release trees (no pending fragment), every line must still carry a real version number, and an empty version cell is still refused.

## [0.253.0] - 2026-12-17

### Added
- (server) Codex sandbox health probe: on Windows, the server runs `codex sandbox cmd /c ver` itself
  (3 minutes after boot, then every 30 minutes) and alerts the chef once per outage (« bac à sable
  codex hors service en session 0 »), with the error received and the likely remedy (a reboot). A
  recovery re-arms the alert; a codex that is not installed stays silent. Until now the outage was
  only found when a prod rollout was refused (incident of 2026-12-16). The probe repairs nothing.

## [0.252.9] - 2026-12-17

### Fixed
- (server, tests) `_test_stale_notices.mjs` no longer depends on the load of the machine. Its fake runs were undated
  (paused) or had no process (running), so the server's orphan sweep could close them when it ran while or after they
  were written, and the notice of a run still paused was then hidden. The fake runs are now written as the engine
  writes them, and the test waits for a sweep to have read them. No assertion removed or weakened; no production code
  changed: the behaviour was already in place (stale orphaned pauses closed since 127b7a8, v0.239.0).
- (server, tests) `_test_pipeline_gates.mjs`: a failure of « changement localisé … reste léger » now reports the exit
  code, the steps run, the escalation or refusal reason and the end of the output. Its condition is unchanged. The
  cause of the red seen on the v0.252.5 tag was not found: the test was not made to fail again.

## [0.252.8] - 2026-12-17

### Fixed
- (server) Activity list: what descends from the user's Windows Terminal is shown again, as before 0.252.3:
  a long program or an undeclared server started from one of its prompts in a project folder, and what a
  musician's turn running inside that terminal left behind or opened in a window (kept under that musician).
- (server) Activity list: a declared service started from that terminal is listed once when one of its child
  processes holds the port, and a second declared service started by the first one is listed too. A program
  that only cites a service's script stays listed under a prompt of that terminal, and a program listed as the
  user's stays listed once its tab is closed.

## [0.252.7] - 2026-12-17

### Fixed
- (server) Dashboard: a side panel (TODO…) left open now comes back after a reload already in place, without
  sliding in again. During that slide it was marked open but still off screen, so a gesture made at that moment
  could judge it closed and shut it. The slide is unchanged when the user opens the panel. This was the cause of
  the red browser check `todo-item-notes` that, with a Codex failure on the machine, got the production jump to
  v0.252.4 refused. The race was already there in v0.251.1 (`side-panel.js` unchanged between the two) and
  depends on the load of the machine.

## [0.252.6] - 2026-12-17

### Fixed
- (server) Activity list: a declared server that runs and listens on its declared port is always shown as that
  service, and is no longer announced « arrêté » when the form of its command line is not recognised (program path
  with a space and no quotes, unlisted program, launcher that is itself a script, launcher whose child listens on
  the port).
- (server) Activity list: a process that only cites a service's script, inside a command passed as text
  (`bash -c`, `powershell -Command`, `node -e`) or after `-m` / `--check`, is no longer shown as that service. It
  stays visible as an unregistered process. A shell that really runs the script from its text command
  (`cmd /c "node <script> >> log"`) is still recognised.

## [0.252.5] - 2026-12-16

### Fixed
- (server) The chef could answer the same message twice: a turn that had delivered its answer was
  relaunched as « lost » when its `claude` process had ended but the result was not yet written or
  read. The pool now waits for the dispatch process (also after a server restart), closes the ticket
  on a result found in the log, and a late or earlier-attempt result never closes another ticket.
  A turn that really died without a result is still relaunched once.

## [0.252.4] - 2026-12-16

### Fixed
- Chef thread: an answer followed by another one in the same turn (a background command ending after it) was never shown, on the dashboard nor through `/api/conductor-chat` (Android app). Each `result` now serves its own text, so past answers reappear.
- A test suite could post its notices to the production chef thread: suites run by the regression now get a closed port by default, and a temporary orchestrator root with no port asked for spools its notice instead.
- On a phone, the waiting requests area is lower (30 % of the screen): the chef thread keeps at least a quarter of the screen even with the « processus perdu » banner.
- The regression check of `/api/activity` still counted the user's own terminal as work, against the 0.252.3 rule.

## [0.252.3] - 2026-12-16

### Fixed
- (server) Activity list: what a Windows Terminal opened from the explorer runs directly is now shown as the user's own terminal, with its duration, under no musician and outside the activity count, instead of "unregistered process".
- (server) Activity list: a declared service is filed under the project that declares it (absolute script path, or a script in its folder), even when it seems to descend from another musician's turn. An undeclared service goes to the project whose folder its command line names.
- (server) Activity list: a process that only passes a declared service's script as an argument of another script is no longer shown as that service.

### Known limits
- Some processes listed by 0.252.2 are no longer listed: a program or a listening server started from a shell inside the user's terminal, and what a musician's turn left behind when that turn itself descends from the terminal. A visible window opened by such a turn is shown as the user's terminal.
- A declared server whose command line is not recognised (unquoted program path with a space, unlisted program, launcher that is itself a script) is not listed, and its service is shown as stopped.
- A leftover process that cites a declared service's script inside a command passed as text (`bash -c`, `powershell -Command`, `node -e`) or after `-m` / `--check` is still shown as that service.

## [0.252.2] - 2026-12-16

### Fixed
- (server) Server freezes: the live activity and the reading of project commits no longer make the event loop wait for PowerShell or git.
- (server) Every sweep and the synchronous part of each route are now timed, and a `[loop-lag]` line also gives the CPU time of the process, so a freeze with no tracked section still says where to look.

## [0.252.1] - 2026-12-16

### Fixed
- Daily pass over the chef's memory: an answer that moves a line of `ETAT_COURANT.md` to another subject, or changes the order of its lines, is now refused.
- Daily pass over the chef's memory: a note of type `feedback` or `user` (a rule or a decision of the user) can no longer be removed or reworded, with or without quotation marks. The only accepted changes are adding a reference link (no alias, for example a closing « Voir [[name]]. » line) and repairing a dead link. An existing valid link keeps its target, its alias and its place. The model is told which form to use.
- Both known limitations of 0.252.0 are lifted. Outdated information in a `feedback` or `user` note is now only reported, no longer corrected by the pass.

Covered by the new suite `scripts/_test_chef_memory_pass_controls.mjs`, which also protects the existing behaviour: nothing written when a chef turn starts during the model call, files put back when the commit after is refused, and a dead link repaired while another old dead link remains.

## [0.252.0] - 2026-12-16

### Added
- Daily pass over the chef's memory (`scripts/chef-memory-pass.mjs`), run by the daily fleet maintenance before the memory backup. Once a day a model may correct information that verifiable evidence contradicts, link related notes, keep the index in line with the files and move explicitly closed subjects of the current state to its archive. Off by default: `node scripts/fleet-maintenance.mjs chef-pass on|off`. Manual run: `node scripts/chef-memory-pass.mjs run`.
- Model case `kg.entretien` on the Models page (default: `claude-sonnet-5-5`).
- The program checks the proposed result before writing it (files out of scope, removed or truncated note, new dead link, inconsistent index, changed quotation, text lost or rewritten between the current state and its archive). A refusal leaves the files as they were. An accepted result is written between two commits of the private memory repository.
- No model call when nothing changed since the last pass. No pass during a chef turn, and nothing is written over a file modified during the model call.
- The chef gets one line when something changed, was in doubt or was refused; nothing otherwise. Each model call that produced an answer is recorded with its cost in `logs/chef-memory-pass.ndjson`.

### Known limitations
- The order of the lines of the current state is not checked: a result that swaps lines between two subjects is not refused.
- A user rule written without quotation marks is protected by the model's instructions, not by a program check.

Covered by the new suite `scripts/_test_chef_memory_pass.mjs`.

## [0.251.1] - 2026-12-16

### Added
- Chef memory backup (`scripts/chef-memory-backup.mjs`): the initialisation of the private repository is now a command, `node scripts/chef-memory-backup.mjs init --before <copy> [--resume]`. `<copy>` holds the state before the cleanup (`memory/`, `docs-chef/`, `CLAUDE.md`, `ETAT_COURANT.md`, `TODO_LIST.md`).

### Fixed
- An ordinary backup no longer bypasses an unfinished initialisation: it is blocked with `init-incomplete` until `init --resume` has completed.
- An initialisation killed after its first commit can be resumed; the commits already made are read from the local history and never rewritten.
- The initialisation creates its two commits even when the state before and the current state are identical.
- A secret found in a file with an accented name is reported under its real name.

### Security
- More password spellings are detected: a colon inside or after markdown bold, the French label `mot de passe`, and a connection URL with a password but no user name.

Covered by the new suite `scripts/_test_chef_memory_hardening.mjs`.

## [0.251.0] - 2026-12-16

### Added
- Daily fleet maintenance: backup step of the chef's memory into its private repository (`scripts/chef-memory-backup.mjs`). Setting `fleetMaintenance.chefMemoryBackup` of `model-routing.json`, off by default; commands `node scripts/fleet-maintenance.mjs chef-backup on` and `node scripts/fleet-maintenance.mjs chef-backup off`.
- Silent when the backup succeeds; on failure the report to the chef gets one line with the cause code and the file names, never a secret value or the raw error, and the rest of the pass is still done.
- Never run in a dry run (`run --dry-run`) nor when the backup is off: the memory repository is then not touched.

Covered by the new suite `scripts/_test_fleet_maintenance_chef_backup.mjs`.

## [0.250.1] - 2026-12-16

### Security
- Chef memory backup (`scripts/chef-memory-backup.mjs`): the files are now searched for secrets by gitleaks (`GITLEAKS_BIN`, then the fixed location) with its default rules only, in addition to the built-in patterns. `gitleaks:allow` comments and inherited configuration or ignore files have no effect.
- A search of the files that cannot run (tool absent, failing or too slow, unreadable report) blocks the commit and the push with the reason `scan-failed`, distinct from `secret`. It never falls back on the built-in patterns alone.
- Local commits not yet pushed are checked with the built-in patterns before any push: a secret since removed from the files but still in that history blocks the push. If this check cannot run, the push is blocked with `scan-failed`.
- More built-in patterns: a value assigned to a name containing API key, secret, password or token, bearer tokens, Stripe, Google, OpenAI, GitLab and npm keys, JWTs, and a password inside a connection URL.

Covered by the new suites `scripts/_test_chef_memory_gitleaks.mjs`, `scripts/_test_chef_memory_scan_failed.mjs`, `scripts/_test_chef_memory_secrets.mjs` and `scripts/_test_chef_memory_secret_formats.mjs`.

## [0.250.0] - 2026-12-16

### Added
- `scripts/chef-memory-backup.mjs`: versions the chef's memory files in a dedicated private repository on `I:` (whitelist only: the memory notes, `CLAUDE.md`, `ETAT_COURANT.md`, `TODO_LIST.md` and `docs/chef/` of the chef folder). Before any push the repository visibility is checked private and the files are scanned for secrets; otherwise nothing is pushed and the caller reports a `blocked` status. Never a forced push, no model call. A commit on demand is a call with a message. The original files are only read.
- Test suite `scripts/_test_chef_memory_backup.mjs` and its perimeter in `regression-perimeters.json`.

## [0.249.7] - 2026-12-07

### Fixed
- Delivery of a project whose version lives in a root `VERSION` file holding only the number (trailing newline, CRLF or leading `v` allowed) is no longer refused with « version introuvable dans VERSION ». The number is now read and bumped, and the shape of the file is kept, by the program delivery, by the engine's delivery check and by the lane integration. A `VERSION` file holding any other text is still not guessed, and a bare number in another file is still not a version.
- Lane integration: a lane task that edits a bare `VERSION` file directly has the base number put back and the edit turned into a patch fragment, so the version is bumped only once and the number released by the main branch is not overwritten. This was already ensured by the fix above; the cases added to the suite document it.

Covered by the new suite `scripts/_test_bare_version_file.mjs`.

## [0.249.6] - 2026-12-07

### Fixed
- Web client header: on a wide screen (1600 px and more, text not enlarged) it holds on one line again, even with every button shown. Since v0.249.4 the action buttons wrapped onto a second line (114 px), which turned the release journeys `navigateur:auto-answer` and `navigateur:activity-glance` red and got the rollout of v0.249.4 and v0.249.5 refused. Button labels now fold inside their pill and the chef status pill keeps at least 8rem. Narrower screens and enlarged text keep the v0.249.4 wrapping. Covered by the new suite `scripts/_test_topbar_one_line.mjs`.

## [0.249.5] - 2026-12-06

### Fixed
- A pipeline run stopped on purpose with `kill-stalled.mjs` is no longer taken for an orphan, paused and shown to the user as « Ta décision ». It is closed as abandoned (« arrêtée par le chef », with the reason), with no pause and no question; what is already delivered stays delivered. The stop is recorded in the run folder (`stop.json`) before the kill, so the orphan sweep or the next turn also closes the run if its process outlives the 10 s wait of `kill-stalled`. Real orphans (crash, server restart) are still paused as before. Covered by section 6 of `scripts/_test_orphaned_run.mjs`.

### Known limits
- The `--lane` variant goes through the same marking and closing code but has no regression test of its own.
- When a lane is stopped, or when the run is closed later by the orphan sweep, the unreviewed provisional commits of a grouped Review are not returned to the work tree.
- The wider request that no pause the chef can decide alone be shown as « Ta décision » is not covered by this release.

## [0.249.4] - 2026-12-06

### Fixed
- Web client header: no text or counter is drawn under a button any more, and no button is clipped at narrow widths (320 to 900 px). The chef status pill takes the room left on its line, its sync text gets an ellipsis, and the action buttons wrap onto the next line instead of squeezing it. Covered by the new suite `scripts/_test_topbar_layout.mjs`.

## [0.249.3] - 2026-12-03

### Fixed
- The release non-regression check `http:requests-map` no longer fails intermittently. Its fixture dated the paused run of task 7 from 2026-10-14. That is older than the 7-day limit after which a paused run with no process is closed as an orphan (`close-run.mjs`, `STALE_PAUSE_DAYS`). So whether the check passed depended on whether the sandbox server's orphan sweep had already run. It passed in a short run and failed on the longer release run of v0.249.2, which blocked the automatic rollout. The fixture now dates that pause from the moment of the test (`tests/request-fixture.mjs`), and a new case in `scripts/_test_request_map.mjs` ("the fixture pause never ages") fails whenever the fixture pause becomes a stale orphan, whatever the sweep timing.
- No production code changed. The 7-day orphan-closing rule was already in place (commit 127b7a8, `scripts/close-run.mjs`) and the v0.249.2 test cache is not involved.

## [0.249.2] - 2026-12-03

### Changed
- The pipeline step « Essai des tests » (T2) now goes through the same per-file test cache and parallel pool as the other targeted steps (`testFileCache` / `testPool` levers). Before, it ran the whole selection (about 150 files when `dispatch.mjs` was touched) in one serial command at every pass, which cost 109 min cumulated for 2 items. Test files already green on identical content (their own text, direct imports, the modified sources reaching them) are no longer run again; the rest run in parallel batches. A file with no known link is keyed on every modified source, so a stale hit is impossible, and a red file never enters the cache. Same selection, same `essai-tests.json`, same failure detection; the targeted delivery check is untouched.
- `staleScope` also returns `via` (each test and the modified sources that reach it), used as part of the cache key.

## [0.249.1] - 2026-12-03

### Fixed
- Closing or abandoning a paused run (`close-run.mjs --by chef`) no longer removes already delivered item commits from the branch. `unfoldBatch` used to fold (`reset --soft`) down to `lastDelivered`/`base`; when `lastDelivered` lagged behind the commits listed in `state.delivered`, the branch went back below delivered items (incident 2026-12-03, orchestrateur-dev items 7, 8, 9, and vuBox). A new `deliveredFloor` computes the deepest safe point: the fold never goes below any delivered commit still in HEAD's history. Only the unfinished provisional work returns to the working tree.

### Added
- Non-regression suite `_test_close_keeps_delivered.mjs`: throwaway git repo reproducing the incident (lagging `lastDelivered`), checks `unfoldBatch` and `closePausedRun --by chef` keep every delivered commit.

## [0.249.0] - 2026-12-03

### Added
- (server) Fresh sessions instead of endless ones, for the whole fleet and for the chef (`scripts/context-policy.mjs`). A continuation starts fresh when its session exceeds 150 000 tokens, or when it holds at least 80 000 tokens and its last model call is more than one hour old (expired cache); `--new-session` always wins, `--resume-session` waives the idle rule (traced) but not the ceiling. Real continuations (answer to a question) and pipeline steps resumed after a pause start fresh with a summary of their last exchanges and the full pending question; the old session is archived, never deleted. The main chef (no slot or slot 1) starts fresh with the restoration block of its current state (open questions, including those that left its log window with no proof of answer, promises, executions, queues, `ETAT_COURANT.md` byte for byte) plus a separate section of its last exchanges; a secondary chef slot gets only its own conversation. Trace in `user_prompt.context` (cause, size, age, thresholds and their origin).
- (server) Resume packet of an automatic renewal (`scripts/session-handoff.mjs`, `<session>.handoff.json`): saved before the session is archived, injected again at every turn until a successful turn acknowledges it, never overwritten; a packet that cannot be saved postpones the renewal, an archive that cannot be done cancels the turn (code 66) without launching the CLI.
- (server) Thresholds adjustable without a restart: `session-policy.json` (local, gitignored), read at every launch; `node scripts/context-policy.mjs settings [set <key> <value>]` shows the effective values and their origin, refuses an invalid value without writing anything, writes a valid one atomically. `ORCH_CONTEXT_MAX_TOKENS` stays first for the ceiling; an absent or damaged file gives the defaults with a trace; `enabled: false` brings back the earlier rules.
- (server) Before / after report over one week: `node scripts/session-usage-report.mjs --activation <ISO>` (read-only on the logs), two disjoint seven-day UTC windows, per project, chef apart and fleet; resumed / fresh / unknown turns, renewal causes, tokens, first-call context, estimated cost from a dated price grid (never the cumulative `total_cost_usd`), turns present in two logs counted once, unknown models not priced, an incomplete window marked provisional.

### Changed
- (server) The chef state's watch keeps the questions that left the chef's log window (`aged`, at most 30, never one classified as answered) so that a fresh chef session still receives them.

## [0.248.1] - 2026-12-03

### Fixed
- A commit of an item that carries only tests (no product code changed outside the tests, suite red) is no longer counted as a delivered item. The counts of delivered items in pauses, in the resume of an orphan run, in the skip of the Deliver step and in the stop message exclude tests-only items (`doneDelivered`); the stop list and the summary mark them « tests seuls (rouge) » (`testsOnlyMark`). The Deliver step instructions (`stepPrompt`) state the rule. In grouped review, an empty provisional commit counts as tests-only.

## [0.248.0] - 2026-12-03

### Added
- (server) Automatic "current state" of the main chef (`scripts/chef-state.mjs`), so that nothing is lost when the chef's session is compressed or restarted. The first turn of a fresh chef session (`--new-session` or no session sidecar), and the first turn after a `compact_boundary`, receive a restoration block: open questions to the user (sentinel and prose questions, whole text), pending promises (callback turns, verifications with `--wake`/`--callback chef`, pipeline runs, queued and detached tasks, "in progress" or "result to transmit"), executions and queues per project, then the manual `ETAT_COURANT.md` byte for byte. The block goes to the model only, never into the thread's text; a failed launch does not count as delivered. A user message closes only the questions it answers (classifier model, never a keyword rule); a promise ends when a reply of the chef communicated it or by `chef-state.mjs resolve <id>`. A question or promise that leaves its sources without proof of resolution stays in the state and raises one alert per item at the head of the chef's turns until `ack` or `resolve`; an unreadable source, an unavailable classifier or an unreadable state file loses nothing ("collecte incomplète" / "analyse à compléter"). Suites `_test_chef_state.mjs`, `_test_chef_state_answers.mjs`, `_test_chef_state_promises.mjs`, `_test_chef_state_watch.mjs`.

### Fixed
- (server) Review findings of the chef state, before its first release: a promise last seen finished with its result is no longer reported "gone without a result" when its owner purges the record (verify-job `KEEP_DONE`, bg-processes `KEEP_CLOSED`); a `--callback chef` turn that leaves the 256 KB window of the musician's log is no longer reported gone (ended when a result follows it, still followed while running); the chef's replies are read newest first, in at most 3 classifier calls of 8 000 characters, instead of the first 8 000 characters only (a long older reply hid the one that communicated the result); the open questions are decided in ONE classifier call for all the user's messages instead of one call per message in series; the watch state forgets questions that left the chef's log window instead of growing forever.

## [0.247.6] - 2026-12-02

### Fixed
- Documentation: private project names replaced by neutral wording in `docs/claude/turns-queue.md` and in the header of `scripts/_test_todo_list_not_dirt.mjs`; `docs/claude/pipelines-core.md` now states that the `TODO_LIST.md` exemption applies to the clean tree (and what derives from it), not to fingerprints nor to "nothing to deliver".

## [0.247.5] - 2026-12-02

### Fixed
- A modified, uncommitted `TODO_LIST.md` no longer holds a musician's queue ("main copy has 1 uncommitted file that no paused run explains (TODO_LIST.md)"). The file is kept up to date by the musician on every turn, so it is now excluded from the clean-tree check (and from what derives from it: blocking of a paused run, the `pending` list of `rebaseOnResume`), not from fingerprints nor from "nothing to deliver". Covered by `scripts/_test_todo_list_not_dirt.mjs`.

## [0.247.4] - 2026-12-02

### Fixed
- `node scripts/regression.mjs --help` (or `-h`) used to start a real full test run instead of printing the usage. It now prints the usage and exits without launching anything. An unknown option is now refused with exit code 64 instead of silently starting a suite. New suite `_test_regression_help.mjs` protects both behaviours.

## [0.247.3] - 2026-12-02

### Fixed

- (server) The full non-regression run after the fact was red since 2026-11-21 (last green full run 81c1437) on two
  suites that pass in the targeted run, because the full run tests an extracted copy of the commit
  (`.regress/<sha>-code-*`) that has no `node_modules` of its own:
  `_test_browser_rule_own_repo.mjs` (since 4f482f7, v0.221.0) built `ROOT/node_modules/playwright-core/index.mjs`
  by hand, missing in that copy (ERR_MODULE_NOT_FOUND, then « INNER 0 » in the nested count); it now resolves
  `playwright-core` like a bare import (`import.meta.resolve`), which finds the checkout's `node_modules` above
  the copy. `_test_failed_first.mjs` (0.246.0) launched child processes without loading `scripts/no-window.cjs`,
  which `_test_no_window.mjs` refuses; it now loads it. No assertion was changed. Reproduced red then green with
  `regression.mjs --ref <commit> --only-suites _test_browser_rule_own_repo.mjs,_test_no_window.mjs`.

## [0.247.2] - 2026-12-02

### Fixed
- Idle non-regression bisection no longer wakes the chef at every step: an intermediate step (« bisect de <project> sur <commit> », red or green) now closes silently in the registry only, with no chef wake-up and no notice shown to the user (0.247.0 rule: no notice that asks for nothing). Only the conclusion (faulty commit found and fix launched, or bisection impossible) keeps its alert, sent once. Covered by `scripts/_test_idle_regression.mjs`.

## [0.247.1] - 2026-12-02

### Fixed

- (server) A step of the idle non-regression bisect (« bisect de <projet> sur <commit> », red or green) no longer wakes the chef nor shows a notice to the user: `endClosure` of `scripts/idle-regression-runner.mjs` closes a bisect step quietly (ledger only). Only the conclusion (culprit found and fix launched, or search impossible) is raised, once, by the sweep. Test: `_test_idle_regression.mjs` (12).

## [0.247.0] - 2026-12-02

### Added
- Stale and no-action notices are no longer shown to the user: `scripts/stale-notices.mjs` (`staleReason()`) hides, by default, a notice whose object is closed (run done / failed / abandoned, acknowledged question, version already in prod) and a process-level pause notice with nothing to ask the user (« tranché par : chef », duplicates of one event, chef-only information). A pause notice is also hidden once its run is no longer paused (run resumed after the answer). The hidden notices stay in the consultable history.
- Immediate clean-up of the existing notices with the same rules.
- Regression suite `scripts/_test_stale_notices.mjs` (trigger case included: the `pipeline-limit` notice of an abandoned run).

### Changed
- The pipeline-limit view, the notification dock, the chef thread and the musician cards apply the same rule; the API used by the Android app follows it (see `docs/ANDROID-PARITY.md`).

## [0.246.1] - 2026-12-02

### Fixed

- (server) A fleet service declared `"restartOnDelivery": true` without a restart command (`argv`) is no longer
  skipped in silence on delivery (a site project was delivered 1.5.0 → 1.8.0 and kept serving 1.4.0, with no message
  and nothing in the rollout state). `service-rollout.mjs sweep` records it in `logs/service-rollout.json`
  (`status: "no-argv"`, version, reason) and warns the chef once per delivered version (« service X déclaré
  restartOnDelivery sans commande de relance : non relancé »); the report of a pipeline run of the project gets a
  « Services » section with the same warning; `service-rollout.mjs check [--project p]` lists such declarations
  (exit 1). Once `argv` is added, the delivered version that never went into service is restarted at the next sweep.
  Recipe: `_test_auto_release.mjs` §6a.

## [0.246.0] - 2026-12-02

### Added

- (server) Development « micro » lane. User request (2026-12-01), after « c'est beaucoup trop long pour quelque
  chose d'aussi petit »: « un seul appel qui code et teste, contrôlé par le programme, sans revue séparée sous un
  seuil de lignes ». Mode `micro` of the Development pipeline (pipeline-engine.mjs): plan `rouge-vert, livrer`
  (a mechanical edit: `vert, livrer`), no Review; the red is proven by the program, Livrer keeps its checks (green
  suite, version, CHANGELOG, requirement). After the call the change is measured like the light scope of 0.245.1
  (added lines only, no line endings, deletions, docs or generated files): above `MICRO_SCOPE` (2 files, 40 added
  lines, or a new code file above 100 lines) a Review is added and the run goes light; above the light scope it climbs
  to full through the same climb as the light lane. Known by the classifier (tiny local fix → micro; unsure
  micro/light → micro), the `/micro` prefix, the selector option « Dév. micro », `dispatch.mjs --mode micro`,
  `pipelineMode` and the Routage. Recipe: `_test_micro_lane.mjs` (pure and end to end).
- (server) After a red targeted check, the next comparable one replays the red tests alone first. User request
  (2026-12-01): « si un test échoue, relancer d'abord ce seul test, et ne refaire la vérification complète que s'il
  passe » (0.245.0 cost three 19-minute targeted runs for two errors in its own test). `scripts/failed-first.mjs`,
  wired in `regression.mjs --targeted` (so in verify-job): the red ids of the last complete run of the same folder
  and options are replayed first (suites and HTTP walks mixed); still red ⇒ stop in failure naming them,
  without starting the whole targeted run, report marked `failedFirst.incomplete` and refused by the delivery gate;
  all green ⇒ the whole targeted run. A red test not found, not played or not applicable is never counted green.
  Red browser walks are never replayed alone (they share one page prepared by the walks before them; played
  alone, `navigateur:queue-held` failed on a page never loaded): they wait for the whole targeted run.
  Never from a pipeline step, `--no-failed-first` turns it off. The production rule is unchanged: the release check
  of a tag passes `--no-failed-first` (whole targeted run). Recipe: `_test_failed_first.mjs` (pure, and end to end
  on a private copy of the runner).

### Fixed

- (server) Browser walks `rail-no-running` and `cards-order` count a card as in flight by the rail's own rule
  (live/think state OR a turn / background job on the activity board, `salle.js` `inFlight`), not by its state alone:
  a musician whose pipeline run had just gone to the background sat among the running cards while marked « unread »,
  and both walks read that as a disorder (red twice in one targeted run). `queue-held` now says what the page showed
  (cards on, card present) and what the server said when the « retenue » chip is missing.

## [0.245.1] - 2026-12-01

### Fixed

- (server) Light Development no longer escalates to full on what a change removes or rewrites without changing.
  User feedback (2026-12-01): « agent-local : c'est beaucoup trop long pour quelque chose d'aussi petit ». Run
  p-20261201T200309-63166a (remove an SSH skill, add a PowerShell tool) went light → full after 80 s on « 12 fichiers,
  1988 lignes, 1 nouveau fichier de code », then took about 40 min and 11 TDD items. The 1988 lines were mostly line
  endings rewritten (the project's HTML page 696+696 lines for 5 real ones, `toolkit.py` 241+241 for 1) and deleted files.
  `lightScope` (pipeline-engine.mjs, pure part `scopeOfChange`) now measures with `git diff --numstat
  --ignore-cr-at-eol`, counts ADDED lines only, ignores files that were only deleted from, docs (`.md`, `.rst`,
  `.adoc`) and generated files (`__pycache__/`, `*.pyc`, `node_modules/`, lockfiles such as `package-lock.json`,
  `poetry.lock`, `uv.lock`, `Cargo.lock`), and a new code file escalates by itself only above 100 lines
  (`LIGHT_SCOPE.newCodeLines`; its lines still count towards the 150). A rename counts under its new path, a binary
  as one file. Recipe: `_test_pipeline_gates.mjs` §5 (the agent-local case, pure and through git).

## [0.245.0] - 2026-12-01

### Added

- (server) Models page: a « Chef » case, apart from the pipeline tabs, sets the model of every ordinary chef turn
  (chef, and its pool slots chef-2 / chef-3), independent of the `routage.*` cases and of the fleet default. User
  request (2026-12-01): « Fait en sorte que le modèle utilisé pour le chef puisse être configurable séparément du
  reste dans la page Models ». Stored in `model-routing.json` → `chefModel` by the server only (history entry
  `task: chef`), never in `config.json`; `dispatch.mjs` reads it at the start of each chef turn (applied from the
  next turn, no restart). Order: a `--model` of the turn > the Chef case > the chef project's model > the fleet
  default. Not applied to a turn routed by the Routage (its steps keep the `routage.*` cases), to an engine step or
  dual branch, nor when the chef runs on a non-Claude provider.
- (server) Only models able to hold the chef's role are offered (Claude Opus, Sonnet, Fable — the chef is a Claude
  Code session resumed turn after turn, with its CLAUDE.md, memory, permission server, Bash and file tools, over long
  sessions); Haiku, OpenAI, NVIDIA and OpenRouter are listed as excluded with their reason, and refused by the
  server (400).
- (server) A chosen chef model is explicit: no fallback of any kind. Unavailable (another model served, Claude
  limit, CLI refusal) ⇒ the chef turn fails with `error_model_unavailable` and a message naming the Chef case and
  « Revenir au défaut »; the page has that button. The page shows the model of the next turn and the model really
  used on the last turn of each chef (read from the end of its log), or the last turn's failure.
- (server) Routes `GET /api/chef-model` and `PUT /api/chef-model {provider, model} | {default: true}`
  (`sameOriginOnly`); module `scripts/chef-model.mjs`. Tests: `_test_chef_model.mjs` (real dispatch with a claude
  stand-in), HTTP journey `chef-model`, browser journey `models-chef`.

## [0.244.4] - 2026-12-01

### Fixed

- (server) Release check: the report of the release run cited the output log of a failed suite inside the tag's
  copy, removed with it — the refusal of v0.244.1 pointed at a log that no longer existed although it had been copied
  into the dev. `rescueSuiteOutputs` (release-check.mjs) keeps the logs in `.regress/suite-output/release-<tag>/` and
  rewrites each `output` of the report to the kept copy; a log that could not be kept is marked `outputLost` instead
  of being cited, and a failed copy is logged. `_test_release_check.mjs` runs the real `runReleaseCheck` on a fake
  regression at a tag.
- (tests) `_test_folder_isolation.mjs`: the control of step 2 (two builds in the same folder WITHOUT the lock
  corrupt each other) only accepted lost classes, but on Windows one build often dies writing into the `out/` the
  other is deleting (ENOENT) — the race happened, the control was red (v0.244.1 release check refused, reproduced
  1 run in 6 at the tag). A build that crashes with a file error (EPERM/ENOENT/EBUSY/ENOTEMPTY/EACCES) while
  overlapping now counts as damage too; its exit time stands for its missing end. Any other crash or no damage at all
  still fails the control; steps 3–6 (the lock itself) are unchanged.

## [0.244.3] - 2026-12-01

### Fixed

- (server) Dashboard: a repaint of a musician's queue while the mouse button was down on one of its rows, before the
  6 px drag threshold, replaced the pressed row; the next pointer move read the parent of the detached row and threw
  « Cannot read properties of null (reading 'querySelectorAll') » (release check of v0.244.2 refused by prod-jump,
  `navigateur:js-errors` red twice; `navigateur:queue-drag` flaky). The queue repaint is now held from the press, not
  only once the drag started, and runs after the release (after the click for a plain click); a drag whose row was
  replaced anyway is dropped instead of throwing. `navigateur:queue-drag` drags once more with a repaint forced
  mid-press and fails on any JavaScript error; `navigateur:js-errors` now reports the first stack frame and the page.

## [0.244.2] - 2026-12-01

### Fixed

- (server) A red Gradle test command named no failed test: `gradlew testDebugUnitTest -q` only prints « There were
  failing tests. See the report at …/index.html », and the engine reads failures from the output only (✖ / not ok /
  FAIL / `Class > test FAILED`). Incident p-20261201T082639-aaf5b1 (orchestrateur-android): Rouge refused twice
  (« l'échec ne cite pas le test ajouté »), then a SUITE_NO_FAILURE pause. New `scripts/junit-reports.mjs`: for a
  Gradle project (Gradle build file or wrapper at its root), the failed and errored test cases of the JUnit XML reports
  written during the run (`<module>/build/test-results/**/TEST-*.xml`; older reports ignored) are appended to the red
  output in Gradle's console form (`Class > test FAILED`, message, `N tests completed, M failed`), so
  `test-failures.mjs`, the Rouge check, `suiteFailWhy` and the pause diagnosis name them. Wired in the engine's
  `runCommand`, `clean-copy-check.mjs` and `idle-regression-runner.mjs`. Green commands and non-Gradle projects are
  unchanged. Test: `_test_junit_reports.mjs` (real engine, quiet Gradle-like command).

## [0.244.1] - 2026-12-01

### Fixed

- (server) Release check of v0.242.0 refused by `_test_config_state_independence.mjs` (19 ok, 1 failed): its static guard
  flagged `_test_prod_tracked_untouched.mjs` (0.239.1) as reading the real `model-routing.json`, while that suite only
  writes into its own `fs.mkdtempSync` fixture (`ROOT = path.join(TMP, 'prod')`). The exemption only knew a variable
  literally named `T`. The guard now judges each identifier: one bound to `fs.mkdtempSync(...)` or to `path.join(<such
  an identifier>, ...)` is a fixture; any other `ROOT` / `REPO` / `DEV` / `REAL` read is still flagged, and a temporary
  `ROOT` no longer excuses a real `DEV` in the same file (stricter than before). Four self-checks pin the guard.
  Not caused by the services declarations of 0.242.0: sections 1-2 (switch states, byte-identical real root) were green.
## [0.244.0] - 2026-12-01

User rule of 2026-12-01: « quand plusieurs process travaillent sur le même dossier, il faut une
séparation faite par git. ça ne doit pas se reproduire ». The companion app's APK 1.18.0 was published
without 1 584 of its 2 078 classes (crash at start): the publication build (`app-publish.mjs`, a
detached task), a musician's build and the pipeline's test command ran at the same time in the same
checkout (post-mortem p-20261201T082639-aaf5b1 of orchestrateur-android). Applied by the code to every
process the orchestrator launches in a project's folder.

### Added
- (server) `scripts/isolated-copy.mjs` — THE way a process gets its own git copy of a project:
  `createIsolatedCopy` (detached worktree at a commit, or at the folder's current content through
  `git stash create` + untracked files, provisioned like a lane, plus ignored build files such as
  `local.properties`; next to the project's lanes, never inside it), removed through
  `worktree-remove.mjs`.
- (server) `scripts/folder-lock.mjs` — one lock per folder (a git working tree's top level),
  machine-wide; a second process waits (its wait is said), a dead holder is taken over, descendants
  inherit `ORCH_FOLDER_LOCK_HELD`, a detached launch never does. Taken BEFORE the suite lock,
  everywhere.
- (server) `bg.mjs run --isolate`: the detached task works in its own git copy of the current
  content, removed at its end.
- (server) `scripts/_test_folder_isolation.mjs`: real concurrent processes on one folder — the race
  of the incident reproduced without the rule, a test command and a detached task never overlapping
  (both orders), `--isolate`, the publication at its release commit in its own copy.

### Changed
- (server) `app-publish.mjs`: an APK is ALWAYS built at the release commit (HEAD, version read at
  that commit) in its own git copy, removed afterwards even on failure; an APK found in the working
  copy is never published (`--no-build` fails instead); a publication started before the release
  commit publishes nothing new. Replaces 0.236.0's reuse of an APK already built in the checkout.
- (server) `copy-build.mjs orchestrateur` goes through `app-publish`; other projects' build outputs
  are read under their folder's lock (refused, code 3, after 30 min).
- (server) Test commands (engine, `verify-job.mjs`, `release-tree-check.mjs`, `test-catalog.mjs`,
  `regression.mjs`) hold their folder through `suite-lock.mjs`; every other command of a pipeline
  run (build, checks, scanners, translation commands, `npm`/`pip` repair) holds it too; a
  musician's detached task (`bg-task.mjs`) holds its folder and waits while another process works
  there (said in its log and progress).

## [0.243.0] - 2026-12-01

User request of 2026-12-01: « Il faut faire la différence entre les services lancés sur le serveur
(bookhaven, soundhive, vubox, ...) et les musiciens qui tournent. Il faut une distinction beaucoup
plus nette » — 0.241.0 listed the services in a section of the « Activité en cours » panel and with
a ⚙ chip on the musician's card: not clear enough. Two notions, never mixed.

### Added
- (server) Header: a services counter of its own, `#services-count` (violet, dashed: « ⚙ running ⊘
  stopped »), next to the musicians' activity counter, opening its own panel « ⚙ Services du
  serveur » (`public/services-board.js`): a table — service, project, state, port, since when, health
  link, visible window. One panel at a time (opening one closes the other), Escape closes, phone:
  each service is a block of labelled lines.
- (server) `/api/activity`: `serviceCounts` {running, stopped}, never added to `total`; each
  declared service carries `health` (its `check.url`, else `versionUrl`; http(s) only). The health
  link opened from another machine (Tailscale) points at the dashboard's host instead of 127.0.0.1.
- (server) `ActivityCore.serviceCounts` / `servicesCounterText`; `ServicesBoard.tableHtml` /
  `boardHtml` / `healthHref`.

### Changed
- (server) The « Activité en cours » panel (« travail des musiciens ») and the musicians' cards show
  the musicians' work only: the services section of the panel and the ⚙ chip of the cards are gone.
  The musician's page keeps its own services under their own violet title « Services de ce projet
  sur le serveur — pas du travail du musicien », as the same table.

## [0.242.0] - 2026-12-01

User question of 2026-12-01: « Pourquoi Ayor comme service ? Et pourquoi pas Soundhive et vuBox ? »
— soundhive and vuBox run permanently without a window and were shown nowhere; the same treatment
for the whole fleet.

### Added
- (server) `operations.services.<name>.tooling: true` marks a tooling server (Ayor's review server
  of the mail drafts, port 8741): shown « service d'outillage ». `checkout: "prod"` marks a service of
  the production checkout only (never listed « arrêté » for a checkout whose
  `.orchestrateur-instance.json` says role dev).
- (server) The orchestrator declares its own services in `.orchestrateur/pipeline.json`:
  `orchestrateur-server` (`server.js`, port 7777) and `orchestrateur-watchdog`, production only.

### Changed
- (server) Declared services are matched for the whole fleet, window or not, whoever started them:
  the `process` fragment matches when the command line names the project's folder, when the fragment
  is an absolute path (vuBox's server lives in `I:\Dev\vuBox-win`), or, for a fragment with a path
  separator, when neither the process nor its ancestors name any folder of the fleet (vuBox's
  watchdog, started by nssm with a relative script). A declaration with a `port` and no `process` is
  matched by the listener of that port (system listeners and the `tailscaled` proxy excluded).
- (server) A `bg.mjs run` task whose command starts a declared service of its project is that
  service, never « actif en fond » (Ayor's review server).
- (server) Undeclared, a long process started by nssm / srvany / winsw is recognised as a service like
  one of the Task Scheduler.
- (server) Musicians' rule: a tooling server is declared too, with `"tooling": true`, never launched
  by `bg.mjs run`.

## [0.241.0] - 2026-12-01

User report of 2026-12-01: « Je vois toujours 3 projets en "Actif en fond". psyAI, Ayor et
Bookhaven. Que sont-ils en train de faire ? » — Ayor's review server (port 8741, visible cmd window),
BookHaven's watchdog (visible node window) and psyAI's server (« processus non inscrit »): permanent
services, not work.

### Added
- (server) Permanent services, apart from activity (`live-activity.mjs`): a finding of the activity
  safety net is a service when its command line contains the `process` fragment of a service the
  project declares in `.orchestrateur/pipeline.json` (`operations.services.<name>`: new `process` and
  `port` fields; port otherwise from `check.url`), or, undeclared, when it has lived one hour and was
  started by the Task Scheduler or listens on a TCP port (itself or a descendant;
  `proc-tree.mjs listListeningAsync`). A declared service with no process is listed « arrêté ».
  `/api/activity` gives them in `byProject[p].services` (name, running/stopped, port, since when) and
  the visible windows in `byProject[p].windows`; neither counts as activity nor in the header counter.
- (dashboard) « Services permanents et fenêtres (pas une activité) » section in the « Activité en
  cours » panel and on the musician's page, `⚙ N` chip on the card (`ActivityCore.serviceText`,
  `ActivityBoard.servicesHtml`).
- (server) `bg.mjs service [--project p] [--cwd dir] -- <command>`: starts a permanent service
  without a window (Win32_Process Create, ShowWindow 0), outside the register of background work;
  the musicians' end-of-turn rule tells them to use it and to declare the service.

### Changed
- (server) A visible window of a service is reported in the services section, no longer as activity;
  a window of real work stays an activity item.

## [0.240.2] - 2026-11-30

### Changed
- (docs) `docs/ANDROID-PARITY.md`: the « TODO classées par musicien » line goes from `partiel` to
  `oui`: the companion app 1.18.0 (orchestrateur-android commit `13e2e65`) groups its TODO screen by
  musician like the dashboard since 0.240.0; it cites `TodoLogic.kt#groupTodoByMusician`,
  `TodoLogic.kt#todoGroupsFor` and the JVM tests `TodoLogicTest#todoListIsGroupedByMusician`,
  `TodoLogicTest#moveKeepsThePartAndMergesIntoTheWholeOrder`.

## [0.240.1] - 2026-11-30

Refusal of the v0.239.1 production jump on 2026-11-30: v0.238.0 stopped tracking `android/`, the
fast-forward removed its tracked files but left its untracked and formerly ignored content (201 MB:
build outputs, emulator captures, `local.properties`; `android/.gitignore` went with the folder),
and the next jump was refused as « modifications non commitées : » with no file named. The chef
moved the folder out by hand.

### Fixed
- (server) `prod-jump.mjs`: an untracked path whose tracked content a commit of the production's
  history removed (`isRemovedLeftover`) is no longer a refusal: `--apply` moves it, never deletes
  it, into the production's ignored `logs/prod-jump-leftovers/<tag>-<stamp>/` before the
  fast-forward, and tidies the same way, after it, the rest of the folders the tag removes, so a
  release that drops a tracked folder leaves the production clean. Refused when `logs/` is not
  ignored there. Any other modified or untracked file still refuses the jump.
- (server) The refusal names each blocking file with its state on the problem's own line
  (« a.txt (modifié), notes/ (non suivi), +N autre(s) »); `auto-release.mjs` `refusalText` also keeps
  a bullet's indented continuation lines, so the chef's notice is never cut after « : ».
  Test: `_test_prod_jump_leftovers.mjs`.

## [0.240.0] - 2026-11-30

User request of 2026-11-24, « je voudrais que les todo lists soient classées par musicien », left
undelivered on lane branches t-20261124T100342-3a83f58a, t-20261125T010410-53be8dd3 and
t-20261125T023945-d9de6ceb (found while closing orphaned runs); taken from the latest one.

### Added
- (server) TODO panel grouped by musician: one block per project (name and open count in its header),
  « Non faits » then « Faits » inside each block, each part in the server order; the musician filter keeps
  only that block. Drag and drop (mouse, finger on the grip, Alt+↑/↓) stays inside its part of its
  musician; the other musicians keep their order. Pure grouping in `public/todo-groups.js`.
  Tests: `_test_todo_groups.mjs`, `_test_todo_by_musician_requirement.mjs`, browser walks `todo-panel`
  and `todo-item-drag`. The companion app is not changed here (own repository since 0.238.0): line 87
  of `docs/ANDROID-PARITY.md`, « partiel ».

### Fixed
- `scripts/test-failures.mjs` reads the output of `scripts/regression.mjs` (« KO  [suite] … » lines, path
  of the full output, « n OK · n KO » summary): a red delivery of this repository names its KO suite
  instead of « code 1, no test named » (run p-20261125T010422-94171f). Test: `_test_no_invented_failure.mjs` §4.
- The browser walk `todo-item-drag` brings its own second open item of musician alpha and removes it
  at the end, so the move is always judged on two open items of one musician.

## [0.239.1] - 2026-11-30

Incident of 2026-11-30 (reported by the chef): the v0.238.0 jump was refused, « la prod a des
modifications non commitées », because `node scripts/new-project.mjs orchestrateur-android` run in
the production checkout had added an entry to `downloads.json`, a file tracked by git there.

### Fixed

- (server) In a production root, the automatic /downloads registration (`new-project.mjs`,
  `copy-build.mjs`) writes to the gitignored `downloads.local.json`, merged by the registry after
  `downloads.json` (hot reload kept); `downloads.json` only changes in dev, with a release.
- (server) `new-project.mjs` in production snapshots `git status` first; a tracked file still changed
  at the end is put back to its committed state and reported, exit 66 (`prod-tracked-guard.mjs`).
  `config.json`, `model-routing.json` and `logs/` were already gitignored.
- (server) An app whose existing card already reads its version inside the project folder counts as
  registered: `orchestrateur-android` is the « orchestrateur » card (its APK is published under
  `builds/orchestrateur/`, version 1.17.1 read in the app repo), no dead second card.
- Test: `_test_prod_tracked_untouched.mjs` (fails if new-project.mjs leaves a tracked file of a
  production root modified).

## [0.239.0] - 2026-11-30

User report (2026-11-30, via the chef): « J'ai toujours [projet] qui clignote avec Ta décision » —
pipeline runs paused for days or weeks, their process dead, kept « ❓ TA DÉCISION » blinking on the
cards, and p-20261122T181802-4b00cf ([projet]) could not be closed: « le couloir 1 ne tient plus
cette exécution (libéré) ».

### Added
- (server) Stale orphaned pauses are closed by code: a paused run nobody holds (process dead —
  a live pid that started after the pause is a reused pid —, lane not holding it, no resume
  queued, no infrastructure relaunch pending) and untouched for 7 days (`STALE_PAUSE_DAYS`,
  `ORCH_STALE_PAUSE_DAYS`) becomes « abandonnée — orpheline » (`abandonedBy: orpheline`,
  `closed.orphan`, `closed.work`), its question acknowledged in the project log, so it no longer
  shows « TA DÉCISION ». Its work is never touched: provisional commits are not unfolded, the lane
  branch is kept. Done by the server's orphan sweep (every minute) with one notice to the chef
  (source `supervision`) listing each closed run, its branch and the commits its integration
  branch does not have (work that may deserve a resume), and the runs left paused with why.
- (server) `close-run.mjs`: several runs at once, `--orphan` (closed as orphaned, nothing
  unfolded), `--stale [--days N] [--dry-run]` (the rule by hand, dry run writes nothing); every
  closure lists the run's work (branch kept, commits not integrated, or items delivered).
  Exported `closePausedRun`, `staleOrphanRuns`, `closeStaleRuns`, `workOf`.

### Changed
- (server) `dispatch.mjs <p> "abandonner" --pipeline-resume <run>` on a run its lane released now
  closes it (abandon traced, branch kept and listed, exit 0) instead of refusing it (65); the
  refusal of any other answer names the `close-run.mjs <run> --orphan --by chef` command.
- (server) `infra-retry.mjs` exports `laneHold`.

## [0.238.0] - 2026-11-30

User decision (2026-11-30), « oui » to « Je lance la séparation de l'app Android dans son propre
dépôt, avec un musicien dédié « orchestrateur-android », un contrat d'API testé côté serveur et
l'historique git conservé ? ».

### Removed
- (android) `android/` leaves this repository: the companion app lives in
  `I:\Dev\orchestrateur-android` with its git history (`git filter-repo --subdirectory-filter
  android`), builds alone, keeps 1.17.1 (versionCode 48), its CHANGELOG, CLAUDE.md, requirement
  register and tests. The six `_test_android_*.mjs` static suites moved there, and the app side
  of ten server suites (chat filter and tags, quota lift, activity, live state, denial patterns,
  reply below, superseded question, Réunion, « Montage vidéo ») went to its
  `tests/_test_dashboard_mirrors.mjs`; the server keeps their dashboard side.

### Added
- (server) API contract of the app: `docs/android-api-contract.json` (copy of the app repo's
  `api-contract.json`: the 99 routes the app calls and the response fields it cannot do
  without), `scripts/android-contract.mjs`, suite `_test_android_contract.mjs` (every contract
  route still declared, copy identical to the app's when its repo is there) and HTTP journey
  `android-contract` (the fields served by a running instance): a server change can no longer
  break the app silently.
- (server) `app-publish.mjs release`: publication of an app release (chef told; `APK_BEHIND`
  wakes it), refused on an app checkout with uncommitted tracked files. The app repo's
  `post-commit` hook calls it through `bg.mjs` after a commit that raises versionCode.
- (server) Requirement register: `android:suite:<file>` references a suite of the app repo
  (checked when that repo is present).

### Changed
- (server) The APK is published by the app's releases, no longer by the server's jumps:
  `auto-release.mjs` neither builds nor publishes it; `app-publish.mjs` and `copy-build.mjs`
  read the app repo (`ORCH_ANDROID_ROOT`, gradle at its root); the `/downloads` card reads the
  version in `I:\Dev\orchestrateur-android\app\build.gradle.kts`.
- (server) `_test_android_parity.mjs`: `docs/ANDROID-PARITY.md` stays here as the coverage list;
  a route is covered when it is on the app's contract or listed « sans écran »; the screens,
  JVM tests and sections it cites are checked in the app repo; the app's version no longer has
  to be quoted (it never blocks a server delivery).
- (server) `_test_targeted_regression.mjs`: a stray `android/` path no longer has to select
  `_test_android_parity.mjs` (its `// owns:` no longer declares `android/`, which left the repo);
  it still selects the base alone, never the full run (user decision of 2026-10-12 kept).
- (docs) CLAUDE.md fleet rules, `docs/claude/android-remote.md` (new section), `downloads.md`,
  `failure-codes` (`APK_BEHIND`), README.

## [0.237.0] - 2026-11-30

The usage spreading decided by the user on 2026-11-28 (« oui » to the chef's three decisions). It was delivered on lane branch `lane/1/t-20261128T182620-f934515d` (11a0c18) but never integrated, so only the five-hour thresholds were active. This release integrates it.

### Added
- (server) Usage budget, user decision of 2026-11-28, point 3: the seven-day Claude window postpones background tasks from 80 % of the week and normal heavy tasks from 90 % (`weekDeferAt` / `weekDeferLowAt`, `pipeline-enforce.mjs usage-budget --week-defer-at P --week-defer-low-at P`). The hold reason is `week`, re-checked at most every 5 hours. The window is also checked between two steps. Urgent requests are never postponed. The window is read from the CLI's own `rate_limit_event` (`unifiedWindows.seven_day`) and stored in the `sevenDay` field of `logs/claude-usage.json`. The topbar gauge already reads that field: integrating the lane's separate `week` field would have left two copies of the same reading.
- (server) Usage budget between two steps: a non-urgent heavy run that has already started stops before its next step once the window passes the threshold. It is set aside like a usage limit (cause `budget`, no question) and relaunched after the reset; « continuer » resumes it earlier.

### Changed
- (server) Usage budget, user decision of 2026-11-28, point 1: a task the chef launches from its turn (`--callback chef`, no `--source`) is no longer taken for the user's direct request. It can be postponed even when launched directly, and its queue entry keeps `source: chef`. A chef task outside any pipeline (`--hors-pipeline`) goes through the same check as a heavy run and keeps its option in the queue. The user's direct requests, pause answers and `[CHEF_ANSWER]` are never postponed.
- (server) Point 2: the configured thresholds (production: 75 % normal, 60 % background) are the ones applied, at launch and between two steps (`_test_budget_week_bypass.mjs`).

## [0.236.0] - 2026-11-30

### Added
- (server) The companion app's published APK can no longer lag its code without anyone knowing. On 2026-11-30 the user asked « quelle est la version de l'App Orchestrateur ? est-ce que le numéro est bien suivit sur l'affichage ? »: the app's code was at 1.17.1 (versionCode 48) in dev and in prod, but `builds/orchestrateur/latest.apk`, served by `/downloads` and `/api/app-update`, was still 1.15.1 (46) of 2026-11-21. The 1.16.x and 1.17.x bumps were delivered and never built nor published, and the `/downloads` card said v1.17.1 because it read the gradle file. New `scripts/app-publish.mjs`: `status` compares the checkout's versionCode with the published APK's (exit 1 when behind); `publish` reuses an APK already built at that versionCode or runs `gradlew assembleDebug`, then publishes it (versioned copy `orchestrateur-v<version>-<date>.apk` and `latest.apk` replaced by rename), and never downgrades. After every automatic jump to production, `auto-release.mjs` runs the prod checkout's own `app-publish.mjs publish` when the published APK lags. The chef is told when it is published; a failure wakes it with the new failure code `APK_BEHIND`. The rollout's outcome never depends on this step.

### Changed
- (server) The `/downloads` card of an app shows the version of the APK actually served. When the code is ahead it adds « code en vX, APK pas encore publiée » (`cardVersion` in `scripts/downloads-registry.mjs`). Needs a server restart.
- (server) `copy-build.mjs` refuses (exit 2) to replace the published APK with an older versionCode: the prod checkout's own build output still held a 2026-10-09 APK. It also accepts `--apk <file>` to publish an APK built in another checkout.

### Fixed
- (tooling) The browser check `activity-glance` measures the chef thread only once the page has stopped moving. The thread was measured right after the header appeared, and content that loaded later pushed it down 29.5 px: the check blamed the activity panel, which is `position: fixed` and moves nothing.

## [0.235.1] - 2026-11-30

### Fixed
- (server) A queued task held because its checkout had an uncommitted file nobody explained (hold `dirty`) now starts by itself as soon as the checkout is clean again. Before, it waited for the 10-minute retry or the musician's next result. On 2026-11-30 the chef saw a « courrier » task held for `gmail-ro.prototype.mjs` stay in the queue after the file was deleted, the musician free for more than a minute; it had to be removed and dispatched again. Every drain and every queue sweep (30 s) now reads the hold's checkout again (`heldVerdict` in `server.js`, `heldBlocks({ dirtyNow })` and `treeDirt` in `scripts/queue-requeue.mjs`, `git status` at most every 15 s per folder, machine-local files excluded). A clean tree releases the hold and the sweep drains the head at once, without one more stall period. When git does not answer the tree is never taken as clean. `dispatch.mjs` records the lane of a `dirty` hold so the right checkout is read. Needs a server restart.

## [0.235.0] - 2026-11-30

Point 12 of the chef's series: the video pipeline is called « Montage vidéo ».

### Changed
- (server) The `video` pipeline is shown as « Montage vidéo » in the catalogue, the Models tab, the run timeline and the Activity page; its reference variant reads « Montage vidéo — d’après une référence ». The identifier stays `video`: the `/video`, `/vidéo` and `/montage` prefixes, the `video.<step>` cases of the Models page and the `run.json` of past runs keep working.
- (android) Same label in the journal timeline and the pipeline picker; app 1.17.1 (versionCode 48).
- (docs) Parity line 8 names « Montage vidéo » and app 1.17.1 (server 0.235.0).

## [0.234.0] - 2026-11-30

Point 11 of the chef's series: no console window for the fleet.

### Added
- (server) The activity safety net now reports visible windows: `proc-tree.mjs listWindowedAsync` reads the processes that own a visible window, and `live-activity.mjs` gives each one of the fleet to its musician (a descendant of a turn, a process started during a turn in the musician's folder, or a console program naming that folder, i.e. a scheduled task's console). It shows at once as « 🪟 fenêtre visible « titre » » on the card and in the « Activité en cours » board, and as one `notification`/`console_window` line of the musician's journal. A window the user opened (an editor) is not the fleet's. Needs a server restart.
- (tooling) `scripts/hide-fleet-tasks.mjs` wraps the action of the fleet's six scheduled tasks in `conhost.exe --headless`, keeping user, session, triggers and settings. It simulates by default; `--apply` (administrator, the user's action) saves the previous actions to `logs/hidden-tasks-backup-<stamp>.json`, and `--restore <file>` puts them back. Idempotent; a task with several actions is reported, never changed.

### Changed
- (server) The background rule given to the musicians says that `bg.mjs` launches without a window, never `start` or `cmd /k`, and that a visible window is reported on their card.

## [0.233.0] - 2026-11-30

Point 10 of the chef's series: lane and queue occupancy at a glance.

### Added
- (server) `/api/activity` gives each musician an `occupancy` field (`occupancyOf`, pure, in `scripts/live-activity.mjs`): the lanes in use (lane 0 = main checkout; a live turn or a parked `<k>.task.json`, with title, state and age), the detached verification or fresh delivery that holds the main checkout (the same `holdsMainCopy` rule as the `verifying` hold of 0.232.0), and every queued task, ready or held with what holds it and why.
- (server) The « Activité en cours » board has a « Couloirs et files » section, and the musician page a matching block, both rendered by `ActivityBoard.occupancyHtml` and refreshed with the 10 s activity poll, with no extra request.

## [0.232.1] - 2026-11-30

### Fixed
- (tooling) The release check of v0.231.1 went red on `_test_parallel_suites.mjs` because the machine was loaded, not because of a defect of the parallel suites. The check overlapped the start of the 0.232.0 verification; the batch took 5.7 s instead of ~2.7 s and each node start ~1 s. The fake long suite slept a fixed 2.5 s, so the third short one began after it had ended. The long suite now lasts until the three short ones have ended (capped at 30 s). "The longest starts first" is read from the pool's own launch order, no longer from child clocks with an absolute 400 ms threshold. The test stays discriminating: a pool in alphabetical order still fails both checks.

## [0.232.0] - 2026-11-30

Point 9 of the chef's series: the queue never writes in a main checkout under verification.

### Fixed
- (server) A task from a musician's queue, or one sent with `--queue-if-busy`, no longer starts in the main checkout while a detached verification or a delivery uses it. That covers a `verify-job.mjs` job that is queued, waiting for the suite lock or running, and the 2 minutes after a delivery committed, so the musician's wake goes first. A free worktree lane takes the task. Otherwise it goes back to the queue with the new hold kind `verifying`, which names the job and gives the reason. Only the end of that verification releases it, never a plain result. On 2026-11-29 the suite 4de969 started during the verification of 0.226.0: the verified content changed and the verification was stale. The « video » rename and p-45b163 then started between two deliveries. The decision is `holdsMainCopy` / `verifyBlocker` in `scripts/queue-requeue.mjs`; `dispatch.mjs` drops lane 0 from the candidates. Answers to a pause, chef answers, end notices and a lane's verification are never held.

### Added
- (server) The queue panel shows « ⏸ retenue : vérification v-… » on a held task, and its detail has a « Retenue » row with the reason.

## [0.231.1] - 2026-11-30

Point 8 of the chef's series: the defects of 2026-11-24 (request of run p-20261129T095812-45b163, red test saved on work/run-45b163-rouge).

### Fixed
- (server) A lane waiting to integrate into a main checkout with local changes on its files is no longer silent. After `ORCH_LANE_HELD_SIGNAL_MS` (3 min by default), while it waits and once, `finishTask` (`scripts/lanes.mjs`) writes `system/lane_main_held`. The event names the paused run of the main checkout that holds it (`mainHolderRun`) and the way out (`--pipeline-resume <run>` « continuer » or « abandonner »). `dispatch.mjs` puts that notice in the chef's notification spool, so it arrives within 30 s even though the wait is synchronous. On 2026-11-24 a lane waited 70 min behind a paused run whose resume waited for that lane.
- (server) The chef's answer to a process pause is relayed with `--queue-if-busy`. On 2026-11-24 the first `[ANSWER]` found lane 0 taken 4 s earlier and waited in place, unseen by the watch. The watch reported it « pas appliquée depuis 2 min » and the chef applied it a second time by hand. `queuedAnswer` (`scripts/chef-relay.mjs`) now also recognises a queued relayed answer (`[RELAIS: pause <run> n° <n>]`) and reports it « en file ».

### Added
- (tests) `_test_chef_pause_deadlocks.mjs` covers the four points of the request. Points 2 (a resume with no step done follows the current head), 3 (`[ANSWER]` relayed, not shown) and 4 (a chef-addressed process pause is never a question for the user) were already guaranteed by the code (`rebaseOnResume`, `chefReplyShown`, `chefPauses`) and are kept under test.

## [0.231.0] - 2026-11-30

Point 7 of the chef's series (failure codes): the UNDELIVERED_WORK fix saved on work/codes-erreur-suite (871fcda) carried onto dev and finished, then behaviours 4 to 8 left by run p-20261128T125647-4de969 (`reste.md`) protected by tests.

### Added
- (server) Failure code `UNDELIVERED_WORK`. A Development run delivered item by item no longer ends « terminée » with its work out of git: when Livrer has no item pending, `undeliveredWork` (`scripts/pipeline-engine.mjs`) looks for changed project files and the run's own commits above the last delivery (commits another ref holds, such as a tagged lane release, excepted). After a split that work goes in its own commit (`pipeline_leftover_delivered`) before the release, as the split promised; otherwise the run pauses with the code, and « livrer ce qui est fait » delivers it.
- (tests) `_test_failure_codes.mjs` section 1b: behaviours 4 to 8 on the shipped functions. PROCESS_LEAK and VERSION_FILE_MISMATCH pauses start with their code and remedy and stay pauses; a usage limit resumes without a question under LIMIT_REACHED; a verify-job past its deadline says SUITE_TIMEOUT and its remedy; a lane non-integration notice starts with DIRTY_MAIN_COPY, an unknown reason keeps its notice; the delivery gate says TESTLIST_STALE and does not refuse the delivery for it. Section 1c: undelivered work, the group it belongs to, the run's own commits, the pause and its menu.

### Changed
- (server) A pipeline summary names only the run's own commits (`ownCommitsLine`: delivered items, releases, the single Livrer commit), or « Aucun commit de cette exécution », never the branch's HEAD (the run had shown 672811e, older than its work). The catalogue summary counts HEAD only when it descends from the run's base.
- (server) `testListNotice` (`scripts/delivery-gate.mjs`): the gate's line about the regenerated test list, now exported and tested.

### Fixed
- (server) `undeliveredWork` lists every untracked file: git collapses a new folder into `?? .orchestrateur/`, which hid the run's own artefacts from the local-only filter and counted them as work to deliver (found by the new test).

## [0.230.0] - 2026-11-30

Task t-20261129T102733-e7e42072 (Atelier vocal, user request of 2026-11-29), done on branch lane/1/t-20261129T102733-e7e42072 and merged onto dev in a work tree; the 6 reds of its release check are fixed (see Fixed).

### Added
- (server) « Atelier vocal » (`/atelier`, menu ⋮): describe a project out loud and shape it. A real-time OpenAI voice (gpt-live-1.1 by default; gpt-live-1, gpt-realtime-2) talks with you over WebRTC, the SDP offer being exchanged by the server so the OpenAI key never reaches the browser; a background model (Claude Opus 5.5 by default; Fable 5.2, Sonnet 5.5 through the CLI, or an OpenAI model through codex) reads the transcript, keeps a living project sheet (goal, users, constraints, ideas, open questions, decisions) and hands the voice the questions worth asking. Voice and background selectors on the page (background switchable mid-session), defaults on the Models page (new tab « Atelier vocal », cases `atelier.voix` / `atelier.fond`). Sheet editable by voice or keyboard, saved under `logs/atelier/`; « Confier au chef » sends the sheet and full transcript to the chef as an attachment; cost shown in voice minutes. From the phone: `https://<machine>.ts.net:8445/atelier` (the tailnet HTTPS port, `docs/claude/dashboard.md`).
- (server) `claude-fable-5-2` in the verified Claude model list of the Models page.
- (server) Suggestions of the two new cases in `data/model-recommendations.json` (extrapolated, outside the study): `atelier.voix` gpt-live-1.1 (alternative gpt-realtime-2), `atelier.fond` Claude Opus 5.5 like the Discussion (alternative Sonnet 5.5).

### Fixed
- (tests) The 6 reds of the lane's release check: HTTP `atelier` reset the `atelier.fond` case to its default before opening the session it expected to carry Sonnet (reset now after); HTTP `model-reco`, browser `models-reco` / `models-reco-mobile` and `_test_model_reco.mjs` wanted a suggestion on every case (145 now, the two Atelier cases had none); browser `models-view` / `models-mobile` / `models-reco-mobile` accept the 22nd tab (older counts kept). Atelier row of `docs/ANDROID-PARITY.md` renumbered 84 (83 is the activity row merged meanwhile).

## [0.229.2] - 2026-11-30

Chef's task t-fccd4b (2026-11-27), done on branch work/lane-integrate-front (680564c) and carried onto dev: 0.219.3 already merges a lane integration again on a moved integration branch (at most 10 times); when those attempts run out, the integration now goes in front at the main checkout's next free interval instead of giving up.

### Fixed
- (server) Lane integration: the last allowed attempt on a moving integration branch goes in front of lane 0. `takeLane0Front` (`scripts/lanes.mjs`) takes lane 0's turn lock at its next free interval (between two of its turns, at most the integration wait): while held, no lane 0 turn starts, so the head stays still under the release check and the task is integrated instead of pausing « branche d'intégration en mouvement constant ». Logged `lane_integration_front` (`held`, `waitedMs`); the lock is released at the end, and only our own lock is ever removed. The pause `retries` remains only when the head still moves (a process other than lane 0's turns committed) or when lane 0 left no free interval; its reason says which.

### Added
- (tests) `_test_lane_integration_moving.mjs`: case 4 (lane 0 commits at every check but respects its lock: integrated on the last attempt, in front, lock released), case 5 (lane 0 never frees its lock: pause `retries` saying so, foreign lock untouched); case 2 also checks the front was taken and released. Existing assertions unchanged. Requirement line in `docs/USER_REQUIREMENTS.md`.

## [0.229.1] - 2026-11-30

### Fixed
- (server) Removing a worktree never follows a junction (chef's urgent task of 2026-11-30). Removing two delivered worktrees whose `node_modules` was a junction to the dev's emptied `I:\Dev\orchestrateur-dev\node_modules` at 00:04Z: the 7 reds at the v0.228.0 tag (no test instance could load `express`, no capture could load `playwright-core`) and the first refusal of v0.229.0 came from there; restored by `npm ci`. On Windows, `git worktree remove` walks into junctions with or without `--force` (reproduced by the new test). New single path `scripts/worktree-remove.mjs`: `unlinkLinks` unlinks every junction or symbolic link of the folder without entering it, `removeWorktreeSafely` then lets git remove the worktree and leaves it in place when a link cannot be unlinked; CLI `node scripts/worktree-remove.mjs <worktree>` for removals by hand. Used by `dual-run.mjs` (its branches' `node_modules` junction), `clean-copy-check.mjs` `removeWorktree` and `release-check.mjs` `dropWorktree` (any link a suite left in the copy). Tests: `_test_worktree_remove.mjs`, and one case each in `_test_clean_copy_check.mjs`, `_test_release_check.mjs`, `_test_dual_model.mjs`.

## [0.229.0] - 2026-11-30

Task t-20261129T004436-b259b654 (cancel a detached verification, chef's proposal of 2026-11-29), done on branch lane/1/t-20261129T004436-b259b654 and carried onto dev by hand.

### Added
- (server) `node scripts/verify-job.mjs cancel <id> [--reason "…"]`, usable by the chef from production: an active detached verification ends with outcome `cancelled`, its reason, author and state traced (`cancel`), its runner and its command are killed (`killProvenTree`, bounded by the new `runnerSince`), and it is never relaunched d'office (`recoverInterrupted` and `relaunchDecision` ignore it; its background record closes quietly). The dashboard band shows « annulée » and the reason (also « refusée » for a refused job). Test: `_test_verify_jobs.mjs` section 5e.

## [0.228.0] - 2026-11-30

Task t-20261128T193742-e6d67de0 (resume of a paused run over another lane, chef's agreement on 3a416fc), done on branch lane/1/t-20261128T193742-e6d67de0 and carried onto dev by hand (its 0.225.0 merge had been left out; same resolution as then, the foreignTip guard of 0.218.2 kept).

### Changed
- (server) A paused pipeline run whose branch moved meanwhile (another lane delivered on the same copy) now resumes on top of the new commits when no file overlaps its undelivered work (`rebaseOnResume`, event `pipeline_head_rebased`). It is still refused, naming the files, on a shared file, undelivered own commits under the new ones, a diverged history or a pause from an older engine. Chef decision of 2026-11-27 (incident of run p-20261127T020847-d69c31); the backward-move guard of 0.185.3 and the automatic-commit acceptance of 0.185.4 are unchanged. Test: `_test_run_head_guard.mjs`.

## [0.227.6] - 2026-11-30

### Fixed
- (server) The shared test browser starts without extensions (`SHARED_BROWSER_ARGS`: `--disable-extensions`, `--disable-component-extensions-with-background-pages`, as Playwright's own launch). v0.227.3 was refused on `_test_browser_rule_own_repo.mjs`: Edge's component extensions started in the shared browser, and a service worker (`chrome-extension://nkeimhogjdpnpccoofpliimaahmaaome/thunk.js`) attached without a `browserContextId` made playwright-core throw, uncaught, inside `connectOverCDP` — a timing-dependent crash of the test process, not caused by the parallel long suites or the leaner selection (v0.227.4 green on the same suite). Test: `_test_browser_rule_own_repo.mjs` (no extension target in the shared browser for 6 s).

## [0.227.5] - 2026-11-30

### Fixed
- (server) One rollout at a time (chef's task of 2026-11-29): v0.227.2 was jumped twice (watcher at 20:53:07, `auto-release.mjs rollout --retry` at 20:53:24, which deleted the claim of the running attempt) and both prod-jumps shared `.regress/release/v0.227.2` ⇒ « non-régression périmée », refused. `acquireRolloutLock`: a single lock for the dev instance, whatever the tag (`logs/auto-release/rollout.lock`: pid, tag, date; taken over when its pid is dead or after 4 h). A second rollout abstains (`busy`, nothing deleted, not even by `--retry`; exit code 75 on the command line); a watcher whose release is ready waits for the running one (4 h at most, then an « abandoned » end notice). Test: `_test_auto_release.mjs` §4b. Merge of work/rollout-lock.

## [0.227.4] - 2026-11-29

### Changed
- (server) Fewer tests per pipeline step (user's question of 2026-11-28, « Pourquoi l'orchestrateur-dev en est à faire 141 tests ? »): with a base, a reader of the requirements register runs only when an added or removed register line names it (`ownRegistryReaders`), or when it declares reading the whole register (`// reads-output-of: docs/USER_REQUIREMENTS.md`, `declaredReaders` moved to `coverage-map.mjs`); without a base, all stay. The delivery gate keeps every reader. The step text gives the causes per changed file (`selectionCauses`) and « N cité(s) au registre des exigences », still with the count of suites beyond the targeted cap (0.227.2).
- (server) The coverage map is recorded suite by suite during the a-posteriori full run (an interrupted run extends it), suites missing or changed since their entry first; its age is always stated (`mapAgeText`). Changed import / re-export lines no longer link every importer of a file (`withoutImportLines`). Test: `_test_selection_own_registry.mjs`. Merge of work/selection-lean.

## [0.227.3] - 2026-11-29

### Changed
- (server) Shorter verifications (user's agreement of 2026-11-29, « oui », measured 47 → 22 min on orchestrateur-dev): the 16 long but isolated suites (own mkdtemp root, port 0, no repository root, no wall-clock assertion) leave `SERIAL_SUITES` for the parallel pool (`ISOLATED_HEAVY_SUITES`, median duration alone), with their own cap (`SUITE_TIMEOUT_MS`, 600 s for the six that lacked one); `runPool` starts the parallel suites longest first, results still in the original order. Time-sensitive suites and suites sharing a resource stay serial. `_test_parallel_suites.mjs` accepts a long suite with its own cap when it is either serial or a declared long isolated suite, and checks each declared suite is really isolated. Requirement of 2026-10-12 (« Puis fait E ») partly replaced in `docs/USER_REQUIREMENTS.md`. Merge of work/serial-suites.

## [0.227.2] - 2026-11-29

### Fixed
- (server) The targeted run always plays the own test of a changed file, whatever the cap of 15 covering suites (chef's decision after the refusal of v0.227.0: the android parity test, red at the tag, had been dropped by the cap during development). A suite is the own test of a file when it is named after it (`_test_<stem>.mjs`) or declares it in its header (`// owns: android/, docs/ANDROID-PARITY.md`); it runs with the reason « test propre de … », documents and out-of-scope files included, and is never capped nor dropped by the coverage-map refinement. `_test_android_parity.mjs` owns `android/` and the parity document. Test: `_test_own_tests.mjs`. `_test_targeted_regression.mjs` (0.73.2 rule « android/ outside the non-regression scope ») now accepts that own test beside the base for an Android change; the rest of the rule is unchanged (never the full run, no HTTP nor browser, explicit out-of-scope reason).
- (server) Browser check `todo-panel`: the page is loaded before the « panel absent from this code » test, so the check played alone (`--only-checks`) no longer ends NA on a blank page; a failed opening (key t, edge tab) now reports focus, remembered state and panel classes, to diagnose its red seen only in release copies since v0.226.2.
- (docs) Parity line 83 names app 1.17.0 (server 0.227.0).

## [0.227.1] - 2026-11-29

### Fixed
- (server) Rollout of v0.226.2 refused twice by prod-jump (« rapport fait sur un autre contenu (arbre 1ea0d146a2, attendu 36d69e1c8a) »): the tag recorded a gitlink (an agent worktree under the checkout) and the release copy computed its tree from an empty index (in a linked worktree `.git` is a file), which drops every gitlink. `worktreeTree` (delivery-gate) now starts from the checkout's real index (`git rev-parse --git-path index`), so the copy's tree is the tag's tree.
- (server) The automatic commit of `verify-job.mjs` refuses a nested git repository (`nestedRepos`, gitlink 160000) and names it, instead of recording it as 0.226.2 did.

## [0.227.0] - 2026-11-29

### Added
- (server) Everything that works is visible at first glance (user complaint 2026-11-26: « je dois voir tout ce qu'il se passe »). `scripts/live-activity.mjs` gathers, per musician, every live work: turns (main copy and lanes), detached verifications, recorded background processes, running pipelines (paused ones = « your decision »), and unrecorded long processes. `GET /api/activity[?project=]`.
- (server) `scripts/bg.mjs run --label … [--eta-min N] -- <command>`: a musician's long detached task (training, generation, long script) is recorded (kind `musician-task`, run by `bg-task.mjs` under the supervisor), shown with what / since when / progress (`bg.mjs progress`) / expected end, and its end is notified. The end-of-turn rule given to musicians now requires it (no bare `cmd /c` or WMI launch).
- (server) Safety net: a long process that outlives the turn it descends from, or that was started during a turn and names the musician's folder, and is not recorded, is shown « processus non inscrit » (process table read asynchronously every 60 s, memory in `logs/activity-watch.json`; nothing is killed).
- (dashboard) One indicator per card (`public/activity-core.js`): ● ACTIF / ◐ ACTIF EN FOND / ❓ TA DÉCISION / ○ au repos, colour + animation; a card with background work is never « au repos » and its line says what (« file retenue par la vérification X, N tâches »). Global view « Activité en cours » at the top and counter « N activités en cours » (0 = « tout est calme ») in the header.
- (android) Same indicator on each musician row of the Pilotage sheet (« En cours » counts background work) and the global counter in the header (`data/Activity.kt`, `ui/fleet/ActivityViews.kt`); app 1.17.0 (versionCode 47).
- (dashboard) The header counter fits the top bar on one line (count and dot, sentence in its tooltip); the « Activité en cours » panel opens on click above the page, never pushes the chef thread, closes with Escape; on a phone the counter is a ≥ 44 px target and the ⋮ menu stays reachable.

### Fixed
- (server) A step's targeted tests are bounded in lean mode (`targetedMax`, default 15; changed, failing, reader and dedicated tests always kept; the rest listed and left to the after-the-fact full run): a change of a few scripts selected 199 suites (~1 h 30) for a 30 min step, stopped at its deadline twice in two runs.
- (server) A suite stopped at its deadline with ordinary processes still running is diagnosed « suite trop longue » (`suite_timeout`), no longer « un processus lancé par les tests n'a jamais été fermé »: those were the tests still running. A held-open output or a browser left alive stays `lingering_process`.
- (test) `_test_pool_chef_dispatch.mjs` checks the end-of-turn rule's new detached launch (`bg.mjs run`, end notified to the addressee) instead of the former WMI + `notify.mjs` line; `_test_live_activity.mjs` now really runs the `bg-task.mjs` supervisor (command, log, exit code, ok / failed report) and renders the « Activité en cours » rows.
- (test) Browser check `activity-glance` opens its own desktop context: it runs in the mobile section, where the shared desktop page is already closed (« Target page, context or browser has been closed » at both tries).
- (server) The 0.226.2 commit had recorded the agent worktree `.claude/worktrees/activity` as a gitlink; it is removed and `.claude/worktrees/` is now ignored.

## [0.226.2] - 2026-11-29

Lane task t-20261128T155514-98ba983a (empty brown lines in the chef thread), merged on dev by a direct task after 0.226.1 (first prepared as 0.224.1, then 0.226.1, renumbered in the real order of the commits).

User question (2026-11-28): « A quoi correspondent ces lignes marron horizontales sur l'ui web de l'orchestrateur ? J'ai l'impression que ce sont des blocs qui manquent ».

### Fixed
- (server) Chef thread: the « Résultats reçus » baskets no longer collapse into empty brown lines. Once the thread overflowed, flex shrank every entry, and a basket (`overflow: hidden`, so a minimum height of 0) was crushed to its 2 px border: blocks seemed to be missing. Thread entries no longer shrink (`.cv-scroll > * { flex-shrink: 0 }`). Hidden service messages were not the cause: they already leave no node in the thread.
- (server) A chef message holding a list no longer starts with a large blank space: markdown bubbles were laid out in `pre-wrap`, which showed the newlines between `<p>`, `<ul>` and `<li>` as blank lines. Rendered markdown now uses `white-space: normal` (code blocks keep `pre`).

### Added
- (docs) Network: the dashboard is also published over HTTPS on the tailnet, `tailscale serve --bg --https=8445 http://127.0.0.1:7777` (persistent, tailnet only, no portproxy), so the browser grants the microphone on a phone (secure context); noted in `docs/claude/server-runtime.md` with the ports already served for other projects. `docs/claude/dashboard.md` no longer says the `*.ts.net` URL is never the orchestrator.
- (tests) Browser check `chef-thread-no-flat-lines`: an overflowing thread with baskets, chef replies and hidden service messages has no entry under 16 px, no basket lower than its title line, no trace of the service messages, and less than 12 px between a chef message's introduction and its list. Requirement line in `docs/USER_REQUIREMENTS.md`.

## [0.226.1] - 2026-11-29

Chef decision (2026-11-29): a process setting, delivered before the queued fixes because the 30 min limit stopped two runs of the main checkout today.

### Changed
- (pipeline) orchestrateur-dev test timeout raised from 30 to 120 min (`testTimeoutMin` of its `.orchestrateur/pipeline.json`, the engine ceiling). Runs p-20261129T004416-548186 and p-20261129T095812-45b163 stopped at their vert step on the 30 min limit: a change touching the engine or `dispatch.mjs` selects 147 to 218 suites, about 70 to 105 min measured in `.regress/history.ndjson`. The engine default (10 min) of every other project is unchanged. The usual targeted run stays under 30 min (longest of 107 since 2026-11-22: 27 min).
- (tests) `_test_dev_instance_pipelines.mjs` expects 120, checks the engine accepts it and that a project without the setting keeps 10 min. `docs/claude/dev-prod.md` gives the value and its reason.

## [0.226.0] - 2026-11-29

Task t-20261128T230552-a44d43ae (usage gauges, user request 2026-11-28), done in lane 1 and merged on dev by hand after 0.225.0. Its fix of `_test_targeted_regression.mjs` (cap section with `refine: null`) was already on dev through 0.224.0, identical: nothing to reconcile.

### Added
- (server) Usage gauges in the dashboard topbar (user request 2026-11-28): for Claude and OpenAI (codex), two tiny gauges without text, the 5-hour window and the week, green / orange / red from 70 % and 90 %, with a thin mark of the time elapsed in the window. The figures (% and reset time) show on hover (title) or on touch/click (a small detail box). A window with no reading, or reset since the last reading, is drawn as a dashed outline and written « inconnu », never guessed. Two variants: bars (default, the most compact, about 33×23 px) and rings, switched from the detail box (`localStorage` `usageMeter.variant`, or `?jauge=anneaux`).
- (server) `GET /api/usage-meter` (`scripts/usage-meter.mjs`): files already on disk only, no model call. Claude from `logs/claude-usage.json` (the CLI's `rate_limit_event`); codex from the tail of its newest rollout files (`<CODEX_HOME>/sessions/…`, `rate_limits.primary|secondary`), cached on size and mtime. `ORCH_USAGE_CODEX_HOME` overrides the folder (the regression sandbox points it at an empty one).
- (tests) `_test_usage_meter.mjs` (recording, thresholds, unknown, codex formats, drawing, browser: colours at the thresholds, « inconnu », hover and touch detail, both variants) and the HTTP check `usage-meter` of `regression.mjs`.

### Changed
- (server) `usage-budget.mjs` `recordUsage` also keeps the weekly window (`sevenDay`) of the CLI's `rate_limit_event`, including a rejected `seven_day` limit; a reading without it keeps the last known week. The 5-hour figure used by the budget lever is unchanged.

## [0.225.0] - 2026-11-29

Task t-20261128T215549-05baa9a2 (chef's wakes: merged duplicates, digest; user agreement 2026-11-28), done in lane 1 and merged on dev by hand alongside the stable failure codes of 0.224.0 (both behaviours kept in `verifyClosure`).

### Added
- (server) Fewer useless wakes of the chef (user decision 2026-11-28): one event (turn, verification, release) makes ONE item of the wake batch — a musician's report and the end of its turn, « FIN DE PROCESSUS » and « VÉRIFICATION TERMINÉE » of one verification, a pipeline run's end notice and its turn result are merged (`scripts/chef-wake-triage.mjs`). A notice of an event already reported by a fired wake, and not more severe, goes to the digest instead of waking again.
- (server) Digest without a wake for what calls for no decision: green verification the chef does not follow up, green full run after the fact, successful production release (folded into one line keeping the final served version), regression alert already handled by a musician in a turn. Delivered with the next useful wake, or alone at most once an hour; persisted, never lost.
- `scripts/chef-wake-stats.mjs`: the chef's wakes per day (before/after), merged duplicates and digest entries, from `chef.pool-log.ndjson` and `chef.wake-log.ndjson`.

### Changed
- (server) The end notice of a paused run wakes the chef as a pause (`ask_chef`), an abandoned or stopped one as done — no longer as a failure.
- `notify.mjs` sends the sending turn id; `verify-job --wake chef` names its verification (`event`).

## [0.224.0] - 2026-11-29

Item 0 of run p-20261128T125647-4de969 (stable failure codes, user decision 2026-11-26 « 1 et 2 »), with the corrections of its review. The run ended « done » after its split without committing this work; delivered here by a direct task. Its seven other items stay as a separate queued task.

### Added
- (server) Stable failure codes: one registry `scripts/failure-codes.json` (code, cause in one sentence, remedy, who decides), read by `scripts/failure-codes.mjs`, documented in `docs/claude/failure-codes.md`. An engine pause starts with its code and remedy and logs `system/pipeline_failure_code`; an unknown cause keeps its pause unchanged.
- (server) `TEMP_DIR_BUSY`: a suite that is red only because Windows refused to remove a temporary folder is run again once, without a pause (`auto: true`); still busy, the pause starts with the code. `LIMIT_REACHED` is logged and heads the limit-hold message; the delivery gate says `TESTLIST_STALE` when it regenerates `docs/TESTS.md`.
- (server) verify-job end notices and closures carry the job's code (`jobCode`); a lane non-integration notice starts with the code of its reason.
- (tests) `_test_failure_codes.mjs` (registry, real dispatch + engine + fake claude: automatic remedy without a pause, persistent cause pauses with its code, unknown cause unchanged; review cases below).

### Fixed
- (server) Review of item 0: `TEMP_DIR_BUSY` is no longer recognised when another failure shows beside the busy-folder line (`AssertionError`, `ERR_ASSERTION`, a `✗` line), so a real red is never retried nor hidden. A verify-job refused because a paused run holds the main copy is `PAUSED_RUN_FILES` (wait for the run), no longer `DIRTY_MAIN_COPY` (« commit these changes »). A verify-job in error is `VERIFY_INTERRUPTED` or `VERIFY_LAUNCH_FAILED`, no longer the pipeline's `RUN_INTERRUPTED`.
- (tests) `_test_targeted_regression.mjs`: the cap section passes `refine: null`, so the machine's coverage map (written a posteriori) no longer turns it red with its own drop reason.
- (server) Lane integration: the requirements row of a lane task, whose version cell says « à l'intégration » (a lane cannot know its version), now receives the version the integrator assigns (`fillRequirementVersions`, called by `applyFragments`; only a last cell naming the integration without X.Y.Z is rewritten). Every lane integration was red on `_test_user_requirements.mjs` (« version de livraison renseignée pour chaque demande »), together with the `_test_targeted_regression.mjs` red above: the two KO the chef found identical in unrelated lane-1 verifications (2026-11-28). The lane rule now names that placeholder.

## [0.223.2] - 2026-11-28

Changelog entry of run p-20261127T085653-7aa0d6 (private names and accented letters). Its commits (38c66d8 … cd3ff7a) have shipped since 0.219.0, but that release carried no entry for them: the run could not deliver, 0.218.2 being already taken by another release.

### Fixed
- (tests) The check for private project names in the public requirements register (`_test_user_requirements.mjs`) no longer reads an accented letter as a word boundary: with the ASCII-only `\b`, « réveille » was read as « r » + a private name, a false alarm that blocked two deliveries on 2026-11-26. The detection now lives in `scripts/private-names.mjs` (`leakedNames`): any Unicode letter (`\p{L}`, `u` flag), combining mark, digit or `_` continues a word; an isolated private name is still refused. In the code since 0.219.0.
- (docs) `docs/USER_REQUIREMENTS.md`: the row of this request cited 0.218.3, a version that never existed; it now cites 0.219.0, the first release holding the fix.

### Added
- (tests) `_test_user_requirements.mjs`: « réveille » accepted and the isolated name refused; also the decomposed (NFD) accent accepted, the name refused in any case, a digit or `_` glued to the name accepted, a name holding regex special characters searched literally, and the register row of this request carrying « [projet] » instead of the private name. The NFD, case, digit or `_` and special-character behaviours were already ensured by the existing code: their tests serve as documentation.

## [0.223.1] - 2026-11-28

Direct task of the chef (2026-11-28): the rollout of v0.222.2 was refused (b-20261128T104455-c27d4d) on three red suites of the tag. Replayed on a clean copy of the tag with the machine idle: all three fail the same way every time, so the load of that morning was not the cause.

### Fixed

- (tests) `_test_queue_api.mjs` crashed (`ReferenceError: overtakerIndex is not defined`): 0.222.1 placed `overtakerIndex` just above `drainQueue` in `server.js`, outside the block the suite loads. The suite now loads the real block from `overtakerIndex` and passes the real `LaneCapacity.nextRunnable`; every assertion kept.
- (tests) `_test_no_window.mjs` was red because `_test_failed_suite_output.mjs` (0.222.0, leftover-process case) starts real child processes and mentions `child_process` without loading `scripts/no-window.cjs`; it loads it now.
- (tests) The third red suite, `_test_chef_callback_chain.mjs`, was already fixed in 0.223.0.

Direct task of the chef (2026-11-28), after the user's question « avec ce qui est déjà dans la queue et va passer en prod, ça n'arrivera plus n'est-ce pas ? » about the refusal of v0.222.0 (`_test_parallel_suites.mjs` stale since the new report format, not seen before the production check). Cause replayed: the 0.222.0 change selected 139 covering suites and the cap of 15 dropped this one during the delivery run.

### Added

- (server) Readers of a module (`regression-targets.mjs`, `readerLinks`): a suite that names a changed code file and whose check lines (`.test(`, `.includes(`, …) contain a 30-character fragment of a changed line of it, or that declares `// reads-output-of: <module>` in its header, is selected as a reader of that module — never capped, never dropped by the coverage-map refinement. `_test_parallel_suites.mjs` declares `reads-output-of: scripts/regression.mjs`.
- (server) Stale-test review before the delivery verification of a direct task (`scripts/delivery-stale-review.mjs`, `verify-job.mjs --commit` on the main checkout): the same step as the pipelines (case `dev.relecture-tests`, Sonnet when empty, shared instructions `REVIEW_ROLE` / `REVIEW_JSON` of `stale-tests.mjs`), read-only (claude CLI isolated, Read/Grep/Glob only, prompt through stdin), then the program's trial of the listed tests and the readers. A red trial makes the verification red at once (command not run, nothing committed, the wake names the tests); a review that cannot be made is said and never blocks. Summary at the head of the output, `staleReview` in the job.
- (server) Suite `_test_reader_tests.mjs`: replays the exact scenario — report format changed, reader never attached by hand — and checks it is red before production (release selection `--no-full --no-cap` plays the reader, the reader fails; with the reuse of earlier verifications, once `verified-reuse.mjs` is integrated, its green result on the old content is never reused), plus the selection, the delivery review and its read-only call.

### Fixed

- (tests) `_test_chef_callback_chain.mjs` was red since the end notices of a busy musician wait in `pending-notices.mjs` (2026-11-27): its wake stub now leaves the notice there exactly like `verify-job.mjs` does; every assertion kept.

## [0.222.2] - 2026-11-28

Direct task of the chef (2026-11-28): the rollout of v0.222.0 was refused (b-20261128T080645-7356c3) on one red suite of the tag.

### Fixed

- (server) `_test_parallel_suites.mjs` checks the report entry of a suite in its 0.222.0 shape: same detail and same `output` field as before, `null` when there is neither a saved output nor a process left open, plus the per-suite `leftovers` field. It still expected the pre-0.222.0 form and made the tag red.

## [0.222.1] - 2026-11-28

Direct task of the chef (2026-11-28): five defects found on 2026-11-27, one commit each.

### Fixed

- (server) A verification launched from a lane turn (`ORCH_TURN_LANE` ≥ 1) without `--cwd` targets that lane's folder (`turnLaneDir`), never the main copy; another folder from that turn is refused (64). Two lane-1 verifications (v-20261127T070518-704697, v-20261127T161054-00a6da) had tested lane 0's work.
- (server) A verification of the main checkout while its latest pipeline run is paused there with uncommitted files is refused with that reason, at launch (75) and when the command really starts (outcome `refused`: nothing run, nothing committed). The deliberately red test of p-20261127T160005-692c51 had made 0.219.5 red.
- (server) A detached verification whose runner dies without a verdict (restart, kill) is relaunched d'office, same id, at most twice (`recoverInterrupted`): by bg-run.mjs at its exit without a report, and by the safety net of the sweep worker for a dead supervisor (`KINDS[…].recover`, `loadRecover`). The old record closes quietly. The prod restart of 08:15 had killed v-20261127T072114-1909ed.
- (server) An end notice for a busy musician is never queued behind its tasks: it waits in `scripts/pending-notices.mjs` (`logs/pending-notices/`, sole writer) and the next turn of the main session receives it at the end of its prompt; the server starts a wake turn (`--pending-notices-only`, never `--queue-if-busy`) only while that session is free, and that turn runs nothing when the notice was already taken or a turn is in progress.
- (server) A queue head waiting for a busy lane (or held) no longer holds an entry that imposes nothing: the first such entry a free lane can take starts at once (`nextRunnable`, `canOvertake`); an interrupted lane task drains the queue too. q-1795783626432-79ca had waited behind a `--lane 0` head with lane 1 free.

## [0.222.0] - 2026-11-28

### Changed

- (server, android) Service messages are no longer shown in the user's thread (user, 2026-11-26: « Je ne veux pas voir les messages de service. Il faut ne pas afficher les messages qui ne m'apportent aucune information, ou qui n'ont pas besoin de moi »). A chef turn opened by an internal message ([ALERTE], [CALLBACK_WAKE], [NEEDS_CHEF_INPUT_FROM:…], [RÉCAP REGISTRE], pause notices) is folded with its reply, unless the reply starts with [POUR_UTILISATEUR] (mark removed) or asks NEEDS_USER_INPUT; process cards saying no decision of the user is expected are folded too. Nothing is deleted: `GET /api/conductor-chat` serves them flagged `service: true` (one rule, `TurnCore.isServiceMessage`), the dashboard keeps them behind a « messages de service » toggle folded by default, the logs are intact. App 1.16.0 (versionCode 46) applies the same rule.

### Added

- The non-regression report keeps, suite by suite, the processes a suite left open at its end (closed by test-process.mjs): `leftovers` field and a « processus laissés ouverts à sa fin » line, so a run stopped on « processus restés ouverts » names its suite.

## [0.221.1] - 2026-11-28

User decision (2026-11-24), « ok » to the chef's proposal: « Reprendre automatiquement à la levée de la limite les tâches des couloirs, comme celles de la copie principale, au lieu de les clore « sans intégration ». »

### Fixed

- (server) A lane run paused by a usage limit stays in the retry registry while its turn is still closing, and is relaunched at the lift like a run of the main checkout. The engine saves the run « paused » before `dispatch.mjs` marks the lane « input »; a sweep passing in between (the 60 s server sweep, or the end of another turn stopped by the same limit) saw a lane task still « running » and dropped the run for good. `scripts/infra-retry.mjs` now keeps it for a later sweep, without relaunching it, as long as a live turn holds that same task.

### Changed

- (server) New suite `_test_lane_limit_resume.mjs` (mapped in `scripts/regression-perimeters.json`, listed in `docs/TESTS.md`), requirement line in `docs/USER_REQUIREMENTS.md`, and the lane case described in `docs/claude/pipelines-pauses.md`.

Behaviours the existing code ALREADY provided; the added tests only document them:

- While the lane's turn is alive and holds the same task, the run is not relaunched, even if the limit is already lifted (it stays registered, no refused relaunch) (commit 3874507, `scripts/infra-retry.mjs`).
- A lane task paused by the limit ends its turn « waiting » in its lane: neither « failed » nor « ended without integration » (commit cfd70bf, `scripts/dispatch.mjs`, `scripts/lanes.mjs`).
- A lane really released (no task file, another task, or a dead turn that did not close it) still has its run removed from the registry (commits 508730b and 3874507).
- A manual close of a run whose lane is still held by its turn does not close it and points to « abandonner » with `--lane` (code 64) (commits 508730b and 3874507, `scripts/close-run.mjs`).
- The user's request of 2026-11-24 is traced in the requirements register with the test that protects it (commit 3874507).

## [0.221.0] - 2026-11-28

User request (2026-11-26), resumed as a direct task of the chef after the closed run p-20261127T202942-c5813c: « la vérification a lancé 27 navigateurs au lieu d'un seul par suite. => est-ce que c'est corrigé ? est-ce que les navigateurs sont fermés ? » The closing already worked; the count did not. Measured on the same selection (`_test_browser_rule`, `_test_headless_browser_guard`, `_test_design`, `_test_interface`, each through test-process.mjs under one verification command): before, 3 browsers counted by the verification (rule broken, warning only) plus 1 each for `_test_design` and `_test_interface` and 5 for `_test_headless_browser_guard`; after, 0 for the verification (rule enforced), 0 own browser for `_test_design` and `_test_interface` (they use the shared one), 5 for `_test_headless_browser_guard`, exempt and said.

### Added

- (server) This repository obeys the browser rule and enforces it: `.orchestrateur/pipeline.json` declares `"browser": {"shared": true, "enforce": true}`, so a verification of orchestrateur-dev gets ONE shared headless browser and turns red if it launches more.
- (server) `launchHeadless` (scripts/headless-browser.mjs) connects to the shared browser (`ORCH_BROWSER_CDP`) when one is provided instead of launching its own; its `close()` closes only the contexts and pages this session created (over CDP `browser.contexts()` also lists the other suites' ones) and disconnects. An explicit `executablePath`, or an unreachable shared browser, still launches (and is counted).
- (server) `regression.mjs` started without an enclosing test command starts one shared browser for the whole run (`startRunBrowser`, scripts/browser-rule.mjs), inherited by its suites, the test instance and the browser stage, closed at exit.
- (server) Run-time exemption, never silent: a test command `node <file>.mjs` whose file carries a comment LINE `// browser-rule: exempt <reason>` (`exemptionOf`) gets no shared browser (not even a parent's), is never made red by the rule, and its reason is written at the top of its output and in the ledger (`exempt`). One suite of this repository cannot comply and is exempt: `_test_headless_browser_guard.mjs`, which tests the launcher itself (5 real browsers, owners killed on purpose).

### Fixed

- (server) Nested test commands: each level now passes up what it counted, what its inner commands passed to it, and its own shared browser. With three levels (verification → suite → a test project's own command, e.g. `tests/two.test.mjs` of `_test_browser_rule.mjs`), the verification used to count the innermost browsers again.

## [0.220.0] - 2026-11-27

### Added

- (server) Stale tests are handled before the verification, in every Development run, enforced by the code (no switch). User decision 2026-11-26 (« oui »), on their own idea: « une première vérification avec IA (relecture du code et des tests) pour repérer les tests qui ne sont plus valides, puis quelques tests sans IA pour vérifier que l'IA n'a rien oublié. Puis correction des tests incriminés, ou suppression. Puis lancement des tests eux-même. » Re-applies the set-aside work of the closed run p-20261127T020847-d69c31 (branch wip-stale-tests, c7d912d). Right after 4b (`vert` / `rouge-vert`), when existing untouched tests import or name a modified file, or a new code file is covered by no test (`scripts/stale-tests.mjs`, `staleScope`), three steps are inserted: `relecture-tests` (AI review, read-only, new case `dev.relecture-tests` on the Models page, Sonnet when empty; `relecture-tests.json` lists the tests probably invalidated with the reason), `essai-tests` (the program, no AI, runs the listed tests, those directly exercising the modified code and those left red) and `corriger-tests` (ONE correction pass fed with both lists, test files only, skipped when both are empty; a deleted test needs its justification, named again in the CHANGELOG entry — in a lane, in its fragment). A red 4a/4b is accepted only when every failure comes from one of those dependent tests. Guard: a test cited in `docs/USER_REQUIREMENTS.md` (read as it was at the run's start) deleted or weakened (fewer assertions or cases, case disabled) pauses the run for the user (« autoriser »); nothing is delivered. Restart needed for the Models page to show the case (the engine is active at once). Test `_test_stale_tests.mjs`.

### Fixed

- (server) Review finding of the run: in a lane, the justification of a deleted test was checked nowhere (the CHANGELOG check was skipped for lanes); it is now checked in the lane's `changelog.d/` fragment, and the Livrer prompt of a lane says so. The other finding (verify-job regenerating `docs/TESTS.md` for a job without `--commit`) was already fixed on dev.

## [0.219.5] - 2026-11-27

Chef's task, 2026-11-27: the automatic production jump of v0.219.3 was refused (`suite:_test_turn_survival.mjs` red on the tag, green in every earlier release check). Cause found, no test weakened.

### Fixed

- (tests) The test instance (`serverEnv`, scripts/_regression_sandbox.mjs) no longer inherits `ORCH_TURN_ID`, `ORCH_TURN_CALLBACK` and `ORCH_TURN_LANE` from the turn that launches the run. Since 0.219.0 notify.mjs sends the awaited callback and lane, and they decide whether a report wakes the chef (scripts/report-wake.mjs): run from a turn awaited by the chef (targeted run of a delivery), the sandbox report was « awaited » and woke nobody; run by the release check (detached, no turn), it woke the chef, whose wake prompt repeats the report text, and the suite counted that as the report « delivered twice ». Same content, two results depending on who launched it.
- (tests) `_test_turn_survival.mjs` §5 now tells the report apart from the chef's wake that carries it: the report is written once (source = the musician), and the chef is woken with it once, never again after one more restart (new check).

## [0.219.4] - 2026-11-27

### Fixed

- (server) A test run cut at its deadline while the test command itself was still running is no longer taken for « processes left open ». Run p-20261127T131756-bcc958 paused its delivery on « cmd.exe ×1, node.exe ×4, git.exe ×1 left open » and asked to fix the closing of a test, but those processes were the 126-suite check in progress, stopped at 30 min; no suite leaked anything (`_test_lane_pipeline.mjs`, the one running at the deadline, ends alone in 71 s with nothing left). The leftover that is the command itself is now flagged `command: true` (`describeLeftovers`, scripts/test-process.mjs); `cutAtDeadline(t)` (timeout + command still alive + no browser) makes the output say « délai atteint, commande de tests encore en cours », `suiteFailWhy` no longer speaks of processes left open, and `diagnosePause` gives `suite_timeout` with the running processes as evidence, never `lingering_process` / « corriger la fermeture ». A browser among the leftovers, or an output held open after the command ended, stay `lingering_process`. Suite `_test_test_process.mjs`.
- (server) Changelog completed for the work of run p-20261127T131756-bcc958 (incident p-20261126T163446-63934b: forced stop during `git worktree add`), shipped in code with 0.219.3 without its entry: `removeWorktree` (scripts/clean-copy-check.mjs) also removes a locked worktree entry (« initializing », folder present or not) and logs any failure to unlock, remove or prune; a code 70 without any test command run is an unusable attempt (infrastructure), neither red nor green, keeps the project's last green full run, and the project is not retried for 60 min (nothing is launched for it meanwhile); one worktree path per attempt (`wt-<id>`), cleaned by the parent when the attempt was killed, and the orphan cleanup only removes attempt worktrees under the project's attempts folder (`removeOrphanWorktrees`). Suite `_test_orphan_worktree.mjs`.

## [0.219.3] - 2026-11-27

### Fixed

- (server) A pipeline run no longer takes a lane release out of the branch history. Run p-20261127T085653-7aa0d6, working in the main checkout of orchestrateur-dev, folded back to its base (soft reset) over the lane release v0.218.2 (c6e30ba) fast-forwarded into dev meanwhile, and recommitted its content as its own (38c66d8): production, on c6e30ba, could no longer fast-forward and every later release was refused. `safeSoftReset` (scripts/run-head-guard.mjs) now stops the fold on the newest commit another ref holds (lane branch, tag, remote branch; `foreignTip` / `foreignCommits`, refs passed through stdin); a refused step attempt (`restoreFiles` of the engine) keeps the content such a commit brought instead of putting back the pre-release files. Suite `_test_fold_keeps_lane_history.mjs`.
- (history) c6e30ba (v0.218.2) merged back into the history with the `ours` strategy, tree unchanged, so production can fast-forward again.

### Fixed

- (server) A lane integration no longer gives up because the integration branch moves. When dev advanced during the integration (lane 0 committing during a long release check, so the fast-forward is refused), `finishTask` (scripts/lanes.mjs) merges again on the new head and reruns its release check, after lane 0's running turn has ended, up to `integrateMaxMoves()` times (10, `ORCH_LANE_INTEGRATE_MAX_MOVES`); only then the « retries » pause, which names the limit. Waits for a dirty main checkout keep their own count of 3. Seen on 2026-11-27: task t-20261127T125645-f29edd61, the merge production needed, paused after three attempts. Suite `_test_lane_integration_moving.mjs`.

## [0.219.2] - 2026-11-27

Chef's task, 2026-11-27: the automatic production jump of v0.218.1 was refused (two reds on the tag). Both causes fixed, no test weakened.

### Fixed
- (server) A version commit always records the list of its own tests: the `pre-commit` hook (`delivery-gate.mjs`) regenerates `docs/TESTS.md` from exactly the staged content (`test-catalog.mjs` `syncStagedTestList`: the index is exported into a throw-away repository, so an unstaged or untracked file never enters the list) and adds it to the commit, whatever the delivery path (verify-job `--commit`, the engine's Livrer, a lane integration, a manual commit). The report of the content as tested still counts when the only change since is that list. The production check keeps verifying the tag as it is (nothing on its path regenerates the list). Cause of the refusal: the tag's list predated a rewritten line of the requirements register, and the delivery's targeted run did not select `_test_test_catalog.mjs`. Test `_test_test_catalog.mjs` §10.
- (server) Permission rules dialog: closed (Échap, ✕) while a revoke was on its way, it reopened at the answer, over the page — the 🔐 card's « Autoriser une fois » could no longer be clicked (`navigateur:permission-card` red twice on the v0.218.1 tag, first error « clic … Timeout »). A late answer now only refreshes a list still open. The browser check reproduces the race (revoke held, Échap, answer released: the list stays closed); its cleanup also waits until the page has dropped the cards it decided, so a replay never reads the previous attempt's card (« carte incomplète » on the second try).
- (tests) `regression.mjs --only-checks` with browser checks only (`navigateur:<id>`) no longer skips the test instance, hence the browser stage, silently (0 OK · 0 KO, « AUTORISÉE »): the instance starts as soon as the browser stage is asked, and a check asked by `--only-checks` that never ran counts KO. Found replaying the v0.218.1 refusal. Test `_test_targeted_regression.mjs`.

## [0.219.1] - 2026-11-27

### Fixed

- (server) An ordinary delivery no longer runs the whole suite because of the upkeep files every
  delivery writes (package.json, CHANGELOG.md, docs/USER_REQUIREMENTS.md, docs): a test counts as
  their reader only when it really opens the project's file (`readsProjectFile`), never when it
  writes, reads or configures a file of that name in its own temporary project, lists it or quotes
  it. On this repository 127 of 272 suites were counted as readers (whole zone at the targeted
  steps, ~115 suites at the final-tree check); 15 real readers remain. User report 2026-11-27:
  « orchestrateur-dev est reparti sur une non regression de 115 points ».

## [0.219.0] - 2026-11-27

User complaint, 2026-11-27, verbatim: « Tu ne me l'as pas dit donc j'attendais. Il faut corriger ce problème de communication ». A lane 1 task ended its turn at 09:41 with steps for the user to do; the chef was woken only at the end of the lane's integration (release check, still running 20 min later), and the musician's report went through notify.mjs, which wakes nobody.

### Added
- (server) The end of a lane TURN wakes the chef at once: `dispatch.mjs` writes `system/lane_turn_end` (`lanes.mjs` `laneTurnEndMarker`: the turn's report, the awaited callback, the lane) in the main log BEFORE the integration starts, and the server turns it into a wake of the chef awaiting the task (`scripts/report-wake.mjs` `laneTurnWakeItem`). The integration keeps its own, separate end notice. Restart needed (server.js). Test `_test_report_wake.mjs`.
- (server) A report a musician sends to the chef with notify.mjs wakes the chef (`deliverNotify`, so `/api/notify` and the spool), unless the end of the sending turn will: an awaited lane turn, or an awaited main-copy turn that asks the user nothing. notify.mjs now passes the turn's callback and lane (`ORCH_TURN_CALLBACK`, new `ORCH_TURN_LANE`). A detached process and `verify-job --wake chef` therefore wake the chef too; system notices never do.
- (server) A report that expects something of the user is flagged to the chef: `NEEDS_USER_INPUT:` or a new sentinel line `ACTION_UTILISATEUR: <step>` (announced in the callback instruction of every awaited turn; never guessed from the words). The wake says « ⚠ ACTION ATTENDUE DE L'UTILISATEUR — dis-le-lui explicitement ».

## [0.218.2] - 2026-11-27

### Fixed
- (rog) `docs/rog/setup-rog.ps1` no longer cuts an SSH access that existed before it: its `ListenAddress <Tailscale IP>:22` had made the user's `Port 4977` ineffective and `AllowUsers orchestrateur` refused the `sshtmp` account (incident 2026-11-27, setup of 2026-11-11). Every `Port N` already in `sshd_config` is now kept (its own `ListenAddress` on the Tailscale address, firewall rule from 100.64.0.0/10 only); new `-KeepPort` / `-KeepUser` options keep a port or an account, recorded in `state.json` so a re-run keeps them (`-ResetKeep` forgets them). The tunnel limits stay in `Match User orchestrateur` only; no password is enabled. The final check shows each expected listen (OK / MANQUE), the allowed accounts, and the accounts holding an SSH key that sshd now refuses.
- (rog) A re-run of `setup-rog.ps1` no longer adds a blank line to `sshd_config` each time.

### Changed
- (docs) `docs/rog/MODE-EMPLOI.md`: new section « Garder un SSH existant », with the exact steps to restore `sshtmp` on rog.

## [0.218.1] - 2026-11-27

Two parts. (1) Chef's urgent task, 2026-11-27: production stayed on 0.212.0 for 12 h, the automatic jumps of v0.216.0, v0.217.0, v0.217.1 and v0.217.2 were all refused by the targeted run on the tag and nobody noticed (the refusal only went through notify.mjs); v0.218.0 then went through on its own at 08:15 UTC. The red items of those refusals are fixed below without weakening any test; a refusal now wakes the chef, and the dashboard shows a production more than 6 h behind dev. (2) The set-aside work of the abandoned run p-20261127T020847-d69c31, re-applied: it resumes the abandoned run p-20261126T050519-84ec95. User, 2026-11-26: « je vois beaucoup de ce genre de messages : Le test échouait parce que la liste des tests n'avait pas été mise à jour avec la nouvelle suite — il faut faire en sorte que ça n'arrive plus, ça fait perdre du temps pour rien, pas en enlevant le test, mais en renforçant le code ou le pipeline », then « pas besoin de rajouter un test, manifestement il y en a déjà un ». The existing check (`_test_test_catalog.mjs`) stays as it is; no test added.

### Added
- (server) Production behind its dev instance by more than 6 h is shown: a system banner « ⚠ prod en retard de N h sur la dev — K releases pas en service (de vA à vB) » (`scripts/prod-lag.mjs`: age of the oldest release tag of the dev branch that production's HEAD does not contain; the production server finds its dev instance among the project folders, two git calls every 5 min, never per request). Field `prodLag` in `/api/pupitre` and `/api/version`. Restart needed (server.js). Test `_test_prod_lag.mjs`, HTTP `prod-lag`.
- (server) `regression.mjs --only-checks http:<id>,navigateur:<id>`: replays only the given HTTP / browser checks (mode « partial », no suite), to replay the red walks of a refused release.

### Changed
- (server) A refused automatic jump WAKES the chef: `auto-release.mjs rollout` records and closes at once an end notice « refusé » in the register of background processes of the serving orchestrator (`defaultWake`, key `release-refused:<tag>`, the whole refusal text in the details), whose server delivers it: a card in the user's thread and a CALLBACK_WAKE of the chef. Same for the watcher and for `rollout --retry` by hand; the watcher's own closure stays quiet then (one wake per refusal). notify.mjs is now only the fallback when the register cannot be written. `_test_auto_release.mjs` section 3b.

### Fixed
- (tests) `_test_review_doc_nonblocking.mjs` crashed in 1 s (v0.217.1 and v0.217.2 refused): its throw-away copy of the engine did not rewrite the bare side-effect import `import './no-window.cjs'`, so the copy could not load. Bare imports are rewritten too; the assertions are unchanged.
- (tests) HTTP checks `auto-answer` and `auto-answer-presence` (red twice, v0.217.2 refused): the replay of a failed check (0.211.0) reused the same `toolUseId`, so the 2nd attempt got the 1st attempt's decision back (« status decided ») and could never pass; each attempt now has its own ids. The idle threshold of the check goes from 3 s to 12 s: on the loaded release machine one gesture served 2 s late made the « active » user idle. Same assertions: active ⇒ nothing, reader ⇒ nothing, idle ⇒ decided by claude-opus-5-5, backlog never answered.
- (tests) HTTP check `terminal-routing` (red twice, v0.217.2 refused): waits sized for a loaded machine (classifier answer 8 s → 30 s, terminal start 15 s → 45 s); the assertions are unchanged.
- (tests) Browser check `permission-card` (red twice in v0.217.1, unstable in v0.217.2): the replay starts with no pending request (the 1st attempt left its 2nd card « Bash npm install… » pending, read by the replay as « carte incomplète »), and the countdown gets 10 s instead of 4 s to move.
- (tests) `_test_test_catalog.mjs` (v0.217.1 refused: list of tests not up to date): fixed by the regeneration of the list below.
- (server) The list of tests (`docs/TESTS.md`, when the project has one) is regenerated by the code BEFORE the checks that read it, and goes into the delivery commit: `verify-job.mjs` regenerates it, for a job with `--commit` only (a job without it never writes into the copy), before the command runs and before the content fingerprint is taken (its `git add -A` commits it); the pipeline engine regenerates it before each item commit (`deliverGroup`, `batchCommit`) and before a Livrer step done by the model (its `git add -A` carries it). The program's Livrer (`deliverRelease`, 0.209.1) and the lane integration (before the release check, 0.181.0) already did it. Test roots stay untouched (`refreshTestList`).
- (server) `_test_pipeline_gates.mjs` closes everything a dispatch it starts launched: at the 240 s timeout of a dispatch the proven process tree is killed (`killProvenTree`), not dispatch.mjs alone, and when the suite ends (failure, exception included) every dispatch still running is closed with its tree and the temporary root removed. The two attempts of p-20261126T050519-84ec95 stopped at the 30 min limit with this suite's dispatch.mjs, its test runner and a process listing still running (cmd.exe ×1, node.exe ×5, powershell.exe ×1).

## [0.218.0] - 2026-11-27

### Changed
- (server) `CLAUDE.md` is now a short core loaded by every turn (fleet rules, hard rules,
  question protocol, stack, invariants, conventions, a summary of the every-turn rules and
  mandatory passages, do-nots) plus an index of 17 pages under `docs/claude/`, read on
  demand (user decision 2026-11-26, « 1 et 2 »). The 137 former sections were moved
  verbatim, in their original language. Size: 358 877 → ~24 700 characters (≈ 89 700 →
  ≈ 6 200 estimated tokens); measured input of the first model call of a turn (Haiku,
  same flags as a musician turn): 195 416 → 39 028 tokens.
- (server) `test-catalog.mjs` reads `CLAUDE.md` and the pages of its index (`claudeNotes`):
  `docs/TESTS.md` keeps every description.

### Added
- (server) `scripts/claude-md-index.mjs`: `check` (every index link exists, every page of
  `docs/claude/` is listed, every heading of the former file — frozen in
  `docs/claude/former-sections.json` — still has a home), `verify --baseline <ref>`
  (verbatim check against the former file), `measure`. Suite `_test_claude_md_index.mjs`.

## [0.217.2] - 2026-11-26

Chef's direct task, 2026-11-26: the queue of orchestrateur-dev (13 tasks) did not start although the musician was free and its main copy clean; three runs of 2026-11-24 were « relancées automatiquement (fin de la limite) » in a loop. Demand: « une exécution orpheline de plus de 24 h ne doit jamais retenir la file ni être relancée en boucle ».

### Fixed
- (server) An orphaned run (its process died, nobody resumed it) stops holding its lane's queue 24 h after it was orphaned (`staleOrphan`, `ORPHAN_HOLD_MAX_MS` of `queue-requeue.mjs`): a held head is released (`heldBlocks`) and a new run never waits behind it (`startBlocker`; `pausedPipelineRuns` now gives `orphanedAt`). The head of the queue was held by p-20261126T071231-6088ed, orphaned in the main copy; a recent orphan still holds, as before.
- (server) `infra-retry.mjs` drops a lane run its lane no longer holds (`laneReleased`, same rule as `dispatch.mjs --pipeline-resume`) instead of relaunching it every 30 min: each relaunch was refused (exit 65, unseen: detached, no output), 111 times for p-20261124T113524-bd8710.
- (server) `close-run.mjs` closes a lane run its lane released (« abandonner » --lane k is refused for it): status abandoned, its work stays on its branch, nothing in git is touched and provisional commits are never unfolded. A run its lane still holds is still refused (64).

## [0.217.1] - 2026-11-26

User report, 2026-11-26: « Je viens de revenir tous les navigateurs étaient fermés. Regardes pouquoi. » At 14:05Z, the end of the production release check of v0.215.0, the cleanup of its test command killed the user's own Chrome windows, including the KDP Chrome of another project (`logs/browser-rule.ndjson`: chrome.exe, `kdp_browser_profile`, non-headless, counted « seen: tree »).

### Fixed
- (server) A test cleanup kills only processes PROVEN to descend from what the verification launched (`scripts/proc-tree.mjs`, `provenChild`): a child is ours when created after its parent and while that pid still belonged to the parent (parent alive in the same snapshot, or the child born before the parent was last seen alive and before any later holder of the pid). Before, a dead tracked process adopted the children of a later, unrelated process that reused its pid: that is how the KDP Chrome was taken for a test browser. Never by executable name, never by « started during the test window ».
- (server) No `taskkill /T` in any test or browser cleanup (`test-process.mjs`, `headless-browser.mjs`, `browser-guard.mjs`, `browser-rule.mjs`, `fleet-maintenance.mjs`, `idle-regression.mjs`, `stale-run.mjs`, `design.mjs`): `/T` follows stale parent ids without checking creation times and reached processes whose dead launcher had a pid later reused by a test process. Kills name exact pids (`killExact`, `killProvenTree`), with the identity of the root checked (`notAfter`: a later process reusing the pid is never touched).
- (server) The test hook (`test-process-hook.cjs`) and the runner note each pid WITH the time it was ours; a noted pid without that time proves nothing; a present process created after it is a reuse, never adopted.
- (server) `_test_parallel_lanes.mjs` crashed in the production release check of v0.215.0 (« Node.js v24.19.0 (69 s, exit 1) »): a fixed 700 ms delay before launching the lane tasks was not enough under load, the next task took the main copy first, no lane 2 was created and the suite threw on a missing folder. It now waits until the holding turn really owns the main copy (turn lock taken, prompt in the log), in every section; a missing lane is a readable failure, not an exception. Assertions unchanged.
- (server) A detached verification (`verify-job.mjs`) now keeps the launching turn's « targeted never falls back to the full run » mode (0.142.0): the runner starts through Win32_Process Create and never inherited `ORCH_UNIT_DELIVERY`, so the first verification of this release fell back to the FULL run (157 suites, stopped at its 60-minute deadline). The job records `unitDelivery` at launch (never with `--full`) and sets it for its command.
- (server) `_test_parallel_suites.mjs`: its static check of `runSuite` still expected the call without the `env` argument added in 0.213.0, so it failed on every run (not a load issue). The pattern accepts that argument; the per-suite timeout is still required.
- (server) `_test_cleanup_proven_tree.mjs` names each known cleanup module, so the targeted selection sees `browser-guard.mjs` covered (it fell back to the full run for want of a covering suite).
- (server) Leftovers missed by the test cleanup (seen in the first verification of this release, `_test_test_process.mjs` 10 KO): a pid noted by the hook after a listing of the process table began was judged on that listing, where it could not be yet, and stayed « gone before any sample » for good; it is now judged on a later listing (the async launchers read the notes BEFORE their listing). An unreadable table at the end of a command is read again (4 tries, 1.5 s apart) before giving up, and the output says « table des processus illisible … non vérifiés » instead of silently reporting nothing left.
- (server) Real cause of those missed leftovers (same 10 KO in the 2nd and 3rd verifications, never alone nor under load): the detached verification runs through the PRODUCTION `verify-job.mjs`, whose own (older) hook was already in `NODE_OPTIONS`; it loaded first, claimed the process and noted pids without their time, so the dev hook stayed silent and no noted pid proved anything. A test command now puts exactly ONE hook, its own, in `NODE_OPTIONS` (`withOwnHook`: another copy's `--require …test-process-hook.cjs` is dropped). Same case for a lane or release worktree nested in another copy.
- (server) HTTP walk `pipeline-pause-wake` (red 5 times in 14 days, then at every run): the wake worked, but the sandbox's earlier walks had already fired the 6 chef wakes allowed per hour, so this one was queued and could only fire an hour later. The ceiling is set by `ORCH_WAKE_MAX_PER_HOUR` (production: 6, unchanged) and raised in the regression sandbox only; the 1-minute floor and the batching are unchanged, and the walk still requires a real wake.
- (server) `_test_stale_run.mjs` copies the runner's static import closure into its fixture repository instead of a fixed list (it broke with `coverage-map.mjs` in 0.213.0, then with `proc-tree.mjs`); the perimeter map attaches `_test_cleanup_proven_tree.mjs` to the modules it runs.

### Added
- (server) `scripts/_test_cleanup_proven_tree.mjs`: replay of the incident (stale parent id, dead parent with reused pid, reused hook pid), no `/T` in any module that cleans with the proven kill, and real processes (sync and async launchers): a fake user browser started outside the tree during the suite survives, the browser the suite left open is closed.

## [0.217.0] - 2026-11-26

User request, 2026-11-26: « Il faut absoluement que tout pipeline qui se termine prévienne le musicien et l'utilisateur. On ne peut pas réiterer encore ce problème récurrent. Et il faut que ce soit une structure de l'orchestrateur qui le force, pas seulement une revue du code actuel. Il faut que ce soit un passage obligé ». Same-nature incidents: v0.212.0 in production with no wake of the chef (plain notification), a green verification whose automatic commit was refused as stale and told nobody (9 queued tasks stuck 26 min), lane release checks run again in a loop with no report, orphaned pipeline runs, pauses nobody saw.

### Added
- (server) Register of background processes (`scripts/bg-processes.mjs`, files `logs/bg-processes/<b-…>.json` and `ledger.ndjson`, this module their only writer). ONE launch (`launchDetached`: recorded with kind, what, musician, pid, requester, then started through the supervisor `scripts/bg-run.mjs`, Win32_Process Create), ONE closure (`closeProcess`, idempotent) and ONE end notice for every process (`endNotice`: outcome among réussi / échec / refusé / arrêté / périmé / en pause / abandonné / arrêté à son délai / terminé sans compte rendu / délai dépassé, cause in one sentence, what is left to do).
- (server) The supervisor closes the record whatever the script does: its own report (`reportEnd`, file named by `ORCH_BG_REPORT` for its direct child only), otherwise its exit code (« terminé sans compte rendu »).
- (server) Safety net: the sweep worker (job `bg`, every 30 s, `ORCH_BG_SWEEP_MS`) gives a synthetic closure to any recorded process that is dead (pid + start time), never started (3 min) or past its deadline (nothing is killed), delivered like any other notice.
- (server) One delivery point in the server (`deliverNotices`): a result card in the user's thread (a pause is a question card), a WAKE of the chef (`scheduleConductorWake`, never a plain notification), and the musician concerned (a turn of its own when the turn that launched the process has ended, or a line in its log). A failed part is retried, a delivered part never sent twice; a notice more than 24 h late reaches the thread only. Quiet by design: planned stops (idle-time run stopped because the user came back), silent limit holds (0.192.2), the chef's own Routage run, a successful hand-off to the chef.
- (server) Static guard `_test_bg_registry_static.mjs`: a direct start of a recorded background script, or any new detached launch / Win32_Process Create not listed with its reason in `NOT_RECORDED`, fails the test.

### Changed
- (server) Migrated onto the register: detached verifications (`verify-job.mjs`: green with its commit refused is « périmé » / « refusé », never « réussi », and wakes the musician), production auto-release watcher (`auto-release.mjs`), production restart waiter (`prod-jump.mjs` / `prod-jump-restart.mjs`), idle-time regression runner (`idle-regression.mjs`), deferred chef actions and hand-offs (`pipeline-engine.mjs` / `chef-action-deferred.mjs`), every pipeline run segment (start or answer to a pause: `runPipeline`, `answerPausedRun`, closure `runClosure` from run.json) and lane integration (`dispatch.mjs` `finishLane`, whose plain notifications [INTÉGRATION EN PAUSE] / [INTÉGRÉE] become the end notice; same wake key as the lane marker, one wake not two). Records go to the serving orchestrator's root (the production checkout for the auto-release and the restart waiter).
- (server) Tests updated to the single launch: `_test_verify_jobs.mjs`, `_test_auto_release.mjs`, `_test_prod_jump_release.mjs`, `_test_no_window.mjs`, `_test_turn_survival.mjs`, `_test_parallel_lanes.mjs`, `_test_lane_integration_lands.mjs` (same properties, the launch and the notice now go through the register).

### Known limits
- (server) Delivery needs a server at this version: notices written before the restart are delivered at its boot. The automatic answer and ordinary musician turns are not recorded (a turn's end is read by the server pump: result, or synthetic result of a dead turn).

## [0.216.0] - 2026-11-26

### Added
- Coverage map per suite (`scripts/coverage-map.mjs`): `regression.mjs --coverage-map` records, for every passed suite, the lines of each repository code file it really executed (V8 block coverage of all its node processes) in `.regress/coverage-map.json` of the main copy. The full run after the fact (`idleRegression.full` of `.orchestrateur/pipeline.json`) keeps it up to date.
- Finer targeted selection (user request 2026-11-26, « Puis fait affiner »): under the idle-time policy only, a suite linked to a changed code file is kept only if the map shows it executes one of the changed lines (diff translated to the version the map saw). Pipeline steps (`selectForChanged`) and `regression.mjs --targeted --no-full` (`selectTargets`, never with `--no-cap`). Every doubt keeps the usual selection for that file and says why (map absent, suite changed since the map, lines changed since the map, file not code, new file, no execution recorded); a refinement never empties the selection. The step text and the console give the suites kept out of how many, and each dropped suite with its reason. Test: `_test_coverage_refine.mjs`.

### Fixed
- (server) A green detached verification (`verify-job.mjs`) whose automatic commit was refused as stale left the main copy modified for good, holding the project's queue, and only the requested addressee was told (2026-11-26: v0.215.0 green on the exact tree, refused, 26 min at a standstill, 9 queued tasks). The content compared is now the one found when the command really starts (`fingerprintAtStart`), not at launch: a test list regenerated while the job waited for the suite lock no longer makes the result stale. A green verification whose commit is still refused also wakes the musician (`wakeTargets`, besides the chef when `--wake chef`), with the cause and what to do. Test: `_test_verify_jobs.mjs`.
- (server) Lane integration that found the main checkout modified ran its whole release check again at each attempt (~35 min, holding the project's suite lock, so the main checkout's own verification waited behind it: endless loop, three checks in a row on 2026-11-26). It now waits for the main checkout to be clean on the task's files BEFORE the release check (`waitMainClean`, `mainBlockingFiles` in `scripts/lanes.mjs`), without running tests or holding the lock; the integration branch moving meanwhile means a new merge; timeout = pause `main-dirty`, check never started. A green release check is kept and reused while the release tree and the check command are the same (`memoizedReleaseCheck`); a red one never. Test: `_test_lane_release_check_wait.mjs`.

## [0.215.0] - 2026-11-26

User request, 2026-11-26 (« Commences par rajouter les modèles nvidia qui manquent. Puis fais moi un tableau récapitulatif avec prix »): the model catalogue only read integrate.api.nvidia.com/v1/models, which lists chat models; NVIDIA's image and video generators (ai.api.nvidia.com/v1/genai) appeared nowhere.

### Added
- (server) `NVIDIA_GENAI_VERIFIED` in `scripts/model-routing.mjs`: NVIDIA generators that answered a real minimal call with our key on 2026-11-26, added to the NVIDIA list with their capability (`image-gen`), endpoint and limits, so the Models page offers them on Images › Génération. Only `black-forest-labs/flux.2-klein-4b` answered (3 to 12 s per image, 512 to 1568 px per side). Refused that day, and why, are written next to the list (FLUX.1 schnell / dev: 504 after 5 min; Kontext: example images only; Stable Diffusion, Bria, ConsiStory, SANA, Stable Video Diffusion, Cosmos Predict: 404, not offered to this account). No NVIDIA video generator is reachable.

### Changed
- (server) A model catalogue cache that lacks a verified NVIDIA generator is rebuilt on first read (no manual refresh after the update).

### Known limits
- (server) Catalogue only: no pipeline step calls an image-generation endpoint yet (an NVIDIA or OpenRouter image model chosen on Images › Génération is not executed by the engine).

## [0.214.0] - 2026-11-26

User questions, 2026-11-26 (« pourquoi tout était inactif au moment où je t'ai posé la question ? » then « Tu as mis en route une correction pour être réveillé ? »): a detached verification launched by a « callback chef » turn woke the musician without the callback; the end of that turn only gave the chef a plain notification, and the musician stayed idle for 2 h 30 while the chef had work waiting for it.

### Fixed
- (server) The callback of a turn is handed on to what it launches: `dispatch.mjs` puts it in `ORCH_TURN_CALLBACK` of the turn (a pipeline step or a dual branch hands on the callback of its run), and `verify-job.mjs launch` without `--callback` takes it, so the wake turn at the end of the verification still wakes the chef by `[CALLBACK_WAKE]`. A turn without callback hands on none; the wake turn never inherits the variable.

### Added
- (server) Safety net `scripts/chef-idle-waiting.mjs`: a musician idle (no turn, no lane, no pending detached verification, no open question) with an empty queue while the chef's `TODO_LIST.md` has an unchecked « EN ATTENTE : <project> — … » line wakes the chef once (short report: musician free + the waiting lines), launching nothing. Checked by the server a moment after each result or lane end (`ORCH_IDLE_WAITING_MS`); lines already signalled are kept in `logs/chef-idle-waiting.json`. Server restart needed for the safety net; the callback hand-over is active at once.
- (server) Suite `_test_chef_callback_chain.mjs`.

## [0.213.0] - 2026-11-26

User decision, 2026-11-25 (« ok pour la conservation de session »), on the chef's proposal: « faire garder une même session à plusieurs étapes d'un point, plutôt qu'une session neuve à chaque étape. C'est ce qui coûte le plus. » (cache writes tripled on 24 November; every pipeline step reloaded the whole project context).

### Changed
- (server) The TDD steps of one item (red, green, refactor, red-green) with the same model now share ONE session (`stepSessionGroup` of `scripts/context-policy.mjs`, group `code-i<n>-<model>`): the next step resumes the previous one with `--resume`. Another model, another item, the Review (a fresh eye per reviewed group) and Livrer keep sessions of their own.

### Added
- (server) Guard rails of the shared step session (`scripts/dispatch.mjs`): a session whose last request is over the existing threshold (`ORCH_CONTEXT_MAX_TOKENS`) is archived and the step starts fresh; a resume the CLI cannot do (`No conversation found`, prompt too long) is replayed once in a fresh session (`system/session_resume_failed`), never a failed step.
- (server) Suite `_test_step_session_reuse.mjs`.

## [0.212.0] - 2026-11-25

User question, 2026-11-25 (« et le mise à jour qui concerne le lancement de serveur indépendant des process qui tournent n'est pas en prod ? »): turn survival (0.199.0) was in production, but the restarts of 24 and 25 November still closed lane turns « without integration », emptied the queue of a musician (7 tasks) and left runs « running » without a process, relaunched hours later on top of other work.

### Fixed
- (server) A restart never kills a turn hanging under a helper of the server (`stopPlan` / `stopServers` of `scripts/server-instance.mjs`): every non-turn descendant of the server is stopped ALONE (deepest first, never `taskkill /T`); a `dispatch.mjs` anywhere in that tree is spared with everything under it. Before, a lane turn launched by a helper died with the helper's tree.
- (server) A queue task is never lost while the server restarts (`scripts/queue-spool.mjs`): a drained head or a held task that `dispatch.mjs` cannot hand back (connection refused, timeout, HTTP 5xx) is written to `logs/queue-spool/`; the server queues it through its own route at boot and every 30 s (`ORCH_QUEUE_SPOOL_SWEEP_MS`), in order. A `spoolId` sent from the first try and kept on the queue entry prevents a double. Other dispatches keep waiting on their turn lock, as before.
- (server) A run « running » whose process is gone is paused (`orphaned`, `reclaimOrphanedRun`) by the server at boot and every minute (`ORCH_ORPHAN_SWEEP_MS`), in the sweep worker (job `orphans`, run index), off the event loop.
- (server) An `orphaned` pause is never resumed automatically: excluded from the pause timeout (`USER_ONLY_LIMITS`) and from the automatic answer (backlog `execution-orpheline`).

### Added
- (server) Suite `_test_restart_no_loss.mjs` (private instance of the real server; closes everything it starts, global 6 min deadline).

## [0.211.0] - 2026-11-25

User decision, 2026-11-25 (« oui » to the chef's proposal): the production condition of 0.167.0 (last development result of every test since production is green) blocked 0.207.1 although the shipped code passed its tests — the « last reds » were upkeep checks, reds wanted by the Red step of TDD, and HTTP / browser checks unstable under load.

### Changed
- (server) `prod-jump.mjs --restart-when-idle` (so `auto-release.mjs`) is now judged on ONE targeted non-regression run launched on the tag's exact content (`scripts/release-check.mjs`, `RELEASE_TESTS_RULE`): detached worktree of the dev at the tag under `.regress/release/`, `regression.mjs --targeted --since <production commit> --no-full --no-cap --no-express`. Only its own report (`.regress/report-release-<tag>.json`, tree and base checked) counts; a green one is reused, a red one is always rerun; a Red-step report never counts. The development history (`DEV_TESTS_RULE`) is printed as information only.
- (server) `auto-release.mjs` waits up to 3 h for the jump (the release check runs inside it).

### Added
- (server) A failing HTTP or browser check is replayed once by `regression.mjs` (`scripts/flaky-tests.mjs`, `runCheck`): green the second time = OK marked `flaky` (« instable », recorded in `.regress/flaky.ndjson`, never blocking); red twice = KO with both errors.
- (server) Recurring unstable checks (14 days): `node scripts/flaky-tests.mjs list`, also printed by `prod-jump.mjs` and written to its journal.
- (server) `regression.mjs --no-cap` (no covering-suite cap) and `launchedBy` (turn project and step) in every report.

## [0.210.0] - 2026-11-25

User decision, 2026-11-24 (« ok » to: « Signaler toute pause pour limite, au chef et à toi, en une ligne, avec l'heure de reprise »): a session limit stopped two musicians for 80 minutes and neither the chef nor the user was told, because no decision was expected.

**A server restart is needed.**

### Added
- (server) A musician that stops on a usage limit or an unavailable model is said in the chef thread in one line: project, run (or ordinary turn), step, lane and expected resume time; a second line says when the work resumes (`scripts/limit-signal.mjs`, delivered by `server.js` from the musicians' main journals). The line is a folded supervision entry (source `limit-pause`): it opens no chef turn and wakes nobody for a decision.
- (server) One signal per limit and per project: a re-read journal or another run under the same limit adds nothing, also after a server restart. A pause on an unavailable model is only closed by its own run or by a success of that model.
- (server) Lane runs and lane tasks without a pipeline copy a short `system/limit_note` into the musician's main journal, only around a limit pause.
- (server) A limit whose end time is unknown is said « heure de reprise inconnue »: the fallback delay of the limit marker is never announced as a time, in the signal or in the turn's own message.

### Fixed
- (server) A lane pipeline turn paused on a limit was treated as a failure: it sent « [INTÉGRATION EN PAUSE] … NON INTÉGRÉE » to the chef, committed the work as `wip(lane)` and freed the lane. The lane is now kept for the relaunch, the work stays uncommitted, and the turn sends nothing to the chef itself.
- (server) A reloaded chef thread keeps the musician reports held during a user turn below the chef reply, with or without a limit line in between.

### Notes
- Two of these behaviours were already provided by the code written earlier in the same run; their tests document them: the signal and resume for a lane task without a pipeline, and the state that survives a server restart (a limit already said is not said again, its resume is said once).

### Known limitations
- (android) The app does not know the `limit-pause` source yet: it shows the line as a musician report (`docs/ANDROID-PARITY.md`, line 79).
- (server) The activity journal shows the marker of a lane kept after a limit as a question, with no text.

## [0.209.1] - 2026-11-25

Chef, 2026-11-25 (delivery of p-20261125T014128-3d1c29): the program delivery appended the requirement line, then ran the final-tree check BEFORE regenerating `docs/TESTS.md`; the « list up to date » check failed and the delivery stopped with « code 1, no test named ». This failed many deliveries over two days and cost whole re-runs.

### Fixed
- (server) `deliverRelease` (`scripts/code-delivery.mjs`) regenerates the list of tests before the final-tree check; a red check puts the list back with the version, the CHANGELOG and the requirement line.
- (server) A suite that ends in error without naming a failing test: the pause cause now quotes the raw end of its output (« Fin de la sortie : … », `rawTail` of `pause-diagnosis.mjs`, up to 6 lines and 600 characters), never a bare « code 1 ».
- (server) `scripts/_test_run_head_guard.mjs` was red on `dev` since a keeping answer (« livrer sans eux ») stopped folding provisional commits: its fold scenarios (sections 4 and 8) now answer « abandonner », and a new section 4b checks that « livrer sans eux » keeps the batch.

## [0.209.0] - 2026-11-25

User request (2026-11-24), after the production server slowdown: take the frequent state writes off the server's event loop.

**A server restart is needed.**

### Added
- (server) `scripts/state-writer.mjs`: state files are published off the event loop (temporary file then rename, through `fs.promises`). One write in flight per file, write starts at least one second apart, only the latest value is kept, a continuous flow cannot postpone the save, and an older version never ends up last. A rename refused by a reader (`EPERM`, `EBUSY`, `EACCES`) is retried on a timer. A disk failure never throws: the old file stays and the value is tried again. Failures, retries and late publications are counted by `stats()`.
- (server) Test `scripts/_test_state_writer.mjs`, including: with state writes and renames taking 400 ms each, the loop-lag detector (150 ms threshold) reports no block, while a slow synchronous write does. The existing code of the writer already provided this behaviour when the test was added (commit 843cfd7, `scripts/state-writer.mjs`); the test documents and protects it.

### Changed
- (server) The pump cursor, the user activity, the presented proposals, the idle regression state and the read markers (`/api/mark-read`, `/api/ack`) now go through the state writer. The server reads a pending value before the one on disk. The command-line tools and callers without a writer still write at once.
- (server) The pump cursor never goes back, except for a log found shorter than the position read.
- (server) An idle regression sweep that changes nothing writes nothing. A `fix --now` requested from the command line before the publication is kept (shared lock and reconciliation, for the same red result only).
- (server) `/api/mark-read` and `/api/ack` answer as soon as the marker is taken in memory: a later disk failure no longer returns 500.
- (server) On `SIGINT` / `SIGTERM`, the server waits for the pending state to be published, within a bounded delay.

### Known limits
- A forced kill (including the restart script) or a crash loses what is not yet published: at most about the last second when the disk accepts writes, more while the disk is slow or refuses them. The effects of the log lines read in that interval are then replayed once after the restart.
- The queue, chef pool and chef wake files are still written synchronously: other processes read them at once and they carry the "never twice" guarantees.
- A pre-existing race between an automatic correction and a simultaneous `fix --now` on the same result is not addressed.

## [0.208.1] - 2026-11-25

User request (2026-11-24): two serious defects of the pipeline engine, seen on run p-20261124T133856-86833f.

### Fixed
- (server) A new script suite (`scripts/_test_*.mjs`, with no `test(` declaration and no perimeter) is now always picked by the targeted selection; fixtures, data and `_regression*.mjs` are still not suites.
- (server) A Red or Red-green check whose tests were not executed (suite skipped, item test left out of the selection or reported as not played) is a tooling error: never a passing test, a failing one nor `DEJA_COUVERT`. No new try, no 4a/4b fallback: the run pauses with `system/pipeline_tooling_error`.
- (server) After such an error in Red-green, the production code written by the step stays in the working copy, and the resumed step is still judged against the state before that code.
- (server) `scripts/regression-files.mjs` with `ORCH_REQUIRE_EXECUTION=1` (set by the engine on targeted proof runs only) reports « erreur d'outillage » and exits non-zero when nothing is run, on `--dry-run`, or when a requested suite is neither OK nor KO in the report.
- (server) « livrer sans eux » on an `items_blocked` pause no longer folds any commit: the provisional commits stay in git, undelivered, and are listed in the closing message. A later `close-run.mjs` does not fold them either.
- (server) The `items_blocked` pause no longer says that the other items are delivered when none is. With provisional commits, the cause and the menu name them and offer « arrêter en conservant les commits provisoires ».
- (server) When a pause goes to the chef and the menu's recommendation is not one of the chef's options, the justification now describes the option actually recommended.

### Added
- (server) Pause cause `tooling`, with « réparé » (the test tooling was repaired) and « changer d'approche » (put the test where the targeted command runs it). The chef may only choose the latter.

### Changed
- (server) Every other close that folds provisional commits (« abandonner », « simplifier », failure, `close-run.mjs`) now says HEAD before, HEAD after and the commits removed from the branch.

### Known limits
- Another project's targeted launcher that exits green without running anything is only detected through the list of targeted files or a skipped suite.
- The delivery written by the program tests the release tree before it refreshes `docs/TESTS.md`: a new requirement line can make this repository's catalog test fail. Not fixed in this release.

## [0.208.0] - 2026-11-25

User requests (2026-11-24): « aucune écriture de journal du serveur ne doit plus bloquer la boucle d'événements », then « j'autorise une rotation des journaux du serveur seulement ».

### Added
- (server) `scripts/server-log.mjs`, the only writer of `logs/server-debug.log` and `logs/server-crash.log` (`createServerLog`, `installProcessHooks`): each line is stamped when it is logged, buffered in call order and written in batches every 200 ms through `fs.promises` on a descriptor opened once (closed after 5 s without a line). `debugLog` / `crashLog` of `server.js` go through it; `serverLog.append(file, line)` serves the other per-request diagnostics (`traces.jsonl`, `tool-audit/`, `router-<day>.ndjson`), without rotation.
- (server) Rotation of these two files only (the one exception to « no log rotation »): debug 20 MiB, crash 5 MiB, 3 generations, asynchronous; a refused rename postpones it, nothing is lost. Never a `logs/<project>.jsonl`, never a manual archive.
- (server) End of life (exit, uncaught exception, unhandled rejection, stop signals): a lifecycle line in both files, then a SYNCHRONOUS flush of the buffer and of the batch in flight (never written twice). The watchdog still reads the heartbeat and the death markers in `server-crash.log`.

### Changed
- (server) Disk full or locked file: the line is lost and counted (`stats().lost`), never an exception; writing resumes on its own after 5 s.
- (server) Kept synchronous on purpose: the « instance refusée » line (before the log exists, then exit), the `logs/<project>.jsonl` events, `chef.wake-log.ndjson`, `chef.pool-log.ndjson`.

### Notes
- Server restart required.

## [0.207.1] - 2026-11-24

### Fixed
- (server) A main-copy (lane 0) turn that dies without a `result` now wakes the chef, like the lane turns covered since 0.205.0. The detection lives in the new `scripts/orphan-turn.mjs` (`closeDeadMainTurn`, `lastTurnEventType`), used by the startup healing and by a periodic sweep (every 60 s, only for logs idle for at least 2 min).
- (server) The periodic sweep never closes a live turn: the pid files of the main copy and of the lanes are checked first, so a lane task or one of the chef's concurrent slots (shared `chef.jsonl` / `chef.pid`) is not reported as lost.
- (server) `verify-job.mjs launch` reads the project folder from `path` (the only field `config.json` has) instead of `cwd`. Already fixed before this release (commit 477222d, `scripts/verify-job.mjs:274`); this release adds the test that protects it.

### Changed
- (server) `lastTurnEventType` reads at most the last 256 KiB of a log; if those bytes hold only a partial line or ignored events the turn is not closed (false negative, never a false wake-up).

### Known limits
- The startup pass itself (`healOrphanedLogs`) has no dedicated test: it reuses `lastTurnEventType`, which is tested through `closeDeadMainTurn`.

## [0.207.0] - 2026-11-24

User decision (2026-11-24): « je retiens tout sauf le changement de modèle. a moins preuve du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail », on the chef's study of slow runs (psyAI: 25 % of the steps taken again; 4 points out of 7, then 4 out of 6, already covered by the code yet sent through a red test). Lot 4, « fewer loops ». Three levers of `pipeline-tuning.mjs`, off by default and frozen per run like every lever; off = the previous behaviour exactly.

### Added
- (server) `scripts/loop-guard.mjs` (pure rules), lever `methodChange`: at the SECOND identical refusal of a step (numbers and hashes aside), the next try is told to change its method (the « changer d’approche » instruction of the pause menu for that cause, else a generic one) and gets one more try when it had none left (`pipeline_method_change`, `run.json.methodChanges`).
- (server) Same lever: a step that cannot succeed by construction pauses at once (`pipeline_structural`, pause `structural`): a mechanical edit whose code step had to touch tests (first refusal), or the same out-of-scope refusal twice. New cause `structural` (`pause-diagnosis.mjs`) and menu word « tâche directe » (recommended): the run is closed and the same request relaunched as an ordinary turn outside any pipeline (`--hors-pipeline`, queued, callback kept; `pipeline_direct_task`). This pause is the user's, not a process pause, and the unanswered-pause timeout (0.202.0) never answers it (`USER_ONLY_LIMITS`).
- (server) Lever `routeHints`: the classifier (entry and Routage task) is told which lane may do the work — text content → traduction (else redaction), a small one-off operation → exploitation / operations, a change that must touch tests → nature `bugfix` or `comportement`, never `mecanique`. Rules of meaning for the model, only for the pipelines it is offered; never keywords.
- (server) Lever `coveredScan`: the test list is asked to mark a behaviour already ensured by the code « (déjà couvert: <fichier:ligne|commit>) »; the program checks the proof (`coveredProof`, `pipeline_covered_claim`) and the Red step of that item is told so from its first try (faithful test, DEJA_COUVERT, no production code); an unfound proof is said and ignored.
- (server) Suite `_test_loop_guard.mjs` (serial): pure rules, the pause and its word, the classifier prompts, and the real engine with the levers off then on.
- Turn on: `node scripts/pipeline-enforce.mjs tuning <methodChange|routeHints|coveredScan> on [<project>]` (read at each dispatch, no restart).

### Changed
- (server) The engine's detached relaunch of a request (Exploitation → Development, direct task) goes through one helper (`launchDetached`).

## [0.206.0] - 2026-11-24

User decision (2026-11-24), verbatim: « oui » — to the chef's proposal after two batches of work vanished without telling anyone (lane task t-20261123T220524-ba37b93a failed its release check and was only recorded in `unintegrated.json`; lane task t-20261124T001053-e9db98ec was cut by the 01:03 restart).

### Added
- (server) Morning reconciliation of the chef's tasks (`scripts/task-reconcile.mjs`, run by the daily fleet maintenance): every task launched with `--callback chef` (requests registry, archive included) between 12 h and 7 days ago with neither a report nor a delivery is listed in the maintenance report to the chef — project, extract of the request, last known state, branch and diff when there are some, commits of the project since the launch. Delivered = result read (success or failure), lane task integrated; reported = a message of the project to the chef written after the problem, each report counting for ONE task only (launch order). Not listed: tasks cancelled on purpose, waiting on a pause or a question, still running, stopped on purpose, already listed once. Read only; `node scripts/task-reconcile.mjs --dry-run` alone.

### Changed
- (server) The daily fleet maintenance runs once per local day from 06:00 (`MORNING_HOUR`), instead of every 20 h.

## [0.205.0] - 2026-11-24

User decision (2026-11-24), verbatim: « oui » — two batches of work had vanished without telling anyone: lane task t-20261123T220524-ba37b93a failed its release check and was only recorded in `unintegrated.json`; lane task t-20261124T001053-e9db98ec was cut by the 01:03 restart.

### Added
- (server) A lane task that ends WITHOUT integration wakes the chef (`scripts/lane-end-wake.mjs`, server pump): paused integration (release check, release commit, conflict, dirty main copy, failed turn…), turn cut or interrupted (process gone, restart), failed turn with no changes. The wake gives the cause, the kept branch and archived diff, and the resume command. A deliberate stop, an integrated task, a question or a successful turn with nothing to integrate never wakes. Stable key: a replayed marker never wakes twice.

### Changed
- (server) Lane end markers are built by `lanes.mjs` (`laneEndMarker`, `interruptedMarker`) and carry the title, integration branch, diff and wake generation (kept in the task file).

## [0.204.0] - 2026-11-24

User decision (2026-11-24) on the chef's study of the slowness (638 min of sleep/Monitor waiting loops in orchestrateur-dev over two days): « je retiens tout sauf le changement de modèle. a moins preuve du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail » — lot 1, « Ne plus attendre en boucle ». Recovered from lane task t-20261123T220524-ba37b93a (never integrated: its release check failed on two browser checks, `models-dual` and `kg-tab-mobile`, that pass on dev and are untouched by this lot — load-related, under 3 browsers and a 30 min run).

### Added
- (server) Long verifications run detached (`scripts/verify-job.mjs`, user decision 2026-11-24, lot 1 « Ne plus attendre en boucle »): `verify-job.mjs launch <project> [--commit "msg"] [--wake musician|chef|none] [--callback p] -- <command>` records the job, starts the runner outside the turn (Win32_Process Create) and returns at once, so the musician's turn ends instead of looping on sleep/Monitor. The runner waits for the project's suite lock (one heavy verification at a time), runs the command through `test-process.mjs`, then wakes the musician (new turn, same session, queued if busy, with the launching turn's callback) or the chef with the outcome, the commit and the output's tail.
- (server) A green verification launched with `--commit` commits by itself (`git add -A` + `git commit`, hooks run), without a living turn; never when the content changed during the run, never in a lane copy.
- (server) Visible queue of heavy verifications: `GET /api/verify-jobs` (running, waiting with position and expected start / end from the median of the previous runs of the same command, results of the last 30 min) and the dashboard band `#verify-band` (`public/verify-queue.js`).

### Changed
- (server) The end-of-turn rule given to musicians forbids waiting loops and tells them to launch long verifications with `verify-job.mjs`, then end their turn.

## [0.203.1] - 2026-11-24

Idle-time full regression red on a48652b (six suites). Every failure reproduced alone
except one; each came from a test that no longer looked where the shipped code now
lives, never from the shipped behaviour. No test was weakened: each still checks the
same property, at its new place.

### Fixed
- (server) `_test_watchdog_frozen.mjs`, `_test_watchdog_heartbeat.mjs`: the sandbox copy of the
  watchdog now also gets `no-window.cjs` (imported by the watchdog and its modules since 0.196.0);
  without it the watchdog crashed at load and never probed.
- (server) `_test_pool_p0a.mjs`: the real `ticketResultInLog` (turn-survival.mjs, 0.199.0) is given
  to the sandbox running server.js's pool block.
- (server) `_test_review_decisions.mjs`: the « a notification always has a source » check reads
  `deliverNotify` (where the route and the notify spool write since 0.199.0) and checks the route
  calls it.
- (server) `_test_dev_instance_pipelines.mjs`: the « the test command passes the project's delay »
  check also reads `lockedTestCommand` (where runTestCommand delegates since 0.201.0).
- (server) `_test_no_window.mjs`: under a `--ref` snapshot, the child gets the patch the process
  inherited through NODE_OPTIONS (loaded first); the check now expects the active patch, not
  always the snapshot's own file.

## [0.203.0] - 2026-11-24

User decision (2026-11-24): « je retiens tout sauf le changement de modèle. a moins preuve du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail », on the chef's study of slow runs (orchestrateur-dev: 638 min of waiting loops in two days; runs stopped by the 5-hour Claude limit in the middle of their work). Lot 5, « fewer interruptions ». No model change. Both switches are off by default; off = exactly 0.202.0.

### Added
- (server) `scripts/usage-budget.mjs`: heavy work spread over the Claude 5-hour window. Every Claude turn records the five-hour usage the CLI reports in its own `rate_limit_event` (`logs/claude-usage.json`); a heavy pipeline run registers itself in `logs/heavy-turns/` (pid + start time). Before a new run starts (as soon as its pipeline is known, before the classifier when the task names it), a task of the chef's Routage (`normal`) that is heavy waits in its queue while `maxHeavy` (default 3) heavy turns already run, and from `deferAt` (default 85 %) of the window until its reset; a background task launched by the programme (`low`: after-the-fact fix, express follow-up…) waits from `deferLowAt` (default 70 %). The user's own request, an answer to a pause or a question, and the chef's turns are never postponed. A postponed task goes back to the head of its queue (`heldBy` kind `budget`, until its end, bounded to 5 h), never refused or lost. Switch: `node scripts/pipeline-enforce.mjs usage-budget on|off [--max-heavy N] [--defer-at P] [--defer-low-at P]`; status: `node scripts/usage-budget.mjs status`.
- (server) `scripts/fleet-maintenance.mjs`: daily preventive maintenance of the fleet, checked every hour by the server and run in a detached child (`run --if-due`): `git gc` of each repository whose loose objects (`git count-objects -v`) exceed `looseMax` (default 2000; postponed while a turn of its musician lives or git works there), headless browsers of dead test launchers closed, processes naming the private folder of a test command whose launcher is dead killed and the folder removed, then one report to the chef (source `supervision`) when something was done, postponed or failed. Journal `logs/fleet-maintenance.ndjson`. Switch: `node scripts/pipeline-enforce.mjs fleet-maintenance on|off [--loose-max N]`; trial: `node scripts/fleet-maintenance.mjs run --dry-run`.
- (server) `scripts/restart-survival-check.mjs` (read only): for each real restart of the server (`server-crash.log`), the turns that crossed it, finished and read by the server, still running, or silent; exit 1 on an anomaly. Run on production logs on 2026-11-24: no restart served by 0.199.0 or later has happened while a turn was running yet (the 01:03 restart found the fleet idle), so the survival is not proven in production yet; the daily maintenance report now includes this check for the last 24 h.
- (server) `tests/fake_claude`: `FAKE_CLAUDE_USAGE=<0..1>` emits the five-hour usage event.

### Changed
- (server) `scripts/test-process.mjs`: the private folder of a test command names its launcher (`owner.json`), so what a dead launcher left is recognised.
- (server) `scripts/queue-requeue.mjs`: hold kind `budget` (released at its `until` only, never by a result).
- Restart needed for the server's hourly maintenance sweep and for the queue to accept the `budget` hold (an older server refuses it: the task then runs as before).

## [0.202.0] - 2026-11-24

User decision (2026-11-24): « je retiens tout sauf le changement de modèle. a moins preuve du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail », on the chef's study of slow runs (pauses waiting for an answer: 192 min on one project, 320 min on another; 25 % of steps redone). Lot 3, « fewer pauses ». Three levers of `pipeline-tuning.mjs`, off by default and frozen per run like every lever; off = 0.201.0 exactly.

### Added
- (server) Lever `codePauses` (`codeDecision` of `scripts/process-pause.mjs`): known process pauses are settled by the code — « prolonger » when the end is near (at most 3 open items, or a list just over the limit), « découper » when the list is too big, « confier au model » after a first failure of the program's delivery that names no failing test. Once per pause signature, 3 per run at most; never the chef's Routage nor a user decision. The run pauses silently (`auto_decision` on the result, no question), `system/pipeline_code_decision` is written, the chef gets a report (`pipeline-code-decision`), then a detached `dispatch.mjs <p> "<choice> <run>" --pipeline-resume <run> --decided-by code` resumes it with the option's effect (it waits for the turn lock). The answer is remembered `by: code` (anti-loop) and traced `pipeline_auto_decision_applied`. A resume that cannot be launched is said to the chef, and the pause timeout catches it later.
- (server) Lever `testsAsked` (`scripts/test-scope.mjs`): a test file the request names (its path, or its unique file name) and a file under a test directory that declares no test case (a helper) leave the protected set of the run; the step is told which ones (`pipeline_tests_editable`). Every other existing test stays protected.
- (server) Lever `pauseTimeout` (`scripts/pause-timeout.mjs`): a paused run left unanswered for `pauseTimeoutMin` (default 30 min, 5 to 1440, `pipeline-enforce.mjs tuning-values --pause-timeout-min N`) gets its recommended choice applied: annotated git tag `pause-timeout/<run>-<n>` first (uncommitted tracked work included), `system/pipeline_pause_timeout`, report to the chef, resume `--decided-by timeout --queue-if-busy`; once per pause (`logs/pause-timeout.json`). Never: authorization, operation, deletion doubts, montage and mockup points, infrastructure holds, the chef's Routage, or a recommended choice that abandons, accepts defects, deletes, authorizes, repairs the environment, tests or changes a model. Server sweep every 60 s through the run index; CLI `node scripts/pause-timeout.mjs list | sweep [--dry-run]`.
- (server) `dispatch.mjs --decided-by code|timeout`: label of a pause answer launched by the code or the timeout.

### Changed
- (server) The automatic answer and the chef's alerts skip a pause whose code decision is being applied.
- Turn on: `node scripts/pipeline-enforce.mjs tuning <codePauses|testsAsked|pauseTimeout> on [<project>]` (read at each dispatch, no restart; the timeout sweep needs a server restart).

## [0.201.0] - 2026-11-24

User decision (2026-11-24): « je retiens tout sauf le changement de modèle. a moins preuve du contraire je ne crois pas que d'autres modèles fassent du aussi bon travail », on the chef's study of slow runs (psyAI: 4 772 min wall time for 242 min of model, step « vert » 17 min on average). Lot 2, « less test time ». Three levers of `pipeline-tuning.mjs`, off by default and frozen per run like every lever; off = 0.200.0 exactly.

### Added
- (server) `scripts/test-pool.mjs`, lever `testFileCache`: a targeted test file green on identical content (its text, its direct relative imports, the changed files that selected it, the command, Node, the test environment) is not run again for 24 h (`logs/test-file-cache/<project>.json`, green batches only). Never used for the red proof. An indirect import is not part of the key: the full after-the-fact regression stays the guarantee. Said in the log (`pipeline_test_files_cached`).
- (server) Lever `testPool`: the targeted test files run in parallel batches balanced by their last known duration, one test command per batch, all under the same suite lock (`node scripts/test-pool.mjs run <spec>`, each batch through `runTestCommandAsync`: leftovers and browser rule judged per batch). `testPool.workers` of `.orchestrateur/pipeline.json` (1 to 8; default a quarter of the cores, 1 to 4). A red batch keeps its whole output, last.
- (server) Lever `suiteBudget`: a test command longer than `testPool.suiteMaxMin` (default 10 min, 1 to 120) is said in the log (`pipeline_suite_over_budget`) and reported to the chef once per step (`[SUITE TROP LONGUE …]`, slowest batches named). The budget never stops a suite (`testTimeoutMin` still does).
- (server) `selectForChanged` returns `via` (changed files that linked each selected test).
- Turn on: `node scripts/pipeline-enforce.mjs tuning <testFileCache|testPool|suiteBudget> on [<project>]` (read at each dispatch, no restart). Limit: declared `areas` keep their own command (not pooled).

## [0.200.0] - 2026-11-23

User question (2026-11-23): « Pourquoi [projet] a toujours un processus perdu d'affiché ? ». The chef had stopped a lane task by killing its dispatch.mjs (`taskkill /T`): the task file kept `running`, the lane log stayed in flight and the main log kept `lane_task … running` until that very lane was taken again by a new task. Result: « processus perdu » on the dashboard and a chef alert at every new turn of the musician (the alert key follows the main copy's turn).

### Added
- (server) `reapDeadLanes` (`scripts/lanes.mjs`): every lane task whose dispatch process is gone (pid dead, or reused by a later process: `laneTaskAlive`, start time checked by `process-identity.mjs`) is closed the way the next dispatch of that lane would (`recoverLane`: work committed and kept on its branch, diff archived, turn closed in the lane log, lane freed), with its cause: `lane_interrupted` + result in the lane log, `lane_task` `state: interrupted`, `cause`, `closedBy` (or `stopped_by`) in the main log. A lane held by another living process is never touched; nothing is killed.
- (server) Called by `dispatch.mjs` at every turn of a musician with lanes (before the lane choice), and by a server sweep every 60 s (`ORCH_LANE_REAP_SWEEP_MS`): a cheap read of the lane task files on the loop (`deadLaneCandidates`), the closing in a child `node scripts/lanes.mjs reap <projet>` (also usable by hand).
- (server) `kill-stalled.mjs <projet> --lane <n> [--reason …] [--by …]`: stops ONE lane task (its dispatch tree, its pid file, its lock holder), then closes it « arrêtée par le chef — motif » (`error_killed_by_conductor`, `stopped_by`, `reason`). The main copy and the other lanes are not touched. A lane without a task or a task waiting for an answer: exit 2, nothing done; `--lane 0`: 64.
- (server) Suite `_test_lane_dead_task_closed.mjs` (replay of the incident, living task kept, pid reuse, `kill-stalled --lane`, `lanes.mjs reap`, wiring).

### Changed
- (server) `recoverLane` takes `dead`, `cause`, `stoppedBy`, and removes the lane pid file of the closed task.

## [0.199.0] - 2026-11-23

User request (2026-11-23): « il faut une manière plus souple de relancer le serveur orchestrateur. Devoir attendre que tous les musiciens soient à l'arrêt est une contrainte trop grosse. Il faut que toute file lancée puisse continuer même en cas d'arrêt du serveur orchestrateur, et que lorsque le serveur redémarre, les fils sont récupérés. » First step: turns survive a stop or restart of the server, and the next server takes them back. Causes found: server.js spawned dispatch.mjs attached (libuv puts every attached child of a node process in a job object that kills it when node exits), `restart-orchestrateur.mjs` killed the whole process tree (`taskkill /T`), and the next server read every log from its end, so a turn that ended meanwhile was absorbed silently (no card, no wake, no queue drain, no relay).

### Added
- (server) `scripts/turn-survival.mjs`: the pump cursor `logs/pump-cursor.json` (last line processed in each musician's log, saved at once after a line with effects — result, question to the chef, chef ticket, lane end — otherwise within a second). At boot the background pump starts there: what was written while the server was down is read ONCE, with every effect (card to the chef, wake of the chef that awaited it, queue drain, NEEDS_CHEF_INPUT relays both ways). Older than 7 days, more than 64 MB, or a shorter log: from the end, as before, said in the console.
- (server) `scripts/notify-spool.mjs`: a message posted to `/api/notify` while the server is down (refused connection or no answer) is written to `logs/notify-spool/` and delivered by the server at boot and every 30 s (`ORCH_NOTIFY_SPOOL_SWEEP_MS`), in order. Every message carries a `notifyId` written on its event: a spooled copy of a message already in the log is dropped (never twice); a message the server refuses (unknown project) is set aside in `rejected/` with its reason. Used by `notify.mjs` (the musicians' callback: « mis en attente », exit 0), `dispatch.mjs`, the pipeline engine, `dual-run.mjs` and `swarm.mjs`.
- (server) `/api/version` serves `turnsSurviveRestart: true`. `prod-jump-restart.mjs` (manual jump and automatic release) restarts AT ONCE when the served server declares it, without the idle wait: the turns keep running and the new server takes them back. An older served server (turns attached to it) keeps the idle wait — so the first jump to this version still waits once.
- (server) Suite `_test_turn_survival.mjs`: pure rules, spool, no-wait jump, wiring, and end to end on a private instance of the real `server.js` with the real `restart-orchestrateur.mjs`: the server is stopped during a turn, the turn ends while it is down, a callback sent meanwhile is spooled, the new server takes the turn back (card to the chef, queued task launched, callback delivered), and one more restart processes nothing twice.

### Changed
- (server) server.js spawns every dispatch.mjs (queue drain, chef pool, direct dispatch, new session) detached.
- (server) `restart-orchestrateur.mjs` stops each server.js ALONE (`taskkill /F`, no `/T`) and its helper children with their tree, never a dispatch.mjs (`stopServers`, `stopPlan` of `server-instance.mjs`); the turns spared are listed in its output. The rule of 0.195.0 holds: every old server of the root is stopped and checked dead before one is started.
- (server) The NEEDS_CHEF_INPUT relays (musician → chef, chef → musician) are read by the background pump (every line once, resumed at its saved position) instead of the dashboard stream, which restarts from the end.
- (server) A chef pool ticket whose turn ended while the server was down is closed (`done_while_down` in the pool journal), never launched again.
- (server) Known limits: the interactive central terminal (`/ws/pty`, no client opens it today) still dies with the server; a turn launched by the server is no longer in its process tree (`kill-stalled.mjs` and the interrupt stop it by its own pid, as before).

## [0.198.0] - 2026-11-23

User request (2026-11-23): « Il semblerait que les discussions avec un musicien ne permettent pas d'enchainer sur des actions / tâches quand il faut. Il faudra y remédier. » At a project, a Discussion ended on a plan and two questions; the user answered « oui et oui », then « go pour la correction ». Each reply was classified alone, without the answer it replied to, so each became a new Discussion, which modifies nothing: the plan was never carried out (three runs in a row).

### Added
- (server) A user's direct reply to a musician (or a reply the chef relays, `[CHEF_ANSWER]`) is classified WITH the project's last Discussion answer when that Discussion is the project's latest run, finished, not followed up yet and less than a week old (`scripts/discussion-followup.mjs`, `followUpContext`). The classifier model reads the answer (its « ## Action proposée » section first, else its end, where the questions are) and says, by meaning, whether the reply decides the action prepared there (`"suite": true`).
- (server) Such a reply launches the action in the pipeline the model chose, with the user's decision verbatim and the Discussion's plan (`actionRequest`), without the user rephrasing anything nor going through the chef. The thread shows the reply as typed; the run's classification keeps `suite` and `followUpOf`; the Discussion's `run.json` is marked `followUp` and never relaunched by a later reply. A reply that asks something else stays a Discussion.
- (server) A Discussion that prepares an action proposes it explicitly: section « ## Action proposée » (what, on what, how it is checked) and a final « NEEDS_USER_INPUT: Je lance ? … » (`PROPOSE_ACTION_RULE`, both answer steps). Its answer and proposal are kept in `run.json.answer`; a Discussion of an older engine is read from its `reponse.md`.
- (server) Suite `_test_discussion_followup.mjs`: the exact production case replayed (old Discussion, « oui et oui »), the follow-up never relaunched, a question that stays a Discussion, no context without a recent Discussion.

### Security
- (server) The plan carried into the launched request was written by a model: it never counts as the user's own words (`userPart`, used by the engine's `userSaid`), so an authorization can only come from what the user typed.

## [0.197.0] - 2026-11-23

User decisions (2026-11-23): « psyAI : je valide tes propositions », then « arrête le teste en cours et passe à la modif directe qui diminue le volume des tests ». At a project, for a small fix, the « targeted » tests ran 84 test files out of 98 (79 requirement tests, ~15 min a step), the delivery then ran the whole suite, stopped at its time limit with no failing test and diagnosed as a failure with no test named (run p-20261123T142301-c48fbb, twice that day). Everything below applies only when the after-the-fact full run is on for the project (idle regression): it is what catches up.

### Changed
- (server) Targeted tests of a pipeline step are linked to a changed file DIRECTLY: the test imports it itself, or names it — requirement tests included, same rule. A test reached only through other modules (the 79 requirement tests reached through the project's server) is left to the full after-the-fact run; when the file has no direct test, the nearest ones run (smallest import distance). The step's log says how many were left (`deferred` of `pipeline_suite_targeted`). Measured on the real case: 84 → 5 test files. Without the after-the-fact run: the whole import closure, as before.
- (server) A file named only in a comment is no longer « read » by a test (`codeOnly`, used by `readersOf`): the 50 requirement tests whose header says « Requirement of … (docs/USER_REQUIREMENTS.md) » no longer count as readers of the registry, at a step nor at the delivery.
- (server) The delivery's release-tree check never runs the whole suite when the full run happens after the fact: it runs the tests that read what the release wrote, whatever their number, or defers them (said in the result) when no command can name them.

### Fixed
- (server) A delivery whose release-tree check is stopped at its time limit says so, with its duration (« arrêtée à son délai après N min, code null — suite trop longue / délai dépassé »), and passes the timeout to the diagnosis: cause `suite_timeout` (« Suite trop longue / délai dépassé », duration always given, read from the reason when the run's record is missing), never « no failing test named », and the step is paused at once instead of being replayed.

### Added
- (server) Suite `_test_lean_test_volume.mjs`. It also checks again that one heavy check runs at a time per project — already enforced by code (suite lock, 0.158.0: every test command of a project, targeted ones included, waits for the previous one); the three verifications seen on 2026-11-23 ran one after the other, the others waiting for the lock.

## [0.196.0] - 2026-11-23

User rule (2026-11-23): « des tests qui n'utilisent qu'un seul navigateur et une seule session : ça ne devrait pas être géré par l'orchestrateur ? tous les musiciens doivent appliquer cette règle », then « go pour la règle du navigateur ». 0.194.0 and 0.195.0 already close what a test command leaves open; this release adds the missing half: one test suite = ONE browser and ONE session. It also ships 0.195.1 below, never committed on its own (its delivery was refused only because `docs/TESTS.md` was not regenerated).

### Added
- (server) `scripts/browser-rule.mjs`: every test command launched through `test-process.mjs` (engine steps, delivery, release-tree check, clean copy, after-the-fact regression, `regression.mjs` suites, lane release check) has its browser launches counted, for every musician: the hook (`test-process-hook.cjs`) notes each browser a node process spawns (executable, profile, headless, test file) and the tree sampling adds the others (a browser sub-process, or a browser started by another browser — Edge hands over to a new process — is never a launch). More than one launch breaks the rule: said at the end of the test output, in the musician's log (`system/pipeline_browser_rule`), and in the ledger `logs/browser-rule.ndjson`. The result carries `browserRule {ok, launches, profiles, enforced, shared, instances}`.
- (server) Shared browser provided by the orchestrator: `.orchestrateur/pipeline.json` → `"browser": {"shared": true}` starts ONE headless browser (Edge, else Chrome; `ORCH_SHARED_BROWSER_EXE`, or `browser.exe`) before the test command, gives its address in `ORCH_BROWSER_CDP` / `ORCH_BROWSER_WS`, and kills it with its profile after the command (guarded by `browser-guard.mjs` if the launcher dies). Never counted as one of the suite's launches; an inner command reuses the outer one's.
- (server) `"browser": {"enforce": true}`: a test command that launches more than one browser is RED (`ok: false`), the step's reason says « tests verts, mais règle du navigateur NON RESPECTÉE ». Set by a project once compliant, so the rule never regresses.
- (server) Nested test commands (`regression.mjs` runs each suite through `test-process.mjs`): browsers counted by an inner command are never counted again by the outer one (`ORCH_BROWSER_ACCOUNTED`).
- (server) The rule is told to every musician turn that writes tests or code, any provider, never the chef (`data/browser-test-rule.md`, injected by `dispatch.mjs` with the code principles).
- (server) `node scripts/browser-rule.mjs audit [--project p] [--json] [--md <file>]`: read-only static audit of every project of `config.json` (launch sites in tracked test files, helpers that wrap a launch counted where they are called, session-scoped pytest fixtures, shared-browser use, `browser-rule: exempt <reason>` marker) plus the last ledger observation, with the fix for each non-compliant project. `ledger [--n N]` lists the latest observations.
- (server) Suite `_test_browser_rule.mjs` (fake browser executable, real Edge for the shared browser, real `dispatch.mjs`).

### Changed
- (server) `BROWSER_NAMES` lives in `browser-rule.mjs`, re-exported by `test-process.mjs`; `_test_headless_browser_guard.mjs` carries the exemption marker (it tests the launcher itself).

### Fixed
- (server) The requests-registry sweep worker (0.195.0) is created on its first pass, no longer when `server.js` loads: the queue-drain block evaluated by `_test_queue_api.mjs` no longer needs it (the suite crashed at load with `createSweepRunner is not defined`), and no worker thread exists before the first sweep.
- (server) `_test_stale_run.mjs` copies `browser-rule.mjs` with `test-process.mjs`, which now imports it (8 KO: module not found in the sandbox copy).
- (server) No more console windows flashing open and shut (user request 2026-11-23: « Il y a plein de fenetres node qui s'ouvrent et se ferment, de quoi s'agit-il ? », then « ok » to the fix). On Windows, a console program started by a process without a console (detached child, WMI launch) got a new visible console. New `scripts/no-window.cjs`: loaded by every repository file that uses `child_process` (server, scripts, test launcher, suites, test doubles: 228 files), it makes every `spawn`, `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync` and `fork` default to `windowsHide: true` (an explicit `false` is kept, the caller's options are never mutated, ESM named imports follow through `syncBuiltinESMExports`) and hands itself to node children through `NODE_OPTIONS --require` (so `node -e …` and other non-repository node processes hide their own children too; the native `claude.exe` ignores it). The three `Win32_Process Create` launches (auto-release watcher, deferred chef action, prod-jump restart) go through `wmiCreateScript` (`ProcessStartupInformation` with `ShowWindow` 0). Not covered: the detached command the musicians' prompt suggests they run themselves. Suite `_test_no_window.mjs` (static check of every launcher, call shapes, live child).

## [0.195.1] - 2026-11-23

User decision (2026-11-23): « on ne peut pas bloquer une livraison à cause d'un README, sors le de la règle sur les tests ». The program delivery refused the 6 /traduction deliveries of the day of a project whose `versionFiles` list its README (badge `version-X.Y.Z` and « current version **X.Y.Z** »).

### Fixed
- (server) A README is never a condition of a delivery: listed in `versionFiles` (or found by the « Version : » convention, or declared in `versionMentions`), it is a soft mention, updated at best — every line naming « version » that shows the old version gets the new one (shields.io badge, « current version **X.Y.Z** », « Version : X.Y.Z ») — and, when it cannot be updated (no version line, file missing), a warning goes to the report (`versionWarning`, event `system/pipeline_version_warning`, Traduction and Exploitation reports, note of the program's Livrer), never a refusal nor a pause. The real version files (pyproject, package.json, `__init__`, gradle…) stay checked and rewritten exactly as before (`realVersionFiles`): the Livrer criterion, `bumpedInRun`, `releasePlan`. Lane releases update the README the same way.
- (server) Suite `_test_readme_never_blocks.mjs` replays the real case ([projet], 2026-11-23).

## [0.195.0] - 2026-11-23

User requests (2026-11-22): « manifestement le process n'est pas bon. Commences par nettoyer ce qui n'a pas lieu d'être lu à chaque fois par le chef » … « N'espace les vérifications, mais rend le système plus intelligent pour qu'il ne soit plus pollué », then « 1. oui » to the chef's proposal after the production server froze for 78 s (hundreds of small files re-read synchronously on every sweep) and the watchdog stacked up to 8 `node server.js`.

### Added
- (server) Requests registry hygiene (user request 2026-11-22, « rend le système plus intelligent pour qu'il ne soit plus pollué »): a request with no activity for 24 h that waits for no living musician (`à_traiter`, `garée`, `attend_utilisateur`, or `suivie` whose tasks all wait on a pause / question) is closed by the sweep (`abandonnée`, `autoClosed` with the state it left and the reason); a task `en_cours` whose musician has had no living turn nor queue entry for it for 6 h is closed too. `requests.mjs retry <id>` reopens a closed request in the state it left (and relaunches a parked one), `retry <id>#n` relaunches a closed task. ONE recap a day of these closings goes to the chef (`[RÉCAP REGISTRE]`, supervision source), never a ticket per request.
- (server) A chef turn opened by the machine (wake-up, relayed question, alert or notice of the server, a musician's report) is no longer a request to follow: closed as soon as its turn ends (`systemClosed`; a failed one stays reopenable by `retry`).
- (server) Finished requests are archived 24 h after their last change in `logs/requests/archive/<YYYY-MM>/`: `listRequests` lists only the open and recent ones; `show`, `retry`, `recheck` and the chat tags still find archived ones; a reopened request goes back to the registry's directory.
- (server) `scripts/sweep-worker.mjs`: the requests reconcile, the unapplied chef answers and the file part of the chef alerts run in persistent worker threads — never on the server's event loop. Same frequencies as before (60 s, 30 s, 30 s); a pass still running makes the next one skip; a pass over 10 min has its worker terminated.
- (server) `scripts/journal-cache.mjs`: a musician's activity journal is built from the end of its log without ever reading the same bytes twice (4 → 64 MiB window), parsed in slices that let the event loop run, then kept warm in the background for every musician (only the appended bytes are read): opening a sheet reads at most a minute of log.
- (server) `scripts/run-index.mjs`: an incremental index of `logs/runs/` (one per process, kept by the sweep worker): a pass lists the folder once and re-reads a `run.json` only when new or changed (mtime, size); active runs are examined every pass, finished ones in rotating slices of 50. Used by `unappliedChefAnswers`, the chef pause alerts and the auto-answer (`latestRunOf`). Same sweep frequencies as before.
- (server) `scripts/server-instance.mjs`: `server.js` takes `logs/server.lock` before anything else; a second `server.js` of the same root exits at once (code 0, « instance refusée » in `server-debug.log`). A dead holder, or a pid reused by a newer process (`scripts/process-identity.mjs`), is taken over.
- (server) `scripts/headless-browser.mjs` (`launchHeadless`) and the detached `scripts/browser-guard.mjs`: a headless browser started by the regression browser stage or the Design capture never outlives its launcher; its temporary profile is removed, even on failure or kill.
- (server) Suites `_test_run_index.mjs`, `_test_server_single_instance.mjs`, `_test_headless_browser_guard.mjs`, `_test_registry_hygiene.mjs`.

### Changed
- (server) A reconcile pass has a time limit (5 s); requests not examined are taken first by the next pass. The reads of a dead chef turn's result and of `offsetAtTime` are charged to the pass budget.
- (server) The chef's single-turn context lists the open requests only, most recent first, at most 10 (`openRequests`).
- (server) `/api/project/:name/events` reads the log tail asynchronously; `unappliedChefAnswers` and the chef pause alerts parse a `run.json` again only when it changed.
- (server) `restart-orchestrateur.mjs` finds EVERY `server.js` of its root (lock holder, command line, port listener), kills their trees, checks they are dead (a survivor ⇒ exit 2, nothing launched), then launches the absolute path; a new server still starting after the wait ⇒ exit 5, left running. `start.ps1` launches the absolute path too.
- (server) The watchdog (`watchdogDecision`) waits for a slow start (instance under 10 min old, or its files moved in the last 3 min, at most 30 min) instead of launching a second server; an unreadable process list never triggers a restart; every decision is logged with its reason.

## [0.194.0] - 2026-11-23

User request (2026-11-23): « si c'est modifier le pipeline pour que tout teste qui lance un navigateur headless le ferme quand il a fini alors c'est à Orchestrateur de le faire […] je ne comprends pas pourquoi tu laisses rejouer des tests qui ne servent à rien et qui font perdre énormément de temps ». At [projet], tests left headless browsers open: the browser held the test command's output, so the suite never ended (stopped at its 25 min timeout, no test failing); the timeout killed only the shell (`spawnSync` with `shell: true`), the browsers survived, and the same step was replayed as is, run after run, for hours. Reproduced here: a detached process sharing the output of a command that already ended keeps `spawnSync` waiting until that process dies.

### Added

- (server) `scripts/test-process.mjs`, the one launcher of a project's test command (`runTestCommandSync`, `runTestCommandAsync`): every process the command starts is tracked (process table sampled every 5 s, identity = pid + creation time; a process whose parent died stays the command's; between samples, `scripts/test-process-hook.cjs`, loaded into every node process of the command through `NODE_OPTIONS`, notes each child it starts, and the command runs with its own temp folder, so a browser whose profile lives there is recognized). The command is over when its own process exits: output still held after 3 s = a process left behind (`heldOpen`). At the end, normal or at the timeout, every tracked process still alive is killed and named (`leftovers`, browsers first, with the test that started them) in the output. `ORCH_TEST_TREE=0`, `ORCH_TEST_PRIVATE_TMP=0`, `ORCH_TEST_HOOK=0` turn the parts off; `ORCH_TEST_TREE_SAMPLE_MS`, `ORCH_TEST_TREE_GRACE_MS`.
- (server) Every launcher goes through it: engine steps, delivery and scanners (`runCommandTicking`, `runCommand`), the release-tree check, the test-list guard, the clean-copy check, the after-the-fact regression runner, `regression.mjs`'s suites (`suite-runner.mjs`), the lanes' release check, the onboarding check.
- (server) Engine: a step whose suite did not end by itself with no failing test named (timeout, or output held by a leftover process) is never replayed as is: it pauses after that attempt (`system/pipeline_suite_stuck`). Leftovers closed after any test command are written in the musician's log (`system/pipeline_leftover_processes`). The reason given to the step and the pause names them.
- (server) Pause diagnosis: cause `lingering_process` (« un processus lancé par les tests est resté ouvert »), menu « corriger la fermeture » (the step is told which test starts what, and to close it at the end of each test) and « abandonner » — never « relancer l’étape » nor « allonger le délai ». A process pause: the chef can settle it.
- (server) `scripts/targeted-tests.mjs`: `report` lists, for the whole fleet, whether each project's targeted test command is declared, deduced or missing (whole suite at every step), with a command read from the project; `set <projet> "<cmd {files}>"` checks the command on ONE test file, writes the line in `.orchestrateur/pipeline.json` and commits that file alone (no push), refused while the project has a turn, a lane or a pipeline run in progress or paused.
- (server) `scripts/_test_test_process.mjs` (serial): pure rules, real leftover processes (sync and async launchers, regression suites, hung command, orphan never sampled), every launcher wired, the diagnosis, a real pipeline run paused after one attempt with the leftover dead, the targeted command deduction and the declaration tool.

### Fixed

- (server) Targeted tests deduced from a `node --test` script no longer keep the script's own paths or globs (« node --test "tests/*.test.mjs" » + the files ran the whole suite: 5 projects). Deduced now also: pytest behind any interpreter (a project's `.venv`), npm scripts running vitest, jest or mocha (through `npx`), Gradle test tasks followed by options (7 Android projects).
- (server) An Incident whose start suite is held open by a leftover process does not « reproduce the problem ».

## [0.193.1] - 2026-11-23

Incident (2026-11-22, [projet], twice): `git write-tree` (step « tests ciblés ») then `git hash-object -w --stdin-paths` (start of a resumed run) stayed 5 to 11 minutes with no CPU; the turn went STALLED until the chef killed git by hand. Request: « Chaque appel git de l'orchestrateur doit avoir un délai et une entrée fermée, et s'il échoue, l'erreur doit remonter clairement au lieu de figer le tour. »

Cause found: (1) on this machine `git` resolves to the Git for Windows launcher `Git\cmd\git.exe`, which starts the real git as a child and waits with 0 CPU — the process the chef killed; the real git kept running, orphaned; (2) the real git was slow, not stuck: the engine's snapshot ran `hash-object -w` on EVERY file and the suite lock rebuilt a git tree from an empty index (`add -A` + `write-tree`), and git « refreshes » every existing loose object it writes again (permission change + date, ~30 ms each); [projet] has no pack (2 280 loose objects), so each call took 20 to 60 s idle and minutes under the load of parallel suites; (3) none of these calls had a time limit. Stdin was not the cause (it was already closed), it is now guaranteed.

### Fixed

- (server) `scripts/git-run.mjs`, the one way the orchestrator runs git (`gitSync`, drop-in for `spawnSync('git', …)`): the real binary (the launcher `Git\cmd\git.exe` / `Git\bin\git.exe` is replaced by `mingw64\bin\git.exe`), stdin always closed unless input is given, no prompt (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`), a time limit per call (3 min, 30 min for commands that run hooks or the network; `ORCH_GIT_TIMEOUT_MS`, `ORCH_GIT_LONG_TIMEOUT_MS`), and at the limit git is killed WITH what it started, the result says in plain words which command, where and after how long, and the registered reporters are told. Every git spawn of the scripts goes through it (36 files; `execFile` callers and the typed operations use `gitBinary()`).
- (server) Pipeline engine: `snapshot()` writes only the objects the store lacks (hash, then `cat-file --batch-check`, then `hash-object -w` on the missing ones): an existing object is never refreshed; [projet]: minutes → 0.6 s. A git that does not answer makes it throw a clear `GitFailure` (never an empty or wrong fingerprint), and the « is it a git repository » check of a run no longer reads a silent git as « not a repository ».
- (server) Engine entry points (`runPipeline`, `answerPausedRun`) are guarded: every git time-out is written in the musician's log as it happens (`system/git_timeout`), and a git failure ends the turn with `system/pipeline_git_failure` and an error result `error_git` that says the cause and that « continuer » resumes at the interrupted step — instead of a frozen turn or a crash.
- (server) Suite lock: the « same content ⇒ reuse the report » identity is a content fingerprint computed without writing anything in the repository (`contentFingerprint`: listed files and their hashes), no longer a git tree built from an empty index; [projet]: 6 to 60 s → 0.5 s per test run. `worktreeTree` (item review) starts from a copy of the checkout's own index (file dates known), so only changed files are rehashed.
- (tests) `_test_pipeline_onboard.mjs`, `_test_new_project_service.mjs` and `_test_traduction.mjs` use private suite locks (`ORCH_SUITE_LOCK_DIR` in their temporary folder): run on their own (outside `regression.mjs`), the clean-copy check of onboarding waited for the machine-wide « complete suite » slot held by a real pipeline run of another project, and the suite timed out (first delivery attempt of this fix, 2026-11-23).

### Added

- (server) `scripts/_test_git_hang.mjs`: no direct git spawn left (static scan), a git that never answers and whose grandchild holds the pipes is stopped with it at its limit, closed stdin, real binary and limits, the engine's clear error in the musician's log, objects not refreshed by the snapshot, the suite lock's fingerprint.

## [0.193.0] - 2026-11-23

User request (2026-11-22): « Il faut absoluement et urgement faire un pipeline adapté à une traduction de texte. Ce n'est pas possible de perdre autant de temps. Fais le au plus vite ». Reworking the text of a 2 500-word tale (source in modernised spelling, aligned translation, lexicon, double review, EPUB and PDF rebuilt) had gone through the complete Development in TDD: 9 items, each Red → Green → Refactor → Review with 3 to 7 min of book rebuilds, more than 2 h for one book.

### Added

- (server) Pipeline « Traduction » (`scripts/translation.mjs`, catalogue, tab « Traduction » of the Models page with three cases: `traduction.traduire`, `traduction.relire`, `traduction.corriger`): CONTENT work, no TDD cycle. One model turn does all the work (establish or correct the source text, translate, align, glossary or lexicon, notes); the CODE checks it: only content files changed (never a code, test or script file; `contentGlobs` when declared), every changed text file intact (valid UTF-8, no U+FFFD, no double-encoded accents such as « Ã© », valid JSON / JSONL), no aligned pair with one side empty, the glossary the turn declares (« ## Glossaire », « source → cible ») applied to every changed pair, the target (« ## Cible ») valid and existing, the project's declared fast checks green (a JSON `failures` field read when the command always exits 0). Problems already there before the turn are never blamed on it. A refused attempt is undone and redone.
- (server) An independent review (separate session, its own case) lists only what must still change; the list is the work of ONE correction round, bounded by the review budget (2 by default), then a process pause (decided by the chef when `chefPauses` is on). Review points are work, not defects reported to the chef at each round.
- (server) Delivery by the program (`traduction-livrer`): rebuild the declared deliverables (`traduction.build`), the project's checks again, the delivery tests ONCE (`traduction.deliveryTests`, else the project's test command), then a patch version, the turn's CHANGELOG text and one commit (hooks run, never a push). A failed build or check is the work of one more correction round within the same budget.
- (server) `HORS_TRADUCTION: <why>` from the model (code needed): the run ends, its changes undone, with how to split the work (code by the Development, content by /traduction).
- (server) Project declaration `.orchestrateur/pipeline.json` → `traduction {target {pattern, exists}, checks, build, deliveryTests, contentGlobs, env}`, `{cible}` replaced by the validated target; without it, sensible defaults (any non-code file, no project checks, the project's test command once).
- (server) Switch `traduction` (`pipeline-enforce.mjs tuning traduction on [<projet>]`, off by default, frozen in run.json): offered to the classifier with a rule of MEANING (content work on texts and their translation → traduction, never dev nor redaction; changing the code that builds them → dev), prefixes `/traduction`, `/traduire`, `--pipeline traduction`; in service on every project in service, like Exploitation. Off = exactly as before (`/traduction` still means Rédaction, `--pipeline traduction` refused 64).
- (tests) `scripts/_test_traduction.mjs`: pure checks, Models page, switch and classification, a tale-like run (a refused attempt, one review, one correction, delivery), a failed build → one correction round, a code file refused and HORS_TRADUCTION, the correction budget exhausted → pause. Fake claude: `FAKE_PIPE_JSON[step].rounds` (the n-th call plays the n-th spec).

### Fixed

- (dashboard) Queue of a musician (pane): a live repaint (snapshot, event) rewrote the rows and the row that had the keyboard focus lost it, so Enter or Space did nothing (seen as the `queue-item-detail` browser check failing under load). The focus now goes back to the same entry after each repaint; the check forces a repaint before Enter. The browser check `attach` now waits for the server to accept its send (the strip and the bubble are optimistic): under load its upload finished during `send-failed-keeps-all`, whose 503 then restored the other check's attachment and pipeline.
- (tests) Models page on mobile (`models-mobile`, `models-reco-mobile`) accept the 21 pipeline tabs; `_test_prompt_suggestions.mjs` names the 3 `traduction.*` cases (no suggestion yet, 34 cases without one); `_test_release_tree_check.mjs` requires the final-tree check on every program delivery of the engine (Livrer, Exploitation, Traduction).

## [0.192.2] - 2026-11-22

Incident (2026-11-22): during Claude's weekly limit (« You've hit your weekly limit · resets 8pm (Asia/Jerusalem) · out of usage credits »), three pipeline runs set their items aside « refusé par les vérifications automatiques » or paused on a step « refusée 2 fois », then asked process questions; the last one reached the user as « Cause non établie par le code : You've hit your weekly limit… ». User's answer: « tu ne me donnes pas les infos suivantes pour te répondre. soit tu corriges le processus et tu me donnes à partir de maintenant plus d'info, soit tu y réponds seul ».

### Fixed

- (server) A usage limit is recognised whatever its wording and window: the CLI's structured signals are read first (`rate_limit_event` with `status: rejected` and its exact `resetsAt`, error result `api_error: usage_limit_reached` / 429 `rate_limit_error`, assistant `error: rate_limit`; `limitFromEvents` of `scripts/claude-limit.mjs`), then the text (« you've hit your … limit » for any window — weekly, session, Opus weekly…, « out of usage credits », and other providers' exhausted quotas). Applies to the fleet limit marker and failover of `dispatch.mjs` (with an explicit model: refused with the reset time, never a fallback) and to the engine's infrastructure check (`infraFailure` of `model-backoff.mjs`, step logs read by `readBranchLog`). Only a failed turn qualifies: a good answer that quotes these words never does.
- (server) A run hit by a usage limit is never refused nor failed: no attempt counted, no item set aside, no defect. It pauses « infra » (limit hold) with the reset time and asks NOTHING — no `NEEDS_USER_INPUT`, no `NEEDS_CHEF_INPUT`, no notification, the awaiting chef is not woken (`limit_hold` on the result, `awaitedWake`); the run says what happened and when it resumes (`limitHoldText`). It is relaunched by itself after the reset (or as soon as the quota is back); a limit with no known reset time is retried every 30 min with no end (`scripts/infra-retry.mjs`). « continuer » still resumes it earlier.
- (server) A process question that reaches the user carries what is needed to decide: after the answers and the recommendation, the real cause in plain words (an unknown cause names the step and quotes its last message), then the effect of EACH answer and why the recommended one (`menuQuestion`, `diagnosePause` of `scripts/pause-diagnosis.mjs`). The exact message of the incident is now diagnosed as a usage limit.

- (tests) The isolated test instance is given 120 s to start (was 45 s): it boots in ~20 s on an idle machine (synchronous debug-log appends are slow on this disk), and under the load of the suites the HTTP stage failed with « l’instance de test ne répond pas » and an empty server.out, nothing being wrong (`waitUp` of `scripts/_regression_sandbox.mjs`).

### Added

- (server) `scripts/_test_limit_never_refusal.mjs`: production events replayed (fake claude `FAKE_CLAUDE_INFRA_FILE` cause `weekly`, `skip`), a complete Development run hit in the middle of its items then relaunched after the reset and finished, endless retries of a limit, the question line.

## [0.192.1] - 2026-11-21

Incident: the full non-regression run during the user's inactivity was red on commit f85a058 (`suite:_test_suite_lock.mjs`, « suiteMax = 2 : deux projets tournent ensemble »).

### Fixed

- (server) `_test_suite_lock.mjs`: the checks that expect two suite runs to overlap (targeted run exempt from the global cap, `suiteMax = 2`, `ORCH_SUITE_LOCK_HELD` of the same project) no longer depend on both worker processes starting within 900 ms. Under the load of a full regression the two workers started 5.7 s apart, so a correct lock was reported as serialising. Each run now waits inside the lock until its peer has started (`ORCH_TEST_PEER`, 30 s at most): a lock that wrongly serialises still fails, the peer starting only after. The suite-lock code itself was not at fault and is unchanged.

## [0.192.0] - 2026-11-20

User requests (2026-11-20): « Tu viens de me donner accès à un fichier index.html et je peux l'ouvrir quand je click dessus. A part que je ne peux l'ouvrir que comme fichier texte. Il faut, quand c'est ce genre de fichier, me le servir en http, ou le montrer en html. Il faut que je puisse le parcrourir et naviguer s'il contient des liens. » (an `index.html` of mockups cited by the chef opened as plain text only), then « Pour les fichiers index.html et compagnies, peut-être que l'orchestrateur peut avoir un serveur web, donc le répertoire racine à servir contiendrait des liens symboliques (ou équivalent windows) dans un répertoire spécifique par musicien. Ainsi il y a un serveur pour tous les musiciens, et chaque musicien peut facilement exposer ses docs. Toutes les documentations, écritures, ... sauf code (équivalent des artefacts en fait) doivent apparaitre ici ».

### Added

- (server) The fleet's documents web server (`scripts/doc-site.mjs`): ONE http server of the orchestrator process, on its own port (`config.json` → `docSite.port`, default **7790**; `docSite.enabled: false` turns it off; `ORCH_DOC_PORT` for the tests), hence another origin than the dashboard. Its root `docs-site/` (gitignored) holds one folder per musician made of directory JUNCTIONS (no admin rights needed) to that project's documents folders: `docs/`, `builds/<project>/`, every folder holding a deliverable cited by its turns (artifacts index), every folder of a cited HTML page (linked on demand). Never the project's root, never a folder of code, tests, dependencies or tooling, never sensitive data. Links refreshed 30 s after start, then every 10 min; a musician gone from the fleet loses its folder; a junction is only ever unlinked, never deleted recursively (its target is never touched).
- (server) Served: HTML pages RENDERED with their relative resources (CSS, scripts, images, fonts, other pages) so links work; a folder serves its `index.html`, else a listing of its documents (pages, Markdown, text, PDF, office files, images, videos, sounds, APK; never css / js / json, never code); `?liste` forces the listing; the root lists the musicians. Untrusted content: every HTML page has `Content-Security-Policy: sandbox` without `allow-same-origin` (opaque origin), `connect-src 'none'`, `form-action 'none'`, resources only from the site; listings and other files are sandboxed without scripts; `Referrer-Policy: no-referrer`, nosniff; read-only (GET / HEAD); only the types of `SERVED_TYPES`, never executed on the server; byte ranges for videos; the dashboard's network guard (loopback + Tailscale); every path goes through OUR junctions only, a junction planted by hand is refused, then `file-access.mjs` (secrets, `..`, links below the target, 8.3 names) and the code-folder rule.
- (server) `GET /api/identify`: the `file` block of a cited HTML page carries `view`, its address on the documents site, built per request on the host the client used (127.0.0.1 or the Tailscale address). `GET /api/doc-site` (site address and each musician's folder; `?go=1` redirects there), `docSite` in `GET /api/project/:name/artifacts`.
- (server) Dashboard: the identifier overlay of an HTML page shows « Ouvrir la page » (new tab, rendered and browsable); « Texte brut » keeps the text viewer. Menu ⋮ « Documents des musiciens (site) »; « Artefacts » tab: « 📚 Site des documents de <musicien> ».
- (android) 1.15.0: « Ouvrir la page » opens the rendered page in the phone's browser (only an address on the orchestrator's host); « 📚 Site des documents » in the « Artefacts » tab.

### Fixed

- (tests) Browser check `models-reco`: its cleanup (routing file removed, page reloaded, back to the thread) now runs in `finally`; a KO there left the Models view and its routing file behind and made `api-keys-view` fail in cascade. Its « compte rendu » wait is a 25 s ceiling instead of 8 s (13 KO « pas de compte rendu » on a loaded machine since 2026-10-21).
- (server) `kg.mjs` read any unreadable `model-routing.json` (not only a missing one) as an empty file: a read racing another process's atomic rename made the memory switches look off (browser KO `kg-tab-mobile` « kg.mode = off » right after its fixture turned the mode on), and a write after such a read would have dropped every model choice of the file. Now only a missing file is new; other errors are retried, then reported, and nothing is written.
- (tests) `regression.mjs`, HTTP stage: a read (GET / HEAD) of the test instance that fails at the connection level (« fetch failed ») is retried twice, and the network cause is now written in the KO detail. On 2026-11-21 `pipeline-limits` was KO « fetch failed » while the instance was alive and never received the request (same pair of checks as the targeted run cut by the Windows Update reboot of 2026-11-20 23:29 UTC); a dead instance still fails.
- (tests) HTTP check `pipeline-catalog`: it read the musician's last `result` as soon as `run.json` said « done », before the run's own result line was written, and so judged the PREVIOUS turn's text (KO « synthèse sans source : ✓ omega — pipeline Développement léger terminé », 10 times since 2026-10-26). It now waits for a result written after its own dispatch.
- (server) A refused attachment (413, partial file up to 500 MB) was removed by ONE silent `fs.unlink`: when Windows still held the just-closed file (antivirus, indexer), it stayed for good (two `.mkv` of 406 and 270 MB found in old test instances; HTTP KO `attach-mkv-500` « fichiers refusés laissés sur le disque », 10 times since 2026-10-22). Now `unlinkRetry` (`scripts/atomic-file.mjs`, asynchronous, retries on EPERM / EBUSY / EACCES for 60 s, a final failure logged). Root cause of the slowness: the upload ignored backpressure, so on a slow disk up to 500 MB piled up in memory and were written in one giant write that the refusal had to wait for (the partial file was still growing 20 s after the 413). The request is now paused until the file catches up.
- (server) The documents site's sweep lists every project's artifacts inside the server; a cold read of the real fleet logs held the event loop up to 3.7 s per project (70 s for 43 projects, measured read-only on the production logs). `artifacts.mjs` now gives the loop back every 30 ms (`breather`) while reading a log and checking cited files: worst block 162 ms, whole sweep 8 s.
- (tests) Browser check `models-reco`: its page reloads wait for the DOM only (`.brand` is awaited next), 60 s at most; the dashboard's full « load » exceeded 30 s on a loaded instance.
- (tests) Browser check `reply-below`: it now targets its own bubble by its text; a chef message arriving live meanwhile added a second bubble and the strict locator found two « répondre » buttons.

### Notes

- A document at the very root of a project (README.md…) is not on the site: the root folder is never linked (it would expose the code).
- Server restart needed (documents site, routes); the dashboard client is read from disk.

## [0.191.1] - 2026-11-20

Reported by a Python project (2026-11-20) while delivering its management site (declared in `.orchestrateur/pipeline.json`, `operations.services`, `restartOnDelivery`): « l'orchestrateur ne sait pas lire le numéro de version d'un projet Python comme celui-ci, donc il ne voit jamais de nouvelle version ». User context: the site must stay served up to date.

### Fixed

- (server) `service-rollout.mjs` (`projectVersion` → `pythonVersion`): after package.json and the gradle `versionName`, the delivered version of a Python project is read from `pyproject.toml` `[project].version`, then `[tool.poetry].version`, then `setup.cfg` `[metadata].version`, then `__version__` of the package's `__init__.py` (`src/<pkg>/` or `<pkg>/`, the pyproject's own name first). Section-aware (a `version` key of another section never counts); a dynamic or `attr:` version falls through. A new Python version is therefore detected and its declared service restarted when nobody uses it. Checked on the reporting project: 1.9.1 read.

Tests: `_test_auto_release.mjs` §6b. No restart needed: the sweep is launched detached by `dispatch.mjs` at the end of each turn.

## [0.191.0] - 2026-11-20

Chef report (2026-11-20): production served 0.188.1 while 0.189.0 then 0.190.0 had been installed for ~20 h (`restartRequired: true`); the restart « when the fleet is idle » never came. User, verbatim: « je ne vois toujours pas le site de gestion des livres traduits dans la liste des artifacts de collection_trad » (the fix was delivered but not served).

Diagnosis (journals `logs/prod-jump/v0.189.0-…` and `v0.190.0-…`, 287 + 25 idle checks, none idle): a lane of one musician whose turn had died (process and lock holder dead, log still « in flight », reported STALLED) held 286 of 287 checks by itself; the dev musician's own long turns (251 checks), and other real turns (65, 7). The chef was already excluded. Two waiters (0.189.0 and 0.190.0) polled side by side.

### Fixed

- (server) `prod-jump-restart.mjs`: only LIVING work keeps the restart waiting (`workOf`, `fleetWork`). A turn whose process is known dead (main copy `pidAlive: false`, lane `deadInFlight`) cannot be killed by a restart: it is logged as « ignorés (processus mort) » at every check, never waited for. A living process (turn, lingering process after its result, living lane, turn without a known pid) still holds it; an older fleet-status without `logState` / `lanes` keeps the previous rule. A lane's silence no longer labels a living main turn STALLED.
- (server) A superseded tag (newer jump or rollback) now stops its waiter at the next check, not only once the fleet is idle.

### Added

- (server) « RELEASE NON SERVIE » alert to the chef (`notServedText`): after 2 h without a restart (`--alert-after-ms`), then every 6 h (`--alert-every-ms`), with the installed version, how long, the living turns holding the restart, the ignored orphans and the choice: wait (restart by itself once idle) or restart now (`restart-orchestrateur.mjs`, which stops the listed turns). Nothing is ever interrupted without that decision; the 24 h give-up is unchanged.
- (server) `node scripts/lanes.mjs recover <projet> <couloir>`: closes a lane whose turn died the way the next dispatch would (`recoverLane`: work committed on its branch and archived, turn closed in the lane log, `lane_task interrupted` in the main log, lane freed). Refuses (3) while a living turn holds the lane, does nothing (2) if there is no interrupted task. Never kills a process.

Tests: `_test_prod_jump_release.mjs` §2b (rows shaped like that morning's fleet-status), `_test_parallel_lanes.mjs` §10. No restart needed: the waiter is launched per jump from the dev copy, `lanes.mjs` is a CLI.

## [0.190.0] - 2026-11-20

User report (2026-11-20), verbatim: « j'essaie d'atteindre les fichiers pour vérifier les mises en page, et je suis sur l'application mobile. je ne vois pas d'onglet artefact, je ne vois qu'un onglet file qui pourrait correspondre, mais son contenu est vide. donc je ne peux pas y accéder à partir de mon téléphone portable, de l'application. corrige ». The « Artefacts » tab (0.186.0) existed on the web only; the app's « File » tab is the musician's QUEUE (« file d'attente »), empty when nothing waits.

### Added

- (android) App 1.14.0 (versionCode 44): « Artefacts » tab in a musician's detail, same API as the web (`GET /api/project/:name/artifacts`, files only by id through `…/artifacts/file?id=`). The project's sites first (PC address, phone address, state), then links and deliverable files (APK, images, videos, sounds, documents) with type, size, date, origin turn; filter by type. Opened INSIDE the phone: PDF rendered by Android's `PdfRenderer` (pages fit to width, a touched page full screen with pinch zoom and double tap), images full screen with zoom, video, sound, text, and « ⛶ Plein écran » for the whole phone screen; « Ouvrir avec une app » (the other app sees the real file name) (download into the app cache, shared read-only through the FileProvider: PDF reader, office app, APK installer) and « Télécharger » (phone's Downloads). Same names shown with their parent folder (three `interior.pdf`). Pure rules in `data/Artifacts.kt` (JVM test `ArtifactsTest`).
- (android) A 127.0.0.1 / localhost address is never handed to the phone: it becomes the site's phone address served by the server (`tailscale serve` https, else the machine's Tailscale name when the service listens on the network), same path and query; with none, « accessible seulement depuis le PC » and the reason.
- (server) A folder a turn's result cites AS A FOLDER (quoted, ending with a separator, e.g. `docs/verification-mise-en-page/2026-11-20/avant/`) lists its direct deliverable files (`DIR_MAX_FILES` 60, the 20 most recently cited folders, never recursive, each file judged like a cited file: whitelist, refused folders, sensitive data, real path). Layout checks reported as folders were unreachable. Web and app alike.

### Fixed

- (server) The artifact index is kept on disk (`logs/artifacts-index/<project>.json`, written atomically, unreadable = read again from the log): a restart no longer drops what was cited before the first-read window. The first read without saved state takes the last 64 MB (was 16 MB): a busy musician's log grew 78 MB in a day and the result citing its layout PDFs was 33 MB from the end. Restart needed (route).
- (android) The queue tab is named « File d'attente » (was « File », read as « Files »); empty, it says the produced files are in « Artefacts ».

## [0.189.0] - 2026-11-20

### Added




### Fixed


- (server) A finished lane task could stay off the integration branch while its musician reported it delivered (user report 2026-11-20: « Le tab artifact ne contient pas le lien vers le site de gestion des livres de [projet]. Je croyais que le correctif était passé sur orchestrateur »). Cause: `docs/TESTS.md`, rewritten by every release, made two parallel deliveries conflict, so the integration paused on a conflict and the two tasks of 2026-11-19 (clean copy-paste, project sites) never reached dev nor production. `scripts/lanes.mjs`: files the integrator regenerates (`REGENERATED_ON_INTEGRATION`, the test list) merge without conflict, are put back to the integration side and regenerated on the release tree; every paused integration is recorded (`logs/lanes/<p>/unintegrated.json`) until its branch is on the integration branch (`pendingUnintegrated`, `lanesStatus().unintegrated`, « ⚠ NON INTÉGRÉE » in `lanes.mjs status`). `dispatch.mjs` tells the chef « NON INTÉGRÉE — pas livré ni en prod » on a pause and confirms every integration (`[INTÉGRÉE]`); the lane rule asks the musician to write « prêt à intégrer », never « livré ». A genuine conflict still pauses (never -X ours/theirs). Recipe: `_test_lane_integration_lands.mjs`.
- (server) Both lane branches merged by hand into dev (conflicts in the parity table, the requirements registry, the test list and `server.js`: the site index is now built on first use, like the artefact index).

## [0.188.1] - 2026-11-20

The after-the-fact full non-regression of c01bf3d was red on five suites (bisect: 97d9bac, 0.186.0). Causes fixed, no requirement test removed or weakened.

### Fixed

- (server) The « Artefacts » index (0.186.0) is built on first use instead of at load: suites that evaluate a route excerpt of `server.js` (`_test_queue_api.mjs`) no longer hit `createArtifactIndex is not defined`.
- (tests) `_test_interface.mjs` joins `SERIAL_SUITES`: its own 600 s cap (0.186.0) requires a serial suite.
- (tests) `_test_android_chat_fold.mjs` finds the history fold in `ChatHistoryRule.kt`, where 0.186.2 moved it (the live fold stays in the view model).
- (tests) `_test_prompt_suggestions.mjs` counts the opt-in second researcher `recherche.rechercher-2` (0.187.0) among the slots without a suggestion (31) and checks it has none.
- (tests) `_test_chef_pause_relay.mjs` expects the `supervision` source that 0.188.0 put on the unapplied pause-answer ticket.

## [0.188.0] - 2026-11-19

User request (2026-11-19), verbatim: « Je ne pense pas que je devrais voir ce genre de message ([ALERTE n=1] ...) ». The server's prompts to the chef ([ALERTE n=…], [NEEDS_CHEF_INPUT_FROM:…], pause-answer notices) were written without a source, so the thread showed them as the user's own messages, and the chef's « je note sans intervenir » replies filled it.

### Changed

- (server) Every server → chef message (chef alerts, musician questions relayed to the chef, unapplied / queued pause-answer notices) now carries the `supervision` source: it is never a message typed by the user (thread, turn opening, `userSaid`).
- (server) A TARGETED regression run no longer wakes the chef while the musician that launched it — or the checkout's musician, lane tasks included — is still in a turn, nor once a later run started (`targetedHandledByMusician`, `scripts/chef-alerts.mjs`). It is raised at a later sweep if the turn ended and nothing took over. Full, perimeter and after-the-fact runs keep their circuit.
- (server) The alert prompt tells the chef the user does not see it and that its reply stays folded unless it starts with `[POUR_UTILISATEUR]` (action done, decision for the user) or asks the user (NEEDS_USER_INPUT).
- (server) `GET /api/conductor-chat`: a server → chef message is served with `machine {kind, label, summary}` (older log lines recognised by the fixed protocol prefixes), never with a `source`; the chef's reply to an alert-like message that asks nothing, is not marked for the user and launched no task is folded into it (`machine.reply`) instead of being a chef bubble; the `[POUR_UTILISATEUR]` marker is removed from shown replies. Shared rule: `TurnCore.machinePrompt`, `chefReplyShown`, `stripForUserMark` (`public/turn-core.js`). Restart needed (route, `turn-core.js` loaded at boot, ticket source).
- (server) Web thread: such a message is one discreet folded « ⚙ supervision · … » line (`.cv-supervision`), opened on demand to read it and the folded reply; live as after a reload. A turn opened by a supervision message does not show « le chef répond… », and its mid-turn reflection is folded with the reply.
- (android) App 1.13.0 (versionCode 43): same rule (`data/SupervisionRule.kt`, mirror of TurnCore), folded « SUPERVISION · … » line with the chef's « nothing to do » reply inside, live and from the history (`machine` field).

## [0.187.0] - 2026-11-19

User request (2026-11-19, « vas y », on the chef's proposal drawn from two research syntheses): « commencer par Ai2 Asta [Semantic Scholar] … le branchement serait fait par orchestrateur-dev, avec la clé, s'il en faut une, stockée côté serveur. Ensuite, un essai comparatif (refaire la recherche « chiens et musique », avec et sans la base, et avec GPT-5.6 Sol en second chercheur) ».

### Added

- (server) `scripts/sci-sources.mjs`: free scientific databases for the Recherche pipeline. Search = OpenAlex + Semantic Scholar (Ai2 Asta API; the official Asta MCP is not used: its key would have to sit in the musicians' MCP config), merged by DOI (title, authors, year, DOI, abstract, open full-text link, citations). One request at a time per host with a minimum spacing (Semantic Scholar 1.1 s, OpenAlex 150 ms, Crossref 250 ms, arXiv 3.1 s), 429 / 5xx retried (Retry-After honoured). Generic User-Agent, no e-mail sent.
- (server) Rechercher step: pre-run « bases » — the PROGRAM queries the databases with the « ## Requêtes » of the framing (else its question) and writes `bases.md` / `bases.json` in the run folder (`system/pipeline_bases`); the step is told to read it and may run `node scripts/sci-search.mjs "<query>"` for more (through the server, which holds the key; direct keyless call if the server is unreachable).
- (server) Reference check by code (`checks.references`: Recouper, Synthétiser, second researcher): every DOI (Crossref, then OpenAlex, then the doi.org handle for DataCite), arXiv id (arXiv API), PMID (OpenAlex), and quoted title + year without identifier (OpenAlex then Crossref title search) is looked up; year, title and first author compared leniently. Missing or inconsistent = step refused with the list, until fixed or removed (so never delivered with one). Databases unreachable = « unverifiable », said, never blocking. `logs/runs/<run>/<step>.references.json`, `system/pipeline_references`. The model still checks that each claim matches the cited passage (Recouper role). `sci-search.mjs verify <file>` runs the same check.
- (server) Optional « second chercheur » (`recherche.rechercher-2`, step 2b): runs ONLY when its own case is set on the Models page (empty = skipped and said, never the project default); finds references, never writes the synthesis; `gpt-5.6-sol` (codex) suggested, never filled by « apply to the empty cases » (`OPT_IN_SLOTS`).
- (server) `GET /api/sci/search?q=&limit=` (used by `sci-search.mjs`); the « 🔑 Clés API » section of the Models page gains the optional Semantic Scholar key (`SEMANTIC_SCHOLAR_API_KEY` in `.env`; `OPENALEX_API_KEY` read from `.env` too). Restart needed (route, key section).

### Security

- (server) The database keys are removed from the server's and `dispatch.mjs`'s own environment at start: no child process (model turn, one-shot call) can inherit them; only our modules read them from `.env`, and they only leave as a header / parameter to their own host.

### Changed

- Models of the other cases unchanged. Tests: `_test_sci_sources.mjs` (fake local databases, real engine), HTTP `sci-search`; `_test_api_keys.mjs`, HTTP `api-keys` and browser `api-keys-view` now expect the three keys; `_test_model_reco.mjs` 139 cases.

## [0.186.2] - 2026-11-19

User report (2026-11-19): « sur l'App le filtre de message sur vubox ne donne aucun message. », then « aucun musicien ne filtre en fait ».

Reproduced on an emulator with the published app 1.12.0 against the production thread (through a read-only relay): the filter itself works (tags read, any case), but it only filters the LOADED thread, the last 120 messages ≈ 6 hours. A quieter musician (vuBox: many exchanges yesterday, 2 today) had nothing or almost nothing in it, so the filter looked empty.

### Fixed

- (server) `GET /api/conductor-chat?project=X` (X any case, « VuBox » → vuBox; unknown musician → 404): only the messages tagged X, the log tail widened (2 → 48 MB, about four days) until it holds X's last `n` messages (`resolveProject`, `taggedWith`, `countTagged` of `scripts/chat-tags.mjs`). Without `project`: unchanged.
- (server) Dashboard: choosing a musician in « Messages de » fetches that history; its messages older than the loaded thread are shown first (`ChatFilter.applyWithOlder`, read-only rows), nothing twice; re-read on each history reload.
- (android) App 1.12.1 (`versionCode` 42): same — `Api.fetchConductorChat(project=)`, `ChatFilterRule.applyWithOlder`, history rebuilt by `ChatHistoryRule` (pure, extracted from `FleetViewModel`, now tested on the server's JSON); a rebuilt result basket is dated by its first card, not by the reload time.
- Tests: `_test_chat_tags.mjs` §4b (« VuBox : … » and the chef reply citing [[projet:vuBox]], several musicians, any case, web filter and older history), HTTP `chat-project-filter`, JVM `ChatHistoryFilterTest`. Restart needed (route); the app must be updated (1.12.1).

## [0.186.1] - 2026-11-19

User report (2026-11-19, « oui »): « Et pourquoi ce message (ta question) n'est pas taggé [projet] ? » — the user wrote « [projet] : … » to the chef, the chef answered with a question citing no project, and the question was attached to no musician (invisible in the « Messages de » filter).

### Fixed

- (server) Chef thread tags (`scripts/chat-tags.mjs`): a chef reply that names no musician (no task launched, no relay, no wake, no `[[projet:…]]`) inherits the musicians of the message that opened its turn; a user message that names none and quotes an earlier message (web « Je réponds à ton message précédent : », Android « > [chef|moi] … », one cut line) inherits the musicians of the quoted message, found by its text in the thread. Named musicians always win; nothing deducible → nothing.
- (server) A user message now also names a musician by a leading « X : » (X a fleet project, any case) and by the composer's own prefixes « Réponse pour X à sa question » / « À propos de X : ». Never a word search: only fleet names in fixed positions.
- Dashboard and app both read the server's `projects` (no client change). Test: `_test_chat_tags.mjs` §1b. Restart needed (`/api/conductor-chat`).

## [0.186.0] - 2026-11-19

User request (2026-11-19): « Orchestrateur: dans chaque onglet musicien, un panel artefact : tous les liens et les téléchargeables (apk, images créés, emails rédigés, ... pas de code source ! ) ».

### Added

- (server) `scripts/artifacts.mjs` and `GET /api/project/:name/artifacts`: what a musician produced for the user — links cited in its turns' final results, files cited there or written by its Write tool, and the APKs published in `builds/<project>/`. Each entry: name, type (link, apk, image, video, audio, document), date, size, the turn it came from (request without the injected rules), how (cited, created, published). Newest first, no duplicate (a file cited and written is one entry), 300 at most.
- (server) Never source code, secrets or sensitive data: a WHITELIST of deliverable types (code is out by construction, links to code files too), refused folders (src, res, public, assets, scripts, tests, node_modules…), `scripts/file-access.mjs` refusals (secrets, links, junctions, short names, `..`), any `psyprofile-data` or « privé » segment, repository documents (README, CHANGELOG, CLAUDE.md, TODO_LIST, registries) and run internals. Secret query parameters (token, key, password…) and credentials are removed from links; local `/api` routes are not listed.
- (server) No disk walk: the musician's log (and its lanes' logs) is read once from a 16 MiB tail, then incrementally (only `user_prompt`, `result` and Write lines are parsed; phantom results ignored); only the cited files are stat'ed at each listing, and a file removed from the disk leaves the list.
- (server) `GET /api/project/:name/artifacts/file?id=…[&download=1]`: preview (image, video, sound, PDF, text as text/plain) or download of a LISTED artifact, by its id only — a path never comes from the client. Read-only, no write route.
- (dashboard) « Artefacts » tab of a musician's pane: filter by type, image thumbnails, links opened in a new tab (`noopener noreferrer`), « Aperçu » and « ⬇ Télécharger »; re-read at most every 15 s while shown.
- Tests: `_test_artifacts.mjs`, HTTP `artifacts`, browser `artifacts-tab` (fixtures of project zeta: a written draft, a report, an image, a link with a secret parameter, and code, a secret and a private file that must never appear). Restart needed (routes).

### Fixed

- (tests) `_test_interface.mjs` gets a 600 s suite timeout (`SUITE_TIMEOUT_MS`): 265 s alone, killed at 300 s with four suites in parallel, every check green.

## [0.185.4] - 2026-11-19

False positive of 0.185.3 (run p-20261119T082115-fc470c, paused at « découper »): its resume was refused because of commit b2c4dcb « docs(tests): refresh the list of non-regression tests », which the orchestrator itself makes at the end of the very turn that paused (docs/TESTS.md refresh, 0.181.0) — every pause after a delivered item became impossible to resume.

### Fixed

- (server) The paused-run guard (`scripts/run-head-guard.mjs`) recognises the orchestrator's own automatic commits and accepts them; only foreign commits still refuse a resume or leave git untouched at close. Recognition never rests on the subject alone (`autoCommitKind`): the commit carries the trailer `Orchestrator-Auto: <kind>` (or, for commits written since 0.181.0, the generator's fixed body line), has exactly one parent, and changes ONLY the files of its kind (`AUTO_COMMITS` registry; `test-list` → `docs/TESTS.md`). A commit with the same message that also touches anything else is foreign. Accepted commits are traced on resume (`system/pipeline_head_auto_commits`) and named next to the foreign ones when a resume is refused.
- (server) Closing a run whose grouped Review batch is folded back also folds an automatic commit on top of it; its generated file is put back as the run left it (`undoAutoFiles`), never claimed as the run's work.
- (server) `commitTestList` writes the `Orchestrator-Auto: test-list` trailer. Any new automatic commit of the orchestrator on a project's copy must be added to `AUTO_COMMITS` and write its trailer.

## [0.185.3] - 2026-11-19

User's « oui » (2026-11-19) after run p-20261118T185329-c62965: paused (« reprendre les items / livrer sans eux »), a turn outside the pipeline made 4 commits on the same copy (one deployed to prod); the answer « livrer sans eux » then closed the run with a soft reset to the run's last delivered commit — the 4 commits left the branch and their files were listed as the run's own unsaved changes.

### Fixed

- (server) A run's resume or close never moves the branch back over commits it did not make (`scripts/run-head-guard.mjs`). A pause records the HEAD it leaves (`run.json.pausedHead`; runs paused by an older engine: the commits the run recorded). If HEAD moved since (`headMoved`): a resume (« continuer », « reprendre les items »…) is refused (65) with the foreign commits named, nothing moved, the run stays paused; a close (« livrer sans eux », « abandonner », « simplifier », `close-run.mjs`) touches nothing in git (no fold of the grouped Review batch, no reset), does not claim the files of those commits, says why (`system/pipeline_head_moved`).
- (server) The engine's soft resets (`foldTo`, folding before Livrer, undoing a refused attempt) only go to an ancestor of HEAD (`safeSoftReset`); before Livrer, a fold base outside HEAD's history stops the run, saying so.
## [0.185.2] - 2026-11-18

User's « oui » (2026-11-18) to the chef's proposal after Incident run p-20261118T133405-3870a4 looped on a project whose full suite (564 tests, ~927 s) outran the 10 min test timeout, with no test failing.

### Fixed

- (server) A correction step never runs a project's full suite (`stepSuiteRule` of the engine). In every pipeline other than the Development (which keeps its `targetedTests` lever), a step judged on the Red, Green, Refactor or Red-Green criterion (Incident « test qui reproduit » and « correction » included) runs targeted tests: the tests that failed when the Incident opened (`run.json.failingAtStart`, read from the runner's report), the changed tests, and those the changes reach; with the idle regression on, a changed file no test reaches no longer forces the full suite. Other steps that require a green suite (Livrer, catalogue checks) run targeted tests when the idle regression is on. The full suite stays after the fact, while the user is idle; the journal says so.
- (server) An Incident whose start suite only hit its timeout (no failing test named) is no longer taken for « the suite reproduces the problem »: it is said (`system/pipeline_suite_timeout`) and the reproducing test is written.
- (server) Tests stopped by their timeout with no failing test get their own cause, `suite_timeout` (« suite trop longue ou bloquée »), never a blind « changer d’approche »: « allonger le délai » (doubles the run's test timeout, ×4 at most, `system/pipeline_test_timeout_extended`), recommended when the whole suite ran; « chercher le blocage » (find what does not finish, test by test), recommended when targeted tests timed out or the timeout is already ×4; « relancer l’étape »; « abandonner ». `no_failure` keeps the non-timeout case.

## [0.185.1] - 2026-11-18

Incident: idle full non-regression red on `navigateur:examine-stopped` (bisect pointed at a docs-only commit: the check was racing the page reload).

### Fixed

- (server) A conductor stop missed by the live stream (page just reloaded, stream gap) was shown as « Échec » forever: the `/api/pupitre` snapshot (0.135.0) adopted the `error` state but not its `stopped` info. `applyPupitreToCards` now takes `stopped` from the snapshot row when it adopts `error`, and clears it when it adopts any other state. New browser check `snapshot-stopped`.

## [0.185.0] - 2026-11-17

User agreement (2026-11-17), « oui », to the proposal « une voie express pour les petites modifications : seulement les tests des fichiers touchés, quelques minutes, puis la production immédiatement. La vérification large passerait ensuite, en arrière-plan ». Original complaint: « C'est exessivement long pour juste rajouter des fichiers à accepter. Ce n'est pas acceptable du tout ».

### Added

- (server) Express lane for small changes (`scripts/express-delivery.mjs`). `regression.mjs --targeted` decides by the code, and always prints, whether the change is SMALL: no file in a risk zone (server, dispatch and the engine, routing, security and permissions, production jump and test tooling, shared state rules, guardrails, dependencies, model doubles), at most 5 code files and 250 changed code lines (tests, test support under `tests/`, docs, Android and a version-only `package.json` do not count), every changed code file covered DIRECTLY (its dedicated suite, a suite that names or imports it, or an HTTP/browser check that names it or the global it defines), at most 10 direct suites and 6 checks. Small ⇒ only the base suites, the modified and direct suites, and the HTTP/browser checks covering exactly those files (plus the page load they need); deadline 10 min; report `selection.kind: "express"`. `--no-express` gives the usual targeted run. Only where the broad check will follow: a dev instance with automatic release on (`ORCH_EXPRESS=0|1` for tests).
- (server) Broad check after an express release (`auto-release.mjs` watcher, once per version): `regression.mjs --ref <release> --perimeters --since <express base>`, report `.regress/report-express-after-<version>.json` (visible in the regression band); the full run still comes while the user is idle. Red ⇒ the chef is told and a correction is dispatched to the dev musician; never a rollback.

### Changed

- (server) Production condition unchanged (DEV_TESTS_RULE): the green express report allows the jump; a red of the broad check on the released commit blocks the next jump until those tests are green again.
- (server) Measured. Before (targeted run with HTTP and browser stages, `.regress/history.ndjson`): PDF attachments 0.184.0, 78 min (3 passes: deadline, unrelated browser KO, green); app update 0.183.0, 93 min (3 passes); `downloads.json` 0.182.3, 19 min. After (express, same kind of change replayed): one more attachment type, 1 min 40 s (7 suites, 4 browser checks); `downloads.json` entry, 1 min 25 s; APK version reader (core of 0.183.0, 218 lines), 1 min 15 s. 0.184.0 as delivered (dispatch, test tooling, `app.js`) stays on the usual lane, its reasons printed.

## [0.184.0] - 2026-11-17

User request: « Oui rajoutes ça, au plus vite. J'en ai besoin en prod » (answer to: accept PDF attachments, and also Word .docx, text .txt/.md, spreadsheet .xlsx/.csv?).

### Added

- (server) Chat attachments accept documents: PDF, DOCX, TXT, MD, XLSX, CSV (`public/attach-policy.js`, same 500 MB cap; MIME or extension, the extension wins over a vague or wrong type such as `.csv` announced `application/vnd.ms-excel` or `.md` announced `text/plain`). Other types still get 415 (zip, html, .doc, .xls…). A document travels like a video, by path (`videoPaths`), never as an image block: `dispatch.mjs` tells the turn « Document joint (PDF) — sur le disque : <path> », to read with the Read tool (a PDF natively), for Claude and codex (`scripts/attach-note.mjs`).
- (server) Dashboard: file picker, drag-drop and paste take documents; the composer strip and the sent bubble show a document chip (extension + name).
- (android) App 1.12.0 (`versionCode` 41): the file picker offers PDF, DOCX, TXT, MD, XLSX, CSV besides images and videos (`data/AttachTypes.kt`, same rules as the server); a refused type says so at once; documents are sent by path and shown as « 📄 name ».

### Changed

- (server) `text/plain` is no longer the refused example of the attachment tests (accepted now): `application/zip` is.

## [0.183.0] - 2026-11-16

User request: « rajoutes dans l'application Orchestrateur une vérification de mise à jour disponible ».

### Added

- (server) `GET /api/app-update[?app=<name>]` (default `orchestrateur`, app of `downloads.json`): `versionName`, `versionCode` and package of the APK published on `/downloads`, read INSIDE `builds/<app>/latest.apk` (`scripts/apk-version.mjs`: zip central directory + binary manifest, a few KB read, cached by size and mtime), never in a gradle file that may be ahead; plus size, date and download path. No secret. Unknown app 404; unreadable APK says so (`error`).
- (android) App 1.11.0 (`versionCode` 40): update check at start, on each return to the foreground (at most once a minute) and on demand (« Vérifier maintenant », Réglages card « Mise à jour de l'application »). Newer published APK (by `versionCode`, by `versionName` only if the code is unreadable; another package variant is never offered): « Mise à jour disponible : X.Y.Z » banner on the chef thread and in Réglages, « Installer » downloads the APK through the same address and token as everything else, then opens the Android installer (the user confirms; « Installer des applis inconnues » requested first if needed). Otherwise « À jour ». Also ships the 1.10.1 chat filter fix (never published until now).

## [0.182.4] - 2026-11-16

User report: « Les tags sur les messages ne sont pas exactes du tout. Je vois par exemple très peu de message dédiés à [projet], et aucun ne lui correspond » (« Messages de » filter of the chef thread, 0.179.0).

### Fixed

- (server) `/api/conductor-chat` tags every message with `projects`, the musicians it concerns (`scripts/chat-tags.mjs`), from data attached to the messages: a musician's report, question or sourced prompt → that musician; a system notification (pipeline, defect, permission, service restart, lane) → its `about` field, the project of the run id it cites (`logs/runs/<run>/run.json`), else the fixed header the orchestrator wrote; a wake → the musicians of its « — X ✓ » items; a chef reply → the musicians its turn launched tasks for (request registry `logs/requests/`, by `orch_turn`: the chef launches through its own scripts, so `dispatch.mjs` is rarely in the command), the musician it relays for (`[NEEDS_CHEF_INPUT_FROM:X]`), the woken musicians and the `[[projet:X]]` links of the reply; a user message → the musicians the chef's turn launched tasks for, `@X`, links. No word search in free text. Replies to a wake carry `wake: true`.
- (server) The chef thread read only the last 2 MB of the chef log: token deltas fill it, so it held ~60 messages (13 h). The tail widens (2, 6, 16 MB, `stream_event` lines skipped) until it holds the requested messages.
- (server) Dashboard: the filter reads `projects` (0.179.0 rules only for untagged entries); a reply to a wake takes the woken results as its « prend en compte » (they used to go to the next user message's reply — the wrong tags); live entries get the server's tags after each chef turn and each report (`ChatFilter.withServerTags`, `scheduleChatTagRefresh`); history of 120 messages (`CHAT_HISTORY_N`), 160 kept in memory.
- (android) App 1.10.1: same rules (`ChatFilterRule`, `withServerTags`), wake replies, 120 messages of history, live entries re-tagged after each chef turn and report.

### Added

- (server) `POST /api/notify` accepts `about` (a fleet project, written on the event) and `notify.mjs --about <project>`; service restarts, permission requests and lane notifications name their musician with it.

## [0.182.3] - 2026-11-15

### Added

- (server) `downloads.json`: new `docs[]` entry `orchestrateur/tests-non-regression` (« Tests de non-régression — fonctionnalité protégée et dernier résultat »), so the non-regression test list (tested feature and last result) is reachable from the phone at `/downloads/orchestrateur/doc/tests-non-regression`. Sources: `builds/orchestrateur/tests-non-regression.md`, then the dev page `.tmp/tests-non-regression.md`, then `docs/TESTS.md`. Hot-reloaded, no restart. Replaces the uncommitted hand edit of the production `downloads.json` that blocked the v0.182.1 and v0.182.2 jumps.

## [0.182.2] - 2026-11-15

Follow-up of a fleet incident (post-mortem p-20261115T180520-8d1009, actions A2 and A3 on `scripts/test-catalog.mjs`; A1 shipped in 0.182.1).

### Fixed

- (server) `scripts/test-catalog.mjs` (A2): `docs/USER_REQUIREMENTS.md` of each project is read by its column headers, never by position (`registryColumns`, `parseRegistry`): ID, date, request (verbatim; the requirement column when there is no request column), test(s), version (« Depuis », « since »). Each table of the register is read with its own header; a table without a known header keeps the historical layout. Pytest node ids (`file::case`, `::case`) count for their file. The « Requirement » column of `docs/TESTS.md` shows only what the register has (`line N (UR-006, 2026-10-04): “…”`): no more id as date, test list as version, or date quoted as the request.

### Added

- (server) `scripts/test-catalog.mjs` (A3): before `docs/TESTS.md` is committed by the orchestrator (end of an ordinary turn, `write --commit`, `fleet --commit`, the program's Livrer, a lane release), the project's tests that read it run first (`guardTestList`): tests citing `TESTS.md`, or enumerating the `docs` folder or a `*.md` pattern (`readsDocs`), with the project's targeted command (`targetedTestCommand`, `node --test`, pytest of any interpreter), otherwise its whole `testCommand`, under the suite lock. Red ⇒ the list is put back as committed (deleted if never committed), nothing is committed, the chef is told (`[LISTE DES TESTS NON COMMITÉE]`, command and output); a release still goes, without the list (`testListRefused`, `lane_test_list_refused`). No test reads the docs, or no test command declared: committed as before.

## [0.182.1] - 2026-11-15

Fleet incident: a project's own requirement test (published documentation in English) went red on the `docs/TESTS.md` written in French by 0.181.0. User rule for the whole fleet, verbatim: « Seul le code et les documents qui s'y attachent (doc, ...) doivent etre en anglais ».

### Fixed

- (server) `scripts/test-catalog.mjs`: `docs/TESTS.md` is written in English — title, introduction, group titles, columns, counts and "to be described". Descriptions: the first source already in English (CLAUDE.md section, test header, test case names, journey label); a source in another language is never translated (that would be invented) but quoted verbatim between “ ”, the request of the register too. `isEnglishText` (English function words required, quoted text and code ignored), `quoteVerbatim`. The temporary page for the user (`test-catalog.mjs page`, `--lang en` to change) stays in French, the discussion language; the dashboard « Tests » tab shows the repository's list as is (English), its own notes stay in French.
- (server) Regenerated `docs/TESTS.md` of this repository and of the 29 fleet projects that had one (one `docs(tests)` commit per project, no push; production never touched).

## [0.182.0] - 2026-11-15

User rule of 2026-11-15, verbatim: « De manière générale, il faut passer en prod dès qu'une release est dispo, pas besoin de mon accord ».

### Added

- (server) Every release of orchestrateur-dev goes to production by itself (user rule 2026-11-15: « De manière générale, il faut passer en prod dès qu'une release est dispo, pas besoin de mon accord »). `scripts/auto-release.mjs`: the delivery gate (pre-commit hook), once it ACCEPTS a delivery commit of the dev instance, launches a detached watcher; when the version is on the `dev` branch, every release since production without its tag gets `vX.Y.Z` (never moved), then the newest release is jumped by `prod-jump.mjs --from <dev checkout> --apply --restart-when-idle`, single condition unchanged (last development tests green). A refusal goes to the chef with its cause, never forced, once per tag (`rollout --retry` after a fix). Nothing is ever pushed. Journal `logs/auto-release/` of the dev.
- (server) `scripts/service-rollout.mjs`: other fleet projects — a service declared in `.orchestrateur/pipeline.json` with `"restartOnDelivery": true` is restarted on the delivered version when nobody uses it (deferred restart of prod-jump: 3 idle checks 30 s apart, musician idle and optional `idleCheck`), then its check URL; the chef gets the served version (`versionUrl`). Swept at the end of every turn of such a project (`dispatch.mjs`).

### Changed

- (server) `prod-jump.mjs`: `--from` defaults to the dev's main checkout (release tags are not on GitHub); the development tests are also read from the reports of the dev's lanes.
- (server) `prod-jump-restart.mjs`: a waiter whose tag was replaced in production by a newer jump (or a rollback) never restarts for it (exit 5).

### Fixed

- (server) Explicit model guard (`dispatch.mjs`): a message of a sub-agent (Agent tool, `parent_tool_use_id` set) runs on the agent's own model and is no longer taken for a substitution; a turn `--model claude-opus-5-5` whose sub-agent ran on `claude-sonnet-5-5` was stopped twice on 2026-11-15. The main thread is still checked (`system/init`, then every assistant message). Recipe: `_test_explicit_model.mjs` §3b.
- (server) Merge of the lane task into dev: `prod-jump.mjs` keeps both the stable test ids of 0.180.5 and the reports of the dev's lanes (read with the same ids). `_test_auto_release.mjs`: its fixture repository now holds the suite its reports name (a test absent from the tag is not counted since 0.180.5).

## [0.181.0] - 2026-11-15

User request of 2026-11-15, verbatim: « Fable 5.2 a fait une liste des tests de
non regression de orchestrateur et en a enlevé certains. Je veux une liste des
tests de non regressions qui contient une description de la fonctionalité
testée. Fais en une page web temporaire. En parallèle, chaque projet doit avoir
cette liste disponible quelque part ».

### Added

- (server) `scripts/test-catalog.mjs`: the list of a project's non-regression
  tests, each with the feature it protects. This orchestrator: every suite
  `scripts/_test_*.mjs`, HTTP journey and browser journey (plus the Android JVM
  tests, listed apart); any other project: the test files tracked by git (by
  name, or by declared test cases; helpers, fixtures and dependencies ignored).
  The description is read, never invented: the CLAUDE.md section whose
  « Recette » cites the test, the header of the test file, the request of
  `docs/USER_REQUIREMENTS.md` (with its line), the names of the test cases,
  otherwise « à décrire ». Every test links to the register lines that cite it.
- (server) `docs/TESTS.md` in every project with tests, generated
  (deterministic: no date, no result, so it only changes with the tests). Kept up
  to date at every delivery: the program's Livrer (`deliverRelease`, also used
  by Exploitation) puts it in the release commit; a lane release refreshes it
  before its version commit; an ordinary turn (or a Livrer by the model) that
  moved HEAD of the main copy commits it alone (`armTurnRefresh`, armed by
  `dispatch.mjs`; never the chef, a pipeline step or a dual branch). A test root
  (`DISPATCH_ROOT_FOR_TESTS`) and the isolated test instance
  (`ORCH_TEST_LIST=0`) never get a list written.
- (server) `GET /api/project/:name/tests` and the « Tests » tab of a project's
  panel on the dashboard: the project's `docs/TESTS.md`, or the list computed
  on the fly (nothing written) when the file does not exist yet.
- (server) `node scripts/test-catalog.mjs page <dir> --out f.md --html f.html
  [--extra extra.json]`: the same list with the last known result of each test
  (reports of `.regress/`), the removed tests and the tests awaiting a decision
  — the temporary page asked by the user. `fleet [--commit]`: first generation
  for every project of config.json.
- (server) Tests: `_test_test_catalog.mjs`, HTTP `project-tests`, browser
  `project-tests-tab`.

## [0.180.5] - 2026-11-15

Incident: the production jump to v0.180.4 was refused by `prod-jump.mjs` on
two checks renamed in v0.180.0 (« Models par tâche : 19 pipelines / 19
onglets » became « 20 … »): their old red result, kept by `history.ndjson`,
was still counted although those labels no longer exist at the tag, and the
renamed checks are green. User rule: « il faut passer en prod dès qu'une
release est dispo, pas besoin de mon accord ».

### Fixed

- (server) `prod-jump.mjs` (`devTestsVerdict`, DEV_TESTS_RULE): a test is
  identified by its stable id (`stage:id`) when the report records one; a
  history KO recorded by label is tied back to its id through the reports. A
  test absent from the tag's tree (suite file, check id or label gone:
  renamed or removed, `testExistsAt`) is no longer counted, and is listed
  (`gone`, « absent(s) du tag »). A test that exists is never ignored: a
  computed id or label (`'projets-' + id`, `` `… ${x}` ``) whose literal start
  is in the script is presumed to exist.
- (server) Tests: `_test_prod_jump_release.mjs` §1b replays the incident
  (renamed label, real red of an existing check, same id across a rename,
  removed suite and check, computed ids and labels).

## [0.180.4] - 2026-11-15

User request: « Orchestrateur : répondre doit être en-dessous des messages ».

### Changed

- (server) Web dashboard: « ↩ répondre » (quote a chef message in your reply)
  moved from the bubble header, above the text and shown only on hover, to a
  footer UNDER each chef message (`.cv-actions`), always visible, reachable
  with the keyboard, 44 px tall on touch screens. Same place as in the Android
  app, where it already sits under each bubble (footer since app 1.5.0;
  no app change).
- (server) Tests: `_test_reply_below.mjs` (web template and styles, Android
  bubble parity), browser checks `reply-below` and `reply-below-mobile`;
  `_test_html_output.mjs` now requires « répondre » to be never hidden.

## [0.180.3] - 2026-11-14

Two tooling defects reported by the chef and the review.

### Fixed

- (server) The « exact failure » handed to a fix step (Incident « corriger »,
  Development « vert », and every red-suite reason) is a real failure only.
  Run p-20261113T142948-efad77 looped 150 min: its suite was stopped by its
  10 min timeout and printed only passing tests, and the last line of the
  output (« ✔ … (1526.4209ms) ») was given as the failure to fix. The pause
  diagnosis now reads the runner's report (`test-failures.mjs`: node --test
  spec and TAP, pytest, unittest, gradle, dotnet), then a line that marks a
  failure (✖, not ok, FAIL, ●, AssertionError, `E assert`), never a passing
  line; node --test failures carry expected and actual values. With no
  failure in the output, the new cause `no_failure` says so (timeout or not)
  and recommends finding why the suite fails or never ends, instead of a
  target. The step's reason (`suiteFailWhy`) lists the failing tests with
  expected / actual, or states that none is named, without the raw tail of
  passing tests.
- (server) The suite lock no longer trusts the pid alone: a live process
  that merely reused the dead holder's pid kept a run waiting 12 min
  (v0.180.0). A holder must have started before it took the lock (`since`);
  its start time is read from the OS (`processStartMs`, cached 30 s). Unknown
  start time or a lock without `since`: the pid alone decides, as before.

## [0.180.2] - 2026-11-14

A-posteriori full regression red on 4f02baf (two suites); the bisection named
e94a42e, which touched neither cause.

### Fixed

- (server) A CLI that serves another model than the explicit `--model` is now
  stopped at `system/init` before it can start working: `taskkill` needs about
  two seconds to start on a machine with ~1 500 processes, so the wrong model
  could still answer. The child itself is terminated at once (no tool can be
  running yet; the permission MCP server exits when its stdin closes);
  `taskkill /T` still runs for the tree. A mismatch seen on a later assistant
  message keeps the tree kill only.
- (server) The prompt-suggestions suite counts the six « Interface » cases of
  0.180.0, which have no suggested prompt yet (30 cases without one, not 24).

## [0.180.1] - 2026-11-14

User request of 2026-11-13, verbatim: « Demandes aussi à Fable 5.2 de vérifier
l'utilité et la pertience des tests de non regressions, et de supprimer ceux qui
sont inutiles ». Review of the 207 suites, the 80 HTTP journeys and the 112
browser journeys: which code each suite really runs, what the last 281 local
reports say (checks counted, failures, durations), which modules only a test
still uses.

### Removed

- (server) Four suites that could never catch a regression:
  `_test_phase1_backpressure.mjs`, `_test_phase1_close_handler.mjs`,
  `_test_phase1_crlf.mjs`, `_test_phase1_queue_persist.mjs`. Each one ran a
  copy of the code written inside the test (« faithful copy », « inline copy »),
  never `dispatch.mjs` nor `server.js`. The real code they imitated is run by
  the suites that launch the real dispatch and load the real queue block
  (`_test_turn_logs.mjs`, `_test_queue_sidecar_sweep.mjs`, `_test_queue_api.mjs`…).
  None was tied to a line of the requirements register.
- (server) `scripts/_bench_phase1_3.mjs`: one-off benchmark of the same series,
  comparing two copies of old code; launched by nothing.

### Added

- (server) `_test_suites_exercise_code.mjs`: every suite must import a module
  of the project or locate the repository; a suite that only tests itself is
  refused. Attached to the tooling perimeter.

### Changed

- (server) `regression.mjs` (`HERMETIC_OVERLAY`) and
  `regression-perimeters.json` no longer list the removed files.

## [0.180.0] - 2026-11-14

User request of 2026-11-14, built with the conductor, agreement verbatim:
« ok go ». Starting point: on a project, a professional interface asked through
the Development pipeline ran three times without delivering anything — cut into
small tests reviewed one by one, each piece of a screen was refused for not
standing without the others; no step designed the screen before the code, and
the review never saw the rendering.

### Added

- (server) **« Interface » pipeline**, written once (`scripts/interface.mjs`,
  catalogue entry `interface`), used two ways:
  - alone, for a pure overhaul (`/interface`, `--pipeline interface`): capture
    of the current screens → mockup of every screen and state, as static pages
    in the run's folder (nothing changes in the project) → capture of the
    mockup on phone and desktop → validation by the user → realisation, one
    turn per user flow (« parcours »), never per detail → capture of the real
    screens → visual review against the mockup (loop: correct, recapture,
    review, bounded) → project tests → delivery. The existing behaviour tests
    stay unchanged and green;
  - by the Development when a feature touches the interface (classifier field
    `"interface": true`, by meaning, or `--interface`): the SAME steps are put
    around the Development's own — mockup validated before any code, screens
    realised per flow once the behaviour is written and tested, visual review
    before Livrer. With per-item delivery the screens get their own commit,
    made by the program. Nothing is duplicated: same cases of the Models page
    (`interface.maquetter`, `.decider`, `.realiser`, `.revue`, `.corriger`,
    `.livrer`), same placement prompts, for both uses.
- (server) **Validation of the mockup under the automatic-answer delay.** The
  pause offers « valider la maquette », « corriger la maquette » (with
  remarks; counted, 3 at most, then « prolonger ») and « décider à ma place ».
  Without an answer within the existing rule's delay (idle for more than
  15 min, then 5 min unanswered), `auto-answer.mjs` answers « décider à ma
  place » itself — no Opus call: the model of the case `interface.decider`
  judges the mockup on its captures and validates it or has it corrected. The
  decision is traced and visible: « décidé à votre place après N min sans
  réponse », with the model and its reasons, in the musician's log, in the
  journal's timeline, in a message to the conductor and in the run's result.
  At the limit of corrections the decision goes back to the user, never to an
  automatic answer.
- (server) **The visual review sees everything.** A screen of the validated
  mockup that no real capture shows is a P1 added by the program, whatever the
  model wrote; the realisation completes the project's capture declaration.
- (server) Models page: « Interface » tab (six cases, vision required for five
  of them); the Development's page says it calls these steps. Suggestions for
  the six cases in `data/model-recommendations.json`.
- (server) Switch `interface` (`pipeline-enforce.mjs tuning interface on
  [<project>]`), off by default and frozen in `run.json.tuning`: off = exactly
  the previous behaviour (pipeline refused, prefix ignored, not offered to the
  classifier, `--interface` ignored with a warning).

### Changed

- (server) The capture step of the Design pipeline and the new one share one
  function (`captureRound`); the Design pipeline behaves as before.

### Fixed

- (ui) Models page: the open « Langues des models » table no longer vanishes
  when the page redraws itself (`Langue.renderModels` is called after each
  full render). This was the cause of the intermittent failure of the browser
  check `models-langs`.


## [0.179.1] - 2026-11-14

User request of 2026-11-13: « rajoutes une session de mise à jour du readme
avec la liste des features disponibles. ensuite seulement push ».

### Changed

- **README: list of the available features.** The "Features" section, last
  written around 0.100.0, is rewritten from the code, this changelog and the
  docs, as of server 0.179.1 and Android app 1.10.0. It is grouped by area
  (fleet and turns; questions, permissions and answers; queues and
  supervision; pipelines; dashboard; memory; tests, delivery and production;
  Android app; security and remote access) and says which features are
  delivered behind a switch that is off by default. The version line, the
  tests, deployment and security sections follow today's rules (a jump to
  production is one command and is never blocked by a regression run, the
  full run can be left to the program during inactivity, cross-site writes are
  refused, files are served from allowed folders only).
- (tests) `_test_readme_images.mjs` also checks that the README keeps its
  "Features" section, with every area and the version it describes.

## [0.179.0] - 2026-11-14

User decisions of 2026-11-13 on the review (`docs/REVUE-FABLE-5.2.md` §5):
« 1.B », « 2.B avec I:\Dev par défaut, liste paramétrable dans l'interface »,
« 3. A », « 4. ok », « 5. fais au plus pressant et au plus logique d'abord ».
Android app 1.10.0 (versionCode 38).

### Added

- (server) **Allowed folders for a new project** (decision 2.B,
  `scripts/project-roots.mjs`). `POST /api/projects` accepted any existing
  directory; a NEW project must now live strictly inside an allowed folder
  (`config.json` → `projectRoots`, `I:\Dev` when absent), else 403 with the
  list. Both the text and the real path are checked: a junction placed inside
  an allowed folder cannot lead outside. Projects already in `config.json` are
  never re-judged. `GET /api/project-roots`, `PUT /api/project-roots {roots}`
  (same origin; absolute folder with a drive letter, existing, never a whole
  drive nor a network path, 16 at most, never an empty list), written to
  `config.json` atomically. `GET /api/projects/candidates` scans every allowed
  folder (`roots`, `unreadable`, `root` on each candidate).
- (server) Dashboard, « + Projet »: the allowed folders are listed, one can be
  added or removed there (the last one cannot be removed), errors are shown and
  announced, the refused text is kept.
- (server) **Phone, web client** (decision 3.A): the automatic-answer switch 🤖
  and the ⋮ menu are shown under 768 px (44 px targets); the menu opens as a
  sheet that fits the screen, 44 px rows.
- (android) **A question is never cut** (review #18, `data/QuestionText.kt`,
  mirror of `TurnCore.questionOf`): the app keeps the whole question (every
  line), cards show an excerpt cut between two words that says it is one,
  « Lire la question entière » opens it, the answer sent through the chef
  quotes the whole question or says « extrait, n caractères sur N ».
- (android) **A failed send loses nothing** (review #22,
  `ui/fleet/SendFailure.kt`): the bubble of the message that never left is
  removed; text, attachments, quoted message, answer context and pipeline
  choice come back to the composer, what was typed meanwhile is kept, and the
  reason stays visible above the input.
- (server, android) **Filter the chef thread by musician** (user request
  2026-11-13: « application et web orchestrator : pouvoir filtrer les messages
  par musicien »). A « Messages de : tous les musiciens ▾ » bar above the thread
  (web `#cv-filter`, app `ChatFilterBar`) keeps only what belongs to the chosen
  musician, on data only (never a guess on free text): its result cards, its
  mission lines, its questions and notifications, the relays it sent
  (`[NEEDS_CHEF_INPUT_FROM:X]`), the messages addressed to it (`@X`), and the
  chef replies that take its result into account; chef activity and the other
  messages are hidden while filtering. « ✕ Tout afficher » returns to the whole
  thread; the choice is remembered (browser `localStorage` `chat.filter`, app
  preferences). Rules: `public/chat-filter.js`, mirrored by
  `ui/fleet/ChatFilterRule.kt`. Web client read from disk: no restart needed.

### Changed

- (server) **A notify call without a source is a notification, never the
  user** (decision 1.B, `scripts/notify-source.mjs`). `POST /api/notify`
  without `source` (or with an empty one) is still accepted, and now written
  with `source: "notification"`. A source-less `user_prompt` is read
  everywhere as typed by the user (bubble, start of turn, words that authorise
  an irreversible operation or an off-pipeline task); any local process could
  write one.

### Fixed

- (android) **Phantom results** (review #19, `data/ResultRule.kt`, mirror of
  `isPhantomResult`): the empty mini-turn replayed by the CLI at `--resume`
  (`num_turns: 0`, `duration_api_ms: 0`) no longer shows a working musician as
  ready, no longer counts the cost twice, and no longer releases the results
  held in the chef thread; history is loaded without them.
- (server, tests) The three suites the a-posteriori full regression found red
  on v0.178.0 were tests left behind by that release, not defects of the
  served code: `_test_queue_api.mjs` loads the drain of `server.js` in a
  sandbox that did not provide `laneRoom` (a musician without lanes keeps the
  rule tested there); `_test_explicit_model.mjs` looked for the former text of
  the lane queue decision; `_test_lane_changelog_rule.mjs` expected the release
  check without its new `--timeout-min 55`. They were not selected by the
  targeted run of 0.178.0 (cap of 15 covering suites).
- (server, tests) Browser journey `chat-filter` (thread filter by musician)
  failed with « App is not defined » every time it was played: one assertion
  read `App` in Node instead of in the page. The filter itself was right; the
  journey now passes. HTTP journey `terminal-routing` waits 240 s (was 120 s)
  for the run launched from the terminal: on a slow spell of the machine the
  run was left unfinished, then interrupted by the next journey
  (`pipeline-catalog`), which failed too.

### Removed

- (server) `test_key.mjs` (isolated debugging script at the root) and
  `reports/PHASE_RUN_2026-05-09*.md` (reports of an old session), decision 4.
  They remain in the git history.

## [0.178.0] - 2026-11-13

Parallel work inside one musician, and swarms (user request of 2026-11-13).
Study, findings and decisions asked: `docs/PLAN-parallel-tasks-same-musician.md` §13.

### Added

- (server) **Swarm of agents inside one musician** (`scripts/swarm.mjs`, tuning
  lever `swarm`, off by default). The tasks of ONE request that go to the SAME
  musician form a followed group: one identity (`e-…`), the state of every
  member read where the task really is (lane, queue, waiting behind another
  task, question, done, failed), and ONE closing report to the chef when the
  last member ends. Each member is an ordinary task launched through
  `dispatch.mjs`: it runs the pipeline its project is served by, every step
  with the model of its case of the Models page and the prompt of its slot;
  `swarm.mjs` never names a model, a provider, a prompt nor an « off pipeline »
  flag (a member that carries one is refused, never ignored).
  - Routage: with the lever on, the « Découper » step is told that independent
    works of one musician may leave together, and the Dispatcher registers one
    swarm per musician that receives several tasks (`system/swarm_start`,
    `dispatch.json.swarms`).
  - Chef / CLI: `node scripts/swarm.mjs launch <projet> --file <taches.json>`,
    `list`, `show <id>`, `sweep`, `close <id>`. A swarm closes by itself at the
    end of its last member's turn (and by the server's sweep).
  - `GET /api/swarms` (read-only).
- (server) Routage, « Découper »: a task may declare `ressources` (closed list of
  the lane rules: `serveur`, `appareil`, `base`, `migration`, `poste`); the
  list travels to `dispatch.mjs --ressources`, also for a task released later.
  The flag existed since 0.101.0 but nothing filled it.

### Fixed

- (server) **A musician's queue now uses every free lane**
  (`scripts/lane-capacity.mjs`). The server only looked at the main checkout: a
  task queued while both lanes were busy waited for the MAIN checkout to end,
  even with the worktree lane free; the end of a task in a worktree lane drained
  nothing; one entry left per result. Now a musician with lanes is « busy » only
  when no lane can take the head of its queue, the end of a lane task drains the
  queue, and several heads start when several lanes are free. Affinity (answer
  to a lane, paused run), pipelines kept outside lanes, tasks that must run
  alone and lanes waiting for an answer are respected; a musician without lanes
  keeps the former rule, unchanged.
- (server) A `dispatch.mjs` that found no lane tells the server (`noLane`): the
  task is queued and never spawned again at once (with a chef slot, the server
  could spawn it straight back while the main checkout looked free).
- (dev instance) The lane release check of this repository gets its own
  deadline (`--timeout-min 55`, under the launcher's 60): in production the
  three lane integrations of the pilot that reached the release check all
  stopped on the 25-minute default of the targeted regression.

### Notes

- Server restart needed for the queue and `/api/swarms`; `dispatch.mjs`, the
  engine and `swarm.mjs` are active at once.
- Not changed, user decisions asked (§13 of the design document): pipeline runs
  in lanes for the whole fleet (today the dev instance only), the number of
  lanes per musician, parallel items inside one pipeline run.

## [0.177.2] - 2026-11-13

Full review of the dev copy by Fable 5.2 (user requests of 2026-11-12 and
2026-11-13); findings, remaining work and decisions asked: `docs/REVUE-FABLE-5.2.md`.

### Security

- (server) Desktop notifications no longer build a PowerShell command from the
  text: a musician's text or a `/api/notify` call could run a command (the
  typographic quotes ’ ‘ close a PowerShell string). Title and body now go
  through the environment.
- (server) A state-changing request or a WebSocket upgrade sent from another
  web site is refused for every route (`crossSiteWriteGuard`,
  `upgradeOriginAllowed` in `scripts/network-guard.mjs`): a page open in a
  browser of the machine could reach the central terminal and the write routes.
  Scripts, CLI tools and the Android app send no `Origin` and are not concerned.
- (server) `/api/media` refuses a network path before touching the disk.
- (server) The SFTP port (54782) obeys the network guard: loopback and
  Tailscale only, checked before authentication.
- (server) The user's words are read from a structured record of the
  conversation (`conversation.json`): a relayed message that imitates a
  « **utilisateur** » line no longer counts as the user's authorisation, and
  the user's words are found in any paragraph of his message.
- (server) Gateway `web_fetch`: every redirect hop is checked, names are
  resolved, IPv6, mapped and Tailscale addresses are refused.
- (server) The temporary copy of `.env` is always removed and is git-ignored
  (`.env.*.tmp`).
- (server) « Allow once » is never reused for a later identical request without
  a call identifier.

### Fixed

- (server) A very long prompt no longer kills the turn: beyond 12 000 characters
  it goes to the CLI through stdin (stream-json input, the path already used for
  images) instead of the command line, which Windows refuses past 32 767
  characters (`promptTooLongForArgv` in `scripts/dispatch.mjs`). A synchronous
  spawn failure now writes a `result/error_spawn` instead of leaving the
  musician « en cours » without any result.
- (server) Hot reload of `config.json` refreshes every top-level key
  (`scripts/config-reload.mjs`, `topLevelSync`), `defaults` first: the server
  no longer writes its boot-time values back (the rollback
  `"defaults": {"maxParallel": 1}` could be undone by one dashboard click).
  Every server write of `config.json` goes through `writeFileAtomic` (rename
  with retries).
- (server) A lane task whose report merely quotes `NEEDS_USER_INPUT:` inside a
  sentence is integrated instead of keeping the lane « waiting for an answer »
  (`turnAsks` in `scripts/lanes.mjs`, same rule as `TurnCore.questionOf`).
- (ui) A failed send keeps the text, the attachments, the quoted reply, the
  answer context and the chosen pipeline, and removes the bubble shown in
  advance: nothing looks sent when it was not.
- (ui) Memory tab: the text being typed in « Corriger / Périmer / Rejeter »,
  the focus and the caret survive the periodic refresh.
- (server) Gateway route guard: a non-ASCII authorization header or a
  `__proto__` provider no longer throws; an internal error answers 500 instead
  of hanging.
- (server) `permission-rules.json` and the API-key status file are renamed with
  retries (EPERM on Windows under a concurrent reader).
- (ui) The system setting « reduce motion » is honoured by the whole dashboard.
- (ui) « ↩ répondre » and « ✎ éditer » are visible on keyboard focus and on
  touch screens, not only on hover.
- (ui) The activity journal no longer stays on a running turn when the end of
  the turn lands during a reload.
- (ui) Attachment URLs and file names are escaped in attributes; a Markdown
  link to `//host` is no longer treated as a local path.
- (ui) Accessible names for the send button, the composer and the musician
  search; the search placeholder no longer mentions the removed « parked »
  concept.

### Added

- `docs/REVUE-FABLE-5.2.md`: full review of the dev copy (what is sound, what
  was fixed, what remains, decisions asked from the user).

## [0.177.1] - 2026-11-13

### Fixed
- (tests) Two suites turned red by the idle full regression on 1f3afc7:
  `_test_queue_api.mjs` loads the real drain block of `server.js`, which since
  0.177.0 also holds the Claude-limit sweep (top-level `ClaudeLimit.readLimit(LOGS_DIR)`):
  the sandbox now passes a `ClaudeLimit` double (no marker) and `LOGS_DIR`.
  `_test_android_copy.mjs` still requires the result card body to be selectable,
  and now also accepts the app 1.8.0 form (`Markdown(body …)`, whose blocks sit in a
  `SelectionContainer`). No product code changed.

## [0.177.0] - 2026-11-12

### Fixed
- (server) A recorded Claude limit (`logs/claude-limited.until`) no longer blocks
  anything once the quota is back. User report (2026-11-12): the chef's messages
  stayed queued and an explicit-model turn (`claude-fable-5-2`) was refused until
  the announced reset time, although the user had reset the quota. The marker was
  trusted blindly until its date by `dispatch.mjs` (explicit model refused,
  `no-failover` turn stopped, otherwise rerouted to NVIDIA/codex) and by
  `server.js` (chef queue scheduler, wake, musician queue sweep).
- (server) Dashboard: the Claude limit banner never showed (the server sends an
  ISO date, the banner read it as a number).

### Added
- (server) `scripts/claude-limit.mjs`: before the marker refuses, queues or
  reroutes anything, ONE minimal real call checks the account, at most once per
  5 min for the whole machine (`ORCH_CLAUDE_PROBE_MS`, shared state and lock).
  Quota available ⇒ marker lifted; limit message ⇒ kept (protection unchanged);
  a doubtful answer never lifts it. Used by `dispatch.mjs` (with the turn's own
  model) and by a server sweep (every 30 s, only while something waits; chef's
  model). Any successful Claude turn also lifts the marker. Each check and lift
  is recorded (`logs/claude-limit.json`, `logs/claude-limit.ndjson`).
- (server) Whoever lifts the marker, the server relaunches at once what was
  waiting: chef queue, wake, idle musicians' queues, and pipeline runs held on a
  « limit » infrastructure pause (`infra-retry.mjs`).
- (server) « ✓ Quota rétabli » button on the limit banner (dashboard), `POST
  /api/claude-limit/clear` (same origin), `GET /api/claude-limit`; the banner
  says the announced reset and the last real check; `/api/pupitre.claudeLimit`.
- (android) App 1.9.0: same « ✓ Quota rétabli » button on the system banner.

## [0.176.2] - 2026-11-11

### Security
- (server) rog: the tunnel key can no longer run commands. First real try on rog
  (2026-11-11): with `restrict,port-forwarding,permitopen=…` alone, `ssh … whoami`
  ran as the non-administrator `orchestrateur` account. `setup-rog.ps1` now adds
  `command="exit 1"` to the key and `ForceCommand exit 1` to the account's `Match`
  block (exec and sftp blocked; `ssh -N` forwarding unaffected). Re-run
  `setup-rog.ps1` on rog to apply.

### Fixed
- (server) `setup-rog.ps1` final check: `sshd -T -C user=…` fails when run as an
  administrator instead of SYSTEM (« ga_init, unable to resolve user orchestrateur »,
  default `Match Group administrators`) and printed empty values. The failure is now
  detected and said; the check falls back to `sshd -T` (global settings, now with
  `listenaddress`, `port`, `forcecommand`) and prints the account's `Match` block as
  written. An old `Port` line is explained (no effect: our `ListenAddress` carries
  its port).
- (server) `remote-browser.mjs`: default local port 9334 (stephane's own debug
  Chrome already holds 127.0.0.1:9333); error message names the real shortcut
  « Chrome pilote (orchestrateur) ».
- (server) `docs/rog/MODE-EMPLOI.md`: pin rog's host key (`ssh-keyscan` +
  comparison) before the first connection; explanations above.

## [0.176.1] - 2026-11-11

### Fixed
- (server) `setup-rog.ps1`: account description within the 48-character limit of
  `New-LocalUser` (« Le nombre de caractères de l'argument 62 est trop élevé »),
  cmdlet length limits checked by `_test_remote_browser.mjs`, safe re-run after a
  partial failure. (Entry added in 0.176.2: it was missing.)

## [0.176.0] - 2026-11-11

### Added
- (server) Drive a Chrome running on another machine (rog) from stephane, preparation
  only (nothing is run on rog). User request (2026-11-11): « Je voudrais réfléchir à
  donner la possibilité à l'orchestrateur qui est sur stephane de contrôler ROG » ;
  « Par exemple, que l'orchestrateur depuis stephane puisse controler une session
  chrome sur rog » ; « Lances la préparation ».
  - `scripts/remote-browser.mjs`: dedicated key (`keygen`, outside the repository,
    never read nor logged), settings (`init`), SSH local forward 127.0.0.1:9333 →
    rog 127.0.0.1:9333 (`open`, `check`, `close`; own ssh config, key only, the
    recorded pid only is ever stopped), clear failures with exit codes (rog off or
    out of Tailscale 2, driven Chrome not started 3, key refused 4, local port
    busy 5, host key changed 6). Browser choice: task (`--browser`, `ORCH_BROWSER`)
    > project (`config.json` `projects[].browser`) > `defaults.browser` > local;
    `connectBrowser()` for Playwright `connectOverCDP`, `endpoint` for the
    chrome-devtools MCP `--browserUrl`; `screenshot` for the first try.
  - `docs/rog/setup-rog.ps1` (run by the user, elevated, idempotent): OpenSSH
    Server, listening on rog's Tailscale address only, firewall limited to
    100.64.0.0/10, key only, dedicated non-administrator account by default, key
    restricted to the Chrome port forward, final check; `docs/rog/remove-rog.ps1`
    undoes each recorded change; `docs/rog/chrome-pilote.ps1`: "Chrome pilote"
    shortcut with a dedicated profile, DevTools on loopback only, stop that one
    Chrome only (never every Chrome). User guide: `docs/rog/MODE-EMPLOI.md`.
  - Test double `tests/fake_ssh/fake_ssh.mjs`; suite `_test_remote_browser.mjs`
    (fake DevTools server playing rog).

## [0.175.0] - 2026-11-09

### Added
- (android) App 1.8.0 (versionCode 36): a file link or a `[[fichier:…]]` identifier of the
  thread opens inside the app through the server's own routes — text and Markdown shown
  (`GET /api/file`), images, videos (seek bar, byte ranges) and sounds played
  (`GET /api/media`), any other type handed to the matching Android app
  (`/api/file?download=1`); a missing or refused path says which, « Copier » copies the path.
  A video cited in the thread now plays in the app (« Ouvrir ailleurs » keeps the external
  player). User request (2026-11-09): « les fichiers qui peuvent s'ouvrir doivent pouvoir
  l'etre depuis Tailscale aussi pour être accessible de l'application ».

### Changed
- (server) File allowlist (`scripts/file-access.mjs`): `I:\Recovery` added explicitly
  (result folders written by tasks); the rule is written in the module. Fleet projects
  (hidden working folders included) were already covered by `I:\Dev`.

### Security
- (server) Cookie jars (any path segment containing `cookie`) are refused like the other
  secrets.

## [0.174.0] - 2026-11-09

### Added
- (server) Placement prompts reach the four cases whose model is called directly (user decision 2026-11-09, verbatim « B. Les faire passer par le même branchement que les autres étapes, si ca ne gene pas leur execution, ou leur objectif »): `routage.classifier` (classification of an entry, of a Routage task, choice of an option), `routage.chef` (single chef turn, shadow), `kg.extraire` and `kg.juger`. Each one was examined; none is hindered: the block is the same delimited block as a pipeline step (`slotPromptBlock`), appended after the call's own contract, which keeps priority; the answer is still parsed and checked by the code (JSON of the classifier, plan block repaired by the code, closed schema and quote check of the memory); a few hundred characters more per call. Principal placement only: these calls run one model, never a second nor a synthesis. An empty prompt sends exactly the previous prompt. `DIRECT_CALL_SLOTS` and `directCallPrompt` in `scripts/slot-prompts.mjs`.
- (server) Trace, same shape as `pipeline_step_start.slotPrompts`: `logs/pipeline-classify.ndjson` (`slotPrompts`), the chef shadow record and `journal.ndjson`, `logs/kg/extract.json` (`lastExtract`, `lastPairs`). Read at each call: no restart.
- (server) Models page and suggested prompts unchanged: the four cases keep their prompt button (none is excluded), `docs/prompts-proposes.json` has no entry for them.
## [0.173.0] - 2026-11-09

### Changed
- (server) Models page: steps run without a model are shown as « Outil » (user decision 2026-11-09, verbatim « C. Differencier leur affichage pour les montrer come Outils »): Routage « Affecter » and « Dispatcher », Réunion « Supprimer » and « Vérifier ». Distinct badge and dashed frame, « Exécuté par » naming what runs it (the orchestrator's program), one sentence on why, no model menu and no prompt button. Marker `outil {by, why}` in `scripts/model-pipelines.mjs`; these steps no longer have a case (`slotsOf`), so the page, the recommendations and the suggested prompts no longer offer them (132 cases). `routage.affecter` leaves `JUDGE_STEPS` (no case left to mark).
- (server) Execution unchanged: the four steps were already code steps of the engine (`affecter`, `dispatcher`, `relancer`, `reunion-supprimer`, `reunion-verifier`), which never reads `outil`. Their former settings (model, placement prompts) stay in `model-routing.json`, unread, for a rollback; a new choice on them is refused (404).
- (server) Not changed, checked in the code: the local-tool variants `images.produire.vignettes`, `video.monter.decoupe`, `audio.traiter.traitement` are still run by a model turn told the local tool (`OUTIL_LOCAL=`); they stay selectable cases.
- (android) Not updated: the app no longer shows a menu or prompts for these steps (same API) but does not show « Outil », the executor or the reason yet (`docs/ANDROID-PARITY.md`, line 68).
- Test: suite `_test_tool_steps.mjs`, browser walk `tool-steps`. Case counts updated in `_test_model_routing`, `_test_model_reco`, `_test_prompt_suggestions`, `_test_reunion_pipeline`, `_test_reunion_redaction_route`. Restart needed (served pipelines of `/api/model-routing`).

## [0.172.0] - 2026-11-09

### Added
- (server) Video pipeline, mode « montage d'après une référence » (user agreement « 7. oui », 2026-11-09, to « Variante du pipeline Vidéo : votre accord pour la créer, avec un plan de montage puis une relecture validés par vous »; a musician's proposal, kept as a mode of the video pipeline). Plan: M1 acquire the reference and the rushes → M2 analyse the reference's style → M3 sort the rushes → M4 editing plan → M5 validate the plan (you) → M6 edit following the plan → M7 check (tool) → M8 review (you) → Livrer. Chosen by `/montage`, `--mode montage`, or by meaning by the classifier model (`video` mode `montage`); the other video modes keep their plan. Rules in `scripts/video-montage.mjs`.
- (server) Each step's criterion, checked by code: the reference and every rush opened (real videos, rushes distinct from the reference); every acquired rush sorted exactly once with a reason, at least one kept, valid moments; the plan has a target duration and ordered sequences on kept rushes (start < end, a role each); the edited video is a NEW file whose duration, when ffprobe measures it, stays within 15 % (at least 2 s) of the plan. M7 is done by the program with ffprobe, from the project's environment, and writes `controle.json` (said as such when ffprobe is missing).
- (server) Two stopping points decided by the user: the run pauses with the plan summed up (or the edited video and the tool's report) and the menu « valider le plan » / « corriger le plan » (« valider le montage » / « corriger le montage ») / « abandonner ». « corriger … » followed by remarks goes back to the plan (or to the edit, the check and the review), the remarks handed to the redone steps (`remarques-<point>.md`, messages joined to the resume); without remarks, the question is asked again and nothing is redone. Each loop is counted and bounded (3 corrections; `.orchestrateur/pipeline.json` → `montage.maxRelectures`, 1 to 5), then « prolonger » with remarks grants 3 more. Never answered automatically (`USER_ONLY_PAUSES`), never settled by the chef (not a process pause).
- (server) Models page: one case per model step (`video.reference`, `video.style`, `video.rushes`, `video.plan`, `video.monter-plan`) and the tool case `video.controler`, whose card shows « Outil » and offers local tools only; the two stopping points show « vous » and have no case. Recommendations for the six cases; suggested placement prompts for the five model cases (`docs/prompts-proposes.json`, 286 suggestions on 108 cases), none imposed.

### Fixed
- (server) The project's Python environment: when a project has a `.venv` (or `venv`), the engine runs its step turns and its commands (tests) with that environment first in PATH and `VIRTUAL_ENV` set (`scripts/project-env.mjs`, no shell), and each step prompt names it (`ENV_PROJET=`); ffprobe is looked up in that environment's PATH. The Models page's local tools also look in each project's `.venv` (executables of its scripts folder, Python modules imported by its own python): a tool installed only there is « installé (environnement du projet X) » instead of « non installé ». Reported by a musician: tools were searched with the system Python only.
- Test: suite `_test_video_montage.mjs` (criteria, stopping points, loop and its limit, « Outil » cases, entries, `.venv`, end to end with the real dispatch and engine). Restart needed only for the Models page's tool detection (server); the engine and dispatch are active at once.

## [0.171.0] - 2026-11-09

### Added
- (android) App 1.7.0 (versionCode 35): the suggested placement prompts of 0.170.0 on the Models screen, like the web (user agreement « oui », 2026-11-09, to the original request "Rajoutes ces promptes comme suggestion que je peux valider ou non sur la page Models"). Same routes, no server change: `suggestions` of `GET /api/model-routing`, `GET /api/model-routing/:task/suggestions`, `POST /api/model-routing/:task/suggestion`.
- (android) The button of a placement with a pending suggestion carries a « suggestion » badge, and « écrit pour X » when the placement's model is not the one it was written for. A second's or relecture's suggestion only shows once the case has a second model.
- (android) Full-screen editor: under the current prompt, the suggested text (editable), its justification and its sources (links open in the browser); « Valider la suggestion » (« Remplacer mon prompt » / « Garder mon prompt » asked first when the placement already has a different prompt; the server's own refusal leads to the same question) and « Refuser »; an edited suggestion counts as unsaved text (asked before discarding); the decision history of the placement, folded. After a decision, an « Annuler » bar for 10 seconds.
- (android) A checkbox « Afficher seulement les cases qui ont une suggestion de prompt en attente », without any count: other cards, variants and loop steps are hidden, tabs with a pending suggestion get a dot, an empty pipeline says so. Not remembered between visits (the web keeps it in the browser).
- Tests: JVM `SlotSuggestionsTest`, static suite `_test_android_prompt_suggestions.mjs`; `docs/ANDROID-PARITY.md` row 66 now "oui", the two suggestion routes leave « Routes sans écran ».

## [0.170.1] - 2026-11-09

### Fixed
- (server) The three step-instruction defects listed in `docs/PROMPTS-PROPOSES.md` (v0.169.1) are fixed: each step's instructions now say the same thing as its criterion (user decision, 2026-11-09: "Corriges les defauts du code").
- (server) Incident, step 5a (reproducing test): the prompt reused the Development's 4a text and offered the DEJA_COUVERT exception, which the step's criterion refuses. Kept consistent with decision Q10 « A », whose scope is the Development's items (a behaviour the existing code already provides is accepted there, unchanged): an Incident's test must reproduce the reported defect, so a test that passes is still refused, and the prompt now says so. One predicate, `acceptsCovered(step)`, is used by the prompt, the criterion and the pause menu of a passing test (which no longer suggests DEJA_COUVERT in an Incident either).
- (server) Internal research (Explorer, Lire, Synthétiser): the sources line asked for URLs, while the criterion only counts project files; it now asks for project files cited by their path. The web research is unchanged.
- (server) Dual mode in a pipeline step: each branch was told « commite dans cette copie » and « n'écris PAS le fichier ARTEFACT= », the step the opposite; the synthesis was told to commit (and to `git merge`) at every step. Now the branch receives the step's instructions with its artefact path pointing to the same place in its own copy (git-ignored), writes it there, and commits only when the step says so (Livrer); its artefact is kept in `logs/dual/<run>/<role>.artefact.<name>` and given to the synthesis, which follows the step's rules: final version built without commit (`git checkout <branch> -- <file>`, `git cherry-pick --no-commit`), the real artefact written, a commit only when the step asks for it. Checked on every step of every pipeline that can run in dual mode. Dual mode outside a pipeline is unchanged.
- Test: suite `_test_prompt_criteria_coherence.mjs`. No restart needed (engine and dispatch).

## [0.170.0] - 2026-11-09

### Added
- (server) The 281 placement prompts proposed in 0.169.1 are offered as suggestions on the Models page, to validate or not (user request, 2026-11-09: "Rajoutes ces promptes comme suggestion que je peux valider ou non sur la page Models"). Source: the versioned `docs/prompts-proposes.json`, now carrying for each suggestion a short justification (`why`) and its sources (`sources`, resolved from a `sources` dictionary taken from §3 of `docs/PROMPTS-PROPOSES.md`). Pure rules in `scripts/prompt-suggestions.mjs` (file re-read on mtime change; a broken file serves no suggestion and says why).
- (server) Each placement that has a proposal shows a « suggestion » badge on its button, and « écrit pour X » when the placement's model is not the one the suggestion was written for (a specific model, or the project default). Its editor shows, next to the current prompt, the suggested text (editable), its justification and its sources, with « Valider la suggestion » (it becomes the placement prompt through the ordinary write; an existing different prompt is only replaced after an explicit « Remplacer mon prompt ») and « Refuser » (the suggestion goes, the current prompt is untouched). Each choice has an « Annuler » bar for 10 seconds (the server accepts the undo for 2 minutes, and refuses it if the prompt changed since); the decisions of a placement are listed in its editor and in the page's history.
- (server) A suggestion for a second or relecture placement only appears once a second model is added to the case; the 27 cases without a proposal are unchanged. A filter, without any count, shows only the cases with a pending suggestion (tabs marked with a dot). Desktop and phone (stacked editor, 44 px targets).
- (server) Decisions stored in `model-routing.json` → `suggestionDecisions[<case>][<position>] {decision, hash, at, by, edited, wrote, previous}` (atomic write, never `config.json`), tied to the hash of the suggested text: a treated suggestion does not come back after an update of the file unless its text changes. Routes `GET /api/model-routing/:task/suggestions` and `POST /api/model-routing/:task/suggestion {position, action: validate|refuse|undo, text?, replace?}` (`sameOriginOnly`); `GET /api/model-routing` carries `suggestions` (status and model written for, no text). A suggestion is never sent to a model: the engine only reads `slotPrompts` (no module of the turns reads the suggestions). Restart needed (routes).
- Tests: suite `_test_prompt_suggestions.mjs`, HTTP `prompt-suggestions`, browser `prompt-suggestions` and `prompt-suggestions-mobile`; the regression sandbox copies `docs/prompts-proposes.json`. The Android Models screen ignores the new field and needs no server change to show it later (`docs/ANDROID-PARITY.md` row 66, partial, separate task).

## [0.169.1] - 2026-11-08

### Added
- Documentation only, nothing applied: proposed placement prompts for every Models-page case a model step really uses (user request, 2026-11-08: "Maintenant, pour chacun des pipelines, et chacunes des taches, fais des recherches sur internet sur les prompts et les best practices, puis proposes en un adapte a chaque situation. Penses a la structure, aux exemples, au contenu, etc"). `docs/PROMPTS-PROPOSES.md`: inventory of every pipeline and step with what the engine already sends and checks, a sourced synthesis of vendor (Anthropic, OpenAI) and task-type prompting practices with family and evidence status, the principles used, and per case the principal prompt, the second's independent angle and the relecture's comparison criteria. `docs/prompts-proposes.json`: 281 prompts (103 principal, 89 second, 89 relecture) in the exact `slotPrompts` format of `model-routing.json`, each accepted by `setSlotPrompt` on a throwaway copy of the routing file (never written). No code change; `model-routing.json` untouched.

### Added
- (android) App 1.6.0 (versionCode 34): the prompt of each model placement on the Models screen (user request, 2026-11-08: "Je veux pouvoir associer un prompt specific a chaque modele, meme s'il y en a plus d'un sur une etape, chacun doit pouvoir avoir un prompt separe. S'il y a deux, dont un utilse deux fois, il faut donc qu'il y ai 3 prompts distincts."), same API as the web (`slotPrompts` of `GET /api/model-routing`, `PUT /api/model-routing/:task/prompt`), no server change. Under each step and each variant, one button per placement (principal, second, relecture) with its model and a preview, "＋ ajouter un prompt" when empty, "⚠ écrit pour X" when the placement's model changed since.
- (android) Full-screen editor of one placement: pipeline, step, variant, position and model in the header, Enregistrer / Annuler; Annuler, ✕ and Android's back button ask before discarding unsaved text; a failed save keeps the text. Removing the second model (or the principal) names the prompts removed with it and asks first.
- (android) The run timeline of the activity journal shows, folded, the placement prompts each step used (and "⚠ écrit pour X" when the model changed).
- Tests: JVM `SlotPromptsTest`, `JournalTurnsTest#timelineStepShowsThePlacementPromptsUsed`, static suite `_test_android_slot_prompts.mjs`; `docs/ANDROID-PARITY.md` row 65 now "oui".

## [0.168.0] - 2026-11-08

### Added
- (server) One prompt per model placement on the Models page (user request, 2026-11-08: "Je veux pouvoir associer un prompt specific a chaque modele, meme s'il y en a plus d'un sur une etape, chacun doit pouvoir avoir un prompt separe. S'il y a deux, dont un utilse deux fois, il faut donc qu'il y ai 3 prompts distincts."). A case runs its models in up to three placements: principal, second (dual mode) and relecture (the principal again, reading both results). Each placement has its own prompt, keyed by case + position, never by model id: three placements with the same model get three independent prompts. Pure rules in `scripts/slot-prompts.mjs`; stored in `model-routing.json` → `slotPrompts[<case>][<position>] {text, at, by, model}` (atomic write, rename retried; never `config.json`); route `PUT /api/model-routing/:task/prompt {position, text}` (`sameOriginOnly`, 8000 characters at most, placement must exist).
- (server) The engine reads the prompts at the start of every step (no restart): the prompt of the case that runs is appended AFTER the step instructions in a delimited block that names the placement and the model and says the step contract, its criteria and the orchestrator's rules take precedence; dual mode hands each branch its own prompt and the synthesis the relecture one (`dispatch.mjs` stdin envelope `slotPrompts`, `dual-run.mjs`). Empty prompt = nothing added. Traced in `system/pipeline_step_start.slotPrompts` and the step record of `run.json` (text, model, and `writtenFor` when the model changed since), shown in the timeline (« 📝 prompt d’emplacement utilisé »).
- (server) Models page: under each pair of menus, one button per placement with its model, « prompt défini » and a short preview (or « ajouter un prompt »), and a warning when the placement's model changed since the prompt was written; a click opens the editor of THAT placement (`#slot-prompt-overlay`: pipeline, step, variant, position, model, large text area, Enregistrer / Annuler, Ctrl+Entrée), which asks before discarding unsaved text (Annuler, ✕, Échap, page closed). Removing a second model (or the principal, which removes it) asks for confirmation when prompts would go, and removes them. Desktop and phone (full-screen editor, 44 px targets). The Android Models screen does not show the prompts yet (separate task).
- Tests: suite `_test_slot_prompts.mjs` (real dispatch, engine and fake claude), HTTP `slot-prompts`, browser `slot-prompts` and `slot-prompts-mobile`.

## [0.167.1] - 2026-11-07

### Fixed
- (regression) After-the-fact full run of 7fcec2e, `_test_parallel_lanes.mjs` red (2 checks of 49), green alone. Section 2 relied on timing: the task holding the « serveur » resource was a 2 s turn, and under a loaded full run it had finished before the third task started (after the queued second one), so the third ran without waiting and the activity journal had no « ⛓ En série » turn. The holding turn is now longer, and the next tasks start only once its resource lock exists (new check). Green alone and three copies at once. No product code changed; 7fcec2e is the bisected commit only because the timing broke there.

## [0.167.0] - 2026-11-07

### Added
- (server) `prod-jump.mjs --apply --restart-when-idle`: the whole production jump in one command, so the chef no longer writes a wrapper script (user rule, 2026-11-07: "la mise en prod n'est jamais bloquee par un test de non regression. Il faut juste que, historiquement, les derniers tests passes lors des developpements, ne soient que verts, aucun rouge."). Single condition (`DEV_TESTS_RULE`, `devTestsVerdict`): for every test (key `stage:name`), its last result recorded during development since the current production is green — dev reports whose tested commit lies between the production commit and the tag, plus the KO lines of `.regress/history.ndjson` whose report was overwritten, within the same dates; after-the-fact full and bisect runs (`report-idle-*`) are excluded; one red, or no test recorded, refuses and names the test. The full non-regression is printed as information, never awaited nor required, and none ever runs in production.
- (server) `scripts/prod-jump-restart.mjs`: after the `prod-before-<tag>` tag and the fast-forward, a process launched through Win32_Process Create (it survives the server restart) waits until no musician other than the chef is LIVE, THINK or STALLED for 3 checks in a row 30 s apart (24 h at most, then gives up without restarting), restarts with `restart-orchestrateur.mjs`, checks that `/api/version` serves the tag's version and notifies the chef. Every step goes to a readable journal, `logs/prod-jump/<tag>-<stamp>.log` of the dev. `--help` shows the single command. Suite `_test_prod_jump_release.mjs` (throw-away repositories and doubles only).

### Changed
- (server) `prod-jump.mjs` prints the verdict of the last development tests on every plan. Plain `--apply` keeps its 0.156.1 behaviour (never refused for want of a test report).

## [0.166.0] - 2026-11-07

### Added
- (android) App 1.5.0 (versionCode 33): copy and paste (user, 2026-11-07: "il faudrait que je puisse faire des copies collers depuis l'application Orchestrateur"). Every message text is selectable: a long press selects part of it and Android's own menu copies it; taps on links and identifiers and plain scrolling are unchanged. Covered: chef replies (also while streaming), user messages, musician questions, result cards, musician panel text and prompts, journal, queue and other panels that use the Markdown renderer.
- (android) A discreet "⧉ copier" action under every message copies the whole message as readable text (`CopyText`): blocks and list items on their own lines, tables as aligned columns, code blocks verbatim, no Markdown marks, identifiers without their `[[…]]`, link labels followed by their URL. The label turns to "✓ copié" for 2.5 s. JVM test `CopyTextTest`, static suite `_test_android_copy.mjs`.

### Changed
- (android) The long-press menu of a chat bubble ("Répondre", "✎ Éditer et renvoyer") is gone, because it took the long press from text selection; both actions are now in the bubble footer, next to "⧉ copier".
- (android) A user prompt in a musician panel is no longer read as HTML, like the web (`mdToHtml(t, {html: false})`).

## [0.165.1] - 2026-11-06

### Fixed
- (regression) After-the-fact full run of 0ee567b, six suites red. `_test_android_media.mjs` still looked for `MEDIA_TYPES` in `server.js`, moved to `scripts/file-access.mjs` in 0.163.0: it now reads the module. `_test_neutral_stop.mjs` loads `salle.js` in a sandbox without `document`, which `salle.js` uses at load since 0.165.0: the sandbox now has the stub `_test_projects_view.mjs` already uses. No product code changed.
- (regression) Four suites were killed at their time cap with every check green so far, and pass alone. `_test_pipeline_engine.mjs` and `_test_pipeline_media.mjs` now run serially, with `_test_code_deliver.mjs` and `_test_smart_pause.mjs` (299 s and 297 s under parallel load, next in line); `_test_aside_rework.mjs` gets a 600 s cap and `_test_pipeline_speed.mjs` 1200 s.

## [0.165.0] - 2026-11-05

### Fixed
- (server) A question to the user (`NEEDS_USER_INPUT`) is never cut any more (user, 2026-11-05: "Ta question n'est pas claire et incomplete"). It was read as one line and cut at 160 characters in `/api/pupitre`, 140 and 600 in the server's state, 140 in the client, 240 in the journal, 600 in the request registry, 300 in the auto-answer cards. `TurnCore.questionOf` is now the single reader: the whole text after the sentinel, every line. Server restart needed.
- (server) Where a question does not fit (attention band, rail card, journal, Projects view, composer context), its excerpt stops between two words and "lire la suite" opens the whole text in `#question-overlay`, with "Répondre via le chef"; the card itself does not open. The thread bubble and the "Question posée" pane show it whole.
- (server) The quote opening an answer through the chef says when it is an extract, how long the question is and where to read it (`TurnCore.answerPrefix`), so that neither the user nor the chef takes it for the whole question.

### Added
- (server) Rule on how to ask (`data/question-rule.md`, `scripts/question-rule.mjs`), appended to every musician turn and pipeline step, any provider, both branches and the synthesis of a dual run, never the chef: a question to the user stands on its own, in plain language, with what changes, the choices and a recommendation; a technical or work-organisation question goes to the chef; a detail without effect on the product is decided and reported. New suite `_test_question_full.mjs`, HTTP and browser walks `question-full`.

## [0.164.1] - 2026-11-05

### Fixed
- (server) A release no longer goes out red because of its own CHANGELOG (user request 2026-11-05, "corrige le problème de l'orchestrateur"). Both program writers of the `## [X.Y.Z]` header (Livrer by the program in `code-delivery.mjs`, lane fragments in `lanes.mjs`) now also write the `[X.Y.Z]: …` line when the project's CHANGELOG keeps version references, in the format of the latest one and at the file's own ordering (`scripts/changelog-links.mjs`); a project without references gets none. A model's Livrer is told to write it and is refused without it.
- (server) The tests that read what a release wrote (CHANGELOG, version files, `package.json`, changed mentions) now run on the FINAL tree before the release commit (`scripts/release-tree-check.mjs`): selected by code, nothing runs when no test reads them. A lane without `lanes.releaseCheck` used to run nothing there. Red: no commit, version and CHANGELOG put back, the work stays (program delivery) or stays on the task branch, paused `release-check` (lane). What a test leaves in the tree never enters the commit.
- (server) A lane's release now updates the version mentions (README "Version" line, `versionMentions`), as Livrer by the program already did; dependencies are linked before its check.

## [0.164.0] - 2026-11-05

### Added
- (server) Immutability principle enforced by code (user rule 2026-11-03, "Always Prefer Immutability"). `scripts/code-principles.mjs` injects the rule block of `data/code-principles.md` (single source: pure functions, per-language idioms for Python / JS-TS / Kotlin, justified-mutable exception) into every code-writing turn, whatever the provider (claude, codex, NVIDIA, OpenRouter): pipeline steps 4b / `rouge-vert` / `refactor`, incident and audit corrections, maintenance, new-project and data steps that write scripts, delivery by the model, and ordinary musician turns. A dual action run gives it to both branches and to the synthesis, which writes the final code. Never into judge/artefact steps, a dual judge run, nor the chef. The Review prompt carries the matching criterion, limited to the diff (no retroactive rewrite). New suite `_test_code_principles.mjs`.

## [0.163.0] - 2026-11-05

### Added
- (server) Clicking a file reference in the thread now always offers a way to open it, instead of « ⚠ Identifiant inconnu » for anything outside a project. The overlay of `public/id-links.js` shows the path and an « Ouvrir » button that works from the PC and the phone: text viewer (Markdown rendered with raw HTML left as text, other texts escaped), the existing `/api/media` player, or a download. A missing file and a refused one are told apart, each with the path and « Copier ». A relative path resolves in the thread's project. A known identifier (TODO item, run, version) keeps its information and gains the file behind it. A `[[https://…]]` is a direct link in a new tab; no other scheme is accepted.
- (server) `GET /api/file` and `scripts/file-access.mjs`, the single allowlist: `I:Dev`, `I:orchestrateur`, `I:Enregistrements`, and the `anonymise` and `etude` session folders. Always refused, even under a root: the `brut` and `responses` trees, `.env*`, `.token`, `*.key`, `*.pem`, `credentials*`, `auth.json`, `.git`, `attachments`, plus secrets of the same nature found on this machine (`.orchestrateur-secret`, `.credentials*`, `secrets`, keystores, private keys, `.netrc`, `.npmrc`). Also refused: `..`, UNC paths, symbolic links, junctions, 8.3 short names, alternate data streams, trailing dots. A text is always `text/plain`, `no-store`, `nosniff`, up to 2 MiB; beyond that, or for any other format, an attachment. Server restart needed.

### Changed
- (server) `GET /api/media` uses the same allowlist and refusals, so it also plays the new roots and no longer serves images from `.git` or named `.env*`. This server's own uploads stay served for the thread's previews. It now sends `nosniff`.

### Security
- (server) `GET /api/identify` no longer reports the size or date of a refused file.

## [0.162.3] - 2026-11-03

### Fixed
- (server) The after-the-fact full run of ed2f763 was red only because two suites hit their time cap on their very last check, every earlier check green: `_test_pipeline_gates.mjs` killed at 600 s (65 of 66; 288 s a week earlier, 569 s in the previous full run) and `_test_tests_per_item.mjs` killed at 300 s (18 of 19; 220 s alone, green). The bisect then blamed ed2f763, which touches neither. `_test_pipeline_gates.mjs` took 768 s alone the same day and gets a 1200 s cap; `_test_tests_per_item.mjs` now runs serially (`SERIAL_SUITES`) with a 600 s cap (`scripts/suite-runner.mjs`). No check is loosened.

## [0.162.2] - 2026-11-03

### Fixed
- (server) A musician whose main copy is idle but whose lane (couloir k ≥ 1) is running a turn or pipeline step now shows as `live` ("En cours") in `/api/pupitre` and `fleet-status.mjs`, with the lane activity ("couloir 1 · étape … · depuis 4m00"), instead of "UNREAD · system:lane_task". A lane silent for `STALL_SILENCE_MS` is `stalled`. The behaviour was already provided by `scanLanes` / `scanProject` (`scripts/fleet-status-core.mjs`) and `TurnCore.reconcileBusy` (`public/turn-core.js`); this release adds the regression suite `_test_lane_busy_state.mjs` that reproduces the observed case (idle main copy, last event `lane_task`, lane with a live pid) and registers it in `scripts/regression-perimeters.json`.

## [0.162.1] - 2026-11-02

### Fixed
- (server) The automatic-answer band no longer stays stale for up to 30 s after a change. `AutoAnswer.load()` (`public/auto-answer.js`) dropped any call made while a load was in flight, and that in-flight request could predate the change (a « Vu », an « Écarter », a new decision), so the view waited for the next poll. A call made during a load now triggers one more load, and every caller awaits the fresh one. This was the cause of the intermittent `navigateur:auto-answer-dismiss` KO (« décision absente de la zone ») in the after-the-fact full run of 832f718, and earlier in d564eb9 and c87f34f. New check 9l in `_test_auto_answer.mjs` (red on the old client).
- (server) `_test_hors_pipeline_task.mjs` waits for each launched task's own `user_prompt` before waiting for `P.pid` to go. The task turn is detached: under load, `P.pid` did not exist yet when the chef turn returned, so section 2 found no turn and the late turn fell into section 3's window (2 KO in the full run of 832f718, green alone).
- (server) `_test_defect_blocks.mjs` (112 s alone) and `_test_design.mjs` (108 s alone) run serially (`SERIAL_SUITES`): both were killed at 300 s under parallel load in the same full run, every check green so far.

## [0.162.0] - 2026-11-02

### Fixed
- (server) Memory proposals (« 🧠 Mémoire » tab) are no longer duplicates. User remark of 2026-11-02: the same rule was offered several times, e.g. « Langue de discussion = français ». Production showed three causes. First, a fact id hashes its quote and source line, so a re-read memory or another sentence produced a new proposal for the same relation. Second, nothing compared a proposal to pending or rejected relations. Third, a rule the orchestrator already applies by a setting (discussion language) was offered for the fleet, the chef and orchestrateur. New `scripts/kg-dedup.mjs` (`proposalDuplicate`, `pendingDuplicates`) compares relations on ids, never on words. Extraction no longer writes a proposal that repeats an existing relation, whether pending, validated, observed or rejected, and whatever the quote. It also drops a project-level « s’applique à » when the same rule is validated for the whole fleet, and any rule of the closed `SETTING_RULES` list (discussion language). Each skipped proposal is traced in `logs/kg/extract.json` → `duplicates` (kind, original id, reason).
- (server) Duplicates already pending are put away by the program: `node scripts/kg.mjs dedup [--dry-run]`, also run by the 5-minute sweep. It writes one `dedup` event per duplicate in `facts.jsonl` (original, kind, reason, `by: code:dedup`) and a `done` line in `review.jsonl`. The fact is shown `retracted` « doublon écarté par le programme » with `duplicateOf`. This is never a user decision and never counts as a false model fact, so it cannot trigger the automatic cut-off. The oldest proposal of each relation stays, and a project proposal whose fleet rule is only proposed stays too. A dry run on a copy of production data finds 14 duplicates among 119 pending proposals.

## [0.161.1] - 2026-11-01

### Fixed
- `docs/ANDROID-PARITY.md` still named app 1.3.1 after the 1.4.0 bump (33e5a62): `_test_android_parity.mjs` failed its "app version is in the document" check in the after-the-fact full run of ba196c3. Header now names app 1.4.0 (`versionCode` 32) and server 0.161.0; row 61 (inline audio player) moves from `partiel` to `oui`, since `/api/media` serves sounds from 0.161.0. No check is changed.
- `_test_item_review.mjs` and `_test_pipeline_catalog.mjs` were killed at the 300 s suite timeout mid-run in the same full run, while green alone (173 s and 146 s): both now run serially (`SERIAL_SUITES`) with their own 600 s cap (`SUITE_TIMEOUT_MS`), as in 0.149.1 and 0.159.6. No check is changed.

## [0.161.0] - 2026-10-31

### Added
- (server) `GET /api/media` serves sounds (`.wav`, `.mp3`, `.ogg`, `.m4a`, `.flac`, `.opus`) with the right audio `Content-Type` and `Range` support (206 + `Content-Range`), under the same fleet-roots-only path checks as images and videos (no wider access).
- (web) A cited sound (`[[fichier:…\A.wav]]` or any recognised file reference) now gets an inline `<audio controls preload="metadata">` player, like images and videos get their preview; a missing or refused sound drops its player and keeps the link.
- Regression coverage: `_test_media_preview.mjs` (player rendered for each audio extension) and `_test_media_route.mjs` (MIME, Range, exact bytes, refusal outside the roots and via `../`).

### Changed
- (android) The inline audio player of app 1.4.0 now plays: `/api/media` serves audio, which lifts the known limitation noted in 0.160.0 (no app change, no new APK).
- (server) Ported from lane task t-20261031T210440-4e70ed77 (commit 55e3ead), whose integration had been refused: its requirement line now cites its tests without any escaped pipe in a table cell.

## [0.160.0] - 2026-10-31

### Added
- (android) App 1.4.0 (versionCode 32): an audio reference (`[[fichier:<path>.wav|mp3|ogg|m4a|flac|opus]]`, same reference forms as the images and videos of 1.2.1) cited in the thread or in a card shows a compact inline player with play/pause, a draggable progress bar and the duration. It reads the file through the same `/api/media` route and token as images and videos. Only one player plays at a time (`SinglePlayer`); playback stops on the lifecycle ON_STOP and when the player leaves the composition. JVM test `AudioLinksTest` covers the audio link detection and the single-player rule.

### Changed
- (android) Known limitation: the player stays hidden as long as `/api/media` (`MEDIA_TYPES` in `server.js`) does not serve audio. Lifted in 0.161.0, which serves audio.

## [0.159.6] - 2026-10-31

### Fixed
- (server) The after-the-fact full regression of da317d9 was red on `_test_release_prebump.mjs`, killed at the 300 s suite timeout with every check green so far (same kill on 1751f54, c40e6d7 and e6208c8; 177 to 262 s alone): the bisect then blamed an Android-only commit. The suite now runs serially (`SERIAL_SUITES`) with its own 600 s cap (`SUITE_TIMEOUT_MS`), like `_test_item_delivery.mjs` in 0.149.1. No check of the suite is changed.

## [0.159.5] - 2026-10-31

### Fixed
- (android) App 1.3.1 (versionCode 31): the « RÉSULTAT REÇU » card of a musician addressed to the chef (awaiting the chef, `NEEDS_CHEF_INPUT:` sentinel, process pause `[p-… · pause n]`) was shown expanded with its whole text: the 1.3.0 fold rule only applied to chat bubbles (`ChatBubble`), and a single result opened its basket with every card in full (`ResultCard`). Such a card now starts folded on one line (project, « attend le chef », duration), expands on tap with its buttons, and folds back from its header. Rule `ChatFoldRule.resultFolded`, JVM test `ResultFoldRuleTest`.

## [0.159.4] - 2026-10-31

### Changed
- (android) App 1.3.0 (versionCode 30): in the chef thread only the dialogue between the user and the chef stays open; technical messages are folded on one line (« ▸ TYPE · summary »), expanded with a tap and folded back from their label. Folded: the messages received by the chef that the user did not type — any message with a server `source` (wake, pipeline, pause to decide, defect, permission, lane integration, musician notify; an @shortcut stays the user's own) and, since the server writes them without a source, the relays `[NEEDS_CHEF_INPUT_FROM:…]`, `[CALLBACK_WAKE …]`, `[ALERTE …]` (summary = its event line), the notices « ⏳ / ⚠ Ta réponse à la pause… » and `[REPRISE]` (a replayed user message stays open) — and the chef replies that start with `[ANSWER]`. The chef reports written for the user after a wake or an alert stay open. Rule `ChatFoldRule` (`ui/fleet/ChatFold.kt`), source first, fixed protocol prefixes otherwise; auto-read skips a folded reply. JVM test `ChatFoldRuleTest` on real chef-log messages.

## [0.159.3] - 2026-10-31

### Fixed
- (android) App 1.2.1 (versionCode 29): an image or video cited in the thread is previewed for every reference the web previews. `MediaLinks.cited` only read code spans, so the chef's `[[fichier:I:\Dev\Chef\icons\pitchball\pitchball-icon-512.png]]` showed on the web and not in the app. It now reuses `IdLinks.find` (explicit `[[value]]` / `[[fichier:value]]` marks, bare paths with drive letter, slash or backslash), also inside code spans, never inside a link or a URL; a code span that is a whole media path still counts. `IdLinks.kt` knows the same file extensions as `public/id-links.js` (`jpeg`, `gif`, `webp`, `mp4`, `webm`, `mov` were missing). The `/api/media?path=` URL built by the app was already right (200 on the real server).

## [0.159.2] - 2026-10-31

### Fixed
- (server) An Android app published by `copy-build.mjs` always gets its `/downloads` card: a new project created empty got its app module later, nothing ever wrote its `downloads.json` entry, and `/downloads/<app>/apk` answered 404. `scripts/downloads-register.mjs` (`registerDownloadApp`) adds the entry if absent (version source: the app module gradle file, or the `package.json` it reads `versionName` from), validated by the registry rules, atomic write, existing entries and layout untouched; called by `copy-build.mjs` at every publication and by `new-project.mjs` when the module already exists. The missing entry of the new game project is added.

## [0.159.1] - 2026-10-31

### Changed
- (android) App 1.2.0 (versionCode 28): ships the image and video previews delivered in the code since 0.156.0 (`MediaLinks.kt`, `Markdown.kt`, `Api.kt`) but never built — the app had stayed at 1.1.2 (versionCode 27). No code change.

## [0.159.0] - 2026-10-31

### Added
- (server) `dispatch.mjs --no-escalate`: a light Development run never climbs to the full mode. Also set when the request contains « pas de montée en complet » (case, accents and spacing ignored, `noEscalateRequested` of `pipeline-engine.mjs`); kept in `run.json.noEscalate`, carried through the queue in the request text. Over its scope (`lightScope`), the run goes on light, delivers what is done and lists what goes beyond in « Reste à demander séparément » (`reste.md`, final result), like « découper »; traced `system/pipeline_escalate_refused`. Light runs asked « Pas de montée en complet » had climbed anyway (107 and 127 min).

### Changed
- (server) An item accepted as already covered by the existing code (`DEJA_COUVERT`) no longer counts in the items limit (`run.json.coveredDone`, `pipeline_item_done.covered`). A covered light request already skipped 4b, so it never triggered the escalation.

### Fixed
- (server) `scripts/suite-lock.mjs` header: locks live in `suiteLockDir()`, not `logs/suite-locks`.

## [0.158.4] - 2026-10-31

### Fixed
- (server) `scripts/_test_model_backoff.mjs` was flaky (failed in targeted checks on 2026-10-30, e.g. "844 ms puis 730 ms"): it compared two end-to-end gaps (step done → next step start) that also include the chef notice and the next step's process start, whose cost varies by up to ~1 s under load, against waits that differ by only 300 ms. The "growing delays" check now compares the waits themselves (`pipeline_backoff` → `pipeline_backoff_end` timestamps, ~20 ms of noise); the end-to-end gaps keep only their lower bounds. Not weakened: an engine that waits a constant delay or no delay still fails the check (verified by breaking `backoffWait` both ways).

## [0.158.3] - 2026-10-31

### Fixed
- (server) Targeted test selection now runs the existing tests that READ a changed production file (post-mortem A4 of the BookHaven run p-20261030T174518-53d2c7: a pytest reading `epub_reader.html`, `test_release_*` reading `CHANGELOG.md` / version files were left out, so a delivery went green while the full suite was red). `scripts/pipeline-speed.mjs`: `readersOf` (bounded textual search, relative path or standalone file name); `selectForChanged` adds the tests that cite a changed changelog, registry, version, doc file or a file of another zone; `selectAreaTests` also schedules a zone the diff does not touch when one of its tests reads a changed file (targeted under the `targetedTests` lever, its whole suite otherwise, reason in `why`). Beyond `citedTestsMax` readers (`.orchestrateur/pipeline.json`, default 25) the zone's whole suite runs, said. `pipeline-engine.mjs` reports a zone suite run for that reason (`pipeline_suite_targeted`). Replay of BookHaven commit 52a335d: `tests/test_android_epub_theme_persist.py` is now selected.

## [0.158.2] - 2026-10-31

### Added
- (server) `scripts/_test_gradle_version_code.mjs`: regression test on a real BookHaven excerpt of `android/app/build.gradle.kts` (`versionCode = 144`, `versionName = "2.0.11"`). `versionSlot` recognises `versionName = "x.y.z"` and the program delivery bumps `versionCode` by 1 in the same delivery (2.0.11 → 2.0.12, 144 → 145).

### Changed
- (server) `scripts/regression-perimeters.json`: the new suite is attached to the same perimeter as `_test_python_version_slot.mjs`.

### Notes
- The behaviour was already ensured by the existing code (`versionSlot` and the `versionCode` increment in `scripts/code-delivery.mjs`, commit 95b67ee); the new test serves as documentation. The 2026-10-30 production defect therefore does not come from the Kotlin gradle format. Unverified lead: the version file chosen per zone (`deliveryVersionFiles` in `pipeline-engine.mjs`) or the repository state at that time.

## [0.158.1] - 2026-10-31

### Fixed
- (server) Pipeline step checks are recorded with their real launcher. The engine adds `ORCH_REGRESS_PIPELINE_PROJECT/RUN/STEP` to the test command (`stepLauncherEnv`, kept out of the suite-cache key); `launcherOf` reads them (`kind: 'pipeline-step'`, run, step); `regression.mjs` reads its launcher before removing the turn markers (it used to say « hors d’un tour » for every run). A step check never raises « Non-régression terminée KO » to the chef: its run handles the failure.
- (server) The after-the-fact full run (idle-regression) also waits for the PROJECT to be quiet for `idleMin`: last write of its musician logs (turns, steps, lanes) and last check of its `.regress/history.ndjson` / `.regress/live/`, its own runs excluded (`projectActivityAt`). On 2026-10-29 it started at 17:59:28, 4 s after the last delivery check, because only the user's activity was measured. A version already green is still never relaunched; a relaunch after an interruption stays allowed.
- Tests: `_test_chef_alerts.mjs` (step check), `_test_idle_regression.mjs` §11 (replay of 2026-10-29). Server restart needed for the sweep and the alerts; the engine and `regression.mjs` are active at once.

## [0.158.0] - 2026-10-31

### Added
- (server) `scripts/suite-lock.mjs`: one test-suite run at a time per project, enforced by code. A single machine-wide lock directory (`suiteLockDir()`: `%TEMP%\orchestrateur-suite-locks`, or `ORCH_SUITE_LOCK_DIR` for tests) and a single project key (`projectKey(cwd)`, from `git --git-common-dir`), so a lane and its main copy share the same lock. A second request for the same project waits, then runs, never in parallel; if it waited and the git tree content and command are identical to the first run's, it reuses that result (code and report) instead of relaunching.
- (server) Global cap on COMPLETE suites running at once on the machine, all projects together: `pipeline-enforce.mjs tuning-values --suite-max N` (1 to 8, default 1). Targeted runs are not subject to it.
- (server) Visible waiting: « suite en attente du verrou : <qui le tient> … », repeated every 30 s, written by the engine as `system/pipeline_progress` in the musician's log (console / runner log for other launchers).
- (server) `ORCH_SUITE_LOCK_HELD=<project key>` lets a launcher that already holds the lock run its command (`regression.mjs` exports it to its suites).
- Test: `scripts/_test_suite_lock.mjs` (serial suite: measures overlaps).

### Changed
- (server) The engine (`runTestCommand`), `regression.mjs`, the after-the-fact runner (`idle-regression-runner.mjs`) and the clean-copy check all take the suite lock around the test command.

## [0.157.0] - 2026-10-31

### Added
- (server) orchestrateur-dev runs only the selected test files at each pipeline step. Its `.orchestrateur/pipeline.json` declares `targetedTestCommand` = `node scripts/regression-files.mjs {files}`: the new minimal launcher keeps the `scripts/_test_*.mjs` among the paths the engine gives (fixtures and sandbox files dropped) and runs `regression.mjs --only-suites <them> --no-browser`, whose report on the exact tree is the one the pre-commit delivery gate reads. Before, every step fell back to `regression.mjs --targeted` over the whole perimeter (« commande de tests ciblés inconnue », about 24 min per step, cut at 25 min). `testCommand` is unchanged and stays the after-the-fact full run. Covered by `scripts/_test_regression_files.mjs` (perimeter `outillage`).

## [0.156.3] - 2026-10-31

### Fixed
- (server) Lever `asideRedo` now also redoes item 0 (the light work done before the escalation to the full mode). Its set-aside patch no longer applying used to leave only « écarter l’item », throwing the core of the request away (seen 4 times on 2026-10-29). A `(revue item 0)` case is appended at the END of `tests.md` (no renumbering, `appendItemZeroCase` of `scripts/aside-rework.mjs`: only trailing whitespace is trimmed), rewritten on HEAD with the old patch and the defects as hints, then reviewed and delivered; once per item, and « écarter l’item » is still offered on a second failure. The review diff of group 0 starts from its recorded tree. Covered by section 8 of `scripts/_test_smart_pause.mjs`.

## [0.156.2] - 2026-10-30

### Fixed
- (server) Delivery by the program no longer fails with « version introuvable dans <projet>.py » on a Python project (defect seen in production on 0.153.0, [projet]): `readVersion()` of the engine (`scripts/pipeline-engine.mjs`) and the version slot of `scripts/code-delivery.mjs` now read, and the delivery rewrites, a Python module constant `__version__ = "x.y.z"` (single or double quotes, optional annotation) in `.py` / `.pyi` files. The comment listing the supported formats is exact again. `versionSlot` already handled the formats it knew (proof: `scripts/code-delivery.mjs`, `.orchestrateur/pipeline.json`); the missing format was `__version__`. Covered by `scripts/_test_python_version_slot.mjs`.

## [0.156.1] - 2026-10-30

### Changed
- (server) `prod-jump.mjs` never refuses a production jump for want of a test report and never asks to run one: a missing or red report is a printed warning (`preflight().warnings`), whatever the idleRegression switch. Nothing is lost: `prod-before-<tag>` is still tagged before the fast-forward, and the rollback command (`rollbackCommand`) is printed with the plan and after `--apply`; the full non-regression keeps running after the fact, while idle. Clean production, no running turn and fast-forward only still block. User request (2026-10-30): « Annules les tests et passe en priorite une protection contre ca, de maniere a ne rien perdre, mais encore moins du temps ».
- Test expectations of `_test_targeted_regression`, `_test_regression_perimeters` and `_test_idle_regression` aligned (refusal → warning); new section 5 of `_test_todo_untracked.mjs`.

## [0.156.0] - 2026-10-30

### Added
- (android) Image and video previews in the native thread: a cited path whose extension is an image or video type known to the server becomes a thumbnail that opens full screen, or a video link, through the same read-only `/api/media` route and the same token as the web dashboard. A missing or refused file, a path of another type, or a path without extension stays a plain link without preview (`MediaLinks.kt`, `Markdown.kt`, `Api.kt`).
- (android) Unit test `MediaLinksTest` and suite `scripts/_test_android_media.mjs` for the media link extraction.
- Requirement traced in `docs/USER_REQUIREMENTS.md` (task 2 of 2 of the media request, Android side), with a reference to the existing suite test `_test_android_media.mjs`.

### Changed
- Behaviours already ensured by existing code, kept as documentation by the added tests: only a cited path with a known image/video extension is retained as media (`android/app/src/main/java/com/orchestrateur/data/MediaLinks.kt:15`, commit 9ab0f51), and the request is traced in the requirements register (`docs/USER_REQUIREMENTS.md:229`).

## [0.155.0] - 2026-10-30

### Added
- (server) Un constat de relecture qui ne porte que sur la documentation, un commentaire, une docstring, le CHANGELOG ou le compte rendu ne bloque plus la livraison : il passe dans les notes de livraison après au plus un tour de correction (`scripts/review-doc-policy.mjs`, `scripts/pipeline-engine.mjs`). Un constat sur du code ou un test, y compris un constat mixte, reste bloquant.
- (server) Test `scripts/_test_review_doc_nonblocking.mjs` (doc seule non bloquante, code bloquant, mixte bloquant), rattaché à `scripts/regression-perimeters.json`.
- (android) Liens média : détection des liens image/vidéo dans le Markdown du fil (`MediaLinks.kt`, `Markdown.kt`), test JVM `MediaLinksTest` et ligne de `docs/ANDROID-PARITY.md`.

## [0.154.0] - 2026-10-29

### Added
- (server) Read-only media route (`server.js`): serves an image (png, jpg, jpeg, gif, webp) or a video (mp4, webm, mov) located under a fleet root (`I:\Dev`, `I:\orchestrateur` and its attachments), with the right content type. Video supports `Range` requests (206, correct `Content-Range`, exact bytes). A path outside the roots (including via `../` or a link) and any other extension are refused without serving anything. That refusal (item 3) was already ensured by existing code (commit 3dd2872, `server.js`); the added test (`_test_media_route.mjs`) serves as documentation.
- (web) Preview in the thread: a `[[fichier:…]]` link or a path naming an image shows a thumbnail that enlarges on click, a video shows a `<video controls>` player; a missing or refused file keeps its plain link, without error. Works on a 390 px mobile screen (`public/id-links.js`, `public/id-links.css`).

## [0.153.0] - 2026-10-29

### Added
- (server) Optional `areas` in `.orchestrateur/pipeline.json` (`name`, `paths`, `testCommand`, `targetedTestCommand`, `testGlobs`, `versionFiles`): only the areas touched by the diff run their test commands (red, green, suite, deliver), their test files count as tests for the red step, and the bumped version is the one of the touched areas. Without `areas`, nothing changes.
- (server) With the `targetedTests` lever, the targeted test command is deduced for `python -m pytest` projects and for Gradle areas (`--tests <class>`).
- (server) The after-the-fact full run also runs every area's command, for declared (`idleRegression`) and undeclared projects alike.

### Changed
- (server) With `targetedTests` and idle regression on, a modified code file no test reaches (typically a `.kt`) no longer forces the full suite: the item's tests, the modified tests and the same-area tests that name the class run instead. Neither the start nor Livrer runs the full suite; it runs once, after the fact, during inactivity.

## [0.152.3] - 2026-10-29

### Fixed
- (server) After-the-fact regression: `_test_phase4b_harness.mjs` took 515 ms against its 500 ms latency cap while running ALONE on a loaded machine, which kept the post-hoc run red and blocked the production jump. This was not a code regression: the test file is unchanged and green on HEAD. `runSuite` (`scripts/suite-runner.mjs`) now gives this suite, and only it (`RETRY_ONCE_SUITES`), a single re-run: a real regression fails twice, a load spike does not. The first failed attempt is kept in the suite output. The 500 ms cap is NOT loosened. The suite was already serial (`SERIAL_SUITES`, b20af7e, 77d66e6, `scripts/suite-runner.mjs:72`, `scripts/regression.mjs:222`), which did not suffice.

## [0.152.2] - 2026-10-28

### Fixed
- (tests) After-the-fact full run of acf03ed red on two suites, bisected to 2074edf (v0.150.0):
  - `_test_queue_api.mjs`: the sandbox that evaluates the real drain block of `server.js` now passes a pass-through `loopMon` double (`wrap`, `tracked`); since 0.150.0 the block wraps `sweepQueues` in the event-loop lag monitor, and the sandbox threw `ReferenceError: loopMon is not defined`.
  - `_test_no_dispatch_chef.mjs`: `chefTurn` now waits for the `user_prompt` of every task `dispatch.json` reports as launched before reading the musicians' logs. It waited only while a `.pid` existed, so under parallel load the detached dispatch to R had not started yet and « la vraie tâche du même message part normalement chez R » failed intermittently. No assertion changed.

## [0.152.1] - 2026-10-28

### Fixed
- (server) Chef-answer relay: an answer already applied with `--pipeline-resume` that waits in the musician's queue (pause replies go first, 0.148.0) is now reported as "applied, queued" instead of "not applied". The message no longer carries the relay marker nor asks the chef to answer again, so it no longer creates duplicates in the queue. The alert has its own key (`run:n:queued:id`): if the entry disappears without the pause being settled, the pause is reported again as not applied, never lost silently.

## [0.152.0] - 2026-10-27

### Fixed

- (server) Exploitation lane: a version-only change in a code file (e.g. `__version__ = "2.13.0"` in `bookhaven.py`) is no longer treated as a change of behaviour. `isVersionOnlyDiff` recognises a diff made only of plain version-literal assignments, so the release files are kept and delivered instead of being reverted and the request re-run in the Development.
- (server) Exploitation delivery only commits the files changed by its own turn (`state.exploitChanged`), plus the CHANGELOG, register, version files and version mentions. Uncommitted work of another run paused in the same copy is no longer swept into the commit (psyProfile, commit 3ab9bd8). `commitWork` and `deliverRelease` gain an optional `only` list; without it the behaviour is unchanged.

### Changed

- (server) `behaviourFiles` accepts a `versionOnly` predicate. `isVersionOnlyDiff` is still permissive for a line that mentions "version" with an X.Y.Z literal; a tighter check is left for a separate small task.

## [0.151.1] - 2026-10-27

### Fixed

- (server) Livrer no longer reports "the step modified no file" when the pre-commit `delivery-gate` hook refuses the release commit. `deliverRelease` keeps the hook's whole report (12 lines at most) in `why` and lists the uncommitted files in `changed` (`git status --porcelain -z`) instead of an empty list; the engine no longer overwrites `changed` with `[]`.
- (server) When the hook refuses the commit with a `delivery-gate` message, the project's `testCommand` is run once on the release tree (it writes the report the hook reads) and the commit is retried once. `--no-verify` is never used.
- (server) New pause cause `delivery_gate` (`pause-diagnosis.mjs`): the menu offers "confier au model" (run the test command, then make the single delivery commit) instead of the ineffective "changer d'approche"; same anti-loop family as `code_delivery`; settled by the chef like the other process pauses.

## [0.151.0] - 2026-10-27

### Fixed

- (server) Parallel lanes: a dispatch made from a chef or slot turn, a request replayed from the queue and a pool slot fill are no longer treated as the user's direct dialogue. When lane 0 is busy and a lane k >= 1 is free they now run in a lane instead of being serialised by rule `lane0-direct`. Only the user's own message keeps `lane0-direct`. The decision is extracted into the pure `isDirectDialogue` (`scripts/lane-rules.mjs`) and used by `dispatch.mjs`; the rule text now states what it covers, so the logged serialisation reason is the real one.

## [0.150.0] - 2026-10-27

### Added
- (server) Event-loop lag monitor (`scripts/loop-lag.mjs`, wired in `server.js`): any stall above 2 s is logged with its duration and the sweep or route that was running. Test: `_test_loop_lag.mjs`.
- (server) `server-crash.log` rotation (`scripts/log-rotate.mjs`). Test: `_test_crash_log_rotation.mjs`.
- (watchdog) Heartbeat guard: no restart while the server heartbeat is less than 3 minutes old, even if the probes report "down". Real case replayed in `_test_watchdog_heartbeat.mjs`.

### Fixed
- (server) The 60 s requests reconcile (`sweepRequests` / `reconcile` in `scripts/requests.mjs`) no longer re-reads up to 1.5 GB of logs synchronously: per-task offset and size already scanned are remembered, only appended bytes are read, `offsetAtTime` searches from the end, and the work of one pass is bounded by a budget. Test: `_test_reconcile_incremental.mjs`.
- (server) Other log-reading intervals of the server (`routage-pending.mjs`, `server.js`) read incrementally or asynchronously.

### Changed
- (watchdog) Comments document that `server-crash.log` is shared by every server instance started in the folder (`DEATH_LINE`), and that `scanTail` / `offsetAtTime` can exceed the remaining pass budget by one read (comments only, no logic change).

## [0.149.3] - 2026-10-27

### Added
- (server) After-the-fact full runs: anti-loop for automatic fixes. A red full run that follows an automatic fix no longer triggers a second automatic fix. The project is marked "to examine" (`toExamine`, visible in `idle-regression.mjs status`), an identical or different failure is told apart (`failureSignature`), the chef is alerted once with the failing tests, then the sweep waits. A new attempt happens only through `node scripts/idle-regression.mjs fix <project> --now` or after a new commit.

### Changed
- (server) The hold is stricter than "same suite": a DIFFERENT failure right after an automatic fix is also held. `lastFix` is cleared only by a green full run (not by a green clean-check), so a later red run after a clean-copy fix is held "to examine" too.
- `CLAUDE.md` (section 0.142.0) documents the anti-loop rule; `holdAfterAutoFix` comment clarified.

## [0.149.2] - 2026-10-26

Incident reported by the chef on the production server (7777, v0.148.0): the watchdog restarted a server that was only frozen, killing every running turn (restarts #4 to #8 on 2026-10-26). Run p-20261026T161242-466928. Partial delivery: only the watchdog is fixed, the periodic task that blocks the event loop is NOT yet fixed.

### Fixed
- (server) Watchdog: the port regex of `portIsListening` (`scripts/server-watchdog.mjs`) was built in a template literal, so `s` became `s` and netstat lines never matched. A frozen-but-listening server was classed DOWN after 2 expired probes (about 20 s) and restarted; it is now classed SLOW and needs the 18 probes (about 3 min) planned for a frozen server. New suite `_test_watchdog_frozen.mjs` replays a frozen server that still listens (no restart), attached to its regression perimeter.

### Known, not yet fixed
- (server) Cause of the freezes, found by measurement on production data (dry run): the 60 s `sweepRequests` -> `reconcile` (`scripts/requests.mjs`) re-reads up to 32 MB of each project journal for every stale `a_traiter` task (45 tasks, 1.5 GB per pass, 4.4 s synchronous). It is not corrected here.
- (server) Still to do: incremental reconciliation, event-loop latency monitor, watchdog heartbeat check before killing, `server-crash.log` rotation (61 MB).

## [0.149.1] - 2026-10-26

After-the-fact full non-regression of 6a111c2 (idle run `report-idle-full-6a111c2-mvph2sez`) was red on four entries; Incident fix.

### Fixed
- (server) TODO panel keeps the keyboard focus on the same item when the list is rebuilt (15 s refresh, order save): `render()` gave it back only after its own save, so Alt+↑/↓ users lost their place on every refresh (`navigateur:todo-item-drag`, « focus perdu après Alt+↓ »). The browser path now also checks the focus across a list refresh.
- (server) `_test_dev_instance_pipelines.mjs`: the static check that `runSuite` passes the project's test delay accepts the optional `ctx.testTick` argument added in 0.149.0 (the delay was still passed; only the pattern was stale).
- (server) `_test_item_delivery.mjs` (≈225 s alone) and `_test_pipeline_speed.mjs` (≈283 s alone) get their own 600 s suite cap; `_test_item_delivery.mjs` also runs serially. Both were killed at 300 s under the full run's parallel load with every check green so far.

## [0.149.0] - 2026-10-26

Defect reported by the chef on run p-20261026T090638-774755: each targeted check (`regression.mjs --targeted --no-browser`) lasted 20 to 30 minutes, the engine then ended with `code null / no KO`, and the server raised a false « musician stuck » alert.

### Fixed
- (server) Targeted non-regression pass is bounded: with `--no-full` / `ORCH_UNIT_DELIVERY=1` the selection is capped (15 suites at most: those that name or directly import a changed file plus its dedicated test, closest first) and every suite dropped is listed in the output and in `report.selection.dropped`; the rest is left to the after-the-fact full run.
- (server) A targeted pass exceeding its deadline (`--timeout-min` / `ORCH_REGRESS_TIMEOUT_MIN`, 25 min by default only with `--no-full`) ends with an explicit « DÉLAI DÉPASSÉ » report (suites passed, failed, not run), exit code 5, and a `timeout` report refused at delivery.
- (server) The pipeline engine emits `pipeline_progress` heartbeats while a test command runs (`runCommandTicking`).

### Changed
- The deadline decision is a pure function, `targetedDeadlineMin` in `scripts/regression-targets.mjs`, tested on its behaviour with and without `--no-full` / `ORCH_UNIT_DELIVERY`.

## [0.148.0] - 2026-10-26

Defect seen in production (v0.146.1, a project, 2026-10-26), under the user
rule « arrête de poser des questions de découpage. tu sais comment est organisé
le process mieux que moi » (process pauses settled by the chef): the dev run
p-20261026T054929-0a9af5 paused on its items limit, its last item committed
(provisional commit of the grouped review), so the main checkout was CLEAN —
and 0.144.0 held the queue only for a checkout left dirty. Six seconds later
the head of the queue (a Rédaction task) started p-20261026T071728-dc2b31 in
that checkout; the chef's relayed answer « découper » then found lane 0 busy
and was queued at the END (and again, given by hand with `--pipeline-resume`,
in position 3): the run stayed paused for hours until the chef reordered the
queue by hand.

### Fixed

- (server) A paused run holds its lane for any new pipeline run, clean checkout
  included (`startBlocker` of `scripts/queue-requeue.mjs`): the drained head
  goes back to the head of the queue, `heldBy {kind: 'paused-run'}`, until the
  run ends or is closed — exactly as for a dirty checkout. No paused run and a
  clean checkout: nothing held, as before.
- (server) An answer to a pause passes before the ordinary tasks of the queue:
  `dispatch.mjs` (`queuedPauseReply`) marks `pauseReply` on a queued dispatch
  that answers a paused run — the chef's relay of a pause, `--pipeline-resume`
  (also set by `[CHEF_ANSWER]`), the lane resume, or a menu word while a run of
  the project waits — and the server (`queuePush`, `queueInsertIndex`) inserts
  it after the answers already waiting, before a held head and the ordinary
  tasks. An ordinary task, or the chef's answer to an ordinary question
  (`[RELAIS: question]`), is never prioritised. `pauseReply` is shown in
  `GET /api/queue/:project`. Restart needed (server queue); `dispatch.mjs` is
  active at once.
- Recipe: `_test_queue_requeue.mjs` §7 replays the production case; its §1
  check « paused run, clean checkout ⇒ nothing held » now expects the hold
  (behaviour revised by this request).
- (server) Non-regression tooling: `_test_pipeline_gates.mjs` (231 to 292 s over
  the last releases, already run alone) was killed at the 300 s suite cap with
  all its checks green so far; `SUITE_TIMEOUT_MS` of `scripts/suite-runner.mjs`
  gives it 600 s (`_test_parallel_suites.mjs` checks it).

## [0.147.0] - 2026-10-24

Complement to the user agreement « oui » (2026-10-24, clean-copy validation and
precise alerts), from the post-mortem of p-20261024T033920-3a0055: a clean copy
linked `node_modules` by a junction but never replayed the project's
`postinstall` script, so the files it generates — ignored by git, e.g. a
vendored `frontend/vendor/vue.global.prod.js` — were missing and the project's
tests failed (404) for no reason of the code under test.

### Added

- (server) `scripts/copy-setup.mjs`: the project's setup step in a clean copy,
  run right after the dependency folders are linked — `.orchestrateur/
  pipeline.json` → `setupCommand` (string = shell, or argv array; for non-npm
  projects; `false` disables the step; `setupTimeoutMin`, default 10), else
  `npm run postinstall --if-present` when package.json declares a
  `postinstall`, else nothing. Output logged; a failure is a named failure of
  kind `setup` (« tests non lancés : préparation « … » en échec : code N — … »,
  KO id `setup:échec`), the tests are not run.
- (server) Applied to every clean copy: the clean-copy validation of the
  onboarding (`pipeline-onboard.mjs`, `new-project.mjs`, `--check-clean`, red ⇒
  not put in service with that reason), the after-the-fact runner
  (`idle-regression-runner.mjs`: code 71, ko `setup:échec`) and pipeline lanes
  (`dispatch.mjs`, after `provisionPipelineLane`; replayed only when the
  command, package.json, package-lock.json or pipeline.json change — stamp in
  the worktree's own git dir; log `logs/lanes/<p>/<k>.setup.log`; failure ⇒
  `system/lane_setup_failed` in the musician's log, the run goes on).
- Test `_test_copy_setup.mjs` (replay of the case: generated file absent → setup
  → present; failing setup; declared setupCommand; lane stamp; real runner).

## [0.146.1] - 2026-10-24

### Fixed

- (server) Design pipeline: a step served by codex (the second opinion on
  gpt-6-astra, its suggested model) receives ALL the captures as images. codex
  has no Read tool, so the captures left beyond the 20-image cap (an Anthropic
  API rule, with its 2000 px edge) could never be looked at: in the real replay
  of 2026-10-24 the second opinion was refused twice for « captures not looked
  at » (`attachPlan(shots, { provider })`). Once fixed, it judged the 40 final
  captures and found 6 P2 the Opus critique had not flagged.

## [0.146.0] - 2026-10-24

User agreement (2026-10-24): « ok » to the chef's proposal of a dedicated
« Design » pipeline, after « l'ui de [projet] est vraiment moche. quel model la
fait » and « faut-il un pipeline dédié ? ». The Development checks that the code
works (DOM, texts, contrasts) but nobody ever looked at the rendered screen:
interfaces were judged « vides », « pas pro », « moches » several times.

### Added

- (server) Pipeline `design` (`scripts/design.mjs`, catalogue, Models tab
  « Design »): Capturer (program) → Critiquer (vision) → [Corriger → Capturer →
  Critiquer] while a P1/P2 remains → Second avis (vision, another family) →
  Vérifier (program) → Livrer.
  - **Real captures**: every screen and state in mobile 390×844 and desktop
    1280×800, rendered by headless Edge/Chrome (playwright-core), into the run's
    artefact folder (git-excluded). The project declares how in
    `.orchestrateur/pipeline.json` → `design`: `capture` (its own command
    writing PNG files into `{out}`, the most faithful: fake engines, error
    states), or `start` (`command`, `url` with `{port}`) + `screens`
    (`[{id, path, actions}]`, closed list of actions: click, fill, press, wait,
    waitFor, hash, eval); without a declaration, the project's static
    `index.html` and its sibling pages. Files the application writes while it
    runs are put back. Impossible capture ⇒ a pause that names the cause and
    the declaration to add (« relancer l’opération » tries again).
  - **The model sees the screens**: the captures are joined to the step's
    message as images (stdin envelope of `dispatch.mjs`: native image blocks
    for Claude, `--image` for codex), at most 20 per turn and 2000 px, mobile
    and desktop alternating (mobile first); any other capture must be opened
    with Read (checked in the logs of every attempt of that step: a retry in the
    same session keeps what it already opened). Both rules come from the real
    replay below: with the first 20 captures in name order (all desktop), the
    critic opened only 7 of the 20 mobile screens, and on its retry only the 13
    others. A refused critique is diagnosed by the code as an incomplete
    critique (« corriger le format »), never « a criterion too strict » with
    « abandonner » as the only choice.
  - **Critique checked by the code**: one entry per capture, each problem P1
    (not professional), P2 (clearly bothers) or P3 (finish), the critic's own
    stop criterion (`critere_arret`) and `arret` consistent with the problems;
    the list of P1/P2 driving the loop is computed by the code, never taken
    from the model.
  - **Correction**: display only (HTML, CSS, templates, displayed texts), the
    project's graphic charter as the frame (`design.charte`, else a known name
    such as `docs/CHARTE-GRAPHIQUE.md`), tests unchanged (protected) and the
    suite green; a NEW external resource (font, stylesheet, script or image of
    another site, CDN) is refused unless declared in « ## Ressources
    externes ». The problems to fix are written by the orchestrator
    (`a-corriger.json`).
  - **Anti-loop**: at most `design.maxRounds` correction rounds (3 to 5, 4 by
    default), then a pause « review » (a process pause: the chef settles it
    under `chefPauses`); the critique's problems are the next round's work
    list, not delivery defects.
  - **Independent second opinion** on the final captures (previous critiques,
    work list and corrections hidden during its turn); its P1/P2 send the run
    back to a correction within the same round budget. Same model family as the
    critique ⇒ said in the report.
  - **Vérifier**: the project's test command (its targeted selection where the
    project declares it — orchestrateur-dev; no style-detail test asked), the
    captures before/after copied to `logs/runs/<run>/captures/{avant,apres}`
    (outside the repository) and cited in the result with the rounds, counts
    and stop criterion.
  - **Livrer**: version, CHANGELOG, one commit (by the program under
    `codeDeliver`), never a push; skipped when nothing was corrected.
- (server) Classification: rule of MEANING `DESIGN_RULE` (« ugly, empty,
  unprofessional, redo the style, presentation, UI polish » → design; a new
  screen, function or behaviour → dev); prefix `/design`; `--pipeline design`.
- (server) Switch `design` (`pipeline-tuning.mjs`), off by default, frozen per
  run: off = 0.145.0 exactly (not offered, prefix ignored, `--pipeline design`
  refused 64). On: in service on every project in service, without being
  listed in `enforcement.pipelines` (`pipelineServed`).
- (server) Models page: cases `design.critiquer`, `design.corriger`,
  `design.second-avis` (vision required) and `design.livrer`; suggestions
  Opus 5.5 (critique, correction) and gpt-6-astra (second opinion).
- Tests: `_test_design.mjs` (real headless capture, a project's capture
  command, the replayed case, anti-loop, second opinion, guardrails, switch).

## [0.145.0] - 2026-10-24

User agreement (2026-10-24): « oui », to the chef's two proposals after the
first night of after-the-fact full runs (three projects red, two of them only
because files were missing from a clean copy — an AAR ignored by git, fixtures
ignored by git —; another project's alert said « KO : testCommand » while one
test out of 559 failed).

### Added

- (server) Clean-copy validation of a project's test command
  (`scripts/clean-copy-check.mjs`): the `testCommand` runs once in a detached
  `git worktree` of the current commit, dependency folders linked like the idle
  runner (`node_modules`, `.venv`, `venv`; `local.properties` copied), nothing
  else. Red ⇒ the reason names the failed tests (or why the command could not
  run) and the git-ignored files the output points at (by path or by name).
  Result kept in `logs/clean-check.json`, full output in
  `logs/clean-check/<projet>.log`.
  - `pipeline-onboard.mjs` (and so `new-project.mjs`, through
    `serviceNewProject`): checked before anything is written; red ⇒ not put in
    service (new-project exit 67, « HORS SERVICE » with the details), nothing
    committed.
  - `pipeline-onboard.mjs --check-clean <projet>|--all|--changed`: re-checks the
    projects in service and the dev instances (never a production); a red check
    is a blocking warning (exit 1) with the useful output, never a removal from
    service; `--changed` = only a testCommand changed since its last check, or
    red on an older commit (exit 2 when nothing to check).
  - Idle sweep (`idleRegression` on): a declared project (whose full run does
    not use the testCommand) gets a `clean-check` step before its full run when
    its testCommand changed; red ⇒ alert to the chef and an Incident fix request
    (`[COPIE PROPRE ROUGE]`). An undeclared project's full run is that check and
    is recorded as such.
- (server) `scripts/test-failures.mjs`: the failed tests read from a test
  command's output — node --test (spec and TAP), pytest, unittest, gradle/JUnit,
  dotnet test; otherwise the last useful lines — and « the command could not
  run » (environment, missing file, build or collection error) told apart from
  « N tests failed ».

### Changed

- (server) After-the-fact full runs of projects outside the orchestrator: the
  runner's `ko` names the failed tests (`test:<name>`, or
  `testCommand:non-lancée`), the result carries `failures` and `ignored`; the
  chef's `posteriori` alert and the Incident request say « Échec : 1 test en
  échec sur 559 (pytest) : « … » » with one line per test, never « KO :
  testCommand ». The culprit search compares test by test; a step whose command
  could not run stays red, as before.

## [0.144.1] - 2026-10-24

The after-the-fact full non-regression (worktree of commit e8e0c6e) was red on
every knowledge-graph test: `_test_kg_facts`, `_test_kg_queries`,
`_test_kg_replay`, HTTP `kg-review`, browser `kg-tab` and `kg-tab-mobile`.
They were green in the dev checkout.

### Fixed

- The anonymised corpus files `tests/kg-corpus/before/config.json` and
  `model-routing.json` were caught by the global `.gitignore` rules, so they
  were never committed and were missing from any clean checkout (index of
  37 nodes instead of 162, every corpus project unknown). They are now
  committed as `config-fixture.json` / `model-routing-fixture.json` and laid
  out under their real name by `corpusCopy` (same reason as
  `runs-fixture.json`: a committed file under those names would be « covered »
  by every suite that mentions them).

### Added

- `_test_repo_hygiene.mjs`: no file under `tests/` may be ignored by git (a
  fixture caught by an ignore rule passes locally and breaks in a clean
  checkout).

## [0.144.0] - 2026-10-23

Defect seen in production (2026-10-23): while the dev run
p-20261023T153721-ec927d of a project was paused in its main checkout (a
process pause waiting for the chef, its files uncommitted), the server drained
the musician's queue; the head (task r-20261023T150628-291c4c#1) started a new
dev run, was refused « modifications non commitées (1 fichier(s)) » and was gone
from the queue — the next task too. The chef noticed by hand.

### Fixed

- (server) A new pipeline run launched from the queue (`--no-queue-if-busy`) or
  with `--queue-if-busy`, whose main checkout a paused run left dirty, goes back
  to the queue — at the HEAD when it came from it — held by that run
  (`heldBy {kind: 'paused-run', run}`), before anything is written to the
  musician's log (only a `notification/queue_entry_held`) and before the
  classifier model is called. The server does not launch a held head while the
  run is paused; its end or its closing (`close-run.mjs`) releases it
  (`scripts/queue-requeue.mjs`, `queueHeadHeld` in the drain and the sweep).
- (server) A queue head that finds no free lane goes back to the head of the
  queue instead of waiting in place and dying after 4 h (`capacity`, retried on
  the musician's next result or after 60 s).

### Added

- (server) A dirty checkout no paused run explains keeps the task at the head of
  the queue (`dirty`, durable, retried on a result or every 10 min,
  `ORCH_QUEUE_HELD_RETRY_MS`) and is raised once to the chef by `chefAlerts`
  (new kind `queue`, key stable across requeues). `POST /api/dispatch` accepts
  `heldBy` and `front`; `GET /api/queue/:project` shows `heldBy`.
- Suite `_test_queue_requeue.mjs` (replay of the production case, real
  dispatch.mjs) and the matching line of `docs/USER_REQUIREMENTS.md`.

## [0.143.0] - 2026-10-23

User's « ok » (2026-10-23) to the chef's proposal to speed up the pipelines,
measured on six real full-Development runs of one project (304 model calls,
319 min of model time, 27 refusals; 4b 119 min / 94 calls, 4a 106 min / 73
calls, Review 41 min / 61 calls, Understand + Design replayed by every new run,
almost every run stopped on « découper »: 15 tests or 90 min). Six levers in
`scripts/pipeline-speed.mjs`, each behind its own switch of
`pipeline-tuning.mjs`, off by default and frozen per run (`run.json.tuning`,
`run.json.tuningValues`): off = 0.142.0 exactly.

### Added

- (server) Lever `limits`: the run limits are set hot —
  `node scripts/pipeline-enforce.mjs tuning-values [--items N] [--run-min N]
  [--review-batch N] [--red-green-max N] | --reset` (model-routing.json →
  `enforcement.tuningValues`, re-read at each dispatch, frozen when a run
  starts, reset by `off --all`). With the lever on: 25 tests and 150 min of
  working time per run by default (instead of 15 / 90 min, which the
  `ORCH_PIPE_*` variables still set when the lever is off).
- (server) Lever `redGreen`: a small item (≤ `redGreenMaxTests` = 2 declared
  tests) runs ONE step « 4ab Rouge puis Vert » (case of 4b): the model writes
  the test, then the code. The program proves the red itself — the step's
  production files put back as before the step, the suite must fail citing the
  new test (output kept in `logs/runs/<run>/<key>.rouge.txt`) — then the green
  with the code back. DEJA_COUVERT still allowed (proof checked). Refused once ⇒
  the item goes the classic way, 4a then 4b (`pipeline_redgreen_fallback`), no
  defect, no pause.
- (server) Lever `groupReview`: one Review for up to `reviewBatch` (3) items.
  Each item gets a provisional commit; the Review reads everything since the
  last delivered commit and every finding names its item (`{"item", "text"}`,
  refused otherwise). A defect sends back only its item (attached case,
  inserted after the items already started, rounds counted per item); the
  longest reviewed prefix of commits is delivered at once. A review limit sets
  the item aside together with the items committed on top of it in the batch
  (named), and « continuer » puts them back and reviews them together. Nothing
  unreviewed stays committed: abandon, failure or `close-run.mjs` fold the
  provisional commits back into the work tree (`unfoldBatch`).
- (server) Lever `reuseContext`: a new full Development run whose request cites
  the previous run of the same request (run identifier, never words) reuses its
  `comprehension.md` and `plan.md` (with a note pointing to the current
  request) — Understand and Design skipped, said — unless the code diverged
  since that run ended (commits touching more than docs, versions, CHANGELOG or
  the requirements registry): then they are redone, the reason said.
- (server) Lever `targetedTests`: 4a, 4b, 4c and 4ab run only the item's tests
  and the tests whose real import closure reaches, or whose text names, a file
  changed since the last delivery (requirement tests included, flagged); a
  changed file covered by no test, an unknown command or too many files ⇒ the
  full suite, said. The full suite still runs at the start (precondition) and
  at Livrer. Command: `targetedTestCommand` (with `{files}`) of
  `.orchestrateur/pipeline.json`, else inferred for a `node … --test` script.
- (server) Lever `extraTests`: « N tests declared, N+1 written » is accepted at
  4a, 4ab and when the item is checked, when the extra test is in the same file
  (`pipeline_item_tests_tolerated`, `tests.tolerated` on the checked item).
- (server) `scripts/pipeline-speed-bench.mjs`: `extract` (read-only on a real
  fleet, anonymised case file `tests/speed-bench-cases.json`) and `replay`
  (real engine, fake claude, levers off then on; calls and suite runs counted,
  time estimated from the measured step times). Measured on 4 real runs
  (8–15 items): 220 → 106 model calls (−52 %), 39–40 → 2 full suite runs per
  run, 203 → 159 estimated minutes (−22 %, a cautious estimate: a 4ab call
  counts 4a + 4b minus one measured fixed cost of ~4 s, a grouped Review k
  Reviews minus k−1 fixed costs); the 15-item run paused on « découper » with
  the levers off and finished with them on.
- Tests: `scripts/_test_pipeline_speed.mjs` (every lever off then on, frozen
  per run, pure helpers, the CLI); fake claude: step « rouge-vert »
  (`FAKE_PIPE_RG_NOFAIL`), grouped Review (`REVUE_ITEMS=`,
  `FAKE_PIPE_REVIEW_UNNAMED`), `FAKE_PIPE_REVIEW_BASE` / `_DOC_BASE` for the bench.

### Changed

- (server) `context-policy.mjs`: step « rouge-vert » has its item's session and
  the rules of 4a and 4b.

## [0.142.0] - 2026-10-23

User decision (2026-10-23): « non. la non régression ne serait plus une
condition pour la mise en prod. la.mise en prod ne dépend plus que des tests
unitaires et les non régression ne servent plus qu'à posteriori. Les non
régressions et corrections ne sont lancées que pendant les heures
d'inactivité » (≥ 16 full runs of 30–40 min in 1.5 day on orchestrateur-dev,
the musician waiting for them). Everything below is behind the switch
`idleRegression`, off by default: off = 0.141.1 exactly.

### Added

- (server) `scripts/idle-regression.mjs`: the full non-regression AFTER the
  fact, launched by the program (never a musician) only when the user has been
  idle for ≥ `idleMin` (30 min by default; dashboard / app presence) and no
  musician is in a turn on the project; one at a time for the fleet; stopped
  (process tree) as soon as activity resumes, a musician starts or the switch
  is turned off, relaunched in a later window. It covers the checkout's head
  since the last green full run — orchestrateur-dev for the orchestrator, never
  a production checkout. Red ⇒ bisect of the culprit commit between the last
  green and the red one (only the KO suites), alert to the chef, then the fix
  dispatched to the project's musician (Incident) in an idle window, once;
  right away only on request (`idle-regression.mjs fix <p> --now`).
  `status` to read the state. Detached runner
  `scripts/idle-regression-runner.mjs` (refuses a production, 65).
- (server) Switch `node scripts/pipeline-enforce.mjs idle-regression on|off
  [<projet>] [--idle-min N]` (model-routing.json → `idleRegression`), re-read
  at every sweep and dispatch, frozen per pipeline run
  (`run.json.idleRegression`); `off --all` turns it off.
- (server) `regression.mjs --no-full` (also `ORCH_UNIT_DELIVERY=1`): the
  targeted run never falls back to the full one; what would have needed it is
  listed as deferred to the full run after the fact. `--only-suites a,b`
  (partial mode) for the bisect.
- (server) `chef-alerts.mjs`: alert kind `posteriori` (red full run after the
  fact, culprit, deferred fix).
- (server) `.orchestrateur/pipeline.json` → `idleRegression {full, bisect,
  inPlace, timeoutMin}` declares how a project's full run is launched.

### Changed

- (server) With the switch on: musicians get « the task's tests only, never a
  full run before nor after » (`dispatch.mjs`), `ORCH_UNIT_DELIVERY=1` in the
  turn and in the engine's test command; `prod-jump.mjs` (switch read, never
  written, in production's model-routing.json, or `--unit`) and
  `delivery-gate.mjs prod-check --unit` accept a green report of any mode on
  the tag's tree and print the state of the runs after the fact; the
  `prod-before-…` point of return stays.
- (server) The idle-time program's own runs (bisect steps) are never raised by
  chef-alerts as a « non-regression KO ».

## [0.141.1] - 2026-10-23

Defect seen in production (two complete Development runs of a project,
2026-10-23): Livrer was refused because the project's suite failed after the
delivery — a deterministic cause — but the pause said « Le fournisseur du model
a une panne passagère », its « cause » being a line of the test output
(« network error » in a CHANGELOG line, « 509.2256ms » read as an HTTP 5xx),
menu « continuer » / « abandonner », sent to the user instead of the chef.
User rule: « arrête de poser des questions de découpage. tu sais comment est
organisé le process mieux que moi ».

### Fixed
- (server) `providerText` (`scripts/pause-diagnosis.mjs`): the reason of a
  test result (« la suite échoue… », or a reason that carries the test output)
  is never read for a provider error; in any other reason, test-runner lines
  (✔ ✖ ℹ, `at …`, `actual:`, `expected:`…) are dropped first. A provider error
  passed apart by the model call (`providerError`) is still read.
- (server) A Livrer refused because the suite is red after the delivery is
  « Tests rouges après livraison » (`code_delivery`), whoever wrote the
  delivery (program or model) — no longer only with the program's delivery
  report: « confier au model » offered and recommended, never « continuer »,
  a process pause routed to the chef.
- (server) `readTestOutput` skips the « ✖ failing tests: » header of
  `node --test` and names the failing test itself.

### Changed
- (server) Anti-loop of Livrer: a stale version mention and a red suite after
  the delivery are one cause; once the delivery was handed to the model, the
  next red delivery recommends « changer d’approche » (still delivered by the
  model, starting from the failing test and the file it checks).

### Added
- (server) `scripts/_test_delivery_red_cause.mjs` replays both real refusals
  (`tests/delivery-red-cases.json`, anonymized).

## [0.141.0] - 2026-10-23

User request (2026-10-23): « Je ferai passer ce genre de petites tâches
d'exploitation par une voie plus légère => fais ca ». Seen on a musician:
« declare the service in .orchestrateur/pipeline.json then restart it » went
to the complete Development (6 TDD items, ~45 min); « publish over HTTPS with
tailscale serve » and « restart the service » were refused by « Opérations »
(closed list), and the chef had to use --hors-pipeline.

### Added
- (server) A light pipeline **`exploitation`** (`scripts/exploitation.mjs`,
  catalog entry, Models page tab « Exploitation », one case
  `exploitation.executer`): ONE model turn, no TDD, a fixed checklist checked
  by the code — `## État avant`, `## Action`, `## Vérification` (one line
  « - Preuve : `<command or URL>` — Constaté : <effect> » per proof; each
  command must have been run by Bash/PowerShell in THIS turn, each URL seen in
  it; an exit code alone is refused), `## Retour arrière`, `## Compte rendu`,
  and `## CHANGELOG` when files of the repository changed. Then « Livrer »
  by the program (`exploitation-livrer`): files changed → patch version, the
  turn's CHANGELOG text, every version mention and ONE commit (hooks run, no
  requirement line, never a push); nothing changed → no commit. The result =
  report, verified proofs, way back, delivery.
- (server) Hand-over to the Development (« bascule »): the model's
  `BASCULE_DEV: <why>`, a changed file that is code, test, script or of an
  unknown kind (documents, configuration, version files and CHANGELOG are not
  a behaviour), or a red suite after the change → the turn's changes are
  undone (git), the same request is queued with `--pipeline dev`
  (`--queue-if-busy`, callback and source kept), the run ends saying so
  (`system/pipeline_exploitation_bascule`). Outside git: a question.
- (server) Guardrails unchanged, checked on the commands the turn ran:
  `--force` refused at once (no retry, reported); an irreversible command
  (push, deletion, publication, sending) without the user's exact words
  (`## Autorisation`, quote checked in the request) refused at once;
  `AUTORISATION_REQUISE: <operation>` → pause « autoriser » (user only, never
  the automatic answer), the step redone with the authorization.
- (server) Classification by meaning (`EXPLOITATION_RULE` of
  `pipeline-classify.mjs`, never keywords), explicit prefix `/exploitation`
  (`/exploit`), `--pipeline exploitation` for the chef. Classified there, the
  lane is in service on every enforced project without being listed in
  `enforcement.pipelines` (`pipelineServed`).
- (server) Switch `exploitation` (`pipeline-tuning.mjs`, off by default,
  frozen in `run.json.tuning`): off = exactly 0.140.0 (not offered, prefix
  not recognised, `--pipeline exploitation` refused with code 64). On:
  `node scripts/pipeline-enforce.mjs tuning exploitation on [<projet>]`.
- Tests: `_test_exploitation.mjs` replays the three real cases (service
  declaration, tailscale serve HTTPS, service restart: one turn, effect
  verified, no TDD item) and the hand-overs, guardrails and switch; fake
  claude: `FAKE_PIPE_JSON[step].commands` (Bash tool uses of the turn) and an
  artefact without project writes.

### Changed
- Models page, HTTP and browser checks: 18 pipeline tabs (« Exploitation »
  before « Mémoire (graphe) »); the 17-tab form stays accepted for older refs.
- `data/model-recommendations.json`: a suggestion for the new case
  `exploitation.executer` (claude-sonnet-5-5, medium, extrapolated from the
  Maintenance action steps): 126 cases, each with a suggestion.

## [0.140.0] - 2026-10-23

Defect seen in production (2026-10-23, run p-20261023T044621-dc1385, lever
`codeDeliver`): Livrer by the program put package.json at 1.9.0 but left the
README line « - **Version** : `1.8.1` »; a requirement test of the project
compares both. The pause sent to the chef offered only « corriger le code »,
which relaunched the very same program delivery: twice, then closed by hand.
User rule: « arrête de poser des questions de découpage. tu sais comment est
organisé le process mieux que moi ».

### Added
- (server) Livrer by the program updates every version MENTION, in the release
  commit: the README « Version » line (convention: a line starting with
  « Version », bullet and bold allowed) and every mention declared in
  `.orchestrateur/pipeline.json` → `versionMentions` (a path, or
  `{file, regex}` with one capture group) (`versionMentions`,
  `syncVersionMentions` of `code-delivery.mjs`). A declared mention the program
  cannot write fails Livrer at once, naming the file, before any commit.
- (server) After a red suite following a program delivery, tracked lines that
  still show the old version next to « version » are named, file and line
  (`staleVersionHints`; version files, CHANGELOG, requirement register and
  lockfiles excluded).
- (server) Pause causes `version_stale` and `code_delivery`: the cause names
  the file(s); the menu offers « confier au model » (recommended): Livrer is
  then done by the model for this run, with the exact instruction (event
  `pipeline_model_deliver`, `run.json.modelDeliver`). Never « corriger le
  code » for a program delivery. Process pauses: the chef can settle them.
- `scripts/_test_version_mentions.mjs`: replay of the real case, real dispatch
  + engine end to end (`FAKE_PIPE_SYNC_FILE` of the fake claude).

### Fixed
- (server) Anti-loop of Livrer: the same error of a delivery step twice in a
  row never offers again the option already answered on it, whatever the
  levers (`excludeAnswered`, `run.json.diagnosis.answered` / `excluded`); an
  option not tried yet (« confier au model ») replaces it, and the cause says
  so.

## [0.139.1] - 2026-10-23

Defect seen in production (2026-10-23, a complete Development run, after
« prolonger »): the 15-test limit was reached, the next item quoted the
screen text « Voix indisponible », and the pause read « indisponible » as a
provider outage. User rule (2026-10-22): « arrête de poser des questions de
découpage. tu sais comment est organisé le process mieux que moi ».

### Fixed
- (server) A budget limit (`items`, `duration`, `review`, `item_tests`) is
  never diagnosed as a provider error from its own reason, which quotes the
  work (`BUDGET_LIMITS`, `providerText` of `pause-diagnosis.mjs`); only a
  provider error passed apart is read. For other pauses, the work quoted
  between « » is ignored by the provider detector. The 15-test limit is again
  « too_big »: « découper » is offered, « continuer » no longer loops on the
  same limit, and the pause goes to the chef as a process pause (lever
  `chefPauses`) instead of asking the user.
- (server) « Le fournisseur du model … », never « de le model ».

### Added
- `scripts/_test_limit_pause_cause.mjs`: replay of the real pause, every
  budget limit quoting outage-like words, real dispatch + engine end to end
  (`FAKE_PIPE_ITEM_SUFFIX` of the fake claude).

## [0.139.0] - 2026-10-23

Chef's finding (2026-10-23) on six full-Development runs of one project
(p-20261022T133600-829910 … p-20261022T221404-3a1835): many items set aside,
their patches « overtaken » at the resume, one pause per discarded item, about
half of the items never delivered. User rule behind it (2026-10-22): « arrête
de poser des questions de découpage. tu sais comment est organisé le process
mieux que moi ». Causes read in the run files: the correction of a Review
finding on the item's own test header (« Item 4 » → « Item 8 ») was refused
because 4b protects every test (12 refusals, 6 items set aside in the last
run); 4b proved the item's test wrong with no way back to 4a; every set-aside
patch conflicted on the requirements registry, where each item adds a row.

### Added
- (server) `scripts/aside-rework.mjs` and four switches of
  `pipeline-tuning.mjs` (off by default, frozen in `run.json.tuning`, off =
  exactly 0.138.0), `node scripts/pipeline-enforce.mjs tuning <levier> on|off [<projet>]`:
  - **`itemTestFix`**: the correction step after an item's Review may edit the
    item's own tests (changed since the last delivered item, never delivered);
    every other test stays protected; the Review is told such a finding is
    fixed at once, never « at delivery ».
  - **`testWrong`**: 4b may write `TEST_FAUX: <reason>` in `vert.md`; the item
    goes back to 4a to fix its own test (still red on the current code), then
    4b again — at most twice per item (`system/pipeline_test_wrong`). An item
    set aside at 4b says when its patch only holds the 4a tests.
  - **`asideRedo`**: a set-aside item whose patch no longer applies is REDONE
    from the current code (its cases reopened, 4a → 4b → review), the old patch
    copied into the run folder as a hint only; once per item
    (`system/pipeline_item_redo`, listed in the final result).
  - **`asideGroup`**: the stale patches left are all tried first, then ONE
    `aside_conflict` pause names them; « écarter l’item » discards them
    together.
- `scripts/_test_aside_rework.mjs` (serial): replay of
  p-20261022T221404-3a1835 (`tests/aside-rework-case.json`, anonymised) and of
  its pattern with the real engine — switches off: 1 item delivered out of 4,
  one pause per conflict; switches on: 4 out of 4, a single pause.

## [0.138.0] - 2026-10-23

User request (2026-10-22): « la non régression est en erreur. tu gères
automatiquement ? je ne te vois pas reprendre la main. si ce n'est pas le cas,
il faut que tu corriges le code et ou ta mémoire pour que tu réagisses à ça ».
The full regression `r-20261022T163147-19644` of orchestrateur-dev ended KO
(`_test_hors_pipeline_task.mjs`); the musician handled it, but nothing told the
chef: no event wakes it on a red regression, a process pause routed to the
user, or a stuck musician.

### Added
- (server) **Chef alerts** (`scripts/chef-alerts.mjs`): one mechanism, a
  sweep of the server (`ORCH_CHEF_ALERTS_SWEEP_MS`, 30 s) that wakes the chef
  with an `[ALERTE n=…]` ticket of the direction queue (class `decision`,
  observed as `alerte-chef`) for:
  1. a regression run ended KO / in error, or interrupted without a report
     (project, id, KO suites, launcher, and who already handles it: a relaunch
     started after it, the project's turn in progress);
  2. a pipeline PROCESS pause the chef was not told about (lever `chefPauses`
     off for the run, run not awaited by the chef), with the command to
     settle it;
  3. a musician live/think without progress for ≥ `stallMin` (10 min by
     default), or whose PID is dead while its log still says « live ».
  Each event has a stable key and is raised once (`logs/chef-alerts.json`,
  survives restarts; journal `logs/chef-alerts.ndjson`). Alerts wait while the
  chef has a turn or queued work, then leave together as ONE ticket; a stall or
  pause resolved meanwhile is dropped; at most 6 alert wakes per hour. The
  prompt asks the chef to check first whether a musician already handles it,
  else act or inform the user.
- (server) Switch `chefAlerts` in `model-routing.json`
  (`node scripts/pipeline-enforce.mjs chef-alerts on|off [--stall-min N]`),
  re-read at every sweep, off by default; turning it on freezes `since` (older
  events never alert); off = the previous behaviour exactly (nothing read,
  written or queued); `off --all` turns it off.
- Tests: `_test_chef_alerts.mjs` (replays the KO run and its relaunch, an
  interrupted run, process pauses, a stalled and a lost musician on real logs,
  one grouped wake, restart, cap, switch), HTTP `chef-alerts` (real server: a
  KO regression wakes the chef once, nothing when off).

### Fixed
- (tooling) `_test_pipeline_gates.mjs` runs alone (`SERIAL_SUITES`): about
  240 s alone, it reached 278 s in parallel for 0.137.0 and exceeded the 300 s
  suite timeout twice under parallel load.

## [0.137.0] - 2026-10-23

User report (2026-10-22): « psyProfile ne semble pas avancer ». One run with
`chefPauses` on: the chef's answer to process pause 1 was applied; its answers
to pauses 2 and 3 (« [ANSWER] reprendre les items — … », « [ANSWER] livrer
sans eux — … ») never were, and the run waited ~10 min until the chef resumed
it by hand. Causes found in the logs: the server relay deduplicated on
`session_id:num_turns`, and `num_turns` counts the turns of ONE `claude -p`
call, so every short answer of the same chef session had the key `<sid>:1`
and only the first was relayed (not the old code still loaded in memory). The
relay also sent the chef's answer to the user and its `[CALLBACK_WAKE]`
report to the last musician that had asked, as `[CHEF_ANSWER]`, which started
parasitic Discussion runs. And « livrer sans eux p-… » sent by the chef
started a new Discussion, because only the latest run of the main copy (a
parasitic Discussion) was looked at for a pause.

### Fixed
- (server) Relay chef → musician (`scripts/chef-relay.mjs`, `chefAnswerRelay`):
  a chef result is relayed only when the prompt that OPENED that very turn
  (same `orch_turn`) carries `[NEEDS_CHEF_INPUT_FROM:…]`, once per opening
  prompt. Several process pauses of one run answered by the same session are
  all relayed; an answer to the user, a wake report, a turn with two
  musicians' questions are never relayed. Server restart needed.
- (server) The relayed prompt names what it answers (`[RELAIS: pause <run>
  n° <n>]` or `[RELAIS: question]`). `dispatch.mjs` applies a pause answer to
  THAT pause only (`chefPauseTarget`), checked again after waiting for the
  turn lock; an answer to a pause already settled or replaced is dropped and
  traced (`system/pipeline_chef_answer_stale`), never classified as a new
  request. An answer to an ordinary question never resumes nor settles a pause
  (it used to resume the latest paused run when it started with « oui »). A
  relay of an older server (no line) keeps the 0.133.0 rule.
- (server) A pause answer that cites a paused run of the project (« livrer
  sans eux p-… », « découper p-… ») answers that run (`citedPausedRun`), even
  when a newer run of the main copy hides it; sent by the chef to a pause
  waiting for it with one of its options (also through `--pipeline-resume`),
  it is the chef's decision. « accepter » and « tout supprimer » now work with
  the run named too.

### Added
- (server) A chef answer to a process pause still not applied 2 min later is
  reported to the chef, never to the user (`unappliedChefAnswers`, server
  sweep every 30 s, once per pause): a decision ticket naming the pause, the
  answer and the `--pipeline-resume` command, which the chef can answer again
  (the relay then names the pause), and `system/pipeline_chef_answer_unapplied`
  in the musician's log. Server restart needed.
- Regression suite `_test_chef_pause_relay.mjs` (real dispatch, engine and
  fake claude): two process pauses answered in a row with the same chef
  session both applied, no relay of the chef's answers to the user, stale and
  ordinary answers, the cited run behind a newer Discussion, the 2-min report,
  and a Discussion waiting while a dev run holds the main copy.

## [0.136.0] - 2026-10-22

User request (2026-10-22): « peut-on le mettre dans le code à la place ou en
plus de ta mémoire ? », about the chef's slip « tu n'as pas intercepté la
question de [projet] ». A run launched with `--callback chef` paused; the chef
answered (« découper <run> ») without `--callback`, and the following pauses
woke nobody. Worse, a resume launched WITH `--callback chef` that ended on a
pause for the user did not wake the chef either: the server never woke it for
a turn ending on `NEEDS_USER_INPUT`.

### Fixed
- (server) The callback belongs to the RUN, not to the turn (`runCallback`,
  `pipeline-engine.mjs`): a run started with `--callback` keeps it in
  `run.json` and every resume reuses it (`continuer`, a choice of the pause
  menu, an answer handled by `answerPausedRun`), whoever launches it: chef,
  user, app, automatic answer. The resume's `user_prompt` carries it and the
  run's notifications go to it.
- (server) A run resumed by the chef carries the callback even when the chef
  forgot it (`CHEF_RESUME_CALLBACK` of `dispatch.mjs`: dispatch launched from
  the chef's turn, `--source chef`, or its `[CHEF_ANSWER]` to a process
  pause); it becomes the run's callback. A resume queued by the chef keeps it.
- (server) A paused pipeline run awaited by the chef wakes it, pause for the
  user included (`awaitedWake`, `fleet-status-core.mjs`), with the wake line
  « ⇄ exécution en pause — attend ta décision ». A question of an ordinary
  turn still does not wake it (its bubble already reaches the chef's thread).
  Server restart needed for this part; the engine and dispatch parts are live
  at once.

## [0.135.0] - 2026-10-22

User report (2026-10-22, Android app 1.1.0): « a l'instant je ne vois dans
pilotage sur l'application : 1 en cours (Orchestrateur-dev) », then « après
avoir relancé l'application je vois bien les 2 tâches en cours ». The server
data was right; the app's live reducer opened a turn only on `system/init`,
which a pipeline run (and its resume) never writes in the musician's log
(sourced `user_prompt` + `system/pipeline_start`). Neither client corrected an
event missed during a stream gap.

### Fixed
- (android) The live reducer opens a turn on the server's turn starts
  (`QuestionRule.isTurnStart`: source-less prompt, `init`, `pipeline_start`,
  `dual_start`) with the server's rule (`LiveStateRule.stateAtTurnStart`:
  idle, unread, input, error → live): a pipeline run started or resumed by the
  chef shows « en cours » in Pilotage and on the cards at once. App 1.1.2
  (versionCode 27).
- (android) Each `/api/pupitre` snapshot (5 s) corrects a missed event
  (`LiveStateRule.fromSnapshot`): a start seen by the server (newer
  `lastTurnStartAt`) is adopted at once, any other disagreement on running /
  question / failure from the second snapshot in a row; unread vs idle and
  live vs think are never touched. Back to the foreground on a stream that
  still looks alive, `/api/config` is re-read at once.
- (server) Same snapshot rule for the dashboard: `TurnCore.snapshotState`,
  applied in `applyPupitreToCards` (missed start or end after sleep, hidden
  tab or reconnect). The dashboard already opened a turn on `pipeline_start`.
- (server) `lanes.mjs` writes `lanes.json` and task files through
  `renameRetry` (rule 0.74.3): `_test_parallel_lanes.mjs` failed with EPERM
  under the full regression's load (TODO t-cfee05).

### Added
- Tests: `_test_live_state.mjs`, browser `snapshot-live`, JVM
  `LiveStateRuleTest`.

## [0.134.0] - 2026-10-22

User report (2026-10-22): « [projet] est toujours marqué avec "votre réponse
attendue" ». A run had been resumed (« reprendre les items »), the musician was
LIVE, but `run.json` still carried the previous pause's question and the chef
thread kept the question bubble with its « votre décision » buttons.

### Fixed
- (server) The engine drops `question` from `run.json` when a paused run goes
  again, whoever answered (user, chef, menu choice); the text is kept as history
  in `answeredQuestions` (last 20).
- (server) `GET /api/pipeline-runs` exposes `question` only for a paused run,
  so a `run.json` written by an older engine no longer shows a stale question.
- (server) Question bubble of the chef thread: `TurnCore.questionOpen` — once a
  turn of the musician opened after the question (reply, chef answer, pipeline
  resume), the bubble reads « ↻ reprise — plus de réponse attendue », without
  buttons. Live (SSE turn start), after a reload and from each snapshot.
- (android) Same rule (`QuestionRule`) in the question bubble; app 1.1.1
  (versionCode 26).
- (tooling) `_test_hors_pipeline_task.mjs` and `_test_phase4b_harness.mjs` run
  alone (`SERIAL_SUITES`): the first awaits detached task turns with a deadline
  (green alone, red in 5 kept failure reports), the second caps the harness
  latency at 500 ms (547 ms measured under parallel load).

### Added
- (server) `lastTurnStartAt` (epoch ms of the last turn opening) in
  `/api/config` and `/api/pupitre`. Restart needed for the routes and for
  `turn-core.js`; the engine and `/api/pipeline-runs` view fix apply to new
  resumes at once (engine), the view after the restart.
- Tests: `_test_resume_clears_question.mjs` (real dispatch: pause → resume →
  no awaited answer), HTTP `resume-no-question`, browser
  `question-superseded`, JVM `QuestionRuleTest`.

## [0.133.0] - 2026-10-22

User rule (2026-10-22): « arrête de poser des questions de découpage. tu sais
comment est organisé le process mieux que moi ». On one dev run the user had to
answer four purely mechanical pauses (« découper », « reprendre les items »
twice, « écarter l’item »).

### Added
- (server) `scripts/process-pause.mjs`: pipeline pauses fall in two families.
  PROCESS pauses (limits `items`, `items_blocked`, `aside_conflict`,
  `item_tests`, `green`, `criteria`, `review`, `duration`, `orphaned`, with a
  cause the chef can settle) are routed to the chef like a musician's question:
  the run ends with `NEEDS_CHEF_INPUT:` (one line: run, pause number, cause,
  options, recommendation, expected answer format), the server's existing relay
  asks the chef, and its `[CHEF_ANSWER]` resumes THAT run (found by
  `pendingChefPause`, no `--pipeline-resume` needed) with the option's effect.
  USER-DECISION pauses (authorization, operation, doubts before deletion, red
  base, infrastructure, model, launch refusal, unknown cause, the chef's own
  Routage, a lane ≥ 1) stay with the user, and so does any pause in doubt. The
  chef is never offered abandonner, simplifier, accepter, tout supprimer,
  autoriser, a repair or a model change.
- (server) Anti-loop: every answer to a pause is remembered with the pause's
  signature (`run.json.pauseAnswers`); the same option on the same pause (same
  set-aside items for the same reasons, or same limit/cause/step/item) is not
  offered a 3rd time. For set-aside items « livrer sans eux » is then
  recommended with the reason, and a separate request per blocked item is
  suggested (question, pause message, closing message).
- (server) Traceability: `system/pipeline_chef_pause` and
  `system/pipeline_chef_decision` (« ⚖ tranché par le chef : <option> —
  <raison> ») in the timeline and the activity journal; the pause message is an
  information for the user (« aucune décision de votre part n’est attendue »);
  `/api/pipeline-runs` shows no buttons for it (`pause.byChef`, `info`).
- (server) An answer of the chef outside the options offered, or handed back
  with NEEDS_USER_INPUT, gives the pause to the user with its full menu
  (`handChefPauseToUser`, `system/pipeline_chef_pause_to_user`).
- (server) Switch `chefPauses` (`pipeline-tuning.mjs`, `node
  scripts/pipeline-enforce.mjs tuning chefPauses on [<projet>]`), off by
  default, frozen per run; off = exactly the behaviour before.

### Changed
- (server) The automatic answer never takes a pause waiting for the chef.

## [0.132.0] - 2026-10-22

Requests registry (Routage v3, phase 1) defect seen in prod on 2026-10-22:
« l'interface montre toujours la question de psyProfile, alors que je crois y
avoir répondu. est-ce normal ? ». Chef tasks sent to a project in service
(`dispatch.mjs <p> --prompt-stdin --pipeline recherche|redaction|dev
--callback chef`) stayed `à_traiter` although their pipeline runs started and
ended normally, and the chef could only drop the requests.

### Fixed
- (server) The pipeline engine wrote the run's `user_prompt` itself, without
  the registry's `taskId`: the task was never acknowledged, went `à_traiter`
  after 2 min (« aucun accusé de réception »), then « dispatch.mjs s'est arrêté
  avant d'écrire la demande » at the end of the run (exit 0, or 2 for a pause).
  `runPipeline` and `answerPausedRun` now take an `eventTag` hook, given by
  `dispatch.mjs` (`taskTag`): the acknowledgement is recorded when the run
  starts, then the sweep follows its outcome (done ⇒ `réussie`, paused ⇒ still
  followed, closed without delivery ⇒ `à_traiter`).
- (server) Reconciliation catches up a missed acknowledgement
  (`MISSED_ACK_CODES`: `sans-accusé`, `lancement`; `recoverAck`): the task's
  user_prompt is found in the musician's logs by the fingerprint of its whole
  text, written after its launch; the task is then followed like any
  acknowledged one. Any other error is left for a decision.

### Added
- (server) `node scripts/requests.mjs recheck <id> [--by chef]`: re-reads the
  facts of a request, including one dropped because of a missed
  acknowledgement; such a task whose run is done becomes `réussie` and the
  request `terminée` (traced `abandonnée → terminée`). A task cancelled for
  another reason is never touched; nothing to fix ⇒ exit 2. Never launches
  anything.
- Suite `_test_requests_pipeline_ack.mjs` (perimeter `routage`): real
  dispatch and engine, done / pause / abandoned run, catch-up, `recheck`, and
  the dashboard not reading the registry.

## [0.131.0] - 2026-10-22

Knowledge graph, **phase 1 « faits curés et onglet Mémoire »** (user decision
of 2026-10-22, « vas y »; `docs/KG-SYNTHESE.md` §4 phase 1 and §6, decisions
8, 9 and 15 of 2026-10-20). Everything new sits behind its own switch, all
off by default: `kg.build`, `kg.extract`, `kg.ui` (effective only while
`kg.mode` is `shadow` or `assist`). Off = exactly 0.130.0. Still **no
injection** into any turn: nothing reads the index while dispatching.

### Added
- (server) Curated layer `logs/kg/facts.jsonl`: an append-only event log
  written by `scripts/kg.mjs` only, under a lock (`withFactsLock`): model
  proposals (always `proposed`), re-extractions (`seen`), suspect pairs judged
  by a model, user decisions (`validate`, `reject` with a reason, `correct`,
  `expire` at a date, `arbitrate` « celle-ci vaut »), automatic cut-offs. A
  decision is idempotent by `commandId` and refused (409) when the item moved
  since it was read; it is laid over the derived index at load and survives
  every rebuild. `logs/kg/review.jsonl` records entries into and out of the
  review queue; `logs/kg/backup/` keeps a daily copy of `facts.jsonl` (30
  days), the only data that cannot be rebuilt.
- (server) Model extraction (`kg.mjs extract`, case `kg.extraire`, default
  `claude-sonnet-5-5`, decision 8): memory bodies, `*-SYNTHESE.md` sections
  and the TODO, secrets masked BEFORE the model; the code gives the closed
  list of ids and the synthesis' predicates (scope, motive, exception, possible
  cause, replacement said in prose: `applies_to`, `exception_to`, `supersedes`,
  `motivated_by`, `possible_cause_of`); a fact is kept only if its exact quote
  (≤ 200 characters) is found again in the source; `applies_to` must target a
  project, a case, a component or the fleet (never a model or a file); a
  replacement the code already reads the other way round is refused; an
  unchanged source is never re-read; a failed call suspends the batch, no
  hidden fallback; at most 30 calls a day by default. Real bench on the
  anonymised corpus (claude-sonnet-5-5, 7 calls, 48 s): 7 facts proposed, 0
  quote lost; the one misreading found (a replacement read backwards) is now
  refused by the code.
- (server) Automatic cut-off: more than one false fact (rejected or corrected)
  among the last 30 model facts judged by the user (« ≤ 5 % de faux sur 30
  faits ») switches `kg.extract` off by itself and says why; re-enabling it
  starts a new window.
- (server) Suspect pairs (`kg.mjs pairs`, case `kg.juger`): the code picks two
  active rules governing the same target in overlapping scopes, not already
  linked; the model judges (contradiction / compatible / incertain); the user
  confirms, then « celle-ci vaut ».
- (server) `injectable()`: a `proposed` fact is never stated as a rule — rules,
  cards and the coming injections only use facts read by the code or
  validated by the user.
- (server) Routes `GET /api/kg/status|review|rules|stats|source` and
  `POST /api/kg/decision` (same origin). The server never loads `kg.mjs`: it
  runs it as a child process. `kg.ui` off ⇒ 404 « désactivé ». Sweep every
  5 min (`kg.mjs sweep`): rebuild when a source changed (`kg.build`), daily
  backup, modified memories at once and the whole corpus nightly then the
  pairs (`kg.extract`). `ui.kgMemory` in `/api/config` and `/api/pupitre`.
- (server) « 🧠 Mémoire » tab of the side panel (desktop and mobile,
  `public/kg-panel.js`): Revue (proposed facts with the four questions — what
  we know, why, since when, where it applies — Valider, Corriger…, Périmer à
  la date…, Rejeter…, Ouvrir la source, Corriger la source as a message to the
  chef for the owner, never a silent rewrite), Règles en vigueur by project
  and case with the supersedes chain, Statistiques by case; banner « N
  contradictions entre règles » in the notification dock with « celle-ci
  vaut ». It appears and disappears with `kg.ui`, without reload.
- (server) Models page: pipeline « 🧠 Mémoire (graphe) » with the cases
  `kg.extraire` and `kg.juger` (never a destination of a request).
- (server) `pipeline-enforce.mjs kg <build|extract|ui> on|off`; `kg off` and
  `off --all` clear every switch. `kg.mjs switch|status|review|rules|stats|
  source|decide|extract|pairs|sweep|backup`.
- (server) `scripts/atomic-file.mjs`: `appendLines`, `withExclusiveLock`,
  `removeFile` (kg.mjs calls them only on paths checked under `logs/kg`).
- (android) « 🧠 Mémoire » screen (app 1.1.0): see `docs/ANDROID-PARITY.md`.
- Tests: `_test_kg_facts.mjs` (88 checks), HTTP `kg-review`, browser `kg-tab`
  and `kg-tab-mobile`; fake claude `[KG_EXTRACT]` / `[KG_PAIR]`
  (`FAKE_CLAUDE_KG`, `FAKE_CLAUDE_KG_MAP`, `FAKE_CLAUDE_KG_FILE`,
  `FAKE_CLAUDE_KG_FAIL`, `FAKE_CLAUDE_KG_LOG`).

### Changed
- (server) Seventeen pipelines on the Models page (`kg` added, excluded from
  classification like `routage`); 125 cases with a suggestion.

## [0.130.0] - 2026-10-22

Routage v3, **phase 2 « tour unique v3 », in SHADOW mode** (user decision of
2026-10-22, « vas y »; `docs/ROUTAGE-SYNTHESE.md` §3.9, the repair table §3.3,
decisions 2, 3 and 8 of 2026-10-19). Nothing changes for the real chef:
`chefMode` stays `off` in production, the shadow is off by default, and when
on it has no effect but its own journal.

### Added
- (server) `scripts/chef-turn.mjs`: the chef's single turn. Direct paths by
  the code, 0 model call (`TODO:`, `/chef-discussion`, a bare menu word with
  the run cited or the only paused run, `/abandonne p-…`); otherwise a compact
  context written by the code (closed project list, the Routage context:
  last answer and questions, musicians' questions, TODO « EN ATTENTE »,
  waiting tasks, paused runs; open requests of the registry; queues; recent
  conversation, nothing cut in silence) and ONE call of the case
  `routage.chef` (empty: `claude-sonnet-5-5`, decision 2), through stdin
  (stream-json) so a long context never hits the command-line cap; the
  ```plan block extracted and repaired, ONE retry only; then each task
  classified on its own, all in parallel (decision 3), without writing the
  classify log; a block of facts written by the code (« Serait lancé »,
  « Attendrait », « À traiter »). Infrastructure failures park the turn with
  the §3.7 message: OAuth and limit without a retry, a provider refusal with
  one retry in a fresh session, an exit without result retried after 30 s
  and 2 min.
- (server) `scripts/plan-repair.mjs`: the table §3.3 — « la forme toujours,
  le sens jamais ». Fallback title and « (2) », project matched case- and
  accent-insensitively when unique (else one grouped question with the 3
  closest), waves of 6, `hors_pipeline` without the user's words launched in
  a pipeline with a note, explicit resumes only (a run not paused is said and
  refused, an orphaned one reclaimed), duplicates dropped and said. A
  dependency out of bounds or a cycle, a task addressed to the chef, an
  unknown action or a missing parameter ask for one targeted retry, then the
  task is « à traiter » with its dependency KEPT and the independent tasks go.
- (server) Typed actions of the chef in the ONE registry
  `scripts/typed-operations.mjs` (`scope: 'chef'`): `cancel_run` (close-run,
  the run is terminal), `stop_turn` (kill-stalled, never `--force`, the PID is
  dead), `resolve_question` (no open question left in the log), `restart`
  (deferred; another pid answers `/api/version`), `todo_add` (the item read
  back by `todo.mjs list --json`), and `copy_build` shared. The musicians'
  `operations` pipeline never offers them (`OPERATION_IDS` unchanged).
- (server) Shadow mode: `node scripts/pipeline-enforce.mjs chef-shadow on|off`
  (`model-routing.json` → `chefV3`, re-read at each chef turn, cut by
  `off --all`). For each new message of the user to the chef, `dispatch.mjs`
  starts `chef-turn.mjs shadow` DETACHED; it writes only `logs/chef-shadow/`
  (`<id>.json`, `journal.ndjson`): no dispatch, no pending entry, no task in
  the registry, no classify log, no session. `node scripts/chef-turn.mjs list
  | show <id>`. `pipeline-enforce.mjs chef-mode` shows `off|routage`; `v3`
  is refused (switch-over of phase 4, a user decision).
- (server) Models page: case `routage.chef` (« Tour unique du chef (Routage
  v3) »), suggestion `claude-sonnet-5-5` (decision 2).
- Real corpus `tests/routage-corpus/` (anonymised): the 45 refused Découper
  attempts, the 5 hand-offs refused with exit 65, 3 infrastructure failures,
  the 5 resumes by citation and the inverted order of
  `p-20261019T181739-7e7851`, each with the v3 plan and what the code must
  show. `node scripts/chef-turn.mjs corpus [--live]` replays it (by the code,
  or against the real model as a bench).
- Suites `_test_plan_repair.mjs`, `_test_chef_turn_calls.mjs`,
  `_test_routage_corpus.mjs`, `_test_chef_typed_actions.mjs`,
  `_test_requests_pending_link.mjs`; perimeter `routage`.

### Fixed
- (server) Known limit of phase 1: a Routage task released later by
  `routage-pending` is now a task of its ORIGINAL request — registered as
  `en_attente_de` when the Routage decides it, launched with its `--task-id`
  at release, followed to its result. While it waits the request is
  `suivie`; a blocked entry ⇒ `à_traiter`; an entry dropped ⇒ `annulée`;
  `requests.mjs cancel` drops the pending entry too.

### Changed
- (server) `GET /api/version` also returns the server `pid` (postcondition of
  `restart`); a server restart is needed for it, nothing else depends on it.

## [0.129.0] - 2026-10-21

Pipelines redesign, **phase 1 « génériques »** (user decision of 2026-10-21,
« vas y »; `docs/PIPELINES-SYNTHESE.md` §3.3, §8.2, decisions 4, 5 and 10 of
2026-10-20 « tout comme recommandé »). Every new behaviour is behind its own
switch (`enforcement.tuning`), **off by default**, frozen in `run.json` when a
run starts; off = exactly the behaviour of 0.128.0.

### Added
- (server) `scripts/typed-operations.mjs`: the registry of typed operations,
  written once and meant to be shared with the chef's typed actions (Routage
  v3, phase 2): `git_push` (fast-forward only, never forced), `git_tag`,
  `git_push_tag`, `git_restore` (backup copy first), `prod_jump` (the PLAN of
  `prod-jump.mjs` only — `--apply` is never in the argv), `copy_build`,
  `adb_install`, `service_restart` and `run_script` (only what
  `.orchestrateur/pipeline.json` declares, with a mandatory check). Argv
  arrays, `shell: false`, preconditions read first, and the effect RE-READ
  after the command (`git ls-remote`, installed `versionCode`, URL, file): a
  return code alone is never « done ».
- (server) Pipeline **« operations »**: Préparer (model, closed list; skipped
  when the classifier already named every operation) → Autoriser (code) →
  Exécuter et vérifier (code) → Rapporter (code). An irreversible operation
  runs only with the user's exact words found in the request, or the answer
  « autoriser » at the pause; « continuer » authorizes nothing; the automatic
  answer never handles this pause (`USER_ONLY_PAUSES`). A false precondition
  or postcondition pauses with its cause (« relancer l’opération »); the
  resume never re-runs an operation already verified. Nothing runnable in the
  list ⇒ nothing runs, the answer says what to declare and asks.
- (server) Pipeline **« fichiers »** (`scripts/files-check.mjs`): the model
  writes the plan (acquire, copy, move, rename, delete with a reason, compare;
  destinations and deletions inside the project, a source outside it only
  when the user wrote its path, never an overwrite, 50 at most) and downloads;
  copy / move / rename / delete (trash copy first) / compare are done by the
  code, every effect re-read (present, not empty, readable media); a doubt
  pauses before any deletion; the delivery commits the plan's text files only,
  never a binary.
- (server) Rédaction mode **« document »** (`scripts/document-check.mjs`): a
  one-off piece of work on an EXISTING document — Cibler (by the program when
  the request names one document, the operation chosen by the classifier
  model's meaning; else the model), Modifier (case
  `redaction.modifier.<operation>`), Relire only above 80 changed lines,
  Livrer by the program (commit of the targeted files only, no version;
  outside git: backup, fingerprints, diff). Only the targets change; format
  preserved (extension, encoding/BOM, line endings, front-matter, JSON, light
  YAML/TOML check, headings); ±25 % to correct, < 50 % to summarise, nothing
  removed to complete, target language to translate; a summary, translation or
  conversion is a NEW file; Office formats refused explicitly; a protected
  document goes to Dev.
- (server) Discussion variant **« verification »**: findings with proofs the
  code checks in the turn's log and on the disk (file read, command run in
  this turn, URL consulted); the answer is the table of findings.
- (server) Recherche mode **« interne »**: sources are the project's files and
  logs only (cited between backquotes); a web tool use in the turn is refused.
- (server) Lever 6, switch **`discussionOne`**: the Discussion in ONE
  read-only call (`## Réponse`, `## Sources`, cited paths checked); the
  research step is inserted once, only if the answer asks for it
  (`RECHERCHE_NECESSAIRE:`). Real bench (`scripts/pipeline-discussion-bench.mjs`,
  production models): 39 s and 1 call, against 110 s and 3 calls.
- (server) Switch **`generic`**: the classifier is offered the generics and
  their rule of meaning (specialised first, then generic, then Discussion for
  a question), the generic modes, and names ALL the operations a task asks
  for (`operations` list, never a partial one); explicit prefixes
  `/operations`, `/fichiers`, `/document`, `/verification`, `/interne`.
  `dispatch.mjs --mode` and the Routage tasks accept the generic modes.
- (server) Models page: the two pipelines, the new steps and variants; a step
  done by the program shows a « programme » badge and has no case. Suggestions
  for the 13 new cases (`data/model-recommendations.json`).
- Real corpus `tests/pipeline-corpus/` (anonymised): push, reel, TODO, APK,
  bond, folder comparison, video download, deployment, meeting.
  `_test_pipeline_corpus.mjs` replays each end to end with its effect verified;
  `scripts/pipeline-corpus-classify.mjs` measures the real classifier:
  claude-sonnet-5 (production case) puts 9/9 in the right pipeline.
- Suites `_test_typed_operations.mjs`, `_test_generic_operations.mjs`,
  `_test_generic_files.mjs`, `_test_generic_document.mjs`,
  `_test_generic_modes.mjs`, `_test_pipeline_corpus.mjs` (serial); perimeter
  `pipelines`.

### Changed
- (server) Models page and HTTP / browser checks: 16 pipelines (the generics
  last); `_test_model_routing.mjs` and `_test_model_reco.mjs` count them.

## [0.128.0] - 2026-10-21

Recorded afterwards from the release commit (the entry was missing).

### Added
- (server) Routage v3, phase 1: requests registry in files
  (`scripts/requests.mjs`, `logs/requests/`), task acknowledgement
  (`--task-id`, second launch refused), reconciliation sweep of the server.
  Suite `_test_requests_registry.mjs`.

## [0.127.0] - 2026-10-20

User request (2026-10-20, verbatim): « Fais une nouvelle application android
Orchestrateur, qui prend en compte toutes les fonctionalites. Une fois faite,
mets la sur la page d'exposition des applications http://stephane:7777/downloads ».
The Android companion app becomes **1.0.0** (versionCode 24, same
applicationId: it installs over 0.13.0) and covers every feature of the web
dashboard; the inventory is `docs/ANDROID-PARITY.md`.

### Added
- (server) `GET /api/pipeline-runs`: a paused run carries its pause menu
  `pause {cause, kind, transient, step, limit, options:[{key, does,
  recommended}], recommend}` (`scripts/pipeline-run-view.mjs`), so a client
  can offer the smart choices of 0.122.0 as buttons. Only what the user reads
  is exposed (never an option's internal effect nor the raw evidence). HTTP
  check `pipeline-runs-pause`, suite `_test_pipeline_run_view.mjs`.
- (android) « Plus » hub with one screen per dashboard area: Projets,
  Exécutions de pipeline (timeline, backoff, pause choices), Non-régressions
  (band, list, report), TODO (notes, rejection, ↑/↓ order, send to / discuss
  with the chef with the web's exact message), Git (lane graph), Release
  (groups, copy/share the note), Requêtes, Models (steps, principal/second,
  suggestions, health, observation, gaps, API keys, model languages),
  Réponse automatique (switch, delays, discreet read-only guardrails,
  backlog, decisions, undo, dismiss, history), Autorisations permanentes,
  Réglages (discussion language and per-project exceptions, provider, text
  size 85–150 %, palette, speech, server), Nouveau musicien, Session Claude.
- (android) Chef thread: direction queue band (« Retirer », « Interrompre le
  chef avec ce message »), notification dock (permissions + automatic
  decisions, bounded height, « Tout réduire »), non-regression band,
  attention band with « 🔐 Décider », « ✓ Vu », « ✓ Marquer comme
  répondue », pause choices on question bubbles, « Répondre directement à
  X », « ✎ Éditer et renvoyer », « 🔊 écouter » and auto-read of new chef
  replies, « ⚠ langue · voir l'original », every engine pipeline in the
  selector (long press) plus « 💬 Discuter avec le chef ».
- (android) Musician detail: activity journal (server turns with pipeline
  timeline, permissions, chips, unfold), queue tab (detail, edit, ↑/↓ order,
  remove, held queue), direct send, refused-permission « + Autoriser » /
  « ✓ Vu », sessions.
- (android) Rich text: clickable identifiers (`[[…]]` and known formats, also
  alone in inline code) with the explanation overlay of `/api/identify`; model
  HTML replies converted and sanitised like `public/html-render.js` (20
  injection cases refused).
- (android) Permission requests show the explanation of 0.78.0.
- Permanent requirement test `scripts/_test_android_parity.mjs`: every feature
  of `docs/ANDROID-PARITY.md` has its screen and its JVM test (or a reason),
  every `public/*.js` is covered, every `/api` route is called by the app or
  listed with a reason.

### Fixed
- (android) The live stream (SSE and the 5 s snapshot) stopped whenever a
  screen other than the thread was open: it now follows the activity.
- (android) A failed send no longer loses the draft.
- (android) `/api/pupitre` never decoded: `silentMs` / `turnElapsedMs` are
  fractional on the server (`200050.42`), the app expected integers, so the
  whole snapshot failed and the header stayed on « instantané non reçu »
  (states, health, queue depth, model never refreshed). Decoded as numbers,
  used as milliseconds; JVM test on a real answer of the sandbox.

### Changed
- (android) The old settings screen is replaced by « Réglages » of the hub.

## [0.126.0] - 2026-10-20

User decision (2026-10-20, verbatim): « Réponse en votre absence face à une
limite de pipeline.: applique la recommandation » (KG synthesis, decision 6).
Decision 14 of the pipelines (« continuer » automatique : non) still holds: the
engine never crosses a limit by itself, it pauses and asks. In the user's
absence, Opus 5.5 may now answer that question, within four bounds.

### Added
- (server) Automatic answer on a pipeline budget limit pause (`items`,
  `review`, `duration`, `item_tests`, `items_blocked`; `LIMIT_PAUSES` of
  `scripts/auto-answer.mjs`). Exhausted attempts (`green`, `criteria`) stay
  under the smart-pause rule of 0.122.0 (its requirement test keeps
  « abandonner » as their non-engaging option): extending the bounds to them
  is left to the user.
  - **once per run**: a second limit of the same run waits for the user
    (backlog `limite-deja-repondue`); a failed, submitted or abandoned attempt
    does not count;
  - **git return point mandatory**: without a tag, nothing is answered and the
    limit is submitted to the user;
  - the answer sent to the run ends with « 🤖 auto » (`LIMIT_MARK`), and the
    card says « limite de pipeline » with the bound;
  - **never an option that closes the run** (« abandonner », « simplifier »,
    « livrer sans eux ») nor « changer le model »: only the options of the
    smart menu derived from the diagnosed cause (`limitOptions`); a menu with
    nothing else is backlog `limite-sans-choix`; an orchestrator
    recommendation outside them is not followed.
- Requirement test: section 10 of `_test_auto_answer.mjs`.
  `_test_pipeline_gates.mjs` is unchanged (the limit is still a pause).

## [0.125.0] - 2026-10-20

User rule, recalled on 2026-10-20 (verbatim): « Aucune non regression ne doit
se lancer sur orchestrateur. C'etait une regle. Uniquement sur
orchestrateur-dev ». The jump procedure still prescribed a run inside the
production checkout, and the chef followed it for v0.119.0 and v0.120.0.

### Security
- (server) `scripts/regression.mjs` refuses to run (exit 65, clear message,
  before writing anything, every mode) when its own checkout or `--dir` is a
  production instance. New `scripts/prod-guard.mjs`: `I:\orchestrateur` in
  any spelling, an `.orchestrateur-instance.json` with `"role": "prod"`, a
  `config.json` whose project living in that root has a dev (`devOf`), and
  the add-only `ORCH_PROD_ROOTS` (tests). No waiver.

### Changed
- (server) `scripts/prod-jump.mjs` neither prescribes nor launches any
  non-regression in production: the plan (`jumpPlan`) ends with « redémarrage
  par le chef quand la flotte est au repos, puis non-régression sur
  orchestrateur-dev », the same message after `--apply` (`AFTER_APPLY`). The
  refusal without a green report says to run it in orchestrateur-dev (also in
  `delivery-gate.mjs prod-check`).
- Docs: `CLAUDE.md` (jump, rollbacks, new rule), `docs/DEV-PROD.md`,
  `docs/ROUTAGE-SYNTHESE.md`, `docs/PIPELINES-SYNTHESE.md`,
  `docs/dashboard-status/{SYNTHESE,NON-REGRESSION}.md`: no non-regression in
  production anywhere.
- `_test_regression_perimeters.mjs`: the jump plan must no longer contain the
  production run (changed on the user's request). `_test_stale_run.mjs`
  copies `prod-guard.mjs` with the other modules of `regression.mjs`.

### Added
- `scripts/_test_no_prod_regression.mjs` (perimeter `outillage`), line in
  `docs/USER_REQUIREMENTS.md`.

## [0.124.0] - 2026-10-20

Knowledge graph, phase 0 b (`docs/KG-SYNTHESE.md`, user decisions of
2026-10-20, verbatim: « tout comme recommandé »): an index of sourced, dated
facts built by the program, without any model, from the files that stay the
only truth. Nothing is injected into any turn at this phase.

### Added

- (server) **`scripts/kg.mjs`** — the single module that writes the index,
  only under `logs/kg/` (out of git): `derived.json`, `build.json` (source
  fingerprints, rejected facts) and `contradictions.md`. Sources: config.json,
  model-routing.json, the chef's memories and CLAUDE.md, the port table,
  "Décisions de l'utilisateur" sections of `docs/*-SYNTHESE.md`,
  USER_REQUIREMENTS.md, CHANGELOG.md, TODO_LIST.md, the last 50 commits,
  `logs/runs/*/run.json`, the suites' coverage and the listening TCP ports.
  `--state <root>` reads the live config of another installation (read only).
- (server) **Closed schema and verified provenance**: closed node types and
  predicates; every fact carries file:line + a quote (≤ 200 chars) that the
  code finds again in the source, a JSON pointer holding the value, a known
  commit or a run, else it is rejected; validity date and status
  (observed / superseded / disputed / to_review…). Secrets are masked before
  anything is written; `.env`, `secrets/`, `.token`, raw `logs/<p>.jsonl`
  are never read.
- (server) **Contradictions by construction**: one active value per subject on
  a functional predicate (default model, routing policy, project count,
  environment, ports, state, dev_of…). The live state wins and a contradicted
  statement is "to review"; two sources of the same authority that disagree are
  a conflict, shown with the more recent one named, never decided. Memories
  superseded through their [[links]] or a CADUC banner, and index lines of
  MEMORY.md that do not say so, are detected. Declared ports that do not listen
  or are older than 60 days are to review.
- (server) **Queries without a model, under 100 ms**: `node scripts/kg.mjs
  fiche | regles | impact | explique | historique | contradictions | perimes |
  port-libre` (Markdown in French, or `--json`). `impact` gives exactly the
  suites and stages of the targeted regression, plus the user requirements
  they protect and the decisions that name the file.
- (server) **Hot switch** `model-routing.json → kg.mode` = off | shadow |
  assist, written by `node scripts/pipeline-enforce.mjs kg …` (also reset by
  `off --all`). Absent = off = the behaviour before: nothing runs, nothing is
  written, no turn module imports the index.
- Anonymised corpus of real past cases (`tests/kg-corpus/`): the models rule
  (4 sources), 17 / 38 projects, a service said WSL but native Windows, the
  chef's Routage said "in service" while switched off, silent ports.
- Suites `_test_kg_core.mjs`, `_test_kg_replay.mjs`, `_test_kg_queries.mjs`;
  regression perimeter `kg`; three lines in USER_REQUIREMENTS.md.
- (docs) `docs/KG-SYNTHESE.md` (synthesis + the user's 18 decisions) and
  `docs/KG-SOLUTION-opus.md`.

## [0.123.0] - 2026-10-20

Incident of the automatic answer (0.121.0 in production). User report
(verbatim): « Tu viens d'afficher une petite fenetre pour me prevenir que opus
5.5 avait pris une decision a ma place alors que je suis actif, et que je ne
vois aucune question en attente ». Ten-day-old proposed gaps, invisible outside
the Models page, were rejected while the user was reading the dashboard (no
counted gesture for 15 min). Then: « elles prennent toute la page, et ne
donnent pas la possibilite de voir quoique ce soit d'autre » and « La partie
"Garde-fous — obligatoires, toujours actifs" est trop importante. […] Il faut
pouvoir aussi discard des notifications qui ne sont plus utiles une fois
acceptee ou annulee ou obsoletes ».

### Fixed

- (server) **A user who reads is not inactive.** The dashboard sends a presence
  heartbeat (`POST /api/user-activity {kind: "présence"}`, one a minute at most)
  while the tab is visible, focused and used in the last 10 minutes (pointer,
  scroll, keys, opening a panel or a card). `logs/user-activity.json` keeps the
  start of the current presence period (`presentSince`, a new one after
  `idleMin` without any sign) and the last real gesture.
- (server) **Backlog is never answered automatically** (`classifyWaits`). Only
  waits born after the rule's activation (`activatedAt` in
  `auto-answer-settings.json`: dated when the rule is switched on, or at the
  first sweep for a rule enabled by default), after the user's last return,
  and — for a proposed gap — actually presented to the user
  (`POST /api/auto-answer/presented`, sent by the Models page when it shows the
  gaps; the 5-minute delay counts from the presentation). The others are listed
  in `GET /api/auto-answer` (`backlog`, with the reason) and in the menu
  (« 📥 Arriéré »).
- (server) **Each notification says what, on which element and why.**
  `decisionWhat` (« lacune proposée — lacune rejetée », « demande
  d’autorisation — autorisée une fois »…), `decisionTarget` (link: gaps of the
  Models page, run, project) and `inactivityText` (last sign of the user, its
  kind and source, minutes without activity against the threshold, age of the
  wait), kept in each decision (`inactivity`).
- (server) **Undo of a gap decision.** The return point of a gap (copy of
  `model-routing.json`) was announced with a misleading « git reset --hard … »:
  it now says « bouton « Annuler » ». Undo only removes the automatic answer's
  own decision (a rejection removes only its decision; a decision taken since
  by the user is never touched: 409).

### Added

- (server) **« Écarter »** (`POST /api/auto-answer/dismiss {ids | handled:
  true, confirm?}`): a handled (applied, non-engaging option, failed,
  abandoned, undone) or obsolete decision leaves the view and stays in the
  ledger (`history`, « Historique » in the menu); nothing is erased. Obsolete =
  its request was closed or answered meanwhile, detected automatically
  (`decisionPhase`, `targetOpen`). A decision still waiting for the user needs a
  confirmation (409 `needsConfirm` without it). « Écarter tout ce qui est
  traité ou obsolète ».
- (server) **Compact notification dock** (`public/notif-dock.js` +
  `notif-dock.css`, `#notif-dock`): the permission cards and the automatic
  answers are grouped under « 🔔 N demandes en attente », bounded height with
  internal scrolling (32 vh / 18 rem, 35 vh on mobile), never fixed over the
  page, no focus trap; collapsible, « Tout réduire », collapsed state
  remembered (`localStorage notif.collapsed`). Each automatic answer is one
  line (Détail, Annuler, Reporter 1 h, Écarter); each permission card gains
  « Reporter » (15 min) and « Écarter » (with confirmation: the request stays
  pending until its own deadline).
- (android) Presence heartbeat while the app is in the foreground and used
  (`Api.userActivity`, `MainActivity`): one beat a minute at most, touched in
  the last 10 minutes. versionName 0.13.0, versionCode 23.

### Changed

- (server) The automatic answer menu shows the guardrails on one folded line
  « 🔒 5 garde-fous actifs » (detail on unfold). Display only: they stay
  mandatory, always active and not editable.

## [0.122.0] - 2026-10-20

User report (verbatim): « Une chose qui me gene c'est de porposer des choix
stupides. Si quelque chose a provoquer une erreur, proposer de continuer ou de
changer de modele ne resoudra pas l'erreur. Il faudrait un choix plus
intelligent ».

### Added

- (server) **Every pipeline pause states its cause** (`scripts/pause-diagnosis.mjs`,
  `diagnosePause`). Established by the code first, in this order: refused
  criterion and its reason, test output, diff, provider error, limit reached,
  missing file. Causes recognised: test that already passes, no test written,
  broken test, failing assertion, no change, cited paths (each path judged:
  orchestrator name, event type, abbreviated path found elsewhere, absent),
  missing artefact or sections, scope violation, bad format, missing commit,
  list too big, review defects, missing dependency, busy port, full disk,
  expired OAuth, network, provider outage, usage limit, unknown model,
  provider refusal, launch failures, orchestrator refusal, red base,
  interruption, repeated error. Only when the code finds nothing, ONE short
  choice by the model of the case `routage.classifier` (`diagnoseWithModel`,
  `ORCH_PAUSE_MODEL_DIAG=0` turns it off). Stated in one French sentence
  (« **Cause** : … »), traced `system/pipeline_diagnosis`, kept in
  `run.json.diagnosis`.
- (server) **Choices derived from the cause** (`smartMenu`), each saying what
  it will do, one recommended with its reason: « corriger le test »,
  « écrire le test », « corriger le code », « changer d’approche » (the
  approach is named), « corriger les références » (exact paths given),
  « ajuster le critère » (this run only, traced
  `system/pipeline_criterion_relaxed`, said in the result), « découper » (the
  first tests stay, the rest become named separate requests, `reste.md`,
  listed in the result), « prolonger », « corriger les défauts »,
  « réduire les tests », « compléter le compte rendu », « respecter le
  périmètre », « corriger le format », « refaire le commit », « réparer »
  (runs `npm ci` / `npm install` / `pip install <package>` in the project, traced
  `system/pipeline_repair`), « réparé », « reconnecté », « relancer après
  correction », « garder les doutes », « reprendre les items », « livrer sans
  eux », « écarter l’item ». Rules enforced by the code (`checkMenu`,
  `fixMenu`): « continuer » only for a transient cause (outage, limit,
  network, interruption); « changer le model » only with a proof (unknown
  model, failed model test, provider refusal); « abandonner »
  always. « tester le model » records its result as that proof; a usage
  limit is not a proof (it comes back by itself).
- (server) `dispatch.mjs` recognises the new menu words (explicit answers,
  never keyword routing), musicians and chef's Routage alike, and hands the
  option to the engine (`pauseOption`), which applies its effect before
  resuming (`system/pipeline_pause_option`). « continuer » keeps working.
- (server) The automatic answer (0.121.0) receives the diagnosed cause, the
  options and the recommendation, and may only answer with one of these
  options (anything else is refused, the point goes back to the user).
- `scripts/pause-replay.mjs`: read-only replay of the real past pauses of a
  logs folder — menu offered then, cause and menu now.

### Changed

- (server) Pause messages: « Cause » first, then what happened, progress,
  choices and recommendation; the question line lists the choices of THIS
  pause. The doubts pause (meeting) offers « garder les doutes » instead of
  « continuer »; an expired OAuth hold offers « reconnecté ».

## [0.121.0] - 2026-10-20

User rule (verbatim): « si aucune activite de ma part depuis plus de 15
minutes, et qu'un process attend quelque chose de moi, et que je ne reponds pas
dans les 5 minutes, opus 5.5 est charge et autorise a repondre a ma place. Un
point de retours est cree si possible. Sinon il faut avancer », confirmed for
the guardrails: « Ces gardes fous sont tres importants, garde les ».

### Added

- (server) **Automatic answer when the user is inactive**
  (`scripts/auto-answer.mjs`). The server records the user's last gesture
  (`logs/user-activity.json`: a message from the composer or the app, a
  decision click — permission, pause, question, gap, queue —, from a browser
  or app user agent only, never a script). Every 30 s it collects what waits
  for the user: `NEEDS_USER_INPUT` questions (musicians, lanes, chef),
  pipeline pauses (menus), permission requests, proposed gaps. When the user
  has been inactive for more than `idleMin` (15) and a wait is older than
  `waitMin` (5), one `claude-opus-5-5` turn (explicit model, served model
  checked, no fallback; read-only tools on the project) answers in the user's
  place, told to follow first the recommendation given and the decisions
  already made (CLAUDE.md, registers, syntheses, TODO, memory). An
  independent verification turn then judges the answer against the
  guardrails; `enforceGuardrails` (code) decides. A permission request is
  answered before its own expiry (deadline − 90 s) and only « once », never
  « always ». At most 3 answers per project and 20 in all per absence. The
  user coming back during the turn ⇒ nothing is applied.
- (server) **Mandatory guardrails**, always active, independent of the
  switch, not editable from the dashboard nor by any route
  (`data/auto-answer-guardrails.json` + the code, which restores any removed
  one): money or payment; password, code, secret or key; signing or sending
  in the user's name; deletion with no way back; publishing a private
  repository. A guardrail named by the answer or by the verification (or a
  verification that failed) blocks the engaging answer: the non-engaging
  option is sent (permission ⇒ deny), else nothing is sent and the point is
  submitted to the user in the chef's thread.
- (server) **Return point before applying**: annotated tag
  `auto-answer/<id>` in the repository (`git stash create` keeps uncommitted
  tracked work), copy of `run.json` (pause) or `model-routing.json` (gap).
  None possible ⇒ noted, and the answer is applied anyway (« Sinon il faut
  avancer »). Undo: the current state is tagged `auto-answer-undo/<id>`, then
  HEAD and the uncommitted work come back; a gap only loses its decision and
  what it added.
- (server) Ledger `logs/auto-answers.json`; routes `GET /api/auto-answer`,
  `POST /api/auto-answer/settings` (switch and delays, hot), `POST
  /api/auto-answer/seen`, `POST /api/auto-answer/:id/undo`, `POST
  /api/user-activity`. Settings in `auto-answer-settings.json` (root, not
  versioned). Restart needed (routes, sweep, activity hook).
- (server) Marked everywhere « 🤖 réponse automatique (Opus 5.5, utilisateur
  inactif) », with the reason and the way back: `notification/auto_answer` in
  the process's log (musician line, activity journal), a card in the chef's
  thread.
- (server) Dashboard: pill `#btn-auto` (« 🤖 Auto ON/OFF », the global
  switch), overlay with the switch, the delays, the guardrails (read only)
  and every decision; band `#auto-band` on return with the decisions taken
  in the user's place, « Annuler » when possible, « ✓ Vu ».
- Tests: `_test_auto_answer.mjs` (120 checks: settings, guardrails — each one
  blocks an engaging answer —, activity, due waits, waits read from the logs,
  end to end with the real model runner and real git, a project folder inside
  another repository never gets its return point in the parent), HTTP
  `auto-answer`, browser `auto-answer` (the top bar stays on one line: the
  switch is an icon button, ON/OFF dot and accessible label). The test instance keeps the rule off
  (`auto-answer-settings.json`), with short delays allowed
  (`ORCH_AUTO_ANSWER_TESTING`).

### Changed

- Browser walk `todo-item-drag`: the mobile grip is measured on the node that
  is in the page (the list can be re-rendered between `waitFor` and the
  measure); the 44 px criterion is unchanged.

### Known limits

- The switch is hidden on phones (like ⋮ and ⚙); the summary band shows.
- The Android app does not show the switch nor the summary yet.
- Conductor slots other than the main chef (`chef-2`…) are not scanned.

## [0.120.0] - 2026-10-20

Pipeline redesign, phase 0 (quick wins), after the user's decisions on
`docs/PIPELINES-SYNTHESE.md` (« tout comme recommandé », 2026-10-20). Every
lever has its own switch in `model-routing.json` → `enforcement.tuning`,
re-read at each dispatch (no restart), per project or for all
(`node scripts/pipeline-enforce.mjs tuning <lever|all> on|off [<project>]`);
a run keeps the settings it read when it started (`run.json.tuning`). All
switches are OFF by default: nothing changes until the chef turns them on
(`pipelineLab` first). `off --all` also clears them.

### Added

- (server) **Cited paths judged on what the turn really read** (switch
  `citedPathsLog`, `scripts/cited-paths.mjs`). A backquoted path is accepted
  when it exists, is said to be absent, or was observed by the turn (a Read
  that succeeded, the output of a tool); an orchestrator artefact or log
  name, an event type, an elided path or a path outside the project is
  accepted too. Every such path is reported (`citedReported` in run.json and
  in the step event). An invented project path, one only named in a command
  line, a failed read or the artefact the turn wrote itself is still refused.
  Replayed on the 8 real refusals of the prod logs: 5 still refused under
  0.119.0 (704 s of model turns), 0 with the switch.
- (server) **Livrer done by the program** (decision 9, switch `codeDeliver`,
  `scripts/code-delivery.mjs`). The model writes only the text of the
  delivery (`bump`, `## CHANGELOG`, `## Exigence`, `## Livré`) and touches no
  file; the program bumps the version files (`package.json`, gradle
  `versionName` + `versionCode`, `version =`), inserts the dated entry,
  appends the requirement line (`{version}` replaced) and commits, then the
  same Livrer criterion runs. A text problem is retried; a refusal of the
  program's release (red suite, build) pauses at once, with the failing
  output, instead of repeating an identical try. In a lane: a `changelog.d`
  fragment. A version file the program cannot rewrite keeps the model
  delivery and says so (`pipeline_code_deliver_skipped`). A delivery without
  version (Rédaction, Images, Vidéo, Audio) is one commit by the program, no
  model turn. Real blocked run replayed (8 refused Livrer turns, tests of the
  project pinning the old version): the program delivers in 0.4 s, the
  suite fails in 10 s on the 3 pinned tests, pause at the first try.
- (server) **Mettre en forme done by the program** (switch `codeFormat`) when
  the review lists no correction, the text lives in the artefact, or every
  correction is an exact replacement `{fichier, avant, apres}` found once in
  a document; the Relecture is asked for such replacements
  (`CORRECTIONS_EXACTES=oui`). Anything else goes to the model, as before
  (`pipeline_format_fallback`).
- (server) **A green suite is not re-run on an identical tree** (switch
  `suiteCache`, `scripts/suite-cache.mjs`): key = work tree (tracked and
  untracked files, through a private git index), command, Node version,
  platform, test environment minus per-turn variables; green results only,
  24 h at most, `logs/suite-cache/<project>.json`; a red result or a suite
  run twice always runs; each reuse is reported (`pipeline_suite_cached`,
  `test.cached`, `run.json.suiteCache`). youtube-live: 7.4 s → 0.17 s on the
  tree the previous run delivered.
- (server) **Inert accepted additions** (decision 7, switch `inertCleanup`,
  `scripts/inert-custom.mjs`): a custom pipeline the engine cannot run
  (`x-7e4cf1` in prod) and the attachments written before 0.66.0 that still
  carry keywords (11 in prod) are hidden from the classifier and the Models
  page; `node scripts/pipeline-cleanup.mjs plan | apply | restore <backup>`
  removes them from `model-routing.json` after a byte-identical backup
  (`model-routing.json.bak-cleanup-*`, ignored by git). On a copy of the prod
  configuration, the classification prompt goes from 5267 to 3460 characters.

### Changed

- (server) Requirement tests marked ⚠ in the synthesis
  (`_test_item_delivery`, `_test_release_prebump`,
  `_test_lane_changelog_rule`) keep every assertion and gain a section « by
  the program » with the same guarantees (user agreement of 2026-10-20).
- (server) `_test_dev_instance_pipelines.mjs`: its static check of the
  project's test delay also counts the launches made through `runSuite`,
  whose own call keeps that delay (same guarantee, calls centralised).
- (docs) `docs/PIPELINES-SYNTHESE.md` §11: the user's 18 decisions;
  `CLAUDE.md`: orchestrateur-dev is out of pipeline service in prod
  (decision 18); `docs/ROUTAGE-SYNTHESE.md` §5.7: the chef's 4 dead pauses
  were closed on 2026-10-20, prod in v0.119.0.

## [0.119.0] - 2026-10-20

### Added

- (server) **Every regression run is visible in the dashboard while it runs**
  (« Je ne vois pas que le test de non regression est en cours sur
  orchestrateur-dev. C'est un probleme. »), whoever started it: a musician, a
  script of the chef (`phase0-bond.ps1`), prod-jump, the console.
  - `scripts/regression-live.mjs`: `regression.mjs` publishes its progress in
    the checkout it tests, `.regress/live/<id>.json` (stage, suites done /
    total, checks done / expected, KO names, launcher from the turn
    environment or `ORCH_REGRESS_LAUNCHER`, expected report), rewritten at
    each result and every 15 s; the final status (`ok`, `ko`, `stale`,
    `error`) and counts go to `.regress/history.ndjson`, the live file is
    removed. A run killed without its exit handler (dead pid, or silent for
    5 min) reads « interrompue », and the next run of the checkout files it in
    the history (`sweepDead`). `ORCH_REGRESS_LIVE=0` turns it off; the
    suite runner sets it for the suites, so a regression a suite starts on
    its fixtures stays out of the dashboard.
  - Server (read only, 2 s cache): `GET /api/regressions`,
    `/api/regressions/:project`, `/api/regressions/:project/report/:id` (only
    a `.json` under the project's `.regress/`, 410 when a newer run with the
    same name has replaced the report); each project's folder and lane
    folders are read. `/api/pupitre` rows carry `regression` (in progress, or
    finished less than 10 min ago); `/api/project/:name/journal` carries
    `regressions`.
  - Client (`public/regress-live.js`, `regress-live.css`): band
    `#regress-band` (project, stage, progress bar, KO, launcher, report
    link, final result kept 10 min), chip « 🧪 NR 34/120 · 1 KO » on the
    project card, entry in the activity journal, polled every 5 s.
  - Restart needed for the server routes; `regression.mjs` publishes at once.
  - Tests: `_test_regression_live.mjs` (real `regression.mjs` in a copy of
    the checkout, killed run), HTTP and browser `regression-live`.

### Fixed

- **A switchable state of the installation never makes a suite fail**
  (« s'il est necessaire que l'on soit en pipeline pour le test, il faut etre
  capable de passer en pipleline seul, puis le remettre comme il etait apres
  le test. Un seul status n'est pas une source de bug. »). After the jump to
  v0.118.0 the production regression went red on
  `_test_dev_instance_pipelines.mjs` because the user had taken
  orchestrateur-dev out of the pipelines on 2026-10-19 (it passed on dev only
  because the dev's `config.json` declares no dev instance).
  - `_test_dev_instance_pipelines.mjs` §3 now puts an isolated copy of the
    real state in service with the real `pipeline-enforce.mjs`, puts it back
    as it was, and checks the real files byte-identical; in or out of the
    pipelines are both valid.
  - `_test_dev_pipeline_lanes.mjs` §4 checks the lane policy on the real
    project list with the user switches removed (`pipelineLanes`,
    `maxParallel`: documented rollbacks).
  - `tests/real-config.mjs` (`realRoot`, `neutralConfig`, `isolatedCopy`,
    `stateHashes`; `ORCH_REAL_ROOT_FOR_TESTS`, `ORCH_REAL_CONFIG_ONLY`).
  - Test: `_test_config_state_independence.mjs` (both suites in four states:
    out of the pipelines, in service, no model-routing.json, switches off;
    state byte-identical before/after; static guard against a suite reading
    model-routing.json, language-settings.json or permission-rules.json of
    the real root).

## [0.118.0] - 2026-10-20

### Added

- (server) Routage v3, phase 0 a: **infrastructure failures are held for an
  automatic retry, never counted as errors nor as step criteria.**
  - Recognition (`infraFailure`, `scripts/model-backoff.mjs`), on a failed
    step turn only: `auth` (« Failed to authenticate: OAuth session expired
    and could not be refreshed »), `limit` (session / usage limit, with the
    reset time when the CLI gives it), `refusal` (« API Error: … can't help
    with this. Start a new session to continue. », `stop_reason: refusal`).
    Checked before the launch failures and « model unavailable ».
  - Engine (`pipeline-engine.mjs`): no attempt counted, no
    `pipeline_defect`, no `[DÉFAUT]` to the chef, no criteria pause. A
    refusal gets ONE new try in a fresh step session (event
    `system/pipeline_retry_fresh_session`); otherwise the run waits for its retry:
    paused `pausedLimit: "infra"`, `state.infra {cause, step, slot, model,
    at, until, retryAt, detail}`, event `system/pipeline_infra_hold`, and a
    message written by the code: « ⚠ Ce qui s’est passé / ✓ Ce que j’ai fait /
    → Vous pouvez répondre / ℹ Détail ».
  - `scripts/infra-retry.mjs` (registry `logs/infra-retry.json`, lock +
    atomic write): automatic relaunch (`dispatch.mjs <p> continuer
    --pipeline-resume <run> --queue-if-busy`, callback and source of the run)
    — `limit` at the reset time + 1 min (else 5, 15, 30 min); `exit` (CLI
    dead without a result, after the in-run back-off: the `launch` pause is
    registered too) at 5, 15, 30 min; `auth` as soon as the Claude
    credentials file changed (`claude /login`, `ORCH_CLAUDE_CREDENTIALS`),
    never by blind retries; `refusal` never (the user decides). CLI `list |
    show <run> | sweep [--dry-run]`.
  - The sweep runs at the end of every `dispatch.mjs` turn (active without
    restart) and in the server's 60 s sweep (`sweepInfraRetries`: after a
    restart).
  - Real cases replayed: p-20261014T044705-556920 (OAuth: 2 tries, a
    `[DÉFAUT]` each, then « refusée 2 fois par les vérifications
    automatiques »), p-20261012T085659-061170 (refusal, same path),
    p-20261012T102220-3a6fde (session limit: « changer le model » recommended,
    no relaunch). Fake claude: `FAKE_CLAUDE_INFRA_FILE` (the exact results).
  - Test: `_test_infra_retry.mjs` (requirement test).

### Fixed

- (tests) `_test_hors_pipeline_task.mjs`: its final cleanup retries the removal
  of its temporary folder (a detached turn may still hold a handle for a moment
  after its `.pid` is gone: Windows EPERM, seen twice under a loaded full run).
  No assertion changed.

### Notes

- Scope: pipeline runs (every pipeline, the chef's Routage included). An
  ordinary turn (no pipeline) that hits the same failures is unchanged: the
  request registry of phase 1 will hold those for a retry.

## [0.117.0] - 2026-10-20

### Added

- (server) `scripts/close-run.mjs <run> [--reason "…"] [--by …]`: closes a paused
  pipeline run cleanly from outside any turn (the chef's Routage included).
  run.json → `abandoned` (`abandonedBy: "commande"`, `closed {by, reason,
  at}`); the project's log gets `system/pipeline_summary` (abandoned) and
  `notification/question_resolved` — the pause question is acknowledged, NO
  result event (no queue drain, no chef wake-up). Postcondition: run.json is
  re-read. A live run is refused (3), an orphaned one is paused then closed, a
  run in a lane k ≥ 1 is refused with the `--lane` answer to use (64), an
  already terminal run says so (2). Nothing is undone in the project.

### Fixed

- (server) Routage v3, phase 0 b: **an answer to a paused Routage run of the
  chef reaches it.** `dispatch.mjs` left on the Routage branch (a NEW run)
  before reading pause answers, so « continuer » / « abandonner » never
  reached a paused run of the chef (4 dead pauses in production). Now, before
  that branch: the run cited with the answer, `--pipeline-resume <run>`, or
  the chef's latest Routage run when it is paused (a newer run supersedes an
  older pause; never guessed) receives « continuer » / « accepter » (resumed,
  same run) or « abandonner », « simplifier », « changer / tester le model »
  (`answerPausedRun`). Only a bare menu answer counts (optionally with the
  run id): « Arrête le tour de Q… » or « Abandonne la tâche de P » are
  requests to route, and « oui » / « go » are not resume words for the chef.
  Real case replayed: p-20261014T044705-556920.
- (server) `answerPausedRun`: closing a run whose folder is not a git
  checkout (the chef's) no longer claims « Aucune modification n'est restée
  dans le projet ».
- Test: `_test_chef_pause_reply.mjs` (requirement test).

## [0.116.0] - 2026-10-20

### Changed

- (server) Routage v3, phase 0 c: **a paused run is resumed on explicit request
  only.** User decision 4 (2026-10-19, « ok »). `detectReprise`
  (`routage-pending.mjs`) reads the explicit `reprise` field only: a run id
  cited in a task's text is a reference, never a resume. Before, the
  Dispatcher and the release of waiting tasks turned any cited paused run of
  the task's project into `--pipeline-resume`, against the classification.
  Real cases replayed: Routage p-20261019T180056-e8254b (a read-only check
  classified Discussion went out as the resume of the run it quoted) and task
  2 of p-20261018T122954-17ac13 (a new dev task resumed the run it quoted).
  The Decomposer's instruction says so: « reprise » only when the user asks to
  resume. Test: `_test_resume_explicit_only.mjs` (requirement test).
- (server) `_test_routage_pending.mjs`: the two implicit-resume assertions
  (cited id → resume; legacy entry citing a paused run → `--pipeline-resume`)
  are inverted, with the user's explicit agreement (decision 4), recorded in
  `docs/USER_REQUIREMENTS.md`. The explicit resume stays protected there.

## [0.115.1] - 2026-10-20

### Fixed

- (server) Routage v3, phase 0 d: a paused task no longer releases the task
  that waits for it (`routage-pending.mjs dependencyResult`). A pipeline run
  paused (result `success` + `pipeline_paused`) is followed until its own
  final result (any later result of the same run, its resume prompt being
  « continuer », not the awaited text); a turn ending on a question
  (`NEEDS_USER_INPUT` / `NEEDS_CHEF_INPUT`) until the answer turn's result
  or « Marquer comme répondue » (`question_resolved`). A run closed without
  delivery (« abandonner », « simplifier ») blocks the waiter, which is kept
  and reported. `releaseReady` returns `held` (waiters kept on a pause, with
  the reason). Real case replayed: Routage p-20261018T122954-17ac13, whose
  tasks 2 and 3 were released on two pauses of the run they waited for (task 3
  was then refused). Test: `_test_paused_dependency.mjs` (requirement test).

## [0.115.0] - 2026-10-19

### Added

- (server) **The pipeline engine runs in a lane** (item P9 of
  `docs/PLAN-parallel-tasks-same-musician.md`, §12). User request of
  2026-10-18: « Lances-led » (launch P9). Pipeline runs of one project now run
  in parallel, like ordinary tasks:
  - a new run takes a free worktree lane first, the main checkout last and
    only when it is clean (`lane-rules.mjs`, mode `pipeline`);
  - `pipeline-engine.mjs` works in the lane: `cwd`, log, `.pid`,
    `run.json.lane`, artefacts under `<lane>/.orchestrateur/runs/`, run
    artefacts excluded through the common `info/exclude`; every step's
    `dispatch.mjs --pipeline-step` recomputes the lane folder from the run's
    lane number; the step prompt names the lane;
  - Livrer in a lane writes `changelog.d/<task>.md` (`FRAGMENT=` line),
    never the version nor `CHANGELOG.md`, and its criterion checks exactly
    that; the integrator makes the release at the end of the turn;
  - a paused run keeps its lane (work left uncommitted) without blocking the
    next tasks; « continuer », « accepter », « tout supprimer » or
    `--pipeline-resume` resume it in its lane (`lanes.mjs
    pausedPipelineRuns`); « changer / tester le model » keep it paused
    (`holdTask`); « abandonner » / « simplifier » close it, nothing
    integrated, work kept on its branch, lane freed (`abandonTask`); several
    paused runs without `--lane` ⇒ refused (64);
  - lanes of a pipeline share the main checkout's ignored `node_modules`,
    `.venv`, `venv` (junction) and get `local.properties`
    (`provisionPipelineLane`);
  - the requirements registry is merged with git's union driver during the
    integration merge only (`unionMergeArgs`): two parallel deliveries keep
    both lines;
  - the dual mode inside a step in a lane branches off the lane, with its own
    worktree folder (`logs/dual/wt/<p>~lane<k>/`); `recoverInterrupted` never
    touches another lane's dual branches;
  - a Routage task waiting for a task that ran in a lane is released by the
    lane's end marker (`system/lane_task` with `promptHash`, `turnEnd`); the
    fingerprint is the original request's, kept in the lane task across
    answers (a paused-then-resumed task releases its waiters once integrated).
- Test: `scripts/_test_lane_pipeline.mjs` (permanent requirement test, serial
  suite): two dev runs of one project at the same time (one in a worktree),
  a paused run that does not block the next task then resumes in its lane,
  « abandonner », Routage dependency, `maxParallel: 1` unchanged.

### Changed

- (server) Lane rule `pipeline-engine` restricted to the resume of a run that
  started in the main checkout; rule `dual-mode` now only concerns an explicit
  `--second-model` outside a pipeline. `_test_lane_rules.mjs` checks the new
  behaviour (the 0.101.0 assertion « pipeline run in lane 0 » is replaced, as
  the user asked).
- (server) `finishLane` (`dispatch.mjs`): a paused pipeline turn (code 2) is a
  question, not an error; the lane's end marker carries `promptHash`,
  `turnEnd` and the run.
- (server) **P9 is piloted by orchestrateur-dev first.** User request of
  2026-10-18: « orchestrateur-dev : il faut activer P9 », with the 2026-10-15
  rule that the dev instance gets lanes first. `lanes.mjs pipelineLanesInfo`:
  a dev instance (`devOf`) runs its pipelines in lanes; every other project
  keeps its pipeline runs in the main checkout, one after the other, under the
  new lane rule `pipeline-pilot` (registry, §3 of the design document,
  `_test_lane_rules.mjs`), unless its entry or `defaults` sets
  `"pipelineLanes": true` (read at each dispatch). Ordinary tasks keep their
  lanes (`maxParallel`); the production project keeps `maxParallel` 1.
  Permanent requirement test: `_test_dev_pipeline_lanes.mjs` (two pipeline
  runs of the dev instance at once, in lanes 0 and 1; an ordinary project's
  runs stay serial with rule `pipeline-pilot`).
- (server) Merge with production 0.114.0 (orphaned runs): with lanes, the
  search for the paused run a « continuer » answers (`lanes.mjs
  pausedPipelineRuns`, option `reclaim`) and `--pipeline-resume` first turn
  an orphaned main-checkout run into a pause, as `latestPausedRun` does
  (`_test_orphaned_run.mjs` was red after the merge).
- (server) Release renumbered: P9 was 0.111.0, then 0.114.0, in the dev branch;
  production meanwhile released 0.111.0 to 0.114.3, all merged into the dev
  branch before this release (0.114.0 of production = orphaned runs).

### Notes

- A lane holds only tracked files (plus what is provisioned): a project whose
  tests need another untracked file must declare it in `lanes.copy` /
  `lanes.link` of `.orchestrateur/pipeline.json` (the pause message says so),
  or set `"maxParallel": 1`.
- A lane's question still reaches the user through the chef only (per-lane
  state on the dashboard = items P7/P11).
- Rollback without restart: `"pipelineLanes": false` on orchestrateur-dev
  (its pipelines back to lane 0), or `"maxParallel": 1` (project or
  `defaults`); code: production `git reset --hard prod-before-v0.115.0`.

## [0.114.3] - 2026-10-19

### Fixed

- (server) Data pipeline, Présenter step: two exit checks contradicted each
  other and blocked a run. A presentation written only in `presentation.md`
  was refused for « aucune modification — écris « PRESENTATION_SEULE » dans
  l'artefact », then that exact marker was refused for missing the required
  « ## Résultats » / « ## Limites » sections. The presentation is the step's
  work: the step now carries `artefactIsWork` (no « nothing to do » marker),
  is judged on its artefact and its sections, and is never refused for
  leaving the project untouched (prompt line `ARTEFACT_EST_LE_TRAVAIL=oui`).
  Generic guard: when a step has both a « nothing to do » marker and required
  sections, the prompt and the refusal hint (`nothingHint`) now name the
  sections too, so a hint can never ask for what the next check refuses.
  Checked across the catalogue: Présenter was the only step combining both.
  Applies to a run already paused on that step when it is resumed
  (catalogue and engine are read by each dispatch); no server restart needed.
  Regression suite: `_test_presenter_artefact.mjs`.

## [0.114.2] - 2026-10-19

### Fixed

- (server) The message joined to the resume of a paused pipeline run now
  reaches the resumed step. `--pipeline-resume <run>` (or a « continuer … »
  reply) only applied the decision: the text carried with it — the user's
  answer relayed by the chef, e.g. an authorization to adapt requirement
  tests — was dropped, so the resumed Livrer step asked for the same
  authorization again on each new attempt and the run paused once more. The
  engine now keeps that text verbatim in `run.json` (`resumeMessages`), traces
  it (`system/pipeline_resume_message`) and quotes every such message in the
  prompt of the resumed step, its new attempts and the following steps. A
  bare decision (« continuer », « accepter », « tout supprimer ») adds
  nothing. Active at once (dispatch/engine), no server restart needed.
  Regression suite: `_test_resume_message.mjs`.

## [0.114.1] - 2026-10-18

### Fixed

- (server) Pipeline « Livrer » step accepts a version already bumped earlier
  in the same run. With per-item delivery, the version check compared against
  the last delivered item, so a plan whose items bumped the version and wrote
  the CHANGELOG entry (run `p-20261018T091024-0e199e`) was refused
  « version non incrémentée », then « aucun commit créé » when the model
  rightly refused a second bump — a dead-end pause. Rule
  (`bumpedInRun`, `scripts/pipeline-engine.mjs`): when every version file
  already reads a different version at the last delivered item than at the
  start of the run (or its previous release), Livrer is checked from that
  point: version changed, CHANGELOG entry `## [<version>]`, requirement line,
  clean tree, green suite. A release commit holding only docs is accepted;
  no commit at all is accepted when all of that is already committed. The
  Livrer prompt says the version is already bumped and must not be bumped
  again. Unchanged: a run where nothing bumped the version is still refused
  (« version non incrémentée » / « aucun commit créé »), and a bump without
  its CHANGELOG entry too. Test: `scripts/_test_release_prebump.mjs`
  (reproduces the incident; fails on 0.114.0).
- (server) Regression check `attach-mkv-500`: the « > 500 MB declared » case
  now waits for the server's 413 (sent on the header alone) before streaming
  the body, instead of racing the connection close (intermittent
  `write ECONNRESET`). Same assertions (413, clear message).

## [0.114.0] - 2026-10-18

### Added

- (server) Orphaned pipeline runs become resumable. A run still `running`
  whose recorded process is dead (turn killed by `kill-stalled.mjs`, engine
  crash) is now recognised as orphaned (`reclaimOrphanedRun` /
  `reclaimOrphanedRuns`, `scripts/pipeline-engine.mjs`): it is paused with
  `pausedLimit: "orphaned"`, an `orphaned {pid, at, index, step, why}` record
  and a clear question (« continuer » resumes at the step where it stopped,
  « abandonner » closes it), traced by `system/pipeline_orphaned` in the
  musician's log (no result: no queue drain, no chef wake-up). Applied by
  `--pipeline-resume` (it was refused: « seule une exécution en pause se
  reprend »), by « continuer » (`latestPausedRun` of `dispatch.mjs`) and by the
  sweep at the start of a new run on the project, which closed such runs as
  `interrupted` with no way to resume them. Test: `_test_orphaned_run.mjs`.

### Fixed

- (server) Frozen full-Development run (2026-10-18): an item set aside while
  its review's doc correction was failing left that correction pending
  (`fixGroup`, `reviewItems`). The NEXT item's 4b took it as its own,
  re-reviewed the set-aside group in the middle of the item, which cleared
  `state.item`, and « @check » crashed (`Cannot read properties of null
  (reading 'n')`), leaving the run `running` with a dead process. The pending
  correction now goes aside with its item (`aside[].fixes`) and comes back with
  it when « continuer » puts it back.

## [0.113.2] - 2026-10-18

### Fixed

- (server) A pipeline run paused on `aside_conflict` (a set-aside item whose
  patch no longer applies on the work delivered since) could never be
  unblocked. « continuer » left the stale item set aside, so the run paused
  on `items_blocked`, whose « continuer » re-applied the same patch and fell
  back into `aside_conflict`, forever. « continuer » after `aside_conflict`
  now sets the conflicting item apart (`discardedAside`, event
  `system/pipeline_aside_discarded`; its patch stays on disk, never
  re-applied, listed in the result, the pauses and the closing message) and
  goes on with the other set-aside items, kept in the queue at the conflict.
  A run paused by an older engine (no conflict marker, queue emptied) is
  handled the same way.
- (server) « simplifier », « abandonner », « changer le model » and « tester
  le model » were treated as « continuer » when the answer came with
  `--pipeline-resume` (how the chef's Routage launches every answer to a
  paused run): « simplifier » resumed the run instead of closing it. The
  pause menu choice now wins whatever flag carried it (`pauseAnswer` in
  `dispatch.mjs`). Test: section 7 of `_test_item_delivery.mjs`.

## [0.113.1] - 2026-10-18

### Fixed

- (server) Browser regression `todo-item-drag`: the 44 px mobile grip check
  compared raw layout floats and failed intermittently (43.99998 px measured).
  It now allows 0.01 px of sub-pixel rounding only; a 43.98 px or 43 px grip
  still fails (self-checked in the test). User agreement « oui » (2026-10-18),
  recorded in `docs/USER_REQUIREMENTS.md`.

## [0.113.0] - 2026-10-18

### Added

- (server) Per-project test timeout for the pipeline engine: `testTimeoutMin`
  in a project's `.orchestrateur/pipeline.json` (integer, 1 to 120 minutes)
  replaces the 10 min default for every run of its test and build commands
  (`testTimeoutMs` of `scripts/pipeline-engine.mjs`). Active at once (read by
  `dispatch.mjs` on each turn), no restart.

### Changed

- (server) orchestrateur-dev is in pipeline service (user request « Il faut
  que orchestrateur-dev fonctionne avec des pipelines », option A): put in
  `enforcement.projects` by `pipeline-onboard.mjs --apply`; its
  `.orchestrateur/pipeline.json` (committed alone in the dev repository, no
  push) declares `node scripts/regression.mjs --targeted --no-browser` as test
  command, `testTimeoutMin: 30`, its test globs (`scripts/_test_*.mjs`,
  `scripts/_regression*.mjs`, `tests/**`), version file, changelog and
  requirements register; its lanes section is kept. With this server's
  dispatch, pipeline runs stay in lane 0 (rule `pipeline-engine`) until the
  production gets the in-lane engine (P9, dev branch).
- Test: `scripts/_test_dev_instance_pipelines.mjs` (timeout rule; real
  `dispatch.mjs` on a dev instance in service: Discussion and light
  Development run by the engine, test command run; on this machine every
  `devOf` project is in service with the declared test command and timeout).

## [0.112.0] - 2026-10-17

### Added

- (server) The mail draft written by a project (meeting follow-up) is
  readable as a web page: `downloads.json` registers it as a doc
  (`/downloads/Ayor/doc/mail-retour-reunion`, raw Markdown at `…/raw`). The
  page reads the source file in the project folder on every request, so a
  corrected draft shows on the next reload; read-only, the project repository
  is never written. Registry entry active without restart (hot reload).
- (server) Rendered docs highlight draft gaps (`[À COMPLÉTER : …]`,
  `[À VÉRIFIER : …]`) verbatim in a `<mark class="draft-gap">`; markers inside
  code spans stay code. Needs a server restart.
- Test: `scripts/_test_mail_draft_page.mjs` (real routes of `server.js` on a
  private loopback app: 200, every line of the draft present, gaps
  highlighted, raw identical, source unchanged, edits picked up per request).

## [0.111.0] - 2026-10-16

### Added

- (server) Meeting pipeline (`reunion`): optional internal link to the
  Rédaction pipeline. Before any step, the classifier model (slot
  `routage.classifier`) chooses by meaning, never by keywords, among three
  routes: `rangement` (filing the meeting's files: exactly the 0.110.0 plan),
  `redaction` (writing an e-mail or text about the meeting: Rédiger, Relire,
  Mettre en forme with the Rédaction slots and criteria, Rédaction delivery
  without version; no meeting file touched; the reviewed text is the answer)
  and `les-deux` (filing, then writing, one delivery with version). The choice
  is traced (`system/pipeline_route`, `run.json.route`, « Routage interne » in
  the result) and the timeline shows the chosen plan from the start. A failed
  choice pauses the run before any step (`classifier`; « continuer » retries).
  Prefixes `/redaction` and `/reunion` still win over the classification.
  Catalog: `modes`, `route`, mode-dependent `final`; Models page: two
  reference cards (no new slot). User request of 2026-10-16: « Fais un lien
  entre le pipline Réunion vers le pipline Rédaction. Il peut être optionel,
  un routage interne en fonction du besoin ».

### Changed

- (server) Classifier rule for meetings: writing a new text about a meeting
  may go to `reunion` (internal route to Rédaction); writing with no link to
  a meeting stays `redaction`.
- (tests) Fake claude: a scripted option choice (`FAKE_CLAUDE_CHOICE`) wins
  over `FAKE_CLAUDE_CLASSIFY` for option prompts; `livrer-texte` is played
  like Livrer.

## [0.110.1] - 2026-10-16

### Fixed

- (server) `scripts/pipeline-onboard.mjs`: a project whose `.gitignore`
  ignores the whole `.orchestrateur/` folder (run artefacts) was left out of
  service with « commit de pipeline.json impossible : pathspec
  '.orchestrateur/pipeline.json' did not match any file(s) known to git ».
  Only `.orchestrateur/pipeline.json` is now added with `git add -f`; the rest
  of the folder stays ignored and is never forced.
- (server) `scripts/pipeline-onboard.mjs`: when adding or committing
  `pipeline.json` fails, nothing is left half-applied: the file is unstaged
  and removed from the disk (and the `.orchestrateur/` folder too when this
  run created it and it is empty); the exclusion reason says so, or warns
  with the path when the file could not be removed. User request of
  2026-10-16: « corrige l'outil d'intégration ».

## [0.110.0] - 2026-10-16

### Added

- (server) New pipeline « Compte rendu de réunion » (`reunion`), for requests
  that manage the minutes or the files of a meeting (user request of
  2026-10-16: « Il faut un nouveau pipeline, plus adapté aux demandes de
  gestion de compte rendu de réunions »; such a request had been classified
  into Maintenance, which upkeeps code and tidied nothing). Steps: Inventorier
  (`inventaire.json`: every file of the meeting with its role, the name it must
  be found under, the folder) → Lister ce qui sera supprimé
  (`suppression.json`: every inventoried file in exactly one of `supprimer`,
  `garder`, `doutes`; only drafts and duplicates can be deleted) → Enregistrer
  la version définitive (the text the user gave, written EXACTLY: compared to
  the request by code) → Supprimer les brouillons (by the CODE, from the
  explicit list only, each file copied first to `logs/runs/<run>/corbeille/`)
  → Regrouper, nommer, indexer (one folder, an index named after the meeting
  that cites every kept element) → Vérifier (by the code: what must remain
  exists, what was deleted is gone) → Livrer (local commit, version,
  CHANGELOG, never a push). Criteria: `scripts/meeting-check.mjs`.
- (server) Files in doubt are asked BEFORE any deletion: the run pauses
  (`doutes`) with the explicit list; « continuer » deletes only the sure files
  and keeps the doubtful ones, « tout supprimer » deletes them too (still
  copied first), « abandonner » stops with nothing changed.
- (server) Selection: prefixes `/reunion`, `/réunion`, `/compte-rendu`;
  « Réunion » in the dashboard's pipeline selector; seven slots on the Models
  page (`reunion.*`, suggestions extrapolated from the existing report).
- (server) Classification by meaning: the classifier model sees the new
  pipeline, a description of Maintenance limited to code upkeep, and a rule
  (never Maintenance nor Rédaction for a meeting's files) — no keyword rule.
- (android) « Réunion » in the composer's pipeline selector (0.12.0, code 22).

### Fixed

- (server) A step artefact made of the « nothing to do » marker alone
  (`RIEN_A_NETTOYER`, 15 characters) was refused as « absent ou vide » (minimum
  of 20 characters), although the prompt asks to write exactly that: the
  Maintenance « dette » step of run p-20261016T132118-ddfd3b was refused twice
  for it. The marker alone is now a valid artefact.

## [0.109.1] - 2026-10-16

### Fixed

- (server) `scripts/pipeline-onboard.mjs`: a partial plan (one project) no
  longer rewrites the onboarding report. Only the projects named in the plan
  are evaluated; `logs/pipeline-onboarding.json` is merged (every other line is
  kept, a never-evaluated project reads « pas encore évalué ») and the table of
  `logs/pipeline-onboarding.md` is updated in place (row upserted, project
  removed from a grouped row, rest untouched). `--apply` keeps the existing
  `enforcement.generalSince` instead of resetting the follow-up counters.
- (server) `stackOf()` recognises Python projects run with `unittest` (and
  `python … -m`, `py -m`, tox, nox): their `testGlobs` are Python ones
  (including unittest's default `test*.py`), no longer Node's.

### Added

- (server) Every new musician is in service in the mandatory pipelines from
  its creation (user request of 2026-10-16: « Ajoutes [projet] dans les services
  pipeline. Tout nouveau musicien est sensé en être »). `new-project.mjs` now
  calls `serviceNewProject` (`scripts/pipeline-onboard.mjs`): in a folder it
  just created, `git init` plus a `.gitignore` (`TODO_LIST.md`,
  `node_modules/`, `logs/`); when the project declares no test command and has
  no other stack, a minimal Node suite (`package.json` with `"test": "node
  --test"` at the CHANGELOG version, `tests/smoke.test.mjs`); a commit of what
  this run created, and only that; the suite is really run and must be green;
  then `.orchestrateur/pipeline.json` is committed (phase 7 onboarding) and the
  project is added to `model-routing.json` → `enforcement.projects` (the rest
  of the enforcement is kept). Re-running is idempotent (« déjà en service »);
  the chef and its slots are left to the Routage pipeline.

### Changed

- (server) When the project cannot be put in service (existing folder without
  git, another stack without a declared test command, red suite, dirty tree,
  turn running), `new-project.mjs` prints « ⚠ HORS SERVICE » with the reason
  and the remedy and exits with the new code **67**, instead of leaving the
  project out of service in silence. An existing folder is never `git init`-ed
  and nobody else's work is ever committed.
- (server) `pipeline-onboard.mjs` commits with the fallback identity
  `orchestrateur <orchestrateur@localhost>` when the repository has no git
  identity (same rule as item delivery).

### Fixed

- (server) New projects silently stayed out of the mandatory pipelines (as
  the recent one reported by the user). Cause: only the one-shot phase 7 batch (`pipeline-onboard.mjs --plan … --apply`,
  0.56.0) ever put projects in service; `new-project.mjs` created no git
  repository, no test suite, no `pipeline.json` and never touched the
  enforcement, so every project created afterwards stayed out of service.

## [0.108.0] - 2026-10-16

### Added

- (server) Chat attachments accept `.mkv` videos (user request of
  2026-10-16: « Acceptes les mkv et les fichiers jusqu'à 500Mo », after a
  ~260 MB meeting recording in `.mkv` was refused). `video/x-matroska` and
  its aliases (`video/matroska`, `video/mkv`, `application/x-matroska`) are
  stored as `.mkv`; the dashboard also recognises `.mkv` by its extension
  when the browser gives no type (common on Windows), and the file picker
  offers it. The Android app needed no change (it forwards the system MIME).
- (server) New shared module `public/attach-policy.js` (`AttachPolicy`,
  browser + Node): accepted types, size cap and the user-facing wording, used
  by both `/api/attach/image` and the composer.

### Changed

- (server) Attachment size cap raised from 100 MB to 500 MB end to end:
  composer check before upload, `Content-Length` refused up front, streamed
  byte count, and the HTTP server `requestTimeout` raised from Node's 5 min
  default to 1 h so a large upload over Tailscale is not cut.
- (server) Refusal messages are in French and state the 500 MB limit and the
  accepted formats (PNG/JPG/WEBP/GIF, MP4/WEBM/MOV/MKV); a 413 is now
  delivered before the socket is closed, and a refused partial file is
  removed once its handle is closed (Windows).

### Fixed

- (server) Pasted media now goes through the same type/size check as picked
  or dropped files.

Restart required (server route and limits).

## [0.107.0] - 2026-10-16

### Added

- (server) Clickable identifiers explained by an overlay (user request of
  2026-10-16: every reference to an identifier must be a link that opens an
  overlay describing it). New `public/id-links.js` (+ `id-links.css`): every
  model text rendered through `mdToHtml` (chef thread, musician panels,
  result cards, journal, release and request panels) gets its identifiers
  turned into links — explicit marks `[[value]]` / `[[kind:value]]`, plus
  the known formats: TODO item `t-xxxxxx`, pipeline run `p-…`, queue entry
  `q-…`, version `vX.Y.Z`, file path (with `:line`), exact case of the page
  Models, commit / Routage task (hex with a letter), project names (everyday
  words such as « veille » only when marked). Never inside `<a>` or `<pre>`.
  A click opens `#idref-overlay` (kind, title, state, project, date, summary,
  fields, useful links: TODO item, musician panel, Git / Release / Requests
  tabs, page Models); « Identifiant inconnu » with a plain explanation when
  nothing matches; ✕, Escape (only this overlay) or a click outside closes it.
- (server) `GET /api/identify?id=&kind=&project=` and
  `GET /api/identify/vocab` (`scripts/id-resolve.mjs`), read-only, from the
  real data: TODO_LIST.md of each project, `logs/runs/<run>/run.json`,
  `logs/queue/`, `logs/routage-pending.json`, `git log -1` in the config.json
  repositories, CHANGELOG.md, config.json, `stat` of a file inside a project
  folder (never its content, never outside the projects), cases and models of
  the page Models.
- (server) `dispatch.mjs` adds an « IDENTIFIANTS » instruction to every turn
  whose text reaches the reader (musicians, chef, the Routage « Rapporter »
  and Discussion « Répondre » steps): mark each identifier with `[[…]]`,
  never inside JSON, code, commands, commit messages or machine-read values.

### Changed

- (server) Speech (`tts.js`) and journal summaries (`turn-core.js`) drop the
  `[[ ]]` marks; `report-check.mjs` writes its title / control note after a
  mark instead of inside it. Server restart needed for the routes and the
  journal summaries.

## [0.106.0] - 2026-10-16

### Added

- (server) Non-regression **by perimeter** before a production jump (user
  request of 2026-10-15: the full run takes about 20 minutes). New versioned
  map `scripts/regression-perimeters.json`: 8 isolated perimeters (tooling,
  server, shared state rules, web client, dispatch / queue / lanes,
  pipelines, chef routing, panel data), each with its files, its suites, its
  HTTP / browser stages and the `uses` edges its suites need; categories
  `transverse` (→ full run), `noTests` (docs) and `outOfScope` (Android).
  New `scripts/regression-perimeters.mjs`: `selectPerimeters`,
  `perimeterPlan` (git diff between the production commit and a tag or the
  working tree), `checkMap`, CLI `select` / `check [--suggest]`.
- (server) `node scripts/regression.mjs --ref vX.Y.Z --perimeters --prod
  <prod checkout>` (or `--since <ref>`, or on the working tree): prints the
  perimeters and suites kept and why, runs the base, those suites and the
  needed stages; report `mode: "perimeter"` with its base commit. Falls back
  to the full run for a transverse file, an unmapped file, `package.json`
  changed beyond its version, or `--full`.
- (server) Map check in the base of every run (`_test_regression_perimeters.mjs`,
  also added to the targeted base): fails on an unattached file or suite, a
  file in two perimeters, a missing stage, or a suite that executes code of a
  perimeter its entry does not declare — including through a script it
  launches (`dispatch.mjs`, `server.js`: their import closure counts,
  t-8dda3e). A perimeter run therefore never selects less than the targeted
  run.

### Changed

- (server) `prod-jump.mjs` and `delivery-gate.mjs prod-check` accept a green
  run by perimeter on the tag's tree when it starts from the production commit
  and contains every suite and stage of the selection recomputed from the
  tag's own map (`prodPlan`, `findProdReport`, `reportCoversPlan`); a full
  run is still accepted, targeted and partial runs are still refused. The
  plan's in-production regression becomes `--perimeters --since
  prod-before-vX.Y.Z`. Procedure in `docs/DEV-PROD.md`.

## [0.105.0] - 2026-10-16

### Added

- (server) Model answers in HTML are rendered as HTML by the web client
  (chef thread, musician panels, result cards, activity journal, pipeline
  reports). New `public/html-render.js` (`HtmlRender`): `isHtml` tells an
  HTML fragment from legacy Markdown / plain text (inline code and fences
  ignored), `sanitize` re-serialises it through a strict allowlist (no
  script/style/iframe/svg/object/form, content dropped; no `on*`, `style` or
  `class` attribute except `language-*` on code; links limited to http(s),
  mailto, `/` and `#`, judged after entity decoding and control-character
  removal, opened with `rel="noopener noreferrer"`; every tag closed, stray
  closing tags ignored so a fragment never leaves its bubble), `toPlain` gives
  Markdown-like text. `mdToHtml` routes HTML to the sanitizer and keeps the
  Markdown path for everything else; user prompts are never read as HTML.
- (server) Text-to-speech and journal one-line summaries read HTML answers
  without their tags (`turn-core.js` also strips tags on the server side, after
  a restart).
- (server) Styles for the HTML tags the Markdown path never produced
  (h4–h6, blockquote, details, dl, kbd, mark).
- (server) Regression: suite `_test_html_output.mjs` (detection, rendering,
  20 injection cases refused, legacy Markdown unchanged, TTS, summaries) and
  browser check `html-output`.

## [0.104.1] - 2026-10-15

### Fixed

- (server) Two stale suites of the full regression since the `maxParallel`
  default became 2 (0.103.0): `_test_turn_logs.mjs` §3 (turn lock) and
  `_test_routage_new_session.mjs` (busy musician's queue entry with
  `newSession`) test the 0.67.0 serial path; their fixture projects P and R
  now set `maxParallel: 1` explicitly. No server code change. Rollback tag:
  `pre-stale-tests-fix-v0.104.0`.

## [0.104.0] - 2026-10-15

### Changed

- (server) Lanes: only the dev instance goes first (user decision: « il ne
  faudra passer d'abord que orchestrateur-dev, on ne passera orchestrateur
  qu'a la maj suivante »). A project designated by another entry's `devOf`
  (the production orchestrator) defaults to `maxParallel = 1` — the 0.67.0
  path: turn lock, queue, no lane — unless its own entry sets `maxParallel`;
  `defaults.maxParallel` does not reach it. The dev instance and every other
  project keep the default 2. `lanesStatus` (`GET /api/lanes/:projet`,
  `lanes.mjs status`) gives `maxParallelSource` and the reason
  (`maxParallelInfo`, flag `DEV_PILOT_FIRST`, lifted at the next update).
  Requirement test `_test_dev_pilot_first.mjs` (serial suite). Rollback:
  `git revert` to the tag `pre-dev-pilot-first-v0.103.0`.

## [0.103.0] - 2026-10-15

### Changed

- (server) Lanes: the default `maxParallel` is now **2** (user decision Q1:
  « Q1: defaut a 2, et on monitore pour verifier si on peut passer a 3 »).
  A project without `maxParallel` (and no `defaults.maxParallel`) can run two
  tasks at once, each in its own lane; the hard cap stays 4 and every
  exception rule (no git, direct dialogue, pipeline, port…) still keeps a task
  serial with its justification. `maxParallel: 1` (project or `defaults`) keeps
  the 0.67.0 path. Takes effect for the fleet only once the production
  orchestrator jumps to this version. Monitoring 2 → 3 is a separate TODO.
  Requirement test `_test_maxparallel_default.mjs`; `_test_lane_rules.mjs`,
  `_test_parallel_lanes.mjs` (project S now sets `maxParallel: 1` explicitly)
  and HTTP `lanes-api` follow the new default. Rollback: `defaults.maxParallel:
  1` in config.json (no restart), or `git revert` to the tag
  `pre-maxparallel-default-2-v0.102.0`.

## [0.102.0] - 2026-10-15

### Added

- (server) Lanes: the version/CHANGELOG rule validated by the user (Q4:
  « Question 4 : ok, je valide tout ») is enforced by the integrator. A lane
  task's direct edit of the version or the CHANGELOG is turned into a
  `changelog.d/` fragment when it is a plain addition (new top entry, or
  lines under `[Unreleased]`), before the integration branch is merged, so it
  never conflicts; any other CHANGELOG edit pauses the integration
  (`lane-version-edited`), an invalid `bump:` too (`lane-fragment-invalid`);
  a task without fragment gets a generated patch fragment, so each task stays
  one release numbered in integration order. Event `system/lane_version_rule`.
- (server) Lanes: `lanes.releaseCheck` of `.orchestrateur/pipeline.json` runs
  on the staged release tree before the release commit (red ⇒ pause
  `release-check`); `lanes.dir` places a project's lanes outside the
  orchestrator root (relative, outside the repository).
- (server) Pilot of same-musician parallelism = orchestrateur-dev (user
  decision Q5: « Non, orchestrateur-dev, a nous de faire en sorte qu'il ne se
  trompe pas »): `.orchestrateur/pipeline.json` keeps its lanes in
  `../orchestrateur-dev-lanes` (never under the production root), provisions
  `config.json`, `.orchestrateur-instance.json`, `.token`, `node_modules`, and
  runs the targeted regression before every lane release. Conditions before
  enabling it: design §9. Requirement test `_test_lane_changelog_rule.mjs`.

### Changed

- (server) Lanes: the integrator's release commit runs the project's git
  hooks (this repository's delivery gate) instead of `--no-verify`; a refusal
  pauses the integration (`release-commit`) and leaves the main checkout
  untouched.

## [0.101.1] - 2026-10-15

### Changed

- (server) Lanes: a finished task's branch is kept one week, then deleted
  (user decision Q2: « On peut eliminer les branches de taches une fois
  terminees, apres 1 semaine. »). It was deleted right after integration.
  No tag. Registry `logs/lanes/<p>/retained-branches.json` (`retainBranch`,
  `pruneRetainedBranches` in `scripts/lanes.mjs`); a branch is deleted only
  after 7 days and only if its tip did not move; paused integrations keep
  their branch. Pruning at each lane task start (`system/lane_branches_pruned`
  in the musician's log), hourly server sweep (restart needed), and
  `node scripts/lanes.mjs prune <p> [--dry-run]`; `retainedBranches` in
  `lanes.mjs status` and `GET /api/lanes/:project`.
- (server) Integration stays a merge, never a squash (user decision Q3:
  « Fusion par merge »), now checked by the requirement test.
- Design `docs/PLAN-parallel-tasks-same-musician.md`: Q2 and Q3 recorded as
  decided (§6, §8); Q1, Q4, Q5 still open.

## [0.101.0] - 2026-10-15

### Added

- (server) Parallel tasks of the SAME musician, each in its own git worktree
  (user request 2026-10-15: « Il faut que ce soit assez fin (d'ou la question
  sur git) pour que les taches d'un meme musicien puissent s'activer en
  parallele. Sauf pour certains cas particuliers sont detectes, ils doivent
  alors etre justifies et documentes. »). Lot 1 of
  `docs/PLAN-parallel-tasks-same-musician.md` (§7 lists what is in and out).
  Opt-in: `maxParallel` in a project entry of config.json (or `defaults`),
  default 1 = the 0.67.0 behaviour, hard cap 4.
  - `scripts/lanes.mjs`: lanes. Lane 0 is the musician's checkout with
    today's files; lanes ≥ 1 are persistent worktrees under `lanes/<p>/<k>`
    (gitignored), files under `logs/lanes/<p>/<k>.*` (log, session, pid,
    turn lock, task). One branch `lane/<k>/<task>` per task, workspace trust,
    provisioning of ignored local files, crash recovery. At the end of the
    task: integration into the main checkout's branch (merge, version
    assigned from the task's `changelog.d/` fragment, fast-forward, never
    pushed). A conflict, a failed turn or a blocked fast-forward pauses the
    integration: branch kept, diff archived, chef notified, nothing
    overwritten. A question keeps the lane; the answer (`--lane k`,
    `[CHEF_ANSWER]`, `--meme-tache`) resumes it. CLI `status` / `release`.
  - `scripts/lane-rules.mjs`: every case where parallelism is impossible or
    dangerous is a rule with an id, a scope and a justification documented
    in §3 of the design document: `no-git`, `git-unsupported`, `same-task`,
    `lane0-direct`, `pipeline-engine`, `dual-mode`, `main-dirty`,
    `machine-state`, `migration`, `port`, `orchestrator-self`, `adb-device`,
    `database` (active), `gradle-heavy`, `deps-shared`, `outside-repo`
    (planned). Detected by code on facts or declared by the Routage
    (`--ressources`, closed list), never by keywords.
  - `dispatch.mjs`: one lock per lane, a lock for tasks that must run alone,
    resource locks. A retained task writes `system/lane_exclusive` (rule,
    scope, plain reason, link to the documentation) in the musician's log and
    falls back to the queue with that justification (`exclusive`), or waits.
  - Server: queue entries carry `lane`, `ressources`, `exclusive` (shown in
    the queue row and detail, « ⛓ En série »); an entry retained by a rule is
    queued even when lane 0 is free; the drain passes `--lane` /
    `--ressources`; `GET /api/lanes/:project` (read-only).
  - Activity journal: one entry per lane task (outcome, version, paused
    integration), « ⛓ En série — reason (rule) » on a retained turn.
    `turn-core.js` is loaded by the server at boot: restart needed for the
    served journal.
  - Tests: `_test_parallel_lanes.mjs` (real dispatch, fake claude: three
    concurrent turns in three folders, exception back to the queue with its
    justification, no-git, maxParallel = 1 unchanged, question/answer,
    conflict, crash recovery, journal), `_test_lane_rules.mjs` (detectors,
    registry ↔ documentation), HTTP `lanes-queue`, `lanes-api`.

## [0.100.3] - 2026-10-15

### Fixed

- (server) A musician's end-of-turn report now reaches the chef whole (TODO
  t-a7f8ca, « pourquoi certains comptes rendus sont coupes ? »). The
  `musician_done` notification and the chef's wake prompt carried only
  `summarizeResult`, a card line: the LAST paragraph of the result, cut at
  280 characters. Every earlier paragraph (typically the number of tests
  passed) was dropped, and the Routage's conversation excerpt then showed
  the chef « résultat : … ⚠ [résumé coupé : 274 caractères sur 1031 …] ».
  New module `scripts/turn-report.mjs`: `summarizeResult` (unchanged card
  line) and `fullReport` (the whole result, cut only beyond 8,000 characters
  and then with an explicit notice naming the musician's log). Every
  turn-end notification (done, question, failure) gets an additive `report`
  field, read by `conversationExcerpt` (`notificationReportText`); every wake
  item carries `report`, used as its body (`wakeItemBody`). Older
  notifications and wake items without it are read as before. The size
  limits of context excerpts (« tronqué par l'orchestrateur ») are a
  separate, unchanged mechanism. Needs a server restart. Tests:
  `_test_turn_report.mjs`, HTTP `report-full`.

## [0.100.2] - 2026-10-15

### Fixed

- (server) A Routage hand-off to the chef that is refused or fails (non-zero
  exit of `dispatch.mjs --chef-handoff`, unreadable `handoff.json`, launch
  error) is now posted to the chef's thread, not only to
  `logs/chef-actions.log`: `chef-action-deferred.mjs` appends one
  `notification/musician_done` card (`outcome: failed`, additive
  `handoff {ref, run, tasks, code, why}`) naming the reference
  (`<run>#<task>`), the title of each task handed back, the exit code and
  the reason (the `[dispatch] …` refusal line). The journal keeps its
  « exited with N: <reason> » line (reason first, full output on a separate
  « output: » line), still read by the Requests tab, which shows the task as
  failed with that reason. Two tasks were lost silently this way on
  2026-10-14. Test: `_test_chef_handoff_failed.mjs`.

## [0.100.1] - 2026-10-15

### Fixed

- (server) A Routage hand-off to the chef (`--chef-handoff`, 0.88.0) was
  refused in production: `chef-action-deferred.mjs` inherits the chef turn's
  env, `DISPATCH_SLOT` included, so `dispatch.mjs` took it for a chef speaking
  to the chef and stopped it at the P0-B guard (exit 65, « délégation chef →
  chef non disponible ») before checking `ORCH_HANDOFF_TOKEN`. Two hand-offs
  were lost on 2026-10-14. User decision « 1. oui / 2. A » (TODO t-dd3d21):
  - the token is verified before the P0-B guard (`verifyHandoff`, constant
    time); only `--chef-handoff` with a token signed for THAT reference passes.
    No token, a wrong token, a token for another reference, or an ordinary
    chef → chef call: still 65;
  - the hand-off turn has its own session, `logs/runs/<run>/handoff.session`:
    it never resumes `logs/chef.session` (a pool slot may be running a turn on
    it) nor replaces it;
  - it consumes no pool ticket: the inherited slot/ticket are not stamped on
    its `user_prompt`.
  - Test: `scripts/_test_chef_handoff_slot.mjs`, with `DISPATCH_SLOT` kept as
    in production, end to end from a pool-assigned Routage turn.

## [0.100.0] - 2026-10-14

### Added

- (server) « 🧭 Requêtes » tab of the side panel: each request to the chef, how
  the Routage split it into atomic tasks, and the state of every task now, even
  detached ones — user request « Je parle de voir comment une requete
  utilisateur a ete decoupee en taches atomiques, et voir le progres de ces
  taches, meme detachees. On avait fait le contstat qu'elles n'etaient pas
  visible actuellement » (2026-10-14).
  - New module `scripts/request-map.mjs` (`listRequests`, `buildRequest`,
    `findTurn`, `pipelineRunState`), read-only, no model. A request is a
    Routage run (`logs/runs/<run>/run.json`, wake-ups excluded); each task is
    followed to where it is now: its turn in the musician's log (whole-text
    fingerprint after the launch offset, phantom results ignored, a turn
    without result followed by another turn = interrupted), its queue entry,
    `routage-pending.json`, a pipeline run (progress from `plan`/`index`), the
    chef's hand-back turn or its refusal in `logs/chef-actions.log`, or what
    the Routage recorded (question, gap, duplicate, chef action).
  - Detached tasks: `releaseReady` now appends each release to
    `logs/routage-released.ndjson` (run, task number, log offset, fingerprint),
    so a task launched after the chef's turn is still followed.
  - Routes `GET /api/requests[?n=]` and `GET /api/requests/:run` (no write
    route). Panel `public/requests-panel.js`, pill `#btn-requests`: one map per
    request — a column per dependency level, a line to the awaited task, one
    colour per state, pipeline progress bar, « détachée » mark; requests
    without tasks and relays hidden unless « tout afficher »; click a task or
    the request for its full detail (`#requests-overlay`); refreshed every
    10 s; stacked columns with « après n° k » on a phone. Dashboard only (the
    Android app is not changed).

## [0.99.0] - 2026-10-14

### Changed

- (server) Each model request carries the context its task needs, not the
  history of every other development — user request « Il faut qu'on mette en
  place une gestion plus fine des contextes : a chaque requete, il faut que
  soit fait un travail sur le context necessaire et minimal a envoyer a chaque
  requete vers un model » (TODO t-182fa2), with the precision « […] pas
  fiorcement l'historique, par exemple, de tous les developpements
  differents. Sauf peut-etre si ces developpements font parti de la meme
  tache initiale » (2026-10-14). New module `scripts/context-policy.mjs`.
  - Ordinary musician turn (`dispatch.mjs`, `sessionDecision`): the session is
    resumed only when the request continues the session's task — answer to the
    musician's own question (state `input`, `[CHEF_ANSWER]`), task marked
    `meme_tache` by the Routage, direct dialogue with the user (no source), or
    `--resume-session`. Any other request (new task from the chef, the queue…)
    starts a fresh session; the old one is archived as
    `.session.bak-<stamp>`, never deleted. The chef, slots, pipeline steps,
    dual branches and codex are unchanged.
  - A continuation whose last request exceeded `ORCH_CONTEXT_MAX_TOKENS`
    (150 000 by default, measured on the last assistant `usage`) starts fresh
    with the current task regenerated from the log (`taskBrief`: last three
    requests and answers, cuts announced). The thread shows the request only.
  - Trace: `user_prompt.context {resume, reason, regenerated?}` and
    `archivedSession`.
  - Pipelines: step sessions per item for 4a/4b/4c, per reviewed group for the
    review, and a session of its own for Livrer (`stepSessionGroup`); steps of
    the Development and Discussion pipelines only get the rules they can use
    (`stepRules`), other pipelines keep them all.
  - Routage: the Decomposer may mark a task `"meme_tache": true` (boolean,
    exclusive with `session_neuve`); `launchTask` passes `--meme-tache`, and
    the server queue carries `sameTask` / `resumeSession` to the drain.
  - Covers the chef's paused request « Vide les contextes trop long, et
    regenere un contexte necessaire a la tache courante » for musicians.

## [0.98.0] - 2026-10-14

### Changed

- (server) Release tab: items grouped by release, each release opens a detail
  window — user request « Dans RELEASE, les items doivent etre regroupes par
  release, et chaque release est clickable et ouvrir une fenetre qui montre
  les details de chaque items » (2026-10-14).
  - `groupByRelease` (`scripts/release-notes.mjs`), returned as `groups` by
    `GET /api/release/:project`: first « ⏳ En cours » (the `[Unreleased]`
    bullets and the TODO items in progress — not in any version yet), then one
    group per ready version, newest first, each with its date, sections and
    items (each keeping its index in the flat list).
  - The tab draws one block per release; its header is a button (click,
    Enter, Space) that opens `#release-overlay` (modal dialog): title, state,
    date, sections, and every item in full — its section, its whole text with
    sub-bullets (Markdown), and for a TODO item its id and date. Escape (the
    side panel stays open), ✕ or a click outside close it; full screen on
    mobile; kept in step with the 30 s refresh. An older server without
    `groups` is grouped in the browser the same way.
  - The release note, Copy and Download `.md` are unchanged.
  - Tests: `scripts/_test_release_groups.mjs`, browser `release-groups`.

## [0.97.0] - 2026-10-14

### Added

- (server) A growing list that leads to the release note — user request « Je
  dois voir comme TODO ou GIT, une liste qui augmente au fur et a mesure et
  qui conduira a la release note en fonction de ce qui est pret » (2026-10-14),
  with the user's choices « 1. changelog / 2. je ne comprends pas,
  l'orchestrateur est sensé connaître sa propre version / 3. langue du
  changelog ».
  - Side panel tab « 📰 Release » (`public/release-panel.js`, pill
    `#btn-release`), next to TODO and Git: per musician, « ⏳ en cours » (the
    `[Unreleased]` bullets of its CHANGELOG and its TODO items in progress)
    and « ✓ prêt » (every CHANGELOG version newer than its last release),
    re-read every 30 s while open, so the list grows as work is delivered.
  - The release note is built from the ready part only, merged by Keep a
    Changelog section (Added, Changed, Deprecated, Removed, Fixed, Security),
    each item verbatim with its version — the CHANGELOG's words, no
    translation, no model. Copy and Download `.md`.
  - The last release is found automatically, never marked by hand
    (`lastRelease` of `scripts/release-notes.mjs`): the orchestrator's own
    checkout → the version the running server knows; a dev instance
    (`devOf`) → the last release of the project it develops (for
    orchestrateur-dev: the production version); any other project → its latest
    `v*` git tag; none → no release yet, every version counts as ready (said in
    the tab). « Ready » = what stands above the released entry in the file,
    which also covers non X.Y.Z headings.
  - Read-only routes `GET /api/release` and `GET /api/release/:project`
    (config.json projects only; `git describe` is the only git command).
  - Tests: `scripts/_test_release_list.mjs`, HTTP `release-list`, browser
    `release-panel`.

## [0.96.0] - 2026-10-14

### Added

- (server) Discuss a TODO item with the chef, without launching it — user
  request « Orchestrateur-dev: liste des todo, on devrait pouvoir envoyer au
  chef, pas pour lancer mais en discuter, si j'ai besoin de reponse. »
  (2026-10-14).
  - TODO panel: « 💬 Discuter avec le chef… » in each item's overlay, next to
    the unchanged « Envoyer au chef… ». After a confirmation showing the exact
    message, it goes into the chef's composer (context « 💬 Discussion (rien
    ne sera lancé) »): the explicit prefix `/chef-discussion`, the whole item,
    its notes, and a line for the user's question. It leaves when the user
    sends it, through the usual channel.
  - `dispatch.mjs` (`scripts/chef-discussion.mjs`): a USER message to the
    chef starting with `/chef-discussion` runs the chef's Routage in its new
    `discussion` mode — Lire → Discuter → Rapporter — even when the chef is
    not routed. That mode has no Decomposer, Classifier, Affecter, Dispatcher
    nor Relancer step: nothing can be dispatched, by construction (and a step
    turn refuses any `dispatch.mjs`). The answer lands in the chef's thread.
    The prefix is checked before the « TODO: » capture, so a quoted
    « TODO: » line is never captured. Messages without it are unchanged.
  - Catalog: step `discuter` (judge, slot `routage.rapporter`, artefact
    `discussion.md`, sections « Réponse » and « À décider »).
  - Tests: `scripts/_test_todo_discuss_chef.mjs` (real chef turns, routed or
    not: discussion mode, answer in the thread, no dispatch.json, no musician
    turn, no queue, no waiting task; without the prefix the usual Routage still
    dispatches), browser `todo-discuss-chef`.

## [0.95.0] - 2026-10-14

### Added

- (server) The chef's Routage passes `--new-session` to `dispatch.mjs` for a
  task that asks for a fresh session — user request « demande à
  orchestrateur-dev de faire passer --new-session par le Routage. »
  (2026-10-14), after a relaunch asked « in a fresh session » went out with
  « --new-session » copied into the task's text only: the queue entry did not
  carry « SESSION NEUVE » and the musician's session was not archived.
  - Decomposer: a task may carry `"session_neuve": true` — when the user asks
    for a fresh session, or when the musician's session has grown too long.
    Its instructions say so, and that writing « --new-session » in the demand
    has no effect. `validateUnitTasks` refuses a non-boolean value and the
    combination with `reprise`; `renvoi_chef` excludes it too.
  - The field follows the task (`sessionNeuve`: classification, Affecter
    table « — session neuve », `dispatch.json`, waiting entries of
    `logs/routage-pending.json`), and `launchTask` (`routage-pending.mjs`)
    adds `--new-session` to the `dispatch.mjs` call: ordinary, off-pipeline
    and later-released tasks alike. A busy musician's task is queued with
    `newSession` (shown « SESSION NEUVE »); `dispatch.mjs` still ignores the
    flag with codex and notes it inside a pipeline run.
  - Test: `scripts/_test_routage_new_session.mjs` (a real chef Routage turn:
    free musician → fresh session and archived sidecar; busy musician →
    queued with newSession; task without the field → session resumed).

## [0.94.0] - 2026-10-14

### Added

- (server) A test run gone stale is stopped at once, not awaited — user
  request « Je ne comprends pas, si un test est detecte comme inutile, on
  aurait pu l'arreter pour ne pas perdre de temps et commencer l'autre ? Si
  oui, il faut en faire une regle » (2026-10-14), after a targeted run was
  left to finish on content changed since its start.
  - `scripts/regression.mjs` (working tree only, not `--ref` / `--dir`):
    the tested content (git tree, `worktreeTree`) is taken at the START and
    sampled every 15 s (`ORCH_REGRESS_STALE_MS`). A change confirmed on two
    consecutive samples (a file written and removed within one interval, like
    a callback file, never counts) stops the run at once: it kills only the
    suites IT started (`liveSuites` of `suite-runner.mjs`, process tree) and
    its own sandbox instance, prints the changed files and « relancez-la sur
    le contenu final », writes a report marked `stale` and exits with code 3.
    A last sample at the end catches a change in the final interval.
    `--no-stale-stop` disables the watch. New module `scripts/stale-run.mjs`.
  - The report's `tree` is now the tree the run STARTED on (it was taken at
    the end, so a run could be recorded against content it never tested).
  - The delivery gate (`checkReport`) refuses a `stale` report.
  - Musicians' prompt (`staleTestRule`, `dispatch.mjs`, ordinary and
    pipeline step turns, not the chef): stop a test you started yourself as
    soon as you change the content it tests, relaunch it on the final content;
    never stop a server, a shared process or another musician's turn. Rule
    n° 7 of the new-project template. The pipeline engine itself runs its
    checks after the step's turn has ended, so its 4a/4b/4c/Review checks can
    never go stale while they run.
  - Test: `scripts/_test_stale_run.mjs` (serial suite: the real
    regression.mjs on a private repository).

## [0.93.0] - 2026-10-14

### Fixed

- (server) A musician's report reaching the chef is never cut silently —
  user request « c'est problematique. S'il n'y a pas de taches existantes qui
  investigue et corrige ce probleme, il faut en creer une » (2026-10-14).
  - Cause (evidence in the production chef log): the report of the musician
    orchestrateur arrived WHOLE in the chef's log (3,207 characters, notify),
    but `conversationExcerpt` — the conversation.md given to every Routage
    step — cut each message at 2,000 characters, so the chef saw it end at
    « | 26cf9ce7 | orchestrateur-dev | attend » with no « after » list; its
    30,000-character window also cut the oldest kept message in the middle.
    Neither cut was stated. The wake summary (280 characters) and the chef's
    context (questions at 400, last reply at 6,000, waiting tasks at 200,
    paused runs at 160) cut silently too.
  - `conversationExcerpt`: per-message limit raised to 8,000; a longer
    message ends with « ⚠ [tronqué par l'orchestrateur : N caractères affichés
    sur M — texte complet : …] » and its whole text is written next to the
    excerpt (`<run>/conversation/message-NN.md`, to read with Read), else
    the log file and line are given; the window drops whole older messages
    and says how many.
  - `clipText` (engine) used for every cut of the chef's context
    (contexte.md): last reply, questions asked, musicians' pending questions,
    parked requests, waiting tasks, paused runs — each with where the whole
    text is.
  - `summarizeResult` (server.js, wake): a cut summary says so and where the
    whole report is. Needs a server restart.

- (server) The musician pane re-reads its queue every time it opens: it
  only reloaded when the queue length changed, so a pane reopened after one
  entry left and another came showed a stale list (seen as an intermittent KO
  of the browser check `queue-drag`).

### Security

- (server) `conversationExcerpt` labelled every message sent to the chef by
  a musician (notify) as « **utilisateur** ». The off-pipeline authorization
  check (`userSaid`, 0.71.2) trusts only « **utilisateur** » lines, so a
  musician's text could have been taken for the user's own words. Such
  messages are now labelled « **message de <musicien>** ».
- Test: `scripts/_test_report_truncation.mjs`.

## [0.92.0] - 2026-10-14

### Added

- (server) The code checks every id written in the chef's Routage report —
  task 4/4 of the mechanism validated after the chef named a waiting task from
  memory by the wrong id on 2026-10-13 (5383dd61 instead of 75627914), the
  mistake repeated from answer to answer (user answer, verbatim: « Lances les
  taches »; relaunched on 2026-10-14: « Relances les taches necessaires »).
  - `scripts/report-check.mjs` (`checkReportIds`), applied to the report
    (request and wake-up modes) before it is sent, annotating it in place,
    never removing anything:
    - a waiting Routage task id (8 hex characters) known to the registry gets
      its official title when the report does not show it;
    - an unknown one (mixing digits and letters, not after « commit »/« sha »)
      is flagged « ⚠ [contrôle : identifiant absent du registre…] »;
    - an id followed by a label (« … », "…", (…), « — … ») that matches
      ANOTHER entry's title or `rattache` and not its own is flagged as
      contradictory, naming the right id and both titles;
    - unknown queue ids (`q-…`) and pipeline runs (`p-…`) are flagged.
    A closing line sums up the points to check; `system/report_check`
    records every finding.
  - Method rule `ID_METHOD_RULE` (`pipeline-catalog.mjs`) added to the
    instructions of Lire, Comprendre, Découper, Callback and Rapporter: never
    name a waiting task by its id without re-reading its entry in the same
    turn, always write « identifiant « titre » ».
  - Fake claude: `FAKE_PIPE_REPORT` (imposed text of the Routage report).
  - Test: `scripts/_test_report_check.mjs` (known id titled, unknown id
    flagged, the 2026-10-13 sentence « 5383dd61 « glisser-déposer » » caught
    as contradictory, end to end on a real chef turn).

## [0.91.0] - 2026-10-14

### Added

- (server) Waiting Routage tasks that share their start show what sets them
  apart — task 3/4 of the mechanism validated after the chef confused two
  waiting tasks on 2026-10-13 (user answer, verbatim: « Lances les taches »;
  relaunched on 2026-10-14: « Relances les taches necessaires »). The two
  tasks differed only after ~400 characters while every display cut them near
  the 140th, and their `rattache` was shown nowhere.
  - `distinctExcerpts` (`scripts/routage-pending.mjs`): for each entry
    whose displayed start is shared by another, the excerpt (up to 220
    characters, from a word boundary) starting where it parts from its
    closest twin, the common length and the twins' ids.
  - `routage-pending.mjs list`: for such entries, « ce qui la distingue :
    … » and « même début sur N caractères que <ids> » instead of the common
    start; « rattachée à : … » for every entry that has one. `--json`
    carries `distinct` {excerpt, commonLength, commonWith}.
  - The chef's context (« Tâches déjà décidées, en attente d'une autre »)
    shows the same, plus the `rattache`.
  - Display only: `logs/routage-pending.json` is never rewritten.
  - Test: `scripts/_test_routage_distinct.mjs` (the 2026-10-13 shape).

## [0.90.0] - 2026-10-14

### Added

- (server) Ambiguous Routage tasks are refused at the Decomposer — task 2/4 of
  the mechanism validated after the chef confused two waiting tasks of the
  same request on 2026-10-13 (user answer, verbatim: « Lances les taches »;
  relaunched on 2026-10-14: « Relances les taches necessaires »).
  - `ambiguityProblem` (`scripts/routage-pending.mjs`), called by
    `validateUnitTasks`: within one run, two tasks with the same title
    (case, spacing and accents ignored) or the same displayed start of text
    (`displayedHead`, the first `DISPLAY_HEAD` = 140 characters shown by
    `routage-pending.mjs list`; the chef's context shows more) are refused.
    The reason names every conflicting pair (« tâches 1 et 3 : même titre… »)
    and says how to fix it: a distinct title, and a request that starts with
    what sets it apart.
  - `routage-pending.mjs list` uses the same `displayedHead`.
  - Decomposer instructions updated accordingly.
  - Test: `scripts/_test_routage_ambiguous.mjs` (the 2026-10-13 shape is
    refused end to end, nothing dispatched or queued; distinct titles and
    starts go through). `_test_routage_dedupe.mjs` (section 5) and
    `_test_routage_titles.mjs` (section 3) decomposed two tasks with the
    same opening in one run, now refused by design: their tasks start with
    what sets them apart; the full-text identity they check is unchanged.

## [0.89.0] - 2026-10-14

### Added

- (server) A waiting entry of a musician's queue can be edited — the
  « tant qu'ils ne sont pas traités ils sont éditables » part of the user
  request « il faut pouvoir drag & drop les éléments de la file d'attente,
  […] Les éléments de la file d'attente doivent être clickable pour voir leurs
  détails, tant qu'ils ne sont pas traités ils sont éditables » (2026-10-13;
  detail in 0.80.0, drag and drop in 0.86.0).
  - `POST /api/queue/:project/:id {text}` (`sameOriginOnly`) replaces the
    request text of the entry in the server's in-memory queue, then rewrites
    `logs/queue/<project>.json` from it (never edited by hand). The other
    fields (model, pipeline, callback, session…) stay as they are. The entry
    records `editedAt` and `edits` (shown « Modifiée » in the detail).
  - No race with the drain: the drain removes the head synchronously when it
    launches it, so an edit lands before (the edited text runs) or gets
    **409** `alreadyStarted` after. Empty text: 400; over 100 000
    characters: 413; another origin: 403; unknown project: 404.
  - Dashboard: « Modifier la demande… » in the queue detail overlay
    (`Salle.registerQueueAction`): textarea prefilled with the whole text,
    Enregistrer or Ctrl+Enter, Annuler or Escape (the detail stays open). The
    textarea survives live refreshes. An entry that leaves the queue during the
    edit is shown as no longer editable: save disabled, the typed text kept for
    copying. A server not yet restarted (404) is said so.
  - The Android app only shows the queue length: nothing to edit there.
  - Tests: `scripts/_test_queue_edit.mjs` (private instance: the edited text
    is the one that runs; once started, the edit is refused; serial suite),
    HTTP `queue-edit`, browser `queue-edit`. The browser check
    `queue-item-detail` now expects « Modifier la demande… » in the action
    bar it used to expect empty.

## [0.88.0] - 2026-10-14

### Added

- (server) The Routage can hand a task back to the chef, who acts itself —
  user request « IL faut que le routage puisse renvoyer au chef pour qu'il
  agisse lui meme » (2026-10-14), after a « nettoyage des exécutions en
  pause » task was refused with « le chef ne se délègue pas de tâche » and the
  only fallback (`ne_pas_dispatcher`) ended in a question
  (p-20261014T044834-2601c2, p-20261014T070908-f73a62).
  - Decomposer: a task may carry `renvoi_chef: {raison}` (its project may
    then be the chef, or the project concerned); without it, a task for the
    chef is still refused. Refused combinations: no reason, `apres`,
    `impose`, `hors_pipeline`, `reprise`, `ne_pas_dispatcher`, and a
    task waiting (`apres`) for a handed-back task.
  - Classify: the classifier model must confirm it is chef work (`chef`);
    if it sees a project pipeline (code, git, build), the hand-off is refused
    and becomes a question — the chef never does project work. An allowlisted
    action still runs by the code; a chef action outside the allowlist
    (`chef: "autre"`) is now handed back instead of becoming a question.
  - Dispatcher: ONE chef turn for all handed-back tasks, launched detached by
    `chef-action-deferred.mjs --handoff` once the Routage turn has ended
    (never two chef turns on the same session), with the tasks and the rules
    in its prompt. It runs out of the Routage with `dispatch.mjs
    --chef-handoff <run>#<n,…>`, signed by an HMAC token
    (`ORCH_HANDOFF_TOKEN`, `handoffToken`/`verifyHandoff`); a missing or
    wrong token is refused (65), a musician target too (64).
  - Traced: `system/chef_handoff`, `dispatch.json.handoff`,
    `user_prompt.chefHandoff`, the Affecter table and a line of the
    Routage report written by the code. The health report does not count the
    hand-off turn as a bypass. A test root never starts a real chef turn
    without `ORCH_CHEF_HANDOFF_TEST=1`.
  - Decomposer instructions and JSON example describe `renvoi_chef`.
  - Test: `scripts/_test_chef_handoff.mjs`. `_test_no_dispatch_chef.mjs`
    section 5 now expects the hand-off instead of the question (behaviour
    changed by this request).

## [0.87.0] - 2026-10-14

### Added

- (server) Mandatory short title for every Routage task — task 1/4 of the
  mechanism validated by the user after the chef confused two waiting Routage
  tasks born from the same request (2026-10-13; their texts shared their first
  ~400 characters, every display cut them at ~140, and an 8-hex id says
  nothing), answer verbatim « Lances les taches ».
  - The Decomposer step must give each task a `titre` (3 to 60 characters);
    `validateUnitTasks` refuses a `taches.json` whose task has no title, an
    empty one, or one that is too short or too long, and names the task.
  - The title follows the task: classification, `dispatch.json` (launched
    and waiting tasks), the waiting entry in `logs/routage-pending.json`.
  - Shown as `id « titre »` wherever a waiting task is named:
    `routage-pending.mjs list` (`--json`: `titre`, `titreRepli`),
    `release` and `drop`, the context given to the chef's steps (« Tâches
    déjà décidées, en attente d'une autre »), the chef's Routage report
    (written by the code), `relance.json`, the stale-task wake-up and sweep
    of the server, `/api/version`'s `routagePending`, end-of-turn release
    messages of `dispatch.mjs`, and the duplicate report.
  - Entries queued before 0.87.0 get a fallback title derived from their
    `rattache` (else the start of their demand), marked « titre de repli »,
    computed at display time only: the stored entry and its demand are never
    rewritten.
  - Test: `scripts/_test_routage_titles.mjs`. The Routage suites now give
    their decomposed tasks a title.

## [0.86.0] - 2026-10-13

### Added

- (server) Drag and drop of a musician's queue — the drag-and-drop part of
  the user request « il faut pouvoir drag & drop les éléments de la file
  d'attente, et que celà ai un impacte sur l'ordre de traitement. […] »,
  confirmed in full mode (« Ok pour A pour le clicker deposer »). Not the
  TODO panel's drag and drop (0.83.0), and not the editing of queued tasks
  (in the user's TODO list).
  - In the musician's pane, queued tasks are reordered with the mouse
    (anywhere on the row, past a 6 px threshold), with a finger on the ⋮⋮
    grip (44 px on mobile, the pane still scrolls) or with Alt+↑ / Alt+↓ on
    a focused row. A drag never opens the detail; a simple click, Enter or
    Space still do; « Retirer » never starts a drag.
  - `POST /api/queue/:project/order {ids}` (same origin; project of
    config.json) reorders the queue the server holds in memory, then
    rewrites `logs/queue/<project>.json` from it (never edited by hand). The
    drain launches the head: the dropped order IS the order of execution.
  - Concurrent changes (`scripts/queue-order.mjs`, `reorderQueue`): a task
    launched or removed meanwhile is no longer in the queue, so it cannot be
    moved — its id is ignored and reported (`missing`); a task arrived
    meanwhile keeps its place after the posted ones (`appended`). No loss,
    no duplicate. The pane says « Ordre enregistré » or how many tasks had
    already left.
  - The Android app shows only the queue depth, not its tasks: unchanged.
  - `ORCH_QUEUE_SWEEP_MS` / `ORCH_QUEUE_STALL_MS` override the queue sweep
    timings, for the tests only (defaults unchanged: 30 s / 60 s).
- Tests: suite `_test_queue_order.mjs` (merge rule; then, on a private
  instance of the real server, three tasks queued behind a busy musician
  are reordered and run in the dropped order — serial suite), HTTP
  `queue-order` (memory and sidecar order, a task gone meanwhile, refusals
  403 / 404 / 400), browser `queue-drag` (drag, server order, Alt+↓, click
  still opens the detail, « Retirer » without drag, 44 px grip on mobile).

## [0.85.1] - 2026-10-13

### Changed

- (server) The 0.75.0 rule « the TODO panel sends nothing to the server » is
  lifted entirely, by the user's decision (2026-10-13, verbatim: « L'accord
  POST couvre toutes les requetes necessaires a cette fonctionalite.
  L'interdication peut donc finalement etre entierement levee. »).
  `_test_todo.mjs` no longer restricts what `todo-panel.js` may send: the
  allowlist of POST routes (notes, order, reject), the « no other sending
  channel » check, the « no write to /api/todo from the panel » check and the
  « no request from the panel » clause of the send-to-chef check are removed.
  Every other check stays: no write route on `/api/todo` itself, notes and
  order never written in a `TODO_LIST.md`, the reject route rewriting only the
  rejected line under the list's lock, checkboxes disabled, send-to-chef
  through a confirmation then the chef's composer. The decision is recorded
  in `docs/USER_REQUIREMENTS.md`, on the 0.75.0 line.

## [0.85.0] - 2026-10-13

### Added

- (server) TODO panel: rejecting an item — part 3/5 of the user request
  « chaque item doit être clickable […] Possibilité d'y ajouter des notes,
  et de rejetter l'item. […] », with the user's choice: « le rejet est
  marqué dans le TODO_LIST.md du musicien. Dans l'UI passe le dans la liste
  des "faits" mais barre, avec une marque « rejeté (date) par
  l'utilisateur » ».
  - The item overlay of an open item (to do or in progress) gets
    « Rejeter l'item… ». A confirmation says what will be written and
    where; Cancel or Escape leave everything as it was.
  - Confirmed: `POST /api/reject/todo/:project/:id` (same origin; project of
    config.json) rewrites only that line of the musician's `TODO_LIST.md`:
    `- [x] … → rejeté (YYYY-MM-DD HH:MM) par l'utilisateur <!-- id:… -->`
    (`rejectItem` of `scripts/todo-core.mjs`), under the list's lock (the one
    of `scripts/todo.mjs`, `withListLock`) with an atomic write. A legacy
    line gets its id written down, unchanged. An item already done or
    already rejected is refused (409); a locked list answers 423.
  - Read back by `parseTodo` as a closed item with `rejected: {at, by}`:
    the panel shows it among the done ones, struck through, with « ✕ rejeté
    (date) par l'utilisateur »; the overlay says « ✕ Rejeté » and the date,
    and no longer offers the action. `countTodo` gains `rejected`. If a
    musician reopens it with `todo.mjs`, the mark goes away.
- Tests: suite `_test_todo_reject.mjs` (line written, read back, refusals,
  wiring), HTTP `todo-reject` (one line changed in the real list, served
  with the done items, 409 / 403 / 404 without any write), browser
  `todo-item-reject` (confirmation, Escape and Cancel write nothing,
  rejected item among the done ones, struck, with its mark, written in the
  musician's list).

### Changed

- (server) `_test_todo.mjs` allows the panel's POST to `/api/reject/todo/`
  besides the notes and order routes (« L'accord POST couvre toutes les
  requetes necessaires a cette fonctionalite »), and checks that this route
  only rewrites the rejected line under the list's lock. The browser check
  `todo-item-overlay` now expects the bar of an open item to be exactly
  « Envoyer au chef… » and « Rejeter l'item… ».

## [0.84.0] - 2026-10-13

### Added

- (server) « TODO: » lines go to the TODO list, by the router's code — user
  request « Dans ma requete, si je commence par TODO: , alors ce qui suit
  doit etre ajoute dans la todo list. Ce doit etre une fonctionalite codee
  dans le routeur. »
  - Where: `dispatch.mjs`, at the entrance of the chef's turn, before the
    Routage pipeline and before any model (`scripts/todo-capture.mjs`). Only
    a user message to the chef (no `--source`): callbacks, relays, wake-ups
    and messages to musicians are never captured.
  - What: every line starting with `TODO:` (also `TODO :`, any case; only at
    the start of a line; an empty one is dropped) becomes an item of the
    chef's `TODO_LIST.md` — the list of the user's pending requests, shown
    in the dashboard's TODO panel and read by the Routage context. Same
    format as `scripts/todo.mjs`: `- [ ] (YYYY-MM-DD HH:MM) <text after the
    prefix, verbatim> <!-- id:t-… -->`, open; same lock (`TODO_LIST.md.lock`)
    and atomic write.
  - Then: a message made only of TODO lines ends at once — user prompt,
    synthetic answer « 📝 Ajouté(s) à la TODO list (chef/TODO_LIST.md) par le
    routeur : … » and a closing result (`todo_capture: true`), no model and
    no Routage run. A mixed message is routed without its TODO lines, with
    a `[Routeur]` note saying what was captured. Event
    `system/todo_capture {items, list}` in the chef's log.
  - A failed write (list locked, folder missing) loses nothing: the whole
    message goes on to the chef with the reason.
- Tests: suite `_test_todo_capture.mjs` (parser, dated verbatim write, real
  `dispatch.mjs`: TODO only without any model, plain chef and chef in
  Routage; mixed message; callback and musician untouched; failed write).

## [0.83.0] - 2026-10-13

### Added

- (server) TODO panel: drag and drop of the items — part 5/5 of the user
  request « chaque item doit être clickable […] Chaque item est drag &
  dropable, et les positions doivent persister. »
  - Each item can be moved inside its part of the list: with the mouse from
    anywhere on the item (past a 6 px threshold), with a finger from the ⋮⋮
    grip (44 px on mobile, the list still scrolls), or with Alt+↑ / Alt+↓.
    Open items always stay above done ones (user request of 0.76.2): an item
    never crosses to the other part.
  - A drag never opens the item overlay; a simple click (or Enter / Space)
    still does.
  - The order is the user's: kept by the server in `todo-order.json`
    (orchestrator root, unversioned, atomic write, reread when it changes, so
    it survives a page reload and a server restart; never rewritten when it
    cannot be read), never in a musician's `TODO_LIST.md`.
    `POST /api/order/todo {keys}` (same origin; "<project>/<id>" keys,
    unknown items dropped, an empty list goes back to the default sort);
    `GET /api/todo` returns the items in that order (`applyOrder` of
    `scripts/todo-order.mjs`). Items never placed (new ones) come first in
    their part, newest first as before. One global order, so the « all
    projects » view and a single-project view agree.
- Tests: suite `_test_todo_order.mjs` (order rules, validation, store reread
  = restart, unreadable file, wiring), HTTP `todo-order` (order served, done
  items below, file reread, `TODO_LIST.md` byte-identical, other origin 403,
  invalid key 400), browser `todo-item-drag` (drag, no overlay, saved,
  back after reload, simple click, Alt+↓, a done item stays below, 44 px grip
  on mobile).

### Changed

- (server) `_test_todo.mjs` allows the panel's POST to `/api/order/todo` in
  addition to the notes route, under the user's agreement of 2026-10-13
  (« J'autorise l'envoie de POST à partir de todo-panel.js »). Any other
  write from the panel, any write route on `/api/todo` and any write of a
  `TODO_LIST.md` stay refused.

## [0.82.0] - 2026-10-13

### Added

- (server) Queue held by a process that outlived its turn — part 2/2 of the
  user report « A partir du moment où quelque chose tourne, attaché à un
  projet, et que ça empêche le projet d'avancer (en l'occurence le musicien
  est affiché comme Prêt), alors c'est un problème qu'il faut corriger. »
  (incident: a turn's process stayed alive ~10 min after its result, held by
  a background regression run, and 2 queued tasks waited without any signal).
  - Detection, for every project (`scripts/queue-hold.mjs`, used by
    `scanProject`): the log says the turn is over, `logs/<p>.pid` is alive,
    and the persisted queue is not empty ⇒ `queueHeld {pid, sinceMs,
    queueLength, background}` in `/api/pupitre`, `fleet-status --json` and
    the Android snapshot; the activity text says « ⏸ file retenue : n
    tâche(s) en attente ».
  - Visible at once: « ⏸ n retenue(s) » chip on the musician's card, and a
    banner in its queue (PID, since when, what it waits for, the queue will
    restart on its own, how to unblock). `fleet-status` shows « FILE RETENUE
    … ne pas tuer sans décision »; `fleet-status --held` lists only held
    queues (exit 2 if any).
  - Reported: a server sweep (every 30 s) writes `notification/queue_held`
    in the musician's log and a `queue-held` message to the chef, plus a
    desktop notification, once the hold has lasted `queueHoldAlertMin`
    (project, then `defaults`; 5 min by default), then again every
    `queueHoldRepeatMin` (30 min by default, 0 = never) while it lasts. The
    report gives the manual choices: wait, stop the process
    (`kill-stalled.mjs <p> --by utilisateur`, the running work is lost), or
    remove queued tasks.
  - Released: `notification/queue_hold_released` is journaled when the
    process ends (or the queue empties); the queue drains as before.
  - Policy: nothing is ever killed automatically — the background work is
    usually legitimate (in the incident, a regression run), and the hold
    itself is correct (launching the next turn would race it).
- Tests: suite `_test_queue_held.mjs` (policy, timing, the incident
  reproduced on a real live process, wiring, no kill in the sweep), HTTP
  `queue-held` (pupitre, musician log, chef, `fleet-status --held`, one
  report only, nothing killed, release), browser `queue-held` (card chip,
  queue banner).

## [0.81.0] - 2026-10-13

### Added

- (server) Notes on a TODO item — part 2/5 of the user request « chaque item
  doit être clickable et afficher une overlay qui présente l'item complet.
  Possibilité d'y ajouter des notes, et de rejetter l'item. […] » (reject,
  send to the chef and drag & drop come next).
  - The item overlay has a "Notes" section: the item's notes (date, author,
    text with its line breaks) and a field to add one ("Ajouter la note" or
    Ctrl+Enter). An empty note is refused with a message; a draft is kept per
    item and is never erased by the 15 s refresh. The list shows "✎ n" on an
    item with notes.
  - Kept by the server in `todo-notes.json` (orchestrator root,
    unversioned): `{version, notes: {project: {itemId: [{id, at, text,
    by}]}}}`, atomic write, reread when it changes, so the notes survive a
    page reload and a server restart. A file that cannot be read is never
    overwritten (writes refused with 409, last known notes still shown).
  - `POST /api/notes/todo/:project/:id {text}` (same origin only; project of
    config.json; the item must exist in its list; 4,000 characters and 200
    notes per item at most). `GET /api/todo` returns each item's `notes`.
  - The musicians' `TODO_LIST.md` files are never written by a note: they
    stay written by the musicians only (`scripts/todo.mjs`), and
    `/api/todo` itself still has no write route. A legacy item keeps its id
    when it is ticked, so its notes stay attached.
- Tests: new suite `_test_todo_notes.mjs` (add, reread by a new store = a
  restart, refusals, unreadable file, wiring), HTTP `todo-notes` (POST →
  GET, file reread, `TODO_LIST.md` byte-identical, other origin 403,
  unknown project or item 404, empty 400), browser `todo-item-notes`
  (button and Ctrl+Enter, notes back after a page reload, ✎ count, empty
  refused, draft kept across the refresh and across items).

### Changed

- (server) The 0.75.0 requirement « the TODO panel sends nothing to the
  server » is widened, with the user's explicit agreement (2026-10-13:
  « J'autorise l'envoie de POST à partir de todo-panel.js »): `todo-panel.js`
  may now POST, but only to the notes route `/api/notes/todo/:project/:id`.
  `_test_todo.mjs` still refuses any other write from the panel (any other
  URL, PUT / PATCH / DELETE), any write route on `/api/todo`, any write of
  `TODO_LIST.md` by the server, and the checkboxes stay disabled.

## [0.80.0] - 2026-10-13

### Added

- (server) Queue entry detail — the « clickable pour voir leurs détails »
  part of the user request « il faut pouvoir drag & drop les éléments de la
  file d'attente, et que celà ai un impacte sur l'ordre de traitement. Les
  éléments de la file d'attente doivent être clickable pour voir leurs
  détails, tant qu'ils ne sont pas traités ils sont éditables ».
  - In a musician's pane, every queued entry is clickable (click, Enter,
    Space; `role=button`, focusable) and opens `#queue-overlay`
    (`role=dialog`), read-only: position, id, date added, model / provider,
    second model, pipeline and mode (or resumed run), out-of-pipeline reason,
    callback, new session, origin, attachments, and the request text in
    full, line breaks kept, never cut.
  - The detail follows the live queue (position refreshed); once the entry is
    launched or removed it says so and keeps the last known content.
  - Closing: ✕, Escape (captured: the musician pane stays open), click
    outside; focus goes back to the row. Full screen on mobile.
  - « Retirer » keeps its behaviour and never opens the detail.
  - Ready for the edit part: `Salle.registerQueueAction({id, label, when?,
    run(entry, {project, close, reload})})`; the action bar is hidden while no
    action is registered.
  - `GET /api/queue/:project` entries gain `text` (verbatim prompt) and
    `secondModel` / `secondProvider` / `dualMode`. A server not yet restarted
    only gives the 200-character preview: the detail shows it and says the
    server must be restarted.
  - The Android app shows only the queue depth, not its entries: unchanged.
  - Tests: HTTP `queue-detail`, browser `queue-item-detail` (desktop and
    mobile).

## [0.79.0] - 2026-10-13

### Added

- (server) TODO item overlay: « Envoyer au chef… » — part 4/5 of the user
  request « chaque item doit être clickable […] Possilité aussi de lancer le
  contenu de l'item au chef, pour lancer l'execution. […] ».
  - A confirmation first shows the exact message: the whole item (title,
    full detail, continuation lines), its notes when it has some, project,
    id, line and status. Cancel (button or Escape) leaves everything as it
    was; a draft already typed to the chef is announced before it would be
    replaced.
  - Confirmed, the overlay and the side panel close and the message goes
    into the chef's composer (`App.prepareChefMessage`, composer context
    « Item TODO de <projet> — Entrée ou ➤ pour l’envoyer au chef »). It
    leaves when the user sends it, through the same channel as any message
    to the chef (`/api/dispatch`), and the chef routes its execution.
  - The TODO panel itself still sends nothing to the server (0.75.0
    requirement « en lecture seule pour l'utilisateur »).
  - The overlay's action bar now shows this action; the 0.77.0 check
    `todo-item-overlay` was adapted accordingly (it asserted an empty bar,
    and its test action is now targeted by id).
- Tests: new browser check `todo-send-chef` (confirmation with the exact
  message and notes, draft warning, cancel and Escape, composer prefilled
  and targeted at the chef, nothing sent before the user's Enter, then the
  chef receives the whole item), `_test_todo.mjs` (wiring, no request from
  the panel).

## [0.78.1] - 2026-10-13

### Fixed

- (server) A musician whose turn's process still runs is never shown
  « Prêt » (user reports: « A partir du moment où quelque chose tourne,
  attaché à un projet, et que ça empêche le projet d'avancer (en l'occurence
  le musicien est affiché comme Prêt), alors c'est un problème qu'il faut
  corriger. » — « […] toute tâche qui tourne attachée à un musicien fait que
  le musicien est En cours, ou en Reflexion, en tout cas,pas Prêt »).
  - Cause: the CLI keeps the turn's process alive after its `result` while a
    background job it started still runs (here, a targeted regression). Every
    state reducer ended the turn on the `result` alone, so the musician went
    « Terminé » then « Prêt », while the server, through the turn's process
    (`logs/<p>.pid`, `dispatchPidAlive`), rightly held its queue.
  - Fix, at the source and with that same signal: `scanProject`
    (`/api/pupitre`, fleet-status, the Android app) returns `state: 'live'`
    while the log says idle/unread but the turn's process is alive (`.pid`
    under 12 h, the queue's own bound), with `logState` (what the log alone
    says) and `lingering {pid, sinceMs, background}`. `background` lists the
    CLI's own unfinished background tasks (`system/task_started` with
    `is_backgrounded`, minus `system/task_notification`), and the activity
    line says what runs: « ⏳ tour terminé, processus encore actif depuis …
    : <task> ». `/api/config` gives `currentState: 'live'` (+ `heldState`)
    from `dispatchPidAlive`. The dashboard reconciles every musician with
    each `/api/pupitre` snapshot (`TurnCore.reconcileBusy`), so cards, rail,
    panel and Projets view say « En cours », and the log state comes back
    when the process stops. A question or a failure keeps its state. No
    alarm, nothing is killed (it can be legitimate work).
- Tests: new suite `_test_busy_never_ready.mjs` (the incident reproduced with
  a real live process: live while alive, background task named, back to the
  log state once stopped, stale `.pid`, question kept, client rule, wiring),
  HTTP `busy-not-ready` (`/api/pupitre` and `/api/config` on the test
  server), browser `busy-not-ready` (the rail card says « En cours » and
  what runs, then its state again).

## [0.78.0] - 2026-10-13

### Added

- (server) Every interactive permission request explains the command, not
  only shows it (user request: « une demande d'autorisation donne la commande
  à autoriser. Il faut aussi donner une explication de celle-ci »).
  - `PermissionCore.explain(tool, input, {lastText})` →
    `{what, said, reason, text}`:
    - `what`: what the operation does, described **by code from the command
      itself**, step by step, in French (always available, deterministic, no
      model call): e.g. « Cette commande se place dans …, puis attend 5 s,
      puis suit en continu …, puis garde seulement les lignes qui
      correspondent à un motif. » Shell (Bash, PowerShell, Monitor: cd, git
      subcommands, node, npm, rm, curl host, redirections…) and the other
      tools (Write, Edit, Read, Grep, Glob, WebFetch, WebSearch; any other
      tool: « Utilise l’outil X »);
    - `said`: the `description` the musician gave to the tool call, as is;
    - `reason`: the last paragraph of the musician's last message before the
      request (why it needs it).
    Secrets are masked in all three.
  - Stored with the request (`explanation`), returned by
    `GET /api/permissions` and `/api/permission/:id/details`, written in the
    musician's `system/permission_request` event and its text.
  - Dashboard: the 🔐 card shows the explanation under the command
    (`.pc-explain`); the overlay opens on a « Ce que fait cette opération »
    block (`.po-explain`) with the musician's description and its why; the
    desktop notification shows the explanation.
  - The `[AUTORISATION EN ATTENTE]` message to the chef carries
    « Explication : … » and asks to relay it to the user.
  - `dispatch.mjs` asks every musician (`permissionExplainRule`) to always
    fill the `description` of its Bash, PowerShell and Monitor calls, in the
    discussion language, with what the command does and why.
  - Not in this version: the Android app (it ignores the new field until
    an app update, which needs a build and an APK publication).
- Tests: `_test_permission_prompt.mjs` section 9 (the real request of the
  day, 10 tools, secrets, end to end through the real MCP: card, musician
  log, details, prompt rule, chef message, dashboard wiring), HTTP
  `permission-prompt` (explanation on the card, in the details and in the
  chef's message on the real server), new browser check `permission-explain`.

### Security

- (server) A permission request whose command contains a secret no longer
  offers the « exactement cette commande » rule: that suggestion showed the
  secret in clear in the overlay and would have written it to
  `permission-rules.json`. Found by the new `permission-explain` check.

## [0.77.0] - 2026-10-13

### Added

- (server) TODO tab of the side panel: each item is clickable (click, Enter
  or Space) and opens an overlay with the **whole item** — part 1 of the
  user request « chaque item doit être clickable et afficher une overlay qui
  présente l'item complet. Possibilité d'y ajouter des notes, et de rejetter
  l'item. Possilité aussi de lancer le contenu de l'item au chef, pour lancer
  l'execution. Chaque item est drag & dropable, et les positions doivent
  persister. » (notes, reject, send to the chef and drag & drop come next).
  - The overlay shows the title, status, project, type, entry date (« ≈ »
    when estimated), who ticked it and when, the full detail and the
    indented continuation lines, and where the item lives (file, line, id).
  - Closes with ✕, Escape (the side panel behind stays open, focus returns
    to the item) or a click outside; Tab stays inside; full screen on a
    phone with 44 px targets.
  - An action bar for the next parts: `TodoPanel.registerAction({id, label,
    when?, run(item, {close, reload})})`; hidden while no action is
    registered.
- (server) `/api/todo` items carry the whole text: `detailFull` when the
  list's `detail` is cut at 400 characters, and `more` for the indented
  lines under an item (they were ignored until now). No write route.
- Tests: `_test_todo.mjs` section 2b (full detail, continuation lines, a
  blank line ends them, the next box is never swallowed), HTTP `todo-api`
  (whole item from the API), new browser check `todo-item-overlay`
  (desktop and mobile). A fixture item gets a long detail and two
  continuation lines; item counts are unchanged.

## [0.76.5] - 2026-10-13

### Fixed

- (server) TODO tab of the side panel: its musician list no longer stays
  empty when `/api/todo` cannot be read (user report: « Bug orchestrateur :
  le pan todo et vide, et sa liste de musiciens aussi »). Same cause as the
  Git tab in 0.76.4, checked again on the production server: the process
  still runs 0.74.3 (`restartRequired: true`) and answers 404 on
  `/api/todo` while `todo-panel.js` is served from disk; restarting the
  server fixes it. 0.76.4 already explained this in the panel body; the
  musician list now shows "— liste des musiciens indisponible —" (or
  "Chargement…" while loading) instead of nothing.
  New browser check `todo-panel-musicians`: the list holds every musician
  of `/api/todo`, choosing one shows exactly its items, and with the route
  missing the list says "unavailable" and the panel names both versions
  and the restart.

## [0.76.4] - 2026-10-13

### Fixed

- (server) Side panel on a server that has not been restarted yet (user
  report: « Bug orchestrateur : le pan git et vide, et sa liste de musiciens
  aussi »). Cause, reproduced on the production server: the process still
  runs 0.74.3 (`/api/version` → `restartRequired: true`) while the front is
  read from disk in 0.76.2, so the Git and TODO tabs are served but
  `/api/git-graph` and `/api/todo` answer 404; the Git tab then showed an
  empty musician list and a bare "HTTP 404". The code of 0.76.x is right;
  the restart fixes it. Now `SidePanel.explainFailure` turns a 404 into a
  plain message with both versions and the restart to do, and the musician
  list shows "unavailable" instead of staying empty (Git and TODO tabs).
  New browser check `git-panel-musicians`: the Git list holds every project
  of `/api/git-graph` with its git state (repository selectable, no
  repository greyed out), and with the routes missing the message names
  both versions and the restart.

## [0.76.3] - 2026-10-13

### Added

- `README.md`: a **Screenshots** section (user request: « Si tu peux avant de
  commit, fais des captures d'écran pour améliorer le README (qui doit être en
  anglais) ») with three captures in `docs/screenshots/`: the dashboard
  overview, the TODO tab of the side panel (open items on top, done items
  below) and its Git tab. English captions and alt texts. The captures come
  from the isolated test instance with fictional fixture projects: no real
  project, log or address.
- `scripts/readme-screenshots.mjs` regenerates them (test sandbox on a free
  port, a small demo git history for the Git tab, Edge headless; the instance
  is stopped and removed at the end; port 7777 is never contacted).
- `scripts/_test_readme_images.mjs`: every image referenced by the README
  exists, is a PNG of at most 400 KiB with an English alt text, the three
  requested screens are shown, and `docs/screenshots/` holds no unused file.

## [0.76.2] - 2026-10-13

### Changed

- (server) TODO tab of the side panel: **open items on top, done items
  below** (user request: « Panel git sur orchestrateur : en haut les tâches
  non faites, en bas les tâches faites »), replacing the "done first" order of
  0.75.0. Each part keeps its order (newest entry first); `[~]` items stay
  with the open ones. Same order from `GET /api/todo` (`sortTodo`). The git
  tab has no done / not-done list and is unchanged. Tests updated:
  `_test_todo.mjs` (sort and panel section order), HTTP `todo-api`, browser
  `todo-panel`.
- `README.md` brought up to date with the project (user request: « Mets à
  jour le README de orchestrateur-dev ») — documentation only, no code
  change: version 0.76.2; the network guard (loopback and Tailscale only)
  instead of "no authentication"; mandatory pipelines (classification by the
  classifier model, engine checking each step in code, TDD loop, defects
  block delivery, pauses, back-off, Routage of the conductor); the side panel
  (read-only TODO lists written only by the agents through `todo.mjs`,
  read-only git graphs); discussion language; local configuration files
  (`model-routing.json`, `language-settings.json`, `permission-rules.json`,
  unversioned `TODO_LIST.md`); new scripts and endpoints; targeted vs full
  non-regression, parallel suites and the delivery hook; dev/prod jumps with
  `prod-jump.mjs`; the roadmap no longer links the unversioned
  `TODO_LIST.md`.

## [0.76.0] - 2026-10-13

### Added

- (server) Git graph of each musician, in the side panel of 0.75.0 (user
  request: "Sur dev, je veux que l'on reprenne l'implémentation de notre
  todo list et git visualisation sur pannel" — git part), READ-ONLY:
  - "⎇ Git" tab (`public/git-panel.js`, pill `#btn-git`): choose a musician
    (projects without a git repository are listed, disabled); commits drawn
    as an SVG graph (one dot per commit, one coloured lane per open line of
    history, merges and branch points), each row with its branches (HEAD
    highlighted), remote branches, tags, short sha, subject, author and
    date; "Plus de commits" reads older history (80 at a time, up to 300);
    refreshed every 30 s while open.
  - `GET /api/git-graph` (projects of `config.json`, repository or not) and
    `GET /api/git-graph/:project?n=`; cached 15 s. GET only: no route can
    trigger a git operation; a project outside `config.json` gets 404.
  - `scripts/git-graph-core.mjs`: the only git command is `git log --all
    --topo-order --decorate=full` (argv array, no shell,
    `GIT_OPTIONAL_LOCKS=0` so the index is never rewritten); refs parsed
    from full ref names; pure lane layout (`layoutGraph`).
  - Tests: `_test_git_graph.mjs` (real repository with a branch, a merge and
    tags; every parent→child link drawn; refs, HEAD, index and working tree
    unchanged after reading), HTTP `git-graph`, browser `git-panel` and
    `git-panel-mobile`.

## [0.75.0] - 2026-10-13

### Added

- (server) Side panel and the musicians' TODO lists (user request: "Sur dev,
  je veux que l'on reprenne l'implémentation de notre todo list et git
  visualisation sur pannel" — TODO part, on the 2026-10-11 proposal):
  - `public/side-panel.js` + `side-panel.css`: a full-height toggle drawer
    under the top bar (full screen on a phone), opened and closed by the
    "☑ TODO" pill, the `t` key, the edge tab or Escape; open state and tab
    remembered. Generic (`SidePanel.register({id, label, icon, key, mount,
    onOpen, onClose})`, any `[data-sp-open]` element): the per-musician git
    graphs will be its next tab.
  - `public/todo-panel.js`: every musician's list as read-only checkboxes,
    DONE items first then NOT DONE, each part newest first by entry date,
    the musician's name next to each done item; filter by project; count of
    open items on the pill; refreshed every 15 s while open.
  - `GET /api/todo[?project=]`: reads each `TODO_LIST.md` from DISK (the
    projects of `config.json` only), cached on mtime and size. No write
    route.
  - `scripts/todo-core.mjs` (reader and format) and `scripts/todo.mjs`, the
    only writer: `add [--type]`, `start`, `done <id>|--match`, `list`. The
    name written next to a done item ("→ fait (date) par <musician>") comes
    from the turn's `ORCH_TURN_PROJECT`, never from an argument; `done` and
    `start` are refused outside a turn; a musician only writes its own list
    (the chef may write another one's, under its own name); lock + atomic
    write, one line changes. Existing lines are read as they are (no entry
    date → the file's date, shown "≈"; ticked by hand → "✓ —").
  - `dispatch.mjs` adds a short TODO rule to every musician's prompt (not
    shown in the thread).
  - Off without redeploying: `config.json` `"ui": {"sidePanel": false}`, or
    `?todo=0` for one browser.
  - Tests: `_test_todo.mjs`, HTTP `todo-api`, browser `todo-panel` and
    `todo-panel-mobile`.

## [0.74.3] - 2026-10-12

### Fixed

- (server) A pipeline run could crash on Windows when saving `run.json`
  while the server was reading it (`GET /api/pipeline-runs`):
  `renameSync(run.json.tmp, run.json)` failed with `EPERM`, the turn exited
  with code 1 and the run stayed "running". Seen on the chef's Routage turn of
  the full regression run (`http:pipeline-routage` "Routage : null"); the
  chef's pool slot then stayed held until the lost-process sweep, so the
  next chef messages ran exactly when the callback wake fired and withdrew it
  by design (`http:callback-wake`, a cascade of the same failure). Measured:
  a reader looping on the file makes about 97 % of plain renames fail.
  `scripts/atomic-file.mjs` (`renameRetry`, `writeFileAtomic`) retries the
  rename on `EPERM`/`EBUSY`/`EACCES` only (bounded, 10 s); the engine writes
  `run.json` and the enforcement state through it. Test:
  `_test_atomic_rename.mjs`.
- (tooling) `regression.mjs --ref`: the suites run in a copy extracted under
  the ignored `.regress/`, so git saw none of its files and the git-based
  suites failed (`_test_phase2_5_integrated`, `_test_targeted_regression`).
  The copy is now its own git repository (`snapshotRepo`, one commit holding
  exactly the extracted files) before the local-only files are added. Test:
  `_test_ref_snapshot.mjs`.

## [0.74.2] - 2026-10-12

### Changed

- `TODO_LIST.md` is no longer tracked by git (user request: "Une TODO list ne
  devrait pas etre dans git"): removed from the index, added to `.gitignore`,
  kept on disk. The production note of `c0a3f98` is merged into `dev` first,
  so production (at `c0a3f98`) can fast-forward to the dev without loss.

### Fixed

- (tooling) `prod-jump.mjs`: a file tracked in production that the jumped
  version stops tracking and ignores (here `TODO_LIST.md`) would be deleted
  from the production disk by the fast-forward; the plan now announces it and
  `--apply` puts it back from `prod-before-<tag>` (`keptOnDisk`). A file the
  version really deletes stays deleted.
- (tooling) `prod-jump.mjs` checks the fast-forward from the dev side too: a
  production commit unknown to the dev, or not an ancestor of the tag, is
  refused before the jump (the check used to be skipped while the tag was not
  yet in production). Test: `_test_todo_untracked.mjs`.

## [0.74.1] - 2026-10-12

### Fixed

- (server) `_test_phase2_5_override.mjs` is part of the non-regression again
  (user request: "si les 2 suites _test_phase2 ne sont pas du code mort, il
  faut les integrer aux tests"). It covers `detectOverride`
  (`src/message_router.mjs`), used by `/api/dispatch` for `!interrupt`, so
  it is live. It had been excluded because it appended to the real
  `logs/router-*.ndjson`: its router telemetry now goes to a temporary
  directory (`ORCH_ROUTER_LOGS_DIR`, read by `src/message_router.mjs`, never
  set by the server), and a new check proves the real `logs/` are untouched.
  All its previous checks are kept. It runs in the full run and is selected
  by the targeted run for the code it covers. Test:
  `_test_phase2_5_integrated.mjs`.
- `_test_phase2.mjs` stays excluded: it only exercises code never called in
  production (`route`, `decide`, `classify` — `server.js` imports
  `detectOverride` only), makes 15 real Haiku calls, and fails today
  (stop words removed in 0.66.0, CONSULT detection 1/2). Its removal is left
  to the user.

## [0.74.0] - 2026-10-12

### Added

- (server) Parallel suites in `regression.mjs` (user request: "Puis fait E"):
  the `_test_*` suites of the full and targeted runs run up to `--jobs N`
  at once (or `ORCH_REGRESS_JOBS`; default a quarter of the CPUs, 1 to 4),
  through `runPool` in `scripts/suite-runner.mjs`. Suites listed in
  `SERIAL_SUITES` — timing-sensitive (`_test_model_backoff`,
  `_test_permission_prompt`, `_test_neutral_stop`), heavy
  (`_test_responses_shim`, real codex sandbox) or working in the repository
  root (`_test_pool_chef_dispatch`, `_test_pool_p0a`, `_test_queue_api`) —
  run alone, one by one, after the parallel ones. Results, console lines,
  the report (same entries, same fields) and the full output of failed
  suites keep the original alphabetical order. `--jobs 1` restores the old
  behaviour. The console prints the duration of the suites stage. Test:
  `_test_parallel_suites.mjs` (real child processes).

## [0.73.3] - 2026-10-12

### Changed

- (server) Faster engine test suites, same checks (user request: "Accelere
  les parties ou c'est possible comme suggere"). Measured alone, before →
  after: `_test_pipeline_gates` 213 → 182 s, `_test_item_delivery` 79 → 62,
  `_test_tests_per_item` 71 → 59, `_test_pipeline_catalog` 66 → 57,
  `_test_item_review` 62 → 51, `_test_defect_blocks` 53 → 46,
  `_test_pipeline_media` 47 → 39, `_test_model_backoff` 41 → 36,
  `_test_pipeline_engine` 39 → 35, `_test_pipeline_routage` 32 → 28:
  703 → 595 s (−108 s, −15 %), every suite with the same number of
  passed checks.
  - `pipeline-engine.mjs`: `snapshot()` remembers that a directory is a git
    work tree instead of asking git before every snapshot (~28 git calls
    fewer per run, ~40 ms each on Windows); a "not a repository" answer is
    never remembered. Also benefits production runs.
  - `tests/fixture-speed.mjs` (shared by the 9 slow suites): fixture
    projects run their node:test files in one process
    (`--test-isolation=none`; a failing test still exits non-zero), and
    automatic git maintenance is off in the fixture repositories.
  - `_test_pipeline_routage`: polls every 100 ms instead of 500 ms, same
    30 s ceiling.
  - Profiling showed the rest is structural (one process per step, ~116
    git calls per run for the integrity checks); nothing was removed.
  - Test: `_test_fixture_speed.mjs`.

## [0.73.2] - 2026-10-12

### Changed

- (server) Targeted non-regression (user decision: "Dissocier les code Android
  des tests, vu qu'aucun ne lui correspondent"): `android/` is outside the
  non-regression scope (`OUT_OF_SCOPE` in `regression-targets.mjs`). A change
  there no longer counts as a file covered by nothing, so it no longer
  triggers a ~25 min full run that tests nothing of the Android app; it
  selects no suite beyond the base, and `regression.mjs --targeted` prints
  "code Android : hors périmètre de la non-régression" for each such file
  (also kept in the report, `selection.outOfScope`). The other rules are
  unchanged: tooling ⇒ its covering suites, `package-lock.json` ⇒ full run,
  a file covered by nothing ⇒ full run. Test:
  `_test_targeted_regression.mjs`.

## [0.73.1] - 2026-10-12

### Fixed

- (server) `_test_responses_shim.mjs` no longer fails (it was the only KO of
  the full run). Every run created a fresh CODEX_HOME sandbox (`harnais-*`,
  ~4 000–15 000 files of codex's plugin clone) in `%TEMP%` and never removed
  it, and codex's "elevated" Windows sandbox granted write on the whole
  `%TEMP%` (its tmpdir) to a new capability SID on each run: the first model
  command waited for that grant to spread over ~1 M entries, about 2 s more
  per run (2 s on 2026-10-08, 237 s on 2026-10-11), until the suite's 240 s
  limit killed the turn and `JSON.stringify(undefined).slice` crashed the
  suite. Now:
  - codex gets a private `TEMP`/`TMP` inside the sandbox, so it is never
    granted write on the system `%TEMP%` (checked through codex's `cap_sid`);
  - the sandbox is removed at the end of the suite and on any exit, retrying
    for up to 60 s while codex's background plugin clone still holds files;
  - a codex turn that does not finish fails with a readable check
    ("tour codex terminé avant la limite de 240 s", "aucun result dans le
    log") instead of a `TypeError`.

  The suite now runs in ~20 s (5 runs out of 5 green, no `harnais-*` left).
  The 79 `harnais-*` leftovers (~892 000 entries) were removed from
  `%TEMP%`; nothing else there was touched. The 78 stale capability-SID
  entries in the ACL of `%TEMP%` are left as they are (user decision pending).

## [0.73.0] - 2026-10-12

### Changed

- (server) Targeted non-regression (user decision "B"): a change to the
  non-regression tooling (`TOOLING_FILES`: `regression.mjs`,
  `regression-targets.mjs`, `suite-runner.mjs`, `delivery-gate.mjs`,
  `prod-jump.mjs`) no longer falls back to the full run. `--targeted` runs
  the suites that cover the changed file plus `TOOLING_SUITES`
  (`_test_failed_suite_output`, `_test_targeted_regression`,
  `_test_delivery_gate`), and the HTTP stage for `regression.mjs`, which
  defines the HTTP checks. Only a dependency change (`package-lock.json`,
  `FULL_TRIGGERS`) or a file covered by nothing still needs the full run.
  The full run stays mandatory before production. Test:
  `_test_targeted_regression.mjs`.

- (server) `regression.mjs` keeps the FULL output (stdout + stderr) of every
  failed suite in `.regress/suite-output/<label>-<timestamp>/<suite>.log`
  (git-ignored), and the report entry of that suite gets an additive `output`
  field with the path; the console prints it under the KO line. Until now
  only the last line was kept, so the failed checks of `_test_model_backoff`
  and the stack of `_test_responses_shim` were lost after the full run.
  Green suites write nothing; `detail` and the rest of the report format are
  unchanged. Suite execution moved to `scripts/suite-runner.mjs`
  (`runNode`, `runSuite`, `keepFailedOutput`), used by `regression.mjs`.
  Test: `_test_failed_suite_output.mjs`.

## [0.72.1] - 2026-10-11

### Fixed

- (server) Launch-failure back-off: a "test the model" or "retry now" request
  made right after a wait was announced could be thrown away unseen. The
  engine writes the `pipeline_backoff` event and notifies the chef BEFORE the
  wait starts, and `waitBackoff` began by discarding any pending request as
  "stale"; a request landing in between (a few ms, up to 4 s with a slow
  `/api/notify`) was lost, and the wait ran to its end. The wait now gets the
  announcement time (`since`, taken before the event): only a request older
  than that is stale. `takeControl` claims the control file by an atomic
  rename before reading it, so a request written between the read and the
  delete can no longer be erased; `requestControl` uses a unique temp file.
  This was the intermittent KO of `_test_model_backoff.mjs` (3 of 43 checks)
  in the full non-regression run, reproduced 2 out of 2 with a 300 ms notice.
  New checks: request between announcement and wait honoured, older request
  ignored, engine order, and the slow-notice (300 ms) scenario for "test" and
  "retry" (4 failures before the fix, green after).

## [0.72.0] - 2026-10-11

### Added

- (server) Targeted non-regression for development:
  `node scripts/regression.mjs --targeted [--since <ref>]`. A deterministic
  selection (`scripts/regression-targets.mjs`) runs the always-run base
  (repo hygiene, requirements registry, delivery gate, targeted selection)
  plus the suites that name a changed file or import it (real import closure),
  the HTTP stage when server.js, the sandbox, the test doubles or what they
  import change, and the browser stage for `public/**`. Docs and a
  version-only `package.json` need the base only. A changed file covered by
  nothing, or a change to the regression tooling, falls back to the full run.
  The selection and the reason for each suite are printed and stored in the
  report (`mode`, `selection`).
- (server) `scripts/prod-jump.mjs --tag vX.Y.Z --prod <path> [--apply]`: the
  production jump refuses without a FULL green regression made on exactly the
  tag's tree (`mode: 'full'`, no KO except the ones listed in
  `docs/known-ko.json`), with a dirty production, a running orchestrator turn
  or no fast-forward. Without `--apply` it prints the plan only; with it, it
  tags `prod-before-vX.Y.Z` and fast-forwards, never restarting anything.
- (server) `node scripts/delivery-gate.mjs prod-check <ref>`: the same
  production check, alone.
- (server) Regression reports carry `mode` (`full`, `targeted`, `partial` for
  `--no-suites` / `--no-browser`) and the commit.

### Changed

- (server) A targeted run with a KO still refuses the delivery commit (git
  hook), like a full run. CLAUDE.md and `docs/DEV-PROD.md`: targeted during
  development, full before production. Reports older than 0.72.0 (no `mode`)
  do not count for production.

## [0.71.3] - 2026-10-11

Incident signalé par l'utilisateur : « La non-régression du n° 8 n'était pas
entièrement verte : 168 OK, 1 KO, 3 NA. […] Le correctif a pourtant été
livré. => Comment est-ce possible ? Ca ne devrait pas arriver ».

### Fixed
- (tests) `_test_pool_chef_dispatch.mjs` plantait en 1 s (exit 1) dans tout
  clone neuf : il lisait la taille de `logs/orchestrateur.jsonl`, le log de
  la prod, absent de la dev. L'échec existait depuis la création de la dev
  (0.68.0), dans tous les rapports, avant comme après le n° 8. Un log absent
  compte maintenant comme vide, et ne doit pas apparaître après coup.

### Added
- (tooling) **Aucune livraison avec une suite rouge** :
  `scripts/delivery-gate.mjs`.
  - Le hook git `pre-commit` (`delivery-gate.mjs install-hook`) refuse un
    commit de livraison (version de `package.json` changée) dans trois cas :
    aucun rapport de non-régression fait sur exactement ce contenu (même arbre
    git), ou un rapport qui contient un KO.
  - Un KO déjà connu n'est accepté que s'il est listé, avec sa raison, dans
    `docs/known-ko.json` (vide aujourd'hui), et il est toujours affiché.
- (tooling) `regression.mjs` inscrit l'arbre (`tree`) et le commit testés dans
  son rapport, et affiche « LIVRAISON : AUTORISÉE / REFUSÉE ».
- (tests) `scripts/_test_delivery_gate.mjs` (11 contrôles).

### Changed
- (tooling) `regression.mjs --compare` ne dit plus seulement « Régressions :
  0 » : un KO présent dans le rapport « après », même s'il existait déjà
  avant, rend la livraison REFUSÉE (code 1). C'est le trou qui avait laissé
  passer le n° 8.

## [0.71.2] - 2026-10-11

Feu vert de l'utilisateur : « 3. J'ai lu et j'accepte » (ordre 8, puis 18,
puis 10). Ce lot traite le n° 10 de `docs/ROUTAGE-PROBLEMES.md`.

### Fixed
- (server) **Une tâche « hors pipeline » autorisée par l'utilisateur part
  enfin.** Le nettoyage git de la prod avait été classé trois fois en
  lacune, malgré « oui, hors pipeline » puis « oui vas y ».
  - L'étape Découper peut poser `hors_pipeline: {raison, autorisation}` sur
    une tâche, avec les mots exacts de l'utilisateur dans `autorisation`.
  - Le code vérifie ces mots (`userSaid`) : ils doivent figurer dans le
    message (`demande.md`) ou dans une ligne « utilisateur » de
    `conversation.md`. Les mots du chef et une question relayée d'un musicien
    (`[NEEDS_CHEF_INPUT_FROM:`, `[CALLBACK_WAKE`) ne comptent jamais.
  - Une tâche ainsi autorisée n'est pas classée, donc ne peut plus devenir
    une lacune. `launchTask` lui passe `--hors-pipeline` avec la raison
    complète (300 caractères). Le tour ordinaire est tracé
    (`pipelineBypass`), signalé dans le fil (`system/pipeline_hors_pipeline`)
    et dans le rapport du chef. La raison suit aussi une tâche en attente
    (`apres`).
  - Si l'autorisation est introuvable, une question est posée et rien n'est
    lancé.

### Added
- (server) `scripts/_test_hors_pipeline_task.mjs` (11 contrôles).

### Changed
- (docs) `docs/ROUTAGE-PROBLEMES.md` : n° 10 corrigé en dev, non promu en
  prod.

## [0.71.1] - 2026-10-11

Feu vert de l'utilisateur : « 3. J'ai lu et j'accepte » (ordre 8, puis 18,
puis 10). Ce lot traite le n° 18 de `docs/ROUTAGE-PROBLEMES.md`.

### Fixed
- (server) **Une écriture dans le dossier du chef n'est plus effacée par son
  Routage** (n° 18 : la première copie de
  `I:\Dev\Chef\docs\ROUTAGE-PROBLEMES.md` avait été supprimée par l'exécution
  `p-20261010T210614-034d0d`). Dans un dossier hors git (empreinte
  `walkSnapshot`), un fichier créé ou modifié pendant une étape de jugement
  n'est plus une faute de l'étape (`checkCatalogCriteria`), et
  `restoreFiles` ne l'annule jamais. Le changement est signalé :
  `system/pipeline_external_change` et une ligne du rapport du chef. Les
  projets git gardent la règle stricte (refus et annulation). La limitation
  fine des outils, envisagée dans la page de présentation, n'est pas livrée,
  car son effet réel avec le CLI non interactif n'est pas vérifiable : c'est
  l'option « signaler sans annuler ».

### Added
- (server) `scripts/_test_chef_folder_writes.mjs` (8 contrôles).

### Changed
- (docs) `docs/ROUTAGE-PROBLEMES.md` : n° 18 corrigé en dev, non promu en
  prod.

## [0.71.0] - 2026-10-11

Feu vert de l'utilisateur : « 3. J'ai lu et j'accepte » (page
`correctifs-suite.html`, ordre 8, puis 18, puis 10). Ce lot traite le n° 8 de
`docs/ROUTAGE-PROBLEMES.md`.

### Fixed
- (server) **Une action du chef n'est jamais confiée à un musicien**
  (ROUTAGE-PROBLEMES n° 8 : le redémarrage de la prod était parti en tour
  ordinaire chez `orchestrateur`, `p-20261010T193435`).
  - Le classement de chaque tâche (`classifyTask`, `routingTaskPrompt`) peut
    répondre `chef` : `restart-orchestrateur`, `kill-stalled`,
    `resolve-question`, `copy-build` ou `autre`. Une telle tâche n'est jamais
    dispatchée. Une action de la liste blanche est exécutée par le code avec
    le projet de la tâche, comme les `actions` de la 0.70.0 (même validation
    `validateChefActions`). `autre`, ou une action invalide, devient une
    question.
  - Une tâche marquée `ne_pas_dispatcher` par l'étape Découper n'est ni
    classée ni dispatchée, et devient une question.
  - Une action du chef qui doit attendre une autre tâche (`apres`) n'est pas
    exécutée en fin de tour (un redémarrage couperait le tour attendu) : une
    question est posée.
  - Le Dispatcher saute toute tâche `ne_pas_dispatcher` ou action du chef,
    quoi qu'en dise le classement. Les autres tâches du message partent
    normalement.

### Added
- (server) `scripts/_test_no_dispatch_chef.mjs` (13 contrôles).

### Changed
- (docs) `docs/ROUTAGE-PROBLEMES.md` : n° 8 corrigé en dev, non promu en prod.
- (docs) `docs/ROUTAGE-PROBLEMES.md` (2026-10-11) : **ce document fait foi**
  (décision de l'utilisateur, « ok »). La ligne « Référence : » le désigne,
  et `I:\Dev\Chef\docs\ROUTAGE-PROBLEMES.md` en est une copie identique,
  déposée hors exécution Routage du chef. La section « Décisions de
  l'utilisateur » est retirée. Cela rectifie ce qu'avait introduit `09c6e54`,
  sans revert.
- (docs) `docs/ROUTAGE-PROBLEMES.md` (2026-10-10, rectifié depuis, voir
  ci-dessus) : la référence devient
  `I:\Dev\Chef\docs\ROUTAGE-PROBLEMES.md` (réponse « Oui » de l'utilisateur
  du 2026-10-10), dont le dépôt garde une copie identique. Ajout d'une section
  « Décisions de l'utilisateur » : le réseau local 10.0.0.x bloqué (403) est
  accepté, sans changement de la garde réseau ; `8202dc8` est abandonné.
  Nouveau problème n° 18, ouvert : une écriture dans le dossier du chef
  pendant une étape de son Routage est effacée par la restauration de
  l'étape (constaté avec l'exécution `p-20261010T210614-034d0d`).

## [0.70.0] - 2026-10-10

Demande de l'utilisateur : « on commence par s'attaquer a ca » (suivi
`docs/ROUTAGE-PROBLEMES.md`, groupe B, n° 7 et 9).

### Added
- (server) **Actions du chef dans le Routage.** L'étape Découper peut rendre
  des `actions` du chef, limitées à une liste blanche (`CHEF_ACTIONS` de
  `pipeline-engine.mjs`) :
  - `restart-orchestrateur` : au plus une fois, toujours en dernier ;
  - `kill-stalled` (`projet`, `raison`), lancé avec `--by chef --reason` ;
  - `resolve-question` (`projet`, `note` facultative) ;
  - `copy-build` (`projet`).

  Le Dispatcher les exécute **par le code**, avec un argv construit, et ne
  les confie jamais à un musicien. Le redémarrage est lancé hors de l'arbre de
  processus du serveur (`Win32_Process Create`) par le nouveau
  `scripts/chef-action-deferred.mjs`, qui attend la fin du tour du chef. Chaque
  action est tracée : `system/chef_action` dans le fil du chef, `actions` dans
  `dispatch.json`, et une ligne écrite par le code dans le rapport. Une action
  hors liste blanche, un projet inconnu, le chef lui-même ou un `kill-stalled`
  sans motif sont refusés.
- (server) Nature `action` à l'étape Comprendre (action directe du chef, seule
  ou avec des tâches).
- (docs) `docs/ROUTAGE-PROBLEMES.md` : suivi des 17 problèmes du pipeline
  Routage (chef) relevés les 9 et 10 octobre (inventaire du chef
  `p-20261010T194702-b47305`). Chaque problème a ses preuves, son statut et le
  code probablement concerné, et le document fixe l'ordre de traitement
  (groupe B d'abord). Décision de l'utilisateur : « Document
  I:\Dev\Chef\docs\ROUTAGE-PROBLEMES.md : vas, et on commence par s'attaquer
  a ca ». Documents seulement, aucun code.
- (server) `scripts/_test_chef_actions.mjs` (doublure
  `ORCH_CHEF_ACTION_RUNNER` ; une racine de test sans doublure n'exécute
  jamais un vrai script).

### Fixed
- (server) **« `taches.json` : aucune tâche » ne bloque plus le chef.** Une
  décomposition vide est acceptée, sans défaut, avec une raison
  (`aucun_dispatch`), des `actions` du chef ou une `question`. Sans aucun des
  trois, elle reste refusée, et le message dit quoi ajouter. Une tâche pour le
  chef ou un slot `chef-N` reste refusée.

### Changed
- (docs) Statuts des n° 7 et 9 de `docs/ROUTAGE-PROBLEMES.md` : corrigés en
  dev, non promus en prod.

## [0.69.0] - 2026-10-10

Demande de l'utilisateur : « Je maintiens que le routeur ne doit pas classer
une demande entiere alors qu'elle est deja decoupee. De toutes facons, il faut
commencer par : - le model essaie de trouver le sens global - si besoin
decouper en taches plus petites - trouver un sens et router les taches ainsi
trouvees une par une ». Développé sur la dev (« Mais ce dev devra etre fait sur
dev »).

### Changed
- (server) **Routage du chef : comprendre, découper, puis classer chaque
  tâche.** Le mode « demande » devient Lire → **Comprendre le sens global** →
  **Découper en tâches** → **Classer chaque tâche** → Affecter → Dispatcher →
  Rapporter. Avant, le message entier était classé avant d'être découpé : un
  message qui mêlait plusieurs tâches de natures différentes, ou une réponse
  courte à une offre du chef, pouvait finir en « lacune de pipeline ».
  - **Comprendre** (`sens.json`, case `routage.lire`) : `suite | taches |
    reponse | question`, avec le sens global. Aucun pipeline, et plus de
    « lacune » sur le message entier (refusée par le critère).
  - **Découper** (`taches.json`) : des tâches unitaires, un projet et une seule
    nature de travail chacune, sans pipeline. Seul un préfixe de l'utilisateur
    s'impose (champ `impose`). Un message impossible à découper avec certitude
    rend `"taches": []` et une `question`.
  - **Classer chaque tâche** (`classement.json`, étape de code `classer`) : un
    appel au model de la case `routage.classifier` **par tâche**, qui ne voit
    que sa tâche (`classifyTask`, `routingTaskPrompt` de
    `scripts/pipeline-classify.mjs`). Il rend le pipeline, le mode et la nature
    d'un développement (passée en `--kind` au lancement).
  - Une tâche ambiguë, ou dont le classement échoue, devient une question à
    l'utilisateur (`NEEDS_USER_INPUT`, jamais deviner). Une tâche qu'aucun
    pipeline ne couvre lève une lacune **sur cette tâche seulement** (son texte,
    son numéro). Les autres tâches partent. Une tâche qui attendait (« puis »)
    une tâche non lancée ne part pas, et la question le dit.
  - Les cases de la page Models ne changent pas. Une exécution Routage mise en
    pause par un moteur antérieur garde son ancien classement.

### Added
- (server) `scripts/_test_routage_split.mjs` : ordre des étapes ; message mixte
  (développement + opération git/version) → deux tâches classées séparément,
  aucune lacune ; suite courte qui répond à une offre du chef → aucune lacune ;
  tâche ambiguë, classement impossible, message impossible à découper → question.
- (server) Faux claude : `FAKE_CLAUDE_CLASSIFY_MAP` (réponse de classement par
  tâche) ; réponse par défaut de l'étape Comprendre (champ `sens`).

## [0.68.0] - 2026-10-10

Accord de l'utilisateur : « je te donne mon accord pour creer
orchestrateur-dev, vas-y quand c'est safe ». Objectif : « l'orchestrateur
actuel sera sur une version donnée du code alors que le nouveau musicien sera
sur une version au moins égale ou plus récente […] le code actuel (en prod sur
le musicien Orchestrateur) fera des bons quand ce sera utile ».

### Added
- (server) **Instance de dev séparée de la prod** : musicien
  `orchestrateur-dev` (`devOf: orchestrateur`, port 7778), clone indépendant
  `I:\Dev\orchestrateur-dev` sur la branche `dev`, parti de `v0.67.1`. La
  remote vers la prod est en lecture seule. Ses journaux restent dans son
  dossier. La prod reste figée sur son tag et n'avance que par bonds.
  Procédure de bond et de retour arrière : `docs/DEV-PROD.md`.
- (server) `scripts/dev-split.mjs` (`checkDevSplit`, CLI `check`) vérifie la
  séparation :
  - dossiers distincts ;
  - un dépôt git propre (jamais un worktree de la prod) ;
  - la branche `dev`, qui contient le tag de la prod ;
  - aucune remote qui pousse dans la prod ;
  - un port propre (jamais 7777 ni le port d'un autre projet) ;
  - des journaux hors de la prod ;
  - les entrées du fleet ;
  - des jetons distincts.
- (server) `regression.mjs --port <n>` : instance de test sur un port fixe,
  par exemple l'instance de dev durable
  (`--keep --no-suites --no-browser --port 7778`). Un port 7777 ou occupé est
  refusé (`checkFixedPort`).
- Recette : `scripts/_test_dev_split.mjs`, sur fixtures et sur l'installation
  réelle.

### Changed
- `_test_user_requirements.mjs` : l'instance de dev de l'orchestrateur
  (`devOf: orchestrateur`) n'est pas un projet privé. Son nom peut donc
  figurer dans le registre.

### Notes
- Le serveur en service (0.55.0) n'a pas été redémarré, à la demande de
  l'utilisateur. `dispatch.mjs` connaît déjà le nouveau musicien. Le
  dashboard, `/api/dispatch`, la file et le réveil du chef ne le verront
  qu'après le prochain redémarrage.

## [0.67.1] - 2026-10-10

Demande de l'utilisateur : « La clé de dédoublonnage ne garde que les 120
premiers caractères de la demande : manifestement mauvaise methode, trouves en
une autre ». Incident réel : dans une exécution du Routage, la tâche 4 a été
écartée comme doublon de la tâche 3 (même début de texte, travail différent),
sans alerte ni trace, et elle a été perdue. Son `dispatch.json` la donnait même
comme « en attente ».

### Fixed
- (server) **Dédoublonnage des tâches du Routage sur une identité explicite,
  jamais sur un début de texte** (`scripts/routage-pending.mjs`, `identities`).
  Deux entrées sont le même travail si elles ont l'une de ces identités :
  1. **la même tâche du même Routage** (`run#n`) : rattrape un re-dispatch,
     même reformulé ;
  2. **la reprise de la même exécution en pause** du même projet ;
  3. **le même contenu** : empreinte SHA-256 du **texte complet** normalisé,
     plus le projet, le pipeline, le mode et le projet attendu. Rattrape le
     même travail remis en file par un autre Routage (réveil rejoué).
  - Deux tâches qui ne partagent que leur début ont des empreintes
    différentes : elles sont **toutes les deux gardées**. Le même texte avec
    un autre mode n'est pas un doublon.
  - Choix : la référence de tâche seule ne bloquerait pas un réveil rejoué, qui
    crée un nouveau Routage. L'empreinte seule laisserait passer un re-dispatch
    reformulé. Les deux ensemble couvrent les deux cas, sans jamais comparer un
    préfixe.
- (server) **Plus aucun doublon écarté en silence.** Chaque doublon donne son
  motif et l'entrée gardée. Il est ajouté à
  `logs/routage-pending-duplicates.ndjson` et **signalé au chef** aussitôt
  (`/api/notify`, `source: routage-duplicate`, avec la liste des tâches
  écartées). Il figure aussi dans `dispatch.json.duplicates`. La libération
  (`releaseReady`) trace de même un éventuel jumeau d'ancien format, lancé une
  seule fois.
- (server) **`dispatch.json.waiting`** ne liste que ce qui est vraiment en
  file. Il était calculé avant `addPending`.
- (server) **Une dépendance attend SA tâche.** La tâche attendue était
  reconnue dans le log à ses 60 premiers caractères (même défaut). Elle l'est
  maintenant à l'empreinte de son texte complet (`after.hash`, `textHash`).
  Les entrées d'avant gardent l'ancienne correspondance.

### Tests
- `scripts/_test_routage_dedupe.mjs` (18 contrôles) :
  - tâches 3 et 4 au même début de 200 caractères, les deux gardées ;
  - vrais doublons écartés, journalisés et décrits (re-dispatch reformulé,
    réveil rejoué), autre mode gardé ;
  - dépendance non libérée par la tâche au même début ;
  - jumeaux libérés une seule fois ;
  - de bout en bout avec le vrai `dispatch.mjs` et le Routage du chef : tâches
    2, 3 et 4 en attente, puis le même Routage relancé : rien de remis en
    file, trois doublons dans `dispatch.json`, au chef et dans le journal.

## [0.67.0] - 2026-10-10

Demande de l'utilisateur : « Je vois dans le journal d'activite qu'une des
dernieres de l'orchestrateur affiche : Demande non visible dans le log (tour
lancé sans demande écrite) / Je veux qu'il y ai toutes les logs ».

**Constat** : chaque chemin de lancement écrivait déjà sa demande (`user_prompt`
de `dispatch.mjs` ou du moteur de pipeline). Les entrées « Demande non visible »
venaient de la **lecture** : le journal ne savait pas à quel tour rattacher une
ligne. Sur toute la flotte, 506 tours sans demande. Causes, par ordre
d'importance :
1. **Deux tours du même musicien en même temps.** Cas récent d'orchestrateur,
   le 2026-10-10 à 07:34Z :
   - le drain de la file (`--no-queue-if-busy`) et deux dispatches lancés à la
     même seconde contournaient la vérification « occupé » ;
   - cette vérification lisait le `.pid` du CLI, écrit seulement plusieurs
     minutes plus tard, après la classification ;
   - leurs lignes s'entremêlaient dans le même log, et le `result` de l'un
     clôturait le tour de l'autre ;
   - les deux reprenaient aussi la même session ;
   - certaines lignes JSON étaient coupées en deux.
2. **Fin d'un tour écrite après son `result`** : bascule de fournisseur,
   `result` d'erreur de `dispatch.mjs` (model indisponible, limite, arrêt),
   reprise du CLI après une tâche d'arrière-plan.
3. **Exécution de pipeline lancée par le chef** : demande sourcée sans
   `init`, restée « en attente » dans le journal.
4. **stderr du CLI écrit brut dans le JSONL** (259 lignes dans la flotte),
   invisible et parfois collé à la ligne JSON suivante. Celui de codex n'était
   pas journalisé du tout.

Le serveur en service n'est pas en cause pour l'entrée signalée : elle vient de
la concurrence des tours. En revanche, le journal servi par le dashboard est
calculé par le `turn-core.js` chargé au démarrage du serveur. Les corrections
de lecture n'y apparaîtront qu'après son redémarrage.

### Fixed
- (server) **Chaque ligne d'un tour porte son identifiant** (`orch_turn`).
  Il est posé par `dispatch.mjs` sur tout ce qu'il écrit : flux du CLI, de
  codex, `musicianLog`, événements du moteur de pipeline et du mode double.
  La relecture du mode double hérite de l'identifiant de son parent. Le
  journal (`turn-core.js`) rattache chaque ligne à son tour, même
  entremêlée ou écrite après le `result`.
- (server) **Journal, anciens logs (sans identifiant)** :
  - la demande sourcée d'une exécution de pipeline ouvre son tour ;
  - un `result`, un message ou un `init` orphelins (après bascule de
    fournisseur, notification de tâche ou erreur tardive) prolongent le tour
    précédent au lieu d'en ouvrir un sans demande ;
  - sur la flotte, on passe de 506 tours sans demande à 46. Les 46 restants
    sont des tours anciens (avant le 5 octobre), lancés sans demande écrite
    par d'anciennes versions : rien ne permet de la retrouver.
- (server) **Le stderr du CLI et de codex devient des événements
  `system/stderr`** (ligne par ligne, avec `origin`). Ils sont lisibles et ne
  collent plus jamais à une ligne JSON.
- (server) **Un musicien, un tour : verrou de tour** (`logs/<p>.turnlock`).
  - Création exclusive, avant toute écriture ; libéré à la sortie ; repris si
    son propriétaire est mort.
  - Un dispatch qui le trouve tenu attend la fin du tour en cours, ou se met
    en file s'il le demande. Le drain de la file compris, jamais deux tours
    en parallèle.
  - Le chef en est exempté : son pool fait tourner plusieurs tours exprès.
  - Réglages de test : `ORCH_TURN_LOCK_WAIT_MS`, `ORCH_TURN_LOCK_POLL_MS`.
- La mise en file depuis `dispatch.mjs` passe par `ORCH_PORT` (jamais 7777 en
  test).
- Libellé du journal pour un tour très ancien : « absente de la partie du log
  lue (tour ancien…) ».

### Tests
- `scripts/_test_turn_logs.mjs` (25 contrôles) :
  - journal : tours entremêlés, suite après le `result`, pipeline lancé par
    le chef, anciens logs ;
  - vrai `dispatch.mjs` sur chaque chemin de lancement (direct, session
    neuve, drain, `[CHEF_ANSWER]`, `[CALLBACK_WAKE]`, codex, stderr,
    exécution de pipeline, « continuer », réponse à une pause) : demande
    écrite, toutes les lignes marquées du même tour, aucune ligne illisible ;
  - verrou : un second lancement attend la fin du premier, sans
    entremêlement, et un verrou mort est repris.
- Faux claude : `FAKE_CLAUDE_STDERR` (stderr sans retour à la ligne).

## [0.66.0] - 2026-10-10

Demande de l'utilisateur : « Ce n'est pas une recherche de mot qui pourra faire
un routage efficace, c'est une recherche de sens que seul un modele peut faire ».
Tout le routage et tout le classement par mots-clés sont supprimés. Seul le
model de la case `routage.classifier` décide.

### Removed
- (server) **Classifieur à règles `règles-v1`** (`pipeline-observe.mjs`) :
  tables de mots-clés pondérés par pipeline, détection de question ou de
  demande d'action, verbes de production média, mots « lourd » et « léger »,
  et `classify()`. Il servait de **repli** au classement par model (case vide,
  model en échec), au mode d'un `--pipeline dev` sans `--mode`, au journal
  d'observation et au terminal routé.
- **Détection des lacunes par mots** (`detectGap`, `significantWords`) et
  **mots-clés appris des lacunes acceptées** (`classifierExtras`,
  `keywords`). Une lacune n'est plus « reconnue par les mots … ».
- **`devKind`** (nature bugfix / mécanique / simple devinée par mots) et
  **`isDeliveryFix`** (constat de revue retrié par mots).
- **Regex de variantes** des étapes Images, Vidéo et Audio.
- **Mots d'arrêt** (`STOP_WORDS`, `detectStopWord`) de
  `src/interrupt_policy.mjs` (non branchés dans le serveur).

### Changed
- (server) `classifyEntry` décide **par le sens** : pipeline, mode, nature
  d'une demande de dev et lacune proposée, pris en compte avec les choix
  explicites déjà faits. Les pipelines proposés au model incluent les
  lacunes acceptées, par leur description.
- (server) **Model indisponible, case vide ou réponse invalide : une pause
  avec question**, jamais un repli. La demande est gardée dans
  `logs/<projet>.a-classer.json`, donc aucun message n'est perdu. Réponses :
  - « continuer » : nouvel essai ;
  - un préfixe seul, par exemple « /dev /léger » : appliqué à la demande
    gardée ;
  - « abandonner » : la demande est oubliée.
- (server) Une variante d'étape média est choisie par le model
  (`chooseOption`). En cas d'échec, l'exécution se met en pause
  `classifier`, et « continuer » réessaie.
- (server) Le terminal routé fait classer toute ligne sans choix explicite par
  le model. Une Discussion est transmise ; sinon, ou si le classement échoue,
  une confirmation est demandée.
- (server) Le journal d'observation ne garde que le choix explicite (« à
  classer » sinon). La page Models le dit (« Aucun classement par
  mots-clés »).
- `dispatch.mjs` : nouveau drapeau `--kind simple|bugfix|mecanique` (nature
  explicite). Le moteur refuse une demande de dev sans nature.
- **Gardés**, car ce sont des choix explicites et non des recherches de mots :
  préfixes `/dev`, `/complet`, `/discussion`…, drapeaux, entrées système,
  `!`/`#`, `!interrupt`, réponses aux pauses, identifiants d'exécution cités,
  sentinelles.

### Tests
- `scripts/_test_no_lexical_routing.mjs` (32 contrôles) :
  - scan statique des modules (aucune mécanique de mots-clés) ;
  - échec du model donne un échec explicite ;
  - avec le vrai `dispatch.mjs` : pause sans perte de message, puis
    « continuer », préfixe ou « abandonner » ;
  - nature et lacune données par le model ;
  - variante choisie par le model, ou pause.
- Réécrits pour la nouvelle règle : `_test_pipeline_observe.mjs`,
  `_test_pipeline_gaps.mjs`, `_test_pipeline_entries.mjs` (l'échec du model
  donne une pause, le terminal passe par le model) et les parcours HTTP
  `pipeline-observe`, `pipeline-gaps`, `pipeline-all-entries` et
  `terminal-routing`.
- Les suites qui comptaient sur le repli par règles affectent la case
  `routage.classifier` ou font un choix explicite.
- `_test_pool_chef_dispatch.mjs` ne lit plus que la fin de
  `logs/orchestrateur.jsonl`, qui dépassait la taille maximale d'une chaîne.

## [0.65.0] - 2026-10-10

Règle de l'utilisateur : « tout problème détecté doit bloquer une livraison et
être rapporté immédiatement ». Elle répond non à la question « ne bloquer la
livraison que pour les défauts graves (P1) ? ».

### Changed
- (server) **Tout défaut bloque la livraison**, quelle que soit sa gravité :
  P1, P2, P3, constat sur la doc, le registre ou le CHANGELOG, critère non
  rempli, test rouge, scan. Ni un commit d'item ni le commit final ne partent
  tant qu'un défaut n'est pas corrigé ou explicitement accepté. Exceptions
  supprimées :
  1. **Constats de relecture non testables remis à Livrer sans bloquer**
     (`hors_tdd`, `isDeliveryFix`, 0.50.1). Ils sont maintenant corrigés par
     une étape de correction (`vert`), puis l'item est relu avant sa
     livraison. En léger, la relecture renvoie à « écrire le code ». Ils ne
     deviennent toujours pas des tests et ne consomment pas la limite de
     tests.
  2. **Verdict ramené à « ok »** quand la relecture ne listait que des
     constats de doc. Une Revue « problèmes » sans aucun défaut listé est
     désormais refusée.
  3. **Seuil de gravité de l'audit** : seules les failles hautes ou moyennes
     étaient corrigées et re-vérifiées. Toutes le sont, y compris les basses.
  4. **Rédaction** : « RIEN_A_METTRE_EN_FORME » permettait d'ignorer les
     corrections listées par la relecture. C'est refusé tant qu'elles
     existent (critère `applies`), sauf pour un texte qui ne vit que dans
     l'artefact.
- (server) **Rapport immédiat** (`reportDefects`). Dès qu'un défaut est
  détecté, l'événement `system/pipeline_defect` est écrit dans le log du
  musicien (projet, exécution, étape, item, gravité, description). Une
  notification part au chef (`source: pipeline-defect`, visible dans son fil
  sur le tableau de bord et l'app, notification de bureau). C'est fait avant
  que le moteur continue. Sources :
  - Revue ;
  - essai d'étape refusé ;
  - failles de l'audit ;
  - points restants d'une boucle de vérification ;
  - scanner en erreur ;
  - suite rouge en précondition.
- (server) **« accepter »** : nouvelle réponse aux pauses de revue (`review`
  et `items_blocked` pour un item mis de côté en revue). L'utilisateur
  accepte les défauts restants : l'item ou l'exécution est livré,
  l'acceptation est tracée (`pipeline_defect_accepted`), et Livrer reçoit les
  défauts acceptés pour les noter dans le CHANGELOG (problèmes connus).
- Frise du volet : « ⚑ N défaut(s) signalé(s), livraison bloquée… »
  (`turn-core.js`, `activite.js`). Le journal servi demande un redémarrage
  du serveur.

### Tests
- `scripts/_test_defect_blocks.mjs` (19 contrôles, vrai `dispatch.mjs`) :
  - défaut P2 et constat de doc d'un item : signalés au chef au moment de la
    détection, item livré seulement après correction et nouvelle Revue ;
  - essai refusé signalé avant le nouvel essai ;
  - défaut jamais corrigé : item jamais livré, puis « accepter » ;
  - léger ;
  - audit sans seuil ;
  - correction de relecture non sautable.
- `_test_pipeline_gates.mjs` (section 11) et le parcours HTTP
  `pipeline-pause-clear` décrivaient l'exception 0.50.1 que la règle
  supprime. Ils vérifient maintenant que le constat est signalé et corrigé
  avant la livraison, sans pause, et qu'il ne devient jamais un test.

## [0.64.1] - 2026-10-10

Incident : les étapes de pipeline numérotées à 3 chiffres sont refusées par
`dispatch.mjs`.

### Fixed
- (server) **Clés d'étape à 3 chiffres ou plus acceptées.** Le moteur nomme
  ses étapes `String(nombre d'étapes + 1).padStart(2, '0')`, donc `100-vert`
  dès la 100ᵉ étape. Deux validateurs n'acceptaient qu'exactement 2
  chiffres. Ils acceptent maintenant de 2 à 6 chiffres :
  - `--pipeline-step` dans `scripts/dispatch.mjs` ;
  - `STEP_KEY_RE` dans `scripts/pipeline-engine.mjs`.

  Une clé à 1 chiffre reste refusée. Aucune autre validation ni aucun tri ne
  lit le numéro d'une clé d'étape : seuls les dossiers d'exécution sont
  triés.
- Actif tout de suite, sans redémarrage (`dispatch.mjs` et le moteur sont
  relus à chaque tour). Une exécution en pause sur une étape au-delà de la
  99ᵉ repart avec « continuer » : la prochaine étape porte la clé suivante,
  par exemple `114-vert`.

### Post-mortem
- **Impact.** Une exécution « Développement complet » d'un projet de la
  flotte est en pause depuis le 2026-10-09 à 22:41 UTC. Ses étapes 100-vert à
  113-vert ont toutes été refusées en code 64 avant tout appel au model.
- **Cause.** La validation à 2 chiffres date de la 0.48.0. Aucun test ne
  dépassait 99 étapes : une exécution longue (29 items, plusieurs tours de
  revue et de nouveaux essais) l'a atteinte pour la première fois.
- **Ce qui a aggravé.** Jusqu'à la 0.61.1, ce refus était compté comme une
  erreur de lancement du model : 14 essais avec attentes progressives, puis
  une pause qui disait « le model n'a rien produit ». Depuis la 0.61.1, il est
  nommé tel quel et met l'exécution en pause tout de suite.
- **Correction et protection.** Les deux validateurs sont corrigés.
  `_test_step_key_3digits.mjs` couvre :
  - la règle ;
  - le vrai `dispatch.mjs` avec `100-vert` et `113-vert` ;
  - une exécution en pause avec 113 étapes, qui repart avec « continuer »
    (étape `114-vert`) jusqu'à Livrer.

  Le test échoue sur la 0.64.0 (6 contrôles) et passe sur la 0.64.1.
- **À retenir.** Un identifiant produit par un compteur ne doit pas être
  validé avec une largeur fixe. Les validateurs de clés s'alignent sur le
  producteur (`padStart(2)`, donc « au moins 2 chiffres »).

### Tests
- `scripts/_test_step_key_3digits.mjs` (9 contrôles, vrai `dispatch.mjs`).

## [0.64.0] - 2026-10-10

Décision de l'utilisateur, « c+d », partie c : « Livraison par item : chaque
item est relu et livré séparément, dans son propre commit. Un défaut ne bloque
que son item ». Cette version fait la **tâche 4, la livraison**. Elle termine
les quatre tâches « c+d » (0.61.0 à 0.64.0).

### Changed
- (server) **Développement complet : un commit par item**
  (`scripts/item-delivery.mjs`, moteur).
  - Dès qu'un item passe sa propre Revue, l'orchestrateur le commite dans son
    propre commit, avant l'item suivant. L'item est livré avec les cases
    `(revue item N)` que sa Revue lui a rattachées, une fois cochées. Le
    message est `feat(item N): <texte de l'item>`. Ce commit est fait par le
    code, jamais par le model, sans `.claude/` ni les artefacts. Les points
    d'étape du mode double sont repliés dans ce commit.
  - **Version, CHANGELOG et ligne d'exigence : un commit de version en fin
    d'exécution**, posé sur les commits d'items. L'étape Livrer reçoit la
    liste des items livrés et de leurs commits, et ne refait rien. Ses
    vérifications portent sur ce seul commit (version incrémentée depuis le
    dernier item livré).
  - Pourquoi pas une version par item ?
    - Un numéro de version identifie une livraison, et une demande de
      l'utilisateur est l'unité du registre des exigences : une demande
      verbatim donne une ligne.
    - Une version par item produirait N numéros, N entrées de CHANGELOG et N
      lignes identiques pour une seule demande, avec des « versions »
      intermédiaires qui n'en sont pas.
    - Les commits d'items restent atomiques et annulables un à un
      (`git revert <commit de l'item>`). Le commit de version est le seul
      endroit qui les décrit.
  - **Un item bloqué ne bloque que lui.** Ses propres limites sont : revue
    (tours épuisés), tests en trop, ou 4a/4b/4c, ou sa Revue, refusés après
    tous les essais. Quand l'une est atteinte, l'item est **mis de côté** :
    - son travail (et celui de ses cases rattachées) est gardé dans
      `logs/runs/<run>/aside-item-N.patch` ;
    - seuls ses fichiers sont remis comme au dernier item livré ;
    - les autres items continuent et sont livrés.
  - En fin d'exécution, ce qui a été livré reçoit d'abord sa version. Ensuite
    l'exécution se met en pause `items_blocked`. Le message liste les items
    livrés (commits, version) et les items mis de côté, avec la raison et
    l'emplacement de leurs modifications.
  - **« continuer »** reprend chaque item mis de côté, un à un, là où il
    s'était arrêté, avec une allocation de plus (un tour de revue pour une
    limite de revue). Ses modifications sont réappliquées, fusionnées si
    besoin avec le travail livré depuis. Il est livré à son tour, puis une
    nouvelle version est faite.
  - Si la réapplication ne passe plus, l'exécution se met en pause
    `aside_conflict`, avec le projet laissé intact.
  - « abandonner » et « simplifier » disent ce qui reste livré et où sont
    gardées les modifications des items mis de côté.
  - Les limites globales (nombre d'items, durée, model indisponible) mettent
    toujours toute l'exécution en pause, comme avant.
  - Une exécution mise en pause par un moteur antérieur (sans
    `itemDelivery`) garde son commit unique. La montée léger → complet livre
    le travail léger dans son propre commit, puis chaque item.
  - Résultat final : la liste des commits d'items, puis la version.
    Événements `pipeline_item_delivered`, `pipeline_item_aside` et
    `pipeline_item_resumed`.

### Tests
- `scripts/_test_item_delivery.mjs` (28 contrôles, vrai `dispatch.mjs`) :
  - briques git : commit sans `.claude/`, mise de côté, réapplication,
    conflit ;
  - un commit par item, dans l'ordre, chacun aussitôt après la Revue de son
    item ;
  - le commit de l'item 2 contient sa case rattachée ;
  - une seule version ;
  - item 2 bloqué en revue : items 1 et 4 livrés et versionnés, item 2 gardé
    hors du projet, puis « continuer », item 2 livré et nouvelle version ;
  - item refusé en 4a mis de côté, puis « abandonner » ;
  - montée en complet ;
  - exécution d'un ancien moteur.
- `_test_pipeline_gates.mjs`, `_test_item_review.mjs` et le parcours HTTP
  `pipeline-tdd` suivent le nouveau comportement :
  - un commit par item, puis la version ;
  - une limite propre à un item met cet item de côté, puis pause
    `items_blocked` qui en donne la cause.

  Les contrôles gardent leur intention : la pause est prévenue (log, tableau
  de bord, chef) et sa cause nommée.

## [0.63.0] - 2026-10-10

Décision de l'utilisateur, « c+d », partie c : « Livraison par item : chaque
item est relu et livré séparément, dans son propre commit. Un défaut ne bloque
que son item ». Cette version fait la **tâche 3, la Revue seulement**. La
livraison reste un commit unique : c'est la tâche suivante.

### Changed
- (server) **Développement complet : une Revue par item** (`scripts/item-review.mjs`,
  moteur).
  - La Revue d'un item a lieu juste après sa boucle 4a → 4b → 4c. Il n'y a plus
    de Revue de toute l'exécution : le plan complet devient Comprendre →
    Concevoir → Liste de tests → boucle (4a → 4b → 4c → Revue de l'item) →
    Livrer.
  - **Diff de l'item seulement** : un arbre git du dossier de travail est pris
    au début de l'item, puis au moment de la Revue. Il passe par un index
    privé sous `logs/runs/<run>/`, sans jamais toucher l'index du projet.
    `diff.patch` contient `git diff <début> <maintenant>`, hors artefacts et
    `.claude/`. La consigne porte `REVUE_ITEM=<n>` et dit de ne juger que cet
    item. Si le diff ne peut pas être isolé, le diff complet est donné et la
    consigne le dit.
  - **Défaut = case rattachée à cet item** : `- [ ] (revue item N) (tests: K) …`
    est insérée juste après la dernière case de l'item. Elle est donc traitée
    avant les items suivants, et ne décale jamais un item déjà commencé.
    L'item et ses cases rattachées forment un groupe, relu de nouveau une fois
    toutes ses cases cochées, sur le diff du groupe.
  - **Les autres items ne sont jamais relus de nouveau** à cause d'un défaut
    d'un autre item.
  - **Tours de revue comptés par item** (`itemReviewRounds`, limite
    `reviewRounds` = 2). Au-delà, la pause `review` nomme l'item. Un
    « continuer » accorde un tour de plus à cet item seulement
    (`itemReviewBudgets`).
  - Montée léger → complet : la Revue prévue après la boucle est retirée. Le
    travail léger est relu seul d'abord (groupe 0, diff depuis le départ),
    puis chaque item.
  - Frise : la Revue fait partie de la boucle de chaque item. Chaque Revue
    porte le numéro de l'item relu (« 5 Revue de l'item N »). Nouvel événement
    `pipeline_item_reviewed` quand il n'y a rien à corriger.
  - Une exécution mise en pause par un moteur antérieur garde sa Revue de
    toute l'exécution (pas de drapeau `itemReview`).

### Tests
- `scripts/_test_item_review.mjs` (29 contrôles, vrai `dispatch.mjs`) :
  - la Revue de chaque item ne voit que son diff ;
  - un défaut de l'item 2 ne relance la Revue ni de l'item 1 ni des suivants ;
  - la case rattachée est placée juste après l'item ;
  - compteur par item : un défaut sur deux items avec 1 tour permis, sans
    pause ; pause qui nomme l'item, puis « continuer » pour lui seul ;
  - montée léger → complet.
- Faux claude : `FAKE_PIPE_REVIEW_ITEM=<k>[:n]` et `FAKE_PIPE_REVIEW_LOG`.
- `_test_pipeline_gates.mjs`, `_test_tests_per_item.mjs` et le parcours HTTP
  `pipeline-tdd` suivent le nouvel enchaînement (une Revue après chaque item)
  et la forme `(revue item N)`. Les contrôles gardent leur intention. Le
  parcours HTTP accepte encore l'ancien enchaînement pour un état du code
  antérieur.

## [0.62.0] - 2026-10-10

Décision de l'utilisateur, « c+d », partie d, étape 2 : « le code vérifie
ensuite que ce nombre est respecté ». Depuis 0.61.0, chaque case de `tests.md`
annonce `(tests: N)`. Le moteur compte maintenant les tests réellement écrits
pour chaque item.

### Added
- (server) **Tests écrits par item ≤ tests annoncés** (`scripts/item-tests.mjs`,
  `checkItemTests` dans `scripts/pipeline-engine.mjs`).
  - Méthode de comptage : un test = une déclaration de cas de test dans un
    fichier de test du projet. JS/TS : `test(…)` et `it(…)`, avec `.only`,
    `.skip`, `.each`. Python : `def test_…`. Kotlin/Java : `@Test`. Go :
    `func TestXxx(`. Le compte par fichier est pris au début de l'item. Les
    tests de l'item sont la somme des hausses par fichier : un test retiré
    ailleurs ne compense pas.
  - Contrôle à l'étape 4a, la seule qui écrit des tests (4b et 4c ne peuvent
    pas toucher aux tests). Un dépassement refuse l'essai avec « l’item n° k
    annonçait N test(s), mais M ont été écrits : … doit être redécoupé en
    items plus petits ». Après la limite d'essais : pause, item non coché.
  - Contrôle de nouveau avant de cocher l'item (`@check`) : un dépassement
    met en pause (`item_tests`, recommandation « simplifier »). Il n'y a
    jamais d'acceptation silencieuse.
  - Un item DEJA_COUVERT reste accepté sans nouveau test, dans la limite
    annoncée.
  - Un item sans déclaration (liste antérieure à 0.61.0) ou commencé avant
    0.62.0 n'est pas vérifiable : c'est signalé dans l'événement, jamais
    refusé.
  - `pipeline_item_done` porte `tests: {declared, written}`.
  - Actif dès le prochain dispatch, sans redémarrage.
  - Faux claude : `FAKE_PIPE_ITEM_EXTRA_TESTS=<e>[:n]`, `FAKE_PIPE_DECL=two`.
  - Recette : `scripts/_test_item_tests.mjs`.

## [0.61.1] - 2026-10-10

Signalement de l'utilisateur : « Tu dis que le model n'a rien produit, mais tu
n'expliques pas pourquoi il faut etre plus clair sur les causes ». Une pause
disait « claude-sonnet-5-5 n'a rien produit 14 fois de suite » et recommandait
« tester le model ». En réalité, `dispatch.mjs` avait refusé de lancer l'étape
(`--pipeline-step invalide : …:113-vert`, code 64) avant tout appel au model.

### Fixed
- (server) **Refus de lancement par `dispatch.mjs` : la cause est nommée**
  (`dispatchRefusal`, `scripts/model-backoff.mjs`). Signature : sortie non
  nulle, une ligne `[dispatch] <raison>` sur stderr, et aucun événement dans
  le log d'étape (`dispatch.mjs` s'arrête à la lecture de ses arguments).
  - L'étape est classée `launch_refused`, avec le motif « le lancement a été
    refusé par dispatch.mjs avant d'appeler le model (code N) : <raison> ».
  - Ce contrôle passe **avant** celui des erreurs de lancement (0.60.0).
  - **Pause immédiate** `launch_refused`, sans attentes progressives, puisque
    le refus est déterministe.
  - Le message dit que le model n'a pas été sollicité et que c'est
    l'orchestrateur qu'il faut corriger. Il donne le journal stderr de
    l'étape et ne propose que « continuer », après correction, ou
    « abandonner ».
  - **Jamais** « le model n'a rien produit », « tester le model » ni
    « changer le model ».
  - Frise du tableau de bord : « ⛔ lancement refusé par l'orchestrateur ».
- **Non traité ici**, comme demandé : la cause du refus `113-vert`
  (validation à 2 chiffres de `--pipeline-step`, `dispatch.mjs:258`) et le
  classement des limites d'usage.
- `dispatch.mjs` : simulation de refus pour les tests seulement
  (`ORCH_FAKE_STEP_REFUSAL=1`), qui passe par le même `die()` que les vrais
  refus.

### Tests
- `scripts/_test_launch_refused.mjs` (12 contrôles) :
  - la règle, sur le vrai message de l'erreur `113-vert` ;
  - un refus de bout en bout avec le vrai `dispatch.mjs` : une seule
    tentative, cause nommée, pause immédiate, model jamais lancé, aucun
    « rien produit » ni « tester / changer le model ».

## [0.61.0] - 2026-10-10

Décision de l'utilisateur : « c+d », pour imposer des tâches atomiques dans le
pipeline Développement. Contexte : une exécution a tourné 3 h, en 98 étapes
et 6 tours de Revue, parce que ses 15 cases de tests regroupaient chacune 5 à
10 comportements. Cette version livre la **partie d, étape 1** : la
déclaration et son contrôle à l'étape Liste de tests. La vérification après
coup (tests réellement écrits) et la livraison par item (c) viendront
ensuite.

### Added
- (server) **Nombre de tests annoncé par case** (`pipeline-engine.mjs`) :
  - chaque case ouverte de `tests.md` doit porter `(tests: N)`, par exemple
    `- [ ] (tests: 1) « lentille » trouve « Lentilles »` ;
  - la Liste de tests est **refusée** si une case n'a pas de déclaration,
    déclare 0, ou dépasse le plafond. Le message nomme les cases fautives et
    demande de les redécouper (un comportement par case, vérifiable par 1 à N
    tests) ;
  - les essais refusés suivent la règle habituelle : 2 refus, puis pause.
  - Plafond : **2 par défaut** (`LIMITS.testsPerItem`), réglable par
    `ORCH_PIPE_TESTS_PER_ITEM`.
  - La consigne de l'étape explique le format et le découpage.
- (server) **Même règle pour les défauts de la Revue** en mode complet, qui
  deviennent des cases `(revue)` : chaque entrée de `revue.json` commence par
  `(tests: N)` (la forme `{"text", "tests"}` est aussi acceptée), sinon la
  Revue est refusée avec le même message. En mode léger, ces défauts vont à
  l'étape « écrire le code » sans passer par `tests.md` : rien n'est exigé.
- `parseItems` expose `declared`, avec les fonctions `declaredTests`,
  `declarationProblems` et `declarationWhy`.
- Les cases déjà cochées et les exécutions déjà passées par la Liste de tests
  ne sont pas concernées. Seules les nouvelles Revues en mode complet exigent
  la déclaration.

### Tests
- `scripts/_test_tests_per_item.mjs` (19 contrôles, vrai dispatch). Il
  vérifie :
  - le format et le plafond par défaut ;
  - la consigne réellement envoyée au model ;
  - le refus d'une case sans déclaration, puis la correction ;
  - le refus d'une case qui annonce 3 tests ;
  - le plafond réglable ;
  - la pause après 2 refus, sans aucune case lancée ;
  - les cases `(revue)` déclarées ou refusées, et le mode léger non concerné.
- Faux claude : déclaration écrite par défaut, avec les variantes
  `FAKE_PIPE_DECL=none|over[:n]` et `FAKE_PIPE_REVIEW_DECL=none|over[:n]`.

## [0.60.0] - 2026-10-09

Demande de l'utilisateur : « il faut une reaction aux Erreurs 1 (quand le model
est temporairement indisponible) […] Apres deux erreurs, il faut un timeout
avant de recommencer deux fois […] On augmente le timeout de 10s a chaque
fois. Et on donne a l'utilisateur le choix : lancer un test sur le model,
changer de model, forcer un nouvel essai ».

**Cause réelle de l'incident à l'origine de la demande** : les deux « erreurs
1 » de l'étape « décomposer » de p-20261009T193025-d2f51b, à 19:31 UTC, ne
venaient pas du model. `dispatch.mjs` était alors dans un état intermédiaire du
chantier 0.58.0 : l'appel `stampResultLine()` était branché avant que la
fonction existe. Un tour d'étape, qui n'a pas de portier de langue, plantait
dès la première ligne du CLI (`ReferenceError`), avec le code 1 et sans aucune
sortie. Le cas est reproduit dans une copie, et corrigé depuis `d0ed9eb`. La
même case avait réussi avant et après.

### Added
- (server) **Attentes progressives sur les erreurs de lancement d'une étape**
  (`scripts/model-backoff.mjs`, moteur).
  - **Erreur de lancement** : le model n'a jamais travaillé (`isLaunchFailure`).
    Trois cas :
    - le tour meurt sans rien écrire ;
    - le CLI meurt sans avoir servi, refusé « sans result », hors limite de
      session et hors substitution ;
    - un result en erreur passagère d'API (5xx, 529, overloaded, délai,
      réseau) avant tout travail.
  - **Restent une pause immédiate**, comme avant : un model inconnu ou retiré,
    un model qui a démarré puis échoué, une limite de session.
  - **Le refus sur critère** reste compté comme avant.
  - **Règle** : les erreurs de lancement ne comptent pas dans la limite de
    2 essais. Toutes les 2 erreurs consécutives, l'exécution attend palier ×
    10 s : **10 s, 20 s, 30 s…** Elle réessaie ensuite 2 fois **le même
    model**, relu dans la page Models à chaque essai : il ne change que si
    l'utilisateur change la case.
  - **Plafond** : 6 paliers (dernière attente 60 s, 3 min 30 au total). Ensuite,
    pause `launch`, avec les choix « continuer », « tester le model »
    (recommandé), « changer le model » (la case est nommée) et « abandonner ».
  - Événements : `pipeline_backoff` (palier, délai, échéance, case),
    `pipeline_backoff_end` et `pipeline_model_test`. `run.json.backoff` décrit
    l'attente en cours. Le chef reçoit
    `[PIPELINE — <projet> — <run>] ⏳ …` avec les commandes.
- (server) **Les 3 choix pendant l'attente** :
  - **tester le model** : `scripts/model-test.mjs`. Il réutilise les appels
    existants : `oneShotClaude` (celui de « Tester la langue », avec
    l'isolation exacte d'une étape) et `chatCompletion` pour OpenRouter et
    NVIDIA. Il écrit `logs/model-tests/<horodatage>-<model>.log` : commande,
    code de sortie, durée, model servi, verdict, stderr et stdout complets ;
  - **changer de model** : la case concernée est indiquée (page Models) ;
  - **réessayer tout de suite**.

  Le canal est un fichier de contrôle de l'exécution (`backoff-control.json`) :
  - pour le chef, sans redémarrage : `node scripts/model-backoff.mjs <run>
    status|retry|test` ;
  - pour le tableau de bord, **après redémarrage** :
    `POST /api/pipeline-runs/:run/backoff {action: retry|test}` (même origine),
    `GET /api/model-tests/:name` (le journal), et dans la frise un bloc
    d'attente avec « 🔬 Tester le model », « ⇄ Changer de model (case …) » et
    « ↻ Réessayer maintenant ».

  Sans choix, l'attente continue toute seule.
- (server) Réponse « tester le model » à une pause : le test est lancé, son
  journal est rapporté, et l'exécution reste en pause.
- (server) Le stderr de chaque tour d'étape est gardé
  (`logs/runs/<run>/<clé>.stderr.log`) : c'est la seule trace d'un tour mort au
  lancement.

### Changed
- `oneShotClaude` (`language.mjs`) renvoie aussi sa trace brute (`raw` : commande,
  code, durée, stdout, stderr) et le model servi. Ajout seulement : aucun
  appelant n'est changé.

### Tests
- `scripts/_test_model_backoff.mjs` (43 contrôles, vrai dispatch, faux claude
  `FAKE_CLAUDE_LAUNCH_FAIL_FILE`) :
  - la détection ;
  - les paliers de +10 s et le plafond ;
  - 2 erreurs → attente → 2 erreurs → attente plus longue, délais mesurés ;
  - le même model ;
  - les essais non comptés ;
  - « tester », « réessayer » et « changer de model » pendant l'attente ;
  - la pause au plafond, puis « tester le model » et « continuer » ;
  - la frise et les boutons.
- Parcours HTTP `model-backoff`.
- **Non vérifié** : un tour codex, NVIDIA ou OpenRouter écrit un `init` avant
  d'appeler l'API, et sa panne reste traitée en « model indisponible » (pause
  immédiate, comme avant).
- **App Android inchangée** : elle affiche le message du chef et l'état ; les
  boutons sont dans le tableau de bord.

## [0.59.0] - 2026-10-09

Décision de l'utilisateur : « Protection puis redémarrage ». Une tâche du chef
(2026-09-07, « token-off EN SÉCURITÉ ») imposait, avant tout redémarrage, de
limiter réellement l'accès à la boucle locale et à Tailscale. Le token gate est
coupé depuis le 2026-09-07, au motif que seul Tailscale atteint la flotte. Or
le serveur écoute sur `0.0.0.0`, et l'allowlist d'interface était désactivée
depuis le 2026-05-13. N'importe quel appareil du réseau local pouvait donc
piloter tous les agents, sans jeton.

### Security
- (server) **Garde réseau** (`scripts/network-guard.mjs`), premier middleware
  avant toute route, et aussi sur la montée WebSocket (`wsVerifyClient`),
  quel que soit l'état du token gate :
  - seules les adresses **distantes** suivantes sont servies : boucle locale
    (`127.0.0.0/8`, `::1`) et Tailscale (`100.64.0.0/10`,
    `fd7a:115c:a1e0::/48`) ;
  - tout le reste, dont le **réseau local (10.0.0.x…)**, reçoit **403** ;
  - chaque adresse refusée est journalisée une fois
    (`[network-guard] refusé : …`, console et `logs/server-debug.log`).
- Aucun portproxy ; le bind reste `0.0.0.0`, filtré par la règle.
- Élargissement d'urgence seulement, sans retrait des plages par défaut :
  `ORCH_ALLOW_CIDRS="10.0.0.0/24"` dans l'environnement du serveur.
- **Impact relevé** : dans `logs/server-debug.log` (809 950 requêtes depuis le
  2026-04-29), toutes viennent de la boucle locale ou de Tailscale. L'app
  Android (téléphone en 100.74.74.125) passe par Tailscale et n'est pas
  touchée. Un client qui utiliserait une adresse LAN (`http://10.0.0.x:7777`)
  sera refusé : il doit passer à l'adresse Tailscale du PC
  (`http://100.113.178.120:7777`).
- **Actif après redémarrage** seulement (`server.js`).

### Changed
- `CLAUDE.md` (règle « Binding ») : `0.0.0.0` + garde réseau
  boucle locale/Tailscale.

### Tests
- `scripts/_test_network_guard.mjs` (17 contrôles) :
  - la règle (IPv4, IPv6, formes mappées) ;
  - de **vraies connexions** depuis les interfaces de la machine : IP LAN
    → 403, boucle locale et IP Tailscale → 200 ;
  - le branchement dans `server.js` : premier middleware, et WebSocket
    contrôlé avant le court-circuit du token gate.
- Parcours HTTP `network-guard` sur le vrai `server.js` de l'instance de
  régression.

## [0.58.0] - 2026-10-09

Signalement de l'utilisateur : « A nouveau, orchestrateur est termine, et plus
rien ne se passe. Il faut corriger la situation ». C'était la deuxième fois que
la flotte restait figée à la fin d'un tour d'orchestrateur. Les reprises que le
Routage avait mises « après orchestrateur » et « après panierIL » ne partaient
jamais, pour quatre raisons :

1. le chef n'était jamais réveillé à la fin d'une tâche lancée par le Routage
   (`--source chef`) ;
2. la dépendance exigeait un `result` horodaté, que les tours ordinaires du CLI
   n'écrivent pas ;
3. une reprise libérée aurait démarré une nouvelle exécution au lieu de
   reprendre celle en pause ;
4. une même exécution en pause était attendue deux fois.

### Added
- (server) `scripts/routage-pending.mjs`, seul propriétaire de
  `logs/routage-pending.json` :
  - fichier écrit en atomique, sous verrou ;
  - chaque entrée reçoit un identifiant ;
  - CLI `list [--json]`, `release [<id>…] [--force]` et
    `drop <id>… | --run <routage> [--projet <p>] | --all`. Le fichier ne
    s'édite plus à la main.
- (server) **Libération mécanique à la fin de CHAQUE tour** (`dispatch.mjs`,
  crochet sur `process.exit`, appelé après le vidage du log). Les tâches dont
  la tâche attendue a rendu son résultat partent aussitôt, sans LLM et sans
  attendre le réveil du chef. Cela vaut pour les tours ordinaires comme pour
  les pipelines. Les tours d'étape et les branches du mode double ne libèrent
  rien. Désactivable pour un processus par `ORCH_NO_PENDING_RELEASE=1`.
  L'étape Relancer du Routage appelle la même fonction (`releaseReady`).
- (server, **après redémarrage**) **Balayage de secours toutes les 60 s** :
  - libère ce qu'un tour tué n'aurait pas libéré ;
  - **signale une seule fois** une tâche en attente depuis plus de 2 h : un
    message dans le fil du chef et une notification de bureau
    (`ORCH_PENDING_STALE_MS`).
- (server, **après redémarrage**) **« Redémarrage requis »** :
  - `/api/version` renvoie `repoVersion` et `restartRequired` (version du dépôt
    plus récente que la version servie) ;
  - `/api/pupitre` les expose aussi, avec `routagePending` (les tâches en
    attente, prêtes ou non) ;
  - le pied de page du tableau de bord affiche « ⚠ redémarrage requis ».

### Fixed
- (server) **Reprise explicite** :
  - une tâche du Routage qui reprend une exécution en pause porte `reprise`
    (consigne et format de Décomposer, liste des exécutions en pause dans
    `contexte.md`) ;
  - elle part par `dispatch.mjs <projet> --pipeline-resume <run>`, jamais par
    `--pipeline`, qui démarrait une nouvelle exécution ;
  - si Décomposer omet le champ, un identifiant d'exécution en pause du projet
    cité dans la demande suffit ;
  - `validateTasks` refuse une reprise d'une exécution qui n'est pas en pause ;
  - au lancement, une reprise devenue sans objet (exécution plus en pause) est
    retirée sans rien lancer ;
  - **protection des anciennes entrées** : une entrée écrite avant cette
    version, donc sans `reprise`, part elle aussi en reprise dès que sa demande
    cite une exécution en pause du projet. Pendant la livraison, une telle
    entrée avait lancé une exécution en double, avant que cette protection
    n'existe ; elle a été signalée au chef.
- (server) **Dépendance fiable** : la tâche attendue est repérée par la
  **position dans son log** au moment de son lancement, puis par le **texte**
  de sa demande. N'importe quel `result` réel de ce tour la satisfait, horodaté
  ou non. Le résultat d'un autre tour (tâche attendue mise en file) ou un
  `result` fantôme ne comptent jamais. Les anciennes entrées (heure seule)
  gardent la règle d'avant.
- (server) **Tous les `result` sont horodatés**, y compris ceux des tours
  ordinaires du CLI claude. `dispatch.mjs` écrit désormais la sortie du CLI
  ligne par ligne, et le `result` retenu par le portier de langue est
  horodaté lui aussi.
- (server) **Dédoublonnage** des tâches en attente (même projet + même
  exécution reprise, ou même demande), à l'ajout comme à la libération.
- (server, **après redémarrage**) **Le chef est de nouveau réveillé** à la fin
  d'une tâche lancée par le Routage : le pump enregistre l'attente `callback`
  d'un `user_prompt` sourcé. Un message notify, qui n'a pas de `callback`,
  n'y change rien.

### Tests
- `scripts/_test_routage_pending.mjs` (52 contrôles), dont un parcours de bout
  en bout sur le vrai `dispatch.mjs` : la fin d'un tour ordinaire non horodaté
  libère « après O », et l'exécution en pause est reprise et terminée, sans
  nouvelle exécution ni doublon.
- Parcours HTTP `routage-pending`.

## [0.57.2] - 2026-10-09

Décision de l'utilisateur : « si c'est un probleme de pipeline, il faut
corriger le pipeline, puis seulement reprendre le deroulement ». Une exécution
Développement léger s'est mise en pause à l'étape 4a alors que le changement
demandé était déjà commité. Le model avait écrit un test honnête, vert, et
refusé de le rendre rouge artificiellement. Le moteur l'a refusé deux fois
(« la suite passe encore », puis « aucun test ajouté ni modifié »), et la
limite de 2 refus a mis l'exécution en pause.

### Fixed
- (server) **`DEJA_COUVERT` accepté à l'étape 4a en mode léger.** La décision
  Q10 « A » n'était raccordée qu'au mode complet, avec un item : en léger, la
  consigne ne la proposait pas et le critère l'ignorait. Le comportement
  demandé lui-même tient lieu d'item. 4b est alors sautée, avec son motif.
- (server) **Un refus de forme d'un `DEJA_COUVERT` honnête n'est plus compté
  comme un échec.** Cas visés : preuve manquante, ou test non réécrit après un
  essai refusé (les fichiers d'un essai refusé sont retirés). L'essai suivant
  n'entame pas la limite (événement `pipeline_retry_not_counted`). Cette
  faveur est accordée une seule fois par étape, pour que la boucle reste
  bornée. Le refus dit maintenant explicitement de réécrire le test.
- (server) Une exécution déjà en pause sur cette limite (`criteria`) en profite
  à la reprise : « continuer » ou `--pipeline-resume` relance l'étape avec la
  nouvelle consigne et des essais neufs.

### Changed
- (server) **`DEJA_COUVERT` exige une preuve vérifiée** (`coveredProof`) :
  - au moins un commit existant dans le dépôt, ou un fichier de production
    existant (`fichier:ligne`, la ligne doit exister) ;
  - les fichiers de test et les fichiers locaux de l'orchestrateur ne valent
    pas preuve ;
  - la preuve est gardée dans `coveredItems` et l'événement
    `pipeline_item_covered`.
- (server) La consigne de Livrer et le résultat final mentionnent le
  comportement déjà assuré par le code existant, avec sa preuve.
- (server) Les étapes du catalogue qui réutilisent le critère de 4a (la
  reproduction d'un Incident) n'acceptent pas `DEJA_COUVERT` : elles doivent
  échouer.

### Added
- (server) **Précondition « base verte » : l'environnement est distingué d'un
  test cassé** (`classifyTestFailure`). Les signatures réseau et délai sont
  reconnues (ETIMEDOUT, TimeoutError, « timed out », ENOTFOUND, getaddrinfo,
  ConnectionError…). Dans ce cas :
  - l'événement `pipeline_precondition` porte `cause: environment` et les
    signaux trouvés ;
  - le message de pause dit qu'il ne s'agit probablement pas d'un test cassé,
    et recommande « continuer » une fois le service revenu.

  Dans tous les cas, l'exécution ne démarre pas sur une base qui ne passe pas.

### Tests
- `scripts/_test_pipeline_covered.mjs` (31 contrôles, vrai dispatch) :
  - acceptation en léger, avec preuve vérifiée et livraison qui la mentionne ;
  - essai non compté, une seule fois, borné ;
  - cas réel du test non réécrit ;
  - règle stricte sans déclaration ;
  - reprise par « continuer » d'une exécution en pause ;
  - environnement contre test cassé.
- Le faux claude ajoute `FAKE_PIPE_COVERED=0` (léger), `FAKE_PIPE_PROOF=none[:n]`
  et `FAKE_PIPE_NOTEST=1[:n]`.

## [0.57.1] - 2026-10-09

Signalement de l'utilisateur : « J'ai repondu aux questions via le chef. Les
panneaux A Examiner sont toujours affiches. Quand je click sur Repondu ca me
met que j'ai deja repondu et que le musicien tourne ».

### Fixed
- (server, dashboard) **Une exécution de pipeline lancée par le chef ouvre bien
  un tour.** Elle écrit dans le log du musicien un `user_prompt` sourcé
  (`source: chef`) et aucun `system/init` : ses étapes ont leurs propres logs.
  Aucun réducteur ne voyait donc le tour commencer :
  - la question en attente (pause `[PIPELINE … ⏸]` ou `NEEDS_USER_INPUT`)
    restait `input` pendant toute l'exécution ;
  - à la fin, le `result`, qui n'est précédé d'aucun texte assistant, relisait
    l'ancienne question et remettait la carte dans « À examiner ».

  Correctifs, appliqués aux quatre réducteurs (`deriveState` de
  fleet-status-core, `scanProjectState` et `reduceMusician` de server.js,
  `Musician.transition` du client) :
  - `TurnCore.isTurnStart` reconnaît `system/pipeline_start` et
    `system/dual_start` ;
  - `TurnCore.stateAtTurnStart` fait passer à `live` un tour qui s'ouvre sur
    `input` ou `error` (avant : seulement `idle` et `unread`) ;
  - le dernier texte assistant est remis à zéro à l'ouverture du tour.

  Effet de bord corrigé dans le pump : le `result` d'une telle exécution
  arrivait avec `prevState` `input` ou `error`, sans drain de file (et sans
  notification après un échec). Il est maintenant traité comme une fin de tour
  normale.
- (server) **« Marquer comme répondue » n'est plus refusé pendant un tour.**
  L'acquittement n'ajoute qu'un `notification/question_resolved` : il ne
  relance rien et ne touche aucune exécution en pause. Quand il n'y a plus de
  question ouverte, le 409 porte maintenant `alreadyHandled: true` et l'état
  réel.
- (dashboard) Le bouton « Répondu » d'une carte périmée l'aligne sur l'état du
  serveur et redessine « À examiner », au lieu d'afficher « Acquittement
  impossible ». `turn-core.js` et `app.js` sont rechargés (`?v=0.57.1`).

### Tests
- `scripts/_test_examine_after_chef.mjs` (24 contrôles) : séquence réelle
  (pause, exécution du chef, fin sans texte assistant) sur les quatre vrais
  réducteurs, la vraie route `resolve` (tour vivant, carte périmée, `run.json`
  intact) et le client.
- `_test_queue_api.mjs` : l'ancien contrôle « tour en cours ⇒ refus » devient
  « acquittée même avec un tour en cours ».

## [0.57.0] - 2026-10-09

Remarque de l'utilisateur sur un signalement de lacune : « là je répondais à une
question que tu as dans ton contexte donc le routeur devrait pouvoir décomposer
pour voir si plusieurs musiciens sont impactés, puis distribuer ». Sa réponse
aux questions du chef (« passes décomposer et rapporter en opus 5.5. passes
tout en pipeline puis passe à la suite ») avait été signalée comme une lacune.

### Added
- (server) **Contexte du Routage** (`routingContext`, artefact `contexte.md`
  donné à Lire, Classifier et Décomposer). Il contient :
  - la dernière réponse du chef et les questions qu'il a posées ;
  - les questions en attente des musiciens (dernier tour fini sur
    `NEEDS_USER_INPUT`, non acquitté) ;
  - les demandes mises en attente (entrées « EN ATTENTE » du `TODO_LIST.md`
    du chef) ;
  - les tâches de Routage qui attendent la fin d'une autre.
- (server) Nature **« suite »** au Classifier : le message répond à une
  question ouverte ou relance une demande en attente. Décomposer :
  - la rattache aux questions concernées (`rattache`) ;
  - identifie **tous** les musiciens impactés ;
  - produit une tâche par musicien, avec l'ordre (`apres` : « puis » =
    après).
- (server) Tâches ordonnées : une tâche `apres` attend dans
  `logs/routage-pending.json`. La nouvelle étape **Relancer** (réveil du chef)
  la lance quand la tâche attendue a rendu son résultat. Si celle-ci a
  échoué, la tâche n'est pas relancée, et c'est dit.
- (server) Nature **« lacune »** : seul le Routage émet le signalement,
  **après** lecture du contexte et essai de rattachement (entrée
  `signalement`, auteur `routage`, événement `pipeline_gap` dans le fil).
- (server) Rejet d'une lacune avec **motif** (`reason`, route
  `POST /api/pipeline-gaps/:key/reject`).

### Changed
- (server) Plus de lacune au simple vu du texte pour un message adressé au chef
  routé ou à un projet en service (`deferGap` de l'observateur). Pour un
  projet en service, une lacune n'est signalée que si le classement a dû se
  faire par les règles, le model n'ayant pas pu trancher.

### Fixed
- Les deux signalements émis pour ce message sont rejetés comme faux positifs,
  avec leur motif, sans action de l'utilisateur.

### Tests
- `_test_pipeline_routage.mjs`, sections 8 et 9 (37 contrôles) :
  - le cas exact : réponse multi-cibles aux questions du chef ⇒ « suite »,
    contexte complet, une tâche pour le premier musicien tout de suite, la
    seconde seulement après son résultat (réveil), aucune lacune ;
  - un vrai message inclassable, sans contexte ⇒ toujours une lacune, avec
    une proposition.

## [0.56.0] - 2026-10-09

Pipelines obligatoires, phase 7 : mise en service générale. Décisions de
l'utilisateur : « passes décomposer et rapporter en opus 5.5. passes tout en
pipeline puis passe à la suite ».

### Changed
- (config) Cases `routage.decomposer` et `routage.rapporter` passées sur
  `claude-opus-5-5`, par l'API, avec leur entrée dans l'historique. Aucune
  autre case n'a été touchée.
- (fleet) **20 projets en service** sur 33. Le chef est en Routage, le
  terminal est routé. Le détail par projet (en service, exclu avec sa raison,
  commande de test) est dans `docs/PLAN-pipeline-enforcement.md`, « État livré
  de la phase 7 ».
- (server) Les fichiers locaux du CLI (`.claude/`) ne bloquent plus aucun
  pipeline et ne sont jamais livrés (`isLocalOnly` du moteur).
  - Ils sont ignorés par le contrôle d'arbre propre, les empreintes et la
    détection « rien à livrer ».
  - Une livraison qui commiterait un fichier `.claude/` est refusée.

### Added
- (server) `scripts/pipeline-onboard.mjs --plan <plan> [--dry-run]
  [--apply]` met les projets en service.
  - **Éligibilité** : dépôt git à la racine du projet, commande de test
    réelle vérifiée verte, arbre propre, aucun tour en cours.
  - **`.claude/`** : non suivi ⇒ `.git/info/exclude` ; réglages suivis ⇒
    `git update-index --skip-worktree`. Les deux sont purement locaux.
  - **`.orchestrateur/pipeline.json`** : commité seul, dans un commit dédié
    et documenté, sans push. Pour une branche qui a divergé de son distant,
    il est gardé en local (`.git/info/exclude`) : l'historique n'est pas
    touché.
  - Rapport dans `logs/pipeline-onboarding.json`.
  - `--apply` écrit `enforcement.projects` et `enforcement.generalSince`.
- (server) **Relevé de la mise en service** (`scripts/pipeline-health.mjs`,
  `GET /api/pipeline-health`, panneau « 📈 Mise en service » de la page
  Models).
  - Il compte, depuis `generalSince` : exécutions, tours hors pipeline, tours
    ordinaires sur un projet en service, refus du moteur, refus de la porte,
    pauses.
  - Il calcule les jours complets sans contournement, et le critère des
    7 jours.
- (server) Les refus de la porte (tour lancé par un musicien, depuis une
  étape, `--model` à la main, jeton d'étape invalide, Routage demandé par un
  musicien) sont journalisés dans `logs/pipeline-gate.ndjson` (`gateDie`).

### Fixed
- (ui) La note de la page Models disait que les choix n'étaient pas encore
  utilisés. Ils le sont par les pipelines des projets en service.
- (server) Critère « chemins cités » trop strict, constaté sur les trois
  premières exécutions réelles : un fichier
  cité pour dire qu'il est **absent** (« ni `pyproject.toml` ni
  `setup.py` ») faisait refuser l'étape Comprendre, au prix d'un tour de plus.
  - Une négation sur la même ligne (ni, pas de, aucun, sans, absent,
    inexistant, manquant, missing…) rend désormais la citation acceptable.
  - Le texte entre accents graves est retiré avant de chercher la négation :
    un chemin inventé qui contient lui-même « inexistant » reste refusé.

### Tests
- `scripts/_test_pipeline_onboard.mjs` (19 contrôles) : `.claude/` suivi et
  non suivi, commit dédié, inéligibles, branche divergée sans réécriture,
  mise en service en bloc puis retour arrière par projet et en bloc,
  compteurs du relevé, jours sans contournement.
- Parcours HTTP `pipeline-health` et navigateur `health-view`.

## [0.55.0] - 2026-10-09

Pipelines obligatoires, phase 6, lot C : Images, Vidéo, Audio. Fin de la
phase 6. Demande utilisateur : « … puis Images/Vidéo/Audio. Chacun a ses
critères de sortie vérifiés par le code et ses tests. »

### Added
- (server) **Images** : Cadrer → Produire → Vérifier visuellement → Livrer.
  - Variantes : génération, retouche, OCR, légende, vignettes. L'OCR et la
    légende produisent du texte.
  - Défaut visuel ⇒ retour à Produire, borné, puis pause expliquée.
- (server) **Vidéo** : Acquérir → Transcrire / analyser (texte) → Monter
  (vidéo) → Vérifier → Livrer.
  - Variantes : transcription, scènes, résumé ; découpe, chapitres,
    sous-titres.
  - `AUCUN_MONTAGE` pour une analyse seule.
- (server) **Audio** : Acquérir → Transcrire / synthétiser / traiter →
  Vérifier → Livrer.
  - Variantes : transcription, synthèse vocale, nettoyage.
  - Une transcription est mesurée par son **taux d'erreur de mots** contre une
    référence (`reference.txt` de l'exécution, ou `werReference` du
    `pipeline.json` du projet ; maximum `werMax`, 35 % par défaut).
- (server) `scripts/media-check.mjs`. Chaque fichier listé dans la section
  « ## Fichiers » de l'artefact est ouvert par le code :
  - il doit exister, dans le projet ou dans le dossier d'exécution, et ne pas
    être vide ;
  - sa signature doit correspondre au type attendu (PNG, JPEG, GIF, WebP, SVG ;
    WAV, MP3, OGG, FLAC, M4A ; MP4, MKV, AVI) ;
  - les dimensions d'une image doivent être lisibles ;
  - quand **ffprobe** est installé, la vidéo ou l'audio doit se décoder, avec
    une durée non nulle et une piste du bon type.

  Un fichier annoncé mais absent ou invalide fait refuser l'étape.
- (server) La **variante** d'une étape est choisie d'après la demande : sa
  case passe en tête de la chaîne.
- (server) Une case affectée à un **outil local** (ffmpeg, whisper,
  tesseract, imagemagick…) est annoncée à l'étape (`OUTIL_LOCAL=`) comme
  l'outil à utiliser.
- (server) La vérification reçoit la liste des fichiers produits. Pour une
  image, elle les ouvre avec Read (vision).

### Tests
- `scripts/_test_pipeline_media.mjs` (24 contrôles). Le faux claude écrit de
  vrais petits fichiers (PNG, WAV, texte, en-tête MP4). Une section utilise le
  vrai ffprobe s'il est installé : un WAV réel est décodé, un faux MP4 est
  refusé.
- Parcours HTTP `pipeline-media` ; le parcours `pipeline-routage` attend la clôture du ticket du pool (lecture asynchrone du log) au lieu de la supposer immédiate.

## [0.54.0] - 2026-10-09

Pipelines obligatoires, phase 6, lot B : le tour du chef devient lui-même un
pipeline (Routage). Demande utilisateur : « Routage complet (le tour du chef
devient lui-même un pipeline) ».

### Added
- (server) **Pipeline Routage** (catalogue, `S.routage`), mis en service par
  `pipeline-enforce.mjs on --chef` (**désactivé par défaut** ; `off --all` le
  coupe aussi).
  - Mode **demande** (message de l'utilisateur, question d'un musicien) :
    Lire → Classifier (`reponse | taches | question`) → Décomposer (tâches
    JSON) → Affecter → Dispatcher → Rapporter.
  - Mode **callback** (réveil apportant des résultats) : Lire → Callback →
    Rapporter.
  - Chaque étape tourne sur sa case `routage.*` de la page Models.
  - **Affecter** et **Dispatcher** sont exécutés **par le code**, sans tour
    de model :
    - les models viennent de la page Models ;
    - chaque tâche part par `dispatch.mjs --callback chef --queue-if-busy`,
      avec `--pipeline` seulement si le projet est en service. Un projet hors
      service reçoit un tour ordinaire, comme aujourd'hui : ce n'est pas une
      phase 7 déguisée.
  - Tâches validées par le code :
    - projet de la liste blanche, jamais le chef ;
    - pipeline connu ;
    - demande autonome ;
    - 6 tâches au plus.
  - Demande ambiguë ⇒ `question` obligatoire, et le résultat finit par
    `NEEDS_USER_INPUT` (règle : ne jamais deviner).
  - Question d'un musicien ⇒ le rapport commence par `[ANSWER]`, pour le
    relais.
  - Réveil en rapport seul ⇒ le Dispatcher refuse.
  - Ticket et slot du pool tracés.
  - Le rapport apparaît comme réponse du chef dans son fil.
  - Contexte : la conversation récente est extraite du log du chef par le code
    (`conversation.md`).
- (server) Moteur :
  - étapes `kind: 'code'` ;
  - étapes conditionnelles (`skipIf`, sautées et dites) ;
  - modes d'un pipeline du catalogue ;
  - critère `jsonEnum` ;
  - empreinte d'un dossier **hors git** (le chef), avec restauration d'un
    essai refusé ;
  - `assistantFinal`.
- (server) `--model` sur un tour du chef en Routage : refusé (64).
  `--hors-pipeline` reste la sortie tracée.

### Fixed
- (server) Les tours d'étape héritaient de `DISPATCH_REPORT_ONLY` (réveil en
  rapport seul) et étaient refusés : la variable est retirée de leur
  environnement, car une étape ne dispatche jamais.

### Tests
- `scripts/_test_pipeline_routage.mjs` (25 contrôles, dossier du chef hors git
  comme en production), parcours HTTP `pipeline-routage` (pool → Routage → fil
  → ticket clos).

## [0.53.0] - 2026-10-09

Pipelines obligatoires, phase 6, lot A : sept autres pipelines, et le
classement par model pour tous les fournisseurs. Demande utilisateur : « Branche
les autres pipelines […] Chacun a ses critères de sortie vérifiés par le code et
ses tests. Ajoute aussi le classement par model pour les fournisseurs non-Claude
dans la case routage.classifier. »

### Added
- (server) **Catalogue déclaratif** (`scripts/pipeline-catalog.mjs`) exécuté par
  le moteur. Une étape = un tour sur le model de SA case de la page Models.
  Chaque étape a des critères vérifiés par le code : sections exigées, sources
  avec URL, chemins cités existants, JSON valide, lecture seule (empreintes),
  suite verte, fichiers requis, documents seulement, tests protégés, commit.
  - **Incident** : Détecter → Évaluer l'impact → Contenir → Diagnostiquer →
    test qui reproduit → correction → Post-mortem → Livrer. Une suite déjà
    rouge au départ remplace le test qui reproduit (étape sautée, dit), et la
    correction doit la rendre verte.
  - **Recherche** : Cadrer → Rechercher → Lire → Recouper → Synthétiser, en
    lecture seule, sources exigées. La synthèse est la réponse.
  - **Audit sécurité** : Cartographier → Scans → Revue manuelle → Second avis
    → Corriger → Re-vérifier → Livrer.
    - Les scanners (`scanCommands` du `pipeline.json` du projet, sinon
      gitleaks) sont lancés par l'orchestrateur lui-même, et leur sortie est
      remise au model.
    - Le second avis est **indépendant par construction** : la revue manuelle
      est retirée du dossier pendant son tour.
    - Re-vérifier → Corriger boucle tant qu'il reste des failles (borné).
    - Rien à corriger ⇒ pas de livraison.
  - **Maintenance** : Dépendances → Historique (rapport seulement, aucune
    réécriture) → Tests instables (suite lancée deux fois) → Dette → Livrer.
  - **Nouveau projet** : Cadrage → Squelette aux règles de la flotte (README,
    CHANGELOG, registre des exigences, `pipeline.json` avec testCommand) →
    MVP → Publication.
  - **Données** : Collecter (sources citées) → Nettoyer → Stocker → Présenter
    (Résultats, Limites) → Livrer.
  - **Rédaction** : Rédiger (documents seulement) → Relire (JSON avec le
    texte final) → Mettre en forme → Livrer (commit simple, sans version).
  - « Rien à faire » est accepté seulement si l'étape l'écrit
    (`RIEN_A_…`) et ne modifie rien.
- (server) Classement par model pour **tous les fournisseurs** de la case
  `routage.classifier` :
  - codex via `codex exec` (lecture seule, abonnement) ;
  - OpenRouter et NVIDIA via leur API chat, avec une clé lue côté
    orchestrateur et envoyée seulement à son fournisseur.

  Clé absente ou échec ⇒ règles, tracé. Le fournisseur est noté dans
  `logs/pipeline-classify.ndjson`.
- (server) `pipeline-enforce.mjs pipelines <liste|all>` choisit les
  pipelines en service. « discussion » reste obligatoire.
- (server) Libellés de frise pour les nouveaux pipelines dans le journal.

### Changed
- (server) `--pipeline` accepte tout pipeline du moteur. Une demande classée
  vers un pipeline en service y part directement, au lieu d'être repliée en
  Discussion.

### Tests
- `scripts/_test_pipeline_catalog.mjs` (42 contrôles, vrai dispatch) ; parcours navigateur `thread` rendu déterministe (il réécrit sa réponse de référence avant de recharger : les cartes de résultat du stade HTTP la sortaient de la fenêtre de 60 messages) : les 7
  pipelines de bout en bout, les refus par critère (jugement qui modifie,
  action qui casse la suite, rédaction qui touche du code), la boucle, les
  scans, l'indépendance, la livraison sautée, le classement, la mise en
  service.
- `_test_pipeline_entries.mjs` : classement par codex (vraie doublure de
  `codex exec`, `tests/fake_codex`), OpenRouter et NVIDIA.
- Parcours HTTP `pipeline-catalog`.

## [0.52.0] - 2026-10-09

Pipelines obligatoires, phase 5 : toutes les entrées branchées. Suite de la
demande utilisateur du 2026-10-09 : « il faut faire en sorte que ces pipelines
soient obligatoirement utlises ».

### Added
- (server) Classement des entrées par le model de la case `routage.classifier`
  (`scripts/pipeline-classify.mjs`). Sortie JSON validée, une nouvelle
  tentative en cas de réponse invalide, puis les règles de la phase 1 en
  repli, tracé. Le choix explicite (préfixe, sélecteur, `--pipeline`) ne passe
  jamais par le model. Chaque décision du model est comparée aux règles dans
  `logs/pipeline-classify.ndjson`.
- (server) Sélecteur de pipeline dans le composer du dashboard : auto,
  Discussion, Dév. léger, Dév. complet. Le choix part avec la demande
  (`pipeline`, `pipelineMode`) puis revient à « auto ». Vers le chef, il
  devient un préfixe visible (`/dev /complet …`) ; vers un musicien
  (@mention, accès direct, file), il devient `--pipeline` / `--mode`.
- (android) Même sélecteur dans le composer : « PIPELINE : AUTO ▾ », un appui
  passe au choix suivant. Premier test unitaire JVM (`PipelineChoiceTest`).
- (server) Terminal interactif routé (`scripts/terminal-route.mjs`),
  activable par `pipeline-enforce.mjs on --terminal` (désactivé par défaut).
  - Le claude central démarre en Discussion en lecture seule : mode plan,
    sans Edit, Write, Bash ni PowerShell.
  - Une ligne d'action est retenue (son Entrée n'est pas transmise) jusqu'à
    une décision : la lancer en exécution du bon pipeline, l'envoyer quand
    même en Discussion, ou l'annuler. Les trames de contrôle sont des
    séquences OSC, ignorées par un terminal qui ne les connaît pas.
  - Les lignes `!…` (shell) et `#…` (mémoire) ne partent jamais.
  - Sans réponse au bout de 5 minutes, la ligne est annulée.
- (server) Session neuve sur un projet en service : la demande part dans un
  pipeline, sans effacer le sidecar ni attendre une session (chaque
  exécution a les siennes).

### Changed
- (server) **Plus aucun tour hors pipeline** sur un projet en service. Un
  pipeline pas encore en service (recherche, audit, incident…) est traité en
  **Discussion** (lecture seule), avec une note qui dit de relancer en `/dev`
  s'il faut agir. Avant, c'était un tour ordinaire tracé « hors périmètre ».
  Seule sortie : `--hors-pipeline "raison"`.
- (server) Un refus du moteur avant le départ (projet sans git, pas de
  `pipeline.json` pour le Développement, dépôt non propre…) est écrit dans le
  log du musicien (`result/error_pipeline_refused`) : une demande ne
  disparaît plus en silence.
- (server) `--new-session` sur une exécution de pipeline : sans effet, et
  c'est désormais noté.
- Contrat du chef (`I:\Dev\Chef\CLAUDE.md`, section « Pipelines
  obligatoires ») réécrit : toujours `--pipeline`, jamais `--model` ;
  préfixes du sélecteur transmis tels quels ; frise ; réponses aux pauses en
  nommant l'exécution ; exigences relayées.

### Tests
- `scripts/_test_pipeline_entries.mjs` (43 contrôles, dont le câblage serveur du sélecteur), section 8 de
  `_test_pipeline_engine.mjs` mise à jour (pipeline pas en service →
  Discussion), parcours HTTP `pipeline-all-entries` et `terminal-routing`
  (doublure de terminal `ORCH_CENTRAL_CMD`, jamais le vrai claude.exe),
  parcours navigateur `composer-pipeline` ; Android `testDebugUnitTest`.

## [0.51.0] - 2026-10-09

Langue de discussion. Demande utilisateur : « La langue de la discussion doit
pouvoir etre fixee et tu dois t'y tenir. Seul le code et les documents qui s'y
attachent (doc, ...) doivent etre en anglais. » — et : « Cette regle doit
s'appliquer aux musiciens aussi, si la langue choisie n'est pas un probleme
pour le model utilise ».

### Added
- (server) **Réglage « langue de discussion »** : global, avec une exception
  possible par projet.
  - Il vit dans `language-settings.json`, écrit par le serveur et non
    versionné (jamais config.json). Valeur actuelle : français.
  - Routes `GET/PUT /api/language` et `PUT /api/language/project/:name` ; les
    écritures exigent la même origine (`sameOriginOnly`).
  - Il se règle dans le panneau ⚙ du dashboard et dans l'app Android.
- (server) **Consigne injectée par le code à la fin de CHAQUE tour** : chef,
  slots du pool, musiciens, étapes de pipeline, branches et relecture du mode
  double, codex/NVIDIA/OpenRouter.
  - Réponses, rapports, questions, NEEDS_USER_INPUT et messages de pause sont
    dans la langue de discussion.
  - Code, commentaires, messages de commit et documentation technique sont en
    anglais ; un document existant garde sa langue.
  - La cible est tracée dans `user_prompt.lang`.
- (server) **Vérification par le code (portier de langue)** : la langue du
  texte final destiné à l'utilisateur (result du chef, des musiciens, du
  moteur ; questions comprises) est détectée par une heuristique locale.
  - Méthode : mots-outils de six langues, sur la prose seulement, sans
    dépendance ni clé.
  - En cas d'écart, le result est retenu, puis reformulé par un appel court
    (`claude-haiku-5-5` par défaut), sans changer le fond.
  - Le texte publié est la version reformulée ; l'original reste consultable.
  - `system/language_mismatch` est écrit dans le journal, et le badge
    « ⚠ langue » s'affiche dans le fil du chef et dans le journal du musicien,
    avec « voir l'original ».
  - Jamais bloquant : si la reformulation échoue, le badge reste et le texte
    d'origine est gardé.
- (server) **Table « models × langues fiables »** : `data/model-languages.json`
  (règles par motif) et overrides locaux.
  - Valeurs par défaut prudentes : Claude, GPT et grands models multilingues =
    toutes les langues usuelles ; model inconnu = anglais seulement.
  - Elle est éditable dans la page Models (« 🌐 Langues des models »), avec un
    bouton « Tester la langue » : court essai, jugé par la détection, puis
    enregistré.
  - Un model qui maîtrise mal la langue choisie reçoit la consigne en anglais ;
    sa sortie destinée à l'utilisateur est reformulée, et c'est indiqué dans le
    journal (« ↺ langue »).
- (server) Les messages produits par l'orchestrateur suivent la langue de
  discussion : pauses de pipeline, réponses aux pauses, échecs, lacunes,
  autorisations et notifications de bureau.
- (android) 0.10.0 : réglage « Langue de discussion » dans l'écran Réglages
  (versionCode 20).

## [0.50.1] - 2026-10-09

Retour utilisateur sur une pause incomprise (« la liste n'est pas vide après
15 items (suivant : « (revue) docs/USER_REQUIREMENTS.md … ») »).

### Fixed
- (server) Un constat de la Revue qui n'est **pas un comportement testable**
  (documentation, README, registre des exigences, CHANGELOG, version,
  commentaires) ne devient plus un test de la boucle.
  - Il est mis de côté (`system/pipeline_delivery_fixes`) et transmis à
    l'étape Livrer, qui le traite.
  - Il ne consomme ni la limite de 15 tests ni un tour de revue.
  - La Revue range désormais ses constats en `items` (comportements) et
    `hors_tdd`. Pour l'ancien format, un tri déterministe s'applique
    (`isDeliveryFix`).
- (server) Livrer ajoute **d'office** la ligne de la demande au registre des
  exigences, en le disant explicitement à l'étape ; l'orchestrateur le
  vérifie.
- (server) **Messages de pause en langage clair** :
  - ce qui s'est passé ;
  - où en est le travail (« N tests faits sur M prévus, R restants, dont K
    déjà assurés par le code existant ») ;
  - ce que fait concrètement chaque réponse (« continuer », « simplifier »,
    « changer le model », « abandonner ») ;
  - la réponse recommandée, et pourquoi.

  Plus de vocabulaire interne (4a/4b/4c, critère, boucle, commande). La
  question du dashboard liste les quatre réponses et la recommandation. Le
  chef reçoit l'explication complète.
- (server) Une liste de tests trop longue **d'emblée** est annoncée telle
  quelle (« la liste prévoit N tests, plus que le maximum de M »), et
  « continuer » accepte alors toute la liste.
- (server) Chaque réponse proposée fait vraiment quelque chose :
  - « abandonner » et « simplifier » closent l'exécution sans rien livrer, en
    listant les modifications restées dans le projet ;
  - « changer le model » indique la case à changer dans la page Models, puis
    attend « continuer ».
- (server) Les tests du projet déjà rouges au départ : message clair, et
  « continuer » les relance avant de commencer.

## [0.50.0] - 2026-10-09

Décision utilisateur Q10 (« A ») et fin de la phase 4.

### Added
- (server) Développement complet : un item de la liste de tests **déjà
  couvert** par le code existant est accepté.
  - Conditions : le model écrit `DEJA_COUVERT` dans `rouge.md`, le moteur
    vérifie que seuls des tests ont changé, et toute la suite passe.
  - Le test reste comme documentation. L'item est coché sans 4b ni 4c, qui
    sont tracées « sautées » avec leur motif.
  - `system/pipeline_item_covered` est écrit dans le log. La Revue reçoit la
    liste de ces items, à juger.
  - Le journal affiche « ↺ déjà couvert ».
  - Sans déclaration, la règle stricte reste : refus, avec l'indication, puis
    pause.

### Fixed
- (server) La limite de durée (90 min) compte le temps **actif** d'une
  exécution (`activeMs`). Avant, une exécution reprise après une pause,
  c'est-à-dire après avoir attendu la réponse de l'utilisateur, s'arrêtait
  aussitôt sur « durée maximale ».
- (server) « continuer » après une limite (items, durée, revue) accorde UNE
  allocation de plus, de la même taille, pour cette exécution.
  - C'est tracé : `system/pipeline_limit_extended`, et la frise le montre.
  - Avant, la reprise retombait aussitôt sur la même limite. L'option
    « continuer » proposée par la question de pause ne menait donc nulle part.
  - Les valeurs des limites ne changent pas.
- (server) Contrat de la Revue : elle ne relève plus l'absence de version, de
  CHANGELOG ou de ligne d'exigence, que l'étape Livrer ajoute ensuite et que
  l'orchestrateur vérifie. L'essai réel avait transformé ce faux problème en
  item supplémentaire.

## [0.49.0] - 2026-10-09

Pipelines obligatoires, phase 4 : le Développement complet (TDD canonique,
un test à la fois).

### Added
- (server) Développement **complet** en service :
  - Comprendre → Concevoir (`plan.md` : « ## Approche », « ## Étapes ») →
    Liste de tests (`tests.md`, cases « - [ ] », au plus 15) ;
  - puis, pour CHAQUE item, dans l'ordre : 4a Rouge (un test, la suite doit
    échouer à cause de lui) → 4b Vert (tests intouchables, suite verte) → 4c
    Refactor (tests intouchables, suite verte ; sautée, en le disant, si 4b a
    changé moins de 10 lignes ou si le model répond `RIEN_A_REFACTORER`) ;
  - le moteur coche l'item et passe au suivant, jusqu'à ce que la liste soit
    vide ;
  - puis Revue (chaque problème devient un item « (revue) … » → retour à la
    boucle, au plus 2 tours) et Livrer.
- (server) Montée **léger → complet** (garde-fou du plan §4) : au-delà de
  3 fichiers, de 150 lignes ou d'un nouveau fichier de code, l'exécution passe
  en complet à l'étape 3, et le dit (`system/pipeline_escalate`, résultat).
- (server) Limite « items » (liste de plus de 15 cases, ou liste encore non
  vide après 15 items) ; avec 4b (3 essais), critères (2), revue (2) et durée
  (90 min), **chaque limite** met en pause et prévient : `pipeline_limit` dans
  le log, question dans le dashboard, notification au chef.
- (server) `dispatch.mjs --mode leger|complet` ; sans lui, la classification
  décide (nouvelle fonctionnalité → complet ; hésitation → léger, décision Q9 ;
  préfixes `/léger`, `/complet`). La file d'attente garde le mode.
- (server) Journal : la frise montre l'item traité par chaque 4a/4b/4c,
  « ↷ sautée », le nombre d'items cochés et la montée en complet.

### Removed
- (server) La note « mode complet pas encore en service : exécuté en léger ».

## [0.48.0] - 2026-10-09

Pipelines obligatoires, phase 3 : le moteur. Demande utilisateur : « il faut
faire en sorte que ces pipelines soient obligatoirement utilisés ».

### Added
- (server) Moteur de pipelines (`scripts/pipeline-engine.mjs`), appelé par
  `dispatch.mjs` après la file d'attente. Une exécution = un pipeline appliqué
  à une demande :
  - une étape = un tour séparé, sur le model de SA case de la page Models
    (variante, puis étape) ; principal + second : l'étape tourne en mode
    double ; case vide : défaut du projet, avec un avertissement visible ;
  - passation par fichiers dans `<projet>/.orchestrateur/runs/<run>/`
    (jamais versionnés) ; logs d'étape dans `logs/runs/<run>/` ;
  - critères de sortie vérifiés par le code : lecture seule respectée,
    chemins cités existants, 4a ne touche que des tests et la suite échoue
    sur le nouveau test, 4b ne modifie aucun test et la suite passe,
    `revue.json` valide, Livrer = un seul commit, arbre propre, version,
    CHANGELOG, exigence, suite verte ;
  - un essai refusé est annulé puis relancé avec la raison ; limites (2 essais
    par critère, 3 essais de 4b, 2 tours de revue, 90 min) → pause annoncée :
    `notification/pipeline_limit`, question dans le dashboard, chef prévenu ;
  - model de la case indisponible → pause, jamais de repli ;
  - reprise d'une exécution en pause : « continuer » ou `--pipeline-resume <run>`.
- (server) Pipelines en service : Discussion (Comprendre → Rechercher →
  Répondre) et Développement léger (4a Rouge → 4b Vert → Revue → Livrer ;
  Bugfix et mécanique), sur les projets listés dans `model-routing.json` →
  `enforcement`. `scripts/pipeline-enforce.mjs on|off <projet>` (relu à chaud).
  En service : `pipelineLab`.
- (server) Jeton d'étape signé (HMAC du secret local) : un tour d'étape sans
  jeton valide, ou avec un autre model que celui de la case, est refusé.
- (server) Rien ne contourne, sur un projet en service : un musicien ne peut
  plus y lancer de tour, une étape ne lance aucun tour, `--model` à la main est
  refusé ; `--hors-pipeline "raison"` reste possible, tracé et visible.
- (server) `GET /api/pipeline-enforcement`, `GET /api/pipeline-runs`. La file
  d'attente garde le pipeline d'une demande.
- (server) Journal du musicien : la frise des étapes d'une exécution (model de
  la case, model servi, ✓ critère vérifié, ✕ refus motivé, ⚠ défaut du projet,
  ⏸ limite), toujours UN tour.

### Changed
- (server) Le serveur et `restart-orchestrateur.mjs` retirent les marqueurs de
  tour (`ORCH_TURN_PROJECT`, `ORCH_TURN_STEP`, `ORCH_STEP_TOKEN`) de leur
  environnement. Le mode double accepte `--second-provider nvidia|openrouter`
  depuis la file.

## [0.47.2] - 2026-10-09

Remarque utilisateur : « Si il n'y a pas eu de probleme, ca n'aurait pas du
etre affiche en rouge: piplineLab ne repond pas ou processus perdu ».

### Added
- (server) Battements : pendant un tour codex (OpenAI, NVIDIA par la
  passerelle, OpenRouter), `dispatch.mjs` écrit `system/heartbeat` dans le log
  du musicien tant que le fournisseur ne répond pas (toutes les 30 s,
  `ORCH_HEARTBEAT_MS` pour les tests). Le texte dit « en attente de NVIDIA
  depuis 3 min 30 s ».
- (server) Tours d'essai : `dispatch.mjs --test "<libellé>"` (ou
  `ORCH_TEST_LABEL`) marque le `user_prompt` (`test.label`). Un tour d'essai
  s'affiche « 🧪 test en cours », jamais en rouge, même interrompu.
- (server) `kill-stalled.mjs --by chef|supervision|test|utilisateur` : auteur
  de l'arrêt (`stopped_by`), affiché « ■ Arrêté par la supervision — motif ».

### Changed
- (server) Le seuil de stall s'appuie sur les battements : un tour qui attend
  son fournisseur avec des battements frais n'est pas « sans progrès »
  (plafond 20 min). Battements arrêtés = stall, comme avant. `fleet-status`
  garde l'état LIVE et ajoute « ⏳ attend nvidia depuis … ».
- (server) Le rouge est réservé aux vrais incidents (PID mort sans result,
  stall réel) dans le rail, les cadres, la bande d'attention, le bandeau
  système, la vue Projets, le pupitre et le volet. Un arrêt volontaire est
  neutre et porte son auteur et son motif, aussi dans le journal d'activité.
- (server) Échec d'un fournisseur lisible : « ✕ échec : NVIDIA 504 après
  5 min 00 s » en tête du result ; la passerelle ajoute la durée de l'appel à
  ses messages d'erreur.

## [0.47.1] - 2026-10-09

### Fixed
- (server) Passerelle NVIDIA : kimi-k3 dégénérait dès le deuxième tour
  d'outils, flux ou pas (« <|close|> … », des milliers de jetons
  incohérents). Cause vérifiée par un essai réel : son mode « thinking »,
  actif par défaut, alors que l'historique renvoyé ne contient pas son
  raisonnement.
  - La passerelle accepte désormais des réglages propres à chaque
    fournisseur (`extraBody`).
  - NVIDIA est appelé avec `chat_template_kwargs: {thinking: false}`,
    `temperature: 0.6` et `top_p: 0.95` (échantillonnage conseillé pour les
    modèles Kimi sans thinking). Sur la vraie requête de codex, ces réglages
    donnent un appel d'outil net, alors que le mode par défaut a renvoyé un
    504 au bout de 5 minutes. Les modèles qui n'ont pas cette option
    l'ignorent.

## [0.47.0] - 2026-10-09

Phase 2 des pipelines obligatoires. Demande utilisateur : « est-ce que l'on
utilise les pipeline specifies plutot ? Sinon, il faut faire en sorte que ces
pipelines soient obligatoirement utlises. » Prérequis, selon la décision n° 7 :
« tous les models doivent pouvoir agir de manière identique ».

### Added
- (server) **Outillage NVIDIA et OpenRouter.** codex devient le harnais unique
  de tout ce qui n'est pas Claude : mêmes outils (lecture, écriture,
  commandes), même journal JSONL, même traçage, aucun repli.
  - `dispatch.mjs --provider nvidia|openrouter --model <éditeur/model>` (aussi
    `nvidiaModel` / `openrouterModel` du projet, et `--second-provider` pour le
    double model).
  - Le `system/init` porte `provider`, `harness: "codex"`, `model`,
    `modelSource`, `sandbox` et `webSearch`. Le model servi est vérifié dans la
    rollout codex.
  - Le bac à sable codex suit les `allowed-tools` du projet : lecture seule
    sans Edit, Write ni Bash.
- (server) **Passerelle Responses → chat/completions** intégrée
  (`scripts/responses-gateway.mjs`, routes `/api/llm-gateway/<fournisseur>/v1/…`)
  pour NVIDIA, qui ne parle que chat/completions.
  - Boucle locale seulement ; jeton dérivé du nouveau secret local
    `.orchestrateur-secret` (gitignoré) ; la clé NVIDIA ne quitte pas le
    serveur.
  - Outil `web_fetch` servi par la passerelle pour un projet qui a droit au
    web ; il refuse la machine locale et le réseau local.
  - NVIDIA est appelé sans flux, puis le flux Responses est reconstitué. Les
    outils sans objet pour codex sont filtrés.
- `scripts/local-secret.mjs` (secret local et dérivés HMAC, base des futurs
  jetons d'étape).
- Tests : `scripts/_test_responses_shim.mjs` (44 contrôles, dont un bout en
  bout réel codex → passerelle → faux NVIDIA, et codex → faux OpenRouter) et
  le parcours HTTP `harness-nvidia`.

### Changed
- (viewer) Page Models : NVIDIA et OpenRouter ne sont plus « 🔧 outillage en
  construction ». Ils sont proposés sur les étapes d'action
  (`AGENT_HARNESS` à true). La règle reste en place pour un futur fournisseur
  sans harnais.
- (server) Le token gate, s'il est réactivé, laisse passer
  `/api/llm-gateway/*`, qui a son propre contrôle (boucle locale + jeton
  dérivé).

### Security
- Ni la clé OpenRouter ni le jeton de la passerelle ne sont visibles des
  commandes du model. codex les exclut par motif ; c'est vérifié réellement et
  doublé par `shell_environment_policy.exclude`.

## [0.46.0] - 2026-10-08

Demande utilisateur (« Continue », à la proposition du chef) : appliquer à la
page Models la recommandation consolidée de l'étude comparative des models
(rapport `comparaison-models-2026-10.md`, commit a8c5cc2), **en suggestions**,
sans toucher aux choix existants.

### Added
- **`data/model-recommendations.json`**, un fichier de données versionné
  produit à partir du rapport. Il contient :
  - les 25 étapes du rapport, chacune avec un principal suggéré, des
    alternatives, une confiance, une section et une justification ;
  - les 102 cases des 13 pipelines, reliées à leur étape ;
  - les models retirés, dominés et annoncés.

  À régénérer à la prochaine étude. Aucune valeur n'est codée en dur dans le
  JS. Un fichier mal formé est refusé en entier.
- (server) `scripts/model-reco.mjs` ;
  `GET /api/model-recommendations` (une suggestion par case, avec son
  applicabilité ici, l'âge du rapport et des compteurs) ;
  `POST /api/model-routing/apply-suggestions {mode: one|empty, slots?,
  dryRun?}`, réservé à la même origine.
  - `empty` ne touche **jamais** une case déjà choisie.
  - Une variante dont la suggestion est celle de son étape reste vide : elle
    hérite déjà.
  - Chaque application est inscrite dans l'historique (« suggestion du
    rapport »).
- (viewer) Sur chaque étape et chaque variante :
  - un bloc « 💡 Suggestion » : principal suggéré (avec l'effort conseillé),
    alternative ou cible (« gpt-6.1-sol, cible, pas encore dans codex →
    aujourd'hui … ») et niveau de confiance ;
  - les badges « non tranché » (Discussion, Refactor, Recherche, Rédaction)
    et « extrapolé » ;
  - un « Pourquoi ? » avec la justification et la source (date, section,
    commit) ;
  - l'état : « ✓ suivie », « votre choix est différent (conservé) » ou « non
    applicable ici » avec la raison ;
  - « Appliquer la suggestion », avec confirmation et Annuler.
- (viewer) En tête de page, un encadré avec la date du rapport, le nombre de
  cases avec suggestion (102/102, dont 94 applicables ici) et le bouton
  « Appliquer les suggestions aux étapes vides seulement » (le plan est montré
  avant de confirmer, avec Annuler). Un avertissement « à refaire d'ici 1-2
  mois » apparaît à partir de 30 jours, « dépassé » à 60 jours.
- `claude-haiku-5-5` dans la liste Anthropic. Revérifié avec la CLI : modelUsage
  `claude-haiku-5-5`, `is_error` false.
- Tests :
  - `scripts/_test_model_reco.mjs` ;
  - parcours HTTP `model-reco` ;
  - parcours navigateur `models-reco` et `models-reco-mobile`.

### Changed
- (server) Le catalogue servi applique les règles de l'étude :
  - `gpt-reserve` et `gpt-5.5` sont retirés des menus ;
  - opus-5, opus-4-8, fable-5, sonnet-5, haiku-4-5 et gpt-5.6-sol sont marqués
    « dominé », avec la raison et la source en info-bulle ;
  - `gpt-6.1-sol` et `gpt-6-luna` sont affichés « annoncé, pas encore
    disponible dans codex » et ne sont pas sélectionnables (409 côté
    serveur). Ils deviennent sélectionnables d'eux-mêmes dès qu'ils
    apparaissent dans `~/.codex/models_cache.json`.
- (viewer) Un choix existant sur un model retiré est conservé et affiché
  « ⚠ obsolète », avec un avertissement sur la carte.

### Fixed
- (viewer) `ensureOption` levait une exception en insérant une option hors
  liste avant une option rangée dans un groupe. Le rendu de l'onglet
  s'arrêtait alors. Le cas ne s'était jamais produit avant les choix
  « obsolètes ».

## [0.45.0] - 2026-10-08

Demande utilisateur : « Il faut revoir la boite de dialogue de demande
d'autorisation. Je n'ai pas vu de moyen d'autoriser (1 fois, pour toujours).
[…] En clickant dessus je dois voir un overlay avec tous les details. Il faut
donc attendre ma reponse pendant au moins 5 minutes avant de passer. »

### Added
- (server) **Demandes d'autorisation interactives.** Chaque tour claude
  (musiciens, chef et ses slots, branches du mode double) passe
  `--permission-prompt-tool mcp__orch__approve` avec un serveur MCP local
  (`scripts/permission-mcp.mjs`). Un outil non autorisé n'est plus refusé
  sur-le-champ : le tour se met en pause et attend la décision.
  - Délai : 5 min par défaut. Il se règle avec `permissionTimeoutMin` (projet,
    puis `defaults` de config.json, en lecture seule) et
    `ORCH_PERM_TIMEOUT_MS` pour les tests.
  - Sans réponse : refus « expiré sans réponse ». Le model reçoit la consigne
    de contourner ou de poser la question (`NEEDS_USER_INPUT`).
  - L'outil MCP est masqué au model (`--disallowed-tools`), et c'est le seul
    serveur MCP du tour (`--strict-mcp-config`).
  - Désactivable sans redéploiement : `"permissionPrompts": false` (projet ou
    `defaults`).
- (server) Nouveaux modules `scripts/permission-store.mjs` et
  `public/permission-core.js` (règles partagées par le serveur et le
  navigateur). Routes :
  - `POST /api/permission/request`, `GET /api/permission/:id`,
    `POST /api/permission/:id/expire` : appelées par le tour ;
  - `GET /api/permissions` et `GET /api/permission/:id/details` (entrée
    complète, secrets masqués) ;
  - `POST /api/permission/:id/decide`
    (`allow_once | allow_always + rule | deny + message`) ;
  - `GET|POST|DELETE /api/permission-rules`.

  Les décisions et les règles exigent la même origine (`sameOriginOnly`, comme
  les clés API).
- (server) **Règles « toujours autoriser »** dans `permission-rules.json`
  (racine, non versionné, écriture en temp + rename ; jamais config.json).
  - Portées proposées : le motif (`Bash(git status:*)`, `Write(src/**)`,
    `WebFetch(domain:x)`), l'appel exact, ou l'outil entier.
  - Une règle de préfixe ne couvre jamais une commande composite (`&&`, `|`,
    `;`, `$( )`, redirection…).
  - Une règle choisie doit couvrir la demande qu'elle approuve (400 sinon).
  - La fois suivante, l'appel passe sans demande et la décision « règle » est
    journalisée.
- (server) Journalisation dans le log du musicien : `system/permission_request`
  et `notification/permission_decision`.
  - Le chef est prévenu (`[AUTORISATION EN ATTENTE]`) pour le signaler à
    l'utilisateur, sauf si la demande vient d'un chef.
  - Notification de bureau Windows.
- (viewer) **Bandeau 🔐** au-dessus de « À votre attention ».
  - Une carte par demande : projet, outil, aperçu, risque, compte à rebours,
    et les boutons « Autoriser une fois », « Toujours… » et « Refuser… ».
  - Au clic, un **overlay** de détails : projet, model, tour, étape du
    pipeline, répertoire de travail, raison de la demande, risque,
    horodatage, compte à rebours, dernier message du model, et entrée
    complète.
  - Dans l'entrée complète : la commande avec opérateurs et options colorés,
    un Write/Edit en diff, des blocs qui défilent.
  - Plus, dans l'overlay : choix de la portée, motif de refus transmis au model.
  - Lisible sur mobile (plein écran, cibles de 44 px).
  - Notification de bureau du navigateur, et voix si la lecture automatique
    est activée.
  - Règles permanentes listées et révocables (menu ⋮ → « Autorisations
    permanentes »).
  - « À examiner », la bande d'attention et /pupitre montrent « 🔐 attend
    autorisation » avec « Décider ».
  - Le journal du musicien montre chaque demande et son issue.
- (viewer) Les anciennes cartes de refus gardent « ✓ Vu » et gagnent
  « Toujours autoriser à l'avenir ».
- (android) 0.9.0 (versionCode 19) : bandeau d'autorisations avec compte à
  rebours, « Une fois / Toujours… / Refuser… », et un écran de détails
  complet (entrée en diff, portée, motif).
- Tests :
  - `scripts/_test_permission_prompt.mjs` : vrai `dispatch.mjs`, faux claude
    qui lance le vrai serveur MCP (`FAKE_CLAUDE_PERM`), vraies routes ;
  - parcours HTTP `permission-prompt` ;
  - parcours navigateur `permission-card`, `permission-deny` et
    `permission-mobile`.

### Changed
- (server) Supervision : un tour qui attend une autorisation garde l'état
  `live`, avec l'attribut additif `awaitingPermission`.
  - Il n'est jamais « sans progrès » (`stalled`).
  - `fleet-status` affiche « ATTEND AUTORISATION … — ne pas tuer » : les
    scripts restart-when-idle du chef le voient occupé.
  - `kill-stalled.mjs` refuse de le tuer (code 3), sauf avec `--force`.

### Security
- Aucun secret en clair dans l'overlay ni dans les détails servis : clés
  `sk-…`, `nvapi-…`, jetons GitHub, AWS et Slack, JWT, clés privées, hex de 48
  caractères ou plus, et affectations `*_KEY=`, `token:`, `Authorization:`.
  Au plus les 4 derniers caractères sont montrés.

## [0.44.0] - 2026-10-08

Demande utilisateur : « On va introduire une nouvelle notion pour chaque
tache : on peut donner 2 models (1 par defaut), et si 2 sont precises, on lance
la tache sur les 2, puis le 1er relis le tout pour en tirer le meilleur des 2. »

### Added
- (viewer) Page Models : par étape et par variante, un menu **« Principal »**
  et un menu **« Second (optionnel) »** (vide par défaut = exécution simple).
  - Badge **×2** sur la carte de l'étape quand un second est choisi.
  - Note sous les menus : les deux models travaillent en parallèle, puis le
    principal relit ; le coût et le temps valent environ ×2,5.
  - Avertissement quand le principal et le second sont identiques.
  - Le menu Second est désactivé tant qu'il n'y a pas de principal.
- (server) `PUT /api/model-routing/:task {…, role: 'second'}`, stocké dans
  `assignments[case].second`.
  - Mêmes validations que le principal ; le second exige un principal (409).
  - Retirer le principal retire aussi le second, et l'historique le trace.
  - Les choix existants deviennent le principal, sans aucune perte.
- (server) Exécution double : `dispatch.mjs --model A --second-model B
  [--second-provider claude|codex] [--dual-mode action|judge]`, par le nouveau
  `scripts/dual-run.mjs`.
  - **Isolation** : un worktree git par model (`logs/dual/wt/…`), les deux
    branches en parallèle. Chacune a son log, sa session et son `.pid` sous
    `logs/dual/<run>/`, avec son `system/init` (model et `modelSource`).
  - **Relecture** par le principal dans le vrai dépôt : il reçoit les deux
    diffs et résumés par fichiers (un second codex convient donc), fusionne,
    lance les tests et termine par « ## Synthèse double » (ce qu'il a retenu
    de chacun, et pourquoi).
  - Étape de jugement (`--dual-mode judge`) : deux rapports et une synthèse,
    sans fusion.
  - Aucun fallback, ni pour l'un ni pour l'autre model.
  - Si le second échoue, la relecture a lieu quand même et l'utilisateur est
    prévenu (`dual_branch_failed`, notification au chef).
  - Si le principal échoue, le tour se met en pause avec une question
    (`NEEDS_USER_INPUT`, sortie 2).
  - Coût et durée par branche et pour la relecture (`dual_summary`,
    `summary.json`). Les worktrees sont nettoyés, les diffs et résumés
    archivés.
  - Une exécution interrompue (parent tué) est reprise au lancement suivant :
    son travail, y compris non commité, est archivé en `*.interrupted.diff`,
    ses branches sont supprimées et son tour est clos.
  - Refus avant toute écriture : projet sans git, NVIDIA ou OpenRouter (pas
    encore d'outillage d'agent), ou model incohérent avec son provider → 64 ;
    dépôt non propre → 65.
  - La file, le drain et `spawnDirectDispatch` transportent `secondModel`,
    `secondProvider` et `dualMode`.
- (viewer) Journal du musicien : un seul tour, avec un encadré « ×2 » (les
  branches, la relecture, les avertissements).
- Tests : `scripts/_test_dual_model.mjs` (vrai `dispatch.mjs`, faux claude, copie
  git du pilote), section « second » de `_test_model_routing.mjs`, parcours HTTP
  `model-routing` et navigateur `models-dual`.

## [0.43.0] - 2026-10-08

Demande utilisateur : « Utilises la meme clef, et prevois dans la page Models,
un endroit pour entrer les clefs de nvidia et de openrouter. »

### Added
- (viewer) Page Models : section **« 🔑 Clés API »** pour NVIDIA et OpenRouter.
  - Pour chaque clé : son état (absente, configurée · acceptée, non vérifiée,
    invalide), les 4 derniers caractères (••••xxxx), la source (`.env` ou
    environnement du serveur) et la date de vérification.
  - Champ masqué (`type=password`), avec Enregistrer, Tester et Supprimer. Le
    champ est vidé après l'envoi : la valeur ne reste ni dans la page ni dans
    l'état du client.
  - Une clé enregistrée est vérifiée aussitôt. Le groupe OpenRouter n'est plus
    grisé pour les étapes de jugement (relecture du catalogue à chaud).
- (server) `scripts/api-keys.mjs` et les routes `GET /api/api-keys`,
  `PUT /api/api-keys/:name {value}`, `POST /api/api-keys/:name/test` et
  `DELETE /api/api-keys/:name`.
  - **La valeur n'est jamais renvoyée ni journalisée** : au plus les 4 derniers
    caractères.
  - Écriture atomique (temp + rename) dans le `.env` de l'orchestrateur
    seulement, les autres lignes restant intactes.
  - Validation stricte de la valeur : un retour à la ligne ne peut pas injecter
    de ligne dans `.env`.
  - Test minimal authentifié, envoyé seulement à l'hôte du fournisseur :
    OpenRouter `GET /api/v1/key` ; pour NVIDIA, une complétion d'un jeton sur
    un model présent dans le catalogue public.
  - Les écritures exigent la même origine, en plus du token gate.
  - Prise en compte à chaud : le catalogue et `dispatch.mjs` relisent `.env`.
- La clé OpenRouter de l'utilisateur est réutilisée, sur son autorisation
  (« Utilises la meme clef »). Elle a été copiée une fois dans
  `I:\orchestrateur\.env` par un script qui n'affiche jamais la valeur.
  Vérifiées : **OpenRouter OK**, **NVIDIA OK**.
- Tests : suite `_test_api_keys.mjs` (30, sur un `.env` de test), parcours HTTP
  `api-keys` et navigateur `api-keys-view` (instance de test hors ligne, son
  propre `.env`).

### Security
- `OPENROUTER_API_KEY` et `NVIDIA_API_KEY` sont retirées de `process.env` au
  démarrage du serveur, comme `ANTHROPIC_API_KEY`. Aucun fils (terminal
  central, `dispatch.mjs`, codex) n'en hérite. `dispatch.mjs` retire aussi
  `OPENROUTER_API_KEY` de l'environnement de ses tours.
- Un corps JSON illisible reçoit un message générique. Le message de
  `JSON.parse` (Node ≥ 20) recopiait le début du corps, donc une clé envoyée
  dans un JSON mal formé.

## [0.42.0] - 2026-10-08

Demandes utilisateur : « La reponse a ta question de classification : ok. » et
« si il manque des taches, ou une etape ne peut pas etre classee en une tache
precise, il faut remonter l'information en proposant une solution ».

### Added
- (server) **Lacunes de pipeline proposées.** Une entrée qui demande une action
  sans correspondre à aucun pipeline, ou qui correspond autant à deux pipelines,
  n'est **pas classée de force**.
  - Elle est traitée en Discussion, et un **signalement** est enregistré : la
    raison, une **proposition** concrète et une alternative. Les sortes de
    proposition : nouveau pipeline, nouvelle étape, nouvelle variante, ou
    rattachement avec la description complétée.
  - Une remarque ou une question n'est pas une lacune.
  - Le signalement est notifié **une fois au chef** (log et bureau), qu'il
    vienne du serveur ou de `dispatch.mjs` (balayage du journal toutes les
    minutes).
- (server) Routes :
  - `GET /api/pipeline-gaps` (ouvertes et décidées) ;
  - `POST /api/pipeline-gaps/:key/accept {choice: primary|alternative}` et
    `/reject` ;
  - `POST /api/pipeline-gaps {text, why, proposal, alternative?}`, pour le
    signalement explicite d'une étape sans case (futur moteur, musiciens).
- (server) **Accepter** ajoute la tâche à la structure **locale**
  (`model-routing.json` → `custom`, avec la décision dans `gapDecisions`),
  jamais au fichier versionné. Les pipelines effectifs sont ceux du code plus
  les ajouts (`applyCustom`). Le classifieur apprend les mots-clés acceptés et
  reconnaît désormais la demande.
- (viewer) Page Models :
  - bouton **« Lacunes proposées (n) »**, mis en évidence, et badge **⚑** sur
    la pill « ⇄ Models » ;
  - chaque lacune affiche la demande, le nombre d'occurrences, la raison et la
    proposition, avec Accepter, Accepter l'alternative ou Rejeter ;
  - après une acceptation, l'onglet du pipeline s'ouvre et la nouvelle case
    est mise en évidence (« ✦ ajouté »), menu prêt pour choisir son model.
  - Le panneau Observation marque « ⚑ lacune proposée » et « mode incertain →
    léger ».
- Tests : suite `_test_pipeline_gaps.mjs` (42), parcours HTTP `pipeline-gaps`
  et navigateur `gaps-view`.

### Changed
- (server) **Décision Q9** : quand la classification hésite entre léger et
  complet pour du développement, le mode retenu est **léger**
  (`modeUncertain: true`). La bascule en complet viendra du garde-fou du moteur
  si la demande grossit.
- (server) Le classifieur compare règles et texte **sans les accents**, car
  l'utilisateur écrit souvent « deploiement » ou « fonctionalite ». Il ignore un
  préfixe « projet : » et reconnaît les formes réellement tapées (« rajoutes »,
  « fais moi un site », « fenetre », « ne marche plus »…).
  - Mesuré sur les 101 dernières demandes au chef : 9 % de lacunes, toutes
    pertinentes (contre 40 % au premier jet).
- `docs/PLAN-pipeline-enforcement.md` : décision Q9, règle des lacunes (§1.4),
  phases suivantes décalées d'une version.

## [0.41.0] - 2026-10-08

Pipelines, **phase 1 : observation**. Demande utilisateur : « Il faut que toute
entree dans l'orchestrateur passe par les pipelines decides dans la page
Models ». Les réponses de l'utilisateur aux questions du plan sont intégrées.

### Added
- (server) **Classification et journal de toutes les entrées**, **sans aucun
  changement de comportement** : `scripts/pipeline-observe.mjs` et
  `logs/pipeline-observe.ndjson`.
  - Entrées couvertes :
    - composer → chef, @musicien, musicien direct, app Android (reconnue à son
      user-agent) ;
    - `dispatch.mjs` lancé hors du serveur, avec l'appelant déduit du dossier
      courant (chef, musicien ou humain) ;
    - réveil du chef, relais `NEEDS_CHEF_INPUT` dans les deux sens, notify,
      session neuve ;
    - **terminal interactif**, ligne par ligne ;
    - un filet de sécurité sur tout autre lancement.
  - L'identifiant d'observation suit l'entrée jusqu'au tour (`ORCH_OBS_ID`) : une
    entrée n'est comptée qu'une fois, même après la file ou le pool.
    `dispatch.mjs` retire la variable de l'environnement du tour.
  - Classifieur à règles `règles-v1` (gratuit, instantané), calé sur les vraies
    demandes du fleet : pipeline, mode (léger ou complet), confiance et raisons.
    Le choix explicite (`/dev`, `/incident`, `/léger`…) est respecté. Les entrées
    système relèvent du pipeline Routage. **Inclassable = Discussion** (décision
    de l'utilisateur).
  - Route `GET /api/pipeline-observe?n=`.
- (viewer) Page Models : panneau **« Observation »**. Il montre les
  classifications récentes (entrée, projet, appelant, pipeline, mode,
  confiance, extrait), les compteurs par pipeline et les inclassables, avec la
  mention « rien n'est encore imposé ».
- (server, viewer) Étapes **action / jugement** (`JUDGE_STEPS`).
  - NVIDIA et OpenRouter restent dans la page Models. Ils sont marqués
    « 🔧 outillage en construction » et grisés sur une étape d'action.
  - Le serveur refuse ces affectations (409) tant que `AGENT_HARNESS` ne les
    déclare pas outillés. Sur une étape de jugement, ils sont proposés
    normalement.
  - La légende et les sources l'indiquent.
- Projet pilote dédié **`pipelineLab`** (`I:\Dev\pipelineLab`, créé par
  `new-project.mjs`, hors de ce dépôt) :
  - petit module avec ses tests rapides (`npm test`, moins d'une seconde) ;
  - version visible (`pipelineLab v1.0.0`), CHANGELOG et USER_REQUIREMENTS
    dès la création ;
  - un `.orchestrateur/pipeline.json` pour les futurs critères de sortie.

### Changed
- `docs/PLAN-pipeline-enforcement.md` :
  - une section « Décisions du 2026-10-08 » ;
  - une nouvelle phase **Outillage NVIDIA / OpenRouter**, avec les essais réels :
    codex refuse `wire_api="chat"` et NVIDIA n'a pas `/v1/responses` ; codex
    avec OpenRouter est accepté et ne demande que la clé. Recommandation :
    codex comme harnais unique, OpenRouter en direct, NVIDIA via une passerelle
    Responses → chat intégrée au serveur ;
  - la notification de toute limite atteinte (dashboard, chef, bureau,
    événement de log) ;
  - le terminal interactif routé, et les phases renumérotées (P1 observation
    livrée, puis outillage, moteur sur `pipelineLab`…).

## [0.40.1] - 2026-10-08

Demande utilisateur : « Il faut que toute entree dans l'orchestrateur passe par
les pipelines decides dans la page Models, est-ce deja le cas ? Pour que chaque
etape soit effectivement encadree par le bon modele. »

### Added
- `docs/PLAN-pipeline-enforcement.md` : plan (aucun code modifié). Il couvre :
  - les 14 points d'entrée et leur rattachement à un pipeline ;
  - le moteur d'exécution étape par étape, avec un model par étape ;
  - les critères de sortie vérifiés par le code, notamment pour la boucle TDD ;
  - le jeton d'étape, qui empêche tout contournement ;
  - les coûts et latences, le pipeline léger, les phases et les questions à
    trancher.

  Mesure faite pour ce plan : `--resume` de la même session avec un autre
  `--model` fonctionne (contexte conservé), mais réécrit environ 59 k tokens de
  cache à chaque bascule.

## [0.40.0] - 2026-10-08

Demandes utilisateur : « Oui, tous les pipeline. Fais en sorte que l'interface
soit claire, et que l'on puisse bien comprendre les differents cas, et
assigner clairement un model a chacune des taches. », puis « On peut aussi
rajouter du travail sur images ? Videos ? Sons ? »

### Changed
- (server) **Models par tâche** : les 20 types répartis en 6 étapes sont
  remplacés par **13 pipelines en onglets** :
  - Développement (TDD canonique de Kent Beck) ;
  - Discussion, Routage (chef), Incident, Recherche, Audit sécurité ;
  - Maintenance, Nouveau projet, Données, Rédaction ;
  - Images, Vidéo, Audio.

  Chaque pipeline est un schéma de ses étapes dans l'ordre :
  - flèches entre les étapes ;
  - boucle TDD 4a → 4b → 4c → 4a encadrée, avec sa flèche de retour ;
  - retours possibles (↩, par exemple Revue → 4 ou Vérifier → Générer) et
    renvois vers un autre pipeline (⤳, par exemple Incident → Développement,
    variante Bugfix) ;
  - étapes optionnelles ou conditionnelles en pointillés ;
  - un récapitulatif « Boucles, retours et renvois ».
- Chaque étape porte un titre, une ligne « quand / quoi », un exemple tiré du
  fleet (sans nom de projet privé, le dépôt est public) et son menu de model.
- Les étapes à variantes ont un menu par variante, dans un volet repliable dont
  l'état est mémorisé. Une variante vide hérite du model de l'étape. Exemples :
  4b Vert (simple, complexe, mécanique, refactoring, migration), Diagnostiquer
  (simple, difficile), Générer / éditer / analyser (génération, retouche, OCR,
  légende, vignettes).
- Repères visuels :
  - un bandeau par onglet (à quoi il sert, quand il s'applique), avec la
    répartition des models par fournisseur ;
  - une légende des symboles ;
  - la couleur du fournisseur sur chaque étape, et des pastilles par variante.
- Conseils affichés, jamais imposés : « 3 / 4a et 4b par des models
  différents », « second avis sécurité par une autre famille ». Un ⚠ apparaît
  quand le conseil n'est pas suivi.
- Migration automatique de `model-routing.json` (ancien format) à la première
  lecture :
  - chaque ancien type est recopié sur ses nouvelles cases (par exemple
    refactoring → 4b Refactoring et 4c Refactor) ;
  - l'ancien fichier est sauvegardé en `model-routing.json.v1-bak` ;
  - les affectations perdues sont listées avec leur raison, dans un bandeau
    « Migration ». Les 14 affectations existantes de l'utilisateur ont toutes
    un équivalent.

### Added
- (server) **Capacités par model** dans `/api/model-catalog` : texte (agent avec
  outils), vision, génération d'image, audio en entrée, audio en sortie, vidéo.
  - OpenRouter : lues dans les modalités publiées.
  - codex : lues dans `input_modalities`.
  - NVIDIA : déduites du nom.
  - Anthropic : texte et vision.

  Une étape média ne propose que les models qui ont la capacité requise. Les
  autres groupes sont grisés avec leur raison (« aucun model génération
  d'images », « un LLM ne convient pas ici »). Le serveur refuse un model
  incompatible (400).
- (server) Groupe **« Outil local / non-LLM »** pour les étapes média : ffmpeg,
  ffprobe, yt-dlp, Whisper local, faster-whisper, whisper.cpp, Tesseract,
  Pillow, OpenCV, ImageMagick, Piper, eSpeak NG, synthèse vocale du navigateur,
  Windows SAPI, SoX, Demucs, jiwer.
  - Leur présence est détectée sur la machine (PATH, modules Python).
  - Un outil non installé est affiché mais n'est pas sélectionnable (409 côté
    serveur).
- Tests : suite `_test_model_routing.mjs` réécrite (71 contrôles), parcours HTTP
  `model-routing`, parcours navigateur `models-view` et `models-mobile`. Ils
  vérifient :
  - les 13 onglets, les étapes complètes et un menu par étape et par variante ;
  - les boucles et les renvois ;
  - les capacités et les outils locaux ;
  - la migration ;
  - la persistance après rechargement (onglet, volet de variantes, valeurs).

## [0.39.0] - 2026-10-08

Demande utilisateur : une interface, accessible depuis l'orchestrateur, qui
montre clairement l'enchaînement des tâches, avec sur chacune un model à
choisir dans un menu déroulant parmi Anthropic, OpenAI, NVIDIA et OpenRouter.

### Added
- (server) Vue **« Models par tâche »** (`#/models`, pill « ⇄ Models », menu ⋮,
  raccourci `g` puis `m`). Les 20 types de tâche sont placés dans un flux de
  6 étapes successives : Réfléchir → Écrire → Corriger → Vérifier → Livrer /
  opérer → Écrire sur le code. Sur PC, les étapes sont en colonnes de gauche à
  droite ; sur mobile, elles sont empilées. Chaque carte a un menu déroulant
  groupé par fournisseur, avec « (défaut du projet) », et un indicateur
  « ✓ enregistré ». Un historique des changements est disponible (date,
  ancien → nouveau).
- (server) `GET /api/model-catalog[?refresh=1]` sert les listes de models :
  - Anthropic : identifiants vérifiés avec la CLI claude ;
  - OpenAI : `models_cache.json` de codex ;
  - NVIDIA : cascade du failover lue dans `dispatch.mjs`, plus la liste
    publique `integrate.api.nvidia.com`, sans clé ;
  - OpenRouter : liste publique `openrouter.ai`, sans clé, limitée aux models
    qui savent appeler des outils.

  Le bouton « ↻ Rafraîchir les listes » les relit. Une source injoignable
  garde sa dernière liste connue. Un model du failover NVIDIA absent du
  catalogue est signalé.
- (server) `GET /api/model-routing` et `PUT /api/model-routing/:task
  {provider, model} | {default: true}` enregistrent les choix dans
  **`model-routing.json`**, qui n'est pas `config.json` et n'est pas versionné.
  L'écriture se fait en temp + rename, avec validation du type, du fournisseur
  et du model, et un historique borné à 500 entrées.
- Clé OpenRouter : seule sa présence est rapportée (variable d'environnement ou
  `.env` de l'orchestrateur), jamais sa valeur. Sans clé, le groupe OpenRouter
  est grisé « clé non configurée » et le serveur refuse ce choix (409).
- Désactivable à chaud : `config.json` → `"ui": {"modelRouting": false}`, ou
  `?models=0` pour un navigateur.
- Tests : suite `_test_model_routing.mjs`, parcours HTTP `model-routing`,
  parcours navigateur `models-view` et `models-mobile` (listes de fixtures,
  aucun réseau dans l'instance de test).

### Changed
- Titre du bouton « Musiciens / chercher » : la mention « parkés inclus »,
  restée de la 0.38.0, est retirée.

## [0.38.1] - 2026-10-08

Demande utilisateur : « Je voudrais rajouter un mode discussion sur
l'orchestrateur. Fais moi un plan ».

### Added
- `docs/PLAN-mode-discussion.md` : plan du mode discussion (interprétations,
  recommandation fils + chef en lecture seule, garde-fous par
  `--disallowed-tools`, passage à l'action, phases, questions à trancher).
  Aucun code modifié.

## [0.38.0] - 2026-10-05

Demande utilisateur : « [un projet] était un projet mis de côté, maintenant
qu'il est actif il n'est quand même pas revenu dans la liste principale. Ce
concept de mis de côté n'a plus d'intérêt. Fais une étude du code, et supprime
le concept. Fais attention à ne rien supprimer d'autre. »

### Removed
- (server) Champ `parked` de `/api/config` et `/api/pupitre`, champ
  `healthTracked`, cache de 60 s des projets parqués
  (`PUPITRE_PARKED_CACHE_MS`), route `POST /api/project/:name/park`. Tous les
  projets sont désormais scannés de la même façon.
- (viewer) Le concept « mis de côté » dans le dashboard :
  - bouton ⊟ des cartes et entrée « Mettre de côté / Remettre en avant » du
    menu du volet ;
  - groupe « Mis de côté » du rail Pilotage ;
  - groupe « Parqués » de la vue Projets, avec son compteur, son repli et son
    badge PARQUÉ ;
  - badge MIS DE CÔTÉ de l'annuaire et badge PARKED de `/pupitre` ;
  - mentions « santé non suivie » ;
  - étagère « En attente », qui était du code mort (jamais appelée, élément
    absent de la page), et ses styles.
- (android, 0.8.0, versionCode 18) Même concept dans l'app :
  - filtres `!parked` des listes, des onglets et de l'attention ;
  - section « Mis de côté » de la feuille Pilotage ;
  - compteur « mis de côté » ;
  - libellés « santé non suivie » ;
  - fonction `parkProject`.
- (config) La clé `parked` a été retirée des 13 projets qui la portaient
  dans le config.json local, en une écriture atomique ciblée : seules ces
  lignes ont changé. Elle est aussi retirée de `config.example.json`.

### Changed
- La classe CSS `pr-parked`, qui servait aussi au badge « CHEF » de
  l'annuaire, est renommée `pr-tag` (style inchangé).

### Added
- Test d'exigence : un ancien `"parked": true` resté dans un config.json est
  ignoré. Aucun projet n'est exclu de la liste principale, des cadres ni de la
  vue Projets. Il est vérifié par :
  - `_test_projects_view.mjs` (section 4, dont le config.json local) ;
  - le parcours HTTP `no-parked` ;
  - les parcours navigateur `groups` / `tiles` / `only` / `cards-order`.

  Les fixtures gardent ce marqueur sur zeta et eta. Exigence ajoutée au
  registre `docs/USER_REQUIREMENTS.md`.

### Notes
- Conservé volontairement : tous les projets, logs, sessions et files ; les
  vues Projets et Pilotage avec leurs autres groupes ; « Retirer de
  l'orchestre » ; le repli « Tous les musiciens » (quand les cadres sont
  désactivés) ; l'historique (CHANGELOG, TODO_LIST, documents de conception
  datés).
- Retour arrière : tag `pre-remove-parked-v0.37.2`.

## [0.37.2] - 2026-10-05

Signalement utilisateur : le panneau « Bash refusé pendant ce tour :
RESUME="…" … c'est cet appel précis que le CLI a refusé » apparaissait sur
l'envoi du résumé au chef. Presque tous les musiciens avaient aussi des
« erreur 500 » de notify.mjs sur les résumés longs : le premier envoi
échouait, une version courte passait.

### Fixed
- (server) **Cause des 500** : `/api/notify` limitait le corps à 2 Ko. Au-delà
  (tout résumé un peu long, d'autant que les accents comptent plusieurs
  octets), Express levait « entity too large », que le gestionnaire d'erreurs
  global renvoyait en 500.
  - La limite passe à 512 Ko.
  - Le gestionnaire renvoie désormais 413 (corps trop gros) ou 400 (JSON
    illisible), jamais 500 pour une erreur du client.
- (dispatch) **Consigne de callback** : elle ne demande plus une variable shell
  multi-ligne suivie de `printf | node notify.mjs --stdin`, que l'analyse de
  sécurité du CLI refuse en mode non interactif. Le musicien écrit son résumé
  avec l'outil Write dans `<projet>/.orchestrateur-callback.md`, puis lance
  une seule commande simple : `node …/notify.mjs chef --file "<fichier>"
  --source <projet>`.

### Added
- `notify.mjs --file <chemin>` : lecture UTF-8 (BOM retiré). Le fichier est
  supprimé après l'envoi (`--keep` pour le garder), et le message d'erreur du
  serveur est affiché. Contre un serveur pas encore redémarré, un texte trop
  long pour l'ancienne limite est envoyé en parties numérotées plutôt que
  perdu.
- Recettes :
  - `_test_user_requirements.mjs` : la consigne réellement injectée avec
    `--callback` contient la forme `--file`, sans `RESUME=`, `printf '%s'`,
    `--stdin` ni pipe ;
  - parcours HTTP `notify-long` : 20 Ko accentué (markdown, tableau) livré du
    premier coup, texte intact, fichier supprimé ; 600 Ko → 413 et non 500.

  Exigence ajoutée au registre `docs/USER_REQUIREMENTS.md`.

## [0.37.1] - 2026-10-05

Précision de l'utilisateur, avec le texte exact du panneau : « 🚫 PowerShell
refusé au dernier tour : Get-Content README.md,CHANGELOG.md,TODO_LIST.md,
package.json,… — + Ajouter PowerShell à ses outils ». Le bouton était
trompeur : PowerShell est déjà accordé, et c'est la commande `Get-Content` à
liste de fichiers que le CLI refuse.

### Fixed
- (viewer) Un refus Bash ou PowerShell dont seul le `result` est connu
  (motif du CLI hors de la fenêtre chargée) est classé « commande complexe » :
  explication et « ✓ Vu », jamais « Ajouter ». Un autre outil sans motif reste
  « inconnu », sans bouton « Ajouter » non plus.

### Added
- Fixture du cas exact : la commande réelle `Get-Content README.md,
  CHANGELOG.md,…,run-scrap-heap.bat -Encoding utf8; Get-ChildItem parts |
  select -first 5 Name`. Elle est testée :
  - dans `_test_permission_denial.mjs`, avec le motif du CLI puis avec le
    seul `result` ;
  - dans le parcours navigateur `denial-ack` : « commande », pas de bouton
    Ajouter, plus de texte « à ses outils », « ✓ Vu » le retire ; capture
    `refus-cas-exact`.

  Précision ajoutée au registre `docs/USER_REQUIREMENTS.md`.

## [0.37.0] - 2026-10-05

Retour utilisateur : « Même après l'avoir ajouté, je continue à avoir une
demande d'autorisation PowerShell pour [un projet]. Vérifie, et fais en sorte
que les demandes d'autorisations s'en aillent après validation. »

Cause : les refus ré-affichés venaient de l'analyse de sécurité du CLI
(commande PowerShell complexe), pas d'un outil manquant. Le volet comparait
l'outil aux `tools` de config.json, alors que PowerShell était accordé par
`.claude/settings.json`. Il proposait donc sans fin « + Ajouter PowerShell »,
qui ne pouvait rien régler. Ces refus dataient d'ailleurs d'avant que le
dossier soit marqué de confiance (0.30.0).

### Added
- (viewer) **Nature de chaque refus**, d'après les messages réels relevés
  dans les logs de la flotte :
  - outil non accordé ;
  - chemin hors du projet ou fichier protégé ;
  - commande refusée par l'analyse du CLI.

  Chaque refus porte son motif et une explication. « + Autoriser X »
  n'apparaît plus que pour un outil réellement non accordé.
- (viewer) **« ✓ Vu »** sur chaque refus, plus « ✓ Tout marquer vu ».
  Accorder un outil depuis un refus acquitte aussi ce refus. Un refus traité
  ne revient ni au rafraîchissement, ni au rechargement, ni dans un autre
  navigateur.
- (server) `POST /api/project/:name/denials/ack` ajoute au log du musicien un
  événement `notification/denials_acknowledged` (même conception que les
  questions acquittées et « Vu »). **Demande un redémarrage de 7777** : d'ici
  là, l'acquittement est gardé dans le navigateur.
- (dispatch) Consigne « commandes simples » ajoutée au prompt des musiciens :
  préférer Bash ou des commandes PowerShell simples, sans `$( )`, `@( )`,
  script, chemin calculé ni .NET. 91 refus de ce type ont été relevés sur la
  flotte.
- Recettes :
  - `_test_permission_denial.mjs` (+ 17 cas) : classification sur les
    messages réels, enrichissement, acquittements ;
  - parcours HTTP `denials-ack` ;
  - parcours navigateur `denial-ack` : refus « commande » sans Autoriser et
    retiré par « Vu », refus « outil » accordé puis retiré, persistance relue
    dans le log, panneau en direct ;
  - scénario 7c de la suite dispatch. Demande ajoutée au registre
    `docs/USER_REQUIREMENTS.md`.

### Fixed
- `_test_repo_hygiene.mjs` ne tourne que dans un dépôt dont il est la racine :
  dans une copie extraite d'un tag (`regression.mjs --ref`), git remontait au
  dépôt parent et le test échouait à tort.

### Notes
- Vérifié sur un projet jetable, puis supprimé : dans un dossier de confiance
  avec `PowerShell` autorisé, les formes complexes `Get-Content @(…)` et
  `$(…)` passent. Une règle de préfixe `PowerShell(Get-Content:*)`
  n'apporte rien : elle n'est pas ajoutée, et `--dangerously-skip-permissions`
  n'est jamais utilisé.
- Les refus encore affichés pour le musicien concerné ont été acquittés.

## [0.36.0] - 2026-10-04

Règle utilisateur pour toute la flotte : « que ce soit pour le chef ou pour
les musiciens, à partir du moment où je fais une demande spécifique à propos
d'une fonctionnalité, il faut rajouter un test de non-régression pour plus
tard ».

### Added
- (dispatch) **Règle des exigences utilisateur** ajoutée au prompt de chaque
  musicien, comme la règle de fin de tour, et invisible dans le fil. Elle
  demande que :
  - toute demande sur une fonctionnalité soit protégée par un test automatisé
    de la suite de non-régression, rejouée à chaque évolution ;
  - la demande soit tracée dans `docs/USER_REQUIREMENTS.md` (date, demande
    verbatim, test associé) ;
  - la suite soit rejouée avant et après toute modification ;
  - aucun test d'exigence ne soit supprimé ou affaibli sans l'accord
    explicite de l'utilisateur.
- (templates) Les nouveaux projets reçoivent la règle n° 6 dans leur
  `CLAUDE.md` et un modèle `docs/USER_REQUIREMENTS.md`, posés par
  `new-project.mjs`.
- `docs/USER_REQUIREMENTS.md` de l'orchestrateur : les 18 demandes déjà
  livrées (de 0.25.0 à 0.36.0), chacune avec ses tests. Exemples :
  - question acquittée, aucun fallback de model, `--new-session`, web pour
    tous ;
  - vue Projets, autorisations à la création ;
  - « Vu », arrêt par le chef, journal et cadres, bloc « En cours » retiré ;
  - plié / déplié, taille du texte, lecture audio.
- Recettes :
  - `scripts/_test_user_requirements.mjs` : consigne vérifiée dans le prompt
    réellement envoyé par `dispatch.mjs` (absente pour le chef et dans le
    fil), modèle et `new-project.mjs`, registre (chaque demande a un test,
    chaque référence existe, aucun nom de projet privé) ;
  - scénario 7b de `_test_pool_chef_dispatch.mjs`.
- Test manquant ajouté : `scripts/_test_repo_hygiene.mjs` couvre l'exigence
  « rien n'apparaisse sur le git » (0.29.2). Il vérifie que logs, `.token`,
  `.env`, `config.json`, `secrets/`, pièces jointes, APK, captures et
  instances de test ne sont pas suivis, et que `.gitignore` les garde.

## [0.35.0] - 2026-10-04

Demande utilisateur : « implémente une fonction de lecture audio des réponses,
déjà du chef ».

### Added
- (viewer) **Lecture à voix haute des réponses du chef**, avec la synthèse
  vocale du navigateur (Web Speech API) : locale, gratuite, sans service cloud
  ni clé.
  - Bouton « 🔊 écouter » (devient « ⏹ arrêter ») sur chaque bulle du chef.
  - Barre de lecture avec pause / reprise et arrêt, et progression par
    morceau.
  - Raccourci `Ctrl+Alt+L` : écouter la dernière réponse, ou arrêter.
  - Option « lire automatiquement les nouvelles réponses du chef »,
    désactivée par défaut et mémorisée.
  - Réglages dans le panneau ⚙ : voix (par défaut la meilleure voix
    française), vitesse, voix anglaise pour les passages en anglais, bouton
    « Tester la voix ».
  - **Texte lu nettoyé** :
    - Markdown retiré (titres, gras, puces) ;
    - liens remplacés par leur texte, URL nues par « lien vers domaine » ;
    - blocs de code jamais lus ;
    - chemins, SHA et longs identifiants remplacés ;
    - tableaux annoncés, et lus s'ils sont courts ;
    - symboles décoratifs retirés.
  - Le texte est découpé en phrases (220 caractères au plus) : les longues
    réponses ne sont plus coupées par le moteur.
  - Accessible : `aria-label` / `aria-pressed`, et progression annoncée
    (`aria-live`).
  - Mobile : barre et boutons de 44 px. Le bouton ⚙ est désormais visible sur
    mobile, pour accéder aux réglages de voix.
- (server) Drapeau `ui.tts` dans `uiFlags()` : `config.json` →
  `"ui": {"tts": false}` désactive la lecture à chaud, après le prochain
  redémarrage du serveur. `?tts=0` la désactive pour un seul navigateur, tout
  de suite.
- Recettes :
  - `scripts/_test_tts_text.mjs` (18 cas) : nettoyage du texte, découpe,
    langue ;
  - parcours navigateur `tts`, `tts-settings` et `tts-mobile`, avec une
    doublure de `speechSynthesis` qui vérifie le texte réellement envoyé, la
    pause, l'arrêt, le choix de la voix, la lecture automatique et la
    désactivation ;
  - captures bureau et mobile.

## [0.34.0] - 2026-10-04

Demande utilisateur : « donne la possibilité d'augmenter ou diminuer la taille
de la police ».

### Added
- (viewer) **Taille du texte réglable** sur tout le dashboard : fil, Pilotage,
  cadres, journal, vue Projets, panneaux, mobile.
  - Réglage « A− / 100 % / A+ » dans la barre du haut, toujours visible (aussi
    sur mobile, en cibles de 44 px), avec `aria-label`.
  - Six crans : 85, 90, 100, 110, 125 et 150 %. La préférence est mémorisée
    dans le navigateur et appliquée avant le premier rendu, sans éclair.
  - Raccourcis : `Ctrl+Alt+=` / `Ctrl+Alt+-` / `Ctrl+Alt+0`. `Ctrl+/-` reste
    au zoom du navigateur. Les raccourcis ne s'appliquent jamais dans un champ
    de saisie, ni avec AltGr (sous Windows, AltGr équivaut à Ctrl+Alt ; sur
    AZERTY, AltGr+0 tape « @ »).
- Parcours navigateur `text-size` (bureau) et `text-size-mobile`, avec
  captures à 85 % et 150 %.

### Changed
- (viewer) Les 292 tailles de police des feuilles de style passent de px à
  `rem`. La racine (16 px × échelle) porte le réglage, et `body` garde ses
  14 px : le rendu à 100 % est inchangé.

### Fixed
- (viewer) En grand texte, l'état d'une ligne de « À examiner » passait sous
  le bouton « ✓ Vu / ✓ Répondue ». Il s'ellipse désormais.
- (viewer) Sur mobile, les actions de la barre du haut passent à la ligne au
  lieu de sortir de l'écran.

## [0.33.0] - 2026-10-03

Retour utilisateur sur le journal d'activité : « les messages longs sont
tronqués, je ne peux pas tout lire. Faire un plié / déplié ? »

### Added
- (viewer) **Plié / déplié** dans le journal d'activité de chaque musicien.
  - Chaque entrée garde son aperçu court.
  - « ▸ Afficher tout » déplie le texte **complet** de la demande (sans
    boilerplate) et du résultat, sans quitter le journal.
  - Le texte complet est rendu en Markdown : titres, gras, listes, tableaux,
    blocs de code, liens.
  - « ▾ Réduire » replie l'entrée. Un second « ▴ Réduire », en bas d'un long
    texte, replie et ramène l'entrée à l'écran.
  - Au clavier : boutons natifs (Entrée / Espace), `aria-expanded` /
    `aria-controls`. Le focus reste sur le contrôle après chaque
    rafraîchissement.
  - L'état déplié est conservé pendant le rafraîchissement temps réel et
    quand on passe d'un volet à l'autre.
  - Sur mobile : cibles de 44 px. Tableaux et blocs de code défilent dans leur
    cadre, sans débordement horizontal de la page.
- (server) Chaque tour du journal (`/api/project/:name/journal`) porte
  `promptFull` et `resultFull` (`{text, cut}`), plafonnés à 12 000
  caractères chacun. Au-delà, le texte est coupé, l'interface le signale et
  renvoie à l'onglet « Log brut ».
- Recettes :
  - `_test_activity_journal.mjs` vérifie le texte complet, le boilerplate
    retiré et le plafond ;
  - le nouveau parcours navigateur `journal-fold` teste une entrée longue
    pliée puis dépliée (Markdown, clavier, état conservé, « Réduire » du bas) ;
  - les captures bureau et mobile montrent l'entrée pliée et dépliée.

## [0.32.0] - 2026-10-02

Retour utilisateur : « la fenêtre des musiciens En cours est trop petite, elle
fait doublon avec les dernières activités des musiciens ; on peut l'enlever ».

### Removed
- (viewer) Le bloc « En cours » de la colonne Pilotage, quand les cadres des
  musiciens sont affichés. La partie haute ne montre plus que « À examiner » ;
  la place libérée revient aux cadres. Le bloc réapparaît si `ui.railCards`
  est désactivé.

### Changed
- (viewer) Cadres du Pilotage :
  - les tours en cours viennent explicitement **en tête**, avec une bordure à
    la couleur de leur état ;
  - ils reprennent ce que seul l'ancien bloc affichait : la durée du tour
    (« tour N min », à la minute près) et la mention « données anciennes »
    quand l'instantané date ;
  - ils indiquent aussi la file derrière le tour (⏳ n).
  - La santé (sans progrès, processus perdu) reste dans « À examiner ». Le
    bloc n'avait ni bouton d'interruption ni file.
  - Un cadre en cours mais malade (processus perdu, sans progrès) prend la
    couleur d'alerte, plus celle de « en cours ».

### Fixed
- (viewer) La partie haute du Pilotage (« À examiner ») se faisait écraser par
  la liste des cadres, et sa dernière ligne était coupée. Elle garde sa hauteur
  (48 % au plus), et les cadres prennent le reste.
- Parcours navigateur adaptés : le parcours `rail` vérifie les cadres en tête,
  et le nouveau parcours `rail-no-running` vérifie l'absence du bloc et la
  part de place des cadres. `cards-order` impose l'ordre « en cours, puis
  activité ».

## [0.31.0] - 2026-10-02

Retours utilisateur sur le dashboard :
- un musicien arrêté par le chef s'affichait « ✕ Échec » ;
- rien ne permettait de le marquer comme vu, et il restait dans « À examiner »
  même après avoir été consulté ;
- le volet d'un musicien ne donnait accès qu'à son log, alors qu'il était
  censé résumer ses actions.

### Added
- (server, viewer) **« Vu » sans relancer de tour** : `POST /api/ack/:project`.
  - Un échec ou un arrêt est acquitté par un événement
    `notification/acknowledged` ajouté au log. Il survit au redémarrage et
    part par le SSE.
  - Un résultat en attente l'est par le marqueur de lecture.
  - Une question ou un tour en cours renvoie 409.
  - Boutons « ✓ Vu » / « ✓ Répondue » sur chaque ligne de « À examiner »,
    « ✓ Marquer vu » dans la bande d'attention et dans le volet.
  - **Ouvrir le volet vaut « vu »** pour un échec, un arrêt ou un résultat,
    jamais pour une question.
- (viewer) **Journal d'activité** : le volet s'ouvre sur la liste des tours du
  musicien. Chaque tour donne :
  - la demande, sans boilerplate ;
  - ce qu'il a fait, en 1 à 3 lignes tirées du résultat ;
  - les commits, versions et URL détectés ;
  - l'issue, la durée, le coût et le model.

  Le journal se met à jour en temps réel ; le log brut reste dans l'onglet
  « Log brut ». Il est servi par `GET /api/project/:name/journal` : lecture
  de la fin du log seulement, en asynchrone, avec un cache incrémental. Aucun
  appel à un LLM.
- (viewer) **Cadres des musiciens** dans la 2ᵉ partie verticale du Pilotage :
  un cadre par musicien, du plus récemment actif au plus ancien, avec son
  état, sa dernière action et depuis quand. Un clic ouvre son journal. Les
  états sont ceux de la vue Projets (`Projets.describe`).
- `public/turn-core.js` réunit les règles « vu », « arrêt par le chef » et le
  journal, partagées par le navigateur et le serveur. Recette :
  `scripts/_test_activity_journal.mjs`, qui inclut kill-stalled contre le vrai
  dispatch.mjs. Nouveaux parcours HTTP et navigateur (desktop et mobile) dans
  `regression.mjs`.
- Désactivable sans redéploiement, à chaud : `config.json` →
  `"ui": { "activityJournal": false, "railCards": false }`. Pour un seul
  navigateur : `?journal=0` / `?cadres=0`.

### Changed
- **Arrêt par le chef ≠ échec**. L'état affiché est « ■ Arrêté par le chef »,
  avec le motif s'il est connu.
  - `kill-stalled.mjs <projet> [--reason "…"]` écrit `stopped_by` et
    `reason`.
  - Le nom de projet est désormais validé.

### Fixed
- Après un `kill-stalled`, `dispatch.mjs` écrivait un second result (« model
  demandé indisponible… le CLI a échoué sans result »), qui masquait l'arrêt.
  - kill-stalled pose maintenant `logs/<projet>.killed` avant de tuer, et
    dispatch.mjs clôt le tour sans rien ajouter.
  - Les réducteurs ignorent ce result parasite dans les anciens logs.
- (viewer, mobile) Le volet plein écran passait sous la barre du haut
  (contexte d'empilement de `.main-row`), et son bouton « Retour » était
  intouchable.

## [0.30.0] - 2026-10-02

Demande de l'utilisateur : « les autorisations auraient dû être données à la
création ». Cas constaté sur un projet tout juste créé : trois appels à
l'outil `PowerShell` ont été refusés en mode headless (`cd …;` composé, chemin
vu comme UNC).
L'autorisation accordée ensuite depuis le dashboard (`add-tool`) a été écrite
dans `.claude/settings.json`, mais sans effet : le workspace n'était pas de
confiance. Dans ce cas, `claude -p` écarte toutes les règles `permissions.allow`
du projet (« Ignoring N permissions.allow entries… this workspace has not been
trusted »). 21 projets de la flotte étaient dans ce cas.

### Added
- `scripts/workspace-trust.mjs` :
  - marque un workspace de confiance dans `~/.claude.json`
    (`projects["I:/Dev/X"].hasTrustDialogAccepted`, plus la forme
    antislash si elle existe) ;
  - ajoute à `.claude/settings.json` du projet les outils standard et
    `PowerShell`.

  Ce fichier est partagé par tous les claude en cours, d'où ces précautions :
  - sauvegarde `~/.claude.json.orchestrateur-bak` avant écriture ;
  - lecture, modification et écriture en une seule passe brève ;
  - fichier temporaire renommé par-dessus, sans rien écraser si le fichier a
    changé entre-temps ;
  - relecture de contrôle, avec nouvel essai si une autre instance a écrit
    une copie périmée ;
  - seule l'entrée du projet est modifiée.
- `scripts/trust-projects.mjs [<projet>…] [--dry-run] [--json]` applique la
  même correction aux projets existants, en n'ajoutant que ce qui manque, et
  affiche l'état avant/après. Les réglages du chef ne sont pas modifiés.
  Appliqué à toute la flotte : 33 projets sur 33 sont de confiance (21 ne
  l'étaient pas avant).
- `scripts/_test_workspace_trust.mjs` (26 assertions, faux `~/.claude.json`),
  joué par `regression.mjs`.

### Changed
- `new-project.mjs` : un projet créé est aussitôt opérationnel, avec ses
  permissions et son workspace de confiance. Dans une racine de test, le vrai
  `~/.claude.json` n'est jamais touché sans `ORCH_CLAUDE_JSON`.
- (server) `POST /api/project/:name/add-tool` marque aussi le workspace de
  confiance (champ `trusted` dans la réponse). **Prise en compte au prochain
  redémarrage de 7777.** L'instance de régression pointe `ORCH_CLAUDE_JSON`
  vers sa propre copie.

## [0.29.4] - 2026-10-01

### Changed
- README professionnel (en anglais, comme le dépôt public) : présentation,
  fonctionnalités, statut, prérequis, installation, configuration (fichiers
  et noms de variables d'environnement, sans valeurs), utilisation,
  architecture, tests et non-régression, déploiement, versionnage, feuille de
  route, sécurité et signalement, contribution, licence, auteur.

## [0.29.3] - 2026-10-01

### Changed
- Le dépôt public s'appelle désormais **`StephaneHe/orchestrateur`** : l'outil
  ne pilote pas que Claude (Codex/OpenAI, repli NVIDIA). Ce dépôt neuf a été
  créé depuis l'historique nettoyé et ne contient aucun objet antérieur à la
  réécriture. README neutre côté fournisseurs, avec l'URL de clonage. L'ancien
  dépôt privé `claudeOrchestrateur` n'est plus le remote `origin`.
- La licence MIT (`LICENSE`) et l'avertissement du README (dashboard sans
  authentification, à n'ouvrir que sur un réseau de confiance) sont arrivés
  avec cette publication.

## [0.29.2] - 2026-10-01

Passe sécurité git (directive utilisateur : « rien n'apparaisse sur le git, ni
dans l'historique »). L'historique du dépôt a été réécrit.

### Security
- **Historique réécrit** (`git filter-repo`) : en sont retirés `logs/`,
  `attachments/`, `builds/`, `config.json`, les captures d'écran (`docs/*.png`,
  `docs/**/captures/`, `ui-*.png`, `android/*.png`), l'ancien jeton du
  dashboard codé en dur dans l'app Android, le nom d'hôte et les IP
  Tailscale/LAN. Le `.token` a été régénéré.
- (android, 0.7.0) **Le jeton n'est plus jamais compilé dans l'app.** Il se
  saisit dans l'écran de configuration (champ masqué, facultatif) et part en
  `X-Orchestrator-Token` sur toutes les requêtes, SSE comprise, seulement s'il
  est renseigné. Plus d'adresse serveur préremplie.

### Added
- `README.md` (avertissement : l'API de dispatch exécute des commandes sur la
  machine) et `config.example.json` anonymisé. `config.json` reste local et
  n'est plus versionné : `copy config.example.json config.json`.

## [0.29.1] - 2026-09-28

Signalement utilisateur : « un petit panneau me demande une autorisation mais
sans me dire laquelle ; une fois le musicien ouvert, je ne vois pas quelle
autorisation a été demandée, et le musicien continue ». C'était un **faux
positif** : le tour de la vue Projets avait lu `public/app.js`, dont le texte
contient « requires approval ». Or toute `tool_result` contenant cette chaîne
était prise pour un refus.

### Fixed
- (server, viewer) **Un refus d'autorisation n'est détecté que s'il est réel.**
  Il faut une `tool_result` avec `is_error: true`, dont le texte **commence**
  par un libellé réel du CLI claude, relevé dans les logs de la flotte :
  - « This command requires approval » ;
  - « Claude requested permissions to use|write to|edit … but you haven't
    granted it yet » ;
  - « This Bash|PowerShell command contains multiple operations. The following
    part(s) require(s) approval » ;
  - « Permission to use X … has been denied » ;
  - « …denied by your permission settings ».

  Un Read, ou une sortie de grep, qui contient la chaîne ne déclenche plus
  rien. Nouveau module partagé : `public/permission-denial.js`. Il remplace
  les quatre détections par sous-chaîne d'`app.js` : réducteur `Musician`,
  fil des cartes, toast, rendu d'événement.
- (android) Même règle dans `Musician.kt`, avec des motifs identiques au web
  (vérifié par test) ; `is_error` ajouté au modèle `Block`. versionName
  **0.6.1**, versionCode **16**. Compilé (`compileDebugKotlin`), mais **APK
  non reconstruit ni publié**.

### Changed
- (viewer) **Le panneau de refus dit toujours** quel musicien, quel outil,
  quel appel (commande, fichier, requête…), le motif du CLI, et quoi faire.
  - Le bouton « + Autoriser X » n'apparaît que si X manque aux outils du
    musicien.
  - Si l'outil est déjà autorisé, le panneau explique que c'est cet appel
    précis que le CLI refuse.
  - Un refus sans outil ou sans appel connu n'est **jamais** annoncé : plus
    de panneau vague.
- (viewer) Le volet musicien affiche les refus (zone `.dive-denials`) : ceux
  du tour en cours, sinon les `permission_denials` du dernier résultat.
- (server, cli) Aucune détection de refus n'existait dans `server.js`,
  `/api/pupitre` ou `fleet-status` : rien à y changer.

### Added
- (tests) `scripts/_test_permission_denial.mjs` (27) : chaque libellé réel,
  les faux positifs de l'incident, les refus complets, la pertinence du
  bouton, les motifs identiques web / Android.
- (tests) Deux parcours navigateur dans la batterie de non-régression : un
  Read piégé ne déclenche rien, et un vrai refus produit un panneau complet
  (toast + volet).

## [0.29.0] - 2026-09-28

Demande utilisateur : « je veux voir en un coup d'œil le statut de chacun des
projets ». Conception : synthèse des propositions de Fable 5.1 et de GPT-6
Astra, dans `docs/dashboard-status/SYNTHESE.md`. Point de retour posé avant
toute modification : tag `pre-status-view-v0.28.0` (`17c0899`).

### Added
- (server, viewer) **Vue « Projets »** (`#/projets`) : tous les projets d'un
  coup d'œil.
  - Entrées : pill « ▦ Projets » de la topbar, avec des compteurs toujours
    visibles (⚠ attention · ● en cours) ; menu ⋮ ; touches `g` puis `p`.
  - Quatre groupes disjoints, dans cet ordre : À votre attention, Actifs et en
    attente, Au repos, Parqués. Un parqué qui travaille ou pose une question
    remonte dans le bon groupe avec son badge.
  - Tuile en deux lignes : glyphe + **mot** d'état (jamais la couleur seule),
    ligne d'activité ou de question, âge, et chips (file, rapport promis au
    chef, model, CHEF, PARQUÉ). Une ligne « détails » facultative ajoute :
    - version **source** du code ;
    - date de copie de l'APK ;
    - coût et durée **rapportés** du dernier tour.
  - Outils : filtre texte (`/`), compteurs qui isolent un groupe, clavier
    (flèches, Échap).
  - Temps réel par le flux SSE et l'instantané existants, sans aucun poll
    supplémentaire. Réordonnancement stable, jamais sous le pointeur ni sous
    le focus.
  - Mobile sur une colonne, cibles ≥ 44 px ; annonce `aria-live` des
    nouvelles questions.
- (server) `/api/pupitre`, champs additifs :
  - par ligne : `lastActivityAt`, `lastActivitySource`, `lastTurn`,
    `mission`, `callbackTo`, `healthTracked`, `version`, `build` ;
  - au niveau flotte : `ui`.

  `/api/config` expose aussi `ui`. Versions et APK sont relus en **tâche de
  fond asynchrone** (60 s, liste fixe de fichiers, jamais d'I/O synchrone sur
  `I:\Dev` dans une route).
- (server) **Désactivation sans redéploiement** :
  - `config.json` → `"ui": { "projectsView": false }`, relu à chaud :
    signal `fleet_config_changed`, la vue disparaît des dashboards ouverts ;
  - côté navigateur, `?projets=0` / `?projets=1`.

  Défaut : activée.
- (tests) **Batterie de non-régression `scripts/regression.mjs`** :
  - toutes les suites node ;
  - une **instance de test isolée**, construite depuis n'importe quel ref git
    ou dossier (`_regression_sandbox.mjs`) : port libre, flotte de 14
    fixtures, faux `claude`, 7777 réécrit puis vérifié absent ;
  - 18 parcours HTTP et 33 parcours navigateur (Edge / Playwright,
    `_regression_browser.mjs`) sur tout le dashboard ;
  - rapports JSON et comparaison avant/après (`--compare`) ;
  - code de sortie non nul au moindre échec.
- (docs) `docs/dashboard-status/SYNTHESE.md` (conception) et
  `NON-REGRESSION.md` : tableau avant/après, 0 régression, retour arrière
  testé (revert → identique au tag), captures `captures/{avant,apres}/`.
- (tests) `scripts/_test_projects_view.mjs` (31) : champs du cœur, classement
  réel de `projets.js` en VM, contrats de `/api/pupitre`.
- (dev) `playwright-core` en devDependency (pilote l'Edge installé ; aucun
  navigateur téléchargé).

### Changed
- (server) `/api/pupitre` renvoie l'**état réel des parqués** (scan avec cache
  de 60 s) au lieu d'un `idle` forcé. La santé reste non suivie pour eux
  (`stalled`/`deadInFlight` à `false`, `healthTracked: false`) ; `/pupitre`
  n'affiche donc plus « PRÊT » pour un parqué en plein tour.

### Fixed
- (server, cli) `tailLines` (`fleet-status-core`) et `scanProjectState`
  jetaient **toujours** la première ligne du log, même quand le fichier
  entier tenait dans la fenêtre de 256 Kio. Un petit log perdait ainsi son
  premier événement (`user_prompt` d'ouverture, question…). La ligne n'est
  plus jetée que si la fenêtre commence en cours de fichier.
- (tests) `_test_queue_sidecar_sweep.mjs` était rouge depuis 0.24.0 : son bac
  à sable n'avait pas `newQueueEntryId`, la ReferenceError était avalée, et le
  test annonçait à tort une file perdue. Le serveur n'était pas en cause.

`server.js` est modifié : **redémarrage requis** (par le chef, via
`restart-orchestrateur.mjs`). La nouvelle vue n'apparaît qu'après.

## [0.28.0] - 2026-09-27

Règle utilisateur : « tous les projets doivent avoir droit au web et à la
lecture ». Elle remplace le « web en opt-in » de 0.27.0.

### Changed
- (config, non versionné) `defaults.allowedTools` =
  `Read,Edit,Write,Bash,WebFetch,WebSearch,Grep,Glob`. Les 16 overrides
  `tools` ont été complétés avec les outils manquants de cette liste, sans
  rien retirer : BookHaven, par exemple, garde son `Agent`. L'écriture est
  atomique, avec deux contrôles : seuls `defaults.allowedTools` et
  `projects[].tools` ont bougé, et aucun outil n'a été retiré. C'est effectif
  immédiatement pour les dispatches, car `dispatch.mjs` relit `config.json`.
  Aucun autre outil de lecture n'a été ajouté : `Read` couvre fichiers,
  images, PDF et notebooks, `Grep`/`Glob` la recherche, et l'ancien `LS`
  n'existe plus.
- (dispatch, server, cli) Les replis codés en dur, utilisés si `config.json`
  n'a pas de défaut, ont la même liste : `dispatch.mjs`, `new-project.mjs`, et
  `FALLBACK_TOOLS` de `server.js`, qui remplace six occurrences.
- (cli) **`new-project.mjs` fait hériter le défaut** : pas d'entrée `tools`.
  `--tools` est fusionné avec le défaut et ne sert qu'à ajouter (par exemple
  `Agent`) ; un `--tools` plus étroit ne crée pas d'override. `--web` est
  obsolète : accepté, sans effet, avec un avertissement.
- (codex) Conséquence directe de 0.27.0 : tous les dispatches codex ont la
  recherche web live, car tous les projets ont désormais le web.

### Added
- (tests) `scripts/_test_tools_resolution.mjs` évalue la vraie expression de
  `dispatch.mjs` et le vrai `allowedToolsFor` de `server.js` sur le vrai
  `config.json`. Les 32 projets sont conformes, et les deux résolutions sont
  identiques. `_test_explicit_model.mjs` (55) couvre le nouveau
  comportement de `new-project`.
- (docs) `CLAUDE.md`, puce « Web et lecture pour tous les projets ». Dans
  `I:\Dev\Chef\CLAUDE.md` : section Escalation (web et lecture par défaut),
  et remplacement du paragraphe 0.27.0 « un projet sans `tools` n'a pas le
  web ».

`server.js` est modifié (constante de repli) : redémarrage requis, mais sans
urgence. `config.json` ayant ses défauts, le repli ne sert pas.

## [0.27.0] - 2026-09-27

Contexte : BtLocator doit avoir accès à internet, et trois models doivent
produire chacun un état de l'art indépendant.

### Added
- (dispatch) **`--new-session`** démarre le tour sans `--resume`. L'ancienne
  session n'est jamais effacée : `logs/<p>.session` est archivé en
  `.session.bak-<horodatage ISO>`, et le `session_id` du nouveau tour devient
  le courant. Si l'archivage échoue, le tour est annulé plutôt que de
  reprendre l'ancienne session.
  - L'archivage n'a lieu qu'après la décision de file : une demande mise en
    file n'archive rien. Le flag voyage avec l'entrée (`newSession`), et le
    drain le repasse.
  - API : `POST /api/dispatch {newSession: true}`. `queue.mjs` affiche
    « SESSION NEUVE ».
  - Claude uniquement : ignoré avec `--provider codex`, sans toucher à la
    session claude.
  - Traçabilité : le `user_prompt` porte `newSession` et `archivedSession`.
- (dispatch) **Recherche web pour codex.** `codex exec` n'a pas de `--search`
  (c'est un drapeau de la TUI). La clé de config `web_search`
  (`disabled|cached|indexed|live`) a été vérifiée hors ligne sur codex-cli
  0.154.0 : `live` est accepté, une valeur invalide est rejetée au chargement.
  - `-c web_search=live` est passé quand les `tools` du projet accordent le
    web, rien sinon. C'est le même opt-in que côté Claude.
  - Aucune clé n'est transmise et l'auth OAuth est inchangée. C'est un outil
    côté serveur OpenAI, que le bac à sable ne bloque pas.
  - `system/init.webSearch` le trace. Les recherches apparaissent en
    `tool_use` `web_search` : le mapping existait déjà.
- (cli) **`new-project.mjs --web`** ajoute WebFetch,WebSearch, combinable
  avec `--tools`. Sur un projet déjà enregistré, `--web` ajoute seulement ces
  deux outils, sans jamais rien retirer. Sans `--web`, le script affiche
  « AUCUN accès web ». Le web n'est pas activé par défaut : la règle dure veut
  que tout scope plus large que `Read,Edit,Write,Bash` soit un opt-in par
  projet, car le web ouvre l'injection de prompt et l'exfiltration.
- (tests) `_test_explicit_model.mjs` (56), recette dispatch de bout en bout,
  isolée, sans réseau. Elle couvre :
  - `--new-session` : sans `--resume`, archive intacte, nouveau sid courant,
    trace ; sans session existante ; ignoré avec codex ;
  - le chemin de file ;
  - codex `web_search=live` avec ou sans outils web ;
  - `new-project --web` : nouveau projet, combinaison avec `--tools`, ajout
    sur une entrée existante, idempotence, aucune autre entrée touchée.

  `_test_queue_api.mjs` (45) : `newSession` survit au drain.
  `new-project.mjs` accepte aussi `DISPATCH_ROOT_FOR_TESTS`.
- (docs) `CLAUDE.md`. Dans `I:\Dev\Chef\CLAUDE.md`, section dispatch :
  `--new-session` avec l'exemple des trois études, et « un projet sans `tools`
  n'a pas le web ».

### Changed
- (config, non versionné) `config.json` : `"tools":
  "Read,Edit,Write,Bash,WebFetch,WebSearch"` pour **BtLocator** et
  **SmartKeyGuard**. L'écriture est atomique, et un contrôle a vérifié que
  rien d'autre ne changeait. C'est effectif immédiatement, car `dispatch.mjs`
  relit `config.json` à chaque dispatch.
- (server) `spawnDirectDispatch`, l'entrée de file, le drain et
  `POST /api/dispatch` transportent `newSession`. **`server.js` modifié :
  redémarrage requis** (par le chef) pour `--new-session` via la file et
  l'API. Un `--new-session` passé directement à `dispatch.mjs` fonctionne dès
  maintenant.

## [0.26.0] - 2026-09-27

Règle utilisateur : « si un modèle est précisément demandé, aucun fallback
n'est toléré ».

### Added
- (dispatch) **Model explicite = aucun fallback.** Un model est explicite dès
  qu'il arrive par `--model`, y compris depuis la file, le pool ou l'API, qui
  repassent tous `--model` tel quel. Le tour tourne alors sur ce model ou
  échoue. Ce qui est désormais refusé :
  - le failover Claude → NVIDIA, au démarrage sous limite comme en cours de
    tour ;
  - le repli codex (`FAILOVER_CODEX_MODEL`) ;
  - le repli sur le défaut du projet ou de la flotte.

  Échec propre : `system/fallback_refused` (model demandé, raison), puis un
  `result` `is_error`, `subtype: error_model_unavailable`, avec la cause
  « model demandé X indisponible : <raison> — aucun fallback (règle
  utilisateur) ». Ce result n'est **pas** `synthetic` : le chef est notifié et
  réveillé en ✕. Il omet `duration_api_ms`, donc n'est jamais pris pour un
  result fantôme. Le drapeau de limite de flotte reste posé pour que les
  dispatches sans model explicite continuent de basculer.
- (dispatch) **Détection de substitution.**
  - claude : `system/init.model` et chaque `assistant.message.model`
    (`<synthetic>` exclu). Un écart tue l'arbre du CLI dès l'`init`, avant
    tout travail. `modelUsage` n'est pas utilisé : dans les logs réels, il est
    cumulé sur la session reprise (jusqu'à trois models listés) et inclut des
    appels annexes Haiku, il ne prouve rien pour un tour.
  - codex : son flux `--json` ne donne pas le model, donc la rollout
    `~/.codex/sessions/…-<thread_id>.jsonl` est relue après le tour. Si elle
    est introuvable, `system/model_unverified` est journalisé sans faire
    échouer le tour.

  La correspondance tolère un suffixe de date et un alias nu, mais jamais un
  préfixe : `claude-opus-5-5` ≠ `claude-opus-5`.
- (dispatch) Un tour à model explicite dont le CLI meurt sans `result` (model
  inconnu, par exemple) est clos avec sa cause au lieu de laisser le panneau
  figé.
- (dispatch) `DISPATCH_ROOT_FOR_TESTS` : racine alternative (`config.json`,
  `logs/`) réservée aux recettes. Le drapeau de limite étant à l'échelle de la
  flotte, le simuler dans le vrai `logs/` ferait basculer tous les musiciens.
- (tests) `scripts/_test_explicit_model.mjs` (31) : le vrai `dispatch.mjs` de
  bout en bout avec des doublures `claude`/`codex`, sans réseau. Il couvre :
  - la limite au démarrage et pendant le tour, avec et sans `--model` (le
    failover sans `--model` est inchangé) ;
  - la substitution arrêtée dès l'`init` ;
  - le suffixe de date toléré ;
  - la rollout codex conforme, différente ou introuvable ;
  - le model conservé par la file ;
  - le ✕ et le réveil via le vrai `reduceMusician`.
- (docs) `CLAUDE.md` ; `I:\Dev\Chef\CLAUDE.md`, section models : un
  `--model` explicite ne connaît aucun fallback ; le chef doit rapporter le ✕,
  sans redispatcher sur un autre model sans l'accord de l'utilisateur.

### Changed
- (server) `[fallback-refusé]` est tracé dans `logs/server-debug.log`. Il n'y
  a plus de drain immédiat de la file derrière un ✕ « model indisponible » :
  sous limite, l'entrée suivante échouerait ou basculerait sans rien produire.
  Le balayage de secours s'en charge, jamais sous limite. **`server.js`
  modifié : redémarrage requis** (par le chef).

## [0.25.1] - 2026-09-27

### Fixed
- (dispatch) **Avec `--provider codex`, `--model <id>` était ignoré.**
  `runCodex` retombait sur `'gpt-4o'` codé en dur dès qu'aucun `codexModel`
  n'était configuré, ce qui est le cas du poste. Le `--model` demandé par le
  chef et le défaut de `~/.codex/config.toml` (`gpt-5.6-sol`) étaient donc
  ignorés, alors que le chef n'a pas le droit d'écrire `config.json`. L'ordre
  de choix, hors failover, est désormais :
  1. `--model` ;
  2. `codexModel` du projet ;
  3. `defaults.codexModel` ;
  4. sinon, aucun `--model` n'est passé et codex applique son `config.toml`.

  Le `'gpt-4o'` codé en dur a disparu.

### Changed
- (dispatch) **Le leg de failover codex ne change pas** : c'est le
  `codexModel` configuré, sinon `FAILOVER_CODEX_MODEL`. Le `--model` d'un
  dispatch Claude qui bascule en failover n'atteint jamais codex.
- (dispatch) **Refus avant toute écriture (exit 64)** d'un model Claude
  (`claude|opus|sonnet|haiku|fable…`) avec `--provider codex`, et d'un model
  OpenAI (`gpt|o<n>|codex…`) sans lui, avec un message qui dit quoi faire.
- (dispatch) **Traçabilité** : le `system/init` codex porte `model`, soit le
  model passé, soit celui que désigne `config.toml` quand on laisse codex
  choisir. Il porte aussi `modelSource` (`flag|project|defaults|codex-config|
  failover`). Le `result` codex porte le même `model`.

### Added
- (tests) `_test_pool_chef_dispatch.mjs` (36) : refus réels par
  `dispatch.mjs` sans écriture de log ; ordre de choix évalué sur
  l'expression réelle de `runCodex` (dont le failover inchangé) ; lecture du
  `config.toml` (clé de premier niveau, `CODEX_HOME`, fichier illisible) ;
  plus de `gpt-4o`.
- (docs) `CLAUDE.md` : section « Provider et model d'un dispatch ».
  `I:\Dev\Chef\CLAUDE.md` : « Models OpenAI (via codex) », avec
  `--provider codex --model <id>`, l'ordre de choix, les models disponibles et
  où vérifier le model utilisé.

`server.js` n'est pas touché et `dispatch.mjs` est lu à chaque exécution :
aucun redémarrage n'est nécessaire.

## [0.25.0] - 2026-09-27

On peut acquitter la question d'un musicien **sans le relancer**. Signalement :
« l'affichage montre toujours une question de TranslateOverlay à laquelle j'ai
déjà répondu ».

### Added
- (server) **`POST /api/question/:project/resolve {note?, by?}`**, derrière le
  token gate. La route ajoute au log du musicien un événement
  `notification/question_resolved` (question, note, auteur, horodatage) et ne
  lance aucun tour. Elle renvoie 409 si aucune question n'est ouverte ou si un
  tour tourne. La décision se prend sur une lecture fraîche du log.
- (cli) **`scripts/resolve-question.mjs <projet> [--note "…"]`**, qui lit
  `.token` comme `queue.mjs`. Sortie lisible. Codes : 0 acquittée, 2 rien à
  acquitter ou tour en cours, 3 serveur antérieur à 0.25.0, 1 erreur.
- (web) **« ✓ Marquer comme répondue »** sur la bulle de question du fil (la
  plus récente de ce musicien, s'il attend encore), sur la bande d'attention et
  sur la ligne d'état du panneau. Une bulle acquittée est grisée « ✓ marquée
  répondue » avec la note. La note apparaît aussi dans le journal du panneau
  et dans son état.
- (server) `/api/config` expose `questionResolved` (dernier acquittement), ce
  qui permet de reconstruire la bulle au rechargement.
- (tests) Tests étendus :
  - `_test_wake_report_only.mjs` (41) : `deriveState`/`scanProject`,
    `reduceMusician` et `scanProjectState` réels. Couvre l'acquittement, la
    nouvelle question ensuite, et l'acquittement ignoré quand un tour a démarré.
  - `_test_queue_api.mjs` (43) : route réelle sur express éphémère et vrai
    CLI (refus pendant un tour sans écriture, écriture, codes de sortie).
- (docs) `CLAUDE.md` ; `I:\Dev\Chef\CLAUDE.md` (§4 « Rapporter à
  l'utilisateur » : acquitter quand la réponse passe par le chef ou que la
  question devient sans objet).

### Fixed
- (server) **La carte d'un musicien restait « question » indéfiniment** après
  une réponse donnée via le chef, ou quand la décision avait été prise ailleurs
  (ici par SmartKeyGuard). `/api/mark-read` n'y pouvait rien, puisqu'il ne
  touche que unread/idle.
- (cli) **`fleet-status` affichait « needs: … » hors de l'état `input`.**
  `scanProject` remontait la dernière question pendant le tour suivant, et
  après un acquittement. `needsInput` n'est plus renvoyé que si la question
  est ouverte ; même correctif pour `/api/pupitre`.

### Changed
- (server, web, cli) Tous les réducteurs lisent l'événement `question_resolved`
  avec une règle unique : `input` → `idle`, rien d'autre. Ce ne sont pas une
  fin de tour ni un début de tour : ni notification, ni réveil, ni drain. Le
  pump le journalise `[question]` dans `logs/server-debug.log`.

## [0.24.1] - 2026-09-26

Trois défauts observés le 25/09 (TranslateOverlay, vuBox), causes établies
depuis `logs/*.jsonl` et `logs/server.out`.

### Fixed
- (server) **Réveils en double sur un « result fantôme ».** Au `--resume`, le
  CLI rejoue la notification d'une tâche d'arrière-plan tuée au tour précédent
  en émettant un `result` vide : `num_turns: 0`, `duration_api_ms: 0`,
  `stop_reason: null`, même session et même coût. Ce result arrive **au milieu
  du nouveau tour**, après son `user_prompt` et son `system/init`. Pris pour une
  fin de tour, il avait quatre effets :
  - il réveillait le chef avec le texte du tour précédent (« ✓ 0s ») ;
  - il **consommait l'attente `--callback` du vrai tour**, dont la fin ne
    réveillait plus personne ;
  - il drainait la file en plein tour ;
  - côté chef (181 fantômes dans `chef.jsonl`), il fermait le ticket de pool en
    cours.

  `isPhantomResult()` (`scripts/fleet-status-core.mjs`) le reconnaît. Le pump,
  les scanners d'état (`scanProjectState`, `fleet-status`, `/api/pupitre`),
  `/api/conductor-chat`, `/api/project/:name/events`, le relais
  `NEEDS_CHEF_INPUT`, `healOrphanedLogs` et le client l'ignorent. Chaque
  fantôme ignoré est journalisé `[result-fantôme]` dans `logs/server-debug.log`.
  Les result synthétiques (`num_turns: 1` / `synthetic`) ne sont jamais
  concernés.
- (server) **La file d'un musicien tournait en rond sans jamais partir.** Cause
  exacte : le drain part au `result`, avant que le `claude` du tour ne sorte,
  donc son `.pid` est encore vivant. L'entrée drainée porte `slot` (depuis
  0.22.0), donc le `dispatch.mjs` relancé héritait `DISPATCH_SLOT` et activait
  `--queue-if-busy`. Il voyait alors ce PID et se re-postait en fin de file
  sous un nouvel id. `server.out` montre « auto-dispatch » immédiatement suivi
  de « occupé — mis en file » une douzaine de fois ; c'est une régression
  introduite en 0.22.0. Le drain attend maintenant la mort du processus (pas de
  1 s, 120 s maximum) puis lance avec `--no-queue-if-busy`. Une seule attente
  à la fois par musicien, et une tâche retirée pendant l'attente ne part pas.
- (server) **Drain aussi quand le tour finit en `input`.** Les entrées en file
  sont presque toujours des précisions de l'utilisateur, souvent la réponse à
  la question. La question reste affichée.

### Added
- (server) **Balayage de secours toutes les 30 s.** Une file non vide devant un
  musicien libre (ni `live` ni `think`), sans processus, depuis au moins 60 s,
  est drainée. Cela couvre la file rehydratée au redémarrage, qui n'était
  jamais drainée faute de `result`, ainsi qu'un result manqué. Le balayage ne
  s'applique jamais sous limite Claude ni dans la minute qui suit un lancement
  depuis la file. Il est journalisé `[queue-sweep]`. Chaque lancement depuis la
  file trace aussi son id, sa cause (`result`/`sweep`) et l'attente du PID.
- (dispatch) **Règle de fin de tour** injectée à tout prompt de musicien (pas
  au chef) : ne jamais finir un tour en comptant sur un process d'arrière-plan,
  qui meurt avec le tour. Il faut soit l'exécuter en avant-plan, soit le lancer
  réellement détaché (`Win32_Process Create`) avec un `notify.mjs` vers le chef
  à la fin. La règle n'apparaît pas dans le fil (`promptForLog` inchangé).
- (tests) Tests étendus :
  - `_test_wake_report_only.mjs` (30) : séquence réelle vuBox rejouée dans le
    vrai `reduceMusician` et `deriveState` ; le vrai result garde son
    `--callback`.
  - `_test_queue_api.mjs` (36) : bloc réel du drain et du balayage avec un PID
    pilotable (pas de rebouclage, `--no-queue-if-busy`, retrait pendant
    l'attente, cinq cas où le balayage s'abstient).
  - `_test_pool_chef_dispatch.mjs` (21) : règle de fin de tour.
- (docs) `CLAUDE.md` : section « Fin de tour, file par musicien, results
  fantômes ». Le contrat du chef est inchangé.

### Changed
- (cli) `scripts/fleet-status.mjs` délègue au module partagé
  `fleet-status-core.mjs`. Ce refactor était présent mais jamais committé ; il
  est adopté ici parce que le filtre des fantômes vit dans ce module.

## [0.24.0] - 2026-09-25

On peut retirer une tâche de la file d'un musicien **sans redémarrer le serveur**.

### Added
- (server) **`GET /api/queue/:project`** : état occupé/libre et liste des
  entrées. Chaque entrée donne son id, sa position, un extrait du prompt, sa
  date d'ajout, son model/provider, son callback et le nombre de pièces jointes.
  **`DELETE /api/queue/:project/:id`** retire une entrée (404 si absente) et
  **`DELETE /api/queue/:project`** vide la file. Ces routes sont derrière le
  token gate comme le reste, le projet est validé contre `config.json`, et la
  mémoire et le sidecar changent d'un même geste.
- (server) **Id stable par entrée** (`q-<ms>-<hex>`) et `enqueuedAt`, attribués
  à la mise en file par un point d'entrée unique, `queuePush`. Au boot, les
  entrées existantes sans id en reçoivent un une fois, persisté aussitôt ;
  leur ordre et leur contenu ne changent pas. Les réponses 202 de mise en file
  renvoient l'`id`.
- (cli) **`scripts/queue.mjs <projet> [--list | --remove <id> | --clear] [--json]`**
  appelle l'API en lisant `.token`. Sortie lisible ; codes : 2 pour une entrée
  ou un projet introuvable, 3 si la route est absente (serveur antérieur à
  0.24.0, non redémarré).
- (web) **Le panneau du musicien liste sa file** (« ⏸ En file derrière son
  tour (n) ») avec un bouton **Retirer** confirmé. La liste n'est redemandée que
  si le compte de l'instantané `/api/pupitre` change, sans poll supplémentaire.
- (tests) `scripts/_test_queue_api.mjs` : 21 assertions. Il monte le bloc de
  file et les routes réels de `server.js` sur un express éphémère et pilote le
  vrai `queue.mjs`. Il couvre la migration d'ids stable d'un boot à l'autre,
  la liste, le retrait, le vidage et les 404. Il vérifie surtout qu'une tâche
  retirée ne revient pas après un redémarrage, ce qui était le cas de l'incident.
- (chef) `I:\Dev\Chef\CLAUDE.md`, section « Ne relance jamais un musicien
  occupé » : la file se gère avec `queue.mjs`, jamais via le fichier.

### Fixed
- (server) **Éditer `logs/queue/<projet>.json` à la main ne marchait pas.** La
  mémoire fait foi et réécrit ce fichier à chaque mutation : la retouche était
  écrasée et des tâches déjà faites revenaient en tête (TranslateOverlay,
  25/09). Ce n'est plus nécessaire, le retrait passe par l'API.

## [0.23.1] - 2026-09-25

### Fixed
- (server) **Un résultat attendu n'est plus jamais jeté par le garde-fou
  anti-boucle.** Un musicien dispatché avec `--callback chef` depuis un tour de
  réveil `gen=2` (TranslateOverlay, 25/09) finissait sans que le chef soit
  réveillé : `WAKE_MAX_GEN = 2` faisait jeter le résultat en silence
  (« awaited but gen ≥ MAX — not waking »), et l'utilisateur devait relancer le
  chef à la main. Désormais, au-delà de la borne, le chef est réveillé en
  **rapport seul** : prompt `[CALLBACK_WAKE … mode=rapport-seul]` qui lui dit de
  faire le point sans redispatcher.

### Changed
- (server) **`WAKE_MAX_GEN` passe de 2 à 3** : trois relances automatiques
  (crash → fix → feature → push). Ça ne rouvre pas de risque de boucle, car le
  réveil suivant est en rapport seul, donc terminal, et le budget
  (60 s d'intervalle, 6 réveils/h) s'applique toujours.
- (dispatch) **Le rapport seul est imposé, pas seulement demandé.** Le tour de
  chef concerné tourne avec `DISPATCH_REPORT_ONLY=1`, hérité par son outil Bash.
  `dispatch.mjs` refuse alors tout dispatch avec la sortie 65 et un message qui
  nomme la cible, avant la moindre écriture. Le tour lui-même, lancé par le
  serveur avec `--pool-assign`, n'est pas concerné. On refuse plutôt que de
  lancer sans `--callback` : les deux coupent la boucle, mais la seconde option
  laisserait tourner une 4ᵉ génération de travail autonome (commits, push)
  dont personne ne ferait le point. Aucun musicien lancé ⇒ aucun résultat ⇒
  aucun réveil : la chaîne est finie par construction.
- (server) **Diagnostic en une ligne.** Le champ `reportOnly` est ajouté à
  chaque ligne de `logs/chef.wake-log.ndjson`. `logs/server-debug.log` trace
  la décision au pump et au tir (génération, borne, sources), et le
  `user_prompt` du tour de chef porte `reportOnly: true`.
- (chef) La section CALLBACK_WAKE de `I:\Dev\Chef\CLAUDE.md` décrit le nouveau
  contrat : 3 relances, puis rapport seul, où dispatcher est refusé.

### Added
- (tests) `scripts/_test_wake_report_only.mjs` : 18 assertions sur le bloc de
  réveil réel extrait de `server.js` (chaîne légitime gen 1-3, rapport seul
  au-delà, lot mixte, journaux, disparition de la branche qui jetait le
  résultat). `scripts/_test_pool_chef_dispatch.mjs` étendu (15 assertions) :
  refus en rapport seul par le vrai `dispatch.mjs`, tour du chef lui-même
  autorisé, câblage de `DISPATCH_REPORT_ONLY` côté serveur.

## [0.23.0] - 2026-09-25

La page `/downloads` se modifie **sans redémarrer le serveur**.

### Added
- (server) **`downloads.json`** (racine, versionné, distinct de `config.json`) :
  registre des apps et des docs de `/downloads`, relu à chaud dès que son mtime
  change (un `stat` par requête, pas de watcher). Nouveau module
  `scripts/downloads-registry.mjs` (validation, cache, repli).
- (server) Champs optionnels par app : **`description`** (affichée sous le titre
  de la carte), `label` (titre affiché), `platform`, `version.{file,regex,flags}`.
  TranslateOverlay porte sa description.
- (server) Une app sans `builds/<app>/latest.apk` affiche « APK pas encore
  publié » au lieu d'un bouton menant à une 404.
- (tests) `scripts/_test_downloads_hot.mjs` — 26 assertions : réécrit un
  registre temporaire et constate le changement de la page (rendue par le vrai
  `downloadsPageHtml` extrait de `server.js`) sans redémarrage ; repli sur JSON
  cassé, entrée invalide, fichier supprimé ; validité du `downloads.json` du dépôt.
- (docs) `CLAUDE.md` : section « Page /downloads — ajouter une app ».

### Changed
- (server) `DOWNLOAD_APPS`, `APP_PLATFORM`, `APP_VERSION_SOURCES` et
  `DOWNLOAD_DOCS` quittent `server.js` pour `downloads.json`, migrés à
  l'identique (13 apps dans le même ordre, mêmes versions lues, mêmes
  plateformes, 2 docs — vérifié par comparaison avec l'ancien rendu).
- (server) Validation **tout ou rien** : JSON illisible ou une seule entrée
  invalide ⇒ la dernière version valide reste servie (jamais de 500) et la
  raison est journalisée une fois par version du fichier. Les noms qui entrent
  dans une URL ou sous `builds/` sont contraints (pas de traversée), les regex
  de version doivent avoir un groupe capturant et n'accepter que `i m s u`.

## [0.22.3] - 2026-09-25

### Added

- **(server) TranslateOverlay sur `/downloads`.** Ajout à `DOWNLOAD_APPS`
  (form-factor `phone` par défaut) ; version lue dans
  `I:\Dev\TranslateOverlay\app\build.gradle.kts` via `APP_VERSION_SOURCES`
  (`versionName`, 1.1.0 à ce jour). APK servi depuis
  `builds/TranslateOverlay/latest.apk`.

## [0.22.2] - 2026-09-24

### Fixed

- **(server) La file de direction et le lot de réveil étaient détruits à chaque
  démarrage.** `loadQueuesFromDisk()` balaie `logs/queue/*.json` et supprime
  tout sidecar dont le basename n'est pas un projet de `config.json` — règle
  saine pour une file par musicien, fatale pour `chef.pool.json` et
  `chef.wake.json`, dont le basename (`chef.pool`, `chef.wake`) n'est aucun
  projet. Le balayage tourne ligne 340, bien avant `loadWakeFromDisk()` (553) et
  `loadPoolFromDisk()` (4879) : les deux loaders ne trouvaient jamais rien et se
  taisaient. Un ticket en vol au redémarrage disparaissait donc sans laisser de
  trace au journal du pool. Le point est désormais réservé : le balayage ne
  touche plus qu'à `<projet>.json`.

### Added

- **(server) `scripts/_test_queue_sidecar_sweep.mjs`** — charge le vrai bloc de
  `server.js` dans un bac à sable et vérifie qu'un balayage de boot épargne les
  sidecars à point tout en supprimant encore celui d'un projet retiré de la
  config.

## [0.22.1] - 2026-09-24

### Fixed

- **(server) Tout message au chef mourait en sortie 65 depuis 0.22.0.** Les
  garde-fous de `scripts/dispatch.mjs` (« un chef ne délègue pas à un chef »,
  « un chef ne cible jamais un slot ») lisaient `DISPATCH_SLOT` comme preuve que
  l'appelant est un chef. Or le serveur stampe cette variable sur le tour de chef
  qu'il lance **lui-même** pour remplir le slot : chaque ticket assigné était
  refusé avant d'avoir commencé, `poolReapLost` le remettait en file, puis
  l'abandonnait au 2ᵉ essai (« processus perdu 2× — abandonné »). Le tour
  interrompu par le redémarrage restait affiché tel quel, d'où le
  `turn interrupted (orchestrator restarted or child crashed)` visible au
  dashboard. L'appelant est désormais identifié par un drapeau argv
  `--pool-assign`, que l'héritage d'environnement ne peut pas contrefaire ; les
  deux gardes ne s'appliquent plus qu'à un chef qui parle vraiment.

### Added

- **(server) `scripts/_test_pool_chef_dispatch.mjs`** — recette de la couture
  pool → `dispatch.mjs`. `_test_pool_p0a.mjs` double `spawnDirectDispatch` et ne
  voit donc jamais ce que le fils fait de ses arguments : ce harnais lance le
  vrai `dispatch.mjs` avec l'argv et l'env du serveur, et vérifie aussi que
  `server.js` passe encore le drapeau.

## [0.22.0] - 2026-09-24

**P0-A du pool de chefs : la file devant un chef unique.** Spec :
`docs/orchestrateur-multichef-queue-fable.md` (§5, lots A1→A7). Écrire au chef
pendant qu'il travaille ne tue plus son tour : le message attend, visiblement.
La concurrence n'est PAS ouverte — il y a toujours **un seul chef**
(`conductorPool.size` est lu mais borné à 1) ; le pool de trois est P0-B.
Progression détaillée : `docs/orchestrateur-multichef-impl-progress.md`.

### Added
- (server) **File de direction.** Tout ce qui fait parler le chef devient un
  ticket FIFO persisté (`logs/queue/chef.pool.json`, écriture atomique) avec
  son journal d'audit (`logs/chef.pool-log.ndjson`). Classes : `user`
  (composer), `decision` (relais `NEEDS_CHEF_INPUT`), `point` (lot de réveil
  0.20.0). États `QUEUED → ASSIGNED → RUNNING → DONE|FAILED`, plus `LOST`
  (reprise ×1 en tête, avec note `[REPRISE]`) et `WITHDRAWN`. Un ordonnanceur
  unique (`schedulePool`, sur le modèle de `tryFireWake`) est le seul endroit
  où un tour de chef est lancé : ré-armé plutôt que forcé, rien n'est perdu,
  seulement différé. Gelé sous `logs/claude-limited.until`.
- (server) **`GET /api/pupitre` expose `pool`** : `{ size, model, slots[], queue[] }`.
  Additif ; les slots ne sont PAS ajoutés à `fleet[]` (le rail ne montre jamais
  un chef) et aucun poll supplémentaire n'est introduit.
- (server) **SSE `{type:'pool', reason}`** comme signal « quelque chose a
  changé » ; le snapshot reste la vérité.
- (server) **`DELETE /api/pool/queue/:ticket`** (retirer, rend le brouillon) et
  **`POST /api/pool/interrupt/:slot`** (interrompre sans nouveau message).
- (server) **`GET /api/conductor-chat`** porte `ticket`, `slot`, `queued` et
  `answersTicket` ; les tickets encore en file y sont restitués, donc un
  rechargement retrouve « ⏳ en file · position n ».
- (dispatch) **`--model <id>` et `--provider claude|codex`.** Remplacent la
  « dance » set → dispatch → revert de `config.json` : trois chefs écrivant le
  même fichier, c'est une perte de mise à jour garantie. Sans flag, le
  comportement historique (`project.model || defaults.model`) est strictement
  conservé.
- (dispatch) **`--queue-if-busy` / `--no-queue-if-busy`.** Actif par défaut
  quand `DISPATCH_SLOT` est défini (c'est un chef qui parle). Si la cible a un
  `.pid` vivant, `dispatch.mjs` POSTe au serveur qui range dans la file par
  musicien, au lieu de lancer un second `claude --resume` sur la même session.
  Serveur injoignable ⇒ comportement actuel + avertissement explicite.
- (dispatch) **Stampage d'origine** : `ticket`/`slot` sur le `user_prompt` d'un
  tour de chef, `callbackSlot`/`callbackTicket` sur celui d'un musicien lancé
  par un chef (préparation du retour de point au bon chef en P0-B).
- (web) **Statut sous chaque bulle utilisateur** (« ⏳ en file · position n »,
  « ▸ assigné », « ▸ pris par CHEF 1 · 09:38 ») avec les actions *Retirer* et
  *Interrompre le chef avec ce message* ; **bande « File de direction »**
  repliée/dépliable, sous la bande d'attention, visible seulement si un ticket
  attend ; compteur `file n` dans l'en-tête ; pastille composer
  « À : CHEF (n libre) » ; pill « ↩ répond à … » cliquable quand la bulle visée
  n'est pas juste au-dessus.
- (tests) `scripts/_test_pool_p0a.mjs` — 42 assertions sur le **code réel** du
  pool chargé en bac à sable (dépendances doublées), zéro `claude` lancé.

### Changed
- (server) **L'interruption du chef devient un geste explicite.** `!interrupt`,
  `force_interrupt:true` et `POST /api/pool/interrupt/:slot` tuent toujours le
  tour en vol ; un message ordinaire ne le fait plus jamais. Le message qui
  interrompt passe en tête de file (il remplace le tour qu'il vient de tuer) et
  ne se fait pas doubler par les tickets qui patientaient.
- (server) **Le réveil-callback passe par la file.** `tryFireWake` n'appelle
  plus `spawnDirectDispatch` : il enfile un ticket `point`, servi **après** les
  tickets `user`/`decision`. Le verrou `wake.inFlight` appartient désormais au
  ticket (relâché à la fin de CE tour, ou à son retrait), plus à n'importe quel
  `result` du chef. Un point encore en file est retiré si l'utilisateur écrit
  au chef (même règle anti-doublon payant qu'en 0.20.0).
- (server) **Le relais `NEEDS_CHEF_INPUT`** enfile un ticket `decision` au lieu
  de spawner ; un musicien bloqué passe avec les messages utilisateur.
- (web) Le composer annonce la mise en file **avant** l'envoi ; le libellé du
  bouton ne change pas.

### Fixed
- (server) **`drainQueue` perdait le `callback`.** Une entrée de la file par
  musicien ne portait que le prompt et ses pièces jointes : un dispatch mis en
  file perdait son `--callback chef`, donc le chef attendait un point que le
  musicien n'avait jamais été chargé d'envoyer. Les entrées portent désormais
  `callback`, `source`, `model` et `provider`, et `spawnDirectDispatch` les
  transmet. Les entrées rehydratées d'avant 0.22.0 se comportent comme avant.
- (web) **Deux messages d'affilée se dédoublaient.** Un message mis en file part
  plus tard : quand son écho SSE revient, sa bulle locale n'est plus la dernière
  et la détection d'écho (par texte) échouait. L'écho est maintenant identifié
  par son ticket, le texte restant le repli pour l'historique antérieur.
- (dispatch) Un chef ciblant `chef` ou `chef-N` est refusé (exit 65) avec un
  message clair, au lieu de lancer un second `--resume` sur la session du chef.

## [0.21.3] - 2026-09-24

Suite du réglage d'affichage (web) sur la « Salle de direction » — respiration.

### Changed
- (web) **Gouttière horizontale de la scène élargie et responsive.** La marge fixe de 0.21.1
  (`.main-row { padding: 0 14px }`) laissait le contenu trop serré (bord gauche des cartes/bulles à
  ~32 px du bord). Introduction d'une variable `--stage-gutter: clamp(20px, 2.2vw, 44px)` appliquée
  **symétriquement** à gauche et à droite de `.main-row`. Résultat (bureau) : ~20 px de gouttière sur
  fenêtre étroite, jusqu'à 44 px sur large ; à 1600 px la colonne du fil commence à ~35 px et le bord
  gauche des cadres à ~53 px (35 px de gouttière + 18 px de `.cv-scroll`), nettement décollé. Le rail
  conserve une gouttière **droite égale** à la gouttière gauche (symétrie des deux bords de la scène,
  la marge externe étant portée par `.main-row` pour les deux colonnes). Aucun débordement introduit
  (`box-sizing: border-box`). Mobile (≤ 768 px) inchangé : `.main-row { padding: 0 }` conservé, le fil
  garde les 12 px de `.cv-scroll` et le rail reste une feuille fixe.
- (web) **Cache-busting** relevé à `?v=0.21.3` sur les liens CSS/JS de `public/index.html`.

### TODO
- Généraliser le cache-busting au build/release (injecter la version depuis `package.json`).
- P2 : nettoyage du code mort et des `100vw` résiduels (overlays, mobile, `.chef-card`).

## [0.21.2] - 2026-09-24

Suite du correctif d'affichage (web) sur la « Salle de direction ».

### Fixed
- (web) **Débordement horizontal `.stage { width: 100vw }` → `width: 100%`.** `100vw` compte la largeur
  de la **scrollbar verticale** : dès qu'une scrollbar est présente, `.stage` devient ~15 px plus large
  que la zone visible et, avec `overflow: hidden`, les bords des cadres sont rognés/décalés. `100%`
  correspond à la largeur du `body` (scrollbar exclue) et ne déborde jamais. La gouttière symétrique de
  0.21.1 (`.main-row { padding: 0 14px }`) est conservée.

  **Preuve du mécanisme** (Chrome headless, profil isolé) : sur un cas minimal avec scrollbar
  (`body { overflow-y: scroll }`), une boîte `width: 100vw` mesure **1584 px** (⇒ `scrollWidth −
  clientWidth = 15 px` de débordement) alors qu'une boîte `width: 100%` mesure **1569 px = clientWidth**
  (aucun débordement). **Vérification sur la page live** (profil Chrome dédié, jamais le profil par
  défaut) : à 1600 px, `documentElement.scrollWidth == clientWidth` (débordement 0), `#stage` = 1584 px
  = `innerWidth`, gouttières symétriques (`conductor-view.left = 14`, `rightGutter = 14`), 1ʳᵉ carte non
  rognée (`.cv-missions.left = 32`). À 390 px : débordement 0, colonne pleine largeur, aucun rognage.

  Note : le rendu headless du dépôt (avec `html, body { overflow: hidden }`) mesurait déjà un
  débordement de 0 — mais l'environnement réel de l'utilisateur (scrollbars classiques Windows, gutter
  réservé, zoom) peut exposer la scrollbar ; `100%` rend `.stage` immunisé dans tous les cas.

### Changed
- (web) **Cache-busting** relevé à `?v=0.21.2` sur les liens CSS/JS de `public/index.html`, pour qu'un
  rechargement normal prenne le correctif sans `Ctrl+F5`.

### TODO
- Généraliser le cache-busting au build/release (injecter la version depuis `package.json` plutôt que le
  littéral `?v=…`) — reporté tant que le bump reste manuel.
- Audit ponctuel des autres `width: 100vw` restants : overlays plein écran (`.panel-*`), règles mobiles
  (`.conductor-view`, `.dive`) et l'ancienne `.chef-card` (code mort, non montée) — laissés tels quels,
  aucun ne déborde au niveau du document (vérifié : overlays en `position: fixed`, mobile sans scrollbar
  classique). À nettoyer avec le code mort en P2.

## [0.21.1] - 2026-09-24

Correctif d'affichage (web) sur la « Salle de direction » (0.21.0).

### Fixed
- (web) **Gouttière gauche manquante.** `.main-row` remplissait `#stage` sans marge latérale : la
  colonne du fil (`.conductor-view`) était collée au bord gauche du viewport (`left: 0`) et les bords
  gauches des cadres — bloc **Missions**, cartes de résultat, bulles du chef — n'avaient que les 18 px
  de padding de `.cv-scroll`, si près du bord qu'ils paraissaient rognés. Symétriquement, le rail
  touchait le bord droit (`right: 0`). Ajout d'une **gouttière horizontale de 14 px sur `.main-row`**
  (`box-sizing: border-box`, donc sans débordement), réinitialisée à `0` sur mobile (≤ 768 px, où le
  rail devient une feuille fixe). Vérifié par rendu Chrome headless à 1600 px : bord gauche des cadres
  passé de 18 px → **32 px** (14 px de gouttière + 18 px de `.cv-scroll`), gouttière droite passée de
  0 → 14 px — désormais symétrique. Mobile à 390 px : colonne pleine largeur, aucun rognage.

### Changed
- (web) **Cache-busting.** Les liens CSS/JS de `public/index.html` portent un suffixe `?v=0.21.1` :
  un rechargement normal prend les changements sans `Ctrl+F5` (le HTML est servi du disque à chaque
  requête, donc la nouvelle URL est effective immédiatement, sans redémarrage serveur). À incrémenter
  à chaque release cliente.

### TODO
- Généraliser le cache-busting au moment du build/release (ex. injecter la version depuis
  `package.json` au lieu du littéral `?v=0.21.1`) — reporté, gain marginal tant que le bump reste manuel.

## [0.21.0] - 2026-09-23

Lot **P0** de `docs/orchestrateur-ui-redesign-validated.md`. **La salle de direction.**
Le tableau de bord cesse d'être une scène de cartes qu'il faut interpréter pour devenir une
**conversation de direction avec le chef** : le fil occupe ≈ 2/3 de la largeur, les musiciens
deviennent un **rail de pilotage** compact (des subordonnés, pas des interlocuteurs), et chaque
délégation apparaît comme une **ligne de mission qui vit sur place** dans le tour du chef.
Aucun changement serveur : tout est reconstruit depuis les endpoints existants.

### Added
- (web) **Ligne de mission.** Une ligne naît au `tool_use Bash` du chef dont la commande contient
  `dispatch.mjs <X>` — **le seul signal structuré qui prouve une délégation** — avec `X` validé contre
  la flotte de `/api/config`. Elle passe de « lancée » à « démarrée » quand le `system/init` du musicien
  est **réellement observé**, suit ensuite `/api/pupitre` (activité, tour, sans progrès, PID), puis porte
  son issue et **pointe** vers sa carte du panier (jamais de recopie). Un musicien actif **sans** dispatch
  chef observé (`@X`, file, relais) va dans un bloc **« Activité de l'orchestre »** distinct : jamais
  « mission » sans preuve. Rehydraté au rechargement via `/api/project/<chef>/events?n=500`, avec mention
  explicite de la fenêtre bornée au-delà.
- (web) **Point sur les résultats.** Le prompt de réveil (`source:"wake"`) reste **invisible** (acquis
  v0.20.0) mais son origine est désormais **mémorisée** : le tour qui suit est rendu
  `CHEF — POINT SUR LES RÉSULTATS`, liseré double, aide « ⓘ résultats reçus avant ce tour », et les puces
  « prend en compte » sont **cliquables** (elles défilent jusqu'à la carte du panier et la surlignent).
  Un résultat arrivé **après** le début du point ouvre un **nouveau** panier, jamais ajouté rétroactivement.
- (web) **Bande « À votre attention »** repliée en une ligne — priorité question > processus perdu >
  échec > sans progrès — dépliable avec actions directes ; et **un seul bandeau système** à la fois
  (processus perdu > limite Claude > flux interrompu), les autres en compteur.
- (web) **Volet musicien routé par hash `#/m/<projet>`** : il remplace le rail (plein écran en fenêtre
  étroite), onglets **Activité / Dernier résultat / Journal récent**, en-tête de télémétrie
  `/api/pupitre`, notices de transport rendues au niveau 2 uniquement, action principale
  **« En parler au chef »** et **« Actions avancées »** (envoi direct, parquer, session, marquer lu).
  `Échap` et `‹` = `history.back()` ; le bouton Retour du navigateur fonctionne ; le fil ne défile pas et
  le focus revient à l'élément d'origine.
- (web) **Annuaire « Musiciens / chercher »** accessible partout, **parkés inclus**.
- (web) **Cible du composer affichée** (« À : CHEF », « À : X (direct) » sur `@X`), **contexte de réponse
  retirable**, et avertissement explicite quand l'envoi **interrompra** un tour chef vivant.

### Changed
- (web) **Disposition.** Fil ≈ 2/3 + **rail PILOTAGE** (En cours / À examiner / Tous les musiciens /
  Mis de côté), tri d'attention stable, réordonnancement **différé de 1,5 s** et suspendu sous le pointeur.
  L'état du chef vit désormais **dans l'en-tête** — une seule source visuelle, plus de carte chef dupliquée.
  Sur mobile, le rail devient une feuille ouverte par une ligne « Pilotage : 2 en cours · 1 question › »
  qui remplace la barre d'onglets.
- (web) **Réponse à une question de musicien : via le chef par défaut.** « Répondre via le chef » prépare
  un message au chef citant la question et nommant X ; « Répondre directement à X » reste possible en
  action **secondaire explicite**, avec la mention « mis en file si X est occupé · pas de retour au chef »
  (un dispatch direct n'a pas de `--callback`, donc ni réveil ni point). Conforme à la règle dure du
  `CLAUDE.md` : le routage des réponses est le travail du chef.
- (web) **Honnêteté des affichages.** Coût absent = « coût non fourni » (jamais un faux 0,00 $) ;
  un `/api/notify` manuel s'affiche « Information de X », sans coche ; `pidAlive: null` = « processus
  inconnu », jamais « mort » ; un projet parké affiche « santé non suivie » ; un `result.synthetic` est
  « ⟲ clos par le système », gris, jamais rouge ; un SSE coupé avec instantané frais dit **« direct
  interrompu »** et ne grise rien — les états restent actualisés.
- (web) **Divulgation progressive.** L'activité du chef est repliée par défaut (« n étapes · durée ») et
  le dépliage de l'utilisateur est mémorisé, donc un nouvel événement ne referme pas ce qu'il lit ;
  un panier de plusieurs résultats reste en une ligne ; déplier un panier vaut « lu ».
- (web) Libellés d'état alignés sur la table validée (Prêt · En cours · En cours · réflexion · Votre
  réponse attendue · Terminé / Attend le chef · Échec). **Les clés `idle|live|think|input|error|unread`
  sont inchangées** dans tous les réducteurs, `data-state` et l'app Android.

### Added — Android (vc15 · 0.6.0)
- **Navigation à trois destinations** (`NavHost`) : Journal (racine) · Détail musicien · Réglages, en
  remplacement du `setContent` unique. Le `FleetViewModel` est créé à l'échelle de l'**activité** et
  passé aux destinations : sans cela chaque `NavBackStackEntry` en aurait créé un nouveau (second SSE,
  fil rechargé, ancre perdue). Le retour depuis le détail rend le journal **à la même ancre**.
- **Ligne « Pilotage »** stable sous l'en-tête (`2 en cours · 1 question ›`) ouvrant une **feuille de
  pilotage** avec recherche (parkés inclus) et filtres En cours / À examiner / Tous. La `TabBar`
  disparaît fonctionnellement.
- **Lignes de mission** inline, même règle que le web (preuve = `tool_use Bash dispatch.mjs <X>` du
  chef, nom validé). Tap ⇒ **bottom sheet niveau 1** (demande, issue, durée/coût, file, modèle) ;
  « Ouvrir » ⇒ **écran détail à trois onglets** Activité / Résultat / Journal.
- **Bande « À votre attention »** repliée avec actions, et **un seul bandeau système** à la fois.
- **Pastille « Nouveau rapport ↓ »** : un rapport qui arrive ne vole plus la lecture ni le brouillon —
  le défilement automatique ne s'applique que si l'on est déjà en bas.
- **Version du serveur** via `GET /api/version`, affichée dans l'en-tête et dans Réglages, à côté du
  `versionName` de l'app.

### Changed — Android
- Le fil est **toujours** celui du chef : un musicien s'ouvre en détail, il ne prend pas le fil.
  Réponse à une question **via le chef** par défaut, envoi direct `@X` explicite et annoncé
  (« mis en file si X est occupé · aucun retour au chef »). Cible du composer affichée, interruption
  d'un tour chef vivant annoncée **avant** l'envoi.
- Mêmes règles d'honnêteté que le web : « Information de X » pour un notify manuel, « coût non
  fourni », `pidAlive` inconnu ≠ mort, parké = santé non suivie, résultat synthétique gris.
- Zones tactiles portées à ≥ 44–48 dp sur les actions du fil, de la feuille et des en-têtes.

### Removed
- (web) La scène de cartes absolue, la nappe de fils SVG, la carte chef du panneau droit et la barre
  d'onglets mobile ne sont plus montées. Le code mort correspondant (`computeFanLayout`, `deckRotate`,
  `renderFocusedBody`…) est neutralisé et gardé ; sa suppression appartient au lot P2.
- (android) La `TabBar` n'est plus rendue (le fichier reste pour `blend()`), pas plus que le panneau
  de session par onglet — remplacé par l'écran détail.

## [0.20.0] - 2026-09-23

P0 de `docs/orchestrateur-callback-wake-fable.md`. **Le chef tient enfin sa promesse.**
Quand il dispatchait avec `--callback chef` en annonçant « je te fais le point dès le callback », l'intention
n'était enregistrée **nulle part** : le musicien finissait, la carte s'affichait, mais le chef n'était jamais
réinvoqué — l'utilisateur restait sur une promesse sans suite jusqu'à ce qu'il retape un message.

### Added
- (server + dispatch) **Réveil du chef sur callback attendu.** `dispatch.mjs` stampe désormais `callback:"chef"`
  (et la profondeur `wakeGen`) sur le `user_prompt` d'ouverture du tour : l'attente devient **durable** (elle vit
  dans le log du musicien, donc survit à un redémarrage) et **non ambiguë** (elle appartient à ce tour-là, pas au
  projet). `reduceMusician` la capture et la **consomme au `result`**. Sur un résultat **réel** d'un tour
  **explicitement attendu**, le serveur met le résultat dans un panier, **coalesce 10 s** (plafond 90 s), puis
  déclenche **UN SEUL** tour de synthèse via le spawn programmatique qui existait déjà (`spawnDirectDispatch` →
  `dispatch.mjs --resume`) : le chef repart **sur sa propre session**, donc avec sa promesse en mémoire. Le prompt
  `[CALLBACK_WAKE lot=n gen=k]` lui **donne** le lot (✓ terminé / ✕ échec / ⇄ attend ta décision, durée, coût,
  conclusion) — il ne lit pas `chef.jsonl`.
- (server) Panier persisté (`logs/queue/chef.wake.json`, écriture atomique) et journal des lots tirés
  (`logs/chef.wake-log.ndjson`).

### Changed
- (server) `spawnDirectDispatch` accepte un 5ᵉ paramètre **optionnel** `{source, wakeGen}` (provenance + profondeur).
  Les trois appelants existants — drain de file, raccourci `@`, relais `NEEDS_CHEF` — sont inchangés ; `argv` reste
  un tableau.
- (dashboard + android) Le prompt de réveil (`source:"wake"`) n'apparaît **pas** dans le fil : ce n'est pas un
  message d'un humain. C'est la réponse du chef qui suit, avec son « prend en compte : A ✓ · B ✕ » (acquis
  v0.18.0), qui explique pourquoi il parle sans qu'on lui ait écrit. `/api/conductor-chat` le saute aussi, donc un
  rechargement ne le ressuscite pas en carte.

### Notes — pourquoi ceci ne réintroduit pas le défaut retiré en v0.14.3
L'ancien auto-réveil tirait sur **chaque** fin de musicien, injectait le texte brut du callback comme un faux
prompt **utilisateur**, et **rejouait** les vieux callbacks depuis la file persistée au redémarrage. Chaque garde
répond à l'une de ces trois fautes : **sélectivité** (seulement un résultat réel explicitement attendu — jamais
`/api/notify`, ni `@`, ni un résultat synthétique, ni la fin d'un tour du chef, ni une question adressée à
l'utilisateur, déjà poussée en bulle) ; **coalescence** (un tour par lot, pas un tour par résultat) ;
**génération bornée** `gen ≤ 2` propagée par l'environnement (utilisateur → réveil 1 → réveil 2 → stop) ;
**jamais d'interruption** (un chef occupé n'est pas tué — on tire quand il redevient libre ; un PID fantôme, lui,
débloque) ; **débit** (60 s entre tirs, 6/heure, aucun tir sous limite Claude) ; **annulation** (si l'utilisateur
écrit au chef, le panier est jeté — son propre tour montrera les résultats, zéro tour payé en double) ;
**idempotence** (clé par résultat, panier persisté, TTL 6 h → **un** rattrapage borné au redémarrage, jamais un
rejeu). Un échec **réveille aussi** (avec ✕) : la mauvaise nouvelle fait partie de la promesse.

### Notes
- Périmètre **P0**. P1 non fait : réveil sur tour attendu stallé / PID mort / clôture synthétique, exposition de
  `expectCallback` et `pendingWake` sur `/api/pupitre`, compteur de budget visible, garde de liveness dans
  `spawnDirectDispatch`.
- **Le contrat du chef reste à appliquer par le chef lui-même** (`I:\Dev\Chef\CLAUDE.md` appartient à son
  projet) : texte exact dans `docs/orchestrateur-callback-wake-impl-progress.md` § Lot 4. Sans lui, le chef
  continuera à promettre sans passer `--callback chef`, et rien ne le réveillera.
- Acquis préservés : v0.16.1, v0.17.0, v0.18.0, v0.19.0. Vocabulaire d'états inchangé.
- Vérifié : 20 assertions sur fixtures (`.tmp/wake-logic.mjs`) couvrant **tous** les garde-fous, sans spawner un
  seul processus `claude` ; chaîne de générations testée de bout en bout ; formes d'événements de `dispatch.mjs`
  vérifiées ; client headless (prompt `wake` invisible, callback réel toujours en carte, séquence poussée =
  `results,conductor` + « prend en compte ») ; `node --check` sur `server.js` et `dispatch.mjs` ; Android compilé.
- **`server.js`, `dispatch.mjs` et `public/` modifiés → un redémarrage 7777 par le chef** (`dispatch.mjs` est relu
  à chaque appel ; le client est statique → hard-reload).

## [0.19.0] - 2026-09-23

P1 de `docs/orchestrateur-events-redesign-fable.md`, **priorité mobile** : l'app Android rattrape le P0 web.
Symptôme utilisateur traité : « je ne vois plus les retours du chef » et un musicien planté restait « EN COMMUNICATION »
indéfiniment sur le téléphone. Vocabulaire d'états **inchangé** — tout est badges, bandeaux et champs additifs.

### Added
- (android vc14 / 0.5.0) **L'app interroge enfin `/api/pupitre`.** Elle ne consommait QUE le flux SSE, qui ne peut pas prouver qu'un producteur est mort ni qu'un tour est silencieux (ces signaux viennent du sidecar `.pid` et du mtime du log, côté serveur). Poll toutes les 5 s **au premier plan uniquement** (démarré/arrêté avec le SSE par le cycle de vie), qui alimente : **stall**, **PID mort**, durée du tour, silence, modèle observé, profondeur de file.
- (android) **2ᵉ ligne de panneau musicien** (`TelemetryStrip`) : activité, `tour 3m12`, `silence 1m20`, `pid 1234 ✓/✗`, modèle, file — avec un bandeau **« ⚠ PROCESSUS PERDU »** ou **« ⚠ SANS PROGRÈS OBSERVÉ »** quand la télémétrie le prouve. Les pastilles d'onglet portent le même signal (`✗` / `⚠` / `⇄`) pour qu'un musicien planté se voie **sans ouvrir l'onglet**.
- (android) **Parité du fil chef avec le web** : **panier « Résultats reçus (n) »** (un résultat qui arrive pendant un tour du chef est retenu et publié **après** sa réponse, jamais inséré au milieu ; replié quand plusieurs arrivent, ouvert pour un seul) ; **cartes de résultat** à liseré de la couleur de l'issue avec durée, coût et résumé ; **question d'un musicien** en bulle dédiée qui **saute le panier** ; en-tête **« prend en compte : A ✓ · B ✕ »** sur la réponse du chef ; réponse du chef marquée **« QUESTION »** quand elle se termine par `NEEDS_USER_INPUT`. Le rechargement de l'historique rejoue exactement le même ordre.
- (android) **Bandeau système** (jamais une bulle) : **« ⚡ Claude limité jusqu'à HH:MM »** (depuis `limitedUntil`) et **« ⟲ données anciennes »** quand le poll de télémétrie échoue — l'écran cesse de faire passer des valeurs figées pour des valeurs à jour.
- (server) `/api/pupitre` expose le champ additif **`awaitingChef`** (dérivé dans `deriveState`) : un musicien qui a fini mais attend une décision du chef. L'état reste `unread`.

### Fixed
- (android) **L'onglet ne saute plus sous le doigt.** Un musicien remontait en tête de liste à **chaque** transition (`live→think→live` est incessant), donc la pastille visée se déplaçait pendant le tap. Il ne remonte plus que lorsqu'il se met à **réclamer** quelque chose (`input` / `error`).
- (android) **Callbacks dupliqués.** La `notification` et le `user_prompt` sourcé relayé portent le même texte : l'app les affichait deux fois (le web dédupliquait déjà). Ils sont désormais fusionnés en une seule carte.
- (android) **`@musicien` n'est plus rendu comme un callback de musicien** : un prompt `source="shortcut→X"` est le message de l'utilisateur, il reste une bulle utilisateur.

### Notes
- Périmètre **P1**. Non fait, volontairement : repliage de l'activité intermédiaire du chef sur mobile (chaque outil reste une ligne — **P2**), bandeau « Attention » agrégé côté web, notices `log_growth_skipped`, tri différé côté web.
- Acquis préservés : v0.16.1 (chef figé), v0.17.0 (tri d'attention, cache `/api/pupitre`, skip parked) et v0.18.0 (panier web, cartes enrichies, questions, question du chef conservée), ainsi que « synthétique ≠ échec » côté Android.
- Vérifié : `node --check` sur `server.js` et `scripts/fleet-status-core.mjs` ; `deriveState` testé (NEEDS_CHEF_INPUT → `unread` + `awaitingChef`, question utilisateur → `input`, nouveau tour → remis à zéro) ; `scanProject` expose bien `awaitingChef` ; build Android **sans warning**, APK vc14 / 0.5.0-debug.
- **`server.js` et `scripts/fleet-status-core.mjs` modifiés → un redémarrage 7777 par le chef** (l'app affiche simplement `awaitingChef=false` jusque-là ; tout le reste du P1 mobile fonctionne sans redémarrage). APK : `I:\orchestrateur\android\app\build\outputs\apk\debug\app-debug.apk`.

## [0.18.0] - 2026-09-22

Redéfinition des événements et de leurs enchaînements — P0 de `docs/orchestrateur-events-redesign-fable.md`.
Problème traité : « les callbacks sont délivrés, mais pas au bon moment ». Vocabulaire d'états **inchangé**
(`idle|live|think|input|error|unread`) — tout est badges, regroupements et champs additifs.

### Added
- (dashboard) **Panier de résultats.** Un résultat de musicien qui arrive **pendant** un tour du chef n'est plus inséré au milieu de ce tour : il est retenu puis publié **après** la réponse du chef, dans un groupe « Résultats reçus (n) » — replié quand plusieurs atterrissent d'un coup, ouvert pour un seul. Le tour du chef suivant affiche l'en-tête **« prend en compte : A ✓ · B ✕ »**, qui rend le lien visible **sans déclencher le moindre tour** (l'acquis v0.14.3 est préservé). Le filet PID vide le panier, donc un tour qui ne se termine jamais ne peut pas y piéger de résultats. Le rechargement (`loadChatHistory`) reconstruit exactement le même ordre.
- (dashboard + server) **Carte de résultat enrichie.** La `notification` porte désormais `outcome`, `summary`, `duration_ms`, `cost_usd` et `awaitingChef` (**champs additifs** — les anciens callbacks s'affichent comme avant). Le résumé est le **dernier paragraphe** du résultat (la conclusion du musicien), plafonné à 280 caractères sur une coupure de mot, au lieu du `slice(0, 600)` qui tronquait l'introduction en plein milieu. Rendu en **carte** à liseré de la couleur de l'état, avec durée, coût et un bouton « voir ».
- (dashboard + server) **Question d'un musicien dans le fil du chef.** Un `NEEDS_USER_INPUT` émet une `notification/musician_question` et **saute le panier** : bulle « X te demande » avec un bouton qui préremplit `@X`. Auparavant il fallait repérer une carte orange.
- (dashboard) **Différenciation graphique des trois voix** : l'utilisateur et le chef dialoguent en bulles (chef = liseré ambre + ♛), le **musicien ne dialogue pas** — il rend compte via une carte ; le système reste en bandeau/badge.

### Fixed
- (server) **« Attend le chef » n'est plus annoncé comme « terminé ».** Un tour qui se clôt sur `NEEDS_CHEF_INPUT` porte le drapeau additif `awaitingChef` (l'état reste `unread`) : la carte affiche « ATTEND LE CHEF » et la carte de résultat un ⇄ + badge. Cela règle du même coup la **course** entre la pompe SSE qui relaie la question au chef et le watcher qui écrivait « Tour terminé » dans le log du chef.
- (server) **Un `result` synthétique n'émet plus de callback du tout** (tour clos par le système : redémarrage, crash, quota) — il ne pollue plus le fil du chef avec du non-travail. Un **échec** réel, lui, émet désormais une carte `failed` (avant : silence total).
- (server) **La question du chef n'est plus supprimée de l'historique.** Une réponse se terminant par `NEEDS_USER_INPUT` était purement et simplement jetée par `/api/conductor-chat` : elle disparaissait à chaque rechargement. Elle est conservée et marquée comme question.
- (android vc13 / 0.4.8) **Un `result` synthétique n'est plus affiché comme une ERREUR rouge** (`Musician.kt`) : il devient `idle` avec sa cause (« limité (quota) », « interrompu »), comme le font déjà le serveur et le web. Une pause de quota ressemblait à un crash. Seul point touchant un reducer — c'est un **alignement** de plateforme, pas une nouvelle chaîne d'état.

### Notes
- Périmètre **P0 strict**. P1 (bandeau attention, limite 5 h visible, badge « attend le chef » sur `/api/pupitre`, snapshot pupitre mobile, notices de transport, tri différé) et P2/P3 non faits. Rien de la section « Écarté » n'a été implémenté.
- Acquis préservés : v0.16.1 (chef figé) et v0.17.0 (tri d'attention, 2ᵉ ligne, fraîcheur, cache `/api/pupitre`, skip parked, pas de drain sur synthétique).
- Vérifié : headless sur le vrai client (panier retenu puis publié après la réponse, 3 callbacks → 1 panier, « prend en compte », durée/coût/résumé, rétro-compat, question qui saute le panier, ⇄ + badge, « ATTEND LE CHEF », tag question ; **0 erreur console**) ; ordre identique au rechargement ; `summarizeResult` testé isolément ; `node --check` sur `server.js` et `public/app.js` ; APK vc13 construit.
- **Client = hard-reload. Serveur = un redémarrage 7777 par le chef.** APK : `I:\orchestrateur\android\app\build\outputs\apk\debug\app-debug.apk`.

## [0.17.0] - 2026-09-19

### Added
- (dashboard) **Refonte affichage des musiciens — P0 (Lots 1 & 2, client seul, hard-reload).** D'après `docs/orchestrateur-redesign-validated.md`.
  - Rendu exact : « PID MORT » prioritaire sur « SANS PROGRÈS » ; libellés d'état **français orientés action** (EN COURS / RÉPONSE REQUISE / TERMINÉ · non lu…) — **libellés d'affichage seulement, les clés d'état restent verrouillées** ; le briefing « à vérifier » compte aussi erreurs et tours bloqués ; le détail live affiche l'`assistant` consolidé quand aucun bloc de streaming n'a été rendu (récupère le contenu Codex / après un trou SSE).
  - Cartes lisibles : **tri par attention** (bloqué/erreur/question/en cours/non lu/prêt) puis nom, **stable** (fin du réordonnancement par fréquence) ; **2ᵉ ligne de carte** depuis `/api/pupitre` (PID ✓/✗, durée du tour, modèle observé) ; producteur mort surligné.
  - **Pastille de connexion / fraîcheur** dans la barre : SSE coupé → « hors ligne », `/api/pupitre` muet → « données anciennes », sinon « en ligne ». Poll `/api/pupitre` à 5 s, onglet visible seulement.

### Changed / Fixed
- (server) **P0 Lot 3 — nécessite un redémarrage du serveur 7777 (fait par le chef).**
  - **File `@` non consommée à vide pendant une fenêtre limitée** : le pump ne draine plus la file sur un `result` **synthétique** (`ev.synthetic`) — sinon la garde no-failover enchaînait tous les éléments en produisant des synthétiques, sans aucun travail (régression introduite par le `result` synthétique de v0.16.1).
  - **`/api/pupitre`** : cache par log (clé `mtime`+`size`, TTL 2,5 s) et **projets `parked` non scannés** → supprime la relecture synchrone de 29 logs (dont 13 parkés) à chaque requête × clients ; champs additifs `queueDepth`, `noFailover`, `limitedUntil`.
  - **Reducers** : un `user_prompt` **sourcé** (callback / `@shortcut` / `/api/notify`) ne démarre plus un tour (`scanProjectState`, `reduceMusician`, `deriveState`, et le reducer de carte client) — seul un prompt sans source ou un `system/init` le fait (un dispatch `--source` émet un init).
  - **Route morte `/sse/logs/:project` supprimée** (aucun consommateur ; lisait depuis l'offset 0 et allouait le fichier entier — lecture synchrone de 300+ Mo pouvant faire tuer le serveur par le watchdog).
  - **Watcher de notifications borné** : lecture par blocs de 4 MiB avec continuation `setImmediate` (plus d'allocation illimitée sur un gros append), sans manquer d'événement.
  - **`healOrphanedLogs`** : `lastNonPartialType` ignore désormais `notification` et `user_prompt` sourcé → plus de faux `result` synthétique ajouté au boot après un simple callback.
- (server) Durcissement du boot (2026-09-16) committé séparément : une erreur de bind sur le port sort proprement au lieu de laisser un process zombie (voir commit dédié).

### Notes
- Périmètre strict P0 (Lots 1–3). Pas de P1/P2/P3 ni « sur-ingérie écartée ». Le fix « chef figé » v0.16.1 est préservé.
- Vérifié : headless (rendu exact, tri, télémétrie carte, pastille connexion) ; `deriveState` (callback/@shortcut → pas de tour, init → tour) ; `node --check` sur `server.js`, `scripts/fleet-status-core.mjs`, `public/app.js`. **Client = hard-reload ; serveur = 1 redémarrage 7777 par le chef.**

## [0.16.1] - 2026-09-18

### Fixed
- (dashboard + dispatch) **Fix chef figé « LE CHEF RÉPOND… » persistant (P0, d'après `docs/chef-stuck-analysis-validated.md`).** Trois changements minimaux, sans redémarrage serveur :
  - **P0-a — drapeau conditionné à un vrai tour** (`public/app.js`) : `_awaitingConductorResponse` n'est plus armé que par un `user_prompt` **sans `source`** (vrai message utilisateur) ou par un event `system/init` (tout tour `claude -p`, y compris un dispatch lancé avec `--source`). Un callback musicien et un raccourci `@musicien` (qui portent un `source`) **n'arment plus** l'indicateur. `result` continue de le désarmer. Corrige aussi F5 : le message `@shortcut` s'affiche désormais comme bulle **utilisateur** (avec dédup d'echo local), plus comme fausse bulle « callback ».
  - **P0-b — filet de sécurité par liveness du PID** (`public/app.js`) : timestamp d'armement mémorisé ; un ticker toujours actif (5 s) + la réouverture SSE appellent `_conductorLivenessCheck`, qui, si le drapeau est armé depuis > 20 s et que la ligne chef de `/api/pupitre` a `pidAlive !== true`, **désarme** et ferme la réflexion ouverte. Sens de la panne sûr : un PID vivant (même outil long silencieux) garde l'attente. Couvre `result` manqué sur coupure SSE, dispatch tué/planté, échec de spawn, sortie no-failover.
  - **P0-c — clôture du tour en no-failover** (`scripts/dispatch.mjs`) : aux deux sorties `NO_FAILOVER` (fin de tour + démarrage), un `result` synthétique `{is_error:true, synthetic:true, subtype:'error_limited'}` est écrit **avant** `endLogAndExit(1)`, sinon chaque prompt reçu pendant une fenêtre limitée laissait un tour ouvert (chef figé). La convention `is_error && synthetic → idle` est déjà comprise par les reducers ; aucune réponse réussie n'est fabriquée.

### Notes
- Périmètre strict P0 : **aucun** changement P1/P2 (reducers serveur, route `/sse/logs`, bornage watcher, `healOrphanedLogs`, conversion `/api/notify`, turnId/superviseur). Chemin du callback AUTO inchangé. App Android non touchée.
- Vérifié headless : handlers client rejoués dans le vrai `app.js` (callback → pas de pastille ; `@shortcut` → pas de pastille, rendu utilisateur ; `user_prompt` sans source → pastille ; `system/init` → pastille ; `result` → effacée ; filet PID : mort+>20 s → désarmé, vivant → gardé, <20 s → gardé ; 0 erreur console). `node --check` OK sur `app.js` et `dispatch.mjs`. Réplique isolée des sorties no-failover → log terminé par un `result` lu comme idle.
- **`public/app.js` est statique → un hard-reload du dashboard suffit ; `dispatch.mjs` est relu à chaque appel. AUCUN redémarrage du serveur 7777 requis.**

## [0.16.0] - 2026-09-17

### Added
- (server / dispatch) **Kill-switch failover via sentinelle `logs/no-failover`** (`scripts/dispatch.mjs`). Quand le fichier `logs/no-failover` existe, le dispatch ne bascule **JAMAIS** vers un autre modèle (ni NVIDIA, ni codex) sur limite de session Claude : il **écrit quand même** la date de reset dans `logs/claude-limited.until`, loggue un event `system/limited-no-failover`, puis **s'arrête proprement** (`endLogAndExit(1)`). Garde placée aux deux points d'entrée du failover (fin de tour `lifecycleEnd` + démarrage), **avant** `runNvidiaFailover()`. But : garantir « Opus 4.8 uniquement, jamais de bascule » pour un run autonome de nuit. Réversible : supprimer la sentinelle réactive le failover. Branche `provider === 'codex'` intacte. Vérifié `node --check` (0 erreur).

## [0.15.1] - 2026-09-16

### Fixed
- (server) **Plus de serveur zombie après un `EADDRINUSE`.** Au logon, la tâche planifiée et le watchdog lançaient chacun un serveur ; le perdant recevait `EADDRINUSE`, mais `express-ws` ré-émettait l'erreur sur le `WebSocketServer` sans listener → `uncaughtException` simplement loggée → process vivant (heartbeats) mais **non lié au port 7777**, qui gardait `logs/server.out` ouvert. Fix : listener `error` sur le WSS ; dans `httpServer.on('error')`, si un orchestrateur sain répond déjà sur `/healthz` → l'instance sort (exit 0) au lieu de le tuer, sinon 3 tentatives puis exit 1 ; filet de sécurité : tout process non lié au port depuis 90 s se termine.
- (server) **Le watchdog tuait un serveur simplement lent** (`scripts/server-watchdog.mjs`). Les échecs de probe sont désormais classés : **DOWN** (connexion refusée / port non lié) → restart après ~20 s ; **SLOW** (timeout alors que le port est lié) → restart seulement après ~3 min de gel continu. Timeout de probe 4 s → 8 s.
- (server) **Le watchdog relançait pendant le démarrage** : période de grâce de 90 s après son lancement (la tâche serveur n'a pas encore bindé le port au logon).
- (server) **Les relances échouaient en boucle (`cmd start exited 1`, 59 fois)** (`scripts/restart-orchestrateur.mjs`) : si `logs/server.out` est verrouillé (`EBUSY`), la sortie bascule sur `logs/server-<horodatage>.out` ; pas de lancement si un serveur répond déjà.

## [android 0.4.7 / vc12] - 2026-09-11

### Fixed
- (android) **Biométrie : « doigt posé → rien ne se passe » corrigé** (`ui/login/LoginScreen.kt`). L'invite BiometricPrompt s'affichait et le capteur scannait, mais poser le doigt ne faisait rien et **aucun message** n'apparaissait. Cause : `triggerBiometric` demandait `BIOMETRIC_STRONG | DEVICE_CREDENTIAL` **sans** bouton négatif — combo non fiable (mélanger `DEVICE_CREDENTIAL` avec un negative button est illégal ; sur le capteur OEM MTK/sunwave de ce device le prompt scannait sans jamais router le résultat) — et **seul `onAuthenticationError` était géré** : ni `onAuthenticationSucceeded` fiable, ni `onAuthenticationFailed`, ni feedback UI. Fix : config canonique fiable **`BIOMETRIC_STRONG` + `setNegativeButtonText("Annuler")` + `setConfirmationRequired(false)`** ; succès routé vers `onSuccess → step=Ready → onUnlocked()`.

### Added
- (android) **Feedback clair sur l'écran de déverrouillage** : empreinte lue mais non reconnue (`onAuthenticationFailed`) → « Empreinte non reconnue, réessayez. » ; erreur capteur/config (`onAuthenticationError` hors annulation volontaire) → message avec code ; annulation utilisateur → écran propre, pas de nag. Fini le « rien ne se passe » silencieux.
- (android) **Breadcrumbs logcat** (tag `OrchBiometric`) sur `canAuthenticate` + les trois callbacks (succeeded / failed / error+code) → un retest par l'utilisateur (vrai doigt) révèlera exactement ce qui se produit.

### Notes
- Non-régression : les fixes vc11 (vignette sélectionnée visible, chef conserve son tour) et l'entrée dans le fleet sont intacts. Le contournement silencieux quand aucune empreinte n'est enrôlée est **retiré** — l'utilisateur voit désormais un message explicite au lieu d'entrer sans auth.
- Vérifié live sur `V30T…12908` (Android 12) : prompt affiché (`mCurrentFocus=BiometricPrompt`), HAL armé, breadcrumb `canAuthenticate(BIOMETRIC_STRONG)=0` (SUCCESS), annulation → `onAuthenticationError code=10` loggé + écran propre. **Le succès réel (doigt physique → entrée) n'est pas injectable via adb → à RETESTER par l'utilisateur** ; le logcat `OrchBiometric` montrera `onAuthenticationSucceeded` (→ entre) ou `onAuthenticationFailed` (→ finger non matché, message affiché).

## [0.15.0] - 2026-09-11

### Added
- (server + dashboard) **Ajout/retrait d'un musicien pris À CHAUD, sans redémarrer le serveur 7777.** Le serveur ne rechargeait la liste des projets de `config.json` qu'au démarrage ; désormais `config.json` est **surveillé** (chokidar, gère le temp+rename de `atomicWriteJson`) **et re-lu en fallback toutes les 3 s**. À un vrai changement, la liste en mémoire (`config.projects`, `PROJECT_NAMES`) est **réconciliée en place**, les flux par-projet (`fleetEnsureProject`) créés/fermés, les **dashboards déjà connectés abonnés aux nouveaux flux**, et un signal SSE `fleet_config_changed` est **poussé** ; le client web (`public/app.js`, `refreshFleet`) re-fetch `/api/config` et **réconcilie la liste des musiciens sans rebuild** (ajout/retrait, états live préservés). `dispatch.mjs` lisait déjà `config.json` frais à chaque dispatch — inchangé.
- Robustesse : un `config.json` temporairement invalide (écriture en cours / JSON cassé / entrée sans `name`) est **ignoré** — la dernière liste valide est conservée, le serveur ne crashe pas, retry au prochain écrit stable. `parked:true` reste géré comme avant.

### Notes
- Vérifié : logique de reload isolée (ajout → détecté, retrait+conductor → détecté, JSON invalide/entrée sans nom → liste précédente conservée, inchangé → no-op) ; réconciliation client en Chrome headless (musicien fictif retiré au reconcile, musicien réel ré-ajouté, 0 erreur console). `Jarvis-Career` est déjà dans `config.json` → listé dès le déploiement. **Changement server.js → un dernier restart du serveur 7777 (par le chef) pour DÉPLOYER le hot-reload ; ensuite les ajouts/retraits de musiciens sont pris à chaud sans restart.**

## [0.14.4] - 2026-09-11

### Added
- (server) **L'app compagnon `orchestrateur` est désormais listée sur `/downloads`** (`server.js`). Ajout de `'orchestrateur'` en tête de `DOWNLOAD_APPS` + source de version `APP_VERSION_SOURCES.orchestrateur` = `android/app/build.gradle.kts` (lue automatiquement → v0.4.6, plateforme `phone` par défaut). L'APK `builds/orchestrateur/latest.apk` (déjà présent, vc11/0.4.6) devient téléchargeable via `/downloads/orchestrateur/apk`. **Changement server.js → restart du serveur 7777 requis (par le chef) pour que la carte apparaisse.**

## [android 0.4.6 / vc11] - 2026-09-11

### Fixed
- (android) **Une vignette sélectionnée mais idle disparaissait de la barre et devenait inaccessible** (`ui/fleet/TabBar.kt`). Sélectionner une vignette la marque lue → elle passe `idle` (priorité 3) et le tri « travailleurs à gauche » la renvoyait tout à droite, hors écran ; en sélectionnant une autre, on ne pouvait plus y revenir. La vignette **active est désormais épinglée à gauche** (`tabPriority` renvoie -1 pour `activeTab`, clé `remember` incluant `activeTab`) → la sélection reste toujours visible et re-sélectionnable. Le tri des autres (live/think à gauche, idle à droite) est conservé.
- (android) **Le panneau du chef effaçait sa réflexion/texte au lieu de tout garder** (`ui/fleet/FleetViewModel.kt`, `MainPane.kt`). Le contenu mi-tour du chef (thinking/texte) ne vivait que dans le buffer transitoire `liveText` (réinitialisé à chaque bloc, vidé à la consolidation) ; seul le `result` final persistait. Désormais chaque bloc consolidé du chef (thinking, tool_use, texte intermédiaire, résultat d'outil) est **accumulé comme entrée persistante** (`ChatMsg.Role.activity`, rendue en lignes compactes distinctes) dans l'ordre, **rien n'est effacé** ; le tour reste lisible et scrollable. La synthèse finale reste la bulle `conductor` (dédup du texte final pour éviter le doublon). `versionName` 0.4.5 → **0.4.6**, `versionCode` 10 → **11**.

### Notes
- Non-régression : cartes musicien (tool_use détaillés/pas de trous — vc9), liens cliquables (vc10, `LinkableText`), scroll d'ouverture en bas, tri « travailleurs à gauche », header version propre, streaming live — préservés. Compile OK (assembleDebug BUILD SUCCESSFUL). **Non installé sur device ce tour (téléphone déconnecté)** — APK fourni pour copy-build.

## [0.14.3] - 2026-09-09

### Fixed
- (server) **Fix RACINE : un callback de fin de tour d'un musicien ne réinvoque plus le chef comme un faux tour utilisateur** (`server.js`, `autoNotifyConductor`). La fonction écrivait la notification `musician_done` PUIS **dispatchait le texte « [musicien] Tour terminé… » au chef comme un vrai tour** (un `user_prompt` sans `source`) — d'où : rendu comme message « de l'utilisateur » dans le dashboard, chef **forcé de répondre « pour rien »** à chaque complétion, et rejeu d'anciens callbacks depuis la file persistée au restart. Le re-dispatch est **supprimé** : une complétion n'est plus qu'un **événement du musicien** — la notification `musician_done` (visible par l'humain, rendue comme callback du musicien dans le dashboard) + le `result` du musicien déjà présent dans `logs/<projet>.jsonl`, que le chef lit à son rythme pour faire un retour à l'utilisateur. Plus de faux tour utilisateur, plus de réponse forcée, plus d'attribution à l'utilisateur.
- Le fix client v0.14.1 (reclassement/dédup d'affichage) reste en place comme défense en profondeur ; avec ce fix serveur il n'y a même plus de `user_prompt` relayé à reclasser.
- **Non-régression** : le vrai chat chef↔utilisateur est intact (les messages réels via le composer / `/api/dispatch` restent des tours utilisateur normaux → réponse du chef) ; le relais NEEDS_CHEF (question explicite musicien→chef) est inchangé ; l'affichage temps réel, le SSE, les cartes et les toasts de fin de tour restent. `logs/queue/` vide → aucun rejeu résiduel. **Changement server.js → restart du serveur 7777 requis (par le chef) pour déployer.**

## [0.14.2] - 2026-09-09

### Fixed
- (server) **`/downloads` page blanche sur le navigateur Android TV (MiBox)** (`server.js`, `downloadsPageHtml`). La page (HTML server-rendered, sans JS) tirait ses polices d'un `<link>` **render-blocking** vers `fonts.googleapis.com`. La TV atteint `myhost:7777` sur le LAN mais n'a pas/plus d'accès internet, donc la requête police **pend** et le vieux WebView **bloque le premier paint indéfiniment → page blanche, sans erreur**. La page est désormais **entièrement autonome** : plus aucun `<link>`/ressource externe, polices en **fallback système** (`'Chakra Petch','Segoe UI',Roboto,system-ui,sans-serif`). Bonus compat vieux moteur : l'espacement passe de **flex `gap`** (Chromium 84+) à des **marges** (universelles) pour ne pas cramer les cartes. Contenu essentiel (liste des apps + liens `.apk`) inchangé et fonctionnel.
- Vérifié : rendu de la page (isolé) **sans aucune URL externe / sans `<script>`**, et affichage en **Chrome headless simulant la MiBox** (user-agent Android TV Chrome/77 + réseau **offline**) → 3 cartes visibles, badges, lien `/downloads/vuBox/apk` présent, body non vide (plus de page blanche). Rendu desktop inchangé. **Changement server.js → restart du serveur 7777 requis (par le chef) pour déployer.**

## [0.14.1] - 2026-09-08

### Fixed
- (dashboard) **Callbacks des musiciens affichés comme messages utilisateur, en double, et rejoués** (`public/app.js`). Cause : quand un musicien finit un tour, `autoNotifyConductor` (serveur) écrit un event `notification`/`musician_done` (bulle callback) **puis** dispatche le même texte « [musicien] Tour terminé… » au chef comme un vrai tour — dont le `user_prompt` n'a **pas** de `source`, donc le client le rendait comme un message **utilisateur** ; la file de dispatch persistée pouvait aussi rejouer d'anciens callbacks. Correctifs côté client (idempotent, aligné sur l'historique serveur) :
  1. Un `user_prompt` sans source qui matche `^[musicien] Tour terminé…` est **reclassé en callback** du musicien concerné — jamais rendu comme message utilisateur (`onConductorEvent` + `loadChatHistory`).
  2. **Dédup par contenu** (`_callbackDup`) : la notification `musician_done` et le dispatch relayé portent le même texte → une **seule** bulle callback ; `loadChatHistory` déduplique aussi les callbacks de l'historique serveur.
  3. **Plus de re-post d'anciens callbacks** : un callback déjà présent (même texte) est ignoré au live (SSE/queue replay) comme au reconnect/refresh (rebuild dédupliqué depuis le serveur).
- Non-régression : chat chef↔utilisateur normal (le vrai message utilisateur reste une bulle user unique), réponse du chef non dupliquée (fix antérieur), réconciliation en place, temps réel/cartes. Vérifié en Chrome headless isolé : 1 message user + (notification + relay + replay du même callback) → 1 seule bulle callback attribuée au musicien, 0 bulle user parasite. **Client statique → hard-reload requis.**

## [0.14.0] - 2026-09-08

### Added
- (dashboard) **Liens cliquables dans le chat** (`public/app.js`, `mdToHtml`) : autolink des **URL nues** `http(s)://…` (scheme requis — pas de `host:port` type `myhost:7777`) en `<a target="_blank" rel="noopener noreferrer">`, en plus des liens markdown `[texte](url)` déjà gérés. Les spans `<a>`/`<code>` existants et les blocs de code sont protégés par placeholders → pas de double-link ni de lien dans du code. Ponctuation finale (`.,;:!?)]`) laissée hors du lien. Client statique → **hard-reload requis**.
- (android) **Liens réellement cliquables** (`ui/fleet/Markdown.kt`) : `renderInline` porte désormais une annotation `URL` sur les liens markdown **et** les URL nues `http(s)://…` ; un nouveau `LinkableText` (via `ClickableText` + `LocalUriHandler`, l'API `LinkAnnotation.Url` n'existant qu'en Compose 1.7 > BOM 2024.08/1.6.8 du projet) ouvre l'URL dans le navigateur au tap. Style visuel (accent + souligné) conservé, rendu markdown (gras/italique/code/listes/titres/tableaux/citations) inchangé. `versionName` 0.4.4 → **0.4.5**, `versionCode` 9 → **10**.

### Notes
- Vérifié en Chrome headless isolé : URL nues → `<a>`, liens markdown non double-linkés, `myhost:7777`/`8:00` non linkés, URL dans code inline/fence non linkées, gras/italique/code intacts. Android : compile propre (assembleDebug BUILD SUCCESSFUL) ; **non installé sur device ce tour (téléphone déconnecté)** — APK fourni pour copy-build.

## [android 0.4.4 / vc9] - 2026-09-07

### Fixed
- (android) **Gros trous vides entre les blocs de la session d'un musicien** (`ui/fleet/MainPane.kt`). Chaque événement du ring produisait un item de `LazyColumn` **même quand il ne rendait rien** (un `user`/tool_result sans refus après *chaque* appel d'outil, un `system` non-init, un `assistant` vide) — l'item vide consommait quand même l'espacement `spacedBy` → ~2-3 lignes blanches. Le ring est désormais **filtré par `isRenderable()`** (ne garde que les events réellement rendus, en phase avec le `when` d'`EventLine`), l'espacement passe de 8 → **6 dp**, et le texte des blocs est **trimé**. Plus de trous.
- (android) **Entête version « v0.4.3-debug$1.85 »** : le `$1.85` (coût total du fleet) se collait à la version quand la barre débordait, donnant l'impression d'une variable de build cassée. Le total coût/tokens est **retiré de l'entête** (l'usage par tour reste affiché sur chaque ligne `result`) → entête propre `v0.4.4-debug` + statut. `versionName` 0.4.3 → **0.4.4**, `versionCode` 8 → **9**.

## [android 0.4.3 / vc8] - 2026-09-07

### Fixed
- (android) **Les appels d'outils dans la session d'un musicien n'affichaient que le nom nu** (« ⚙ Edit ») sans la cible. Cause : `RawEvent.Block` ne désérialisait pas le champ `input` du `tool_use`. Ajout de `Block.input` + helper `toolArgPreview()` (mirroir du web `public/app.js` : `file_path`/`path`/`command`/`pattern`/`url`), et nouveau `ToolUseChip` dans `MainPane.kt` → chaque outil s'affiche **`⚙ <outil>  <cible>`** (`Edit config.json`, `Bash npm test`, `Read …`). `Musician.lastLine` (aperçu carte/onglet) inclut aussi la cible.
- (android) **Blocs « réflexion » vides** : `EventLine` affichait un « … réflexion » statique sans le contenu. Il rend désormais le texte du bloc `thinking` (italique dim), et itère **tous** les blocs d'un event `assistant` (thinking + tool_use + text) au lieu d'un seul.
- (android) **Entête version « v0.4.2-debug$6,78 »** : le `$6,78` n'était pas une variable de build cassée mais le **coût total du fleet** formaté avec la virgule de la locale FR. `fmtCost`/`fmtTok` (et la durée) forcent désormais `Locale.US` → `$6.78` (aligné sur le web, plus d'ambiguïté). `versionName` 0.4.2 → **0.4.3**, `versionCode` 7 → **8**.

## [android 0.4.2 / vc7] - 2026-09-07

### Changed
- (android) **Barre des noms de musiciens triée par activité** (`ui/fleet/TabBar.kt`) : les musiciens qui travaillent (`live`/`think`) apparaissent le plus à gauche, puis ceux en attente d'action / en erreur (`input`/`error`), puis les résultats non lus (`unread`), puis les inactifs (`idle`) à droite. `tabPriority` réordonné (live/think = 0) et tri rendu **stable** (`sortedBy` au lieu d'un tie-break par nom → à priorité égale l'ordre config est conservé, pas de réagencement erratique). Le re-tri est live (le `remember` a chaque état en clé). Le chef reste hors tri (à gauche), les parkés restent exclus, la sélection active suit le musicien. `versionName` 0.4.1 → **0.4.2**, `versionCode` 6 → **7**.

## [android 0.4.1 / vc6] - 2026-09-07

### Fixed
- (android) **La page du chef scrollait visiblement de haut en bas à l'ouverture** (`ui/fleet/MainPane.kt`). Le `LaunchedEffect` de scroll utilisait `animateScrollToItem` dès le premier affichage → animation visible. Désormais un flag one-shot (`firstScrollDone`) fait un `scrollToItem` **instantané** au premier positionnement (ouverture) puis repasse en `animateScrollToItem` pour le suivi live. Même correctif appliqué à la vue session d'un musicien (même LazyColumn). `versionName` 0.4.0 → **0.4.1**, `versionCode` 5 → **6**.

## [0.13.2] - 2026-09-07

### Fixed
- (dashboard) **Réponse du chef affichée en double** dans le fil quand l'utilisateur envoyait un message (la 2e occurrence disparaissait au refresh). Cause (`public/app.js`, `onConductorEvent` branche `result`) : la réponse finale du chef arrive comme un bloc `assistant` `text` consolidé qui était enregistré **à la fois** dans la bulle « réflexion » (comme événement `text`) **et** poussé comme bulle `conductor` → présent 2× dans le DOM (`answerCountInDOM = 2`). L'historique serveur ne contient pas de réflexion, d'où l'affichage correct au refresh. De plus la réflexion n'était pas toujours refermée : un callback de musicien poussé après elle la laissait `is-live` (ouverte, donc visible).
  - Au `result`, on referme désormais la **dernière** réflexion ouverte en cherchant **en arrière** (elle n'est pas toujours en queue) et on **retire de ses événements le `text` égal à la réponse finale** → la réponse n'apparaît plus qu'une fois (la bulle `conductor`), alignée sur l'historique serveur.
- Vérifié en Chrome headless isolé : réponse chef affichée → envoi utilisateur → **0 doublon** ; enchaînement de 2 tours avec un callback de musicien intercalé après la réflexion → chaque réponse une seule fois, aucune réflexion restée ouverte, 0 erreur console. Cohérent avec la réconciliation en place de v0.13.1 (pas de régression du clignotement).

## [0.13.1] - 2026-09-07

### Fixed
- (dashboard) **Clignotement du dashboard pendant le streaming SSE.** Cause : `renderMainPane` (`public/app.js`) reconstruisait **tout** le transcript du chef (`#cv-scroll.innerHTML = this.chat.map(...)`) à **chaque** événement (via `onConductorEvent → renderChat`), et les mini-feeds des cartes (`updateCard` / `syncChefCard`, `feed.innerHTML = ...`) étaient réécrits à chaque flush → frame blanche + saut de scroll à chaque token/outil.
  - `renderMainPane` réconcilie désormais les enfants **en place** (`reconcileChildren`, clé par index + signature de contenu) : seuls les nœuds réellement modifiés (la bulle « réflexion » en cours + le pill « le chef répond ») sont remplacés ; les autres bulles gardent leur identité DOM. Plus aucun `innerHTML` global du conteneur pendant un tour (un `_setPaneMode` ne vide qu'au changement de mode/onglet). Idem pour la vue session d'un musicien.
  - Interactions du transcript (`↩ répondre`, `✎ éditer`, double-clic) passées en **délégation** (un seul listener sur `#cv-scroll`) au lieu d'un recâblage par nœud à chaque rebuild.
  - Feeds de cartes (`updateCard`, `syncChefCard`) écrits via `setHtmlIfChanged` (skip si contenu identique) → plus de réécriture inutile au ticker/staleness.
  - Auto-scroll conservé mais uniquement si l'utilisateur était déjà en bas (plus de yank).
- Non-régression perf v0.11.0 vérifiée (animations compositor-only, aucune animation `thread-flow`/`border-flash` en boucle). Vérifié en Chrome headless isolé : 25 événements streamés d'affilée → nœud de première bulle préservé (identité DOM intacte, 0 rupture), réflexion live rendue, 0 erreur console.

## [0.13.0] - 2026-09-07

Refonte app Android + serveur, direction corrigée (décision utilisateur) :
suppression totale de l'auth par token (accès Tailscale uniquement) et de tout
le sous-système SSH/SCP/Builds, plus correction de l'affichage temps réel des
cartes. **Remplace/annule** l'entrée précédente non publiée qui déplaçait le
token vers `local.properties` et ajoutait un TOFU SSH (approche abandonnée).

### Removed
- (server) **Token gate désactivé** (`server.js`, `TOKEN_GATE_ENABLED = false`) : les gardes HTTP, WS (`wsVerifyClient`) et pty-WS court-circuitent vers « accepté ». Le `.token` est toujours généré mais n'est plus requis. ⚠️ **Levée de garde-fou assumée** — le dashboard est ouvert sur le réseau Tailscale ; re-basculer le flag à `true` pour ré-armer la gate. **Restart 7777 requis (côté chef, après checkpoint utilisateur).**
- (android) **Auth par token entièrement retirée** : plus aucun token dans l'app (littéral hardcodé supprimé, header `X-Orchestrator-Token`, `?token=`, champ token de l'écran de login, `TokenStore` → remplacé par `ServerStore` qui ne stocke que l'URL). Annule le besoin de rotation du `.token`.
- (android) **Sous-système SSH/SCP + onglet Builds supprimés** : `ui/builds/` (`BuildsScreen`, `BuildsViewModel`), `data/SshKeyStore.kt`, l'onglet Builds de `TabBar`, la dépendance **sshj**, **BouncyCastle**, **eddsa**, **security-crypto**, la permission `REQUEST_INSTALL_PACKAGES`, le `FileProvider` du manifeste et `res/xml/file_paths.xml`. Zéro code mort, zéro import orphelin.

### Fixed
- (android) **Affichage temps réel des cartes** — cause racine : le serveur diffuse chaque ligne JSONL, y compris les `stream_event` (deltas token très fréquents) ; `Musician.ingest` les ajoutait au ring plafonné (30) qui éjectait les vrais events `assistant`/`tool`/`result` → cartes quasi vides. Désormais les `stream_event` ne rentrent plus dans le ring ; ils alimentent un buffer de **streaming live** (`liveText`/`liveActivity`) rendu en bas de la session projet ET dans le fil du chef (texte qui s'écrit token par token). `lastLine` reflète aussi l'activité courante (`⚙ outil`, `réflexion…`) même sans prose.
- (android) **États du fleet effacés à chaque (re)connexion SSE** : `reset()` de tous les musiciens sur `Open` remplacé par une fusion depuis `/api/config` (`syncFromConfig`, préserve le ring).
- (android) **Événements SSE perdus sous rafale** (`FleetStream`) : `buffer(Channel.UNLIMITED)`.
- (android) **App bloquée sur « Chargement… »** si `/api/config` échoue au lancement : boot auto-réparant (démarre toujours le flux, se ré-hydrate à la 1re ouverture SSE).
- (android) **Auto-scroll figé quand le ring est plein** : clé = compteur monotone `ingestSeq` (le chef et les sessions projet suivent le flux live).
- (android) `Markdown` : `toIntOrNull() ?: 1` (plus de `NumberFormatException`). `Api.baseUrl()` : erreur explicite au lieu de `!!`. `ConductorChatEntry.text` nullable (une entrée sans texte ne vide plus l'historique).

### Changed
- (android) `versionName` 0.2.1 → **0.4.0**, `versionCode` 3 → **5**. Login simplifié : URL serveur uniquement (+ verrou biométrique d'ouverture conservé), plus aucun token.

## [0.12.1] - 2026-09-05

### Fixed
- (server) **`ReferenceError: name is not defined` sur chaque dispatch avec un `.pid` périmé** (`server.js`). `_dispatchPidAliveCheck()` référençait `name` dans son `debugLog` de la porte « stale pid » sans le recevoir en paramètre : dès qu'un `logs/<projet>.pid` datait de plus de `STALE_PID_MS` (12 h), le check jetait au lieu de renvoyer `null` et le handler de dispatch échouait. Le nom du projet est maintenant passé explicitement par les deux appelants (`dispatchPidAlive` et `dispatchPidAliveAsync`).

## [0.12.0] - 2026-09-04

### Added
- (server) **`/downloads` liste désormais toutes les apps Android du fleet** (`server.js`). `DOWNLOAD_APPS` passe de `[RemotePad, BookHaven]` à 11 apps : + DeskZen, vuBox (Android TV), firstAidOffline, frenchradio, immo-share (mobile), meetingScribe, photoLab, SncfOptimizer, sommeil. Chaque app a son `builds/<nom>/latest.apk` (servi par `/downloads/:app/apk`).
- (server) **Étiquette de plateforme** sur chaque carte de téléchargement (`APP_PLATFORM` + badge `.app-plat`) : vuBox = `TV`, immo-share = `mobile`, les autres = `phone`.

### Changed
- (server) **`readAppVersion` généralisé** : remplace les deux `if` en dur par une table `APP_VERSION_SOURCES` (fichier source par app) + un matcher `versionName` unique tolérant Kotlin DSL (`versionName = "x"`) **et** Groovy (`versionName "x"`), insensible à la casse (une app écrit `VersionName`), avec lookahead négatif pour ne pas capter `versionNameSuffix`. Versions lues : RemotePad 1.2.0, BookHaven 1.5.0, DeskZen 1.2.0, vuBox 0.10.2, firstAidOffline 0.2.1, frenchradio 1.4.0, immo-share 0.2.1, meetingScribe 0.1.0, photoLab 0.1.1, SncfOptimizer 1.0, sommeil 0.1.0. Défaut `unknown` si illisible (ne bloque pas la carte).

### Notes
- Les APK (`builds/*/latest.apk`) sont **gitignorés** (`*.apk`) — non committés, comportement inchangé. Copiés depuis les sorties de build de chaque projet (préférence signé/release > debug). vuBox et frenchradio avaient déjà un `latest.apk` plus récent que la source → conservés. DeskZen : copie de `app-release-unsigned.apk` (le chef remplacera par une build signée).
- **Restart du serveur 7777 requis** pour que le registre `DOWNLOAD_APPS` élargi soit pris en compte (chargé au boot) — à faire par le chef via `restart-orchestrateur.mjs`. Vérifié hors-ligne : `node --check` OK, extraction de version + présence des 11 `latest.apk` confirmées ; le rendu live se validera après restart.

## [0.11.0] - 2026-09-02

### Changed
- (dashboard) **Perf : toutes les animations du dashboard rendues compositor-only** pour supprimer le plancher permanent « gpu-process Chrome 100 % + DWM 100 % au repos » (latence clavier de 3-6 s signalée). Diagnostic par un autre modèle, implémentation ici.
  - **Fils lumineux SVG** (`public/styles.css` `.threads path`) : suppression de l'animation `stroke-dashoffset` (`@keyframes thread-flow`) **et** du `filter: drop-shadow` — tous deux forçaient un repaint d'un calque taille-viewport à chaque frame, qui re-floutait en cascade toutes les cartes `backdrop-filter` au-dessus. Fils désormais statiques (dashes) ; la lueur est conservée via un chemin compagnon large translucide sans filtre (`public/app.js` `addPath`).
  - **Redraw des fils** (`public/app.js`) : l'intervalle 1 s qui reconstruisait tout le SVG (`svg.innerHTML=""` + `getBoundingClientRect`) est remplacé par un redraw **détecté par signature** (`redrawThreadsIfChanged`) ; ré-ancrage borné pendant le glissement post-réorganisation via une boucle rAF auto-stoppée (`scheduleThreadSettle`).
  - **Halos** (`.m-halo`, `.chef-halo`) : le `blur` passe sur un `::before` statique ; les keyframes `halo-*` utilisent des valeurs d'opacité **littérales** (plus de `calc(...*var(--halo-intensity))`, qui sortait l'animation du compositor). `--halo-intensity` est appliqué statiquement sur l'élément wrapper (contrôle préservé).
  - **Anneau d'attente** (`input`/`error`/`denial`) : l'ancien `@keyframes border-flash` animait `box-shadow` sur une carte `backdrop-filter` (repaint + re-blur/frame). Remplacé par un `.m-body::after` pré-rendu dont seule l'**opacité** est animée (`@keyframes ring-flash`), au-dessus du backdrop.
  - **Rendu SSE batché** (`public/app.js`) : chaque ligne SSE (y compris les deltas token-level) ne déclenche plus un `updateCard`/`renderTabs` synchrone ; cartes, tab bar et pane mobile sont coalescés en un seul repaint par frame via `requestAnimationFrame` (`markDirty`/`_flushDirty`). L'auto-scroll du drawer (`public/pupitre-detail.js`) est throttlé à 1×/frame (lecture de `scrollHeight` = reflow synchrone auparavant par token).
  - **Tickers de fond** : le ticker 5 s ne rafraîchit plus que les cartes in-flight/stale ; tickers 1 s / 5 s court-circuités quand l'onglet est caché.

### Added
- (dashboard) **Page Visibility** : quand l'onglet/dashboard est caché, toutes les animations en boucle sont mises en pause (`html.anim-paused`) et les timers/redraw de fond suspendus — coût GPU quasi nul quand l'utilisateur n'a pas le dashboard au premier plan.

### Notes
- Vérifié en Chrome headless isolé (profil dédié, CDP) sur le dashboard réel avec SSE en direct : page chargée (26 cartes, SVG fils présent), `.m-halo` sans `filter` et `.m-halo::before` avec `blur(18px)` (blur déplacé comme voulu), aucune animation `thread-flow`/`border-flash` active, **0 erreur/exception console** pendant 5 s de stream. La chute effective du GPU-process/DWM reste à confirmer par l'utilisateur dans SON Chrome (recharger le dashboard, puis Shift+Esc → colonne GPU de l'onglet « Orchestre »).

## [0.10.0] - 2026-08-31

### Changed
- (server) **Le leg failover (limite de session Claude) route désormais vers une cascade NVIDIA « codage-first » au lieu de codex/gpt-5.6-sol** (`scripts/dispatch.mjs`). Quand `logs/claude-limited.until` est actif, la patte failover essaie, dans l'ordre et en ne passant au suivant que sur échec/quota/timeout : `moonshotai/kimi-k3` → `deepseek-ai/deepseek-v4-pro-0813` → `nvidia/nemotron-3-ultra-550b-a55b` → `deepseek-ai/deepseek-v4-flash-0731`. Identifiants vérifiés en direct via `GET /v1/models` le 2026-08-31. Le **chemin Claude nominal est inchangé**.

### Added
- (server) Client OpenAI-compatible direct pour l'endpoint NVIDIA `https://integrate.api.nvidia.com/v1` (chat/completions). La clé est lue depuis `I:\orchestrateur\.env` (`NVIDIA_API_KEY`, gitignoré) et n'est envoyée **qu'**à `integrate.api.nvidia.com` — jamais forwardée à un process enfant (scrub ajouté à côté de `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`). Aucun secret loggé.
- (server) Hook d'auto-test `node scripts/dispatch.mjs --test-failover` (option `--test-failover-all`) qui exerce la cascade NVIDIA en direct **sans** toucher aux logs projets, aux sidecars, ni au flag de limite.

### Notes
- **Pourquoi un client direct et pas le harness codex** : l'option propre aurait été de garder codex comme harness agentique en pointant son provider sur NVIDIA (tool-use préservé). Impossible ici : codex-cli 0.147.0 a supprimé `wire_api = "chat"` et exige l'API Responses, or NVIDIA n'expose que chat/completions (`/v1/responses` → 404). Le leg failover est donc un appel **single-shot** : le modèle NVIDIA renvoie du code/texte mais ne peut pas exécuter Bash/Edit ni déclencher le callback — mode dégradé dont le seul rôle est de ne pas perdre le tour pendant que Claude est indisponible.
- **Dernier recours** : si toute la cascade NVIDIA est down (ou la clé absente), le leg retombe une fois sur codex/gpt-5.6-sol (OAuth, tool-use restauré) avant d'abandonner proprement. Jamais de boucle de retry.

## [0.9.2] - 2026-08-21

### Changed
- (dashboard, desktop) La carte fixe du chef est désormais cliquable et accessible au clavier. Elle ouvre `openFocused(chef)`, soit exactement le drawer `/pupitre` partagé utilisé par les autres musiciens : même télémétrie `état · tour · silence · pid · model`, même `PupitreDetail`, mêmes blocs `.e-*` horodatés alimentés par `chef.jsonl`, et même suivi live SSE.
- (dashboard) Le rendu spécial `syncChefCard` est neutralisé comme surface de contenu : il ne conserve que le résumé visuel fixe et le badge `CHEF`; tout le contenu détaillé du chef passe par le drawer commun. Le composer focalisé route via `m.name` et envoie donc vers `chef`, tandis que le composer principal du panneau gauche continue de cibler le chef par défaut.

### Notes
- Vérifié en vrai Chrome 151 via CDP, viewport desktop 1680×1000, sans redémarrer le serveur : clic sur la carte chef → drawer `chef` avec télémétrie complète, 66 blocs `.e-*`/66 horodatages; comparaison avec `jellyfin` → même structure `d-head · d-body · d-foot · pf-compose`. Composer focalisé intercepté côté navigateur vers `{ project: "chef" }`, composer principal toujours en mode conducteur vers `chef`, 0 exception runtime.

## [0.9.1] - 2026-08-21

### Added
- (dashboard) **Horodatage date+heure sur chaque entrée du flux** `.e-*` (`public/pupitre-detail.js`, module partagé par `/pupitre` ET la carte ouverte) : format `JJ/MM HH:MM:SS` (ex. `20/08 16:10:23`), affiché en préfixe du label de chaque bloc. Utilise le **timestamp réel de l'event** (`raw.timestamp`, présent sur `user_prompt`/`assistant`/`user`(tool_result)/`notification`) ; pour les types qui n'en portent structurellement jamais (`system`/init, `result`, `stream_event`, vérifié sur les logs réels — 0 % de couverture native), reprend le dernier timestamp réel vu dans le même flux plutôt que fabriquer une heure de rendu (`new Date()` au moment de l'affichage). Le renderer étant partagé, les deux surfaces affichent des horodatages identiques.

### Changed
- (dashboard) Le lien **« Pupitre »** de la topbar (`#btn-pupitre`) navigue désormais dans le **même onglet** (`target="_blank"` et `rel="noopener"` retirés).

### Notes
- Vérifié en vrai navigateur (Chrome/CDP) : la carte (rechargement statique immédiat) affiche 111/112 blocs horodatés avec les mêmes valeurs que le drawer. Le serveur live tournait encore en v0.7.0 au moment du test — `/pupitre` étant rendu côté serveur, son horodatage ne sera visible qu'après le prochain redémarrage (statique déjà à jour) ; vérifié en attendant via un harness en lecture seule sur port 8899 rejouant le `pupitrePageHtml()` actuel sur disque : mêmes 111/112 blocs, mêmes valeurs d'horodatage que la carte, 0 exception console. Navigation même-onglet du lien Pupitre confirmée (nombre de pages/targets inchangé après clic).

## [0.9.0] - 2026-08-21

### Changed
- (dashboard, desktop) **Cliquer une carte de musicien ouvre désormais EXACTEMENT le même rendu qu'ouvrir une ligne sur `/pupitre`** : la carte focalisée EST le detail drawer de `/pupitre` — `.d-head` (nom + méta télémétrie `état · tour · silence · pid · model` + ✕), `.d-body` (le même flux d'événements `.e-*`, rendu par le MÊME `PupitreDetail`), `.d-foot` (`⏬ suit le flux` · N evts) — **plus** le composer inchangé en dessous pour parler au musicien. Le flux se remplit via `/api/project/:name/events` (backfill) puis en direct via `onLive` (deltas token-level), exactement comme `/pupitre`.
- (server) La chrome du drawer (`.d-head/.d-name/.d-meta/.d-close/.d-body/.d-foot/.pin-on`) est déplacée de l'inline `pupitrePageHtml` vers `public/pupitre-detail.css` (déjà partagé) — source unique chargée par `/pupitre` ET le dashboard.

### Removed
- (dashboard) Suppression de la mise en page spécifique de la carte ouverte qui la faisait différer d'une ligne `/pupitre` : en-tête `pf-head` (nom/sous-titre/état/usage), **chip session SID**, **bloc `pf-tech`/OUTILS séparé**, corps `pf-main`/`pf-tech`, bandeau heartbeat. Il ne reste que [ligne `/pupitre` ouverte identique] + [composer]. (Attacher une session Claude reste possible via le bouton ⌬ de la carte dans la flotte.)

### Notes
- `/pupitre` inchangé et vérifié intact. Composer vérifié (bouton d'envoi activé/désactivé selon la saisie, envoi via `/api/dispatch` inchangé). Preuve en vrai navigateur (Chrome/CDP, cache désactivé, 1680px) : captures côte-à-côte `/pupitre` ligne ouverte vs carte ouverte = mêmes `.d-head`/`.d-body`/`.d-foot` (`jellyfin  UNREAD · tour — · silence 26h · pid — · claude-sonnet-5`, mêmes blocs `.e-*`, `112 evts`), 0 exception console.

## [0.8.0] - 2026-08-21

### Changed
- (dashboard, desktop) **`pf-main` (carte ouverte) affiche désormais le contenu d'une ligne `/pupitre` OUVERTE** : la ligne de télémétrie (état · activité · tour · silence · pid · model) puis **le même flux d'événements que le detail drawer de `/pupitre`** — blocs étiquetés `.e-*` (PROMPT · TEXTE · RÉFLEXION · OUTIL ⚙ + args · RÉSULTAT OUTIL · TOUR TERMINÉ · ÉCHEC · SYSTÈME) avec repli au clic. Auparavant `pf-main` utilisait un rendu markdown `.ev` différent (timestamps + markdown), visuellement distinct du drawer.
- (server) **Source unique du rendu « ligne ouverte »** : extraction du renderer du drawer `/pupitre` dans `public/pupitre-detail.js` (fabrique `PupitreDetail.create(container, {scrollEl, maxNodes, onCount})`) et de son style dans `public/pupitre-detail.css`. `server.js` (`pupitrePageHtml`) et le dashboard chargent tous deux ce module et l'utilisent — `/pupitre` (drawer `#d-body`) et la carte (`.pf-main-stream`) rendent donc un flux identique et ne peuvent plus diverger. `server.js` allégé du renderer inline (~5,8 Ko de JS/CSS retirés).

### Removed
- (dashboard) La bande de télémétrie autonome `#pf-pupitre-strip` (desktop) est supprimée : la télémétrie vit désormais **une seule fois**, en tête de `pf-main` (`.pf-main-telem`, sticky). Plus de doublon. Le badge d'état de l'en-tête reste masqué et la cellule nom de la ligne reste masquée (le nom est le titre de l'en-tête). La bande mobile `#mp-pupitre-strip` et `/pupitre` conservent la ligne complète avec nom.

### Notes
- Inchangés : `pf-tech` (bloc OUTILS, rendu par son propre renderer), le composer `pf-compose`, les actions de la carte. Vérifié en vrai navigateur (Chrome/CDP, cache désactivé, live 7777, 1680px) avec captures avant/après : le `pf-main` de la carte et une ligne `/pupitre` ouverte rendent les mêmes blocs `.e-*` ; `/pupitre` fonctionne toujours après la factorisation.

## [0.7.2] - 2026-08-21

### Changed
- (dashboard, desktop) **La carte ouverte n'affiche plus la télémétrie en double.** Screenshot réel (Chrome/CDP, live 7777, 1680px) : la carte montrait DEUX blocs télémétrie — l'ancien en-tête `.pf-head` (nom + badge d'état « PRÊT ») **et** la nouvelle bande `#pf-pupitre-strip` (état UNREAD + activité). État affiché deux fois, nom affiché deux fois. Corrigé, purement CSS (`public/styles.css`, aucun changement de logique) : le badge d'état de l'en-tête (`.panel-focused .pf-state-tag`) est masqué (l'état vit désormais uniquement dans la bande), et la bande de l'overlay desktop masque sa cellule nom (`.pf-pupitre-strip .cell-name`, grille réduite à 6 colonnes) puisque le nom sert déjà de titre à l'en-tête. Structure finale de haut en bas : en-tête minimal (nom + modèle/outils + chip SID + fermer) → **une seule** bande pupitre (état · activité · tour · silence · pid · model, identique à une ligne `/pupitre`) → flux d'événements → composer. Portée strictement `.pf-pupitre-strip` : `/pupitre` et la bande mobile `.mp-pupitre-strip` gardent la ligne complète avec le nom. Flux de log, composer et actions inchangés.

## [0.7.1] - 2026-08-21

### Fixed
- (dashboard) **La bande de télémétrie « pupitre » de la carte ouverte n'apparaissait jamais sur mobile** — c'est-à-dire dans le cas réel de l'utilisateur (téléphone via Tailscale). Cause identifiée en **reproduction navigateur réelle** (Chrome pilote CDP, authentifié par token, contre le dashboard live 7777) : en viewport desktop la bande fonctionnait déjà (`#pf-pupitre-strip` peuplé, aucune exception), mais en viewport mobile ouvrir un musicien passe par `setActiveTab` → `renderMainPane` (onglets, pas d'overlay focalisé), un chemin où la bande et son polling n'avaient **jamais** été câblés (`mpStripExists:false`, `pollTimer:false`). Le fix precedent (0.7.0) ne touchait que l'overlay desktop `openFocused`.
- (dashboard) Ajout d'un conteneur persistant `#mp-pupitre-strip` dans `#conductor-view` (hors `#cv-scroll`, pour ne pas être effacé à chaque re-render du flux d'événements). La logique de bande est factorisée : `pupitreTargetName()` (musicien focalisé desktop OU onglet musicien actif mobile), `ensurePupitrePoll()` (démarre/arrête le poll `/api/pupitre` selon qu'une vue mono-musicien est ouverte), et `renderPupitreStrip()` peint désormais **les deux** conteneurs (overlay desktop + bande mobile) via le **même** `PupitreRow.rowHtml` que `/pupitre`. Le ticker 1 s rafraîchit la bande indépendamment de l'overlay ; le hint SSE (re-poll 400 ms) se déclenche pour le musicien affiché, desktop **ou** mobile.
- **Vérifié en vrai navigateur (CDP, auth token) après fix, sur les deux viewports** : desktop → overlay `jellyfin` affiche la ligne complète (UNREAD · result:ok · 18h06 · claude · claude-sonnet…) au-dessus du flux intact ; mobile 430px → taper l'onglet `veille` affiche la bande peuplée (ERROR · PARKED · result:error · 97h09 · codex · gpt-4o), `pollTimer` actif, 0 exception console. Colonnes activité/pid/model repliées sous 720px, exactement comme `/pupitre`.

## [0.7.0] - 2026-08-19

### Added
- (server) **L'apercu de carte ouverte affiche desormais la meme telemetrie live qu'une ligne /pupitre.** Nouvelle bande dans le panneau focalise (sous l'en-tete, au-dessus du flux d'evenements) : etat colore (idle/live/think/input/unread/error/**stalled**), ce que le musicien fait maintenant (`tool_use:<nom>`, `text`, `thinking`, `result:ok/error` + apercu), **temps sur le tour courant**, **silence** depuis le dernier progres reel, **PID vivant/mort**, badge **PID MORT** si le processus est mort alors que le tour est encore live, et model/provider. Mise a jour live : reutilise `/api/pupitre` (poll 2.5 s, identique a la cadence de /pupitre) + un hint SSE debounce a 400 ms sur le flux existant `/api/sse/fleet` — aucune nouvelle connexion, aucun nouvel endpoint. Les compteurs tour/silence s'interpolent chaque seconde via le ticker « heartbeat » deja present.
- (server) `public/pupitre-row.js` et `public/pupitre-row.css` — **extraction en source unique** du rendu d'une ligne pupitre (etat, rang de tri, formatage de duree, markup HTML echappe) et de son style, precedemment dupliques/inline dans `pupitrePageHtml()`. Desormais charges a la fois par `/pupitre` et par le dashboard (`public/index.html`), garantissant que la carte ouverte et la ligne /pupitre ne peuvent plus diverger. `server.js` a ete allege d'autant (fonctions `esc`/`fmtAge`/`stateInfo`/`rank` et le gabarit de ligne retires, remplaces par des appels a `PupitreRow.*`).

### Changed
- Aucune fonctionnalite existante de la carte retiree : flux de log complet, boutons/actions, historique via `/api/project/:name/events` restent inchanges — la bande pupitre est un ajout au-dessus du corps existant.

## [0.6.0] - 2026-08-19

### Added
- (server) **Pupitre : panneau de detail par musicien, en flux continu.** Un clic
  sur une ligne ouvre un tiroir qui montre ce que le musicien fait vraiment, et
  pas seulement l'apercu tronque de la grille : prompt recu, blocs de texte,
  reflexion, appels d'outils avec leurs arguments, resultats d'outils, fin de
  tour (duree + nombre de tours), evenements systeme. Le texte, la reflexion et
  les arguments d'outil s'ecrivent **token par token** avec un curseur de frappe,
  puis les blocs longs se replient (clic pour derouler). L'historique est
  pre-charge via `/api/project/:name/events` puis le direct prend le relais.
  Auto-scroll accroche au bas du flux, relache des que l'utilisateur remonte
  (indicateur « suit le flux » / « defilement libre »). Fermeture par Echap, par
  la croix, ou en recliquant la ligne. **Aucun nouvel endpoint ni seconde
  connexion SSE** : la page tient deja une connexion `/api/sse/fleet` qui
  transporte les lignes JSONL brutes de tous les projets — le tiroir se contente
  de lire celles qui arrivent deja. Les deltas `stream_event` sont rendus et
  l'evenement `assistant` consolide est ignore, sinon chaque bloc apparaitrait
  deux fois.

### Fixed
- (server) **Un tour tue par le redemarrage restait « live / STALLED » pour
  toujours.** `healOrphanedLogs()` ne fermait un tour orphelin qu'au-dela de
  `ORPHAN_STALE_MS` (60 s) d'inactivite du log — or un tour tue par le
  redemarrage dont on sort est *frais*, donc jamais repare. Le chef restait
  epingle en LIVE avec un PID mort jusqu'au prochain dispatch manuel (constate
  le 19 aout : `restart-orchestrateur.mjs` fait un `taskkill /T` qui emporte
  tous les dispatches avec le serveur). Le sidecar `.pid` tranche desormais :
  vivant = un vrai dispatch produit encore des evenements, on ne touche a rien ;
  mort = plus personne ne fermera ce tour, on ecrit le `result` synthetique
  immediatement. L'heuristique d'age ne sert plus que lorsqu'il n'y a aucun
  sidecar.
- (server) **Toutes les bulles du chef portaient l'heure du chargement de page.**
  Les lignes stream-json emises par la CLI claude n'ont pas de champ
  `timestamp` — seuls les evenements que `dispatch.mjs` ecrit lui-meme en ont.
  Le repli `: Date.now()` de `/api/conductor-chat` horodatait donc chaque
  reponse du chef a l'instant de la requete HTTP : au rechargement, tout le fil
  s'ecrasait sur « maintenant » et revenait dans le desordre (13 paires
  inversees sur 41 messages). L'horodatage est reconstruit depuis les propres
  chiffres du tour (heure du prompt + `duration_ms` du `result`) puis contraint
  a etre monotone dans l'ordre du log.

## [0.5.0] - 2026-08-19

### Added
- (server) **Vue « pupitre » — suivi temps réel de chaque musicien, le chef inclus.** Nouvelle page `GET /pupitre` (auto-contenue, sans framework ni CDN) et endpoint `GET /api/pupitre`. Pour chaque projet ET le chef (`chef.jsonl`, traité comme un musicien normal) : état coloré (idle / live / think / input / unread / error / **stalled**), activité courante (`tool_use:<nom>`, `text`, `thinking`, `result:ok/error`, `stream_event:*` + aperçu), **temps sur le tour courant** et **silence** depuis le dernier progrès réel, **PID vivant/mort**, mise en évidence **STALL** (live/think + silence ≥ 60 s, ou PID mort alors que le tour est encore live), et model/provider si présents dans le log. Tri par activité : stalled/attention en haut, actifs ensuite, idle en bas. Compteurs qui avancent en continu côté client entre deux snapshots.
- (server) `scripts/fleet-status-core.mjs` — **source de vérité unique** pour la dérivation état/silence/stall, désormais importée à la fois par le CLI `scripts/fleet-status.mjs` et par le serveur (`/api/pupitre`), pour que le dashboard et `node scripts/fleet-status.mjs` ne divergent jamais. Le core ajoute `turnElapsedMs`, `deadInFlight`, `activity`, `model` et `provider` aux champs existants.
- (dashboard) Lien « Pupitre » dans la barre du haut (`public/index.html`), ouvrant `/pupitre` dans un nouvel onglet.

### Changed
- (server) `scripts/fleet-status.mjs` réécrit pour importer la logique commune depuis `fleet-status-core.mjs` au lieu de la dupliquer (sortie CLI table/`--json`/`--stalled` inchangée). Nuance : un tour terminé en erreur est désormais classé `error` (état distinct) au lieu de `input`, cohérent avec le réducteur du serveur.

### Fixed
- (server) **Le tableau de bord ne se mettait plus a jour du tout** : la page se
  chargeait, les cartes restaient figees sur leur dernier etat et aucune reponse
  du chef n'apparaissait, alors que les sous-agents travaillaient normalement.
  Cause : les quatre watchers `chokidar` des logs tournaient en `fs.watch`
  (ReadDirectoryChangesW). Sous Windows, NTFS ne rafraichit l'entree de
  repertoire qu'a la fermeture du handle tant qu'un processus garde le fichier
  ouvert en append — ce que fait chaque dispatch `claude -p` pendant tout son
  tour. Mesure sur un dispatch reel : **396 Ko ajoutes en 60 s = 1 seul
  evenement `change`**, contre **58 avec du polling `stat`**. Les watchers
  passent en `usePolling` (300 ms, surchargeable via `LOG_POLL_MS`) :
  SSE flotte (`/api/sse/fleet`), SSE par projet (`/sse/logs/:project`), pompe
  d'etat de fond (celle qui alimente `musicianAutoStates`, le relais
  `NEEDS_CHEF_INPUT` et `drainQueue`) et watcher des sidecars `.session`.
  Effet de bord notable du meme bug : `drainQueue` ne se declenchant que sur un
  evenement `result` observe, les dispatches mis en file d'attente pouvaient ne
  jamais partir.

## [0.4.1] - 2026-08-18

### Added
- (server) Nouvelle entrée dans le registre `DOWNLOAD_DOCS` : **TradeBot — Revue critique (Fable)** (`docs/REVIEW.md`), exposée sur `/downloads/TradeBot/doc/review`. La carte TradeBot sur `/downloads` affiche désormais deux boutons doc (Proposition + Revue). Aucun changement de mécanisme : réutilise le registre générique introduit en 0.4.0.

## [0.4.0] - 2026-08-17

### Added
- (server) Docs lisibles sur la page publique `/downloads` : un registre générique `DOWNLOAD_DOCS` (un projet peut exposer 1..n docs), pas un cas particulier TradeBot en dur. Première entrée : **TradeBot — Proposition de conception**.
- (server) `GET /downloads/:project/doc/:id` — rend un doc Markdown en **HTML lisible sur mobile** (viewport responsive, largeur de lecture ~720px, thème sombre cohérent, styles auto-contenus). Public (avant le token gate). Renderer Markdown **maison, sans dépendance ni CDN** (le poste/Tailscale peut être hors-ligne ou CDN bloqué) : titres, listes imbriquées, code clôturé/inline, tableaux, citations, règles horizontales, gras/italique, liens. Chaque nœud texte est échappé ; les liens sont restreints à http(s)/mailto/relatif (`javascript:` neutralisé en `#`), les liens externes reçoivent `rel="noopener noreferrer"`.
- (server) `GET /downloads/:project/doc/:id/raw` — téléchargement du `.md` brut (`Content-Disposition: attachment`).
- (server) Source des docs copiée dans `builds/<project>/` (cohérent avec le pattern APK) ; la lecture essaie `builds/` en premier puis retombe sur le chemin projet (`I:\Dev\<project>\…`). Absence des deux sources → 404 lisible, jamais de crash.

### Changed
- (server) La page `/downloads` gère désormais un modèle de carte unifié : app (APK), projet doc-only, ou les deux. Les apps gardent leur ordre de config en premier, les projets doc-only suivent. Icône distincte (Android vs document) et boutons de doc secondaires.
- (server) `PROPOSAL.md` (57 Ko) copié dans `builds/TradeBot/` comme source canonique servie/rendue.

## [0.3.1] - 2026-08-17

### Fixed
- (server) `dispatch.mjs` : le chemin codex ne démarrait pas du tout avec codex-cli 0.147.0 — `--approval-mode full-auto` et `--quiet` n'existent plus (`error: unexpected argument '--approval-mode' found`, exit 2). Invocation corrigée vers `codex exec --model <m> --approve-for-me --skip-git-repo-check --json --cd <path> --output-last-message <f> -`.
- (server) `dispatch.mjs` : `--sandbox` et `--approve-for-me` sont **mutuellement exclusifs** dans codex 0.147.0 (`the argument '--sandbox <SANDBOX_MODE>' cannot be used with '--approve-for-me'`). `--approve-for-me` implique déjà le sandbox `workspace-write`, donc `-s` n'est plus passé. `--dangerously-bypass-approvals-and-sandbox` reste proscrit (règle fleet, équivalent de `--dangerously-skip-permissions`).
- (server) `dispatch.mjs` : les événements `codex --json` ne suivent pas le schéma stream-json de Claude, et étaient écrits tels quels dans `logs/<projet>.jsonl`. Aucun event `result` exploitable n'atterrissait donc dans le log : le réducteur de `server.js`, `fleet-status.mjs` et le callback du chef laissaient le panneau bloqué en `live` même quand codex avait terminé. Ajout d'un mapper `codex → schéma Claude` : `thread.started` → thread id, `item.completed`(`agent_message`/`reasoning`/`command_execution`/`file_change`/`mcp_tool_call`/`web_search`/`error`) → events `assistant` (blocs `text`/`thinking`/`tool_use`), `turn.completed`/`turn.failed`/`error` → event `result` synthétique unique avec `is_error`, `result`, `usage` et `num_turns`. Le message final vient de `--output-last-message` (source autoritaire), avec repli sur le dernier `agent_message` puis sur le texte d'erreur ; les erreurs API imbriquées en JSON sont déballées pour rester lisibles.

### Changed
- (server) `dispatch.mjs` : le prompt codex passe désormais par **stdin** (placeholder `-`) au lieu de l'argv — pas de limite de longueur de ligne de commande et le prompt n'approche jamais une ligne de commande.
- (server) `dispatch.mjs` : les pièces jointes image sont transmises à codex via `--image` (elles étaient silencieusement ignorées) — utile quand le failover rejoue un tour qui en comportait.
- (server) `dispatch.mjs` : la sortie stderr de codex n'est plus écrite dans le JSONL (codex y émet sa progression en texte libre, ce qui corrompait le flux d'events) ; elle reste relayée sur le stderr du dispatch.
- (server) `dispatch.mjs` : le `thread_id` codex est reporté sur l'event `result` pour la traçabilité, mais **jamais** écrit dans `logs/<projet>.session` — ce sidecar alimente `claude --resume` et y placer un id codex corromprait la session Claude au retour de failover.

## [0.3.0] - 2026-08-17

### Added
- (server) `templates/project/` — fleet project template with `{{NAME}}`/`{{DATE}}` placeholders: `CLAUDE.md` (instructions chargées automatiquement par le musicien), `docs/CONSTITUTION.md` (Mission, Contraintes techniques, Règles fleet héritées, Definition of Done), `docs/SPEC.md` (Problème, Objectif, Périmètre/Hors-périmètre, Critères d'acceptation, Risques), `CHANGELOG.md` (squelette `[1.0.0]`), `README.md` (emplacement du numéro de version selon la stack).
- (server) `scripts/new-project.mjs` — scaffolder déterministe et idempotent : crée le dossier projet, instancie le template en substituant les placeholders, **n'écrase jamais un fichier existant** (log `exists, skipped`), et ajoute l'entrée `config.json` seulement si absente. Ne redémarre pas le serveur.
- (server) `scripts/dispatch.mjs` — failover déterministe Claude → codex sur épuisement de session, **sans aucune IA dans la boucle** : détection du message de limite dans les sorties autoritatives (event `result`, stderr, texte assistant), écriture du flag fleet-wide `logs/claude-limited.until` (timestamp de reset parsé depuis « resets <heure> », fallback conservateur `now + 60 min`), puis rejeu du **même prompt** via codex (`gpt-5.6-sol` par défaut). Court-circuit en tête de chaque dispatch : `now < until` → codex direct ; `now >= until` → flag effacé, retour automatique à Claude. Un seul niveau de failover, jamais de boucle de retry. Logs `[FAILOVER] …` à chaque bascule.

### Fixed
- (server) `dispatch.mjs` : les écritures du log JSONL en fin de tour étaient perdues — `process.exit()` ne vide pas le buffer d'un `WriteStream`, donc l'event `result` final et (surtout) toute la trace de failover disparaissaient silencieusement. Sortie désormais différée au callback de flush via `endLogAndExit()`, avec plafond de 2 s.
- (server) `dispatch.mjs` : le provider codex ne pouvait plus démarrer du tout sous Node ≥ 18.20.2 — `spawn()` avec `shell: false` lève `EINVAL` sur un `.cmd` (mitigation BatBadBut), et `resolveCodexBin()` retournait justement `codex.cmd`. La résolution privilégie maintenant le point d'entrée `codex.js` lancé via `node` (argv en tableau, aucun shell, prompt jamais exposé à une ligne de commande), puis `codex.exe`, et enfin le shim `.cmd` via `cmd.exe` en dernier recours. Les répertoires npm sont découverts depuis `PATH` (un prefix npm personnalisé comme `I:\npm-global` était invisible).
- (server) `dispatch.mjs` : un `spawn()` qui lève de façon synchrone n'est plus une exception non capturée — l'échec est journalisé, un event `result` d'erreur clôt le tour, et le processus sort proprement (exigence « pas de crash quand tout le reste est cassé »).

### Changed
- (server) `dispatch.mjs` : `OPENAI_API_KEY` est désormais retirée de l'environnement des enfants, au même titre que `ANTHROPIC_API_KEY`. codex s'authentifie via son propre OAuth (`codex login`) — aucune clé de provider n'est transmise à un sous-processus.

## [0.2.2] - 2026-07-17

### Added
- (server) `GET /downloads` — public (no token gate) HTML page listing fleet apps available for download; reads versions dynamically from source files at request time.
- (server) `GET /downloads/:app/apk` — public APK download route serving `builds/<app>/latest.apk` with `Content-Disposition: attachment`; allowlisted to `RemotePad` and `BookHaven` to prevent path traversal.

## [0.2.1] - 2026-05-12

### Added
- (android) `State.error` variant in `enum class State` — error turns now surface as a distinct red state instead of silently falling back to `input`.
- (android) `Palette.StError` color (`#E53535`) — distinct red separate from the hot-pink `StInput`, used by `stateColor()` and `stateLabel()`.
- (android) `parked: Boolean?` field in `ProjectConfig` — parked projects loaded from server config are now recognised.
- (android) `parked` field on `Musician` — parked musicians are hidden from the tab bar (same as desktop behavior).
- (android) `Api.parkProject()` — `POST /api/project/:name/park` client method to toggle a project's parked flag.

### Changed
- (android) `Musician.ingest()` result branch: error turns now set `State.error` instead of `State.input`.
- (android) `Musician.ingest()` system/init branch: a new turn on a project in `State.error` now correctly transitions to `State.live`.
- (android) `tabPriority()` in `TabBar`: `State.error` surfaces at priority 0 (same urgency as `input`).
- (android) `TabBar` `others` list now filters out parked musicians.
- (android) Bumped `versionName` `0.2.0` → `0.2.1`, `versionCode` `2` → `3`.

## [0.2.0] - 2026-04-30

### Added
- (server) `GET /api/version` endpoint exposing the `package.json` version, token-gated like the rest of the API.
- (server) Visible version footer in the dashboard (`public/index.html`), populated at load via `/api/version`.
- (server) SFTP server on port 54782 (`ssh-server.js`): Ed25519-only auth against `secrets/ssh_authorized_keys`, read-only `builds/` root, host key auto-generated to `secrets/ssh_host_ed25519_key`.
- (server) `POST /api/ssh/register-key` endpoint to append a client public key to `secrets/ssh_authorized_keys`.
- (server) `logs/ssh-auth.log` for verbose SSH auth diagnostics (every parseKey/getPublicSSH/match step).
- (server) Graceful EADDRINUSE recovery: server kills the process holding port 7777 (`netstat -ano` + `taskkill /F /PID`) and retries `listen()` instead of crashing.
- (android) `Builds` tab in the fleet UI: SSH key registration card, project/APK browser over SFTP, download with progress, install via `FileProvider`.
- (android) Visible version label `v<versionName>` in `FleetScreen` header (sourced from `BuildConfig.VERSION_NAME`).
- (android) Debug card under the registered-key state showing the public key (selectable) and the runtime Java class of the key pair, for SSH auth debugging.
- (android) Full error-cause chain rendered inside `BuildsScreen`'s error card (selectable, monospace) when SFTP operations fail — no logcat needed.
- (project) Standing fleet rules section in `CLAUDE.md` and this `CHANGELOG.md`.

### Changed
- (server) Bumped `package.json` version `0.1.0` → `0.2.0`.
- (android) Bumped `versionName` `0.1.0` → `0.2.0`, `versionCode` `1` → `2`.
- (android) `SshKeyStore` now generates **and** rehydrates Ed25519 key pairs through the explicit BouncyCastle provider so sshj sees `BCEdDSAPublicKey` / `BCEdDSAPrivateKey` types regardless of which provider was active when a key was first stored.
- (android) `OrchestreApp.onCreate` removes Android's stripped `BC` provider and inserts the full `bcprov-jdk18on:1.75` at position 0 before any JCE call.

### Fixed
- (android) SFTP auth `Cannot find an available KeyAlgorithm for type unknown`: added `net.i2p.crypto:eddsa:0.3.0` so sshj's `ServiceLoader` resolves the Ed25519 `KeyAlgorithm` at runtime.
- (android) SFTP auth `no such algorithm: X25519 for provider BC`: replaced the Android-shipped stripped BouncyCastle with the full `bcprov-jdk18on:1.75` artifact (matches sshj 0.38.0's transitive expectation).
- (server) `ssh-server.js` no longer crashes the host process on malformed keys or unhandled session errors (defensive try/catch + `session.on('error')` handlers).

[Unreleased]: ./
[0.255.6]: ./
[0.255.5]: ./
[0.255.4]: ./
[0.255.3]: ./
[0.255.2]: ./
[0.255.1]: ./
[0.255.0]: ./
[0.254.0]: ./
[0.253.1]: ./
[0.253.0]: ./
[0.252.9]: ./
[0.252.7]: ./
[0.252.6]: ./
[0.252.5]: ./
[0.252.4]: ./
[0.252.3]: ./
[0.252.2]: ./
[0.252.1]: ./
[0.252.0]: ./
[0.251.1]: ./
[0.251.0]: ./
[0.250.1]: ./
[0.250.0]: ./
[0.249.7]: ./
[0.249.6]: ./
[0.249.5]: ./
[0.249.4]: ./
[0.249.3]: ./
[0.249.2]: ./
[0.249.1]: ./
[0.249.0]: ./
[0.248.1]: ./
[0.248.0]: ./
[0.247.6]: ./
[0.247.5]: ./
[0.247.4]: ./
[0.247.3]: ./
[0.247.2]: ./
[0.247.0]: ./
[0.246.1]: ./
[0.246.0]: ./
[0.245.1]: ./
[0.245.0]: ./
[0.244.4]: ./
[0.244.3]: ./
[0.244.2]: ./
[0.244.1]: ./
[0.244.0]: ./
[0.243.0]: ./
[0.242.0]: ./
[0.241.0]: ./
[0.240.2]: ./
[0.240.1]: ./
[0.240.0]: ./
[0.239.1]: ./
[0.239.0]: ./
[0.238.0]: ./
[0.236.0]: ./
[0.235.1]: ./
[0.235.0]: ./
[0.234.0]: ./
[0.233.0]: ./
[0.232.0]: ./
[0.227.3]: ./
[0.227.2]: ./
[0.227.1]: ./
[0.227.0]: ./
[0.226.2]: ./
[0.226.1]: ./
[0.226.0]: ./
[0.225.0]: ./
[0.224.0]: ./
[0.223.2]: ./
[0.223.1]: ./
[0.223.0]: ./
[0.222.2]: ./
[0.222.1]: ./
[0.222.0]: ./
[0.221.1]: ./
[0.221.0]: ./
[0.220.0]: ./
[0.219.5]: ./
[0.219.4]: ./
[0.219.3]: ./
[0.219.2]: ./
[0.219.1]: ./
[0.219.0]: ./
[0.218.2]: ./
[0.218.1]: ./
[0.218.0]: ./
[0.217.2]: ./
[0.217.1]: ./
[0.217.0]: ./
[0.216.0]: ./
[0.215.0]: ./
[0.214.0]: ./
[0.213.0]: ./
[0.212.0]: ./
[0.211.0]: ./
[0.210.0]: ./
[0.209.1]: ./
[0.209.0]: ./
[0.208.1]: ./
[0.208.0]: ./
[0.207.1]: ./
[0.207.0]: ./
[0.206.0]: ./
[0.205.0]: ./
[0.204.0]: ./
[0.203.1]: ./
[0.203.0]: ./
[0.202.0]: ./
[0.201.0]: ./
[0.200.0]: ./
[0.199.0]: ./
[0.198.0]: ./
[0.197.0]: ./
[0.196.0]: ./
[0.195.1]: ./
[0.195.0]: ./
[0.194.0]: ./
[0.193.1]: ./
[0.193.0]: ./
[0.192.2]: ./
[0.192.1]: ./
[0.192.0]: ./
[0.191.1]: ./
[0.191.0]: ./
[0.190.0]: ./
[0.189.0]: ./
[0.188.1]: ./
[0.188.0]: ./
[0.187.0]: ./
[0.186.2]: ./
[0.186.1]: ./
[0.186.0]: ./
[0.185.4]: ./
[0.185.3]: ./
[0.185.2]: ./
[0.185.1]: ./
[0.185.0]: ./
[0.184.0]: ./
[0.183.0]: ./
[0.182.4]: ./
[0.182.3]: ./
[0.182.2]: ./
[0.182.1]: ./
[0.182.0]: ./
[0.181.0]: ./
[0.180.5]: ./
[0.180.4]: ./
[0.180.3]: ./
[0.180.2]: ./
[0.180.1]: ./
[0.180.0]: ./
[0.179.1]: ./
[0.179.0]: ./
[0.178.0]: ./
[0.2.0]: ./
