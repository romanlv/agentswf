import type { TurnRecord } from "@agentswf/contract/records";
import Type from "typebox";
import { SEMVER } from "../shared/version";

// The files a person writes: `target.ts`, `grading.ts`, `awf-lab.config.ts` and a case's `key.md`,
// with no format marker (story 044, principle 8), and the one JSON file, `awf-lab.local.json`,
// checked by its `$schema`. The TypeScript files are loaded in a helper process in your checkout,
// which hands their values over as JSON: a function as `{ "$function": true }`, a `required()`
// parameter as `{ "$required": true }`, and each grader as what made it.

const Text = Type.String({ minLength: 1 });

const DURATION_PATTERN = "^[1-9][0-9]*(ms|s|m|h)$";
const PASS_PATTERN = "^(all|[1-9][0-9]*/[1-9][0-9]*)$";
const PARAM_PATTERN = "^[A-Za-z][A-Za-z0-9_-]*$";
const NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]*$";
const GRADER_NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_-]*$";
const AGENT_PATTERN = "^[^/\\s]+/[^/\\s]+$";
const TAG_PATTERN = "^[a-z0-9][a-z0-9-]*$";

/** A declared version: semver, with an optional pre-release tag and build part. */
export const VersionSchema = Type.String({
  pattern: SEMVER.source,
  description:
    "Semver, such as 3.2.0, 3.3.0-tone-rubric or 3.2.1+typo: matched on its major, minor and pre-release tag.",
});

/** `"30m"`, `"90s"`, `"2h"`: a duration as `awf run --timeout` takes it. */
export const DurationSchema = Type.String({ pattern: DURATION_PATTERN });

/** `"all"`, or a fraction of a case's trials that must pass, such as `"2/3"`. */
export const PassSchema = Type.String({
  pattern: PASS_PATTERN,
  description: '"all", or the fraction of trials that must pass, such as "2/3".',
});

export { type Agent, AgentSchema } from "../shared/config";

/** A domain as a sandbox spec names it: `example.com`, or `*.example.com` for its subdomains. */
const DomainSchema = Type.String({ pattern: "^(\\*\\.)?[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*$" });

/** Where a trial may go, each closed when absent. */
export const NetworkSchema = Type.Object(
  {
    agents: Type.Optional(
      Type.Array(DomainSchema, {
        description:
          "Domains an agent's own commands may reach besides its model's; none when absent.",
      }),
    ),
    code: Type.Optional(
      Type.Array(DomainSchema, {
        description:
          "Hosts the workflow's own code may fetch unfaked, beyond the engine's; none when absent.",
      }),
    ),
    webSearch: Type.Optional(
      Type.Boolean({ description: "Whether agents keep their web search; false when absent." }),
    ),
    sockets: Type.Optional(
      Type.Array(Text, {
        description:
          "Host unix sockets an agent may connect to, each a socket or a folder of them; none when absent.",
      }),
    ),
  },
  { additionalProperties: false },
);

/** `target.ts`'s `sandbox`: who isolates a trial, with what, and where it may go. */
export const SandboxSchema = Type.Object(
  {
    by: Type.Optional(
      Type.Union([Type.Literal("lab"), Type.Literal("workflow")], {
        description:
          '"lab", the default: the whole trial in the lab\'s sandbox, reading no key. "workflow": the workflow\'s own sandboxes, its network checked after each trial.',
      }),
    ),
    provider: Type.Optional(
      Type.Literal("srt", {
        description: 'The lab\'s sandbox, "srt" by default; used only with by: "lab".',
      }),
    ),
    read: Type.Optional(
      Type.Array(Text, {
        description:
          'Folders the box reads besides the code folder, each relative to target.ts and hidden in as the code folder is; only with by: "lab".',
      }),
    ),
    network: Type.Optional(NetworkSchema),
  },
  { additionalProperties: false },
);
export type Sandbox = Type.Static<typeof SandboxSchema>;

export const LIMIT_PHASES = ["setup", "workflow", "after"] as const;
export type LimitPhase = (typeof LIMIT_PHASES)[number];

