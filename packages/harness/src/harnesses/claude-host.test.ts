import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentLaunch } from "../capabilities/agent-launch";
import { HARNESSES } from "../spec";

let root: string;
let cwd: string;
let environment: Record<string, string>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "awf-claude-host-"));
  cwd = join(root, "repo", "package");
  mkdirSync(cwd, { recursive: true });
  environment = { HOME: root, CLAUDE_CONFIG_DIR: join(root, "state") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (path: string, value: unknown) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(value));
};
const settingsOf = (argv: readonly string[]) => {
  expect(argv.filter((arg) => arg === "--settings")).toHaveLength(1);
  return JSON.parse(argv[argv.indexOf("--settings") + 1]!);
};
const launch = (
  placement: "tui" | "headless",
  agent: { occupant?: unknown; boxed?: boolean; wfa?: string } = {},
) => agentLaunch("claude", { cwd, ...agent }, placement, environment);

test("a host claude runs in auto mode and denies what would ask, whatever the operator's settings", async () => {
  const claude = HARNESSES.claude;
  const pane = (await launch("tui", { wfa: "/doors/a/wfa" })).args;
  const launchArgs = (await launch("headless", { wfa: "/doors/a/wfa" })).args;
  const headless = { model: "m", sessionHint: "s", launchArgs };
  for (const { argv } of [
    claude.interactive({ model: "m" }, pane, "s"),
    claude.interactiveResume!("s", { model: "m" }, pane),
    claude.headlessTurn("prompt", headless),
    claude.resumeTurn!("prompt", "s", headless),
  ]) {
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("auto");
    expect(settingsOf(argv)).toMatchObject({
      permissions: { denyInsteadOfPrompting: true, allow: ["Bash(/doors/a/wfa *)"] },
      crossSessionInbound: "refuse",
    });
    expect(argv).toContain("--append-system-prompt");
  }
});

test("a claude in a sandbox or a box keeps its home's mode", async () => {
  for (const agent of [{ occupant: {} }, { boxed: true }]) {
    const { args } = await launch("tui", agent);
    expect(args).not.toContain("--permission-mode");
    expect(args.join(" ")).toContain("denyInsteadOfPrompting");
  }
});

test("only a pane on the host is told not to ask for the folder's trust", async () => {
  expect((await launch("tui")).env).toEqual({ CLAUDE_CODE_SANDBOXED: "1" });
  expect((await launch("headless")).env).toEqual({});
  expect((await launch("tui", { occupant: {} })).env).toEqual({});
});

test("a pane's claude goes without the project's MCP servers nobody has decided on", async () => {
  write("repo/.mcp.json", { mcpServers: { above: {}, approved: {} } });
  write("repo/package/.mcp.json", { mcpServers: { here: {}, trusted: {}, refused: {} } });
  write("state/settings.json", { enabledMcpjsonServers: ["approved"] });
  write("repo/package/.claude/settings.local.json", {
    enabledMcpjsonServers: ["trusted"],
    disabledMcpjsonServers: ["refused"],
  });
  const disabled = async () => {
    const { argv } = HARNESSES.claude.interactive({}, (await launch("tui")).args);
    return settingsOf(argv).disabledMcpjsonServers;
  };
  expect((await disabled()).sort()).toEqual(["above", "here"]);

  write("state/settings.json", { enableAllProjectMcpServers: true });
  expect(await disabled()).toBeUndefined();
});

test("a broken .mcp.json or settings file is claude's to report, not a failed launch", async () => {
  writeFileSync(join(cwd, ".mcp.json"), "{ nope");
  expect((await launch("tui")).args).toContain("--permission-mode");
});
