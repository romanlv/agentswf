---
title: Unattended runs
type: story
status: todo
priority: P2
epic: agent-config
discovered_in: "factory review run 2619's settler, 2026-11-27, after 8ed1fe2f"
depends_on: []
---

# Unattended runs

A run nobody watches is marked so, and its agents default to a placement that opens no pane.

Why it matters: no setting says "nobody watches these agents". The factory review opened 10 Herdr
TUI panes a pass, unwatched, on a loaded machine (2026-11-27), until its lenses were switched to
`placement: "headless"` by hand. A run-level default placement for unattended runs would have done
it once.

Notes:

- The prompts nobody answers, the other half of this todo until 2026-12-04, are
  built ([[permissions#Nobody asks a human]]): the rule holds whether or not a run is watched.
- A run launched by a wake already knows it (`Launched`,
  `packages/engine/src/login-environment.ts:12-17`), which may be all the mark Q1 needs.
- Related: [[attended-agent]], the opposite case.

## Open questions

- **Q1.** What marks a run as unwatched: a run started by `awf tick` or a service, a headless
  placement, or every run unless an operator attaches?
- **Q2.** Does an unattended run's default placement override a workflow's explicit
  `placement: "tui"`?

Reported 2026-12-09, from a rules library built on awf: a run parks only at a wait with no turn
running, so an event run whose turns last an hour is seldom parked, and its process is what a
crash loses. The rule is deliberate (`site/reference/workflow-api.md`, Parking). It matters here
because a run nobody watches then holds a live process for most of its life; what placement such
a run gets should be chosen knowing that.
