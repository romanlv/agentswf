---
title: The report shows what each agent in a trial answered
type: story
status: todo
priority: P2
epic: loop
discovered_in: "evals for a review workflow on agentswf 0.4.2, reported 2026-12-17"
depends_on: []
---

# The report shows what each agent in a trial answered

`awf-lab report` shows, for a trial, each agent operation's answer, or names where it is.

Why it matters: a trial's score says the run failed, not which agent inside it decided what. To
see one agent's answer the review eval's authors read
`~/.awf/lab/{id}/awf-runs/lab-trial-*/{trial}/ops/*/result.json` by hand.

A trial is already named by its workflow run's id, so the smallest step is the report printing a
trial's run folder, and `awf` reading it from there. A flag such as `--ops` printing each answer
is a new option on a published command.

## Open questions

- Q1: the run folder's path in a trial's report, a `--ops` flag that prints each operation's
  result, or both?

Notes: `packages/lab/src/lab/` report; the engine's `ops/{id}/result.json`.
