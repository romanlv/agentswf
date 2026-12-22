// A workflow that works in stages while it listens: the wait parks the run once the work is done, and never in
// the gap between two stages, which would leave the rest undone until the next event.
import { describe, expect, test } from "bun:test";
import { defineWorkflow, type WorkflowContext } from "@agentswf/contract/workflow";
import { answer, type TestRun, testWorkflow } from "./index";

const Empty = { type: "object", properties: {} } as const;

/** Longer than the wait goes between two looks, so one lands while the work is going on. */
const PAST_A_LOOK = 2_500;

describe("stages beside a wait", () => {
  const beside = (
    begin: (work: () => Promise<void>) => Promise<void>,
    rounds: (wf: WorkflowContext, round: (n: number) => Promise<void>) => Promise<void>,
  ) =>
    defineWorkflow({
      meta: { name: "beside", description: "Works in stages while it listens." },
      file: import.meta.path,
      events: { go: Empty, said: Empty },
      starts: ["go"],
      async run(wf) {
        const worker = await wf.agents.open({ key: "worker", runtime: "claude" });
        const working = begin(async () => {
          await rounds(wf, async (n) => {
            await wf.stage(`round-${n}`, async () => {
              if (n === 1) await worker.run({ prompt: "work" });
            });
          });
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

  const go = {
    id: "1",
    event: { name: "go" as const, data: {} },
    agents: { worker: answer("ok") },
    // The rounds take no turn after the first, which a test otherwise reads as a stall.
    stall: "30s" as const,
  };
  const worked = (run: TestRun<unknown>) => {
    expect(run.logs.map(({ message }) => message)).toContain("worked");
    expect(run.ending.kind).toBe("parked");
  };

  test("the run parks once the last is done, not between two of them", async () => {
    const run = await testWorkflow(
      beside(
        (work) => work(),
        async (_, round) => {
          const end = Date.now() + PAST_A_LOOK;
          for (let n = 1; Date.now() < end; n++) await round(n);
        },
      ),
      go,
    );
    worked(run);
  }, 60_000);

  test("nor while its code posts to the team between two of them", async () => {
    const run = await testWorkflow(
      beside(
        (work) => work(),
        async (wf, round) => {
          const team = await wf.participants.connect({ key: "team" });
          await round(1);
          const end = Date.now() + PAST_A_LOOK;
          while (Date.now() < end) await team.post("still at it");
          await round(2);
        },
      ),
      { ...go, participants: { team: () => undefined } },
    );
    expect(run.stages).toHaveLength(2);
    worked(run);
  }, 60_000);

  test("one that begins just after the wait does keeps the run, which hears what is sent", async () => {
    const run = await testWorkflow(
      beside(
        (work) => Promise.resolve().then(work),
        (_, round) => round(1),
      ),
      { ...go, events: [{ during: "worker#1", name: "said", data: {} }] },
    );
    expect(run.logs.map(({ message }) => message).sort()).toEqual(["heard", "worked"]);
  });
});