/** `target.ts`'s `limits`: each phase's, as a duration. */
export const LimitsSchema = Type.Object(
  {
    setup: Type.Optional({ ...DurationSchema, description: 'setup\'s limit; "10m" when absent.' }),
    workflow: Type.Optional({
      ...DurationSchema,
      description: 'The workflow\'s limit; "30m" when absent.',
    }),
    after: Type.Optional({
      ...DurationSchema,
      description: "evidence's and cleanup's limit; \"10m\" when absent.",
    }),
  },
  { additionalProperties: false },
);
export type Limits = Type.Static<typeof LimitsSchema>;

/** A trial's network, resolved: every part given. */
const ResolvedNetworkSchema = Type.Object(
  {
    agents: Type.Array(DomainSchema),
    code: Type.Array(DomainSchema),
    webSearch: Type.Boolean(),
    sockets: Type.Array(Text),
  },
  { additionalProperties: false },
);
export type ResolvedNetwork = Type.Static<typeof ResolvedNetworkSchema>;

/**
 * The sandbox a trial ran under, resolved: `provider` only with `by: "lab"`, and `read` only when
 * it names a folder, as written in `target.ts`.
 */
export const ResolvedSandboxSchema = Type.Union([
  Type.Object(
    {
      by: Type.Literal("lab"),
      provider: Type.Literal("srt"),
      read: Type.Optional(Type.Array(Text, { minItems: 1 })),
      network: ResolvedNetworkSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { by: Type.Literal("workflow"), network: ResolvedNetworkSchema },
    { additionalProperties: false },
  ),
]);
export type ResolvedSandbox = Type.Static<typeof ResolvedSandboxSchema>;

/** The limits a trial ran under, resolved: every phase's, `--limit` over `target.ts` over the defaults. */
export const ResolvedLimitsSchema = Type.Object(
  { setup: DurationSchema, workflow: DurationSchema, after: DurationSchema },
  { additionalProperties: false },
);
export type ResolvedLimits = Type.Static<typeof ResolvedLimitsSchema>;

/** A function of a TypeScript file, as the helper hands it over. */
const FunctionSchema = Type.Object(
  { $function: Type.Literal(true) },
  { additionalProperties: false, description: "a function" },
);

/** A dataset's or eval folder's name, and a case's. */
export const NameSchema = Type.String({ pattern: NAME_PATTERN });

/** `target.ts`'s `defineTarget`: everything that shapes a trial. */
export const TargetFileSchema = Type.Object(
  {
    /** As declared, or as its function returned it in this checkout. */
    version: VersionSchema,
    workflow: FunctionSchema,
    setup: FunctionSchema,
    params: Type.Optional(
      Type.Record(
        Type.String({ pattern: PARAM_PATTERN }),
        Type.Union([
          Type.String({ minLength: 1 }),
          Type.Object({ $required: Type.Literal(true) }, { additionalProperties: false }),
        ]),
        {
          description:
            "Every parameter a trial takes, each with its default, or required() for none.",
        },
      ),
    ),
    sandbox: Type.Optional(SandboxSchema),
    limits: Type.Optional(LimitsSchema),
  },
  { additionalProperties: false },
);

export type TargetFile = Type.Static<typeof TargetFileSchema>;

/** What a grader reads: the facts alone, or the trial's record and saved files too. */
const Reads = Type.Union([Type.Literal("facts"), Type.Literal("trial")]);
const GraderName = Type.String({ pattern: GRADER_NAME_PATTERN });

/** A grader of `grading.ts`, as what made it says: `defineGrader`, `workflowGrader` or `sentences`. */
export const GraderEntrySchema = Type.Union([
  Type.Object(
    {
      grader: Type.Literal("code"),
      name: GraderName,
      version: VersionSchema,
      reads: Reads,
      manual: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      grader: Type.Literal("workflow"),
      name: GraderName,
      version: VersionSchema,
      /** The workflow's file, as its import resolved. */
      file: Text,
      reads: Reads,
      manual: Type.Boolean(),
      timeout: Type.Optional(DurationSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      grader: Type.Literal("sentences"),
      name: GraderName,
      version: VersionSchema,
      /** `{harness}/{model}`. */
      agent: Type.String({ pattern: AGENT_PATTERN }),
      voters: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })),
      manual: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
]);

export type GraderEntry = Type.Static<typeof GraderEntrySchema>;

/** `grading.ts`'s `defineGrading`: everything that decides a grade. */
export const GradingFileSchema = Type.Object(
  {
    /** Turns a trial record into the flat facts the key's `expect` checks and graders read. */
    facts: Type.Optional(FunctionSchema),
    graders: Type.Optional(Type.Array(GraderEntrySchema)),
    pass: Type.Optional(PassSchema),
    compare: Type.Optional(Type.Object({}, { additionalProperties: false })),
  },
  { additionalProperties: false },
);

export type GradingFile = Type.Static<typeof GradingFileSchema>;

/** A dataset named in the config or the local file: an eval folder and a data folder. */
export const DatasetEntrySchema = Type.Object(
  {
    eval: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "The eval folder, holding target.ts and grading.ts, relative to evals/; the folder of the dataset's name when absent.",
      }),
    ),
    data: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "The data folder, holding cases/ and optionally shared/, relative to evals/; the folder of the dataset's name when absent.",
      }),
    ),
    params: Type.Optional(
      Type.Record(Type.String({ pattern: PARAM_PATTERN }), Type.String({ minLength: 1 }), {
        description: "Values over target.ts's defaults, each a parameter it declares.",
      }),
    ),
    records: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "A folder, usually in the data's repository, holding a copy of the dataset's records under {records}/{the project's first commit}/, so another clone reuses its trials.",
      }),
    ),
  },
  { additionalProperties: false },
);

