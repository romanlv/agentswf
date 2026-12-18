// A workflow that works in stages while it listens: the wait parks the run once the work is done, and never in
// the gap between two stages, which would leave the rest undone until the next event.
import { describe, expect, test } from "bun:test";
import { defineWorkflow } from "@agentswf/contract/workflow";
import { answer, testWorkflow } from "./index";

const Empty = { type: "object", properties: {} } as const;

describe("stages beside a wait", () => {
  const beside = (rounds: number, begin: (work: () => Promise<void>) => Promise<void>) =>
    defineWorkflow({
      meta: { name: "beside", description: "Works in stages while it listens." },
      file: import.meta.path,
      events: { go: Empty, said: Empty },
      starts: ["go"],
      async run(wf) {
        const worker = await wf.agents.open({ key: "worker", runtime: "claude" });
        const working = begin(async () => {
          for (let n = 1; n <= rounds; n++)
            await wf.stage(`round-${n}`, async () => void (await worker.run({ prompt: "work" })));
          wf.log("worked");
        });
        const listen = async () => {
          for await (const next of wf.select({ said: wf.signal("said") })) {
            wf.log("heard", { id: next.said.id });
          }
        };
        await Promise.race([listen(), working.then(() => new Promise<never>(() => undefined))]);
        return null;
      },
    });

  test("the run parks once the last is done, not between two of them", async () => {
    const run = await testWorkflow(
      beside(40, (work) => work()),
      { id: "1", event: { name: "go", data: {} }, agents: { worker: answer("ok") }, maxTurns: 50 },
    );
    expect(run.stages).toHaveLength(40);
    expect(run.logs.map(({ message }) => message)).toContain("worked");
    expect(run.ending.kind).toBe("parked");
  });

  test("one that begins just after the wait does keeps the run, which hears what is sent", async () => {
    const run = await testWorkflow(
      beside(1, (work) => Promise.resolve().then(work)),
      {
        id: "1",
        event: { name: "go", data: {} },
        agents: { worker: answer("ok") },
        events: [{ during: "worker#1", name: "said", data: {} }],
      },
    );
    expect(run.logs.map(({ message }) => message).sort()).toEqual(["heard", "worked"]);
  });
});
