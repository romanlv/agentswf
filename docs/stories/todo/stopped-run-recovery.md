---
title: Going on from a stopped run
type: story
status: todo
priority: P1
epic: long-runs
discovered_in: "implement-ticket flow.ts live runs, 2026-10-02"
depends_on: ["021", "018"]
---

# Going on from a stopped run

A run that stops names each agent's way back in, and can keep its failed agent open so a person
finishes the step and the run continues.

Why it matters: the first live run of implement-ticket stopped after an hour, in the last turn of its
last stage. awf closed the worker's pane, and going on meant finding the worker's native session by
hand, then either talking to it outside the run, so the run never finished, or redoing the ~27m
local half that had passed. A stop is often recoverable by a person in minutes, and the run's
state is worth keeping until they do.

Built since: an attempt's ending carries its stage, its reason and the continue command
(`packages/engine/src/attempt-ending.ts`); `awf run`'s closing block prints them, with a "go on"
row and each kept pane (`attempt-view.ts`); `awf runs {id}` shows the reason, where to look and
how to continue; and `awf open` (story 042) reopens an agent's session.

## What remains

1. **A stop names each agent's way back in.** On any stop, failure or cancel, the closing block
   and `awf runs {id}` name `awf open {ref} {agent}` for each agent whose session can be reopened,
   so a person need not look the agent up.
2. **A debug wait.** With a flag or option (name open), a turn that ends unanswered, blocked or
   failed doesn't close its agent:
   - The pane stays open with the session live. A person can talk to the agent, finish the step,
     and have it submit the result with `wfa result`, or answer it themselves.
   - The run waits on that open turn, and continues when an answer is accepted. It uses the same
     open-turn mechanism [[021-turn-liveness-and-limits]] needs for background work, here answered
     by a person.
   - Bounded by its own deadline, so a forgotten run ends and reports as a stop does.
   - Story 026's `keepPane: "on-failure"` already leaves such a pane open after the run, its
     harness released and its result channel closed. What this adds is the run waiting on it.
   - The progress view shows the run as waiting on a person, with the pane to go to.
   - Designed together with [[attended-agent]], an agent a person talks to while the run drives it.
3. **Continue from a stage**: [[018-workflow-stages|story 018]] built the continue with fresh
   agents (`--id {run} --continue --from-stage {stage}`). Left here: `--skip-stage` and stale-record
   checks (`fresh`), which 018 lists as later. Reopening each agent's native session on a restart,
   rather than opening fresh ones, belongs to the reopen design.

4. **A parked run whose conversation is gone says so.** A long-parked run lost its claude
   conversation (reported 2026-12, not reproduced). awf neither reads nor sets claude's
   `cleanupPeriodDays`, which by claude's documentation sweeps sessions after 30 days
   ([`chat-threads.md`](../../research/chat-threads.md)), and nothing copies a session at park.
   First: `awf runs {id}` warns when a parked run's session file is missing. A copy kept in the run
   waits for a confirmed loss.

## Open questions

- **Q1.** Is the debug wait a run-level flag, a per-turn option, or both? A workflow may want it
  only for its expensive turns.
- **Q2.** Does it share a mechanism with [[attended-agent]]?
- **Q3.** What happens to the run's other agents while it waits: kept, released, or per placement?
  A headless agent has no pane to open; it needs its session resumed in a new pane.
- **Q4.** How the debug wait relates to `--here` (ADR 0010), where the operator's own session is an
  agent and a stop already returns control to them, and to checkpoints (foundation.md §7, §12
  Stage 4), a human admission barrier on purpose where a debug wait is one by accident.

## Related

- [[021-turn-liveness-and-limits]]: the open turn and late answers.
- [[028-run-logs-and-telemetry]]: where a stopped run's state is read (`awf runs {id}`).
- ADR 0010: the calling session as an agent.
