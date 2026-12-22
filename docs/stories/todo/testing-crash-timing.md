---
title: To confirm: a workflow test that crashes at every save fails under load
type: story
status: todo
priority: P3
epic: authoring
discovered_in: "a rules library built on awf 0.4.1 in the declarative-compare experiment, reported 2026-12-09"
depends_on: []
---

# To confirm: a workflow test that crashes at every save fails under load

Confirm whether an `agentswf/testing` test that crashes the process at each save depends on
timing.

Why it matters: such tests in the rules library failed three times in whole-suite runs on a loaded
machine and passed alone. If the testing engine is at fault, an author's crash tests are flaky for
a reason they can't see.

Notes: no reproduction exists; the tests were deleted. Nothing is known about which side was at
fault, and the lab's own tests timed out under the same load that week. The first step is a test
that crashes at every save, run in a loop under load. A reproduction goes to the coordinator as a
small fix; without one after a real attempt, delete this file.
