---
title: A fake outside a workflow test's run reads its clock
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "the factory review workflow's test, 2026-11-27"
depends_on: []
---

# A fake outside a workflow test's run reads its clock

A test's scripts and fakes can read the run's virtual clock.

Why it matters: `testWorkflow`'s `now` sets where the clock starts and `wf.now()` reads it, but
nothing outside the workflow's code can. The factory review's test (`workflows/review/flow.test.ts`)
has a scripted fake GitLab that should act "at the first nudge" and counts calls instead.

This differs from [[workflow-test-virtual-time]], which moves the engine's own deadlines onto the
test's clock.

## Open questions

- **Q1.** Where the clock is exposed: in the context a scripted turn's answer gets, or on the test
  handle, so a fake built outside the run can read it.
