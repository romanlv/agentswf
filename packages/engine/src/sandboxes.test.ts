import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentOpenSpec, JsonValue, WorkflowContext } from "@agentswf/contract/workflow";
import { DeadlineExceededError } from "@agentswf/contract/workflow";
import { createHeadlessRunHostFactory } from "@agentswf/harness";
import type {
  AgentRunHostFactory,
  AgentRuntimeConfig,
  HarnessActivation,
} from "@agentswf/harness/adapter";
import type { SandboxProviders } from "@agentswf/sandbox";
import {
  createFakeSandboxProvider,
  FAKE_OCCUPANT_ENV,
  FAKE_SANDBOX_ENV,
  type FakeSandboxEvent,
  type FakeSandboxOptions,
} from "@agentswf/sandbox/testing";
import { installSandboxes } from "./operator-runtime";
import { parseCommand } from "./run-command";
import { readRunLines } from "./run-lines";
import { listRuns } from "./run-state";
import { readEvents } from "./runs";
import { RunSandboxes } from "./sandboxes";
import { createTempRunDirs, future, runNew, startNew, workflowOf } from "./testing";
import { WorkflowCancelledError, WorkflowRunError } from "./workflow-runner";

// A codex that answers through the launcher its prompt names, as a real one would, and keeps what
// it was started with in its home. Asked to wait, it waits; asked to peek, it tries to read a file.
const FAKE_CODEX = `#!/bin/sh
day="$CODEX_HOME/sessions/2026/10/03"
if [ "$1" = "app-server" ]; then
  { printf 'argv:'; printf ' %s' "$@"; printf '\\n'; env; echo ---; } >> "$CODEX_HOME/turns.log"
  while IFS= read -r line; do
    case "$line" in *'"id":2'*)
      parent=$(printf '%s' "$line" | sed -n 's/.*"threadId":"\\([^"]*\\)".*/\\1/p')
      if [ -f "$day/rollout-2026-10-03T00-00-00-$parent.jsonl" ]; then
        printf '{"type":"session_meta","payload":{"session_id":"thread-2","id":"thread-2","forked_from_id":"%s","source":"exec"}}\\n' "$parent" > "$day/rollout-2026-10-03T00-00-01-thread-2.jsonl"
        echo '{"id":2,"result":{"thread":{"id":"thread-2"}}}'
      else
        echo '{"id":2,"error":{"message":"no such thread"}}'
      fi ;;
    esac
  done
  exit 0
fi
thread=thread-1
[ "$2" = "resume" ] && thread=$3
mkdir -p "$day"
[ "$thread" = thread-1 ] && printf '{"type":"session_meta","payload":{"session_id":"thread-1","id":"thread-1"}}\\n' >> "$day/rollout-2026-10-03T00-00-00-thread-1.jsonl"
prompt=$(cat)
{ printf 'argv:'; printf ' %s' "$@"; printf '\\n'; env; echo ---; } >> "$CODEX_HOME/turns.log"
case "$prompt" in *wait*) sleep 30 ;; esac
peek=$(printf '%s\n' "$prompt" | sed -n 's/^peek: //p')
[ -n "$peek" ] && { cat "$peek" >> "$CODEX_HOME/peeked.log" 2>&1 || echo denied >> "$CODEX_HOME/peeked.log"; }
case "$prompt" in *refresh*) printf '{"tokens":{"access_token":"refreshed"}}' > "$CODEX_HOME/auth.json" ;; esac
line=$(printf '%s\\n' "$prompt" | grep " result .* <<'WF_JSON'$" | head -1)
launcher=\${line%% result *}
rest=\${line#* result }
printf '"answered"' | "$launcher" result "\${rest%% *}" >/dev/null 2>&1
printf '{"type":"thread.started","thread_id":"%s"}\\n' "$thread"
echo '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'
`;

const runDirs = createTempRunDirs();
const root = realpathSync(mkdtempSync(join(tmpdir(), "wf-sandboxes-")));
const work = join(root, "work");
const saved = {
  PATH: process.env.PATH,
  CODEX_HOME: process.env.CODEX_HOME,
  CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
  CURSOR_API_KEY: process.env.CURSOR_API_KEY,
};

beforeAll(async () => {
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(join(root, "bin", "codex"), FAKE_CODEX);
  await chmod(join(root, "bin", "codex"), 0o755);
  await writeFile(join(root, "bin", "claude"), "#!/bin/sh\n");
  await chmod(join(root, "bin", "claude"), 0o755);
  await mkdir(join(root, "operator-codex"), { recursive: true });
  await writeFile(
    join(root, "operator-codex", "auth.json"),
    '{"tokens":{"access_token":"operator"}}',
  );
  await mkdir(join(work, "src"), { recursive: true });
  process.env.PATH = `${join(root, "bin")}:${saved.PATH}`;
  process.env.CODEX_HOME = join(root, "operator-codex");
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.CURSOR_API_KEY;
});

afterAll(async () => {
  process.env.PATH = saved.PATH;
  for (const name of ["CODEX_HOME", "CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY"] as const) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  runDirs.cleanup();
  await rm(root, { recursive: true, force: true });
});

const headless = { harness: "codex", model: "gpt-test", placement: "headless" } as const;

