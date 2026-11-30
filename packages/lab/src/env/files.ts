import type { DatasetEntry, LoopEntry } from "../format/settings";
import { checkVersion } from "../shared/version";
import type { CaseComparison } from "./compare";
import type { CodeGrader, Reads } from "./grader";
import type { Facts, RecordOf, TargetDefinition } from "./index";

// What `grading.ts` and `evals/awf-lab.config.ts` export, and what marks each value the lab's
// helper hands over. The marks live in code, never in the files a person writes.

/** The spec `defineTarget` was given, on what it returns: what the lab reads of `target.ts`. */
export const TARGET_SPEC = Symbol.for("agentswf.lab.target");
const REQUIRED = Symbol.for("agentswf.lab.required");
const DESCRIBING = Symbol.for("agentswf.lab.describing");

export const GRADING_KIND = "awf.lab-grading/0";
export const LAB_KIND = "awf.lab-settings/0";
export const WORKFLOW_GRADER_KIND = "awf.lab-workflow-grader/0";
export const SENTENCES_KIND = "awf.lab-sentences/0";

/**
 * Whether these files are being read by the lab's helper, rather than run: `defineTarget` then
 * makes no workflow, and loads no engine.
 */
export function describing(): boolean {
  return (globalThis as { [DESCRIBING]?: boolean })[DESCRIBING] === true;
}

export function startDescribing(): void {
  (globalThis as { [DESCRIBING]?: boolean })[DESCRIBING] = true;
}

/** A parameter `target.ts` declares with no default: a run is refused until it is given a value. */
export type RequiredParam<T extends string = string> = {
  readonly [REQUIRED]: true;
  /** Never set: carries the value's type. */
  readonly value?: T;
};

/** A parameter with no default, in `defineTarget`'s `params`. */
export function required<T extends string = string>(): RequiredParam<T> {
  return { [REQUIRED]: true };
}

export const isRequired = (value: unknown): value is RequiredParam =>
  typeof value === "object" && value !== null && (value as RequiredParam)[REQUIRED] === true;

