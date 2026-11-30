import type { Gathered, Refused } from "./trial-file";

// What the lab hands a trial's process, and what `defineEnv` gives back: the one seam between the
// lab's side and `@agentswf/lab`, which runs in the project's process.

/** The environment variables the lab sets for a trial's `awf run`. */
export const TRIAL_ENV = {
  /**
   * The built case folder: the data folder's `shared/`, or what the key's `shared` names of it,
   * and the case's `input/`. No key.
   */
  case: "AWF_LAB_CASE",
  /** The trial file `defineTarget` appends to. */
  trial: "AWF_LAB_TRIAL",
  /** The trial's empty scratch folder, also the run's `--cwd`. */
  scratch: "AWF_LAB_SCRATCH",
  /** The code folder: your checkout, or a folder `--against` names. */
  root: "AWF_LAB_ROOT",
  /** `TrialSettings` as JSON. */
  settings: "AWF_LAB_SETTINGS",
  /** The trial's parameters, `{ name: value }` as JSON. */
  params: "AWF_LAB_PARAMS",
  /** A grader workflow's grade folder, which `gradeCase()` reads. */
  grade: "AWF_LAB_GRADE",
} as const;

/** The files of a grade folder, as the lab writes them and `gradeCase()` reads them. */
export const GRADE_FILES = {
  /** `grade.json`, `kind: awf.lab-grade/1`. */
  grade: "grade.json",
  /** The built case folder. */
  case: "case",
  /** The key without its marker. */
  key: "key.json",
  /** The case's `key/` folder, when it has one. */
  keyDir: "key",
  result: "result.json",
  /** `{ facts }`, and `stages` for a grader that reads the trial, which alone gets `result` and `kept`. */
  facts: "facts.json",
  /** The files `evidence` named, saved from the trial's scratch folder. */
  kept: "kept",
  /** `{ key, parts }`: the grader's earlier parts, when they still count. */
  previous: "previous.json",
} as const;

/** From `target.ts`, resolved by the lab. */
export type TrialSettings = {
  dataset: string;
  /** The eval folder, whose files are never the workflow's source. */
  datasetDir?: string;
  /** `limits.setup`, in ms. */
  setupMs: number;
  /** `limits.workflow`, the workflow's limit, in ms. */
  workflowMs: number;
  /** `limits.after`, `evidence`'s and cleanup's, in ms. */
  afterMs: number;
  /** Hosts the workflow's code may reach for real: `sandbox.network.code` and the engine's own. */
  codeHosts: string[];
};

/** The run's value: `awf run --json`'s `value` for a trial that completed. */
export type EnvValue = Gathered & {
  /** Absent when the workflow never loaded. */
  workflow?: { name: string; version?: string };
  unused: string[];
  refused: Refused[];
};
