import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { Params, TrialRecord } from "../format/records";
import type { TrialFile } from "../format/settings";
import { CAPTURE_FILE } from "./capture";
import { type CaseInfo, folderDigest, SHARED_DIR } from "./dataset";
import { CONFIG_FILE, GRADING_FILE, TRIAL_FILE } from "./eval-files";
import { buildCase } from "./folders";
import { trialOutcome } from "./outcome";
import { REUSED_FILE, readableRuns, type StoredTrial, type TrialRef, trialDirOf } from "./store";
import { type CaseWorkspace, ignored, inside, recordsFolders } from "./workspace";

// A stored trial is reused when nothing that shaped it changed: the code, `trial.ts` among it, the
// parameters, the built case, the trial settings, and the awf and lab it ran on. What only grades
// it (keys, `grading.ts`, graders, bars, tags) is left out, so editing them grades again and runs
// nothing.

export { REUSE_DAYS } from "./workspace";

const sha = () => createHash("sha256");

/**
 * The code a folder's trials run: every file git would hold there (tracked, or new and not
 * ignored), less what only grades or records: each eval folder's `grading.ts`, `graders/` and
 * `capture.ts`, each data folder's cases and shared input (digested with the built case), the
 * config, the records folders, and `ignore`'s files, which the box hides so a trial can't read
 * them. `trial.ts` and what it imports stay in.
 * Undefined outside git: such a folder's trials are never reused.
 */
export function codeDigest(root: string, workspace: CaseWorkspace): string | undefined {
  const listed = Bun.spawnSync(
    ["git", "-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  if (listed.exitCode !== 0) return undefined;
  const own = (path: string) =>
    inside(workspace.root, path) ? relative(workspace.root, path) : undefined;
  const evalFolders = [
    ...new Set([
      ...workspace.datasets.map((d) => d.eval.value),
      ...(existsSync(workspace.evals)
        ? readdirSync(workspace.evals)
            .map((name) => join(workspace.evals, name))
            .filter((dir) => existsSync(join(dir, TRIAL_FILE)))
        : []),
    ]),
  ].flatMap((dir) => own(dir) ?? []);
  const dataFolders = workspace.datasets.flatMap((d) => own(d.data.value) ?? []);
  const files = [
    own(join(workspace.evals, CONFIG_FILE)),
    ...evalFolders.flatMap((at) => [join(at, GRADING_FILE), join(at, CAPTURE_FILE)]),
  ].filter((path): path is string => path !== undefined);
  const folders = [
    ...recordsFolders(workspace).flatMap((dir) => own(dir) ?? []),
    ...evalFolders.map((at) => join(at, "graders")),
    ...dataFolders.flatMap((at) => [join(at, "cases"), join(at, SHARED_DIR)]),
  ];
  const left = (path: string) =>
    files.includes(path) ||
    folders.some((dir) => path === dir || path.startsWith(`${dir}/`)) ||
    ignored(workspace.ignore, path);
  const hash = sha();
  const paths = [...new Set(listed.stdout.toString().split("\0").filter(Boolean))].sort();
  for (const path of paths) {
    if (left(path)) continue;
    const file = join(root, path);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(file);
    } catch {
      continue; // deleted in the working tree: not part of the code
    }
    if (!stat.isFile()) continue;
    hash.update(`${path}\0${stat.size}\0`).update(readFileSync(file)).update("\0");
  }
  return hash.digest("hex");
}

/**
 * The lab code beside `env/` and `format/` that makes a trial's record: what starts it, builds its
 * folders and boxes it, and reads its run's logs into run facts.
 */
export const LAB_SIDE_FILES = [
  "trial.ts",
  "blame.ts",
  "reach.ts",
  "box.ts",
  "folders.ts",
  "run-logs.ts",
  "../shared/runner.ts",
] as const;

let labDigest: string | undefined;

/** The lab's side of a trial: the code a trial's process runs from `@agentswf/lab`. */
function labSideDigest(): string {
  if (labDigest) return labDigest;
  const hash = sha();
  for (const folder of ["../env", "../format"]) {
    const dir = join(import.meta.dir, folder);
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      hash
        .update(`${folder}/${name}\0`)
        .update(readFileSync(join(dir, name)))
        .update("\0");
    }
  }
  for (const file of LAB_SIDE_FILES) {
    hash
      .update(`${file}\0`)
      .update(readFileSync(join(import.meta.dir, file)))
      .update("\0");
  }
  labDigest = hash.digest("hex");
  return labDigest;
}

