import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AgentRef,
  choice,
  type Duration,
  defineWorkflow,
  type HarnessAllowance,
  type JsonValue,
  type RuntimeSelection,
  score,
  yesNo,
} from "@agentswf/contract/workflow";
import Type from "typebox";
import type { RunnableWorkflow } from "../workflow-runner";
import { answer, noAnswer, testWorkflow } from ".";
import { runTest } from "./run-test";

const PLAN = Type.Object({ steps: Type.Array(Type.String()) }, { additionalProperties: false });
const STATUS = Type.Object(
  { step: Type.Integer(), state: Type.Union([Type.Literal("done"), Type.Literal("stuck")]) },
  { additionalProperties: false },
);
const VERDICT = Type.Object(
  { ready: Type.Boolean(), notes: Type.Array(Type.String(), { minItems: 1 }) },
  { additionalProperties: false },
);

function workflowOf<Args extends JsonValue, Result extends JsonValue>(
  run: RunnableWorkflow<Args, Result>["run"],
): RunnableWorkflow<Args, Result> {
  return { meta: { name: "test", description: "a test" }, run };
}

/** Plans, reports each step, and summarizes: one agent asked three schemas in one session. */
const builder = workflowOf<{ task: string }, { done: number; summary: string }>(
  async (workflow, { task }) => {
    const agent = await workflow.agents.open({ key: "builder", runtime: "codex" });
    const plan = await agent.run({ prompt: `Plan ${task}.\nKeep it short.`, schema: PLAN });
    if (plan.outcome.kind !== "answered") throw new Error(`no plan: ${plan.outcome.kind}`);
    const { steps } = plan.outcome.value as { steps: string[] };
    let done = 0;
    for (const [step, name] of steps.entries()) {
      const status = await agent.run({ prompt: `Do step ${step}: ${name}.`, schema: STATUS });
      if (status.outcome.kind === "answered") done += 1;
    }
    const summary = await agent.run({ prompt: "Summarize what you did." });
    return {
      done,
      summary: summary.outcome.kind === "answered" ? summary.outcome.value : summary.outcome.kind,
    };
  },
);

/** One turn, and how it ended. */
const solo = (options: { schema?: boolean; runtime?: RuntimeSelection } = {}) =>
  workflowOf<null, JsonValue>(async (workflow): Promise<JsonValue> => {
    const agent = await workflow.agents.open({ key: "solo", runtime: options.runtime ?? "codex" });
    const { outcome } = options.schema
      ? await agent.run({ prompt: "Review.", label: "review", schema: VERDICT })
      : await agent.run({ prompt: "Say hello." });
    if (outcome.kind === "answered") return { kind: outcome.kind, value: outcome.value };
    return { kind: outcome.kind, reason: outcome.reason };
  });

/** A review per lens, in parallel; a lens without an answer fails the whole review. */
const lenses = workflowOf<{ lenses: string[] }, JsonValue[]>(async (workflow, args) =>
  workflow.parallel(args.lenses, async (lens) => {
    const agent = await workflow.agents.open({ key: `review-${lens}`, runtime: "codex" });
    const { outcome } = await agent.run({ prompt: `Review for ${lens}.`, schema: VERDICT });
    if (outcome.kind !== "answered") throw new Error(`${lens}: ${outcome.kind}`);
    return outcome.value;
  }),
);

const ok = { ready: true, notes: ["fine"] };

