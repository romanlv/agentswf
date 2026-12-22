import { expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import branchReview, { REVIEW, reviewer } from "./workflow";

const FINDING = {
  id: "retry-loses-order",
  severity: "blocker" as const,
  file: "src/queue.ts",
  text: "a retried job goes to the back",
};

test("a push is reviewed, a comment answered, and the next push reviewed in the same session", async () => {
  const run = await testWorkflow(branchReview, {
    id: "retry-queue",
    event: { name: "branch.pushed", data: { base: "main", head: "a1b2c3" } },
    agents: {
      reviewer: [
        answer(REVIEW, { findings: [FINDING], fixed: [] }),
        answer("The second caller does depend on the order, so it stands."),
        answer(REVIEW, { findings: [], fixed: ["retry-loses-order"] }),
      ],
    },
    participants: { author: () => undefined },
    events: [
      {
        during: "reviewer#1",
        name: "author:reply",
        data: { author: "dana", text: "Nobody depends on {order}." },
      },
      {
        during: "reviewer#2",
        name: "branch.pushed",
        data: { base: "main", head: "d4e5f6" },
      },
      { during: "reviewer#3", name: "branch.merged", data: { head: "d4e5f6" } },
    ],
  });

  expect(run.value).toEqual({ merged: "d4e5f6" });
  const [first, second, third] = run.turnsOf("reviewer").map(({ prompt }) => prompt);
  expect(first).toContain("Review `git diff main...a1b2c3`");
  // What a person writes is filled in as it is, braces and all.
  expect(second).toContain("dana writes about your findings:\n\nNobody depends on {order}.");
  expect(third).toContain("Review `git diff main...d4e5f6`");
  expect(run.postsOf("author")).toEqual([
    "a1b2c3: not ready\n- blocker retry-loses-order, src/queue.ts: a retried job goes to the back",
    "The second caller does depend on the order, so it stands.",
    "d4e5f6: no new blocker\n- fixed: retry-loses-order",
  ]);
});

test("the reviewer opens as its file says", () => {
  expect(reviewer.open.runtime).toEqual({
    harness: "codex",
    model: "gpt-6.2-sol",
    placement: "headless",
  });
  expect(reviewer.open.instructions).toStartWith("You review one branch");
  expect(reviewer.turn("branch.pushed", { base: "main", head: "a" }).timeout).toBe("20m");
});
