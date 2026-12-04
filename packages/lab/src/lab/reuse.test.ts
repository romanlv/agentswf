import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CaseInfo } from "./dataset";
import { checkTargetFile } from "./eval-files";
import { buildCases, reuseKey } from "./reuse";
import { readLimits, resolveSettings } from "./trial-settings";

describe("the reuse key: what a kept trial must match", () => {
  const base = {
    version: "3.2.0",
    params: { model: "a", helpdesk: "none" },
    input: "0".repeat(64),
    settings: resolveSettings({ sandbox: { by: "workflow" } } as never),
    awf: "0.2.0",
  };
  const key = reuseKey(base);

  test("a patch or build part keeps it; a major, minor or pre-release tag changes it", () => {
    expect(reuseKey({ ...base, version: "3.2.1" })).toBe(key);
    expect(reuseKey({ ...base, version: "3.2.0+typo" })).toBe(key);
    expect(reuseKey({ ...base, version: "3.3.0" })).not.toBe(key);
    expect(reuseKey({ ...base, version: "4.2.0" })).not.toBe(key);
    const tagged = reuseKey({ ...base, version: "3.2.0-tone" });
    expect(tagged).not.toBe(key);
    expect(reuseKey({ ...base, version: "3.2.4-tone" })).toBe(tagged);
    expect(reuseKey({ ...base, version: "3.2.0-other" })).not.toBe(tagged);
  });

  test("agentswf's version, a parameter, a setting or the built case changes it; their order doesn't", () => {
    expect(reuseKey({ ...base, awf: "0.2.1" })).not.toBe(key);
    expect(reuseKey({ ...base, params: { ...base.params, model: "b" } })).not.toBe(key);
    expect(reuseKey({ ...base, params: { helpdesk: "none", model: "a" } })).toBe(key);
    const limited = resolveSettings(
      { sandbox: { by: "workflow" } } as never,
      readLimits(["workflow=5m"]),
    );
    expect(reuseKey({ ...base, settings: limited })).not.toBe(key);
    const boxed = resolveSettings({} as never);
    expect(reuseKey({ ...base, settings: boxed })).not.toBe(key);
    expect(reuseKey({ ...base, input: "1".repeat(64) })).not.toBe(key);
  });

  test("sandbox.read changes it, as written; an empty one keeps a target's kept trials", () => {
    const boxed = reuseKey({ ...base, settings: resolveSettings({} as never) });
    const read = (paths: string[]) =>
      reuseKey({ ...base, settings: resolveSettings({ sandbox: { read: paths } } as never) });
    expect(read([])).toBe(boxed);
    expect(read(["../../../notes"])).not.toBe(boxed);
    expect(read(["../../../notes", "../../../notes"])).toBe(read(["../../../notes"]));
    expect(read(["../../../other"])).not.toBe(read(["../../../notes"]));
  });

  test("a loop's id stands in for the version, matched whole", () => {
    const start = reuseKey({ ...base, version: "loop desk 2026-11-29T00:00:00.000Z" });
    expect(start).not.toBe(key);
    expect(reuseKey({ ...base, version: "loop desk 2026-11-29T00:00:00.000Z try 1" })).not.toBe(
      start,
    );
    expect(reuseKey({ ...base, version: "loop desk 2026-11-30T00:00:00.000Z" })).not.toBe(start);
  });
});

describe("a trial's sandbox and limits, resolved", () => {
  test("nothing given: the lab's box, srt, everything closed; 10m, 30m, 10m", () => {
    expect(resolveSettings({} as never)).toEqual({
      sandbox: {
        by: "lab",
        provider: "srt",
        network: { agents: [], code: [], webSearch: false, sockets: [] },
      },
      limits: { setup: "10m", workflow: "30m", after: "10m" },
    });
  });

  test("by workflow takes no provider; --limit wins over target.ts's limits, phase by phase", () => {
    const resolved = resolveSettings(
      {
        sandbox: { by: "workflow", provider: "srt", network: { agents: ["a.example"] } },
        limits: { setup: "2m", workflow: "5m" },
      } as never,
      readLimits(["workflow=1h"]),
    );
    expect(resolved.sandbox).toEqual({
      by: "workflow",
      network: { agents: ["a.example"], code: [], webSearch: false, sockets: [] },
    });
    expect(resolved.limits).toEqual({ setup: "2m", workflow: "1h", after: "10m" });
  });

  test("--limit refuses an unknown phase, a bad duration and a phase twice", () => {
    expect(() => readLimits(["body=5m"])).toThrow("the phase setup, workflow, after");
    expect(() => readLimits(["workflow=soon"])).toThrow("a number and a unit");
    expect(() => readLimits(["workflow=5m", "workflow=6m"])).toThrow("workflow is given twice");
    expect(readLimits(["setup=90s", "after=2m"])).toEqual({ setup: "90s", after: "2m" });
  });

  test("sandbox.read is the box's: refused under by workflow, and as an absolute path", () => {
    const target = (sandbox: object) => ({
      version: "1.0.0",
      workflow: { $function: true },
      setup: { $function: true },
      sandbox,
    });
    expect(() => checkTargetFile("t.ts", target({ by: "workflow", read: ["../x"] }))).toThrow(
      'sandbox.read is what the lab\'s box reads, and needs by: "lab"',
    );
    expect(() => checkTargetFile("t.ts", target({ read: ["/x"] }))).toThrow(
      "sandbox.read /x: give a path relative to target.ts",
    );
    expect(() => checkTargetFile("t.ts", target({ read: ["~/x"] }))).toThrow("relative to");
    const taken = checkTargetFile("t.ts", target({ read: ["../x", "../x"] }));
    expect(resolveSettings(taken).sandbox).toMatchObject({ by: "lab", read: ["../x"] });
    const workflow = checkTargetFile("t.ts", target({ by: "workflow", read: [] }));
    expect(resolveSettings(workflow).sandbox).not.toHaveProperty("read");
  });
});

describe("a run's built cases", () => {
  test("two cases naming different parts of shared/ get different folders and digests", () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-reuse-")));
    try {
      const data = join(top, "ds");
      mkdirSync(join(data, "shared/history"), { recursive: true });
      writeFileSync(join(data, "shared/history/01.bundle"), "one");
      writeFileSync(join(data, "shared/history/02.bundle"), "two");
      const info = (name: string, shared: string[]) =>
        ({ name, dir: join(data, "cases", name), key: { shared } }) as unknown as CaseInfo;
      const { built, drop } = buildCases(
        data,
        [info("early", ["history/01.bundle"]), info("late", ["history"])],
        top,
      );
      expect(built.get("early")!.dir).not.toBe(built.get("late")!.dir);
      expect(built.get("early")!.input).not.toBe(built.get("late")!.input);
      drop();
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });
});