describe("testWorkflow", () => {
  test("a list answers turn by turn, each entry with its own schema, text included", async () => {
    const run = await runTest(builder, {
      args: { task: "a cache" },
      agents: {
        builder: [
          answer(PLAN, { steps: ["add", "invalidate"] }),
          answer(STATUS, { step: 0, state: "done" }),
          answer(STATUS, (turn) => ({ step: turn.n - 2, state: "done" })),
          answer("Added a cache."),
        ],
      },
    });
    expect(run.value).toEqual({ done: 2, summary: "Added a cache." });
    expect(run.turnsOf("builder").map((turn) => [turn.n, turn.outcome])).toEqual([
      [1, "answered"],
      [2, "answered"],
      [3, "answered"],
      [4, "answered"],
    ]);
    // The prompt as the workflow wrote it, not as the engine wrapped it.
    expect(run.turns[0]!.prompt).toBe("Plan a cache.\nKeep it short.");
    expect(run.turns[3]!.schema).toBeUndefined();
    expect(run.agents).toEqual([
      {
        key: "builder",
        execution: { harness: "codex", model: "gpt-6.2-sol", alias: "codex" },
      },
    ]);
  });

  test("a single answer meets every turn, and one never used passes", async () => {
    const twice = workflowOf<null, JsonValue[]>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
      const answers: JsonValue[] = [];
      for (const label of ["first", "second"]) {
        const { outcome } = await agent.run({ prompt: "Review.", label, schema: VERDICT });
        answers.push(outcome.kind === "answered" ? outcome.value : outcome.kind);
      }
      return answers;
    });
    const run = await runTest(twice, {
      agents: { solo: answer(VERDICT, ok), unused: answer("never asked") },
    });
    expect(run.value).toEqual([ok, ok]);
    expect(run.turns.map(({ n, nudge, label }) => ({ n, nudge, label }))).toEqual([
      { n: 1, nudge: false, label: "first" },
      { n: 2, nudge: false, label: "second" },
    ]);
  });

  describe("each reply ends the turn its way", () => {
    for (const [name, given, kind] of [
      ["blocked", noAnswer.blocked("a permission prompt"), "blocked"],
      ["failed", noAnswer.failed("harness crashed"), "failed"],
      ["timedOut", noAnswer.timedOut(), "timed-out"],
    ] as const) {
      test(name, async () => {
        const run = await runTest(solo({ schema: true }), { agents: { solo: given } });
        expect(run.value).toMatchObject({ kind });
        expect(run.turns.map((turn) => turn.outcome)).toEqual([kind]);
      });
    }

    test("silent: the engine nudges once, and the reply ends the nudge too", async () => {
      const run = await runTest(solo({ schema: true }), {
        agents: { solo: noAnswer.silent() },
      });
      expect(run.value).toMatchObject({ kind: "unanswered" });
      expect(run.turns.map((turn) => [turn.n, turn.nudge, turn.outcome])).toEqual([
        [1, false, "unanswered"],
        [1, true, "unanswered"],
      ]);
    });

    test("a function sees the nudge and can answer it", async () => {
      const run = await runTest(solo({ schema: true }), {
        agents: { solo: answer(VERDICT, (turn) => (turn.nudge ? ok : noAnswer.silent())) },
      });
      expect(run.value).toEqual({ kind: "answered", value: ok });
      expect(run.turns.map((turn) => [turn.nudge, turn.outcome])).toEqual([
        [false, "unanswered"],
        [true, "answered"],
      ]);
    });

    test("needsLogin: the turn fails with login set, unnudged, and the workflow can stop on it", async () => {
      const run = await runTest(
        workflowOf<null, JsonValue>(async (workflow) => {
          const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
          const { outcome } = await agent.run({ prompt: "Review.", schema: VERDICT });
          if (outcome.kind === "failed" && outcome.login) workflow.stop(outcome.reason);
          return outcome.kind;
        }),
        { agents: { solo: noAnswer.needsLogin() } },
      );
      expect(run.turns.map((turn) => [turn.nudge, turn.outcome])).toEqual([[false, "failed"]]);
      expect(run.ending).toMatchObject({
        kind: "stopped",
        reason: expect.stringMatching(/^codex needs a login: run `codex login`/),
      });

      const seen = await runTest(
        workflowOf<null, JsonValue>(async (workflow) => {
          const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
          const { outcome } = await agent.run({ prompt: "Review." });
          return outcome.kind === "failed" ? (outcome.login ?? null) : null;
        }),
        { agents: { solo: noAnswer.needsLogin("openai") } },
      );
      expect(seen.value).toEqual({
        harness: "codex",
        provider: "openai",
        run: "run `codex login`",
      });
    });

    test("hang holds the turn until the engine cancels it: parallel's fail-fast", async () => {
      const cancelled: string[] = [];
      // A barrier: the fast lens fails only once the slow one is under way.
      const { promise: slowStarted, resolve: started } = Promise.withResolvers<void>();
      const run = await runTest(lenses, {
        args: { lenses: ["fast", "slow"] },
        agents: {
          "review-fast": answer(VERDICT, async () => {
            await slowStarted;
            return noAnswer.failed();
          }),
          "review-slow": answer(VERDICT, (turn) => {
            turn.signal.addEventListener("abort", () => cancelled.push(turn.agent));
            started();
            return noAnswer.hang();
          }),
        },
      });
      expect(() => run.value).toThrow("fast: failed");
      expect(cancelled).toEqual(["review-slow"]);
    });
  });

  test("a script still deciding when its turn is cancelled is let go, as cancelled", async () => {
    const { promise: slowStarted, resolve: started } = Promise.withResolvers<void>();
    const run = await runTest(lenses, {
      args: { lenses: ["fast", "slow"] },
      agents: {
        "review-fast": answer(VERDICT, async () => {
          await slowStarted;
          return noAnswer.failed();
        }),
        "review-slow": answer(VERDICT, () => {
          started();
          return new Promise(() => undefined);
        }),
      },
    });
    expect(() => run.value).toThrow("fast: failed");
    expect(run.turnsOf("review-slow").map((turn) => turn.outcome)).toEqual(["cancelled"]);
  });

  test("runtimes adds aliases beside awf run's, and one of the same name replaces it", async () => {
    const two = workflowOf<null, string[]>(async (workflow) => {
      const agents = await Promise.all(
        ["claude", "cheap"].map((runtime) => workflow.agents.open({ key: runtime, runtime })),
      );
      return agents.map((agent) => agent.execution.model);
    });
    const run = await runTest(two, {
      runtimes: { cheap: { harness: "codex", model: "mini" } },
    });
    expect(run.value).toEqual(["sonnet", "mini"]);
    const replaced = await runTest(two, {
      runtimes: {
        claude: { harness: "claude", model: "opus" },
        cheap: { harness: "codex", model: "mini" },
      },
    });
    expect(replaced.value).toEqual(["opus", "mini"]);
  });

  test("timeout is the run's deadline", async () => {
    const remaining = workflowOf<null, number>(
      async (workflow) => (workflow.deadline?.getTime() ?? Number.NaN) - Date.now(),
    );
    const run = await runTest(remaining, { timeout: "1m" });
    expect(run.value).toBeGreaterThan(55_000);
    expect(run.value).toBeLessThanOrEqual(60_000);
  });

  test("a function that returns nothing fails the test", async () => {
    await expect(
      runTest(solo(), {
        agents: { solo: answer((() => undefined) as unknown as () => string) },
      }),
    ).rejects.toThrow(/agent "solo" turn 1: its script returned nothing/);
  });

  test("the workflow's cwd, its log lines and what each agent was opened with", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "awf-test-cwd-"));
    const skill = join(cwd, "skills", "notes");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "---\nname: notes\ndescription: Take notes.\n---\n");
    try {
      const opened = workflowOf<null, string>(async (workflow) => {
        workflow.log("opening", { skill: "notes" });
        await workflow.agents.open({
          key: "noter",
          runtime: "claude",
          instructions: "Take notes.",
          skills: [{ path: skill }],
        });
        return workflow.cwd;
      });
      const run = await runTest(opened, { cwd });
      expect(run.value).toBe(cwd);
      expect(run.logs).toContainEqual({ message: "opening", fields: { skill: "notes" } });
      expect(run.agents).toEqual([
        {
          key: "noter",
          execution: { harness: "claude", model: "sonnet", alias: "claude" },
          instructions: "Take notes.",
          skills: ["notes"],
        },
      ]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  describe("run.ending is how the attempt ended, as present and report get it", () => {
    const shipping = workflowOf<null, string>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
      let ready = false;
      await workflow.stage("plan", async () => {
        const { outcome } = await agent.run({ prompt: "Plan.", schema: VERDICT });
        if (!outcome.answered) return workflow.stop(`no plan: ${outcome.kind}`);
        ready = (outcome.value as { ready: boolean }).ready;
      });
      if (!ready) throw new Error("not ready");
      return "shipped";
    });

    test("completed, with its value and stages", async () => {
      const run = await runTest(shipping, { agents: { solo: answer(VERDICT, ok) } });
      expect(run.ending).toEqual({
        kind: "completed",
        value: "shipped",
        stages: [expect.objectContaining({ stage: "plan", outcome: "succeeded" })],
      });
    });

    test("stopped, in its stage, with why and the command that goes on", async () => {
      const run = await runTest(shipping, { agents: { solo: noAnswer.blocked() } });
      expect(run.ending).toEqual({
        kind: "stopped",
        stage: "plan",
        reason: "no plan: blocked",
        stages: [expect.objectContaining({ stage: "plan", outcome: "stopped" })],
        continue: "awf run test --id test --continue",
      });
    });

    test("failed, with what the workflow threw", async () => {
      const run = await runTest(shipping, {
        agents: { solo: answer(VERDICT, { ready: false, notes: ["no tests"] }) },
      });
      expect(run.ending).toMatchObject({ kind: "failed", reason: "not ready" });
      expect(run.ending).not.toHaveProperty("stage");
      expect(() => run.value).toThrow("not ready");
    });

    test("timed out at the test's timeout", async () => {
      // Waits on more than the turn, which ends at the same deadline and would let it stop first.
      const hanging = workflowOf<null, null>(async (workflow) => {
        const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
        await workflow.stage("plan", async () => {
          await agent.run({ prompt: "Plan." });
          await new Promise(() => {});
        });
        return null;
      });
      const run = await runTest(hanging, { agents: { solo: noAnswer.hang() }, timeout: "0.5s" });
      expect(run.ending).toMatchObject({ kind: "timed-out", stage: "plan" });
      expect(run.turns.map((turn) => turn.outcome)).toEqual(["timed-out"]);
    });

    test.each([
      ["between stages", undefined],
      ["in a stage", "plan"],
    ])("a stop %s once the run's deadline has passed is timed out", async (_, stage) => {
      const stopping = workflowOf<null, null>(async (workflow) => {
        const stop = () => {
          // Holds the event loop, so the stop always comes before the run's own timer.
          while (Date.now() < workflow.deadline!.getTime());
          return workflow.stop("out of time");
        };
        await (stage === undefined ? stop() : workflow.stage(stage, async () => stop()));
        return null;
      });
      const { ending } = await runTest(stopping, { agents: {}, timeout: "0.5s" });
      expect(ending).toMatchObject({ kind: "timed-out", ...(stage ? { stage } : {}) });
    });
  });

  describe("a turn's outcome is the one the engine recorded for its operation", () => {
    const hanging = (timeout?: Duration) =>
      workflowOf<null, string>(async (workflow) => {
        const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
        const { outcome } = await agent.run({
          prompt: "Review.",
          ...(timeout === undefined ? {} : { timeout }),
        });
        return outcome.kind;
      });

    test("a hang past its turn's deadline is timed-out", async () => {
      const run = await runTest(hanging("0.5s"), { agents: { solo: noAnswer.hang() } });
      expect(run.value).toBe("timed-out");
      expect(run.turns.map((turn) => turn.outcome)).toEqual(["timed-out"]);
    });

    test("a hang a sibling's failure ends is cancelled", async () => {
      const siblings = workflowOf<null, JsonValue>(async (workflow) =>
        workflow.parallel(["slow", "broken"], async (key) => {
          const agent = await workflow.agents.open({ key, runtime: "codex" });
          const { outcome } = await agent.run({ prompt: "Go." });
          if (!outcome.answered) throw new Error(`${key}: ${outcome.kind}`);
          return outcome.value;
        }),
      );
      const run = await runTest(siblings, {
        agents: { slow: noAnswer.hang(), broken: noAnswer.failed() },
      });
      expect(() => run.value).toThrow("broken: failed");
      expect(run.turnsOf("slow").map((turn) => turn.outcome)).toEqual(["cancelled"]);
      expect(run.turnsOf("broken").map((turn) => turn.outcome)).toEqual(["failed"]);
    });

    test("needsLogin is failed, and interrupted cancelled", async () => {
      const login = await runTest(hanging(), {
        agents: { solo: noAnswer.needsLogin() },
      });
      expect(login.turns.map((turn) => turn.outcome)).toEqual(["failed"]);
      const interrupted = await runTest(
        workflowOf<null, string>(async (workflow) => {
          const me = await workflow.agents.caller({ key: "me" });
          return me ? (await me.run({ prompt: "Fix it." })).outcome.kind : "no caller";
        }),
        {
          agents: { me: noAnswer.interrupted() },
          caller: { harness: "claude", model: "claude-opus-5-5" },
        },
      );
      expect(interrupted.value).toBe("cancelled");
      expect(interrupted.turns.map((turn) => turn.outcome)).toEqual(["cancelled"]);
    });

    test("a silent turn its nudge answers is unanswered, then answered", async () => {
      const run = await runTest(hanging(), {
        agents: { solo: answer((turn) => (turn.nudge ? "done" : noAnswer.silent())) },
      });
      expect(run.value).toBe("answered");
      expect(run.turns.map((turn) => [turn.nudge, turn.outcome])).toEqual([
        [false, "unanswered"],
        [true, "answered"],
      ]);
    });
  });

  describe("scripts are found by key", () => {
    test("an exact key wins over a pattern", async () => {
      const run = await runTest(lenses, {
        args: { lenses: ["a", "b"] },
        agents: {
          "review-*": answer(VERDICT, ok),
          "review-b": answer(VERDICT, { ready: false, notes: ["b"] }),
        },
      });
      expect(run.value).toEqual([ok, { ready: false, notes: ["b"] }]);
    });

    test("a pattern's list is walked per agent", async () => {
      const run = await runTest(lenses, {
        args: { lenses: ["a", "b"] },
        agents: {
          "review-*": [answer(VERDICT, (turn) => ({ ready: true, notes: [turn.agent] }))],
        },
      });
      expect(run.value).toEqual([
        { ready: true, notes: ["review-a"] },
        { ready: true, notes: ["review-b"] },
      ]);
    });

    test("two patterns matching one key fail the test", async () => {
      await expect(
        runTest(lenses, {
          args: { lenses: ["a"] },
          agents: { "review-*": answer(VERDICT, ok), "*-a": answer(VERDICT, ok) },
        }),
      ).rejects.toThrow(/agent "review-a" turn 1: it matches "review-\*" and "\*-a"/);
    });

    test("an agent with no script fails the test, naming what is scripted", async () => {
      await expect(runTest(solo(), { agents: { reviewer: answer("hi") } })).rejects.toThrow(
        /agent "solo" turn 1: no script for it; scripted: "reviewer". It was asked: Say hello\./,
      );
    });
  });

  describe("a list is strict", () => {
    test("an empty list is refused", async () => {
      await expect(runTest(solo(), { agents: { solo: [] } })).rejects.toThrow(
        /agents\["solo"\] is an empty list/,
      );
    });

    test("a pattern's list no agent matched fails the test", async () => {
      await expect(
        runTest(solo(), { agents: { solo: answer("hi"), "ghost:*": [answer("boo")] } }),
      ).rejects.toThrow(/no agent matching "ghost:\*" was asked; its script has 1 turn/);
    });

    test("an unfinished list's message keeps what the workflow threw", async () => {
      const quits = workflowOf<null, null>(async (workflow) => {
        const agent = await workflow.agents.open({ key: "solo", runtime: "codex" });
        await agent.run({ prompt: "Say hello." });
        throw new Error("the workflow gave up");
      });
      await expect(
        runTest(quits, { agents: { solo: [answer("hi"), answer("again")] } }),
      ).rejects.toThrow(
        /was asked 1 turn; its script has 2\nthe workflow threw: the workflow gave up/,
      );
    });

    test("a turn past its end fails the test", async () => {
      await expect(
        runTest(builder, {
          args: { task: "x" },
          agents: { builder: [answer(PLAN, { steps: ["one"] })] },
        }),
      ).rejects.toThrow(/agent "builder" turn 2: its script has 1 turn\. It was asked: Do step 0/);
    });

    test("an entry never reached fails the test", async () => {
      await expect(
        runTest(solo(), { agents: { solo: [answer("hi"), answer("again")] } }),
      ).rejects.toThrow(/agent "solo" was asked 1 turn; its script has 2/);
    });

    test("a list for an agent never opened fails the test", async () => {
      await expect(
        runTest(solo(), { agents: { solo: answer("hi"), ghost: [answer("boo")] } }),
      ).rejects.toThrow(/agent "ghost" was never asked; its script has 1 turn/);
    });
  });

  describe("an answer is checked against what the turn asks", () => {
    test("a schema other than the turn's fails the test, naming both", async () => {
      await expect(
        runTest(solo({ schema: true }), {
          agents: { solo: answer(PLAN, { steps: [] }) },
        }),
      ).rejects.toThrow(
        /agent "solo" turn 1: it asks for \{.*"notes".*; its script answers \{.*"steps"/,
      );
    });

    test("text for a turn that asks for a schema fails the test", async () => {
      await expect(
        runTest(solo({ schema: true }), { agents: { solo: answer("ready") } }),
      ).rejects.toThrow(/its script answers text/);
    });

    test("equal TypeBox schemas with their properties in another order match", async () => {
      const swapped = Type.Object(
        { notes: Type.Array(Type.String(), { minItems: 1 }), ready: Type.Boolean() },
        { additionalProperties: false },
      );
      const run = await runTest(solo({ schema: true }), {
        agents: { solo: answer(swapped, ok) },
      });
      expect(run.value).toEqual({ kind: "answered", value: ok });
    });

    test("an equal schema built in another key order matches", async () => {
      const reordered = {
        additionalProperties: false,
        required: ["ready", "notes"],
        properties: {
          notes: { minItems: 1, items: { type: "string" }, type: "array" },
          ready: { type: "boolean" },
        },
        type: "object",
      } as const;
      const run = await runTest(solo({ schema: true }), {
        agents: { solo: answer(reordered, ok) },
      });
      expect(run.value).toEqual({ kind: "answered", value: ok });
    });

    test("an answer the schema refuses fails the test with the schema's error", async () => {
      const empty = { ready: true, notes: [] as string[] };
      await expect(
        runTest(solo({ schema: true }), { agents: { solo: answer(VERDICT, empty) } }),
      ).rejects.toThrow(
        /agent "solo" turn 1: the schema refused its script's answer: [\s\S]*notes/,
      );
    });
  });

  test("a fake's file in turn.cwd is what the workflow reads", async () => {
    const reader = workflowOf<null, string>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "writer", runtime: "codex" });
      const { outcome } = await agent.run({ prompt: "Write notes.md.", schema: PLAN });
      if (outcome.kind !== "answered") throw new Error(outcome.kind);
      return readFileSync(join(workflow.cwd, "notes.md"), "utf8");
    });
    const run = await runTest(reader, {
      agents: {
        writer: answer(PLAN, (turn) => {
          writeFileSync(join(turn.cwd, "notes.md"), "written by the fake");
          return { steps: [] };
        }),
      },
    });
    expect(run.value).toBe("written by the fake");
  });

  test("an agent in a sandbox is recorded with its sandbox: key, provider, settings and domains", async () => {
    const boxed = workflowOf<null, string>(async (workflow) => {
      const box = await workflow.sandboxes.open({
        key: "team",
        write: ["."],
        read: ["/etc/hosts"],
        network: ["registry.npmjs.org"],
        docker: { image: "node:24" },
      });
      const inBox = await workflow.agents.open({ key: "inside", runtime: "codex", sandbox: box });
      const own = await workflow.agents.open({
        key: "own",
        runtime: { harness: "codex", model: "m", placement: "headless" },
        sandbox: { srt: {} },
      });
      await inBox.run({ prompt: "Hi." });
      await own.run({ prompt: "Hi." });
      return "done";
    });
    const run = await runTest(boxed, { agents: { "*": answer("hello") } });
    expect(run.value).toBe("done");
    const team = run.agentOf("inside").sandbox!;
    expect(team).toEqual({
      key: "team",
      provider: "docker",
      spec: {
        cwd: team.spec.cwd,
        // Paths are recorded as the sandbox gets them: absolute, links resolved.
        read: [realpathSync("/etc/hosts")],
        write: [team.spec.cwd],
        network: ["registry.npmjs.org"],
        docker: { image: "node:24" },
      },
      domains: expect.arrayContaining(["registry.npmjs.org", "chatgpt.com"]),
    });
    expect(run.agentOf("own").sandbox).toMatchObject({
      key: "agent:own",
      provider: "srt",
      spec: { read: [], write: [], network: [], srt: {} },
    });
    expect(run.agentOf("own").sandbox!.domains).not.toContain("registry.npmjs.org");
    expect(() => run.agentOf("ghost")).toThrow(
      'no agent "ghost" was opened; opened: "inside", "own"',
    );
  });

  test("an agent needs no harness on PATH and no login, in a sandbox or in a home of its own", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "awf-test-cwd-"));
    const skill = join(cwd, "skills", "notes");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "---\nname: notes\ndescription: Take notes.\n---\n");
    // Outside the sandbox's cwd, where harness state may not lie.
    const missing = join(mkdtempSync(join(tmpdir(), "awf-test-homes-")), "no-logins");
    const names = ["PATH", "CODEX_HOME", "PI_CODING_AGENT_DIR", "CURSOR_CONFIG_DIR"];
    const tokens = ["CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY"];
    const saved = Object.fromEntries(
      [...names, ...tokens].map((name) => [name, process.env[name]]),
    );
    Object.assign(process.env, {
      PATH: "/usr/bin:/bin",
      CODEX_HOME: missing,
      PI_CODING_AGENT_DIR: missing,
      CURSOR_CONFIG_DIR: missing,
    });
    for (const name of tokens) delete process.env[name];
    try {
      const harnesses = [
        { harness: "codex", model: "m" },
        { harness: "pi", model: "openai-codex/m" },
        { harness: "claude", model: "m" },
        { harness: "cursor", model: "m" },
      ] as const;
      const boxed = workflowOf<null, string>(async (workflow) => {
        const host = await workflow.agents.open({
          key: "host",
          runtime: { harness: "codex", model: "m", placement: "headless" },
          skills: [{ path: skill }],
        });
        await host.run({ prompt: "Hi." });
        for (const runtime of harnesses) {
          const agent = await workflow.agents.open({
            key: runtime.harness,
            runtime: { ...runtime, placement: "headless" },
            sandbox: { srt: {} },
          });
          await agent.run({ prompt: "Hi." });
        }
        return "done";
      });
      const run = await runTest(boxed, { cwd, agents: { "*": answer("hello") } });
      expect(run.value).toBe("done");
      expect(run.agentOf("codex").sandbox!.domains).toContain("chatgpt.com");
      expect(run.agentOf("claude").sandbox!.domains).toContain("api.anthropic.com");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(cwd, { recursive: true, force: true });
      rmSync(dirname(missing), { recursive: true, force: true });
    }
  });

  test("a headless claude runs as the real host runs it, with no consent to give", async () => {
    const runtime = { harness: "claude", model: "m", placement: "headless" } as const;
    const run = await runTest(solo({ runtime }), { agents: { solo: answer("hi") } });
    expect(run.value).toMatchObject({ kind: "answered", value: "hi" });
  });

  describe("a stuck test fails, it doesn't hang", () => {
    test("a script that never settles", async () => {
      await expect(
        runTest(solo(), {
          stall: "1s",
          agents: { solo: answer(() => new Promise<string>(() => undefined)) },
        }),
      ).rejects.toThrow(
        /the run stalled: nothing started or ended for 1000 ms; in flight: "solo" turn 1/,
      );
    });

    test("a hang nothing cancels", async () => {
      await expect(
        runTest(solo(), { stall: "1s", agents: { solo: noAnswer.hang() } }),
      ).rejects.toThrow(/the run stalled.*in flight: "solo" turn 1$/);
    });
  });

  test("a process held up for longer than stall has not stalled", async () => {
    const run = await runTest(solo(), {
      stall: "0.2s",
      agents: {
        solo: answer(() => {
          Bun.sleepSync(300);
          return "ok";
        }),
      },
    });
    expect(run.ending.kind).toBe("completed");
  });

  test("reading the value of a run whose workflow threw throws, with the throw as the cause", async () => {
    const run = await runTest(
      workflowOf<null, null>(async () => {
        throw new Error("the workflow gave up");
      }),
    );
    expect(() => run.value).toThrow("the workflow threw: the workflow gave up");
    expect(() => run.value).toThrow(
      expect.objectContaining({ cause: new Error("the workflow gave up") }),
    );
  });

  test("a workflow as defineWorkflow makes it runs as its meta and run alone do", async () => {
    const workflow = defineWorkflow({ ...solo(), prepare: () => null });
    const run = await testWorkflow(workflow, { agents: { solo: answer("hi") } });
    expect(run.value).toEqual({ kind: "answered", value: "hi" });
  });

  describe("allowance", () => {
    const read = workflowOf<string, JsonValue>((workflow, harness) => workflow.allowance(harness));

    test("reads what the test gives for the harness", async () => {
      const claude: HarnessAllowance = {
        harness: "claude",
        read: "plan",
        source: "claude /usage",
        windows: [{ id: "session", label: "Current session", usedPercent: 85 }],
      };
      const run = await runTest(read, { args: "claude", allowance: [claude] });
      expect(run.value).toEqual(claude);
    });

    test("a harness the test gives none reads none", async () => {
      const run = await runTest(read, { args: "codex" });
      expect(run.value).toEqual({
        harness: "codex",
        read: "none",
        reason: "the test gave no allowance for it",
      });
    });

    test("a harness awf doesn't know throws", async () => {
      const run = await runTest(read, { args: "emacs" });
      expect(() => run.value).toThrow("allowance: no harness emacs");
    });
  });

  describe("decisions", () => {
    const triage = workflowOf<{ ticket: string }, JsonValue>(async (workflow, { ticket }) => {
      const { answers } = await workflow.decisions.decide({
        key: "triage-1",
        model: "jev",
        state: { ticket },
        questions: {
          team: choice("Which team?", { payments: null, frontend: null }),
          bug: yesNo("Broken?"),
          urgency: score("How soon?", ["later", "now"]),
        },
      });
      return {
        team: answers.team.choice,
        bug: answers.bug.yes,
        urgency: answers.urgency.level,
      };
    });

    test("are answered in the author's terms, by key or pattern", async () => {
      const run = await runTest(triage, {
        args: { ticket: "Pay twice" },
        decisions: { "triage-*": { team: "payments", bug: true, urgency: 1 } },
      });
      expect(run.value).toEqual({ team: "payments", bug: 1, urgency: 1 });
      expect(run.decisions).toMatchObject([{ key: "triage-1", state: { ticket: "Pay twice" } }]);
    });

    test("a function of the request, with probabilities", async () => {
      const run = await runTest(triage, {
        args: { ticket: "Pay twice" },
        decisions: {
          "triage-1": (request) => ({
            team: { payments: 0.3, frontend: 0.7 },
            bug: JSON.stringify(request.state).includes("twice") ? 0.8 : 0.1,
            urgency: [0.9, 0.1],
          }),
        },
      });
      expect(run.value).toEqual({ team: "frontend", bug: 0.8, urgency: 0 });
    });

    test("an Error makes decide reject, as a provider failure does", async () => {
      const run = await runTest(triage, {
        args: { ticket: "t" },
        decisions: { "triage-1": new Error("provider down") },
      });
      expect(() => run.value).toThrow("provider down");
    });

    test("a script that throws fails the test", async () => {
      await expect(
        runTest(triage, {
          args: { ticket: "t" },
          decisions: {
            "triage-1": () => {
              throw new Error("oops");
            },
          },
        }),
      ).rejects.toThrow(/decision "triage-1": its script threw: oops/);
    });

    test("probabilities that are not a distribution fail the test", async () => {
      for (const team of <Record<string, number>[]>[
        { payments: 0.3 },
        { payments: 0.5, legal: 0.5 },
        { payments: 0.9, frontend: 0.9 },
      ]) {
        await expect(
          runTest(triage, {
            args: { ticket: "t" },
            decisions: { "triage-1": { team, bug: 0.5, urgency: 0 } },
          }),
        ).rejects.toThrow(/decision "triage-1": its script's answer is refused: question team: /);
      }
      await expect(
        runTest(triage, {
          args: { ticket: "t" },
          decisions: { "triage-1": { team: "payments", bug: 3, urgency: 0 } },
        }),
      ).rejects.toThrow(/question bug: no probability of yes/);
    });

    test("a distribution rounded as Jev's are, summing to 0.99, is one", async () => {
      const run = await runTest(triage, {
        args: { ticket: "t" },
        decisions: {
          "triage-1": {
            team: { payments: 0.5, frontend: 0.49 },
            bug: 1,
            urgency: 0,
          },
        },
      });
      expect(run.value).toMatchObject({ team: "payments" });
    });

    test("an unscripted decision fails the test", async () => {
      await expect(runTest(triage, { args: { ticket: "t" } })).rejects.toThrow(
        /decision "triage-1": no decision is scripted/,
      );
    });

    test("an answer of the wrong kind fails the test", async () => {
      await expect(
        runTest(triage, {
          args: { ticket: "t" },
          decisions: { "triage-1": { team: "legal", bug: true, urgency: 1 } },
        }),
      ).rejects.toThrow(/"team" is a choice question; its script answers "legal"/);
    });
  });
});

