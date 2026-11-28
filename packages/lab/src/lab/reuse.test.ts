import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LAB_SIDE_FILES } from "./reuse";

describe("the lab's side of the reuse key", () => {
  test("names the code that makes a trial's record, run facts included, and each file is there", () => {
    expect(LAB_SIDE_FILES).toContain("trial.ts");
    expect(LAB_SIDE_FILES).toContain("run-logs.ts");
    // Whose fault a trial's ending was, and its agents' reach, are in its record too.
    expect(LAB_SIDE_FILES).toContain("blame.ts");
    expect(LAB_SIDE_FILES).toContain("reach.ts");
    for (const file of LAB_SIDE_FILES) expect(existsSync(join(import.meta.dir, file))).toBe(true);
  });
});
