import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DoctorResultJson } from "@agentswf/contract/records";
import type { ProcessInput, ProcessResult, RunProcess } from "@agentswf/harness";
import { doctorCommand } from "./doctor-command";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const dir = (prefix: string) => {
  const path = mkdtempSync(join(tmpdir(), prefix));
  made.push(path);
  return path;
};

/** A `PATH` holding claude and codex, which is all doctor looks for to know them installed. */
const bin = dir("awf-doctor-bin-");
for (const name of ["claude", "codex"])
  writeFileSync(join(bin, name), "#!/bin/sh\n", { mode: 0o755 });

const answered = (stdout: string): ProcessResult => ({
  stdout,
  stderr: "",
  exitCode: 0,
  timedOut: false,
});

/** Claude logged in only where its token is set; codex logged in. Every command, as it was run. */
function machine(calls: ProcessInput[]): RunProcess {
  return async (input) => {
    const process = input as ProcessInput;
    calls.push(process);
    if (process.argv[0] === "codex") return answered("Logged in using ChatGPT");
    const loggedIn = process.env?.CLAUDE_CODE_OAUTH_TOKEN !== undefined;
    return answered(
      JSON.stringify(
        loggedIn
          ? { loggedIn, authMethod: "oauth_token", apiProvider: "firstParty" }
          : { loggedIn },
      ),
    );
  };
}

async function doctor(argv: string[], cwd: string, environment: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: ProcessInput[] = [];
  const code = await doctorCommand(
    argv,
    cwd,
    { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
    { environment, run: machine(calls) },
  );
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

test("checks the installed harnesses in the environment a woken run gets, naming each fix", async () => {
  const project = dir("awf-doctor-project-");
  const shell = {
    HOME: "/home/e",
    PATH: bin,
    CLAUDE_CODE_OAUTH_TOKEN: "shell-only",
    GH_TOKEN: "x",
  };
  const failing = await doctor([], project, shell);
  expect(failing.code).toBe(1);
  expect(failing.out.split("\n")).toEqual([
    "credentials    ready",
    `claude login   not ready: Claude subscription authentication is required (claude.ai login or \`claude setup-token\`); \`claude auth status\` reads as unknown. A woken run gets none of the waker's tokens or settings: logins come from the project's .env, and ${project} has none. The waker has CLAUDE_CODE_OAUTH_TOKEN, which a woken run does not get`,
    "codex login    ready",
    "pi login       skipped: pi is not on the PATH a woken run gets",
    "cursor login   skipped: cursor-agent is not on the PATH a woken run gets",
    "herdr session  skipped: awf starts Herdr session awf itself when a run needs it",
  ]);
  // Exactly the woken environment: the shell's token and its other variables are not in it.
  const claude = failing.calls.find((call) => call.argv[0] === "claude")!;
  expect(claude.env).toMatchObject({ HOME: "/home/e", PATH: bin });
  expect(claude.env?.GH_TOKEN).toBeUndefined();
  expect(claude.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();

  writeFileSync(join(project, ".env"), "CLAUDE_CODE_OAUTH_TOKEN=from-env\n");
  const ready = await doctor(["--json"], project, shell);
  expect(ready.code).toBe(0);
  const json = JSON.parse(ready.out) as DoctorResultJson;
  expect(json.v).toBe(1);
  expect(json.checks.map((each) => [each.harness ?? each.check, each.result])).toEqual([
    ["credentials", "ready"],
    ["claude", "ready"],
    ["codex", "ready"],
    ["pi", "skipped"],
    ["cursor", "skipped"],
    ["session", "skipped"],
  ]);
  expect(ready.calls.find((call) => call.argv[0] === "claude")?.env).toMatchObject({
    CLAUDE_CODE_OAUTH_TOKEN: "from-env",
  });
});

test("--harness checks only those named, installed or not; --cwd names the project", async () => {
  const project = dir("awf-doctor-project-");
  writeFileSync(join(project, ".env"), "OPENAI_API_KEY=sk-metered\n");
  const named = await doctor(
    ["--harness", "codex", "--harness", "pi", "--cwd", project],
    dir("awf-doctor-elsewhere-"),
    { PATH: "/nowhere" },
  );
  expect(named.code).toBe(1);
  expect(named.out.split("\n")).toEqual([
    "credentials    not ready: subscription runtime refused metered credential environment: OPENAI_API_KEY",
    "codex login    ready",
    "pi login       skipped: pi's login is per provider, and each agent's model names its own",
    "herdr session  skipped: awf starts Herdr session awf itself when a run needs it",
  ]);
});

test("refuses what it does not take", async () => {
  const project = dir("awf-doctor-project-");
  const unknown = await doctor(["--harness", "gemini", "--json"], project, {});
  expect(unknown.code).toBe(2);
  expect(JSON.parse(unknown.out)).toMatchObject({ v: 1, code: "usage" });
  expect(unknown.err).toContain("unknown harness gemini: one of claude, codex, pi, cursor");
  expect((await doctor(["--run-root", project], project, {})).err).toContain(
    "doctor takes no --run-root",
  );
  expect((await doctor(["--harness"], project, {})).err).toContain("--harness needs a name");
});
