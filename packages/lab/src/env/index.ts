import { type EnvValue, TRIAL_ENV, type TrialSettings } from "../format/trial-env";
import type { DatasetError, Phase } from "../format/trial-file";
import { describing, type RequiredParam, TRIAL_SPEC } from "./files";
import { fileOf, Mocks } from "./mock";
import { copiedModule } from "./sources";
import { shared, trialParams, trialSettings, writeLine } from "./state";
import { CaseWiring, makeTrial, PreconditionFailed, type Trial } from "./trial";

export {
  type Capture,
  type CapturedCase,
  type CapturedRun,
  defineCapture,
} from "./capture";
export {
  better,
  type CaseComparison,
  type ComparedTrial,
  type ComparisonCall,
  defineComparison,
  type MetricOptions,
  type Room,
  type RoomCall,
  type Verdict,
} from "./compare";
export {
  defineGrading,
  defineLab,
  type Grader,
  type Grading,
  type GradingSpec,
  type Lab,
  type LabSpec,
  type RequiredParam,
  required,
  type SentencesGrader,
  sentences,
  type WorkflowGrader,
  workflowGrader,
} from "./files";
export { type GradeCase, gradeCase } from "./grade-case";
export {
  type CodeGrader,
  defineGrader,
  type FactsInput,
  type Grade,
  type GradeInput,
  type GradeNumber,
} from "./grader";
export type { RouteHandler } from "./routes";
export type { HttpRequest } from "./state";
export type { Faked, Spies, Spy, Trial } from "./trial";

/** One fact `observe` returns for the key's `expect`: a flat value. */
export type Fact = string | number | boolean | null;
/** `undefined` is allowed here and refused at run time (`facts-missing`), so branches may differ. */
export type Facts = Record<string, Fact | undefined>;

/**
 * Stages given their value by the case, in place of their work: the value itself, or a function
 * returning it, called when the stage is entered. A stage's value is data, never a function.
 */
export type GivenStages = Record<string, unknown>;

/**
 * What `setup` returns. One shape, not a union on `until`: TypeScript can't pick a union's member
 * for an async `setup` that leaves `until` out, and `observe`'s `result` would be `any`. So under
 * `until`, where `result` is `null`, `observe` says so itself: `observe(result: Result | null, …)`.
 */
export type Setup<R> = {
  /**
   * Called once the body returned or reached `until`: the facts the key's `expect` checks, read
   * from the result, the stages' values and what the mocks recorded. It never asserts.
   */
  observe(result: R, context: { stages: Partial<Record<string, unknown>> }): Facts | Promise<Facts>;
  /** The workflow's arguments, as `awf run … -- {argv}` would give them. */
  argv?: readonly string[];
  /** Stages given their value: their own work is not run. */
  stages?: GivenStages;
  /** Stop once this stage has returned; `result` is `null` then. */
  until?: string;
  /**
   * Applies the case's known answer, `key/answer/`, to the case's world, as the workflow would have
   * (a built file copied into `trial.scratch`, the fakes called), and returns the workflow's result.
   * Only `awf-lab run --answer` calls it, in place of the workflow, which is never loaded then.
   */
  answer?: (known: KnownAnswer) => AppliedAnswer<R> | Promise<AppliedAnswer<R>>;
};

/** A case's known answer: its `key/answer/`, copied for the answer trial. */
export type KnownAnswer = {
  /** The copy's folder. */
  readonly dir: string;
};

/** What the workflow would have returned had it built the known answer, and its stages' values. */
export type AppliedAnswer<R> = { result: R | null; stages?: Record<string, unknown> };

// Structural, never the lab's own `agentswf` types: a project's copy brands them apart.
// biome-ignore lint/suspicious/noExplicitAny: any workflow's `run`, whatever its context and args.
type WorkflowModule = { default: { run(...args: any[]): Promise<unknown> } };
// biome-ignore lint/suspicious/noExplicitAny: any workflow's `run`, whatever its context and args.
type ResultOf<M> = M extends { default: { run(...args: any[]): Promise<infer R> } } ? R : unknown;

/** The declared parameters: each a default, or `required()`. */
export type ParamsSpec = Record<string, string | RequiredParam>;
/** The values a trial gets for its declared parameters. */
export type ParamValues<P extends ParamsSpec> = { readonly [K in keyof P]: string };

