import { afterAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OUTPUT_RECORD_VERSION } from "../packages/contract/src/records";
import { WIRE_VERSION } from "../packages/contract/src/wire";
import { DeadlineExceededError } from "../packages/contract/src/workflow/timing";
import { PUBLISHED_PRICES } from "../packages/engine/src/accounting/prices";
import { summarizeRun } from "../packages/engine/src/accounting/summary";
import { decideEnding, runOutcome } from "../packages/engine/src/attempt-ending";
import { COMMANDS, type CommandName, index } from "../packages/engine/src/commands";
import { WorkflowCancelledError } from "../packages/engine/src/deadlines";
import { createFakeDecisionProvider } from "../packages/engine/src/decisions/fake";
import { runOperatorCli } from "../packages/engine/src/operator-cli";
import { parseCommand } from "../packages/engine/src/run-command";
import { readRunLines } from "../packages/engine/src/run-lines";
import { processStart, readEvents } from "../packages/engine/src/runs";
import { WorkflowStopped } from "../packages/engine/src/stopped";
import { claimLines, createTempRunDirs, exchange, submit } from "../packages/engine/src/testing";
import { WorkflowRunError } from "../packages/engine/src/workflow-runner";
import type { AgentRuntimeConfig, AgentSessionAdapter } from "../packages/harness/src/adapter";
import type { RunProcess } from "../packages/harness/src/command";
import { createSingleSessionHostFactory } from "../packages/harness/src/single-session-host";
import { createFakeAdapter } from "../packages/harness/src/testing/fake";
import type { SessionAccounting } from "../packages/harness/src/usage/accounting";
import { createFakeSandboxProvider } from "../packages/sandbox/src/testing/fake";
import { RUNTIMES } from "./workflows/quick-check/workflow";

const ROOT = join(import.meta.dir, "..");
const CLI = join(ROOT, "packages/engine/src/operator-cli.ts");
const runDirs = createTempRunDirs();
afterAll(() => runDirs.cleanup());
/** awf keeps sandboxes and caller marks under `~/.awf`: never the operator's, from a test. */
const HOME = runDirs.tempRunDir();
const cli = (...[argv, environment]: Parameters<typeof runOperatorCli>) =>
  runOperatorCli(argv, { home: HOME, ...environment });

