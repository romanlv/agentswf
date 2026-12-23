import { afterAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { ResultSubmitResponse } from "@agentswf/contract/wire";
import type {
  AgentPlacement,
  AgentStructuredTurnSpec,
  AgentTextTurnSpec,
  JsonValue,
  KeepPane,
  OutputSchema,
  RunResult,
  RuntimeSelection,
  RuntimeTarget,
  WorkflowContext,
} from "@agentswf/contract/workflow";
import { DeadlineExceededError } from "@agentswf/contract/workflow";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import type {
  AgentRunHostFactory,
  AgentRuntimeConfig,
  AgentSessionAdapter,
  HarnessOperationBinding,
  HarnessSession,
  HarnessTurn,
} from "@agentswf/harness/adapter";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { decideEnding } from "./attempt-ending";
import { type DecisionScope, RunDecisions } from "./decisions/directory";
import { readAccepted } from "./ops";
import { createRun, openRun, readEvents, readTurns } from "./runs";
import { claimLines, createTempRunDirs, future, runNew, startNew, submit } from "./testing";
import type { RunnableWorkflow } from "./workflow-runner";
import {
  type RunWorkflowOptions,
  startWorkflow,
  WorkflowCancelledError,
  WorkflowRunError,
} from "./workflow-runner";

/** `runNew`, as `awf run --keep-panes {keep}` starts it. */
async function runKeeping<Result extends JsonValue>(
  definition: RunnableWorkflow<null, Result>,
  keep: KeepPane,
  options: Omit<RunWorkflowOptions, "run">,
) {
  const run = await createRun(options.runRoot, {
    workflow: definition.meta.name,
    argv: [],
    cwd: process.cwd(),
    sandbox: null,
  });
  const lines = await claimLines(run.dir, 1);
  return (
    await startWorkflow(definition, null, {
      ...options,
      run: { dir: run.dir, id: run.record.id, ...lines, panes: { keep } },
    })
  ).result;
}

const runDirs = createTempRunDirs();
const { tempRunDir } = runDirs;
const shortReleasePolicy = {
  quietMs: 30_000,
  responseMs: 120_000,
  deliveryMs: 30_000,
  releaseMs: 40,
};
afterAll(() => runDirs.cleanup());

type Answer = { answer: string };

const ANSWER_SCHEMA: OutputSchema<Answer> = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};