type Duration = `${number}${"ms" | "s" | "m" | "h"}`;

export type TrialSpec<M extends WorkflowModule, P extends ParamsSpec> = {
  /**
   * Semver, required: when kept trials go stale. Bump its major or minor, or give it a pre-release
   * tag, for any change to the workflow, `setup`, a fake or anything else a trial runs that should
   * rerun trials; a patch or build part is recorded and reruns nothing. A function is called once
   * per command, in each column's own checkout, such as `() => pkg.version`.
   */
  version: string | (() => string | Promise<string>);
  /** The workflow as it ships, imported lazily so the mocks exist before it loads. */
  workflow: (trial: Trial<ParamValues<P>>) => Promise<M>;
  /** Builds the case's world, and returns what the run needs. */
  setup: (trial: Trial<ParamValues<P>>) => Setup<ResultOf<M>> | Promise<Setup<ResultOf<M>>>;
  /** Every parameter, with its default or `required()`; one not declared here is refused. */
  params?: P;
  /** `"workflow"`: the agents run in the sandboxes the workflow opens. `{ lab: "srt" }`: each whole trial runs in the lab's box. */
  sandbox: "workflow" | { lab: "srt" };
  /** What agents may reach beyond their model. */
  agentReach: { network: readonly string[]; webSearch?: boolean; sockets?: boolean };
  /** The workflow's limit; `30m` unless set. */
  timeout?: Duration;
  /** `setup`'s limit, and again `observe`'s with teardown; `10m` unless set. */
  setupTimeout?: Duration;
  /** Hosts the workflow's own code may `fetch` for real. */
  realHosts?: readonly string[];
  /** Paths saved from the trial's scratch folder after it, for graders. */
  keep?: readonly string[];
};

/** The workflow `defineTrial` makes, which `awf run` loads; opaque to `trial.ts`. */
export type TrialDefinition = {
  readonly kind: string;
  readonly meta: { readonly name: string };
};

const NOT_IN_A_TRIAL = `this is a trial, run by awf-lab: \`awf-lab run\` in the project runs its cases, and sets ${TRIAL_ENV.case} and the rest for each trial`;

/** How a case becomes a run of one workflow, as `trial.ts`'s default export. */
export function defineTrial<
  M extends WorkflowModule,
  const P extends ParamsSpec = Record<never, never>,
>(spec: TrialSpec<M, P>): TrialDefinition {
  const made = describing()
    ? {}
    : defineWorkflow({
        meta: {
          name: trialSettings()?.dataset ? `case-env-${trialSettings()?.dataset}` : "case-env",
          description: "Runs a workflow on one case of an awf-lab dataset.",
        },
        prepare: () => {
          if (!process.env[TRIAL_ENV.case] || !trialSettings()) throw new Error(NOT_IN_A_TRIAL);
          return null;
        },
        // biome-ignore lint/suspicious/noExplicitAny: the engine's context, typed structurally here.
        run: async (wf: any) => (await runInTrial(spec as TrialSpec<M, ParamsSpec>, wf)) as never,
      });
  Object.defineProperty(made, TRIAL_SPEC, { value: spec });
  return made as TrialDefinition;
}

/**
 * The running engine's `defineWorkflow`, which its loader serves to every importer. Required, not
 * imported: an import would lead a project's type check into the lab's own `agentswf`, the same
 * name and version as the project's, and TypeScript then mixes the two copies' types.
 */
function defineWorkflow(definition: unknown): unknown {
  const surface: {
    defineWorkflow: (definition: unknown) => unknown;
  } = require("agentswf/workflow");
  return surface.defineWorkflow(definition);
}

// The engine's context, as far as `defineEnv` uses it.
type EngineContext = {
  readonly cwd: string;
  readonly deadline?: Date;
  stage(name: string, ...rest: unknown[]): Promise<unknown>;
};

type InnerWorkflow = {
  meta?: { name?: string; version?: string };
  events?: unknown;
  prepare?: (invocation: { argv: readonly string[]; cwd: string }) => unknown;
  run(context: unknown, args: unknown): Promise<unknown>;
};

