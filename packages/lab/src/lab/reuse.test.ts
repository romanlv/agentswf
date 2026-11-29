import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeDigest, LAB_SIDE_FILES } from "./reuse";
import { openCaseWorkspace } from "./workspace";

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

describe("ignore, in the reuse key until versions decide it", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A project in git with code, docs, a docs-like sibling, and an evals/ with a config. */
  function project(config: Record<string, unknown> = {}) {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-reuse-")));
    roots.push(top);
    const root = join(top, "project");
    for (const dir of ["docs", "docs-extra", "evals/ds/cases"])
      mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, "workflow.ts"), "export const code = 1;\n");
    writeFileSync(join(root, "docs/notes.md"), "round 1\n");
    writeFileSync(join(root, "docs-extra/x.md"), "x\n");
    writeFileSync(join(root, "evals/ds/trial.ts"), "export default {};\n");
    writeFileSync(join(root, "evals/ds/grading.ts"), "export default {};\n");
    writeFileSync(
      join(root, "evals/awf-lab.config.ts"),
      `import { defineLab } from ${JSON.stringify(join(import.meta.dir, "../env/index.ts"))};
export default defineLab(${JSON.stringify({ store: join(top, "store"), ...config })});\n`,
    );
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    const place = { env: { PATH: process.env.PATH ?? "" }, tmp: top };
    const workspace = () => openCaseWorkspace(join(root, "evals"), join(top, "home"), place);
    return { root, workspace };
  }

  test("a change under an ignored folder keeps the digest; one beside it or outside changes it", () => {
    const { root, workspace } = project({ ignore: ["docs/**"] });
    const before = codeDigest(root, workspace());
    writeFileSync(join(root, "docs/notes.md"), "round 2\n");
    expect(codeDigest(root, workspace())).toBe(before);
    writeFileSync(join(root, "docs-extra/x.md"), "y\n");
    const sibling = codeDigest(root, workspace());
    expect(sibling).not.toBe(before);
    writeFileSync(join(root, "workflow.ts"), "export const code = 2;\n");
    expect(codeDigest(root, workspace())).not.toBe(sibling);
  });

  test("without it, a change to docs changes the digest; grading.ts never does, trial.ts always", () => {
    const { root, workspace } = project();
    const before = codeDigest(root, workspace());
    writeFileSync(join(root, "evals/ds/grading.ts"), "export default { changed: true };\n");
    expect(codeDigest(root, workspace())).toBe(before);
    writeFileSync(join(root, "docs/notes.md"), "round 2\n");
    const docs = codeDigest(root, workspace());
    expect(docs).not.toBe(before);
    writeFileSync(join(root, "evals/ds/trial.ts"), "export default { changed: true };\n");
    expect(codeDigest(root, workspace())).not.toBe(docs);
  });
});
