---
title: A case runs an event workflow through the engine's own event run
type: story
status: todo
priority: P2
epic: loop
discovered_in: "air-factory's agent-qa eval, 2026-12"
depends_on: ["044"]
---

# A case runs an event workflow through the engine's own event run

A case can start a workflow by its event (`event: { runId, name, data, eventId? }`), but the lab
imitates an event run inside a plain one rather than running it as the engine does.

Why it matters: the copy can differ from the engine. A review found five places where it did, each
since matched or refused as the dataset's, and one is left: the event's data is checked with TypeBox
(`packages/lab/src/shared/validate.ts`), and `awf emit` checks it with the contract's schema subset, so
a case can pass data production refuses. A wait on a later event also never parks: it lasts until the
workflow's limit.

The full form is an event run in the foreground, one attempt, ending at its park with a record.
`testWorkflow` already behaves this way (`packages/engine/src/workflow-testing/index.ts`). It changes a
published command and a record.

## Open questions

- **Q1.** Allow `@agentswf/contract/schema` in code that runs inside a trial, which the lab's
  boundary rule forbids, or have the engine serve a checker through `agentswf/workflow`?
- **Q2.** Is the engine's foreground event run worth building, or does what cases have now do?