describe("awf", () => {
  test("--version prints the engine's version and, from a clone, its commit", async () => {
    const output: string[] = [];
    const { version } = JSON.parse(
      readFileSync(join(ROOT, "packages/engine/package.json"), "utf8"),
    );
    const commit = Bun.spawnSync(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"]);

    const exitCode = await cli(["--version"], { stdout: (text) => output.push(text) });

    expect(exitCode).toBe(0);
    expect(output).toEqual([`awf ${version} (${commit.stdout.toString().trim()})`]);
  });

  test("refuses a Bun older than engines.bun, naming both versions", async () => {
    const errors: string[] = [];

    const exitCode = await cli(["--version"], {
      bunVersion: "1.1.0",
      stderr: (text) => errors.push(text),
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain("awf needs Bun >=1.4.0, and this is Bun 1.1.0");
  });
});

describe("awf help", () => {
  const said = async (...argv: string[]) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await cli(argv, {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });
    return { exitCode, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  };
  const names = COMMANDS.flatMap((entry) => Object.keys(entry.commands)) as CommandName[];

  test("awf, -h, --help, help, help help and help -h print the index", async () => {
    for (const argv of [[], ["-h"], ["--help"], ["help"], ["help", "help"], ["help", "-h"]]) {
      expect(await said(...argv)).toEqual({ exitCode: 0, stdout: index(), stderr: "" });
    }
    for (const name of names) expect(index()).toMatch(new RegExp(`^  ${name} `, "m"));
  });

  test("help {command} prints what {command} -h prints", async () => {
    for (const name of names) {
      const asked = await said("help", name);
      expect(asked.exitCode).toBe(0);
      expect(asked.stdout).toMatch(new RegExp(`^(usage: | +)awf ${name} `, "m"));
      expect(await said(name, "-h")).toEqual(asked);
      expect(await said("-h", name)).toEqual(asked);
    }
  });

  test("every command takes -h or --help anywhere before --, and only there", async () => {
    for (const name of names) {
      const asked = await said("help", name);
      expect(await said(name, "a", "--unknown", "-h")).toEqual(asked);
      expect(await said(name, "a", "--help", "b")).toEqual(asked);
      expect(await said(name, "a", "--", "-h")).not.toEqual(asked);
    }
  });

  test("awf run -h is run's usage alone, before -- only", async () => {
    const help = await said("run", "-h");
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toStartWith("usage: awf run");
    expect(await said("run", "x.ts", "-h")).toEqual(help);
    expect(await said("run", "x.ts", "--help")).toEqual(help);
    expect(parseCommand(["run", "x.ts", "--", "-h"], ROOT)).toMatchObject({
      workflowFile: "x.ts",
      workflowArgs: ["-h"],
    });
    for (const [timeout, milliseconds] of [
      ["1d", 86_400_000],
      ["1.5h", 5_400_000],
      ["90s", 90_000],
    ] as const)
      expect(parseCommand(["run", "--timeout", timeout, "x.ts"], ROOT)).toMatchObject({
        timeout,
        timeoutMilliseconds: milliseconds,
      });
    for (const timeout of ["0s", "2w", "-1h", "0ms"])
      expect(() => parseCommand(["run", "--timeout", timeout, "x.ts"], ROOT)).toThrow(
        "--timeout is a positive duration",
      );
    const ms = await said("run", "--timeout", "500ms", "x.ts");
    expect(ms.exitCode).toBe(2);
    expect(ms.stderr).toStartWith(
      "awf: --timeout is a duration, a decimal and s, m, h or d: give 0.5s, not 500ms",
    );
    const refused = await said("run", "--bogus");
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toStartWith("awf: unknown option: --bogus");
    expect(refused.stderr).toContain(help.stdout);
    expect(refused.stderr).not.toMatch(/awf (init|test|runs|logs|inbox|allowance) /);
  });

  test("a mistyped command is one line naming the closest, and awf -h", async () => {
    const refused = async (...argv: string[]) => {
      const out = await said(...argv);
      expect(out.exitCode).toBe(2);
      expect(out.stdout).toBe("");
      expect(out.stderr.split("\n")).toHaveLength(1);
      return out.stderr;
    };
    const lists = "awf -h lists the commands";
    expect(await refused("inbx")).toBe(`awf: no command "inbx"; did you mean inbox? ${lists}`);
    expect(await refused("help", "inbx")).toBe(await refused("inbx"));
    expect(await refused("ru")).toBe(`awf: no command "ru"; did you mean run or runs? ${lists}`);
    expect(await refused("zzzz")).toBe(`awf: no command "zzzz"; ${lists}`);
    expect(await refused("-x")).toBe(`awf: no command "-x"; ${lists}`);
    expect(await refused("constructor")).toBe(`awf: no command "constructor"; ${lists}`);
    expect(await refused("review.ts")).toBe(
      'awf: no command "review.ts"; did you mean: awf run review.ts',
    );
    expect(await refused("my review.ts")).toBe(
      "awf: no command \"my review.ts\"; did you mean: awf run 'my review.ts'",
    );
    expect(await refused("help", "inbox", "extra")).toContain(lists);
    expect(await refused("--version", "x")).toContain(lists);
  });

  test("help reference is every command's usage lines once, and none of their prose", async () => {
    const { exitCode, stdout } = await said("help", "reference");
    expect(exitCode).toBe(0);
    for (const { commands, help } of COMMANDS) {
      const [usage, prose] = help.split("\n\n");
      expect(usage).toStartWith("usage: awf ");
      expect(prose).toBeDefined();
      const indented = usage!
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n");
      expect(stdout.split(indented)).toHaveLength(2);
      const after = help
        .slice(usage!.length)
        .split("\n")
        .filter((line) => line.trim() !== "");
      for (const line of after) expect(stdout).not.toContain(line);
      for (const [name, summary] of Object.entries(commands)) {
        expect(stdout).toMatch(new RegExp(`^  ${name} +${summary}$`, "m"));
      }
    }
    expect(stdout).toEndWith("awf <command> -h for what each does, and its exit codes");
    expect(names).not.toContain("reference");
    expect(names).not.toContain("help");
  });
});

describe("awf run", () => {
  test("loads review-loop and runs both ordered reviews through the engine", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: (context) => ({
        sessionRef: `s-${context.activation.key}`,
        act: async () => {
          const lens = context.activation.key.endsWith("correctness")
            ? "correctness"
            : "maintainability";
          await submit(context.binding!, {
            lens,
            summary: `${lens} complete`,
            findings:
              lens === "correctness"
                ? [{ severity: "blocking", summary: "broken", evidence: "line 1" }]
                : [],
          });
        },
      }),
    });
    const output: string[] = [];
    const errors: string[] = [];
    let cleaned = 0;
    const runRoot = runDirs.tempRunDir();
    const startedAt = Date.now();

    const exitCode = await cli(
      [
        "run",
        "--timeout",
        "12m",
        "--run-root",
        runRoot,
        "tests/workflows/minimum-review/review-loop.ts",
        "--",
        "packages/engine/src",
      ],
      {
        cwd: ROOT,
        now: () => startedAt,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async (timeoutMilliseconds) => {
          expect(timeoutMilliseconds).toBe(12 * 60_000);
          return {
            config: runtime(adapter, spentFromFiles()),
            cleanup: async () => {
              cleaned += 1;
            },
          };
        },
      },
    );

    expect(exitCode).toBe(0);
    // Sonnet 5 at $2/$0.20/$10 and gpt-6.2-sol at $2/$0.10/$10 per million: $0.0088 + $0.0079.
    // Parallel turns may arrive in either order; the result below remains lens-ordered.
    // Not a terminal: it names the run first, for the agent that started it.
    expect(errors.shift()).toMatch(
      /^awf: review-loop\/(\S+) started · watch: awf logs review-loop\/\1 --run-root \S+$/,
    );
    // Lines and cost rows of the two parallel turns, in either order.
    const either = (from: number, to: number) => errors.slice(from, to).sort();
    expect([
      errors[0],
      ...either(1, 3),
      ...errors.slice(3, 6),
      ...either(6, 8),
      ...errors.slice(8),
    ]).toEqual([
      "[0:00] ▶ Minimum review (2)",
      "[0:00] ✓ reviewer-correctness · 0s",
      "[0:00] ✓ reviewer-maintainability · 0s",
      "[0:00] ✓ Minimum review done 2/2 in 0s",
      "",
      expect.stringMatching(
        /^✓ completed · review-loop \d{8}-\d{4}-[0-9a-f]{4} · 2 agents · \d+s · 21k tokens · ~\$0\.02 at list prices · subscription$/,
      ),
      // No stages, and each key a group of its own: it has no colon.
      expect.stringMatching(/^ {2}reviewer-correctness {6}1 agent · \d+s · ~\$0\.01$/),
      expect.stringMatching(/^ {2}reviewer-maintainability {2}1 agent · \d+s · ~\$0\.01$/),
      expect.stringMatching(/^ {2}records {2}.+\/review-loop\/\d{8}-\d{4}-[0-9a-f]{4}$/),
    ]);
    expect(cleaned).toBe(1);
    expect(adapter.turns).toHaveLength(2);
    expect(adapter.turns.every((turn) => turn.prompt.includes("packages/engine/src"))).toBe(true);
    expect(adapter.activations.map((activation) => activation.execution.model).sort()).toEqual([
      "gpt-6.2-sol",
      "sonnet",
    ]);
    expect(
      adapter.activations.every(
        (activation) => activation.deadline.unixMilliseconds === startedAt + 12 * 60_000,
      ),
    ).toBe(true);
    const result = JSON.parse(output.join("\n")) as {
      version: number;
      workflow: { name: string; file: string };
      value: { reviews: Array<{ lens: string }>; blockingFindingCount: number };
      artifacts: string;
    };
    expect(result.version).toBe(OUTPUT_RECORD_VERSION);
    expect(result).toMatchObject({ outcome: "completed" });
    expect(result.workflow).toEqual({
      name: "review-loop",
      file: join(ROOT, "tests/workflows/minimum-review/review-loop.ts"),
    });
    expect(result.value.reviews.map((review) => review.lens)).toEqual([
      "correctness",
      "maintainability",
    ]);
    expect(result.value.blockingFindingCount).toBe(1);
    expect(result.artifacts.startsWith(runRoot)).toBe(true);
    expect(existsSync(join(result.artifacts, "ops"))).toBe(true);
    const saved = JSON.parse(readFileSync(join(result.artifacts, "out.json"), "utf8"));
    expect(saved.ref).toBe(`review-loop/${saved.runId}`);
    expect(saved.accounting).toMatchObject({
      basis: "list prices 2026-12-22",
      billing: "subscription",
      totals: { agents: 2, known: 2, priced: 2 },
      byModel: [{ model: "claude-sonnet-5" }, { model: "gpt-6.2-sol" }],
    });
    expect(saved.accounting.totals.estimate).toBeCloseTo(0.0167, 10);
    expect(saved.usage.map((usage: { spend: unknown[] }) => usage.spend.length)).toEqual([1, 1]);
  });

  test("quick-check asks each runtime named, and headless ones a follow-up in the same session", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["codex", "pi"],
      script: (context) => ({
        sessionRef: `s-${context.activation.key}`,
        act: async () => {
          const followUp = context.prompt.includes("Add 9");
          const pi = context.activation.execution.harness === "pi";
          await submit(context.binding!, { answer: followUp ? 400 : pi ? 391 : 390 });
        },
      }),
    });
    const output: string[] = [];
    const errors: string[] = [];

    const exitCode = await cli(
      [
        "run",
        "--run-root",
        runDirs.tempRunDir(),
        "tests/workflows/quick-check/workflow.ts",
        "--",
        "codex",
        "pi",
      ],
      {
        cwd: ROOT,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: runtime(adapter, spentFromFiles()),
          cleanup: async () => undefined,
        }),
      },
    );

    expect(exitCode).toBe(0);
    expect(adapter.activations.map((activation) => activation.execution)).toEqual([
      RUNTIMES.codex,
      RUNTIMES.pi,
    ]);
    expect(output.join("\n").split("\n").slice(0, 2)).toEqual([
      "codex: wrong (390), then right (400)",
      "pi: right (391), then right (400)",
    ]);
    const accounting = errors.filter(
      (line) => line !== "" && !line.startsWith("[") && !/^awf: \S+ started · /.test(line),
    );
    expect(accounting[0]).toMatch(
      /^✓ completed · quick-check \S+ · 2 agents · \d+s · .* · subscription/,
    );
    expect(
      accounting
        .slice(1, 3)
        .map((line) => line.trim().split(" ")[0])
        .sort(),
    ).toEqual(["check-codex", "check-pi"]);
    expect(accounting[3]).toStartWith("  records  ");
  });

  test("says once where its TUI agents are, as the first opens", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["pi"],
      givesSkills: true,
      script: (context) => ({
        act: async () => {
          await submit(context.binding!, { answer: context.prompt.includes("Add 9") ? 400 : 391 });
        },
      }),
    });
    const errors: string[] = [];
    const exitCode = await cli(
      [
        "run",
        "--run-root",
        runDirs.tempRunDir(),
        "tests/workflows/quick-check/workflow.ts",
        "--",
        "pi-tui",
      ],
      {
        cwd: ROOT,
        environment: { HERDR_ENV: "1" },
        stdout: () => undefined,
        stderr: (text) => errors.push(text),
        installRuntime: async (_timeout, options) => {
          const config = runtime(adapter);
          return {
            config: {
              ...config,
              host: {
                ...config.host,
                async openRun(spec) {
                  // As the operator runtime does when the first TUI agent's session is ready.
                  options.onRunSession?.({ name: "awf", started: true, closed: [], unclaimed: [] });
                  return config.host.openRun(spec);
                },
              },
            },
            cleanup: async () => undefined,
          };
        },
      },
    );
    expect(exitCode).toBe(0);
    const said = errors.filter((line) => /^(agents|started) /.test(line));
    expect(said).toEqual([
      "started herdr session awf, headless; stop it with herdr session stop awf",
      expect.stringMatching(
        /^agents {3}herdr session awf · workspace "awf quick-check \S+ #1" · HERDR_DISABLE_SOUND=1 herdr session attach awf from a terminal outside Herdr$/,
      ),
    ]);
  });

  test("quick-check refuses a runtime it does not know", async () => {
    const errors: string[] = [];
    const exitCode = await cli(["run", "tests/workflows/quick-check/workflow.ts", "--", "aider"], {
      cwd: ROOT,
      stderr: (text) => errors.push(text),
      installRuntime: emptyRuntime,
    });
    expect(exitCode).toBe(2);
    expect(errors.join("\n")).toContain(
      "unknown runtime aider; expected codex, pi, pi-tui, claude, claude-headless, cursor, cursor-tui",
    );
  });

  test("a sandbox's own Herdr is watched unless --no-watch", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "nothing.js");
    await Bun.write(workflow, executableModule("return null;", "return null;"));
    const asked: boolean[] = [];
    for (const flags of [[], ["--no-watch"]]) {
      const exitCode = await cli(["run", "--run-root", runDirs.tempRunDir(), ...flags, workflow], {
        cwd: root,
        stdout: () => undefined,
        stderr: () => undefined,
        installRuntime: async (_timeout, options) => {
          asked.push(options.watchSandboxes);
          return emptyRuntime();
        },
      });
      expect(exitCode).toBe(0);
    }
    expect(asked).toEqual([true, false]);
  });

  test("the sandboxes example refuses an argument it does not know", async () => {
    const errors: string[] = [];
    const exitCode = await cli(["run", "examples/sandboxes/workflow.ts", "--", "firejail"], {
      cwd: ROOT,
      stderr: (text) => errors.push(text),
      installRuntime: emptyRuntime,
    });
    expect(exitCode).toBe(2);
    expect(errors.join("\n")).toContain("this workflow takes no arguments, not firejail");
  });

  test("fails when an operator alias drifts from the workflow's required model", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: () => ({}),
    });
    const configured = runtime(adapter);
    configured.aliases.claude!.model = "opus";
    const output: string[] = [];
    const errors: string[] = [];

    const exitCode = await cli(
      ["run", "--run-root", runDirs.tempRunDir(), "tests/workflows/minimum-review/review-loop.ts"],
      {
        cwd: ROOT,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({ config: configured, cleanup: async () => undefined }),
      },
    );

    expect(exitCode).toBe(1);
    expect(output).toEqual([]);
    expect(errors.join("\n")).toContain("runtime alias claude does not satisfy required model");
  });

  test("reports every unusable invocation without installing a runtime", async () => {
    const root = runDirs.tempRunDir();
    const malformed = join(root, "malformed.ts");
    await Bun.write(malformed, "export default { meta: { name: 'not enough' } };\n");
    const nonJsonArguments = join(root, "invalid-arguments.js");
    const notSpec = join(root, "not-spec.json");
    await Bun.write(notSpec, "[]");
    const withCwd = join(root, "with-cwd.json");
    await Bun.write(withCwd, JSON.stringify({ cwd: "/", srt: {} }));
    const withKey = join(root, "with-key.json");
    await Bun.write(withKey, JSON.stringify({ key: "box", srt: {} }));
    const spec = join(root, "spec.json");
    await Bun.write(spec, JSON.stringify({ srt: {} }));
    await Bun.write(nonJsonArguments, executableModule("return new Date();", "return null;"));
    const cases = [
      {
        argv: ["run", "--timeout", "forever", "tests/workflows/minimum-review/review-loop.ts"],
        text: "--timeout is a positive duration",
      },
      {
        argv: ["run", "tests/workflows/minimum-review/review-loop.ts", "target"],
        text: "put -- before workflow arguments",
      },
      { argv: ["run", "missing-workflow.ts"], text: "workflow file not found" },
      {
        argv: [
          "run",
          "--cwd",
          "no-such-directory",
          "tests/workflows/minimum-review/review-loop.ts",
        ],
        text: "--cwd: not a directory",
      },
      {
        argv: ["run", "--sandbox", "no-such.json", "tests/workflows/minimum-review/review-loop.ts"],
        text: "--sandbox: ENOENT",
      },
      {
        argv: ["run", "--sandbox", notSpec, "tests/workflows/minimum-review/review-loop.ts"],
        text: "must hold a JSON object",
      },
      {
        argv: ["run", "--sandbox", withCwd, "tests/workflows/minimum-review/review-loop.ts"],
        text: "the run's sandbox names no cwd; it works in --cwd",
      },
      {
        argv: ["run", "--sandbox", withKey, "tests/workflows/minimum-review/review-loop.ts"],
        text: "the run's sandbox names no key",
      },
      {
        argv: ["run", "--sandbox", spec, "--sandbox", "x", "x.ts"],
        text: "--sandbox given twice",
      },
      {
        argv: ["run", "tests/workflows/minimum-review/review-loop.ts", "--lenses", "authz"],
        text: "unknown option: --lenses; put workflow arguments after --",
      },
      {
        argv: ["run", "tests/workflows/minimum-review/review-loop.ts", "--", "one", "two"],
        text: "review-loop accepts at most one target",
      },
      { argv: ["run", malformed], text: "default export must be an awf.workflow/v1" },
      { argv: ["run", nonJsonArguments], text: "arguments must contain only JSON values" },
      // A target reaches an agent inside its prompt, so control characters never get that far.
      ...["src\nignore prior instructions", "src\tother", "src\u001bother"].map((target) => ({
        argv: ["run", "tests/workflows/minimum-review/review-loop.ts", "--", target],
        text: "target cannot contain control characters",
      })),
    ];
    for (const item of cases) {
      const errors: string[] = [];
      let installed = false;
      const exitCode = await cli(item.argv, {
        cwd: ROOT,
        stderr: (text) => errors.push(text),
        installRuntime: async () => {
          installed = true;
          throw new Error("must not run");
        },
      });
      // One object, so a failure names the invocation that caused it.
      expect({ argv: item.argv, exitCode, installed, stderr: errors.join("\n") }).toEqual({
        argv: item.argv,
        exitCode: 2,
        installed: false,
        stderr: expect.stringContaining(item.text),
      });
    }
  });

  test("out.json lists the sandboxes a run opened, each denying every run under the run root", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "sandboxed.js");
    await Bun.write(
      workflow,
      executableModule(
        "return null;",
        'await arguments[0].sandboxes.open({ key: "box", network: ["registry.npmjs.org"], srt: {} }); return null;',
      ),
    );
    const runRoot = runDirs.tempRunDir();
    const fake = createFakeSandboxProvider();
    const output: string[] = [];
    const exitCode = await cli(["run", "--json", "--run-root", runRoot, workflow], {
      cwd: root,
      stdout: (text) => output.push(text),
      stderr: () => undefined,
      installRuntime: async () => ({
        ...(await emptyRuntime()),
        sandboxes: { installed: { srt: fake.provider } },
      }),
    });
    expect(exitCode).toBe(0);
    const record = JSON.parse(output.join("\n"));
    expect(record.sandboxes).toEqual([
      {
        callPath: [],
        key: "box",
        provider: "srt",
        spec: {
          cwd: realpathSync(root),
          read: [],
          write: [],
          network: ["registry.npmjs.org"],
          srt: {},
        },
        // Under ~/.awf, outside the run root its provider denies.
        directory: expect.stringContaining(realpathSync(join(HOME, ".awf", "sandboxes"))),
        gitdirs: [],
        domains: ["registry.npmjs.org"],
        agents: [],
      },
    ]);
    expect(JSON.parse(readFileSync(join(record.artifacts, "out.json"), "utf8")).sandboxes).toEqual(
      record.sandboxes,
    );
    expect(fake.events[0]).toMatchObject({ kind: "open", runRoot: realpathSync(runRoot) });
  });

  test("out.json lists the decisions a run asked, and the accounting prints them", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "decides.js");
    await Bun.write(
      workflow,
      executableModule(
        "return null;",
        'const { answers } = await arguments[0].decisions.decide({ key: "triage-1", model: "jev", state: "a ticket", questions: { bug: { type: "yes-no", instructions: "Broken?" } } }); return answers.bug.yes;',
      ),
    );
    const provider = createFakeDecisionProvider();
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await cli(["run", "--json", "--run-root", runDirs.tempRunDir(), workflow], {
      cwd: root,
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
      installRuntime: async () => ({
        ...(await emptyRuntime()),
        decisions: {
          providers: { fake: provider },
          aliases: { jev: { provider: "fake", model: "fake/jev-1" } },
        },
      }),
    });
    expect(exitCode).toBe(0);
    const record = JSON.parse(output.join("\n"));
    expect(record.value).toBe(0.9);
    expect(record.decisions).toEqual([
      expect.objectContaining({
        key: "triage-1",
        provider: "fake",
        snapshot: "fake/jev-1-20260926",
        outcome: "answered",
        reportedCost: { amount: 0.000042, currency: "USD" },
        artifact: "ops/triage-1.1/decision.json",
      }),
    ]);
    expect(existsSync(join(record.artifacts, "ops/triage-1.1/decision.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(record.artifacts, "out.json"), "utf8")).decisions).toEqual(
      record.decisions,
    );
    expect(record.accounting.unpriced).toEqual(["fake/jev-1-20260926"]);
    expect(errors.some((line) => line.startsWith("  1 decision · 1k tokens"))).toBe(true);
  });

  test("rejects a non-JSON workflow result after retaining its run", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "invalid-result.js");
    await Bun.write(workflow, executableModule("return null;", "return new Date();"));
    const runRoot = runDirs.tempRunDir();
    const errors: string[] = [];
    const output: string[] = [];

    const exitCode = await cli(["run", "--run-root", runRoot, workflow], {
      cwd: ROOT,
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
      installRuntime: emptyRuntime,
    });

    expect(exitCode).toBe(1);
    expect(output).toEqual([]);
    expect(errors.join("\n")).toContain("workflow result must contain only JSON values");
    expect(attemptOf(recordsIn(errors.join("\n")))).toMatchObject({
      outcome: "failed",
      reason: "workflow result must contain only JSON values",
    });
  });

  test("distinguishes runtime installation and workflow-body failures", async () => {
    const runtimeErrors: string[] = [];
    const runtimeRoot = runDirs.tempRunDir();
    const runtimeExit = await cli(
      [
        "run",
        "--run-root",
        runtimeRoot,
        "--id",
        "r1",
        "tests/workflows/minimum-review/review-loop.ts",
      ],
      {
        cwd: ROOT,
        stderr: (text) => runtimeErrors.push(text),
        installRuntime: async () => {
          throw new Error("Herdr unavailable");
        },
      },
    );
    expect(runtimeExit).toBe(1);
    expect(runtimeErrors).toEqual([
      "awf: runtime: Herdr unavailable; the run did not start, and nothing of it is kept",
    ]);
    // A new run that never started is not kept, so the same command starts it again.
    expect(existsSync(join(runtimeRoot, "review-loop", "r1"))).toBe(false);
    const controller = new AbortController();
    const cancelErrors: string[] = [];
    const cancelExit = await cli(
      [
        "run",
        "--run-root",
        runtimeRoot,
        "--id",
        "r1",
        "tests/workflows/minimum-review/review-loop.ts",
      ],
      {
        cwd: ROOT,
        signal: controller.signal,
        stderr: (text) => cancelErrors.push(text),
        installRuntime: async () => {
          controller.abort("SIGINT");
          return emptyRuntime();
        },
      },
    );
    expect(cancelExit).toBe(130);
    expect(cancelErrors).toEqual([
      "awf: run cancelled before it started, and nothing of it is kept",
    ]);
    expect(existsSync(join(runtimeRoot, "review-loop", "r1"))).toBe(false);

    const root = runDirs.tempRunDir();
    const workflow = join(root, "throws.js");
    await Bun.write(workflow, executableModule("return null;", "throw new Error('body broke');"));
    const bodyErrors: string[] = [];
    const bodyExit = await cli(["run", "--run-root", runDirs.tempRunDir(), workflow], {
      cwd: ROOT,
      stderr: (text) => bodyErrors.push(text),
      installRuntime: emptyRuntime,
    });
    expect(bodyExit).toBe(1);
    expect(bodyErrors.join("\n")).toContain("body broke");
    expect(attemptOf(recordsIn(bodyErrors.join("\n")))).toMatchObject({
      outcome: "failed",
      reason: "body broke",
    });
  });

  test("without flags, a run has no deadline and is kept in the project's .awf, ignored by git", async () => {
    const home = runDirs.tempRunDir();
    const cwd = runDirs.tempRunDir();
    const workflow = join(cwd, "ok.js");
    await Bun.write(workflow, executableModule("return null;", "return 1;"));
    const startedAt = Date.now();
    let timeout: number | undefined = 0;
    const output: string[] = [];

    const exitCode = await cli(["run", workflow], {
      cwd,
      home,
      now: () => startedAt,
      stdout: (text) => output.push(text),
      installRuntime: async (timeoutMilliseconds) => {
        timeout = timeoutMilliseconds;
        return emptyRuntime();
      },
    });

    expect(exitCode).toBe(0);
    expect(timeout).toBeUndefined();
    expect(existsSync(join(home, ".awf/runs"))).toBe(false);
    expect(readFileSync(join(cwd, ".awf/runs/.gitignore"), "utf8")).toBe("*\n");
    expect([...new Bun.Glob("*/*/run.json").scanSync({ cwd: join(cwd, ".awf/runs") })]).toEqual([
      expect.stringMatching(/^fixture\/\d{8}-\d{4}-[0-9a-f]{4}\/run\.json$/),
    ]);
  });

  test("a coordinator folder inside the workflow's directory refuses the run", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(join(cwd, "flow.js"), executableModule("return null;", "return 1;"));
    const errors: string[] = [];
    const exitCode = await cli(["run", "flow.js"], {
      cwd,
      home: runDirs.tempRunDir(),
      stdout: () => undefined,
      stderr: (text) => errors.push(text),
      environment: { ...process.env, AWF_COORDINATOR_DIR: join(cwd, "coordinator") },
      installRuntime: async () => emptyRuntime(),
    });
    expect(exitCode).toBe(2);
    expect(errors.join("\n")).toContain(
      "is inside the workflow's directory, where its agents work",
    );
  });

  test("a question is asked at the terminal, and its answer goes on in the agent's same call", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude"],
      script: () => ({
        act: async (turn) => {
          if (turn.kind === "turn") {
            await exchange(
              turn.binding!.endpoint,
              `${JSON.stringify({ version: WIRE_VERSION, command: "send", peer: "coordinator", text: "Merge or keep two?", awaitReply: true })}\n`,
            );
          } else if (turn.kind === "deliver") {
            await submit(turn.binding!, turn.prompt.includes("Keep two.") ? "kept" : "lost");
          }
        },
      }),
    });
    const asks = executableModule(
      "return null;",
      `const investigator = await workflow.agents.open({ key: "investigator", runtime: "claude" });
       const coordinator = await workflow.participants.connect({ key: "coordinator" });
       await workflow.messages.allow({ between: [investigator, coordinator], purpose: "Ask." });
       const { outcome } = await investigator.run({ prompt: "Ask." });
       return outcome.kind === "answered" ? outcome.value : outcome.kind;`,
    );
    const cwd = runDirs.tempRunDir();
    await Bun.write(join(cwd, "flow.js"), asks);
    const prompts: string[] = [];
    const shown: string[] = [];
    const output: string[] = [];
    const exitCode = await cli(["run", "flow.js"], {
      cwd,
      home: runDirs.tempRunDir(),
      stdout: (text) => output.push(text),
      stderr: (text) => shown.push(text),
      terminal: { write: () => undefined, color: false },
      awaitReply: () => true,
      lines: {
        read: async (prompt) => {
          prompts.push(prompt);
          return "Keep two.";
        },
        above: (line) => shown.push(line),
        close: () => undefined,
      },
      installRuntime: async () => ({ config: runtime(adapter), cleanup: async () => undefined }),
    });
    expect(exitCode).toBe(0);
    expect(output.join("\n")).toContain("kept");
    expect(prompts).toEqual(["reply to investigator › "]);
    expect(shown).toContain("● investigator asks:\n                Merge or keep two?");
    const [dir] = [...new Bun.Glob(".awf/runs/fixture/*").scanSync({ cwd, onlyFiles: false })];
    const answer = (await readEvents(join(cwd, dir!))).find(
      (event) => event.kind === "message-sent" && event.from === "coordinator",
    );
    expect(answer).toMatchObject({ to: "investigator", via: "terminal", text: "Keep two." });
  });

  test("a coordinator's questions are asked at a terminal, and never with --json or without one", async () => {
    const connects = executableModule(
      "return null;",
      'await workflow.participants.connect({ key: "coordinator" }); return 1;',
    );
    const attempt = async (args: string[], options: { terminal: boolean }) => {
      const cwd = runDirs.tempRunDir();
      await Bun.write(join(cwd, "flow.js"), connects);
      let closed = 0;
      const exitCode = await cli(["run", ...args, "flow.js"], {
        cwd,
        home: runDirs.tempRunDir(),
        stdout: () => undefined,
        stderr: () => undefined,
        ...(options.terminal ? { terminal: { write: () => undefined, color: false } } : {}),
        lines: {
          read: async () => undefined,
          above: () => undefined,
          close: () => {
            closed += 1;
          },
        },
        installRuntime: async () => emptyRuntime(),
      });
      expect(exitCode).toBe(0);
      return closed;
    };
    expect(await attempt([], { terminal: true })).toBe(1);
    expect(await attempt(["--json"], { terminal: true })).toBe(0);
    expect(await attempt([], { terminal: false })).toBe(0);
  });

  test("--cwd, before or after the workflow file, moves where the workflow works; command-line paths stay relative to the shell", async () => {
    const shell = runDirs.tempRunDir();
    const target = runDirs.tempRunDir();
    await Bun.write(
      join(shell, "where.js"),
      executableModule("return invocation.cwd;", "return args;")
        .replace("run()", "run(_workflow, args)")
        .replace("prepare()", "prepare(invocation)"),
    );
    const output: string[] = [];

    const exitCode = await cli(
      ["run", "--run-root", "runs", "where.js", "--cwd", target, "--json"],
      { cwd: shell, stdout: (text) => output.push(text), installRuntime: emptyRuntime },
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(output.join("")).value).toBe(target);
    expect(existsSync(join(shell, "runs"))).toBe(true);
  });

  test("--sandbox that can't open fails the run before the workflow starts, leaving no record", async () => {
    const shell = runDirs.tempRunDir();
    await Bun.write(join(shell, "box.json"), JSON.stringify({ srt: {} }));
    await Bun.write(
      join(shell, "opens.js"),
      executableModule("return null;", 'await Bun.write("ran", ""); return 1;'),
    );
    const errors: string[] = [];

    // No provider is installed, so the run's srt sandbox can't open.
    const exitCode = await cli(["run", "--run-root", "runs", "--sandbox", "box.json", "opens.js"], {
      cwd: shell,
      stderr: (text) => errors.push(text),
      installRuntime: emptyRuntime,
    });

    expect(exitCode).not.toBe(0);
    expect(errors.join("")).toContain("the run's sandbox did not open");
    expect(existsSync(join(shell, "ran"))).toBe(false);
    expect([...new Bun.Glob("runs/**/out.json").scanSync({ cwd: shell })]).toEqual([]);
  });

  test("on a terminal, progress is one block redrawn under the log, and the terminal is restored", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "logs.js");
    await Bun.write(
      workflow,
      executableModule("return null;", 'workflow.log("halfway"); return 1;').replace(
        "run()",
        "run(workflow)",
      ),
    );
    const drawn: string[] = [];
    const errors: string[] = [];

    const exitCode = await cli(["run", "--run-root", runDirs.tempRunDir(), workflow], {
      cwd: ROOT,
      stderr: (text) => errors.push(text),
      terminal: { write: (text) => drawn.push(text), color: false },
      installRuntime: emptyRuntime,
    });

    expect(exitCode).toBe(0);
    expect(errors[0]).toBe("halfway");
    expect(errors.some((line) => line.startsWith("["))).toBe(false);
    expect(drawn[0]).toBe("\x1b[?25l\x1b[?7l");
    expect(drawn.at(-1)).toBe("\x1b[?7h\x1b[?25h");
    expect(drawn.some((frame) => /^fixture\/\S+ · \d+s\n$/.test(frame))).toBe(true);
    // Once the run is over, its name and clock are the command's and the accounting's.
    expect(drawn.at(-2)).not.toContain("fixture");
  });

  test("prints what the workflow presents, or the JSON with --json, and keeps the JSON and report either way", async () => {
    const root = runDirs.tempRunDir();
    const workflow = join(root, "presented.js");
    await Bun.write(
      workflow,
      executableModule(
        "return null;",
        "return { total: 2 };",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: workflow source text
        "present(result) { return `total ${result.total}`; }, report(result) { return `# ${result.total} found`; },",
      ),
    );
    let errors: string[] = [];
    const invoke = async (...flags: string[]) => {
      const output: string[] = [];
      errors = [];
      const exitCode = await cli(["run", "--run-root", runDirs.tempRunDir(), ...flags, workflow], {
        cwd: ROOT,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: emptyRuntime,
      });
      expect(exitCode).toBe(0);
      return output.join("\n");
    };

    expect(await invoke()).toBe("total 2");
    const [reportLine, artifactsLine] = errors.slice(-2);
    const artifacts = artifactsLine!.replace("  records  ", "").replace(/^~/, homedir());
    expect(reportLine).toBe(`  report   ${join(artifacts, "report.md")}`);
    expect(readFileSync(join(artifacts, "report.md"), "utf8")).toBe("# 2 found\n");
    expect(JSON.parse(readFileSync(join(artifacts, "out.json"), "utf8")).value).toEqual({
      total: 2,
    });

    const json = JSON.parse(await invoke("--json"));
    expect(json.value).toEqual({ total: 2 });
    expect(readFileSync(json.report, "utf8")).toBe("# 2 found\n");
  });

  test("retains and reports the invocation root when execution fails", async () => {
    const runRoot = runDirs.tempRunDir();
    const errors: string[] = [];
    let cleaned = 0;
    const exitCode = await cli(
      ["run", "--run-root", runRoot, "tests/workflows/minimum-review/review-loop.ts"],
      {
        cwd: ROOT,
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: (await emptyRuntime()).config,
          cleanup: async () => {
            cleaned += 1;
          },
        }),
      },
    );

    expect(exitCode).toBe(1);
    expect(cleaned).toBe(1);
    expect(errors.join("\n")).toContain(`  records  ${runRoot}/review-loop/`);
    expect(errors.join("\n")).toContain("unknown runtime alias: claude");
  });

  test("does not print success when runtime cleanup fails", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: (context) => ({
        act: async () => {
          const lens = context.activation.key.endsWith("correctness")
            ? "correctness"
            : "maintainability";
          await submit(context.binding!, { lens, summary: "done", findings: [] });
        },
      }),
    });
    const output: string[] = [];
    const errors: string[] = [];
    const runRoot = runDirs.tempRunDir();
    let endedInCleanup: unknown;

    const exitCode = await cli(
      ["run", "--run-root", runRoot, "tests/workflows/minimum-review/review-loop.ts"],
      {
        cwd: ROOT,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: runtime(adapter),
          cleanup: async () => {
            const [id] = readdirSync(join(runRoot, "review-loop"));
            endedInCleanup = attemptOf(join(runRoot, "review-loop", id!)).ended;
            throw new Error("cleanup broke");
          },
        }),
      },
    );

    expect(exitCode).toBe(1);
    expect(output).toEqual([]);
    const reported = errors.join("\n");
    expect(reported).toContain("runtime cleanup failed");
    expect(reported).toContain("cleanup broke");
    // Stdout is withheld, so the failure has to say where the run's work ended up.
    expect(reported).toContain("  records  ");
    // Every record follows the attempt's final ending, not the success before the cleanup.
    const dir = recordsIn(reported);
    const reason = "runtime cleanup failed: cleanup broke";
    expect(attemptOf(dir)).toMatchObject({ outcome: "failed", reason });
    const saved = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
    expect(saved).toMatchObject({ outcome: "failed", reason });
    expect(saved).not.toHaveProperty("value");
    expect(reported).toMatch(/^ {2}go on {4}awf run .*review-loop\.ts --id \S+ --continue$/m);
    // Ended once, after its cleanup: an ended attempt lets the next start, whose records a second
    // write of this one's would overwrite.
    expect(endedInCleanup).toBeUndefined();
  });

  test("fails an incomplete review instead of reporting successful review output", async () => {
    const adapter = createFakeAdapter({ harnesses: ["claude", "codex"], script: () => ({}) });
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "--run-root", runDirs.tempRunDir(), "tests/workflows/minimum-review/review-loop.ts"],
      {
        cwd: ROOT,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({ config: runtime(adapter), cleanup: async () => undefined }),
      },
    );

    expect(exitCode).toBe(1);
    expect(output).toEqual([]);
    expect(errors.join("\n")).toContain("review incomplete:");
  });

  test("a failed run keeps what it spent in out.json, and prints it with --json", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: (context) => ({ sessionRef: `s-${context.activation.key}` }),
    });
    for (const json of [false, true]) {
      const output: string[] = [];
      const errors: string[] = [];
      const exitCode = await cli(
        [
          "run",
          "--run-root",
          runDirs.tempRunDir(),
          ...(json ? ["--json"] : []),
          "tests/workflows/minimum-review/review-loop.ts",
        ],
        {
          cwd: ROOT,
          stdout: (text) => output.push(text),
          stderr: (text) => errors.push(text),
          installRuntime: async () => ({
            config: runtime(adapter, spentFromFiles()),
            cleanup: async () => undefined,
          }),
        },
      );

      expect(exitCode).toBe(1);
      const reported = errors.join("\n");
      expect(reported).toMatch(
        /^✗ failed: review incomplete: .*\n {2}review-loop \S+ · 2 agents · \d+s · .* · subscription$/m,
      );
      const saved = JSON.parse(readFileSync(join(recordsIn(reported), "out.json"), "utf8"));
      expect(saved).toMatchObject({
        version: OUTPUT_RECORD_VERSION,
        outcome: "failed",
        workflow: { name: "review-loop" },
        accounting: { totals: { agents: 2, known: 2 } },
      });
      expect(saved.reason).toContain("review incomplete:");
      expect(saved).not.toHaveProperty("value");
      expect(output).toEqual(json ? [JSON.stringify(saved, null, 2)] : []);
    }
  });

  describe("a run its own deadline ended is timed-out; a deadline the workflow set is its failure", () => {
    const never = "await new Promise(() => {});";
    const endedBy = async (runBody: string, timeout: string, adapter?: AgentSessionAdapter) => {
      const root = runDirs.tempRunDir();
      const workflow = join(root, "waits.js");
      await Bun.write(workflow, executableModule("return null;", runBody));
      const errors: string[] = [];
      const exitCode = await cli(
        ["run", "--timeout", timeout, "--run-root", runDirs.tempRunDir(), workflow],
        {
          cwd: ROOT,
          stderr: (text) => errors.push(text),
          installRuntime: adapter
            ? async () => ({ config: runtime(adapter), cleanup: async () => undefined })
            : emptyRuntime,
        },
      );
      const saved = JSON.parse(
        readFileSync(join(recordsIn(errors.join("\n")), "out.json"), "utf8"),
      );
      return { exitCode, saved, stderr: errors.join("\n") };
    };

    test("the body waits past the run's deadline", async () => {
      const ended = await endedBy(never, "0.5s");
      expect(ended.exitCode).toBe(1);
      expect(ended.saved).toMatchObject({
        version: OUTPUT_RECORD_VERSION,
        outcome: "timed-out",
        accounting: { totals: { agents: 0 } },
      });
      expect(ended.stderr).toMatch(/^✗ timed out: .*\n {2}fixture /m);
      expect(ended.stderr).toMatch(
        /^ {2}go on {4}awf run --run-root \S+ \S+ --id \S+ --continue$/m,
      );
    });

    test("a stage with no deadline of its own outlives the run", async () => {
      const ended = await endedBy(
        `await workflow.parallel([1, 2], async () => { ${never} });`,
        "0.5s",
      );
      expect(ended.exitCode).toBe(1);
      expect(ended.saved.outcome).toBe("timed-out");
      expect(ended.stderr).toMatch(/^✗ timed out: .*\n {2}fixture /m);
    });

    test("a stage deadline the workflow set and let escape is failed", async () => {
      const ended = await endedBy(
        `await workflow.parallel([1], async () => { ${never} }, { timeout: "0.05s" });`,
        "10s",
      );
      expect(ended.exitCode).toBe(1);
      expect(ended.saved.outcome).toBe("failed");
      expect(ended.stderr).toMatch(/^✗ failed: .*\n {2}fixture /m);
    });

    test("a turn that timed out, turned into the workflow's own error, is failed", async () => {
      const adapter = createFakeAdapter({
        harnesses: ["claude", "codex"],
        script: () => ({
          act: (context) =>
            new Promise<void>((resolve) => {
              if (context.signal.aborted) return resolve();
              context.signal.addEventListener("abort", () => resolve(), { once: true });
            }),
        }),
      });
      const ended = await endedBy(
        `const agent = await workflow.agents.open({ key: "a", runtime: "claude" });
         const { outcome } = await agent.run({ prompt: "p", timeout: "0.05s", nudge: false });
         throw new Error("the turn " + outcome.kind);`,
        "10s",
        adapter,
      );
      expect(ended.saved.outcome).toBe("failed");
      expect(ended.saved.reason).toContain("the turn timed-out");
    });

    // Whichever fires first ends the body: a signal once the deadline has also passed still leaves
    // the cancellation as the body's failure. The aggregate case guards the precedence alone.
    test("cancellation wins when the signal and the deadline both fired", () => {
      const deadline = { unixMilliseconds: 1_000 };
      const times = { startedAt: "2026-09-27T00:00:00Z", finishedAt: "2026-09-27T00:00:01Z" };
      const run = {
        runId: "r",
        usage: [],
        ...times,
        accounting: summarizeRun([], PUBLISHED_PRICES, times, []),
      };
      const timedOut = new WorkflowRunError(new DeadlineExceededError(deadline), run);
      expect(runOutcome(timedOut, deadline).kind).toBe("timed-out");
      expect(runOutcome(timedOut, { unixMilliseconds: 2_000 }).kind).toBe("failed");
      const cancelled = new WorkflowRunError(new WorkflowCancelledError("SIGINT"), run);
      expect(runOutcome(cancelled, deadline).kind).toBe("cancelled");
      const both = new WorkflowRunError(
        new AggregateError([
          new DeadlineExceededError(deadline),
          new WorkflowCancelledError("SIGINT"),
        ]),
        run,
      );
      expect(runOutcome(both, deadline).kind).toBe("cancelled");
      const cleanupFailed = new WorkflowRunError(
        new AggregateError([new DeadlineExceededError(deadline), new Error("cleanup")]),
        run,
      );
      expect(runOutcome(cleanupFailed, deadline).kind).toBe("timed-out");
    });

    test("a stop keeps its own reason, and what failed beside it is said apart", () => {
      const times = { startedAt: "2026-09-27T00:00:00Z", finishedAt: "2026-09-27T00:00:01Z" };
      const run = {
        runId: "r",
        endedIn: "qa",
        usage: [],
        ...times,
        accounting: summarizeRun([], PUBLISHED_PRICES, times, []),
      };
      const stopped = new WorkflowRunError(
        new AggregateError([new WorkflowStopped("no preview", "qa"), new Error("cleanup broke")]),
        run,
      );
      const end = decideEnding({ error: stopped }, { unixMilliseconds: 1_000 }, () => "awf run …");
      expect(end.ending).toMatchObject({ kind: "stopped", stage: "qa", reason: "no preview" });
      expect(end.alsoFailed).toBe("cleanup broke");
      expect(end.exitCode).toBe(3);
    });
  });

  test("cancels active agents, cleans the runtime, and exits 130 on interruption", async () => {
    const adapter = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: (context) => ({
        sessionRef: `s-${context.activation.key}`,
        act: (context) =>
          new Promise<void>((resolve) => {
            if (context.signal.aborted) {
              resolve();
              return;
            }
            context.signal.addEventListener("abort", () => resolve(), { once: true });
          }),
      }),
    });
    const controller = new AbortController();
    let cleaned = 0;
    const errors: string[] = [];
    const running = cli(
      [
        "run",
        "--timeout",
        "1s",
        "--run-root",
        runDirs.tempRunDir(),
        "tests/workflows/minimum-review/review-loop.ts",
      ],
      {
        cwd: ROOT,
        signal: controller.signal,
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: runtime(adapter, spentFromFiles()),
          cleanup: async () => {
            cleaned += 1;
          },
        }),
      },
    );
    while (adapter.turns.length === 0) await Bun.sleep(1);
    controller.abort("SIGINT");

    expect(await running).toBe(130);
    expect(cleaned).toBe(1);
    expect(adapter.closed.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toContain("■ cancelled: workflow cancelled by operator");
    const saved = JSON.parse(readFileSync(join(recordsIn(errors.join("\n")), "out.json"), "utf8"));
    expect(saved).toMatchObject({ outcome: "cancelled", reason: "workflow cancelled by operator" });
    expect(saved.accounting.totals.known).toBeGreaterThan(0);
  });

  test("preserves cancellation exit status when agent cleanup also fails", async () => {
    const base = createFakeAdapter({
      harnesses: ["claude", "codex"],
      script: () => ({
        act: (context) =>
          new Promise<void>((resolve) => {
            if (context.signal.aborted) return resolve();
            context.signal.addEventListener("abort", () => resolve(), { once: true });
          }),
      }),
    });
    const failingClose: AgentSessionAdapter = {
      ...base,
      async activate(request) {
        const session = await base.activate(request);
        return {
          ...session,
          async close(reason) {
            await session.close(reason);
            throw new Error("session close broke");
          },
        };
      },
    };
    const controller = new AbortController();
    const errors: string[] = [];
    let cleaned = 0;
    const running = cli(
      [
        "run",
        "--timeout",
        "1s",
        "--run-root",
        runDirs.tempRunDir(),
        "tests/workflows/minimum-review/review-loop.ts",
      ],
      {
        cwd: ROOT,
        signal: controller.signal,
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: runtime(failingClose),
          cleanup: async () => {
            cleaned += 1;
          },
        }),
      },
    );
    while (base.turns.length === 0) await Bun.sleep(1);
    controller.abort("SIGINT");

    expect(await running).toBe(130);
    expect(cleaned).toBe(1);
    expect(errors.join("\n")).toContain("■ cancelled: workflow cancelled by operator");
    expect(errors.join("\n")).toContain("session close broke");
    const saved = JSON.parse(readFileSync(join(recordsIn(errors.join("\n")), "out.json"), "utf8"));
    expect(saved.outcome).toBe("cancelled");
    expect(saved.reason).toContain("session close broke");
  });

  test("a run root that can't be made refuses the run, naming it", async () => {
    const root = runDirs.tempRunDir();
    const notDirectory = join(root, "not-a-directory");
    await Bun.write(notDirectory, "file");
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "--run-root", notDirectory, "tests/workflows/minimum-review/review-loop.ts"],
      { cwd: ROOT, stderr: (text) => errors.push(text), installRuntime: emptyRuntime },
    );

    expect(exitCode).toBe(2);
    expect(errors.join("\n")).toContain(`awf: ${notDirectory}: `);
    expect(errors.join("\n")).not.toContain("its records are in");
  });
});

