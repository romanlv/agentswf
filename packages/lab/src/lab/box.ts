import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { ResolvedNetwork } from "../format/settings";
import { gitEnv } from "./git";
import { Refusal } from "./refusal";
import { type CaseWorkspace, ignored, inside, recordsFolders } from "./workspace";

// The "lab" box: a whole trial, `awf run --in` with target.ts, the workflow's code and its agents
// inside, so code an agent wrote reads no key. awf makes the box and carries the logins in; the
// lab decides only what it reaches: these paths, and the hosts the case's code reaches.

/** `awf run --in`'s spec, as much of it as the lab uses. */
export type BoxSpec = {
  srt: Record<string, never>;
  /** Read, beside the run's working directory. A read path inside a written one stays read-only. */
  read: string[];
  /** Written: `.` is the run's working directory. */
  write: string[];
  /** Inside the paths above, what nothing in the box reads or writes. */
  hide: string[];
  network: string[];
  webSearch: boolean;
  /** Host unix sockets the trial may connect to; absent, none. */
  sockets?: string[];
};

const unique = (xs: readonly string[]) => [...new Set(xs)];

/** The box's spec: the reach the trial needs, and nothing of keys, the store or `hide`'s paths. */
export function boxSpec(reach: {
  read: readonly string[];
  write: readonly string[];
  hide: readonly string[];
  network: readonly string[];
  webSearch?: boolean;
  sockets?: readonly string[];
}): BoxSpec {
  return {
    srt: {},
    read: unique(reach.read),
    write: unique(reach.write),
    hide: unique(reach.hide),
    network: unique(reach.network),
    webSearch: reach.webSearch === true,
    ...(reach.sockets && reach.sockets.length > 0 ? { sockets: unique(reach.sockets) } : {}),
  };
}

/** Writes the spec where `awf run --in` reads it, and returns that path. */
export function writeBoxSpec(spec: BoxSpec, file: string): string {
  writeFileSync(file, JSON.stringify(spec, null, 2), { mode: 0o600 });
  return file;
}

/** The box's network: where agents and the workflow's code may go; awf adds the models'. */
export function boxNetwork(network: ResolvedNetwork, codeHosts: readonly string[]): string[] {
  return unique([
    ...network.agents,
    ...codeHosts.filter((h) => h !== "localhost" && h !== "127.0.0.1"),
  ]);
}

/** The trial a box is made for: its dataset's data folder and its case's folder there. */
export type BoxedCase = { data: string; dir: string };

/** What an eval folder holds that grades a trial, which no trial reads. */
const GRADING_FILES = ["grading.ts", "graders", "capture.ts", "brief.md"];

/**
 * What the box hides inside the code folder it lets the trial read: `.git` (a committed key is in
 * its history), every dataset's keys, the records folders, `ignore`'s files, and the store and the
 * lab's home but `keep`, the box's own folder there, such as a loop's copy of the code. The home
 * folder is denied whole by the box. A trial's box, given its `trial`, hides every case and data
 * folder but its own case's `input/`, every eval folder's grading files, the loops' briefs, the
 * config and the local file too. Its dataset's `shared/` is hidden as well: the trial reads what
 * its case names of it in the built case folder.
 */
