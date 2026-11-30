---
title: A workflow test's clock starts when the test says
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "the factory review workflow's test, 2026-11-27"
depends_on: []
---

# A workflow test's clock starts when the test says

`testWorkflow` takes a start time for its virtual clock, and a test's scripts and fakes can read
that clock.

Why it matters: the virtual clock starts at the real now (`ahead = 0` in
`packages/engine/src/workflow-testing/run-test.ts`), no option sets a start, and nothing outside
the run can read it. The factory review's test (`workflows/review/flow.test.ts`) hit both:

- a test of working-hours logic picks a time zone where it is 23:00 now (`lateEvening()`), rather
  than starting the clock at 23:00;
- a scripted fake GitLab can't read the test's clock to act "at the first nudge", so it counts
  calls instead.

This differs from [[workflow-test-virtual-time]], which moves the engine's own deadlines onto the
test's clock. Here the clock already exists and a workflow reads it with `wf.now()`; the test only
needs to choose where it starts and to see it.

## Open questions

- **Q1.** A `now` start option on `testWorkflow`: a `Date`, a number, or both?
- **Q2.** Where the clock is exposed: in the context a scripted turn's answer gets, or on the test
  handle, so a fake built outside the run can read it.