class TimedOut extends Error {
  constructor(readonly phase: Phase) {
    super(`timed out in ${phase}`);
  }
}

/** Thrown by the lab's `stage` once `until` returned; any ending of the body after it is a reach. */
class UntilReached extends Error {
  constructor(stage: string) {
    super(`the case stops once ${stage} returned`);
    this.name = "UntilReached";
  }
}

/** A failure that is the dataset's, by its code. */
class DatasetFailure extends Error {
  constructor(
    readonly code: DatasetError | undefined,
    reason: string,
  ) {
    super(reason);
  }
}

// What a phase stops short of the run's deadline by, so teardown runs before the engine's backstop.
const DEADLINE_RESERVE_MS = 10_000;
// An exit this close to the run's deadline, or past it, is the engine's backstop.
const EXIT_SLACK_MS = 1_000;

const isStop = (error: unknown) => error instanceof Error && error.name === "WorkflowStopped";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

class TrialRun {
  readonly #cleanups: (() => unknown)[];
  #ended = false;
  #cancelled = false;
  #tornDown: Promise<void> | undefined;

  constructor(
    readonly settings: TrialSettings,
    readonly deadline: Date | undefined,
    cleanups: (() => unknown)[],
  ) {
    this.#cleanups = cleanups;
    // The engine's `--timeout` abandons the body and exits after its grace, sending no signal:
    // only a synchronous `exit` handler runs then. Any other exit before the trial ended, a
    // `process.exit` or a crash, is no timeout.
    process.on("exit", () => {
      if (this.#ended) return;
      if (!this.#cancelled) {
        const late =
          this.deadline !== undefined && Date.now() >= this.deadline.getTime() - EXIT_SLACK_MS;
        writeLine(late ? { timedOut: shared().phase } : { exited: shared().phase });
      }
      if (this.#tornDown) return;
      for (const cleanup of this.#cleanups.toReversed()) {
        try {
          cleanup();
        } catch {
          // The process is ending: what teardown managed is all it gets.
        }
      }
    });
    // A cancel: the engine exits after its grace, so teardown starts at once.
    const cancel = () => {
      if (this.#ended || this.#cancelled) return;
      this.#cancelled = true;
      writeLine({ cancelled: shared().phase });
      void this.teardown(this.settings.setupTimeoutMs).then(() => {
        shared().closed = true;
        this.end();
      });
    };
    process.once("SIGTERM", cancel);
    process.once("SIGINT", cancel);
  }

  enter(phase: Phase): void {
    shared().phase = phase;
    writeLine({ phase });
  }

  /** A timer for a phase, at its limit or short of the run's deadline, whichever comes first. */
  timer(phase: Phase, ms: number, reserve = DEADLINE_RESERVE_MS) {
    const left = this.deadline ? this.deadline.getTime() - Date.now() - reserve : ms;
    let handle: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      handle = setTimeout(() => reject(new TimedOut(phase)), Math.max(0, Math.min(ms, left)));
    });
    expired.catch(() => {});
    const started = Date.now();
    return {
      race: <T>(work: Promise<T>): Promise<T> => Promise.race([work, expired]),
      left: () => ms - (Date.now() - started),
      clear: () => clearTimeout(handle),
    };
  }

  /** Writes how the trial failed, runs teardown, and throws: the run fails. */
  async fail(error: unknown, by: "dataset" | "workflow", code?: DatasetError): Promise<never> {
    if (error instanceof TimedOut) {
      writeLine({ timedOut: error.phase });
      await this.teardown(this.settings.setupTimeoutMs);
      shared().closed = true;
      this.end();
      throw error;
    }
    const failure =
      error instanceof DatasetFailure
        ? error
        : error instanceof PreconditionFailed
          ? new DatasetFailure("precondition", error.message)
          : error instanceof CaseWiring
            ? new DatasetFailure("threw", error.message)
            : undefined;
    const reason = messageOf(error);
    writeLine({
      error: {
        by: failure ? "dataset" : by,
        phase: shared().phase,
        ...((failure?.code ?? code) ? { code: failure?.code ?? code } : {}),
        reason,
      },
    });
    await this.teardown(this.settings.setupTimeoutMs);
    this.end();
    throw error;
  }

  teardown(ms: number): Promise<void> {
    this.#tornDown ??= (async () => {
      this.enter("teardown");
      const timer = this.timer("teardown", ms, 1_000);
      try {
        await timer.race(runCleanups(this.#cleanups));
      } catch (error) {
        if (error instanceof TimedOut) writeLine({ timedOut: "teardown" });
        else {
          writeLine({
            error: { by: "dataset", phase: "teardown", code: "threw", reason: messageOf(error) },
          });
        }
      } finally {
        timer.clear();
      }
    })();
    return this.#tornDown;
  }

  end(): void {
    this.#ended = true;
  }
}

async function runCleanups(cleanups: readonly (() => unknown)[]): Promise<void> {
  let first: unknown;
  for (const cleanup of cleanups.toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      first ??= error;
    }
  }
  if (first !== undefined) throw first;
}

