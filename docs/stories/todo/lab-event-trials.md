---
title: A case runs a workflow an event starts
type: story
status: todo
priority: P1
epic: loop
discovered_in: "air-factory's agent-qa eval, 2026-12"
depends_on: ["044"]
---

# A case runs a workflow an event starts

A case's `setup` can start its trial with an event, so the shipped workflow is what is measured.

Why it matters: the lab refuses a workflow with `events`
(`packages/lab/src/env/index.ts:556-558`). agent-qa's ticket workflow starts on `ticket.seen`, and
the phase worth measuring, the plan turn and its review rounds, is inside it. Its author wrote a
second workflow without events that repeats the plan, check and revise loop from the same prompts
and schemas. It can drift from the shipped code, which is what an eval is there to catch.

How a trial runs today: `defineTarget` builds a plain wrapper workflow (`index.ts:198-210`), which
imports the shipped one and calls its `run` on the wrapper's context with only `stage` replaced
(`index.ts:616-620`). The lab starts that wrapper with flags a real event run refuses: `--json`,
`--timeout`, `--cwd`, `--run-root`, `--in` (`packages/engine/src/run-prepare.ts:116-119`,
`:303-312`).

## Two sizes

1. **Small, in the lab only**: `setup` returns `{ event: { name, data } }` instead of `argv`. The
   wrapper checks the name against the workflow's `events` and `starts` and the data against its
   schema, and puts `started` on the context. `stubStages`, `stopAfterStage`, the record and the
   scoring are unaffected. The run is still a plain run, so:
   - `wf.signal` throws, and a wait on an agent's end or a participant's reply is refused;
   - a wait on a later event never parks, and hangs until the workflow's limit;
   - the run id is the lab's, and the workflow's `id(args)` is not called.
   It covers a phase that `stopAfterStage` ends before the first wait.
2. **Full, in the engine**: an event run in the foreground, one attempt, ending at its park with a
   record. `testWorkflow` already behaves this way
   (`packages/engine/src/workflow-testing/index.ts:46-52`). A published command and record change.

The small size does not fit agent-qa as written: both its workflows read the merge request or
ticket from `workflow.runId` (`flow.ts:35`), which under the lab is the trial's id. Either the
wrapper also sets the run id from the workflow's `id(data)`, or this needs the full size.

Evaluating one phase needs no more surface than this: `stubStages` before it, `stopAfterStage`
after it, `trial.mockFetch` and `trial.mock` for what it reads outside a stage. A case does not
reuse a workflow test's scripts, which fake the agent, the one thing a case never fakes.

A second project met this 2026-12-17: evals for a review workflow on 0.4.2 run a wrapper with no
events and cast `wf` to the shipped workflow's type.

## Built, in review

The small size is [pull request 7](https://github.com/romanlv/agentswf/pull/7), 2026-12-04. What
building it settled or found:

- The case names the run id, `event: { runId, name, data, eventId? }`, as a sender does: an event
  run never calls the workflow's `id(...)`. `eventId` is there because workflows name stages by it.
- A review found five places where the lab's copy of an event run differed from the engine's
  (the start event taken through `select`, `wf.signal` made early, `keepAlive` agents, `receive`
  in a stage, a wait after a timer). Each now matches or is refused as the dataset's. The copy is
  the cost of the small size.
- Still open in it: the event's data is checked with TypeBox, and `awf emit` with the contract's
  schema subset, so a case can pass data production refuses. The fix is an import the lab's
  boundary rule forbids inside a trial.

## Open questions

- **Q2.** Allow `@agentswf/contract/schema` in code that runs inside a trial, or have the engine
  serve a checker through `agentswf/workflow`?
- **Q3.** Merge the small size as a stopgap, or go straight to the engine's foreground event run?

- **Q1.** The small size now, with its limits documented and the run id set from `id(data)`, or
  wait for the engine's foreground event run? Proposed: small now.
