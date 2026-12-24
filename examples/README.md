# Examples

Workflows to run from a clone of this repository, each with the page of the
[site](../site/) that explains what it shows. They import `agentswf/workflow`, as a workflow
outside this repository does, and their tests `agentswf/testing`; never the engine or a harness:
`bun run scripts/check-boundaries.ts` enforces it.

## Running one

From the repository's root, after `bun install`:

```sh
bun awf run examples/messaging/workflow.ts                  # a workflow, with its defaults
bun awf run examples/messaging/workflow.ts -- claude-tui   # its own arguments go after --
bun awf logs                                                # what the newest run did
```

`bun awf` is the repository's `awf`, so an example runs against the code beside it. Its options,
deadlines, nudges, where the records go and what the exit codes mean are on the site:
[Runs](../site/guide/runs.md), [Timeouts and nudges](../site/guide/timeouts.md) and
[Following runs](../site/guide/following-runs.md); [Harnesses](../site/guide/harnesses.md) says
which login each agent needs. A workflow file is trusted code: it runs with your filesystem and
process authority.

Most workflows are tested beside their file, every agent's answers scripted, through the real
engine, for free. `quick-check/`, `keep-alive/` and `sandbox-probe/` have no test, as they exist
to watch real agents, nor have `log-color-check.workflow.ts`, which only logs, and the ticks in
`event-sketches/`, `mr-tick.ts` and `dd-tick.ts`; the sketches' own tests are placeholders until the
sketches run. Run them with `bun test examples`, or one folder's, `bun test examples/feature-delivery`.
Outside this repository `awf test` does the same; [Testing](../site/guide/testing.md) says how to
write one.

## The examples

### Patterns: one problem, one workflow

| Example | What it shows | Explained in |
| --- | --- | --- |
| `messaging/` | an implementer writes `slugify()`; a reviewer that knows a house style runs it, asks for each fix by message and checks again; `-- codex` (the default), `pi`, `claude` or `claude-tui` | [Review loop](../site/patterns/review-loop.md), [Messaging](../site/guide/messaging.md) |
| `feature-delivery/` | a ticket from plan to approved change, each step a stage: `-- {ticket}`, `--revisions {n}`, `--reviewer {name}={runtime}`; give it a `--run-root` outside the repository | [Plan, implement, review](../site/patterns/plan-implement.md) |
| `refund-desk/` | an agent decides refund requests by a policy and code acts on them; its cases in `evals/` check it with `bun awf-lab run`, the whole workflow on fakes and the decision alone; a few cents | [its README](refund-desk/README.md) |
| `branch-review/` | a run per branch: a reviewer, defined in `reviewer.md`, reviews each push and answers what the author writes; `awf inbox` shows what it says. `bun awf emit --target examples/branch-review/workflow.ts --id {branch} branch.pushed '{"base":"main","head":"{commit}"}'` | [Definitions](../site/guide/definitions.md) |
| `standup/` | a run every weekday morning, on its `schedules`, with its prompt in `reporter.md`: `bun awf schedule add examples/standup/workflow.ts` turns it on, and `bun awf schedule run examples/standup/workflow.ts team-morning` tries it | [Schedules](../site/guide/schedules.md) |
| `qa/` | three agents and a router, each in a `.md`: plan the tests of a pull request, test each case, twice if it fails, report, and answer what the team writes while it all goes on (`bun awf emit qa/{pr} team:reply '{"text":"how is it going?"}'`, then `bun awf inbox qa/{pr}`). Its testers need a browser they can drive, and in the project's `.env` the `QA_PASSWORD` their file names; the router needs `OPENROUTER_API_KEY`. `bun awf emit --target examples/qa/workflow.ts --id {pr} pr.ready '{"pr":212,"ticket":"…","url":"https://…"}'` | [Definitions](../site/guide/definitions.md) |
| `event-sketches/` | a run per merge request (`mr-review.ts`) and per Datadog case (`dd-case.ts`), each with the poller that sends it events; type-checked sketches, not runnable | [Review on event](../site/patterns/review-on-event.md), [Events](../site/guide/events.md) |

### Reviews

