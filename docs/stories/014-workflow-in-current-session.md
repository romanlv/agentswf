---
id: "014"
title: Run a workflow from inside the session you are in
type: story
status: done
---

# Run a workflow from inside the session you are in

`awf run --here`, typed in an agent session in a Herdr pane, starts a workflow that takes that
session over as one of its agents and hands it back at the end, so a scripted procedure can use the
context the session already holds. Every rule for the session is in
[ADR 0010](../adr/0010-the-calling-session-is-an-agent.md), the measurements in
[E8](../../experiments/e8-attach/README.md), and how to use it in
[the guide](../../site/guide/calling-session.md).

## Decisions

- **The command only starts the run**, in a new Herdr tab outside the session's sandbox. Under
  codex's sandbox an engine run in place could reach neither Herdr nor its run root (E8).
- **The run finds the pane by a one-time code the agent replies with**, scanned for across every agent
  pane. `$HERDR_PANE_ID` and Herdr's `agent_session` can both name another pane under codex, whose
  tools run in one shared daemon (E8). No match, or several, is a refusal.
- **The flag is `--here`, the concept "the calling session"**, not "attach": `agents.attach` and
  Herdr's `attach` already mean other things.
- **`--here` loads and prepares the workflow before any tab opens**, so a refusal leaves nothing
  behind. A refused `--session` brings its own tab forward, the one place that says why.
- **One run drives a session at a time**, by a mark per pane.
- **The host interrupts only while its own prompt is outstanding**, so an Esc can't reach the
  operator's turn after a prompt that failed or stalled.
- **The spend window opens at the host's first prompt**, not at the operation's delivery, which comes
  before the host has waited out the operator's turn.
- **awf writes no command files.** One skill, `packages/engine/skills/awf-run`, serves every harness
  that reads skills; a command for one workflow is that skill renamed with the workflow fixed.

Rejected: a blocking `wfa next` the session runs in a loop, bounded by each harness's shell timeout
and stopped at every end of turn; branching the session and driving the copy, which leaves the
operator's pane out of date (forking it became [story 027](027-caller-fork.md)).

## Measured

- Under codex's default `workspace-write` sandbox a command can't connect to any local socket. With
  `sandbox_workspace_write.network_access` it can (E8), which is the fix `--here` names.
- `herdr agent prompt` can exit 0 having delivered nothing (E7).
- Interrupt markers are readable for claude, codex and pi, not for cursor (E8's follow-up).
- Live: claude and pi ran a workflow end to end from a pane; codex in its default sandbox was
  refused, naming `network_access`.

## Left out

- Sessions outside Herdr: desktop apps, IDEs, plain terminals. Each needs another way in, such as
  claude's Stop hook, pi's extension API or codex hooks.
- An operator typing into the pane mid-step, and pi and cursor under their own sandboxes: not
  measured.
- A second Ctrl-C stops awf at once, without the hand-back. Accepted.
