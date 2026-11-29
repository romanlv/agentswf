import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { DatasetEntry, LabConfig, LocalFile } from "../format/settings";
import {
  CONFIG_FILE,
  checkLabConfig,
  describeFiles,
  type HelperPlace,
  LOCAL_FILE,
  readLocalFile,
  TRIAL_FILE,
} from "./eval-files";
import { gitTop, projectOf } from "./git";
import { Refusal } from "./refusal";

/** A value and where it came from: a file, or the lab's default. */
export type Traced<T> = { value: T; from: string };

/** Where a value is when no file sets it. */
export const DEFAULT = "default";

/** A dataset as the project names it: an eval folder and a data folder, and its own values. */
export type DatasetRef = {
  name: string;
  /** The eval folder: `trial.ts`, `grading.ts`, `graders/`, `capture.ts`. */
  eval: Traced<string>;
  /** The data folder: `cases/`, and optionally `shared/`. */
  data: Traced<string>;
  /** Values over `trial.ts`'s defaults, by parameter. */
  params: Record<string, Traced<string>>;
  /** Where a copy of the dataset's records is kept: `{records}/{first commit}`. */
  records?: Traced<string>;
  /** The files that define it: its folder, the config, the local file. */
  definedIn: string[];
};

export type CaseWorkspace = {
  /** The project's `evals/`: the eval folders, the config and the local file. */
  evals: string;
  /**
   * Your checkout: the code folder, the first column. The nearest folder at or above `evals/`'s
   * parent holding `node_modules/agentswf`, so a package of a monorepo is its own.
   */
  root: string;
  /** The repository the code folder is in, for its git state; undefined outside one. */
  repository?: string;
  /** `evals/awf-lab.config.ts`, when the project has one. */
  configFile?: string;
  /** `evals/awf-lab.local.json`, when this machine has one. */
  localFile?: string;
  /**
   * Where runs are kept: one store per project, `~/.awf/lab/{project}`, shared by every checkout
   * of it.
   */
  store: string;
  /** Globs relative to the code folder of files that aren't code under test. */
  ignore: string[];
  reuseDays: number;
  concurrency: number;
  /** How full the plan's usage window may get before a loop pauses, in percent. */
  allowance: number;
  /** The file each setting above came from, or `default`. */
  from: Record<"store" | "ignore" | "reuseDays" | "concurrency" | "allowance", string>;
  datasets: DatasetRef[];
  /** Where the lock and the trial files live, whatever `store` says: `~/.awf/lab`. */
  labHome: string;
};

export const REUSE_DAYS = 14;
const ALLOWANCE = 90;

function labHomeOf(home: string): string {
  return join(home, ".awf", "lab");
}

