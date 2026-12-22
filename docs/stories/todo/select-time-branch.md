---
title: A select's time branch for a time the code already has
type: story
status: todo
priority: P3
epic: authoring
discovered_in: "a rules library built on awf 0.4.1 in the declarative-compare experiment, reported 2026-12-09"
depends_on: []
---

# A select's time branch for a time the code already has

A workflow waits in a `select` until a time it computed, without inventing a name for the branch
at every wait.

Why it matters: `wf.at` is made for a time the run's state holds: a time a branch has returned
isn't returned again by a branch of that name, so a handler that leaves the state alone doesn't
fire on every pass. That is documented and deliberate. A caller that passes a fixed time gets it
once and never again under that name, so the rules library names each branch
`time {attempt}.{n}`. `wf.timer(name, date)` is the fixed-time source, and it too is named and
recorded.

## Open questions

- Q1: leave it, since the rule is written down and the library's use is outside what `wf.at` is
  for; or add a branch that needs no name, due at a given time, recorded nowhere?

Notes: `site/reference/workflow-api.md`, `wf.at`; `rules/library/awf.ts` in the experiment.
