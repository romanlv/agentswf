import { afterAll, describe, expect, test } from "bun:test";
import type { ResultSubmitResponse } from "../packages/contract/src/wire";
import type {
  AgentStructuredTurnSpec,
  AgentTextTurnSpec,
  JsonValue,
} from "../packages/contract/src/workflow";
import { createTempRunDirs, future, runNew, submit } from "../packages/engine/src/testing";
import type {
  AgentRuntimeConfig,
  AgentSessionAdapter,
  HarnessNudgeSpec,
  HarnessOperationBinding,
  HarnessSession,
} from "../packages/harness/src/adapter";
import { createSingleSessionHostFactory } from "../packages/harness/src/single-session-host";
import { createFakeAdapter } from "../packages/harness/src/testing/fake";
import {
  type AcceptedReview,
  createMinimumReview,
  type MinimumReviewArgs,
  type ReviewLens,
} from "./workflows/minimum-review/workflow";

const runDirs = createTempRunDirs();
const { tempRunDir } = runDirs;
afterAll(() => runDirs.cleanup());

const minimumReview = createMinimumReview({
  correctness: "correctness",
  maintainability: "maintainability",
});

// What the review does with its answers is tested beside it, in workflows/minimum-review; these
// check what the engine does for it.
describe("minimum two-agent review", () => {
  test("the initial turn and its nudge share one deadline capped by the workflow", async () => {
    const operationTimeoutMs = 60_000;
    const workflowDeadline = future(10 * 60_000);
    const initialDeadlines: number[] = [];
    const nudgeDeadlines: number[] = [];
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        const session = await fake.activate(request);
        return {
          ...session,
          start: (async (
            turn: AgentTextTurnSpec | AgentStructuredTurnSpec<JsonValue>,
            binding: HarnessOperationBinding,
          ) => {
            initialDeadlines.push(turn.deadline.unixMilliseconds);
            const native = await dispatch(session, turn, binding);
            return {
              ...native,
              nudge: async (spec: HarnessNudgeSpec) => {
                nudgeDeadlines.push(spec.deadline.unixMilliseconds);
                return native.nudge(spec);
              },
            };
          }) as HarnessSession["start"],
        };
      },
    };
    const startedAt = Date.now();

    await runNew(
      createMinimumReview(
        { correctness: "correctness", maintainability: "maintainability" },
        `${operationTimeoutMs / 1000}s`,
      ),
      args(),
      {
        runRoot: tempRunDir(),
        runtime: runtime(adapter),
        deadline: workflowDeadline,
        cwd: "/repo",
      },
    );

    expect(initialDeadlines).toHaveLength(2);
    expect(initialDeadlines.every((deadline) => deadline >= startedAt + operationTimeoutMs)).toBe(
      true,
    );
    expect(initialDeadlines.every((deadline) => deadline <= Date.now() + operationTimeoutMs)).toBe(
      true,
    );
    expect(nudgeDeadlines).toEqual(initialDeadlines);
    expect(nudgeDeadlines.every((deadline) => deadline < workflowDeadline.unixMilliseconds)).toBe(
      true,
    );

    const cappedWorkflowDeadline = future(10 * 60_000);
    await runNew(
      createMinimumReview(
        { correctness: "correctness", maintainability: "maintainability" },
        "20m",
      ),
      args(),
      {
        runRoot: tempRunDir(),
        runtime: runtime(adapter),
        deadline: cappedWorkflowDeadline,
        cwd: "/repo",
      },
    );
    expect(initialDeadlines.slice(2)).toEqual([
      cappedWorkflowDeadline.unixMilliseconds,
      cappedWorkflowDeadline.unixMilliseconds,
    ]);
    expect(nudgeDeadlines.slice(2)).toEqual(initialDeadlines.slice(2));
  });

  test("a result attributed to the other lens is rejected and remains incomplete", async () => {
    const rejected: ResultSubmitResponse[] = [];
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          const lens = lensOf(context);
          if (lens === "correctness") {
            rejected.push(await submit(context.binding!, accepted("maintainability", lens)));
          } else {
            await submit(context.binding!, accepted(lens, lens));
          }
        },
      }),
    });

    const result = await runNew(minimumReview, args(), {
      runRoot: tempRunDir(),
      runtime: runtime(adapter),
      deadline: future(),
      cwd: "/repo",
    });

    expect(rejected).toHaveLength(2);
    expect(
      rejected.every(
        (response) => response.kind === "rejected" && response.code === "invalid-result",
      ),
    ).toBe(true);
    expect(result.value.reviews[0]).toMatchObject({
      kind: "incomplete",
      lens: "correctness",
      outcome: "unanswered",
    });
    expect(result.value.blockingFindingCount).toBe(0);
  });
});

function args(): MinimumReviewArgs {
  return { target: "tests/workflows/minimum-review/fixtures/review-target.ts" };
}

function runtime(adapter: AgentSessionAdapter): AgentRuntimeConfig {
  return {
    aliases: {
      correctness: {
        harness: "fake",
        model: "correctness-fake",
      },
      maintainability: {
        harness: "fake",
        model: "maintainability-fake",
      },
    },
    host: createSingleSessionHostFactory(adapter),
  };
}

function dispatch(
  session: HarnessSession,
  turn: AgentTextTurnSpec | AgentStructuredTurnSpec<JsonValue>,
  binding: HarnessOperationBinding,
) {
  return turn.schema
    ? session.start(turn as AgentStructuredTurnSpec<JsonValue>, binding)
    : session.start(turn as AgentTextTurnSpec, binding);
}

function lensOf(context: { activation: { key: string } }): ReviewLens {
  const lens = context.activation.key.replace(/^reviewer-/, "");
  if (lens !== "correctness" && lens !== "maintainability")
    throw new Error("not a lens's reviewer");
  return lens;
}

function accepted(lens: ReviewLens, subject: ReviewLens): Omit<AcceptedReview, "kind"> {
  return {
    lens,
    summary: `${subject} review complete`,
    findings:
      subject === "correctness"
        ? [
            {
              severity: "blocking",
              summary: "Empty input renders NaN as a percentage",
              evidence: "runs.length is the divisor without an empty-input branch",
            },
          ]
        : [
            {
              severity: "non-blocking",
              summary: "Formatting and aggregation are coupled",
              evidence: "renderRunSummary computes groups and builds presentation text",
            },
          ],
  };
}
