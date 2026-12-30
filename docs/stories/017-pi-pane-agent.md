---
id: "017"
title: Run pi in a Herdr pane, as claude and codex run
type: story
status: done
---

# Run pi in a Herdr pane, as claude and codex run

pi opens in a Herdr pane, continues there across operations, compacts with the workflow's focus and has
its usage read, on the host and in srt and docker sandboxes. Nothing in pi stood in the way: awf only
knew claude's and codex's startup screens. Approved 2026-10-01. The code is in
`packages/harness/src/harnesses/pi.ts`.

## Decisions

- **The screen confirms pi's compaction, not its session file.** A sandboxed pane's session file is in
  the agent's own home, which the pane host is not told. The screen works in every placement.
- **A compaction counts when the `Compacted from N tokens` line changes, not when there are more of
  them.** See below: the count stays at one.
- **A compaction still running when its wait ends is interrupted with Escape.**
- **The focus is sent as one line**, since pi's `/compact` takes the rest of its line.

## Measured

2026-10-01, pi 0.87.1 and Herdr 0.9.1.

- pi starts ready in a pane, with no trust or update screen, and Herdr names its session by file path. A
  later pi that adds a startup screen would show as a start that never becomes ready.
- `/compact {focus}` clears the chat and redraws one `Compacted from N tokens` line, so a second
  compaction in the same pane still shows one: `31,282`, then `31,415`. pi refuses to compact twice in a
  row, so N does not repeat.
- A refusal prints `Error: Compaction failed: …` or `Error: Compaction cancelled`, and stays on screen.
- Herdr reports pi idle while it compacts, and its prompt wait answers `agent_prompt_stalled` on the
  slash command. Reading the screen once reported a real compaction as failed, so it is polled.
- A turn split at the cut is summarized without the focus
  ([C6](../findings/native-compaction.md)). That is pi's behaviour, not the pane's.

## Left out

- A sandboxed pane's compaction summary is `""`, as claude's is ([story 015](015-native-compaction.md)).
