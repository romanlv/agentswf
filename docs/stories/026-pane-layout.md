---
id: "026"
title: A workflow says where each pane agent appears, and which panes stay
type: story
status: done
priority: P2
epic: observability
---

# A workflow says where each pane agent appears, and which panes stay

A workflow can put an agent's pane in a tab or beside another agent's, and a pane can outlive its
agent. The rules, their reasons and the rejected shapes are in
[`pane-layout.md`](../design/pane-layout.md). Since [story 039](039-one-way-author-api.md) the
workflow says only which agents share a tab (`pane`); the workspace and whether panes stay are the
operator's, `awf run --workspace` and `--keep-panes`.

## Decisions

- **A tab in a shared workspace is `{tab} · {run id}`**: a run's own label fills Herdr's 32 characters
  and would lose the tab.
- **`"origin"` is resolved at its first use**, not as the run starts, so a run that never uses it never
  asks Herdr.
- **A harness being kept has 3 s to settle after an interrupt**, inside the run's 5 s close grace; one
  that doesn't is closed. A second Escape is never sent: it opens codex's history.
- **A pane that won't close stays its agent's**, so a harness is never left in a pane nothing tracks.
- **A listing that can't be read closes nothing**, and a pane recorded without its terminal id is never
  closed by the sweep.

## Measured

Live on 2026-10-06, Herdr 0.9.1, codex panes: a lead and two reviewers shared one tab in the
operator's workspace, and the lead's pane was kept. A run started detached (parent pid 1) failed the
ancestor check and fell back to the run's workspace. A run killed with SIGKILL left three panes in the
operator's workspace, and the next run's start closed them.

## Left out

- Not run live: an `awf-…` session a layout names being started, and a named workspace.
- The design's M1 and M2, and M3 under codex's shell, are unmeasured.
- `awf run` prints the run session's `agents` line even when every pane goes elsewhere.
- The sweep closes a dead run's panes outside the run session without saying so.
