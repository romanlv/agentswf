import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessActivation } from "../adapter";
import type { ProcessInput, ProcessResult, RunProcess } from "../command";
import { HARNESSES } from "../spec";
import { codexForkHome } from "../testing/codex-rollouts";
import { isolateHarnessHomes, recordCompaction, recordTurn } from "../testing/turn-records";
import { createHerdrRunHostFactory as createFactory, type HerdrConfig } from "./herdr";

let homes: ReturnType<typeof isolateHarnessHomes>;
beforeAll(() => {
  homes = isolateHarnessHomes("awf-herdr-test-");
});
beforeEach(() => homes.fresh());
afterAll(() => homes.restore());

type RunHost = Awaited<ReturnType<ReturnType<typeof createFactory>["openRun"]>>;
/** Every host a test opens, closed after it even when an assertion threw first. */
const openHosts = new Set<RunHost>();
afterEach(async () => {
  const hosts = [...openHosts];
  openHosts.clear();
  await Promise.allSettled(hosts.map((host) => host.close()));
});
function createHerdrRunHostFactory(...args: Parameters<typeof createFactory>) {
  const factory = createFactory(...args);
  return {
    ...factory,
    async openRun(...spec: Parameters<typeof factory.openRun>) {
      const host = await factory.openRun(...spec);
      openHosts.add(host);
      return host;
    },
  };
}

/** Herdr's settle wait, as distinct from the wait for a dialog a recorded turn holds open. */
function settleWait(input: ProcessInput): boolean {
  return verb(input) === "agent wait" && !input.argv.includes("--until");
}

/** The prompt text an `agent prompt` call carries, and whether it carries a delivery marker. */
function promptOf(input: ProcessInput): string | undefined {
  const text = input.argv[6];
  return text?.startsWith("[awf-delivery:") ? text : undefined;
}

const CONFIG: HerdrConfig = {
  session: "wf-lab",
  workspaceLabel: "e2",
  commandTimeoutMs: 1_000,
  startRetryMs: 0,
  trustSettleMs: 0,
};

function verb(input: ProcessInput): string {
  return input.argv.slice(3, 5).join(" ");
}

/** The `--timeout` herdr is told to wait for, as distinct from the process kill that backs it. */
function askedTimeout(input: ProcessInput): number {
  const index = input.argv.indexOf("--timeout");
  return index === -1 ? Number.NaN : Number(input.argv[index + 1]);
}

function argv(calls: ProcessInput[], key: string): string[] {
  const found = calls.find((call) => verb(call) === key);
  return found ? [...found.argv] : [];
}