/** The settings of `trial.ts` that shape a trial, not its grading, and what the box hides. */
export function trialShaping(trial: TrialFile, ignore: readonly string[] = []): object {
  return {
    // What the box hides: a glob added after a leak is found makes earlier trials run again.
    ignore: [...ignore].sort(),
    sandbox: trial.sandbox,
    agentReach: trial.agentReach,
    timeout: trial.timeout ?? null,
    setupTimeout: trial.setupTimeout ?? null,
    realHosts: trial.realHosts ?? [],
    keep: trial.keep ?? [],
  };
}

export function reuseKey(parts: {
  code: string;
  params: Params;
  input: string;
  settings: object;
  awf: string;
}): string {
  const params = Object.fromEntries(Object.entries(parts.params).sort());
  return sha()
    .update(JSON.stringify({ ...parts, params, lab: labSideDigest() }))
    .digest("hex");
}

/** A stored trial that may stand in for a new one: it ran to an end the workflow owns. */
function reusable(record: TrialRecord, now: Date, days: number): boolean {
  if (!record.reuse || !record.runId || record.leaked || record.errored) return false;
  if (record.stopped !== undefined) return false;
  return now.getTime() - Date.parse(record.at) <= days * 86_400_000;
}

/**
 * The stored trials of a dataset each reuse key may take, newest first, one per workflow run (a
 * reused trial is a copy, and never counts twice).
 */
export function reusableTrials(
  store: string,
  dataset: string,
  now: Date,
  days: number,
): Map<string, StoredTrial[]> {
  const byKey = new Map<string, StoredTrial[]>();
  const seen = new Set<string>();
  for (const { trials } of readableRuns(store, { dataset, newest: true })) {
    for (const trial of trials.sort((a, b) => b.record.at.localeCompare(a.record.at))) {
      const { record } = trial;
      if (!reusable(record, now, days) || seen.has(record.runId!)) continue;
      seen.add(record.runId!);
      // A trial the lab couldn't grade for its own reasons is run again rather than kept.
      if (trialOutcome(record, trial.scores).outcome === "errored") continue;
      byKey.set(record.reuse!, [...(byKey.get(record.reuse!) ?? []), trial]);
    }
  }
  return byKey;
}

/** Puts a stored trial in a run as that run's trial: a pointer to where it ran, never a copy. */
export function reuseTrial(
  store: string,
  run: string,
  from: StoredTrial,
  column: number,
  trial: number,
): void {
  const dir = trialDirOf(store, run, from.record.case, column, trial);
  mkdirSync(dir, { recursive: true });
  const ref: TrialRef = from.record.reused ?? {
    run: from.record.run,
    column: from.record.column,
    trial: from.record.trial,
  };
  writeFileSync(join(dir, REUSED_FILE), `${JSON.stringify(ref)}\n`);
}

/** Each case built once, as a trial would see it, for its digest. */
export function caseDigests(
  dataDir: string,
  cases: readonly CaseInfo[],
  tmp: string,
): Map<string, string> {
  const digests = new Map<string, string>();
  const scratch = mkdtempSync(join(tmp, "awf-lab-reuse-"));
  try {
    for (const [i, info] of cases.entries()) {
      const built = join(scratch, String(i));
      mkdirSync(built);
      buildCase(dataDir, info, built);
      digests.set(info.name, folderDigest(built));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return digests;
}
