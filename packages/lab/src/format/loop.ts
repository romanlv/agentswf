import Type from "typebox";

/**
 * A loop's records under `{store}/loops/{id}/`, its id its name and when it started: `loop.json`,
 * written once when it starts, with what its entry said then, and `brief.md`, the entry's brief;
 * `tries/{n}/proposal.json`, the proposer's answer as soon as it is in, so a try cut short resumes
 * with its code; `tries/{n}/try.json`, written once when the try is decided; and `finals/{k}.json`,
 * each check of the kept code on the holdout; `spread.json`, the start run twice before the first
 * try. The code itself is `start/` and `tries/{n}/code/`.
 */

export const LOOP_KIND = "awf.lab-loop/1";
export const TRY_KIND = "awf.lab-try/1";
export const PROPOSAL_KIND = "awf.lab-proposal/1";
export const FINAL_KIND = "awf.lab-final/1";
export const SPREAD_KIND = "awf.lab-spread/1";

/** The proposer a loop's entry gets when it names none. */
export const DEFAULT_PROPOSER = "claude/claude-sonnet-5-5";

const Text = Type.String({ minLength: 1 });
const Usd = Type.Number({ minimum: 0 });

/** What the proposer answers: the one change a try makes, and what the records must show. */
export const HypothesisSchema = Type.Object(
  {
    change: Type.String({ minLength: 1, description: "What changed, in a sentence." }),
    hypothesis: Type.String({ minLength: 1, description: "Why it should do better." }),
    predicted: Type.String({
      minLength: 1,
      description: "The effect expected on the comparison's numbers, and its cost.",
    }),
    mechanism: Type.String({
      minLength: 1,
      description: "What the trials must show if the hypothesis holds.",
    }),
  },
  { additionalProperties: false },
);
export type Hypothesis = Type.Static<typeof HypothesisSchema>;

export const ProposalSchema = Type.Object(
  {
    kind: Type.Literal(PROPOSAL_KIND),
    hypothesis: HypothesisSchema,
    /** The proposer's run, its estimate, as the try counts it. */
    estimate: Usd,
    /** The run of the best version so far on the tuning cases the proposer read, its estimate. */
    feedback: Usd,
    runId: Type.Optional(Text),
  },
  { additionalProperties: false },
);
export type Proposal = Type.Static<typeof ProposalSchema>;

export const LoopSchema = Type.Object(
  {
    kind: Type.Literal(LOOP_KIND),
    name: Text,
    dataset: Text,
    started: Text,
    /** The checkout the start was copied from, and its git state then. */
    from: Type.Object(
      {
        path: Text,
        commit: Type.Union([Text, Type.Null()]),
        dirty: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    /** The entry's brief, its digest: a resumed loop steers as it started. */
    brief: Text,
    /** The entry's `edit`: the globs a try's files are checked against. */
    edit: Type.Object(
      { allow: Type.Array(Text, { minItems: 1 }), deny: Type.Array(Text) },
      { additionalProperties: false },
    ),
    proposer: Text,
    trials: Type.Integer({ minimum: 1 }),
    /** The entry's params, as `name=value`, sorted: every try and the final check run under them. */
    params: Type.Array(Text),
    /** The entry's `cases` and `tags`, when it names them: what picked the tuning cases. */
    cases: Type.Optional(Type.Array(Text)),
    tags: Type.Optional(Type.Array(Text)),
    /** The entry's `spread`: whether the start runs twice before the first try. */
    spread: Type.Boolean(),
    /** The tuning cases in the seeded order every try runs them in. */
    tuning: Type.Array(Text),
    holdout: Type.Array(Text),
    /** The dataset's `compare`, its version: a loop's tries are judged alike. */
    comparison: Text,
  },
  { additionalProperties: false },
);
export type Loop = Type.Static<typeof LoopSchema>;

export const TrySchema = Type.Object(
  {
    kind: Type.Literal(TRY_KIND),
    n: Type.Integer({ minimum: 1 }),
    at: Text,
    /** The try it changed: 0, the start. */
    parent: Type.Integer({ minimum: 0 }),
    outcome: Type.Union([
      Type.Literal("kept"),
      Type.Literal("discarded"),
      Type.Literal("refused"),
      Type.Literal("failed"),
    ]),
    why: Text,
    hypothesis: Type.Optional(HypothesisSchema),
    /** The files it changed against its parent. */
    changed: Type.Array(Text),
    /** The lab run that compared it with its parent. */
    labRun: Type.Optional(Text),
    /** The dataset's `compare`, its decision on it against its parent. */
    decision: Type.Optional(Type.Union([Text, Type.Null()])),
    estimate: Type.Object({ proposer: Usd, trials: Usd }, { additionalProperties: false }),
  },
  { additionalProperties: false },
);
export type Try = Type.Static<typeof TrySchema>;

export const FinalSchema = Type.Object(
  {
    kind: Type.Literal(FINAL_KIND),
    k: Type.Integer({ minimum: 1 }),
    at: Text,
    /** The kept try checked against the start. */
    kept: Type.Integer({ minimum: 1 }),
    labRun: Text,
    decision: Type.Union([Text, Type.Null()]),
    why: Text,
    estimate: Usd,
  },
  { additionalProperties: false },
);
export type Final = Type.Static<typeof FinalSchema>;

/**
 * `spread.json`: the start run twice on the tuning cases before the first try, as two columns of
 * the same code, so a try's difference is read against how far the start moves on its own.
 * Advisory: it stops nothing and sets no trials. `skipped` under the entry's `spread: false`.
 */
export const SpreadSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal(SPREAD_KIND),
      at: Text,
      skipped: Type.Literal(true),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal(SPREAD_KIND),
      at: Text,
      labRun: Text,
      trials: Type.Integer({ minimum: 1 }),
      cases: Type.Integer({ minimum: 0 }),
      /** The dataset's `compare`, the start against itself: `better` or `worse` is noise. */
      decision: Type.Union([Text, Type.Null()]),
      /** The comparison's primary metric, the second run's minus the first's. */
      primary: Type.Optional(
        Type.Object(
          { name: Text, difference: Type.Union([Type.Number(), Type.Null()]) },
          { additionalProperties: false },
        ),
      ),
      /** The cases that came out differently between the two runs, each run's passes. */
      unsteady: Type.Array(
        Type.Object({ case: Text, a: Text, b: Text }, { additionalProperties: false }),
      ),
      estimate: Usd,
    },
    { additionalProperties: false },
  ),
]);
export type Spread = Type.Static<typeof SpreadSchema>;