describe("createHerdrRunHostFactory", () => {
  const deadline = () => ({ unixMilliseconds: Date.now() + 60_000 });
  const commandResult = (value: Record<string, unknown>): ProcessResult => ({
    stdout: JSON.stringify({ result: value }),
    stderr: "",
    exitCode: 0,
    timedOut: false,
  });
  const binding = (operationId: string) => ({
    endpoint: "/private/engine.sock",
    operationId,
  });

  const errorResult = (code: string): ProcessResult => ({
    stdout: JSON.stringify({ error: { code, message: code } }),
    stderr: "",
    exitCode: 1,
    timedOut: false,
  });

  function hostStub(options: { exposeSession?: boolean } = {}) {
    const calls: ProcessInput[] = [];
    let panes = 1;
    const run: RunProcess = async (input) => {
      calls.push(input);
      const command = verb(input);
      if (command === "workspace create") {
        return commandResult({
          workspace: { workspace_id: "w1" },
          tab: { tab_id: "w1:t1" },
          root_pane: { pane_id: "w1:p1" },
        });
      }
      if (command === "tab create") {
        panes += 1;
        return commandResult({
          tab: { tab_id: `w1:t${panes}` },
          root_pane: { pane_id: `w1:p${panes}` },
        });
      }
      if (command === "pane split") {
        panes += 1;
        return commandResult({ pane: { pane_id: `w1:p${panes}` } });
      }
      if (command === "agent prompt") {
        const text = promptOf(input);
        if (text) recordTurn(text, `session-${input.argv[5]}`);
        return commandResult({
          agent: {
            agent_status: "idle",
            ...(options.exposeSession === false
              ? {}
              : { agent_session: { kind: "id", value: `session-${input.argv[5]}` } }),
          },
        });
      }
      if (command === "agent read") {
        return {
          stdout: `${JSON.stringify({ result: {} })}\n${JSON.stringify({
            ...(options.exposeSession === false ? {} : { session_id: `session-${input.argv[5]}` }),
            result: "reviewed",
          })}`,
          stderr: "",
          exitCode: 0,
          timedOut: false,
        };
      }
      return commandResult({});
    };
    return { run, calls };
  }

  for (const broken of [false, true]) {
    test(
      broken
        ? "run-host receipt failure reaches delivery.failed instead of disappearing"
        : "run-host receipt reaches onReceived and answered release proves native idle",
      async () => {
        const home = mkdtempSync(join(tmpdir(), "awf-native-receipt-"));
        const project = join(home, "projects", "-repo");
        mkdirSync(project, { recursive: true });
        const base = hostStub();
        let submitted = false;
        const run: RunProcess = async (input) => {
          if (verb(input) === "agent prompt") {
            submitted = true;
            const prompt = input.argv[6]!;
            const rows = broken
              ? [
                  { type: "queue-operation", operation: "enqueue", content: prompt },
                  ...Array.from({ length: 4097 }, (_, i) => ({ uuid: `row-${i}` })),
                ]
              : [
                  { type: "user", uuid: "input", message: { role: "user", content: prompt } },
                  {
                    type: "assistant",
                    uuid: "answer",
                    parentUuid: "input",
                    message: { role: "assistant", model: "claude", content: [] },
                  },
                  { type: "system", subtype: "turn_duration", uuid: "end" },
                ];
            writeFileSync(
              join(project, "native.jsonl"),
              `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
            );
          }
          if (verb(input) === "agent wait" && submitted)
            return commandResult({ agent: { agent_status: "idle" } });
          return base.run(input);
        };
        const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
          runId: "receipt",
          cwd: "/repo",
          deadline: deadline(),
        });
        try {
          const session = await host.openAgent({
            key: "agent",
            cwd: "/repo",
            home,
            deadline: deadline(),
            execution: { harness: "claude", model: "opus" },
          });
          const turn = await session.start(
            { id: "one", prompt: "respond", deadline: deadline() },
            binding("receipt-op"),
          );
          await turn.settled;
          const observed = await Promise.race([
            broken ? turn.delivery!.failed : turn.delivery!.received,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("receipt evidence missing")), 1000),
            ),
          ]);
          expect(observed).toEqual(
            broken ? expect.stringContaining("ancestry exceeds") : expect.any(Number),
          );
          const release = await turn.release("admitted", deadline(), {
            answered: true,
            awaitCompletion: true,
          });
          expect(release.kind).toBe(broken ? "quarantined" : "released");
          expect(base.calls.some((call) => verb(call) === "pane close")).toBe(false);
        } finally {
          await host.close();
          rmSync(home, { recursive: true, force: true });
        }
      },
    );
  }

  test("a known pane receives another turn after siblings accumulate since launch", async () => {
    const home = mkdtempSync(join(tmpdir(), "awf-pane-receipt-horizon-"));
    const project = join(home, "projects", "-repo");
    mkdirSync(project, { recursive: true });
    const base = hostStub();
    let prompts = 0;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent prompt") {
        prompts += 1;
        const userId = `input-${prompts}`;
        const rows = [
          { type: "user", uuid: userId, message: { role: "user", content: input.argv[6]! } },
          {
            type: "assistant",
            uuid: `answer-${prompts}`,
            parentUuid: userId,
            message: { role: "assistant", model: "claude", content: [] },
          },
          { type: "system", subtype: "turn_duration", uuid: `end-${prompts}` },
        ];
        appendFileSync(
          join(project, `session-${input.argv[5]}.jsonl`),
          `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
        );
      }
      if (verb(input) === "agent wait" && prompts > 0)
        return commandResult({ agent: { agent_status: "idle" } });
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "receipt-horizon",
      cwd: "/repo",
      deadline: deadline(),
    });
    try {
      const session = await host.openAgent({
        key: "agent",
        cwd: "/repo",
        home,
        deadline: deadline(),
        execution: { harness: "claude", model: "opus" },
      });
      for (const id of ["first", "second"]) {
        if (id === "second") {
          // These are younger than pane launch, but older than this dispatch.
          for (let i = 0; i < 260; i++) writeFileSync(join(project, `sibling-${i}.jsonl`), "");
        }
        const turn = await session.start(
          { id, prompt: "respond", deadline: deadline() },
          binding(`horizon-${id}`),
        );
        expect((await turn.settled).state).toBe("completed");
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const received = await Promise.race([
            turn.delivery!.received,
            turn.delivery!.failed.then((reason) => {
              throw new Error(reason);
            }),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error("receipt evidence missing")), 1000);
            }),
          ]);
          expect(received).toEqual(expect.any(Number));
        } finally {
          clearTimeout(timeout);
        }
        expect(
          (
            await turn.release("admitted", deadline(), {
              answered: true,
              awaitCompletion: true,
            })
          ).kind,
        ).toBe("released");
      }
      expect(prompts).toBe(2);
    } finally {
      await host.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("waiting requires a run-local transcript home for sandbox panes", async () => {
    for (const home of [undefined, "/run/homes/claude"]) {
      const { run } = hostStub();
      const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
        runId: "waiting",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "waiter",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "opus" },
        ...(home ? { home } : {}),
        occupant: {
          launch: () => {
            throw new Error("unused");
          },
          release: async () => {},
          pane: async () => ({
            herdr: "run",
            prelude: "confined",
            ready: "ready",
            harness: "claude",
          }),
        },
      });
      expect(session.supportsWaiting).toBe(home ? true : undefined);
      await session.close();
      await host.close();
    }
  });

  test("an agent opened to place its pane at its first turn opens no tab until then", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const agent = await host.openAgent({
      key: "investigator",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
      paneAtFirstTurn: true,
    });
    expect(calls.filter((call) => verb(call) === "tab create")).toHaveLength(0);
    expect(agent.pane?.()).toBeUndefined();
    await (await agent.start({ id: "one", prompt: "look", deadline: deadline() }, binding("op-1")))
      .settled;
    expect(calls.filter((call) => verb(call) === "tab create")).toHaveLength(1);
    expect(agent.pane?.()).toBeDefined();
    await host.close();
  });

  test("a failed start keeps the screen its pane showed before it closed", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return errorResult("agent_exited");
      }
      if (verb(input) === "pane read" && input.argv.includes("visible")) {
        calls.push(input);
        return {
          stdout: "\u001b[31mzsh: command not found\u001b[0m\n",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        };
      }
      return baseRun(input);
    };
    const host = await createHerdrRunHostFactory({ ...CONFIG, startAttempts: 1 }, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const agent = await host.openAgent({
      key: "worker",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const turn = await agent.start(
      { id: "one", prompt: "go", deadline: deadline() },
      binding("op-1"),
    );

    await expect(turn.settled).resolves.toMatchObject({ state: "failed" });
    const read = calls.findIndex(
      (call) => verb(call) === "pane read" && call.argv.includes("visible"),
    );
    const closed = calls.findIndex((call) => verb(call) === "pane close");
    expect(read).toBeGreaterThan(-1);
    expect(closed).toBeGreaterThan(read);
    expect(await turn.screen?.()).toBe("zsh: command not found\n");
    await host.close();
  });

  test("a turn's screen is its pane's visible screen, read when asked", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) !== "pane read" || !input.argv.includes("visible")) return baseRun(input);
      calls.push(input);
      return { stdout: "Allow this edit?\n", stderr: "", exitCode: 0, timedOut: false };
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const agent = await host.openAgent({
      key: "worker",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const turn = await agent.start(
      { id: "one", prompt: "go", deadline: deadline() },
      binding("op-1"),
    );
    await turn.settled;

    expect(await turn.screen?.()).toBe("Allow this edit?\n");
    const read = calls.filter((call) => verb(call) === "pane read").at(-1);
    expect(read?.argv).toEqual(expect.arrayContaining(["w1:p2", "--source", "visible"]));
    await host.close();
  });

  test("gives each peer agent a tab of its own in one run workspace", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const [claude, codex] = await Promise.all([
      host.openAgent({
        key: "correctness",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "opus" },
      }),
      host.openAgent({
        key: "maintainability",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "codex", model: "gpt-5.6-sol" },
      }),
    ]);
    const first = binding("op-1");
    const second = binding("op-2");
    await Promise.all([
      (await claude.start({ id: "one", prompt: "review", deadline: deadline() }, first)).settled,
      (await codex.start({ id: "two", prompt: "review", deadline: deadline() }, second)).settled,
    ]);

    const creates = calls.filter((call) => verb(call) === "workspace create");
    const tabs = calls.filter((call) => verb(call) === "tab create");
    const starts = calls.filter((call) => verb(call) === "agent start");
    expect(creates).toHaveLength(1);
    expect(tabs.every((call) => call.argv[call.argv.indexOf("--workspace") + 1] === "w1")).toBe(
      true,
    );
    expect(tabs.map((call) => call.argv[call.argv.indexOf("--label") + 1]).sort()).toEqual([
      "correctness",
      "maintainability",
    ]);
    // The return channel needs no environment, and `herdr-contract.test.ts` holds the case where
    // credentials do have to be repeated: only claude's folder trust is set, on its own pane.
    const envOf = (label: string) =>
      tabs
        .find((call) => call.argv.includes(label))!
        .argv.filter((_, at, all) => all[at - 1] === "--env");
    expect(envOf("correctness")).toEqual(["CLAUDE_CODE_SANDBOXED=1"]);
    expect(envOf("maintainability")).toEqual([]);
    expect(starts.map((call) => call.argv[call.argv.indexOf("--kind") + 1]).sort()).toEqual([
      "claude",
      "codex",
    ]);

    await host.close();
    expect(calls.filter((call) => verb(call) === "workspace close")).toHaveLength(1);
  });

  test("cancelling an undispatched successor leaves the pane and permits another successor", async () => {
    const base = hostStub();
    let hold = false;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const run: RunProcess = async (input) => {
      // Settling asks Herdr whether a dialog blocks the agent, its record showing the turn ended.
      if (hold && (verb(input) === "agent wait" || verb(input) === "agent get")) {
        entered();
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) resolve();
          else input.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { stdout: "", stderr: "", exitCode: 130, cancelled: true, timedOut: false };
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "cancel-dispatch",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "agent",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "test" },
    });
    const initial = await session.start(
      { id: "initial", prompt: "start", deadline: deadline() },
      binding("operation"),
    );
    await initial.settled;
    hold = true;
    const controller = new AbortController();
    const pending = await initial.nudge({
      id: "pending",
      prompt: "check",
      deadline: deadline(),
      deliverySignal: controller.signal,
    });
    await waiting;
    controller.abort();
    expect((await pending.settled).state).toBe("cancelled");
    expect(base.calls.filter((call) => verb(call) === "agent prompt")).toHaveLength(1);
    expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
    hold = false;
    const next = await pending.nudge({ id: "next", prompt: "check later", deadline: deadline() });
    expect((await next.settled).state).toBe("completed");
    expect(base.calls.filter((call) => verb(call) === "agent prompt")).toHaveLength(2);
    await host.close();
  });

  test("a nudge and a later operation stay in the agent's tab, the later one once it settles", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      instructions: "You review code.",
      execution: { harness: "codex", model: "gpt-5.6-sol" },
    });
    const first = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await first.settled;
    await (await first.nudge({ id: "one:nudge", prompt: "report", deadline: deadline() })).settled;
    const second = await session.start(
      { id: "two", prompt: "review again", deadline: deadline() },
      binding("op-2"),
    );

    await expect(second.settled).resolves.toMatchObject({ state: "completed" });
    const prompts = calls.filter((call) => verb(call) === "agent prompt");
    expect(prompts.map((call) => call.argv[6]?.replace(/^\[awf-delivery:[^\]]+\] /, ""))).toEqual([
      "You review code.\n\nreview",
      "report",
      "review again",
    ]);
    expect(new Set(prompts.map((call) => call.argv[5])).size).toBe(1);
    // Every prompt after the first waits for the agent to settle: its record shows the turn ended, and Herdr no dialog blocking it.
    const order = calls.map(verb).filter((v) => v === "agent prompt" || v === "agent get");
    expect(order).toEqual([
      "agent prompt",
      "agent get",
      "agent prompt",
      "agent get",
      "agent prompt",
    ]);
    expect(calls.filter((call) => verb(call) === "tab create")).toHaveLength(1);
    expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(1);
    expect(calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
    await host.close();
  });

  test("a delivery is typed into the agent's own pane only once it has settled, and may repeat", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "fixer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "codex", model: "gpt-5.6-sol" },
    });
    const first = await session.start(
      { id: "one", prompt: "fix what the lenses send", deadline: deadline() },
      binding("op-1"),
    );
    const message = { kind: "message" as const, from: "lens", text: "Off by one." };
    const delivered = await first.deliver({
      id: "one:message:1",
      prompt: "Message from lens, on the route \u201cReport.\u201d",
      deadline: deadline(),
      authored: { prompt: "fix what the lenses send", messages: [message] },
    });
    await (
      await delivered.deliver({
        id: "one:message:2",
        prompt: "Message from lens: done.",
        deadline: deadline(),
        authored: { prompt: "fix what the lenses send", messages: [message] },
      })
    ).settled;
    const prompts = calls.filter((call) => verb(call) === "agent prompt");
    expect(prompts.map((call) => call.argv[6]?.replace(/^\[awf-delivery:[^\]]+\] /, ""))).toEqual([
      "fix what the lenses send",
      "Message from lens, on the route \u201cReport.\u201d",
      "Message from lens: done.",
    ]);
    expect(new Set(prompts.map((call) => call.argv[5])).size).toBe(1);
    // Never typed into a busy agent: each waits for it to settle first: its record shows the turn ended, and Herdr no dialog blocking it.
    const order = calls.map(verb).filter((v) => v === "agent prompt" || v === "agent get");
    expect(order).toEqual([
      "agent prompt",
      "agent get",
      "agent prompt",
      "agent get",
      "agent prompt",
    ]);
    await host.close();
  });

  test("a delivery types nothing while the agent works, and nothing at all once withdrawn", async () => {
    const base = hostStub();
    let hold = false;
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const run: RunProcess = async (input) => {
      // Settling asks Herdr whether a dialog blocks the agent, its record showing the turn ended.
      if (hold && (verb(input) === "agent wait" || verb(input) === "agent get")) {
        entered();
        await new Promise<void>((resolve) => {
          release = resolve;
          input.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        if (input.signal?.aborted)
          return { stdout: "", stderr: "", exitCode: 130, cancelled: true, timedOut: false };
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "held-delivery",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "fixer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "test" },
    });
    const first = await session.start(
      { id: "one", prompt: "fix", deadline: deadline() },
      binding("op-1"),
    );
    await first.settled;
    const typed = () => base.calls.filter((call) => verb(call) === "agent prompt").length;
    const before = typed();
    hold = true;
    const message = { kind: "message" as const, from: "lens", text: "Off by one." };
    const withdrawn = new AbortController();
    const pending = first.deliver({
      id: "one:message:1",
      prompt: "Message from lens.\nOff by one.",
      deadline: deadline(),
      deliverySignal: withdrawn.signal,
      authored: { prompt: "fix", messages: [message] },
    });
    await waiting;
    expect(typed()).toBe(before);
    withdrawn.abort();
    const cancelled = await pending;
    expect((await cancelled.settled).state).toBe("cancelled");
    expect(typed()).toBe(before);
    // The next delivery waits the same way, and is typed once the agent has settled; on a claude
    // pane it carries the receipt marker its delivery is confirmed by.
    const next = cancelled.deliver({
      id: "one:message:2",
      prompt: "Message from lens.\nStill off by one.",
      deadline: deadline(),
      authored: { prompt: "fix", messages: [message] },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(typed()).toBe(before);
    hold = false;
    release();
    const delivered = await next;
    expect(delivered.delivery).toBeDefined();
    await delivered.settled;
    expect(typed()).toBe(before + 1);
    expect(base.calls.some((call) => call.argv.join(" ").includes("[awf-delivery:"))).toBe(true);
    await host.close();
  });

  test("an answered turn is left to finish in its pane, and the next operation waits for it", async () => {
    const base = hostStub();
    let endFirst!: () => void;
    const firstEnds = new Promise<void>((resolve) => {
      endFirst = resolve;
    });
    let prompts = 0;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent prompt" && ++prompts === 1) {
        base.calls.push(input);
        // Its record shows the turn going on until it ends.
        const end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
        void firstEnds.then(() => end());
        return commandResult({ agent: { agent_status: "idle" } });
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const first = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await Bun.sleep(10);
    await expect(first.release("answered", deadline(), { answered: true })).resolves.toEqual({
      kind: "finishing",
    });
    const starting = session.start(
      { id: "two", prompt: "again", deadline: deadline() },
      binding("op-2"),
    );
    await Bun.sleep(10);
    expect(prompts).toBe(1);
    endFirst();
    await expect(first.settled).resolves.toMatchObject({ state: "completed" });
    await expect((await starting).settled).resolves.toMatchObject({ state: "completed" });
    expect(prompts).toBe(2);
    expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
    await host.close();
  });

  test("an answered agent still working when the next operation must start is interrupted, in its pane", async () => {
    const base = hostStub();
    let prompts = 0;
    let interrupt: ((interrupted?: boolean) => void) | undefined;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent prompt" && ++prompts === 1) {
        base.calls.push(input);
        // Its record shows the turn going on until Escape interrupts it.
        interrupt = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
        return commandResult({ agent: { agent_status: "idle" } });
      }
      if (verb(input) === "agent send-keys" && input.argv.at(-1) === "esc") interrupt?.(true);
      if (verb(input) === "agent get") {
        base.calls.push(input);
        return commandResult({ agent: { agent_status: "working" } });
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const first = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await Bun.sleep(10);
    await first.release("answered", deadline(), { answered: true });
    // Half of this one's time goes to waiting for the first, then it is stopped.
    const second = await session.start(
      // Its record is given a moment to show the first's end before Escape, and to show the
      // interrupt after.
      { id: "two", prompt: "again", deadline: { unixMilliseconds: Date.now() + 4_000 } },
      binding("op-2"),
    );
    await expect(second.settled).resolves.toMatchObject({ state: "completed" });
    const keys = base.calls.filter((call) => verb(call) === "agent send-keys");
    expect(keys.map((call) => call.argv.at(-1))).toEqual(["esc"]);
    expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
    expect(prompts).toBe(2);
    await host.close();
  });

  test("an agent still blocked when the next operation comes settles it blocked, unprompted", async () => {
    const base = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent wait" || verb(input) === "agent get"
        ? commandResult({ agent: { agent_status: "blocked", agent_status_text: "approve?" } })
        : base.run(input);
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    await (
      await session.start({ id: "one", prompt: "review", deadline: deadline() }, binding("op-1"))
    ).settled;
    const second = await session.start(
      { id: "two", prompt: "again", deadline: deadline() },
      binding("op-2"),
    );

    await expect(second.settled).resolves.toMatchObject({ state: "blocked" });
    expect(base.calls.filter((call) => verb(call) === "agent prompt")).toHaveLength(1);
    await host.close();
  });

  describe("compaction", () => {
    // pi's summary is read from its own state: here a home of the test's, never the operator's.
    let piHome: string;
    const operatorPi = process.env.PI_CODING_AGENT_DIR;
    beforeAll(() => {
      piHome = mkdtempSync(join(tmpdir(), "pi-home-"));
      mkdirSync(join(piHome, "sessions", "--repo--"), { recursive: true });
      process.env.PI_CODING_AGENT_DIR = piHome;
    });
    /** pi's file for the session the stub names after the agent, holding one compaction. */
    const piSession = (calls: ProcessInput[], summary: string) => {
      const agent = calls.find((call) => verb(call) === "agent prompt")!.argv[5];
      writeFileSync(
        join(piHome, "sessions", "--repo--", `2026-10-01T00-00-00-000Z_session-${agent}.jsonl`),
        `${JSON.stringify({ type: "compaction", id: "c", summary })}\n`,
      );
    };
    afterAll(() => {
      if (operatorPi === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = operatorPi;
      rmSync(piHome, { recursive: true, force: true });
    });
    /** Answers the screen read with `screen`; everything else as the stub does. */
    const showing = (screen: string) => {
      const base = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent read" && input.argv.includes("recent-unwrapped")) {
          base.calls.push(input);
          return { stdout: screen, stderr: "", exitCode: 0, timedOut: false };
        }
        return base.run(input);
      };
      return { run, calls: base.calls };
    };
    /** Answers each screen read with the next of `screens`, the last one from then on. */
    const showingInTurn = (...screens: string[]) => {
      const base = hostStub();
      let reads = 0;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent read" && input.argv.includes("recent-unwrapped")) {
          base.calls.push(input);
          const stdout = screens[Math.min(reads++, screens.length - 1)]!;
          return { stdout, stderr: "", exitCode: 0, timedOut: false };
        }
        return base.run(input);
      };
      return { run, calls: base.calls };
    };
    const opened = async (
      run: RunProcess,
      harness: "claude" | "codex" | "pi",
      extra: Partial<HarnessActivation> = {},
    ) => {
      // A compaction its record never shows is given a short grace here.
      const host = await createHerdrRunHostFactory(
        { ...CONFIG, timings: { compactionGraceMs: 300 } },
        run,
      ).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "worker",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness, model: "m" },
        ...extra,
      });
      return { host, session };
    };
    const prompted = (calls: ProcessInput[]) =>
      calls
        .filter((call) => verb(call) === "agent prompt")
        .map((call) => call.argv[6]!.replace(/^\[awf-delivery:[^\]]+\] /, ""));

    test("claude is typed /compact with the focus, and the screen confirms it", async () => {
      const { run, calls } = showing(
        "❯ /compact Keep the path.\n  ⎿  Compacted (ctrl+o to see full summary)\n❯ ",
      );
      const { host, session } = await opened(run, "claude");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "completed", summary: "" });
      expect(prompted(calls)).toEqual(["plan", "/compact Keep the path."]);
      expect(calls.filter((call) => verb(call) === "tab create")).toHaveLength(1);
      await host.close();
    });

    test("codex is sent the focus, then a bare /compact once it settles", async () => {
      // A bare `/compact` is not echoed: the compaction shows after the focus message.
      const { run, calls } = showing(
        "› Your context is about to be compacted. For its summary: Keep the path.\n\n  Reply only: ok\n\n• ok\n\n• Context compacted · 2s\n\n› ",
      );
      const { host, session } = await opened(run, "codex");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "completed", summary: "" });
      const [, focus, command] = prompted(calls);
      expect(focus).toContain("Keep the path.");
      expect(command).toBe("/compact");
      // The turn before settles by its record, and by Herdr too, whose wait the compaction's
      // prompts go through; its focus by Herdr alone: no record ends it.
      const order = calls
        .filter((call) => verb(call) !== "agent wait" || settleWait(call))
        .map(verb)
        .filter((v) => v === "agent prompt" || v === "agent wait" || v === "agent get");
      expect(order).toEqual([
        "agent prompt",
        "agent get",
        "agent wait",
        "agent prompt",
        "agent wait",
        "agent prompt",
      ]);
      await host.close();
    });

    for (const harness of ["claude", "codex"] as const) {
      test(`a ${harness} compaction its record shows completes, though the screen never does`, async () => {
        const base = hostStub();
        const run: RunProcess = async (input) => {
          if (verb(input) === "agent prompt" && input.argv[6]?.startsWith("/compact")) {
            base.calls.push(input);
            recordCompaction(`session-${input.argv[5]}`);
            return commandResult({ agent: { agent_status: "idle" } });
          }
          return base.run(input);
        };
        const host = await createHerdrRunHostFactory(
          { ...CONFIG, timings: { compactionGraceMs: 5_000 } },
          run,
        ).openRun({ runId: "run-1", cwd: "/repo", deadline: deadline() });
        const session = await host.openAgent({
          key: "worker",
          cwd: "/repo",
          deadline: deadline(),
          execution: { harness, model: "m" },
        });
        await (
          await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
        ).settled;
        const compact = await session.compact("c-1", "Keep the path.", deadline());
        await expect(compact.settled).resolves.toMatchObject({ state: "completed" });
        await host.close();
      });
    }

    test("a screen that shows no compaction after /compact fails it, and the agent goes on", async () => {
      const { run, calls } = showing(
        "❯ /compact Keep the path.\n  ⎿  Error: conversation too short\n",
      );
      const { host, session } = await opened(run, "claude");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());
      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("claude shows no compaction"),
      });
      const next = await session.start(
        { id: "two", prompt: "build", deadline: deadline() },
        binding("op-2"),
      );
      await expect(next.settled).resolves.toMatchObject({ state: "completed" });
      expect(prompted(calls)).toEqual(["plan", "/compact Keep the path.", "build"]);
      await host.close();
    });

    test("pi is typed /compact with the focus, and a new compaction line confirms it", async () => {
      // pi echoes no slash command, so only a line the screen did not hold before counts.
      // Herdr sees pi idle while it compacts, so the screen is read again until it shows the end.
      const { run, calls } = showingInTurn(
        " plan\n VALVE-4944\n",
        " plan\n VALVE-4944\n",
        " plan\n VALVE-4944\n [compaction]\n Compacted from 30,993 tokens (ctrl+o to expand)\n",
      );
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      piSession(calls, "the path is 14 m");
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({
        state: "completed",
        summary: "the path is 14 m",
      });
      expect(prompted(calls)).toEqual(["plan", "/compact Keep the path."]);
      expect(calls.filter((call) => call.argv.includes("recent-unwrapped"))).toHaveLength(3);
      await host.close();
    });

    test("pi's second compaction, which redraws its chat, is told by its new line", async () => {
      // A compaction clears pi's chat and redraws one line for the newest; the count stays one.
      const { run } = showingInTurn(
        " [compaction]\n Compacted from 30,993 tokens\n build\n ok\n",
        " [compaction]\n Compacted from 41,207 tokens (ctrl+o to expand)\n",
      );
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "completed" });
      await host.close();
    });

    test("pi's cancelled compaction ends the wait at once, as failed", async () => {
      const { run } = showingInTurn(" ok\n", " ok\n Error: Compaction cancelled\n");
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "failed" });
      await host.close();
    });

    test("a focus over several lines is typed as one", async () => {
      const { run, calls } = showingInTurn(" ok\n", " ok\n Compacted from 9,000 tokens\n");
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      await (await session.compact("c-1", "Keep the path.\n\nDrop the rest.", deadline())).settled;

      expect(prompted(calls)).toEqual(["plan", "/compact Keep the path. Drop the rest."]);
      await host.close();
    });

    test("pi's compaction that never shows its end times out, and is interrupted", async () => {
      const { run, calls } = showingInTurn(" plan\n VALVE-4944\n");
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", {
        unixMilliseconds: Date.now() + 1_500,
      });

      await expect(compact.settled).resolves.toMatchObject({ state: "timed-out" });
      const keys = calls.filter((call) => verb(call) === "agent send-keys");
      expect(keys.map((call) => call.argv.at(-1))).toContain("esc");
      await host.close();
    });

    test("pi's earlier compaction on the screen does not confirm a failed one", async () => {
      const earlier = " [compaction]\n Compacted from 30,993 tokens\n build\n ok\n";
      const { run } = showingInTurn(
        earlier,
        `${earlier} Error: Compaction failed: Nothing to compact (session too small)\n`,
      );
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("pi shows no compaction"),
      });
      await host.close();
    });

    /**
     * Refuses every history read as Herdr does an agent it sees working, after `history` is spent;
     * answers each visible read with the next of `visible`, the last one from then on.
     */
    const refusingHistory = (history: string[], ...visible: string[]) => {
      const base = hostStub();
      let reads = 0;
      const run: RunProcess = async (input) => {
        const visibleRead = input.argv.includes("visible");
        if (
          verb(input) !== "agent read" ||
          (!visibleRead && !input.argv.includes("recent-unwrapped"))
        )
          return base.run(input);
        base.calls.push(input);
        if (visibleRead) {
          const stdout = visible[Math.min(reads++, visible.length - 1)] ?? "";
          return { stdout, stderr: "", exitCode: 0, timedOut: false };
        }
        const stdout = history.shift();
        return stdout === undefined
          ? errorResult("agent_not_idle")
          : { stdout, stderr: "", exitCode: 0, timedOut: false };
      };
      return { run, calls: base.calls };
    };
    const reads = (calls: ProcessInput[], source: string) =>
      calls.filter((call) => verb(call) === "agent read" && call.argv.includes(source));

    test("a compaction whose history Herdr refuses is confirmed by the visible screen", async () => {
      const { run, calls } = refusingHistory(
        [],
        "❯ /compact Keep the path.\n  ⎿  Compacted (ctrl+o to see full summary)\n❯ ",
      );
      const { host, session } = await opened(run, "claude");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "completed" });
      expect(reads(calls, "visible").length).toBeGreaterThan(0);
      await host.close();
    });

    test("pi's screen before, read visible where Herdr refuses its history, keeps every read visible", async () => {
      const { run, calls } = refusingHistory(
        [],
        " plan\n VALVE-4944\n",
        " plan\n VALVE-4944\n [compaction]\n Compacted from 30,993 tokens (ctrl+o to expand)\n",
      );
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({ state: "completed" });
      expect(reads(calls, "recent-unwrapped")).toHaveLength(1);
      await host.close();
    });

    test("pi's screen before, read from its history, is compared with no visible screen", async () => {
      const { run, calls } = refusingHistory([" plan\n VALVE-4944\n"], " plan\n [compaction]\n");
      const { host, session } = await opened(run, "pi");
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const compact = await session.compact("c-1", "Keep the path.", deadline());

      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("the pane could not be read"),
      });
      expect(reads(calls, "visible")).toHaveLength(0);
      await host.close();
    });

    test("a compaction before the agent's first turn starts no harness in its pane", async () => {
      const { run, calls } = showing("");
      const { host, session } = await opened(run, "claude");
      const compact = await session.compact("c-1", "Keep the path.", deadline());
      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: "there is nothing to compact before the first turn",
      });
      expect(calls.filter((call) => verb(call) === "tab create")).toHaveLength(1);
      expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(0);
      await host.close();
    });

    test("a compaction that comes first on a continued session launches its pane on it, and the next turn goes on there", async () => {
      const { run, calls } = showing(
        "❯ /compact Keep the path.\n  ⎿  Compacted (ctrl+o to see full summary)\n❯ ",
      );
      const { host, session } = await opened(run, "claude", {
        continues: { harness: "claude", sessionRef: "kept-1" },
        instructions: "You build.",
      });
      const compact = await session.compact("c-1", "Keep the path.", deadline());
      await expect(compact.settled).resolves.toMatchObject({ state: "completed" });
      await (
        await session.start({ id: "two", prompt: "build", deadline: deadline() }, binding("op-2"))
      ).settled;

      const starts = calls.filter((call) => verb(call) === "agent start");
      expect(starts).toHaveLength(1);
      expect(starts[0]!.argv).toEqual(expect.arrayContaining(["--resume", "kept-1"]));
      expect(prompted(calls)).toEqual(["/compact Keep the path.", "You build.\n\nbuild"]);
      await host.close();
    });

    test("a continued session whose pane does not start fails its compaction, saying why", async () => {
      const { run: base, calls } = showing("");
      const run: RunProcess = async (input) =>
        verb(input) === "agent start"
          ? { stdout: "", stderr: "no such kind", exitCode: 1, timedOut: false }
          : base(input);
      const { host, session } = await opened(run, "claude", {
        continues: { harness: "claude", sessionRef: "kept-1" },
      });
      const compact = await session.compact("c-1", "Keep the path.", deadline());
      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("agent start failed"),
      });
      expect(prompted(calls)).toEqual([]);
      await host.close();
    });
  });

  describe("set", () => {
    const opened = async (run: RunProcess, harness: "claude" | "codex" | "pi" = "claude") => {
      const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "worker",
        cwd: "/repo",
        deadline: deadline(),
        instructions: "You build it.",
        execution: { harness, model: "m", effort: "low" },
      });
      return { host, session };
    };
    const starts = (calls: ProcessInput[]) => calls.filter((call) => verb(call) === "agent start");
    const turn = async (session: Awaited<ReturnType<typeof opened>>["session"], n: number) =>
      (
        await session.start(
          { id: `t${n}`, prompt: `go ${n}`, deadline: deadline() },
          binding(`op-${n}`),
        )
      ).settled;

    test("names a new session at launch, where the harness can be told, and tells the turn", async () => {
      for (const harness of ["claude", "pi", "codex"] as const) {
        const { run, calls } = hostStub();
        const { session } = await opened(run, harness);
        const seen: string[] = [];
        await (
          await session.start(
            { id: "t1", prompt: "go", deadline: deadline(), onSession: (id) => seen.push(id) },
            binding("op-1"),
          )
        ).settled;
        const argv = starts(calls)[0]!.argv;
        if (harness === "codex") {
          expect(argv).not.toContain("--session-id");
          expect(seen).toEqual([]);
        } else {
          expect(seen).toHaveLength(1);
          expect(argv[argv.indexOf("--session-id") + 1]).toBe(seen[0]);
        }
      }
    });

    test("relaunches the pane's harness on its session at the new settings, once it has settled", async () => {
      const { run, calls } = hostStub();
      const { host, session } = await opened(run);
      await turn(session, 1);
      const named = calls.find((call) => verb(call) === "agent prompt")!.argv[5];
      await session.set!({ model: "m2", effort: "high" }, deadline());
      await turn(session, 2);

      const [first, second] = starts(calls);
      expect(first!.argv).toEqual(expect.arrayContaining(["--model", "m", "--effort", "low"]));
      expect(first!.argv).not.toContain("--resume");
      expect(second!.argv).toEqual(
        expect.arrayContaining([
          "--resume",
          `session-${named}`,
          "--model",
          "m2",
          "--effort",
          "high",
        ]),
      );
      expect(calls.filter((call) => verb(call) === "pane close")).toHaveLength(1);
      const order = calls.map(verb);
      const relaunched = order.lastIndexOf("agent start");
      // Settled by its record, and asked whether a dialog blocks it.
      expect(order.slice(0, relaunched)).toContain("agent get");
      // The session already holds its instructions: the relaunched pane is not told them again.
      const typed = calls
        .filter((call) => ["agent prompt", "pane send-text"].includes(verb(call)))
        .map((call) => call.argv.join(" "));
      expect(typed.filter((line) => line.includes("You build it."))).toHaveLength(1);
      await host.close();
    });

    test("pi relaunches with its own flags, and codex's relaunch plan carries its own", async () => {
      const { run, calls } = hostStub();
      const { host, session } = await opened(run, "pi");
      await turn(session, 1);
      await session.set!({ model: "m2", effort: "high" }, deadline());
      expect(starts(calls)[1]!.argv).toEqual(
        expect.arrayContaining(["--model", "m2", "--thinking", "high"]),
      );
      await host.close();
      // A codex pane names its session to nobody; the engine's tests find it by its operation.
      expect(
        HARNESSES.codex.interactiveResume!("thread-1", { model: "m2", effort: "high" }).argv,
      ).toEqual(
        expect.arrayContaining([
          "resume",
          "thread-1",
          "-c",
          'model_reasoning_effort="high"',
          "--model",
          "m2",
        ]),
      );
    });

    test("a relaunch is a new agent in Herdr, not the name of the one it closed", async () => {
      const { run, calls } = hostStub();
      const { host, session } = await opened(run);
      await turn(session, 1);
      await session.set!({ model: "m", effort: "high" }, deadline());
      const [first, second] = starts(calls);
      expect(second!.argv[5]).not.toBe(first!.argv[5]);
      await host.close();
    });

    test("a pi pane on a fork relaunches on the fork's file, not the parent id Herdr reports", async () => {
      const { run, calls } = hostStub();
      const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "worker",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "pi", model: "m" },
        continues: { harness: "pi", sessionRef: "/forks/abc/fork.jsonl" },
      });
      await turn(session, 1);
      await session.set!({ model: "m", effort: "high" }, deadline());
      expect(starts(calls)[1]!.argv).toEqual(
        expect.arrayContaining(["--session", "/forks/abc/fork.jsonl", "--thinking", "high"]),
      );
      await host.close();
    });

    test("a codex pane whose session its turn never found looks again before it relaunches", async () => {
      const { run, calls } = hostStub();
      const codex = HARNESSES.codex;
      const original = codex.findSession;
      const record = codex.turnRecord!;
      const named = record.session;
      // A rollout whose name holds no id names no session.
      record.session = () => undefined;
      const asked: string[] = [];
      codex.findSession = async (marker) => {
        asked.push(marker);
        return asked.length > 1 ? "thread-1" : undefined;
      };
      try {
        const { host, session } = await opened(run, "codex");
        await turn(session, 1);
        await session.set!({ model: "m", effort: "high" }, deadline());
        expect(asked).toEqual(["op-1", "op-1"]);
        expect(starts(calls)[1]!.argv).toEqual(expect.arrayContaining(["resume", "thread-1"]));
        await host.close();
      } finally {
        codex.findSession = original;
        record.session = named;
      }
    });

    test("before its first turn, the pane opens at the new settings and nothing is relaunched", async () => {
      const { run, calls } = hostStub();
      const { host, session } = await opened(run);
      await session.set!({ model: "m2", effort: "max" }, deadline());
      await turn(session, 1);

      expect(starts(calls)).toHaveLength(1);
      expect(starts(calls)[0]!.argv).toEqual(
        expect.arrayContaining(["--model", "m2", "--effort", "max"]),
      );
      await host.close();
    });

    test("a relaunch that does not start rejects, and leaves no pane to go on in", async () => {
      const base = hostStub();
      let started = 0;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent start" && started++ > 0) {
          base.calls.push(input);
          return errorResult("agent_start_failed");
        }
        return base.run(input);
      };
      const { host, session } = await opened(run);
      await turn(session, 1);

      await expect(session.set!({ effort: "high", model: "m" }, deadline())).rejects.toThrow();
      await expect(turn(session, 2)).resolves.toMatchObject({
        state: "failed",
        detail: "this agent's pane was closed, so its session cannot be continued",
      });
      await host.close();
    });
  });

  describe("fork", () => {
    /** The stub, with the harness's own fork answered as claude prints it for `/cost`. */
    const forking = (options: { exposeSession?: boolean } = {}) => {
      const base = hostStub(options);
      const run: RunProcess = async (input) => {
        if (input.argv[0] === "claude") {
          base.calls.push(input);
          return {
            stdout: JSON.stringify({ session_id: "fork-1", num_turns: 0, total_cost_usd: 0.2 }),
            stderr: "",
            exitCode: 0,
            timedOut: false,
          };
        }
        return base.run(input);
      };
      return { run, calls: base.calls };
    };
    const opened = async (run: RunProcess, extra: Record<string, unknown> = {}) => {
      const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "worker",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "m" },
        ...extra,
      });
      return { host, session };
    };

    test("a pane parent is forked beside its pane, once its agent has settled, from the session the pane named", async () => {
      const { run, calls } = forking();
      const { host, session } = await opened(run);
      await (
        await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
      ).settled;
      const fork = await session.fork!(deadline());

      expect(fork).toEqual({ harness: "claude", sessionRef: "fork-1", costTotal: 0.2 });
      const forked = calls.find((call) => call.argv[0] === "claude")!;
      const named = calls.find((call) => verb(call) === "agent prompt")!.argv[5];
      expect(forked.argv).toEqual(
        expect.arrayContaining(["-p", "--resume", `session-${named}`, "--fork-session"]),
      );
      expect(forked.stdin).toBe("/cost");
      const order = calls.map((call) => (call.argv[0] === "claude" ? "fork" : verb(call)));
      expect(order.slice(order.lastIndexOf("agent get"))).toEqual(["agent get", "fork"]);
      await host.close();
    });

    test("a pane parent whose session is still being written is forked once it is not", async () => {
      const { run, calls } = forking();
      let reads = 0;
      const claude = HARNESSES.claude;
      const original = claude.readSessionUsage;
      claude.readSessionUsage = async () => ({ records: [], open: ++reads < 3 });
      try {
        const { host, session } = await opened(run);
        await (
          await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
        ).settled;
        await session.fork!(deadline());
        expect(reads).toBe(3);
        expect(calls.filter((call) => call.argv[0] === "claude")).toHaveLength(1);
        await host.close();
      } finally {
        claude.readSessionUsage = original;
      }
    });

    test("a codex pane that names no session is found by its operation's id, and forked from it", async () => {
      const base = hostStub({ exposeSession: false });
      const run: RunProcess = async (input) => {
        if (input.argv[0] === "codex") {
          base.calls.push(input);
          return {
            stdout: JSON.stringify({ id: 2, result: { thread: { id: "thread-2" } } }),
            stderr: "",
            exitCode: 0,
            timedOut: false,
            answered: true,
          };
        }
        return base.run(input);
      };
      const codex = HARNESSES.codex;
      const original = codex.findSession;
      const record = codex.turnRecord!;
      const named = record.session;
      record.session = () => undefined;
      const asked: string[] = [];
      codex.findSession = async (marker) => {
        asked.push(marker);
        return "thread-1";
      };
      try {
        const { host, session } = await opened(run, {
          execution: { harness: "codex", model: "m" },
        });
        await (
          await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
        ).settled;
        const rollouts = codexForkHome();
        try {
          await expect(session.fork!(deadline())).resolves.toEqual({
            harness: "codex",
            sessionRef: "thread-2",
          });
          expect(readFileSync(rollouts.fork, "utf8")).toContain(
            '"session_id":"thread-1","id":"thread-2"',
          );
        } finally {
          rollouts.restore();
        }
        expect(asked).toEqual(["op-1"]);
        expect(base.calls.find((call) => call.argv[0] === "codex")!.stdin).toContain(
          '"threadId":"thread-1"',
        );
        await host.close();
      } finally {
        codex.findSession = original;
        record.session = named;
      }
    });

    test("a pane whose harness never named its session is not forked", async () => {
      const { run, calls } = forking({ exposeSession: false });
      const record = HARNESSES.claude.turnRecord!;
      const named = record.session;
      record.session = () => undefined;
      try {
        const { host, session } = await opened(run);
        await (
          await session.start({ id: "one", prompt: "plan", deadline: deadline() }, binding("op-1"))
        ).settled;
        await expect(session.fork!(deadline())).rejects.toThrow(
          "its harness never named its session, so it cannot be forked",
        );
        expect(calls.some((call) => call.argv[0] === "claude")).toBe(false);
        await host.close();
      } finally {
        record.session = named;
      }
    });

    test("a pane continuing a fork launches on it, and its first prompt carries its instructions", async () => {
      const { run, calls } = forking();
      const { host, session } = await opened(run, {
        instructions: "You write the tests.",
        continues: { harness: "claude", sessionRef: "fork-1" },
      });
      await (
        await session.start({ id: "one", prompt: "test", deadline: deadline() }, binding("op-1"))
      ).settled;

      const started = calls.find((call) => verb(call) === "agent start")!;
      expect(started.argv).toEqual(expect.arrayContaining(["--resume", "fork-1"]));
      const prompts = calls.filter((call) => verb(call) === "agent prompt");
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.argv[6]?.replace(/^\[awf-delivery:[^\]]+\] /, "")).toBe(
        "You write the tests.\n\ntest",
      );
      // Claude may not act on a paste alone: a short line of the operator's is typed before it,
      // and the prompt itself still goes whole through Herdr's paste.
      const typed = calls.filter((call) => verb(call) === "pane send-text");
      expect(typed.map((call) => call.argv.at(-1))).toEqual([
        "Do what the pasted text below asks. ",
      ]);
      expect(calls.indexOf(typed[0]!)).toBeLessThan(calls.indexOf(prompts[0]!));
      await host.close();
    });

    test("a pi pane continuing a fork launches on its file, whose id is its parent's", async () => {
      const { run, calls } = forking();
      const { host, session } = await opened(run, {
        execution: { harness: "pi", model: "m" },
        continues: { harness: "pi", sessionRef: "/pi/sessions/awf-forks/u/2026_parent.jsonl" },
      });
      await (
        await session.start({ id: "one", prompt: "test", deadline: deadline() }, binding("op-1"))
      ).settled;
      const started = calls.find((call) => verb(call) === "agent start")!;
      expect(started.argv).toEqual(
        expect.arrayContaining(["--session", "/pi/sessions/awf-forks/u/2026_parent.jsonl"]),
      );
      await host.close();
    });
  });

  test("the agent's own tab carries the scrubbed environment, not just the workspace", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(
      { ...CONFIG, emptyEnvironment: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"] },
      run,
    ).openRun({ runId: "run-1", cwd: "/repo", deadline: deadline() });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    await (
      await session.start({ id: "one", prompt: "review", deadline: deadline() }, binding("op-1"))
    ).settled;

    for (const scope of ["workspace create", "tab create"] as const) {
      const emitted = argv(calls, scope);
      expect(emitted).toContain("ANTHROPIC_API_KEY=");
      expect(emitted).toContain("OPENAI_API_KEY=");
      expect(emitted.join(" ")).not.toContain("PATH=");
    }
    await host.close();
  });

  test("a host claude pane starts with its skill arguments last", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
      skills: { directory: "/run/b/.claude/skills", names: ["alpha"], sandboxed: false },
    });
    await (
      await session.start({ id: "one", prompt: "review", deadline: deadline() }, binding("op-1"))
    ).settled;
    expect(argv(calls, "agent start").slice(-4)).toEqual([
      "--setting-sources",
      "project,local",
      "--add-dir",
      "/run/b",
    ]);
    await host.close();
  });

  test("a host codex with skills starts in a tab carrying its own home", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "codex", model: "gpt-5.6-sol" },
      skills: {
        directory: "/run/b/home/skills",
        names: ["alpha"],
        ownHome: "/run/b/home",
        sandboxed: false,
      },
    });
    await (
      await session.start({ id: "one", prompt: "review", deadline: deadline() }, binding("op-1"))
    ).settled;

    const tab = argv(calls, "tab create");
    expect(tab[tab.indexOf("CODEX_HOME=/run/b/home") - 1]).toBe("--env");
    const start = argv(calls, "agent start");
    const at = start.indexOf("skills.bundled.enabled=false");
    expect(start[at - 1]).toBe("-c");
    await host.close();
  });

  test("releasing a turn while its pane is being placed again reports it cancelled", async () => {
    const { run: base } = hostStub();
    let tabs = 0;
    let creating!: () => void;
    const creationStarted = new Promise<void>((resolve) => {
      creating = resolve;
    });
    const run: RunProcess = async (input) => {
      // Its first start fails, which closes the pane placed at open.
      if (verb(input) === "agent start" && tabs === 1) return errorResult("agent_failed");
      if (verb(input) !== "tab create" || ++tabs === 1) return base(input);
      creating();
      await new Promise<void>((resolve) =>
        input.signal?.addEventListener("abort", () => resolve(), { once: true }),
      );
      return {
        stdout: "",
        stderr: "process cancelled",
        exitCode: 1,
        timedOut: false,
        cancelled: true,
      };
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const first = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await expect(first.settled).resolves.toMatchObject({ state: "failed" });
    const turn = await session.start(
      { id: "two", prompt: "review", deadline: deadline() },
      binding("op-2"),
    );
    await creationStarted;

    await expect(turn.release("stop", deadline())).resolves.toMatchObject({
      kind: "released",
      outcome: { state: "cancelled" },
    });
    await host.close();
  });

  test("a blocked or unknown generation keeps its own state", async () => {
    for (const terminalState of ["blocked", "unknown"] as const) {
      const base = hostStub();
      // A recorded turn is blocked once Herdr shows a dialog, its record still open; Herdr's
      // `unknown` settles only a turn with no record, as pi's.
      const run: RunProcess = async (input) => {
        if (
          (verb(input) === "agent wait" || verb(input) === "agent get") &&
          terminalState === "blocked"
        ) {
          return commandResult({
            agent: { agent_status: terminalState, agent_status_text: "stuck" },
          });
        }
        if (verb(input) !== "agent prompt") return base.run(input);
        base.calls.push(input);
        const text = promptOf(input);
        if (text) recordTurn(text, `session-${input.argv[5]}`, { open: true });
        return commandResult({
          agent: { agent_status: terminalState, agent_status_text: "stuck" },
        });
      };
      // A dialog is confirmed a moment later, here a short one.
      const host = await createHerdrRunHostFactory(
        { ...CONFIG, timings: { dialogConfirmMs: 50 } },
        run,
      ).openRun({
        runId: `run-${terminalState}`,
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "reviewer",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: terminalState === "blocked" ? "claude" : "pi", model: "opus" },
      });
      const turn = await session.start(
        { id: "one", prompt: "one", deadline: deadline() },
        binding("op-1"),
      );

      await expect(turn.settled).resolves.toMatchObject({
        state: terminalState === "blocked" ? "blocked" : "failed",
      });
      await host.close();
    }
  });

  /** A host whose first prompt runs until it is aborted, and answers `racing` if given. */
  async function cancelledFirstTurn(options: { racing?: boolean; agentGet?: () => unknown } = {}) {
    const base = hostStub();
    let promptEntered!: () => void;
    const promptStarted = new Promise<void>((resolve) => {
      promptEntered = resolve;
    });
    let prompts = 0;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent get" && options.agentGet) {
        base.calls.push(input);
        return options.agentGet() as Awaited<ReturnType<RunProcess>>;
      }
      if (verb(input) !== "agent prompt" || ++prompts > 1) return base.run(input);
      base.calls.push(input);
      promptEntered();
      await new Promise<void>((resolve) => {
        if (input.signal?.aborted) resolve();
        else input.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return options.racing
        ? commandResult({
            agent: {
              agent_status: "idle",
              agent_session: { kind: "id", value: "racing-session" },
            },
          })
        : { stdout: "", stderr: "cancelled", exitCode: 130, timedOut: false, cancelled: true };
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });
    const turn = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await promptStarted;
    const released = await turn.release("stop", deadline());
    if (!options.racing)
      expect(released).toMatchObject({ kind: "released", outcome: { state: "cancelled" } });
    const later = (id: string) =>
      session
        .start({ id, prompt: "again", deadline: deadline() }, binding(id))
        .then((next) => next.settled);
    const count = (name: string) => base.calls.filter((call) => verb(call) === name).length;
    return { host, later, count, calls: base.calls };
  }

  test("a cancel interrupts its working harness, which takes the next turn in its own pane", async () => {
    let gets = 0;
    const { host, later, count } = await cancelledFirstTurn({
      agentGet: () => commandResult({ agent: { agent_status: gets++ === 0 ? "working" : "idle" } }),
    });
    expect(count("agent send-keys")).toBe(1);
    expect(count("pane close")).toBe(0);
    for (const id of ["op-2", "op-3"])
      await expect(later(id)).resolves.toMatchObject({ state: "completed" });
    expect(count("tab create")).toBe(1);
    expect(count("agent start")).toBe(1);
    await host.close();
  });

  test("a success racing a cancel leaves the same harness going on, not a resumed session", async () => {
    const { host, later, count, calls } = await cancelledFirstTurn({ racing: true });
    await expect(later("op-2")).resolves.toMatchObject({ state: "completed" });
    expect(count("tab create")).toBe(1);
    expect(count("agent start")).toBe(1);
    expect(calls.some((call) => call.argv.includes("racing-session"))).toBe(false);
    await host.close();
  });

  test("a cancelled harness that is gone closes its pane, and the session is not reopened", async () => {
    const { host, later, count } = await cancelledFirstTurn({
      agentGet: () => ({ stdout: "", stderr: "agent not found", exitCode: 1, timedOut: false }),
    });
    expect(count("pane close")).toBe(1);
    for (const id of ["op-2", "op-3"])
      await expect(later(id)).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("pane was closed"),
      });
    expect(count("tab create")).toBe(1);
    await host.close();
  });

  test("whole-workspace cleanup is idempotent and retries a failed close", async () => {
    const base = hostStub();
    let closeAttempts = 0;
    const run: RunProcess = async (input) => {
      if (verb(input) === "workspace close") {
        base.calls.push(input);
        closeAttempts += 1;
        return closeAttempts === 1
          ? { stdout: "", stderr: "workspace busy", exitCode: 1, timedOut: false }
          : commandResult({});
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "claude", model: "opus" },
    });

    await expect(host.close()).rejects.toThrow("Herdr run host cleanup failed");
    await host.close();
    await host.close();
    expect(closeAttempts).toBe(2);
    expect(host.inspect().state).toBe("closed");
  });

  test("partial host acquisition surfaces a failed workspace rollback", async () => {
    const calls: ProcessInput[] = [];
    const run: RunProcess = async (input) => {
      calls.push(input);
      if (verb(input) === "workspace create") {
        return commandResult({
          workspace: { workspace_id: "w1" },
          tab: { tab_id: "w1:t1" },
        });
      }
      if (verb(input) === "workspace close") {
        return { stdout: "", stderr: "workspace busy", exitCode: 1, timedOut: false };
      }
      throw new Error(`unexpected command: ${verb(input)}`);
    };

    // Opened at its first tab, not with the host.
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    expect(calls).toEqual([]);
    await expect(
      host.openAgent({
        key: "reviewer",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "opus" },
      }),
    ).rejects.toThrow("acquisition and cleanup failed");
    expect(calls.map(verb)).toEqual(["workspace create", "workspace close"]);
  });
  async function stalledReviewer(
    run: RunProcess,
    operationMs: number,
    harness: "claude" | "pi" | "cursor" = "claude",
  ) {
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness, model: "opus" },
    });
    const turn = await session.start(
      { id: "one", prompt: "review", deadline: { unixMilliseconds: Date.now() + operationMs } },
      binding("op-1"),
    );
    return { host, turn };
  }

  /** One turn of an agent in a run's pane, on a host whose Herdr is `run`. */
  async function paneTurn(
    run: RunProcess,
    options: {
      config?: Partial<HerdrConfig>;
      execution?: { harness: string; model: string };
      key?: string;
      runId?: string;
      deadline?: { unixMilliseconds: number };
    } = {},
  ) {
    const at = options.deadline ?? deadline();
    const host = await createHerdrRunHostFactory({ ...CONFIG, ...options.config }, run).openRun({
      runId: options.runId ?? "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: options.key ?? "reviewer",
      cwd: "/repo",
      deadline: at,
      execution: options.execution ?? { harness: "claude", model: "opus" },
    });
    const turn = await session.start(
      { id: "review", prompt: "review", deadline: at },
      binding("op-1"),
    );
    return { host, session, turn };
  }

  const loginScreen = (name: string) =>
    readFileSync(join(import.meta.dir, "../harnesses/fixtures/login", name), "utf8");

  const notReady = (message?: string): ProcessResult => ({
    stdout: "",
    stderr: JSON.stringify({ error: { code: "agent_not_ready", ...(message ? { message } : {}) } }),
    exitCode: 1,
    timedOut: false,
  });

  const screenResult = (stdout: string): ProcessResult => ({
    stdout,
    stderr: "",
    exitCode: 0,
    timedOut: false,
  });

  test("does not let workspace environment overrides replace adapter-owned names", () => {
    expect(() => createHerdrRunHostFactory({ ...CONFIG, emptyEnvironment: ["PATH"] })).toThrow(
      "Herdr workspace environment is adapter-owned: PATH",
    );
  });

  test("the provider-neutral launch is translated to Herdr kind and arguments", async () => {
    for (const [harness, model, args] of [
      ["codex", "gpt-5", "-- --sandbox danger-full-access --ask-for-approval never --model gpt-5"],
      // Herdr's naming stays local when its kind differs from the executable.
      ["cursor", "", "-- --force --trust"],
    ] as const) {
      const { run, calls } = hostStub();
      const { host } = await paneTurn(run, { execution: { harness, model } });

      const start = argv(calls, "agent start");
      expect(start[start.indexOf("--kind") + 1]).toBe(harness);
      expect(start.slice(start.indexOf("--")).join(" ")).toBe(args);
      await host.close();
    }
  });

  test("a pane's harness is launched interactive, with nothing of the return channel in its environment", async () => {
    const { run, calls } = hostStub();
    const { host, turn } = await paneTurn(run);
    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });

    // The return channel puts nothing in the pane: the agent is told a path and runs it.
    expect(calls.some((call) => call.argv.join(" ").includes("PATH="))).toBe(false);
    const starts = calls.filter((call) => verb(call) === "agent start");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.argv).not.toContain("-p");
    expect(starts[0]?.argv).toContain("--allowed-tools");
    await host.close();
  });

  test("uses a valid compact Herdr name for long agent keys", async () => {
    const { run, calls } = hostStub();
    for (const runId of [
      "ce97b25d-d6b0-4af9-9b30-de09abeb8401",
      "ce97b25d-d6b0-4af9-9b30-de09abeb8402",
    ]) {
      const { host, turn } = await paneTurn(run, { key: "Maintainability/Reviewer", runId });
      await turn.settled;
      await host.close();
    }

    const names = calls.filter((call) => verb(call) === "agent start").map((call) => call.argv[5]);
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
    expect(names[0]).toStartWith("wf-maintainability");
    expect(names[1]).not.toBe(names[0]);
  });

  test("accepts only recognized workspace trust gates when explicitly enabled", async () => {
    for (const [harness, screen, keys] of [
      ["codex", "Do you trust the contents of this directory?\n1. Yes, continue", ["enter"]],
      [
        "codex",
        "  Folder access\n  /private/tmp/x\n\n  Trust this folder? Codex can read, edit, and run files here\n\n› 1. Trust and continue\n  2. Back to Agent Command Center",
        ["enter"],
      ],
      // Herdr renders the block into the pane's width, which a narrow terminal makes short.
      [
        "codex",
        "  Do you trust the contents of this\n  directory? Working with untrusted\n  contents" +
          " comes with higher risk.\n\n› 1. Yes, continue\n  2. No, quit",
        ["enter"],
      ],
    ] as const) {
      const { run: baseRun, calls } = hostStub();
      let trustAccepted = false;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent start") {
          calls.push(input);
          return notReady("agent is blocked during startup");
        }
        if (verb(input) === "agent read" && !trustAccepted) {
          calls.push(input);
          return screenResult(screen);
        }
        if (verb(input) === "agent send-keys") trustAccepted = true;
        return baseRun(input);
      };
      const { host, turn } = await paneTurn(run, {
        config: { acceptWorkspaceTrust: true },
        execution: { harness, model: "opus" },
      });

      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      expect(argv(calls, "agent send-keys").slice(6)).toEqual([...keys]);
      expect(argv(calls, "agent wait")).toContain("idle");
      expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(1);
      await host.close();
    }
  });

  test("a question that is the operator's to answer stops the start, named, with no key pressed", async () => {
    for (const [screen, named] of [
      [
        " Trust this folder?\n\n /private/tmp/x\n\n Files here can run code without asking.\n\n" +
          " ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel",
        "trust this folder",
      ],
      [
        " Quick safety check: Is this a project you created or one you\n trust? (Like your own" +
          " code, a well-known open source project)\n\n ❯ No, exit\n   Yes, I trust this folder",
        "trust this folder",
      ],
      [
        " New MCP server found in this project: x\n\n   Use this MCP server\n" +
          " ❯ Continue without using this MCP server",
        "MCP servers",
      ],
      [
        " 2 new MCP servers found in this project\n Select any you wish to enable.\n ❯ [✔] x\n   [✔] y",
        "MCP servers",
      ],
    ] as const) {
      // Herdr can call the pane blocked, or ready with the question on it.
      for (const blocked of [true, false]) {
        const { run: baseRun, calls } = hostStub();
        const run: RunProcess = async (input) => {
          if (verb(input) === "agent start" && blocked) return notReady("blocked");
          if (verb(input) === "agent read") return screenResult(screen);
          return baseRun(input);
        };
        const { host, turn } = await paneTurn(run, { config: { acceptWorkspaceTrust: true } });
        await expect(turn.settled).resolves.toMatchObject({
          state: "failed",
          detail: expect.stringContaining(named),
        });
        expect(calls.map(verb)).not.toContain("agent send-keys");
        expect(calls.map(verb)).not.toContain("agent prompt");
        await host.close();
      }
    }
  });

  test("a startup question on a pane Herdr calls ready is answered before the prompt", async () => {
    for (const [harness, screen, keys] of [
      [
        "claude",
        " Adding a new directory:\n\n /Users/x/.awf/skills/run\n\n This session hasn't worked here" +
          " before. Is this a directory you created or one you trust?\n\n ❯ No, start without it\n" +
          "   Yes, add it\n\n To add it, press ↓ to Yes, then Enter (your text is kept)",
        ["down", "enter"],
      ],
      [
        "codex",
        "  GPT-5.6 Sol retires on December 23, 2026.\n\n  Switch to GPT-6.2 Sol to continue working" +
          " in Codex.\n\n› 1. Try new model\n  2. Use existing model\n\n  enter/esc confirm",
        ["2"],
      ],
    ] as const) {
      const { run: baseRun, calls } = hostStub();
      let answered = false;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent read" && !answered) {
          calls.push(input);
          return screenResult(screen);
        }
        if (verb(input) === "agent send-keys") answered = true;
        return baseRun(input);
      };
      const { host, turn } = await paneTurn(run, {
        config: { acceptWorkspaceTrust: true },
        execution: { harness, model: "any" },
      });

      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      expect(argv(calls, "agent send-keys").slice(6)).toEqual([...keys]);
      const order = calls.map(verb);
      expect(order.indexOf("agent send-keys")).toBeLessThan(order.indexOf("agent prompt"));
      await host.close();
    }
  });

  test("a settle it cannot afford is skipped, not spent turning the agent into a timeout", async () => {
    const { run: baseRun } = hostStub();
    let trustAccepted = false;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start" && !trustAccepted) return notReady("blocked");
      if (verb(input) === "agent read" && !trustAccepted) {
        return screenResult("Do you trust the contents of this directory?\n1. Yes, continue");
      }
      if (verb(input) === "agent send-keys") trustAccepted = true;
      return baseRun(input);
    };
    const startedAt = Date.now();
    const { host, turn } = await paneTurn(run, {
      config: { acceptWorkspaceTrust: true, trustSettleMs: 5_000 },
      execution: { harness: "codex", model: "gpt-5" },
      deadline: { unixMilliseconds: Date.now() + 1_000 },
    });

    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await host.close();
  });

  test("a startup block is answered even when its envelope does not parse", async () => {
    const { run: baseRun, calls } = hostStub();
    let trustAccepted = false;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start" && !trustAccepted) {
        const envelope = JSON.stringify({ error: { code: "agent_not_ready", message: "blocked" } });
        return {
          stdout: "",
          stderr: `herdr: ${envelope.slice(0, 40)}`,
          exitCode: 1,
          timedOut: false,
        };
      }
      if (verb(input) === "agent read" && !trustAccepted) {
        return screenResult("Do you trust the contents of this directory?\n1. Yes, continue");
      }
      if (verb(input) === "agent send-keys") trustAccepted = true;
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, {
      config: { acceptWorkspaceTrust: true },
      execution: { harness: "codex", model: "gpt-5" },
    });

    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
    expect(calls.some((call) => verb(call) === "agent send-keys")).toBe(true);
    await host.close();
  });

  test("the process kill outlasts every wait herdr is asked to report on", async () => {
    const { run: baseRun, calls } = hostStub();
    let trustAccepted = false;
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return notReady("blocked");
      }
      if (verb(input) === "agent read" && !trustAccepted) {
        calls.push(input);
        return screenResult("Do you trust the contents of this directory?\n1. Yes, continue");
      }
      if (verb(input) === "agent send-keys") trustAccepted = true;
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, {
      config: { acceptWorkspaceTrust: true },
      execution: { harness: "codex", model: "gpt-5" },
    });
    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });

    const waits = calls.filter(
      (call) =>
        ["agent prompt", "agent wait"].includes(verb(call)) && call.argv.includes("--timeout"),
    );
    expect(waits.map(verb)).toContain("agent wait");
    for (const wait of waits) expect(askedTimeout(wait)).toBeGreaterThan(0);
    for (const wait of waits) expect(wait.timeoutMs).toBeGreaterThan(askedTimeout(wait));
    await host.close();
  });

  test("does not accept an unrecognized blocked startup screen", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return notReady();
      }
      if (verb(input) === "agent read") {
        calls.push(input);
        return screenResult("Approval required for an unrelated action");
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, { config: { acceptWorkspaceTrust: true } });

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("unrecognized startup block"),
    });
    expect(calls.filter((call) => verb(call) === "agent send-keys")).toHaveLength(0);
    expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(1);
    await host.close();
  });

  test("a turn whose screen shows its harness cannot sign in fails, saying what to run", async () => {
    const { run: baseRun } = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent read"
        ? screenResult(`review op-1\n${loginScreen("pi-refused.screen")}`)
        : baseRun(input);
    const { host, turn } = await paneTurn(run, {
      execution: { harness: "pi", model: "openai-codex/gpt-5.6" },
    });

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("pi needs a login for openai-codex"),
      login: { harness: "pi", provider: "openai-codex" },
    });
    await host.close();
  });

  test("a prompt that fails before Herdr sees pi working reads its screen for a login", async () => {
    const { run: baseRun } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent prompt") return errorResult("agent_prompt_stalled");
      if (verb(input) === "pane read") {
        return screenResult(`review op-1\n${loginScreen("pi-refused.screen")}`);
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, {
      execution: { harness: "pi", model: "openai-codex/gpt-5.6" },
    });

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      login: { harness: "pi", provider: "openai-codex" },
    });
    await host.close();
  });

  test("a login shown without the prompt that placed it is read again, deeper, to place it", async () => {
    for (const [scrollback, state] of [
      [`review op-1\n${loginScreen("claude-refused.screen")}`, "failed"],
      [`${loginScreen("claude-refused.screen")}\nreview op-1\nanswered`, "completed"],
    ] as const) {
      const { run: baseRun, calls } = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent read") return screenResult(loginScreen("claude-refused.screen"));
        if (verb(input) === "pane read" && !input.argv.includes("visible")) {
          calls.push(input);
          return screenResult(scrollback);
        }
        return baseRun(input);
      };
      const { host, turn } = await paneTurn(run);

      expect((await turn.settled).state).toBe(state);
      expect(
        calls.filter((call) => verb(call) === "pane read" && !call.argv.includes("visible")),
      ).toHaveLength(1);
      await host.close();
    }
  });

  test("a login is placed from the visible screen where Herdr refuses the pane's history", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent read") return screenResult(loginScreen("claude-refused.screen"));
      if (verb(input) === "pane read") {
        calls.push(input);
        return input.argv.includes("visible")
          ? screenResult(`review op-1\n${loginScreen("claude-refused.screen")}`)
          : errorResult("agent_not_idle");
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      login: { harness: "claude" },
    });
    expect(
      calls.filter((call) => verb(call) === "pane read").map((call) => call.argv.at(-1)),
    ).toEqual(expect.arrayContaining(["visible"]));
    await host.close();
  });

  test("a turn stopped while its failed launch's screen is read settles cancelled", async () => {
    const { run: baseRun } = hostStub();
    let reading!: () => void;
    const read = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        return { stdout: "", stderr: "agent exited", exitCode: 1, timedOut: false };
      }
      if (verb(input) === "pane read" && !input.argv.includes("visible")) {
        reading();
        await new Promise<void>((resolve) =>
          input.signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        return screenResult(loginScreen("codex-missing.screen"));
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, {
      config: { startAttempts: 1 },
      execution: { harness: "codex", model: "gpt-5.6-sol" },
    });
    await read;
    await turn.release("stop", deadline());

    const settled = await turn.settled;
    expect(settled.state).toBe("cancelled");
    expect(settled.login).toBeUndefined();
    await host.close();
  });

  test("does not accept workspace trust after the operation deadline", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return notReady();
      }
      if (verb(input) === "agent read") {
        calls.push(input);
        await Bun.sleep(20);
        return screenResult(
          "Quick safety check: Is this a project you created or one you trust?\n" +
            "Yes, I trust this folder",
        );
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, {
      config: { acceptWorkspaceTrust: true },
      deadline: { unixMilliseconds: Date.now() + 10 },
    });

    await expect(turn.settled).resolves.toMatchObject({ state: "timed-out" });
    expect(calls.filter((call) => verb(call) === "agent send-keys")).toHaveLength(0);
    await host.close();
  });

  test("does not retry a deterministic error that only mentions pane busy", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return {
          stdout: "",
          stderr: JSON.stringify({
            error: { code: "invalid_agent", message: "not agent_pane_busy" },
          }),
          exitCode: 1,
          timedOut: false,
        };
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, { config: { startAttempts: 3 } });

    await expect(turn.settled).resolves.toMatchObject({ state: "failed" });
    expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(1);
    await host.close();
  });

  test("retries a pane-busy code the error envelope could not be parsed from", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        calls.push(input);
        return {
          stdout: "",
          stderr: `herdr: request failed\n{"error":{"code":"agent_pane_busy","message":"${"x".repeat(500)}`,
          exitCode: 1,
          timedOut: false,
        };
      }
      return baseRun(input);
    };
    const { host, turn } = await paneTurn(run, { config: { startAttempts: 3 } });

    await turn.settled;
    expect(calls.filter((call) => verb(call) === "agent start")).toHaveLength(3);
    await host.close();
  });

  test("closes the pane when agent start fails", async () => {
    const { run: baseRun, calls } = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent start"
        ? { stdout: "", stderr: "agent_pane_busy", exitCode: 1, timedOut: false }
        : baseRun(input);
    const { host, turn } = await paneTurn(run, { config: { startAttempts: 1 } });

    await expect(turn.settled).resolves.toMatchObject({ state: "failed" });
    expect(calls.filter((call) => verb(call) === "pane close")).toHaveLength(1);
    await host.close();
  });

  test("a busy pane is not waited on after its last attempt", async () => {
    const { run: baseRun } = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent start"
        ? { stdout: "", stderr: "agent_pane_busy", exitCode: 1, timedOut: false }
        : baseRun(input);
    const startedAt = Date.now();
    const { host, turn } = await paneTurn(run, {
      config: { startAttempts: 1, startRetryMs: 5_000 },
    });

    await expect(turn.settled).resolves.toMatchObject({ state: "failed" });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await host.close();
  });

  test("preserves a native Herdr timeout as timed-out", async () => {
    const { run: baseRun } = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent prompt"
        ? { stdout: "", stderr: "deadline", exitCode: 137, timedOut: true }
        : baseRun(input);
    const { host, turn } = await paneTurn(run, { execution: { harness: "pi", model: "opus" } });

    await expect(turn.settled).resolves.toMatchObject({ state: "timed-out" });
    await host.close();
  });

  test("preserves a Herdr agent-start timeout as timed-out", async () => {
    const { run: baseRun } = hostStub();
    const run: RunProcess = async (input) =>
      verb(input) === "agent start"
        ? { stdout: "", stderr: "start deadline", exitCode: 137, timedOut: true }
        : baseRun(input);
    const { host, turn } = await paneTurn(run, { config: { startAttempts: 1 } });

    await expect(turn.settled).resolves.toMatchObject({ state: "timed-out" });
    await host.close();
  });

  test("a stop aborts the native wait and settles the turn cancelled", async () => {
    const { run: baseRun } = hostStub();
    let promptStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      promptStarted = resolve;
    });
    const run: RunProcess = async (input) => {
      if (verb(input) !== "agent prompt") return baseRun(input);
      promptStarted();
      await new Promise<void>((resolve) =>
        input.signal?.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { stdout: "", stderr: "", exitCode: 137, timedOut: false, cancelled: true };
    };
    const { host, turn } = await paneTurn(run, { execution: { harness: "pi", model: "opus" } });
    await started;

    await expect(turn.release("stop", deadline())).resolves.toMatchObject({ kind: "released" });
    await expect(turn.settled).resolves.toMatchObject({ state: "cancelled" });
    await host.close();
  });

  /**
   * Herdr accepts the submission before the stall is reported, so the turn may be running. E2
   * measured the nudge recovering silent turns, but a nudge here would be a second prompt into a
   * live agent, and settling would close the result slot under it. A harness whose record is read
   * is sent its prompt without Herdr's wait, so only one with none, as pi, can stall.
   */
  test("a stall waits the operation out instead of settling or closing the pane", async () => {
    const base = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) !== "agent prompt") return base.run(input);
      base.calls.push(input);
      return errorResult("agent_prompt_stalled");
    };
    const { host, turn } = await stalledReviewer(run, 150, "pi");
    const startedAt = Date.now();

    await expect(turn.settled).resolves.toMatchObject({
      state: "timed-out",
      detail: "operation deadline exceeded after a stalled prompt observation",
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140);
    expect(base.calls.filter((call) => verb(call) === "agent prompt")).toHaveLength(1);
    // The agent may still be working, so its pane and authority outlive the outcome; only the
    // engine's release or the run's cleanup takes them away.
    expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
    await host.close();
  });

  /** A cursor whose first prompt stalls, its input then showing `input` until Enter is pressed. */
  function stalledCursor(input: string) {
    const base = hostStub();
    let submitted = false;
    const run: RunProcess = async (call) => {
      const command = verb(call);
      if (command === "agent read" && !submitted) {
        base.calls.push(call);
        const stdout = `  Cursor Agent\n\n  → ${input}\n\n  Composer 2.5     Run Everything\n  /repo`;
        return { stdout, stderr: "", exitCode: 0, timedOut: false };
      }
      if (command === "agent prompt") {
        base.calls.push(call);
        return errorResult("agent_prompt_stalled");
      }
      if (command === "agent send-keys") submitted = true;
      if (command === "agent wait") {
        base.calls.push(call);
        const agent_status = call.argv.includes("working") ? "working" : "idle";
        return commandResult({ agent: { agent_status } });
      }
      return base.run(call);
    };
    const keys = () =>
      base.calls.filter((call) => verb(call) === "agent send-keys").map((call) => call.argv.at(-1));
    return { run, keys };
  }

  test("a cursor that dropped the Enter after the paste is sent it, and the turn goes on", async () => {
    const { run, keys } = stalledCursor("review");
    const { host, turn } = await stalledReviewer(run, 30_000, "cursor");
    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
    expect(keys()).toEqual(["enter"]);
    await host.close();
  });

  test("a stalled cursor whose input holds no prompt of awf's is pressed no key", async () => {
    const { run, keys } = stalledCursor("Plan, search, build anything");
    const { host, turn } = await stalledReviewer(run, 900, "cursor");
    await expect(turn.settled).resolves.toMatchObject({
      state: "timed-out",
      detail: "operation deadline exceeded after a stalled prompt observation",
    });
    expect(keys()).toEqual([]);
    await host.close();
  });

  test("a cursor pane is prompted only once its screen shows it takes input", async () => {
    const { run, calls } = hostStub();
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "reviewer",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "cursor", model: "composer-2.5" },
    });
    await (
      await session.start({ id: "one", prompt: "review", deadline: deadline() }, binding("op-1"))
    ).settled;
    const order = calls.map(verb).filter((v) => v === "pane wait-output" || v === "agent prompt");
    expect(order).toEqual(["pane wait-output", "agent prompt"]);
    const waited = calls.find((call) => verb(call) === "pane wait-output")!;
    expect(waited.argv).toEqual(expect.arrayContaining(["--match", "Run Everything"]));
    await host.close();
  });

  describe("a turn read from its harness's record", () => {
    // Untaken past the record's own poll, as in production, where it waits 5 s on a 100 ms poll.
    const FAST: HerdrConfig = {
      ...CONFIG,
      timings: { turnPollMs: 20, untakenMs: 300, dialogConfirmMs: 300, lostAgentMs: 300 },
    };

    async function recordedAgent(
      run: RunProcess,
      harness: "claude" | "codex",
      operationMs = 30_000,
    ) {
      const host = await createHerdrRunHostFactory(FAST, run).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "reviewer",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness, model: "m" },
      });
      const turn = await session.start(
        { id: "one", prompt: "review", deadline: { unixMilliseconds: Date.now() + operationMs } },
        binding("op-1"),
      );
      return { host, turn };
    }

    for (const harness of ["claude", "codex"] as const) {
      // Herdr missed 7 of 12 codex turns with twelve panes busy: the pane stayed idle throughout.
      test(`a ${harness} turn Herdr never sees working ends when its record says`, async () => {
        const base = hostStub();
        let end: ((interrupted?: boolean) => void) | undefined;
        const run: RunProcess = async (input) => {
          if (verb(input) === "agent prompt") {
            base.calls.push(input);
            end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
            return commandResult({ agent: { agent_status: "idle" } });
          }
          if (verb(input) === "agent get" || verb(input) === "agent wait") {
            base.calls.push(input);
            return commandResult({ agent: { agent_status: "idle" } });
          }
          return base.run(input);
        };
        const { host, turn } = await recordedAgent(run, harness);
        const startedAt = Date.now();
        let ended = false;
        void turn.settled.then(() => {
          ended = true;
        });
        await Bun.sleep(300);
        expect(ended).toBe(false);
        end!();
        await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(300);
        const prompt = base.calls.find((call) => verb(call) === "agent prompt")!;
        expect(prompt.argv).not.toContain("--wait");
        expect(base.calls.filter(settleWait)).toHaveLength(0);
        await host.close();
      });
    }

    test("a turn its record never ends times out at its deadline, though Herdr shows it idle", async () => {
      const base = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "idle" } });
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex", 400);
      await expect(turn.settled).resolves.toMatchObject({ state: "timed-out" });
      await host.close();
    });

    test("a claude that dropped the Enter after the paste is sent it once, and the turn goes on", async () => {
      const base = hostStub();
      let held: string | undefined;
      const run: RunProcess = async (input) => {
        const command = verb(input);
        if (command === "agent prompt") {
          base.calls.push(input);
          held = promptOf(input);
          return commandResult({ agent: { agent_status: "idle" } });
        }
        if (command === "agent read" && held) {
          base.calls.push(input);
          const marker = /^\[awf-delivery:[^\]]+\]/.exec(held)![0];
          const rule = "─".repeat(40);
          return {
            stdout: `${rule}\n> ${marker} review\n${rule}\n  ? for shortcuts`,
            stderr: "",
            exitCode: 0,
            timedOut: false,
          };
        }
        if (command === "agent send-keys" && input.argv.at(-1) === "enter" && held) {
          base.calls.push(input);
          recordTurn(held, `session-${input.argv[5]}`);
          held = undefined;
          return commandResult({});
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "claude");
      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      const keys = base.calls.filter((call) => verb(call) === "agent send-keys");
      expect(keys.map((call) => call.argv.at(-1))).toEqual(["enter"]);
      await host.close();
    });

    test("a prompt its record took is never pressed again, however its screen looks", async () => {
      const base = hostStub();
      let end: ((interrupted?: boolean) => void) | undefined;
      const run: RunProcess = async (input) => {
        const command = verb(input);
        if (command === "agent prompt") {
          base.calls.push(input);
          end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "idle" } });
        }
        if (command === "agent read") {
          const rule = "─".repeat(40);
          return {
            stdout: `${rule}\n> [Pasted text #1 +40 lines]\n${rule}`,
            stderr: "",
            exitCode: 0,
            timedOut: false,
          };
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "claude");
      await Bun.sleep(200);
      end!();
      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      expect(base.calls.filter((call) => verb(call) === "agent send-keys")).toHaveLength(0);
      await host.close();
    });

    test("a dialog Herdr shows while a recorded turn runs ends it blocked", async () => {
      const base = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent wait" || verb(input) === "agent get") {
          return commandResult({ agent: { agent_status: "blocked", agent_status_text: "Allow?" } });
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await expect(turn.settled).resolves.toMatchObject({ state: "blocked" });
      await host.close();
    });

    test("a blocked turn's reason is the question its screen asks, not the word blocked", async () => {
      const blockedTurn = async (screen: string) => {
        const base = hostStub();
        const run: RunProcess = async (input) => {
          if (verb(input) === "agent prompt") {
            base.calls.push(input);
            recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
            return commandResult({ agent: { agent_status: "working" } });
          }
          if (verb(input) === "agent wait" || verb(input) === "agent get") {
            return commandResult({ agent: { agent_status: "blocked" } });
          }
          if (verb(input) === "agent read") {
            return { stdout: screen, stderr: "", exitCode: 0, timedOut: false };
          }
          return base.run(input);
        };
        const { host, turn } = await recordedAgent(run, "codex");
        const settled = await turn.settled;
        await host.close();
        return [settled.state, settled.detail];
      };
      expect(
        await blockedTurn(
          "\u001b[1mRead file\u001b[0m\n│ Read(/elsewhere/notes.md)\n│ Do you want to proceed?  │\n❯ 1. Yes\n  2. No\n",
        ),
      ).toEqual(["blocked", "its harness asks: Do you want to proceed?"]);
      expect(await blockedTurn("working on it\n")).toEqual([
        "blocked",
        "its harness is waiting at a prompt",
      ]);
    });

    test("a harness that exits mid-turn, writing no end, fails the turn once Herdr loses it", async () => {
      const base = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent wait" || verb(input) === "agent get")
          return errorResult("agent_not_found");
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await expect(turn.settled).resolves.toMatchObject({
        state: "failed",
        detail: "its harness exited during the turn",
      });
      await host.close();
    });

    test("an agent Herdr loses once, under load, is not taken to have exited", async () => {
      const base = hostStub();
      let end: ((interrupted?: boolean) => void) | undefined;
      let waits = 0;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent wait" && ++waits === 1) return errorResult("agent_not_found");
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await Bun.sleep(500);
      end!();
      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      await host.close();
    });

    test("a prompt Herdr failed to report sent is judged by its record, which shows it ran", async () => {
      const base = hostStub();
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          recordTurn(promptOf(input)!, `session-${input.argv[5]}`);
          return { stdout: "", stderr: "herdr: timed out", exitCode: 1, timedOut: true };
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      await host.close();
    });

    test("a dialog shown only a moment does not end the turn", async () => {
      const base = hostStub();
      let end: ((interrupted?: boolean) => void) | undefined;
      let waits = 0;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent wait" && ++waits === 1) {
          return commandResult({ agent: { agent_status: "blocked", agent_status_text: "Allow?" } });
        }
        if (verb(input) === "agent get") {
          return commandResult({ agent: { agent_status: "working" } });
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "claude");
      await Bun.sleep(800);
      end!();
      await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
      await host.close();
    });

    test("a dialog answered after it blocked one operation does not block the next", async () => {
      const base = hostStub();
      let end: ((interrupted?: boolean) => void) | undefined;
      let dialogShown = true;
      const run: RunProcess = async (input) => {
        const command = verb(input);
        if (command === "agent prompt") {
          base.calls.push(input);
          const text = promptOf(input)!;
          if (end) recordTurn(text, `session-${input.argv[5]}`);
          else end = recordTurn(text, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if ((command === "agent wait" || command === "agent get") && dialogShown) {
          return commandResult({ agent: { agent_status: "blocked", agent_status_text: "Allow?" } });
        }
        if (command === "agent wait" && input.argv.includes("--until")) {
          // Herdr waits on until the turn is over, its wait then stopped.
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) resolve();
            else input.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { stdout: "", stderr: "", exitCode: 130, timedOut: false, cancelled: true };
        }
        return base.run(input);
      };
      const host = await createHerdrRunHostFactory(FAST, run).openRun({
        runId: "run-1",
        cwd: "/repo",
        deadline: deadline(),
      });
      const session = await host.openAgent({
        key: "reviewer",
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "m" },
      });
      const first = await session.start(
        { id: "one", prompt: "review", deadline: deadline() },
        binding("op-1"),
      );
      await expect(first.settled).resolves.toMatchObject({ state: "blocked" });
      // The operator answers it, and the turn goes on to its end.
      dialogShown = false;
      setTimeout(() => end!(), 300);
      const second = await session.start(
        { id: "two", prompt: "again", deadline: deadline() },
        binding("op-2"),
      );
      await expect(second.settled).resolves.toMatchObject({ state: "completed" });
      await host.close();
    });

    test("a cancel Herdr answers with agent_not_found once keeps a live pane", async () => {
      const base = hostStub();
      let gets = 0;
      let end: ((interrupted?: boolean) => void) | undefined;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent get" && ++gets === 1) return errorResult("agent_not_found");
        if (verb(input) === "agent send-keys") {
          base.calls.push(input);
          end?.(true);
          return commandResult({});
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await Bun.sleep(200);
      await turn.release("stop", deadline());
      expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(0);
      expect(base.calls.filter((call) => verb(call) === "agent send-keys")).toHaveLength(1);
      await host.close();
    });

    test("a dialog wait Herdr fails once is asked again, and the dialog still ends the turn", async () => {
      const base = hostStub();
      let waits = 0;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "working" } });
        }
        if (verb(input) === "agent wait") {
          return ++waits === 1
            ? { stdout: "", stderr: "herdr: socket closed", exitCode: 1, timedOut: false }
            : commandResult({ agent: { agent_status: "blocked", agent_status_text: "Allow?" } });
        }
        if (verb(input) === "agent get") {
          return commandResult({ agent: { agent_status: "blocked", agent_status_text: "Allow?" } });
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "codex");
      await expect(turn.settled).resolves.toMatchObject({ state: "blocked" });
      expect(waits).toBe(2);
      await host.close();
    });

    test("a record that cannot be read leaves the turn to Herdr, as with none", async () => {
      const base = hostStub();
      const record = HARNESSES.codex.turnRecord!;
      const place = record.place;
      record.place = async () => {
        throw new Error("EACCES: the sessions are not readable");
      };
      try {
        const { host, turn } = await recordedAgent(base.run, "codex");
        await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
        const prompt = base.calls.find((call) => verb(call) === "agent prompt")!;
        expect(prompt.argv).toContain("--wait");
        expect(prompt.argv[6]).not.toContain("[awf-delivery:");
        await host.close();
      } finally {
        record.place = place;
      }
    });

    test("an answered turn is released once its record ends, though Herdr still shows it working", async () => {
      const base = hostStub();
      let end: ((interrupted?: boolean) => void) | undefined;
      const run: RunProcess = async (input) => {
        if (verb(input) === "agent prompt") {
          base.calls.push(input);
          end = recordTurn(promptOf(input)!, `session-${input.argv[5]}`, { open: true });
          return commandResult({ agent: { agent_status: "idle" } });
        }
        if (verb(input) === "agent get" || verb(input) === "agent wait") {
          base.calls.push(input);
          return commandResult({ agent: { agent_status: "working" } });
        }
        return base.run(input);
      };
      const { host, turn } = await recordedAgent(run, "claude");
      await turn.delivery!.received;
      setTimeout(() => end!(), 100);
      const release = await turn.release("answer admitted", deadline(), {
        answered: true,
        awaitCompletion: true,
      });
      expect(release.kind).toBe("released");
      expect(base.calls.filter(settleWait)).toHaveLength(0);
      await host.close();
    });
  });

  test("a stall whose screen shows the harness cannot sign in fails at once, saying so", async () => {
    const base = hostStub();
    const screen = `review op-1\n${readFileSync(
      join(import.meta.dir, "../harnesses/fixtures/login/claude-missing.screen"),
      "utf8",
    )}`;
    const run: RunProcess = async (input) => {
      if (verb(input) === "pane read") {
        base.calls.push(input);
        return { stdout: screen, stderr: "", exitCode: 0, timedOut: false };
      }
      if (verb(input) !== "agent prompt") return base.run(input);
      base.calls.push(input);
      return errorResult("agent_prompt_stalled");
    };
    const { host, turn } = await stalledReviewer(run, 30_000);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("claude needs a login"),
      login: { harness: "claude" },
    });
    await host.close();
  });

  test("a stalled turn stopped while its screen is read for a login settles cancelled", async () => {
    const base = hostStub();
    let reading!: () => void;
    const read = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const run: RunProcess = async (input) => {
      if (verb(input) === "pane read") {
        reading();
        await new Promise<void>((resolve) =>
          input.signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { stdout: "", stderr: "", exitCode: 137, timedOut: false, cancelled: true };
      }
      if (verb(input) !== "agent prompt") return base.run(input);
      return errorResult("agent_prompt_stalled");
    };
    const { host, turn } = await stalledReviewer(run, 30_000);
    await read;
    await turn.release("stop", deadline());

    await expect(turn.settled).resolves.toMatchObject({ state: "cancelled" });
    await host.close();
  });

  test("a run's pane that launches onto its sign-in screen fails, saying so, and closes", async () => {
    const base = hostStub();
    const screen = readFileSync(
      join(import.meta.dir, "../harnesses/fixtures/login/codex-missing.screen"),
      "utf8",
    );
    const run: RunProcess = async (input) => {
      if (verb(input) === "agent start") {
        base.calls.push(input);
        return errorResult("agent_not_ready");
      }
      if (verb(input) === "pane read" || verb(input) === "agent read") {
        base.calls.push(input);
        return { stdout: screen, stderr: "", exitCode: 0, timedOut: false };
      }
      return base.run(input);
    };
    const host = await createHerdrRunHostFactory(
      { ...CONFIG, acceptWorkspaceTrust: true },
      run,
    ).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const session = await host.openAgent({
      key: "worker",
      cwd: "/repo",
      deadline: deadline(),
      execution: { harness: "codex", model: "gpt-5.6-sol" },
    });
    const turn = await session.start(
      { id: "one", prompt: "work", deadline: deadline() },
      binding("op-1"),
    );

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      login: { harness: "codex", run: "run `codex login`" },
    });
    expect(base.calls.filter((call) => verb(call) === "agent prompt")).toHaveLength(0);
    expect(base.calls.filter((call) => verb(call) === "pane close")).toHaveLength(1);
    await host.close();
  });

  test("a fatal prompt error that merely quotes the stall code still fails at once", async () => {
    const base = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) !== "agent prompt") return base.run(input);
      base.calls.push(input);
      // The prompt argv carries workflow-authored text, and this story's own reviewers are told
      // about `agent_prompt_stalled`; a usage error echoing it back must not read as a stall.
      return {
        stdout: "",
        stderr:
          'error: unexpected argument\n  herdr agent prompt wf-x "explain agent_prompt_stalled"',
        exitCode: 2,
        timedOut: false,
      };
    };
    const { host, turn } = await stalledReviewer(run, 60_000);
    const startedAt = Date.now();

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("unexpected argument"),
    });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await host.close();
  });

  test("a prompt failure Herdr does not call a stall still fails the operation", async () => {
    const base = hostStub();
    const run: RunProcess = async (input) => {
      if (verb(input) !== "agent prompt") return base.run(input);
      base.calls.push(input);
      return errorResult("agent_blocked");
    };
    const { host, turn } = await stalledReviewer(run, 60_000);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("agent_blocked"),
    });
    await host.close();
  });

  test("an open whose tab never opens rejects, and a later one opens", async () => {
    const base = hostStub();
    let tabs = 0;
    const run: RunProcess = async (input) => {
      if (verb(input) !== "tab create") return base.run(input);
      base.calls.push(input);
      tabs += 1;
      return tabs === 1
        ? errorResult("tab_create_failed")
        : commandResult({ tab: { tab_id: "w1:t2" }, root_pane: { pane_id: "w1:p2" } });
    };
    const host = await createHerdrRunHostFactory(CONFIG, run).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: deadline(),
    });
    const open = (key: string) =>
      host.openAgent({
        key,
        cwd: "/repo",
        deadline: deadline(),
        execution: { harness: "claude", model: "opus" },
      });
    await expect(open("reviewer")).rejects.toThrow("tab create");
    const session = await open("another");
    const turn = await session.start(
      { id: "one", prompt: "review", deadline: deadline() },
      binding("op-1"),
    );
    await expect(turn.settled).resolves.toMatchObject({ state: "completed" });
    expect(tabs).toBe(2);
    await host.close();
  });
});
