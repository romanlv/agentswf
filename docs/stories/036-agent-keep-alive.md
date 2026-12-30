---
id: "036"
title: "An agent stays live after its turn, and compacts before the run parks"
type: story
status: done
---

# An agent stays live after its turn, and compacts before the run parks

An agent opened with `keepAlive: { window?, onTimeout? }` keeps an event run live for a window after
its turns, so a message then is a warm turn in the same pane. When the window passes, `onTimeout` can
compact it while the cache is warm. Without it, a conversation of five messages with the Datadog
watcher was five panes and five resumes, each past the cache's hour reading the whole context again.
The decision is [ADR 0012](../adr/0012-a-kept-session-and-its-window.md).

## Decisions

- **The default window is an hour**, claude's cache life on a subscription. A cold resume costs about
  13 times a warm one ([`resume-after-hours.md`](../findings/resume-after-hours.md), H3).
- **The handler runs at a wait, awaited by it, one at a time**, and the mailbox is read again before
  each: an event is taken first. Run beside the wait, it would race the code's next operations on the
  same agent. It needs no rules of its own, since the code's already hold in the wait's scope.
- **A handler, not a fixed `compact: { prompt }`**: the focus is written from the state as it is then,
  and the handler can skip compacting or run a wrap-up turn. Not an `{key}:idle` event either: one a
  crash left in the mailbox would reach an agent that can't compact before its first turn.
- **The wait asks for the open window before the due handler.** Asked the other way, a window ending in
  between parked the run with its handler owed.
- **The window is not part of "idle"**: a wait that isn't idle reads the mailbox every second.
- **A run in a window says when it ends** (Q3): "live until {time}" in its own output. Nothing was
  recorded for it at first; now an `agent-warm` line is, and `awf runs` shows the window's end.
- **In a test a window with none given lasts 100 ms**, or the default hour stalls it. A scripted
  event's `after: "{agent}#{n}"` is sent only once the run waits live, not at the turn's end, where a
  run without a window would take it too.

Rejected: compacting after every turn, which pays for one per message; compacting at the wake, which
reads the whole context cold.

## Measured

Live on 2026-10-28, `claude-haiku-5-5` in a pane with a 90 s window:

- **M3.** A note 25 s after the first turn was answered in 3 s, in the same attempt and pane, reading
  50,488 tokens from the cache and writing 550.
- At the window's end `onTimeout` compacted the session from 51,736 tokens to 11,541, and the run
  parked 7 s later. The next note woke it on the same session, which still knew all three notes.

## Left out

- The watcher's case run in Slack was not run; it was left to the operator. With it stay **M1**, the
  size of a real investigator before and after compaction, and **M2**, a compaction at the window's end
  against one after the cache expired.
- On an agent whose session isn't kept, with skills or a sandbox, compacting in the handler buys
  nothing: the next wake starts it afresh. On a headless agent the window saves only the wake.
- Two kept agents whose handlers message each other can keep a run live.
- Releasing one agent while its run stays live: [[herdr-pane-settlement]].
- Compacting past a size: [[context-size]].
- A limit on live runs: twenty cases woken at once are twenty live windows.
