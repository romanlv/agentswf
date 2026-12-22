import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { realPath } from "./files";
import { appendLine } from "./jsonl";
import { withRunLock } from "./run-lock";

/**
 * The project a workflow with `events` runs in: the nearest directory at or above its file that
 * holds `.awf/`, or else the file's own directory. Every sender names the file, so every sender,
 * wherever it runs, finds the same runs (Q15). `{home}/.awf` is awf's own, not a project's.
 */
export async function projectOf(file: string, home: string): Promise<string> {
  // The real path, so a sender naming the file through a link finds the same runs.
  const start = realPath(dirname(resolve(file)));
  const ownHome = realPath(home);
  if (start === ownHome)
    throw new Error(
      `${file} is directly in home, where awf keeps its own .awf: move it into a directory`,
    );
  for (let dir = start; ; dir = dirname(dir)) {
    if (dir === ownHome) return start;
    const found = await stat(join(dir, ".awf")).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (found) return dir;
    if (dirname(dir) === dir) return start;
  }
}

/** Where a project's runs are kept. */
export function projectRunRoot(project: string): string {
  return join(project, ".awf", "runs");
}

/** `~/.awf/projects`: each project awf has started an event run in, one absolute path a line. */
function projectsFile(home: string): string {
  return join(home, ".awf", "projects");
}

/** The projects awf has started an event run in, each once, in the order first started. */
export async function listProjects(home: string): Promise<string[]> {
  const text = await Bun.file(projectsFile(home))
    .text()
    .catch(() => "");
  return [...new Set(text.split("\n").filter((line) => line.startsWith("/")))];
}

/** Adds `project` to `~/.awf/projects`, once. */
export async function recordProject(home: string, project: string): Promise<void> {
  const file = projectsFile(home);
  if ((await listProjects(home)).includes(project)) return;
  await withRunLock(`${file}.lock`, async () => {
    if ((await listProjects(home)).includes(project)) return;
    await appendLine(file, project);
  });
}

/**
 * The project a run root's runs belong to: the folder holding it as its `.awf/runs`, else, under a
 * `--run-root` of the operator's, the directory the run works in.
 */
export function rootProject(runRoot: string, cwd: string): string {
  return projectOfRunRoot(runRoot) ?? cwd;
}

/** The project whose `.awf/runs` `runRoot` is; undefined for a run root of the operator's own. */
export function projectOfRunRoot(runRoot: string): string | undefined {
  const root = resolve(runRoot);
  return basename(root) === "runs" && basename(dirname(root)) === ".awf"
    ? dirname(dirname(root))
    : undefined;
}