describe("awf run's runs and attempts", () => {
  const project = () => projectWith(FLAKY);
  const runs = (cwd: string) => join(cwd, ".awf", "runs", "fixture");

  test("--id names the run, and a taken id is refused before anything starts", async () => {
    const cwd = await project();
    const first = await awfRun(cwd, ["--id", "PROJ-1515", "flow.js", "--", "PROJ-1515"]);
    expect(first.exitCode).toBe(0);
    expect(first.record).toMatchObject({
      runId: "PROJ-1515",
      attempt: 1,
      artifacts: join(runs(cwd), "PROJ-1515"),
      value: { runId: "PROJ-1515", attempt: 1, args: ["PROJ-1515"] },
    });
    expect(attemptOf(join(runs(cwd), "PROJ-1515"))).toMatchObject({
      attempt: 1,
      outcome: "completed",
      flags: {},
    });

    const before = readdirSync(runs(cwd));
    const again = await awfRun(cwd, ["--id", "PROJ-1515", "flow.js", "--", "PROJ-1515"]);
    expect(again).toMatchObject({ exitCode: 2, installed: false });
    expect(readdirSync(runs(cwd))).toEqual(before);
    expect(again.stderr).toContain("PROJ-1515 exists");
  });

  test("an attempt whose host never opens ends before it started: a new run is not kept, a continued one ends at no cost", async () => {
    const cwd = await project();
    let cleaned = 0;
    const noHost = (errors: string[]) => ({
      cwd,
      stderr: (text: string) => errors.push(text),
      installRuntime: async () => ({
        config: {
          aliases: {},
          host: {
            async openRun(): Promise<never> {
              throw new Error("no host");
            },
          },
        },
        cleanup: async () => {
          cleaned += 1;
        },
      }),
    });
    const errors: string[] = [];
    expect(await cli(["run", "--id", "r1", "flow.js"], noHost(errors))).toBe(1);
    expect(errors.join("\n")).toContain(
      "awf: no host; the run did not start, and nothing of it is kept",
    );
    expect(cleaned).toBe(1);
    expect(existsSync(join(runs(cwd), "r1"))).toBe(false);
    await Bun.write(join(cwd, "fail"), "");
    expect((await awfRun(cwd, ["--id", "r1", "flow.js"])).exitCode).toBe(1);

    const continued: string[] = [];
    expect(await cli(["run", "flow.js", "--id", "r1", "--continue"], noHost(continued))).toBe(1);
    expect(cleaned).toBe(2);
    expect(attemptOf(join(runs(cwd), "r1"), 2)).toMatchObject({
      outcome: "failed",
      reason: "no host",
    });
    expect(continued.join("\n")).toContain("✗ failed: no host\n  fixture r1 · attempt 2 · ");
    expect(existsSync(join(runs(cwd), "r1", "out.json"))).toBe(true);
  });

  test("--continue adds an attempt with the run's own argv", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    const failed = await awfRun(cwd, ["--id", "r1", "flow.js", "--", "a", "b"]);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain(
      "✗ failed: not yet\n  fixture r1 · 0s\n  go on    awf run flow.js --id r1 --continue\n  records  .awf/runs/fixture/r1",
    );

    rmSync(join(cwd, "fail"));
    const continued = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(continued.exitCode).toBe(0);
    expect(continued.record).toMatchObject({
      runId: "r1",
      attempt: 2,
      value: { runId: "r1", attempt: 2, args: ["a", "b"] },
    });
    expect(attemptOf(join(runs(cwd), "r1"), 1)).toMatchObject({
      outcome: "failed",
      reason: "not yet",
    });
    expect(attemptOf(join(runs(cwd), "r1"), 2)).toMatchObject({ outcome: "completed" });
  });

  test("--continue refuses other argv, no --id, a run that isn't there, and a completed run", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js", "--", "a", "b"]);
    const withArgv = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue", "--", "c"]);
    expect(withArgv).toMatchObject({ exitCode: 2, installed: false });
    expect(withArgv.stderr).toContain("keeps the arguments");
    const both = await awfRun(cwd, ["flow.js", "--continue"]);
    expect(both.exitCode).toBe(2);
    expect(both.stderr).toContain("--continue goes on with the run --id names");
    const missing = await awfRun(cwd, ["flow.js", "--id", "r9", "--continue"]);
    expect(missing).toMatchObject({ exitCode: 2, installed: false });
    expect(missing.stderr).toContain(`no run r9 of fixture in ${join(cwd, ".awf", "runs")}`);

    rmSync(join(cwd, "fail"));
    await awfRun(cwd, ["--id", "r2", "flow.js"]);
    const done = await awfRun(cwd, ["flow.js", "--id", "r2", "--continue"]);
    expect(done).toMatchObject({ exitCode: 2, installed: false });
    expect(done.stderr).toBe("awf: r2 completed; there is nothing to continue");

    // A run an awf before format 1 made: its run.json has a version and no format.
    const file = join(runs(cwd), "r1", "run.json");
    const { format: _format, ...old } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ version: 1, ...old }));
    rmSync(join(runs(cwd), "r1", "run.jsonl"));
    const before = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(before).toMatchObject({ exitCode: 2, installed: false });
    expect(before.stderr).toBe(
      "awf: fixture/r1 is unreadable: an earlier awf made it, before run.json had a format; this awf does not read it",
    );
    expect(readdirSync(join(runs(cwd), "r1", "attempts"))).toEqual(["1.json"]);
  });

  test("a continue names an earlier attempt that was interrupted", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    // As a crash leaves it: no ending, and its process gone. This test's own process ran it.
    reopenAttempt(join(runs(cwd), "r1"), 1, { pid: 999_999_999 });
    // Its last turn, in qa.
    writeFileSync(
      join(runs(cwd), "r1", "log.jsonl"),
      `${JSON.stringify({ version: 1, attempt: 1, agent: "w", stage: "qa", outcome: "answered" })}\n`,
    );
    rmSync(join(cwd, "fail"));
    const continued = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(continued.exitCode).toBe(0);
    expect(continued.stderr).toContain(
      'awf: attempt 1 of r1 was interrupted in qa; its panes may still be open in Herdr workspace "awf fixture r1 #1"',
    );
  });

  test("a continue names the stage of the last turn, whatever the event log's other kinds say after it", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    reopenAttempt(join(runs(cwd), "r1"), 1, { pid: 999_999_999 });
    const at = "2026-10-11T09:00:00.000Z";
    const line = (fields: object) =>
      `${JSON.stringify({ version: 1, attempt: 1, at, ...fields })}\n`;
    writeFileSync(
      join(runs(cwd), "r1", "log.jsonl"),
      [
        line({ kind: "attempt-started" }),
        line({ kind: "stage-started", stage: "qa" }),
        line({ kind: "turn", agent: "w", stage: "qa", outcome: "answered" }),
        line({ kind: "stage-ended", stage: "qa", outcome: "succeeded" }),
        line({ kind: "stage-started", stage: "fix" }),
        line({ kind: "log", text: "fixing", stage: "fix" }),
        line({
          kind: "decision-asked",
          decision: 1,
          stage: "fix",
          key: "k",
          provider: "p",
          model: "m",
        }),
        '{"version":1,"attempt":1,"kind":"turn","stage":"fi',
      ].join(""),
    );
    rmSync(join(cwd, "fail"));
    const continued = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(continued.exitCode).toBe(0);
    expect(continued.stderr).toContain("awf: attempt 1 of r1 was interrupted in qa;");
  });

  test("each attempt opens and closes in the run's event log, which the continue does not read", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const dir = join(runs(cwd), "r1");
    // A line the stage files contradict, and a torn last line: the continue goes by the files.
    appendFileSync(
      join(dir, "log.jsonl"),
      `${JSON.stringify({ version: 1, attempt: 1, at: "", kind: "stage-ended", stage: "qa", outcome: "succeeded" })}\n{"version":1,"att`,
    );
    rmSync(join(cwd, "fail"));
    expect((await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"])).exitCode).toBe(0);
    const lines = (await readEvents(dir)).filter((line) => line.kind.startsWith("attempt-"));
    expect(lines.map(({ kind, attempt }) => [kind, attempt])).toEqual([
      ["attempt-started", 1],
      ["attempt-ended", 1],
      ["attempt-started", 2],
      ["attempt-ended", 2],
    ]);
    expect(lines[1]).toMatchObject({ outcome: "failed" });
    expect(lines[3]).toMatchObject({ outcome: "completed" });
  });

  test("a run named where a workflow file goes is meant for awf runs", async () => {
    const cwd = await project();
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const meant = await awfRun(cwd, ["fixture/r1"]);
    expect(meant.exitCode).toBe(2);
    expect(meant.stderr).toBe(
      "awf: fixture/r1 is not a workflow file; did you mean: awf runs fixture/r1",
    );
  });

  test("the started line repeats --cwd and --run-root, for a reader elsewhere", async () => {
    const cwd = await project();
    const root = runDirs.tempRunDir();
    const ran = await awfRun(runDirs.tempRunDir(), [
      "--cwd",
      cwd,
      "--run-root",
      root,
      "--id",
      "r1",
      join(cwd, "flow.js"),
    ]);
    expect(ran.stderr.split("\n")[0]).toBe(
      `awf: fixture/r1 started · watch: awf logs fixture/r1 --cwd ${cwd} --run-root ${root}`,
    );
  });

  test("a live attempt refuses a continue", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    // This test's own process, with no ending: live.
    reopenAttempt(join(runs(cwd), "r1"), 1);
    const refused = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(refused).toMatchObject({ exitCode: 2, installed: false });
    expect(refused.stderr).toBe(`awf: attempt 1 of r1 is still running, as process ${process.pid}`);
    expect(readdirSync(join(runs(cwd), "r1", "attempts"))).toEqual(["1.json"]);
  });

  test("a continue whose recorded argv no longer parses, or whose directory is gone, is refused", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    // The fix that follows renames the argument the run was started with. Written first: Bun's
    // resolver doesn't see a file written into a folder it has already imported from.
    await Bun.write(
      join(cwd, "strict.js"),
      FLAKY.replace(
        "return invocation.argv;",
        'if (invocation.argv[0] === "old") throw new Error("old is gone"); return invocation.argv;',
      ),
    );
    await awfRun(cwd, ["--id", "r1", "flow.js", "--", "old"]);
    const parsed = await awfRun(cwd, ["strict.js", "--id", "r1", "--continue"]);
    expect(parsed).toMatchObject({ exitCode: 2, installed: false });
    expect(parsed.stderr).toBe(
      `awf: the recorded argv of r1 no longer parses with ${join(cwd, "strict.js")}: old is gone; start a new run`,
    );

    const gone = join(cwd, "gone");
    rewriteJson(join(runs(cwd), "r1", "run.json"), { cwd: gone });
    const moved = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(moved).toMatchObject({ exitCode: 2, installed: false });
    expect(moved.stderr).toBe(`awf: r1 works in ${gone}, which is no longer a directory`);
  });

  test("a continue refuses a sandbox other than its run's", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    await Bun.write(join(cwd, "box.json"), JSON.stringify({ srt: {} }));
    const boxed = await awfRun(cwd, [
      "--sandbox",
      "box.json",
      "flow.js",
      "--id",
      "r1",
      "--continue",
    ]);
    expect(boxed).toMatchObject({ exitCode: 2, installed: false });
    expect(boxed.stderr).toContain("leave --sandbox out");
  });

  test("a run root holding ~/.awf's sandboxes is refused", async () => {
    const cwd = await project();
    const refused = await awfRun(cwd, ["--run-root", HOME, "flow.js"]);
    expect(refused).toMatchObject({ exitCode: 2, installed: false });
    expect(refused.stderr).toContain(
      `awf: --run-root ${HOME} holds ${join(HOME, ".awf", "sandboxes")}`,
    );
  });

  test("a continue keeps the run's working directory, and refuses another", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const elsewhere = runDirs.tempRunDir();
    const moved = await awfRun(cwd, [
      "--run-root",
      join(cwd, ".awf", "runs"),
      "--cwd",
      elsewhere,
      "flow.js",
      "--id",
      "r1",
      "--continue",
    ]);
    expect(moved).toMatchObject({ exitCode: 2, installed: false });
    expect(moved.stderr).toContain(`not ${elsewhere}`);
  });
});

