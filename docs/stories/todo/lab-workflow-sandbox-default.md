---
title: Under by: "workflow", agents the workflow opens with no sandbox
type: story
status: todo
priority: P2
epic: loop
discovered_in: "evals for a review workflow on agentswf 0.4.2, reported 2026-12-17"
depends_on: []
---

# Under by: "workflow", agents the workflow opens with no sandbox

A target that runs `by: "workflow"` can run shipped code whose agents are opened with no sandbox.

Why it matters: under `by: "workflow"` the lab adds no sandbox, and a trial whose agents ran with
none errors, "agent ran with no sandbox". Shipped code that opens its agents on the host, as a
review workflow does in production, then can't be a target unchanged. The review eval's authors
wrapped `wf.agents` with `Object.create` in `target.ts` to add a sandbox to every `open`, which
reaches under the author surface.

The ask is a sandbox in `target.ts` that every agent the workflow opens gets when it names none.
That is a new target option, so the owner's choice.

They were on `by: "workflow"` because the box read only the code folder and the case. With
`sandbox.read` ([[read-folders]], in review), the box may hold their workflow whole, and then this
need goes.

## Answered 2026-12-17

`sandbox.read` alone doesn't move them to the box. Their workflow clones the repository at run
time into a path it picks, with `git clone --shared`; its agents write that clone and read the
main checkout's objects through it.

- A place to write exists: the box writes `trial.scratch`, the run's `--cwd`. `trial.dir`, the
  built case, is read only. A clone made under the run's working folder is writable.
- The blocker is git history. The box hides the git directory of the code folder and of every
  read folder, so an agent can't read an answer out of history; a `--shared` clone reads exactly
  those objects and fails. The lab's way is a bundle in the case's input, cloned into the scratch
  folder, which carries only the history the case is meant to have.

So the box holds their workflow if the repository arrives as a bundle and the clone's path comes
from the run's working folder, both changes to how the shipped workflow finds its repository.

## Open questions

- Q1: is "clone from a bundle, under the run's folder" an acceptable ask of a shipped workflow? If
  so this closes with a guide section. If not:
- Q2: a default sandbox in `target.ts` for agents opened with none under `by: "workflow"`, applied
  by the lab's wrapper workflow?

Notes: `site/reference/awf-lab.md`, `sandbox.by` and the box; `packages/lab/src/lab/trial.ts`,
the box's `write`; `box.ts`, what it hides.
