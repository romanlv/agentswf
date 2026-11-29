import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git";
import { outOfScope } from "./loop-code";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-loop-code-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("what a try may edit", () => {
  // A repository whose code folder holds a project in `app/`, its evals/ at `app/evals`.
  test("edit's globs are relative to the folder holding evals/; a file outside it is out of scope", () => {
    const top = join(scratch, "repo");
    mkdirSync(join(top, "app"), { recursive: true });
    writeFileSync(join(top, ".gitignore"), "*.log\n");
    git(top, ["init", "-q"]);
    const changed = ["app/workflow.ts", "app/days.ts", "app/notes.md", "lib.ts", "app/debug.log"];
    for (const path of changed) writeFileSync(join(top, path), "x\n");
    const problems = outOfScope(
      top,
      changed,
      {
        evals: "app/evals",
        project: "app",
        top,
        edit: { allow: ["*.ts"], deny: ["days.ts"] },
      },
      [],
    );
    expect(problems).toEqual([
      "app/days.ts: edit.deny has days.ts",
      "app/notes.md: not in edit.allow",
      "lib.ts: outside the project, which edit's globs are relative to",
      "app/debug.log: a file git ignores",
    ]);
  });
});
