import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Reads } from "../env/grader";
import { parseKey } from "../format/key";
import type { GradingFile, Key, TargetFile } from "../format/settings";
import type { Agent } from "../shared/config";
import { describeProblems } from "../shared/validate";
import {
  checkGradingFile,
  checkTargetFile,
  describeFiles,
  GRADING_FILE,
  type HelperPlace,
  refuseStub,
  TARGET_FILE,
} from "./eval-files";
import { Refusal } from "./refusal";
import { type DatasetRef, inside, type Traced } from "./workspace";

export const KEY_FILE = "key.md";
/** A case's input: what its trial is given. */
export const INPUT_DIR = "input";
/** A data folder's input every case gets, under each case's own. */
export const SHARED_DIR = "shared";

/** A parameter as a dataset resolves it before the command's flags; `undefined` when required. */
export type ParamValue = Traced<string | undefined>;

export type DatasetInfo = {
  name: string;
  /** The eval folder: `target.ts`, `grading.ts`, `graders/`, `capture.ts`. */
  evalDir: string;
  /** The data folder: `cases/` and `shared/`. */
  dataDir: string;
  target: TargetFile;
  grading: GradingFile;
  /** Every parameter `target.ts` declares: its default, under the dataset entries' values. */
  params: Record<string, ParamValue>;
  /** Where a copy of the dataset's records is kept. */
  records?: string;
  ref: DatasetRef;
};

/** A file of a case's `key/`: what the marker search looks for, by digest and blob id. */
export type KeyFile = { path: string; size: number; digest: string; bytes: Uint8Array };

/** A case's known good record and the files saved beside it: what `case check` grades. */
export const GOOD_DIR = "good";
/** The known good record itself, in `key/good/`. */
export const GOOD_RECORD = "record.json";

export type CaseInfo = {
  name: string;
  dir: string;
  key: Key;
  note: string;
  /** The files of `key/` but `key/good/`, which graders and the marker search read. */
  keyFiles: KeyFile[];
  /** `key/good/`, when the case has one: never given to a grader as `key/`, nor searched for. */
  good?: { dir: string };
};

export const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

function folders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

/**
 * A dataset: its eval folder's `target.ts` and `grading.ts`, loaded in the helper in your checkout
 * and checked, and its parameters resolved against the dataset's entries.
 */
export function readDataset(ref: DatasetRef, place: HelperPlace): DatasetInfo {
  const evalDir = ref.eval.value;
  const targetFile = join(evalDir, TARGET_FILE);
  const gradingFile = join(evalDir, GRADING_FILE);
  if (!existsSync(gradingFile)) {
    throw new Refusal(
      `${evalDir} has no ${GRADING_FILE}: export default defineGrading({}) grades by the keys alone`,
    );
  }
  refuseStub(targetFile);
  const described = describeFiles({ target: targetFile, grading: gradingFile }, place);
  const target = checkTargetFile(targetFile, described.target);
  const grading = checkGradingFile(gradingFile, described.grading);
  const params: Record<string, ParamValue> = {};
  for (const [name, declared] of Object.entries(target.params ?? {})) {
    params[name] = {
      value: typeof declared === "string" ? declared : undefined,
      from: targetFile,
    };
  }
  for (const [name, value] of Object.entries(ref.params)) {
    if (!(name in params)) {
      throw new Refusal(
        `${value.from}: dataset ${ref.name} gives parameter ${name}, which ${targetFile} doesn't declare${declaredList(params)}`,
      );
    }
    params[name] = value;
  }
  for (const grader of grading.graders ?? []) {
    if (grader.grader === "workflow" && !inside(evalDir, grader.file)) {
      throw new Refusal(
        `${gradingFile}: grader ${grader.name}'s workflow ${grader.file} is outside the eval folder`,
      );
    }
  }
  refuseLinks(join(ref.data.value, SHARED_DIR));
  return {
    name: ref.name,
    evalDir,
    dataDir: ref.data.value,
    target,
    grading,
    params,
    ...(ref.records ? { records: ref.records.value } : {}),
    ref,
  };
}

/** ` (it declares a, b)`, or that it declares none. */
export const declaredList = (params: Record<string, unknown>) => {
  const names = Object.keys(params);
  return names.length > 0 ? ` (it declares ${names.join(", ")})` : "; it declares no params";
};

