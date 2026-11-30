import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Params, TrialRecord } from "../format/records";
import { versionKey } from "../shared/version";
import { type CaseInfo, folderDigest, sha256 } from "./dataset";
import { buildCase, makeSnapshotFolder } from "./folders";
import { canonical } from "./grading";
import { trialOutcome } from "./outcome";
import { REUSED_FILE, readableRuns, type StoredTrial, type TrialRef, trialDirOf } from "./store";
import type { ResolvedSettings } from "./trial-settings";
import { durationMs } from "./trial-settings";

// A stored trial is reused while what it was declared and given matches (lab-config, Versions):
// the version's major, minor and pre-release tag, the `agentswf` and lab versions, the resolved
// target settings and parameters as values, and the built case by its content. The lab never looks
// at the code: a change the person didn't version reuses the trials, and `--fresh` runs them again.

export { REUSE_DAYS } from "./workspace";

/** This lab's own version, which a trial's record is made by. */
export const LAB_VERSION: string = JSON.parse(
  readFileSync(join(import.meta.dir, "../../package.json"), "utf8"),
).version;

export function reuseKey(parts: {
  /** The column's version: its `target.ts`'s, or a loop's id of its code. */
  version: string;
  params: Params;
  input: string;
  /** The column's sandbox and limits, resolved. */
  settings: ResolvedSettings;
  awf: string;
}): string {
  // A limit is its length, however written: 60s and 1m are one setting.
  const { limits } = parts.settings;
  const settings = {
    ...parts.settings,
    limits: {
      setup: durationMs(limits.setup),
      run: durationMs(limits.workflow),
      after: durationMs(limits.after),
    },
  };
  return sha256(
    canonical({ ...parts, settings, version: versionKey(parts.version), lab: LAB_VERSION }),
  );
}

/** A stored trial that may stand in for a new one: it ran to an end the workflow owns. */
function reusable(record: TrialRecord, now: Date, days: number): boolean {
  // One whose grading couldn't start is kept: `grading.ts` is what to fix, and grades it again.
  const errored = record.errored && record.errored.phase !== "facts";
  if (!record.reuse || !record.trialId || record.leaked || errored) return false;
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
      if (!reusable(record, now, days) || seen.has(record.trialId!)) continue;
      seen.add(record.trialId!);
      // A trial the lab couldn't grade for its own reasons is run again rather than kept, and so is
      // one whose workflow threw: a fix to the bug should show on the next run, bumped or not.
      if (
        record.workflowError !== undefined ||
        (trialOutcome(record, trial.scores).outcome === "errored" &&
          record.errored?.phase !== "facts")
      )
        continue;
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
    labRun: from.record.labRun,
    column: from.record.column,
    trial: from.record.trial,
  };
  writeFileSync(join(dir, REUSED_FILE), `${JSON.stringify(ref)}\n`);
}

/** A case built as a trial sees it, and its digest. */
export type BuiltCase = { input: string; dir: string };

/**
 * Each case built once as the run starts, which every trial of the run copies: a case edited while
 * the run goes changes none of them. `drop` removes the built folders.
 */
export function buildCases(
  dataDir: string,
  cases: readonly CaseInfo[],
  tmp: string,
): { built: Map<string, BuiltCase>; drop: () => void } {
  const built = new Map<string, BuiltCase>();
  const scratch = makeSnapshotFolder(tmp);
  const drop = () => rmSync(scratch, { recursive: true, force: true });
  try {
    for (const [i, info] of cases.entries()) {
      const dir = join(scratch, String(i));
      mkdirSync(dir);
      buildCase(dataDir, info, dir);
      built.set(info.name, { input: folderDigest(dir), dir });
    }
  } catch (error) {
    drop();
    throw error;
  }
  return { built, drop };
}
