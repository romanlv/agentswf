---
title: Stories
type: guide
status: active
---

# Stories

A story is a complete deliverable: one coherent outcome that can be planned, implemented, reviewed,
verified, and accepted by a human. Tasks are the ordered units of work inside a story.

## Lifecycle

1. Capture newly discovered deliverables in [`todo/`](todo/). A todo records enough context to
   recover the idea later, but it is not implementation-ready and must not expand the current
   story's scope.
2. Refine selected work into a numbered story in this directory using
   [`_template.md`](_template.md).
   Its number is the next after the highest in this index, on main. Claim it before writing the
   story on a branch: commit its index entry to main first, so two branches never take one number.
   Refinement includes reading the relevant code, repository evidence, and external sources when
   they can change the design.
3. Mark the story `ready` only when every readiness item is satisfied. `ready` means the proposed
   direction is coherent; it does not skip the implementation agent's planning pass.
4. Execute the story's tasks in order. Each task goes through planning, implementation, subagent
   review, finding resolution, and focused verification before the next task starts.
5. After every task is complete, run story-level verification, set the story to
   `awaiting-human-review`, and hand it to the user with
   the outcome, review findings, verification evidence, deviations, and remaining risks.
6. Mark the story `done` only after explicit human approval. Git preserves completed stories; do not
   turn this directory into a changelog.

Number stories in creation order as `NNN-short-name.md`. Frontmatter is authoritative metadata. Story
status is one of `todo`, `draft`, `ready`, `in-progress`, `blocked`, `awaiting-human-review`, or
`done`; guides use `active` or `archived`.

## Stories at a glance

- [`001` — Run a minimum multi-agent review workflow](001-multi-agent-review.md) —
  `done` — Run parallel review agents through `awf run` and compose accepted structured
  results.
- [`002` — Know what each run cost and how long it took](002-cost-and-time-accounting.md) —
  `done` — The engine records time, tokens and cost for every agent in a run, without workflow
  code, so variants can be compared on price as well as quality.
- [`003` — Report what a failed run spent](003-failed-run-accounting.md) —
  `done` — A run that fails or is cancelled still reads its agents' spend, rejects with it,
  and keeps it in `output.json`.
- [`004` — Run agents inside sandboxes the workflow opens](004-sandboxed-agents.md) —
  `done` — A workflow opens a sandbox with what it can reach and, optionally, its provider, then
  opens agents inside it or in a private one; srt and docker first.
- [`005` — Replay old MRs as review tests with an answer key](005-review-fixtures.md) —
  `done` — The format for a review test (an old MR frozen when review started, plus the real
  problems found in it, graded), and the tools that build them; the data lives outside this
  repository.
- [`006` — Ask a decision model a typed question from a workflow](006-typed-decisions.md) —
  `done` — A workflow asks a System One model, Jev first, typed questions about a state and gets
  probabilities back, recorded and costed with the run.
- [`007` — Give each agent the skills the workflow names](007-agent-skills.md) —
  `done` — A workflow names each agent's skills, as a path or a public skill in a git repository,
  and the agent sees exactly those, on the host or in a sandbox.
