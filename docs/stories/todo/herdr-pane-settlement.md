---
title: Measure and classify Herdr pane settlement
type: story
status: todo
priority: P2
epic: long-runs
discovered_in: "001 post-review live evidence"
depends_on: []
---

# Measure and classify Herdr pane settlement

Make a pane's release provable and a session's identity observed, so an agent can continue in a new
pane, and so a stalled prompt ends with a diagnostic rather than a bare timeout.

Why it matters: claude and codex now have a turn record (`packages/harness/src/turns/`): their
session files say whether the prompt was taken, answered and ended, so delivery and completion are
settled from the record, not from Herdr's lifecycle state. pi and cursor have none
(`turnRecord` in `packages/harness/src/harnesses/pi.ts` and `cursor.ts` says why), so on a stalled
prompt the host still waits out the operation deadline without looking at the pane, and a wedged
or dead agent costs the whole deadline and reports a bare timeout. And no harness can yet prove a
pane's process gone, which is what continuing a session in a new pane, or releasing one agent while
its run stays live, needs.

Background: story 001's Task 4 removed every place an ambiguous Herdr observation decided
something; `agent_prompt_stalled` no longer settles or resends. Story 015 brought continuation back
without release: a TUI agent keeps its pane, and each later operation is prompted into it once the
agent has settled ([ADR 0008](../../adr/0008-a-pane-agent-continues-in-its-pane.md)). Herdr's wait
tracks lifecycle state rather than an individual turn, and that state comes from screen manifests,
so output matching, revision changes and quiet windows are diagnostics, not settlement authority.

## What remains

- **Verified pane release.** A close acknowledgement is not proof the agent process is gone. A first
  attempt followed `pane close` with `pane get` and required the code `pane_not_found` — the code is
  real in Herdr 0.8.2, but with no release grace, no retry, and `herdr()` preferring stderr over the
  stdout envelope, a single warning line wedged the pane permanently and made a fully cleaned run
  report a cleanup failure. It needs a bounded poll, a disposition rather than a throw, and
  consumption only where it authorizes something.
- **A concurrent identity observer.** Session identity should be observed and cached while the
  operation runs, independently of lifecycle state, so that continuation rests on identity plus
  verified release rather than on `idle`. On the accepted-result path the engine releases by
  cancelling, which aborts the prompt command before any identity is read, so an observer is the
  only way this evidence ever exists.
- **Continuation in a new pane**, which depends on both of the above. Continuation in the same
  pane needs neither, and landed in story 015.
- **A read on a stall.** For pi and cursor, a single `agent read --source detection` before a
  stalled prompt's timeout returns would give a diagnostic. `agent_prompt_stalled` and the exact
  short-timeout prompt-observation response stay nonterminal; story 001 classifies only
  `agent_prompt_stalled`, because `timeout` is also what a pre-submission daemon failure returns,
  and separating them needs the full response shape, not the code alone.

Story 001 found two variants of a lost prompt, which need different repairs: the text composed in
the pane but unsent, where one submit keystroke recovers the turn, and the text discarded, where
only a resend helps. Herdr's message reports the status and whether `state_change_seq` moved, but a
host without a turn record cannot act on that until it can tell a non-delivery from a turn that is
simply still quiet.

## Releasing one agent while its run stays live

After [[036-agent-keep-alive|story 036]], an agent with `keepAlive` keeps the whole run live, and
every agent's pane stays with it until the run parks. A run holding an investigator worth keeping
beside an agent that is done keeps both panes for the window. Releasing one agent alone would close
its pane and keep its session, and its next turn would resume the session in a new pane within the
same attempt. Today nothing can:

- the harness refuses a session whose pane closed: switching, forking, compacting and continuing
  each throw "this agent's pane was closed, so its session cannot be …"
  (`packages/harness/src/adapters/herdr.ts`, about lines 1502, 1564, 1697 and 1709);
- ADR 0008 says why: a close acknowledgement doesn't prove the process gone, and a codex session a
  killed process held refused a second writer;
- the only per-agent close, `LogicalAgent.close`, is terminal, and the run's record shows one pane
  per agent per attempt.

It needs verified release, above, as `relaunchAt` settles before it replaces a pane; a release in
the logical agent that is queued with its operations and is not `LogicalAgent.close`; rules for
`keepPane` and the caller agent; and a record of several panes per attempt. Worth building once a
workflow holds a second agent beside a kept one.

## Constraints

Do not add a retry until delivery is provably absent, and do not promote a heuristic to
author-facing semantics without an explicit design decision.

## To measure

Both are left from the screen evidence a non-answered turn keeps (`ops/{key}.{n}/screen.txt`):

- **M1.** Whether Herdr's `agent start` errors ever echo the command they ran. The error is already
  cut to 400 characters (`herdr.ts`, about line 280), but a start command can carry a credential.
- **M2.** A sandboxed TUI agent whose pane is a login shell has its launch line typed in
  (`typeInto`), so a failed start's screen shows that line. Confirm the line carries no credential;
  if it can, a typed start keeps no screen.
