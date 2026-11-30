import Type from "typebox";
import { OUTCOMES, ParamsSchema, RunId } from "./records";
import { ResolvedLimitsSchema, ResolvedSandboxSchema } from "./settings";

// What each command's `--json` prints, each its own kind, named in the command's help.

export const REPORT_KIND = "awf.lab-report/1";
export const PLAN_KIND = "awf.lab-plan/1";
export const CHECK_KIND = "awf.lab-check/1";
export const RUNS_KIND = "awf.lab-runs/1";
export const CONFIG_KIND = "awf.lab-config/1";
export const LOOP_REPORT_KIND = "awf.lab-loop-report/1";

const Text = Type.String({ minLength: 1 });
const Tally = Type.Object(
  { alike: Type.Integer({ minimum: 0 }), of: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);
const Counts = Type.Record(Text, Type.Integer({ minimum: 0 }));
const Interval = Type.Tuple([Type.Number(), Type.Number()]);
/** A column's rates: cases passed with a 95% interval, cases being the units; see rates.ts. */
const RatesSchema = Type.Object(
  {
    cases: Type.Integer({ minimum: 0 }),
    passed: Type.Integer({ minimum: 0 }),
    interval: Type.Optional(Interval),
    mean: Type.Optional(
      Type.Object(
        { mean: Type.Number(), interval: Type.Optional(Interval) },
        { additionalProperties: false },
      ),
    ),
    k: Type.Optional(Type.Integer({ minimum: 2 })),
    passAll: Type.Optional(Type.Integer({ minimum: 0 })),
    passAny: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);

/** Trials labeled one way, and how many the lab or a grader agreed on. */
const LabelTally = Type.Object(
  { labeled: Type.Integer({ minimum: 0 }), agreed: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);

/** A grader's number, pooled over a column's trials: counts summed, or every value. */
const PooledSchema = Type.Union([
  Type.Object(
    { count: Type.Number({ minimum: 0 }), of: Type.Number({ minimum: 0 }) },
    { additionalProperties: false },
  ),
  Type.Object({ values: Type.Array(Type.Number()) }, { additionalProperties: false }),
]);

/**
 * A column's trials in time and money: the medians of the trials that ran, left out when none did,
 * and its estimates summed, reused trials' and grading's included.
 */
const TrialSumsSchema = Type.Object(
  {
    msMedian: Type.Optional(Type.Number({ minimum: 0 })),
    estimateMedian: Type.Optional(Type.Number({ minimum: 0 })),
    /** Every trial's estimate, reused ones' included, and the grades'. */
    estimate: Type.Number({ minimum: 0 }),
    /** Of it, the reused trials', run before. */
    reusedEstimate: Type.Number({ minimum: 0 }),
    /** Of it, the grades'. */
    gradingEstimate: Type.Number({ minimum: 0 }),
    /** A trial ran agents the lab couldn't price. */
    unpriced: Type.Boolean(),
  },
  { additionalProperties: false },
);

/** Where a column's code was: its folder, git state and the version its trials ran under. */
const CodeFields = {
  path: Text,
  branch: Type.Union([Text, Type.Null()]),
  commit: Type.Union([Text, Type.Null()]),
  dirty: Type.Boolean(),
  /** The version its trials ran under: its `target.ts`'s, or a loop's id of its code. */
  version: Text,
  /** The sandbox and limits its trials ran under, from its own `target.ts`. */
  sandbox: ResolvedSandboxSchema,
  limits: ResolvedLimitsSchema,
};

const VerdictSchema = Type.Union([
  Type.Enum(["passed", "failed", "flaky", "unclear"] as const),
  Type.Null(),
]);

export const LabReportSchema = Type.Object(
  {
    kind: Type.Literal(REPORT_KIND),
    labRun: RunId,
    dataset: Text,
    partial: Type.Boolean(),
    /** Why the run stopped starting trials, and how many of those asked it never ran. */
    stop: Type.Optional(
      Type.Object(
        {
          why: Type.Enum(["budget", "compare", "precondition", "stage"] as const),
          notRun: Type.Integer({ minimum: 0 }),
        },
        { additionalProperties: false },
      ),
    ),
    exit: Type.Integer({ minimum: 0, maximum: 5 }),
    /** The reference column's parameters: `--param` and each `--vary`'s first value. */
    params: ParamsSchema,
    /** The reference column's code. */
    code: Type.Object(CodeFields, { additionalProperties: false }),
    /** The reference column's trials in time and money. */
    sums: TrialSumsSchema,
    /** Trials copied from earlier runs, as nothing that shaped them changed. */
    reused: Type.Integer({ minimum: 0 }),
    /** The reference column's rates. */
    rates: RatesSchema,
    /** Each tag of the cases: how many passed in the reference column, and which failed. */
    tags: Type.Array(
      Type.Object(
        {
          tag: Text,
          cases: Type.Integer({ minimum: 0 }),
          passed: Type.Integer({ minimum: 0 }),
          failing: Type.Array(Text),
        },
        { additionalProperties: false },
      ),
    ),
    cases: Type.Array(
      Type.Object(
        {
          name: Text,
          verdict: VerdictSchema,
          /** A case with no verdict: why. */
          none: Type.Optional(Type.Enum(["not graded", "graded by numbers"] as const)),
          passed: Type.Integer({ minimum: 0 }),
          trials: Type.Integer({ minimum: 0 }),
          /** Its trials' ids in the reference column, a reused trial's its own run's. */
          trialIds: Type.Array(Text),
          knownFailing: Type.Boolean(),
          outcomes: Type.Array(Type.Enum(OUTCOMES)),
          why: Type.Optional(Type.String()),
          notes: Type.Array(Type.String()),
          history: Type.Array(Type.Enum(["passed", "failed", "flaky", "unclear"] as const)),
        },
        { additionalProperties: false },
      ),
    ),
    /** By grader, then by number, your checkout's column. */
    numbers: Type.Record(Text, Type.Record(Text, PooledSchema)),
    /** Trials the workflow failed, which gave no numbers. */
    numbersLeftOut: Type.Integer({ minimum: 0 }),
    agreement: Type.Array(
      Type.Object(
        { a: Text, b: Text, verdicts: Tally, parts: Tally },
        { additionalProperties: false },
      ),
    ),
    /** The person's labels on the run's trials, and the lab's agreement with them. */
    labels: Type.Optional(
      Type.Object(
        {
          good: LabelTally,
          needsWork: LabelTally,
          notCompared: Type.Integer({ minimum: 0 }),
          graders: Type.Array(
            Type.Object(
              {
                grader: Text,
                good: LabelTally,
                needsWork: LabelTally,
                /** What its grades of the run's trials are estimated at. */
                cost: Type.Number({ minimum: 0 }),
                /** False for a `manual` grader, or one the dataset no longer lists: never in the verdict. */
                deciding: Type.Boolean(),
              },
              { additionalProperties: false },
            ),
          ),
          disagreements: Type.Array(
            Type.Object(
              {
                case: Text,
                column: Type.Integer({ minimum: 0 }),
                trial: Type.Integer({ minimum: 1 }),
                mark: Type.Enum(["good", "needs-work"] as const),
                note: Type.Optional(Text),
                outcome: Text,
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
    /** Grades `score` would make again, or why that couldn't be told. */
    stale: Type.Optional(
      Type.Union([
        Type.Integer({ minimum: 0 }),
        Type.Object({ unread: Type.String() }, { additionalProperties: false }),
      ]),
    ),
    /** With `--against` or `--vary`: every other column, its folder, parameters and verdicts. */
    columns: Type.Optional(
      Type.Array(
        Type.Object(
          {
            /** As the report names it: `against 1`, `model=b`. */
            label: Text,
            /** What the dataset's `compare` said of it against the reference, or why it couldn't. */
            compare: Type.Optional(
              Type.Union([
                Type.Object(
                  {
                    decision: Type.Enum(["better", "worse", "tie", "undecided"] as const),
                    stop: Type.Boolean(),
                    reason: Type.String(),
                    metrics: Type.Array(Type.Unknown()),
                  },
                  { additionalProperties: false },
                ),
                Type.Object({ error: Type.String() }, { additionalProperties: false }),
              ]),
            ),
            rates: RatesSchema,
            /**
             * Its difference from the reference on the same cases, in pass fraction: the mean,
             * a 95% interval from the per-case differences, and whether a sign test shows one.
             */
            difference: Type.Optional(
              Type.Object(
                {
                  cases: Type.Integer({ minimum: 0 }),
                  mean: Type.Number(),
                  interval: Type.Optional(Interval),
                  shown: Type.Boolean(),
                },
                { additionalProperties: false },
              ),
            ),
            ...CodeFields,
            params: ParamsSchema,
            sums: TrialSumsSchema,
            numbers: Type.Record(Text, Type.Record(Text, PooledSchema)),
            numbersLeftOut: Type.Integer({ minimum: 0 }),
            cases: Type.Array(
              Type.Object(
                {
                  name: Text,
                  verdict: VerdictSchema,
                  passed: Type.Integer({ minimum: 0 }),
                  trials: Type.Integer({ minimum: 0 }),
                  trialIds: Type.Array(Text),
                },
                { additionalProperties: false },
              ),
            ),
          },
          { additionalProperties: false },
        ),
      ),
    ),
    /** With `--case`: its trials, each its record and every score, newest last. */
    trials: Type.Optional(Type.Array(Type.Unknown())),
    /** On `score`: what it graded again, by grader, and whether its budget stopped it. */
    scored: Type.Optional(
      Type.Object(
        {
          graded: Counts,
          errored: Counts,
          estimate: Type.Number({ minimum: 0 }),
          stopped: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false, description: "awf-lab run, score and report --json." },
);
export type LabReport = Type.Static<typeof LabReportSchema>;

const Usd = Type.Number({ minimum: 0 });

/** What `run`, `score`, `loop run` and `loop final` will do, before paid work: `--dry-run --json`. */
export const LabPlanSchema = Type.Object(
  {
    kind: Type.Literal(PLAN_KIND),
    command: Type.Enum(["run", "score", "loop run", "loop final"] as const),
    dataset: Text,
    /** `score`: the lab run it grades again. */
    labRun: Type.Optional(RunId),
    /** The loop's name. */
    loop: Type.Optional(Text),
    /** The cases, each its trials: run in each column, or graded again. */
    cases: Type.Array(
      Type.Object(
        { case: Text, trials: Type.Integer({ minimum: 0 }) },
        { additionalProperties: false },
      ),
    ),
    columns: Type.Integer({ minimum: 1 }),
    /** Trials to run, those reused left out; on `score`, trials to grade again. */
    trials: Type.Integer({ minimum: 0 }),
    /** Trials kept from earlier runs that stand in for new ones. */
    reused: Type.Optional(Type.Integer({ minimum: 0 })),
    /** Grades to make again, by grader. */
    grades: Type.Optional(Counts),
    /** Agent grades made only if the graders before them, graded again, now pass. */
    maybe: Type.Optional(Counts),
    /** Graders with no earlier grade to price them by. */
    unpriced: Type.Optional(Type.Array(Text)),
    /** `loop run`: the tries it makes at most, and whether the start runs twice first. */
    tries: Type.Optional(Type.Integer({ minimum: 1 })),
    spread: Type.Optional(Type.Boolean()),
    /**
     * Why nothing runs or is graded, when nothing is: `run` with no case to run or every trial
     * reused, `score` with every grade current, `loop final` with nothing kept.
     */
    nothing: Type.Optional(Text),
    /** `run`: the columns with no earlier trials under their parameters and version, unpriced. */
    unestimated: Type.Optional(Type.Array(Text)),
    /** From earlier trials and grades, each column's from its own; absent when there were none. */
    estimate: Type.Optional(
      Type.Object(
        { usd: Type.Optional(Usd), upTo: Type.Optional(Usd), ms: Type.Optional(Usd) },
        { additionalProperties: false },
      ),
    ),
    budget: Type.Optional(Usd),
    concurrency: Type.Integer({ minimum: 1 }),
  },
  {
    additionalProperties: false,
    description: "awf-lab run, score, loop run and loop final --dry-run --json.",
  },
);
export type LabPlan = Type.Static<typeof LabPlanSchema>;

/** `case check --json`: each case that failed a check or has a known good record. */
export const LabCheckSchema = Type.Object(
  {
    kind: Type.Literal(CHECK_KIND),
    /** Each dataset checked: `--dataset`'s, or every one. */
    datasets: Type.Array(
      Type.Object(
        {
          dataset: Text,
          checked: Type.Integer({ minimum: 0 }),
          /** How many have a known good record. */
          good: Type.Integer({ minimum: 0 }),
          failing: Type.Array(Text),
          cases: Type.Array(
            Type.Object(
              {
                case: Text,
                passed: Type.Boolean(),
                /** What its check said, as the text output's line. */
                said: Text,
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false, description: "awf-lab case check --json." },
);
export type LabCheck = Type.Static<typeof LabCheckSchema>;

const Count = Type.Optional(Type.Integer({ minimum: 1 }));
const VerdictCounts = Type.Object(
  {
    passed: Count,
    failed: Count,
    flaky: Count,
    unclear: Count,
    /** Known-failing cases, whatever their verdict, as the report counts them. */
    knownFailing: Count,
    none: Count,
  },
  { additionalProperties: false },
);

/** `runs --json`: the runs and loops kept, newest first, and the runs whose records don't read. */
export const LabRunsSchema = Type.Object(
  {
    kind: Type.Literal(RUNS_KIND),
    runs: Type.Array(
      Type.Object(
        {
          id: RunId,
          dataset: Text,
          cases: Type.Integer({ minimum: 0 }),
          /** The trials it holds, in every column, reused ones included. */
          trials: Type.Integer({ minimum: 0 }),
          columns: Type.Integer({ minimum: 1 }),
          state: Type.Enum(["finished", "partial", "broke"] as const),
          /** Why it stopped starting trials, as its record says. */
          stopped: Type.Optional(
            Type.Enum(["budget", "compare", "precondition", "stage"] as const),
          ),
          /** The reference column's case verdicts, counted as its report does; `none` for a case with none. */
          verdicts: VerdictCounts,
        },
        { additionalProperties: false },
      ),
    ),
    loops: Type.Array(
      Type.Object(
        {
          id: Text,
          name: Text,
          dataset: Text,
          started: Text,
          tries: Type.Integer({ minimum: 0 }),
          /** The kept try, 0 for the start. */
          kept: Type.Integer({ minimum: 0 }),
        },
        { additionalProperties: false },
      ),
    ),
    unread: Type.Array(Type.Object({ id: Text, why: Text }, { additionalProperties: false })),
  },
  { additionalProperties: false, description: "awf-lab runs --json." },
);
export type LabRuns = Type.Static<typeof LabRunsSchema>;

/** A resolved value and the file it came from, or `default`. */
const ValueRow = Type.Object(
  { name: Text, value: Type.String(), from: Type.String() },
  { additionalProperties: false },
);

/** `config --json`: every dataset and loop and where each is defined, or one's resolved values. */
export const LabConfigSchema = Type.Object(
  {
    kind: Type.Literal(CONFIG_KIND),
    project: Text,
    config: Type.Union([Text, Type.Null()]),
    local: Type.Union([Text, Type.Null()]),
    datasets: Type.Array(
      Type.Object(
        { name: Text, eval: Text, data: Text, definedIn: Type.Array(Text) },
        { additionalProperties: false },
      ),
    ),
    loops: Type.Array(
      Type.Object(
        { name: Text, dataset: Text, definedIn: Type.Array(Text) },
        { additionalProperties: false },
      ),
    ),
    /** With `--dataset`: its every value. */
    dataset: Type.Optional(
      Type.Object({ name: Text, values: Type.Array(ValueRow) }, { additionalProperties: false }),
    ),
    /** With `--case`: its values from its key. */
    case: Type.Optional(
      Type.Object({ name: Text, values: Type.Array(ValueRow) }, { additionalProperties: false }),
    ),
    /** With `--loop`: its every value, the edits it always denies included. */
    loop: Type.Optional(
      Type.Object({ name: Text, values: Type.Array(ValueRow) }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false, description: "awf-lab config --json." },
);
export type LabConfig = Type.Static<typeof LabConfigSchema>;

/** `report --loop --json`, and `loop run` and `loop final --json`: a loop's tries and checks. */
export const LoopReportSchema = Type.Object(
  {
    kind: Type.Literal(LOOP_REPORT_KIND),
    id: Text,
    name: Text,
    dataset: Text,
    started: Text,
    proposer: Text,
    trials: Type.Integer({ minimum: 1 }),
    params: Type.Array(Text),
    tuning: Type.Array(Text),
    holdout: Type.Array(Text),
    /** The start run twice before the first try: its run, or skipped, or not yet. */
    spread: Type.Union([
      Type.Object(
        {
          labRun: RunId,
          decision: Type.Union([Text, Type.Null()]),
          unsteady: Type.Array(Text),
          estimate: Usd,
        },
        { additionalProperties: false },
      ),
      Type.Literal("skipped"),
      Type.Null(),
    ]),
    tries: Type.Array(
      Type.Object(
        {
          n: Type.Integer({ minimum: 1 }),
          parent: Type.Integer({ minimum: 0 }),
          outcome: Text,
          why: Type.String(),
          change: Type.Optional(Type.String()),
          changed: Type.Array(Text),
          labRun: Type.Optional(RunId),
          /** The dataset's `compare`, its decision on the try against its parent. */
          decision: Type.Optional(Type.Union([Text, Type.Null()])),
          /** The try's estimate in dollars: its proposer's and its trials', summed. */
          estimate: Usd,
        },
        { additionalProperties: false },
      ),
    ),
    /** The kept try, 0 for the start. */
    kept: Type.Integer({ minimum: 0 }),
    finals: Type.Array(
      Type.Object(
        {
          k: Type.Integer({ minimum: 1 }),
          /** The kept try checked against the start. */
          kept: Type.Integer({ minimum: 1 }),
          labRun: RunId,
          decision: Type.Union([Text, Type.Null()]),
          why: Type.String(),
          estimate: Usd,
        },
        { additionalProperties: false },
      ),
    ),
    /** The total of its estimates so far: the spread, every try and every final check. */
    estimate: Usd,
  },
  { additionalProperties: false, description: "awf-lab report --loop --json." },
);
export type LoopReport = Type.Static<typeof LoopReportSchema>;