/** The eval folder's `grading.ts` when it says what "better" is: a `compare`. */
export const comparingFile = (info: DatasetInfo) =>
  info.grading.compare ? join(info.evalDir, GRADING_FILE) : undefined;

/** A grader as `grading.ts` lists it: a code grader, a grader workflow, or a `sentences`. */
export type GraderSpec =
  | { kind: "code"; name: string; version: string; reads: Reads; manual: boolean }
  | {
      kind: "workflow";
      name: string;
      version: string;
      /** The workflow's file, inside the eval folder. */
      file: string;
      reads: Reads;
      manual: boolean;
      timeout?: string;
    }
  | { kind: "sentences"; name: string; version: string; agent: Agent; manual: boolean };

/** The dataset's graders, in `grading.ts`'s order, which is the order they run in. */
export function graderSpecs(info: DatasetInfo): GraderSpec[] {
  return (info.grading.graders ?? []).map((grader): GraderSpec => {
    if (grader.grader === "code") {
      return {
        kind: "code",
        name: grader.name,
        version: grader.version,
        reads: grader.reads,
        manual: grader.manual,
      };
    }
    if (grader.grader === "workflow") {
      return {
        kind: "workflow",
        name: grader.name,
        version: grader.version,
        file: grader.file,
        reads: grader.reads,
        manual: grader.manual,
        ...(grader.timeout ? { timeout: grader.timeout } : {}),
      };
    }
    const at = grader.agent.indexOf("/");
    return {
      kind: "sentences",
      name: grader.name,
      version: grader.version,
      agent: {
        harness: grader.agent.slice(0, at),
        model: grader.agent.slice(at + 1),
        ...(grader.voters !== undefined ? { voters: grader.voters } : {}),
      },
      manual: grader.manual,
    };
  });
}

/** Whether `grading.ts` lists a `sentences` grader that decides: one a key with sentences needs. */
export const judgesSentences = (info: DatasetInfo): boolean =>
  graderSpecs(info).some((g) => g.kind === "sentences" && !g.manual);

/**
 * A symlink among what a case is built from or its key is read from: a link copied as it is
 * would point the workflow outside the case, perhaps at the key, and one followed would bring in
 * whatever it names.
 */
export function refuseLinks(dir: string): void {
  const links = linksUnder(dir);
  if (links.length > 0) {
    throw new Refusal(
      `${links.join(", ")}: a symlink; a case's files and key are plain files, copied or read as they are`,
    );
  }
}

/** Every case of a dataset, its key read strictly. */
export function readCases(dataset: DatasetInfo): CaseInfo[] {
  const root = join(dataset.dataDir, "cases");
  return folders(root).map((name) => readCase(name, join(root, name), dataset.dataDir));
}

/** Every case of a dataset, each read or the reason it doesn't: `case check` names them all. */
export function readEachCase(
  dataset: DatasetInfo,
): ({ name: string; info: CaseInfo } | { name: string; problem: string })[] {
  const root = join(dataset.dataDir, "cases");
  return folders(root).map((name) => {
    try {
      return { name, info: readCase(name, join(root, name), dataset.dataDir) };
    } catch (error) {
      if (error instanceof Refusal) return { name, problem: error.message };
      throw error;
    }
  });
}

/**
 * What of the data folder's `shared/` a case is built from, each path relative to it: what its key
 * names, or all of it. A named path `shared/` doesn't hold is refused.
 */
export function sharedOf(dataDir: string, info: Pick<CaseInfo, "name" | "key">): string[] {
  const root = join(dataDir, SHARED_DIR);
  const named = info.key.shared;
  if (named === undefined) return existsSync(root) ? ["."] : [];
  for (const path of named) {
    if (!existsSync(join(root, path))) {
      throw new Refusal(
        `case ${info.name}'s ${KEY_FILE} names shared ${path}, which ${root} doesn't hold`,
      );
    }
  }
  return named;
}

