# Unit-testing a workflow offline: prior art

Checked 2026-09-30, from official docs and source, for [[012-workflow-tests|story 012]]. What was built is
in [ADR 0006](../adr/0006-workflow-tests-run-on-a-second-composition-root.md) and the site's
[testing API](../../site/reference/testing-api.md).

Two families exist. Durable engines (Temporal, Restate, Cloudflare, Durable Task) run the real engine and
swap the leaf calls; they pay seconds of startup and flaky CI for fidelity. Agent SDKs (pydantic-ai, the AI
SDK, OpenAI Agents) swap the model behind one interface; they are instant. awf runs its real engine
in-process with scripted agents, which takes the fidelity of the first and the speed of the second.

## 1. Workflow engines

- **Temporal Go** is the closest precedent: in memory, mocks per activity name checked by
  `AssertExpectations`, and "The closest call I have is:" with a diff on a miss. `After(d)` holds a mock for
  `d` of the workflow's clock, which moves only when `runningCount == 0`. `SetTestTimeout` is a wall-clock
  idle limit
  ([docs](https://docs.temporal.io/develop/go/testing-suite),
  [source](https://github.com/temporalio/sdk-go/blob/master/internal/internal_workflow_testsuite.go)). A
  workflow and an activity of one name collide
  ([sdk-go#887](https://github.com/temporalio/sdk-go/issues/887)).
- **Temporal TypeScript** downloads a test server: ~0.5 s for the environment and 2.5–3 s for a worker
  ([forum](https://community.temporal.io/t/jest-workflow-unit-tests-run-long/8892)). Time skips while a
  result is awaited, and runs normally while an activity executes
  ([docs](https://docs.temporal.io/develop/typescript/testing-suite)).
- **Inngest** mocks by step id, and an unmocked `step.run` runs for real
  ([reference](https://www.inngest.com/docs/reference/testing)).
- **Cloudflare Workflows** mocks by step name and a 1-based index for a repeated name
  ([test APIs](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/)). Dispose
  races and CI-only timeouts are its reported pain.
- **Restate** and **Camunda 8** run the engine in containers. Sharing one runtime cut a Camunda suite from
  252 s to 95 s ([connectors#8814](https://github.com/camunda/connectors/pull/8814)). Camunda also reports
  the paths a suite never reached.
- **Step Functions Local** keys mocks by state and invocation number, and tells you to set a Map's
  `maxConcurrency` to 1. An unmocked state calls the real service
  ([docs](https://docs.aws.amazon.com/step-functions/latest/dg/sfn-local-test-sm-exec.html)).
- **Conductor** takes a list of mocks per task, each with an `executionTime` that back-dates the task's start
  to hit timeouts. A task with no mock returns a workflow still running, with no error
  ([source](https://github.com/conductor-oss/conductor/blob/main/core/src/main/java/com/netflix/conductor/service/WorkflowTestService.java)).

## 2. LLM and agent frameworks

- **OpenAI Agents SDK, `agents.testing`:** a script of steps, each a result, an error or a responder over the
  recorded call. An unscripted call raises, `assert_complete()` catches leftovers, and calls are detached
  snapshots ([source](https://github.com/openai/openai-agents-python/blob/main/src/agents/testing/model.py)).
  Its queue is global, so it breaks under concurrency.
- **pydantic-ai:** `FunctionModel` answers from the whole history, and `ALLOW_MODEL_REQUESTS = False` forbids
  a real request ([docs](https://pydantic.dev/docs/ai/guides/testing/)).
- **AI SDK:** answers by global call order
  ([source](https://github.com/vercel/ai/blob/main/packages/ai/src/test/mock-language-model-v4.ts)).
- **The Claude Agent SDK** ships no fake transport.

## 3. Record and replay

- **HTTP cassettes were rejected.** They are bound to a transport, and awf's agents are CLI processes:
  LangSmith's silently wrote nothing for one client
  ([#1716](https://github.com/langchain-ai/langsmith-sdk/issues/1716)). They go stale or brittle with every
  prompt edit, freeze one sample as the answer, need secrets scrubbed, and reach no error branch.
- **Record at the turn instead.** A finished run already holds each turn's key, prompt and outcome.

## 4. HTTP mocks and contracts

- **Precedence comes in layers:** a test's own handlers win over shared ones (MSW's `use()`,
  [docs](https://mswjs.io/docs/best-practices/network-behavior-overrides)).
- **Name the near miss** (WireMock's 3 closest stubs, [docs](https://wiremock.org/docs/verifying/)).
- **Pact** checks each fake against the real provider
  ([docs](https://docs.pact.io/getting_started/how_pact_works)). awf's version is that a scripted answer
  must fit the turn's schema.
- **Falling through to the live service** is Polly.js's default (`recordIfMissing`), and the one to avoid.

## What awf took

- Address a fake by the agent's key, in order per key, never by global order: that is what survives
  concurrency.
- A script entry is an outcome, not a transcript, or a function of the call.
- An unscripted turn fails the test, and so does a list entry never reached.
- Not a hand-mocked context (Moq with Durable Functions): it re-implements `parallel` and deadlines per test,
  and tests neither.
- Still to copy: Temporal's clock for the engine's own deadlines, with a scripted turn that says how long it
  took ([[workflow-test-virtual-time]]).
