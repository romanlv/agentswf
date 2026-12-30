# One workflow, several styles

How Temporal, Inngest, Restate, Effect, LangGraph and Mastra write a long process, and why awf took the
style it has. Checked 2026-10-06 to 2026-10-24 against current docs, before
[[034-event-driven-runs|story 034]] and [[037-workflow-timers|story 037]] were built. How a workflow
waits today is in the site's [events](../../site/guide/events.md) and
[timers](../../site/guide/timers.md) guides.

The test process was feature delivery for one ticket: plan, a person's approval with reminders,
implement, a checklist arriving in any order, release, a follow-up 14 days later.

**What awf took:** Inngest's model, rerun from the top and match by name, so that fixed code applies to a
run in flight; from Restate, a value sent before the run waits for it is kept; no server, since a parked
run is woken by an event or `awf tick`.

## 1. Temporal: deterministic replay

- The worker replays the whole function from its event history, and a sandbox enforces determinism.
- A signal sent early is buffered.
- Changed code must produce the same commands as the history, or it fails; changes go behind
  `patched()`.
- An hours-long agent turn is an activity with a heartbeat, or completed by a task token.
- It costs a cluster, workers and the determinism discipline.

## 2. Inngest: steps memoized by id

- The function is called again from the top, and a step that ran returns its result by id. New code runs
  against old runs.
- **An event sent before the wait starts is missed.**
- A step runs inside one request, so an hours-long turn needs a long-running host.
- There is no query into a running function.

## 3. Restate: a journal and durable promises

- Awaiting a timer or promise suspends the handler, and the server re-invokes it and replays the journal.
- A named promise keeps a value resolved before anyone awaits it.
- An invocation stays on the code it started with, so a fix doesn't reach it. That is the opposite of what
  a continue is for.
- A failing `ctx.run` is retried (70 attempts by default) and then paused, which held a PR's later events
  behind one merge conflict until someone resumed it by hand.

## 5. awf proposed: suspension and a scheduled tick

This sketch had `workflow.promise`, `awf resolve` and a `race` over promises. They were not built: story
034's declared events and `select` cover them. What it settled still holds:

- Effects outside a stage run again on every attempt.
- Names are the identity, so renaming a stage or timer under a live run is the versioning question.
- A value nobody awaits yet is kept.
- The working tree moves while a run is parked. Recorded results stay true; the next stage may need the
  commit it started from.

## Effect

Read at effect 4.0.6 (`effect/workflow`, marked unstable). `Effect<Done, Abandoned, …>` puts how a process
can end and what it needs in the type. **Not the author surface:** `function*` and `yield*` at every line,
a missing `yield*` that type-checks and does nothing, and a published type tied to someone else's majors.
Smithers, built on it, ended with a static plan ([[landscape]]).

Worth borrowing, not built: a retry or reminder policy as a value (`Schedule.spaced("2 days")`, taken 3 times)
in place of a loop of names; an idempotency key per side effect, from the run, stage and attempt.

## Loops, the inbox and the core

- **Everything that wakes a run is a message in its inbox:** events, replies, timers, schedules.
- **Core is what only the engine can guarantee.** A wait on several things must be one engine call that
  takes exactly what it returns: two live waits could each consume a message, and the loser's is lost.
- `workflow.again(state)`, a new round with a state (Temporal's `continueAsNew`), was not built. Story
  034's Q9 settled that a wake doesn't replay the loop.
- `awf signal` became `awf emit`.

## Event-driven automations: four styles and two graph frameworks

Eight automations were each written in four styles, by one agent per style, and scored by a fifth: a
Datadog case, a PR shepherd, feature delivery, review on request, a weekly digest, ticket intake, a flaky
test watcher, and implement-and-review as the control.

| | A. A script | B. An object per key | C. An event starts a function | D. Restate plus awf |
| --- | ---: | ---: | ---: | ---: |
| Relative | Temporal | Restate objects, actors | Inngest, with an inbox | Restate |
| Non-blank lines, all 8 cases | 367 | 495 | **350** | 391 |
| PR shepherd alone | 57 | 84 | **37** | 78 |
| Cases readable in one pass | 4 | 3 | **7** | 5 |
| Bugs the style invites | 2 | 3 | 2 | 2 |
| Bugs from the recovery model | 3 | 2 | 2 | 3 |

- **A, B and D share a lost update.** State changes while a turn is outstanding, and a write after the
  turn overwrites it: CI passes during a fix, the code resets it to pending, and an approved PR never
  merges. C doesn't have it, since events wait in the inbox until the code takes them.
- **C's own gaps came from awaiting every turn:** an occurrence during a turn wasn't recorded until it
  ended, and "noise" couldn't cancel it. Turns that aren't awaited, whose end arrives as an event, close
  that.
- **B** spreads a sequence over handlers and a hand-kept `phase`: feature delivery took 9 handlers.
- **D** needs four long-running processes.

awf took C with turns that aren't awaited. Its principle: code handles most events, and an agent gets a
turn only when judgement is needed.

**LangGraph and Mastra** can't be resumed while a node runs, so events that arrive during a turn need an
inbox outside the framework, and the flow is spread over edges and routers. Three ideas from them are in
[`ideas.md`](../design/ideas.md).

**Reducers per event** make the folding of events into state pure and testable. Parked 2026-10-24 until a
workflow needs them: `reset` is a second place where state changes, and handing a batch to a turn, and
back on failure, read worse than plain variables.

### To decide

All decided in story 034:

- `receive` returns every event not yet acknowledged, and `select` hands them over one at a time (its Q1).
- A turn needn't be awaited (Q2).
- Names in a long loop aren't a problem: a wake doesn't replay the loop, a wait keeps one name, and stages
  are named by content (Q9).