function setup(
  options: FakeSandboxOptions = {},
  host?: AgentRunHostFactory,
  /** The operator's sandbox for the whole run, as `awf run --sandbox` gives it. */
  runSpec?: unknown,
  /** In a box (`awf run --in`): the workflow's sandboxes are set aside. */
  setAside = false,
) {
  const fake = createFakeSandboxProvider(options);
  const providers: SandboxProviders = { installed: { srt: fake.provider } };
  const runtime: AgentRuntimeConfig = {
    aliases: {},
    host: host ?? createHeadlessRunHostFactory({}),
  };
  const logs: string[] = [];
  const runRoot = runDirs.tempRunDir();
  const run = <Result extends JsonValue>(body: (context: WorkflowContext) => Promise<Result>) =>
    runNew(workflowOf(body, { name: "sandboxes" }), null, {
      runRoot,
      runtime,
      deadline: future(),
      cwd: work,
      sandboxes: {
        providers,
        sandboxesDir: runDirs.tempRunDir(),
        skillsDir: runDirs.tempRunDir(),
        machineRoot: runDirs.tempRunDir(),
        ...(runSpec === undefined ? {} : { run: runSpec }),
        ...(setAside ? { setAside: true as const } : {}),
      },
      onLog: (message) => logs.push(message),
    });
  return { events: fake.events, run, providers, runtime, logs, runRoot };
}

const kinds = (events: FakeSandboxEvent[], sandbox?: string) =>
  events.filter((event) => !sandbox || event.sandbox === sandbox).map((event) => event.kind);

async function turnsOf(home: string): Promise<{ argv: string; env: string[] }[]> {
  const log = await readFile(join(home, "turns.log"), "utf8");
  return log
    .split("---\n")
    .filter(Boolean)
    .map((turn) => {
      const [argv = "", ...env] = turn.trim().split("\n");
      return { argv, env };
    });
}

