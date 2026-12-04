import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { awfArgv, awfCommand } from "../shared/runner";
import { boxNetwork, boxPaths, boxSpec, heldOutOf, hiddenOf, writeBoxSpec } from "./box";
import type { CaseWorkspace } from "./workspace";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "ignore" });

/** A project with a key, an ignored `.env`, its git history, and a store. */
function project() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-box-")));
  roots.push(top);
  const root = join(top, "project");
  const evals = join(root, "evals");
  const caseDir = join(evals, "ds/cases/a");
  mkdirSync(join(caseDir, "key"), { recursive: true });
  mkdirSync(join(root, "node_modules/dep"), { recursive: true });
  writeFileSync(join(root, "workflow.ts"), "export const code = true;\n");
  writeFileSync(join(root, ".gitignore"), ".env\nnode_modules/\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  writeFileSync(join(root, "node_modules/dep/index.js"), "module.exports = 1;\n");
  writeFileSync(join(evals, "ds/target.ts"), "export default {};\n");
  writeFileSync(join(caseDir, "key.md"), "the key\n");
  writeFileSync(join(caseDir, "key/answer.txt"), "the answer\n");
  mkdirSync(join(caseDir, "input"), { recursive: true });
  writeFileSync(join(caseDir, "input/email.json"), "{}\n");
  mkdirSync(join(evals, "ds/cases/b/input"), { recursive: true });
  writeFileSync(join(evals, "ds/cases/b/input/email.json"), "{}\n");
  mkdirSync(join(evals, "ds/shared"), { recursive: true });
  writeFileSync(join(evals, "ds/shared/policy.md"), "the policy\n");
  mkdirSync(join(evals, "ds/graders"), { recursive: true });
  writeFileSync(join(evals, "ds/grading.ts"), "export default {};\n");
  writeFileSync(join(evals, "ds/graders/tone.ts"), "export default {};\n");
  // Another dataset, its eval folder its data folder; a helper beside the eval folders; the config.
  mkdirSync(join(evals, "other/cases/c/input"), { recursive: true });
  mkdirSync(join(evals, "other/shared"), { recursive: true });
  writeFileSync(join(evals, "other/target.ts"), "export default {};\n");
  writeFileSync(join(evals, "other/brief.md"), "the brief\n");
  writeFileSync(join(evals, "other/cases/c/input/email.json"), "{}\n");
  writeFileSync(join(evals, "other/shared/policy.md"), "the other policy\n");
  writeFileSync(join(evals, "case-files.ts"), "export const read = true;\n");
  writeFileSync(join(evals, "awf-lab.config.ts"), "export default {};\n");
  // An older lab's fixtures, tracked, holding a key: hidden only by `ignore`.
  mkdirSync(join(root, "datasets/old"), { recursive: true });
  writeFileSync(join(root, "datasets/old/key.json"), "the old key\n");
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  const store = join(top, "store");
  mkdirSync(store);
  writeFileSync(join(store, "record.json"), "{}\n");
  const ds = join(evals, "ds");
  const workspace: CaseWorkspace = {
    evals,
    project: root,
    root,
    store,
    labHome: join(top, "lab-home"),
    configFile: join(evals, "awf-lab.config.ts"),
    ignore: ["datasets", "docs/**"],
    reuseDays: 14,
    concurrency: 1,
    allowance: 90,
    from: {
      store: "default",
      ignore: "default",
      reuseDays: "default",
      concurrency: "default",
      allowance: "default",
    },
    loops: [],
    datasets: [
      {
        name: "ds",
        eval: { value: ds, from: ds },
        data: { value: ds, from: ds },
        params: {},
        definedIn: [ds],
      },
    ],
  };
  const trial = { data: ds, dir: caseDir };
  return { top, root, evals, caseDir, store, workspace, trial };
}

const commit = (cwd: string) => {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
};

/**
 * The project with repositories of its own inside it, untracked, its own `.env` ignored, and a
 * bare one; and two other places its code may be: a worktree of it, and a package in it.
 */
function withRepositories() {
  const at = project();
  const { top, root } = at;
  const inner = join(root, "vendor/inner");
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(inner, ".gitignore"), ".env\n");
  writeFileSync(join(inner, ".env"), "INNER_SECRET=1\n");
  writeFileSync(join(inner, "code.ts"), "export const inner = 1;\n");
  git(inner, "init", "-q");
  commit(inner);
  const mirror = join(root, "mirror.git");
  git(top, "clone", "-q", "--bare", root, mirror);
  const worktree = join(top, "wt");
  git(root, "worktree", "add", "-q", worktree);
  const pkg = join(root, "pkg");
  mkdirSync(pkg);
  writeFileSync(join(pkg, "index.ts"), "export const pkg = 1;\n");
  return { ...at, inner, mirror, worktree, pkg };
}

