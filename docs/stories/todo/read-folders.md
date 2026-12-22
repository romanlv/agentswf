---
title: An agent reads folders beside its own
type: story
status: todo
priority: P1
epic: agent-config
discovered_in: "the datadog-watcher's investigator and agent-qa's eval, 2026-12; awf-improvements #3"
depends_on: []
---

# An agent reads folders beside its own

A workflow names the extra folders an agent may read, in the words a sandbox already uses, and the
lab's box takes the same list.

Why it matters, twice in one week:

- The watcher's investigator works in `air/` and reads notes in `wf-data/`. claude's one-time "read
  outside the working directories" prompt ended its turn `blocked`, twice. `AgentOpenSpec` has
  `cwd`, `skills` and `sandbox` and no folder option
  (`packages/contract/src/workflow/agents.ts:109-123`); claude gets `--add-dir` only for skills
  (`packages/harness/src/capabilities/skills.ts:53-57`).
- agent-qa's agents read a workspace overlay, skills in the repository root's `.agents/`, a sibling
  checkout and a worktree. The lab's box reads `[code folder, case folder]`, hard-coded
  (`packages/lab/src/lab/trial.ts:154`), and its `sandbox` option has no `read`
  (`packages/lab/src/env/index.ts:158-170`). The eval fell back to `by: "workflow"`, its answer keys
  hidden only because that workflow's own read list happened to leave them out.

## Proposed

One word, `read`, as `SandboxReach` spells it (`packages/contract/src/workflow/sandboxes.ts:10-14`):

1. **An agent without a sandbox**: `grant: { read: [...] }` on `AgentOpenSpec`, the first axis of
   the `Grant` in [[permissions#The harness level]]. claude gets `--add-dir` per path, by the route
   skills use. codex, cursor and pi already read everything on the host; the record says so. It is
   a request to the harness, not a boundary.
2. **An agent in a sandbox** gets its folders from the sandbox, as today. `sandbox` with `grant` is
   refused at open, naming the sandbox's `read`.
3. **The lab's box**: `sandbox.read` on the target, with `by: "lab"` only, relative to `target.ts`
   and part of what identifies a reusable result. Each added path is hidden as a root of its own:
   its `.git` and its repository's (a worktree's `.git` is a file naming the main one, which needs
   hiding too), its git-ignored files, and every eval folder's keys and grading files beneath it.

Not proposed: `grant.write`, `network` or `use`; a "workspace" concept; a `hide` for authors.

## Measured

2026-12-04, claude 2.1.336, headless, haiku:

- `--add-dir` stops the outside-folder refusal: a read there was denied in `default` mode without
  it and succeeded with it.
- It is not read-only. The folder becomes a working directory under the project's rules, so an
  edit there was denied in `default` and made in `acceptEdits`. On a host claude, `read` asks for
  what the mode then allows in full; a sandbox's `read` is the only one that holds.

- In a pane, in `default` mode: without it, a dialog ("Read file … Do you want to proceed?") and
  Herdr `blocked`; with it, no dialog and the read answered.

## To measure

- M2. Whether `--add-dir` changes what Bash may do in the folder.

## Built

- The box's git hiding, found short while building item 3, is fixed on main (6b424889): a code
  folder that is a worktree or a package of a larger repository exposed that repository's history,
  as did a nested or bare repository inside it.
- Item 3, the box's `sandbox.read`, is [pull request 8](https://github.com/romanlv/agentswf/pull/8),
  2026-12-04. A security review with real boxes found a `cases/` folder named directly exposed its
  keys, a read elsewhere in the repository failed in a loop's copy, and key names were matched by
  case; all fixed in it. It refuses a folder in no git repository, which Q4 asks about.
- Items 1 and 2, the agent's own option, wait on Q1.

## Open questions

- **Q1.** `grant: { read }`, or a bare `read` on the agent? Proposed: `grant`, the designed slot.
  Since claude may also write there (Measured), a name that says read promises more than a host
  agent keeps; `dirs`, as the report asked, promises less.
- **Q2.** `sandbox` together with `grant`: refused, or ignored? Proposed: refused.
- **Q3.** May the box's `read` name a path outside the repository, such as a sibling checkout?
  Proposed: yes, each hidden as its own root. Built so.
- **Q4.** The box refuses a read folder in no git repository, since nothing there says which
  files are secrets. Too strict for a notes folder?

Notes: the prompt itself, and what a turn does when nobody answers, is [[agent-permission-mode]].
Design studies 2026-12-04.
