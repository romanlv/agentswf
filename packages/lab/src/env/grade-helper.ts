import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CAPTURE_KIND, type Capture } from "./capture";
import {
  type CaseComparison,
  COMPARISON_KIND,
  type ComparisonCall,
  type RoomCall,
} from "./compare";
import { factsProblem } from "./facts";
import {
  GRADING_KIND,
  type Grading,
  isRequired,
  LAB_KIND,
  SENTENCES_KIND,
  type SentencesGrader,
  startDescribing,
  TRIAL_SPEC,
  WORKFLOW_GRADER_KIND,
  type WorkflowGrader,
} from "./files";
import { type CodeGrader, GRADER_KIND } from "./grader";

/**
 * Runs in a Bun process of its own the lab starts in your checkout, so dataset code never loads
 * into the lab's process. Reads a request file and writes its answer to the file it names:
 *
 * - `describe`: reads `trial.ts`, `grading.ts` and `awf-lab.config.ts`, running nothing they
 *   define; answers each as JSON, or `{ error }` naming the first that doesn't load.
 * - `facts`: runs `grading.ts`'s `facts` on each trial record; answers `{ facts: [...] }`, each
 *   `{ facts }` or `{ problem: { code, reason } }`, or `{ error }` when the file doesn't load.
 * - `grade`: runs one code grader of `grading.ts`; answers `{ grade, version }` or
 *   `{ error, version? }`.
 * - `capture`: runs the dataset's `capture.ts` on a real run; answers `{ cases }` or `{ error }`.
 * - `compare`: runs `grading.ts`'s `compare` on two columns' trials; answers `{ verdict, version }`,
 *   `{ none: true }` when it has none, or `{ error }`.
 * - `room`: runs its `room` on the start's trials; answers `{ room }`, `{ none: true }` when it has
 *   none or can't tell, or `{ error }`.
 */
type Request =
  | {
      mode: "describe";
      files: { trial?: string; grading?: string; lab?: string };
      out: string;
    }
  | {
      mode: "grade";
      /** `grading.ts`. */
      file: string;
      name: string;
      /** The case, facts and params; with `result`, `stages`, `scratch` and `kept`, for a grader that reads the trial. */
      input: Record<string, unknown>;
      out: string;
    }
  | {
      mode: "facts";
      /** `grading.ts`. */
      file: string;
      records: unknown[];
      out: string;
    }
  | {
      mode: "capture";
      /** The dataset's `capture.ts`. */
      file: string;
      input: { run: unknown; root: string };
      out: string;
    }
  | {
      mode: "compare";
      /** `grading.ts`. */
      file: string;
      input: ComparisonCall;
      out: string;
    }
  | {
      mode: "room";
      /** `grading.ts`. */
      file: string;
      input: RoomCall;
      out: string;
    };

const request = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Request;
const answer = (value: object) => writeFileSync(request.out, JSON.stringify(value));

const isGrader = (value: unknown): value is CodeGrader =>
  (value as CodeGrader | undefined)?.kind === GRADER_KIND &&
  typeof (value as CodeGrader).grade === "function";

/** An error's message; a build's, each of its errors, which say where the file is wrong. */
const messageOf = (error: unknown): string => {
  const inner = (error as { errors?: unknown })?.errors;
  if (Array.isArray(inner) && inner.length > 0) return inner.map(messageOf).join("; ");
  return error instanceof Error ? error.message : String(error);
};

/** `grading.ts`'s default export, or why it isn't one. */
async function gradingOf(file: string): Promise<Grading> {
  const module = (await import(file)) as { default?: Partial<Grading> };
  if (module.default?.kind !== GRADING_KIND) {
    throw new Error(
      `${file} has no grading as its default export: export default defineGrading({ … })`,
    );
  }
  return module.default as Grading;
}

const noGrader = (file: string, name: string) =>
  `${file} lists no code grader ${name}: graders: [defineGrader({ name: "${name}", grade })]`;