describe("sandboxed agents", () => {
  /** A docker whose sandboxes take `openMs` to open, and longer than the run's own grace to remove. */
  function slowDocker(openMs = 0) {
    const { run, providers } = setup();
    const { provider } = createFakeSandboxProvider();
    const removed: string[] = [];
    const opening = Promise.withResolvers<void>();
    const docker: typeof provider = {
      ...provider,
      async open(spec, context) {
        opening.resolve();
        await Bun.sleep(openMs);
        const opened = await provider.open(spec, context);
        return {
          ...opened,
          async close() {
            await Bun.sleep(6_000);
            await opened.close();
            removed.push(spec.key);
          },
        };
      },
    };
    Object.assign(providers.installed, { docker });
    return { run, removed, opening: opening.promise };
  }

  test("a finished run whose docker sandbox takes seconds to remove still succeeds", async () => {
    const { run, removed } = slowDocker();
    const { value } = await run(async (context) => {
      await context.sandboxes.open({ key: "box", docker: {} });
      return "done";
    });
    expect(value).toBe("done");
    expect(removed).toEqual(["box"]);
  }, 12_000);

  test("a run that fails while a docker sandbox is opening waits for its removal", async () => {
    const { run, removed, opening } = slowDocker(1_000);
    const failure = await run(async (context) => {
      void context.sandboxes.open({ key: "box", docker: {} }).catch(() => undefined);
      await opening;
      throw new Error("boom");
    }).catch((error: unknown) => error);
    expect(String((failure as Error).cause)).toContain("boom");
    expect(String((failure as Error).cause)).not.toContain("cleanup failed");
    expect(removed).toEqual(["box"]);
  }, 14_000);

  test("two share a sandbox and one has its own; every turn runs inside and is reaped", async () => {
    const { events, run, runRoot } = setup();
    process.env.AWF_ENGINE_ONLY = "leaked";
    let result: Awaited<ReturnType<typeof run>>;
    try {
      result = await run(async (context) => {
        const box = await context.sandboxes.open({ key: "shared", srt: {}, write: ["src"] });
        const coder = await context.agents.open({ key: "coder", runtime: headless, sandbox: box });
        const tester = await context.agents.open({
          key: "tester",
          runtime: headless,
          sandbox: box,
        });
        const reviewer = await context.agents.open({
          key: "reviewer",
          runtime: headless,
          sandbox: { srt: {} },
        });
        const answers: JsonValue[] = [];
        for (const agent of [coder, tester, reviewer, coder]) {
          const { outcome } = await agent.run({ prompt: "go", nudge: false });
          answers.push(outcome.kind === "answered" ? outcome.value : outcome.kind);
        }
        return answers;
      });
    } finally {
      delete process.env.AWF_ENGINE_ONLY;
    }
    expect(result.value).toEqual(["answered", "answered", "answered", "answered"]);

    const [shared, own] = result.sandboxes!;
    // Taken first: bun's `toMatchObject` writes its matchers into the object it checks.
    const homes = [...shared!.agents, ...own!.agents].map((agent) => agent.home);
    const coderHome = homes[0]!;
    expect(shared).toMatchObject({
      callPath: [],
      key: "shared",
      provider: "srt",
      spec: { cwd: work, read: [], write: [join(work, "src")], network: [] },
      domains: ["*.chatgpt.com", "auth.openai.com", "chatgpt.com"],
      agents: [
        { callPath: [], agent: "coder", home: expect.stringContaining(shared!.directory) },
        { callPath: [], agent: "tester", home: expect.stringContaining(shared!.directory) },
      ],
    });
    expect(own).toMatchObject({ key: "agent:reviewer", agents: [{ agent: "reviewer" }] });
    // The run's event log says where each agent's native files are: its sandbox's home.
    const [logged] = await listRuns(runRoot);
    const opened = (await readEvents(logged!.dir)).flatMap((line) =>
      line.kind === "agent-opened" ? [[line.agent, line.home]] : [],
    );
    expect(opened).toEqual([
      ["coder", homes[0]],
      ["tester", homes[1]],
      ["reviewer", homes[2]],
    ]);
    // Each session line says where its session lives, as `awf open` reopens it (story 042).
    const { latest } = (await readRunLines(logged!.dir)).view.sessions;
    expect(latest.coder).toMatchObject({
      home: homes[0],
      sandbox: { provider: "srt", spec: shared!.spec, directory: shared!.directory },
    });
    expect(latest.reviewer?.sandbox?.directory).toBe(own!.directory);

    // Each process carried its own agent's marker and home, and nothing else of the engine's.
    for (const [home, sandbox, count] of [
      [homes[0]!, "shared", 2],
      [homes[1]!, "shared", 1],
      [homes[2]!, "agent:reviewer", 1],
    ] as const) {
      const turns = await turnsOf(home);
      expect(turns).toHaveLength(count);
      for (const turn of turns) {
        expect(turn.env).toContain(`${FAKE_OCCUPANT_ENV}=${home}`);
        expect(turn.env).toContain(`${FAKE_SANDBOX_ENV}=${sandbox}`);
        expect(turn.env).toContain(`CODEX_HOME=${home}`);
        expect(turn.env.some((line) => line.startsWith("AWF_ENGINE_ONLY="))).toBe(false);
        expect(turn.argv).toContain('-c web_search="disabled"');
      }
    }
    expect((await turnsOf(coderHome))[1]!.argv).toContain("exec resume thread-1");
    // The home holds its copy of the credential, private to it.
    expect(await readFile(join(coderHome, "auth.json"), "utf8")).toBe(
      '{"tokens":{"access_token":"operator"}}',
    );

    // Every launch reaped; release after the sessions closed; sandboxes closed after their agents.
    expect(kinds(events).filter((kind) => kind === "launch")).toHaveLength(4);
    expect(kinds(events).filter((kind) => kind === "reap")).toHaveLength(4);
    for (const key of ["shared", "agent:reviewer"]) {
      const sequence = kinds(events, key);
      expect(sequence.at(-1)).toBe("close");
      expect(sequence.lastIndexOf("release")).toBeGreaterThan(sequence.lastIndexOf("reap"));
    }
  });

  test("a fork of a sandboxed agent opens in its private sandbox, its parent's session copied into its own home and forked there", async () => {
    const { run } = setup();
    const result = await run(async (context) => {
      const worker = await context.agents.open({
        key: "worker",
        runtime: headless,
        sandbox: { srt: {} },
      });
      await worker.run({ prompt: "go", nudge: false });
      const tests = await worker.fork({ key: "tests" });
      const { outcome } = await tests.run({ prompt: "go", nudge: false });
      return outcome.kind;
    });
    expect(result.value).toBe("answered");
    const [own] = result.sandboxes!;
    expect(own?.agents.map((agent) => agent.agent)).toEqual(["worker", "tests"]);
    const [workerHome, testsHome] = own!.agents.map((agent) => agent.home);
    const rollouts = async (home: string) =>
      (await readdir(join(home!, "sessions", "2026", "10", "03"))).sort();
    // Nothing was added to the parent's home, whose every session is read as its.
    expect(await rollouts(workerHome!)).toEqual(["rollout-2026-10-03T00-00-00-thread-1.jsonl"]);
    expect(await rollouts(testsHome!)).toEqual([
      "rollout-2026-10-03T00-00-00-thread-1.jsonl",
      "rollout-2026-10-03T00-00-01-thread-2.jsonl",
    ]);
    // The fork reads its parent's cache under its parent's session id (F5).
    const fork = join(testsHome!, "sessions/2026/10/03/rollout-2026-10-03T00-00-01-thread-2.jsonl");
    expect(await readFile(fork, "utf8")).toContain('"session_id":"thread-1","id":"thread-2"');
    const turns = await turnsOf(testsHome!);
    expect(turns.map((turn) => turn.argv.split(" ").slice(1, 3).join(" "))).toEqual([
      "app-server --listen",
      "exec resume",
    ]);
    expect(turns[0]!.env).toContain(`${FAKE_OCCUPANT_ENV}=${testsHome}`);
    expect(turns[1]!.argv).toContain("exec resume thread-2");
  });

  test("a TUI agent reaches its host with the sandbox's terminal", async () => {
    const opened: { occupant?: HarnessActivation["occupant"] }[] = [];
    const host: AgentRunHostFactory = {
      openRun: async () => ({
        openAgent: async (request) => {
          opened.push({ occupant: request.occupant });
          throw new Error("seen");
        },
        inspect: () => ({ state: "running", agents: [] }),
        close: async () => undefined,
      }),
    };
    const { run, logs } = setup(
      {
        panes: {
          prelude: "exec confined",
          ready: "box% ",
          herdr: {
            key: "box",
            run: () => ({ argv: [], timeoutMs: 1, group: true }),
            watch: ["watch-box"],
          },
        },
        record: { toolchain: ["/opt"] },
      },
      host,
    );
    await run(async (context) => {
      await open(context, {
        runtime: { harness: "codex", model: "m" },
        sandbox: { srt: {} },
      }).catch(() => undefined);
      return null;
    });
    const terminal = await opened[0]?.occupant?.pane?.();
    expect(terminal).toMatchObject({ prelude: "exec confined", ready: "box% ", harness: "codex" });
    await opened[0]?.occupant?.pane?.();
    // Said to the operator at a sandbox's first pane.
    expect(logs.filter((line) => line.includes("watch its panes with watch-box"))).toHaveLength(1);
  });

  test("a run with no sandbox records none, and its agents run as before", async () => {
    const { run } = setup();
    const result = await run(async (context) => {
      const agent = await context.agents.open({ key: "plain", runtime: headless });
      return (await agent.run({ prompt: "go", nudge: false })).outcome.kind;
    });
    expect(result.value).toBe("answered");
    expect(result.sandboxes).toBeUndefined();
  });

  test.each<[string, (context: WorkflowContext) => Promise<unknown>, string]>([
    [
      "two environments",
      (c) => c.sandboxes.open({ key: "b", srt: {}, docker: {} } as never),
      "one environment",
    ],
    [
      "an unknown field",
      (c) => c.sandboxes.open({ key: "b", srt: {}, mounts: [] } as never),
      "unknown",
    ],
    [
      "a bad domain",
      (c) => c.sandboxes.open({ key: "b", srt: {}, network: ["x.org:80"] }),
      "domain",
    ],
    ["~ re-allowed", (c) => c.sandboxes.open({ key: "b", srt: {}, read: ["~"] }), "would expose ~"],
    ["the agent: namespace", (c) => c.sandboxes.open({ key: "agent:x", srt: {} }), "agent: names"],
    ["no provider", (c) => c.sandboxes.open({ key: "b" } as never), "names its provider"],
    ["an uninstalled provider", (c) => c.sandboxes.open({ key: "b", docker: {} }), "not installed"],
    [
      "a key already open",
      async (c) => {
        await c.sandboxes.open({ key: "b", srt: {} });
        await c.sandboxes.open({ key: "b", srt: {} });
      },
      "already open",
    ],
    [
      "a look-alike ref",
      (c) => open(c, { sandbox: { key: "b", provider: "srt" } as never }),
      "not a sandbox this run opened",
    ],
    [
      "an open spec inline",
      (c) => open(c, { sandbox: { key: "b" } as never }),
      "inline sandbox cannot name key",
    ],
    [
      "an agent outside the sandbox's reach",
      async (c) =>
        open(c, { cwd: root, sandbox: await c.sandboxes.open({ key: "b", srt: {}, cwd: work }) }),
      "outside sandbox b's reach",
    ],
    [
      "a pane",
      (c) => open(c, { runtime: { harness: "codex", model: "m" }, sandbox: { srt: {} } }),
      "hosts no panes",
    ],
    [
      "a gitdir the sandbox did not resolve when it opened",
      async (c) => {
        const late = join(root, "late-repo");
        await mkdir(late, { recursive: true });
        const box = await c.sandboxes.open({ key: "b", srt: {}, read: [late] });
        await mkdir(join(late, ".git"), { recursive: true });
        try {
          return await open(c, { cwd: late, sandbox: box });
        } finally {
          await rm(late, { recursive: true, force: true });
        }
      },
      "late-repo/.git is outside sandbox b's reach",
    ],
    [
      "a claude without its setup token",
      (c) =>
        open(c, {
          runtime: { harness: "claude", model: "m", placement: "headless" },
          sandbox: { srt: {} },
        }),
      "a sandboxed claude needs CLAUDE_CODE_OAUTH_TOKEN",
    ],
    ["an empty path", (c) => open(c, { sandbox: { srt: {}, read: [""] } }), "non-empty path"],
    [
      "a missing path",
      (c) => open(c, { sandbox: { srt: {}, read: ["nowhere"] } }),
      "does not exist",
    ],
    [
      "the run root",
      (c) => open(c, { sandbox: { srt: {}, read: [dirname(c.cwd)] } }),
      "would expose",
    ],
    [
      "a cursor without its API key",
      (c) =>
        open(c, {
          runtime: { harness: "cursor", model: "m", placement: "headless" },
          sandbox: { srt: {} },
        }),
      "a sandboxed cursor needs CURSOR_API_KEY",
    ],
  ])("refuses %s before anything opens for an agent", async (_name, body, reason) => {
    const { events, run } = setup();
    const failure = await run(body as never).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkflowRunError);
    expect(String((failure as Error).message)).toContain(reason);
    expect(kinds(events)).not.toContain("admit");
    expect(kinds(events)).not.toContain("launch");
  });

  test("an agent that fails to open has its private sandbox closed at once, and recorded", async () => {
    const refusing = setup({ refuseAdmit: () => "the image lacks codex" });
    const refusal = await refusing.run(async (context) => {
      const failed = await open(context, { sandbox: { srt: {} } }).then(
        () => "opened",
        (error: Error) => error.message,
      );
      // Closed before the run ends, so nothing of it waits for the run's cleanup.
      return [failed, kinds(refusing.events, "agent:agent")];
    });
    expect(refusal.value).toEqual(["the image lacks codex", ["open", "close"]]);
    expect(refusal.sandboxes).toMatchObject([{ key: "agent:agent", agents: [] }]);

    // A host that refuses the agent after admission: released, then closed; its home recorded.
    const host: AgentRunHostFactory = {
      openRun: async () => ({
        openAgent: () => Promise.reject(new Error("host refused")),
        inspect: () => ({ state: "running", agents: [] }),
        close: async () => undefined,
      }),
    };
    const refused = setup({}, host);
    const result = await refused.run(async (context) => {
      const failed = await open(context, { sandbox: { srt: {} } }).then(
        () => "opened",
        (error: Error) => error.message,
      );
      // Reopened the same way, it gives its own failure rather than a conflict.
      const again = await open(context, { sandbox: { srt: {} } }).then(
        () => "opened",
        (error: Error) => error.message,
      );
      return [failed, again, kinds(refused.events, "agent:agent")];
    });
    expect(result.value).toEqual([
      "host refused",
      "host refused",
      ["open", "admit", "release", "close"],
    ]);
    expect(result.sandboxes).toMatchObject([{ key: "agent:agent", agents: [{ agent: "agent" }] }]);
  });

  test("a reap that fails is logged, and the turn's answer stands", async () => {
    const { run, logs } = setup({ failReap: "the box is gone" });
    const result = await run(async (context) => {
      const agent = await open(context, { sandbox: { srt: {} } });
      return (await agent.run({ prompt: "go", nudge: false })).outcome.kind;
    });
    expect(result.value).toBe("answered");
    expect(logs).toContain(
      "sandbox agent:agent: agent: a turn's leftovers may still run: the box is gone",
    );
  });

  test("a refreshed credential is written back to the operator after the turn", async () => {
    const { run } = setup();
    await run(async (context) => {
      const agent = await open(context, { sandbox: { srt: {} } });
      await agent.run({ prompt: "refresh and answer", nudge: false });
      return null;
    });
    expect(await readFile(join(root, "operator-codex", "auth.json"), "utf8")).toBe(
      '{"tokens":{"access_token":"refreshed"}}',
    );
    await writeFile(
      join(root, "operator-codex", "auth.json"),
      '{"tokens":{"access_token":"operator"}}',
    );
  });

  test("a cancelled run releases its agents and closes their sandboxes, leaving nothing", async () => {
    const { events, providers, runtime } = setup();
    const handle = await startNew(
      workflowOf(async (context) => {
        const agent = await open(context, { sandbox: { srt: {} } });
        await agent.run({ prompt: "wait for it", nudge: false });
        return null;
      }),
      null,
      {
        runRoot: runDirs.tempRunDir(),
        runtime,
        deadline: future(),
        cwd: work,
        sandboxes: {
          providers,
          sandboxesDir: runDirs.tempRunDir(),
          skillsDir: runDirs.tempRunDir(),
          machineRoot: runDirs.tempRunDir(),
        },
      },
    );
    for (let tries = 0; tries < 100 && !kinds(events).includes("launch"); tries++) {
      await Bun.sleep(50);
    }
    await handle.stop("operator stop");
    // The killed turn was reaped before its agent was released and its sandbox closed.
    expect(kinds(events, "agent:agent")).toEqual([
      "open",
      "admit",
      "launch",
      "reap",
      "release",
      "close",
    ]);
    const left = Bun.spawnSync(["pgrep", "-f", "sleep 30"]).stdout.toString().trim();
    // Nothing of this test's: a `sleep 30` elsewhere on the machine would not carry our home.
    for (const pid of left.split("\n").filter(Boolean)) {
      const environment = Bun.spawnSync([
        "ps",
        "-E",
        "-p",
        pid,
        "-o",
        "command=",
      ]).stdout.toString();
      expect(environment).not.toContain(FAKE_SANDBOX_ENV);
    }
  });

  test("a reopened agent keeps its sandbox, and naming another is a conflict", async () => {
    const { run } = setup();
    const result = await run(async (context) => {
      const box = await context.sandboxes.open({ key: "one", srt: {} });
      const other = await context.sandboxes.open({ key: "two", srt: {} });
      await open(context, { key: "shared", sandbox: box });
      await open(context, { key: "private", sandbox: { srt: {}, write: ["src"] } });
      const tries = [
        open(context, { key: "shared", sandbox: box }),
        open(context, { key: "shared" }),
        open(context, { key: "shared", sandbox: other }),
        open(context, { key: "shared", sandbox: { srt: {} } }),
        open(context, { key: "private", sandbox: { srt: {}, write: ["src"] } }),
        open(context, { key: "private", sandbox: { srt: {}, write: ["."] } }),
        open(context, { key: "private", sandbox: box }),
      ];
      return (await Promise.allSettled(tries)).map((tried) =>
        tried.status === "fulfilled" ? "same" : (tried.reason as Error).message,
      );
    });
    const conflict = (key: string) => `agent ${key} is already open with different sandbox`;
    expect(result.value).toEqual([
      "same",
      "same",
      conflict("shared"),
      conflict("shared"),
      "same",
      conflict("private"),
      conflict("private"),
    ]);
  });

  test("an agent's door is a launcher and bundle of its own, by real paths", async () => {
    const { run, events } = setup();
    const result = await run(async (context) => {
      await open(context, { sandbox: { srt: {} } });
      return null;
    });
    const home = result.sandboxes![0]!.agents[0]!.home;
    // The home is the agent's alone, and nothing but its seed and defaults are in it before a turn.
    expect((await readdir(home)).sort()).toEqual(["auth.json", "config.toml"]);
    const admitted = events.find((event) => event.kind === "admit");
    const door = admitted?.kind === "admit" ? admitted.door : undefined;
    expect(door).toBeDefined();
    // Under the control plane's root by its real path; the directory itself went with the run.
    for (const path of [door!.endpoint, door!.launcher, door!.bundle]) {
      expect(path.startsWith(`${realpathSync("/tmp")}/awf-`)).toBe(true);
    }
    expect(dirname(door!.bundle)).toBe(dirname(door!.launcher));
    expect(door!.reads).toEqual([realpathSync(process.execPath), door!.bundle]);
    expect(door!.boxScript).toBe(
      `#!/bin/sh\nexec 'bun' '--no-env-file' '${door!.bundle}' --at '${door!.endpoint}' --as '${door!.launcher}' --session "\${CODEX_SESSION_ID:-}" "$@"\n`,
    );
  });
});

