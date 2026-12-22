---
title: A turn's end reaches the workflow for an agent key known only at run time
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "the declarative-compare experiment's rules library, 2026-12-07"
depends_on: []
---

# A turn's end reaches the workflow for an agent key known only at run time

A workflow waits for the end of a turn of an agent whose key it didn't declare ahead of the run.

Why it matters: the end of a turn `agent.start()` began arrives as `{key}:ended`, and every event
is declared in `events` before the run starts. So each agent key a workflow may wait on must be
written out ahead. A library that opens sessions as the work calls for them can't do that:

- The experiment's rules library declares 10,000 `{key}:ended` events for each agent name, and
  10,000 more for each session it may have to replace after one closes. That meets the run's hard
  cap on events and puts tens of thousands of entries in the run's events record.
- Declaring them costs time too: about 7 ms a definition, the library's suites taking 9.5 s with
  10,000 keys against 7.2 s with 999 (reported from awf 0.4.1, not measured again on main).
- A session can't be named for something known only at run time: a finding's id, a test case's id.
- Where it showed: a review by several agents, where after a push each open finding goes back to
  the session that found it; and QA's one tester session for each case.

This changes the published author surface (`events`, `select`, `AgentEnded`), so the choice is
the owner's.

## Options

1. **One `agent:ended` event, the key in its data.** The run log already records a turn's end as
   `agent:ended` (`turn-ended` in `in.jsonl`); the workflow would declare one name and read the
   key. `agent.is(e)` keeps narrowing the result by agent.
2. **Declared patterns**, such as `"lens-*:ended": AgentEnded`. Keeps a name for each agent in the
   types, and adds a pattern syntax to event names.

Either needs a `select` branch that means "any turn end of this run" (1) or "any turn end this
pattern matches" (2).

## Smaller, same area

A closed session is told only by an error's message, `logical agent is closed`
(`packages/engine/src/workflow-runner.ts`, five sites), which the library matches exactly. A typed
error or a field would remove that match. `agentswf/testing` has no way to close a session in a test,
so the library's handling of a closed one is untested; a test needs one to end closed.

## Open questions

- Q1: option 1, option 2, or both?
- Q2: with option 1, does `{key}:ended` stay as a second way, or go (beta, no shim)?
- Q3: does the same hold for `{key}:reply`, a participant's messages, whose keys are declared the
  same way?

Notes: detail is in the experiment's `rules/README.md`, "What the engine would need", first two
points; it was uncommitted in that worktree when this was filed. Reference:
`site/reference/workflow-api.md`, `events` and `agent.start`.
