# Decisions

`foundation.md` carries the decisions taken together, because they argue with each other. A record
belongs here once a decision is made *against* that document — a boundary moved, a stage gate
changed, a rejected option revisited — and the reason would otherwise be lost in a commit message.

One file per decision: what was decided, what it replaces, and what evidence moved it.

- [0001](0001-unbuilt-interface-leaves-the-surface.md) — unbuilt interface leaves the surface
- [0002](0002-autoresearch-lives-here.md) — autoresearch lives in this repository
- [0003](0003-autoresearch-tools-here-project-data-there.md) — autoresearch tools here, a
  project's variants and data in its own repositories
- [0004](0004-skills-are-copied-per-agent.md) — skills are sources a workflow names, copied to
  each agent
- [0005](0005-published-as-agentswf.md) — published as agents.wf, the package `agentswf`
- [0006](0006-workflow-tests-run-on-a-second-composition-root.md) — a workflow's tests run on
  a second composition root
- [0007](0007-compaction-is-the-harness-own.md) — compaction is the harness's own, with the
  workflow's focus
- [0008](0008-a-pane-agent-continues-in-its-pane.md) — a pane agent continues in its pane
- [0009](0009-a-fork-is-a-new-agent-on-a-copy-of-the-session.md) — a fork is a new agent on a
  copy of its parent's session
- [0010](0010-the-calling-session-is-an-agent.md) — the calling session is an agent of the run it
  started
- [0011](0011-a-run-continues-from-its-stages.md) — a run continues from its stages
- [0012](0012-a-kept-session-and-its-window.md) — an event run keeps its agents' sessions, and a
  kept-alive agent holds the run live
- [0013](0013-the-agent-command-is-wfa.md) — the agent's command is `wfa`, a workflow's context
  is `wf`, and the command lives in the engine
- [0014](0014-a-run-settles-its-facts-as-lines.md) — a run settles its facts as lines in
  `run.jsonl`, with a published reading
- [0015](0015-one-engine-per-project.md) — one engine per project: the global `awf` hands over to
  the project's `agentswf`
- [0016](0016-a-run-started-from-code-records-its-args.md) — a run started from code records its
  args
- [0017](0017-agents-defined-in-files.md) — agents are defined in files, read by a package of its own
- [0018](0018-a-workflow-starts-on-a-schedule.md) — a workflow starts on a schedule from a list awf
  keeps
- [0019](0019-the-engine-keeps-a-workflows-state.md) — the engine keeps an event workflow's state
