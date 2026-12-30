---
id: "012"
title: Test a workflow's own logic next to it, with no agents
type: story
status: done
---

# Test a workflow's own logic next to it, with no agents

An author writes `workflow.test.ts` beside a workflow, scripts what each agent and decision model
answers, and checks what the workflow did, through the real engine, in milliseconds and for free.
`awf test` runs it in any folder with nothing installed. Teaching is on
[Testing](https://agents.wf/guide/testing), every call on the
[Testing API](https://agents.wf/reference/testing-api). Where it lives is
[ADR 0006](../adr/0006-workflow-tests-run-on-a-second-composition-root.md); the survey behind it is
[[workflow-testing]]. [Story 039](039-one-way-author-api.md) later renamed parts of it (`reply.*` is
`noAnswer.*`) and gave it one signature.

## Decisions

- **The engine is real; only the edges are fake.** A fake `WorkflowContext` would re-implement
  `parallel`, deadlines, nudges and schema checks, and drift.
- **A script is found by agent key, then by turn.** Agents under a `parallel` start in no fixed order,
  but each one's turns are in order. A single queue in call order breaks under fan-out.
- **Strict by default.** Anything unscripted fails the test, never the workflow, and nothing falls
  through to something live. A lenient test passes without exercising the path it names.
- **Every answer names its schema.** `tsc` checks the value as it is written; at run time the schema
  must be the turn's, compared as JSON Schema with keys and `required` in any order, since the host
  gets a clone and builders order them differently.
- **A small surface that grows when a test needs it,** since a published name can't be taken back.
  Left out for that reason: `sequence` (a list), `bySchema` (no example needed it), `fakeAgent` and
  `turn.history` (a variable in the test), `reply.invalid` (after the engine's retry the workflow only
  sees `unanswered`), and assertions on timing or a snapshot of the run record, which would publish a
  record format.
- **Rejected script shapes,** prototyped on the same cases: an agent as one function of its turn
  (order becomes `turn.n` arithmetic), as a generator (many authors don't read them fluently), and the
  test driving each turn (a missing turn fails only after a wait).
- **In process, no test server or container:** what users of Temporal's and Restate's complain about
  is startup and CI flakiness.
- **`awf test` passes on only `-t`, `--watch` and `--timeout`,** so the published command isn't Bun's
  CLI. A path given is resolved and must exist: Bun reads a positional as a substring filter, so `a`
  would also run `ab/`.
- **A sandbox in a test is a fake that confines nothing.** A test checks what an agent was given;
  enforcement is the sandbox evals'.

## Measured

- The prototype, 2026-09-30: 7 tests in under 100 ms. A hung turn whose deadline equalled the run's is
  a race: of six runs, four deferred and two failed the run.
- Tests that read `run.turns` or `run.agents` by index under `parallel` failed about one run in three;
  read them by key.

## Left out

- The engine's own deadlines on the test's clock: [[workflow-test-virtual-time]]. Timers already run
  on a virtual clock.
- Generated answers: [[workflow-test-generated-answers]].
- Faking a turn's duration and cost, sketched as `answer(WORK, value).took("12m").spent({ usd: 0.4 })`.
  Duration needs those deadlines on the test's clock.
- Replaying a recorded live run as a script; a report of the outcome kinds a workflow's tests never
  gave each agent; checking fakes against recorded real answers.
- A workflow that imports `agentswf/testing` passes `awf test`, then fails to load under `awf run`
  with Bun's own "Cannot find package" error, which doesn't name `awf test`.