| Example | What it shows | Explained in |
| --- | --- | --- |
| `minimum-review/` | two reviewers at once, a correctness and a maintainability lens on claude and codex; `review-loop.ts` runs it on a path, `-- packages/engine/src`, the current directory by default, and `fixtures/` holds a target with a known defect | [Parallel and loops](../site/guide/parallel-and-loops.md) |
| `catalogue-review/` | a diff fanned out over a catalogue of lenses, each finding verified; a lens runs only when the diff touches its `paths` | [Parallel and loops](../site/guide/parallel-and-loops.md) |
| `single-agent-review/` | one agent reviews `--range` in one turn, with a pinned public review skill (`--skill owner/repo/skill@ref`) or none: the baseline richer reviews are compared with | [Parallel and loops](../site/guide/parallel-and-loops.md) |

### Agents and harnesses

| Example | What it shows | Explained in |
| --- | --- | --- |
| `quick-check/` | one agent per runtime named (`-- codex pi`) answers questions with known answers: a harness smoke test for a few cents | [Harnesses](../site/guide/harnesses.md) |
| `compaction/` | one agent per harness compacted with a focus, then asked what it kept (`-- claude pi`) | [Agents](../site/guide/agents.md) |
| `fork/` | a worker forked per harness, compacted or not, and each asked what it knows | [Agents](../site/guide/agents.md) |
| `effort/` | one agent per harness switched to another effort, then another model | [Agents](../site/guide/agents.md) |
| `pane-layout/` | a lead in a tab of its own, in front, and two forked reviewers stacked beside it; run it from a Herdr pane with `--workspace origin --keep-panes always` | [Harnesses](../site/guide/harnesses.md) |
| `calling-session/` | the run takes over the agent session it was started from: `awf run --here`, from claude, codex, pi or cursor in a Herdr pane | [Calling session](../site/guide/calling-session.md) |
| `fork-caller/` | forks the session that started the run and asks the fork what it was working on | [Calling session](../site/guide/calling-session.md) |
| `tools/` | an agent closes backlog items through the workflow's own tools | [Tools](../site/guide/tools.md) |
| `sandboxes/` | a team of codex agents in one docker container, and a pi under srt that can read but not write; run it with `--cwd "$(mktemp -d)"` | [Sandboxes](../site/guide/sandboxes.md) |
| `triage/` | support tickets routed by a decision model, every answer with its probability; needs `OPENROUTER_API_KEY`, opens no agent | [Decisions](../site/guide/decisions.md) |

### People, time and events

| Example | What it shows | Explained in |
| --- | --- | --- |
| `approval-reminders/` | a doc waits for approval, with a reminder an agent drafts on a timer, until it is approved or expires | [People](../site/guide/people.md), [Events](../site/guide/events.md) |
| `case-chat/` | an agent looks into an outage and answers the engineers who write about it, a thread at a time; told that it is over, it asks for the case to be closed through a tool. `bun awf emit --target examples/case-chat/workflow.ts --id c1 case.opened '{"symptom":"…"}'`, then `bun awf emit case-chat/c1 engineer:reply '{"text":"Is it the pool?"}'` and `bun awf inbox case-chat/c1` | [People](../site/guide/people.md) |
| `nudges/` | a question for a person, nudging on a schedule kept in a file, until it is answered | [Timers](../site/guide/timers.md) |
| `keep-alive/` | a claude kept alive between events, compacted when its window passes, woken by the next | [People](../site/guide/people.md) |
| `programs/` | a Bun program drives runs through `agentswf/client`: it sends each term to a glossary's run, relays what the run posts, closes it, then starts a plain run with the definitions as args and waits for it. `bun examples/programs/desk.driver.ts idempotent backpressure`; codex on a cheap model, a cent or two | [Programs](../site/guide/programs.md) |

### For awf's own checks

- `sandbox-probe/` and `skills-probe/` are what the sandbox and skills evals drive; they take
  their plan from the eval, not by hand.
- `log-color-check.workflow.ts` logs two lines and opens no agent.
- `site/` holds the site's own samples, each at its page's path, tested as the examples are.

A file `awf run` takes default-exports its workflow. `minimum-review/workflow.ts` and
`catalogue-review/workflow.ts` export the function that makes one instead, for an entry point that
names its own models or catalogue.