describe("runWorkflow", () => {
  test("a run handle exposes live peer state and stops through owned cleanup", async () => {
    let starts = 0;
    let bothStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    const adapter = createFakeAdapter({
      script: async (context) => {
        starts += 1;
        if (starts === 2) bothStarted();
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve();
          else context.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return {};
      },
    });
    const workflow = workflowOf("inspectable-run", async (context) => {
      const agents = await Promise.all(
        ["first", "second"].map((key) => openReviewer(context, key)),
      );
      await Promise.all(agents.map((agent) => agent.run({ prompt: "wait", timeout: "60s" })));
      return null;
    });
    const handle = await startNew(workflow, null, {
      runRoot: tempRunDir(),
      runtime: runtime(adapter),
      deadline: future(),
    });
    await started;

    expect(handle.inspect()).toMatchObject({
      state: "running",
      agents: expect.arrayContaining([
        expect.objectContaining({ key: "first", state: "working" }),
        expect.objectContaining({ key: "second", state: "working" }),
      ]),
    });
    await handle.stop("operator stop");
    expect(await causeOf(handle.result)).toBeInstanceOf(WorkflowCancelledError);
    expect(handle.inspect().state).toBe("closed");
    expect(adapter.closed.sort()).toEqual(["first", "second"]);
  });

  test("a pre-aborted signal never enters the workflow", async () => {
    const controller = new AbortController();
    controller.abort("SIGINT");
    let entered = 0;
    const workflow = workflowOf("pre-aborted", async () => {
      entered += 1;
      return null;
    });

    await expect(
      runNew(workflow, null, {
        runRoot: tempRunDir(),
        runtime: emptyRuntime(),
        deadline: future(),
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(WorkflowCancelledError);
    expect(entered).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  test("a run cancelled before it starts is cancelled, though its deadline has passed too", async () => {
    const controller = new AbortController();
    controller.abort("SIGINT");
    const workflow = workflowOf("cancelled-and-late", async () => null);

    await expect(
      runNew(workflow, null, {
        runRoot: tempRunDir(),
        runtime: emptyRuntime(),
        deadline: { unixMilliseconds: Date.now() - 1 },
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(WorkflowCancelledError);
  });

  test("exposes and enforces the invocation deadline even without a workflow wait", async () => {
    const controller = new AbortController();
    // The clock stands still until the body runs: a deadline passed while the run opens refuses
    // the run instead, which a loaded machine would otherwise make this test see.
    const now = Date.now();
    setSystemTime(new Date(now));
    const deadline = { unixMilliseconds: now + 20 };
    const workflow = workflowOf("run-deadline", async (context) => {
      expect(context.deadline?.getTime()).toBe(deadline.unixMilliseconds);
      expect(context.cwd).toBe("/repo");
      setSystemTime(new Date(deadline.unixMilliseconds));
      return await new Promise<never>(() => undefined);
    });

    try {
      expect(
        await causeOf(
          runNew(workflow, null, {
            runRoot: tempRunDir(),
            runtime: emptyRuntime(),
            deadline,
            cwd: "/repo",
            signal: controller.signal,
          }),
        ),
      ).toBeInstanceOf(DeadlineExceededError);
    } finally {
      setSystemTime();
    }
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort("too late");
  });

  test("signal cancellation removes its listener and cancels the deadline timer", async () => {
    const controller = new AbortController();
    const deadline = { unixMilliseconds: Date.now() + 40 };
    const workflow = workflowOf("run-signal", async () => {
      return await new Promise<never>(() => undefined);
    });
    const running = runNew(workflow, null, {
      runRoot: tempRunDir(),
      runtime: emptyRuntime(),
      deadline,
      signal: controller.signal,
    });
    controller.abort("SIGINT");

    await expect(running).rejects.toBeInstanceOf(WorkflowCancelledError);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    await Bun.sleep(50);
  });

  test("a host acquired after the run deadline is still closed", async () => {
    // The clock stands still until the host is asked for, so the deadline passes while it opens.
    const now = Date.now();
    setSystemTime(new Date(now));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deadline = { unixMilliseconds: now + 20 };
    let closed = false;
    const runtime: AgentRuntimeConfig = {
      aliases: {},
      host: {
        async openRun() {
          setSystemTime(new Date(deadline.unixMilliseconds));
          await gate;
          return {
            openAgent: async () => {
              throw new Error("unused");
            },
            inspect: () => ({ state: "running" as const, agents: [] }),
            close: async () => {
              closed = true;
            },
          };
        },
      },
    };
    const workflow = workflowOf("late-host", async () => {
      return null;
    });
    const running = runNew(workflow, null, { runRoot: tempRunDir(), runtime, deadline });

    try {
      await expect(running).rejects.toBeInstanceOf(DeadlineExceededError);
    } finally {
      setSystemTime();
    }
    release();
    await Bun.sleep(0);
    expect(closed).toBe(true);
  });

  test("an agent that cannot be opened rejects rather than throwing out of the caller", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("open-rejects", async (context) => {
      const [good, bad] = await Promise.allSettled([
        openReviewer(context),
        context.agents.open({ key: "stray", runtime: "no-such-alias" }),
      ]);
      return [good.status, bad.status === "rejected" ? String(bad.reason) : "fulfilled"];
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual([
      "fulfilled",
      expect.stringMatching(/^Error: unknown runtime alias: no-such-alias; there is /),
    ]);
  });

  for (const nudgePrompt of ["Report the verdict now.", undefined]) {
    test(`an adapter sees the turn as the workflow wrote it beside the wrapped prompt, and the nudge's ${nudgePrompt ? "own" : "default"} prompt`, async () => {
      const adapter = createFakeAdapter({
        script: (context) => ({
          act: async () => {
            if (context.kind === "nudge") await submit(context.binding!, { answer: "ready" });
          },
        }),
      });
      const workflow = workflowOf("authored", async (context) => {
        const agent = await openReviewer(context);
        const { outcome } = await agent.run({
          prompt: "Review the change.",
          label: "review",
          schema: ANSWER_SCHEMA,
          timeout: "60s",
          ...(nudgePrompt ? { nudge: { prompt: nudgePrompt } } : {}),
        });
        return outcome.kind;
      });

      const result = await runNew(workflow, null, {
        runRoot: tempRunDir(),
        deadline: future(),
        runtime: {
          aliases: { review: { harness: "fake", model: "fake" } },
          host: createSingleSessionHostFactory(adapter),
        },
      });

      expect(result.value).toBe("answered");
      const nudge =
        nudgePrompt ?? "You finished without reporting the requested result. Report it now.";
      expect(adapter.turns.map(({ kind, authored }) => ({ kind, authored }))).toEqual([
        {
          kind: "turn",
          authored: { prompt: "Review the change.", label: "review", schema: ANSWER_SCHEMA },
        },
        { kind: "nudge", authored: { prompt: nudge, label: "review", schema: ANSWER_SCHEMA } },
      ]);
      // What the agent is sent is unchanged: the authored prompt, wrapped with how to answer.
      for (const turn of adapter.turns) {
        expect(turn.prompt.startsWith(`${turn.authored!.prompt}\n\nWhen the answer is ready`)).toBe(
          true,
        );
        expect(turn.prompt).toContain(" --answer <text>\n\nPut every value in single quotes");
        expect(turn.prompt).toContain(turn.binding!.operationId);
      }
    });
  }

  test("the first prompt offers only wfa result; a check-in adds wfa waiting and the deadline", async () => {
    const adapter = createFakeAdapter({
      supportsWaiting: true,
      script: (context) => ({
        act: async () => {
          if (context.kind === "nudge") await submit(context.binding!, { answer: "ready" });
        },
      }),
    });
    const workflow = workflowOf("check-in-prompt", async (context) => {
      const agent = await openReviewer(context);
      const { outcome } = await agent.run({
        prompt: "Review the change.",
        schema: ANSWER_SCHEMA,
        timeout: "60s",
      });
      return outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      livenessPolicy: { quietMs: 1, responseMs: 5_000, deliveryMs: 5_000, releaseMs: 1_000 },
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("answered");
    const [first, checkIn] = adapter.turns;
    expect(first?.kind).toBe("turn");
    expect(first?.prompt).toContain(" result ");
    expect(first?.prompt).not.toContain(" waiting ");
    expect(first?.prompt).not.toContain("deadline");
    expect(checkIn?.kind).toBe("nudge");
    expect(checkIn?.prompt).toContain(` waiting ${checkIn?.binding?.operationId} --reason`);
    expect(checkIn?.prompt).toContain("The answer deadline is");
  });

  test("an adapter sees a text turn as the workflow wrote it, with no schema", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, "done");
        },
      }),
    });
    const workflow = workflowOf("authored-text", async (context) => {
      const agent = await openReviewer(context);
      const { outcome } = await agent.run({ prompt: "Summarize.", label: "summary" });
      return outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: {
        aliases: { review: { harness: "fake", model: "fake" } },
        host: createSingleSessionHostFactory(adapter),
      },
    });

    expect(result.value).toBe("answered");
    expect(adapter.turns.map(({ kind, authored }) => ({ kind, authored }))).toEqual([
      { kind: "turn", authored: { prompt: "Summarize.", label: "summary" } },
    ]);
  });

  test("a turn is released as answered only once its result is taken", async () => {
    let turns = 0;
    const adapter = createFakeAdapter({
      script: (context) => {
        const answers = ++turns === 1;
        return {
          act: async () => {
            if (answers) await submit(context.binding!, { answer: "ready" });
          },
        };
      },
    });
    const releases: Array<boolean | undefined> = [];
    const inner = createSingleSessionHostFactory(adapter);
    const host: AgentRunHostFactory = {
      async openRun(spec) {
        const run = await inner.openRun(spec);
        return {
          ...run,
          async openAgent(request) {
            const session = await run.openAgent(request);
            const start = session.start.bind(session) as (
              ...args: Parameters<HarnessSession["start"]>
            ) => Promise<HarnessTurn>;
            return {
              ...session,
              start: (async (...args: Parameters<HarnessSession["start"]>) => {
                const turn = await start(...args);
                const released: HarnessTurn = {
                  ...turn,
                  release: (reason, deadline, options) => {
                    releases.push(options?.answered);
                    return turn.release(reason, deadline, options);
                  },
                };
                return released;
              }) as HarnessSession["start"],
            };
          },
        };
      },
    };
    const workflow = workflowOf("answered", async (context) => {
      const agent = await openReviewer(context);
      const kinds: string[] = [];
      for (const id of ["answers", "stays-silent"]) {
        const { outcome } = await agent.run({
          prompt: id,
          schema: ANSWER_SCHEMA,
          timeout: "60s",
          nudge: false,
        });
        kinds.push(outcome.kind);
      }
      return kinds;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: { aliases: { review: { harness: "fake", model: "fake" } }, host },
    });

    // The same agent takes a second operation; only the answered one is released as answered.
    expect(result.value).toEqual(["answered", "unanswered"]);
    expect(releases).toEqual([true]);
  });

  test("an answer waits for natural release before workflow continuation and records its reported cost", async () => {
    const events: string[] = [];
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let releasing!: () => void;
    const releaseStarted = new Promise<void>((resolve) => {
      releasing = resolve;
    });
    const fake = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, "ready");
        },
      }),
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        const settled = native.settled.then(async (outcome) => {
          await finished;
          return { ...outcome, reportedCostsUsd: [0.25] };
        });
        return {
          ...native,
          settled,
          async release(reason, deadline, options) {
            expect(options).toMatchObject({ answered: true, awaitCompletion: true });
            events.push("release started");
            releasing();
            await finished;
            const outcome = await settled;
            events.push("released");
            await native.release(reason, deadline, options);
            return { kind: "released" as const, outcome };
          },
        };
      }),
    }));
    const workflow = workflowOf("finishing", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({ prompt: "Answer.", timeout: "60s", nudge: false });
      events.push("workflow continued");
      return result.outcome.kind;
    });
    const configured = runtime(adapter);
    configured.host = {
      ...configured.host,
      accounting: {
        pollMs: 5,
        stalledMs: 50,
        statusMs: 50,
        read: async () => ({ records: [], open: false }),
        billing: async () => "metered",
      },
    };
    const running = runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: configured,
    });
    await releaseStarted;
    await Bun.sleep(0);
    expect(events).toEqual(["release started"]);
    finish();
    const result = await running;
    expect(result.value).toBe("answered");
    expect(events).toEqual(["release started", "released", "workflow continued"]);
    expect(result.usage[0]?.reportedCost).toEqual({ amount: 0.25, currency: "USD" });
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("placement is the agent's: added to an alias, a TUI left unsaid, and kept on reopening", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("placement", async (context) => {
      const open = (key: string, runtime: RuntimeSelection) =>
        context.agents.open({ key, timeout: "60s", runtime }).then(
          () => "opened",
          (error: unknown) => String(error),
        );
      return [
        await open("a", { alias: "review", placement: "headless" }),
        await open("b", { harness: "fake", model: "fake", placement: "tui" }),
        await open("c", { harness: "fake", model: "fake", placement: "headless" }),
        await open("a", { alias: "review", placement: "headless" }),
        await open("a", "review"),
        await open("a", { alias: "review", placement: "tui" }),
        await open("c", { harness: "fake", model: "fake", placement: "headless" }),
        await open("c", { harness: "fake", model: "fake" }),
        await open("c", { harness: "fake", model: "fake", placement: "tui" }),
        await open("d", { alias: "headlessAlias" }),
        await open("e", {
          harness: "fake",
          model: "fake",
          placement: "Headless" as AgentPlacement,
        }),
        await open("f", { harness: "fake", model: "fake", placement: "pane" as AgentPlacement }),
        await open("b", { harness: "fake", model: "fake", placement: "pane" as AgentPlacement }),
      ];
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: {
        ...runtime(adapter),
        aliases: {
          ...runtime(adapter).aliases,
          headlessAlias: { harness: "fake", model: "fake", placement: "headless" } as RuntimeTarget,
        },
      },
    });

    expect(result.value).toEqual([
      "opened",
      "opened",
      "opened",
      "opened",
      "opened",
      "Error: existing agent uses a different placement",
      "opened",
      "opened",
      "Error: existing agent uses a different placement",
      "opened",
      'Error: unknown placement "Headless"; expected tui or headless',
      'Error: unknown placement "pane"; expected tui or headless ("pane" is now "tui")',
      'Error: unknown placement "pane"; expected tui or headless ("pane" is now "tui")',
    ]);
    expect(adapter.activations.map((activation) => activation.execution)).toEqual([
      { harness: "fake", model: "fake", alias: "review", placement: "headless" },
      { harness: "fake", model: "fake" },
      { harness: "fake", model: "fake", placement: "headless" },
      // An alias that tries to carry a placement is read for its target only.
      { harness: "fake", model: "fake", alias: "headlessAlias" },
    ]);
  });

  test("a synchronous host acquisition failure still closes the result endpoint", async () => {
    const runRoot = tempRunDir();
    const runtime: AgentRuntimeConfig = {
      aliases: {},
      host: {
        openRun() {
          throw new Error("host construction failed");
        },
      },
    };

    await withSocketRoot(async (socketRoot) => {
      const running = runNew(
        workflowOf("sync-host-failure", async () => null),
        null,
        { runRoot, runtime, deadline: future(), socketRoot },
      );
      await expect(running).rejects.toThrow("host construction failed");
      // No agent ran, so there is no spend to carry.
      await expect(running).rejects.not.toBeInstanceOf(WorkflowRunError);
    });
  });

  test("a run whose deadline passes fails, and closes a turn held to that deadline", async () => {
    // The clock stands still until the turn acts, so the run's deadline passes only during it.
    const now = Date.now();
    setSystemTime(new Date(now));
    const deadline = { unixMilliseconds: now + 30 };
    let nativeCancelled = 0;
    const adapter = createFakeAdapter({
      script: () => ({
        act: (context) =>
          new Promise<void>((resolve) => {
            context.signal.addEventListener(
              "abort",
              () => {
                nativeCancelled += 1;
                resolve();
              },
              { once: true },
            );
            setSystemTime(new Date(deadline.unixMilliseconds));
          }),
      }),
    });
    const workflow = workflowOf("active-run-deadline", async (context) => {
      const agent = await context.agents.open({
        key: "reviewer",
        timeout: "1s",
        runtime: "review",
      });
      await agent.run({ prompt: "Wait.", timeout: "1s" });
      // The turn is held to the run's deadline, so it may time out first; only the run's ends this.
      return await new Promise<null>(() => undefined);
    });
    const runRoot = tempRunDir();

    try {
      await withSocketRoot(async (socketRoot) => {
        expect(
          await causeOf(
            runNew(workflow, null, {
              runRoot,
              runtime: runtime(adapter),
              deadline,
              socketRoot,
            }),
          ),
        ).toBeInstanceOf(DeadlineExceededError);
      });
    } finally {
      setSystemTime();
    }
    expect(nativeCancelled).toBe(1);
    expect(adapter.closed).toEqual(["reviewer"]);
  });

  test("cleanup is bounded when activation and adapter close never settle", async () => {
    // The clock stands still until the turn acts, then runs again: the deadline passes during
    // the turn, and the cleanup grace after it is timed by the real clock.
    const now = Date.now();
    setSystemTime(new Date(now));
    let closeStarted = 0;
    const base = createFakeAdapter({
      script: () => ({
        act: () => {
          setSystemTime();
          return new Promise<void>(() => undefined);
        },
      }),
    });
    const adapter: AgentSessionAdapter = {
      ...base,
      activate: async (request) => {
        if (request.key === "activating") {
          return await new Promise<HarnessSession>(() => undefined);
        }
        const session = await base.activate(request);
        session.close = async () => {
          closeStarted += 1;
          return await new Promise<void>(() => undefined);
        };
        return session;
      },
    };
    const workflow = workflowOf("bounded-cleanup", async (context) => {
      void context.agents
        .open({ key: "activating", timeout: "60s", runtime: "review" })
        .catch(() => undefined);
      const active = await openReviewer(context, "active");
      await active.run({ prompt: "Wait.", timeout: "60s" });
      return null;
    });
    const startedAt = now;
    const result = runNew(workflow, null, {
      runRoot: tempRunDir(),
      runtime: runtime(adapter),
      deadline: { unixMilliseconds: now + 30 },
    });
    const error = await Promise.race([
      causeOf(result),
      Bun.sleep(8_000).then(() => new Error("cleanup did not respect its shutdown grace")),
    ]).finally(() => setSystemTime());

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBeInstanceOf(DeadlineExceededError);
    expect(
      (error as AggregateError).errors.some(
        (item) => item instanceof Error && item.message.includes("agent cleanup exceeded 7000ms"),
      ),
    ).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    // The turn, held to the run's deadline, may time out and close its session before cleanup does.
    expect(closeStarted).toBeGreaterThan(0);
  }, 8_500);

  test("a finished run whose many panes close one at a time still succeeds", async () => {
    const base = createFakeAdapter({ script: () => ({}) });
    let closing = Promise.resolve();
    const closed = new Set<string>();
    const adapter: AgentSessionAdapter = {
      ...base,
      activate: async (request) => {
        const session = await base.activate(request);
        session.close = () => {
          closing = closing.then(async () => {
            if (closed.has(request.key)) return;
            await Bun.sleep(700);
            closed.add(request.key);
          });
          return closing;
        };
        return session;
      },
    };
    const keys = Array.from({ length: 8 }, (_, index) => `agent-${index}`);
    const workflow = workflowOf("many-panes", async (context) => {
      await Promise.all(keys.map((key) => openReviewer(context, key)));
      return "done";
    });

    await runNew(workflow, null, {
      runRoot: tempRunDir(),
      runtime: runtime(adapter),
      deadline: future(),
    });
    expect([...closed].sort()).toEqual(keys);
  }, 12_000);

  test("a schema that isn't simple is taught by the heredoc and the schema", async () => {
    const LIST: OutputSchema<{ items: string[] }> = {
      type: "object",
      properties: { items: { type: "array", items: { type: "string" } } },
      required: ["items"],
    };
    let prompt = "";
    const adapter = createFakeAdapter({
      script: (context) => {
        prompt = context.prompt;
        return {};
      },
    });
    const workflow = workflowOf("not-simple", async (context) => {
      const agent = await openReviewer(context);
      return (await agent.run({ prompt: "list", schema: LIST, timeout: "60s", nudge: false }))
        .outcome.kind;
    });

    await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(prompt).toContain(" <<'WF_JSON'\n<json>\nWF_JSON\n\nThe JSON must match this schema:");
    expect(prompt).toContain(JSON.stringify(LIST));
    expect(prompt).not.toContain("single quotes");
  });

  test("the command the prompt shows, copied as it stands with the value filled in, answers", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          const shown = context.prompt.split("return it by running:\n\n")[1]!.split("\n\n")[0]!;
          // The rule's own escape, on a value the shell would otherwise change.
          const command = shown.replace("<text>", "'it'\\''s $HOME'");
          const child = Bun.spawn(["sh", "-c", command], {
            env: {},
            stdout: "pipe",
            stderr: "pipe",
          });
          const [exitCode, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ exitCode, stdout, stderr }).toEqual({
            exitCode: 0,
            stdout: "wfa: result accepted\n",
            stderr: "",
          });
        },
      }),
    });
    const workflow = workflowOf("shown-command", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({
        prompt: "answer",
        schema: ANSWER_SCHEMA,
        timeout: "60s",
        nudge: false,
      });
      return result.outcome.answered ? result.outcome.value.answer : result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("it's $HOME");
  });

  test("runs a structured turn through a fake adapter and the real result endpoint", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        sessionRef: "fake-native",
        reportedCostsUsd: [0.01],
        act: async () => {
          expect(context.binding).toBeDefined();
          // The schema itself, bounds and all, not a rendering that drops them (E5).
          expect(context.prompt).toContain(" --answer <text>\n\nPut every value in single quotes");
          await expect(submit(context.binding!, { answer: "ready" })).resolves.toMatchObject({
            kind: "accepted",
          });
        },
      }),
    });
    const workflow = workflowOf("one-turn", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({
        prompt: "Review the fixture.",
        schema: ANSWER_SCHEMA,
        timeout: "60s",
      });
      if (result.outcome.kind !== "answered") throw new Error(result.outcome.reason);
      return result.outcome.value;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
      cwd: "/repo",
    });

    expect(result.value).toEqual({ answer: "ready" });
    expect(result.usage).toHaveLength(1);
    expect(result.usage[0]).toMatchObject({
      agent: "reviewer",
      execution: { alias: "review", harness: "fake" },
      sessions: [{ harness: "fake", id: "fake-native" }],
      billing: "unknown",
    });
    expect(result.usage[0]).not.toHaveProperty("spend");
    expect(adapter.closed).toEqual(["reviewer"]);
  });

  test("a nudged operation is timed from first delivery through natural answer release", async () => {
    const attempts: Array<{ began: number; answered: number; ended: number }> = [];
    let continuedAt = 0;
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          const began = Date.now();
          await Bun.sleep(15);
          if (context.kind === "nudge") await submit(context.binding!, { answer: "late" });
          const answered = Date.now();
          await Bun.sleep(20);
          attempts.push({ began, answered, ended: Date.now() });
        },
      }),
    });
    const workflow = workflowOf("nudged-times", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({ prompt: "Review.", schema: ANSWER_SCHEMA });
      continuedAt = Date.now();
      return result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("answered");
    const [first, nudge] = attempts;
    const { deliveredAt, settledAt } = result.usage[0]!;
    expect(Date.parse(deliveredAt!)).toBeLessThanOrEqual(first!.began);
    expect(attempts).toHaveLength(2);
    expect(nudge!.ended).toBeGreaterThan(nudge!.answered);
    expect(Date.parse(settledAt!)).toBeGreaterThanOrEqual(nudge!.ended);
    expect(Date.parse(settledAt!)).toBeLessThanOrEqual(continuedAt);
  });

  test("a timed-out operation settles at its deadline, not when the engine noticed", async () => {
    let deadline = future();
    const adapter = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const workflow = workflowOf("timed-out-times", async (context) => {
      const agent = await openReviewer(context);
      deadline = future(50);
      const result = await agent.run({
        prompt: "Wait.",
        timeout: new Date(deadline.unixMilliseconds),
        nudge: false,
      });
      return result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("timed-out");
    expect(result.usage[0]!.settledAt).toBe(new Date(deadline.unixMilliseconds).toISOString());
    expect(Date.parse(result.usage[0]!.deliveredAt!)).toBeLessThan(deadline.unixMilliseconds);
  });

  test("an operation queued behind another is timed from its own delivery", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await Bun.sleep(20);
          await submit(context.binding!, { answer: context.id });
        },
      }),
    });
    let asked = 0;
    const workflow = workflowOf("queued-times", async (context) => {
      const agent = await openReviewer(context);
      asked = Date.now();
      await Promise.all([
        agent.run({ prompt: "First.", schema: ANSWER_SCHEMA }),
        agent.run({ prompt: "Second.", schema: ANSWER_SCHEMA }),
      ]);
      return null;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    const [first, second] = result.usage;
    expect(Date.parse(first!.deliveredAt!)).toBeGreaterThanOrEqual(asked);
    expect(Date.parse(second!.deliveredAt!)).toBeGreaterThanOrEqual(Date.parse(first!.settledAt!));
  });

  test("a nudge that runs out of time settles at the turn's deadline", async () => {
    let nudgeDeadline = future();
    const adapter = createFakeAdapter({
      script: async (context) => {
        if (context.kind === "nudge") {
          await new Promise<void>((resolve) =>
            context.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        return {};
      },
    });
    const workflow = workflowOf("nudge-times-out", async (context) => {
      const agent = await openReviewer(context);
      nudgeDeadline = future(50);
      const result = await agent.run({
        prompt: "Review.",
        timeout: new Date(nudgeDeadline.unixMilliseconds),
        nudge: {},
      });
      return result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("timed-out");
    expect(result.usage[0]!.settledAt).toBe(new Date(nudgeDeadline.unixMilliseconds).toISOString());
  });

  test("an operation's own deadlines never outlast the run's", async () => {
    const seen: { start?: number; nudge?: number } = {};
    const inner = createSingleSessionHostFactory(createFakeAdapter({ script: () => ({}) }));
    const host: AgentRunHostFactory = {
      async openRun(spec) {
        const run = await inner.openRun(spec);
        return {
          ...run,
          async openAgent(request) {
            const session = await run.openAgent(request);
            const start = session.start.bind(session) as (
              ...args: Parameters<HarnessSession["start"]>
            ) => Promise<HarnessTurn>;
            return {
              ...session,
              start: (async (...args: Parameters<HarnessSession["start"]>) => {
                seen.start = args[0].deadline.unixMilliseconds;
                const turn = await start(...args);
                return {
                  ...turn,
                  nudge: (spec) => {
                    seen.nudge = spec.deadline.unixMilliseconds;
                    return turn.nudge(spec);
                  },
                } satisfies HarnessTurn;
              }) as HarnessSession["start"],
            };
          },
        };
      },
    };
    const deadline = future(5_000);
    const workflow = workflowOf("clamped-deadlines", async (context) => {
      const agent = await openReviewer(context);
      const late = future(60_000);
      await agent.run({ prompt: "Review.", timeout: new Date(late.unixMilliseconds), nudge: {} });
      return null;
    });

    await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline,
      runtime: { aliases: { review: { harness: "fake", model: "fake" } }, host },
    });

    expect(seen).toEqual({ start: deadline.unixMilliseconds, nudge: deadline.unixMilliseconds });
  });

  test("a turn with an invalid timeout is refused before it is queued", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("invalid-deadline", async (context) => {
      const agent = await openReviewer(context);
      const refused = agent.run({ prompt: "Review.", timeout: new Date(-1) });
      const none = agent.run({ prompt: "Review.", timeout: "0s" });
      return await outcomesOf([refused, none]);
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual([
      "a timeout's Date is a valid time",
      `a timeout is a positive duration: not "0s"`,
    ]);
    expect(adapter.turns).toEqual([]);
  });

  test("an operation that expires before dispatch settles at its deadline, undelivered", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const deadline = { unixMilliseconds: Date.now() - 1 };
    const workflow = workflowOf("expired-before-dispatch", async (context) => {
      const agent = await openReviewer(context);
      return (await agent.run({ prompt: "Review.", timeout: new Date(deadline.unixMilliseconds) }))
        .outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("timed-out");
    expect(result.usage[0]).not.toHaveProperty("deliveredAt");
    expect(result.usage[0]!.settledAt).toBe(new Date(deadline.unixMilliseconds).toISOString());
  });

  test("an agent's sessions join what its wfa calls report with what its adapter saw", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        sessionRef: "from-adapter",
        act: async () => {
          await submit(context.binding!, { wrong: true }, "from-launcher-1");
          await submit(context.binding!, { answer: "ready" }, "from-launcher-2");
          await submit(context.binding!, { answer: "ready" }, "from-launcher-2");
        },
      }),
    });
    const workflow = workflowOf("sessions", async (context) => {
      const agent = await openReviewer(context);
      await agent.run({ prompt: "Review.", schema: ANSWER_SCHEMA });
      return null;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.usage[0]!.sessions).toEqual([
      { harness: "fake", id: "from-launcher-1" },
      { harness: "fake", id: "from-launcher-2" },
      { harness: "fake", id: "from-adapter" },
    ]);
  });

  test("parallel preserves input order and cross-operation authority cannot settle", async () => {
    const bindings = new Map<string, HarnessOperationBinding>();
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const crossResponses: ResultSubmitResponse[] = [];
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          const binding = context.binding!;
          bindings.set(context.activation.key, binding);
          if (bindings.size === 2) release();
          await bothStarted;
          const otherKey = context.activation.key === "slow" ? "fast" : "slow";
          const other = bindings.get(otherKey)!;
          crossResponses.push(
            await submit({ ...binding, operationId: other.operationId }, { answer: "wrong" }),
          );
          await submit(binding, { answer: context.activation.key });
          if (context.activation.key === "slow") await Bun.sleep(10);
        },
      }),
    });
    const workflow = workflowOf("parallel", async (context) => {
      return context.parallel(
        ["slow", "fast"],
        async (key) => {
          const agent = await openReviewer(context, key);
          const result = await agent.run({
            prompt: `Answer as ${key}.`,
            schema: ANSWER_SCHEMA,
            timeout: "60s",
          });
          if (result.outcome.kind !== "answered") throw new Error(result.outcome.reason);
          return result.outcome.value.answer;
        },
        { timeout: "60s", concurrency: 2 },
      );
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual(["slow", "fast"]);
    expect(crossResponses).toHaveLength(2);
    expect(crossResponses.every((response) => response.kind === "rejected")).toBe(true);
    expect(
      crossResponses.every(
        (response) => response.kind === "rejected" && response.code === "wrong-agent",
      ),
    ).toBe(true);
    expect(new Set(result.usage.map((usage) => usage.operationId)).size).toBe(2);
  });

  test("an operation timeout closes its session and endpoint", async () => {
    let endpoint = "";
    const adapter = createFakeAdapter({
      script: async (context) => {
        endpoint = context.binding!.endpoint;
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const workflow = workflowOf("timeout", async (context) => {
      const agent = await context.agents.open({
        key: "slow",
        runtime: "review",
      });
      const result = await agent.run({
        prompt: "Wait.",
        timeout: "0.02s",
      });
      return result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("timed-out");
    expect(adapter.closed).toEqual(["slow"]);
    await expect(connect(endpoint)).rejects.toBeDefined();
  });

  test("an accepted result with no natural release fails within the release bound", async () => {
    let operationSignal: AbortSignal | undefined;
    const adapter = createFakeAdapter({
      script: async (context) => {
        operationSignal = context.signal;
        await submit(context.binding!, "accepted-before-hang");
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve();
          else context.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return {};
      },
    });
    const workflow = workflowOf("accepted-hang", async (context) => {
      const agent = await openReviewer(context, "hanging");
      const result = await agent.run({
        prompt: "Submit, then hang.",
        timeout: "0.02s",
      });
      return result.outcome.kind === "answered" ? result.outcome.value : result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "failed",
    );
    expect(
      await readAccepted(
        join(runRoot, workflow.meta.name, result.runId),
        result.usage[0]!.operationId,
      ),
    ).toEqual({ value: "accepted-before-hang" });
    // The run's deadline is a minute off and the test's timeout five seconds: only the release
    // bound ends the hang in time, and leaves its operation unresolved.
    expect(String((result.cause as AggregateError).errors)).toContain(
      "cleanup-unresolved: hanging",
    );
    const { reason } = decideEnding({ error: result }, undefined, () => "").ending as {
      reason: string;
    };
    expect(reason.split("cleanup-unresolved: hanging")).toHaveLength(2);
    expect(operationSignal?.aborted).toBe(true);
    expect(adapter.closed).toEqual(["hanging"]);
  }, 5_000);

  test("accepted-result quarantine prevents the logical queue from continuing", async () => {
    const fake = createFakeAdapter({
      script: async (context) => {
        await submit(context.binding!, "accepted");
        await new Promise<void>((resolve) => {
          if (context.signal.aborted) resolve();
          else context.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => {
      let quarantined = false;
      return {
        start: starting(async (turn, binding) => {
          if (quarantined) throw new Error("harness session is quarantined");
          const native = await dispatch(session, turn, binding);
          return {
            ...native,
            async release() {
              quarantined = true;
              return { kind: "quarantined" as const, reason: "release unresolved" };
            },
          };
        }),
      };
    });
    const workflow = workflowOf("accepted-quarantine", async (context) => {
      const agent = await openReviewer(context);
      const first = await agent.run({ prompt: "one", timeout: "60s" });
      const second = await agent.run({ prompt: "two", timeout: "60s" }).then(
        (value) => value.outcome.kind,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      return [first.outcome.kind, second];
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "failed",
    );
    expect(
      await readAccepted(
        join(runRoot, workflow.meta.name, result.runId),
        result.usage[0]!.operationId,
      ),
    ).toEqual({ value: "accepted" });
    expect(fake.turns).toHaveLength(1);
  });

  test("one agent serializes runs and the default nudge reuses its authority", async () => {
    let active = 0;
    let maximumActive = 0;
    const operationIds: string[] = [];
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          operationIds.push(context.binding!.operationId);
          await Bun.sleep(5);
          if (context.turn !== 1) {
            await submit(context.binding!, `answer-${context.turn}`);
          }
          active -= 1;
        },
      }),
    });
    const workflow = workflowOf("queue-and-nudge", async (context) => {
      const agent = await openReviewer(context);
      const first = agent.run({
        prompt: "First.",
        timeout: "60s",
      });
      const second = agent.run({ prompt: "Second.", timeout: "60s" });
      const results = await Promise.all([first, second]);
      return results.map((result) =>
        result.outcome.kind === "answered" ? result.outcome.value : result.outcome.kind,
      );
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual(["answer-2", "answer-3"]);
    expect(maximumActive).toBe(1);
    expect(new Set(operationIds).size).toBe(2);
    expect(operationIds[1]).toBe(operationIds[0]);
    expect(operationIds[2]).not.toBe(operationIds[0]);
    expect(result.usage).toHaveLength(2);
    expect(adapter.turns.map((turn) => turn.kind)).toEqual(["turn", "nudge", "turn"]);
  });

  test("a run can disable the default nudge", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("no-nudge", async (context) => {
      const agent = await context.agents.open({ key: "reviewer", runtime: "review" });
      const result = await agent.run({ prompt: "Review.", nudge: false });
      return result.outcome.kind;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("unanswered");
    expect(adapter.turns.map((turn) => turn.kind)).toEqual(["turn"]);
  });

  test("an accepted result waits for pending native acquisition and release", async () => {
    let closeNudge!: () => void;
    const nudgeClosed = new Promise<void>((resolve) => {
      closeNudge = resolve;
    });
    let submitted!: () => void;
    const accepted = new Promise<void>((resolve) => {
      submitted = resolve;
    });
    let returned = false;
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          async nudge() {
            await submit(binding, "accepted-during-nudge-start");
            submitted();
            await nudgeClosed;
            return native;
          },
        };
      }),
      async close(reason?: string) {
        closeNudge();
        await session.close(reason);
      },
    }));
    const workflow = workflowOf("pending-nudge", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({
        prompt: "Review.",
        timeout: "60s",
        nudge: {},
      });
      returned = true;
      return result.outcome.kind === "answered" ? result.outcome.value : result.outcome.kind;
    });

    const running = runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    await accepted;
    await Bun.sleep(0);
    expect(returned).toBe(false);
    closeNudge();
    const result = await running;
    expect(returned).toBe(true);
    expect(result.value).toBe("accepted-during-nudge-start");
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("an accepted artifact survives acquisition rejection without workflow success", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, () => ({
      start: starting(async (_turn, binding) => {
        await submit(binding, "accepted-before-start-rejection");
        throw new Error("native start rejected after dispatch");
      }),
    }));
    const workflow = workflowOf("accepted-start-rejection", async (context) => {
      const agent = await openReviewer(context);
      const result = await agent.run({ prompt: "Review.", timeout: "60s" });
      return result.outcome.kind === "answered" ? result.outcome.value : result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "failed",
    );
    expect(
      await readAccepted(
        join(runRoot, workflow.meta.name, result.runId),
        result.usage[0]!.operationId,
      ),
    ).toEqual({ value: "accepted-before-start-rejection" });
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("an unresolved accepted-result release closes the logical queue", async () => {
    const fake = createFakeAdapter({
      script: async (context) => {
        await submit(context.binding!, "accepted-before-stuck-release");
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return { ...native, release: () => new Promise(() => undefined) };
      }),
    }));
    const workflow = workflowOf("stuck-accepted-release", async (context) => {
      const agent = await openReviewer(context);
      const first = agent.run({ prompt: "First.", timeout: "60s" });
      const second = agent.run({ prompt: "Do not dispatch.", timeout: "60s" });
      return outcomesOf([first, second]);
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "failed",
    );
    expect(
      await readAccepted(
        join(runRoot, workflow.meta.name, result.runId),
        result.usage[0]!.operationId,
      ),
    ).toEqual({ value: "accepted-before-stuck-release" });
    expect(fake.turns).toHaveLength(1);
    expect(fake.closed).toEqual(["reviewer"]);
  }, 6_500);

  test("an agent keeps its first alias resolution", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, "stable");
        },
      }),
    });
    const configured = runtime(adapter);
    const workflow = workflowOf("identity", async (context) => {
      const agent = await openReviewer(context);
      (configured.aliases as Record<string, { model: string }>).review!.model = "changed";
      const reopened = await openReviewer(context);
      await agent.run({ prompt: "Answer." });
      return { sameAgent: agent === reopened, model: reopened.execution.model };
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: configured,
    });

    expect(result.value).toEqual({ sameAgent: true, model: "fake" });
    expect(adapter.turns).toHaveLength(1);
  });

  test("reattaching to a pending agent honors the new caller's shorter deadline", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        await gate;
        return fake.activate(request);
      },
    };
    const workflow = workflowOf("reattach-deadline", async (context) => {
      const first = openReviewer(context);
      try {
        await context.agents.open({
          key: "reviewer",
          timeout: "0.02s",
          runtime: "review",
        });
        return "unexpected";
      } catch (error) {
        release();
        await first;
        return error instanceof Error && "code" in error ? String(error.code) : "wrong-error";
      }
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("deadline-exceeded");
    expect(fake.activations).toHaveLength(1);
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("a pending reattachment is bounded by its enclosing parallel deadline", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        await gate;
        return fake.activate(request);
      },
    };
    const workflow = workflowOf("scoped-reattach", async (context) => {
      const first = openReviewer(context);
      try {
        await context.parallel(
          [null],
          async () => {
            await openReviewer(context);
          },
          { timeout: "0.02s" },
        );
        return "unexpected";
      } catch (error) {
        release();
        await first;
        return error instanceof Error && "code" in error ? String(error.code) : "wrong-error";
      }
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("deadline-exceeded");
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("a parallel deadline owns pending native turn acquisition", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquiredAfterScope = 0;
    let observedTurnDeadline = 0;
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        observedTurnDeadline = turn.deadline.unixMilliseconds;
        await gate;
        const native = await dispatch(session, turn, binding);
        acquiredAfterScope += 1;
        return native;
      }),
    }));
    const workflow = workflowOf("scoped-start", async (context) => {
      const agent = await openReviewer(context);
      const scopeDeadline = { unixMilliseconds: Date.now() + 20 };
      const outcome = await context
        .parallel(
          [null],
          async () => {
            const result = await agent.run({
              prompt: "Wait.",
              timeout: "60s",
            });
            return result.outcome.kind;
          },
          { timeout: new Date(scopeDeadline.unixMilliseconds) },
        )
        .then(
          (values) => values[0]!,
          (error: unknown) =>
            error instanceof Error && "code" in error ? String(error.code) : "wrong-error",
        );
      expect(observedTurnDeadline).toBe(scopeDeadline.unixMilliseconds);
      release();
      await Bun.sleep(0);
      return outcome;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(acquiredAfterScope).toBe(0);
    expect(fake.turns).toHaveLength(0);
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("a nudge acquired after its parallel deadline is released exactly once", async () => {
    let releaseNudge!: () => void;
    const nudgeGate = new Promise<void>((resolve) => {
      releaseNudge = resolve;
    });
    let lateReleases = 0;
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          async nudge() {
            await nudgeGate;
            return {
              ...native,
              async release() {
                lateReleases += 1;
                return { kind: "quarantined" as const, reason: "late nudge" };
              },
            };
          },
        };
      }),
    }));
    const workflow = workflowOf("late-nudge", async (context) => {
      const agent = await openReviewer(context);
      const outcome = await context
        .parallel(
          [null],
          async () => {
            const result = await agent.run({
              prompt: "Review.",
              timeout: "60s",
              nudge: {},
            });
            return result.outcome.kind;
          },
          { timeout: "0.02s" },
        )
        .then(
          (values) => values[0]!,
          (error: unknown) =>
            error instanceof Error && "code" in error ? String(error.code) : "wrong-error",
        );
      releaseNudge();
      return outcome;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    const turns = await readTurns(join(runRoot, workflow.meta.name, result.runId));
    expect(turns).toHaveLength(1);
    expect(["timed-out", "cancelled"]).toContain(turns[0]!.outcome);
    expect(lateReleases).toBe(1);
    expect(fake.closed).toEqual(["reviewer"]);
  });

  test("a parallel deadline cancels owned turns before rejecting and cleanup closes them", async () => {
    const adapter = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const workflow = workflowOf("parallel-timeout", async (context) => {
      await context.parallel(
        ["one", "two"],
        async (key) => {
          const agent = await openReviewer(context, key);
          await agent.run({ prompt: "Wait.", timeout: "60s" });
        },
        { timeout: "0.02s", concurrency: 2 },
      );
      return null;
    });

    expect(
      await causeOf(
        runNew(workflow, null, {
          runRoot: tempRunDir(),
          runtime: runtime(adapter),
          deadline: future(),
        }),
      ),
    ).toMatchObject({ code: "deadline-exceeded" });
    expect(adapter.closed.sort()).toEqual(["one", "two"]);
    expect(adapter.turns.every((turn) => turn.signal.aborted)).toBe(true);
  });

  test("a parallel deadline rejects even when a callback cannot cooperate", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("non-cooperative", async (context) => {
      await context.parallel([null], () => new Promise<never>(() => undefined), {
        timeout: "0.02s",
      });
      return null;
    });

    expect(
      await causeOf(
        runNew(workflow, null, {
          runRoot: tempRunDir(),
          runtime: runtime(adapter),
          deadline: future(),
        }),
      ),
    ).toMatchObject({ code: "deadline-exceeded" });
  });

  test("parallel waits for fire-and-forget agent work and bounds it with the same scope", async () => {
    let signal: AbortSignal | undefined;
    const adapter = createFakeAdapter({
      script: async (context) => {
        signal = context.signal;
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const workflow = workflowOf("owned-work", async (context) => {
      await context.parallel(
        [null],
        async () => {
          const agent = await openReviewer(context, "owned");
          void agent.run({ prompt: "Wait.", timeout: "60s" });
        },
        { timeout: "0.02s" },
      );
      return null;
    });

    expect(
      await causeOf(
        runNew(workflow, null, {
          runRoot: tempRunDir(),
          runtime: runtime(adapter),
          deadline: future(),
        }),
      ),
    ).toMatchObject({ code: "deadline-exceeded" });
    expect(signal?.aborted).toBe(true);
    expect(adapter.closed).toEqual(["owned"]);
  });

  test("parallel retains an early rejected owned run until the scope settles", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, "first");
        },
      }),
    });
    const workflow = workflowOf("owned-rejection", async (context) => {
      await context.parallel(
        [null],
        async () => {
          const agent = await openReviewer(context, "owned-rejection");
          const first = agent.run({
            prompt: "First specification.",
            timeout: "60s",
          });
          void agent.run({ prompt: "Refused.", timeout: "0s" });
          await first;
        },
        { timeout: "60s" },
      );
      return null;
    });

    await expect(
      runNew(workflow, null, {
        runRoot: tempRunDir(),
        runtime: runtime(adapter),
        deadline: future(),
      }),
    ).rejects.toThrow("a timeout is a positive duration");
    expect(adapter.turns).toHaveLength(1);
  });

  test("parallel owns fire-and-forget agent activation", async () => {
    let activated = false;
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        await Bun.sleep(20);
        const session = await fake.activate(request);
        activated = true;
        return session;
      },
    };
    const workflow = workflowOf("owned-activation", async (context) => {
      await context.parallel(
        [null],
        async () => {
          void openReviewer(context, "activating");
        },
        { timeout: "60s" },
      );
      return activated;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe(true);
    expect(fake.closed).toEqual(["activating"]);
  });

  test("a detached descendant cannot dispatch after its parallel scope succeeds", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let late!: Promise<string>;
    const adapter = createFakeAdapter({ script: () => ({}) });
    const workflow = workflowOf("sealed-scope", async (context) => {
      await context.parallel(
        [null],
        async () => {
          const agent = await openReviewer(context, "sealed");
          late = (async () => {
            await gate;
            try {
              await agent.run({ prompt: "Too late.", timeout: "60s" });
              return "dispatched";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          })();
        },
        { timeout: "60s" },
      );
      release();
      return late;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe("parallel execution scope is closed");
    expect(adapter.turns).toHaveLength(0);
  });

  test("parallel owns a fire-and-forget nested parallel", async () => {
    let nestedFinished = false;
    const workflow = workflowOf("owned-nested", async (context) => {
      await context.parallel(
        [null],
        async () => {
          void context.parallel(
            [null],
            async () => {
              await Bun.sleep(20);
              nestedFinished = true;
            },
            { timeout: "60s" },
          );
        },
        { timeout: "60s" },
      );
      return nestedFinished;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(createFakeAdapter({ script: () => ({}) })),
    });

    expect(result.value).toBe(true);
  });

  test("a detached descendant cannot start nested parallel after its parent succeeds", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let nestedRan = false;
    let late!: Promise<string>;
    const workflow = workflowOf("sealed-nested", async (context) => {
      await context.parallel(
        [null],
        async () => {
          late = (async () => {
            await gate;
            try {
              await context.parallel(
                [null],
                async () => {
                  nestedRan = true;
                },
                { timeout: "60s" },
              );
              return "dispatched";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          })();
        },
        { timeout: "60s" },
      );
      release();
      return late;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(createFakeAdapter({ script: () => ({}) })),
    });

    expect(result.value).toBe("parallel execution scope is closed");
    expect(nestedRan).toBe(false);
  });

  test("deadline expiry during unresolved native start records timeout and fails the run", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        await Bun.sleep(20);
        return dispatch(session, turn, binding);
      }),
    }));
    const workflow = workflowOf("start-deadline", async (context) => {
      const agent = await openReviewer(context, "starting");
      const result = await agent.run({
        prompt: "Start slowly.",
        timeout: "0.01s",
      });
      return result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(fake.closed).toEqual(["starting"]);
  });

  test("a rejecting native cancel cannot replace a timed-out outcome", async () => {
    const fake = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          async release() {
            throw new Error(`cancel failed ${binding.operationId}`);
          },
        };
      }),
    }));
    const workflow = workflowOf("cancel-rejection", async (context) => {
      const agent = await openReviewer(context, "rejecting-cancel");
      const result = await agent.run({
        prompt: "Wait.",
        timeout: "0.02s",
      });
      return result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(String(result.cause)).toContain("cleanup failed");
    expect(fake.closed).toEqual(["rejecting-cancel"]);
  });

  test("a never-settling native release cannot block beyond cleanup grace", async () => {
    const fake = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          release: () => new Promise(() => undefined),
        };
      }),
    }));
    const workflow = workflowOf("stuck-cancel", async (context) => {
      const agent = await openReviewer(context, "stuck-cancel");
      const result = await agent.run({
        prompt: "Wait.",
        timeout: "0.02s",
      });
      return result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(fake.closed).toEqual(["stuck-cancel"]);
  }, 8_000);

  test("an indeterminate timed-out session is terminalized before its queue advances", async () => {
    const fake = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          release: async () => ({ kind: "quarantined", reason: "release unresolved" }),
        };
      }),
    }));
    const workflow = workflowOf("terminal-timeout", async (context) => {
      const agent = await openReviewer(context, "terminal");
      const first = agent.run({
        prompt: "Wait.",
        timeout: "0.02s",
      });
      const second = agent.run({ prompt: "Do not dispatch.", timeout: "60s" });
      return outcomesOf([first, second]);
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(fake.turns).toHaveLength(1);
    expect(fake.closed).toEqual(["terminal"]);
  });

  test("a native timed-out outcome terminalizes the session before its queue advances", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          settled: Promise.resolve({
            state: "timed-out" as const,
            detail: "native deadline",
            resultEvidence: { kind: "unavailable" as const },
            reportedCostsUsd: [],
          }),
        };
      }),
    }));
    const workflow = workflowOf("native-timeout", async (context) => {
      const agent = await openReviewer(context, "terminal");
      const first = agent.run({ prompt: "First.", timeout: "60s" });
      const second = agent.run({ prompt: "Do not dispatch.", timeout: "60s" });
      return outcomesOf([first, second]);
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual(["timed-out", "logical agent is closed"]);
    expect(fake.turns).toHaveLength(1);
    expect(fake.closed).toEqual(["terminal"]);
  });

  test("an accepted result does not make an indeterminate native timeout reusable", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        await submit(binding, "accepted-at-native-timeout");
        return {
          ...native,
          settled: Promise.resolve({
            state: "timed-out" as const,
            detail: "native deadline",
            resultEvidence: { kind: "unavailable" as const },
            reportedCostsUsd: [],
          }),
          release: async () => ({
            kind: "quarantined" as const,
            reason: "native completion is indeterminate",
          }),
        };
      }),
    }));
    const workflow = workflowOf("accepted-native-timeout", async (context) => {
      const agent = await openReviewer(context, "terminal");
      const first = agent.run({ prompt: "First.", timeout: "60s" });
      const second = agent.run({ prompt: "Do not dispatch.", timeout: "60s" });
      return outcomesOf([first, second]);
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "failed",
    );
    expect(
      await readAccepted(
        join(runRoot, workflow.meta.name, result.runId),
        result.usage[0]!.operationId,
      ),
    ).toEqual({ value: "accepted-at-native-timeout" });
    expect(fake.turns).toHaveLength(1);
    expect(fake.closed).toEqual(["terminal"]);
  });

  test("owner cleanup retries a failed timeout-terminalization close", async () => {
    let closeAttempts = 0;
    const fake = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          release: async () => ({ kind: "quarantined", reason: "release unresolved" }),
        };
      }),
      async close(reason?: string) {
        closeAttempts += 1;
        if (closeAttempts === 1) {
          await Bun.sleep(10);
          throw new Error("transient close failure");
        }
        await session.close(reason);
      },
    }));
    const workflow = workflowOf("retry-close", async (context) => {
      const agent = await openReviewer(context, "retry-close");
      const result = await agent.run({
        prompt: "Wait.",
        timeout: "0.02s",
      });
      return result.outcome.kind;
    });

    const runRoot = tempRunDir();
    const result = await failedRun(
      runNew(workflow, null, {
        runRoot,
        livenessPolicy: shortReleasePolicy,
        deadline: future(),
        runtime: runtime(adapter),
      }),
    );

    expect((await readTurns(join(runRoot, workflow.meta.name, result.runId)))[0]?.outcome).toBe(
      "timed-out",
    );
    expect(closeAttempts).toBe(2);
    expect(fake.closed).toEqual(["retry-close"]);
  });

  test("parallel cancellation is requested before the deadline is observed", async () => {
    let cancellationObserved = false;
    const fake = createFakeAdapter({
      script: async (context) => {
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const adapter = adapterWith(fake, (session) => ({
      start: starting(async (turn, binding) => {
        const native = await dispatch(session, turn, binding);
        return {
          ...native,
          release(reason: string, deadline: { unixMilliseconds: number }) {
            cancellationObserved = true;
            return native.release(reason, deadline);
          },
        };
      }),
      async close(reason?: string) {
        cancellationObserved = true;
        await session.close(reason);
      },
    }));
    const workflow = workflowOf("cancel-order", async (context) => {
      try {
        await context.parallel(
          [null],
          async () => {
            const agent = await openReviewer(context, "cancel-order");
            await agent.run({ prompt: "Wait.", timeout: "60s" });
          },
          { timeout: "0.02s" },
        );
      } catch {
        return cancellationObserved;
      }
      return false;
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBe(true);
  });

  test("shutdown does not dispatch an already queued fire-and-forget run", async () => {
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const adapter = createFakeAdapter({
      script: async (context) => {
        began();
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    const workflow = workflowOf("queued-shutdown", async (context) => {
      const agent = await openReviewer(context, "queued");
      void agent.run({ prompt: "Wait.", timeout: "60s" });
      void agent.run({ prompt: "Never dispatch.", timeout: "60s" });
      await started;
      return null;
    });
    const runRoot = tempRunDir();

    const result = await runNew(workflow, null, {
      runRoot,
      runtime: runtime(adapter),
      deadline: future(),
    });

    expect(adapter.turns).toHaveLength(1);
    const { dir } = await openRun(runRoot, workflow.meta.name, result.runId);
    expect(await readdir(join(dir, "ops"))).toEqual(["queued.1"]);
  });

  test("adapter activation failure still closes earlier sessions and the endpoint", async () => {
    let endpoint = "";
    const fake = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          endpoint = context.binding!.endpoint;
          await submit(context.binding!, "done");
        },
      }),
    });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        if (request.key === "broken") throw new Error("activation failed");
        return fake.activate(request);
      },
    };
    const workflow = workflowOf("activation-failure", async (context) => {
      const good = await openReviewer(context, "good");
      await good.run({ prompt: "Finish.", timeout: "60s" });
      await openReviewer(context, "broken");
      return null;
    });

    await expect(
      runNew(workflow, null, {
        runRoot: tempRunDir(),
        runtime: runtime(adapter),
        deadline: future(),
      }),
    ).rejects.toThrow("activation failed");
    expect(fake.closed).toEqual(["good"]);
    await expect(connect(endpoint)).rejects.toBeDefined();
  });

  test("owner cleanup drains a rejected fire-and-forget activation", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter: AgentSessionAdapter = {
      ...fake,
      async activate(request) {
        await Bun.sleep(10);
        throw new Error(`activation failed for ${request.key}`);
      },
    };
    const workflow = workflowOf("detached-activation", async (context) => {
      void openReviewer(context, "detached");
      return null;
    });
    const started = performance.now();

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toBeNull();
    expect(performance.now() - started).toBeGreaterThanOrEqual(8);
  });
});