export type DatasetEntry = Type.Static<typeof DatasetEntrySchema>;

const Datasets = Type.Record(Type.String({ pattern: NAME_PATTERN }), DatasetEntrySchema);

const GLOB_DESCRIPTION = "relative to the project, as git shows paths";

/**
 * A loop named in the config or the local file: what defines it. Every field may be left out of
 * one file, and a local entry adds to the config's of its name, field by field; once merged, a
 * loop needs `dataset`, `brief` and `edit.allow`.
 */
export const LoopEntrySchema = Type.Object(
  {
    dataset: Type.Optional(
      Type.String({ pattern: NAME_PATTERN, description: "The dataset the loop tunes on." }),
    ),
    brief: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Plain prose for the proposer, relative to evals/: what to improve, and what is known about the problem.",
      }),
    ),
    edit: Type.Optional(
      Type.Object(
        {
          allow: Type.Optional(
            Type.Array(Text, {
              minItems: 1,
              uniqueItems: true,
              description: `Globs of the files a try may edit, ${GLOB_DESCRIPTION}; ["**"] for anything.`,
            }),
          ),
          deny: Type.Optional(
            Type.Array(Text, {
              uniqueItems: true,
              description: `Globs of files a try may not edit though allow matches them, ${GLOB_DESCRIPTION}.`,
            }),
          ),
        },
        {
          additionalProperties: false,
          description:
            "Which files a try may edit: those allow matches and deny doesn't. evals/, node_modules, files git ignores and a key's text copied into code are always denied.",
        },
      ),
    ),
    proposer: Type.Optional(
      Type.String({
        pattern: AGENT_PATTERN,
        description:
          "{harness}/{model} of the loop's proposer; claude/claude-sonnet-5-5 when absent.",
      }),
    ),
    trials: Type.Optional(
      Type.Integer({
        minimum: 1,
        description: "Trials per case in each try's run; 1 when absent.",
      }),
    ),
    params: Type.Optional(
      Type.Record(Type.String({ pattern: PARAM_PATTERN }), Type.String({ minLength: 1 }), {
        description:
          "Values over target.ts's and the dataset entry's, for every trial of the loop.",
      }),
    ),
    cases: Type.Optional(
      Type.Array(Type.String({ pattern: NAME_PATTERN }), {
        minItems: 1,
        uniqueItems: true,
        description:
          "Tune on these cases only; every case the dataset doesn't hold out when absent.",
      }),
    ),
    tags: Type.Optional(
      Type.Array(Type.String({ pattern: TAG_PATTERN }), {
        minItems: 1,
        uniqueItems: true,
        description: "Tune only on the cases with one of these tags.",
      }),
    ),
    spread: Type.Optional(
      Type.Boolean({
        description:
          "Whether the start runs twice on the tuning cases before the first try, to show its noise; true when absent.",
      }),
    ),
  },
  { additionalProperties: false },
);

