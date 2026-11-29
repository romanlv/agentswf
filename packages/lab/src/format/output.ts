import Type from "typebox";
import { OUTCOMES, ParamsSchema, RunId } from "./records";
import { ResolvedLimitsSchema, ResolvedSandboxSchema } from "./settings";

// What `report --json` and `score --json` print: `/0`, unlike the records, as main never printed
// them and nothing reads an older copy back.

export const REPORT_KIND = "awf.case-report/0";
export const SCORED_KIND = "awf.case-scored/0";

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

export const CaseReportSchema = Type.Object(
  {
    kind: Type.Literal(REPORT_KIND),
    run: RunId,
    dataset: Text,
    partial: Type.Boolean(),
    exit: Type.Integer({ minimum: 0, maximum: 5 }),
    /** The reference column's parameters: `--param` and each `--vary`'s first value. */
    params: ParamsSchema,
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
          verdict: Type.Union([
            Type.Enum(["passed", "failed", "flaky", "unclear"] as const),
            Type.Null(),
          ]),
          /** A case with no verdict: why. */
          none: Type.Optional(Type.Enum(["not graded", "graded by numbers"] as const)),
          passed: Type.Integer({ minimum: 0 }),
          trials: Type.Integer({ minimum: 0 }),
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
                    version: Text,
                    verdict: Type.Object(
                      {
                        verdict: Type.Enum(["better", "worse", "tie", "undecided"] as const),
                        stop: Type.Boolean(),
                        reason: Type.String(),
                        metrics: Type.Array(Type.Unknown()),
                      },
                      { additionalProperties: false },
                    ),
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
            path: Text,
            branch: Type.Union([Text, Type.Null()]),
            commit: Type.Union([Text, Type.Null()]),
            dirty: Type.Boolean(),
            params: ParamsSchema,
            /** The version its trials ran under: its `trial.ts`'s, or a loop's id of its code. */
            version: Text,
            /** The sandbox and limits its trials ran under, from its own `trial.ts`. */
            sandbox: ResolvedSandboxSchema,
            limits: ResolvedLimitsSchema,
            numbers: Type.Record(Text, Type.Record(Text, PooledSchema)),
            numbersLeftOut: Type.Integer({ minimum: 0 }),
            cases: Type.Array(
              Type.Object(
                {
                  name: Text,
                  verdict: Type.Union([
                    Type.Enum(["passed", "failed", "flaky", "unclear"] as const),
                    Type.Null(),
                  ]),
                  passed: Type.Integer({ minimum: 0 }),
                  trials: Type.Integer({ minimum: 0 }),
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
  },
  { additionalProperties: false, description: "awf-lab report --json." },
);
export type CaseReport = Type.Static<typeof CaseReportSchema>;

export const ScoredSchema = Type.Object(
  {
    kind: Type.Literal(SCORED_KIND),
    plan: Type.Object(
      {
        run: RunId,
        trials: Type.Integer({ minimum: 0 }),
        grades: Counts,
        /** Agent grades that run only if the graders before them, graded again, now pass. */
        maybe: Counts,
        estimate: Type.Optional(Type.Number({ minimum: 0 })),
        upTo: Type.Optional(Type.Number({ minimum: 0 })),
        unpriced: Type.Array(Text),
        /** Trials left because their case changed since they ran. */
        changed: Type.Array(
          Type.Object(
            { case: Text, trial: Type.Integer({ minimum: 1 }) },
            { additionalProperties: false },
          ),
        ),
      },
      { additionalProperties: false },
    ),
    /** What was graded; absent on `--dry-run` and when the plan was empty. */
    done: Type.Optional(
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
    /** The run's report after grading; absent on `--dry-run`. */
    report: Type.Optional(CaseReportSchema),
  },
  { additionalProperties: false, description: "awf-lab score --json." },
);
export type Scored = Type.Static<typeof ScoredSchema>;