/** Plans, compacts with a focus, then builds: one agent carried across a compaction. */
const compacting = workflowOf<{ compactions: number }, JsonValue>(async (workflow, args) => {
  const agent = await workflow.agents.open({ key: "builder", runtime: "claude" });
  await agent.run({ prompt: "Plan a cache.", schema: PLAN });
  const outcomes: JsonValue[] = [];
  for (let n = 1; n <= args.compactions; n++) {
    const outcome = await agent.compact({
      prompt: `Keep the plan's decisions, round ${n}.`,
      timeout: "1m",
    });
    outcomes.push(
      outcome.kind === "answered"
        ? { kind: outcome.kind, value: outcome.value }
        : { kind: outcome.kind, reason: outcome.reason },
    );
  }
  const built = await agent.run({ prompt: "Build it.", schema: STATUS });
  return { compactions: outcomes, built: built.outcome.kind };
});

describe("testWorkflow compactions", () => {
  test("an unscripted compaction answers an empty summary, apart from the agent's turns", async () => {
    const run = await runTest(compacting, {
      args: { compactions: 1 },
      agents: {
        builder: [answer(PLAN, { steps: ["a"] }), answer(STATUS, { step: 0, state: "done" })],
      },
    });
    expect(run.value).toEqual({
      compactions: [{ kind: "answered", value: "" }],
      built: "answered",
    });
    expect(run.turnsOf("builder").map((turn) => turn.n)).toEqual([1, 2]);
    expect(run.compactionsOf("builder")).toEqual([
      {
        agent: "builder",
        n: 1,
        id: expect.any(String),
        focus: "Keep the plan's decisions, round 1.",
        outcome: "answered",
      },
    ]);
  });

  test("a scripted compaction answers its summary, or ends as its reply says", async () => {
    const run = await runTest(compacting, {
      args: { compactions: 3 },
      agents: {
        builder: [answer(PLAN, { steps: ["a"] }), answer(STATUS, { step: 0, state: "done" })],
      },
      compactions: {
        builder: [
          answer("kept the plan"),
          noAnswer.failed("nothing to compact"),
          noAnswer.silent(),
        ],
      },
    });
    expect(run.value).toEqual({
      compactions: [
        { kind: "answered", value: "kept the plan" },
        { kind: "failed", reason: "nothing to compact" },
        { kind: "failed", reason: "the harness did not confirm a compaction" },
      ],
      built: "answered",
    });
    expect(run.compactionsOf("builder").map((c) => c.outcome)).toEqual([
      "answered",
      "failed",
      "failed",
    ]);
  });

  test("a compaction that hangs past its deadline times out, and the agent goes on", async () => {
    const hanging = workflowOf<null, JsonValue>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "builder", runtime: "claude" });
      await agent.run({ prompt: "Plan it.", schema: STATUS });
      const compacted = await agent.compact({ prompt: "Keep everything.", timeout: "0.05s" });
      const built = await agent.run({ prompt: "Build it.", schema: STATUS });
      return { compacted: compacted.kind, built: built.outcome.kind };
    });
    const run = await runTest(hanging, {
      agents: { builder: answer(STATUS, { step: 0, state: "done" }) },
      compactions: { builder: noAnswer.hang() },
    });
    expect(run.value).toEqual({ compacted: "timed-out", built: "answered" });
    expect(run.compactionsOf("builder").map((c) => c.outcome)).toEqual(["timed-out"]);
  });

  test("each compaction gets its own id, bounded by the workflow's deadline", async () => {
    const defaults = workflowOf<null, JsonValue>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "builder", runtime: "claude" });
      await agent.run({ prompt: "Plan it.", schema: STATUS });
      const kinds = [];
      for (let n = 0; n < 2; n++) kinds.push((await agent.compact({ prompt: "Keep it." })).kind);
      return { kinds };
    });
    const run = await runTest(defaults, {
      agents: { builder: answer(STATUS, { step: 0, state: "done" }) },
      compactions: { builder: [answer("one"), answer("two")] },
    });
    expect(run.value).toEqual({
      kinds: ["answered", "answered"],
    });
    const [first, second] = run.compactionsOf("builder");
    expect(first?.id).not.toEqual(second?.id);
  });

  test("a compaction script left unfinished fails the test, named as a compaction", async () => {
    await expect(
      runTest(compacting, {
        args: { compactions: 1 },
        agents: {
          builder: [answer(PLAN, { steps: ["a"] }), answer(STATUS, { step: 0, state: "done" })],
        },
        compactions: { builder: [answer("one"), answer("two")] },
      }),
    ).rejects.toThrow(/agent "builder" was asked 1 compaction; its compaction script has 2/);
  });
  test("a compaction a real host would refuse is refused here too, whatever the script", async () => {
    const refusals = workflowOf<null, JsonValue>(async (workflow) => {
      const fresh = await workflow.agents.open({ key: "fresh", runtime: "claude" });
      const early = await fresh.compact({ prompt: "Keep it." });
      const cursor = await workflow.agents.open({
        key: "cursor",
        runtime: { harness: "cursor", model: "composer", placement: "headless" },
      });
      await cursor.run({ prompt: "Plan it.", schema: STATUS });
      const none = await cursor.compact({ prompt: "Keep it." });
      return [early, none].map((o) => (o.kind === "failed" ? o.reason : o.kind));
    });
    const run = await runTest(refusals, {
      agents: { cursor: answer(STATUS, { step: 0, state: "done" }) },
    });
    expect(run.value).toEqual([
      "there is nothing to compact before the first turn",
      expect.stringMatching(/^cursor has no compaction of its own: /),
    ]);
  });
  test("a fork is compacted before its first turn, as its session holds its parent's", async () => {
    const forking = workflowOf<null, JsonValue>(async (workflow) => {
      const parent = await workflow.agents.open({ key: "parent", runtime: "claude" });
      await parent.run({ prompt: "Plan it.", schema: STATUS });
      const fork = await parent.fork({ key: "fork" });
      return (await fork.compact({ prompt: "Keep the plan." })).kind;
    });
    const run = await runTest(forking, {
      agents: { parent: answer(STATUS, { step: 0, state: "done" }) },
    });
    expect(run.value).toBe("answered");
  });
});

