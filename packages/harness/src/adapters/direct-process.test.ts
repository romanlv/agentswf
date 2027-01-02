import { describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeadlineExceededError } from "@agentswf/contract/workflow";
import type { Occupant, SandboxedCommand, SandboxProcess } from "@agentswf/sandbox";
import type { HarnessActivation } from "../adapter";
import { type ProcessInput, type RunProcess, runProcess } from "../command";
import { createSingleSessionHostFactory } from "../single-session-host";
import { HARNESSES } from "../spec";
import { codexForkHome } from "../testing/codex-rollouts";
import { createHeadlessAdapter, type DirectProcessConfig } from "./direct-process";
import { ForkLimitError } from "./fork";

function stub(stdouts: string[]): {
  run: RunProcess;
  calls: (ProcessInput | SandboxedCommand)[];
} {
  const calls: (ProcessInput | SandboxedCommand)[] = [];
  let turn = 0;
  const run: RunProcess = async (input) => {
    calls.push(input);
    const stdout = stdouts[turn] ?? "";
    turn += 1;
    return { stdout, stderr: "", exitCode: 0, timedOut: false };
  };
  return { run, calls };
}

const claudeOut = (result: string, sessionId = "sess-1") =>
  JSON.stringify({ session_id: sessionId, result });

describe("createHeadlessAdapter", () => {
  const activation: HarnessActivation = {
    key: "reviewer",
    deadline: { unixMilliseconds: Date.now() + 60_000 },
    cwd: "/repo",
    instructions: "Follow repository instructions.",
    execution: {
      harness: "claude",
      model: "opus",
      placement: "headless",
    },
  };
  const firstBinding = {
    endpoint: "/private/engine.sock",
    operationId: "op-1",
  };
  const turnSpec = { id: "turn-1", prompt: "review", deadline: activation.deadline };
  const nudgeSpec = { id: "turn-1:nudge", prompt: "report", deadline: activation.deadline };

  const headless = (
    run: RunProcess,
    config: Partial<DirectProcessConfig> = {},
    request: typeof activation = activation,
    // claude is told its first session's id, which it then prints: `claudeOut`'s by default.
  ) => createHeadlessAdapter({ newSessionId: () => "sess-1", ...config }, run).activate(request);

  test("an admitted headless answer hands its process the release deadline", async () => {
    let spawned!: () => void;
    const ready = new Promise<void>((resolve) => {
      spawned = resolve;
    });
    const deadline = { unixMilliseconds: Date.now() + 500 };
    const session = await headless(
      async (input) => {
        spawned();
        return runProcess({
          ...input,
          argv: [
            process.execPath,
            "-e",
            'await Bun.sleep(1000); console.log(JSON.stringify({result:"answer",session_id:"native"}))',
          ],
        });
      },
      {},
      { ...activation, cwd: tmpdir(), deadline },
    );
    const turn = await session.start({ ...turnSpec, deadline }, firstBinding);
    await ready;
    const released = await turn.release(
      "answer admitted",
      { unixMilliseconds: Date.now() + 10_000 },
      { answered: true, awaitCompletion: true },
    );
    expect(released).toMatchObject({ kind: "released", outcome: { state: "completed" } });
    expect((await turn.settled).state).toBe("completed");
    await session.close();
  });

  test("eager admission observes the current process while launch setup is pending", async () => {
    let calls = 0;
    const session = await headless(
      async () => ({
        stdout: JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
        stderr: "",
        exitCode: calls++ === 0 ? 0 : 137,
        timedOut: calls === 2,
      }),
      {},
      {
        ...activation,
        execution: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
        skills: { names: [], directory: "/run/skills", ownHome: "/run/home", sandboxed: false },
      },
    );
    const first = await session.start(turnSpec, firstBinding);
    await first.settled;
    const next = await session.start(
      { ...turnSpec, id: "next" },
      { ...firstBinding, operationId: "op-next" },
    );
    const released = await next.release(
      "eager answer",
      { unixMilliseconds: Date.now() + 1000 },
      { answered: true, awaitCompletion: true },
    );
    expect(released.kind).toBe("quarantined");
    expect(calls).toBe(2);
    await session.close();
  });

  test("a process still running at its release deadline is stopped and the turn released", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const session = await headless(async (input) => {
      started();
      // As `runProcess` does: killed when its deadline, moved to the release's, passes.
      while (Date.now() < (input.timeoutAt?.() ?? 0) && !input.signal?.aborted) {
        await Bun.sleep(5);
      }
      return { stdout: claudeOut("answer"), stderr: "", exitCode: 137, timedOut: true };
    });
    const turn = await session.start(turnSpec, firstBinding);
    await running;
    const released = await turn.release(
      "answer admitted",
      { unixMilliseconds: Date.now() + 30 },
      { answered: true, awaitCompletion: true, stopBy: { unixMilliseconds: Date.now() + 2000 } },
    );
    expect(released).toMatchObject({ kind: "released", stopped: true });
    expect(await session.status()).toEqual({ state: "idle" });
    expect(session.sessions?.()).toEqual(["sess-1"]);
    await session.close();
  });

  test("a deadline-killed process is never reported as natural answered completion", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish!: (result: Awaited<ReturnType<RunProcess>>) => void;
    const ended = new Promise<Awaited<ReturnType<RunProcess>>>((resolve) => {
      finish = resolve;
    });
    const session = await headless(async () => {
      started();
      return ended;
    });
    const turn = await session.start(turnSpec, firstBinding);
    await running;
    const releasing = turn.release(
      "answer admitted",
      { unixMilliseconds: Date.now() + 5000 },
      { answered: true, awaitCompletion: true },
    );
    expect(await Promise.race([releasing.then(() => "released"), Promise.resolve("pending")])).toBe(
      "pending",
    );
    finish({
      stdout: JSON.stringify({ result: "answer", session_id: "session", total_cost_usd: 0.04 }),
      stderr: "",
      exitCode: 137,
      timedOut: true,
    });
    expect(await releasing).toMatchObject({
      kind: "quarantined",
    });
    expect((await turn.settled).state).toBe("timed-out");
    await session.close();
  });

  test("a nudge resumes the native session in a fresh process environment", async () => {
    const { run, calls } = stub([claudeOut("first"), claudeOut("second")]);
    const session = await headless(run);
    const first = await session.start(turnSpec, firstBinding);
    await expect(first.settled).resolves.toMatchObject({
      state: "completed",
      resultEvidence: { kind: "transcript", text: "first" },
    });
    const nudge = await first.nudge(nudgeSpec);
    await nudge.settled;

    // Nothing about the operation: the agent is told the launcher's path in the prompt, so a
    // turn that carried an environment would be carrying something the next turn must not reuse.
    expect(calls[0]?.env).toEqual({});
    expect(calls[1]?.env).toEqual({});
    expect(calls[0]?.argv).not.toContain("--resume");
    expect(calls[1]?.argv[calls[1].argv.indexOf("--resume") + 1]).toBe("sess-1");
  });

  test("a delivery resumes the session, and is observed only where the session's file shows it", async () => {
    const home = mkdtempSync(join(tmpdir(), "awf-observed-"));
    const cwd = mkdtempSync(join(tmpdir(), "awf-observed-cwd-"));
    try {
      const project = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(project, { recursive: true });
      const transcript = join(project, "sess-1.jsonl");
      // claude writes what it was given to its session file; the stub does that for one turn.
      const said = (text: string) =>
        writeFileSync(
          transcript,
          `${JSON.stringify({
            type: "user",
            timestamp: "2026-10-12T14:00:00.000Z",
            message: { role: "user", content: text },
          })}\n`,
          { flag: "a" },
        );
      const calls: (ProcessInput | SandboxedCommand)[] = [];
      const run: RunProcess = async (input) => {
        calls.push(input);
        if (calls.length === 2) said("Message from architect, on the route \u201cAsk.\u201d\nbody");
        // A resume that fails before claude writes anything.
        if (calls.length === 4) return { stdout: "", stderr: "boom", exitCode: 1, timedOut: false };
        return { stdout: claudeOut("ok"), stderr: "", exitCode: 0, timedOut: false };
      };
      const session = await headless(run, {}, { ...activation, cwd, home });
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      const message = {
        kind: "message" as const,
        from: "architect",
        text: "body",
        answers: true as const,
      };
      const delivered = await first.deliver({
        id: "turn-1:message:1",
        prompt: "Message from architect, on the route \u201cAsk.\u201d\nbody",
        deadline: activation.deadline,
        authored: { prompt: "review", messages: [message] },
      });
      expect(await delivered.settled).toMatchObject({ state: "completed", observed: true });
      expect(calls[1]?.argv[calls[1].argv.indexOf("--resume") + 1]).toBe("sess-1");
      // Nothing in the file for this one: it stays unobserved.
      const unread = await delivered.deliver({
        id: "turn-1:message:2",
        prompt: "No reply from tester: it stopped.",
        deadline: activation.deadline,
        authored: { prompt: "review", messages: [message] },
      });
      expect(await unread.settled).not.toHaveProperty("observed");
      // The same first line again, in a turn that never ran: the earlier one is not taken for it.
      const failed = await unread.deliver({
        id: "turn-1:message:3",
        prompt: "Message from architect, on the route \u201cAsk.\u201d\nbody",
        deadline: activation.deadline,
        authored: { prompt: "review", messages: [message] },
      });
      const outcome = await failed.settled;
      expect(outcome.state).toBe("failed");
      expect(outcome).not.toHaveProperty("observed");
      await session.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  describe("with skills", () => {
    test("every turn, a resumed one too, carries them where they swallow nothing", async () => {
      const { run, calls } = stub([claudeOut("first"), claudeOut("second")]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          skills: { directory: "/run/b/.claude/skills", names: ["alpha"], sandboxed: false },
        },
      );
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      await (await first.nudge(nudgeSpec)).settled;
      for (const call of calls) {
        const at = call.argv.indexOf("--add-dir");
        expect(call.argv.slice(at - 2, at + 3)).toEqual([
          "--setting-sources",
          "project,local",
          "--add-dir",
          "/run/b",
          "--output-format",
        ]);
      }
      expect(calls[1]?.argv[calls[1].argv.indexOf("--resume") + 1]).toBe("sess-1");
    });

    test("a host codex runs in its own home, with its bundled skills off", async () => {
      const codexOut = JSON.stringify({ type: "thread.started", thread_id: "thread-1" });
      const { run, calls } = stub([codexOut]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          execution: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
          skills: {
            directory: "/run/b/home/skills",
            names: ["alpha"],
            ownHome: "/run/b/home",
            sandboxed: false,
          },
        },
      );
      await (await session.start(turnSpec, firstBinding)).settled;
      expect(calls[0]?.env).toEqual({ CODEX_HOME: "/run/b/home" });
      const at = calls[0]!.argv.indexOf("skills.bundled.enabled=false");
      expect(calls[0]?.argv[at - 1]).toBe("-c");
      expect(calls[0]?.argv.at(-1)).toBe("-");
    });

    test("in a sandbox, pi's skills come after its extensions flag", async () => {
      const { run, calls } = stub([""]);
      const place: Occupant = {
        launch: (root) => ({ ...root, env: {}, group: true }),
        release: async () => undefined,
      };
      const session = await headless(
        run,
        {},
        {
          ...activation,
          occupant: place,
          execution: { harness: "pi", model: "openai-codex/gpt-6-luna", placement: "headless" },
          skills: { directory: "/box/homes/h/skills", names: ["alpha"], sandboxed: true },
        },
      );
      await (await session.start(turnSpec, firstBinding)).settled;
      const at = calls[0]!.argv.indexOf("--no-extensions");
      expect(calls[0]?.argv.slice(at, at + 4)).toEqual([
        "--no-extensions",
        "--no-skills",
        "--skill",
        "/box/homes/h/skills/alpha",
      ]);
    });

    test("pi's resumed turn names its skills again", async () => {
      const piOut = JSON.stringify({ type: "session", id: "s" });
      const { run, calls } = stub([piOut, piOut]);
      const session = await headless(
        run,
        { newSessionId: () => "s" },
        {
          ...activation,
          execution: { harness: "pi", model: "openai-codex/gpt-6-luna", placement: "headless" },
          skills: { directory: "/run/b/skills", names: ["alpha"], sandboxed: false },
        },
      );
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      await (await first.nudge(nudgeSpec)).settled;
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        const at = call.argv.indexOf("--no-skills");
        expect(call.argv.slice(at, at + 3)).toEqual([
          "--no-skills",
          "--skill",
          "/run/b/skills/alpha",
        ]);
      }
    });
  });

  describe("with an occupant", () => {
    function occupant() {
      const launched: SandboxProcess[] = [];
      let released = 0;
      const place: Occupant = {
        launch(root): SandboxedCommand {
          launched.push(root);
          return { ...root, argv: ["inside", ...root.argv], env: { MARK: "box" }, group: true };
        },
        async release() {
          released += 1;
        },
      };
      return { place, launched, released: () => released };
    }

    test("a first and a resumed turn both run inside, without web tools", async () => {
      const { run, calls } = stub([claudeOut("first"), claudeOut("second")]);
      const { place, launched } = occupant();
      const session = await headless(run, {}, { ...activation, occupant: place });
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      await (await first.nudge(nudgeSpec)).settled;

      expect(launched).toHaveLength(2);
      for (const call of calls) {
        expect(call).toMatchObject({ group: true, env: { MARK: "box" } });
        expect(call.argv[0]).toBe("inside");
        expect(call.argv).toContain("WebSearch,WebFetch");
      }
      expect(calls[1]?.argv[calls[1].argv.indexOf("--resume") + 1]).toBe("sess-1");
      expect(launched[0]).toMatchObject({ cwd: "/repo", stdin: expect.stringContaining("review") });
    });

    test("a sandbox that keeps web search runs its agent with its web tools", async () => {
      const { run, calls } = stub([claudeOut("first")]);
      const { place } = occupant();
      const session = await headless(run, {}, { ...activation, occupant: place, webSearch: true });
      await (await session.start(turnSpec, firstBinding)).settled;

      expect(calls[0]?.argv).not.toContain("--disallowed-tools");
    });

    test("an unsandboxed agent's turn is unchanged", async () => {
      const { run, calls } = stub([claudeOut("first")]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      expect(calls[0]).not.toHaveProperty("group");
      expect(calls[0]?.argv[0]).toBe("claude");
      expect(calls[0]?.argv).not.toContain("--disallowed-tools");
    });

    test("codex's search flag goes before its stdin marker, on a resumed turn too", async () => {
      const codexOut = (text: string) =>
        [
          JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
        ].join("\n");
      const { run, calls } = stub([codexOut("first"), codexOut("second")]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          occupant: occupant().place,
          execution: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
        },
      );
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      await (await first.nudge(nudgeSpec)).settled;
      for (const call of calls) {
        const at = call.argv.indexOf('web_search="disabled"');
        expect(call.argv[at - 1]).toBe("-c");
        expect(call.argv.at(-1)).toBe("-");
      }
      expect(calls[1]?.argv.slice(1, 5)).toEqual(["codex", "exec", "resume", "thread-1"]);
    });
  });

  describe("compaction", () => {
    // What each harness printed when it compacted, live (story 015).
    const claudeCompacted = (summary: string) =>
      [
        { type: "system", subtype: "init", session_id: "sess-1" },
        { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } },
        { type: "user", isSynthetic: true, message: { role: "user", content: summary } },
        { type: "user", isReplay: true, message: { role: "user", content: "Compacted" } },
        {
          type: "result",
          subtype: "success",
          result: "",
          session_id: "sess-1",
          total_cost_usd: 0.02,
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n");
    const codexCompacted = [
      { id: 1, result: {} },
      { id: 2, result: { thread: { id: "thread-1" } } },
      { id: 3, result: {} },
      { id: 4, result: {} },
      { method: "item/completed", params: { item: { type: "contextCompaction" } } },
      { method: "turn/completed", params: { turn: { status: "completed" } } },
    ]
      .map((row) => JSON.stringify({ jsonrpc: "2.0", ...row }))
      .join("\n");
    const piCompacted = JSON.stringify({
      type: "response",
      command: "compact",
      success: true,
      data: { summary: "kept the path" },
    });
    const as = (harness: string, model: string): typeof activation => ({
      ...activation,
      execution: {
        harness,
        model,
        placement: "headless",
      },
    });
    const firstTurn: Record<string, string> = {
      claude: claudeOut("first"),
      codex: JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
      pi: JSON.stringify({ type: "session", id: "chosen" }),
    };

    test("claude resumes with /compact and its focus, and answers with the summary it wrote", async () => {
      const { run, calls } = stub([claudeOut("first"), claudeCompacted("the path is 14 m")]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({
        state: "completed",
        summary: "the path is 14 m",
        reportedCostsUsd: [0.02],
      });
      expect(calls[1]?.stdin).toBe("/compact Keep the path.");
      expect(calls[1]?.argv).toEqual(expect.arrayContaining(["--resume", "sess-1", "stream-json"]));
      // The workflow's instructions went with the first turn and are not repeated.
      expect(calls[1]?.stdin).not.toContain(activation.instructions);
    });

    test("claude that wrote no compaction fails it", async () => {
      const { run } = stub([claudeOut("first"), claudeOut("Unknown command")]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: "claude wrote no compaction: Unknown command",
      });
    });

    test("codex compacts on its app-server, the focus injected first, with stdin held open", async () => {
      const { run, calls } = stub([firstTurn.codex!, codexCompacted]);
      const session = await headless(run, {}, as("codex", "gpt-6-luna"));
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({ state: "completed", summary: "" });
      const call = calls[1] as ProcessInput;
      expect(call.argv.slice(0, 4)).toEqual(["codex", "app-server", "--listen", "stdio://"]);
      const requests = call
        .stdin!.trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests.map((request) => request.method)).toEqual([
        "initialize",
        "initialized",
        "thread/resume",
        "thread/inject_items",
        "thread/compact/start",
      ]);
      expect(requests[2].params).toMatchObject({ threadId: "thread-1", model: "gpt-6-luna" });
      expect(JSON.stringify(requests[3].params)).toContain("Keep the path.");
      expect(call.holdStdinUntil?.(JSON.stringify({ method: "turn/completed" }))).toBe(true);
      expect(call.holdStdinUntil?.(JSON.stringify({ id: 4, error: { message: "no" } }))).toBe(true);
      expect(call.holdStdinUntil?.(JSON.stringify({ method: "item/started" }))).toBe(false);
    });

    test("codex refusing the thread fails the compaction with its reason", async () => {
      const refused = JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        error: { message: "no such thread" },
      });
      const { run } = stub([firstTurn.codex!, refused]);
      const session = await headless(run, {}, as("codex", "gpt-6-luna"));
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: "codex refused: no such thread",
      });
    });

    test("pi compacts in rpc mode with the focus as its instructions, and answers its summary", async () => {
      const { run, calls } = stub([firstTurn.pi!, piCompacted]);
      const session = await headless(run, { newSessionId: () => "chosen" }, as("pi", "terra"));
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({
        state: "completed",
        summary: "kept the path",
      });
      const call = calls[1] as ProcessInput;
      expect(call.argv).toEqual(
        expect.arrayContaining(["--mode", "rpc", "--session-id", "chosen"]),
      );
      expect(JSON.parse(call.stdin!)).toEqual({
        type: "compact",
        customInstructions: "Keep the path.",
      });
    });

    test("pi with nothing to compact fails it, saying so", async () => {
      const tooSmall = JSON.stringify({
        type: "response",
        command: "compact",
        success: false,
        error: "Nothing to compact (session too small)",
      });
      const { run } = stub([firstTurn.pi!, tooSmall]);
      const session = await headless(run, {}, as("pi", "terra"));
      await (await session.start(turnSpec, firstBinding)).settled;
      const compact = await session.compact("c-1", "Keep the path.", activation.deadline);

      await expect(compact.settled).resolves.toMatchObject({
        state: "failed",
        detail: "pi did not compact: Nothing to compact (session too small)",
      });
    });

    test("cursor, which has no compaction, and a compaction before any turn run nothing", async () => {
      const { run, calls } = stub([JSON.stringify({ session_id: "c1", result: "ok" })]);
      const cursor = await headless(run, {}, as("cursor", "composer"));
      await (await cursor.start(turnSpec, firstBinding)).settled;
      await expect(
        (await cursor.compact("c-1", "Keep it.", activation.deadline)).settled,
      ).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringMatching(/^cursor has no compaction of its own: /),
      });

      const fresh = await headless(run);
      await expect(
        (await fresh.compact("c-1", "Keep it.", activation.deadline)).settled,
      ).resolves.toMatchObject({
        state: "failed",
        detail: "there is nothing to compact before the first turn",
      });
      expect(calls).toHaveLength(1);
    });
  });

  test("a first claude turn runs in the session it is told, named before it runs", async () => {
    const seen: string[] = [];
    let named: string[] = [];
    const { run, calls } = stub([claudeOut("first")]);
    const session = await headless(async (input) => {
      named = [...seen];
      return run(input);
    });
    const onSession = (id: string) => seen.push(id);
    await (await session.start({ ...turnSpec, onSession }, firstBinding)).settled;
    expect(calls[0]?.argv[calls[0].argv.indexOf("--session-id") + 1]).toBe("sess-1");
    expect(named).toEqual(["sess-1"]);
    expect(session.sessions?.()).toEqual(["sess-1"]);
  });

  test("a first claude turn that never ran, or was stopped before claude named it, leaves no session", async () => {
    for (const ended of [
      { stdout: "", stderr: "bad flag", exitCode: 2, timedOut: false },
      { stdout: "", stderr: "", exitCode: 143, timedOut: false, cancelled: true },
      { stdout: "", stderr: "", exitCode: 143, timedOut: true },
    ]) {
      const session = await headless(async () => ended);
      const turn = await session.start({ ...turnSpec, onSession: () => {} }, firstBinding);
      await turn.settled;
      expect(session.sessions?.()).toEqual([]);
    }
  });

  test("a first claude turn that ended is resumed under the id it was told, whatever its output names", async () => {
    for (const printed of [claudeOut("first", "printed"), "no session id in this output"]) {
      const { run, calls } = stub([printed, claudeOut("second")]);
      const session = await headless(run, { newSessionId: () => "told" });
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      await (await first.nudge(nudgeSpec)).settled;
      expect(calls[1]?.argv[calls[1].argv.indexOf("--resume") + 1]).toBe("told");
    }
  });

  test("a first claude turn stopped before it named its session is never launched again under its id", async () => {
    const calls: ProcessInput[] = [];
    const session = await headless(async (input) => {
      calls.push(input);
      return { stdout: "", stderr: "", exitCode: 143, timedOut: false, cancelled: true };
    });
    await (await session.start(turnSpec, firstBinding)).settled;
    const second = await session.start(
      { ...turnSpec, id: "turn-2" },
      { ...firstBinding, operationId: "op-2" },
    );
    await expect(second.settled).resolves.toMatchObject({
      state: "failed",
      detail: "claude produced no resumable native session reference",
    });
    expect(calls).toHaveLength(1);
  });

  test("a first codex turn names its session as its output streams, before it exits", async () => {
    const seen: string[] = [];
    let exited = false;
    const session = await headless(
      (input) =>
        runProcess({
          ...input,
          argv: [
            process.execPath,
            "-e",
            `console.log(JSON.stringify({ type: "thread.started", thread_id: "thread-9" })); await Bun.sleep(200);`,
          ],
        }).finally(() => {
          exited = true;
        }),
      {},
      {
        ...activation,
        cwd: tmpdir(),
        execution: { harness: "codex", model: "m", placement: "headless" },
      },
    );
    const named = Promise.withResolvers<boolean>();
    const onSession = (id: string) => {
      seen.push(id);
      named.resolve(exited);
    };
    const turn = await session.start({ ...turnSpec, onSession }, firstBinding);
    expect(await named.promise).toBe(false);
    await turn.settled;
    expect(seen).toEqual(["thread-9"]);
    expect(session.sessions?.()).toEqual(["thread-9"]);
  });

  test("the prompt rides on stdin, where no CLI reinterprets it", async () => {
    const { run, calls } = stub([claudeOut("done")]);
    const prompt = "count the e's in 'agent terminal'";
    const session = await headless(run);
    await (await session.start({ ...turnSpec, prompt }, firstBinding)).settled;

    expect(calls[0]?.stdin).toBe(`${activation.instructions}\n\n${prompt}`);
    expect(calls[0]?.argv).not.toContain(prompt);
  });

  test("the session id pi is given up front is the one its nudge resumes", async () => {
    const { run, calls } = stub(["{}", "{}"]);
    const session = await headless(
      run,
      { newSessionId: () => "chosen-id" },
      { ...activation, execution: { harness: "pi", model: "opus", placement: "headless" } },
    );
    const turn = await session.start(turnSpec, firstBinding);
    await turn.settled;
    await (await turn.nudge(nudgeSpec)).settled;

    expect(calls[0]?.argv[calls[0].argv.indexOf("--session-id") + 1]).toBe("chosen-id");
    expect(calls[1]?.argv[calls[1].argv.indexOf("--session-id") + 1]).toBe("chosen-id");
  });

  describe("effort and set", () => {
    const codexOut = (text: string) =>
      [
        JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
      ].join("\n");
    const cases = [
      {
        harness: "claude",
        out: claudeOut("ok"),
        flags: (model: string, effort: string) => ["--model", model, "--effort", effort],
      },
      {
        harness: "codex",
        out: codexOut("ok"),
        flags: (model: string, effort: string) => [
          "-c",
          `model_reasoning_effort="${effort}"`,
          "--model",
          model,
        ],
      },
      {
        harness: "pi",
        out: "{}",
        flags: (model: string, effort: string) => ["--model", model, "--thinking", effort],
      },
    ] as const;

    for (const { harness, out, flags } of cases) {
      test(`${harness} launches at its effort, and set switches the next resume's model and effort`, async () => {
        const { run, calls } = stub([out, out, out]);
        const session = await headless(
          run,
          {},
          {
            ...activation,
            execution: {
              harness,
              model: "first",
              effort: "low",
              placement: "headless",
            },
          },
        );
        await (await session.start(turnSpec, firstBinding)).settled;
        await session.set!({ model: "second", effort: "high" }, activation.deadline);
        await (
          await session.start(
            { ...turnSpec, id: "turn-2" },
            { ...firstBinding, operationId: "op-2" },
          )
        ).settled;
        const contains = (argv: readonly string[], part: readonly string[]) =>
          argv.some((_, at) => part.every((word, offset) => argv[at + offset] === word));

        expect(calls).toHaveLength(2);
        expect(contains(calls[0]!.argv, flags("first", "low"))).toBe(true);
        expect(contains(calls[1]!.argv, flags("second", "high"))).toBe(true);
        expect(calls[1]!.argv.join(" ")).not.toContain("first");
        // codex reads its prompt from stdin by the marker its plan ends with.
        if (harness === "codex") expect(calls.map((call) => call.argv.at(-1))).toEqual(["-", "-"]);
      });
    }

    test("an agent that names no effort is launched with no effort flag", async () => {
      const { run, calls } = stub([claudeOut("ok")]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      expect(calls[0]!.argv).not.toContain("--effort");
    });

    test("cursor switches its model on a resume, and has no effort to switch", async () => {
      const cursorOut = JSON.stringify({ session_id: "chat-1", result: "ok" });
      const { run, calls } = stub([cursorOut, cursorOut]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          execution: { harness: "cursor", model: "composer-2.5", placement: "headless" },
        },
      );
      await (await session.start(turnSpec, firstBinding)).settled;
      await session.set!({ model: "gpt-5.6-luna-high" }, activation.deadline);
      await (
        await session.start({ ...turnSpec, id: "turn-2" }, { ...firstBinding, operationId: "op-2" })
      ).settled;
      expect(calls[1]!.argv.slice(-2)).toEqual(["--model", "gpt-5.6-luna-high"]);
      expect(HARNESSES.cursor.effort).toBeUndefined();
    });
  });

  test("what the turn cost is carried out of the harness envelope", async () => {
    const { run } = stub([
      JSON.stringify({
        session_id: "s",
        result: "done",
        total_cost_usd: 0.042,
        usage: { input_tokens: 2, output_tokens: 7, cache_read_input_tokens: 900 },
      }),
    ]);
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    expect((await turn.settled).reportedCostsUsd).toEqual([0.042]);
  });

  describe("stopped while it is still preparing its launch", () => {
    // Codex on the host lists the operator's skills from disk before each launch.
    const codex: HarnessActivation = {
      ...activation,
      execution: { harness: "codex", model: "terra", placement: "headless" },
      skills: { names: [], directory: "/bundle/skills", ownHome: "/bundle/home", sandboxed: false },
    };
    const codexOut = `${JSON.stringify({ type: "thread.started", thread_id: "thread-1" })}\n`;

    test("a turn is not launched once its session has closed, and settles cancelled", async () => {
      const { run, calls } = stub([codexOut]);
      const session = await headless(run, {}, codex);
      const turn = await session.start(turnSpec, firstBinding);
      await session.close();
      expect(await turn.settled).toMatchObject({ state: "cancelled" });
      expect(calls).toHaveLength(0);
    });

    test("a released turn is cancelled, and the next one starts the session with its instructions", async () => {
      const { run, calls } = stub([codexOut]);
      const session = await headless(run, {}, codex);
      const turn = await session.start(turnSpec, firstBinding);
      expect(await turn.release("stop", activation.deadline)).toMatchObject({
        kind: "released",
        outcome: { state: "cancelled" },
      });
      expect(calls).toHaveLength(0);
      const next = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect(await next.settled).toMatchObject({ state: "completed" });
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0])).toContain(activation.instructions!);
    });

    test("a turn carrying a message is not launched either", async () => {
      const { run, calls } = stub([claudeOut("first"), claudeOut("second")]);
      const session = await headless(run);
      const first = await session.start(turnSpec, firstBinding);
      await first.settled;
      const delivered = await first.deliver({
        id: "turn-1:message:1",
        prompt: "Message from architect",
        deadline: activation.deadline,
        authored: {
          prompt: "review",
          messages: [{ kind: "message", from: "architect", text: "body", answers: true }],
        },
      });
      await session.close();
      expect(await delivered.settled).toMatchObject({ state: "cancelled" });
      expect(calls).toHaveLength(1);
    });

    test("a fork is not launched once its session has closed", async () => {
      const home = mkdtempSync(join(tmpdir(), "pi-fork-closed-"));
      try {
        mkdirSync(join(home, "sessions", "--repo--"), { recursive: true });
        const session = JSON.stringify({ type: "session", id: "chosen" });
        writeFileSync(join(home, "sessions", "--repo--", "2026_chosen.jsonl"), `${session}\n`);
        const { run, calls } = stub([session]);
        const agent = await headless(
          run,
          { newSessionId: () => "chosen" },
          {
            ...activation,
            home,
            execution: { harness: "pi", model: "terra", placement: "headless" },
          },
        );
        await (await agent.start(turnSpec, firstBinding)).settled;
        // pi's own session file is looked for before its fork is launched.
        const fork = agent.fork!(activation.deadline).catch((error: unknown) => error);
        await agent.close();
        expect(await fork).toEqual(new Error("the fork was cancelled"));
        expect(calls).toHaveLength(1);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  });

  describe("fork", () => {
    // What `claude -p --resume … --fork-session … ` printed for `/cost` (F7, F9).
    const forked = (sessionId: string, total = 0.123, turns = 0) =>
      JSON.stringify({
        session_id: sessionId,
        result: "",
        num_turns: turns,
        total_cost_usd: total,
      });

    test("claude forks with /cost into the id it is given, asking the model nothing", async () => {
      const { run, calls } = stub([claudeOut("first"), forked("fork-1")]);
      const ids = ["sess-1", "fork-1"];
      const session = await headless(run, { newSessionId: () => ids.shift()! });
      await (await session.start(turnSpec, firstBinding)).settled;
      const fork = await session.fork!(activation.deadline);

      expect(fork).toEqual({ harness: "claude", sessionRef: "fork-1", costTotal: 0.123 });
      expect(calls[1]?.stdin).toBe("/cost");
      expect(calls[1]?.argv).toEqual(
        expect.arrayContaining(["--resume", "sess-1", "--fork-session", "--session-id", "fork-1"]),
      );
      expect(calls[1]?.argv).toEqual(expect.arrayContaining(["--model", "opus"]));
    });

    test("codex forks a thread on its app-server, stdin held until the fork is answered", async () => {
      const codex = {
        ...activation,
        execution: { harness: "codex", model: "luna", placement: "headless" as const },
      };
      const answered = [
        { id: 1, result: {} },
        { id: 2, result: { thread: { id: "thread-2" } } },
      ]
        .map((row) => JSON.stringify({ jsonrpc: "2.0", ...row }))
        .join("\n");
      const { run, calls } = stub([
        JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
        answered,
      ]);
      const session = await headless(run, {}, codex);
      await (await session.start(turnSpec, firstBinding)).settled;

      const rollouts = codexForkHome();
      try {
        await expect(session.fork!(activation.deadline)).resolves.toEqual({
          harness: "codex",
          sessionRef: "thread-2",
        });
        // The fork keys its cache by its parent's session id (F5).
        expect(readFileSync(rollouts.fork, "utf8")).toContain(
          '"session_id":"thread-1","id":"thread-2"',
        );
      } finally {
        rollouts.restore();
      }
      const call = calls[1] as ProcessInput;
      expect(call.argv.slice(0, 2)).toEqual(["codex", "app-server"]);
      const fork = call.stdin!.split("\n").map((line) => line && JSON.parse(line))[2];
      expect(fork).toMatchObject({
        method: "thread/fork",
        params: { threadId: "thread-1", excludeTurns: true, model: "luna" },
      });
      expect(call.holdStdinUntil?.(JSON.stringify({ id: 2, result: {} }))).toBe(true);
    });

    test("pi forks turnless over rpc into a directory of its own, keeping its parent's id, and the fork resumes by its file", async () => {
      const home = mkdtempSync(join(tmpdir(), "pi-fork-"));
      const parent = join(home, "sessions", "--repo--", "2026-10-01T00-00-00-000Z_chosen.jsonl");
      mkdirSync(join(home, "sessions", "--repo--"), { recursive: true });
      writeFileSync(parent, `${JSON.stringify({ type: "session", id: "chosen" })}\n`);
      const operator = process.env.PI_CODING_AGENT_DIR;
      process.env.PI_CODING_AGENT_DIR = home;
      try {
        const forkFile = join(home, "sessions", "awf-forks", "fork-1", "2026_chosen.jsonl");
        const pi = {
          ...activation,
          execution: { harness: "pi", model: "terra", placement: "headless" as const },
        };
        const { run, calls } = stub([
          JSON.stringify({ type: "session", id: "chosen" }),
          JSON.stringify({
            type: "response",
            command: "get_state",
            success: true,
            data: { sessionFile: forkFile, sessionId: "chosen" },
          }),
        ]);
        const ids = ["chosen", "fork-1"];
        const session = await headless(run, { newSessionId: () => ids.shift()! }, pi);
        await (await session.start(turnSpec, firstBinding)).settled;
        const fork = await session.fork!(activation.deadline);
        expect(fork).toEqual({ harness: "pi", sessionRef: forkFile });
        const call = calls[1] as ProcessInput;
        expect(call.argv).toEqual(
          expect.arrayContaining([
            "--mode",
            "rpc",
            "--fork",
            parent,
            "--session-dir",
            join(home, "sessions", "awf-forks", "fork-1"),
            "--session-id",
            "chosen",
          ]),
        );
        expect(JSON.parse(call.stdin!)).toEqual({ type: "get_state" });

        // The fork prints its parent's id, and is still resumed by its own file.
        const continued = stub([
          JSON.stringify({ type: "session", id: "chosen" }),
          JSON.stringify({ type: "session", id: "chosen" }),
        ]);
        const child = await headless(continued.run, {}, { ...pi, continues: fork });
        const first = await child.start(turnSpec, firstBinding);
        await first.settled;
        await (await first.nudge(nudgeSpec)).settled;
        for (const turn of continued.calls) {
          expect(turn.argv).toEqual(expect.arrayContaining(["--session", forkFile]));
          expect(turn.argv).not.toContain("--session-id");
        }
      } finally {
        if (operator === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = operator;
        rmSync(home, { recursive: true, force: true });
      }
    });

    test("a fork that asked the model, or wrote no new session, fails", async () => {
      for (const [stdout, error] of [
        [forked("fork-1", 0.2, 1), "claude asked the model while forking"],
        [forked("sess-1"), "claude wrote no fork"],
      ] as const) {
        const { run } = stub([claudeOut("first"), stdout]);
        const ids = ["sess-1", "fork-1"];
        const session = await headless(run, { newSessionId: () => ids.shift()! });
        await (await session.start(turnSpec, firstBinding)).settled;
        await expect(session.fork!(activation.deadline)).rejects.toThrow(error);
      }
    });

    test("a continued fork resumes its copy with its own instructions, and reports from its parent's total", async () => {
      const { run, calls } = stub([
        JSON.stringify({ session_id: "fork-1", result: "ok", total_cost_usd: 0.13 }),
      ]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          instructions: "You write the tests.",
          continues: { harness: "claude", sessionRef: "fork-1", costTotal: 0.123 },
        },
      );
      const turn = await session.start(turnSpec, firstBinding);

      expect((await turn.settled).reportedCostsUsd).toEqual([0.007]);
      expect(calls[0]?.argv[calls[0].argv.indexOf("--resume") + 1]).toBe("fork-1");
      expect(calls[0]?.stdin).toBe(`You write the tests.\n\n${turnSpec.prompt}`);
      expect(session.sessions?.()).toEqual(["fork-1"]);
    });

    test("a fork that printed no total reports nothing for its first turn, never its parent's spend", async () => {
      const { run } = stub([
        JSON.stringify({ session_id: "fork-1", result: "ok", total_cost_usd: 0.13 }),
        JSON.stringify({ session_id: "fork-1", result: "ok", total_cost_usd: 0.15 }),
      ]);
      const session = await headless(
        run,
        {},
        { ...activation, continues: { harness: "claude", sessionRef: "fork-1" } },
      );
      const first = await session.start(turnSpec, firstBinding);
      expect((await first.settled).reportedCostsUsd).toEqual([]);
      const second = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect((await second.settled).reportedCostsUsd).toEqual([0.02]);
    });

    test("a fork compacted before its first turn still gives that turn its instructions", async () => {
      const compacted = [
        { type: "system", subtype: "compact_boundary" },
        { type: "user", isSynthetic: true, message: { role: "user", content: "kept" } },
        { type: "result", result: "", session_id: "fork-1" },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n");
      const { run, calls } = stub([compacted, claudeOut("ok", "fork-1")]);
      const session = await headless(
        run,
        {},
        {
          ...activation,
          instructions: "You write the tests.",
          continues: { harness: "claude", sessionRef: "fork-1" },
        },
      );
      await (await session.compact("c-1", "Keep it.", activation.deadline)).settled;
      await (await session.start(turnSpec, firstBinding)).settled;
      expect(calls[0]?.stdin).toBe("/compact Keep it.");
      expect(calls[1]?.stdin).toBe(`You write the tests.\n\n${turnSpec.prompt}`);
    });

    test("a sandboxed agent's session is copied out of its home, never through a link, and forked inside the new agent's", async () => {
      const occupant: Occupant = {
        launch: (root): SandboxedCommand => ({
          ...root,
          argv: ["inside", ...root.argv],
          group: true,
        }),
        async release() {},
      };
      const home = mkdtempSync(join(tmpdir(), "claude-home-"));
      const into = mkdtempSync(join(tmpdir(), "fork-copy-"));
      try {
        const project = join(home, "projects", "-repo");
        mkdirSync(join(project, "sess-1", "subagents"), { recursive: true });
        writeFileSync(join(project, "sess-1.jsonl"), "{}\n");
        writeFileSync(join(project, "sess-1", "subagents", "agent-a.jsonl"), "{}\n");
        const { run, calls } = stub([
          claudeOut("first"),
          forked("fork-1"),
          claudeOut("ok", "fork-1"),
        ]);
        const sandboxed = { ...activation, occupant, home };
        const session = await headless(run, {}, sandboxed);
        await (await session.start(turnSpec, firstBinding)).settled;
        await expect(session.fork!(activation.deadline)).rejects.toThrow(
          "a sandboxed agent's session is forked by copy",
        );
        const fork = await session.fork!(activation.deadline, { directory: into });
        expect(fork).toEqual({ harness: "claude", sessionRef: "sess-1", copied: true });
        expect(readFileSync(join(into, "projects", "-repo", "sess-1.jsonl"), "utf8")).toBe("{}\n");
        expect(
          readFileSync(
            join(into, "projects", "-repo", "sess-1", "subagents", "agent-a.jsonl"),
            "utf8",
          ),
        ).toBe("{}\n");
        expect(calls).toHaveLength(1);

        // The new agent forks the copy in its own home, inside, before its first turn.
        const child = await headless(
          run,
          { newSessionId: () => "fork-1" },
          {
            ...sandboxed,
            home: into,
            continues: fork,
          },
        );
        expect(calls[1]?.argv).toEqual(
          expect.arrayContaining(["inside", "--resume", "sess-1", "--fork-session"]),
        );
        await (await child.start(turnSpec, firstBinding)).settled;
        expect(calls[2]?.argv).toEqual(expect.arrayContaining(["--resume", "fork-1"]));

        rmSync(join(project, "sess-1", "subagents", "agent-a.jsonl"));
        symlinkSync("/etc/hosts", join(project, "sess-1", "subagents", "agent-a.jsonl"));
        await expect(
          session.fork!(activation.deadline, {
            directory: mkdtempSync(join(tmpdir(), "fork-copy-")),
          }),
        ).rejects.toThrow("is a link");
        rmSync(join(project, "sess-1", "subagents", "agent-a.jsonl"));
        linkSync(
          join(project, "sess-1.jsonl"),
          join(project, "sess-1", "subagents", "agent-a.jsonl"),
        );
        await expect(
          session.fork!(activation.deadline, {
            directory: mkdtempSync(join(tmpdir(), "fork-copy-")),
          }),
        ).rejects.toThrow("is not a file of its own");
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(into, { recursive: true, force: true });
      }
    });

    test("a copied fork whose activation passes its minute fails as a fork; one its deadline cuts, as that deadline", async () => {
      const timesOut: RunProcess = async (input) => {
        expect(input.timeoutMs).toBeLessThanOrEqual(60_000);
        return { stdout: "", stderr: "", exitCode: 1, timedOut: true };
      };
      const copied = { harness: "claude" as const, sessionRef: "sess-1", copied: true as const };
      const own = await headless(
        timesOut,
        {},
        {
          ...activation,
          deadline: { unixMilliseconds: Date.now() + 60 * 60_000 },
          continues: copied,
        },
      ).catch((error: unknown) => error);
      expect(own).toBeInstanceOf(ForkLimitError);
      expect(own).not.toBeInstanceOf(DeadlineExceededError);
      expect((own as ForkLimitError).limitMs).toBe(60_000);

      const deadline = { unixMilliseconds: Date.now() + 1_000 };
      const cut = await headless(
        timesOut,
        {},
        { ...activation, deadline, continues: copied },
      ).catch((error: unknown) => error);
      expect(cut).toBeInstanceOf(DeadlineExceededError);
      expect((cut as DeadlineExceededError).deadline.getTime()).toBe(deadline.unixMilliseconds);
    });

    test("a fork's resume that fails on its own keeps the fork, not the parent id it printed", async () => {
      const calls: ProcessInput[] = [];
      const run: RunProcess = async (input) => {
        calls.push(input as ProcessInput);
        return {
          stdout: JSON.stringify({ type: "session", id: "parent" }),
          stderr: "provider error",
          exitCode: calls.length === 1 ? 1 : 0,
          timedOut: false,
        };
      };
      const session = await headless(
        run,
        {},
        {
          ...activation,
          execution: { harness: "pi", model: "terra", placement: "headless" },
          continues: { harness: "pi", sessionRef: "/pi/sessions/awf-forks/u/fork.jsonl" },
        },
      );
      const first = await session.start(turnSpec, firstBinding);
      await expect(first.settled).resolves.toMatchObject({ state: "failed" });
      await (await first.nudge(nudgeSpec)).settled;
      expect(calls[1]?.argv).toEqual(
        expect.arrayContaining(["--session", "/pi/sessions/awf-forks/u/fork.jsonl"]),
      );
      expect(session.sessions?.()).toEqual(["/pi/sessions/awf-forks/u/fork.jsonl"]);
    });

    test("an agent is not forked before its first turn", async () => {
      const { run, calls } = stub([]);
      const session = await headless(run);
      await expect(session.fork!(activation.deadline)).rejects.toThrow(
        "an agent cannot be forked before its first turn",
      );
      expect(calls).toHaveLength(0);
    });

    test("cursor forks by copying its chat's directory under a new id, keeping its parent's agentId", async () => {
      // The config directory itself, not HOME: an XDG_CONFIG_HOME, as GitHub's runners set, moves it.
      const operator = process.env.CURSOR_CONFIG_DIR;
      const home = mkdtempSync(join(tmpdir(), "cursor-home-"));
      const workspace = join(home, "chats", "workspace");
      try {
        process.env.CURSOR_CONFIG_DIR = home;
        mkdirSync(join(workspace, "chat-1"), { recursive: true });
        const { run, calls } = stub([
          JSON.stringify({
            type: "result",
            result: "ok",
            session_id: "chat-1",
            request_id: "r-1",
            usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 30, cacheWriteTokens: 0 },
          }),
          "",
        ]);
        const ids = ["first", "fork-1"];
        const session = await headless(
          run,
          { newSessionId: () => ids.shift()! },
          {
            ...activation,
            execution: { harness: "cursor", model: "composer", placement: "headless" },
          },
        );
        await (await session.start(turnSpec, firstBinding)).settled;
        // cursor logs no usage; the turn's printed usage is kept beside its chat.
        expect(readFileSync(join(workspace, "chat-1", "awf-usage.jsonl"), "utf8")).toContain(
          '"key":"r-1"',
        );
        await expect(session.fork!(activation.deadline)).resolves.toEqual({
          harness: "cursor",
          sessionRef: "fork-1",
        });
        expect(calls[1]?.argv).toEqual([
          "cp",
          "-R",
          join(workspace, "chat-1"),
          join(workspace, "fork-1"),
        ]);
        await expect(
          HARNESSES.cursor.forkSession!("chat-2", "fork-2", { sessionHint: "x" }),
        ).rejects.toThrow("cursor has no chat chat-2 to fork");
        await expect(
          HARNESSES.cursor.forkSession!("../chat-1", "fork-2", { sessionHint: "x" }),
        ).rejects.toThrow("cursor has no chat ../chat-1 to fork");
      } finally {
        if (operator === undefined) delete process.env.CURSOR_CONFIG_DIR;
        else process.env.CURSOR_CONFIG_DIR = operator;
        rmSync(home, { recursive: true, force: true });
      }
    });

    test("a fork of another harness's session is refused", async () => {
      const { run } = stub([]);
      await expect(
        headless(run, {}, { ...activation, continues: { harness: "codex", sessionRef: "t-1" } }),
      ).rejects.toThrow("agent reviewer runs claude, not the codex it would continue");
    });
  });

  describe("claude prints its session's running total, and each turn reports what it added (F9)", () => {
    const priced = (total: number | undefined, result = "ok") =>
      JSON.stringify({
        session_id: "sess-1",
        result,
        ...(total === undefined ? {} : { total_cost_usd: total }),
      });
    const reported = async (turn: { settled: Promise<{ reportedCostsUsd: readonly number[] }> }) =>
      (await turn.settled).reportedCostsUsd;

    test("two turns, a nudge and a compaction each report the difference", async () => {
      const compacted = [
        { type: "system", subtype: "compact_boundary" },
        { type: "user", isSynthetic: true, message: { role: "user", content: "kept" } },
        { type: "result", result: "", session_id: "sess-1", total_cost_usd: 0.1017 },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n");
      const { run } = stub([priced(0.0753), priced(0.0871), priced(0.09), compacted]);
      const session = await headless(run);
      const first = await session.start(turnSpec, firstBinding);
      expect(await reported(first)).toEqual([0.0753]);
      const second = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect(await reported(second)).toEqual([0.0118]);
      expect(await reported(await second.nudge(nudgeSpec))).toEqual([0.0029]);
      const compact = await session.compact("c-1", "Keep it.", activation.deadline);
      expect(await reported(compact)).toEqual([0.0117]);
    });

    test("a turn that printed no total leaves its cost to the next one that does", async () => {
      const { run } = stub([priced(0.05), priced(undefined), priced(0.08)]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      const silent = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect(await reported(silent)).toEqual([]);
      const third = await session.start(
        { ...turnSpec, id: "turn-3" },
        { ...firstBinding, operationId: "op-3" },
      );
      expect(await reported(third)).toEqual([0.03]);
    });

    test("a resume that started a session of its own reports all it printed", async () => {
      const { run } = stub([
        priced(0.05),
        JSON.stringify({ session_id: "sess-2", result: "ok", total_cost_usd: 0.06 }),
      ]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      const second = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect(await reported(second)).toEqual([0.06]);
    });

    test("a total that drops reports the new total, never a negative", async () => {
      const { run } = stub([priced(0.05), priced(0.01)]);
      const session = await headless(run);
      await (await session.start(turnSpec, firstBinding)).settled;
      const second = await session.start(
        { ...turnSpec, id: "turn-2" },
        { ...firstBinding, operationId: "op-2" },
      );
      expect(await reported(second)).toEqual([0.01]);
    });
  });

  test("a pi turn reports every request it made, not only the last", async () => {
    const turnEnd = (total: number) =>
      JSON.stringify({ type: "turn_end", message: { usage: { cost: { total } } } });
    const { run } = stub([
      [JSON.stringify({ type: "session", id: "chosen" }), turnEnd(0.01), turnEnd(0.02)].join("\n"),
    ]);
    const session = await headless(
      run,
      {},
      { ...activation, execution: { harness: "pi", model: "terra", placement: "headless" } },
    );
    const turn = await session.start(turnSpec, firstBinding);
    expect((await turn.settled).reportedCostsUsd[0]).toBeCloseTo(0.03, 12);
  });

  test("a turn that reports no session is not resumed under an id the harness never saw", async () => {
    const { run, calls } = stub(["no session id anywhere in this output"]);
    // codex names its session only in its output; claude and pi are told theirs.
    const session = await headless(
      run,
      { newSessionId: () => "invented" },
      { ...activation, execution: { harness: "codex", model: "m", placement: "headless" } },
    );
    const turn = await session.start(turnSpec, firstBinding);
    await turn.settled;
    const nudge = await turn.nudge(nudgeSpec);

    await expect(nudge.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("no resumable native session reference"),
    });
    expect(calls).toHaveLength(1);
  });

  test("a cost the turn never printed stays absent rather than becoming zero", async () => {
    const { run } = stub(["a screen with no JSON on it"]);
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    expect((await turn.settled).reportedCostsUsd).toEqual([]);
  });

  test("a harness with no confirmed resume cannot be nudged, and says so", async () => {
    const { run, calls } = stub([JSON.stringify({ type: "thread.started", thread_id: "t-1" })]);
    const { resumeTurn } = HARNESSES.codex;
    delete HARNESSES.codex.resumeTurn;
    try {
      const session = await headless(
        run,
        {},
        {
          ...activation,
          execution: { harness: "codex", model: "gpt-5.6-sol", placement: "headless" },
        },
      );
      const turn = await session.start(turnSpec, firstBinding);
      await turn.settled;
      const nudge = await turn.nudge(nudgeSpec);

      await expect(nudge.settled).resolves.toMatchObject({
        state: "failed",
        detail: expect.stringContaining("no confirmed headless resume"),
      });
      expect(calls).toHaveLength(1);
    } finally {
      HARNESSES.codex.resumeTurn = resumeTurn;
    }
  });

  test("a nonzero exit fails the turn instead of passing off an empty answer", async () => {
    const run: RunProcess = async () => ({
      stdout: "",
      stderr: "credit balance too low",
      exitCode: 1,
      timedOut: false,
    });
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("credit balance too low"),
    });
  });

  test("a nonzero exit with nothing on stderr says what the harness printed last", async () => {
    const run: RunProcess = async () => ({
      stdout: '{"type":"turn.failed","error":{"message":"You\u2019ve hit your usage limit."}}\n',
      stderr: "",
      exitCode: 1,
      timedOut: false,
    });
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("usage limit"),
    });
  });

  test("a harness that cannot sign in fails the turn and says what to run, even on exit 0", async () => {
    const fixture = (name: string) =>
      readFileSync(join(import.meta.dir, "../harnesses/fixtures/login", name), "utf8");
    const run: RunProcess = async () => ({
      stdout: fixture("pi-refused.stdout"),
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });
    const session = await headless(
      run,
      {},
      { ...activation, execution: { harness: "pi", model: "terra", placement: "headless" } },
    );
    const turn = await session.start(turnSpec, firstBinding);

    await expect(turn.settled).resolves.toMatchObject({
      state: "failed",
      detail: expect.stringContaining("pi needs a login for openai-codex: run `pi`, then /login"),
      login: { harness: "pi", provider: "openai-codex", run: "run `pi`, then /login" },
    });
  });

  test("a turn stopped or out of time stays so, whatever its harness printed of a login", async () => {
    const stdout = readFileSync(
      join(import.meta.dir, "../harnesses/fixtures/login/pi-refused.stdout"),
      "utf8",
    );
    for (const [ended, state] of [
      [{ cancelled: true }, "cancelled"],
      [{ timedOut: true }, "timed-out"],
    ] as const) {
      const run: RunProcess = async () => ({
        stdout,
        stderr: "",
        exitCode: 0,
        timedOut: false,
        ...ended,
      });
      const session = await headless(
        run,
        {},
        { ...activation, execution: { harness: "pi", model: "terra", placement: "headless" } },
      );
      const turn = await session.start(turnSpec, firstBinding);
      const settled = await turn.settled;
      expect(settled.state).toBe(state);
      expect(settled.login).toBeUndefined();
    }
  });

  test("runs only headless agents", async () => {
    const run: RunProcess = async () => {
      throw new Error("nothing should launch");
    };
    const { placement: _placement, ...pane } = activation.execution;
    await expect(headless(run, {}, { ...activation, execution: pane })).rejects.toThrow(
      "adapter runs headless agents, not tui",
    );
  });

  test("reports lifecycle status and closes idempotently", async () => {
    let release!: () => void;
    const run: RunProcess = async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { stdout: claudeOut("done"), stderr: "", exitCode: 0, timedOut: false };
    };
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);
    expect(await session.status()).toEqual({ state: "working" });
    release();
    await turn.settled;
    expect(await session.status()).toEqual({ state: "idle" });
    await session.close();
    await session.close();
    expect(await session.status()).toEqual({ state: "missing" });
  });

  test("cancellation reaches the active child process", async () => {
    const run: RunProcess = async (input) =>
      new Promise((resolve) => {
        input.signal?.addEventListener(
          "abort",
          () =>
            resolve({
              stdout: "",
              stderr: "",
              exitCode: 137,
              timedOut: false,
              cancelled: true,
            }),
          { once: true },
        );
      });
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    await expect(turn.release("stop", activation.deadline)).resolves.toMatchObject({
      kind: "released",
    });
    await expect(turn.settled).resolves.toMatchObject({ state: "cancelled" });
  });

  /** Codex that is still writing its closing message when its answer is taken. */
  function finishingCodex() {
    const calls: ProcessInput[] = [];
    const finishers: Array<() => void> = [];
    const thread = JSON.stringify({ type: "thread.started", thread_id: "thread-1" });
    const run: RunProcess = async (input) => {
      calls.push(input);
      return new Promise((resolve) => {
        finishers.push(() => resolve({ stdout: thread, stderr: "", exitCode: 0, timedOut: false }));
        input.signal?.addEventListener("abort", () =>
          resolve({ stdout: thread, stderr: "", exitCode: 137, timedOut: false, cancelled: true }),
        );
      });
    };
    const codex = {
      ...activation,
      execution: { harness: "codex", model: "gpt-5.6-terra", placement: "headless" as const },
    };
    return { calls, finishers, run, codex };
  }

  test("an answered turn is left to finish, and the next operation waits for it and resumes", async () => {
    const { calls, finishers, run, codex } = finishingCodex();
    // The production path: the engine reaches the adapter through the single-session host.
    const host = await createSingleSessionHostFactory(createHeadlessAdapter({}, run)).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: activation.deadline,
    });
    const session = await host.openAgent(codex);
    const first = await session.start(turnSpec, firstBinding);

    const released = await first.release("result slot settled", activation.deadline, {
      answered: true,
    });
    expect(released.kind).toBe("finishing");
    expect(calls[0]?.signal?.aborted).toBe(false);

    let secondStarted = false;
    const second = session
      .start(
        { ...turnSpec, id: "turn-2", prompt: "and now?" },
        { ...firstBinding, operationId: "op-2" },
      )
      .then((turn) => {
        secondStarted = true;
        return turn;
      });
    await Bun.sleep(20);
    expect(secondStarted).toBe(false);
    finishers[0]!();
    await expect(first.settled).resolves.toMatchObject({ state: "completed" });
    await second;
    expect(calls[1]?.argv.slice(0, 4)).toEqual(["codex", "exec", "resume", "thread-1"]);
    expect(calls[1]?.stdin).toBe("and now?");
    await host.close();
    expect(calls[1]?.signal?.aborted).toBe(true);
  });

  test("a follow-up waits at most half its time for the answered turn, then stops it and resumes", async () => {
    const { calls, run, codex } = finishingCodex();
    const session = await headless(run, {}, codex);
    const first = await session.start(turnSpec, firstBinding);
    await first.release("result slot settled", activation.deadline, { answered: true });

    const began = Date.now();
    await session.start(
      { ...turnSpec, id: "turn-2", deadline: { unixMilliseconds: began + 200 } },
      { ...firstBinding, operationId: "op-2" },
    );
    const waited = Date.now() - began;
    expect(waited).toBeGreaterThanOrEqual(90);
    expect(waited).toBeLessThan(190);
    expect(calls[0]?.signal?.aborted).toBe(true);
    await expect(first.settled).resolves.toMatchObject({ state: "cancelled" });
    expect(calls[1]?.argv.slice(0, 4)).toEqual(["codex", "exec", "resume", "thread-1"]);
    await session.close();
  });

  test("an answered turn with no follow-up is stopped after its grace and leaves the agent idle", async () => {
    const { calls, run, codex } = finishingCodex();
    const session = await headless(run, { finishGraceMs: 30 }, codex);
    const first = await session.start(
      { ...turnSpec, deadline: { unixMilliseconds: Date.now() + 10 } },
      firstBinding,
    );
    await first.release("result slot settled", activation.deadline, { answered: true });
    await expect(session.status()).resolves.toEqual({ state: "working" });

    // Past its own operation's deadline too: its answer was taken in time, so this is no timeout.
    await expect(first.settled).resolves.toMatchObject({ state: "cancelled" });
    expect(calls[0]?.signal?.aborted).toBe(true);
    await expect(session.status()).resolves.toEqual({ state: "idle" });
    await session.close();
  });

  test("the host shows a follow-up working while it waits, and a closed agent missing", async () => {
    const { finishers, run, codex } = finishingCodex();
    const host = await createSingleSessionHostFactory(createHeadlessAdapter({}, run)).openRun({
      runId: "run-1",
      cwd: "/repo",
      deadline: activation.deadline,
    });
    const session = await host.openAgent(codex);
    const first = await session.start(turnSpec, firstBinding);
    await first.release("result slot settled", activation.deadline, { answered: true });
    const state = () => host.inspect().agents[0]?.state;

    const second = session.start(
      { ...turnSpec, id: "turn-2" },
      { ...firstBinding, operationId: "op-2" },
    );
    await Bun.sleep(20);
    expect(state()).toBe("working");
    await expect(session.status()).resolves.toEqual({ state: "working" });
    finishers[0]!();
    await first.settled;
    await second;
    expect(state()).toBe("working");

    const secondTurn = await second;
    await secondTurn.release("result slot settled", activation.deadline, { answered: true });
    await host.close();
    await secondTurn.settled;
    await Bun.sleep(0);
    expect(state()).toBe("missing");
  });

  test("a release that is not answered stops the turn at once", async () => {
    const { calls, run, codex } = finishingCodex();
    const session = await headless(run, {}, codex);
    const turn = await session.start(turnSpec, firstBinding);
    await expect(
      turn.release("operation deadline exceeded", activation.deadline),
    ).resolves.toMatchObject({ kind: "released", outcome: { state: "cancelled" } });
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  test("a session id pi was handed is not resumed when that turn failed to run", async () => {
    const calls: ProcessInput[] = [];
    const run: RunProcess = async (input) => {
      calls.push(input);
      return calls.length === 1
        ? { stdout: "", stderr: "pi: not found", exitCode: 127, timedOut: false }
        : { stdout: "{}", stderr: "", exitCode: 0, timedOut: false };
    };
    const session = await headless(
      run,
      { newSessionId: () => "hinted" },
      { ...activation, execution: { harness: "pi", model: "m", placement: "headless" } },
    );
    await (await session.start(turnSpec, firstBinding)).settled;
    const second = await session.start(
      { ...turnSpec, id: "turn-2" },
      { ...firstBinding, operationId: "op-2" },
    );
    await expect(second.settled).resolves.toMatchObject({
      state: "failed",
      detail: "pi produced no resumable native session reference",
    });
    expect(calls).toHaveLength(1);
  });

  test("a process stopped at the deadline is timed out, not an empty answer", async () => {
    const run: RunProcess = async () => ({
      stdout: "",
      stderr: "",
      exitCode: 137,
      timedOut: true,
    });
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);

    await expect(turn.settled).resolves.toMatchObject({
      state: "timed-out",
      detail: "timed out at operation deadline",
    });
  });

  test("close aborts and waits for the active child", async () => {
    let aborted = false;
    const running = Promise.withResolvers<void>();
    const run: RunProcess = async (input) =>
      new Promise((resolve) => {
        running.resolve();
        input.signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve({
              stdout: "",
              stderr: "",
              exitCode: 137,
              timedOut: false,
              cancelled: true,
            });
          },
          { once: true },
        );
      });
    const session = await headless(run);
    const turn = await session.start(turnSpec, firstBinding);
    await running.promise;

    await session.close();

    expect(aborted).toBe(true);
    await expect(turn.settled).resolves.toMatchObject({ state: "cancelled" });
    await expect(session.status()).resolves.toEqual({ state: "missing" });
  });
});