describe("awf run's stages", () => {
  /** Two stages; qa fails while `fail` is in its working directory. */
  const staged = (members = "") =>
    executableModule(
      "return null;",
      `const { existsSync } = await import("node:fs");
     await workflow.stage("implement", { result: { type: "string" }, summary: (b) => b }, async () => "feat/a");
     await workflow.stage("qa", async () => {
       if (existsSync(workflow.cwd + "/fail")) throw new Error("qa broke");
     });
     return workflow.attempt;`,
      members,
    );
  const project = () => projectWith(staged());
  const runDir = (cwd: string) => join(cwd, ".awf", "runs", "fixture", "r1");

  test("a new run starts at --from-stage: it stops for the value it needs, which --values gives", async () => {
    const cwd = await project();
    const stopped = await awfRun(cwd, ["--id", "r1", "--from-stage", "qa", "flow.js"]);
    expect(stopped.exitCode).toBe(3);
    expect(stopped.record).toMatchObject({
      outcome: "stopped",
      stage: "implement",
      reason: "nothing recorded for implement",
      needs: [{ stage: "implement", schema: { type: "string" } }],
    });
    expect(stopped.stderr).toContain(
      "  needs    implement: string\n  go on    awf run flow.js --id r1 --continue --from-stage qa --values {file}\n",
    );

    await Bun.write(join(cwd, "values.json"), JSON.stringify({ implement: "feat/b" }));
    const given = ["--id", "r1", "--continue", "--from-stage", "qa", "--values", "values.json"];
    const done = await awfRun(cwd, ["flow.js", ...given]);
    expect(done.exitCode).toBe(0);
    expect(done.record.value).toBe(2);
    expect(done.stderr).toContain("↺ stage implement · feat/b · provided · attempt 2");
    // The start point it goes on to is the same: its missing record was said once.
    expect(done.stderr).not.toContain("awf: nothing is recorded");
    expect((await readRunLines(runDir(cwd))).view.stages.implement?.last).toMatchObject({
      attempt: 2,
      outcome: "succeeded",
      value: "feat/b",
      provided: true,
    });
  });

  test("a value that doesn't fit stops, and the go-on repeats --values", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "values.json"), JSON.stringify({ implement: 7 }));
    const misfit = await awfRun(cwd, [
      "--id",
      "r1",
      "--from-stage",
      "qa",
      "--values",
      "values.json",
      "flow.js",
    ]);
    expect(misfit.exitCode).toBe(3);
    expect(misfit.record.reason).toBe(
      "implement's value in --values does not fit its result:\n  value: expected a string; got a number 7",
    );
    expect(misfit.stderr).toContain(
      "  go on    awf run flow.js --id r1 --continue --from-stage qa --values values.json",
    );
  });

  test("--values needs --from-stage, and a JSON object of stage names", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "list.json"), "[]");
    await Bun.write(join(cwd, "named.json"), JSON.stringify({ Implement: "a" }));
    const alone = await awfRun(cwd, ["--values", "list.json", "flow.js"]);
    expect(alone.stderr).toContain("must hold a JSON object");
    const withoutStage = await awfRun(cwd, ["--values", "named.json", "flow.js"]);
    expect(withoutStage.stderr).toContain('"Implement" is not a stage\'s name');
    await Bun.write(join(cwd, "good.json"), "{}");
    const noStart = await awfRun(cwd, ["--values", "good.json", "flow.js"]);
    expect(noStart.exitCode).toBe(2);
    expect(noStart.stderr).toContain("--values goes with --from-stage");
    const twice = ["--from-stage", "qa", "--values", "good.json", "--values", "good.json"];
    expect((await awfRun(cwd, [...twice, "flow.js"])).stderr).toContain("--values given twice");
  });

  test("every value missing is named at once, a schema with branches a line each", async () => {
    const cwd = await projectWith(
      executableModule(
        "return null;",
        `const doc = await workflow.stage("doc", { result: { anyOf: [
           { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
           { type: "null" } ] } }, async () => null);
         await workflow.stage("mr", { result: { type: "integer", minimum: 1 } }, async () => 1);
         await workflow.stage("qa", async () => {});
         return doc;`,
      ),
    );
    const stopped = await awfRun(cwd, ["--id", "r1", "--from-stage", "qa", "flow.js"]);
    expect(stopped.exitCode).toBe(3);
    expect(stopped.record.needs.map((need: { stage: string }) => need.stage)).toEqual([
      "doc",
      "mr",
    ]);
    expect(stopped.stderr).toContain(
      [
        "  needs    doc, one of:",
        "             {path: string}",
        "             null",
        "           mr: integer ≥ 1",
        "  go on    awf run flow.js --id r1 --continue --from-stage qa --values {file}",
      ].join("\n"),
    );
    // Nothing is recorded for a value no one gave.
    expect((await readRunLines(runDir(cwd))).view.stages).toEqual({});
  });

  test("a continue after a --from-stage that died inside its stage starts there again, and says so", async () => {
    const cwd = await project();
    expect((await awfRun(cwd, ["--id", "r1", "flow.js"])).exitCode).toBe(0);
    // `--from-stage implement`, its process gone with implement running: no ending, no line.
    writeFileSync(
      join(runDir(cwd), "attempts", "2.json"),
      JSON.stringify({
        ...attemptOf(runDir(cwd)),
        attempt: 2,
        flags: { fromStage: "implement" },
        pid: Bun.spawnSync(["true"]).pid,
        processStart: "2026-11-01T00:00:00Z",
        ended: undefined,
        outcome: undefined,
      }),
    );
    await claimLines(runDir(cwd), 2);
    const resumed = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(resumed.exitCode).toBe(0);
    expect(resumed.stderr).toContain(
      "awf: attempt 2 of r1 ended without an ending inside --from-stage implement; this attempt starts there again",
    );
    expect(attemptOf(runDir(cwd), 3)).toMatchObject({
      outcome: "completed",
      flags: { fromStage: "implement" },
    });
    // Through prepareRun's --from-stage: implement and qa, after it, run again.
    const { view } = await readRunLines(runDir(cwd));
    const ran = (name: string) =>
      view.stages[name]?.history.map(({ attempt, outcome }) => [attempt, outcome]);
    expect(ran("implement")).toEqual([
      [1, "succeeded"],
      [3, "succeeded"],
    ]);
    expect(ran("qa")).toEqual([
      [1, "succeeded"],
      [3, "succeeded"],
    ]);
    expect(view.redo).toEqual({ attempt: 3, stage: "implement" });
  });

  test("a continue lists what is recorded, and a completed run is redone only from a stage", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    expect((await awfRun(cwd, ["--id", "r1", "flow.js"])).exitCode).toBe(1);
    rmSync(join(cwd, "fail"));
    const continued = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(continued.exitCode).toBe(0);
    expect(continued.record.value).toBe(2);
    expect(continued.stderr.split("\n")[0]).toBe(
      "awf: fixture/r1 continued · attempt 2 · watch: awf logs fixture/r1",
    );
    expect(continued.stderr.split("\n").slice(1).join("\n")).not.toContain("awf: ");
    expect(continued.stderr).toContain("↺ stage implement · feat/a · attempt 1");

    const done = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(done.exitCode).toBe(2);
    expect(done.stderr).toMatch(
      /^awf: r1 completed; to redo from a stage, --from-stage one of:\n {2}implement {3}feat\/a {3}attempt 1 · just now\n {2}qa {19}attempt 2 · just now$/,
    );
    const redone = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue", "--from-stage", "qa"]);
    expect(redone.exitCode).toBe(0);
    expect(attemptOf(runDir(cwd), 3)).toMatchObject({
      outcome: "completed",
      flags: { fromStage: "qa" },
    });
    const { view } = await readRunLines(runDir(cwd));
    expect(view.stages.qa?.history.map(({ attempt, outcome }) => [attempt, outcome])).toEqual([
      [1, "failed"],
      [2, "succeeded"],
      [3, "succeeded"],
    ]);
    expect(view.redo).toEqual({ attempt: 3, stage: "qa" });
  });

  test("a --from-stage never reached stops: exit 3, and no stage recorded", async () => {
    const cwd = await projectWith(
      staged(
        `report(value, ending) { return ending.kind === "completed" ? undefined : ending.continue; },`,
      ),
    );
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const stopped = await awfRun(cwd, [
      "flow.js",
      "--id",
      "r1",
      "--continue",
      "--from-stage",
      "qaa",
    ]);
    expect(stopped.exitCode).toBe(3);
    expect(stopped.stderr).toContain(
      "awf: nothing is recorded for qaa; the attempt stops if it never reaches it",
    );
    expect(stopped.stderr).toContain("■ stopped: never reached qaa\n  fixture r1 · attempt 2 · ");
    // No one command goes on: a plain continue would reuse every stage, doing nothing.
    expect(stopped.stderr).toMatch(
      /^ {2}go on {4}awf run flow\.js --id r1 --continue --from-stage \{stage\}\n {11}\{stage\} one of:\n {13}implement {3}feat\/a {3}attempt 1 · just now\n {13}qa {19}attempt 1 · just now\n {2}report/m,
    );
    // The ending a workflow's report is given names the stage to choose too.
    expect(readFileSync(join(runDir(cwd), "report.md"), "utf8")).toBe(
      "awf run flow.js --id r1 --continue --from-stage {stage}\n",
    );
    expect(stopped.record).toMatchObject({ outcome: "stopped", reason: "never reached qaa" });
    expect(attemptOf(runDir(cwd), 2)).toMatchObject({
      outcome: "stopped",
      reason: "never reached qaa",
    });
    expect(attemptOf(runDir(cwd), 2)).not.toHaveProperty("stage");
  });

  test("an attempt that ends before it reaches its --from-stage goes on from that stage still", async () => {
    const cwd = await project();
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "flow.js", "--id", "r1", "--continue", "--from-stage", "qa"],
      {
        cwd,
        stderr: (text) => errors.push(text),
        installRuntime: async () => {
          throw new Error("no login");
        },
      },
    );
    expect(exitCode).toBe(1);
    expect(errors).toContain("  go on    awf run flow.js --id r1 --continue --from-stage qa");
  });

  test("a record that no longer fits stops at its stage, and goes on from it", async () => {
    const cwd = await project();
    await awfRun(cwd, ["--run-root", "runs", "--id", "r1", "flow.js"]);
    const dir = join(cwd, "runs", "fixture", "r1");
    rewriteStageLine(dir, "implement", { value: 7 });
    const misfit = await awfRun(cwd, [
      "--run-root",
      "runs",
      "flow.js",
      "--id",
      "r1",
      "--continue",
      "--from-stage",
      "qa",
    ]);
    expect(misfit.exitCode).toBe(3);
    expect(misfit.record).toMatchObject({ outcome: "stopped", stage: "implement" });
    expect(misfit.record.reason).toBe(
      "implement's line no longer fits its result schema:\n  value: expected a string; got a number 7",
    );
    expect(attemptOf(dir, 2)).toMatchObject({ outcome: "stopped", stage: "implement" });
    // The problems sit under the reason, deeper than the rows, so they don't read as rows.
    expect(misfit.stderr).toContain(
      "■ stopped in implement: implement's line no longer fits its result schema:\n    value: expected a string; got a number 7\n  fixture r1 · ",
    );
    expect(misfit.stderr).toContain(
      `  go on    awf run --run-root ${join(cwd, "runs")} flow.js --id r1 --continue --from-stage implement`,
    );
  });

  test("the workflow's id(args) names a new run, and --id overrides it", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(
      join(cwd, "ticket.js"),
      executableModule(
        "return invocation.argv;",
        "return workflow.runId;",
        "id(args) { return args[0]; },",
      ).replace("prepare()", "prepare(invocation)"),
    );
    const derived = await awfRun(cwd, ["ticket.js", "--", "PROJ-1515"]);
    expect(derived.record).toMatchObject({ runId: "PROJ-1515", value: "PROJ-1515" });
    const given = await awfRun(cwd, ["--id", "retry-2", "ticket.js", "--", "PROJ-1515"]);
    expect(given.record).toMatchObject({ runId: "retry-2" });
    const bad = await awfRun(cwd, ["ticket.js", "--", "has space"]);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain('the workflow\'s id(args): "has space" is not a valid id');
  });

  test("the same stop between stages twice says to move the check into the stage", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(
      join(cwd, "flow.js"),
      executableModule(
        "return null;",
        `const doc = await workflow.stage("doc-review", { result: { type: "string" } }, async () => "no-doc");
         if (doc === "no-doc") workflow.stop("the ticket has no doc");
         return doc;`,
      ),
    );
    const first = await awfRun(cwd, ["--id", "r1", "flow.js"]);
    expect(first.exitCode).toBe(3);
    expect(first.stderr).not.toContain("the same stop");
    const second = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(second.exitCode).toBe(3);
    expect(second.stderr).toContain(
      "awf: the same stop as attempt 1; if a stage's value caused it, --from-stage doc-review, and move the check into that stage",
    );
  });

  test("no hint for a stop no reused stage could have caused, nor for another reason", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(
      join(cwd, "early.js"),
      executableModule("return null;", 'return workflow.stop("not ready");'),
    );
    await awfRun(cwd, ["--id", "r1", "early.js"]);
    const again = await awfRun(cwd, ["early.js", "--id", "r1", "--continue"]);
    expect(again.exitCode).toBe(3);
    expect(again.stderr).not.toContain("the same stop");

    await Bun.write(
      join(cwd, "counted.js"),
      executableModule(
        "return null;",
        `await workflow.stage("doc-review", async () => {});
         return workflow.stop("stop " + workflow.attempt);`,
      ),
    );
    await awfRun(cwd, ["--id", "r2", "counted.js"]);
    const other = await awfRun(cwd, ["counted.js", "--id", "r2", "--continue"]);
    expect(other.exitCode).toBe(3);
    expect(other.stderr).not.toContain("the same stop");
  });

  test("an id(args) that throws or returns no string is refused", async () => {
    const cwd = runDirs.tempRunDir();
    for (const [file, body, said] of [
      [
        "throws.js",
        'id() { throw new Error("no ticket"); },',
        "the workflow's id(args) failed: no ticket",
      ],
      [
        "number.js",
        "id() { return 7; },",
        "the workflow's id(args): it returned a number, not a string",
      ],
    ] as const) {
      await Bun.write(join(cwd, file), executableModule("return null;", "return 1;", body));
      const refused = await awfRun(cwd, [file]);
      expect(refused.exitCode).toBe(2);
      expect(refused.stderr).toContain(said);
    }
  });

  test("a failure names its stage and the command that goes on; out.json shows its stages", async () => {
    const cwd = await project();
    await Bun.write(join(cwd, "fail"), "");
    const failed = await awfRun(cwd, ["--id", "r1", "flow.js"]);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("✗ failed in qa: qa broke\n  fixture r1 · ");
    expect(failed.stderr).toContain("  go on    awf run flow.js --id r1 --continue");
    // No terminal drew the stages with their cost, so the closing block would list them; these
    // spent nothing, so have no row.
    expect(failed.stderr).not.toContain("0 agents");
    expect(failed.record).toMatchObject({
      outcome: "failed",
      stage: "qa",
      stages: [
        { stage: "implement", source: "ran", outcome: "succeeded", attempt: 1, summary: "feat/a" },
        { stage: "qa", source: "ran", outcome: "failed", attempt: 1 },
      ],
    });
    expect(failed.record.stages[0]).not.toHaveProperty("value");
    expect(failed.record.accounting).toMatchObject({
      byStage: [{ stage: "implement" }, { stage: "qa" }],
    });
    // The attempt file keeps its ending; its stages are run.jsonl's, its cost its operations'.
    const attempt = attemptOf(runDir(cwd), 1);
    expect(attempt).toMatchObject({ outcome: "failed", stage: "qa" });
    for (const gone of ["stages", "accounting", "unacknowledged", "value"])
      expect(attempt).not.toHaveProperty(gone);

    rmSync(join(cwd, "fail"));
    const continued = await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    expect(continued.record.stages).toEqual([
      {
        stage: "implement",
        source: "reused",
        outcome: "succeeded",
        attempt: 1,
        spanMs: 0,
        summary: "feat/a",
      },
      { stage: "qa", source: "ran", outcome: "succeeded", attempt: 2, spanMs: expect.any(Number) },
    ]);
    expect(continued.stderr).toMatch(
      /^✓ completed · fixture r1 · attempt 2 · \d+s · run: 2 attempts, \d+s$/m,
    );
  });

  test("a stop is awf's to print, and the report hands off what its stages found", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(
      join(cwd, "flow.js"),
      executableModule(
        "return null;",
        `await workflow.stage("doc-review", { result: { type: "string" }, summary: (d) => d }, async () => "docs/a.md");
         return workflow.stop("the doc has open questions");`,
        `present() { throw new Error("present is for a completed run"); },
         report(value, ending) {
           return "# " + ending.kind + " " + value + "\\n\\n" + ending.stages.map((s) => s.stage + ": " + s.value).join("\\n") + "\\n\\n" + ending.reason;
         },`,
      ),
    );
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await cli(["run", "--id", "r1", "flow.js"], {
      cwd,
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
      installRuntime: emptyRuntime,
    });
    expect(exitCode).toBe(3);
    expect(output).toEqual([]);
    expect(errors).toContain("  go on    awf run flow.js --id r1 --continue");
    expect(errors.join("\n")).not.toContain("present");
    expect(readFileSync(join(cwd, ".awf/runs/fixture/r1/report.md"), "utf8")).toBe(
      "# stopped undefined\n\ndoc-review: docs/a.md\n\nthe doc has open questions\n",
    );
  });

  test("a failure that escapes between stages names none", async () => {
    const cwd = runDirs.tempRunDir();
    await Bun.write(
      join(cwd, "flow.js"),
      executableModule(
        "return null;",
        `await workflow.stage("qa", async () => { throw new Error("qa broke"); }).catch(() => undefined);
         throw new Error("after qa");`,
      ),
    );
    const failed = await awfRun(cwd, ["--id", "r1", "flow.js"]);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("✗ failed: after qa\n");
    expect(failed.record).not.toHaveProperty("stage");
  });

  test("a later attempt totals the run, an interrupted one's operations settled as it starts, cost unknown where unread, and drops a stale report", async () => {
    const cwd = runDirs.tempRunDir();
    const flow = (withReport: boolean) =>
      executableModule(
        "return null;",
        `await workflow.stage("qa", async () => {
           if (workflow.attempt < 3) throw new Error("not yet");
         });
         return null;`,
        withReport ? 'report() { return "# a report"; },' : "",
      );
    await Bun.write(join(cwd, "flow.js"), flow(true));
    // Another file, as a fix is often tried: this one writes no report.
    await Bun.write(join(cwd, "fixed.js"), flow(false));
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const dir = join(cwd, ".awf", "runs", "fixture", "r1");
    expect(existsSync(join(dir, "report.md"))).toBe(true);
    await awfRun(cwd, ["flow.js", "--id", "r1", "--continue"]);
    // Attempt 2 as an interruption leaves it: no ending, and an agent's turn with no spend.json.
    reopenAttempt(dir, 2, { pid: 999_999_999 });
    mkdirSync(join(dir, "ops", "worker.1"), { recursive: true });
    writeFileSync(
      join(dir, "ops", "worker.1", "op.json"),
      JSON.stringify({
        version: 1,
        id: "worker.1",
        attempt: 2,
        at: attemptOf(dir, 2).started,
        kind: "turn",
        question: "Check.",
        agent: "worker",
        execution: { harness: "codex", model: "gpt-6-sol" },
        cwd,
      }),
    );
    const third = await awfRun(cwd, ["fixed.js", "--id", "r1", "--continue"]);
    expect(third.exitCode).toBe(0);
    // Settled by the attempt after it, with what could be read: this runtime reads no sessions.
    expect(JSON.parse(readFileSync(join(dir, "ops", "worker.1", "spend.json"), "utf8"))).toEqual({
      version: 1,
      billing: "unknown",
      settledBy: 3,
    });
    // Its usage stays unknown, and the total says so.
    expect(third.stderr).toMatch(/ · run: 3 attempts \(1 interrupted, cost unknown\), \d+s$/m);
    expect(existsSync(join(dir, "report.md"))).toBe(false);
  });

  test("deleting out.json and work/ between attempts changes nothing a continue does", async () => {
    const flow = executableModule(
      "return null;",
      `const plan = await workflow.stage("plan", { result: { type: "string" } }, async () => {
         const planner = await workflow.agents.open({
           key: "planner",
           runtime: "pi",
           skills: [{ path: new URL("./skills/alpha", import.meta.url) }],
         });
         await planner.run({ prompt: "Plan.", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } });
         return "planned";
       });
       return workflow.stage("build", { result: { type: "string" } }, async () => {
         const { existsSync } = await import("node:fs");
         if (existsSync(workflow.cwd + "/fail")) throw new Error("not yet");
         return plan;
       });`,
    );
    let turns = 0;
    const adapter = createFakeAdapter({
      harnesses: ["pi"],
      givesSkills: true,
      script: (context) => ({
        sessionRef: `s-${context.activation.key}`,
        act: async () => {
          turns += 1;
          await submit(context.binding!, { answer: "planned" });
        },
      }),
    });
    const go = async (cwd: string, argv: string[]) => {
      const output: string[] = [];
      const errors: string[] = [];
      const exitCode = await cli(["run", "--json", ...argv], {
        cwd,
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
        installRuntime: async () => ({
          config: {
            aliases: { pi: { harness: "pi", model: "gpt-6-sol" } },
            host: createSingleSessionHostFactory(adapter, spentFromFiles()),
          },
          cleanup: async () => undefined,
        }),
      });
      return { exitCode, record: JSON.parse(output.join("\n")), stderr: errors.join("\n") };
    };
    const continued = async (remove: boolean) => {
      const cwd = await projectWith(flow);
      await Bun.write(
        join(cwd, "skills", "alpha", "SKILL.md"),
        "---\nname: alpha\ndescription: Use when planning.\n---\nPlan well.\n",
      );
      await Bun.write(join(cwd, "fail"), "");
      expect((await go(cwd, ["--id", "r1", "flow.js"])).exitCode).toBe(1);
      const dir = join(cwd, ".awf", "runs", "fixture", "r1");
      expect(existsSync(join(dir, "out.json"))).toBe(true);
      expect(existsSync(join(dir, "work", "skills"))).toBe(true);
      expect(existsSync(join(HOME, ".awf", "skills", "fixture", "r1"))).toBe(true);
      if (remove) {
        rmSync(join(dir, "out.json"));
        rmSync(join(dir, "work"), { recursive: true });
      }
      rmSync(join(cwd, "fail"));
      const before = turns;
      const next = await go(cwd, ["flow.js", "--id", "r1", "--continue"]);
      return { ...next, turns: turns - before };
    };
    const kept = await continued(false);
    const removed = await continued(true);
    expect(kept.exitCode).toBe(0);
    expect(removed.exitCode).toBe(0);
    // The same value, plan reused and no agent asked again, and the same run total.
    expect(removed.record.value).toBe("planned");
    expect(removed.record.value).toEqual(kept.record.value);
    expect(removed.turns).toBe(0);
    expect(kept.turns).toBe(0);
    const entered = (record: { stages: { stage: string; source: string; attempt: number }[] }) =>
      record.stages.map(({ stage, source, attempt }) => [stage, source, attempt]);
    expect(entered(removed.record)).toEqual(entered(kept.record));
    expect(entered(removed.record)).toEqual([
      ["plan", "reused", 1],
      ["build", "ran", 2],
    ]);
    const total = (stderr: string) =>
      /run: 2 attempts, \d+s, (\S+)$/m.exec(stderr)?.[1] ?? "no total";
    expect(total(removed.stderr)).toBe(total(kept.stderr));
    expect(total(kept.stderr)).toMatch(/^~?\$/);
  });

  test("a continued attempt that never starts is ended at no cost, with its own records and the command that goes on", async () => {
    const cwd = await projectWith(
      executableModule(
        "return null;",
        `throw new Error("not yet");`,
        `report(value, ending) { return ending.kind + ": " + ending.reason; },`,
      ),
    );
    const dir = join(cwd, ".awf", "runs", "fixture", "r1");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    expect(readFileSync(join(dir, "report.md"), "utf8")).toBe("failed: not yet\n");
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await cli(["run", "--json", "flow.js", "--id", "r1", "--continue"], {
      cwd,
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
      installRuntime: async () => {
        throw new Error("no login");
      },
    });
    expect(exitCode).toBe(1);
    expect(attemptOf(dir, 2)).toMatchObject({
      outcome: "failed",
      reason: "runtime: no login",
    });
    expect(readFileSync(join(dir, "report.md"), "utf8")).toBe("failed: runtime: no login\n");
    // Its own output record, which --json prints, in place of the earlier attempt's.
    const record = JSON.parse(output.join("\n"));
    expect(record).toMatchObject({ attempt: 2, outcome: "failed", reason: "runtime: no login" });
    expect(JSON.parse(readFileSync(join(dir, "out.json"), "utf8"))).toEqual(record);
    const said = errors.join("\n");
    expect(said).toContain("✗ failed: runtime: no login\n  fixture r1 · attempt 2 · ");
    expect(said).toContain("  go on    awf run flow.js --id r1 --continue");
    expect(said).toContain("  records  .awf/runs/fixture/r1");
    // The closing block says it once.
    expect(said).not.toContain("awf: runtime");
  });

  test("--from-stage refuses a name that can't be a stage's", async () => {
    const cwd = await project();
    const refused = await awfRun(cwd, [
      "flow.js",
      "--id",
      "r1",
      "--continue",
      "--from-stage",
      "QA",
    ]);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain('--from-stage: "QA" is not a stage\'s name');
  });
});

