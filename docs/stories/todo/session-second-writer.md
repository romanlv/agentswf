---
title: Never resume a session something may still be writing
type: story
status: todo
priority: P1
epic: long-runs
discovered_in: "the agents.reopen design, 2026-11-27; read from the code again 2026-12-30"
depends_on: []
---

# Never resume a session something may still be writing

An event run resumes an agent's latest recorded session (`keptSessionsOf` in `workflow-runner.ts`) in
two cases where its old harness process may still be running.

Why it matters: two processes then write one session. ADR 0008 rules that out, and codex refused
the second writer when it was measured.

- **A crash, two attempts on.** Only the attempt straight after a crash starts its agents anew
  (`resumeSessions` in `operator-cli.ts`). Attempt 1 crashes with `lens` open, attempt 2 never opens
  `lens` and parks, and attempt 3 resumes the crashed attempt's session. Likely fix: resume only a line
  written by an attempt that ended.
- **A kept pane.** `awf run --keep-panes` leaves an agent's pane and its harness running, the
  operator's from then on, and nothing records it. The next attempt resumes the same session.

Notes: read from the code, not reproduced. The second needs a decision: under `--keep-panes always`,
not resuming means every later attempt's agents start fresh. A workflow sees a fresh start as
`agent.fresh`.
