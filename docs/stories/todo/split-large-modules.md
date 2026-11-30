---
title: Split the large modules, and keep them split
type: story
status: todo
priority: P2
epic: codebase
discovered_in: "codebase review, 2026-10-01"
depends_on: []
---

# Split the large modules, and keep them split

Source files keep growing past 800 lines along seams a review found, and nothing stops the next
one; plan the splits, then add a check and an AGENTS.md rule that hold the line, if the owner
wants one.

Why it matters: an agent reading `workflow-runner.ts` to change one turn helper loads 5,000 lines of
unrelated code, and two sessions editing the same big file on a shared main collide. The seams below
are clear, but a split is a move of half a package: done ad hoc, mid-story, it fights every
concurrent branch and blurs what a module owns. So it needs a plan first, and a check after, or the
files grow back.

Notes:

- The largest, by `wc -l` on 2026-11-29, with the seams the 2026-10-01 review found:
  - `packages/engine/src/workflow-runner.ts` (5,136; 1,983 on 2026-10-01): `LogicalAgent` and its
    turn helpers (`HeldTurn`, `TurnAttempt`, `observe*`, `releaseTurn`, `reconcile`,
    `operationPrompt`) → `logical-agent.ts`; `ExecutionScope`, `runParallel`, `executeParallel` →
    `parallel.ts`; `resolveExecution`, `storedPlacement`, `constrainExistingExecution`,
    `resolveAlias`, `assertCompatibleAgent` → `runtime-selection.ts`. `scopes` and
    `CLEANUP_GRACE_MILLISECONDS` become shared. `LogicalAgent.run` and `compact` repeat about 40
    lines of admission (closed and scope checks, idempotent replay, queueing, progress, tracking)
    that one helper could hold.
  - `packages/harness/src/adapters/herdr.ts` (2,129; 1,141 then): `createHerdrCommands` with
    `startAgent`, `adoptAgent`, `typeInto` → `herdr-commands.ts`; `compactInPane` and
    `paneOutcome` beside them.
  - `packages/engine/src/operator-cli.ts` (989): split once to 558, into `here.ts` and
    `run-command.ts`, and grown back.
  - The rest of the non-test source over 800: `engine/src/messaging/messaging.ts` (1,699),
    `contract/src/records.ts` (1,631), `engine/src/workflow-testing/run-test.ts` (1,142),
    `engine/src/workflow-testing/host.ts` (939), `contract/src/wire.ts` (876),
    `engine/src/logs-command.ts` (871), `engine/src/runs.ts` (868), `sandbox/src/docker/index.ts`
    (867: the protected-path guard, `boxHerdr` and the relay, `dockerClient`),
    `lab/src/lab/loop.ts` (859), `lab/src/lab/run-command.ts` (853), `lab/src/lab/report.ts` (838).
  - Done: lab's `cli.ts` is split into a file per command, and `execute.ts` is gone.
- Related duplication to settle in the same pass, not separately: the active-operation pattern,
  which `activeOperation` in `session-core.ts` now holds for `herdr.ts` and `herdr-caller.ts`
  while `direct-process.ts` still writes its own; "spawn in its own group, time out, kill the group,
  drain" written four times (`harness/command.ts`, docker's client, the conformance helper, the srt
  probe).
- Plan before moving: what each new module owns and exports, in the terms of
  [[foundation]]; whether a seam is a new boundary for `scripts/check-boundaries.ts` or only a file;
  and an order that lands one file per commit, on a quiet main, with `bun test` green between.
- The check, once split: a file-size limit in `bun run check`. Biome has no per-file line rule, so
  it is a few lines in `scripts/check-boundaries.ts` or a script beside it: non-test source over
  {n} lines fails, with a short allowlist that says why each entry is there. Tests and evals are
  exempt, or have their own, higher limit.
- The rule, for AGENTS.md "Working here": a module owns one thing; when a change takes a file past
  the limit, split along its seam in its own commit before the change, not after.
- Decide {n}, and whether to have a limit at all: that and the plan are the owner's call. An 800
  limit would need an allowlist of about 14 files today, the list above.
