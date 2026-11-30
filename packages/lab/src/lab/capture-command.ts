import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { LABEL_KIND, type Mark as LabelMark } from "../format/records";
import {
  CAPTURE_FILE,
  capturedKey,
  checkCaptured,
  findRealRun,
  findTrial,
  freeName,
  type Mark,
  readRealRun,
  writeCase,
} from "./capture";
import { runHelper } from "./code-graders";
import {
  type Context,
  envOf,
  loadDataset,
  refuseLabRun,
  tmpOf,
  withLock,
  workspaceOf,
} from "./command-context";
import { type DatasetInfo, folderDigest, GOOD_RECORD, INPUT_DIR, readCases } from "./dataset";
import { buildCase } from "./folders";
import { unpinnable, writeGood } from "./good";
import { appendLabel, readLabels } from "./labels";
import { factsOf } from "./outcome";
import { writeLabels } from "./record-copies";
import { Refusal } from "./refusal";
import type { StoredTrial } from "./store";
import { afterMsOf } from "./trial-settings";
import { type CaseWorkspace, recordsOf } from "./workspace";

// `case capture`, `case pin` and `label`: your mark on a trial, a case made from a trial
// or a real run, and a trial's record kept as its case's known good record.

/**
 * `case capture {run id}`: a case from a past run of the workflow. A trial's run has its case: its
 * own `input/` is copied, and `--good` drafts `expect` from the trial's facts and keeps its record
 * as the new case's known good record. A real run, from the project's `.awf/runs`, becomes cases
 * through the dataset's `capture.ts`. Every key is a draft, so no grader runs on it until the
 * person finishes it.
 */
export async function captureCommand(context: Context, names: readonly string[]): Promise<number> {
  const { options } = context;
  const [given, ...extra] = names;
  if (!given) {
    throw new Refusal(
      "case capture needs a trial's id, which report --case {case} lists, or a real run's awf run id",
    );
  }
  if (extra.length > 0) {
    throw new Refusal(`case capture takes one id; got ${names.length}: ${names.join(" ")}`);
  }
  if (options.good === (options.needsWork !== undefined)) {
    throw new Refusal(
      options.good
        ? 'case capture takes --good or --needs-work "{note}", not both'
        : 'case capture needs --good or --needs-work "{note}": how the run went',
    );
  }
  const mark: Mark = options.good
    ? { mark: "good" }
    : { mark: "needs-work", note: options.needsWork! };
  const workspace = workspaceOf(context);
  refuseLabRun(workspace, given, "case capture");
  const { info } = loadDataset(context, workspace, options.dataset);
  return withLock(context, workspace, () => captureLocked(context, workspace, info, given, mark));
}