describe("testWorkflow with effort and set", () => {
  const switching = workflowOf<null, JsonValue>(async (workflow) => {
    const reviewer = await workflow.agents.open({
      key: "reviewer",
      runtime: { alias: "codex", effort: "high" },
    });
    await reviewer.run({ prompt: "Review." });
    await reviewer.set({ model: "gpt-6-luna", effort: "low" });
    await reviewer.run({ prompt: "Summarise." });
    await reviewer.run({ prompt: "Check the fixes." });
    const again = await workflow.agents.open({
      key: "reviewer",
      runtime: { alias: "codex", effort: "high" },
    });
    return { same: again === reviewer, now: reviewer.execution };
  });

  test("each turn runs at the settings in force, and reopening with the original spec returns the agent", async () => {
    const run = await runTest(switching, {
      agents: { reviewer: answer("ok") },
    });
    expect(run.value).toEqual({
      same: true,
      now: { harness: "codex", model: "gpt-6-luna", effort: "low", alias: "codex" },
    });
    expect(run.turnsOf("reviewer").map(({ model, effort }) => [model, effort])).toEqual([
      ["gpt-6.2-sol", "high"],
      ["gpt-6-luna", "low"],
      ["gpt-6-luna", "low"],
    ]);
    expect(run.setsOf("reviewer")).toEqual([
      { agent: "reviewer", n: 1, model: "gpt-6-luna", effort: "low" },
    ]);
    expect(run.agentOf("reviewer").execution).toEqual({
      harness: "codex",
      model: "gpt-6.2-sol",
      effort: "high",
      alias: "codex",
    });
  });

  test("a level the harness lacks, and a switch it cannot make, are refused before any turn", async () => {
    const workflow = workflowOf<null, JsonValue>(async (workflow) => {
      const refusal = (promise: Promise<unknown>) =>
        promise.then(
          () => "accepted",
          (error: unknown) => String(error),
        );
      const level = await refusal(
        workflow.agents.open({ key: "a", runtime: { alias: "claude", effort: "ultracode" } }),
      );
      const cursor = await workflow.agents.open({
        key: "b",
        runtime: { harness: "cursor", model: "composer-2.5" },
      });
      return [
        level,
        await refusal(cursor.set({ model: "gpt-6-luna-high" })),
        await refusal(cursor.set({ effort: "high" })),
      ];
    });
    const run = await runTest(workflow);
    expect(run.value).toEqual([
      'Error: claude has no effort "ultracode"; its levels are low, medium, high, xhigh, max',
      expect.stringContaining("cursor tui agents cannot switch model or effort: not measured"),
      expect.stringContaining("cursor takes no effort: cursor names a model's effort in its id"),
    ]);
    expect(run.turns).toEqual([]);
    expect(run.sets).toEqual([]);
  });
});

