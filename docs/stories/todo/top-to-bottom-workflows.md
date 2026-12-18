---
title: An event workflow is written top to bottom
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "the experiment behind story 048, 2026-12-15"
depends_on: []
---

# An event workflow is written top to bottom

A workflow that lives on events is written in the order its work happens, and a small runtime calls it
again from the top after each event.

Why it matters: as a loop over events, the order of the work is spread over flags that have to be kept in
step. The operator found the loop hard to read, and took the other over it (2026-12-15).

How it went, in the experiment behind [[048-agent-definitions]], since removed: a stage done with the same inputs
gives the value it had, and the first that isn't done ends the call until the next event. A push changes an
input, so what depends on it is done again, and an agent's turn the call no longer reaches is cancelled.
`planned`, `reported`, `broken` and the other flags went. The runtime was 240 lines.

## Open questions

- Q1: is it awf's, a library over it, or an example to copy? awf's own `wf.stage` is done once for its name
  and is recorded; this one compares inputs, and keeps its own state in a file beside awf's records.
- Q2: **a lint rule for a stage's inputs**, the operator's idea. Work that uses something it wasn't given
  isn't done again when that changes, and nothing says so. `react-hooks/exhaustive-deps` refuses the same
  mistake in React's `useEffect`. Can Biome, which this repository uses, see where a variable comes from,
  or does it take ESLint?

Notes: [[workflow-state]], [[repeating-stages]] and [[runtime-agent-keys]] are the engine's side of what
this had to work around. [[reconciled-runs]] was set aside for asking too much of an author; this asks
less, and should be held against its hazards.