function readCase(name: string, dir: string, dataDir: string): CaseInfo {
  const keyFile = join(dir, KEY_FILE);
  refuseLinks(join(dir, INPUT_DIR));
  refuseLinks(join(dir, "key"));
  if (existsSync(keyFile) && lstatSync(keyFile).isSymbolicLink()) refuseLinks(dir);
  if (!existsSync(keyFile)) throw new Refusal(`case ${name} has no ${KEY_FILE}: ${dir}`);
  const read = parseKey(readFileSync(keyFile, "utf8"));
  if (!read.ok) throw new Refusal(describeProblems(keyFile, read.problems));
  const keyFiles: KeyFile[] = [];
  const keyDir = join(dir, "key");
  const goodDir = join(keyDir, GOOD_DIR);
  if (existsSync(join(keyDir, "answer"))) {
    throw new Refusal(
      `${join(keyDir, "answer")}: a known answer is now a known good record, key/good/record.json, in a trial record's shape; case pin {trial id} keeps one`,
    );
  }
  if (existsSync(keyDir)) {
    // A right result may hold a file byte for byte the good record's: no leak, so no needle.
    for (const path of filesUnder(keyDir).filter((f) => !f.startsWith(`${goodDir}/`))) {
      const bytes = new Uint8Array(readFileSync(path));
      if (bytes.byteLength === 0) {
        throw new Refusal(
          `${path} is empty: an empty key file matches every empty file, so the marker search can't use it`,
        );
      }
      keyFiles.push({ path, size: bytes.byteLength, digest: sha256(bytes), bytes });
    }
  }
  const good =
    existsSync(goodDir) && statSync(goodDir).isDirectory() ? { dir: goodDir } : undefined;
  sharedOf(dataDir, { name, key: read.value.key });
  return {
    name,
    dir,
    key: read.value.key,
    note: read.value.note,
    keyFiles,
    ...(good ? { good } : {}),
  };
}

type Walk = {
  /** Names left out, with what is under them. */
  skip?: (name: string) => boolean;
  /** Follows symlinks: to a file, read as one; to a folder, walked once by its real path. */
  follow?: boolean;
};

/** Each entry under `dir`, as a file, a folder or a symlink not followed, depth first. */
function walk(
  dir: string,
  options: Walk,
  /** Returns false to leave a folder unwalked. */
  visit: (path: string, kind: "file" | "folder" | "link", name: string) => boolean | undefined,
): void {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  const seen = new Set<string>();
  const into = (at: string) => {
    const real = realpathSync(at);
    if (seen.has(real)) return;
    seen.add(real);
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (options.skip?.(entry.name)) continue;
      const path = join(at, entry.name);
      let kind: "file" | "folder" | "link" | undefined;
      if (entry.isSymbolicLink()) {
        if (!options.follow) kind = "link";
        else {
          try {
            const target = statSync(path);
            kind = target.isDirectory() ? "folder" : target.isFile() ? "file" : undefined;
          } catch {
            kind = "link";
          }
        }
      } else if (entry.isDirectory()) kind = "folder";
      else if (entry.isFile()) kind = "file";
      if (!kind) continue;
      if (visit(path, kind, entry.name) !== false && kind === "folder") into(path);
    }
  };
  into(dir);
}

/** Every file under `dir`, in order; symlinks followed only when `follow` says. */
export function filesUnder(dir: string, options: Walk = {}): string[] {
  const found: string[] = [];
  walk(dir, options, (path, kind) => {
    if (kind === "file") found.push(path);
    return undefined;
  });
  return found.sort();
}

/** Every symlink under `dir`. */
function linksUnder(dir: string): string[] {
  const found: string[] = [];
  walk(dir, {}, (path, kind) => {
    if (kind === "link") found.push(path);
    return undefined;
  });
  return found.sort();
}

/** Every `.git` under `dir`, a folder or a worktree's file, symlinks followed. */
export function gitEntriesUnder(dir: string): string[] {
  const found: string[] = [];
  walk(dir, { follow: true }, (path, _kind, name) => {
    if (name !== ".git") return undefined;
    found.push(path);
    return false;
  });
  return found.sort();
}

/** A folder's digest: each file's path and bytes, in order. */
export function folderDigest(dir: string): string {
  const hash = createHash("sha256");
  for (const file of filesUnder(dir)) {
    hash.update(`${relative(dir, file)}\0`);
    hash.update(sha256(readFileSync(file)));
    hash.update("\n");
  }
  return hash.digest("hex");
}

export function fileDigest(file: string): string {
  return sha256(readFileSync(file));
}