async function codeGrader(file: string, name: string): Promise<CodeGrader> {
  const grader = ((await gradingOf(file)).graders ?? []).find(
    (each) => isGrader(each) && each.name === name,
  );
  if (!grader) throw new Error(noGrader(file, name));
  return grader as CodeGrader;
}

async function comparisonOf(file: string): Promise<Partial<CaseComparison> | undefined> {
  return (await gradingOf(file)).compare as Partial<CaseComparison> | undefined;
}

/** A value of a file as JSON: a function as `{ $function: true }`, `required()` as `{ $required: true }`. */
function asJson(value: unknown, at: string): unknown {
  if (typeof value === "function") return { $function: true };
  if (isRequired(value)) return { $required: true };
  if (Array.isArray(value)) return value.map((each, i) => asJson(each, `${at}[${i}]`));
  if (typeof value === "object" && value !== null) {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new Error(`${at} is a ${value.constructor?.name ?? "class instance"}, not plain data`);
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, each]) => each !== undefined)
        .map(([key, each]) => [key, asJson(each, `${at}.${key}`)]),
    );
  }
  if (typeof value === "symbol" || typeof value === "bigint") {
    throw new Error(`${at} is a ${typeof value}, not plain data`);
  }
  return value;
}

/** The file a grader workflow's `() => import("…")` names, resolved from `grading.ts`. */
function workflowFile(grader: WorkflowGrader, grading: string): string {
  const spec = /^(?:async\s*)?\(\s*\)\s*=>\s*import\(\s*(["'`])([^"'`]+)\1\s*\)\s*;?\s*$/.exec(
    grader.load.toString().trim(),
  )?.[2];
  if (!spec) {
    throw new Error(
      `grader ${grader.name}: workflowGrader takes its workflow as () => import("./graders/x"), a literal path the lab reads to find the file`,
    );
  }
  try {
    return Bun.resolveSync(spec, dirname(grading));
  } catch (error) {
    throw new Error(`grader ${grader.name}: ${spec} does not resolve: ${messageOf(error)}`);
  }
}

/** `grading.ts` as JSON: each grader as what made it. */
async function describeGrading(file: string): Promise<unknown> {
  const grading = await gradingOf(file);
  const { kind: _, graders, compare, ...rest } = grading as Grading & Record<string, unknown>;
  const described: Record<string, unknown> = asJson(rest, "grading") as Record<string, unknown>;
  if (graders !== undefined) {
    if (!Array.isArray(graders)) throw new Error(`${file}: graders is a list`);
    described.graders = graders.map((grader: unknown, i: number) => {
      if (isGrader(grader)) {
        return {
          grader: "code",
          name: grader.name,
          version: grader.version,
          reads: grader.reads,
          manual: grader.manual === true,
        };
      }
      const kind = (grader as { kind?: unknown } | null)?.kind;
      if (kind === WORKFLOW_GRADER_KIND) {
        const each = grader as WorkflowGrader;
        return {
          grader: "workflow",
          name: each.name,
          version: each.version,
          file: workflowFile(each, file),
          reads: each.reads,
          manual: each.manual,
          ...(each.timeout !== undefined ? { timeout: each.timeout } : {}),
        };
      }
      if (kind === SENTENCES_KIND) {
        const each = grader as SentencesGrader;
        return {
          grader: "sentences",
          name: each.name,
          version: each.version,
          agent: each.agent,
          ...(each.voters !== undefined ? { voters: each.voters } : {}),
          manual: each.manual === true,
        };
      }
      throw new Error(
        `${file}: graders[${i}] is no grader: give defineGrader({ … }), workflowGrader(() => import("…"), { … }) or sentences({ … })`,
      );
    });
  }
  if (compare !== undefined) {
    const comparison = compare as Partial<CaseComparison>;
    if (comparison.kind !== COMPARISON_KIND || typeof comparison.compare !== "function") {
      throw new Error(
        `${file}: compare is not a comparison: compare: better.paired({ primary: "passed" })`,
      );
    }
    described.compare = { version: comparison.version };
  }
  return described;
}

async function describeTrial(file: string): Promise<unknown> {
  const module = (await import(file)) as { default?: Record<symbol, unknown> };
  const spec = module.default?.[TRIAL_SPEC];
  if (typeof spec !== "object" || spec === null) {
    throw new Error(
      `${file} has no trial as its default export: export default defineTrial({ … })`,
    );
  }
  const { version, ...rest } = spec as { version?: unknown };
  // A version function is the one thing of `trial.ts` the lab runs: once, in this checkout.
  let declared: unknown = version;
  if (typeof version === "function") {
    try {
      declared = await version();
    } catch (error) {
      throw new Error(`trial: version() threw: ${messageOf(error)}`);
    }
  }
  return {
    ...(asJson(rest, "trial") as object),
    ...(declared !== undefined ? { version: declared } : {}),
  };
}

async function describeLab(file: string): Promise<unknown> {
  const module = (await import(file)) as { default?: { kind?: unknown } };
  if (module.default?.kind !== LAB_KIND) {
    throw new Error(`${file} has no lab as its default export: export default defineLab({ … })`);
  }
  const { kind: _, ...spec } = module.default as Record<string, unknown>;
  return asJson(spec, "lab");
}

if (request.mode === "describe") {
  startDescribing();
  const answered: Record<string, unknown> = {};
  let at = "";
  try {
    const { trial, grading, lab } = request.files;
    if (lab) {
      at = lab;
      answered.lab = await describeLab(lab);
    }
    if (trial) {
      at = trial;
      answered.trial = await describeTrial(trial);
    }
    if (grading) {
      at = grading;
      answered.grading = await describeGrading(grading);
    }
    answer(answered);
  } catch (error) {
    const message = messageOf(error);
    answer({ error: message.startsWith(at) ? message : `${at}: ${message}` });
  }
} else if (request.mode === "compare") {
  try {
    const comparison = await comparisonOf(request.file);
    if (comparison === undefined) answer({ none: true });
    else if (comparison.kind !== COMPARISON_KIND || typeof comparison.compare !== "function") {
      answer({
        error: `${request.file}'s compare is not a comparison: compare: better.paired({ primary: "passed" })`,
      });
    } else {
      answer({ verdict: comparison.compare(request.input), version: comparison.version });
    }
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) });
  }
} else if (request.mode === "room") {
  try {
    const comparison = await comparisonOf(request.file);
    const room =
      comparison?.kind === COMPARISON_KIND && typeof comparison.room === "function"
        ? comparison.room(request.input)
        : undefined;
    answer(room ? { room } : { none: true });
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) });
  }
} else if (request.mode === "facts") {
  try {
    const { facts } = await gradingOf(request.file);
    if (typeof facts !== "function") throw new Error(`${request.file} has no facts function`);
    const answers: unknown[] = [];
    for (const record of request.records) {
      try {
        const made = await facts(record as never);
        const problem = factsProblem(made);
        answers.push(problem ? { problem } : { facts: made });
      } catch (error) {
        answers.push({
          problem: { code: "facts-missing", reason: `facts threw: ${messageOf(error)}` },
        });
      }
    }
    answer({ facts: answers });
  } catch (error) {
    answer({ error: messageOf(error) });
  }
} else if (request.mode === "capture") {
  try {
    const module = (await import(request.file)) as { default?: Partial<Capture> };
    const capture = module.default;
    if (capture?.kind !== CAPTURE_KIND || typeof capture.capture !== "function") {
      answer({
        error: `${request.file} has no capture as its default export: export default defineCapture(({ run, root }) => [...])`,
      });
    } else {
      answer({ cases: (await capture.capture(request.input as never)) ?? null });
    }
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) });
  }
} else {
  let version: string | undefined;
  try {
    const grader = await codeGrader(request.file, request.name);
    version = grader.version;
    // A grader of the facts alone is given nothing of the record but them.
    const { result: _, stages: __, scratch: ___, kept: ____, ...facts } = request.input;
    const input = grader.reads === "trial" ? request.input : facts;
    answer({ grade: (await grader.grade(input as never)) ?? null, version });
  } catch (error) {
    answer({ error: messageOf(error), version });
  }
}
process.exit(0);
