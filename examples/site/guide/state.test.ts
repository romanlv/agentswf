import { expect, test } from "bun:test";
import { answer, noAnswer, testWorkflow } from "agentswf/testing";
import checks from "./state";

const asked = { name: "checks.asked" as const, data: { by: "sam" } };
const agents = { checker: answer("All green.") };

test("each request is one round, and closing ends the run", async () => {
  const run = await testWorkflow(checks, {
    event: asked,
    agents,
    events: [
      { during: "checker#1", ...asked },
      { during: "checker#2", name: "pr.closed", data: { merged: true } },
    ],
  });
  expect(run.value).toEqual({ rounds: 2 });
});

test("killed at any point, a request is still one round", async () => {
  const whole = await testWorkflow(checks, { event: asked, agents });
  expect(whole.saved).toEqual({ checks: { round: 1, wanted: false } });
  for (let lines = 1; lines <= whole.run.length; lines++) {
    const again = await testWorkflow(checks, {
      agents,
      earlier: { events: whole.events, run: whole.run.slice(0, lines) },
    });
    expect(again.saved).toEqual(whole.saved);
  }
});

test("a round whose checker fails is still wanted, and the continue runs it", async () => {
  const run = await testWorkflow(checks, {
    event: asked,
    agents: { checker: noAnswer.failed("it crashed") },
  });
  expect(run.ending).toMatchObject({ kind: "stopped", stage: "checks-1" });
  expect(run.saved).toEqual({ checks: { round: 0, wanted: true } });
  const again = await testWorkflow(checks, {
    agents,
    earlier: { events: run.events, run: run.run },
  });
  expect(again.saved).toEqual({ checks: { round: 1, wanted: false } });
});
