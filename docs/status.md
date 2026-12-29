# Status

Where awf stands, as of 2026-11-02. [`foundation.md`](foundation.md) is the argument and changes
slowly; this page is the state and changes with every story. When the two disagree about what
exists, the code is right, then this page.

## What runs today

- `awf run {workflow.ts}` loads a trusted local workflow and runs it. Each agent's placement is set
  in the workflow, `tui` by default or `headless` (`pane` until 0.1.0-beta.5): a TUI agent gets a tab in the run's Herdr workspace by default, and a headless agent
  runs as a subprocess per turn that resumes one native session. claude, codex and pi run in
  their TUI (pi since story 017), and cursor and agy; every harness runs headless, claude on its
  login's plan as in its TUI (2026-11-24; `metered: true` is gone). A TUI agent keeps its pane for all its turns (ADR 0008). TUI agents open in a headless Herdr session of
  their own, `awf` (`AWF_HERDR_SESSION` names another), which awf starts when down from a minimal
  environment and a quiet config, not in the operator's (story 024); `--cwd` sets the directory the workflow works in. A workflow
  places each TUI agent's pane with `pane`, in a tab of its own or beside another agent's pane, and
  brings the one to look at to the front (`front`); the operator picks the workspace, the run's, a
  named one or the one `awf run` was typed in, with `awf run --workspace`, and keeps panes once
  their agents are done with `--keep-panes` (stories 026 and 039), both kept in `run.json` for
  every attempt. A kept pane's harness is released from the run; every
  other pane closes when its agent does, at the run's end or earlier with `agent.close()`, and a later run closes what a killed run left, in any session.
- `awf run` typed in an agent's tool call, or with `--here`, lets the workflow fork that session:
  `agents.forkCaller` opens an agent on a copy of it, on the model its files show, or answers `null`
  (story 027). The session waits on the run as on any command.
- A run is one piece of work with an id, kept in `.awf/runs/{workflow}/{id}` under its working
  directory; each `awf run` of it is an attempt (story 018, ADR 0011). A workflow marks stages with
  `wf.stage`, and `awf run {file} --id {id} --continue` reuses the stages that succeeded and runs
  the rest, or redoes from one with `--from-stage`. `wf.stop` ends an attempt `stopped`.
- While it runs, `awf run` shows its stages, each labelled `parallel` as a group, and its agents'
  turns: a block redrawn in place on a terminal, a line per change otherwise.
- Another agent watches a run from the command line (story 028): `awf run`
  names it first, `awf: {workflow}/{id} started · watch: …`; `awf runs` lists the runs here and
  shows one in depth; `awf logs` reads its event log, `log.jsonl`, and the sessions `run.jsonl` names, merged with what each agent did,
  read from its own claude, codex or pi session files (cursor's cannot be read from an offset), bounded, with a cursor, `--wait`, `--follow`,
  one event `--full`, and `--json`.
- A pane turn, message operation or compaction that ends without an answer, or whose agent fails to
  start, keeps what the pane showed in `ops/{key}.{n}/screen.txt`, and `awf logs` names it on
  the turn's line.
- Each agent answers through `wfa result`, over a socket the engine opened for that agent alone. At
  most one result is accepted per operation, validated against its schema. Quiet agents receive
  recovery prompts; supported Claude TUI agents can declare waiting and take repeated check-ins within
  the same deadline.
- A run has no deadline unless `awf run --timeout` gives it one; deadlines a workflow sets on an
  operation, stage or `parallel`, and turn liveness, bound the rest. Waiting on a coordinator's
  answer doesn't count against the asker's deadline (story 032).
- Every attempt reports its wall time, and for each agent, stage and model its times, tokens, billing
  and a cost estimate at dated list prices, read from the harnesses' own session files when the run
  ends. `awf run` prints it and writes it to `out.json` (story 002), for a run that failed, timed
  out or was cancelled too; `runWorkflow` then rejects with a `WorkflowRunError` carrying it (story
  003). A run its own deadline ended is `timed-out`, apart from `failed` (story 008). A stop that
  lands while the run reads that spend lets the read finish, within its 20 s; a second stop cuts it.
- The cost a harness or provider printed (claude's `total_cost_usd`, OpenRouter's for a decision)
  is `reportedCost` in the record, `charged` before 2026-11-06, and `awf run` prints it as
  `$0.42 reported`, never "charged": claude prints it on a subscription too. `out.json` is
  version 6, and each JSON file in `ops/{key}.{n}/` carries a `version`, which a reader checks.
  Every agent's `billing` is read from its harness's login, a headless claude's included: it draws
  on the plan.
- Two workflows have run live:
  - `tests/workflows/minimum-review/review-loop.ts`, two reviewers in parallel (story 001);
  - catalogue review, 21 codex agents over lenses with a verifier per finding, from an entry point
    outside this repository (see [`examples/README.md`](../examples/README.md)).
- `awf test` runs a workflow's tests, in any folder, with nothing installed there unless it
  declares `agentswf` (story 012, 040):
  `testWorkflow` from `agentswf/testing` runs the workflow through the real engine with each agent
  and decision model scripted, typed by the schema each turn asks for. Twelve examples have theirs
  beside them.
- `awf init [dir]` sets a folder up for writing workflows (story 031): a hello workflow and its
  test, `package.json`, `tsconfig.json`, `.gitignore` and `AGENTS.md`, never overwriting, then
  `bun install` for editor types.
- `agent.compact({ prompt })` runs the harness's own compaction with the workflow's focus (story
  015, ADR 0007), within the workflow's deadline unless `timeout` bounds it: every harness in its
  TUI, and headless all but cursor, which refuses.
  `tests/workflows/compaction` checks each live.
- `awf run --here`, typed in a claude, codex, pi, cursor or agy session in a Herdr pane, starts the run
  in a tab of its own, which drives that session as an agent through `agents.caller` and hands it
  back with a last message (story 014, ADR 0010). The `awf-run` skill wraps it.
- `tests/workflows/quick-check` asks each named harness a known-answer question, with a follow-up in the
  same session. It is the cheap smoke test for a harness and its accounting.
- A workflow opens sandboxes and puts agents in them, shared or private, with
  `wf.sandboxes.open` or `sandbox` on an agent (story 004). A sandbox's agents see the paths
  it names, their git directories and the provider's base (srt: the host system and toolchain
  outside the denied regions; docker: the image), and reach the domains it names plus their
  models'. They get exactly the environment variables the provider sets, and each has a fresh
  harness home holding its credential and first-run answers, nothing else of the operator's.
  `out.json` lists each sandbox and its agents. A sandbox names its provider; there is no
  default. The providers:
  - **srt**: headless claude, codex and pi, and claude, codex and pi
    in panes of the run's Herdr, all verified live;
  - **docker**: headless agents in a container, with a filtering proxy and a relay for `wfa`, and
    claude, codex and pi in panes of the box's own Herdr, all verified live.
