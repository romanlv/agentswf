---
title: Resume only a session that exists and nothing else is writing
type: story
status: todo
priority: P1
epic: long-runs
discovered_in: "the agents.reopen design, 2026-11-27, and the review of agent.fresh, 2026-12-30"
depends_on: []
---

# Resume only a session that exists and nothing else is writing

An event run resumes an agent's latest `session` line, whatever became of that session
(`keptSessionsOf` in `workflow-runner.ts`). Three cases go wrong.

Why it matters: in the first, `agent.fresh` is false for an agent that remembers nothing. In the
others two processes can write one session, which ADR 0008 rules out: codex refused the second
writer when it was measured.

- **A session that was never made.** claude and pi are given their session's id at launch, and the
  line is written then. If the process exits before it makes the session, the next attempt resumes that
  id, without the agent's instructions. By the comments in `direct-process.ts`, pi then starts an empty
  session without a word; claude is expected to fail the turn. Within an attempt `direct-process.ts`
  already drops such an id. Reproduced with a stubbed process, not with the real harnesses.
- **A crash, two attempts on.** Only the attempt straight after a crash starts its agents anew
  (`resumeSessions` in `operator-cli.ts`). Attempt 1 crashes with `lens` open, attempt 2 never opens
  `lens` and parks, and attempt 3 resumes the crashed attempt's session. Attempt 2 stops what the crash left
  running (`stop-crashed.ts`), so a second writer is only a harness process that escaped it. Likely fix: resume
  only a line written by an attempt that ended. Read from the code.
- **A kept pane.** `awf run --keep-panes` leaves an agent's pane and its harness running, the
  operator's from then on. The `session` line doesn't say so, and the next attempt resumes the same
  session. Read from the code.

To decide: how `run.jsonl` says a session was never made, or was handed over, which is a change to a
record's format; and whether, under `--keep-panes always`, every later attempt's agents start fresh.
