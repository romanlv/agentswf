---
id: "018"
title: Run a workflow as named stages, and continue it from one
type: story
status: done
---

# Run a workflow as named stages, and continue it from one

A run got an id and numbered attempts, a workflow got `wf.stage` and `wf.stop`, and a continue
reuses the stages that succeeded and runs the rest. Before it, a stopped run could go on only
because the workflow kept its own record.

- The decision and what it rules out: [ADR 0011](../adr/0011-a-run-continues-from-its-stages.md),
  whose storage [ADR 0014](../adr/0014-a-run-settles-its-facts-as-lines.md) changed (story 041).
- The model: [[runs-and-stages]]. How a user sees it:
  [`site/guide/durability.md`](../../site/guide/durability.md).
- A workflow with `events` follows other rules for stages: [[034-event-driven-runs]], "Stages by
  content".

## Decisions

- **awf gives `stage` and `stop`; wrappers stay in the workflow.** The prototype's `ask` and `md`
  are boilerplate an author copies and changes, not awf's API.
- **`--from-stage` without `--continue` starts a new run at that stage**, with the earlier stages'
  values from `--values`. The case was running only qa for a ticket built by hand. The one driving
  it is an agent, so nothing is interactive: the attempt stops, says what it `needs`, and is rerun.
- **One stop names every missing value** (the owner, 2026-10-05), so they can be given at once.
  Stages are only found as the run reaches them, so the attempt looks on past a missing value with
  a stand-in its schema accepts.
- **A given value is recorded as succeeded with `provided: true`**, not as an outcome of its own. A
  stage with no `result` needs no entry in the file.
- **Every stage before the start point needs a value**, even one the start stage never reads. A
  workflow whose later stages read a few plain fields is cheaper to start midway.
- **Sandbox folders sit outside the project**, in `~/.awf/sandboxes`. On macOS, srt emits a deny
  nested in an allowed path after the allow, so hiding `.awf/runs` would hide a sandbox folder under
  it too. Linux's tmpfs-and-rebind doesn't have this problem.
- **A stop the workflow catches fails the attempt**, and every later stage throws it again.
  Otherwise a later stage became the start point.

## Accepted limits

- A sandbox that reads a folder of projects reaches the other projects' `.awf/runs`, as it reaches
  their source.
- On a case-sensitive filesystem, two ids that differ only in case and are claimed at the same
  instant can both succeed.
- A continue compares `--sandbox` with the recorded one by JSON text, so key order counts. Leaving
  the flag out avoids it.
- `--timeout` isn't repeated in the command that goes on; each attempt takes its own deadline.

## Left out

- `--skip-stage`, `--to-stage`, `--only-stage`, `fresh` and fork: [[runs-and-stages]], "Later".
- Reopening agents' sessions on a continue, and a debug wait: [[stopped-run-recovery]].
- Stage budgets: [[live-spend-limits]].
- Not run: the private implement-ticket workflow on awf's own stages, continued live or started at a
  stage by an agent.
