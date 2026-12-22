---
title: A stage repeats in a run that loops for weeks
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "a rules library built on awf 0.4.1 in the declarative-compare experiment, reported 2026-12-09"
depends_on: []
---

# A stage repeats in a run that loops for weeks

A workflow that does the same step many times in one run names it once, and each pass has its own
record.

Why it matters: a succeeded stage is reused wherever its name is entered, in any attempt (stages
by content), so a name gives one result for the whole run. A run that loops for weeks, taking a
job for each event, has to put a counter or an id in every stage name. The rules library found
that too awkward and keeps its own store beside awf's records, `.rules/{runId}.json`, with each
job's stage results in it. Two costs follow:

- `awf runs` and the run's records show none of the library's stages.
- The store and awf's acknowledgement of an event are two writes, so a crash between them is the
  library's to tolerate. [[workflow-state]] names the same fault for a workflow's own ledger.

The ask is stage names scoped to something that repeats: a job, an iteration, an event. That is a
change to what a stage record is, so it is a large design item and the owner's to open.

## Open questions

- Q1: does [[workflow-state]] cover this, the library keeping its jobs in engine-saved state and
  stages staying as they are, or do stages need a scope of their own?
- Q2: if a scope, what names it: the event's id, a value the code passes, or a block the code
  opens?

Notes: `site/reference/workflow-api.md`, "Stages by content"; the experiment's `rules/README.md`,
"What the engine would need".
