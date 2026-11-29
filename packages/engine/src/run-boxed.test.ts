import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { runOperatorCli } from "./operator-cli";
import { openRun } from "./runs";
import { createTempRunDirs, eventProject } from "./testing";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());

const WORKFLOW = `import { defineWorkflow } from "agentswf/workflow";
export default defineWorkflow({
  meta: { name: "boxed", description: "Returns at once." },
  file: import.meta.path,
  async run() {
    return "done";
  },
});
`;

/** As `awf run --in` marks the run it starts inside its box. */
const IN_A_BOX = { AWF_BOX: "{}" };

async function started(marked: Record<string, string>) {
  const { root, file, home } = eventProject(dirs, "boxed.ts", WORKFLOW);
  const out: string[] = [];
  const awf = (argv: string[]) =>
    runOperatorCli(argv, {
      home,
      environment: { ...process.env, HOME: home, ...marked },
      stdout: (t: string) => out.push(t),
      stderr: () => undefined,
      installRuntime: async () => ({
        config: {
          aliases: {},
          host: createSingleSessionHostFactory(
            createFakeAdapter({ script: () => ({ state: "failed", detail: "no agent opens" }) }),
          ),
        },
        cleanup: async () => undefined,
      }),
    });
  const runRoot = join(root, ".awf", "runs");
  expect(await awf(["run", file, "--id", "r", "--run-root", runRoot])).toBe(0);
  const run = await openRun(runRoot, "boxed", "r");
  out.length = 0;
  expect(await awf(["runs", "boxed/r", "--run-root", runRoot, "--json"])).toBe(0);
  const json = JSON.parse(out.join(""));
  out.length = 0;
  expect(await awf(["runs", "boxed/r", "--run-root", runRoot])).toBe(0);
  const text = out.join("\n");
  const output = JSON.parse(readFileSync(join(run.dir, "out.json"), "utf8"));
  return { run, json, text, output };
}

test("a run in a box says so in run.json, out.json and awf runs: its agents ran in the box", async () => {
  const { run, json, text, output } = await started(IN_A_BOX);
  expect(run.record.boxed).toBe(true);
  expect(output.boxed).toBe(true);
  expect(json.run.boxed).toBe(true);
  expect(text.split("\n")[0]).toContain("in a box");
});

test("a run not boxed says nothing of a box", async () => {
  const { run, json, text, output } = await started({});
  expect(run.record.boxed).toBeUndefined();
  expect(output.boxed).toBeUndefined();
  expect(json.run.boxed).toBeUndefined();
  expect(text).not.toContain("in a box");
});

test("a boxed run continues only in a box, where its workflow's sandboxes are still set aside", async () => {
  const workflow = `import { existsSync, writeFileSync } from "node:fs";
import { defineWorkflow } from "agentswf/workflow";
export default defineWorkflow({
  meta: { name: "boxed", description: "Fails once, after opening a sandbox." },
  file: import.meta.path,
  async run(wf) {
    await wf.sandboxes.open({ key: "box", docker: {} });
    const once = import.meta.path + ".once";
    if (!existsSync(once)) {
      writeFileSync(once, "");
      throw new Error("first attempt");
    }
    return "done";
  },
});
`;
  const { root, file, home } = eventProject(dirs, "boxed.ts", workflow);
  const errors: string[] = [];
  const awf = (argv: string[], marked: Record<string, string> = IN_A_BOX) =>
    runOperatorCli(argv, {
      home,
      environment: { ...process.env, HOME: home, ...marked },
      stdout: () => undefined,
      stderr: (t: string) => errors.push(t),
      installRuntime: async () => ({
        config: {
          aliases: {},
          host: createSingleSessionHostFactory(
            createFakeAdapter({ script: () => ({ state: "failed", detail: "no agent opens" }) }),
          ),
        },
        cleanup: async () => undefined,
      }),
    });
  const runRoot = join(root, ".awf", "runs");
  expect(await awf(["run", file, "--id", "c", "--run-root", runRoot])).not.toBe(0);
  expect(errors.join("\n")).toContain("first attempt");
  const goOn = ["run", file, "--id", "c", "--run-root", runRoot, "--continue"];
  expect(await awf(goOn, {})).toBe(2);
  expect(errors.join("\n")).toContain("run c ran in a box: continue it with --in");
  // Unboxed, the docker sandbox would fail to open: no provider is installed here.
  expect(await awf(goOn)).toBe(0);
});
