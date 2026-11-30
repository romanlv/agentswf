import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CaseInfo, type DatasetInfo, readEachCase } from "./dataset";
import { buildCase, keepFiles, searchFolder } from "./folders";

const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-folders-")));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const MARKER = "harbor-violet-pepper-anvil";
let count = 0;
function folder(): string {
  const dir = join(top, String(++count));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A data folder with `shared/` holding a policy and a history of two bundles, and one case. */
function dataset(shared?: string): { data: string; info: CaseInfo } {
  const data = join(folder(), "ds");
  const caseDir = join(data, "cases/c1");
  mkdirSync(join(caseDir, "input"), { recursive: true });
  mkdirSync(join(data, "shared/history"), { recursive: true });
  writeFileSync(join(data, "shared/policy.md"), "the shared policy");
  writeFileSync(join(data, "shared/history/01.bundle"), "one");
  writeFileSync(join(data, "shared/history/02.bundle"), "two");
  writeFileSync(join(caseDir, "input/policy.md"), "the case's policy");
  writeFileSync(join(caseDir, "input/email.json"), "{}");
  writeFileSync(
    join(caseDir, "key.md"),
    `---\nmarker: ${MARKER}\n${shared === undefined ? "" : `shared: ${shared}\n`}---\n`,
  );
  const [read] = readEachCase({ dataDir: data } as DatasetInfo);
  if (!read || !("info" in read)) throw new Error(`no case: ${JSON.stringify(read)}`);
  return { data, info: read.info };
}

/** Every file of a built case folder, relative to it. */
function built(data: string, info: CaseInfo): string[] {
  const target = join(data, "..", "built");
  mkdirSync(target);
  buildCase(data, info, target);
  return [...new Bun.Glob("**").scanSync({ cwd: target, dot: true })].sort();
}

describe("the built case folder", () => {
  test("holds all of shared/ without shared in the key, the case's input/ over it", () => {
    const { data, info } = dataset();
    expect(built(data, info)).toEqual([
      "email.json",
      "history/01.bundle",
      "history/02.bundle",
      "policy.md",
    ]);
    expect(readFileSync(join(data, "../built/policy.md"), "utf8")).toBe("the case's policy");
  });

  test("holds only the files and folders shared names, at their paths; a folder whole", () => {
    const one = dataset("[history/01.bundle]");
    expect(built(one.data, one.info)).toEqual(["email.json", "history/01.bundle", "policy.md"]);
    const whole = dataset("[history]");
    expect(built(whole.data, whole.info)).toEqual([
      "email.json",
      "history/01.bundle",
      "history/02.bundle",
      "policy.md",
    ]);
    const policy = dataset("[policy.md]");
    expect(built(policy.data, policy.info)).toEqual(["email.json", "policy.md"]);
    expect(readFileSync(join(policy.data, "../built/policy.md"), "utf8")).toBe("the case's policy");
  });

  test("holds none of shared/ with shared: [], and refuses a path shared/ doesn't hold", () => {
    const none = dataset("[]");
    expect(built(none.data, none.info)).toEqual(["email.json", "policy.md"]);
    const missing = join(folder(), "ds");
    mkdirSync(join(missing, "cases/c1"), { recursive: true });
    mkdirSync(join(missing, "shared"));
    writeFileSync(
      join(missing, "cases/c1/key.md"),
      `---\nmarker: ${MARKER}\nshared: [history/03.bundle]\n---\n`,
    );
    expect(readEachCase({ dataDir: missing } as DatasetInfo)).toEqual([
      {
        name: "c1",
        problem: `case c1's key.md names shared history/03.bundle, which ${join(missing, "shared")} doesn't hold`,
      },
    ]);
  });
});

describe("symlinks", () => {
  test("buildCase refuses a case file that is a symlink, as to the case's own key", () => {
    const dir = folder();
    const caseDir = join(dir, "ds/cases/c1");
    mkdirSync(join(caseDir, "input"), { recursive: true });
    writeFileSync(join(caseDir, "key.md"), `marker: ${MARKER}`);
    symlinkSync(join(caseDir, "key.md"), join(caseDir, "input/notes.md"));
    const info = { name: "c1", dir: caseDir, key: {} } as CaseInfo;
    expect(() => buildCase(join(dir, "ds"), info, join(dir, "target"))).toThrow("a symlink");
    expect(existsSync(join(dir, "target/notes.md"))).toBe(false);
  });

  test("the marker search reads through a file symlink, and a folder link that loops ends", () => {
    const dir = folder();
    const key = join(dir, "key.md");
    writeFileSync(key, `marker: ${MARKER}`);
    const scratch = join(dir, "scratch");
    mkdirSync(join(scratch, "sub"), { recursive: true });
    symlinkSync(key, join(scratch, "notes.md"));
    symlinkSync(scratch, join(scratch, "sub/loop"));
    const found = searchFolder(scratch, { marker: MARKER, keyFiles: [] }, "scratch");
    expect(found).toContain("the marker in scratch/notes.md");
  });

  test("keep copies a symlink's file, and never a path outside the scratch folder", () => {
    const dir = folder();
    const scratch = join(dir, "scratch");
    mkdirSync(scratch);
    writeFileSync(join(dir, "outside.txt"), "outside");
    writeFileSync(join(dir, "target.txt"), "the file itself");
    symlinkSync(join(dir, "target.txt"), join(scratch, "report.md"));
    const target = join(dir, "kept");
    const kept = keepFiles(scratch, ["*.md", "../outside.txt"], target);
    expect(kept).toEqual(["report.md"]);
    expect(lstatSync(join(target, "report.md")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(target, "report.md"), "utf8")).toBe("the file itself");
  });
});