export function hiddenOf(
  root: string,
  workspace: CaseWorkspace,
  options: { keep?: readonly string[]; trial?: BoxedCase } = {},
): string[] {
  const { keep = [root], trial } = options;
  // By real paths, as srt denies them: a store, or the lab's home, may be a link to another disk.
  const kept = keep.map(realOf);
  const hidden = [
    ...hiddenAround(realOf(workspace.labHome), kept),
    ...hiddenAround(realOf(workspace.store), kept),
  ];
  const records = recordsFolders(workspace);
  hidden.push(...records);
  // The code folder's, and the workspace's checkout's wherever it is: another folder of code, such
  // as a loop's copy, may reach the checkout through a read the box was given.
  const roots = [...new Set([root, workspace.root])];
  // A folder inside your checkout as each root holds it: an `--against` worktree has its own.
  const inEach = (path: string) =>
    inside(workspace.root, path)
      ? roots.map((at) => join(at, relative(workspace.root, path)))
      : [path];
  for (const at of roots) {
    const project = join(at, relative(workspace.root, workspace.project));
    hidden.push(...gitHidden(at), ...ignoredFiles(project, workspace.ignore));
  }
  for (const folder of records) hidden.push(...inEach(folder));
  const evalDirs = new Set(workspace.datasets.flatMap((d) => inEach(d.eval.value)));
  // Every eval folder in evals/ too, whose cases no dataset of this checkout may name.
  for (const at of roots) {
    const evals = join(at, relative(workspace.root, workspace.evals));
    if (!existsSync(evals)) continue;
    for (const name of readdirSync(evals)) {
      if (lstatSync(join(evals, name)).isDirectory()) evalDirs.add(join(evals, name));
    }
  }
  const data = new Set([...workspace.datasets.flatMap((d) => inEach(d.data.value)), ...evalDirs]);
  if (!trial) {
    for (const dir of data) {
      const cases = join(dir, "cases");
      if (!existsSync(cases)) continue;
      for (const name of readdirSync(cases)) {
        hidden.push(join(cases, name, "key.md"), join(cases, name, "key"));
      }
    }
    return hidden;
  }
  const own = new Set(inEach(trial.data));
  const input = relative(trial.data, join(trial.dir, "input"));
  for (const dir of data) {
    const cases = join(dir, "cases");
    if (own.has(dir)) {
      // srt denies a folder over a path allowed inside it: the other cases, one by one.
      if (existsSync(cases))
        hidden.push(...hiddenAround(realOf(cases), [realOf(join(dir, input))]));
    } else if (existsSync(cases)) {
      hidden.push(cases);
    }
    if (existsSync(join(dir, "shared"))) hidden.push(join(dir, "shared"));
  }
  for (const dir of evalDirs) {
    hidden.push(...GRADING_FILES.map((name) => join(dir, name)).filter((path) => existsSync(path)));
  }
  for (const loop of workspace.loops) hidden.push(...inEach(loop.brief.value));
  for (const file of [workspace.configFile, workspace.localFile]) {
    if (file) hidden.push(...inEach(file));
  }
  return [...new Set(hidden)];
}

/**
 * The `.git` of the repository `path` is in, and the gitdirs it names, found as awf finds those it
 * lets a read path's box read: from the files git reads, without running git. None outside one.
 */
function gitdirsOf(path: string): string[] {
  for (let at = path; ; at = dirname(at)) {
    const dotGit = join(at, ".git");
    if (existsSync(dotGit)) {
      if (statSync(dotGit).isDirectory()) return [dotGit];
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      if (!pointer) return [dotGit];
      const gitdir = realOf(resolve(at, pointer));
      const common = join(gitdir, "commondir");
      return [
        ...new Set([
          dotGit,
          gitdir,
          ...(existsSync(common)
            ? [realOf(resolve(gitdir, readFileSync(common, "utf8").trim()))]
            : []),
        ]),
      ];
    }
    if (dirname(at) === at) return [];
  }
}

/**
 * A loop's held-out cases, each folder whole, as your checkout and the try's copy at `copyRoot`
 * hold it: its proposer never sees them.
 */
export function heldOutOf(
  dirs: readonly string[],
  workspace: CaseWorkspace,
  copyRoot: string,
): string[] {
  return dirs.flatMap((dir) =>
    inside(workspace.root, dir) ? [dir, join(copyRoot, relative(workspace.root, dir))] : [dir],
  );
}

/** The files of a project folder `ignore` names, and each folder it names whole. */
function ignoredFiles(root: string, globs: readonly string[]): string[] {
  if (globs.length === 0) return [];
  const folders = globs.flatMap((glob) => {
    const folder = glob.replace(/\/\*\*$/, "").replace(/\/+$/, "");
    return /[*?[\]{}]/.test(folder) ? [] : [join(root, folder)];
  });
  const files = lsFiles(root, ["--cached", "--others", "--exclude-standard"])
    .filter((path) => ignored(globs, path))
    .map((path) => join(root, path))
    // A folder hidden whole hides its files: listing each could pass the spawn's limit.
    .filter((path) => !folders.some((folder) => path.startsWith(`${folder}/`)));
  return [...new Set([...folders, ...files])];
}

