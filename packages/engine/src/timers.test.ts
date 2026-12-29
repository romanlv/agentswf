import { afterAll, expect, test } from "bun:test";

import { defineWorkflow, ParticipantReply } from "@agentswf/contract/workflow";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { caseEvents, caseRun, createTempRunDirs, runNew, startCase } from "./testing";
import type { RunnableWorkflow } from "./workflow-runner";
import { answer, testWorkflow } from "./workflow-testing";

const DAY = 86_400_000;
const runDirs = createTempRunDirs();
afterAll(() => runDirs.cleanup());

/** Story 037's case 1: a reminder every two days, an approval, or an expiry at fourteen. */
const approval = defineWorkflow({
  meta: { name: "dd-case", description: "A case." },
  file: import.meta.path,
  events: { ...caseEvents, "approvals:reply": ParticipantReply },
  starts: ["dd.changes"],
  run: async (workflow) => {
    await workflow.participants.connect({ key: "approvals" });
    const approvals = workflow.signal("approvals:reply");
    const approver = await workflow.agents.open({ key: "approver", runtime: "claude" });
    const expiry = workflow.timer("doc-expires", "14d");
    const started = workflow.now().getTime();
    for (let round = 1; ; round++) {
      const next = await workflow.race(
        `approval-${round}`,
        { reply: approvals, remind: "2d", expiry },
        { label: "awaiting approval" },
      );
      const day = Math.round((workflow.now().getTime() - started) / DAY);
      if (next.expiry) return { ended: "expired", day, round };
      if (next.reply?.data.text === "approved") return { ended: "approved", day, round };
      if (next.remind)
        await approver.run({ prompt: `Reminder ${round}: the doc awaits approval.` });
    }
  },
});

test("a two-day reminder and a fourteen-day expiry run in no time on the test's clock", async () => {
  const started = Date.now();
  const run = await testWorkflow(approval, {
    ...startCase,
    agents: { approver: answer("noted") },
  });
  expect(run.value).toEqual({ ended: "expired", day: 14, round: 7 });
  expect(run.turnsOf("approver")).toHaveLength(6);
  expect(run.timers.filter((t) => t.state === "fired").map((t) => t.name)).toEqual([
    "doc-expires",
    ...[1, 2, 3, 4, 5, 6].map((round) => `approval-${round}@remind`),
  ]);
  // The seventh round's reminder lost to the expiry, and the race cancelled it.
  expect(run.timers.find((t) => t.name === "approval-7@remind")?.state).toBe("cancelled");
  expect(Date.now() - started).toBeLessThan(20_000);
});

test("an approval after two reminders ends the wait at its round", async () => {
  const run = await testWorkflow(approval, {
    ...startCase,
    agents: { approver: answer("noted") },
    events: [
      {
        during: "approver#2",
        name: "approvals:reply",
        data: { text: "approved" },
      },
    ],
  });
  expect(run.value).toEqual({ ended: "approved", day: 4, round: 3 });
  expect(run.timers.find((t) => t.name === "doc-expires")?.state).toBe("pending");
});

test("a loop of timers that nothing answers parks after maxTimers, and the test says so", async () => {
  const run = await testWorkflow(
    caseRun(async (workflow) => {
      for (let round = 1; ; round++) await workflow.sleep(`nudge-${round}`, "1h");
    }),
    { ...startCase, maxTimers: 5 },
  );
  expect(run.ending.kind).toBe("parked");
  expect(() => run.value).toThrow("skipped to 5 timers (maxTimers)");
  expect(run.timers.filter((t) => t.state === "fired")).toHaveLength(5);
});

test("workflow.now() and the events a test sends follow the test's clock", async () => {
  const run = await testWorkflow(
    caseRun(async (workflow) => {
      const before = workflow.now().getTime();
      await workflow.sleep("follow-up", "14d");
      const [started] = await workflow.receive();
      return {
        days: Math.round((workflow.now().getTime() - before) / DAY),
        event: started?.name ?? null,
      };
    }),
    startCase,
  );
  expect(run.value).toEqual({ days: 14, event: "dd.changes" });
  // Taken by its derived id, named beside it; never written as an event.
  const timer = run.run.find((line) => line.kind === "timer");
  expect(timer).toMatchObject({ name: "follow-up@sleep", when: "14d" });
  expect(Date.parse(timer?.kind === "timer" ? timer.due : "") - Date.now()).toBeGreaterThan(
    13 * DAY,
  );
  expect(run.run.find((line) => line.kind === "race")).toMatchObject({
    name: "follow-up",
    took: [{ timer: "follow-up@sleep" }],
  });
  expect(run.events.map((line) => line.name)).toEqual(["dd.changes"]);
});

const followUp = defineWorkflow({
  meta: { name: "follow-up", description: "Releases, waits fourteen days, and checks." },
  async run(workflow) {
    await workflow.stage("release", async () => undefined);
    const released = workflow.now().getTime();
    await workflow.sleep("follow-up", "14d");
    await workflow.stage("check", async () => undefined);
    return Math.round((workflow.now().getTime() - released) / DAY);
  },
});

test("a workflow without events sleeps: on the test's clock in no time, or parks at maxTimers 0", async () => {
  expect((await testWorkflow(followUp)).value).toBe(14);
  const parked = await testWorkflow(followUp, { maxTimers: 0 });
  expect(parked.ending).toMatchObject({ kind: "parked", until: expect.any(String) });
  expect(parked.stages.map((line) => line.name)).toEqual(["release"]);
});

test("a workflow without events waits for its timer in its process, as awf run runs it", async () => {
  const run = await startPlain(
    defineWorkflow({
      meta: { name: "nap", description: "Sleeps a moment." },
      async run(workflow) {
        await workflow.sleep("nap", new Date(workflow.now().getTime() + 150));
        return "rested";
      },
    }),
  );
  expect(run.value).toBe("rested");
  expect(run.ms).toBeGreaterThanOrEqual(140);
});

test("a workflow without events races and selects in its process too: it never parks", async () => {
  const run = await startPlain(
    defineWorkflow({
      meta: { name: "race", description: "Races two timers, then selects on a third." },
      async run(workflow) {
        const at = (ms: number) => new Date(workflow.now().getTime() + ms);
        const first = await workflow.race("first", {
          soon: workflow.timer("soon", at(100)),
          late: workflow.timer("late", at(60_000)),
        });
        const due = at(50);
        for await (const next of workflow.select({ due: workflow.at(() => due) }))
          if (next.due) break;
        return first.key;
      },
    }),
  );
  expect(run.value).toBe("soon");
  expect(run.ms).toBeGreaterThanOrEqual(90);
});

test("a workflow without events receives its due timer in its process", async () => {
  const run = await startPlain(
    defineWorkflow({
      meta: { name: "receive", description: "Receives a timer's end." },
      async run(workflow) {
        workflow.timer("soon", new Date(workflow.now().getTime() + 100));
        const [due] = await workflow.receive();
        return `${due?.name} from ${due?.from}`;
      },
    }),
  );
  expect(run.value).toBe("timer:due from soon");
  expect(run.ms).toBeGreaterThanOrEqual(90);
});

async function startPlain(workflow: RunnableWorkflow<null, string>) {
  const started = Date.now();
  const result = await runNew(workflow, null, {
    runRoot: runDirs.tempRunDir(),
    runtime: {
      aliases: {},
      host: createSingleSessionHostFactory(createFakeAdapter({ script: () => ({}) })),
    },
  });
  return { value: result.value, ms: Date.now() - started };
}