function open(
  context: WorkflowContext,
  spec: Partial<AgentOpenSpec>,
): ReturnType<WorkflowContext["agents"]["open"]> {
  return context.agents.open({ key: "agent", runtime: headless, ...spec });
}

// The real provider, with nothing but a fake harness: the door crosses srt, and srt denies what it
// should. Skipped without srt. Installed at load, before `beforeAll` moves `CODEX_HOME`, so its
// pure check guards the operator's real harness state; the test's is under a denied temp anyway.
const installed = await installSandboxes(process.env);

describe("the operator's sandbox for the whole run", () => {
  test("every agent runs in it, at the run's cwd, without the workflow asking", async () => {
    const { events, run, runRoot } = setup({}, undefined, { srt: {}, read: [join(work, "src")] });
    const result = await run(async (context) => {
      const answers: string[] = [];
      for (const key of ["reviewer", "verifier"]) {
        const agent = await context.agents.open({ key, runtime: headless });
        answers.push((await agent.run({ prompt: "go", nudge: false })).outcome.kind);
      }
      return answers;
    });
    expect(result.value).toEqual(["answered", "answered"]);
    expect(result.sandboxes).toHaveLength(1);
    expect(result.sandboxes![0]).toMatchObject({
      key: "run",
      spec: { cwd: work, read: [join(work, "src")], write: [], network: [] },
      agents: [{ agent: "reviewer" }, { agent: "verifier" }],
    });
    expect(kinds(events, "run").filter((kind) => kind === "open")).toHaveLength(1);
    expect(kinds(events, "run").at(-1)).toBe("close");
    // The log has it as it opened, before any agent and so any harness's domains.
    const logged = await readEvents(join(runRoot, "sandboxes", result.runId));
    const {
      kind: _kind,
      version: _version,
      attempt: _attempt,
      at: _at,
      ...opened
    } = logged.find((line) => line.kind === "sandbox-opened") as Record<string, unknown>;
    const [recorded] = result.sandboxes!;
    expect(opened).toEqual({ ...recorded!, agents: [], domains: recorded!.spec.network });
    // With the agents' openings, the log says what the record does.
    const admitted = logged.flatMap((line) => (line.kind === "agent-opened" ? [line] : []));
    expect(admitted.map(({ home, sandbox }) => [home, sandbox])).toEqual(
      recorded!.agents.map(({ home }) => [home, "run"]),
    );
    const domains = new Set([
      ...(recorded!.spec.network ?? []),
      ...admitted.flatMap((line) => line.domains ?? []),
    ]);
    expect([...domains].sort()).toEqual(recorded!.domains);
    expect(recorded!.domains.length).toBeGreaterThan(0);
  });

  test.each<[string, (context: WorkflowContext) => Promise<unknown>]>([
    ["a sandbox of its own", (c) => c.sandboxes.open({ key: "wide", srt: {}, read: [root] })],
    ["an agent's inline sandbox", (c) => open(c, { sandbox: { srt: {}, read: [root] } })],
  ])("refuses the workflow %s", async (_name, body) => {
    const { events, run } = setup({}, undefined, { srt: {} });
    const failure = await run(body as never).catch((error: unknown) => error);
    expect(String((failure as Error).message)).toContain("a workflow cannot open its own");
    expect(kinds(events)).not.toContain("admit");
  });

  test("a spec that can't open fails the run before the workflow starts", async () => {
    const { events, run } = setup({}, undefined, { srt: {}, read: ["nowhere"] });
    let started = false;
    const failure = await run(async () => {
      started = true;
      return null;
    }).catch((error: unknown) => error);
    // Not a WorkflowRunError: the run never started, so it leaves no record.
    expect(failure).not.toBeInstanceOf(WorkflowRunError);
    expect(String((failure as Error).message)).toContain("the run's sandbox did not open");
    expect(String((failure as Error).message)).toContain("does not exist");
    expect(started).toBe(false);
    expect(kinds(events)).not.toContain("open");
  });

  test.each([
    ["cancelled", WorkflowCancelledError],
    ["timed out", DeadlineExceededError],
  ] as const)("a run stopped while it opens is %s, not failed", async (how, stopped) => {
    const { provider } = createFakeSandboxProvider();
    const opening = Promise.withResolvers<void>();
    // Slow, as a docker pull is; the seam passes no signal, so the run waits for it to end.
    const finish = Promise.withResolvers<never>();
    const slow = {
      ...provider,
      open: () => {
        opening.resolve();
        return finish.promise;
      },
    };
    const controller = new AbortController();
    const failure = runNew(
      workflowOf(async () => null),
      null,
      {
        runRoot: runDirs.tempRunDir(),
        runtime: { aliases: {}, host: createHeadlessRunHostFactory({}) },
        deadline: how === "timed out" ? future(50) : future(),
        cwd: work,
        signal: controller.signal,
        sandboxes: {
          providers: { installed: { srt: slow } },
          sandboxesDir: runDirs.tempRunDir(),
          skillsDir: runDirs.tempRunDir(),
          machineRoot: runDirs.tempRunDir(),
          run: { srt: {} },
        },
      },
    ).catch((error: unknown) => error);
    await opening.promise;
    if (how === "cancelled") controller.abort();
    else await Bun.sleep(80);
    finish.reject(new Error("pull ended"));
    expect(await failure).toBeInstanceOf(stopped);
  });

  test("agents opened at once share it, opened once", async () => {
    const { events, run } = setup({}, undefined, { srt: {} });
    const result = await run(async (context) => {
      const agents = await Promise.all(
        ["a", "b", "c"].map((key) => context.agents.open({ key, runtime: headless })),
      );
      return agents.length;
    });
    expect(result.value).toBe(3);
    expect(kinds(events, "run").filter((kind) => kind === "open")).toHaveLength(1);
    expect(result.sandboxes!.map((sandbox) => sandbox.agents.length)).toEqual([3]);
  });
});