- [`008` — Score a review variant against a case's answer key](008-review-scorer.md) —
  `done` — `awf-lab` runs a review variant and a scorer per case, keeps each trial's
  findings and the scorer's labels as records, and reports recall by severity, precision, wrong
  claims, noise, cost and time; `output.json` gains `timed-out` first.
- [`009` — Run agents.wf on another machine from GitHub](009-publish-agentswf.md) —
  `in-progress` — One naming rule, an engine that serves the author surface to any folder,
  `awf --version`, and v0.0.1 installed from a clone on a second machine; npm waits for the launch.
- [`010` — Count a review trial only when its reviewer could not see the answer](010-eval-isolation.md) —
  `done` — every trial's agents run in one sandbox awf-lab gives the run (`awf run
  --sandbox`), holding the checkout and the request; the reviewer's repository is laid out as its
  clone was.
- [`011` — Say whether a workflow variant beats the incumbent, and how sure that is](011-compare-variants.md) —
  `done` — awf-lab says whether a variant beats the baseline, with its
  uncertainty, by a comparison the project can replace; runs several trials a case, runs until the
  verdict stops it, checks a dataset's resolution, and scores with match first.
- [`012` — Test a workflow's own logic next to it, with no agents](012-workflow-tests.md) —
  `done` — an author scripts what each agent and decision model answers in `workflow.test.ts`
  beside the workflow, typed by the schema each turn asks for, and checks what it did, through the
  real engine and for free.
- [`013` — Let an agent propose review workflows and keep the better ones](013-autoresearch-loop.md) —
  `in-progress` (tasks done; its first live loop's gaps are [`loop-next`](todo/loop-next.md)) — `awf-lab loop` has a codex agent write one changed review workflow per try, runs it
  contained against the incumbent, keeps it only on `better`, logs the tree, caps spend, and checks
  the final incumbent once on a holdout.
- [`014` — Run a workflow from inside the session you are in](014-workflow-in-current-session.md) —
  `done` — The operator starts a workflow from a claude, codex, pi or cursor session in a Herdr
  pane; the run starts outside the session's sandbox, drives that session as one of its agents, and
  hands it back when it ends.
- [`015` — Compact an agent with its harness's own compact command](015-native-compaction.md) —
  `done` — `agent.compact` runs the harness's native compaction with the workflow's focus,
  and a pane agent takes more than one operation, so one agent can carry a long task.
- [`016` — Fork an agent so new agents start from what it knows, from the cache](016-fork.md) —
  `done` — `agent.fork({ key })` opens a new agent on a copy of the agent's session, whose first
  request reads the parent's context from the provider's cache on claude and pi.
- [`017` — Run pi in a Herdr pane, as claude and codex run](017-pi-pane-agent.md) —
  `done` — a pi agent may take placement pane, on the host and in sandboxes, with
  turns, continuation and compaction there.
- [`018` — Run a workflow as named stages, and continue it from one](018-workflow-stages.md) —
  `done` — a run has an id and numbered attempts; stages are marked inline, and a continue reuses
  the stages that succeeded and runs the rest; awf gains `stage` and `stop`.
- [`019` — Cursor as a full harness, and a harness definition that cannot be half-added](019-cursor-harness.md) —
  `done` — cursor runs in a pane, compacts, records its tokens, takes skills and
  runs in a sandbox; each harness is one file whose every capability is built or absent with a
  reason tsc checks.
- [`020` — An agent runs at the effort and model its workflow sets, and switches them mid-run](020-agent-effort.md) —
  `done` — an agent opens at a reasoning effort, and `set` switches its model or effort in
  the same session: headless by the next resume's flags, in a pane by relaunching the harness on
  its session; cursor takes none, and every operation records its settings.
- [`022` — Read what is left of each harness's plan, and let heavy work wait for it](022-plan-allowance.md) —
  `done` — `awf allowance` reads each subscription harness's plan windows from its own
  usage command as an `awf.allowance/1` record, and the lab's runs wait for a full window's reset.
- [`023` — Say when an agent's harness needs a login, and let the workflow stop on it](023-harness-login.md) —
  `done` — a turn whose harness has no login or had it refused ends `failed` with `login`,
  headless and in a pane, for every harness; it is never nudged, and the workflow decides to stop.
- [`024` — A run's agents open in a Herdr session of their own](024-herdr-run-session.md) —
  `done` — pane agents open in a headless session awf starts and owns, `awf`, not
  the operator's, so they set off no notifications there; `awf run` says where they are and which
  is blocked; the session is restarted on a Herdr update and dead runs' workspaces closed.
- [`025` — Choose a run's Herdr session per machine, project or workflow, in the operator's config](025-operator-config.md) —
  `draft` — `~/.awf/config.json` with per-project and per-workflow entries, read by `awf`, shown by
  `awf config`, and recorded in every attempt; what changed since the draft is listed for a refresh.
- [`026` — A workflow says where each pane agent appears, and which panes stay](026-pane-layout.md) —
  `done` — `layout` places a pane in a tab (the run's workspace, a named one, a
  named session, or where `awf run` was typed) or beside another agent's; `keepPane` keeps it
  after the agent is done; marks let a later run close what a killed run left in any session.
- [`027` — A run forks the session that started it](027-caller-fork.md) —
  `done` — `agents.forkCaller` opens an agent on a copy of the session `awf run` was started from,
  waiting on it or handed over with `--here`, on the model its files show; `null` when there is none.
- [`028` — An agent sees what a run is doing, from the command line](028-run-logs-and-telemetry.md) —
  `done` — `awf runs` and `awf logs` read a run as bounded, structured output with a cursor, so
  an agent can watch another agent's run: its event log merged with each agent's own session
  files; the run's events are span-shaped.
- [`029` — Agents in a run message each other over routes the workflow grants](029-agent-messaging.md) —
  `done` — `wf.messages.allow` grants routes with a purpose; agents use `wfa peers`, `wfa send
  [--await-reply]` and `wfa reply`; a message arrives at a turn boundary and wakes an idle agent,
  and the engine owns delivery, obligations, limits and the record.
- [`030` — A run shows up as one trace in the operator's OTel backend](030-otel-export.md) —
  `draft` — each attempt sends its part of the event log as OTLP JSON spans when an endpoint is
  set, never failing the run; proven by unit tests.
- [`031` — `awf init` sets up a folder for writing workflows](031-awf-init.md) —
  `done` — a hello workflow, its test and the config files, never overwriting, so
  `awf test` passes at once.
- [`032` — A coordinator outside the run talks with its agents](032-run-coordinator.md) —
  `done` (M2 and M3 not run) — a workflow connects a coordinator, and the agents it grants a route tell it things
  and ask it questions with `wfa send`; `awf run`'s terminal, another session or an app (a Slack
  bridge, outside this repository) reads them from the run's record and replies.
- [`033` — An agent learns awf from its help](033-cli-help.md) —
  `done` — `awf -h` lists every command from one table that also feeds the dispatch, with
  `awf help {command}`, `awf help reference` and a suggestion for a mistyped command.
- [`034` — An event starts a run, and wakes it while it runs](034-event-driven-runs.md) —
  `done` — a workflow declares the events it takes and their key; `awf emit` starts that key's
  run or lands in its mailbox, and the code takes events at a wait and starts turns it doesn't
  await.
- [`035` — An agent calls a tool the workflow's code handles](035-workflow-tools.md) —
  `done` — a workflow gives an agent named, typed tools; the agent calls one with `wfa tool`
  mid-turn, and the handler's return value is the tool's result.
- [`036` — An agent stays live after its turn, and compacts before the run parks](036-agent-keep-alive.md) —
  `done` — an agent opened with `keepAlive` keeps the run live for a window after its turn, so a
  follow-up is a warm turn in the same pane; at the window's end its `onTimeout` handler can
  compact it with a focus written then; the run parks once every window has passed.
- [`037` — A workflow waits on time in code that says what it waits for](037-workflow-timers.md) —
  `done` — named timers, typed sources, a named `race` that takes only its winner, `select`
  as its loop form beside `receive`, and `sleep`, so time reads well in a loop and in straight-line
  code alike.
- [`038` — agents.wf shows what the project is and how to use it, for people and agents](038-agents-wf-site.md) —
  `done` — a VitePress site at agents.wf, deployed from main, built from Markdown in a
  standalone `site/`, each page also served as plain Markdown with an llms.txt, so an agent reads
  it as easily as a person.
- [`039` — An author learns one way to do each thing](039-one-way-author-api.md) —
  `done` (live checks not run) — one context type for every workflow, participants routed to the code declared in
  `events`, one duration grammar, one `testWorkflow` signature, one word per state, and what is
  unbuilt or unused removed, each deprecated in 0.1.0-beta.5 and removed after it.
- [`040` — A program drives a workflow's runs, typed from the workflow](040-workflows-from-code.md) —
  `done` — an ordinary Bun program imports a workflow and emits events to it, starts runs and
  waits on them in-process, typed from the workflow, on the engine the project depends on.
- [`041` — A run's records, one home per fact](041-run-record-layout.md) —
  `done` — a run's folder gets the run-record design's layout: `run.jsonl` with a
  published `readRun`, `in.jsonl`, `ops/{agent}.{n}/`, `out.json` and `work/`, before evaluation
  ends.
- [[042-open-agent-session|042 — The operator opens any agent's session and asks it more]] —
  `done` — `awf open <run> <agent>` opens a copy of the agent's latest session in its
  harness's TUI where the agent worked, its sandbox included, or asks it one question with `-p`;
  `--no-fork` opens the session itself, the run held meanwhile.
- [[043-json-refusals|043 — Every --json command says why it failed, as a document]] —
  `done` — with `--json`, stdout ends with one document, but from an `awf inbox`
  that reads nothing new, the result or a refusal from a published code set, the word
  `agentswf/client` throws where it meets the same failure; a test across every command keeps it
  so.
- [[044-cases-for-a-workflow|044 — Run a workflow on cases you wrote, with its services faked, and get a score]] —
  `in-progress` — a person writes cases; `awf-lab` runs the workflow with its services
  faked, grades each result and exits non-zero on a regression; the same cases on other code or
  parameters side by side, the person's labels keeping the graders honest, and a loop that changes
  a workflow and keeps what is better.
- [[045-http-api|045 — Drive awf from a web page: every command as an HTTP endpoint]] —
  `ready` — `awf serve` answers on the loopback with each command's `--json` document, streams
  logs and the inbox, and starts runs detached; one table gives a new command its route.
- [[046-workflow-in-a-box|046 — Run a whole workflow in a box]] —
  `done` — `awf run --in srt` runs the engine, the workflow's code and every
  agent in one box awf makes, carrying each harness login in as a sandboxed agent's; awf-lab's
  box runs on it.
- [[047-reap-crash-leftovers|047 — A later awf ends what a dead one left running]] —
  `draft` — each awf process that starts things keeps an owner record under `~/.awf/owners`,
  held by a lock while it lives; one sweep ends what a dead owner recorded, and `awf tick` also
  ends an attempt that outlived its ending or its deadline.
- [[048-antigravity-harness|048 — agy, Google's Antigravity CLI, as a harness]] —
  `awaiting-human-review` — agy runs headless and in its TUI, resumes, forks, compacts with a
  focus, switches model and effort, and its usage and plan are read; skills and sandboxes are
  refused, its login being in the keychain.
- [[050-agent-definitions|050 — An agent is defined in a file a person can read]] —
  `awaiting-human-review` — an agent's `.md` says which events it acts on and what it is told at each;
  `agentswf/definitions` reads it, `awf check` finds every wrong name in it without a run, and the
  workflow stays TypeScript.
- [[049-schedules|049 — A workflow says when it starts and what it repeats]] —
  `done` — one timetable, every so often or by cron: `schedules` start a new run,
  and `wf.every`, or `repeat` in an agent's `.md`, repeats a task inside one.

- [[051-answer-people|051 — A workflow's agent answers the people who write to its run]] —
  `in-progress` — `answerWith` gives an agent the messages people wrote, one thread at a time, and posts its
  answer where they wrote; what is unanswered is read from the run's record, so a crash loses nothing.

- [[021-turn-liveness-and-limits|021 — Keep a waiting agent alive within fixed limits]] —
  `done` — Repeated cooperative check-ins share one deadline and result slot; an accepted
  answer returns only after native release.

This is the high-level index of numbered stories. Keep each entry to its title, status, and
one-sentence summary; put code maps, research, design, tasks, and verification in the linked story.
Todo items stay in [`todo/`](todo/) until selected for refinement.

## What belongs in a story

A story owns the proposed outcome, scoped code map, implementation approach, tasks, and verification
plan. It opens with `How it works`: a diagram and a plain explanation of the mechanism, readable
before any of the design detail.
It links to authoritative material instead of copying it:

- `docs/findings/` for what the measurements settled, and `experiments/_archive/*/results/` for the raw rows;
- `docs/research/` for background reading;
- `docs/design/` for interface design;
- `docs/adr/` when a decision changes `foundation.md`;
- `docs/foundation.md` for package ownership and stage gates.

Research is proportional to uncertainty. A local behavior may only require code and test reading.
An external interface or unsettled design may require primary-source research. Record what was
checked and what conclusion it supports; a list of links alone is not a handoff.

## Task and story gates

Every numbered story contains ordered tasks under `Tasks at a glance`. Every task uses the first
four gates below, including focused verification in Gate 4, before the next task begins. Story-level
verification and human review happen only after all tasks are complete. Todo inbox notes do not
need these gates.

### 1. Plan and choose the architecture

- Re-read the story, the current task, their comments, `foundation.md`, the affected package
  instructions, and the current code and tests before editing.
- Check the working tree and preserve unrelated user changes.
- Identify the modules, their interfaces, the seams, ownership of state and I/O, invariants,
  failure modes, and the tests that will exercise the same interfaces callers use.
- Prefer deep modules: keep the interface small, hide complexity in the implementation, and avoid
  adding a seam until more than one adapter actually needs it.
- Compare credible alternatives when a decision is expensive. Record why the selected design is
  cleaner and what was rejected.
- Update the story before coding when evidence changes its proposed design. Ask the user only when
  the choice changes product behavior, scope, a public record format, a package seam, or another
  decision that needs their attention.
- Resolve technical unknowns through code reading, repository evidence, focused experiments, and
  primary-source research. An implementation detail being unknown is not by itself a reason to ask
  the user.

### 2. Implement

- Implement the current task's smallest coherent slice.
- Add focused tests with each slice so incorrect behavior is caught while the context is local.
- Put newly discovered adjacent deliverables in `todo/`; do not silently expand the story.
- Record only meaningful deviations and their evidence in `Implementation notes`.

### 3. Review with subagents

- After the coherent implementation and focused tests pass, ask at least two independent subagents
  to review the actual diff. Reviewers report findings; they do not edit the implementation.
- Give both reviewers the story, current task, relevant foundation constraints, diff, and focused
  test results.
- Give one reviewer architecture and scope: module depth, interface size, seam placement, ownership,
  compatibility, and accidental expansion.
- Give another reviewer correctness and proof: races, failure paths, security, cleanup, test gaps,
  and whether the acceptance criteria are genuinely demonstrated.
- Record each actionable finding and its disposition. A reviewer saying only that the code looks
  good is not evidence; the review should name what it checked.

### 4. Resolve findings

- Fix every accepted blocking or important finding and rerun the affected focused tests.
- Explain rejected findings with concrete evidence.
- Request another targeted subagent review when a fix materially changes an interface or the
  architecture selected during planning.
- Run the current task's focused checks, satisfy its `Done when` items, and record the results. Only
  then check the task in `Tasks at a glance` and begin the next task.

### 5. Verify

- After all tasks pass their focused verification, run the story's repository-wide checks and any
  bounded manual or live evaluation specified by the story.
- Record exact commands and outcomes. Do not hide a failure behind retries or mark an unrun check
  complete.
- When no blocking review finding or required verification remains, set the story status to
  `awaiting-human-review` and prepare the evidence for the user.

### 6. Human review and close

- Present the implemented outcome, important architecture decisions, subagent findings and their
  dispositions, exact verification results, meaningful deviations, and remaining risks.
- The human may approve, request changes, or change the story's scope. Requested changes return the
  affected task to the appropriate earlier gate and must be reviewed and verified again as needed.
- Only explicit human approval permits changing the story status to `done`.

## Markdown format

Story files target Obsidian:

- Put note properties in YAML frontmatter at the top of the file.
- Use ordinary relative Markdown links between files so the notes also work outside Obsidian.
- Use Obsidian wikilinks for headings in the same note: `[[#Heading|Label]]`.
- Use `- [ ]` and `- [x]` for task checkboxes.
- Prefer headings and lists over HTML, wide tables, or GitHub-specific formatting.

## Agent rules

- Refine before implementing. Do not mark a story `ready` by filling placeholders with guesses.
- Do not edit production code for a task before its planning and architecture gate is recorded.
- Do not start the next task until the current task's focused verification and review findings are
  complete.
- Do not mark a numbered story `done` without explicit human approval.
- Add every numbered story to `Stories at a glance`, and update its status there and in
  [`../status.md`](../status.md) when the frontmatter changes.
- Treat `Out of scope` as a constraint. Add adjacent work to `todo/` rather than silently widening
  the story.
- Cite paths and symbols in the code map. Line numbers may be added for navigation but are not the
  identity of the code.
- Prefer headings and short lists for detailed material. Use tables only for compact mappings whose
  cells stay easy to scan in a plain Markdown editor.
- Separate observed facts, proposed decisions, and assumptions.
- Put one `Open questions` section immediately after `Tasks at a glance`. Group questions under the
  affected task number and include enough context to show what decision or later work each blocks.
  Write `None.` when no questions remain.
- Stop and return the story for refinement when an unresolved question could change an expensive
  interface, record format, package seam, or stage gate.
- Keep the story current when implementation invalidates its plan. The code is authoritative for
  completed behavior; the story should explain meaningful deviations, not narrate every edit.
