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

## Open questions

- Q1: once the box reads other folders, does anything still need `by: "workflow"` with unsandboxed
  agents? If not, close this.
- Q2: if so, where does the default go: the target's `sandbox`, applied by the lab's wrapper
  workflow, or an engine setting a run takes?

Notes: `site/reference/awf-lab.md`, `sandbox.by`; the wrapper workflow `defineTarget` builds.