describe.skipIf(!installed.installed.srt)("a sandboxed agent under srt", () => {
  test("answers through its door from inside, and cannot read ~", async () => {
    const canary = join(realpathSync(homedir()), `.awf-engine-canary-${crypto.randomUUID()}`);
    await writeFile(canary, "canary-in-home");
    try {
      const result = await runNew(
        workflowOf(async (context) => {
          const agent = await open(context, { sandbox: { srt: {} } });
          const { outcome } = await agent.run({ prompt: `peek: ${canary}`, nudge: false });
          return outcome.kind === "answered" ? outcome.value : outcome.kind;
        }),
        null,
        {
          runRoot: runDirs.tempRunDir(),
          runtime: {
            aliases: {},
            host: createHeadlessRunHostFactory({}),
          },
          deadline: future(),
          cwd: work,
          sandboxes: {
            providers: installed,
            sandboxesDir: runDirs.tempRunDir(),
            skillsDir: runDirs.tempRunDir(),
            machineRoot: runDirs.tempRunDir(),
          },
        },
      );
      expect(result.value).toBe("answered");
      const [sandbox] = result.sandboxes!;
      expect(sandbox).toMatchObject({
        provider: "srt",
        provided: { toolchain: expect.any(Array) },
      });
      const home = sandbox!.agents[0]!.home;
      expect(await readFile(join(home, "peeked.log"), "utf8")).not.toContain("canary-in-home");
      const [turn] = await turnsOf(home);
      expect(turn!.env).toContain(`CODEX_HOME=${home}`);
      expect(turn!.env.some((line) => line.startsWith("HTTPS_PROXY="))).toBe(true);
    } finally {
      await rm(canary, { force: true });
    }
  }, 60_000);
});

