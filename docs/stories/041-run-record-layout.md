---
id: "041"
title: "A run's records, one home per fact"
type: story
status: done
---

# A run's records, one home per fact

A run's folder, `.awf/runs/{workflow}/{id}/`, got one home per fact, chosen by who writes it and who
relies on it. Before, the layout had grown a story at a time: a step's answer had three stores, a
continue read the best-effort log, sessions were recorded four ways, decisions were overwritten each
attempt, and the return value lived only in `output.json`. Accepted 2026-11-05.

The layout is [[run-record]], the decision
[[0014-a-run-settles-its-facts-as-lines|ADR 0014]], what a reader sees
[`data.md`](../../site/reference/data.md).

## Decisions

- **No compatibility.** agents.wf is in evaluation, so a better shape replaces the shipped one. A run
  without `format: 1` is listed `unreadable`. `awf tick` names such runs in one line and still exits
  0, or an old event run would fail every tick. `scripts/migrate-runs.ts`, not part of awf, moves
  old runs to format 1.
- **A continue reuses a stage only when its latest line succeeded.** A stage that succeeded, then
  failed after a redo, runs again.
- **`redo` marks the stage an attempt started at**, on a plain run's own start point as on
  `--from-stage`. Without it: b's failure is caught, c succeeds, d fails; a continue starts at b and
  dies in c; the next one would reuse attempt 1's c.
- **A crash inside a `--from-stage` stage writes no line**, so a plain run's next continue starts there
  again and says so. It has no `--values`: the attempt file doesn't keep them. An event run's wakes
  carry no flag, so there the redo is lost.
- **A claim waits for the previous attempt's process in every run**, except an attempt of this same
  process, which would wait for itself. An in-process attempt still closing its agents can therefore
  overlap a continue in the same process.
- **An operation's id is drawn synchronously**, `op.json` written with it. An `await` there let a
  run's close miss an operation that had not yet registered its cancellation.
- **Agents and decisions share one set of keys**, each a name without a colon, as `{key}.{n}` is a
  folder. A test's turn names stay `{agent}#{n}`: they count nudges and not compactions, and an
  operation's `n` the other way round.
- **An attempt file is a claimed attempt or a failed launch.** Only `stuck`, the next number and
  `awf runs`' list read failed launches; everything else reads the attempts that claimed, so a failed
  launch never hides the attempt before it.
- **A launch given up on gets `SIGKILL` alone.** `awf run` takes a `SIGTERM` as a cancel, which ends
  an event run for good.
- **Sessions are read again after the agents close.** One that moved at close, or that the agent
  reported after its last turn, was otherwise never recorded, and a continue resumed an older one. A
  failed session write is tried again when the session is next seen.
- **Spend is settled by the next attempt as it starts, not in its claim**: the session reader is the
  runtime's, which isn't installed when the claim runs. An agent's records count from its first
  operation, which keeps a fork's copied rows out, and a request belongs to the first agent to log it.
  A calling session's spend is written unknown, as nothing on record bounds the run's turns on it.
- **Two waits in parallel branches** share one chain for reading, taking and writing, so they can't
  take one event; a nudge wakes every idle wait.
- **`awf logs` shows a session line in text** only for a fork's session or one an agent moved to.
  `--json` has every session's first line.

## Measured

- **Q5. Plain `fsync` for `run.jsonl` on macOS, not `F_FULLFSYNC`.** Bun 1.4.0's `sync()` is a plain
  `fsync` there, and neither Bun nor node exposes `F_FULLFSYNC`; `bun:ffi`'s `fcntl(fd, 51)` does. On
  darwin arm64, 100 appends of a 100-byte line took 0.02–0.06 ms a line plain and 3.9 ms with
  `F_FULLFSYNC`. A plain `fsync` reaches the drive's cache, so a power loss or kernel panic can lose
  the last moments' lines, a settled stage included; a process crash loses nothing. Closing that
  costs about 4 ms a line and brings `bun:ffi`, marked experimental, into the engine. Linux's `fsync`
  already reaches the disk.
- **Live, 2026-11-05:** one event run each on codex, pi and cursor headless and claude in its TUI, about
  $0.25. Each parked on a timer and a race, was woken by `awf tick`, answered on the same session, and
  reran one stage with `--from-stage`.

## Left out

- **M1.** The cost of syncing every line on a run with hundreds of waits. If it shows, the fallback is
  to sync only before a step returns to code that acts outside the run.
- **M2.** `awf runs` over 1,000 runs, its cost priced from each `spend.json`. If it is slow, a cache
  beside the attempt file, marked as one.
- **A line no reader can parse.** A process thought killed that finishes a short write after a claim cut
  its start leaves a complete line that isn't JSON. The run is then unreadable until the line is
  removed by hand; telling it from corruption would be a guess.
- **A metered operation the next attempt settles** has no reported cost, since its harness reports one only
  as a turn ends. The run's figures treat it as unknown.
- **Two stages shown wrong after a redo**, neither run wrong: one dropped from the code before the redo
  stage stays listed; one first run before the redo stage, in an attempt that reused it, is left out.
- **State**: `run.jsonl` has the `state` field, and nothing writes it yet ([[052-workflow-state]]).
- **`returns` and the first-wait rule** stay as story 037 built them.
- **A flaky test**, "a nudged operation is timed from first delivery through natural answer release":
  2 failures in 120 runs of `workflow-runner.test.ts`. The test assumes two clock reads fall in the
  same millisecond.
