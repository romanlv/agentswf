---
title: Stories
type: guide
status: active
---

# Stories

A story is one deliverable that can be planned, built, reviewed and accepted by a person. Ideas start
in [`todo/`](todo/README.md).

## Lifecycle

1. **Refine** a todo into `NNN-short-name.md` from [`_template.md`](_template.md). Its number is the
   next after the highest here, on main: commit its index line to main first, so two branches never
   take one number.
2. **`ready`** once the outcome, the design and every expensive decision (a published interface, a
   record format, a package seam, a stage gate) are settled. Until then it is `draft`.
3. **Build** its tasks in order, `in-progress`. Before the next task starts, two subagents have
   reviewed the task's diff, one for architecture and scope, one for correctness and proof, and its
   focused checks pass. Work found on the way goes to `todo/`, not into the story.
4. **`awaiting-human-review`** once the story's checks and any live evaluation have run. Hand over
   the outcome, the decisions, what was run and how it went, deviations and remaining risks.
5. **`done`** only when a person approves it. Then cut the story to a record: what was built, the
   decisions and why, what was measured, what was left out. The plan, tasks and reviews stay in git.
   An ADR takes a decision that goes against `foundation.md`; the site takes what a user needs.

Status lives in the story's frontmatter; change it here too. Return a story to refinement when a
question comes up that could change an expensive decision. Settle a technical unknown by reading,
experiment or a primary source; ask a person only about behaviour, scope or an expensive decision.

Code and docs cite a finished story by its number and by IDs in it, such as "story 004, X8". Keep
those.

## Open

- [009 — Run agents.wf on another machine from GitHub](009-publish-agentswf.md) — `in-progress`
- [013 — Let an agent propose review workflows and keep the better ones](013-autoresearch-loop.md) — `in-progress`
- [025 — Choose a run's Herdr session per machine, project or workflow, in the operator's config](025-operator-config.md) — `draft`
- [030 — A run shows up as one trace in the operator's OTel backend](030-otel-export.md) — `draft`
- [044 — Run a workflow on cases you wrote, with its services faked, and get a score](044-cases-for-a-workflow.md) — `awaiting-human-review`
- [045 — Drive awf from a web page: every command as an HTTP endpoint](045-http-api.md) — `ready`
- [047 — A later awf ends what a dead one left running](047-reap-crash-leftovers.md) — `draft`
- [048 — agy, Google's Antigravity CLI, as a harness](048-antigravity-harness.md) — `awaiting-human-review`
- [050 — An agent is defined in a file a person can read](050-agent-definitions.md) — `awaiting-human-review`
- [051 — A workflow's agent answers the people who write to its run](051-answer-people.md) — `in-progress`
- [052 — A workflow keeps state the engine saves](052-workflow-state.md) — `awaiting-human-review`

## Done

- [001 — Run a minimum multi-agent review workflow](001-multi-agent-review.md)
- [002 — Know what each run cost and how long it took](002-cost-and-time-accounting.md)
- [003 — Report what a failed run spent](003-failed-run-accounting.md)
- [004 — Run agents inside sandboxes the workflow opens](004-sandboxed-agents.md)
- [005 — Replay old MRs as review tests with an answer key](005-review-fixtures.md)
- [006 — Ask a decision model a typed question from a workflow](006-typed-decisions.md)
- [007 — Give each agent the skills the workflow names](007-agent-skills.md)
- [008 — Score a review variant against a case's answer key](008-review-scorer.md)
- [010 — Count a review trial only when its reviewer could not see the answer](010-eval-isolation.md)
- [011 — Say whether a workflow variant beats the incumbent, and how sure that is](011-compare-variants.md)
- [012 — Test a workflow's own logic next to it, with no agents](012-workflow-tests.md)
- [014 — Run a workflow from inside the session you are in](014-workflow-in-current-session.md)
- [015 — Compact an agent with its harness's own compact command](015-native-compaction.md)
- [016 — Fork an agent so new agents start from what it knows, from the cache](016-fork.md)
- [017 — Run pi in a Herdr pane, as claude and codex run](017-pi-pane-agent.md)
- [018 — Run a workflow as named stages, and continue it from one](018-workflow-stages.md)
- [019 — Cursor as a full harness, and a harness definition that cannot be half-added](019-cursor-harness.md)
- [020 — An agent runs at the effort and model its workflow sets, and switches them mid-run](020-agent-effort.md)
- [021 — Turn liveness and limits](021-turn-liveness-and-limits.md)
- [022 — Read what is left of each harness's plan, and let heavy work wait for it](022-plan-allowance.md)
- [023 — Say when an agent's harness needs a login, and let the workflow stop on it](023-harness-login.md)
- [024 — A run's agents open in a Herdr session of their own](024-herdr-run-session.md)
- [026 — A workflow says where each pane agent appears, and which panes stay](026-pane-layout.md)
- [027 — A run forks the session that started it](027-caller-fork.md)
- [028 — An agent sees what a run is doing, from the command line](028-run-logs-and-telemetry.md)
- [029 — Agents in a run message each other over routes the workflow grants](029-agent-messaging.md)
- [031 — `awf init` sets up a folder for writing workflows](031-awf-init.md)
- [032 — A coordinator outside the run talks with its agents](032-run-coordinator.md)
- [033 — An agent learns awf from its help](033-cli-help.md)
- [034 — An event starts a run, and wakes it while it runs](034-event-driven-runs.md)
- [035 — An agent calls a tool the workflow's code handles](035-workflow-tools.md)
- [036 — An agent stays live after its turn, and compacts before the run parks](036-agent-keep-alive.md)
- [037 — A workflow waits on time in code that says what it waits for](037-workflow-timers.md)
- [038 — agents.wf shows what the project is and how to use it, for people and agents](038-agents-wf-site.md)
- [039 — An author learns one way to do each thing](039-one-way-author-api.md)
- [040 — A program drives a workflow's runs, typed from the workflow](040-workflows-from-code.md)
- [041 — A run's records, one home per fact](041-run-record-layout.md)
- [042 — The operator opens any agent's session and asks it more](042-open-agent-session.md)
- [043 — Every --json command says why it failed, as a document](043-json-refusals.md)
- [046 — Run a whole workflow in a box](046-workflow-in-a-box.md)
- [049 — A workflow says when it starts and what it repeats](049-schedules.md)
