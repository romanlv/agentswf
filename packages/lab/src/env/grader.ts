import type { Part } from "../format/records";
import type { Key } from "../format/settings";
import { checkVersion } from "../shared/version";
import { checkGraderName, refuseUnknown } from "./files";
import type { Fact } from "./index";

/** What a code grader's export carries, checked by the helper that loads `graders.ts`. */
export const GRADER_KIND = "awf.case-grader/0";

/** What every grader is given. */
export type GradeInput<R = unknown> = {
  case: {
    name: string;
    /** The built case folder: the dataset's shared files and the case's own, and `input.json`. */
    dir: string;
    // biome-ignore lint/suspicious/noExplicitAny: typed by the reader, as `trial.input` is.
    input: any;
    /** The case's key, without its marker. */
    key: Omit<Key, "marker">;
    /** The case's `key/` folder, the files a grader needs, when it has one. */
    keyDir?: string;
  };
  /**
   * The workflow's whole result. Typed as `R`: a case that stops at `stopAfterStage`
   * gives `null`, and its grader says so itself.
   */
  result: R;
  /**
   * The trial's working folder, as the workflow left it; null under `score`, which grades a kept
   * trial: a grader that needs one rebuilds it from the case.
   */
  scratch: string | null;
  /** Where the files `evidence` named were saved from the scratch folder. */
  kept: string;
  /** The trial's parameters. */
  params: Record<string, string>;
};

/** What a grader that `readsFacts` is given besides. */
export type FactsInput = {
  /** What `grading.ts`'s `facts` read off the trial record. */
  facts: Record<string, Fact>;
  /** The stages' values, by name. */
  stages: Record<string, unknown>;
};

/** A count out of a total, or a plain value; pooled per column in the report. */
export type GradeNumber = { count: number; of: number } | { value: number };

export type Grade = {
  verdict?: "passed" | "failed" | "undecided";
  numbers?: Record<string, GradeNumber>;
  /** Why, each about a field, a criterion or a part of the result. */
  reasons?: { about: string; text: string }[];
  /** One per thing judged, such as a criterion or a finding, with its verdict or label and votes. */
  parts?: Part[];
  /** The grader doesn't apply to this case, and why; given with no verdict and no numbers. */
  notApplies?: string;
};

export type CodeGrader = {
  readonly kind: typeof GRADER_KIND;
  readonly name: string;
  readonly version: string;
  readonly readsFacts: boolean;
  readonly manual: boolean;
  grade(input: GradeInput & Partial<FactsInput>): Grade | Promise<Grade>;
};

type GraderOptions = {
  /** How `score --grader` and the report name it. */
  name: string;
  /**
   * Semver, required: bump its major or minor, or give it a pre-release tag, when it grades
   * differently, so `score` grades again; a patch or build part says it grades the same.
   */
  version: string;
  /** Run only by `score --grader`; never decides a verdict. */
  manual?: boolean;
};

/**
 * A code grader, listed in `grading.ts`'s `graders`: a rule that holds for every case. It runs
 * after `expect`, in a process of its own in your checkout. `readsFacts: true` gives it the facts
 * `grading.ts`'s `facts` read and the stages' values.
 *
 * `version`, semver, is stored on every grade: a grade is kept while its major, minor and
 * pre-release tag stay the same.
 */
export function defineGrader<R = unknown>(
  spec: GraderOptions & {
    readsFacts: true;
    grade(input: GradeInput<R> & FactsInput): Grade | Promise<Grade>;
  },
): CodeGrader;
export function defineGrader<R = unknown>(
  spec: GraderOptions & {
    readsFacts?: false;
    grade(input: GradeInput<R>): Grade | Promise<Grade>;
  },
): CodeGrader;
export function defineGrader(
  spec: GraderOptions & {
    readsFacts?: boolean;
    // biome-ignore lint/suspicious/noExplicitAny: either overload's input.
    grade(input: any): Grade | Promise<Grade>;
  },
): CodeGrader {
  refuseUnknown("defineGrader", spec, ["name", "version", "readsFacts", "manual", "grade"]);
  const name = checkGraderName("defineGrader", spec.name);
  const version = spec.version;
  const bad = checkVersion(version);
  if (bad) throw new Error(`defineGrader ${name}: ${bad}`);
  if (typeof spec.grade !== "function")
    throw new Error(`defineGrader ${name}: grade is a function`);
  return {
    kind: GRADER_KIND,
    name,
    version,
    readsFacts: spec.readsFacts === true,
    manual: spec.manual === true,
    grade: spec.grade,
  };
}
