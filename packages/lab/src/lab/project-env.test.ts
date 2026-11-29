import { describe, expect, test } from "bun:test";
import { envFolder } from "./project-env";

describe("the folder whose .env a command reads", () => {
  test("the shell's, unless -C names another, wherever the flag stands", () => {
    expect(envFolder("/work", ["run", "--yes"])).toBe("/work");
    expect(envFolder("/work", ["-C", "desk", "run"])).toBe("/work/desk");
    expect(envFolder("/work", ["runs", "-C", "/else/desk"])).toBe("/else/desk");
    expect(envFolder("/work", ["run", "-C"])).toBe("/work");
  });
});
