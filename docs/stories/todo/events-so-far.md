---
title: A workflow reads the events that have arrived, without waiting
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "a rules library built on awf 0.4.1 in the declarative-compare experiment, reported 2026-12-09"
depends_on: []
---

# A workflow reads the events that have arrived, without waiting

A workflow asks for the events that have arrived for its run so far and gets them at once, none
being a valid answer.

Why it matters: a workflow learns of an event only at a wait. Code that must not stop, such as a
loop of its own steps, takes what has arrived with a `select` whose time branch is already due,
and can do that only between its steps. During one slow call outside awf (a 30-minute install in
a QA workflow) it sees nothing: an event telling it to stop, or that the ticket changed, waits
for the call to end.

This would be a new call on the published author surface, so the choice is the owner's.

## Open questions

- Q1: is this wanted, or is the answer that slow work belongs in a stage or a turn the workflow
  waits on beside its events, in one `select`?
- Q2: if wanted, does reading an event acknowledge it, as a wait's taking it does?

Notes: the library's workaround is `wait` in the experiment's `rules/library/awf.ts`. Related:
[[mid-turn-messages]], which is the same need for an agent's turn.
