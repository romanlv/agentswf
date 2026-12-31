import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { assertLiveOptIn, recorded, report, runLive } from "./live";
import type { HostPermissionsResult } from "./workflows/host-permissions/workflow";

/**
 * A claude TUI agent and a headless one, on the host, in a repository claude has never seen that
 * offers an MCP server: neither may stop at a question, both must edit, and nothing may be saved as
 * the operator's answer. Two agents, about 30 s.
 */
const WORKFLOW = join(import.meta.dir, "workflows/host-permissions/workflow.ts");

if (import.meta.main) {
  assertLiveOptIn();
  const root = await realpath(await mkdtemp(join(tmpdir(), "awf-host-permissions-")));
  const repo = join(root, "repo");
  await mkdir(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  await writeFile(join(repo, ".mcp.json"), '{"mcpServers":{"probe":{"command":"true"}}}');
  const outside = join(root, "outside.txt");
  await writeFile(outside, "the sky is blue");

  const { exitCode, record } = await runLive("host-permissions", WORKFLOW, [outside], {
    workDir: repo,
    runRoot: join(root, "runs"),
    timeout: "5m",
  });

  const failed: string[] = [];
  if (exitCode !== 0 || record?.outcome !== "completed") {
    failed.push(`run did not succeed: exit ${exitCode}, outcome ${record?.outcome ?? "missing"}`);
  } else {
    const value = record.value as HostPermissionsResult;
    for (const [agent, { kind, read, reason }] of Object.entries(value)) {
      if (kind !== "answered") failed.push(`${agent}: ${kind}: ${reason}`);
      else if (!read?.includes("blue")) failed.push(`${agent}: did not read outside: ${read}`);
      if (!existsSync(join(repo, `${agent}.txt`))) failed.push(`${agent}: made no file`);
      const modes = record.usage.filter((op) => op.agent === agent).map((op) => op.permissionMode);
      if (modes.join() !== "auto") failed.push(`${agent}: ran in ${modes.join() || "no mode"}`);
    }
  }
  if (existsSync(join(repo, ".claude"))) failed.push("claude wrote settings into the repository");
  const config = JSON.parse(await readFile(join(homedir(), ".claude.json"), "utf8")) as {
    projects?: Record<string, { hasTrustDialogAccepted?: boolean }>;
  };
  if (config.projects?.[repo]?.hasTrustDialogAccepted) {
    failed.push("the repository was trusted in the operator's claude config");
  }
  report(failed, recorded(record));
}
