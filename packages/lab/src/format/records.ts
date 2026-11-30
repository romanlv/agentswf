import Type from "typebox";
import { SEMVER } from "../shared/version";
import { AgentSchema, FactSchema, ResolvedLimitsSchema, ResolvedSandboxSchema } from "./settings";
import { DATASET_ERRORS, GatheredSchema, RefusedSchema } from "./trial-file";

// The records the lab writes in its store: a run, a trial, a score and a label; and the grade
// folder's `grade.json`. Each is checked against its schema before it is written and when it is
// read.

export const RUN_KIND = "awf.lab-run/1";
export const TRIAL_KIND = "awf.lab-trial/1";
export const SCORE_KIND = "awf.lab-score/1";
export const GRADE_KIND = "awf.lab-grade/1";
export const LABEL_KIND = "awf.lab-label/1";

const Text = Type.String({ minLength: 1 });
const Time = Type.String({ format: "date-time" });
const Digest = Type.String({ pattern: "^[0-9a-f]{64}$" });
export const RunId = Type.String({ pattern: "^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$" });

/** A folder of code: a column of the report. */
export const FolderSchema = Type.Object(
  {
    path: Text,
    /** null: detached. */
    branch: Type.Union([Text, Type.Null()]),
    commit: Type.Union([Text, Type.Null()]),
    dirty: Type.Boolean(),
    /**
     * The version its trials ran under: its `target.ts`'s, semver, or under a loop the lab's own id
     * of the code, `loop {name} {started}` for the start and `… try {n}` for a try.
     */
    version: Text,
    /** The sandbox its trials ran under, from its own `target.ts`, resolved. */
    sandbox: ResolvedSandboxSchema,
    /** The limits its trials ran under: `--limit` over its own `target.ts`'s over the defaults. */
    limits: ResolvedLimitsSchema,
  },
  { additionalProperties: false },
);
export type Folder = Type.Static<typeof FolderSchema>;

/**
 * A parameter's name: plain words a `target.ts` declares and reads as `trial.params`. A dot is kept for the
 * lab's own parameters.
 */
export const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** The parameters a trial ran under, each a string. */
export const ParamsSchema = Type.Record(Type.String({ pattern: PARAM_NAME.source }), Text);
export type Params = Type.Static<typeof ParamsSchema>;

/** A column of the report: a folder of code and the parameters its trials ran under. */
export const ColumnSchema = Type.Object(
  {
    /** The folder's index in the run's `folders`. */
    folder: Type.Integer({ minimum: 0 }),
    params: ParamsSchema,
  },
  { additionalProperties: false },
);
export type Column = Type.Static<typeof ColumnSchema>;

/** `{store}/runs/{n}/run.json`. No `finished`, or `broke`, means partial. */
export const RunRecordSchema = Type.Object(
  {
    kind: Type.Literal(RUN_KIND),
    /** The time and four random hex digits: `20261117-142233-a3f9`. */
    id: RunId,
    dataset: Text,
    folders: Type.Array(FolderSchema, { minItems: 1 }),
    /**
     * Each folder under each combination of parameters, the folders outermost. The first is the
     * reference column: your checkout under `--param` and each `--vary`'s first value.
     */
    columns: Type.Array(ColumnSchema, { minItems: 1 }),
    asked: Type.Array(
      Type.Object(
        { case: Text, trials: Type.Integer({ minimum: 1 }) },
        { additionalProperties: false },
      ),
    ),
    /** The loop that ran it, by its id: `report` and `score` never take it unasked. */
    loop: Type.Optional(Text),
    started: Time,
    /** When it ended, or broke; none when it was killed. */
    finished: Type.Optional(Time),
    /** Set when the lab broke during the run. */
    broke: Type.Optional(Type.String()),
    /**
     * Set when the run stopped starting trials: `budget`, its estimates reached `--budget`;
     * `compare`, a loop's try that the dataset's comparison stopped; `precondition`, two trials in
     * a row, in the order they ended, failed a precondition; `stage`, a trial's run never entered
     * a stage its case named in `stubStages` or `stopAfterStage`.
     */
    stopped: Type.Optional(
      Type.Union([
        Type.Literal("budget"),
        Type.Literal("compare"),
        Type.Literal("precondition"),
        Type.Literal("stage"),
      ]),
    ),
  },
  { additionalProperties: false },
);
export type RunRecord = Type.Static<typeof RunRecordSchema>;