/** Refuses a field a spec doesn't take: an unknown field is a mistake, never ignored. */
export function refuseUnknown(what: string, spec: object, fields: readonly string[]): void {
  const unknown = Object.keys(spec).filter((field) => !fields.includes(field));
  if (unknown.length > 0) {
    throw new Error(`${what}: unknown field ${unknown.join(", ")}; it takes ${fields.join(", ")}`);
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Checks a grader's name, which `score --grader` and a metric's `{grader}.{name}` use. */
export function checkGraderName(what: string, name: unknown): string {
  if (typeof name !== "string" || !NAME.test(name)) {
    throw new Error(
      `${what}: name ${JSON.stringify(name)} is letters, digits, _ and -, starting with a letter or digit`,
    );
  }
  if (name === "expect") {
    throw new Error(`${what}: ${name} is the lab's own; name your grader otherwise`);
  }
  return name;
}

/** Checks a grader's `reads`: what it grades from. */
export function readsOf(what: string, reads: unknown): Reads {
  if (reads !== "facts" && reads !== "trial") {
    throw new Error(
      `${what}: reads is "facts", for a grader of the facts alone, or "trial", for one that also reads the record and the files evidence saved`,
    );
  }
  return reads;
}

/** A grader workflow: a workflow whose agents decide what code can't. */
export type WorkflowGrader = {
  readonly kind: typeof WORKFLOW_GRADER_KIND;
  readonly name: string;
  readonly version: string;
  /** Loads the workflow; its file is read from the import, so write it as `() => import("./graders/x")`. */
  readonly load: () => Promise<unknown>;
  readonly reads: Reads;
  readonly manual: boolean;
  readonly timeout?: string;
};

/** A grader's version, checked where it is made. */
function versionOf(what: string, version: unknown): string {
  const bad = checkVersion(version);
  if (bad) throw new Error(`${what}: ${bad}`);
  return version as string;
}

/**
 * A grader workflow of the eval folder, run with `awf run`: `load` is `() => import("./graders/x")`,
 * a literal path, which the lab reads to find the file. `version`, semver, is the grader's: its
 * grades are kept while its major, minor and pre-release tag stay the same. `reads: "facts"` gives
 * it the facts alone, `"trial"` also the result, the stages' values and the files `evidence` saved;
 * `manual` runs it only under `score --grader`, and it never decides a verdict.
 */
export function workflowGrader(
  load: () => Promise<unknown>,
  options: {
    name: string;
    version: string;
    reads: Reads;
    manual?: boolean;
    timeout?: string;
  },
): WorkflowGrader {
  refuseUnknown("workflowGrader", options, ["name", "version", "reads", "manual", "timeout"]);
  if (typeof load !== "function") {
    throw new Error('workflowGrader takes its workflow as () => import("./graders/x")');
  }
  const name = checkGraderName("workflowGrader", options.name);
  return {
    kind: WORKFLOW_GRADER_KIND,
    name,
    version: versionOf(`workflowGrader ${name}`, options.version),
    load,
    reads: readsOf(`workflowGrader ${name}`, options.reads),
    manual: options.manual === true,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  };
}

/** The lab's grader for a key's `must` and `must-not` sentences. */
export type SentencesGrader = {
  readonly kind: typeof SENTENCES_KIND;
  readonly name: string;
  readonly version: string;
  /** `{harness}/{model}`. */
  readonly agent: string;
  readonly voters?: number;
  readonly manual: boolean;
};

/**
 * The key's `must` and `must-not` sentences, each put to `voters` agents (3 unless set, odd), the
 * majority deciding. A key with sentences needs one that isn't `manual`. `version`, semver, is the
 * grader's, as on any other; another `agent` or `voters` grades again without a bump. Named
 * `sentences` unless given a `name`; a second one needs its own. Its voters read the trial: the
 * result, the facts, the stages' values and the files `evidence` saved.
 */
export function sentences(options: {
  agent: string;
  version: string;
  voters?: number;
  name?: string;
  manual?: boolean;
}): SentencesGrader {
  refuseUnknown("sentences", options, ["agent", "version", "voters", "name", "manual"]);
  return {
    kind: SENTENCES_KIND,
    name: options.name === undefined ? "sentences" : checkGraderName("sentences", options.name),
    version: versionOf("sentences", options.version),
    agent: options.agent,
    ...(options.voters !== undefined ? { voters: options.voters } : {}),
    manual: options.manual === true,
  };
}

export type Grader = CodeGrader | WorkflowGrader | SentencesGrader;

export type GradingSpec<T = TargetDefinition> = {
  /**
   * Turns a trial record into flat facts: strings, numbers, booleans or `null`. The key's `expect`
   * checks them, and graders read them. A plain function of the record, run outside the trial in
   * your checkout, so it can be fixed and run again on kept records. A fact that comes out
   * `undefined`, or a `facts` that throws, errors the trial as the dataset's (`facts-missing`).
   */
  facts?: (record: RecordOf<T>) => Facts | Promise<Facts>;
  /**
   * Graders, run in this order after the key's `expect`, stopping at the first that fails the
   * trial: list the cheap ones first.
   */
  graders?: readonly Grader[];
  /** The bar for every case: `"all"` unless set, or a fraction such as `"2/3"`; a key's wins. */
  pass?: string;
  /** What "better" means when two versions are compared. */
  compare?: CaseComparison;
};

export type Grading = GradingSpec<never> & { readonly kind: typeof GRADING_KIND };

/**
 * `grading.ts`'s default export: everything that decides a grade. `defineGrading<typeof target>`,
 * with `import type target from "./target"`, types the record `facts` reads.
 */
export function defineGrading<T = TargetDefinition>(spec: GradingSpec<T>): Grading {
  return { ...(spec as GradingSpec<never>), kind: GRADING_KIND };
}

export type LabSpec = {
  /** Where every run of the project is kept, in place of `~/.awf/lab/{main checkout's folder}-{first commit}`. */
  store?: string;
  reuse?: { days: number };
  /** Globs of files that aren't code under test, relative to the project. */
  ignore?: readonly string[];
  /** Datasets whose data is elsewhere, or settings over a folder's, by name. */
  datasets?: Record<string, DatasetEntry>;
  /** Loops by name: everything that defines each. The local file may add to one, field by field. */
  loops?: Record<string, LoopSpec>;
};

/**
 * A loop: its dataset, its brief, and the files a try may edit, those `allow` matches and `deny`
 * doesn't; `evals/`, `node_modules`, files git ignores and a key's text copied into code never.
 */
export type LoopSpec = Omit<LoopEntry, "dataset" | "brief" | "edit"> & {
  dataset: string;
  /** Relative to `evals/`. */
  brief: string;
  /** Globs relative to the project, as git shows paths; `["**"]` allows anything. */
  edit: { allow: readonly string[]; deny?: readonly string[] };
};

export type Lab = LabSpec & { readonly kind: typeof LAB_KIND };

/** `evals/awf-lab.config.ts`'s default export: the project's settings and datasets. */
export function defineLab(spec: LabSpec): Lab {
  return { ...spec, kind: LAB_KIND };
}
