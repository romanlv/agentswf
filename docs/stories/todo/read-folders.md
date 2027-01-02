---
title: An agent reads folders beside its own
type: story
status: todo
priority: P1
epic: agent-config
discovered_in: "the datadog-watcher's investigator, 2026-12; awf-improvements #3"
depends_on: []
---

# An agent reads folders beside its own

A workflow names the extra folders an agent outside a sandbox may read. (The lab's box has its own,
`sandbox.read`.)

Why it matters: the watcher's investigator works in `air/` and reads notes in `wf-data/`. claude's
one-time "read outside the working directories" prompt ended its turn `blocked`, twice.
`AgentOpenSpec` has `cwd`, `skills` and `sandbox` and no folder option
(`packages/contract/src/workflow/agents.ts`); claude gets `--add-dir` only for skills
(`packages/harness/src/capabilities/skills.ts`).

## Proposed

- **Without a sandbox**: `grant: { read: [...] }` on `AgentOpenSpec`, the first axis of the `Grant` in
  [[permissions#The harness level]]. claude gets `--add-dir` for each path, by the route skills use.
  codex, cursor and pi already read everything on the host, and the record says so. It is a request to
  the harness, not a boundary.
- **In a sandbox**, folders come from the sandbox, as today. `sandbox` with `grant` is refused at open,
  naming the sandbox's `read`.

Not proposed: `grant.write`, `network` or `use`; a "workspace" concept.

## Measured

2026-12-04, claude 2.1.336, haiku, headless and in a pane:

- `--add-dir` stops the outside-folder refusal, and the dialog in a pane.
- It is not read-only: an edit there was denied in `default` mode and made in `acceptEdits`. Only a
  sandbox's `read` holds.

Not measured: whether `--add-dir` changes what Bash may do in the folder.

## Open questions

- **Q1.** `grant: { read }`, or a bare `dirs` on the agent, as the report asked? `grant` is the designed
  slot; since claude may also write there, `dirs` promises less.
- **Q2.** `sandbox` together with `grant`: refused, or ignored? Proposed: refused.
- **Q3.** The lab's box refuses a read folder in no git repository, since nothing there says which
  files are secrets. Too strict for a notes folder?

Notes: since claude always runs in auto mode on the host, such a read is allowed or refused by its
checks, never asked about ([[permissions#Nobody asks a human]]). Allowed in the one measurement,
2026-12-30.
