---
title: A release outlasts a frozen event loop
type: story
status: todo
priority: P2
epic: long-runs
discovered_in: "a fixture build's synchronous git checkout, 2026-11-30; 3920d7d7"
depends_on: ["021"]
---

# A release outlasts a frozen event loop

An answered agent's release that comes due while workflow code blocks the event loop is not failed
`cleanup-unresolved` when the loop comes back.

Why it matters: 3920d7d7 gives a result write whose bound fires late another second, so a freeze
no longer redoes an agent that had answered. The release bound has the same fault and not the
fix: a 14–30 s synchronous call past the 60 s grace still closes the run.

Why it was left: the release deadline is one fixed instant checked in five places. The harness's
own timer gives up on the release (`releaseBefore`, `packages/harness/src/session-core.ts`); the
stop it then tries has `stopBy` five seconds later, also past; the engine's bound
(`packages/engine/src/operation-liveness.ts`) is overdue at the same moment; and each adapter's
`finishAnswered` checks the same instant. `scheduleBound` (`packages/engine/src/deadlines.ts`) is
the engine's, which the harness can't import.

To settle:

- Where the helper lives so both can use it: the harness, or the contract as a pure function.
- Whether a deadline handed across the adapter boundary means "this instant" or "this instant, on
  a loop that has run up to it", and so whether `stopBy` is re-armed too.

Notes: the guide tells authors to use async calls, which is the guard until then. Measuring how
long an answered turn takes to end is [[concurrent-agents]] M3.
