// A workflow whose agents are in .md files, as an author outside this repository has it: in a folder with
// nothing installed, under `awf check`, `awf test` and `awf run`. Agents are scripted; no harness starts.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { OPERATOR_ALIASES } from "../packages/engine/src/operator-aliases";
import { runOperatorCli } from "../packages/engine/src/operator-cli";
import { submit } from "../packages/engine/src/testing";
import { createSingleSessionHostFactory } from "../packages/harness/src/single-session-host";
import { createFakeAdapter } from "../packages/harness/src/testing/fake";

const ROOT = join(import.meta.dir, "..");
// Each test starts a few processes, which a busy machine takes its time over.
setDefaultTimeout(60_000);

const AWF = join(ROOT, "packages/agentswf/src/awf.ts");

let folder: string;
beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "awf-definitions-")));
  mkdirSync(join(folder, "home"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A copy of an example in a project of its own, with `edits` made to its files. */
function project(name: string, example: string, edits: Record<string, [string, string]> = {}) {
  const dir = join(folder, name);
  cpSync(join(ROOT, "examples", example), dir, { recursive: true });
  for (const [file, [from, to]] of Object.entries(edits)) {
    const text = readFileSync(join(dir, file), "utf8");
    expect(text).toContain(from);
    writeFileSync(join(dir, file), text.replace(from, to));
  }
  return dir;
}

/** A home of its own, to see what a command leaves there. */
const homeOf = (dir: string) => `${dir}-home`;

async function awf(dir: string, ...argv: string[]) {
  mkdirSync(homeOf(dir), { recursive: true });
  const child = Bun.spawn([process.execPath, "--no-env-file", AWF, ...argv], {
    cwd: dir,
    env: { ...process.env, HOME: homeOf(dir) },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

const PLAIN = `import { readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

const ANSWER = typed(Type.Object({ answer: Type.Integer() }));
const solver = readAgent(new URL("./solver.md", import.meta.url), {
  events: { "sum.asked": { input: typed(Type.Object({ sum: Type.String() })), output: ANSWER } },
});

export default defineWorkflow({
  meta: { name: "sums", description: "Ask one agent for a sum." },
  async run(wf) {
    const agent = await wf.agents.open({ key: "solver", ...solver.open });
    const { outcome } = await agent.run(solver.turn("sum.asked", { sum: "17 * 23" }));
    return outcome.answered ? outcome.value : null;
  },
});
`;
const SOLVER = `---
runtime: claude
on:
  - event: sum.asked
    prompt: What is {sum}?
---

You do sums.
`;

/** A project with one plain workflow, and its agent's file. */
function sums(name: string, solver = SOLVER): string {
  const dir = join(folder, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "sums.ts"), PLAIN);
  writeFileSync(join(dir, "solver.md"), solver);
  return dir;
}

/** `awf run`, in this process, on an agent that answers from a script. */
async function run(dir: string) {
  const adapter = createFakeAdapter({
    harnesses: ["claude"],
    script: ({ binding }) => ({ act: async () => void (await submit(binding!, { answer: 391 })) }),
  });
  const out: string[] = [];
  const err: string[] = [];
  const code = await runOperatorCli(["run", "sums.ts"], {
    cwd: dir,
    home: join(folder, "home"),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    installRuntime: async () => ({
      config: { aliases: OPERATOR_ALIASES, host: createSingleSessionHostFactory(adapter) },
      cleanup: async () => undefined,
    }),
  });
  return { code, stdout: out.join("\n"), stderr: err.join("\n"), turns: adapter.turns };
}

test("awf run runs a workflow whose agent is in a file, from a folder with nothing installed", async () => {
  const { code, stdout, stderr, turns } = await run(sums("plain"));
  expect({ code, stderr }).toMatchObject({ code: 0 });
  expect(JSON.parse(stdout)).toMatchObject({ value: { answer: 391 } });
  expect(turns).toHaveLength(1);
  expect(turns[0]!.prompt).toContain("What is 17 * 23?");
});

test.each([
  ["event", "event: sum.asked", "event: sum.aksed", '4: unknown event "sum.aksed"; did you mean'],
  [
    "runtime",
    "runtime: claude",
    "runtime: cluade",
    "2: unknown runtime alias: cluade; there is claude, codex",
  ],
  [
    "effort",
    "runtime: claude",
    "runtime: { alias: claude, effort: hihg }",
    '2: claude has no effort "hihg"',
  ],
  [
    "harness",
    "runtime: claude",
    "runtime: { harness: clod, model: x }",
    '2: unknown harness "clod"',
  ],
  [
    "skill",
    "runtime: claude",
    "runtime: claude\nskills:\n  - { repo: superpowers, skill: x }",
    "4: skill repo superpowers is neither",
  ],
])(
  "awf run refuses a wrong %s at its line, before any agent opens",
  async (name, from, to, says) => {
    const dir = sums(`wrong-${name}`, SOLVER.replace(from, to));
    const { code, stderr, turns } = await run(dir);
    expect(code).not.toBe(0);
    expect(stderr).toContain(`solver.md:${says}`);
    expect(turns).toHaveLength(0);
    expect(existsSync(join(dir, ".awf"))).toBe(false);
  },
);

test.each(["branch-review", "qa"])(
  "examples/%s passes awf check, and its tests awf test",
  async (name) => {
    const dir = project(name, name);
    expect(await awf(dir, "check", "workflow.ts")).toEqual({
      stdout: `${name}: nothing wrong\n`,
      stderr: "",
      code: 0,
    });
    // It started nothing, and left nothing behind, there or at home, where Bun keeps its cache.
    const left = readdirSync(homeOf(dir), { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(homeOf(dir), join(entry.parentPath, entry.name)))
      .filter((path) => !/^(\.bun|Library\/Caches\/bun)\//.test(path));
    expect(left).toEqual([]);
    expect(readdirSync(dir)).toEqual(readdirSync(join(ROOT, "examples", name)));
    const tested = await awf(dir, "test");
    const failed = / [1-9]\d* fail/.test(tested.stderr) ? tested.stderr : "";
    expect({ code: tested.code, failed }).toEqual({ code: 0, failed: "" });
    expect(tested.stderr).toContain(" pass");
  },
);

test("awf check tells every problem of every file, by file and line", async () => {
  const dir = project("qa-wrong", "qa", {
    "tester.md": ["{case.title}", "{case.titel}"],
    "planner.md": ["event: pr.ready", "event: pr.raedy"],
    "message-router.md": ["model: jev", "model: jve"],
  });
  const { stdout, stderr, code } = await awf(dir, "check", "workflow.ts");
  expect({ stdout, code }).toEqual({ stdout: "", code: 1 });
  expect(stderr.trimEnd().split("\n")).toEqual([
    'message-router.md:3: unknown decision model "jve"; there is jev',
    'planner.md:5: unknown event "pr.raedy"; did you mean "pr.ready"?',
    'tester.md:25: unknown placeholder "case.titel"; did you mean "case.title"?; for the text itself write \\{case.titel}',
  ]);
});

test("a test of a workflow with a wrong file fails, saying what is wrong", async () => {
  const dir = project("qa-untested", "qa", {
    "tester.md": ["event: case.failed", "event: case.faield"],
  });
  const { stderr, code } = await awf(dir, "test");
  expect(code).toBe(1);
  expect(stderr).toContain(
    'tester.md:13: unknown event "case.faield"; did you mean "case.failed"?',
  );
});

test("a syntax error is told with its file, line and column, an imported file's too", async () => {
  const dir = join(folder, "syntax");
  mkdirSync(dir);
  writeFileSync(join(dir, "x.ts"), 'import "./y";\n');
  writeFileSync(join(dir, "y.ts"), "const a = 1;\nconst b = ;\n");
  expect((await awf(dir, "check", "x.ts")).stderr).toContain("y.ts:2:11: Unexpected ;");
  writeFileSync(join(dir, "y.ts"), "const a = 1;\nconst a = 2;\nconst b = 1;\nconst b = 2;\n");
  const { stderr } = await awf(dir, "check", "x.ts");
  expect(stderr).toContain('y.ts:2:7: "a" has already been declared');
  expect(stderr).toContain('y.ts:4:7: "b" has already been declared');
});

test("awf check finds what loading refuses in a workflow with no files, and says how it is used", async () => {
  const dir = join(folder, "no-files");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "x.ts"),
    `import { defineWorkflow } from "agentswf/workflow";
export default defineWorkflow({
  meta: { name: "x", description: "d" },
  file: import.meta.path,
  events: { "a:b": { type: "object", properties: {} } },
  async run() { return null; },
} as never);
`,
  );
  const wrong = await awf(dir, "check", "x.ts");
  expect(wrong.code).toBe(1);
  expect(wrong.stderr).toContain("a:b");
  expect((await awf(dir, "check", "gone.ts")).stderr).toContain("workflow file not found");
  for (const argv of [[], ["x.ts", "y.ts"], ["--json", "x.ts"]]) {
    const { code, stderr } = await awf(dir, "check", ...argv);
    expect(code).toBe(2);
    expect(stderr).toContain("usage: awf check <workflow.ts>");
  }
});

test("a workflow that reads no file doesn't load the YAML parser", async () => {
  const dir = sums("lazy");
  const probe = (file: string) => `
import { loadWorkflowFile } from ${JSON.stringify(join(ROOT, "packages/engine/src/workflow-loader.ts"))};
await loadWorkflowFile(${JSON.stringify(file)}, ${JSON.stringify(dir)});
console.log(Object.keys(require.cache).some((path) => path.includes("/yaml/")));
`;
  writeFileSync(
    join(dir, "plain.ts"),
    `import { defineWorkflow } from "agentswf/workflow";
export default defineWorkflow({ meta: { name: "p", description: "d" }, async run() { return null; } });
`,
  );
  for (const [file, loaded] of [
    ["plain.ts", "false"],
    ["sums.ts", "true"],
  ] as const) {
    writeFileSync(join(dir, "probe.ts"), probe(file));
    const child = Bun.spawnSync([process.execPath, join(dir, "probe.ts")], { cwd: dir });
    expect(child.stdout.toString().trim()).toBe(loaded);
  }
});