/** Each step of a short procedure in the calling session, and how each ended. */
const steps = (prompts: string[], options: { timeout?: Duration } = {}) =>
  workflowOf<null, JsonValue>(async (workflow): Promise<JsonValue> => {
    const caller = await workflow.agents.caller({ key: "author" });
    if (!caller) return "no caller";
    const ended: JsonValue[] = [];
    for (const prompt of prompts) {
      const { outcome } = await caller.run({
        prompt,
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      });
      ended.push(outcome.kind === "answered" ? outcome.value : outcome.kind);
    }
    return ended;
  });

describe("testWorkflow with a calling session", () => {
  test("without one, agents.caller is null", async () => {
    const run = await runTest(steps(["Plan."]));
    expect(run.value).toBe("no caller");
    expect(run.agents).toEqual([]);
  });

  test("its turns run under the workflow's key, with the operator's harness and no model", async () => {
    const run = await runTest(steps(["Plan.", "Fix."]), {
      caller: { harness: "pi" },
      agents: { author: [answer("planned"), answer("fixed")] },
    });
    expect(run.value).toEqual(["planned", "fixed"]);
    expect(run.agentOf("author").execution).toEqual({ harness: "pi", model: "", caller: true });
    expect(run.turnsOf("author").map((turn) => turn.prompt)).toEqual(["Plan.", "Fix."]);
  });

  test("an interrupted turn is cancelled, not nudged, and the session takes the next", async () => {
    const run = await runTest(steps(["Plan.", "Fix."]), {
      caller: { harness: "claude" },
      agents: { author: [noAnswer.interrupted(), answer("fixed")] },
    });
    expect(run.value).toEqual(["cancelled", "fixed"]);
    expect(run.turnsOf("author").map((turn) => turn.nudge)).toEqual([false, false]);
  });

  test("a turn that times out leaves the session usable", async () => {
    let first = true;
    const run = await runTest(steps(["Plan.", "Fix."], { timeout: "1s" }), {
      caller: { harness: "codex" },
      agents: {
        author: answer(() => {
          if (!first) return "fixed";
          first = false;
          return noAnswer.hang();
        }),
      },
    });
    expect(run.value).toEqual(["timed-out", "fixed"]);
  });

  test("an unanswered turn is nudged where the harness shows an interrupt, and not where it can't", async () => {
    const shows = await runTest(steps(["Plan."]), {
      caller: { harness: "claude" },
      agents: { author: answer((turn) => (turn.nudge ? "planned" : noAnswer.silent())) },
    });
    expect(shows.value).toEqual(["planned"]);
    expect(shows.turnsOf("author").map((turn) => turn.nudge)).toEqual([false, true]);
    const hides = await runTest(steps(["Plan."]), {
      caller: { harness: "cursor" },
      agents: { author: noAnswer.silent() },
    });
    expect(hides.value).toEqual(["unanswered"]);
    expect(hides.turnsOf("author")).toHaveLength(1);
  });

  test("set is refused: its model and effort are the operator's", async () => {
    const workflow = workflowOf<null, string>(async (workflow) => {
      const caller = await workflow.agents.caller({ key: "author" });
      // A workflow is JavaScript at run time: the type has no set, the runner refuses it.
      return (caller as unknown as AgentRef).set({ effort: "low" }).then(
        () => "set",
        (error: unknown) => String(error),
      );
    });
    const run = await runTest(workflow, { caller: { harness: "claude" } });
    expect(run.value).toBe(
      "Error: agent author is the calling session, whose model and effort are the operator's",
    );
    expect(run.sets).toEqual([]);
  });

  /** Forks the session the run was started from, and runs the fork once. */
  const fixing = workflowOf<null, JsonValue>(async (workflow) => {
    const fixer = await workflow.agents.forkCaller({ key: "fixer" });
    if (!fixer) return "no session";
    const { outcome } = await fixer.run({ prompt: "Fix the findings." });
    return outcome.kind === "answered" ? outcome.value : outcome.kind;
  });

  test("forkCaller forks a session waiting on the run: an agent the run opened, on its files' model", async () => {
    const run = await runTest(fixing, {
      caller: { harness: "claude", model: "claude-opus-5-5", here: false },
      agents: { fixer: answer("fixed") },
      panes: { workspace: "origin", keep: "always" },
    });
    expect(run.value).toBe("fixed");
    expect(run.agentOf("fixer")).toMatchObject({
      execution: { harness: "claude", model: "claude-opus-5-5" },
      forkedFrom: { caller: true, turns: 0 },
      panes: { workspace: "origin", keep: "always" },
      keptPane: true,
    });
    expect(run.agentOf("fixer").execution).not.toHaveProperty("caller");
    expect(run.agents.map((agent) => agent.key)).toEqual(["fixer"]);
  });

  test("a session waiting on the run is no agent of it: caller is null, forkCaller is not", async () => {
    const run = await runTest(
      workflowOf<null, JsonValue>(async (workflow) => ({
        caller: (await workflow.agents.caller({ key: "main" }))?.key ?? null,
        fork: (await workflow.agents.forkCaller({ key: "fixer" }))?.key ?? null,
      })),
      { caller: { harness: "pi", model: "openai-codex/gpt-5.6-terra", here: false } },
    );
    expect(run.value).toEqual({ caller: null, fork: "fixer" });
  });

  test("forkCaller is null with no session, and where its files name no model, saying why", async () => {
    expect((await runTest(fixing)).value).toBe("no session");
    const run = await runTest(fixing, { caller: { harness: "codex", here: false } });
    expect(run.value).toBe("no session");
    expect(run.agents).toEqual([]);
    expect(run.logs.map((log) => log.message)).toContainEqual(
      "awf: forkCaller: no session to fork: codex session fake-calling has nothing to fork: its files hold no request naming a model, as in its first turn",
    );
  });

  test("forkCaller again under its key is the same fork; under another spec it conflicts", async () => {
    const run = await runTest(
      workflowOf<null, JsonValue>(async (workflow) => {
        const first = await workflow.agents.forkCaller({ key: "fixer" });
        const again = await workflow.agents.forkCaller({ key: "fixer" });
        const other = await workflow.agents.forkCaller({ key: "fixer", instructions: "else" }).then(
          () => "forked",
          (error: Error) => error.message,
        );
        return { same: first === again, other };
      }),
      { caller: { harness: "claude", model: "claude-opus-5-5", here: false } },
    );
    expect(run.value).toEqual({
      same: true,
      other: "agent fixer is already open, not as this fork of the calling session",
    });
  });

  test("handed over, forkCaller and caller().fork() take one copy, after the run's turns to it", async () => {
    const run = await runTest(
      workflowOf<null, JsonValue>(async (workflow) => {
        const author = await workflow.agents.caller({ key: "author" });
        await author!.run({ prompt: "Plan." });
        const first = await workflow.agents.forkCaller({ key: "fixer" });
        const again = await author!.fork({ key: "fixer" });
        const other = await author!.fork({ key: "fixer", instructions: "else" }).then(
          () => "forked",
          (error: Error) => error.message,
        );
        return { same: first === again, other };
      }),
      {
        caller: { harness: "claude", model: "claude-opus-5-5" },
        agents: { author: answer("planned") },
      },
    );
    expect(run.value).toEqual({
      same: true,
      other: "agent fixer is already open, not as this fork of the calling session",
    });
    expect(run.agentOf("fixer").forkedFrom).toEqual({ caller: true, turns: 1 });
  });

  test("one key: the same returns the same ref, another rejects, and so do open and compact", async () => {
    const run = await runTest(
      workflowOf<null, JsonValue>(async (workflow) => {
        const caller = await workflow.agents.caller({ key: "author" });
        const again = await workflow.agents.caller({ key: "author" });
        const other = await workflow.agents
          .caller({ key: "other" })
          .catch((error) => error.message);
        const opened = await workflow.agents
          .open({ key: "author", runtime: "codex" })
          .catch((error) => error.message);
        await caller!.run({ prompt: "Plan." });
        const compacted = await (caller as unknown as AgentRef).compact({
          prompt: "keep the plan",
          timeout: "1m",
        });
        return {
          same: caller === again,
          other,
          opened,
          compacted: compacted.kind === "failed" ? compacted.reason : compacted.kind,
        };
      }),
      { caller: { harness: "claude" }, agents: { author: answer("planned") } },
    );
    expect(run.value).toEqual({
      same: true,
      other: "the calling session is already agent author; it cannot also be other",
      opened: "agent author is the calling session; it is not opened",
      compacted: "the calling session's context is the operator's, so a run does not compact it",
    });
  });

  test("an agent the run opened cannot be scripted as interrupted", async () => {
    await expect(runTest(solo(), { agents: { solo: noAnswer.interrupted() } })).rejects.toThrow(
      'agent "solo" turn 1: only the calling session can be interrupted',
    );
  });
});

