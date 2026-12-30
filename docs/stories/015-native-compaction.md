---
id: "015"
title: Compact an agent with its harness's own compact command
type: story
status: done
---

# Compact an agent with its harness's own compact command

`agent.compact({ prompt })` runs the harness's own compaction with the workflow's focus, so one agent
can carry a long task across stages as an operator does with `/compact`. To make that useful, a pane
agent takes more than one operation in its pane. A ticket workflow written without this opened seven or
more fresh agents where the operator used two sessions, and its fixer never saw why the implementer
chose what it did. Approved 2026-10-01.

The decisions and rejected designs are [ADR 0007](../adr/0007-compaction-is-the-harness-own.md)
(compaction) and [ADR 0008](../adr/0008-a-pane-agent-continues-in-its-pane.md) (the pane). What each
harness does is measured in [`native-compaction.md`](../findings/native-compaction.md), and the live
check is `tests/compaction.eval.ts`.

## Decisions

Beyond the ADRs:

- **Codex's `compact_prompt` does not carry the focus**: a ChatGPT login ignores it.
- **A compaction past its deadline is waited for, within the cleanup grace, before the agent's next
  turn.** Started late, it could otherwise race that turn for the session. If it does not end, the
  agent is closed.
- **A pane turn left finishing gets Escape after its grace** when it is still working. Stopping only the
  wait let it go on spending.

## Measured

- **codex's app-server and pi's rpc mode exit when stdin closes**, before compacting, so the runner
  holds stdin open until a line answers.
- **A bare `/compact` is not echoed in codex's pane**, so the check looks for the compaction after the
  focus message.
- **claude's `stream-json` is the one headless format that prints the boundary and the summary**, so a
  sandboxed claude needs no file read.
- haiku once refused the sandbox probe's prompt as an injection, on its first turn; the same eval passed
  the same day.

## Left out

- **A sandboxed pane's summary comes back `""`.** claude's and pi's summaries are read from the
  operator's home, and the pane host is not told the agent's own.
- Compaction a harness starts on its own when its context fills: awf neither triggers nor reports it.
- Verified pane release: [`herdr-pane-settlement`](todo/herdr-pane-settlement.md).