describe("agent.close()", () => {
  test("ends an agent before the run does, and its key is not opened again", async () => {
    let endpoint = "";
    const adapter = createFakeAdapter({
      script: () => ({
        act: async (context) => {
          endpoint = context.binding!.endpoint;
          await submit(context.binding!, { answer: "done" });
        },
      }),
    });
    const workflow = workflowOf("stop", async (context) => {
      const agent = await openReviewer(context);
      await agent.run({ prompt: "Review.", schema: ANSWER_SCHEMA });
      const stopped = await agent.close("answered");
      const socketClosed = await connect(endpoint).then(
        () => false,
        () => true,
      );
      const closedAtStop = [...adapter.closed];
      const again = await agent.close();
      const reopened = await openReviewer(context).then(
        () => "opened",
        (error: Error) => error.message,
      );
      const ran = await agent.run({ prompt: "More." }).then(
        () => "ran",
        (error: Error) => error.message,
      );
      return { stopped, socketClosed, closedAtStop, again, reopened, ran };
    });

    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(adapter),
    });

    expect(result.value).toEqual({
      stopped: true,
      socketClosed: true,
      closedAtStop: ["reviewer"],
      again: false,
      reopened: "agent reviewer was stopped (answered); its key is not opened again",
      ran: "logical agent is closed",
    });
  });

  test.each(["always", "on-failure"] as const)(
    "cancels a running turn and keeps its pane for %s",
    async (keepPane) => {
      let began!: () => void;
      const started = new Promise<void>((resolve) => {
        began = resolve;
      });
      const keeps: (boolean | undefined)[] = [];
      const fake = createFakeAdapter({
        script: async (context) => {
          began();
          await new Promise<void>((resolve) =>
            context.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          return {};
        },
      });
      const adapter = adapterWith(fake, (session) => ({
        close: (reason, options) => {
          keeps.push(options?.keep);
          return session.close(reason, options);
        },
      }));
      const workflow = workflowOf("stop-busy", async (context) => {
        const agent = await context.agents.open({ key: "lens", runtime: "review" });
        const turn = agent.run({ prompt: "Wait." });
        await started;
        await agent.close("no longer needed");
        return (await turn).outcome.kind;
      });

      const result = await runKeeping(workflow, keepPane, {
        runRoot: tempRunDir(),
        deadline: future(),
        runtime: runtime(adapter),
      });

      expect(result.value).toBe("cancelled");
      expect(keeps[0]).toBe(true);
    },
  );

  test("on-failure closes the pane after an answered turn", async () => {
    const keeps: boolean[] = [];
    const fake = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, { answer: "done" });
        },
      }),
    });
    const adapter = adapterWith(fake, (session) => ({
      close: (reason, options) => {
        keeps.push(options?.keep ?? false);
        return session.close(reason, options);
      },
    }));
    await runKeeping(
      workflowOf("stop-answered", async (context) => {
        const agent = await context.agents.open({ key: "lens", runtime: "review" });
        await agent.run({ prompt: "Answer.", schema: ANSWER_SCHEMA });
        await agent.close();
        expect(keeps).toEqual([false]);
        return null;
      }),
      "on-failure",
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
  });

  test("stops the caller and rejects every later lookup, with one release notification", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const config = runtime(adapter);
    config.host = { ...config.host, caller: { harness: "fake", cwd: process.cwd() } };
    const releases: string[] = [];
    const result = await runNew(
      workflowOf("stop-caller", async (context) => {
        const caller = (await context.agents.caller({ key: "author" }))!;
        expect(await caller.close("finished editing")).toBe(true);
        expect(releases).toEqual(["finished editing"]);
        for (const lookup of [
          () => context.agents.caller({ key: "author" }),
          () => context.agents.forkCaller({ key: "child" }),
        ]) {
          await expect(lookup()).rejects.toThrow("agent author was stopped (finished editing)");
        }
        expect(await caller.close()).toBe(false);
        await expect(caller.run({ prompt: "More." })).rejects.toThrow("logical agent is closed");
        return null;
      }),
      null,
      {
        runRoot: tempRunDir(),
        deadline: future(),
        runtime: config,
        onCallerStopped: async (reason) => {
          releases.push(reason);
        },
      },
    );
    expect(result.value).toBeNull();
    expect(releases).toEqual(["finished editing"]);
  });

  test("stopping a busy caller cancels the run turn before returning it to the operator", async () => {
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    let interrupted = false;
    const fake = createFakeAdapter({
      script: async (context) => {
        began();
        await new Promise<void>((resolve) =>
          context.signal.addEventListener(
            "abort",
            () => {
              interrupted = true;
              resolve();
            },
            { once: true },
          ),
        );
        return {};
      },
    });
    const config = runtime(fake);
    config.host = { ...config.host, caller: { harness: "fake", cwd: process.cwd() } };
    let released = false;
    await runNew(
      workflowOf("stop-busy-caller", async (context) => {
        const caller = (await context.agents.caller({ key: "author" }))!;
        const turn = caller.run({ prompt: "Wait." });
        await started;
        expect(await caller.close()).toBe(true);
        expect(released).toBe(true);
        expect((await turn).outcome.kind).toBe("cancelled");
        return null;
      }),
      null,
      {
        runRoot: tempRunDir(),
        deadline: future(),
        runtime: config,
        onCallerStopped: async () => {
          expect(interrupted).toBe(true);
          released = true;
        },
      },
    );
  });

  test("concurrent stops wait for teardown and use the default reason", async () => {
    let closing!: () => void;
    const began = new Promise<void>((resolve) => {
      closing = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reasons: (string | undefined)[] = [];
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      close: async (reason, options) => {
        reasons.push(reason);
        closing();
        await released;
        await session.close(reason, options);
      },
    }));
    await runNew(
      workflowOf("stop-concurrent", async (context) => {
        const agent = await openReviewer(context);
        const first = agent.close();
        await began;
        let secondDone = false;
        const second = agent.close().then((value) => {
          secondDone = true;
          return value;
        });
        await Bun.sleep(0);
        expect(secondDone).toBe(false);
        release();
        expect(await Promise.all([first, second])).toEqual([true, true]);
        expect(reasons).toEqual(["stopped by the workflow"]);
        await expect(agent.fork({ key: "child" })).rejects.toThrow("logical agent is closed");
        await expect(openReviewer(context)).rejects.toThrow(
          "agent reviewer was stopped (stopped by the workflow)",
        );
        expect(await agent.close()).toBe(false);
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
  });

  test("a failed close revokes the socket and a later stop retries teardown", async () => {
    let endpoint = "";
    let closes = 0;
    const fake = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          endpoint = context.binding!.endpoint;
          await submit(context.binding!, { answer: "done" });
        },
      }),
    });
    const adapter = adapterWith(fake, (session) => ({
      close: async (reason, options) => {
        if (++closes === 1) throw new Error("close failed once");
        await session.close(reason, options);
      },
    }));
    await runNew(
      workflowOf("stop-retry", async (context) => {
        const agent = await openReviewer(context);
        await agent.run({ prompt: "Answer.", schema: ANSWER_SCHEMA });
        await expect(agent.close()).rejects.toThrow("close failed once");
        await expect(connect(endpoint)).rejects.toBeDefined();
        expect(await agent.close()).toBe(true);
        expect(closes).toBe(2);
        expect(await agent.close()).toBe(false);
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
  });

  test("stop is owned by its stage and a sealed stage cannot start another stop", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closing!: () => void;
    const began = new Promise<void>((resolve) => {
      closing = resolve;
    });
    let later!: Promise<string>;
    const fake = createFakeAdapter({ script: () => ({}) });
    const adapter = adapterWith(fake, (session) => ({
      close: async (reason, options) => {
        closing();
        await released;
        await session.close(reason, options);
      },
    }));
    const handle = await startNew(
      workflowOf("stop-stage", async (context) => {
        const reviewer = await openReviewer(context);
        const other = await openReviewer(context, "other");
        await context.stage("cleanup", async () => {
          later = new Promise<string>((resolve) => {
            setTimeout(() => {
              void other.close().then(
                () => resolve("stopped"),
                (error: Error) => resolve(error.message),
              );
            }, 40);
          });
          setTimeout(() => {
            release();
          }, 20);
          void reviewer.close();
        });
        expect(fake.closed).toEqual(["reviewer"]);
        expect(await later).toBe("parallel execution scope is closed");
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
    await began;
    expect(handle.inspect().stages[0]!.endedAt).toBeUndefined();
    await handle.result;
  });

  test("stop respects its calling scope's deadline while teardown remains run-owned", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter = adapterWith(createFakeAdapter({ script: () => ({}) }), (session) => ({
      close: async (reason, options) => {
        await released;
        await session.close(reason, options);
      },
    }));
    await runNew(
      workflowOf("stop-deadline", async (context) => {
        const reviewer = await openReviewer(context);
        try {
          await expect(
            context.parallel(
              [0],
              async () => {
                await reviewer.close();
              },
              { timeout: "0.02s" },
            ),
          ).rejects.toBeInstanceOf(DeadlineExceededError);
        } finally {
          release();
        }
        expect(await reviewer.close()).toBe(true);
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
  });

  test("hand-back failure is logged after release, without failing a completed stop", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const config = runtime(adapter);
    config.host = { ...config.host, caller: { harness: "fake", cwd: process.cwd() } };
    const logs: string[] = [];
    await runNew(
      workflowOf("stop-handback-failed", async (context) => {
        const caller = (await context.agents.caller({ key: "author" }))!;
        expect(await caller.close()).toBe(true);
        expect(await caller.close()).toBe(false);
        expect(logs).toEqual(["awf: the calling session was not handed back: handback failed"]);
        return null;
      }),
      null,
      {
        runRoot: tempRunDir(),
        deadline: future(),
        runtime: config,
        onCallerStopped: () => {
          throw new Error("handback failed");
        },
        onLog: (message) => {
          logs.push(message);
        },
      },
    );
  });

  test("a queued turn refuses a stopped ref; only the running turn settles cancelled", async () => {
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const fake = createFakeAdapter({
      script: async (context) => {
        began();
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return {};
      },
    });
    await runNew(
      workflowOf("stop-queued", async (context) => {
        const agent = await openReviewer(context);
        const running = agent.run({ prompt: "First." });
        await started;
        const queued = agent.run({ prompt: "Second." }).catch((error: Error) => error.message);
        await agent.close();
        expect((await running).outcome.kind).toBe("cancelled");
        expect(await queued).toBe("logical agent is closed");
        expect(fake.turns).toHaveLength(1);
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(fake) },
    );
  });

  test("a stopped layout target falls back rather than splitting its old pane", async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    await runNew(
      workflowOf("stop-beside", async (context) => {
        const lead = await openReviewer(context, "lead");
        await lead.close();
        await context.agents.open({
          key: "next",
          runtime: "review",
          pane: { beside: "lead", side: "right" },
        });
        expect(
          adapter.activations.find((activation) => activation.key === "next")!.layoutFallback,
        ).toBe("lead was stopped");
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
  });

  test("a failed open stays failed; a closed context refuses an open", async () => {
    const fake = createFakeAdapter({ script: () => ({}), refuse: () => "cannot open" });
    let saved!: WorkflowContext;
    const result = await runNew(
      workflowOf("stop-failed-open", async (context) => {
        saved = context;
        await expect(openReviewer(context)).rejects.toThrow("cannot open");
        await expect(openReviewer(context)).rejects.toThrow("cannot open");
        return null;
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(fake) },
    );
    expect(result.value).toBeNull();
    await expect(openReviewer(saved)).rejects.toThrow("workflow context is closed");
  });
});

describe("keys and routes refused", () => {
  test("a key with a colon is refused for an agent, a fork, the caller and a participant, naming the - key", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, { answer: "done" });
        },
      }),
    });
    const config = runtime(adapter);
    config.host = { ...config.host, caller: { harness: "fake", cwd: process.cwd() } };
    const message = (call: () => Promise<unknown>) =>
      call().then(
        () => "taken",
        (error: Error) => error.message,
      );
    const result = await runNew(
      workflowOf("colon-keys", async (context) => {
        const reviewer = await openReviewer(context);
        await reviewer.run({ prompt: "Review.", schema: ANSWER_SCHEMA });
        return [
          await message(() => openReviewer(context, "reviewer:security")),
          await message(() => reviewer.fork({ key: "reviewer:copy" })),
          await message(() => context.agents.caller({ key: "me:here" })),
          await message(() => context.participants.connect({ key: "lead:x" })),
        ];
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: config },
    );
    expect(result.value).toEqual([
      expect.stringContaining("such as reviewer-security"),
      expect.stringContaining("such as reviewer-copy"),
      expect.stringContaining("such as me-here"),
      expect.stringContaining("such as lead-x"),
    ]);
    for (const refusal of result.value as string[])
      expect(refusal).toContain("a colon, kept for awf's own event names");
  });

  test("a fork's flat placement or effort is refused, naming its runtime", async () => {
    const adapter = createFakeAdapter({
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, { answer: "done" });
        },
      }),
    });
    const result = await runNew(
      workflowOf("flat-fork", async (context) => {
        const reviewer = await openReviewer(context);
        await reviewer.run({ prompt: "Review.", schema: ANSWER_SCHEMA });
        return reviewer.fork({ key: "copy", placement: "headless" } as never).then(
          () => "taken",
          (error: Error) => error.message,
        );
      }),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
    expect(result.value).toContain(
      "a fork's placement goes in its runtime: fork({ key, runtime: { placement } })",
    );
  });

  test('a participant connected with to: "code" is refused, naming its declared {key}:reply', async () => {
    const adapter = createFakeAdapter({ script: () => ({}) });
    const result = await runNew(
      workflowOf("to-code", async (context) =>
        context.participants.connect({ key: "thread", to: "code" } as { key: string }).then(
          () => "connected",
          (error: Error) => error.message,
        ),
      ),
      null,
      { runRoot: tempRunDir(), deadline: future(), runtime: runtime(adapter) },
    );
    expect(result.value).toBe(
      'participant thread is connected without to: its messages reach the code when the workflow declares "thread:reply": ParticipantReply in events',
    );
  });
});