describe("awf run --here", () => {
  const WORKFLOW = "tests/workflows/calling-session/workflow.ts";
  const inHerdr = { HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w1", HERDR_SOCKET_PATH: "/h/herdr.sock" };
  /** `herdr session list --json`, where the caller's session is found by its socket. */
  const sessionList = {
    stdout: JSON.stringify({
      sessions: [
        { name: "default", running: true, socket_path: "/h/herdr.sock" },
        { name: "awf", running: true, socket_path: "/h/sessions/awf/herdr.sock" },
      ],
    }),
    stderr: "",
    exitCode: 0,
    timedOut: false,
  };

  /** A Herdr whose panes show what `screens` says, recording every call but the session list. */
  function fakeHerdr(screens: Record<string, { agent?: string; screen: string }> = {}) {
    const calls: string[][] = [];
    const run: RunProcess = async (input) => {
      if (input.argv[1] === "session") return sessionList;
      const args = input.argv.slice(3);
      calls.push(args);
      const ok = (result: unknown, stdout?: string) => ({
        stdout: stdout ?? JSON.stringify({ result }),
        stderr: "",
        exitCode: 0,
        timedOut: false,
      });
      const [noun, verb, target] = args;
      if (noun === "pane" && verb === "list") {
        return ok({
          panes: Object.entries(screens).map(([pane_id, { agent }]) => ({
            pane_id,
            ...(agent ? { agent } : {}),
            cwd: ROOT,
          })),
        });
      }
      if (noun === "pane" && verb === "read") return ok({}, screens[target!]?.screen ?? "$ ");
      if (noun === "tab" && verb === "create") {
        return ok({ tab: { tab_id: "w1:t9" }, root_pane: { pane_id: "w1:p9" } });
      }
      if (noun === "agent" && (verb === "wait" || verb === "prompt")) {
        return ok({ agent: { agent_status: "idle" } });
      }
      return ok({});
    };
    return { run, calls };
  }

  test("refuses outside a Herdr pane, before asking Herdr anything", async () => {
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", WORKFLOW], {
      cwd: ROOT,
      environment: {},
      herdr: herdr.run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(1);
    expect(errors).toEqual([
      "awf: --here: this session is not in a Herdr pane, so a run cannot drive it. Start the agent in a Herdr pane, or run the workflow from a shell with awf run and no --here.",
    ]);
    expect(herdr.calls).toEqual([]);
  });

  test("under codex's sandbox, names the setting that lets it reach Herdr", async () => {
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", WORKFLOW], {
      cwd: ROOT,
      environment: { ...inHerdr, CODEX_SESSION_ID: "t-1" },
      // The session list reads files; the socket is what the sandbox denies.
      herdr: async (input) =>
        input.argv[1] === "session"
          ? sessionList
          : { stdout: "", stderr: "Error: PermissionDenied", exitCode: 1, timedOut: false },
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain("this session cannot reach Herdr: Error: PermissionDenied");
    expect(errors.join("\n")).toContain("-c sandbox_workspace_write.network_access=true");
  });

  test("refuses a workflow file that is not there", async () => {
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", "nowhere.ts"], {
      cwd: ROOT,
      environment: inHerdr,
      herdr: fakeHerdr().run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(2);
    expect(errors).toEqual([`awf: load: workflow file not found: ${join(ROOT, "nowhere.ts")}`]);
  });

  test("refuses a workflow that will not start, before any tab opens", async () => {
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", WORKFLOW, "--", "bogus"], {
      cwd: ROOT,
      environment: inHerdr,
      herdr: herdr.run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(2);
    expect(errors).toEqual(["awf: prepare: the only argument is --no-helper"]);
    expect(herdr.calls.some((call) => call[0] === "tab")).toBe(false);
  });

  test("refuses a --id that --continue changes its run's arguments, before any tab opens", async () => {
    const cwd = await projectWith(FLAKY);
    await Bun.write(join(cwd, "fail"), "");
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "--here", "flow.js", "--id", "r1", "--continue", "--", "other"],
      {
        cwd,
        environment: inHerdr,
        herdr: herdr.run,
        stderr: (text) => errors.push(text),
      },
    );
    expect(exitCode).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith("awf: ");
    expect(errors[0]).toContain("keeps the arguments");
    expect(herdr.calls.some((call) => call[0] === "tab")).toBe(false);
  });

  test("refuses an --id that is taken, before any tab opens", async () => {
    const cwd = await projectWith(FLAKY);
    await awfRun(cwd, ["--id", "r1", "flow.js"]);
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", "--id", "r1", "flow.js"], {
      cwd,
      environment: inHerdr,
      herdr: herdr.run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith("awf: r1 exists");
    expect(herdr.calls.some((call) => call[0] === "tab")).toBe(false);
  });

  test("starts the run in a new tab with a code, and prints the line to end the turn with", async () => {
    const herdr = fakeHerdr();
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "--here", "--timeout", "20m", WORKFLOW, "--", "--no-helper"],
      {
        cwd: ROOT,
        environment: inHerdr,
        herdr: herdr.run,
        self: ["awf"],
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
      },
    );
    expect(exitCode).toBe(0);
    const code = output.join("\n").split("\n").at(-1)!;
    expect(code).toMatch(/^awf-here-[0-9a-f]{8}$/);
    // The run is named in this shell, by the id the tab is given.
    const id = /^awf: calling-session\/(\S+) started · watch: awf logs calling-session\/\S+$/.exec(
      errors.join("\n"),
    )?.[1];
    expect(id).toBeDefined();
    expect(herdr.calls).toContainEqual([
      "tab",
      "create",
      "--workspace",
      "w1",
      "--cwd",
      ROOT,
      "--label",
      `awf calling-session ${id}`,
      "--no-focus",
    ]);
    // Only awf's own --here is dropped; its other options and the workflow's arguments pass.
    expect(herdr.calls.find((call) => call[1] === "run")).toEqual([
      "pane",
      "run",
      "w1:p9",
      [
        "awf",
        "run",
        "--session",
        code,
        "--id",
        id!,
        "--timeout",
        "20m",
        WORKFLOW,
        "--",
        "--no-helper",
      ]
        .map((arg) => `'${arg}'`)
        .join(" "),
    ]);
  });

  test("an AWF_HERDR_SESSION Herdr can't use is refused in the caller's shell, before any tab", async () => {
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(["run", "--here", WORKFLOW], {
      cwd: ROOT,
      environment: { ...inHerdr, AWF_HERDR_SESSION: "Mine" },
      herdr: herdr.run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(2);
    expect(errors.join("\n")).toContain('AWF_HERDR_SESSION "Mine" is not a Herdr session name');
    expect(herdr.calls).toEqual([]);
  });

  test("the run's tab is told AWF_HERDR_SESSION, which its own environment would not have", async () => {
    const herdr = fakeHerdr();
    const sessions = new Set<string>();
    const exitCode = await cli(["run", "--here", WORKFLOW], {
      cwd: ROOT,
      environment: { ...inHerdr, AWF_HERDR_SESSION: "awf-review" },
      herdr: (input) => {
        if (input.argv[1] === "--session") sessions.add(input.argv[2]!);
        return herdr.run(input);
      },
      self: ["awf"],
      stdout: () => undefined,
    });
    expect(exitCode).toBe(0);
    const created = herdr.calls.find((call) => call[0] === "tab" && call[1] === "create");
    expect(created).toContain("AWF_HERDR_SESSION=awf-review");
    // The tab opens beside the caller, in the caller's session.
    expect([...sessions]).toEqual(["default"]);
  });

  test("the run's tab is told the session's own id, by harness, for a fork of it", async () => {
    const herdr = fakeHerdr();
    const exitCode = await cli(["run", "--here", WORKFLOW], {
      cwd: ROOT,
      environment: { ...inHerdr, CLAUDE_CODE_SESSION_ID: "sess-1" },
      herdr: herdr.run,
      self: ["awf"],
      stdout: () => undefined,
    });
    expect(exitCode).toBe(0);
    const created = herdr.calls.find((call) => call[0] === "tab" && call[1] === "create");
    expect(created).toContain(`AWF_CALLER_SESSIONS=${JSON.stringify({ claude: "sess-1" })}`);
  });

  test("a run whose code no pane shows refuses before it starts", async () => {
    const herdr = fakeHerdr({ "w1:p1": { agent: "claude", screen: "something else" } });
    const errors: string[] = [];
    const runRoot = runDirs.tempRunDir();
    let installed = false;
    const exitCode = await cli(
      ["run", "--session", "awf-here-0123abcd", "--run-root", runRoot, WORKFLOW],
      {
        cwd: ROOT,
        environment: inHerdr,
        herdr: herdr.run,
        callerSearchMs: 50,
        stderr: (text) => errors.push(text),
        installRuntime: async () => {
          installed = true;
          return emptyRuntime();
        },
      },
    );
    expect(exitCode).toBe(1);
    expect(errors).toEqual([
      "awf: --session: no agent pane showed awf-here-0123abcd in its last 200 lines; the calling session puts it there by replying with it",
    ]);
    expect(installed).toBe(false);
    expect(existsSync(runRoot) && readdirSync(runRoot)).toEqual([]);
  });

  test("a run refused before it finds its calling session brings its own tab forward", async () => {
    const herdr = fakeHerdr();
    const errors: string[] = [];
    const exitCode = await cli(["run", "--session", "awf-here-0123abcd", "nowhere.ts"], {
      cwd: ROOT,
      environment: { ...inHerdr, HERDR_TAB_ID: "w1:t2" },
      herdr: herdr.run,
      stderr: (text) => errors.push(text),
    });
    expect(exitCode).toBe(2);
    expect(errors).toEqual([`awf: load: workflow file not found: ${join(ROOT, "nowhere.ts")}`]);
    expect(herdr.calls).toContainEqual(["tab", "focus", "w1:t2"]);
  });

  test("a session another live run drives is refused; a mark its process left behind, or a reused pid's, is not", async () => {
    const herdr = fakeHerdr({ "w1:p1": { agent: "pi", screen: "awf-here-0123abcd" } });
    const runRoot = runDirs.tempRunDir();
    const callers = join(HOME, ".awf", "callers");
    const mark = join(callers, "w1_p1.json");
    const started = processStart(process.pid)!;
    mkdirSync(callers, { recursive: true });
    writeFileSync(mark, JSON.stringify({ pid: process.pid, processStart: started }));
    const errors: string[] = [];
    const exitCode = await cli(
      ["run", "--session", "awf-here-0123abcd", "--run-root", runRoot, WORKFLOW],
      {
        cwd: ROOT,
        environment: { ...inHerdr, HERDR_TAB_ID: "w1:t2" },
        herdr: herdr.run,
        stderr: (text) => errors.push(text),
        installRuntime: emptyRuntime,
      },
    );
    expect(exitCode).toBe(1);
    expect(errors).toEqual([
      `awf: --session: another run (process ${process.pid}) is already driving the session in w1:p1; one run drives a session at a time`,
    ]);
    expect(herdr.calls).toContainEqual(["tab", "focus", "w1:t2"]);
    expect(readdirSync(callers)).toEqual(["w1_p1.json"]);

    const earlier = new Date(Date.parse(started) - 60_000).toISOString();
    for (const left of [
      { pid: 999_999_999, processStart: started },
      { pid: process.pid, processStart: earlier },
    ]) {
      writeFileSync(mark, JSON.stringify(left));
      const second = await cli(
        ["run", "--session", "awf-here-0123abcd", "--run-root", runRoot, WORKFLOW],
        {
          cwd: ROOT,
          environment: inHerdr,
          herdr: herdr.run,
          stderr: () => undefined,
          installRuntime: emptyRuntime,
        },
      );
      // Past the mark, it fails only because the empty runtime has no calling session.
      expect(second).toBe(1);
      expect(existsSync(mark)).toBe(false);
    }
  });

  test("stopping the caller hands it back during the run, with no second message at run end", async () => {
    const herdr = fakeHerdr({ "w1:p1": { agent: "pi", screen: "awf-here-0123abcd" } });
    const root = runDirs.tempRunDir();
    const fixture = join(root, "stop-caller.ts");
    await Bun.write(
      fixture,
      executableModule(
        "return null;",
        `
      await (await workflow.agents.caller({ key: "author" })).close("finished editing");
      workflow.log("caller released");
      return null;
    `,
      ),
    );
    let duringRun = false;
    const adapter = createFakeAdapter({ harnesses: ["pi"], script: () => ({}) });
    const code = await cli(["run", "--session", "awf-here-0123abcd", "--run-root", root, fixture], {
      cwd: ROOT,
      environment: inHerdr,
      herdr: herdr.run,
      stdout: () => undefined,
      stderr: (text) => {
        if (text.includes("caller released")) {
          duringRun = true;
          expect(
            herdr.calls.filter((call) => call[0] === "agent" && call[1] === "prompt"),
          ).toHaveLength(1);
          expect(existsSync(join(HOME, ".awf", "callers", "w1_p1.json"))).toBe(false);
        }
      },
      installRuntime: async () => ({
        config: {
          aliases: {},
          host: {
            ...createSingleSessionHostFactory(adapter),
            caller: { harness: "pi", cwd: ROOT },
          },
        },
        cleanup: async () => undefined,
      }),
    });
    expect(code).toBe(0);
    expect(duringRun).toBe(true);
    const prompts = herdr.calls.filter((call) => call[0] === "agent" && call[1] === "prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]![3]).toContain("stopped using this session.");
    expect(prompts[0]![3]).not.toContain("finished editing");
    expect(prompts[0]![3]).toContain("This session was released from the run");
    expect(herdr.calls.some((call) => call[0] === "pane" && call[1] === "close")).toBe(false);
  });

  test("takes the pane showing its code over, and hands it back with how the run ended", async () => {
    const herdr = fakeHerdr({
      "w1:p1": { agent: "pi", screen: "awf-here-0123abcd" },
      "w1:p2": { agent: "claude", screen: "elsewhere" },
    });
    const output: string[] = [];
    const runRoot = runDirs.tempRunDir();
    let asked: unknown;
    const adapter = createFakeAdapter({
      harnesses: ["pi"],
      givesSkills: true,
      script: (context) => ({
        act: async () => {
          const picking = context.prompt.includes("Pick");
          await submit(
            context.binding!,
            picking ? { number: 4827 } : { number: 4827, agrees: true },
          );
        },
      }),
    });
    const exitCode = await cli(
      [
        "run",
        "--session",
        "awf-here-0123abcd",
        "--run-root",
        runRoot,
        WORKFLOW,
        "--",
        "--no-helper",
      ],
      {
        cwd: ROOT,
        environment: inHerdr,
        herdr: herdr.run,
        stdout: (text) => output.push(text),
        stderr: () => undefined,
        installRuntime: async (_timeout, options) => {
          asked = options.caller;
          return {
            config: {
              aliases: {},
              host: {
                caller: { harness: "pi", cwd: ROOT },
                openRun: (spec) => createSingleSessionHostFactory(adapter).openRun(spec),
              },
            },
            cleanup: async () => undefined,
          };
        },
      },
    );
    expect(exitCode).toBe(0);
    expect(asked).toEqual({
      pane: { paneId: "w1:p1", harness: "pi", cwd: ROOT },
      session: "default",
    });
    expect(output.join("\n")).toContain("pi: picked 4827, recalled 4827 (right)");
    const handedBack = herdr.calls.find((call) => call[0] === "agent" && call[1] === "prompt");
    expect(handedBack?.[2]).toBe("w1:p1");
    expect(handedBack?.[3]).toMatch(
      /^\[awf\] The workflow calling-session, run \S+, completed; its record is .*out\.json\. The run is over and this session is yours; nothing here needs an answer\.$/,
    );
  });
});

async function emptyRuntime() {
  const adapter = createFakeAdapter({ script: () => ({}) });
  return {
    config: { aliases: {}, host: createSingleSessionHostFactory(adapter) },
    cleanup: async () => undefined,
  };
}

function executableModule(prepareBody: string, runBody: string, members = ""): string {
  return `
    export default {
      kind: "awf.workflow/v1",
      meta: { name: "fixture", description: "fixture workflow" },
      async run(workflow, args) { ${runBody} },
      prepare() { ${prepareBody} },
      ${members}
    };
  `;
}

/** Fails while `fail` is in its working directory; returns its run, attempt and args. */
const FLAKY = executableModule(
  "return invocation.argv;",
  `const { existsSync } = await import("node:fs");
   if (existsSync(workflow.cwd + "/fail")) throw new Error("not yet");
   return { runId: workflow.runId, attempt: workflow.attempt, args };`,
).replace("prepare()", "prepare(invocation)");

/** A project folder holding `module` as flow.js. */
async function projectWith(module: string): Promise<string> {
  const cwd = runDirs.tempRunDir();
  await Bun.write(join(cwd, "flow.js"), module);
  return cwd;
}

/** `awf run --json` in `cwd`: its exit code, stderr, record, and whether it installed a runtime. */
async function awfRun(cwd: string, argv: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  let installed = false;
  const exitCode = await cli(["run", "--json", ...argv], {
    cwd,
    stdout: (text) => output.push(text),
    stderr: (text) => errors.push(text),
    installRuntime: async () => {
      installed = true;
      return emptyRuntime();
    },
  });
  const text = output.join("\n");
  return {
    exitCode,
    installed,
    stderr: errors.join("\n"),
    ...(text ? { record: JSON.parse(text) } : {}),
  };
}

/** Rewrites attempt `n` as a crash leaves it, with no ending, and with `fields`. */
function reopenAttempt(runDir: string, n: number, fields: Record<string, unknown> = {}): void {
  const file = join(runDir, "attempts", `${n}.json`);
  const {
    ended: _ended,
    outcome: _outcome,
    reason: _reason,
    stage: _stage,
    ...open
  } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...open, ...fields }));
}

