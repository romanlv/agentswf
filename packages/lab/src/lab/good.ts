import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { type GoodRecord, GoodRecordSchema } from "../format/records";
import type { Gathered } from "../format/trial-file";
import { checkSchema, describeProblems } from "../shared/validate";
import { type CaseInfo, type DatasetInfo, filesUnder, GOOD_DIR, GOOD_RECORD } from "./dataset";
import { type FactsReader, recordOf } from "./facts";
import { buildCase, makeTrialFolders } from "./folders";
import { decidersOf, failsIn, gradeTrial, type LabGrader } from "./grading";
import { Refusal } from "./refusal";
import type { StoredTrial } from "./store";

// A case's known good record, `key/good/record.json`, with the files its trial's `evidence` saved
// beside it: graded by `facts`, `expect` and the code graders with no `setup`, workflow or agent,
// so a key or grading that's wrong shows before anything is spent.

/** A known good record as read: the record, and the files saved beside it. */
type GoodRead = { record: Gathered; files: string[] } | { problem: string };

/** `key/good/record.json`, checked, with the files beside it; a problem when it doesn't read. */
export function readGood(info: CaseInfo): GoodRead | undefined {
  if (!info.good) return undefined;
  const file = join(info.good.dir, GOOD_RECORD);
  if (!existsSync(file)) return { problem: `key/${GOOD_DIR}/ has no ${GOOD_RECORD}` };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { problem: `key/${GOOD_DIR}/${GOOD_RECORD} is no JSON: ${(error as Error).message}` };
  }
  const checked = checkSchema(GoodRecordSchema, raw);
  if (!checked.ok) {
    return { problem: describeProblems(`key/${GOOD_DIR}/${GOOD_RECORD}`, checked.problems) };
  }
  const files = filesUnder(info.good.dir)
    .map((path) => relative(info.good!.dir, path))
    .filter((path) => path !== GOOD_RECORD);
  return { record: gatheredOf(checked.value, files), files };
}

/** A partial record filled out as `facts` reads a trial's: what it leaves out is empty. */
function gatheredOf(record: GoodRecord, files: readonly string[]): Gathered {
  return {
    ...(record.result !== undefined ? { result: record.result } : {}),
    stages: record.stages ?? {},
    stubbedStages: record.stubbedStages ?? {},
    ...(record.stoppedAfter !== undefined ? { stoppedAfter: record.stoppedAfter } : {}),
    calls: record.calls ?? {},
    requests: record.requests ?? [],
    ...(record.values !== undefined ? { values: record.values } : {}),
    files: record.files ?? [...files],
  };
}

export type GoodCheck = {
  case: string;
  /** Whether the record passed: false when it failed, errored, or didn't read. */
  passed: boolean;
  /** A pass that left a grader out, or was graded by nothing: worth a line, as a failure is. */
  partial?: true;
  line: string;
};

/**
 * Grades the known good records of these cases, those that have one: `facts` in one helper, then
 * `expect` and the code graders, in `grading.ts`'s order. A grader that reads the trial is skipped
 * when no file is saved beside the record, and said so. Agent and manual graders never run here.
 */