/** Plans headless, then forks a tester that starts from the plan. */
const forking = workflowOf<{ placement?: "tui" }, JsonValue>(async (workflow, args) => {
  const worker = await workflow.agents.open({
    key: "worker",
    runtime: { alias: "claude", placement: "headless" },
  });
  await worker.run({ prompt: "Plan a cache.", schema: PLAN });
  const tests = await worker
    .fork({ key: "tests", instructions: "You write the tests.", runtime: args })
    .catch((error: Error) => error.message);
  if (typeof tests === "string") return tests;
  const status = await tests.run({ prompt: "Test the plan.", schema: STATUS });
  return status.outcome.kind;
});

describe("testWorkflow forks", () => {
  test("a fork is scripted by its own key and recorded with the agent it copied", async () => {
    const run = await runTest(forking, {
      args: {},
      agents: {
        worker: [answer(PLAN, { steps: ["a"] })],
        tests: [answer(STATUS, { step: 0, state: "done" })],
      },
    });
    expect(run.value).toBe("answered");
    expect(run.agentOf("tests")).toMatchObject({
      instructions: "You write the tests.",
      execution: run.agentOf("worker").execution,
      forkedFrom: { key: "worker", turns: 1 },
    });
    expect(run.agentOf("worker")).not.toHaveProperty("forkedFrom");
  });

  test("a sandboxed agent's fork runs in its sandbox, a private one too", async () => {
    const sandboxed = workflowOf<null, string>(async (workflow) => {
      const worker = await workflow.agents.open({
        key: "worker",
        runtime: { alias: "codex", placement: "headless" },
        sandbox: { srt: {} },
      });
      await worker.run({ prompt: "Plan a cache.", schema: PLAN });
      const tests = await worker.fork({ key: "tests" });
      return (await tests.run({ prompt: "Test the plan.", schema: STATUS })).outcome.kind;
    });
    const run = await runTest(sandboxed, {
      agents: {
        worker: [answer(PLAN, { steps: ["a"] })],
        tests: [answer(STATUS, { step: 0, state: "done" })],
      },
    });
    expect(run.value).toBe("answered");
    expect(run.agentOf("tests").sandbox).toEqual(run.agentOf("worker").sandbox);
    expect(run.agentOf("tests").forkedFrom).toEqual({ key: "worker", turns: 1 });
  });

  test("a headless agent forks into a TUI, which continues its copy", async () => {
    const run = await runTest(forking, {
      args: { placement: "tui" },
      agents: {
        worker: [answer(PLAN, { steps: ["a"] })],
        tests: [answer(STATUS, { step: 0, state: "done" })],
      },
    });
    expect(run.value).toBe("answered");
    expect(run.agentOf("tests").execution).toEqual({
      harness: run.agentOf("worker").execution.harness,
      model: run.agentOf("worker").execution.model,
      alias: "claude",
    });
  });
});