export function inside(dir: string, target: string): boolean {
  const path = relative(dir, target);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/**
 * The project's `evals/`: the nearest here or above, as git finds its repository; `from` names a
 * folder, or a file in it, to start from instead.
 */
export function findEvals(cwd: string, from?: string): string | undefined {
  let start = resolve(cwd, from ?? ".");
  if (from !== undefined && existsSync(start) && !statSync(start).isDirectory()) {
    start = dirname(start);
  }
  for (let dir = start; ; dir = dirname(dir)) {
    const evals = join(dir, "evals");
    if (existsSync(evals) && statSync(evals).isDirectory()) return evals;
    if (basename(dir) === "evals") return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** `~/x` from the home folder, anything else from `evals/`. */
const pathOf = (evals: string, home: string, path: string) =>
  path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : resolve(evals, path);

function folders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

/**
 * The folders of `evals/` that are datasets of their own: each with a `trial.ts` and `cases/`. A
 * folder still holding the files they replaced is refused, saying so.
 */
export function folderDatasets(evals: string): { name: string; dir: string }[] {
  if (existsSync(join(evals, "awf-lab.json"))) {
    throw new Refusal(
      `${join(evals, "awf-lab.json")}: awf-lab.json is replaced by evals/${CONFIG_FILE} (defineLab) and the git-ignored evals/${LOCAL_FILE}`,
    );
  }
  return folders(evals).flatMap((name) => {
    const dir = join(evals, name);
    if (!existsSync(join(dir, TRIAL_FILE))) {
      for (const old of ["dataset.json", "env.ts", "graders.ts"]) {
        if (existsSync(join(dir, old))) {
          throw new Refusal(
            `${join(dir, old)}: dataset.json, env.ts and graders.ts are replaced by trial.ts (defineTrial) and grading.ts (defineGrading)`,
          );
        }
      }
      return [];
    }
    return existsSync(join(dir, "cases")) ? [{ name, dir }] : [];
  });
}

/**
 * The project's names: in the store, `{main checkout}-{first commit}`; in a records folder, its
 * first commit alone, which every clone shares whatever its folder is called.
 */
function projectNames(root: string): { store: string; records: string } {
  const project = projectOf(root);
  if (project) return { store: `${project.name}-${project.first}`, records: project.first };
  const hash = createHash("sha256").update(root).digest("hex").slice(0, 10);
  return { store: `${basename(root)}-${hash}`, records: hash };
}

function checkIgnore(root: string, evals: string, file: string, globs: readonly string[]): void {
  for (const glob of globs) {
    const clean = normalize(glob).replace(/\/+$/, "");
    if (isAbsolute(clean) || clean.split(/[\\/]/).includes("..") || clean === ".") {
      throw new Refusal(
        `${file}: ignore ${glob} must be a glob inside the project, relative to it`,
      );
    }
    const trial = folders(evals)
      .map((name) => relative(root, join(evals, name, TRIAL_FILE)))
      .find((path) => new Bun.Glob(clean).match(path) || path.startsWith(`${clean}/`));
    if (trial) {
      throw new Refusal(`${file}: ignore ${glob} takes in ${trial}, which shapes every trial`);
    }
  }
}

/** Whether a path relative to the code folder is one of `ignore`'s: matched, or under a folder named. */
export function ignored(globs: readonly string[], path: string): boolean {
  return globs.some((glob) => {
    const clean = normalize(glob).replace(/\/+$/, "");
    return new Bun.Glob(clean).match(path) || path.startsWith(`${clean}/`);
  });
}

/**
 * The project the lab runs in: its `evals/`, the config read in the helper, the local file read
 * while git ignores it, and every dataset either names, merged with the folders' own.
 */
export function openCaseWorkspace(
  evals: string,
  home: string,
  place: Omit<HelperPlace, "root">,
): CaseWorkspace {
  evals = realpathSync(evals);
  const repository = gitTop(evals);
  const root = codeFolderOf(dirname(evals));
  const labHome = labHomeOf(home);
  const configFile = join(evals, CONFIG_FILE);
  const localFile = join(evals, LOCAL_FILE);
  let config: LabConfig = {};
  if (existsSync(configFile)) {
    config = checkLabConfig(configFile, describeFiles({ lab: configFile }, { ...place, root }).lab);
  }
  const local: LocalFile = existsSync(localFile) ? readLocalFile(localFile) : {};
  const pick = <T>(fromLocal: T | undefined, fromConfig: T | undefined, otherwise: T): Traced<T> =>
    fromLocal !== undefined
      ? { value: fromLocal, from: localFile }
      : fromConfig !== undefined
        ? { value: fromConfig, from: configFile }
        : { value: otherwise, from: DEFAULT };
  const project = projectNames(root);
  const store = pick(local.store, config.store, join(labHome, project.store));
  if (store.from !== DEFAULT) {
    store.value = pathOf(evals, home, store.value);
    if (inside(repository ?? root, store.value)) {
      throw new Refusal(
        `${store.from}: store ${store.value} is inside the repository; keep runs outside it`,
      );
    }
  }
  const ignore = pick(undefined, config.ignore, [] as string[]);
  checkIgnore(root, evals, configFile, ignore.value);
  const reuseDays = pick(undefined, config.reuse?.days, REUSE_DAYS);
  const concurrency = pick(local.concurrency, undefined, 1);
  const allowance = pick(local.allowance, undefined, ALLOWANCE);
  return {
    evals,
    root,
    ...(repository ? { repository } : {}),
    ...(existsSync(configFile) ? { configFile } : {}),
    ...(existsSync(localFile) ? { localFile } : {}),
    store: store.value,
    ignore: ignore.value,
    reuseDays: reuseDays.value,
    concurrency: concurrency.value,
    allowance: allowance.value,
    from: {
      store: store.from,
      ignore: ignore.from,
      reuseDays: reuseDays.from,
      concurrency: concurrency.from,
      allowance: allowance.from,
    },
    datasets: datasetRefs({
      evals,
      home,
      root,
      project: project.records,
      config: { file: configFile, datasets: config.datasets ?? {} },
      local: { file: localFile, datasets: local.datasets ?? {} },
    }),
    labHome,
  };
}

function datasetRefs(args: {
  evals: string;
  home: string;
  root: string;
  project: string;
  config: { file: string; datasets: Record<string, DatasetEntry> };
  local: { file: string; datasets: Record<string, DatasetEntry> };
}): DatasetRef[] {
  const { evals, home, root, config, local } = args;
  const own = new Map(folderDatasets(evals).map((d) => [d.name, d.dir]));
  const names = [
    ...new Set([...own.keys(), ...Object.keys(config.datasets), ...Object.keys(local.datasets)]),
  ].sort();
  return names.map((name): DatasetRef => {
    const fromConfig = config.datasets[name];
    const fromLocal = local.datasets[name];
    const folder = own.get(name);
    const definedIn = [
      ...(folder ? [folder] : []),
      ...(fromConfig ? [config.file] : []),
      ...(fromLocal ? [local.file] : []),
    ];
    // The local file over the config, field by field; a folder dataset's own folder under both.
    const given = <K extends "eval" | "data" | "records">(field: K) =>
      fromLocal?.[field] !== undefined
        ? { value: fromLocal[field]!, from: local.file }
        : fromConfig?.[field] !== undefined
          ? { value: fromConfig[field]!, from: config.file }
          : undefined;
    const place = (field: "eval" | "data"): Traced<string> => {
      const named = given(field);
      if (named) return { value: pathOf(evals, home, named.value), from: named.from };
      if (folder) return { value: folder, from: folder };
      throw new Refusal(
        `${definedIn.at(-1)}: dataset ${name} names no ${field} folder: give "${field}", relative to evals/`,
      );
    };
    const evalDir = place("eval");
    const dataDir = place("data");
    if (!existsSync(join(evalDir.value, TRIAL_FILE))) {
      throw new Refusal(
        `${evalDir.from}: dataset ${name}'s eval folder ${evalDir.value} has no ${TRIAL_FILE}`,
      );
    }
    if (!inside(root, evalDir.value)) {
      throw new Refusal(
        `${evalDir.from}: dataset ${name}'s eval folder ${evalDir.value} is outside the code folder ${root}: it is code, kept with the code`,
      );
    }
    if (!existsSync(dataDir.value) || !statSync(dataDir.value).isDirectory()) {
      throw new Refusal(
        `${dataDir.from}: dataset ${name}'s data folder ${dataDir.value} doesn't exist`,
      );
    }
    const params: Record<string, Traced<string>> = {};
    for (const [entry, file] of [
      [fromConfig, config.file],
      [fromLocal, local.file],
    ] as const) {
      for (const [param, value] of Object.entries(entry?.params ?? {})) {
        params[param] = { value, from: file };
      }
    }
    const records = given("records");
    return {
      name,
      eval: evalDir,
      data: dataDir,
      params,
      ...(records
        ? {
            records: {
              value: join(pathOf(evals, home, records.value), args.project),
              from: records.from,
            },
          }
        : {}),
      definedIn,
    };
  });
}

/** The nearest folder at or above `from` holding `node_modules/agentswf`; `from` when none does. */
export function codeFolderOf(from: string): string {
  for (let at = from; ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules", "agentswf"))) return at;
    if (dirname(at) === at) return from;
  }
}

/** The dataset a command is for: `--dataset`, or the only one. */
export function chooseDataset(workspace: CaseWorkspace, name?: string): DatasetRef {
  const found = workspace.datasets;
  if (name !== undefined) {
    const named = found.find((d) => d.name === name);
    if (!named) {
      throw new Refusal(
        `no dataset ${name} in ${workspace.evals}; known: ${found.map((d) => d.name).join(", ") || "none"}`,
      );
    }
    return named;
  }
  if (found.length === 1) return found[0]!;
  if (found.length === 0) {
    throw new Refusal(
      `no dataset in ${workspace.evals}; awf-lab case new {dataset}/{case} makes one`,
    );
  }
  throw new Refusal(
    `more than one dataset: name one with --dataset (${found.map((d) => d.name).join(", ")})`,
  );
}

/** The records folders of every dataset that keeps one. */
export const recordsFolders = (workspace: CaseWorkspace) => [
  ...new Set(workspace.datasets.flatMap((d) => (d.records ? [d.records.value] : []))),
];

/** The records folder of a dataset, by its name, when it keeps one. */
export const recordsOf = (workspace: CaseWorkspace, dataset: string) =>
  workspace.datasets.find((d) => d.name === dataset)?.records?.value;