- `awf run --in srt` (or `--in {file}`) runs a whole run in one srt box: the engine, the
  workflow's code and every agent, headless (story 046). awf carries in each harness login the
  operator has, as a sandboxed agent's, and writes a refreshed token back after; the workflow's
  sandboxes are set aside. claude, cursor and codex verified live. awf-lab's box runs on it.
- A workflow names each agent's skills, `{ path }` or a public `{ repo, skill, ref? }`, and the
  agent has exactly those, on the host or in a sandbox, under claude, codex and pi (story 007).
  Each agent gets a checked copy; a public skill is pinned to a commit in a cache shared by runs.
  `out.json` records each agent's skills. An agent named none keeps the operator's on the host.
- Agents message each other on routes a workflow grants with `wf.messages.allow` (story
  029): `wfa peers`, `wfa send` and `wfa reply`, and `wfa send --await-reply` to ask and wait, where M2
  measured it: claude headless and in a TUI that confirms delivery, headless codex and pi. A
  message reaches an agent between turns; one for an idle agent starts a message operation, whose
  `cause` is in `wf.usage()` and `out.json`. `awf run`, `awf logs` and `awf runs` show the
  messages, waits and queues, and a workflow's tests script them for free.
- A workflow connects a coordinator outside the run with `wf.participants.connect` (story
  032), and its agents report to it and ask it over routes like any peer's, a route's `timeout`
  bounding a question. Whatever holds it answers: `awf run`'s terminal asks each question there;
  another session or an app reads `awf inbox` from a saved cursor and answers with `awf reply` or
  messages first with `awf send` ([`site/guide/people.md`](../site/guide/people.md), the `awf-coordinator` skill).
  The asker waits hours if need be, in the same session; a workflow's tests script the coordinator.