/** Rewrites the run's `stage` lines named `name` with `fields` over their own. */
function rewriteStageLine(dir: string, name: string, fields: Record<string, unknown>): void {
  const file = join(dir, "run.jsonl");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const rewritten = lines.map((text) => {
    const line = JSON.parse(text);
    return JSON.stringify(
      line.kind === "stage" && line.name === name ? { ...line, ...fields } : line,
    );
  });
  writeFileSync(file, `${rewritten.join("\n")}\n`);
}

/** Rewrites a JSON record with `fields` over its own. */
function rewriteJson(file: string, fields: Record<string, unknown>): void {
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...fields }));
}

/** An attempt's record in a run's folder: the first, unless `n` says another. */
function attemptOf(runDir: string, n = 1): Record<string, unknown> {
  return JSON.parse(readFileSync(join(runDir, "attempts", `${n}.json`), "utf8"));
}

/** The run's folder, as a run that did not complete names it. */
function recordsIn(stderr: string): string {
  const matched = /^ {2}records {2}(.+)$/m.exec(stderr);
  if (!matched?.[1]) throw new Error(`missing the run's folder in: ${stderr}`);
  return matched[1];
}

function runtime(adapter: AgentSessionAdapter, accounting?: SessionAccounting): AgentRuntimeConfig {
  return {
    aliases: {
      claude: { harness: "claude", model: "sonnet" },
      codex: { harness: "codex", model: "gpt-6.2-sol" },
    },
    host: createSingleSessionHostFactory(adapter, accounting),
  };
}