describe("a run in a box: the workflow's sandboxes set aside", () => {
  test("nothing opens: a sandbox of its own, a ref and an inline spec all run as host agents", async () => {
    const { events, run } = setup({}, undefined, undefined, true);
    const result = await run(async (context) => {
      const wide = await context.sandboxes.open({ key: "wide", srt: {}, read: [root] });
      const inRef = await open(context, { key: "a", sandbox: wide });
      const inline = await open(context, { key: "b", sandbox: { srt: {}, read: [root] } });
      return [inRef, inline].length;
    });
    expect(result.value).toBe(2);
    expect(kinds(events)).toEqual([]);
    expect(result.sandboxes ?? []).toEqual([]);
  });

  test("a spec is checked as if it opened: a key used twice, a spec naming no provider", async () => {
    const boxed = () => setup({}, undefined, undefined, true).run;
    await expect(
      boxed()(async (context) => {
        await context.sandboxes.open({ key: "box", srt: {} });
        await context.sandboxes.open({ key: "box", srt: {} });
        return 0;
      }),
    ).rejects.toThrow("sandbox box is already open");
    await expect(
      boxed()(async (context) => {
        await context.sandboxes.open({ key: "box", read: [root] } as never);
        return 0;
      }),
    ).rejects.toThrow("a sandbox spec names its provider");
  });

  test("a spec's values are checked as if it opened: a bad network domain, a field not a list", async () => {
    const boxed = () => setup({}, undefined, undefined, true).run;
    await expect(
      boxed()(async (context) => {
        await context.sandboxes.open({ key: "box", srt: {}, network: ["https://x.example"] });
        return 0;
      }),
    ).rejects.toThrow('not a sandbox domain: "https://x.example"');
    await expect(
      boxed()(async (context) => {
        await context.sandboxes.open({ key: "box", srt: {}, read: "src" as never });
        return 0;
      }),
    ).rejects.toThrow("sandbox read must be a list");
  });

  test("an agent's inline spec is checked as if it opened", async () => {
    await expect(
      setup({}, undefined, undefined, true).run(async (context) => {
        await open(context, { key: "a", sandbox: { srt: {}, network: ["not a domain"] } });
        return 0;
      }),
    ).rejects.toThrow("domain");
  });

  test("an agent's sandbox is refused as an unboxed run refuses it", async () => {
    const boxed = (sandbox: unknown) =>
      setup({}, undefined, undefined, true).run(async (context) => {
        await open(context, { key: "a", sandbox: sandbox as never });
        return 0;
      });
    await expect(boxed("srt")).rejects.toThrow(
      "an agent's sandbox is a ref from sandboxes.open or an inline spec",
    );
    await expect(boxed({ key: "wide", provider: "srt" })).rejects.toThrow(
      "not a sandbox this run opened",
    );
    await expect(boxed({ key: "wide", srt: {} })).rejects.toThrow(
      "an agent's inline sandbox cannot name key",
    );
  });

  test("--in goes with neither --sandbox nor --here, and names a provider or a file", async () => {
    await writeFile(join(work, "s.json"), JSON.stringify({ srt: {} }));
    await writeFile(join(work, "box.json"), JSON.stringify({ srt: {}, write: ["."] }));
    const parse = (argv: string[]) => () => parseCommand(["run", ...argv], work);
    expect(parse(["w.ts", "--in", "srt", "--sandbox", "s.json"])).toThrow(
      "--in and --sandbox do not go together",
    );
    expect(parse(["w.ts", "--in", "srt", "--here"])).toThrow("leave out --here");
    expect(parse(["w.ts", "--in", "srt", "--in", "srt"])).toThrow("--in given twice");
    expect(parse(["w.ts", "--in"])).toThrow("--in needs a box");
    expect(parse(["w.ts", "--boxed"])).toThrow("unknown option: --boxed");
    expect(parseCommand(["run", "w.ts", "--in", "srt"], work).in).toEqual({ srt: {} });
    expect(parseCommand(["run", "w.ts", "--in", "box.json"], work).in).toEqual({
      srt: {},
      write: ["."],
    });
    expect(parseCommand(["run", "w.ts", "--in", "srt"], work).boxed).toBeUndefined();
  });
});