describe("testWorkflow panes", () => {
  test("each agent's pane is recorded as written, front included; a fork doesn't inherit it, and a reopen compares it", async () => {
    const review = workflowOf<null, string>(async (workflow) => {
      const lead = await workflow.agents.open({
        key: "lead",
        runtime: "claude",
        pane: { tab: "review", front: true },
      });
      await lead.run({ prompt: "Plan the review.", schema: PLAN });
      await lead.fork({ key: "security", pane: { beside: "lead", side: "right", front: false } });
      await lead.fork({ key: "plain" });
      await workflow.agents.open({ key: "lead", runtime: "claude" });
      return workflow.agents.open({ key: "lead", runtime: "claude", pane: { tab: "other" } }).then(
        () => "reopened",
        (error: Error) => error.message,
      );
    });
    const run = await runTest(review, {
      agents: { lead: [answer(PLAN, { steps: ["a"] })] },
    });
    expect(run.value).toBe("agent lead is already open with different pane");
    expect(run.agentOf("lead")).toMatchObject({ pane: { tab: "review", front: true } });
    expect(run.agentOf("lead")).not.toHaveProperty("panes");
    expect(run.agentOf("security").pane).toEqual({ beside: "lead", side: "right" });
    expect(run.agentOf("plain")).not.toHaveProperty("pane");
  });

  test("panes, as awf run --workspace and --keep-panes give them, reach each agent's host", async () => {
    const review = workflowOf<null, null>(async (workflow) => {
      const lead = await workflow.agents.open({
        key: "lead",
        runtime: "claude",
        pane: { tab: "review" },
      });
      await lead.run({ prompt: "Plan the review.", schema: PLAN });
      await lead.fork({ key: "security", pane: { beside: "lead", side: "right" } });
      return null;
    });
    const run = await runTest(review, {
      agents: { lead: [answer(PLAN, { steps: ["a"] })] },
      panes: { workspace: { name: "review" }, keep: "on-failure" },
    });
    expect(run.agentOf("lead")).toMatchObject({
      pane: { tab: "review" },
      panes: { workspace: { name: "review" }, keep: "on-failure" },
    });
    expect(run.agentOf("security")).toMatchObject({
      pane: { beside: "lead", side: "right" },
      panes: { keep: "on-failure" },
    });
  });

  test("refused at open: a pane on a headless agent, or beside itself", async () => {
    const refused = workflowOf<null, string[]>(async (workflow) => {
      const open = (spec: Parameters<typeof workflow.agents.open>[0]) =>
        workflow.agents
          .open(spec)
          .then(() => "ok")
          .catch((error: Error) => error.message);
      return [
        await open({
          key: "a",
          runtime: { alias: "codex", placement: "headless" },
          pane: { tab: "a" },
        }),
        await open({ key: "b", runtime: "claude", pane: { beside: "b", side: "right" } }),
      ];
    });
    const run = await runTest(refused, { agents: {} });
    expect(run.value).toEqual([
      "agent a: pane places a pane, and a headless agent has none",
      "agent b: a pane cannot be placed beside itself",
    ]);
    expect(run.agents).toEqual([]);
  });

  test("beside an agent with no pane, or not open, falls back and says why", async () => {
    const besides = workflowOf<null, null>(async (workflow) => {
      await workflow.agents.open({
        key: "quiet",
        runtime: { alias: "codex", placement: "headless" },
      });
      await workflow.agents.open({
        key: "a",
        runtime: "claude",
        pane: { beside: "quiet", side: "right" },
      });
      await workflow.agents.open({
        key: "b",
        runtime: "claude",
        pane: { beside: "later", side: "below" },
      });
      return null;
    });
    const run = await runTest(besides, { agents: {} });
    expect(run.agentOf("a").paneFallback).toBe("quiet is headless");
    expect(run.agentOf("b").paneFallback).toBe("later is not open");
  });

  test("beside a sibling opening in the same parallel waits for it, if it began first", async () => {
    const siblings = workflowOf<null, null>(async (workflow) => {
      await Promise.all([
        workflow.agents.open({ key: "a", runtime: "claude" }),
        workflow.agents.open({
          key: "b",
          runtime: "claude",
          pane: { beside: "a", side: "right" },
        }),
        workflow.agents.open({
          key: "c",
          runtime: "claude",
          pane: { beside: "d", side: "right" },
        }),
        workflow.agents.open({ key: "d", runtime: "claude" }),
      ]);
      return null;
    });
    const run = await runTest(siblings, { agents: {} });
    expect(run.agents.map((agent) => agent.key).indexOf("b")).toBeGreaterThan(
      run.agents.map((agent) => agent.key).indexOf("a"),
    );
    expect(run.agentOf("b")).not.toHaveProperty("paneFallback");
    expect(run.agentOf("c").paneFallback).toBe("d is not open");
  });

  test("two forks beside each other: the first, whose target was not yet open, falls back", async () => {
    const crossed = workflowOf<null, null>(async (workflow) => {
      const lead = await workflow.agents.open({ key: "lead", runtime: "claude" });
      await lead.run({ prompt: "Plan the review.", schema: PLAN });
      await Promise.all([
        lead.fork({ key: "x", pane: { beside: "y", side: "right" } }),
        lead.fork({ key: "y", pane: { beside: "x", side: "below" } }),
      ]);
      return null;
    });
    const run = await runTest(crossed, {
      agents: { lead: [answer(PLAN, { steps: ["a"] })] },
    });
    expect(run.agentOf("x").paneFallback).toBe("y is not open");
    expect(run.agentOf("y")).not.toHaveProperty("paneFallback");
  });

  test("a pane given with an undefined field reopens as one without it", async () => {
    const reopening = workflowOf<null, string>(async (workflow) => {
      const share: number | undefined = undefined;
      await workflow.agents.open({ key: "a", runtime: "claude" });
      await workflow.agents.open({
        key: "b",
        runtime: "claude",
        pane: { beside: "a", side: "right", share },
      });
      await workflow.agents.open({
        key: "b",
        runtime: "claude",
        pane: { beside: "a", side: "right" },
      });
      return "ok";
    });
    const run = await runTest(reopening, { agents: {} });
    expect(run.value).toBe("ok");
    expect(run.agentOf("b").pane).toEqual({ beside: "a", side: "right" });
  });

  test("a fork made headless, or an agent in a sandbox, is refused a pane", async () => {
    const refused = workflowOf<null, string[]>(async (workflow) => {
      const lead = await workflow.agents.open({ key: "lead", runtime: "claude" });
      await lead.run({ prompt: "Plan.", schema: PLAN });
      const message = (opening: Promise<unknown>) =>
        opening.then(() => "ok").catch((error: Error) => error.message);
      return [
        await message(
          lead.fork({
            key: "quiet",
            runtime: { placement: "headless" },
            pane: { tab: "q" },
          }),
        ),
        await message(
          workflow.agents.open({
            key: "boxed",
            runtime: "codex",
            sandbox: { srt: {} },
            pane: { tab: "b" },
          }),
        ),
      ];
    });
    const run = await runTest(refused, {
      agents: { lead: [answer(PLAN, { steps: ["a"] })] },
    });
    expect(run.value).toEqual([
      "agent quiet: pane places a pane, and a headless agent has none",
      "agent boxed: pane is not yet for an agent in a sandbox, whose pane is in its own Herdr",
    ]);
  });

  test("a fork re-attached with another pane conflicts", async () => {
    const twice = workflowOf<null, string[]>(async (workflow) => {
      const lead = await workflow.agents.open({ key: "lead", runtime: "claude" });
      await lead.run({ prompt: "Plan.", schema: PLAN });
      await lead.fork({ key: "x", pane: { beside: "lead", side: "right" } });
      const again = (spec: Parameters<typeof lead.fork>[0]) =>
        lead
          .fork(spec)
          .then(() => "ok")
          .catch((error: Error) => error.message);
      return [
        await again({ key: "x", pane: { beside: "lead", side: "right", share: undefined } }),
        await again({ key: "x", pane: { beside: "lead", side: "below" } }),
      ];
    });
    const run = await runTest(twice, {
      agents: { lead: [answer(PLAN, { steps: ["a"] })] },
    });
    expect(run.value).toEqual(["ok", "agent x is already open, not as this fork of lead"]);
  });

  test("beside the calling session, or an agent in a sandbox, falls back", async () => {
    const besides = workflowOf<null, null>(async (workflow) => {
      await workflow.agents.caller({ key: "author" });
      await workflow.agents.open({ key: "boxed", runtime: "codex", sandbox: { srt: {} } });
      await workflow.agents.open({
        key: "a",
        runtime: "claude",
        pane: { beside: "author", side: "right" },
      });
      await workflow.agents.open({
        key: "b",
        runtime: "claude",
        pane: { beside: "boxed", side: "right" },
      });
      return null;
    });
    const run = await runTest(besides, { agents: {}, caller: { harness: "claude" } });
    expect(run.agentOf("a").paneFallback).toBe(
      "author is the calling session, whose pane is the operator's",
    );
    expect(run.agentOf("b").paneFallback).toBe(
      "boxed runs in a sandbox, whose panes are in its own Herdr",
    );
  });

  test("a pane is kept as panes.keep says, by how the agent's last operation ended", async () => {
    const keeping = workflowOf<null, null>(async (workflow) => {
      const agents = await Promise.all(
        ["failed", "answered"].map((key) => workflow.agents.open({ key, runtime: "claude" })),
      );
      for (const agent of agents) await agent.run({ prompt: "Plan.", schema: PLAN, nudge: false });
      return null;
    });
    const scripts = {
      failed: [noAnswer.failed()],
      answered: [answer(PLAN, { steps: [] })],
    };
    const kept = async (keep?: "never" | "on-failure" | "always") => {
      const run = await runTest(keeping, {
        agents: scripts,
        ...(keep === undefined ? {} : { panes: { keep } }),
      });
      return run.agents.filter((agent) => agent.keptPane).map((agent) => agent.key);
    };
    expect(await kept("on-failure")).toEqual(["failed"]);
    expect(await kept("always")).toEqual(["failed", "answered"]);
    expect(await kept("never")).toEqual([]);
    expect(await kept()).toEqual([]);
  });

  test("an operation the run's end cancels counts as a failure: on-failure keeps the pane", async () => {
    const leaving = workflowOf<null, null>(async (workflow) => {
      const agent = await workflow.agents.open({ key: "left", runtime: "claude" });
      await agent.run({ prompt: "Plan.", schema: PLAN, nudge: false });
      void agent.run({ prompt: "Go on.", nudge: false }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return null;
    });
    const run = await runTest(leaving, {
      agents: { left: [answer(PLAN, { steps: [] }), noAnswer.hang()] },
      panes: { keep: "on-failure" },
    });
    expect(run.agentOf("left").keptPane).toBe(true);
  });
});

test("files are laid out for any workflow's test, in its own directory, and never into a given cwd", async () => {
  const reads = workflowOf<null, string>(async (workflow) =>
    readFileSync(join(workflow.cwd, "notes", "todo.md"), "utf8"),
  );
  const run = await runTest(reads, { files: { notes: { "todo.md": "ship it\n" } } });
  expect(run.value).toBe("ship it\n");
  await expect(runTest(reads, { files: { "a.md": "x" }, cwd: tmpdir() })).rejects.toThrow(
    "give files or cwd, not both",
  );
});
