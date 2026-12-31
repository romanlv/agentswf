import { afterAll, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunLine } from "@agentswf/contract/records";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { OPERATOR_ALIASES } from "./operator-aliases";
import { createRun } from "./runs";
import { caseRun, claimLines, createTempRunDirs, future, startCase, workflowOf } from "./testing";
import { runWorkflow } from "./workflow-runner";
import { answer } from "./workflow-testing";
import { runTest } from "./workflow-testing/run-test";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());

const lensSession: RunLine = {
  kind: "session",
  attempt: 1,
  at: "2026-12-01T10:00:00.000Z",
  agent: "lens",
  harness: "claude",
  session: "s1",
};

test("an agent is fresh until its first turn, whichever open returned it, and a set is no turn", async () => {
  const run = await runTest(
    workflowOf(async (wf) => {
      const agent = await wf.agents.open({ key: "lens", runtime: "claude" });
      const seen = [agent.fresh];
      await agent.set({ effort: "low" });
      seen.push(agent.fresh);
      await agent.run({ prompt: "Look." });
      seen.push(agent.fresh, (await wf.agents.open({ key: "lens", runtime: "claude" })).fresh);
      return seen;
    }),
    { agents: { lens: answer("seen") } },
  );
  expect(run.value).toEqual([true, true, false, false]);
});

test("a compaction with nothing to compact leaves an agent fresh", async () => {
  const run = await runTest(
    workflowOf(async (wf) => {
      const agent = await wf.agents.open({ key: "lens", runtime: "claude" });
      const { kind } = await agent.compact({ prompt: "Keep the plan." });
      return { kind, fresh: agent.fresh };
    }),
  );
  expect(run.value).toEqual({ kind: "failed", fresh: true });
});

test("a fork knows what its parent knew, so it is never fresh", async () => {
  const run = await runTest(
    workflowOf(async (wf) => {
      const parent = await wf.agents.open({ key: "reader", runtime: "claude" });
      await parent.run({ prompt: "Read." });
      return (await parent.fork({ key: "lens" })).fresh;
    }),
    { agents: { reader: answer("read") } },
  );
  expect(run.value).toBe(false);
});

test("a continue without events opens its agents fresh, though the stage they worked in is reused", async () => {
  const run = await runTest(
    workflowOf(async (wf) => {
      await wf.stage("review", async () => {});
      return (await wf.agents.open({ key: "lens", runtime: "claude" })).fresh;
    }),
    { earlier: { stages: { review: undefined }, run: [lensSession] } },
  );
  expect(run.value).toBe(true);
});

test("an event run's agent is fresh only where no session was kept for its key and harness", async () => {
  const run = await runTest(
    caseRun(async (wf) => {
      await wf.receive();
      const kept = await wf.agents.open({ key: "lens", runtime: "claude" });
      const typo = await wf.agents.open({ key: "lnes", runtime: "claude" });
      return { kept: kept.fresh, typo: typo.fresh };
    }),
    { ...startCase, earlier: { run: [lensSession] } },
  );
  expect(run.value).toEqual({ kept: false, typo: true });

  const switched = await runTest(
    caseRun(async (wf) => {
      await wf.receive();
      return (await wf.agents.open({ key: "lens", runtime: "codex" })).fresh;
    }),
    { ...startCase, earlier: { run: [lensSession] } },
  );
  expect(switched.value).toBe(true);
});

test("after a crash an event run's agent is fresh, and the run's log says it starts anew", async () => {
  const seen: boolean[] = [];
  const workflow = caseRun(async (wf) => {
    await (await wf.agents.open({ key: "mute", runtime: "codex" })).run({ prompt: "Look." });
    const lens = await wf.agents.open({ key: "lens", runtime: "codex" });
    seen.push(lens.fresh);
    await lens.run({ prompt: "Look." });
    await wf.agents.open({ key: `new-${seen.length}`, runtime: "codex" });
    await wf.receive({ label: "next" });
    return null;
  });
  const runRoot = dirs.tempRunDir();
  const run = await createRun(runRoot, {
    id: "k",
    workflow: workflow.meta.name,
    argv: [],
    cwd: process.cwd(),
    sandbox: null,
  });
  const attempt = async (n: number, resumeSessions: boolean) => {
    const logs: string[] = [];
    const fake = createFakeAdapter({
      harnesses: ["codex"],
      continues: true,
      script: () => ({ transcript: "seen" }),
    });
    const ended = runWorkflow(workflow, null, {
      runRoot,
      run: {
        dir: run.dir,
        id: "k",
        ...(await claimLines(run.dir, n)),
        events: true,
        resumeSessions,
        park: async () => undefined,
      },
      runtime: { aliases: OPERATOR_ALIASES, host: createSingleSessionHostFactory(fake) },
      deadline: future(),
      onLog: (message) => logs.push(message),
    });
    await expect(ended).rejects.toThrow("parked");
    return logs.filter((line) => line.includes("new session"));
  };
  expect(await attempt(1, true)).toEqual([]);
  const recorded = join(run.dir, "run.jsonl");
  const lines = (await readFile(recorded, "utf8")).split("\n");
  const unnamed = lines.filter((line) => !/"kind":"session".*"agent":"mute"/.test(line));
  expect(unnamed.length).toBeLessThan(lines.length);
  await writeFile(recorded, unnamed.join("\n"));
  expect(await attempt(2, true)).toEqual([
    "agent mute starts a new session: none was recorded for it",
  ]);
  expect(await attempt(3, false)).toEqual([
    "agent mute starts a new session: the attempt before this one crashed, and its session isn't resumed",
    "agent lens starts a new session: the attempt before this one crashed, and its session isn't resumed",
  ]);
  expect(seen).toEqual([true, false, true]);
});
