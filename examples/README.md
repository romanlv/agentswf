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

Each example is one case, with its test beside it: the agents' answers are scripted, through the real
engine, for free. (`refund-desk` is checked on cases with a real agent instead.) `bun test examples` runs them all, and `bun test examples/messaging` one folder's.
Outside this repository `awf test` does the same; [Testing](../site/guide/testing.md) says how to
write one.

## Start here

| Example | What it shows | Run it |
| --- | --- | --- |
| [`parallel-review`](parallel-review/) | two reviewers at once, on codex and claude, each with typed findings | `bun awf run examples/parallel-review/workflow.ts -- HEAD~1..HEAD` |
| [`messaging`](messaging/) | an implementer writes a function; a reviewer runs it, asks for each fix by message and checks again | `bun awf run examples/messaging/workflow.ts` |
| [`branch-review`](branch-review/) | an agent in one `.md` file, woken by each push and comment until the merge | [its README](branch-review/README.md) |

## A whole job

| Example | What it shows | Explained in |
| --- | --- | --- |
| [`feature-delivery`](feature-delivery/) | a ticket from plan to approved change, each step a stage you can continue from: `bun awf run --cwd ../my-app --run-root ~/awf-runs examples/feature-delivery/workflow.ts -- ABC-1`, where `my-app` is the repository the ticket is for | [Plan, implement, review](../site/patterns/plan-implement.md) |
| [`catalogue-review`](catalogue-review/) | a diff read through a catalogue of lenses, each finding checked by an agent that tries to refute it: `bun awf run examples/catalogue-review/review.ts -- --range HEAD~1..HEAD`; `review.ts` holds the catalogue | [Parallel and loops](../site/guide/parallel-and-loops.md) |
| [`refund-desk`](refund-desk/) | an agent decides refund requests by a policy, and cases with known answers check how often it is right | [its README](refund-desk/README.md) |
| [`qa`](qa/) | three agents and a message router, each in a `.md`: plan a pull request's tests, run them, and answer the team meanwhile. It needs a browser its testers can drive, `QA_PASSWORD` and `OPENROUTER_API_KEY`: `bun awf emit --target examples/qa/workflow.ts --id {pr} pr.ready '{"pr":212,"ticket":"…","url":"https://…"}'`, ask it `bun awf emit qa/{pr} team:reply '{"text":"how is it going?"}'`, and read it with `bun awf inbox qa/{pr}` | [Definitions](../site/guide/definitions.md) |

## People and time

| Example | What it shows | Explained in |
| --- | --- | --- |
| [`case-chat`](case-chat/) | an agent looks into an outage, answers the engineers who write, and closes the case through a tool: `bun awf emit --target examples/case-chat/workflow.ts --id c1 case.opened '{"symptom":"…"}'`, `bun awf emit case-chat/c1 engineer:reply '{"text":"Is it the pool?"}'`, then `bun awf inbox case-chat/c1` | [People](../site/guide/people.md) |
| [`approval-reminders`](approval-reminders/) | a doc waits for approval, with reminders, until it is approved or expires: `bun awf emit --target examples/approval-reminders/workflow.ts --id d1 doc.submitted '{"doc":"the plan","remindEvery":"2d","expiresIn":"14d"}'`, then `bun awf emit approval/d1 approvals:reply '{"text":"approved"}'`; `bun awf inbox approval/d1` shows what it asks | [Timers](../site/guide/timers.md) |
| [`standup`](standup/) | a report every weekday morning: `bun awf schedule run examples/standup/workflow.ts team-morning` tries it, `bun awf inbox standup/{id}` shows the report of the run it names, and `bun awf schedule add examples/standup/workflow.ts` turns it on | [Schedules](../site/guide/schedules.md) |

## One feature

| Example | What it shows | Explained in |
| --- | --- | --- |
| [`sandboxes`](sandboxes/) | a team of agents in one docker container, and one under srt that can read but not write: `bun awf run examples/sandboxes/workflow.ts --cwd "$(mktemp -d)"` | [Sandboxes](../site/guide/sandboxes.md) |
| [`triage`](triage/) | support tickets routed by a decision model, with a probability for each answer; needs `OPENROUTER_API_KEY`, opens no agent: `bun awf run examples/triage/workflow.ts` | [Decisions](../site/guide/decisions.md) |
| [`programs`](programs/) | a Bun program that starts runs, sends them events and reads what they post: `bun examples/programs/desk.driver.ts idempotent backpressure` | [Programs](../site/guide/programs.md) |

[`site/`](site/) holds the samples the site's pages quote, each at its page's path. The workflows that
check awf itself against real harnesses are in [`tests/workflows/`](../tests/workflows/).
