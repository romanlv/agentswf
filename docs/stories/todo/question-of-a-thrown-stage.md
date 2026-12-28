---
title: A person's question outlives its thrown stage, and can't be answered
type: story
status: todo
priority: P3
epic: messaging
discovered_in: "property tests of messaging, 2026-12-27"
depends_on: []
---

# A person's question outlives its thrown stage, and can't be answered

A stage allows `planner -> lead`, where `lead` is a connected participant. The planner's `run` is
outside the stage. It asks the lead with `--await-reply`, and the stage throws. Then:

- `awf inbox` still lists the question, as the route's close leaves it open (`#closeRoute`,
  `packages/engine/src/messaging/messaging.ts`);
- the lead's `awf reply` is refused as `closed` (`holderReply`);
- a workflow that caught the throw has a planner waiting until the attempt ends.

Between agents, a question already seen stays owed on purpose: "a closing route leaves a question
already seen owed until answered" (`messaging.test.ts`). `docs/design/messaging.md` says a question
that closed with its route is `expired`, which here it isn't.

To decide:

- **Take the late reply**, as between agents: the question was seen, and the planner is waiting.
- Or end the question as the route closes, tell the planner, and refuse the reply as `expired`.