- An agent answers the people who write to its run (story 051): `answerWith` gives it the messages a
  thread at a time, and what is unanswered, each failed try and each answer are lines of `run.jsonl`
  ([`site/guide/people.md`](../site/guide/people.md#answering-people), `examples/case-chat`).
- An agent calls its workflow's code mid-turn through `tools` on `agents.open` and `fork` (story
  035): `wfa tool {name}`, with flags for a simple input and JSON for any other, and the handler's
  answer printed back. Each call's budget is 30 s by default, its own, or none; calls settle before
  their turn ends, and `awf logs` shows each on one line. A simple result schema is taught as flags
  on `wfa result` too. Live on codex, cursor and pi, headless and in their TUI, and claude in its TUI.
- `feature-delivery` runs on stages, `awf run` takes it with `-- {ticket}`, and its tests pass. It ran
  live on 2026-10-10, all five stages on a small ticket in a scratch repo, and a continue from
  `additional-review` reused the four before it. Its reviewers now own the revisions, asking the
  author by message; that loop ran live on 2026-10-12.
- A workflow starts runs on a schedule and repeats tasks inside one (story 049): `schedules`,
  turned on by `awf schedule add` and started by `awf tick`; `wf.every`,
  or `repeat` in an agent's `.md`. Run without a live agent, with real ticks from an empty
  environment; whether cron or launchd finds a harness's login isn't checked.
- `bun run eval` checks every supported feature against the live harnesses, on their cheapest
  models; [`testing.md`](testing.md) says what each eval takes and when to run it.

## Stages

The gates are defined in [`foundation.md`](foundation.md) §12.

| Stage | State |
| --- | --- |
| D — fix the author surface in place | done |
| 0 — skeleton and move | done |
| 1 — the harness stands alone | in progress: no standalone command is accepted yet |
| 2 — minimum engine and control plane | done (story 001) |
| 3 — measure and run something real | in progress: catalogue review runs; accounting done (story 002); E4 not run |
| 4 — messaging, composition, checkpoints, then the journal | in progress: messaging done ([story 029](stories/029-agent-messaging.md)), the run coordinator done ([story 032](stories/032-run-coordinator.md)) |

## Stories

- [001 — minimum multi-agent review](stories/001-multi-agent-review.md): done, approved
  2026-09-24 after its live acceptance was re-run on current code.
- [002 — cost and time accounting](stories/002-cost-and-time-accounting.md): done, approved
  2026-09-24. It also added per-agent placement (TUI or headless) and multi-turn headless
  sessions, and changed the result prompt to a quoted heredoc carrying the schema.
- [003 — failed-run accounting](stories/003-failed-run-accounting.md): done, approved
  2026-09-24. It also added `bun run eval` and moved the agents' launcher under `/tmp`.
- [004 — sandboxed agents](stories/004-sandboxed-agents.md): done, approved 2026-09-26. A workflow
  opens sandboxes and agents inside them, private or shared, headless or in their TUI, under srt or
  docker
  ([findings](findings/sandbox-providers.md)). Credential rotation (X13) waits on the operator.
- [005 — review fixtures](stories/005-review-fixtures.md): done, approved 2026-09-26. Tests with
  known answers for review workflows: old MRs frozen when review started, plus the real problems
  found in them, graded. `packages/lab` builds them: `collect` freezes a GitLab MR,
  `draft-key` drafts its key, graders from two model families vote on it, and the set is sealed in
  `set.json`, each fixture pinned by a digest. The first set has 33 fixtures from 61 of the
  private project's MRs. Since story 044 the tools live in the data repository, and the sets run as
  cases.
- [006 — typed decisions](stories/006-typed-decisions.md): done. A workflow asks a System One
  model (Jev, on OpenRouter) closed questions about a state and gets a probability for every answer
  back, recorded and costed apart from agents; `examples/triage` routes tickets with it
  ([findings](findings/system-one-models.md)). `awf-lab`'s review scorer, match first, uses it to
  match findings to a key ([story 011](stories/011-compare-variants.md)).
- [007 — agent skills](stories/007-agent-skills.md): done, approved 2026-09-29. A workflow names
  each agent's skills, as a path or a public skill in a git repository, and the agent sees exactly
  those, on the host or in a sandbox ([findings](findings/agent-skills.md)).
- [008 — review scorer](stories/008-review-scorer.md): done, approved 2026-09-29. `awf-lab` runs
  a review variant and a scorer per case of a dataset through `awf run`, keeps each trial's findings and the
  scorer's labels as records by each file's declared version, `{name}@{major}.{minor}` of its
  semver, a patch keeping the results, and reports recall by severity,
  precision, wrong claims, noise, κ, and list-price cost and time, for any number of variants
  against a baseline, or one variant under two scorers. Its commands are `list`, `run`, `score`,
  `report`, `show` and `schema`, one selection grammar on each (`--cases`, `--only` by address,
  `--where` by stored result), and `--json` with a schema on every one. Its scorer was a panel of
  two model families with a tiebreak; a trial on five cases put the lens catalogue well ahead of a
  single agent with or without a public review skill. Match first, measured in the data
  repository as accurate as the panel at a fifth of its time and list price, replaced it in
  [story 011](stories/011-compare-variants.md). Retired by story 044: reviews run as cases, the
  scorer a dataset's grader workflow.
- [009 — run agents.wf from GitHub](stories/009-publish-agentswf.md): in progress. One naming
  rule (`@agentswf/*`, `agentswf/workflow`, `awf`, `wf`, now `wfa`); `awf run` serves `agentswf/workflow` and
  `typebox` to a workflow in any folder; `awf --version` and a Bun check; a README that installs
  from a clone. Since then `agentswf` and `@agentswf/*` are published on npm, 0.1.0 under
  `latest` since 2026-11-06, from the public repository; what the story still holds open is in the story.
- [010 — eval isolation](stories/010-eval-isolation.md): done. `awf run --sandbox {file}`
  puts every agent of a run in one operator sandbox and refuses a workflow's own; `awf-lab` runs
  every trial in one, from `awf-lab.json`'s `sandbox` (srt by default), holding the checkout and
  the request. The case is restored as the reviewer's clone was. Since story 044 the lab's box
  holds a whole trial instead. Design:
  [`design/evaluation.md`](design/evaluation.md).
- [011 — compare variants](stories/011-compare-variants.md): done, approved 2026-09-30.
  `awf-lab report --baseline` gives each challenger a verdict (better, worse, tie or undecided,
  whether to stop, and why) from a comparison the project can replace, `@agentswf/lab/compare`;
  the package's own is a paired t rule with planned looks, guards and tie-breakers. `--trials n`
  runs several trials a case, counted only whole; `run {challenger} --baseline {variant}` runs
  both case by case until the verdict says stop; `check` says whether a variant's cases can tell
  a change from noise; match first (`match-first`) is the review scorer and the panel retires.
  Its live check, a public review skill added to the codex baseline, was
  undecided at 16 cases: recall −0.01 [−0.08, +0.06], 36 s a case slower. A futility stop
  (`minGain`, 0.05 in `default` 1.1.0) now ends such a run at a look. Since story 044 the rule is
  `better.paired`, a dataset's `compare`, and `@agentswf/lab/compare` is gone.
- [012 — workflow tests](stories/012-workflow-tests.md): done, approved 2026-09-30. A workflow's
  test beside it scripts each agent's and decision's answers, typed by the turn's schema (`answer`,
  `reply`), and runs the real engine against them: `testWorkflow` in
  `@agentswf/engine/workflow-testing`, served to authors as `agentswf/testing`, on a second
  composition root (ADR 0006); nine examples tested beside them; `awf test` runs them in any
  folder.
