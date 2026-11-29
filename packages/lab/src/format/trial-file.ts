import Type from "typebox";

// The trial file: lines `defineEnv` appends, in the trial's process, to the file the lab names in
// `AWF_LAB_TRIAL`. The lab reads it whatever the run's ending, since `awf run --json` carries a
// value only for a run that completed. Written by `@agentswf/lab`, read by the lab of the
// same checkout, so it has no version of its own beyond the lab's.

/**
 * `answer` is an answer trial's, in place of `body`: `setup`'s `answer` applied, no workflow.
 * `evidence` is `setup`'s `evidence`, run in the world once the workflow ended.
 */
const PHASES = ["setup", "body", "answer", "evidence", "teardown"] as const;
export type Phase = (typeof PHASES)[number];
/** What the lab checks once the run has ended (`reach`): its own, never in the trial file. */
export type Blamed = Phase | "after";

const PhaseSchema = Type.Enum(PHASES);

/** Why a trial is the dataset's to fix, by a code the report and tests can name. */
export const DATASET_ERRORS = [
  "threw",
  "timed-out",
  "refused",
  "prepare",
  "workflow-missing",
  "workflow-loaded-early",
  "events",
  "given-refused",
  "facts-missing",
  "fact-type",
  "evidence",
  "stage-not-entered",
  "precondition",
  "answer-missing",
  "answer-agents",
] as const;
export type DatasetError = (typeof DATASET_ERRORS)[number];

export const RefusedSchema = Type.Object(
  {
    /** `mail.delete`, `Mailbox.archive`, or `GET https://api.example.com/x`. */
    what: Type.String(),
    by: Type.Union([Type.Literal("function"), Type.Literal("host")]),
    phase: PhaseSchema,
    message: Type.String(),
  },
  { additionalProperties: false },
);
export type Refused = Type.Static<typeof RefusedSchema>;

/** A request the lab's `fetch` saw: routed, real, refused or over a unix socket. */
export const RequestSchema = Type.Object(
  {
    method: Type.String(),
    url: Type.String(),
    body: Type.Optional(Type.String()),
    /** The socket a `fetch` went over, when it went over one. */
    unix: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

/**
 * What a trial gathered for grading, the trial record's own parts: what the workflow and its own
 * stages returned, the values the case gave stubbed stages, the fakes' calls by the mock's name and
 * function, the requests `fetch` saw, and what `evidence` returned.
 */
export const GatheredSchema = Type.Object(
  {
    /** What the workflow returned: absent when it stopped after a stage, or threw. */
    result: Type.Optional(Type.Unknown()),
    /** What the workflow's own stages returned, by name; never a stubbed stage. */
    stages: Type.Record(Type.String(), Type.Unknown()),
    /** The value each stubbed stage was given, by name. */
    stubbedStages: Type.Record(Type.String(), Type.Unknown()),
    /** The `stopAfterStage` stage, once it returned. */
    stoppedAfter: Type.Optional(Type.String()),
    /** `calls.{mock}.{function}`: each call's arguments, as JSON. */
    calls: Type.Record(
      Type.String(),
      Type.Record(Type.String(), Type.Array(Type.Array(Type.Unknown()))),
    ),
    requests: Type.Array(RequestSchema),
    /** `evidence`'s `values`. */
    values: Type.Optional(Type.Unknown()),
    /** `evidence`'s `files`: paths in the scratch folder, copied out. */
    files: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);
export type Gathered = Type.Static<typeof GatheredSchema>;

export const TrialLineSchema = Type.Union([
  Type.Object({ phase: PhaseSchema }, { additionalProperties: false }),
  Type.Object({ refused: RefusedSchema }, { additionalProperties: false }),
  Type.Object(
    {
      error: Type.Object(
        {
          by: Type.Union([Type.Literal("dataset"), Type.Literal("workflow")]),
          phase: PhaseSchema,
          code: Type.Optional(Type.Enum(DATASET_ERRORS)),
          reason: Type.String(),
        },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object({ timedOut: PhaseSchema }, { additionalProperties: false }),
  /** The run was cancelled, by SIGTERM or SIGINT, in this phase. */
  Type.Object({ cancelled: PhaseSchema }, { additionalProperties: false }),
  /** The process exited in this phase before the trial ended, short of the run's deadline. */
  Type.Object({ exited: PhaseSchema }, { additionalProperties: false }),
  Type.Object(
    { stopped: Type.Object({ reason: Type.String() }, { additionalProperties: false }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      workflow: Type.Object(
        { name: Type.String(), version: Type.Optional(Type.String()) },
        { additionalProperties: false },
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      unused: Type.Array(Type.String(), {
        description: "Fakes and routes the case gave that were never called.",
      }),
    },
    { additionalProperties: false },
  ),
  /** What the trial gathered, however the workflow ended; written once `evidence` returned. */
  Type.Object({ end: GatheredSchema }, { additionalProperties: false }),
]);
export type TrialLine = Type.Static<typeof TrialLineSchema>;