async function captureLocked(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  given: string,
  mark: Mark,
): Promise<number> {
  const say = (dir: string, from: string) =>
    context.stdout(
      `wrote ${relative(context.cwd, dir) || dir}, ${from}: its key is a draft to finish`,
    );

  const trial = findTrial(workspace.store, given);
  if (trial) {
    if (trial.record.dataset !== info.name) {
      throw new Refusal(
        `trial ${given} is of dataset ${trial.record.dataset}: --dataset ${trial.record.dataset}`,
      );
    }
    const source = join(info.dataDir, "cases", trial.record.case);
    if (!existsSync(source))
      throw new Refusal(`case ${trial.record.case} is no longer in ${info.name}`);
    const why = mark.mark === "good" ? unpinnable(trial) : undefined;
    if (why) {
      throw new Refusal(
        `trial ${given} can't be a known good record: ${why}; --needs-work "{note}" captures it`,
      );
    }
    const dir = writeCase(info, freeName(info, trial.record.case), {
      filesFrom: join(source, INPUT_DIR),
      key: capturedKey(given, mark, factsOf(trial.scores)),
    });
    if (mark.mark === "good") writeGood(dir, trial);
    say(
      dir,
      `from trial ${trial.record.trial} of case ${trial.record.case} in run ${trial.record.labRun}${mark.mark === "good" ? ", its record the known good record" : ""}`,
    );
    // The case says what a good result is; the trial it came from keeps the person's mark.
    labelTrial(
      workspace,
      trial,
      mark.mark,
      mark.mark === "needs-work" ? mark.note : undefined,
      context.environment.now ?? (() => new Date()),
    );
    if (folderDigestOfCase(info, trial.record.case, tmpOf(context)) !== trial.record.input) {
      context.stderr(
        `note: case ${trial.record.case} changed since that trial ran; its files were copied as they are now`,
      );
    }
    return 0;
  }

  const found = findRealRun(
    [workspace.root, ...(workspace.repository ? [workspace.repository] : [])],
    given,
  );
  if (!found) {
    throw new Refusal(
      `no trial or run ${given}: neither a trial in ${workspace.store} nor a run in ${join(workspace.root, ".awf/runs")}`,
    );
  }
  const file = join(info.evalDir, CAPTURE_FILE);
  if (!existsSync(file)) {
    throw new Refusal(
      `run ${given} is a real run: ${relative(context.cwd, file) || file} turns one into cases, and ${info.name} has none`,
    );
  }
  const work = mkdtempSync(join(tmpOf(context), "awf-lab-capture-"));
  let answer: { cases?: unknown; error?: string };
  try {
    answer = (await runHelper(
      { mode: "capture", file, input: { run: readRealRun(found), root: workspace.root } },
      {
        root: workspace.root,
        work,
        env: envOf(context),
        timeoutMs: afterMsOf(info),
        name: "capture",
      },
    )) as typeof answer;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (answer.error !== undefined) throw new Refusal(`${file}: ${answer.error}`);
  const run = readRealRun(found);
  if (mark.mark === "good" && run.outcome !== "completed") {
    throw new Refusal(
      `run ${given} of ${run.workflow} ${run.outcome === "running" ? "has not ended" : `ended ${run.outcome}`}: --good takes a completed run; --needs-work "{note}" captures it`,
    );
  }
  const taken = new Set<string>();
  for (const each of checkCaptured(file, answer.cases)) {
    const name = freeName(info, each.name, taken);
    taken.add(name);
    const dir = writeCase(info, name, {
      ...(each.files ? { files: each.files } : {}),
      ...(each.input !== undefined ? { input: each.input } : {}),
      key: capturedKey(given, mark, each.facts),
    });
    say(dir, `from ${run.workflow}'s run ${given}`);
  }
  return 0;
}

/** A case as a trial would be built from it now, for its digest. */
function folderDigestOfCase(info: DatasetInfo, name: string, under: string): string | undefined {
  const tmp = mkdtempSync(join(under, "awf-lab-capture-case-"));
  try {
    const found = readCases(info).find((c) => c.name === name);
    if (!found) return undefined;
    buildCase(info.dataDir, found, tmp);
    return folderDigest(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * `label`: your mark on one trial, found by its trial id, as `capture` finds
 * it. A coding agent the person told what was wrong runs it too, and a web interface would.
 */
export function label(context: Context, names: readonly string[]): number {
  const { options } = context;
  const given = [options.good, options.needsWork !== undefined, options.clear].filter(Boolean);
  if (names.length === 0) {
    throw new Refusal("label needs a trial's id, which report --case {case} lists");
  }
  if (names.length > 1) {
    throw new Refusal(`label takes one trial's id; got ${names.length}: ${names.join(" ")}`);
  }
  if (given.length !== 1) {
    throw new Refusal(
      `label ${given.length === 0 ? "needs" : "takes one of"} --good, --needs-work "{note}" or --clear`,
    );
  }
  const workspace = workspaceOf(context);
  const trialId = names[0]!;
  refuseLabRun(workspace, trialId, "label");
  const trial = findTrial(workspace.store, trialId);
  if (!trial) {
    throw new Refusal(
      `no trial ${trialId} in ${workspace.store}; awf-lab report --case {case} lists each trial's id`,
    );
  }
  const mark = options.good ? "good" : options.clear ? "cleared" : "needs-work";
  if (mark === "cleared" && !readLabels(workspace.store, trial.record.dataset).has(trialId)) {
    context.stdout(`${trialId} had no label`);
    return 0;
  }
  labelTrial(
    workspace,
    trial,
    mark,
    options.needsWork,
    context.environment.now ?? (() => new Date()),
  );
  const { record } = trial;
  context.stdout(
    mark === "cleared"
      ? `cleared the label of ${record.case} trial ${record.trial}`
      : `labeled ${record.case} trial ${record.trial} ${mark}${options.needsWork ? `: ${options.needsWork}` : ""}`,
  );
  return 0;
}

/**
 * `case pin {trial id}`: the trial's record as the known good record of the case it ran, with the
 * files its `evidence` saved, and the trial labeled good. A trial that failed is taken: the person
 * vouches for it, and `case check` then fails on the key. One that errored, leaked or threw is not,
 * nor is a known good record replaced without `--replace`.
 */
export async function casePin(context: Context, names: readonly string[]): Promise<number> {
  const [given, ...extra] = names;
  if (!given) throw new Refusal("case pin needs a trial's id, which report --case {case} lists");
  if (extra.length > 0) {
    throw new Refusal(`case pin takes one trial's id; got ${names.length}: ${names.join(" ")}`);
  }
  const workspace = workspaceOf(context);
  refuseLabRun(workspace, given, "case pin");
  return withLock(context, workspace, async () => {
    const trial = findTrial(workspace.store, given);
    if (!trial) {
      throw new Refusal(
        `no trial ${given} in ${workspace.store}; awf-lab report --case {case} lists each trial's id`,
      );
    }
    const why = unpinnable(trial);
    if (why) throw new Refusal(`trial ${given} can't be a known good record: ${why}`);
    const { record } = trial;
    const { info, cases } = loadDataset(context, workspace, record.dataset, "all");
    const found = cases.find((c) => c.name === record.case);
    if (!found) throw new Refusal(`case ${record.case} is no longer in ${info.name}`);
    if (found.good && !context.options.replace) {
      throw new Refusal(
        `case ${record.case} has a known good record, ${join(found.good.dir, GOOD_RECORD)}: --replace replaces it`,
      );
    }
    const file = writeGood(found.dir, trial);
    labelTrial(workspace, trial, "good", undefined, context.environment.now ?? (() => new Date()));
    context.stdout(
      `wrote ${relative(context.cwd, file) || file}, trial ${record.trial} of case ${record.case} in run ${record.labRun}, and labeled the trial good`,
    );
    if (folderDigestOfCase(info, record.case, tmpOf(context)) !== record.input) {
      context.stderr(
        `note: case ${record.case} changed since that trial ran: case check grades its record against the key as it is now`,
      );
    }
    return 0;
  });
}

function labelTrial(
  workspace: CaseWorkspace,
  trial: StoredTrial,
  mark: LabelMark,
  note: string | undefined,
  now: () => Date,
): void {
  appendLabel(workspace.store, trial.record.dataset, {
    kind: LABEL_KIND,
    trialId: trial.record.trialId!,
    case: trial.record.case,
    mark,
    ...(note ? { note } : {}),
    at: now().toISOString(),
  });
  const records = recordsOf(workspace, trial.record.dataset);
  if (records) writeLabels(workspace.store, records);
}