describe("pane records", () => {
  test("a run that fails still records where its panes went", async () => {
    const adapter = adapterWith(createFakeAdapter({ script: () => ({}) }), () => ({
      pane: () => ({ session: "awf", workspace: "run" as const, tab: "lens", kept: true as const }),
    }));
    const workflow = workflowOf("panes-failed", async (context) => {
      await context.agents.open({ key: "lens", runtime: "review" });
      throw new Error("the workflow gave up");
    });
    const failed = await runKeeping(workflow, "always", {
      runRoot: tempRunDir(),
      runtime: runtime(adapter),
      deadline: future(),
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(WorkflowRunError);
    expect((failed as WorkflowRunError).panes).toEqual([
      {
        callPath: [],
        agent: "lens",
        placed: { session: "awf", workspace: "run", tab: "lens", kept: true },
      },
    ]);
  });

  test("a pane reaches the host as its tab and front, and the run records it as written", async () => {
    const fake = createFakeAdapter({ script: () => ({}) });
    let kept = false;
    const adapter = adapterWith(fake, () => ({
      pane: () => ({
        session: "awf",
        workspace: "run" as const,
        tab: "review",
        ...(kept ? { kept: true as const } : {}),
      }),
    }));
    const workflow = workflowOf("pane", async (context) => {
      await context.agents.open({
        key: "lens",
        runtime: "review",
        pane: { tab: "review", front: true },
      });
      // Its pane is kept once the run's end closes it, as a host decides at close.
      kept = true;
      return null;
    });
    const runRoot = tempRunDir();
    const result = await runNew(workflow, null, {
      runRoot,
      runtime: runtime(adapter),
      deadline: future(),
    });
    expect(fake.activations[0]).toMatchObject({ layout: { tab: "review" }, front: true });
    expect(fake.activations[0]).not.toHaveProperty("keepPane");
    expect(result.panes).toEqual([
      {
        callPath: [],
        agent: "lens",
        pane: { tab: "review", front: true },
        placed: { session: "awf", workspace: "run", tab: "review", kept: true },
      },
    ]);
    // The log has where it went as it opened, and whether it stayed as it stopped.
    const logged = await readEvents(join(runRoot, "pane", result.runId));
    const opened = logged.find((line) => line.kind === "agent-opened");
    expect(opened).toMatchObject({
      pane: {
        pane: { tab: "review", front: true },
        placed: { session: "awf", workspace: "run", tab: "review" },
      },
    });
    expect(opened && "pane" in opened && opened.pane?.placed).not.toHaveProperty("kept");
    expect(logged.find((line) => line.kind === "agent-stopped")).toMatchObject({ kept: true });
  });

  test("the run records where each TUI agent's pane went, with its pane as written", async () => {
    let notKept: string | undefined;
    const adapter = adapterWith(createFakeAdapter({ script: () => ({}) }), () => ({
      pane: () => ({
        session: "awf",
        workspace: "run" as const,
        tab: "lens",
        fallback: "lead is not open",
        ...(notKept === undefined ? {} : { notKept }),
      }),
    }));
    const workflow = workflowOf("panes", async (context) => {
      await context.agents.open({
        key: "lens",
        runtime: "review",
        pane: { beside: "lead", side: "right" },
      });
      // Decided as it closes.
      notKept = "its harness did not settle";
      return null;
    });
    const runRoot = tempRunDir();
    const result = await runKeeping(workflow, "on-failure", {
      runRoot,
      runtime: runtime(adapter),
      deadline: future(),
    });
    expect(result.panes).toEqual([
      {
        callPath: [],
        agent: "lens",
        pane: { beside: "lead", side: "right" },
        placed: {
          session: "awf",
          workspace: "run",
          tab: "lens",
          fallback: "lead is not open",
          notKept: "its harness did not settle",
        },
      },
    ]);
    const logged = await readEvents(join(runRoot, "panes", result.runId));
    const stopped = logged.find((line) => line.kind === "agent-stopped");
    expect(stopped).toMatchObject({ notKept: "its harness did not settle" });
    expect(stopped).not.toHaveProperty("kept");
  });
});

function runtime(adapter: AgentSessionAdapter): AgentRuntimeConfig {
  return {
    aliases: {
      review: { harness: "fake", model: "fake" },
    },
    host: createSingleSessionHostFactory(adapter),
  };
}

function emptyRuntime(): AgentRuntimeConfig {
  return {
    aliases: {},
    host: createSingleSessionHostFactory(createFakeAdapter({ script: () => ({}) })),
  };
}

/**
 * A socket root of the test's own, which `check` finds empty once the run has closed its endpoint:
 * the shared one holds other runs' directories, which come and go. Short and under /tmp, as a
 * socket path past `sun_path` won't bind.
 */
async function withSocketRoot(check: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp("/tmp/cp-");
  try {
    await check(root);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function connect(endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
    socket.once("error", reject);
  });
}

function dispatch(
  session: HarnessSession,
  turn: AgentTextTurnSpec | AgentStructuredTurnSpec<JsonValue>,
  binding: HarnessOperationBinding,
) {
  return turn.schema
    ? session.start(turn as AgentStructuredTurnSpec<JsonValue>, binding)
    : session.start(turn as AgentTextTurnSpec, binding);
}

/** A fake with some of each session's surface replaced; `session` is the one being wrapped. */
function adapterWith(
  fake: AgentSessionAdapter,
  extend: (session: HarnessSession) => Partial<HarnessSession>,
): AgentSessionAdapter {
  return {
    ...fake,
    async activate(request) {
      const session = await fake.activate(request);
      return { ...session, ...extend(session) };
    },
  };
}

/** `start` is overloaded on the turn's schema, and a single implementation cannot say so. */
function starting(
  begin: (
    turn: AgentTextTurnSpec | AgentStructuredTurnSpec<JsonValue>,
    binding: HarnessOperationBinding,
  ) => Promise<HarnessTurn>,
): HarnessSession["start"] {
  return begin as HarnessSession["start"];
}

/** The run's own error, from the `WorkflowRunError` a run that opened its host rejects with. */
async function causeOf(result: Promise<unknown>): Promise<unknown> {
  const error = await result.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(WorkflowRunError);
  return (error as WorkflowRunError).cause;
}

function workflowOf<Result extends JsonValue>(
  name: string,
  run: (context: WorkflowContext) => Promise<Result>,
): RunnableWorkflow<null, Result> {
  return { meta: { name, description: name }, run };
}

function openReviewer(context: WorkflowContext, key = "reviewer") {
  return context.agents.open({ key, timeout: "60s", runtime: "review" });
}

/** What each run said, with a rejection standing in for its outcome kind. */
async function outcomesOf(runs: readonly Promise<RunResult<JsonValue>>[]): Promise<string[]> {
  const settled = await Promise.allSettled(runs);
  return settled.map((item) =>
    item.status === "fulfilled"
      ? item.value.outcome.kind
      : item.reason instanceof Error
        ? item.reason.message
        : String(item.reason),
  );
}

async function failedRun(result: Promise<unknown>): Promise<WorkflowRunError> {
  const error = await result.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(WorkflowRunError);
  expect(String((error as WorkflowRunError).cause)).toContain("cleanup failed");
  return error as WorkflowRunError;
}

test("parallel rejection waits for native stop completion before workflow continuation", async () => {
  const events: string[] = [];
  const aborted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const adapter = createFakeAdapter({
    script: async (context) => {
      await new Promise<void>((resolve) =>
        context.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      events.push("native aborted");
      aborted.resolve();
      await finish.promise;
      events.push("native ended");
      return {};
    },
  });
  const workflow = workflowOf("scope-stop-proof", async (context) => {
    const agent = await openReviewer(context);
    await context
      .parallel([null], () => agent.run({ prompt: "wait", timeout: "60s", nudge: false }), {
        timeout: "0.03s",
      })
      .catch(() => {
        events.push("parallel rejected");
      });
    return null;
  });
  const running = runNew(workflow, null, {
    runRoot: tempRunDir(),
    deadline: future(),
    runtime: runtime(adapter),
  });
  await aborted.promise;
  await Bun.sleep(0);
  try {
    expect(events).toEqual(["native aborted"]);
  } finally {
    finish.resolve();
    await running;
  }
  expect(events).toEqual(["native aborted", "native ended", "parallel rejected"]);
});

test("sibling failure cancels a turn even when its reason mentions a deadline", async () => {
  const started = Promise.withResolvers<void>();
  const adapter = createFakeAdapter({
    script: async (context) => {
      started.resolve();
      await new Promise<void>((resolve) =>
        context.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return {};
    },
  });
  const workflow = workflowOf("scope-stop-kind", async (context) => {
    const agent = await openReviewer(context);
    let pending!: Promise<RunResult<string>>;
    await context
      .parallel([0, 1], async (index) => {
        if (index === 0) {
          pending = agent.run({ prompt: "wait", nudge: false });
          await pending;
        } else {
          await started.promise;
          throw new Error("deadline report malformed");
        }
      })
      .catch(() => undefined);
    return (await pending).outcome.kind;
  });
  const result = await runNew(workflow, null, {
    runRoot: tempRunDir(),
    deadline: future(),
    runtime: runtime(adapter),
  });
  expect(result.value).toBe("cancelled");
});

test("slot opening failure records the reserved operation and closes its logical agent", async () => {
  const runRoot = tempRunDir();
  const adapter = createFakeAdapter({ script: () => ({}) });
  const workflow = workflowOf("slot-open-failure", async (context) => {
    const agent = await openReviewer(context);
    const [id] = await readdir(join(runRoot, "slot-open-failure"));
    await writeFile(join(runRoot, "slot-open-failure", id!, "ops"), "blocks op persistence");
    const first = await agent.run({ prompt: "never dispatched", nudge: false }).then(
      (run) => run.outcome.kind,
      () => "rejected",
    );
    const second = await agent.run({ prompt: "closed", nudge: false }).then(
      () => "continued",
      (error: unknown) => String(error),
    );
    return { first, second };
  });
  const result = await runNew(workflow, null, {
    runRoot,
    deadline: future(),
    runtime: runtime(adapter),
  });
  expect(result.usage).toHaveLength(1);
  expect(result.usage[0]!.settledAt).toBeDefined();
  expect(result.usage[0]!.deliveredAt).toBeUndefined();
  expect(result.value).toEqual({ first: "failed", second: "Error: logical agent is closed" });
  expect(adapter.turns).toHaveLength(0);
  expect(adapter.closed).toEqual(["reviewer"]);
});

test("an unexpected supervisor release throw fails the run instead of claiming cleanup", async () => {
  const fake = createFakeAdapter({
    script: (context) => ({
      reportedCostsUsd: [0.75],
      act: async () => {
        await submit(context.binding!, "saved");
      },
    }),
  });
  const adapter = adapterWith(fake, (session) => ({
    start: starting(async (turn, binding) => {
      const native = await dispatch(session, turn, binding);
      return {
        ...native,
        release: async () => {
          await native.settled;
          return {
            kind: "released" as const,
            get outcome(): never {
              throw new Error("unexpected native release evidence throw");
            },
          };
        },
      };
    }),
  }));
  const workflow = workflowOf("unexpected-release-throw", async (context) => {
    const agent = await openReviewer(context);
    return (await agent.run({ prompt: "answer", nudge: false })).outcome.kind;
  });
  const configured = runtime(adapter);
  configured.host = {
    ...configured.host,
    accounting: {
      pollMs: 5,
      stalledMs: 50,
      statusMs: 50,
      read: async () => ({ records: [], open: false }),
      billing: async () => "metered",
    },
  };
  const runRoot = tempRunDir();
  const error = await failedRun(
    runNew(workflow, null, { runRoot, deadline: future(), runtime: configured }),
  );
  expect(error.usage).toHaveLength(1);
  expect(error.usage[0]?.reportedCost).toEqual({ amount: 0.75, currency: "USD" });
  expect(error.usage[0]?.deliveredAt).toBeDefined();
  expect((await readTurns(join(runRoot, workflow.meta.name, error.runId)))[0]?.outcome).toBe(
    "failed",
  );
  expect(fake.closed).toEqual(["reviewer"]);
});

test("a late scope canceller is invoked synchronously and its throw is contained", async () => {
  let add: DecisionScope["add"];
  const decide = spyOn(RunDecisions.prototype, "decide").mockImplementation((_spec, scope) => {
    add = scope.add;
    return Promise.reject(new Error("decision failed"));
  });
  let invoked = false;
  try {
    const workflow = workflowOf("late-canceller", async (context) => {
      await context
        .parallel(
          [null],
          async () => {
            await context.decisions.decide({
              key: "q",
              model: "test",
              state: "test",
              questions: {},
            });
          },
          { timeout: "60s" },
        )
        .catch(() => undefined);
      const remove = add!(() => {
        invoked = true;
        throw new Error("stop callback failed");
      });
      expect(invoked).toBe(true);
      remove();
      return "continued";
    });
    const result = await runNew(workflow, null, {
      runRoot: tempRunDir(),
      deadline: future(),
      runtime: runtime(createFakeAdapter({ script: () => ({}) })),
    });
    expect(result.value).toBe("continued");
  } finally {
    decide.mockRestore();
  }
});
