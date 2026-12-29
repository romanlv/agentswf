---
title: Todo
type: guide
status: active
---

# Todo

This directory is the inbox for possible stories discovered while refining or implementing another
story. Todo items are not approved scope and are not ready for implementation.

Use a descriptive filename; numbering is assigned only when an item is promoted to a refined story.
A todo needs only:

```md
---
title: <Short title>
type: story
status: todo
priority: <P0 | P1 | P2 | P3>
epic: <one of the epics below>
discovered_in: <story id, code path, test, or investigation>
depends_on: []
---

# <Short title>

<One sentence describing the work>

Why it matters: <failure, opportunity, or unresolved constraint>

Notes: <known evidence, likely area, and dependencies>
```

Frontmatter holds only short datapoints an Obsidian base can show as columns; prose, the summary
included, goes in the body.

A todo holds only work that remains. When a story takes it up, or another todo covers it, fold
what is still useful into that one and delete the file; git keeps the rest.

Prefer one concrete concern per file. Link the new todo from the originating story's implementation
notes, then continue the original scope.

## Epics

What a todo belongs to, one per file:

- **loop** — the autoresearch loop and the lab: proposer, comparison, scorer, datasets.
- **long-runs** — a long run of the operator's own workflows finishing, or stopping recoverably.
- **observability** — seeing what a run does and did: logs, progress, context, spend records.
- **agent-config** — what an agent runs with: effort, permissions, operator settings.
- **authoring** — writing and testing a workflow.
- **sandbox** — containing agents and workflows.
- **launch** — going public: npm, Node, private references, disclosure.
- **codebase** — the repository's own shape.

## Priorities

The aim, set 2026-11-02: someone can use agents.wf seriously and get value from it, as
[agents.wf](https://agents.wf) promises: runs that are durable, where a crash costs only the stage
that was running; an engine that handles an agent that goes quiet or hangs; a run that parks with
no process left. The autoresearch loop is a long-term bet, and security edge cases wait.

- **P0** — stands in the way of serious use: a run that can't be recovered or understood, what it
  leaves running, an author surface that will change under its users.
- **P1** — next: what a serious user hits soon after.
- **P2** — real, not urgent; mostly waits on something above.
- **P3** — the loop's research, the rest of the launch, or nice to have.

`_list.base` shows the same in Obsidian, sorted by priority. Reset 2026-11-02, from the
2026-10-04 list, and re-triaged against the code 2026-11-29 and, from a month's reports of real use, 2026-12-04.

### P0

None open here: the P0, a later awf ending what a dead one left running, is now
[[047-reap-crash-leftovers|story 047]], a draft, which folds in the woken run's deadline and
process liveness without `ps`.

### P1

- [[host-readiness]] — one check of logins and the Herdr session, by `awf doctor` and by `awf tick`
  before it wakes a run.
- [[agent-permission-mode]] — a host agent never prompts a person; its mode is fixed and recorded.
- [[claude-workspace-trust]] — what awf does at claude's trust prompt, which today writes trust
  into the operator's own config, and at the auto mode prompt after it.
- [[read-folders]] — an agent, and the lab's box, read folders beside their own.
- [[lab-event-trials]] — a case runs a workflow an event starts.
- [[stopped-run-recovery]] — a stop names each agent's `awf open`, and can keep its agent open for
  a person to finish the step.
- [[concurrent-agents]] — a dozen agents at once stay reliable: E4 measured, a limit if the
  numbers call for one.
- [[claude-file-login]], then [[agent-own-config]] — a claude signs in from a login file, so an
  agent can run on the setup the workflow gives it, not the operator's.

### P2

- [[herdr-pane-settlement]] — verified release, a new pane for a session, releasing one agent
  while its run stays live.
- [[unattended-runs]] — a run nobody watches opens no panes.
- [[allowance-unknown]] — allowance tells a plan it couldn't read from one nearly used.
- [[runtime-agent-keys]] — a turn's end reaches the workflow for an agent key known only at run
  time.
- [[events-so-far]] — a workflow reads the events that have arrived, without waiting.
- [[repeating-stages]] — a stage repeats in a run that loops for weeks; may be [[workflow-state]]'s.
- [[lab-report-ops]] — the report shows what each agent in a trial answered.
- [[release-after-frozen-loop]] — an answered agent's release survives workflow code that blocked
  the event loop.
- [[finished-runs-build-up]] — awf deletes no run, and schedules make many.
- [[run-through-sleep]] — keep the machine awake for a run; record time slept through.
- [[context-size]], [[agent-identity]], [[attended-agent]].
- [[run-in-background]], [[mid-turn-messages]], [[workflow-state]].
- [[top-to-bottom-workflows]] — an event workflow is written in the order its work happens.
- [[run-chat]] — a person talks to a run while it works, through a side agent a workflow takes whole.
- [[test-clock-start]] — a fake outside a workflow test's run can't read its clock.
- [[coordinator-app-trials]] — an app and an existing host drive a run as its coordinator.
- [[linux-host-sandbox]] — a sandbox on the host on Linux, where awf refuses srt (X24).
- [[split-large-modules]] — the repository's own.

### P3

- [[comparison-efficiency]], [[loop-next]] — the loop's next version, when it runs again.
- [[live-spend-limits]], [[plan-percent-value]] — what spend records enforce and are worth.
- [[serve-several-projects]] — one server, and `awf runs`, across projects.
- [[run-move]] — a project's runs move to another folder or host; waits on storage beyond local
  files.
- [[workflow-in-sandbox]], [[sandbox-host-protection]], [[srt-install-check]] — containment's
  edge cases.
- [[npm-launch]], [[scrub-private-references]], [[node-runtime]], [[live-eval-disclosure]] —
  the launch.
- [[workflow-test-generated-answers]], [[workflow-test-virtual-time]].
- [[lab-case-groups]] — data that cases of several datasets share.
- [[select-time-branch]], [[testing-crash-timing]] — small, from a library built on awf.
