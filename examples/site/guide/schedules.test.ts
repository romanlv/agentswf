import { expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import prNotes from "./schedules";

test("a note every half hour until the pull request closes", async () => {
  const run = await testWorkflow(prNotes, {
    event: { name: "pr.ready", data: { url: "https://preview.test/41" } },
    maxTimers: 2,
    agents: { tester: [answer("3 of 9 cases."), answer("7 of 9 cases.")] },
    participants: { team: () => undefined },
  });

  expect(run.postsOf("team")).toEqual(["3 of 9 cases.", "7 of 9 cases."]);
  expect(run.ending).toMatchObject({ kind: "parked" });
});
