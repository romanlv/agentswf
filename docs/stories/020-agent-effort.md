---
id: "020"
title: An agent runs at the effort and model its workflow sets, and switches them mid-run
type: story
status: done
priority: P0
epic: agent-config
---

# An agent runs at the effort and model its workflow sets, and switches them mid-run

A workflow opens an agent at a reasoning effort, as at a model, and `agent.set({ model?, effort? })`
switches either later in the same session. Every operation records the settings it ran at. Built
because awf neither set nor recorded effort: story 008's judges, and the first live loop's contained
codex at `low`, ran at efforts nobody chose. What each harness does is measured in
[`agent-effort.md`](../findings/agent-effort.md), whose M1–M6 are this story's.

## Decisions

- **Q1. An alias may carry an effort, as a default** the workflow's own replaces. Refusing a different
  one, as a different `model` is refused, would protect nothing: `set` can change it straight after.
- **Q2. An agent that names none gets its harness's default**, and the record has no `effort`.
  Installed aliases name none.
- **Q3. One operation, `set`, switches effort and model.** Effort on each turn was rejected: a second
  mechanism, and in a pane a switch and a switch back every time. It could come later as a shorthand.
- **Q4. It is called `set`**, over `configure` (sounds like setup before the start), `switchTo` (odd
  for a later permission mode) and `use` (says little).
- **Q5. A lab variant's identity does not change with effort.** The researcher versions it as any
  other change.
- **Q6. A pane's `set` relaunches the harness on its session.** Claude's typed `/effort` and `/model`
  save to the operator's settings as their default, and codex's `/model` is a picker. The relaunch
  keeps the context and saves nothing; it costs a few seconds and replaces the agent's pane.
- **Levels are the harness's own words.** An awf scale mapped per harness would not line up, and the
  record would say what was asked, not what ran. An unlisted level is refused before anything starts.
- **Effort is not part of the model string**: spend by model would split one model in two. Cursor is
  the exception, its effort being in its model id or a parameter whose key differs per model.
- **A pane `set` that fails or times out closes the agent**: nobody knows its settings any more.
- **`CLAUDE_CODE_EFFORT_LEVEL` is withheld** from agents, since it beats `--effort` (M4).
- **`set` on the calling session is refused**: the operator chose its settings.
- **A pane is relaunched only once its session file is written**, as a fork waits, or the last turn is
  lost.

A model switch has a cost awf does not refuse: the new model has no cache for the session, and its
context window may be smaller than the session already is.

## Measured

- Live on claude, codex and pi, in a pane and headless: the harness's own log agreed with the record
  after each switch.
- **M3.** Running a cursor agent on another model rewrites the operator's `~/.cursor/cli-config.json`,
  so no eval does it, and cursor's pane `set` is absent.

## Left out

- A sandboxed agent at an effort was not checked live.
- `maxEffortLevel` in claude's settings caps effort silently (M4), so a host agent recorded at `max`
  can run lower.
- A claude `settings.json` `env` block, or a pane's shell rc files, could still set
  `CLAUDE_CODE_EFFORT_LEVEL`; not measured.
- `claude --resume` of a long session may show a prompt the startup screens don't answer; unchecked.
- Permission mode, the next setting `set` could take: fixed per harness instead ([[permissions#Nobody asks a human]]).
