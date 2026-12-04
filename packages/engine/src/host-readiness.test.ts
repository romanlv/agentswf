import { expect, test } from "bun:test";
import type { RunLogLine } from "@agentswf/contract/records";
import type { ProcessResult, RunProcess } from "@agentswf/harness";
import { checkHost, recordedNeeds } from "./host-readiness";

const answered = (stdout: string, exitCode = 0): ProcessResult => ({
  stdout,
  stderr: "",
  exitCode,
  timedOut: false,
});

/** Claude and codex logged in as given, Herdr listing `sessions`; every command it was asked. */
function machine(
  {
    claude = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" } as object,
    codex = "Logged in using ChatGPT",
    sessions = [] as { name: string; running: boolean }[],
  } = {},
  calls: string[] = [],
): RunProcess {
  return async ({ argv }) => {
    calls.push(argv.join(" "));
    if (argv[0] === "claude") return answered(JSON.stringify(claude));
    if (argv[0] === "codex") return answered(codex);
    if (argv[0] === "herdr") return answered(JSON.stringify({ sessions }));
    return answered("", 127);
  };
}

test("checks credentials, each harness's login and the session a woken run would be refused for", async () => {
  const calls: string[] = [];
  const checks = await checkHost(
    { harnesses: ["claude", "codex", "pi"], session: true },
    { ANTHROPIC_API_KEY: "sk", AWF_HERDR_SESSION: "journal" },
    machine(
      { claude: { loggedIn: false }, sessions: [{ name: "journal", running: false }] },
      calls,
    ),
    (harness) => `note for ${harness}`,
  );
  expect(checks).toEqual([
    {
      check: "credentials",
      result: "not-ready",
      reason: "subscription runtime refused metered credential environment: ANTHROPIC_API_KEY",
    },
    {
      check: "login",
      harness: "claude",
      result: "not-ready",
      reason:
        "Claude subscription authentication is required (claude.ai login or `claude setup-token`); `claude auth status` reads as unknown. note for claude",
    },
    { check: "login", harness: "codex", result: "ready" },
    {
      check: "login",
      harness: "pi",
      result: "skipped",
      reason: "pi's login is per provider, and each agent's model names its own",
    },
    {
      check: "session",
      result: "not-ready",
      reason:
        "Herdr session journal is not running, and awf starts only sessions named awf or awf-…; start it with `herdr --session journal server`",
    },
  ]);
});

test("a session awf starts itself is not asked of Herdr; another is ready when it runs", async () => {
  const calls: string[] = [];
  const own = await checkHost({ harnesses: [], session: true }, {}, machine({}, calls));
  expect(own).toEqual([
    { check: "credentials", result: "ready" },
    {
      check: "session",
      result: "skipped",
      reason: "awf starts Herdr session awf itself when a run needs it",
    },
  ]);
  expect(calls).toEqual([]);
  const running = await checkHost(
    { harnesses: [], session: true },
    { AWF_HERDR_SESSION: "journal" },
    machine({ sessions: [{ name: "journal", running: true }] }),
  );
  expect(running.at(-1)).toEqual({ check: "session", result: "ready" });
  const badName = await checkHost(
    { harnesses: [], session: true },
    { AWF_HERDR_SESSION: "Not A Name" },
    machine(),
  );
  expect(badName.at(-1)).toMatchObject({ result: "not-ready" });
  expect(badName.at(-1)?.reason).toContain("is not a Herdr session name awf uses");
});

test("a run's needs are the harnesses its agents opened or ran on, and a TUI among them; not the calling session's", () => {
  const at = { version: 1, attempt: 1, at: "2026-12-04T00:00:00Z" };
  const operation = (harness: string, placement?: string, caller?: true) => ({
    ...at,
    kind: "operation-failed",
    of: "turn",
    callPath: [],
    agent: "a",
    operationId: "o",
    execution: {
      harness,
      model: "m",
      ...(placement ? { placement } : {}),
      ...(caller ? { caller } : {}),
    },
    error: "x",
  });
  const lines = (each: object[]) => each as RunLogLine[];
  expect(
    recordedNeeds(
      lines([
        { ...at, kind: "agent-opened", agent: "a", callPath: [], harness: "codex", cwd: "/r" },
        operation("cursor", "headless"),
        operation("claude", undefined, true),
      ]),
    ),
  ).toEqual({ harnesses: ["codex", "cursor"], session: false });
  // An operation names no placement for a TUI: that is the default.
  expect(recordedNeeds(lines([operation("claude")]))).toEqual({
    harnesses: ["claude"],
    session: true,
  });
  expect(recordedNeeds([])).toEqual({ harnesses: [], session: false });
});