describe("what git keeps in the code folder", () => {
  test("a repository inside it is hidden as the code folder is, a bare one whole", () => {
    const { root, inner, mirror, workspace } = withRepositories();
    const hidden = hiddenOf(root, workspace);
    for (const path of [join(inner, ".git"), join(inner, ".env"), mirror]) {
      expect(hidden).toContain(path);
    }
    expect(hidden.some((path) => join(inner, "code.ts").startsWith(path))).toBe(false);
  });

  test("a worktree's or a package's: the repository's .git it leads to", () => {
    const { root, worktree, pkg, workspace } = withRepositories();
    expect(hiddenOf(worktree, { ...workspace, root: worktree })).toContain(join(root, ".git"));
    expect(hiddenOf(pkg, { ...workspace, root: pkg })).toContain(join(root, ".git"));
  });

  test("git's own GIT_* variables in the lab's environment change nothing; a git that fails refuses", () => {
    const { root, inner, workspace } = withRepositories();
    const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
    try {
      process.env.GIT_DIR = "/nowhere";
      expect(hiddenOf(root, workspace)).toContain(join(root, ".env"));
      // Another repository's, whose rules don't ignore the project's .env.
      process.env.GIT_DIR = join(inner, ".git");
      process.env.GIT_WORK_TREE = inner;
      expect(hiddenOf(root, workspace)).toContain(join(root, ".env"));
    } finally {
      for (const [name, value] of [
        ["GIT_DIR", saved.dir],
        ["GIT_WORK_TREE", saved.tree],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    writeFileSync(join(root, ".git/index"), "not an index");
    expect(() => hiddenOf(root, workspace)).toThrow("git ls-files failed in");
  });
});

/**
 * The project, and beside it what `sandbox.read` may name: a sibling repository holding another
 * workflow's evals, an ignored `.env` and build, and an untracked repository of its own inside; a
 * worktree of it; and a folder outside git.
 */
function withSiblings() {
  const at = project();
  const { top, root } = at;
  mkdirSync(join(root, "lib"), { recursive: true });
  writeFileSync(join(root, "lib/util.ts"), "export const util = 1;\n");
  commit(root);
  const sibling = join(top, "sibling");
  const rev = join(sibling, "evals/rev");
  const inner = join(sibling, "vendor/inner");
  for (const dir of [
    join(sibling, "notes"),
    join(sibling, "build"),
    join(sibling, "node_modules/dep"),
    join(rev, "cases/x/key"),
    join(rev, "cases/x/input"),
    join(rev, "cases/y"),
    join(rev, "graders"),
    inner,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  const files: Record<string, string> = {
    ".gitignore": ".env\nbuild/\nnode_modules/\n",
    ".env": "SIBLING_SECRET=1\n",
    "notes/a.md": "a note\n",
    "build/out.js": "built\n",
    "node_modules/dep/index.js": "module.exports = 1;\n",
    "evals/awf-lab.config.ts": "export default {};\n",
    "evals/rev/target.ts": "export default {};\n",
    "evals/rev/grading.ts": "export default {};\n",
    "evals/rev/graders/g.ts": "export default {};\n",
    "evals/rev/brief.md": "the brief\n",
    "evals/rev/cases/x/key.md": "the sibling's key\n",
    "evals/rev/cases/x/key/answer.txt": "the sibling's answer\n",
    "evals/rev/cases/x/input/i.json": "{}\n",
    // A key named in another case, which a Mac's disk finds as key.md.
    "evals/rev/cases/y/KEY.md": "the sibling's other key\n",
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(sibling, path), text);
  git(sibling, "init", "-q");
  commit(sibling);
  // A repository inside, untracked: its own git, not the sibling's, says what it ignores.
  writeFileSync(join(inner, ".gitignore"), ".env\n");
  writeFileSync(join(inner, ".env"), "INNER_SECRET=1\n");
  writeFileSync(join(inner, "code.ts"), "export const inner = 1;\n");
  git(inner, "init", "-q");
  commit(inner);
  // And a bare one, whose files git lists as any others'.
  git(top, "clone", "-q", "--bare", sibling, join(sibling, "mirror.git"));
  const worktree = join(top, "sib-wt");
  git(sibling, "worktree", "add", "-q", worktree);
  writeFileSync(join(worktree, ".env"), "WORKTREE_SECRET=1\n");
  const plain = join(top, "plain");
  mkdirSync(plain);
  writeFileSync(join(plain, "a.md"), "outside git\n");
  const place = { yours: join(root, "evals/ds/target.ts"), column: "", top: root };
  place.column = place.yours;
  return { ...at, sibling, rev, inner, worktree, plain, place };
}

describe("the lab's box with sandbox.read", () => {
  test("a sibling repository is hidden in as a root: its .git, what git ignores, its evals' keys and grading files, an inner repository's", () => {
    const { root, sibling, rev, inner, workspace, trial, place } = withSiblings();
    const paths = boxPaths(["../../../sibling"], place, root, workspace, trial);
    expect(paths.read).toEqual([sibling]);
    for (const path of [
      join(sibling, ".git"),
      join(sibling, ".env"),
      join(sibling, "build"),
      join(rev, "cases/x/key.md"),
      join(rev, "cases/x/key"),
      join(rev, "grading.ts"),
      join(rev, "graders"),
      join(rev, "brief.md"),
      join(sibling, "evals/awf-lab.config.ts"),
      join(inner, ".git"),
      join(inner, ".env"),
      join(rev, "cases/y/KEY.md"),
      join(sibling, "mirror.git"),
    ]) {
      expect(paths.hide).toContain(path);
    }
    for (const path of [
      join(sibling, "node_modules"),
      join(sibling, "notes"),
      join(rev, "target.ts"),
      join(rev, "cases/x/input"),
      join(inner, "code.ts"),
    ]) {
      expect(paths.hide.some((hidden) => path.startsWith(hidden))).toBe(false);
    }
  });

  test("a worktree hides its .git file, its own gitdir and the main repository's", () => {
    const { root, sibling, worktree, workspace, trial, place } = withSiblings();
    const paths = boxPaths(["../../../sib-wt"], place, root, workspace, trial);
    expect(paths.hide).toContain(join(worktree, ".git"));
    expect(paths.hide).toContain(join(worktree, ".env"));
    expect(paths.hide).toContain(join(sibling, ".git"));
  });

  test("the code folder's hiding still holds over a read that names it", () => {
    const { root, evals, caseDir, workspace, trial, place } = withSiblings();
    const paths = boxPaths(["../.."], place, root, workspace, trial);
    expect(paths.read).toEqual([root]);
    for (const path of [
      join(caseDir, "key.md"),
      join(evals, "ds/cases/b"),
      join(evals, "ds/grading.ts"),
      join(root, ".git"),
      join(root, ".env"),
    ]) {
      expect(paths.hide).toContain(path);
    }
  });

  test("refuses a path outside git, missing, git-ignored, or in a case, a grading file, a hidden folder", () => {
    const { root, workspace, trial, place } = withSiblings();
    const refusal = (path: string) => {
      try {
        boxPaths([path], place, root, workspace, trial);
        return "taken";
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(refusal("../../../plain")).toContain("is in no git repository");
    expect(refusal("../../../nowhere")).toContain("sandbox.read ../../../nowhere: no folder at");
    expect(refusal("../../../sibling/build")).toContain("git ignores");
    expect(refusal("../../../sibling/evals/rev/cases/x/input")).toContain("it lies in ");
    expect(refusal("../../../sibling/evals/rev/graders")).toContain("which grades trials");
    expect(refusal("cases/b/input")).toContain("the box hides");
    expect(refusal("../../../sibling/.git")).toContain("is in no git repository");
  });

  test("a path in your repository is read as each column's code holds it; one outside, the same folder", () => {
    const { top, root, sibling, workspace, trial, place } = withSiblings();
    const copy = join(top, "copy");
    git(top, "clone", "-q", root, copy);
    const column = { ...place, column: join(copy, "evals/ds/target.ts") };
    const paths = boxPaths(["../../lib", "../../../sibling"], column, copy, workspace, trial);
    expect(paths.read).toEqual([join(copy, "lib"), sibling]);
  });
  test("a read that is a cases folder hides its keys, matched on the whole path", () => {
    const { root, rev, workspace, trial, place } = withSiblings();
    const paths = boxPaths(["../../../sibling/evals/rev/cases"], place, root, workspace, trial);
    expect(paths.read).toEqual([join(rev, "cases")]);
    for (const path of [
      join(rev, "cases/x/key.md"),
      join(rev, "cases/x/key"),
      join(rev, "cases/y/KEY.md"),
    ]) {
      expect(paths.hide).toContain(path);
    }
  });

  test("a read in your repository beside a package's code is read in a loop's copy in the store", () => {
    const { top, workspace, trial } = withSiblings();
    // A repository whose code folder is a package, its skills at the top.
    const repo = join(top, "mono");
    const pkg = join(repo, "packages/app");
    mkdirSync(join(repo, ".agents"), { recursive: true });
    mkdirSync(join(pkg, "evals/ds"), { recursive: true });
    writeFileSync(join(repo, ".agents/skill.md"), "a skill\n");
    writeFileSync(join(pkg, "evals/ds/target.ts"), "export default {};\n");
    git(repo, "init", "-q");
    commit(repo);
    const store = join(top, "lab-home/mono-1");
    const copy = join(store, "loops/l/start/mono");
    git(top, "clone", "-q", repo, copy);
    const mono = {
      ...workspace,
      root: pkg,
      repository: repo,
      store,
      labHome: join(top, "lab-home"),
    };
    const place = {
      yours: join(pkg, "evals/ds/target.ts"),
      column: join(copy, "packages/app/evals/ds/target.ts"),
      top: repo,
    };
    const code = join(copy, "packages/app");
    const paths = boxPaths(["../../../../.agents"], place, code, mono, trial);
    expect(paths.read).toEqual([join(copy, ".agents")]);
    expect(paths.hide.some((path) => join(copy, ".agents/skill.md").startsWith(path))).toBe(false);
    expect(paths.hide).toContain(join(store, "loops/l/start/mono/.git"));
    // The checkout's own column reads the checkout's.
    const own = boxPaths(
      ["../../../../.agents"],
      { ...place, column: place.yours },
      pkg,
      mono,
      trial,
    );
    expect(own.read).toEqual([join(repo, ".agents")]);
  });
});

describe("the lab's box", () => {
  test("hides keys, git history, ignored files, `ignore`'s paths and the store; never node_modules", () => {
    const { root, caseDir, store, workspace } = project();
    const hidden = hiddenOf(root, workspace);
    for (const path of [
      join(caseDir, "key.md"),
      join(caseDir, "key"),
      join(root, ".git"),
      join(root, ".env"),
      join(root, "datasets"),
      join(root, "docs"),
      store,
    ]) {
      expect(hidden).toContain(path);
    }
    expect(hidden).not.toContain(join(root, "node_modules"));
  });

  test("a trial's box hides every case but its own input, shared/, other data folders, grading files and the config", () => {
    const { root, evals, caseDir, workspace, trial } = project();
    const hidden = hiddenOf(root, workspace, { trial });
    for (const path of [
      join(caseDir, "key.md"),
      join(caseDir, "key"),
      join(evals, "ds/cases/b"),
      join(evals, "ds/grading.ts"),
      join(evals, "ds/graders"),
      // The trial reads what its case names of shared/ in the built case folder.
      join(evals, "ds/shared"),
      join(evals, "other/cases"),
      join(evals, "other/shared"),
      join(evals, "other/brief.md"),
      join(evals, "awf-lab.config.ts"),
    ]) {
      expect(hidden).toContain(path);
    }
    // srt denies a folder over a path allowed inside it.
    for (const path of [
      join(evals, "ds/cases"),
      caseDir,
      join(caseDir, "input"),
      join(evals, "ds/target.ts"),
      join(evals, "other/target.ts"),
      join(evals, "case-files.ts"),
      evals,
    ]) {
      expect(hidden).not.toContain(path);
    }
    // The same in another code folder, such as a loop's copy or an `--against` worktree.
    const { top } = project();
    const worktree = join(top, "worktree");
    mkdirSync(join(worktree, "evals/ds/cases/b"), { recursive: true });
    writeFileSync(join(worktree, "evals/ds/grading.ts"), "export default {};\n");
    writeFileSync(join(worktree, "evals/awf-lab.config.ts"), "export default {};\n");
    const other = hiddenOf(worktree, workspace, { trial });
    for (const path of ["ds/cases/b", "ds/grading.ts", "awf-lab.config.ts"]) {
      expect(other).toContain(join(worktree, "evals", path));
      expect(other).toContain(join(evals, path));
    }
    // Without a trial, as the proposer's box: only the keys of the cases.
    const proposer = hiddenOf(root, workspace);
    expect(proposer).toContain(join(evals, "other/cases/c/key.md"));
    expect(proposer).not.toContain(join(evals, "ds/cases/b"));
    expect(proposer).not.toContain(join(evals, "ds/grading.ts"));
  });

  test("a loop's proposer doesn't see its held-out cases, whole, in the checkout and its copy", () => {
    const { top, root, evals, caseDir, workspace } = project();
    const copy = join(top, "try/code/project");
    const held = heldOutOf([join(evals, "ds/cases/b")], workspace, copy);
    expect(held).toEqual([join(evals, "ds/cases/b"), join(copy, "evals/ds/cases/b")]);
    const hidden = [...hiddenOf(root, workspace), ...held];
    expect(hidden).not.toContain(caseDir);
    expect(hidden.some((path) => join(caseDir, "input").startsWith(path))).toBe(false);
  });

  test("a folder `ignore` names whole is hidden as one path, not file by file", () => {
    const { root, workspace } = project();
    const hidden = hiddenOf(root, workspace);
    expect(hidden).toContain(join(root, "datasets"));
    expect(hidden.filter((path) => path.startsWith(`${join(root, "datasets")}/`))).toEqual([]);
  });

  test("a store linked from the lab's home to another disk is hidden by its real folder, around the box's own", () => {
    const { top, workspace } = project();
    const labHome = join(top, "lab-home");
    const real = join(top, "disk", "project-1");
    const copy = join(real, "loops/l/start/project");
    const tryDir = join(real, "loops/l/tries/1");
    for (const dir of [labHome, copy, tryDir, join(real, "runs"), join(labHome, "other-1")]) {
      mkdirSync(dir, { recursive: true });
    }
    const store = join(labHome, "project-1");
    symlinkSync(real, store);
    const linked = { ...workspace, store, labHome };
    // An ordinary trial: the whole store, by its real folder.
    expect(hiddenOf(workspace.root, linked)).toContain(real);
    // A loop's trial, its copy found by its real path: kept, everything else of the store hidden.
    const trial = hiddenOf(copy, linked);
    expect(trial).toContain(join(real, "runs"));
    expect(trial).toContain(join(real, "loops/l/tries"));
    // The lab's home whole: the copy lies outside its real folder.
    expect(trial).toContain(labHome);
    expect(trial.some((path) => copy.startsWith(path))).toBe(false);
    // The proposer: around its try.
    const proposer = hiddenOf(join(tryDir, "code"), linked, { keep: [tryDir] });
    expect(proposer).toContain(join(real, "runs"));
    expect(proposer).toContain(join(real, "loops/l/start"));
    expect(proposer.some((path) => tryDir.startsWith(path))).toBe(false);
  });

  test("hides the records folder under every code root it reads, as each holds it", () => {
    const { top, root, workspace } = project();
    const worktree = join(top, "worktree");
    mkdirSync(join(worktree, "evals/records"), { recursive: true });
    const records = join(root, "evals/records");
    const [ds] = workspace.datasets;
    const hidden = hiddenOf(worktree, {
      ...workspace,
      datasets: [{ ...ds!, records: { value: records, from: "config" } }],
    });
    expect(hidden).toContain(records);
    expect(hidden).toContain(join(worktree, "evals/records"));
  });

  test("reaches the agents' network and the workflow's code's hosts; awf adds the models'", () => {
    const network = { agents: ["shop.example"], code: [], webSearch: false, sockets: [] };
    expect(boxNetwork(network, ["helpdesk.example", "localhost"])).toEqual([
      "shop.example",
      "helpdesk.example",
    ]);
  });

  test("sockets go into the spec only when sandbox.network lists some", () => {
    const base = { read: [], write: ["."], hide: [], network: [] };
    expect(boxSpec(base)).not.toHaveProperty("sockets");
    expect(boxSpec({ ...base, sockets: [] })).not.toHaveProperty("sockets");
    expect(boxSpec({ ...base, sockets: ["/tmp/b.sock", "/tmp/b.sock"] }).sockets).toEqual([
      "/tmp/b.sock",
    ]);
  });

  test("a boxed trial asks awf for the box by its spec's file", () => {
    const argv = awfArgv({
      workflow: "env.ts",
      cwd: "/s",
      timeout: "5m",
      argv: [],
      runRoot: "/r",
      id: "x",
      in: "/t/box.json",
    });
    const at = argv.indexOf("--in");
    expect(argv.slice(at, at + 2)).toEqual(["--in", "/t/box.json"]);
  });
});

const srtPath = [process.env.PATH, join(homedir(), ".local/share/mise/installs/node/22.20.0/bin")]
  .filter(Boolean)
  .join(":");
const srt = process.platform === "darwin" && Bun.which("srt", { PATH: srtPath });

/**
 * Whether each of `ops` worked inside the box `spec` makes: `r:{path}` read, `w:{path}` written,
 * by a workflow this checkout's `awf run --in` runs from a folder of its own, working in `cwd`.
 */
async function inBox(
  top: string,
  spec: ReturnType<typeof boxSpec>,
  cwd: string,
  ops: readonly string[],
): Promise<boolean[]> {
  const probe = join(top, "probe");
  mkdirSync(probe, { recursive: true });
  writeFileSync(
    join(probe, "probe.ts"),
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'import { defineWorkflow } from "agentswf/workflow";',
      "export default defineWorkflow<string[], boolean[]>({",
      '  meta: { name: "probe", description: "Tries each path." },',
      "  prepare: ({ argv }) => [...argv],",
      "  run: async (_wf, ops) =>",
      "    ops.map((op) => {",
      "      try {",
      '        if (op.startsWith("w:")) writeFileSync(op.slice(2), "x");',
      "        else readFileSync(op.slice(2));",
      "        return true;",
      "      } catch {",
      "        return false;",
      "      }",
      "    }),",
      "});",
      "",
    ].join("\n"),
  );
  // An operator with no logins: nothing of a real home goes in.
  const home = join(top, "operator-home");
  mkdirSync(home, { recursive: true });
  const file = writeBoxSpec(spec, join(top, `box-${crypto.randomUUID()}.json`));
  const child = Bun.spawn(
    awfCommand(undefined, [
      "run",
      "--json",
      "--quiet",
      "--in",
      file,
      "--cwd",
      cwd,
      "--run-root",
      join(top, "runs"),
      join(probe, "probe.ts"),
      "--",
      ...ops,
    ]),
    { env: { PATH: srtPath, HOME: home }, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  let record: { boxed?: boolean; value?: boolean[] } = {};
  try {
    record = JSON.parse(stdout);
  } catch {}
  if (!record.value) throw new Error(`awf run --in printed no value: ${stderr}${stdout}`);
  expect(record.boxed).toBe(true);
  expect(readdirSync(join(home, ".awf", "boxes"))).toEqual([]);
  return record.value;
}

describe.skipIf(!srt)("the lab's box under srt, through awf run --in", () => {
  test("a trial reads its code and case, writes its own; no key, other case, grading file, config, history, ignored file or store", async () => {
    const { top, root, evals, caseDir, store, workspace, trial: boxed } = project();
    const trial = join(top, "trial");
    for (const dir of ["case", "scratch", "trial"]) {
      mkdirSync(join(trial, dir), { recursive: true });
    }
    writeFileSync(join(trial, "case", "email.json"), "{}\n");
    const spec = boxSpec({
      read: [root, join(trial, "case")],
      write: [".", join(trial, "trial")],
      hide: hiddenOf(root, workspace, { trial: boxed }),
      network: [],
    });
    const cases: [string, boolean][] = [
      [`r:${join(root, "workflow.ts")}`, true],
      [`r:${join(evals, "ds/target.ts")}`, true],
      [`r:${join(evals, "case-files.ts")}`, true],
      [`r:${join(caseDir, "input/email.json")}`, true],
      [`r:${join(evals, "ds/shared/policy.md")}`, false],
      [`r:${join(evals, "ds/cases/b/input/email.json")}`, false],
      [`r:${join(evals, "other/cases/c/input/email.json")}`, false],
      [`r:${join(evals, "other/shared/policy.md")}`, false],
      [`r:${join(evals, "other/brief.md")}`, false],
      [`r:${join(evals, "ds/grading.ts")}`, false],
      [`r:${join(evals, "ds/graders/tone.ts")}`, false],
      [`r:${join(evals, "awf-lab.config.ts")}`, false],
      [`r:${join(root, "node_modules/dep/index.js")}`, true],
      [`r:${join(trial, "case", "email.json")}`, true],
      [`r:${join(caseDir, "key.md")}`, false],
      [`r:${join(caseDir, "key/answer.txt")}`, false],
      [`r:${join(root, ".env")}`, false],
      [`r:${join(root, "datasets/old/key.json")}`, false],
      [`r:${join(root, ".git/HEAD")}`, false],
      [`r:${join(store, "record.json")}`, false],
      [`w:${join(trial, "scratch", "out.txt")}`, true],
      [`w:${join(trial, "trial", "trial.jsonl")}`, true],
      [`w:${join(root, "planted.ts")}`, false],
      [`w:${join(trial, "case", "planted.json")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      join(trial, "scratch"),
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);

  test("a loop's trial reads its copy of the code in the store, and nothing else of the store", async () => {
    const { top, root, workspace } = project();
    const labHome = join(top, "lab-home");
    const store = join(labHome, "project-1");
    const code = join(store, "loops/l/start/project");
    const trial = join(top, "trial");
    for (const dir of [join(code, "evals/ds"), join(store, "runs/other"), join(trial, "case")]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(code, "evals/ds/env.ts"), "export default {};\n");
    writeFileSync(join(store, "runs/other/trial.json"), "{}\n");
    writeFileSync(join(store, "loops/l/loop.json"), "{}\n");
    // The copy links the checkout's install, as a loop's does: hiding the link would hide it.
    const install = join(top, "install");
    mkdirSync(install);
    writeFileSync(join(install, "dep.js"), "module.exports = 1;\n");
    symlinkSync(install, join(store, "loops/l/start/node_modules"));
    const spec = boxSpec({
      read: [code, join(trial, "case"), install],
      write: ["."],
      hide: hiddenOf(code, { ...workspace, store, labHome }),
      network: [],
    });
    const cases: [string, boolean][] = [
      [`r:${join(code, "evals/ds/env.ts")}`, true],
      [`r:${join(store, "runs/other/trial.json")}`, false],
      [`r:${join(store, "loops/l/loop.json")}`, false],
      [`r:${join(install, "dep.js")}`, true],
      [`r:${join(root, "workflow.ts")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      join(trial, "case"),
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);

  test("a loop's proposer writes the try's copy but not its evals/, reads its bundle, and nothing else of the store", async () => {
    const { top, root, caseDir, workspace } = project();
    // The store inside the lab's home, both hidden, as on a machine.
    const labHome = join(top, "lab-home");
    const store = join(labHome, "project-1");
    const tryDir = join(store, "loops/l/tries/1");
    const code = join(tryDir, "code");
    const bundle = join(tryDir, "bundle");
    const own = join(tryDir, "proposer");
    for (const dir of [join(code, "evals/ds"), bundle, join(store, "runs/other"), own]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(code, "evals/ds/env.ts"), "export default {};\n");
    writeFileSync(join(bundle, "feedback.json"), "[]\n");
    writeFileSync(join(store, "runs/other/trial.json"), "{}\n");
    const spec = boxSpec({
      read: [root, bundle, join(code, "evals")],
      write: [code, own],
      hide: [
        ...hiddenOf(code, { ...workspace, store, labHome }, { keep: [tryDir] }),
        ...heldOutOf([join(root, "evals/ds/cases/b")], workspace, code),
      ],
      network: [],
    });
    const cases: [string, boolean][] = [
      [`w:${join(code, "workflow.ts")}`, true],
      [`r:${join(caseDir, "input/email.json")}`, true],
      [`r:${join(root, "evals/ds/cases/b/input/email.json")}`, false],
      [`w:${join(code, "evals/ds/env.ts")}`, false],
      [`r:${join(bundle, "feedback.json")}`, true],
      [`r:${join(root, "workflow.ts")}`, true],
      [`r:${join(caseDir, "key.md")}`, false],
      [`r:${join(store, "runs/other/trial.json")}`, false],
      [`w:${join(bundle, "feedback.json")}`, false],
      [`w:${join(tryDir, "planted.json")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      tryDir,
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);

  test("a code folder's inner repositories and a worktree's main repository aren't read", async () => {
    const { top, root, inner, mirror, worktree, workspace } = withRepositories();
    const own = join(top, "trial");
    mkdirSync(join(own, "scratch"), { recursive: true });
    const probe = async (code: string, cases: [string, boolean][]) => {
      const spec = boxSpec({
        read: [code],
        write: ["."],
        hide: hiddenOf(code, { ...workspace, root: code }),
        network: [],
      });
      const seen = await inBox(
        top,
        spec,
        join(own, "scratch"),
        cases.map(([op]) => op),
      );
      expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
    };
    await probe(root, [
      [`r:${join(inner, "code.ts")}`, true],
      [`r:${join(inner, ".env")}`, false],
      [`r:${join(inner, ".git/HEAD")}`, false],
      [`r:${join(mirror, "HEAD")}`, false],
    ]);
    await probe(worktree, [
      [`r:${join(worktree, "workflow.ts")}`, true],
      [`r:${join(root, ".git/HEAD")}`, false],
      [`r:${join(root, ".git/worktrees/wt/HEAD")}`, false],
    ]);
  }, 120_000);

  test("sandbox.read's folders are read, and nothing they hide: keys, grading files, .git, ignored files, gitdirs", async () => {
    const { top, root, evals, caseDir, sibling, rev, inner, workspace, trial, place } =
      withSiblings();
    const own = join(top, "trial");
    for (const dir of ["case", "scratch"]) mkdirSync(join(own, dir), { recursive: true });
    const paths = boxPaths(["../../../sibling", "../.."], place, root, workspace, trial);
    const spec = boxSpec({
      read: [root, join(own, "case"), ...paths.read],
      write: ["."],
      hide: paths.hide,
      network: [],
    });
    const cases: [string, boolean][] = [
      [`r:${join(sibling, "notes/a.md")}`, true],
      [`r:${join(rev, "target.ts")}`, true],
      [`r:${join(rev, "cases/x/input/i.json")}`, true],
      [`r:${join(inner, "code.ts")}`, true],
      [`r:${join(sibling, ".env")}`, false],
      [`r:${join(sibling, "build/out.js")}`, false],
      [`r:${join(sibling, ".git/HEAD")}`, false],
      [`r:${join(rev, "cases/x/key.md")}`, false],
      [`r:${join(rev, "cases/x/key/answer.txt")}`, false],
      [`r:${join(rev, "grading.ts")}`, false],
      [`r:${join(rev, "graders/g.ts")}`, false],
      [`r:${join(rev, "brief.md")}`, false],
      [`r:${join(sibling, "evals/awf-lab.config.ts")}`, false],
      [`r:${join(inner, ".env")}`, false],
      [`r:${join(inner, ".git/HEAD")}`, false],
      [`r:${join(rev, "cases/y/KEY.md")}`, false],
      [`r:${join(rev, "cases/y/key.md")}`, false],
      [`r:${join(sibling, "mirror.git/HEAD")}`, false],
      // The code folder named again: its hiding wins.
      [`r:${join(caseDir, "key.md")}`, false],
      [`r:${join(evals, "ds/cases/b/input/email.json")}`, false],
      [`r:${join(root, ".env")}`, false],
      [`w:${join(sibling, "notes/planted.md")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      join(own, "scratch"),
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);

  test("a worktree read: neither its gitdir nor the main repository's is read", async () => {
    const { top, root, sibling, worktree, workspace, trial, place } = withSiblings();
    const own = join(top, "trial");
    mkdirSync(join(own, "scratch"), { recursive: true });
    const paths = boxPaths(["../../../sib-wt"], place, root, workspace, trial);
    const spec = boxSpec({
      read: [root, ...paths.read],
      write: ["."],
      hide: paths.hide,
      network: [],
    });
    const cases: [string, boolean][] = [
      [`r:${join(worktree, "notes/a.md")}`, true],
      [`r:${join(worktree, ".env")}`, false],
      [`r:${join(worktree, ".git")}`, false],
      [`r:${join(sibling, ".git/HEAD")}`, false],
      [`r:${join(sibling, ".git/worktrees/sib-wt/HEAD")}`, false],
      [`r:${join(sibling, "notes/a.md")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      join(own, "scratch"),
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);

  test("a read that is a cases folder: its inputs are read, not its keys", async () => {
    const { top, root, rev, workspace, trial, place } = withSiblings();
    const own = join(top, "trial");
    mkdirSync(join(own, "scratch"), { recursive: true });
    const paths = boxPaths(["../../../sibling/evals/rev/cases"], place, root, workspace, trial);
    const spec = boxSpec({
      read: [root, ...paths.read],
      write: ["."],
      hide: paths.hide,
      network: [],
    });
    const cases: [string, boolean][] = [
      [`r:${join(rev, "cases/x/input/i.json")}`, true],
      [`r:${join(rev, "cases/x/key.md")}`, false],
      [`r:${join(rev, "cases/x/key/answer.txt")}`, false],
      [`r:${join(rev, "cases/y/KEY.md")}`, false],
    ];
    const seen = await inBox(
      top,
      spec,
      join(own, "scratch"),
      cases.map(([op]) => op),
    );
    expect(cases.map(([op], i) => [op, seen[i]])).toEqual(cases);
  }, 120_000);
});