async function runInTrial<M extends WorkflowModule>(
  spec: TrialSpec<M, ParamsSpec>,
  wf: EngineContext,
): Promise<EnvValue> {
  const settings = trialSettings();
  const caseDir = process.env[TRIAL_ENV.case];
  if (!settings || !caseDir) throw new Error(NOT_IN_A_TRIAL);
  const state = shared();
  const mocks = new Mocks();
  const cleanups: (() => unknown)[] = [];
  const run = new TrialRun(settings, wf.deadline, cleanups);
  const unmet = () =>
    state.precondition ? new DatasetFailure("precondition", state.precondition) : undefined;
  const folders = {
    dir: caseDir,
    scratch: process.env[TRIAL_ENV.scratch] ?? wf.cwd,
    root: process.env[TRIAL_ENV.root] ?? process.cwd(),
    params: trialParams(),
  };

  run.enter("setup");
  const loadedBefore = new Set(Object.keys(require.cache));
  let setup: Setup<unknown>;
  const trial = makeTrial(folders, mocks, cleanups);
  const setupTimer = run.timer("setup", settings.setupTimeoutMs);
  try {
    setup = await setupTimer.race(Promise.resolve().then(() => spec.setup(trial)));
  } catch (error) {
    // A precondition failed, caught, then setup threw: the precondition is why.
    return run.fail(unmet() ?? error, "dataset", "threw");
  } finally {
    setupTimer.clear();
  }
  // A precondition setup caught, or never awaited, still holds the workflow back.
  const unmetBefore = unmet();
  if (unmetBefore) return run.fail(unmetBefore, "dataset");
  if (typeof setup !== "object" || setup === null || typeof setup.observe !== "function") {
    return run.fail(
      new DatasetFailure("no-observe", "setup returned no observe: return { observe }"),
      "dataset",
    );
  }
  const unused = () => [
    ...mocks.unused(),
    ...state.routes.filter((route) => route.calls === 0).map((route) => route.key),
  ];
  let refusedWritten = false;
  const writeRefused = () => {
    const first = state.refused[0];
    if (refusedWritten || !first) return;
    refusedWritten = true;
    writeLine({
      error: { by: "dataset", phase: first.phase, code: "refused", reason: first.message },
    });
  };
  const ready = setup;
  /** `observe` on the result, then the trial's end line and teardown: the run's value. */
  const observeAndEnd = async (
    result: unknown,
    values: Record<string, unknown>,
    ended: {
      given: string[];
      until?: string;
      neverReached: string[];
      stop?: Error;
      workflow?: EnvValue["workflow"];
    },
  ): Promise<EnvValue> => {
    run.enter("observe");
    const observeTimer = run.timer("observe", settings.setupTimeoutMs);
    let observed: Facts;
    try {
      observed = await observeTimer.race(
        Promise.resolve().then(() => ready.observe(result, { stages: { ...values } })),
      );
    } catch (error) {
      observeTimer.clear();
      return run.fail(error, "dataset", "threw");
    }
    observeTimer.clear();
    const problem = unmet() ?? factsProblem(observed);
    if (problem) return run.fail(problem, "dataset");
    const facts = observed as Record<string, Fact>;
    writeRefused();
    const unusedNow = unused();
    writeLine({ unused: unusedNow });
    writeLine({
      end: {
        facts,
        stages: values,
        given: ended.given,
        ...(ended.until !== undefined ? { until: ended.until } : {}),
        ...(ended.neverReached.length > 0 ? { neverReached: ended.neverReached } : {}),
      },
    });
    if (ended.stop) writeLine({ stopped: { reason: ended.stop.message } });
    await run.teardown(Math.max(observeTimer.left(), 1_000));
    run.end();
    if (ended.stop) throw ended.stop;
    return {
      ...(ended.workflow ? { workflow: ended.workflow } : {}),
      result: result ?? null,
      facts,
      stages: values,
      given: ended.given,
      unused: unusedNow,
      refused: state.refused,
    };
  };

  // An answer trial: the case's known answer applied in place of the workflow, never loaded.
  const answerDir = process.env[TRIAL_ENV.answer];
  if (answerDir !== undefined) {
    const apply = setup.answer;
    if (typeof apply !== "function") {
      return run.fail(
        new DatasetFailure(
          "answer-missing",
          "the case has a known answer, key/answer/, and setup returned no answer: return { answer } to apply it",
        ),
        "dataset",
      );
    }
    run.enter("answer");
    const answerTimer = run.timer("answer", settings.timeoutMs);
    let applied: unknown;
    try {
      applied = await answerTimer.race(Promise.resolve().then(() => apply({ dir: answerDir })));
    } catch (error) {
      return run.fail(unmet() ?? error, "dataset", "threw");
    } finally {
      answerTimer.clear();
    }
    if (typeof applied !== "object" || applied === null || !("result" in applied)) {
      return run.fail(
        new DatasetFailure("threw", "answer returned no { result }: return { result, stages? }"),
        "dataset",
      );
    }
    const unmetInAnswer = unmet();
    if (unmetInAnswer) return run.fail(unmetInAnswer, "dataset");
    writeRefused();
    const { result, stages } = applied as AppliedAnswer<unknown>;
    return observeAndEnd(result ?? null, stages ?? {}, { given: [], neverReached: [] });
  }

  const given = setup.stages ?? {};
  const until = setup.until;

  run.enter("body");
  const body = run.timer("body", settings.timeoutMs);
  let module: unknown;
  try {
    module = await body.race(Promise.resolve().then(() => spec.workflow(trial)));
  } catch (error) {
    body.clear();
    const missing =
      (error as { code?: unknown })?.code === "ERR_MODULE_NOT_FOUND" &&
      loadedBefore.has(String((error as { referrer?: unknown }).referrer));
    return missing
      ? run.fail(new DatasetFailure("workflow-missing", messageOf(error)), "dataset")
      : run.fail(error, "workflow");
  }
  const inner = (module as { default?: unknown } | undefined)?.default as InnerWorkflow | undefined;
  const refuse = (code: DatasetError | undefined, reason: string) => {
    body.clear();
    return run.fail(new DatasetFailure(code, reason), "dataset");
  };
  if (typeof inner !== "object" || inner === null || typeof inner.run !== "function") {
    return refuse("workflow-missing", "the module workflow(trial) imported exports no workflow");
  }
  writeLine({
    workflow: {
      name: inner.meta?.name ?? "",
      ...(inner.meta?.version ? { version: inner.meta.version } : {}),
    },
  });
  const file = module && typeof module === "object" ? fileOf(module) : undefined;
  if (file && loadedBefore.has(file)) {
    return refuse(
      "workflow-loaded-early",
      `${file} was loaded before setup, so mocks missed what it took as it loaded: trial.ts reaches the workflow only through its lazy workflow import, and imports its types with import type`,
    );
  }
  if (inner.events !== undefined) {
    return refuse("events", "a workflow with events can't be run on a case");
  }
  const copied = copiedModule(mocks.files, folders.root, folders.scratch);
  if (copied) {
    return refuse(undefined, `mocked ${copied} in your checkout; the workflow loads the copy`);
  }
  // A name the run never enters, misspelt or skipped, is noted "never reached" after it: no source
  // scan, which can't see a stage named at run time or in another package.
  const named = [...Object.keys(given), ...(until !== undefined ? [until] : [])];
  let args: unknown = null;
  try {
    args = inner.prepare ? inner.prepare({ argv: setup.argv ?? [], cwd: wf.cwd }) : null;
  } catch (error) {
    return refuse("prepare", `the workflow's prepare refused the case's argv: ${messageOf(error)}`);
  }

  const reached = {
    until: false,
    entered: new Set<string>(),
    values: {} as Record<string, unknown>,
  };
  let givenProblem: DatasetFailure | undefined;
  const stage = async (name: string, ...rest: unknown[]) => {
    if (reached.until && until !== undefined) throw new UntilReached(until);
    reached.entered.add(name);
    const give = Object.hasOwn(given, name);
    const value = give ? given[name] : undefined;
    const work = give
      ? async () => {
          try {
            return typeof value === "function" ? await value() : value;
          } catch (error) {
            givenProblem ??= new DatasetFailure(
              "threw",
              `the value given for ${name} threw: ${messageOf(error)}`,
            );
            throw error;
          }
        }
      : rest.at(-1);
    let returned: unknown;
    try {
      returned = await wf.stage(name, ...rest.slice(0, -1), work);
    } catch (error) {
      if (give && !isStop(error)) {
        givenProblem ??= new DatasetFailure(
          "given-refused",
          `${name} refused the value the case gave it: ${messageOf(error)}`,
        );
      }
      throw error;
    }
    // A stage with no result is `undefined`, which a run's value can't hold.
    if (returned !== undefined) reached.values[name] = returned;
    if (name === until) {
      reached.until = true;
      throw new UntilReached(name);
    }
    return returned;
  };
  const labWf = Object.create(wf, { stage: { value: stage } });

  let ending: { returned: unknown } | { threw: unknown };
  try {
    ending = { returned: await body.race(Promise.resolve().then(() => inner.run(labWf, args))) };
  } catch (error) {
    if (error instanceof TimedOut) return run.fail(error, "workflow");
    ending = { threw: error };
  } finally {
    body.clear();
  }
  if (givenProblem) return run.fail(givenProblem, "dataset");
  // A precondition not awaited that failed while the body ran: the workflow ran unready.
  const unmetInBody = unmet();
  if (unmetInBody) return run.fail(unmetInBody, "dataset");

  writeRefused();
  const stop = "threw" in ending && isStop(ending.threw) ? (ending.threw as Error) : undefined;
  if (!reached.until && "threw" in ending) {
    if (stop) writeLine({ stopped: { reason: stop.message } });
    else if (!refusedWritten) {
      writeLine({ error: { by: "workflow", phase: "body", reason: messageOf(ending.threw) } });
    }
    writeLine({ unused: unused() });
    await run.teardown(settings.setupTimeoutMs);
    run.end();
    throw ending.threw;
  }

  const result = reached.until ? null : (ending as { returned: unknown }).returned;
  return observeAndEnd(result, reached.values, {
    given: Object.keys(given),
    ...(reached.until && until !== undefined ? { until } : {}),
    neverReached: named.filter((name) => !reached.entered.has(name)),
    ...(stop ? { stop } : {}),
    workflow: {
      name: inner.meta?.name ?? "",
      ...(inner.meta?.version ? { version: inner.meta.version } : {}),
    },
  });
}

function factsProblem(facts: unknown): DatasetFailure | undefined {
  if (typeof facts !== "object" || facts === null || Array.isArray(facts)) {
    return new DatasetFailure("fact-type", "observe returned no object of facts");
  }
  const entries = Object.entries(facts);
  const missing = entries.filter(([, value]) => value === undefined).map(([name]) => name);
  if (missing.length > 0) {
    return new DatasetFailure(
      "facts-missing",
      `fact ${missing.join(", ")} is undefined: return null where the workflow gave nothing`,
    );
  }
  const reserved = entries.find(([name]) => name.startsWith("_"));
  if (reserved) {
    return new DatasetFailure(
      "fact-type",
      `fact ${reserved[0]} starts with _, which names a run fact: the lab reads those from the run's record, so give observe's fact another name`,
    );
  }
  for (const [name, value] of entries) {
    const flat =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (!flat) {
      const kind = Array.isArray(value)
        ? "an array"
        : value instanceof Date
          ? "a Date"
          : typeof value;
      return new DatasetFailure(
        "fact-type",
        `fact ${name} is ${kind}: a fact is a string, a number, a boolean or null`,
      );
    }
  }
  return undefined;
}