- [013 — autoresearch loop](stories/013-autoresearch-loop.md): in progress, every task built.
  The proposer writes workflow code, so trials run whole in a container; air-1 is split 23 tuning
  / 10 holdout. The first live loop (2026-10-01) ran one try, +0.035 at twice the cost, discarded;
  about 3 hours and $29 against a $25 cap. What it showed is missing is
  [`loop-next`](stories/todo/loop-next.md). Since story 044 the loop runs on cases, for any
  dataset.
- [014 — a workflow in the current session](stories/014-workflow-in-current-session.md): done,
  approved 2026-10-01. `awf run --here` takes the session it was typed in over as `agents.caller`
  ([ADR 0010](adr/0010-the-calling-session-is-an-agent.md)); its eval passes on claude, codex, pi,
  cursor and agy.
- [015 — native compaction](stories/015-native-compaction.md): done, approved 2026-10-01.
  `agent.compact` runs each harness's own compaction with the workflow's focus, and a TUI agent
  takes more than one operation, so one agent can carry a long task as an operator does with
  `/compact`. Measured on every harness
  ([findings](findings/native-compaction.md)); its eval passes on all seven runtimes, pi TUI agents
  included. `compact({ prompt })` takes `run`'s id and deadline defaults (ADR 0007, amended).
- [016 — fork](stories/016-fork.md): done, approved 2026-10-04 (ADR 0009).
  `agent.fork({ key })` opens a new agent on a copy of an agent's session, made with no model
  call: claude, codex and pi in their TUI or headless, into either, in a sandbox too, and cursor
  headless (in its TUI too since story 019). Every fork reads its parent's cache, codex's and cursor's by keeping their parent's
  key; cursor's was measured on `composer-2.5` only ([findings](findings/fork-cache.md)). A headless claude turn reports what it added to its
  session's total. A claude TUI agent's prompt of several lines is pasted whole, after a short line
  typed before it: claude shows a paste alone as pasted text, and sonnet declined about one in
  eight such prompts (claude 2.1.296); typed in full, a long prompt lost its start.
- [017 — pi in panes](stories/017-pi-pane-agent.md): done, approved 2026-10-01. pi runs in a Herdr
  pane, on the host and in srt and docker sandboxes, and compacts there with a focus.
- [018 — workflow stages](stories/018-workflow-stages.md): done, approved 2026-10-05. Runs with ids and attempts,
  stages marked inline, a continue that reuses what succeeded; the model is
  `design/runs-and-stages.md`, and ADR 0011 amends §10's plan.
- [019 — cursor as a full harness](stories/019-cursor-harness.md): done, approved 2026-10-05. Each harness is
  one file whose every capability is given or absent with a reason tsc checks
  ([adding a harness](adding-a-harness.md)). cursor runs in its TUI, compacts there, forks into
  either placement, records its tokens headless, and runs in srt and docker sandboxes with
  `CURSOR_API_KEY` and skills, live on 2026-10-04. srt reads macOS's `xcrun` cache, so git in a
  sandbox takes 0.1 s rather than 1.2 s, and a sandboxed pane waits until its harness has drawn.
- [048 — agy as a harness](stories/048-antigravity-harness.md): awaiting human review. agy 1.5.32 runs
  headless and in its TUI, forks by ACP, compacts with a focus in both, switches model and effort,
  answers messages and tools, and is reopened by `awf open`; its usage is read from its transcript
  and its quota by `agy usage`. Skills and sandboxes are refused: its login is in the keychain.
  Every live eval that lists harnesses passed for it on 2026-12-16 ([findings](findings/antigravity-harness.md)).
- [020 — effort and `set`](stories/020-agent-effort.md): done, approved 2026-10-04. An agent opens
  at a reasoning effort, from its alias or its own, and `agent.set({ model?, effort? })` switches
  either for every later operation in the same session: headless by the next resume's flags, in a
  pane by relaunching the harness on its session. claude, codex and pi, live in both placements;
  cursor takes none, its variant being the model. Every operation records the settings it ran at
  ([findings](findings/agent-effort.md)). The lab's contained-codex stopgap goes with
  [`loop-next`](stories/todo/loop-next.md).