export const OUTCOMES = [
  "leaked",
  "errored",
  "failed",
  "stopped",
  "undecided",
  "passed",
  "graded by numbers",
  "not graded",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const ErroredSchema = Type.Object(
  {
    by: Type.Union([
      Type.Literal("dataset"),
      Type.Literal("grading"),
      Type.Literal("provider"),
      Type.Literal("harness"),
      Type.Literal("lab"),
    ]),
    phase: Type.Union([
      Type.Literal("setup"),
      Type.Literal("body"),
      Type.Literal("evidence"),
      Type.Literal("teardown"),
      Type.Literal("after"),
      /** `grading.ts`'s `facts`, run on the trial record outside the trial. */
      Type.Literal("facts"),
    ]),
    code: Type.Optional(Type.Enum([...DATASET_ERRORS, "reach", "login"] as const)),
    reason: Type.String(),
  },
  { additionalProperties: false },
);
export type Errored = Type.Static<typeof ErroredSchema>;

/** One agent's sandbox, as the reach check read it. */
const ReachSchema = Type.Object(
  {
    ok: Type.Boolean(),
    problems: Type.Array(Type.String()),
    sockets: Type.Array(Type.String()),
    sandboxes: Type.Array(
      Type.Object(
        {
          key: Type.String(),
          provider: Type.String(),
          network: Type.Array(Type.String()),
          webSearch: Type.Boolean(),
          agents: Type.Array(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** `{store}/runs/{n}/trials/{case}/{column}-{trial}/trial.json`. */
export const TrialRecordSchema = Type.Object(
  {
    kind: Type.Literal(TRIAL_KIND),
    labRun: RunId,
    dataset: Text,
    case: Text,
    /** The column's index in the run's `columns`. */
    column: Type.Integer({ minimum: 0 }),
    trial: Type.Integer({ minimum: 1 }),
    /** The column's parameters, as `target.ts` and the graders were given them. */
    params: ParamsSchema,
    /**
     * The column's version, as its folder's: kept whole, though only its major, minor and
     * pre-release tag are in `reuse`.
     */
    version: Text,
    /**
     * What a later trial must match to stand in for this one, as one digest: the version's major,
     * minor and pre-release tag, the `agentswf` and lab versions, the resolved target settings and
     * parameters, and the built case.
     */
    reuse: Type.Optional(Digest),
    /**
     * Set when read through a later run that reused this trial: where it ran. Never written: the
     * later run's folder holds `reused.json`, a pointer, and the trial's grades stay where it ran.
     */
    reused: Type.Optional(
      Type.Object(
        {
          labRun: RunId,
          column: Type.Integer({ minimum: 0 }),
          trial: Type.Integer({ minimum: 1 }),
        },
        { additionalProperties: false },
      ),
    ),
    awf: Type.Object({ bin: Text, version: Text }, { additionalProperties: false }),
    /** The built case folder's digest; the folder is kept once, in the store's `inputs/`. */
    input: Digest,
    /** The column's sandbox as it resolved: `by: "lab"`, the lab's box around the whole trial. */
    sandbox: ResolvedSandboxSchema,
    /** The column's limits as they resolved, `--limit` over `target.ts`'s over the defaults. */
    limits: ResolvedLimitsSchema,
    models: Type.Array(Text),
    at: Time,
    workflow: Type.Optional(
      Type.Object(
        { name: Text, version: Type.Optional(Type.String()) },
        { additionalProperties: false },
      ),
    ),
    /**
     * The trial's id: its workflow run's, as `awf` named it. Absent when the trial ended before
     * one started (leaked, the lab).
     */
    trialId: Type.Optional(Text),
    runOutcome: Type.Optional(Text),
    runReason: Type.Optional(Type.String()),
    ms: Type.Number({ minimum: 0 }),
    setupMs: Type.Optional(Type.Number({ minimum: 0 })),
    estimate: Type.Optional(Type.Number({ minimum: 0 })),
    known: Type.Optional(Type.Integer({ minimum: 0 })),
    priced: Type.Optional(Type.Integer({ minimum: 0 })),
    agents: Type.Optional(Type.Integer({ minimum: 0 })),
    /**
     * The trial record's own parts, what grading reads: `grading.ts`'s `facts` is run on them
     * each time a trial is graded, so facts are never kept here. Absent on a trial that ended
     * before the workflow did, or whose `evidence` failed.
     */
    ...partial(GatheredSchema),
    files: Type.Array(Type.String()),
    /**
     * The run facts, read from the run's own logs once it ended: turns by outcome and by agent.
     * Under `_` names, which `expect` reads beside the facts; no other grader is given them. Empty
     * when the logs were no page; absent on a trial kept before the lab read them.
     */
    runFacts: Type.Optional(
      Type.Record(Type.String({ pattern: "^_" }), Type.Number({ minimum: 0 }), {
        additionalProperties: false,
      }),
    ),
    /** Each stage the workflow ran, by name: how long it took. A stubbed stage ran no work. */
    stageMs: Type.Optional(Type.Record(Type.String(), Type.Number({ minimum: 0 }))),
    unused: Type.Array(Type.String()),
    refused: Type.Array(RefusedSchema),
    leaked: Type.Boolean(),
    reach: Type.Optional(ReachSchema),
    stopped: Type.Optional(Type.String()),
    /** The workflow's own error: it threw or timed out. Never graded. */
    workflowError: Type.Optional(Type.String()),
    errored: Type.Optional(ErroredSchema),
    /** Tried again at the end of its round after the provider's error. */
    retried: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type TrialRecord = Type.Static<typeof TrialRecordSchema>;

/**
 * A case's known good record, `key/good/record.json`: a trial record a person vouches for, in the
 * trial record's shape. Only the parts `facts` and the code graders read need be there, so one can
 * be written by hand before any trial ran; `case pin` writes a trial's whole. No format marker: a
 * person may write it.
 */
export const GoodRecordSchema = Type.Object(partial(GatheredSchema), {
  additionalProperties: false,
});
export type GoodRecord = Type.Static<typeof GoodRecordSchema>;

/** An object schema's properties, each optional. */
function partial<P extends Type.TProperties>(
  schema: Type.TObject<P>,
): { [K in keyof P]: Type.TOptional<P[K]> } {
  return Object.fromEntries(
    Object.entries(schema.properties).map(([name, each]) => [name, Type.Optional(each)]),
  ) as never;
}

const VERDICTS = ["passed", "failed", "undecided"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A count out of a total, pooled per column by summing; `of: 0` is none in this case. Or a value. */
const NumberSchema = Type.Union([
  Type.Object(
    { count: Type.Number({ minimum: 0 }), of: Type.Number({ minimum: 0 }) },
    { additionalProperties: false },
  ),
  Type.Object({ value: Type.Number() }, { additionalProperties: false }),
]);

const ReasonSchema = Type.Object(
  { about: Text, text: Type.String() },
  { additionalProperties: false },
);

const Judged = Type.Enum([...VERDICTS, "not judged"] as const);

/** One voter's say on a part: a verdict, or a label of the grader's own (a finding's `hit`). */
export const VoteSchema = Type.Object(
  {
    by: Text,
    role: Type.Optional(Text),
    verdict: Type.Optional(Judged),
    label: Type.Optional(Text),
    data: Type.Optional(Type.Unknown()),
    why: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

/** One thing a grader judged, such as a criterion or a finding: its verdict or label, and votes. */
export const PartSchema = Type.Object(
  {
    about: Text,
    verdict: Type.Optional(Judged),
    label: Type.Optional(Text),
    data: Type.Optional(Type.Unknown()),
    why: Type.Optional(Type.String()),
    settled: Type.Optional(
      Type.Enum(["agreed", "majority", "tiebreak", "unsettled", "given"] as const),
    ),
    votes: Type.Optional(Type.Array(VoteSchema)),
  },
  { additionalProperties: false },
);

export type Part = Type.Static<typeof PartSchema>;

export const GraderEntrySchema = Type.Object(
  {
    grader: Text,
    /**
     * The grader's version, semver: results belong to its major, minor and pre-release tag, so a
     * patch bump keeps them. Absent when the grader errored before its version was read.
     */
    version: Type.Optional(Type.String({ pattern: SEMVER.source })),
    key: Digest,
    /**
     * What the grader was given beside the key, as one digest: its settings as values and the
     * facts it read. Another digest grades it again. Absent on a grade by `expect` alone.
     */
    given: Type.Optional(Digest),
    verdict: Type.Optional(Type.Enum(VERDICTS)),
    numbers: Type.Optional(Type.Record(Text, NumberSchema)),
    reasons: Type.Array(ReasonSchema),
    parts: Type.Optional(Type.Array(PartSchema)),
    /** The grader does not apply to this case, and why: neither a verdict nor numbers. */
    notApplies: Type.Optional(Type.String()),
    models: Type.Optional(Type.Array(Text)),
    /** The harness and model a grader that runs one agent of its choosing used: the judge's. */
    agent: Type.Optional(AgentSchema),
    ms: Type.Optional(Type.Number({ minimum: 0 })),
    estimate: Type.Optional(Type.Number({ minimum: 0 })),
    runId: Type.Optional(Text),
    errored: Type.Optional(
      Type.Object(
        { reason: Type.String(), problems: Type.Optional(Type.Array(Type.String())) },
        { additionalProperties: false },
      ),
    ),
    /** Skipped, as a grader before it failed the trial: graded by `score` once it passes them. */
    skipped: Type.Optional(Type.Literal(true)),
  },
  { additionalProperties: false },
);
export type GraderEntry = Type.Static<typeof GraderEntrySchema>;

/** A line of `{trial}/scores.jsonl`: every score a trial is given, newest last. */
export const ScoreRecordSchema = Type.Object(
  {
    kind: Type.Literal(SCORE_KIND),
    at: Time,
    /** The facts `grading.ts`'s `facts` read off the trial record for this score. */
    facts: Type.Optional(Type.Record(Type.String(), FactSchema)),
    /**
     * Grading couldn't start, as the dataset's mistake: `facts` threw or gave a fact `undefined`,
     * or the key's `expect` can't compare a fact. The trial reads as errored while this is its
     * newest score with facts or an error, so `score` grades it again once `grading.ts` is fixed.
     */
    errored: Type.Optional(ErroredSchema),
    entries: Type.Array(GraderEntrySchema),
  },
  { additionalProperties: false },
);
export type ScoreRecord = Type.Static<typeof ScoreRecordSchema>;

/** A grader's earlier parts, given to it as `previous.json` so it judges only what changed. */
export const PreviousSchema = Type.Object(
  {
    /** The digest of the key those parts were graded on. */
    key: Digest,
    parts: Type.Array(PartSchema),
  },
  { additionalProperties: false },
);
export type Previous = Type.Static<typeof PreviousSchema>;

/** `grade.json` in a grade folder: what a grader workflow reads with `gradeCase()`. */
export const GradeFileSchema = Type.Object(
  {
    kind: Type.Literal(GRADE_KIND),
    case: Text,
    /** The trial's working folder, during the trial; null under `score`, which has none. */
    scratch: Type.Union([Text, Type.Null()]),
    /** The trial's parameters. */
    params: ParamsSchema,
    /** `"facts"`: the grader is given the facts alone; `"trial"`: the record and saved files too. */
    reads: Type.Union([Type.Literal("facts"), Type.Literal("trial")]),
  },
  { additionalProperties: false },
);
export type GradeFile = Type.Static<typeof GradeFileSchema>;

const MARKS = ["good", "needs-work", "cleared"] as const;
export type Mark = (typeof MARKS)[number];

/**
 * A line of `{store}/labels/{dataset}.jsonl`: the person's mark on one trial, found by its
 * trial id, so a reused copy keeps it. The newest line of a trial wins; `cleared` takes
 * a label back.
 */
export const LabelRecordSchema = Type.Object(
  {
    kind: Type.Literal(LABEL_KIND),
    /** The trial's id, its workflow run's as `awf` named it: not the lab run's. */
    trialId: Text,
    case: Text,
    mark: Type.Enum(MARKS),
    /** Why it needs work. */
    note: Type.Optional(Text),
    at: Time,
  },
  { additionalProperties: false },
);
export type LabelRecord = Type.Static<typeof LabelRecordSchema>;
