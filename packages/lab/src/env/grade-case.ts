import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GRADE_KIND, type Previous } from "../format/records";
import { GRADE_FILES, TRIAL_ENV } from "../format/trial-env";
import type { GradeInput, Reads, TrialInput } from "./grader";
import type { Fact } from "./index";

/**
 * What a grader workflow is given: a code grader's input and its earlier parts. `result`,
 * `stages`, `scratch` and `kept` are there when it `reads: "trial"`.
 */
export type GradeCase<R = unknown> = GradeInput &
  Partial<TrialInput<R>> & {
    /**
     * This grader's parts from its newest grade of the trial, and the key digest they were graded
     * on, when that grade did not error and has this grader's `{major}.{minor}`: judge only what
     * the key's change touched. Absent otherwise.
     */
    previous?: Previous;
  };

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Reads the grade folder the lab names in `AWF_LAB_GRADE`: a grader workflow calls it in its
 * `run`, and returns a grade (`verdict`, `numbers`, `reasons`, `parts` or `notApplies`) as its
 * result. Typed as `R`, the workflow's result.
 */
export function gradeCase<R = unknown>(): GradeCase<R> {
  const dir = process.env[TRIAL_ENV.grade];
  if (!dir) {
    throw new Error(
      `gradeCase() reads the grade folder awf-lab names in ${TRIAL_ENV.grade}: run this grader through awf-lab run or score`,
    );
  }
  const grade = readJson(join(dir, GRADE_FILES.grade)) as {
    kind?: unknown;
    case: string;
    scratch: string | null;
    params: Record<string, string>;
    reads: Reads;
  };
  if (grade.kind !== GRADE_KIND) {
    throw new Error(
      `${join(dir, GRADE_FILES.grade)} is ${String(grade.kind)}, not ${GRADE_KIND}: this grader's @agentswf/lab is another version than the lab's`,
    );
  }
  const caseDir = join(dir, GRADE_FILES.case);
  const inputFile = join(caseDir, "input.json");
  const keyDir = join(dir, GRADE_FILES.keyDir);
  const previousFile = join(dir, GRADE_FILES.previous);
  const { facts, stages } = readJson(join(dir, GRADE_FILES.facts)) as {
    facts: Record<string, Fact>;
    stages?: Record<string, unknown>;
  };
  const trial =
    grade.reads === "trial"
      ? {
          result: readJson(join(dir, GRADE_FILES.result)) as R,
          stages: stages ?? {},
          scratch: grade.scratch,
          kept: join(dir, GRADE_FILES.kept),
        }
      : {};
  return {
    case: {
      name: grade.case,
      dir: caseDir,
      input: existsSync(inputFile) ? readJson(inputFile) : {},
      key: readJson(join(dir, GRADE_FILES.key)) as GradeInput["case"]["key"],
      ...(existsSync(keyDir) ? { keyDir } : {}),
    },
    facts,
    params: grade.params,
    ...trial,
    ...(existsSync(previousFile) ? { previous: readJson(previousFile) as Previous } : {}),
  };
}
