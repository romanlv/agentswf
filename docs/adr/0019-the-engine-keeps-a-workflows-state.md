# 0019 — The engine keeps an event workflow's state

**Decided:** 2026-12-31, in [[052-workflow-state|story 052]].
**Replaces:** [[034-event-driven-runs|story 034]]'s Q9, that a workflow's state lives in its own files, and
the part of [[041-run-record-layout|story 041]]'s record that nothing wrote.

## What was decided

- **`wf.state` is saved in `run.jsonl`,** each change as the whole value of what changed. A workflow may
  still keep files; awf doesn't know them.
- **A change made while handling an event is saved in the line that records the event handled:** the
  `wait` line, whose `state` field 041 reserved, or a line of the new kind `state`, which
  `wf.commitState()` writes with `acks`. A change made with no event in hand is a `state` line at once.
- **The `stage` line loses its `state` field,** which was never written. State isn't saved with a
  stage: a stage in a handler would then save half of what the handler changes.

## Why

A file and awf's record are two writes. A crash between them leaves the state ahead of the event, which
comes again and is applied twice. One line can't be cut in two.

## What it costs

- An awf older than the `state` kind refuses a run that has one, as it refuses any kind it doesn't know.
- State and the outside world are still two things: a stage's name keeps what was done outside from
  being done again when state goes back.
- Each save writes the whole value, so a run that saves a large state often has a large record: 500
  saves of a real ledger, 62 KB as a line, make 31 MB, read in about 30 ms.
