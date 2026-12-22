import { expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import workflow from "./workflow";

// #region test
test("reports what changed since the run before", async () => {
  const run = await testWorkflow(workflow, {
    scheduled: { name: "team-morning", since: "2026-12-18T14:00:00.000Z" },
    agents: { reporter: answer("Two commits, both to the tick.") },
    participants: { team: () => undefined },
  });

  expect(run.value).toEqual({ since: "2026-12-18T14:00:00.000Z" });
  expect(run.turnsOf("reporter")[0]?.prompt).toContain("since 2026-12-18T14:00:00.000Z");
  expect(run.postsOf("team")).toEqual(["Two commits, both to the tick."]);
});
// #endregion test