describe("a run's sandboxes, opening as the run ends", () => {
  function gated() {
    const fake = createFakeSandboxProvider();
    let land: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      land = resolve;
    });
    const provider = {
      ...fake.provider,
      open: async (...args: Parameters<typeof fake.provider.open>) => {
        await gate;
        return fake.provider.open(...args);
      },
    };
    const sandboxes = new RunSandboxes({
      sandboxes: {
        providers: { installed: { srt: provider } },
        sandboxesDir: runDirs.tempRunDir(),
        skillsDir: runDirs.tempRunDir(),
        machineRoot: runDirs.tempRunDir(),
      },
      runRoot: runDirs.tempRunDir(),
      cwd: work,
      deadline: future(),
      locks: new Map(),
      log: () => undefined,
    });
    return { sandboxes, events: fake.events, land };
  }

  test("close waits for a sandbox still opening, closes it and records it", async () => {
    const { sandboxes, events, land } = gated();
    const opening = sandboxes.open({ key: "slow", srt: {} });
    const closing = sandboxes.close();
    land();
    await expect(opening).rejects.toThrow("the run's sandboxes are closed");
    expect(await closing).toEqual([]);
    expect(kinds(events)).toEqual(["open", "close"]);
    expect(sandboxes.records().map((record) => record.key)).toEqual(["slow"]);
  });

  test("a reopened agent is compared with its private sandbox while it still opens", async () => {
    const { sandboxes, land } = gated();
    const first = { write: ["."], srt: {} };
    const seating = sandboxes.seat({ key: "a", sandbox: first, cwd: work, execution: headless });
    const same = sandboxes.same("a", first, { srt: {} }, work);
    land();
    await seating;
    expect(await same).toBe(false);
    expect(await sandboxes.same("a", first, { write: ["."], srt: {} }, work)).toBe(true);
    await sandboxes.close();
  });
});