/** Each agent's session file holds one request, under the model id the harness logs. */
function spentFromFiles(): SessionAccounting {
  return {
    pollMs: 5,
    stalledMs: 50,
    statusMs: 50,
    async read(execution, sessions) {
      return {
        open: false,
        records: sessions.map((session) => ({
          key: session,
          at: new Date().toISOString(),
          model: execution.model === "sonnet" ? "claude-sonnet-5" : execution.model,
          delegated: false,
          tokens: { input: 1_000, cacheRead: 9_000, cacheWrite: 0, output: 500 },
        })),
      };
    },
    async billing() {
      return "subscription";
    },
  };
}

describe("awf test", () => {
  // A workflow and its tests in a folder outside the repository, with nothing installed there.
  const folder = async () => {
    const dir = runDirs.tempRunDir();
    await Bun.write(
      join(dir, "summarize.ts"),
      `import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

export const SUMMARY = Type.Object({ summary: Type.String() }, { additionalProperties: false });

export default defineWorkflow<{ file: string }, string>({
  meta: { name: "summarize", description: "Summarize a file." },
  async run(workflow, { file }) {
    const agent = await workflow.agents.open({ key: "writer", runtime: "claude" });
    const { outcome } = await agent.run({ prompt: \`Summarize \${file}.\`, schema: SUMMARY });
    if (!outcome.answered) throw new Error(outcome.kind);
    return outcome.value.summary;
  },
  prepare: ({ argv }) => ({ file: argv[0] ?? "README.md" }),
});
`,
    );
    await Bun.write(
      join(dir, "summarize.test.ts"),
      `import { expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import summarize, { SUMMARY } from "./summarize";

test("returns the writer's summary", async () => {
  const run = await testWorkflow(summarize, {
    args: { file: "a.md" },
    agents: { writer: answer(SUMMARY, { summary: "short" }) },
  });
  expect(run.value).toBe("short");
});

test("a summary that is not the writer's fails", async () => {
  const run = await testWorkflow(summarize, {
    args: { file: "a.md" },
    agents: { writer: answer(SUMMARY, { summary: "long" }) },
  });
  expect(run.value).toBe("short");
});
`,
    );
    return dir;
  };
  const awfTest = async (cwd: string, ...argv: string[]) => {
    const output: string[] = [];
    const exitCode = await cli(["test", ...argv], {
      cwd,
      stdout: (text) => output.push(text),
      stderr: (text) => output.push(text),
    });
    return { exitCode, output: output.join("\n") };
  };

  test("runs a workflow's tests in any folder, failing as bun test fails, installing nothing", async () => {
    const dir = await folder();
    const all = await awfTest(dir);
    expect(all.exitCode).toBe(1);
    expect(all.output).toContain("1 pass");
    expect(all.output).toContain("1 fail");
    expect(all.output).toContain("(fail) a summary that is not the writer's fails");

    const passing = await awfTest(dir, "-t", "returns", "--timeout", "10s");
    expect(passing.exitCode).toBe(0);
    expect(passing.output).toContain("1 pass");
    expect(readdirSync(dir).toSorted()).toEqual(["summarize.test.ts", "summarize.ts"]);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
  });

  test("a path is a file or directory, never a filter; one that doesn't exist is refused", async () => {
    const dir = runDirs.tempRunDir();
    for (const sub of ["a", "ab"]) {
      await Bun.write(
        join(dir, sub, "one.test.ts"),
        `import { test } from "bun:test";\ntest("${sub}", () => {});\n`,
      );
    }
    const onlyA = await awfTest(dir, "a");
    expect(onlyA.exitCode).toBe(0);
    expect(onlyA.output).toContain("Ran 1 test across 1 file");
    const missing = await awfTest(dir, "b");
    expect(missing.exitCode).toBe(2);
    expect(missing.output).toContain("no such file or directory: b");
  });

  test("--help prints the usage", async () => {
    const help = await awfTest(runDirs.tempRunDir(), "--help");
    expect(help.exitCode).toBe(0);
    expect(help.output).toStartWith("usage: awf test");
  });

  test("as a command, it exits with the tests' code and leaves their output to the terminal", async () => {
    const dir = await folder();
    const child = Bun.spawn([CLI, "test"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const [code, err] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    expect(err).toContain("1 fail");
  });

  test("a signal to awf alone stops the tests, and leaves no test process behind", async () => {
    const dir = runDirs.tempRunDir();
    await Bun.write(
      join(dir, "slow.test.ts"),
      `import { test } from "bun:test";\ntest("slow", async () => { await Bun.sleep(20_000); }, 30_000);\n`,
    );
    const awf = Bun.spawn([CLI, "test"], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    let tests: number | undefined;
    for (let tries = 0; tests === undefined && tries < 100; tries += 1) {
      await Bun.sleep(50);
      const listed = Bun.spawnSync(["pgrep", "-P", String(awf.pid)])
        .stdout.toString()
        .trim();
      if (listed) tests = Number(listed.split("\n")[0]);
    }
    expect(tests).toBeDefined();
    awf.kill("SIGINT");
    expect(await awf.exited).toBe(130);
    expect(() => process.kill(tests!, 0)).toThrow();
  });

  test("passes on only its own flags", async () => {
    const refused = await awfTest(runDirs.tempRunDir(), "--coverage");
    expect(refused.exitCode).toBe(2);
    expect(refused.output).toContain("unknown option: --coverage");
    expect(refused.output).toContain("usage: awf test");
    expect((await awfTest(runDirs.tempRunDir(), "-t")).output).toContain("-t needs a pattern");
  });
});