export async function checkGood(args: {
  info: DatasetInfo;
  cases: readonly CaseInfo[];
  graders: readonly LabGrader[];
  facts: FactsReader;
  tmp: string;
  env: Record<string, string>;
  params: Record<string, string>;
}): Promise<GoodCheck[]> {
  const graders = args.graders.filter((g) => !g.costly && !g.manual);
  const read = args.cases.flatMap((info) => {
    const good = readGood(info);
    return good ? [{ info, good }] : [];
  });
  const readable = read.flatMap(({ info, good }) => ("record" in good ? [{ info, good }] : []));
  const folders = makeTrialFolders(args.tmp, "case-check");
  try {
    const facts = await args.facts(
      readable.map((r) => r.good.record),
      folders.parent,
    );
    const checks: GoodCheck[] = [];
    for (const { info, good } of read) {
      const say = (passed: boolean, what: string, partial = false): GoodCheck => ({
        case: info.name,
        passed,
        ...(partial ? { partial: true as const } : {}),
        line: `${info.name}: the known good record ${what}`,
      });
      if ("problem" in good) {
        checks.push(say(false, `doesn't read: ${good.problem}`));
        continue;
      }
      const made = facts[readable.findIndex((r) => r.info === info)];
      if (!made || "problem" in made) {
        const problem = made?.problem ?? { code: "facts-missing", reason: "facts gave no answer" };
        checks.push(say(false, `errored (${problem.code}): ${problem.reason}`));
        continue;
      }
      const noFiles = good.files.length === 0;
      // A grader that reads the trial reads its saved files, and none were saved.
      const skipped = noFiles ? graders.filter((g) => g.reads === "trial") : [];
      const caseDir = join(folders.parent, `case-${checks.length}`);
      mkdirSync(caseDir);
      buildCase(args.info.dataDir, info, caseDir);
      const kept = join(folders.parent, `kept-${checks.length}`);
      mkdirSync(kept);
      for (const file of good.files) {
        mkdirSync(dirname(join(kept, file)), { recursive: true });
        cpSync(join(info.good!.dir, file), join(kept, file));
      }
      const running = graders.filter((g) => !skipped.includes(g));
      const work = join(folders.parent, `work-${checks.length}`);
      mkdirSync(work);
      const graded = await gradeTrial({
        info,
        facts: made.facts,
        stages: good.record.stages,
        result: good.record.result ?? null,
        caseDir,
        scratch: null,
        kept,
        work,
        env: args.env,
        params: args.params,
        expect: Object.keys(info.key.expect ?? {}).length > 0,
        good: true,
        graders: running,
        deciders: decidersOf(info.key, running),
      });
      const unread = skipped.filter((g) => g.appliesTo?.(info.key) ?? true).map((g) => g.name);
      const without =
        unread.length > 0
          ? `; not graded by ${unread.join(", ")}, which read${unread.length === 1 ? "s" : ""} the trial's files, and none is saved beside it`
          : "";
      if ("errored" in graded) {
        const { code, reason } = graded.errored;
        checks.push(say(false, `errored${code ? ` (${code})` : ""}: ${reason}`));
        continue;
      }
      const entries = graded.entries;
      const erred = entries.find((e) => e.errored);
      const deciders = decidersOf(info.key, running);
      const undecided = entries.find((e) => deciders.has(e.grader) && e.verdict === "undecided");
      if (erred) {
        checks.push(say(false, `errored in ${erred.grader}: ${erred.errored!.reason}`));
      } else if (failsIn(entries, deciders)) {
        const failing = entries.find((e) => deciders.has(e.grader) && e.verdict === "failed")!;
        const reason = failing.reasons[0]?.text;
        checks.push(
          say(false, `fails: ${failing.grader}${reason ? `: ${reason}` : ""}: the case's to fix`),
        );
      } else if (undecided) {
        checks.push(say(false, `is undecided by ${undecided.grader}`));
      } else if (entries.length === 0) {
        checks.push(say(true, `is graded by nothing${without}`, true));
      } else checks.push(say(true, `passes${without}`, without !== ""));
    }
    return checks;
  } finally {
    rmSync(folders.parent, { recursive: true, force: true });
  }
}

/**
 * Why a trial's record can't be vouched for, if it can't: it errored, leaked or threw. Grading's
 * error on it, in `facts` or `expect`, is the key's or `grading.ts`'s, never the record's.
 */
export function unpinnable(trial: StoredTrial): string | undefined {
  const { record } = trial;
  if (record.leaked) return "it leaked: the key turned up where it ran";
  if (record.errored && record.errored.phase !== "facts") {
    return `it errored by ${record.errored.by}: ${record.errored.reason}`;
  }
  if (record.workflowError !== undefined) return `its workflow threw: ${record.workflowError}`;
  if (record.stopped !== undefined) return `its workflow stopped itself: ${record.stopped}`;
  if (record.stages === undefined) return "it kept no record";
  return undefined;
}

/**
 * Writes a trial's record as a case's known good record, `{caseDir}/key/good/`, with the files
 * its `evidence` saved beside it; built whole, then moved into place over any older one.
 */
export function writeGood(caseDir: string, trial: StoredTrial): string {
  const keptDir = join(trial.dir, "kept");
  if (existsSync(join(keptDir, GOOD_RECORD))) {
    throw new Refusal(
      `trial ${trial.record.trialId}'s evidence saved a file named ${GOOD_RECORD}, which the known good record's own name would hide`,
    );
  }
  const target = join(caseDir, "key", GOOD_DIR);
  mkdirSync(join(caseDir, "key"), { recursive: true });
  const building = mkdtempSync(join(caseDir, "key", ".good-"));
  try {
    if (existsSync(keptDir)) cpSync(keptDir, building, { recursive: true });
    writeFileSync(
      join(building, GOOD_RECORD),
      `${JSON.stringify(recordOf(trial.record), null, 2)}\n`,
    );
    rmSync(target, { recursive: true, force: true });
    renameSync(building, target);
  } finally {
    rmSync(building, { recursive: true, force: true });
  }
  return join(target, GOOD_RECORD);
}