export type LoopEntry = Type.Static<typeof LoopEntrySchema>;

const Loops = Type.Record(Type.String({ pattern: GRADER_NAME_PATTERN }), LoopEntrySchema);

const StoreSchema = Type.String({
  minLength: 1,
  description:
    "Where every run, trial, label and loop of the project is kept, in place of ~/.awf/lab/{main checkout's folder}-{first commit}; never inside the repository.",
});

/** `evals/awf-lab.config.ts`'s `defineLab`: the project's settings. */
export const LabConfigSchema = Type.Object(
  {
    store: Type.Optional(StoreSchema),
    reuse: Type.Optional(
      Type.Object(
        {
          days: Type.Integer({
            minimum: 0,
            description:
              "How many days a kept trial may stand in for a new one; 14 when absent, 0 never.",
          }),
        },
        { additionalProperties: false },
      ),
    ),
    ignore: Type.Optional(
      Type.Array(Text, {
        uniqueItems: true,
        description:
          "Globs of files that aren't code under test, such as docs/**, relative to the project: the lab's box hides them and a loop's copy leaves them out.",
      }),
    ),
    datasets: Type.Optional(Datasets),
    loops: Type.Optional(Loops),
  },
  { additionalProperties: false },
);

export type LabConfig = Type.Static<typeof LabConfigSchema>;

/** `evals/awf-lab.local.json`: this machine's settings, datasets and loops; read only while git ignores it. */
export const LocalFileSchema = Type.Object(
  {
    $schema: Type.Optional(Type.String()),
    store: Type.Optional(StoreSchema),
    concurrency: Type.Optional(
      Type.Integer({
        minimum: 1,
        description:
          "How many trials of a run may run at once, across its cases and columns; 1 when absent.",
      }),
    ),
    allowance: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 100,
        description:
          "How full the plan's usage window may get, in percent, before a loop pauses; 90 when absent.",
      }),
    ),
    datasets: Type.Optional(Datasets),
    loops: Type.Optional(Loops),
  },
  {
    additionalProperties: false,
    description: "This machine's awf-lab settings, datasets and loops included; git-ignored.",
  },
);

export type LocalFile = Type.Static<typeof LocalFileSchema>;

/** A fact's value: flat, so a key compares it exactly. */
export const FactSchema = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);
export type Fact = Type.Static<typeof FactSchema>;

/**
 * A bound a key gives a number fact instead of its exact value: at least `min`, at most `max`, or
 * both. `key.ts` checks that one is given and that `min` is not past `max`.
 */
export const BoundSchema = Type.Object(
  { min: Type.Optional(Type.Number()), max: Type.Optional(Type.Number()) },
  { additionalProperties: false },
);
export type Bound = Type.Static<typeof BoundSchema>;

/** What a key's `expect` gives a fact: its exact value, or a bound on a number. */
export const ExpectedSchema = Type.Union([...FactSchema.anyOf, BoundSchema]);
export type Expected = Type.Static<typeof ExpectedSchema>;

/** How a turn can end, each with a `_turns_{outcome}` run fact, `-` written `_`. */
export const TURN_OUTCOMES = [
  "answered",
  "unanswered",
  "blocked",
  "timed-out",
  "failed",
  "cancelled",
] as const satisfies readonly TurnRecord["outcome"][];
// An outcome the contract adds and this list lacks fails to compile here.
const everyOutcome: [Exclude<TurnRecord["outcome"], (typeof TURN_OUTCOMES)[number]>] extends [never]
  ? true
  : never = true;
void everyOutcome;

/** A run fact's name for an outcome or an agent's turns. */
export const runFactName = {
  outcome: (outcome: string) => `_turns_${outcome.replaceAll("-", "_")}`,
  agent: (agent: string) => `_turns_by_${agent}`,
};