- [022 — plan allowance](stories/022-plan-allowance.md): done, approved 2026-10-05. `awf allowance [--json]`
  reads what is left of each harness's plan, as the harness shows it, with no model turn: claude's
  `/usage`, codex's app-server (what `/status` shows), cursor's `/usage` in a Herdr pane; pi has
  none. It names each plan and its list price from a dated table. `awf-lab loop run` holds a
  loop while a plan window it draws on is at `--allowance` (90%), until the window resets. A workflow
  reads the same with `wf.allowance(harness)` (2026-10-26).

- [[021-turn-liveness-and-limits|021 — Turn liveness and limits]]: done, approved 2026-10-05.
  An idle agent no longer ends its operation: check-ins offer `wfa waiting`, and repeated
  check-ins keep one fixed deadline and result slot; an answer returns only after the native
  turn is released. Host Claude and SRT acceptance runs passed; Cursor-dependent full live
  matrices remain blocked by authentication.

Done, signed off 2026-11-06: [028 — an agent sees what a run is doing](stories/028-run-logs-and-telemetry.md)
(live on every harness and placement; M2, page sizes on an implement-ticket run, remains),
[023 — harness login](stories/023-harness-login.md),
[024 — a Herdr session of the run's own](stories/024-herdr-run-session.md),
[026 — pane layout](stories/026-pane-layout.md) and
[027 — a run forks the session that started it](stories/027-caller-fork.md).

- [031 — `awf init`](stories/031-awf-init.md): done. `awf init` writes a hello workflow,
  its test and the config files; `agentswf/testing` is exported from the npm package.
- [033 — an agent learns awf from its help](stories/033-cli-help.md): done. `awf -h` lists every
  command from one table, with `awf help {command}`, `awf help reference` and typo suggestions.
- [034 — an event starts a run, and wakes it while it runs](stories/034-event-driven-runs.md):
  done, signed off 2026-11-06 with task 9, the Datadog case run live, not run; task 13, every wake
  source declared in `events` (Q19), moved to story 039. A workflow is one flat
  `defineWorkflow`, `events` optional; one with events takes args, and a run an event starts gets
  what `prepare` makes of none. `awf tick` wakes its own project's runs, `--all`
  every project's. A workflow declares its events; `awf emit --id
  {id}` appends to the run its sender names and wakes it, `awf run --id` starts one with no event,
  the code takes events at a wait, starts turns it doesn't await, and parks between events.
- [035 — an agent calls a tool the workflow's code handles](stories/035-workflow-tools.md): done. Live on every harness, headless and in their TUI; claude headless since 2026-11-24.
- [036 — an agent stays live after its turn](stories/036-agent-keep-alive.md): done;
  the watcher's case run in Slack is left to the operator.
  `keepAlive: { window?, onTimeout? }` on an agent of a workflow with events keeps the run live
  for a window after its turns, so a message then is a warm turn in the same pane, and its
  `onTimeout` compacts it before the run parks. ADR 0012.
- [037 — a workflow waits on time in code that says what it waits for](stories/037-workflow-timers.md):
  done. Named timers that a wait takes as `timer:due` once due; sources
  (timers, signals, participants, agents, turns); `race`, recorded by name; `select`, a loop beside
  `receive`; `sleep` in any workflow; `until` gone. A test's clock skips to the next timer. A
  select's branch can be a time read from state, `wf.at(() => date)`, that follows the state
  as it moves (`examples/site/guide/nudges`).
- [038 — the agents.wf site](stories/038-agents-wf-site.md): done. agents.wf, VitePress, serves
  the guide, patterns and reference for people and an `llms.txt` for agents; CI deploys it on each
  release, or when `bun run deploy-site` asks.
- [039 — an author learns one way to do each thing](stories/039-one-way-author-api.md): done,
  approved 2026-11-06; its live checks not run. One way to do each thing in the author API; design in [`design/api-consolidation.md`](design/api-consolidation.md).
  Task 1 built: `wf.steps`, `wf.call`, `receive({ take })`, `wf.timers()`, `WorkflowDefinition`,
  `agents.attach` and `participants.get` are gone; agent `labels`, `meta.whenToUse`, a stage
  around `receive`, `isAnswered`, `defineExecutableWorkflow`, a call's `id` and a started turn in
  a wait are deprecated, each logged once per attempt with its replacement; `agentswf/workflow` is an
  explicit list, which the examples import; `out.json` has `ref`.
  Task 2 built: in `agentswf/testing`, `noAnswer.*` replaces `reply.*`, a message script returns
  nothing or `noAnswer.failed()` instead of `message.silent()` and `fail()`, `run.ending` replaces
  `run.stopped` and `run.parked`, and an event's id is `eventId`, each old form deprecated and
  logged once per attempt; `TestTurn` and `TestTurnOutcome` are exported, a turn records the
  engine's outcome (`unanswered`, not `silent`), `Ending` carries `needs`, and `awaitReply` and
  `reply.waiting` are gone.
  Task 3 built: one `WorkflowContext<Events>` and one `AgentRef` for every workflow, the event-only
  names deprecated aliases; a workflow without events races, selects and sets timers, waiting in
  its process, never parking; `signal` takes only declared names; `file` is required only with
  `starts`, and `awf run` makes an id for a workflow with events and no `starts`. `--from-stage` on
  a continue of a run with events redoes that stage and the ones after it, each later record
  outdated by the redo and run again as the code reaches it, by this attempt or a later one; one that would park before reaching it stops. An agent's
  or participant's key with a colon is deprecated, and the examples use `-`.
  Task 4 built: `caller()` returns a `CallerRef`, an agent without `compact` or `set` whose
  fork takes no `tools`, which every `AgentRef` is; `fork` and `forkCaller` take `runtime: {
  placement?, metered?, effort? }`, the flat fields deprecated and refused beside it; `agent.close()`
  replaces `wf.agents.stop(key)`, which is deprecated, and on the caller hands the session back.
  Task 5 built: one `Duration`, a decimal and `s`, `m`, `h` or `d`, for timers and bounds, and
  `duration()` to check one read from data; `timeout?: Duration | Date | false` on `open`, `fork`,
  `forkCaller`, `run`, `start`, `compact`, `set`, `parallel`, `decide` and tools, cut to the bound
  around it; `keepAlive.window`; a route's `timeout`; `wf.deadline` a `Date`; in tests `timeout`,
  `stall` and a send's `timeout`. `timeoutMs`, `deadline: { unixMilliseconds }`, `nudge.deadline`,
  `keepAlive.timeoutMs`, `stallMs` and `wf.deadline.unixMilliseconds` are deprecated, each logged
  once per attempt; each but `nudge.deadline` is refused beside its replacement. Records keep
  milliseconds.
  Task 6 built: `testWorkflow(workflow, options?)` for every workflow, `args` an option required
  by type where the workflow takes them, `id` `"test"` unless given, `maxTurns` for every run, an
  unknown option refused by name, and `earlier: { stages, mailbox }`, since 041's
  `earlier: { stages, events, run }` (with `fromStage` for a workflow with events too);
  `testWorkflow(workflow, args, options)`, `recorded` and `mailbox` are
  deprecated, each logged once; `agentswf/testing` re-exports one curated list, the engine's
  workflow-testing index, and every example test uses the one signature.
  Task 7 built: everything that wakes a run is declared in `events`. A
  participant's messages reach the code only under a declared `{key}:reply: ParticipantReply`,
  sent by `awf emit {ref} {key}:reply '{json}' --event-id {id}`, which finds a run by its ref and
  checks the event against the file it runs; an agent's started turn ends as a declared
  `{key}:ended: AgentEnded`. `ParticipantReply` and `AgentEnded` are schemas; `connect` returns one
  `ParticipantRef` with `post`; `wf.signal("{key}:reply")` races a reply; a route's `timeout` works
  between agents too; a test scripts `{ name: "thread:reply", data }`. `to: "code"`, a
  participant's `is(e)`, `start()` without a declared end, the `participant:reply` and
  `agent:ended` names, the scripted `participant:reply` and `awf send --event-id` are deprecated,
  each logged; a workflow that declares some reply or end refuses an undeclared `to: "code"` or
  `start()`. The event names awf records stay. The examples with a participant routed to the code
  and the Datadog sketch use the declared form.
  Task 8 built: `--timeout` (`awf run`, `awf test`, `wfa`) and `--wait` (`awf
  logs`, `awf inbox`) take the one duration grammar, `1d` and `90s` included; a whole number of
  `ms`, and a bare `--wait` number of seconds, still work, each said once on stderr. Wire version 6:
  `wfa peers` gives each peer a `kind`, `agent` or `participant`, and an agent awaiting a reply is
  `awaiting-reply`; a send refused while the sender awaits one is `already-awaiting`. JSON `v` 2 for
  `awf reply`/`awf send --json`, whose refusal `stopped` is `peer-stopped`, and for
  `awf runs {run} --json`, whose agent and stage `state` are fixed sets (`awaiting-reply` as `wfa`
  says it, `interrupted`, not `was working`). A `wfa` and an engine of different wire versions, as
  after installing awf anew while a run is live, are refused with an error naming both, either way round; so is an `awf send` or
  `awf reply` of another version by a run's engine.
  Task 9 built, but for its Herdr live check: `pane: { tab?, front? }` or `{ beside, side, share?, front? }` on
  `open`, `fork` and `forkCaller`; `awf run --workspace {run|origin|name}` and `--keep-panes
  {never|on-failure|always}`, recorded in `run.json`'s `panes`, so a continue and a wake keep them,
  and refused on a continue that would change them. `layout` and `keepPane` are deprecated, logged
  once each, and still place and keep, unless the operator's flag is given, which wins. `front`
  brings a tab forward only in the operator's own workspace. A run an event starts takes the
  defaults. An older awf continuing a run with `panes` silently ignores the operator's choices.
  Not yet checked live in Herdr: a pane in a named workspace and tab, and `front`.
  Task 10 built: what tasks 1–9 deprecated, shipped in 0.1.0-beta.5, is removed, with the one list
  of deprecations. `tsc` refuses each removed name, a started turn as a wait's branch included. Run
  time refuses what the operator or a workflow could still give: `awf send --event-id` (naming `awf
  emit`), a bare `--wait 90`, `ms` for `--timeout` on `awf` and `wfa`, a key with a colon (an
  agent's, a participant's or a decision's), `to:` on `connect`, a fork's flat runtime fields,
  `layout`, `keepPane`, `receive()` in a stage, and `start()` for an agent whose `{key}:ended` isn't
  declared. A run without stages groups its cost as `agents`, a row per agent or decision key; an
  attempt recorded with `prefix` still reads. `testWorkflow` takes `panes: { workspace?, keep? }`,
  as `awf run` records them. Named Herdr sessions, which only `layout.session` reached, are gone.
- [040 — a program drives a workflow's runs, typed from the workflow](stories/040-workflows-from-code.md):
  done. `agentswf/client`:
  typed `emit` (events and replies), `start` with recorded args, `get`, `inbox` and `wait`; the
  fake client; one engine per project, the `agentswf` it depends on, the global `awf` handing over.
- [041 — a run's records, one home per fact](stories/041-run-record-layout.md): done. A run's folder has the layout of [`design/run-record.md`](design/run-record.md):
  `run.json` with `format: 1`; `run.jsonl`, what the run settled (claims, stage ends, races,
  timers, waits and what they took, started turns and their ends, sessions), one writer fenced by
  each attempt's `claimed` line, read through `contract`'s published `readRun`; `in.jsonl`, the
  events senders add under the run's lock; `attempts/{n}.json` with the run's `value`, a failed
  background launch an attempt file too, each launch's output in `launches/`; `log.jsonl`, which
  nothing that acts on the run reads; `ops/{key}.{n}/` per operation, numbered across attempts,
  agent and decision keys one set of names; `spend.json` unpriced, priced when read, an interrupted
  attempt's settled by the next; `out.json` and `report.md` as views; scratch in `work/`. `stages/`,
  `replaced/`, the mailbox, `calls/`, `decisions/` and `process.log` are gone; every start point is
  a redo line; `awf logs` shows each session on the `run.jsonl` line that first names it, its
  cursor spanning both files; a run made before is listed `unreadable` and not read. ADR 0014.
- [043 — every --json command says why it failed, as a document](stories/043-json-refusals.md):
  done. With `--json`, stdout ends with one document, the result or a
  refusal `{v, code, error}` from the published codes, the word `agentswf/client` throws where it
  meets the same failure (an `awf inbox` that reads nothing new prints none); exit codes unchanged,
  the sentence still on stderr. `awf reply`/`awf send --json` at `v` 3, a success `{v, id}`; `awf
  inbox --json` at `v` 2; `not-found` is `no-run`, `bad-cursor` `cursor`. A guard runs every
  `--json` command into failures its help names, and checks each code a help lists is published. `awf run`
  opening a run of a workflow with events refuses `--json` as `usage`, as `--here` does (Q6). A
  scripted participant's `reply`/`send` in `agentswf/testing` resolves to `{ id }` or `{ code }` (Q7).
- [042 — the operator opens any agent's session and asks it more](stories/042-open-agent-session.md):
  done, approved 2026-11-06. `awf open {run} {agent}` copies the agent's latest session with no model
  turn and opens the copy in its harness's TUI where the agent worked (its cwd, own home, skills
  and sandbox, on its model and effort), with the harness's own prompts; `-p` asks it one
  question headless; `--session` reopens a copy or an earlier session; `--no-fork` opens the
  session itself and holds the run in `{id}.open`, so no attempt starts (`WakeWhy` `opened`) and
  a run with events is woken at exit. The `session` line in `run.jsonl` gains `sandbox` and
  `skills` (Q6, Q7); a sandbox's `launch` takes the operator's terminal (srt with a pty profile,
  docker `exec -t`).

- [044 — run a workflow on cases you wrote, with its services faked, and get a score](stories/044-cases-for-a-workflow.md):
  awaiting human review: tasks 22 to 31 built the lab's new files and commands
  ([design](design/lab-config.md)) and moved every dataset to them but the mail triage's, which
  waits for the released lab; tasks 0, 2, 4, 5, 7 to 17,
  19 to 21 done (20: `@agentswf/lab` is released with `agentswf`), 18's resume half done; builds move from workday-web to x-cli, where 6's live check on a
  build runs next; left are the person's: task 1's labels (3's live check follows) and Q16 (18's
  browser half). `awf-lab run` runs a dataset in a project's
  `evals/`: each trial is the folder's own `awf run` of `target.ts` (`@agentswf/lab`:
  `defineTarget`, strict named `trial.mock`, `trial.fake`, `trial.mockFetch` through the lab's `fetch` preload,
  `stubStages`, `stopAfterStage` and `evidence`), ending in a trial record that `grading.ts` reads:
  `facts`, the key's `expect`, and one ordered list of graders, code, a workflow (`gradeCase()`)
  or `sentences` for a key's `must` and `must-not`; a verdict per case and an exit code;
  `case new|capture|pin|check`, `report`, `runs`, `config`, `--failed`, `score` and `label`; columns from
  `--against {folder}`, `--param` and `--vary`, compared by the dataset's `compare`; trials
  reused by a declared `version`, never a digest of the code; the lab's box, srt around the whole trial; and
  `loop run|final|patch`, defined by a loop's entry in `evals/awf-lab.config.ts`, a proposer whose copies of the code are kept only when better. It is awf-lab's one kind
  since task 13: the review lab of stories 005, 008, 010, 011 and 013 is retired, its tools moved
  to the data repository, and its records are `/1`. The mail
  triage's seven cases pass live, and air-1's reviews run and loop on it. A case may hold a known
  good record, `key/good/record.json`, which `case check` and the loop check it on, and the loop
  runs the start twice before its first try (task 17). A resumed loop refuses an entry that changed
  since it started (task 18's first half, then 29). Next: task 18's browser, which waits on the person's Q16; task 1
  (labels on the mail dataset) is the person's, then 3's and 6's live checks.
- [046 — run a whole workflow in a box](stories/046-workflow-in-a-box.md): done, approved 2026-11-29.
  `awf run --in srt` runs the engine, the workflow's code and every agent in one box awf makes,
  each harness login carried in as a sandboxed agent's; codex now logs in inside awf-lab's box.
- [050 — an agent is defined in a file a person can read](stories/050-agent-definitions.md):
  awaiting human review, its names approved for release. `agentswf/definitions` reads an agent's or
  a router's `.md`, and `awf check` says what is wrong with a workflow without a run (ADR 0017).
  `examples/branch-review` ran live on codex and `examples/qa`'s router on jev, 2026-12-21.
- [051 — a workflow's agent answers the people who write to its run](stories/051-answer-people.md):
  built, awaiting review. A real workflow ran it live on claude, 2026-12-24: two threads, a kill
  mid-answer, and a failed start then retried. Not exercised live: giving up after the fifth failure, a
  real usage limit, and a login that expires mid-turn.

The inbox of possible stories is [`stories/todo/`](stories/todo/).

## Next

The aim, set 2026-11-02: someone can use agents.wf seriously and get value from it, as the site
promises (durable runs, an engine that handles a quiet or hung agent, a run that parks with no
process left). The autoresearch loop is a long-term bet, so [`comparison-efficiency`](stories/todo/comparison-efficiency.md) and
[`loop-next`](stories/todo/loop-next.md) are P3, and security edge cases wait; story 044 moved the
loop onto cases and built much of the first. The todo inbox, re-triaged 2026-11-29, is prioritised
in [`stories/todo/README.md`](stories/todo/README.md#Priorities). The P0 is
[story 047](stories/047-reap-crash-leftovers.md), a draft: a later awf ends what a dead one left
running, from a record each awf process keeps while it lives, and reads whether another awf
process lives from a lock, not `ps`; `awf tick` also ends an attempt that outlived its ending or
its deadline. Its open questions are the owner's.

## Known gaps

- On Linux the only sandbox is docker: awf refuses srt there, which does not yet hold what awf
  asks of it (X24, [`linux-host-sandbox`](stories/todo/linux-host-sandbox.md)).
- An agent opened without a sandbox runs with the operator's authority, and a sandboxed one still
  spends the operator's login, which a refresh in its copy may rotate (X13). The harness-level
  permissions are designed, not built, but for a sandboxed claude's prompts, which are off
  ([`design/permissions.md`](design/permissions.md)).
- E4, concurrency, has never been measured. `awf-lab run --concurrency` runs trials in parallel
  on the operator's say-so (`concurrency` in the local file).
- A headless turn killed mid-request, by its 60 s grace after answering or by a follow-up that
  stopped waiting, loses that request from its usage. At run end the runner waits up to 10 s for it
  instead.
- An agent its host cannot run (a cursor in a sandbox) is refused only
  when it opens, possibly after other agents have spent. pi's billing is inferred from its
  `auth.json`. A headless claude has run live only in a sandbox, on a setup token.
- An `awf-lab` trial in the lab's box (`sandbox: { by: "lab" }`) reaches only the models' hosts
  and the hosts its `network` names, so generated workflow code can send a carried-in login only
  there. With `by: "workflow"` the workflow's own code runs outside any box, with an open network.
- A box `awf run --in` made is left in `~/.awf/boxes`, its copied credentials with it, when the
  outer awf is killed hard; nothing reaps it yet
  ([story 047](stories/047-reap-crash-leftovers.md)).
- A sandbox confines an agent while it runs; what it wrote in a writable path is the operator's to
  review before host tools run there. A repository's hooks are kept read-only, but not what they
  run from the worktree (`node_modules/.bin/…`, a hook manager's config). Under docker on a
  case-insensitive macOS disk, a case variant of a protected file's name (`.git/CONFIG`) gets past
  its read-only mount; srt refuses every variant
  ([`sandbox-host-protection`](stories/todo/sandbox-host-protection.md)).