/**
 * What git keeps in a folder the box reads that no trial does: the `.git` of its repository and
 * the gitdirs it names, which awf lets the box read and lie outside it for a worktree or a package
 * of a larger repository; what git ignores there but `node_modules` (the box shows the code as git
 * would hold it, and an install), and the same in each repository inside it, which its own git
 * keeps, a bare one whole. `each` hides more of each file git lists there. A folder outside git
 * hides nothing this way.
 */
function gitHidden(path: string, each?: (file: string) => string[]): string[] {
  const hidden = [...gitdirsOf(path), ...ignoredOf(path)];
  for (const entry of lsFiles(path, ["--cached", "--others", "--exclude-standard"])) {
    const at = join(path, entry);
    // An untracked repository inside is listed as a folder; a submodule as its path.
    if (entry.endsWith("/") || isRepository(at)) {
      if (existsSync(join(at, ".git"))) hidden.push(...gitHidden(at.replace(/\/$/, ""), each));
      continue;
    }
    // Git lists a bare repository's files as any others'.
    if (basename(entry).toLowerCase() === "head" && isBare(dirname(at))) hidden.push(dirname(at));
    else if (each) hidden.push(...each(at));
  }
  return [...new Set(hidden)];
}

const isRepository = (dir: string) => existsSync(join(dir, ".git")) && statSync(dir).isDirectory();

const isBare = (dir: string) =>
  ["objects", "refs"].every(
    (name) => existsSync(join(dir, name)) && statSync(join(dir, name)).isDirectory(),
  );

/** What git ignores in `root`, but `node_modules`. */
function ignoredOf(root: string): string[] {
  return lsFiles(root, ["--others", "--ignored", "--exclude-standard", "--directory"])
    .map((path) => path.replace(/\/$/, ""))
    .filter((path) => !path.split("/").includes("node_modules"))
    .map((path) => join(root, path));
}

/**
 * `git ls-files -z` in `dir`. Refused when git fails in a repository: hiding nothing would show
 * what it couldn't list, such as a `.env`. Outside one there is nothing to list.
 */
function lsFiles(dir: string, args: readonly string[]): string[] {
  const listed = Bun.spawnSync(["git", "-C", dir, "ls-files", "-z", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: gitEnv(),
  });
  if (listed.exitCode === 0) return listed.stdout.toString().split("\0").filter(Boolean);
  if (gitdirsOf(dir).length === 0) return [];
  throw new Refusal(
    `git ls-files failed in ${dir}, so the box can't tell what git ignores there: ${listed.stderr.toString().trim()}`,
  );
}

/**
 * Everything under `dir` but the paths to `keep`: each folder on the way to one, its other
 * entries. srt lets a denied folder win over a path allowed inside it, so a folder the box must
 * reach inside a hidden one is kept by hiding around it. `dir` and `keep` are real paths. A link
 * is never hidden: srt denies what it leads to, such as the checkout's install a loop's copy links;
 * what it leads to is hidden where it lies, when that is the store or the lab's home.
 */
export function hiddenAround(dir: string, keep: readonly string[]): string[] {
  if (keep.includes(dir) || !existsSync(dir)) return [];
  const toward = keep.filter((path) => path.startsWith(`${dir}/`));
  if (toward.length === 0) return [dir];
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (toward.some((k) => k === path || k.startsWith(`${path}/`))) {
      return hiddenAround(path, toward);
    }
    return lstatSync(path).isSymbolicLink() ? [] : [path];
  });
}

const realOf = (path: string) => (existsSync(path) ? realpathSync(path) : path);

/** The trial's reach under the box: the box itself, which every agent ran in. */
export function boxReach(spec: BoxSpec, agents: readonly string[]) {
  return {
    ok: true,
    problems: [],
    sockets: [],
    sandboxes: [
      {
        key: "lab",
        provider: "srt",
        network: spec.network,
        webSearch: spec.webSearch,
        agents: [...agents],
      },
    ],
  };
}