/** An agent's name in its run, as the contract's `AgentKey` says. */
const AGENT_KEY = /^[a-z0-9][a-z0-9._@-]*$/;

/**
 * Why a key may not name `name` as a run fact, or undefined when the lab derives it: `_turns`, an
 * outcome's, or an agent's, whose name the run alone knows.
 */
export function runFactNameProblem(name: string): string | undefined {
  if (name === "_turns") return undefined;
  if (TURN_OUTCOMES.some((outcome) => name === runFactName.outcome(outcome))) return undefined;
  if (name.startsWith("_turns_by_")) {
    if (AGENT_KEY.test(name.slice("_turns_by_".length))) return undefined;
    return "names no agent: an agent's name is lowercase letters, digits, ., _, @ and -";
  }
  return `is no run fact: the lab gives _turns, ${TURN_OUTCOMES.map(runFactName.outcome).join(", ")} and _turns_by_{agent}`;
}

const Criterion = Type.String({ minLength: 1 });
const MARKER_PATTERN = "^[a-z]+(-[a-z]+){2,}$";
const FACT_NAME_PATTERN = "^[A-Za-z][A-Za-z0-9_]*$";

export const KeySchema = Type.Object(
  {
    marker: Type.String({ pattern: MARKER_PATTERN }),
    expect: Type.Optional(Type.Record(Type.String({ pattern: FACT_NAME_PATTERN }), ExpectedSchema)),
    must: Type.Optional(Type.Array(Criterion, { minItems: 1 })),
    "must-not": Type.Optional(Type.Array(Criterion, { minItems: 1 })),
    "known-failing": Type.Optional(Type.Literal(true)),
    pass: Type.Optional(PassSchema),
    draft: Type.Optional(Type.Literal(true)),
    holdout: Type.Optional(
      Type.Literal(true, {
        description:
          "Set aside for a final check: run, --failed and history leave it out, run --holdout runs it alone, and a loop's proposer never sees it.",
      }),
    ),
    tags: Type.Optional(
      Type.Array(Type.String({ pattern: TAG_PATTERN }), {
        minItems: 1,
        uniqueItems: true,
        description:
          "Plain words the report groups cases by, and --tags picks them by; no grader reads them.",
      }),
    ),
    shared: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "The files and folders of the data folder's shared/ this case gets, relative to it, a folder whole; every one when absent, none when [].",
      }),
    ),
    captured: Type.Optional(
      Type.Object(
        {
          run: Text,
          mark: Type.Union([Type.Literal("good"), Type.Literal("needs-work")]),
          note: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false, description: "What a good result looks like for one case." },
);

export type Key = Type.Static<typeof KeySchema>;

/** Why a `pass` that reads as a fraction is no share of trials: more than all of them. */
export function passProblem(pass: string | undefined): string | undefined {
  const [n, d] = (pass ?? "all").split("/").map(Number);
  return d !== undefined && n! > d
    ? `pass ${pass} is more than all: give all, or a fraction up to 1, such as 2/3`
    : undefined;
}

/** What each pattern of these files means, for a refusal to say in words. */
export const SETTINGS_PATTERNS: Readonly<Record<string, string>> = {
  [DURATION_PATTERN]: "a number and a unit, such as 30m or 90s",
  [PASS_PATTERN]: "all, or the share of trials that must pass, such as 2/3",
  [MARKER_PATTERN]:
    "three or more words of lowercase letters a-z, no digits, joined by hyphens, such as lantern-copper-walrus",
  [TAG_PATTERN]: "lowercase letters, digits and hyphens",
  [PARAM_PATTERN]: "a letter, then letters, digits, - or _",
  [NAME_PATTERN]: "letters, digits, '.', '_' and '-', starting with a letter or digit",
  [GRADER_NAME_PATTERN]: "letters, digits, '_' and '-', starting with a letter or digit",
  [AGENT_PATTERN]: "{harness}/{model}, such as claude/claude-sonnet-5-5",
  [SEMVER.source]: "semver, such as 1.0.0, 1.1.0-{tag} or 1.0.1+{build}",
  [FACT_NAME_PATTERN]: "a letter, then letters, digits or _",
};
