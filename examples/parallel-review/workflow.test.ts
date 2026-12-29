import { expect, test } from "bun:test";
import { answer, noAnswer, testWorkflow } from "agentswf/testing";
import parallelReview, { FINDINGS } from "./workflow";

const FINDING = {
  file: "src/queue.ts",
  severity: "blocking" as const,
  problem: "a retried job is lost",
};

test("both reviewers read the same range, and each one's findings are kept apart", async () => {
  const run = await testWorkflow(parallelReview, {
    args: { range: "main...retry" },
    agents: {
      correctness: answer(FINDINGS, { findings: [FINDING] }),
      maintainability: answer(FINDINGS, { findings: [] }),
    },
  });
  expect(run.value?.reviews).toEqual([
    { lens: "correctness", findings: [FINDING], failed: null },
    { lens: "maintainability", findings: [], failed: null },
  ]);
  const told = (lens: string) => run.turnsOf(lens)[0]?.prompt;
  expect(told("correctness")).toContain("git diff main...retry");
  expect(told("correctness")).toContain("wrong behaviour");
  expect(told("maintainability")).toContain("hard to change");
  expect(parallelReview.present?.(run.value!, run.ending)).toBe(
    "correctness: 1 found\n  blocking src/queue.ts: a retried job is lost\nmaintainability: 0 found",
  );
});

test("a reviewer that fails is reported beside the other's findings", async () => {
  const run = await testWorkflow(parallelReview, {
    args: { range: "main...retry" },
    agents: {
      correctness: answer(FINDINGS, { findings: [FINDING] }),
      maintainability: noAnswer.failed("the model is overloaded"),
    },
  });
  expect(run.value?.reviews).toEqual([
    { lens: "correctness", findings: [FINDING], failed: null },
    { lens: "maintainability", findings: [], failed: "the model is overloaded" },
  ]);
});
