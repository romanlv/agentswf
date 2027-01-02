import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseRow, record } from "../json";
import { harnessState } from "../state";
import { CLAUDE_DENIES } from "./claude-settings";
import type { HostLaunch, HostLaunchPlace } from "./define";

const REFUSED_CALLS =
  "Nobody is here to answer a permission prompt, so a call that would ask for one is refused instead. " +
  "If a shell command is refused because it could not be read or checked, you may send the same command " +
  "again in plainer shell syntax. Do not work around any other refusal: go on without that call, and " +
  "say in your answer what was refused if it matters to the work.";

/**
 * claude with nobody to answer it, outside a sandbox: always in auto mode, where a bare launch
 * takes the operator's own default, so one workflow could edit on one machine and not on another.
 *
 * A pane also asks before its first prompt, which `-p` never does. `CLAUDE_CODE_SANDBOXED` stands
 * in for the folder's trust, for this process alone: answered in the pane, claude would write it
 * into the operator's own config. A refused MCP server would be written into the repository's
 * settings the same way, so those nobody has decided on are named here instead.
 *
 * Auto mode ignores the launch's `--allowed-tools Bash` and has a model check most commands, so the
 * agent's own `wfa` is allowed by its exact path: a wildcard before it is not honoured, and no rule
 * matches a heredoc, so a JSON answer still waits on that check (claude 2.1.358).
 */
export async function claudeHostLaunch({
  cwd,
  wfa,
  placement,
  environment,
}: HostLaunchPlace): Promise<HostLaunch> {
  const undecided = placement === "tui" ? await undecidedMcpServers(cwd, environment) : [];
  const settings = {
    permissions: { ...CLAUDE_DENIES.permissions, ...(wfa ? { allow: [`Bash(${wfa} *)`] } : {}) },
    ...(undecided.length > 0 ? { disabledMcpjsonServers: undecided } : {}),
  };
  return {
    args: [
      "--permission-mode",
      "auto",
      "--append-system-prompt",
      REFUSED_CALLS,
      "--settings",
      JSON.stringify(settings),
    ],
    env: placement === "tui" ? { CLAUDE_CODE_SANDBOXED: "1" } : {},
  };
}

/**
 * The servers `.mcp.json` offers in `cwd` or above it that no settings file there, nor the
 * operator's, enables or refuses. An approval claude would not read leaves its question on the
 * screen, which stops the start by name; one missed here would turn off a server in use.
 */
async function undecidedMcpServers(
  cwd: string,
  environment: HostLaunchPlace["environment"],
): Promise<string[]> {
  const offered = new Set<string>();
  const decided = new Set<string>();
  const settings = [join(harnessState(environment).claude, "settings.json")];
  for (let at = cwd; ; at = dirname(at)) {
    const { mcpServers } = await jsonFile(join(at, ".mcp.json"));
    for (const name of Object.keys(record(mcpServers) ?? {})) offered.add(name);
    settings.push(join(at, ".claude", "settings.json"), join(at, ".claude", "settings.local.json"));
    if (dirname(at) === at) break;
  }
  if (offered.size === 0) return [];
  for (const file of settings) {
    const { enableAllProjectMcpServers, enabledMcpjsonServers, disabledMcpjsonServers } =
      await jsonFile(file);
    if (enableAllProjectMcpServers === true) return [];
    for (const names of [enabledMcpjsonServers, disabledMcpjsonServers]) {
      if (Array.isArray(names)) for (const name of names) decided.add(String(name));
    }
  }
  return [...offered].filter((name) => !decided.has(name));
}

/** A file's JSON object; empty where there is none, or none claude could read either. */
async function jsonFile(path: string): Promise<Record<string, unknown>> {
  return parseRow(await readFile(path, "utf8").catch(() => "")) ?? {};
}
