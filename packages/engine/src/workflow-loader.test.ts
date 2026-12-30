import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as workflowSurface from "@agentswf/contract/workflow";
import * as typebox from "typebox";
import * as typeboxValue from "typebox/value";
import { loadWorkflowFile } from "./workflow-loader";
import { testWorkflow } from "./workflow-testing";

const folders: string[] = [];

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

test("a workflow in a folder with no node_modules gets the engine's author surface", async () => {
  const folder = await mkdtemp(join(tmpdir(), "awf-surface-"));
  folders.push(folder);
  const file = join(folder, "x.ts");
  await writeFile(
    file,
    `import { defineWorkflow } from "agentswf/workflow";
import TypeDefault, { Type } from "typebox";
import { Value } from "typebox/value";

globalThis.surfaceProbe = { defineWorkflow, Type, TypeDefault, Value };

export default defineWorkflow({
  meta: { name: "outside", description: "A workflow outside the repository." },
  run: async () => Value.Check(Type.String(), "ok"),
  prepare: () => ({}),
});
`,
  );

  const loaded = await loadWorkflowFile("x.ts", folder);

  expect(loaded.workflow.meta.name).toBe("outside");
  const surface = (globalThis as { surfaceProbe?: Record<string, unknown> }).surfaceProbe;
  expect(surface?.defineWorkflow).toBe(workflowSurface.defineWorkflow);
  expect(surface?.Type).toBe(typebox.Type);
  expect(surface?.TypeDefault).toBe(typebox.default);
  expect(surface?.Value).toBe(typeboxValue.Value);
});

test.each([
  [{ name: "has spaces" }, 'meta.name: "has spaces" is not a valid id'],
  [{ name: "../up" }, "meta.name:"],
  [{ name: "ok", version: "1.2" }, 'meta.version: "1.2" is not a semver version'],
  [{ name: "ok", version: 2 }, "meta.version: 2 is not a semver version"],
])("a workflow whose meta %j can't name its runs is refused", async (meta, reason) => {
  const folder = await mkdtemp(join(tmpdir(), "awf-meta-"));
  folders.push(folder);
  await writeFile(
    join(folder, "x.js"),
    `export default {
      kind: "awf.workflow/v1",
      meta: { description: "d", ...${JSON.stringify(meta)} },
      run: async () => null,
      prepare: () => null,
    };`,
  );
  await expect(loadWorkflowFile("x.js", folder)).rejects.toThrow(reason);
});

test("a semver meta.version loads", async () => {
  const folder = await mkdtemp(join(tmpdir(), "awf-meta-"));
  folders.push(folder);
  await writeFile(
    join(folder, "x.js"),
    `export default {
      kind: "awf.workflow/v1",
      meta: { name: "ok", description: "d", version: "1.2.0-rc.1" },
      run: async () => null,
      prepare: () => null,
    };`,
  );
  expect((await loadWorkflowFile("x.js", folder)).workflow.meta.version).toBe("1.2.0-rc.1");
});

test("an AggregateError a workflow file throws keeps its own message; Bun's, a count, is left out", async () => {
  const folder = await mkdtemp(join(tmpdir(), "awf-aggregate-"));
  folders.push(folder);
  const refusal = async (name: string, text: string) => {
    await writeFile(join(folder, name), text);
    return loadWorkflowFile(name, folder).then(
      () => "loaded",
      (error: Error) => error.message,
    );
  };
  expect(await refusal("none.js", 'throw new AggregateError([], "no key is set");')).toBe(
    "no key is set",
  );
  expect(
    await refusal("one.js", 'throw new AggregateError([new Error("A is missing")], "no key");'),
  ).toBe("no key\nA is missing");
  const twice = await refusal("twice.js", "const a = 1;\nconst a = 2;\nconst a = 3;\n");
  expect(twice.split("\n")).toEqual([
    expect.stringContaining("twice.js:2:7: "),
    expect.stringContaining("twice.js:3:7: "),
  ]);
});

test.each([
  [{ runtime: 5 }, "not a runtime: 5; use"],
  [{ runtime: null }, "not a runtime: null; use"],
  [{ runtime: "claude", skills: [5] }, "not a skill source: 5; use"],
])("an agent opened with %j is refused, saying what it may be", async (wrong, reason) => {
  const opening = workflowSurface.defineWorkflow({
    meta: { name: "opening", description: "opens an agent wrongly" },
    async run(wf) {
      await wf.agents.open({ key: "a", ...wrong } as never);
      return null;
    },
  });
  const run = await testWorkflow(opening, {});
  expect(() => run.value).toThrow(reason);
});
