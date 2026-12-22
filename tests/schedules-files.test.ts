// An agent's `repeat` from a folder with nothing installed: what only the machine can tell of it is
// told by `awf check`, at its line.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runOperatorCli } from "../packages/engine/src/operator-cli";

const root = mkdtempSync(join(tmpdir(), "awf-repeat-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a repeat's cron that is none is told at its line", async () => {
  const dir = join(root, "watch");
  mkdirSync(join(dir, ".awf"), { recursive: true });
  writeFileSync(
    join(dir, "watcher.md"),
    `---
runtime: codex
on:
  - event: progress
    repeat: { cron: "0 25 * * *" }
    do: progress
---

## progress

Since {since}.
`,
  );
  writeFileSync(
    join(dir, "workflow.ts"),
    `import { readAgent } from "agentswf/definitions";
import { defineWorkflow, Tick } from "agentswf/workflow";

export const watcher = readAgent(new URL("./watcher.md", import.meta.url), {
  events: { progress: { input: Tick } },
});

export default defineWorkflow({
  meta: { name: "watch", description: "Repeats a task." },
  async run() {
    return null;
  },
});
`,
  );
  const err: string[] = [];
  const code = await runOperatorCli(["check", "workflow.ts"], {
    home: join(root, "home"),
    environment: {},
    cwd: dir,
    stdout: () => undefined,
    stderr: (text) => err.push(text),
  });
  expect(code).toBe(1);
  expect(err.join()).toContain('watcher.md:5: cron "0 25 * * *"');
});
