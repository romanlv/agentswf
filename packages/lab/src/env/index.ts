import { type EnvValue, TRIAL_ENV, type TrialSettings } from "../format/trial-env";
import type { DatasetError, Gathered, Phase } from "../format/trial-file";
import { describing, type RequiredParam, TRIAL_SPEC } from "./files";
import { asJson, fileOf, Mocks } from "./mock";
import { copiedModule } from "./sources";
import { type HttpRequest, shared, trialParams, trialSettings, writeLine } from "./state";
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

/** One fact `grading.ts`'s `facts` returns for the key's `expect`: a flat value. */
export type Fact = string | number | boolean | null;
/** `undefined` is allowed here and refused at run time (`facts-missing`), so branches may differ. */
export type Facts = Record<string, Fact | undefined>;

/**
 * Stages given their value by the case, in place of their work: the value itself, or a function
 * returning it, called when the stage is entered. A stage's value is data, never a function.
 */
export type StubStages = Record<string, unknown>;

/** What `evidence` returns: what grading needs that only the world can tell. */
export type Evidence<V = unknown> = {
  /** Paths in `trial.scratch`, copied out for the graders that read the trial. */
  files?: readonly string[];
  /** Raw JSON, read in `grading.ts`'s `facts`: gathered here, never judged. */
  values?: V;
};

/** What `evidence` is given: how the workflow ended. */
export type Ended<R> = {
  /** What the workflow returned: `undefined` when it stopped after a stage, or threw. */
  result: R | undefined;
  /** What the workflow's own stages returned, by name; never a stubbed stage's. */
  stages: Partial<Record<string, unknown>>;
};

/** What `setup` returns: what the run needs. */
export type Setup<R, V = unknown> = {
  /** The workflow's arguments, as `awf run … -- {argv}` would give them. */
  argv?: readonly string[];
  /** Stages given a value in place of their work. */
  stubStages?: StubStages;
  /** Ends the run once this stage returns: the stages after it never run, and there's no result. */
  stopAfterStage?: string;
  /**
   * Runs once, in the world, after the workflow ends however it ended: what grading needs that
   * only the world can tell. It gathers and never grades.
   */
  evidence?: (ended: Ended<R>) => Evidence<V> | Promise<Evidence<V>>;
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

/**
 * What the workflow would have returned had it built the known answer, and its stages' values: the
 * trial record's `result` and `stages`. Under `stopAfterStage` the record keeps no result.
 */
export type AppliedAnswer<R> = { result?: R | null; stages?: Record<string, unknown> };

/**
 * The trial record, as `grading.ts`'s `facts` reads it. `import type trial from "./trial"` and
 * `defineGrading<typeof trial>` type `result` and `values`; the rest went through JSON, and is cast.
 */
export type TrialRecord<R = unknown, V = unknown> = {
  /** What the workflow returned; `undefined` for a run that stopped after a stage. */
  readonly result: R | undefined;
  /** What the workflow's own stages returned, by name; never a stubbed stage's. */
  readonly stages: Partial<Record<string, unknown>>;
  /** The values the case gave its stubbed stages. */
  readonly stubbedStages: Partial<Record<string, unknown>>;
  /** The `stopAfterStage` stage, once it returned. */
  readonly stoppedAfter?: string;
  /** `calls.{mock}.{function}`: each call's arguments, as JSON. */
  readonly calls: Partial<Record<string, Partial<Record<string, unknown[][]>>>>;
  /** The requests the workflow's `fetch` made. */
  readonly requests: readonly HttpRequest[];
  /** `evidence`'s `values`. */
  readonly values: V | undefined;
  /** `evidence`'s `files`, as copied out. */
  readonly files: readonly string[];
};

declare const RECORD: unique symbol;

/** The trial record a `trial.ts`'s trials end in, typed from it. */
export type RecordOf<T> = T extends {
  readonly [RECORD]?: { result: infer R; values: infer V };
}
  ? TrialRecord<R, V>
  : TrialRecord;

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

export type TrialSpec<M extends WorkflowModule, P extends ParamsSpec, V = undefined> = {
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
  setup: (trial: Trial<ParamValues<P>>) => Setup<ResultOf<M>, V> | Promise<Setup<ResultOf<M>, V>>;
  /** Every parameter, with its default or `required()`; one not declared here is refused. */
  params?: P;
  /** `"workflow"`: the agents run in the sandboxes the workflow opens. `{ lab: "srt" }`: each whole trial runs in the lab's box. */
  sandbox: "workflow" | { lab: "srt" };
  /** What agents may reach beyond their model. */
  agentReach: { network: readonly string[]; webSearch?: boolean; sockets?: boolean };
  /** The workflow's limit; `30m` unless set. */
  timeout?: Duration;
  /** `setup`'s limit, and again `evidence`'s with teardown; `10m` unless set. */
  setupTimeout?: Duration;
  /** Hosts the workflow's own code may `fetch` for real. */
  realHosts?: readonly string[];
};

/**
 * The workflow `defineTrial` makes, which `awf run` loads; opaque to `trial.ts`. It carries the
 * types of its record for `defineGrading<typeof trial>`.
 */
export type TrialDefinition<R = unknown, V = unknown> = {
  readonly kind: string;
  readonly meta: { readonly name: string };
  readonly [RECORD]?: { result: R; values: V };
};

const NOT_IN_A_TRIAL = `this is a trial, run by awf-lab: \`awf-lab run\` in the project runs its cases, and sets ${TRIAL_ENV.case} and the rest for each trial`;

/** How a case becomes a run of one workflow, as `trial.ts`'s default export. */
export function defineTrial<
  M extends WorkflowModule,
  const P extends ParamsSpec = Record<never, never>,
  V = undefined,
>(spec: TrialSpec<M, P, V>): TrialDefinition<ResultOf<M>, V> {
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
        run: async (wf: any) =>
          (await runInTrial(spec as unknown as TrialSpec<M, ParamsSpec, unknown>, wf)) as never,
      });
  Object.defineProperty(made, TRIAL_SPEC, { value: spec });
  return made as TrialDefinition<ResultOf<M>, V>;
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

/** Thrown by the lab's `stage` once `stopAfterStage` returned: the run ends there. */
class StoppedAfter extends Error {
  constructor(stage: string) {
    super(`the case stops once ${stage} returned`);
    this.name = "StoppedAfter";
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
  spec: TrialSpec<M, ParamsSpec, unknown>,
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
    setup = (await setupTimer.race(
      Promise.resolve().then(() => spec.setup(trial)),
    )) as Setup<unknown>;
  } catch (error) {
    // A precondition failed, caught, then setup threw: the precondition is why.
    return run.fail(unmet() ?? error, "dataset", "threw");
  } finally {
    setupTimer.clear();
  }
  // A precondition setup caught, or never awaited, still holds the workflow back.
  const unmetBefore = unmet();
  if (unmetBefore) return run.fail(unmetBefore, "dataset");
  const wrong = setupProblem(setup);
  if (wrong) return run.fail(new DatasetFailure("threw", wrong), "dataset");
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
  const stubs = setup.stubStages ?? {};
  const stopAfter = setup.stopAfterStage;

  /**
   * `evidence` on how the workflow ended, the trial file's `end` line and teardown: the run's
   * value, or the workflow's own ending thrown again.
   */
  const gatherAndEnd = async (ended: {
    /** Present only when the workflow returned. */
    returned?: { value: unknown };
    stages: Record<string, unknown>;
    stubbed: Record<string, unknown>;
    stoppedAfter?: string;
    /** The workflow's own ending, thrown again once the trial is written. */
    rethrow?: unknown;
    workflow?: EnvValue["workflow"];
  }): Promise<EnvValue> => {
    run.enter("evidence");
    const evidenceTimer = run.timer("evidence", settings.setupTimeoutMs);
    let gathered: Evidence | undefined;
    try {
      const evidence = ready.evidence;
      gathered = evidence
        ? await evidenceTimer.race(
            Promise.resolve().then(() =>
              evidence({ result: ended.returned?.value, stages: { ...ended.stages } }),
            ),
          )
        : undefined;
    } catch (error) {
      evidenceTimer.clear();
      return run.fail(error, "dataset", "threw");
    }
    evidenceTimer.clear();
    const problem = unmet() ?? evidenceProblem(gathered);
    if (problem) return run.fail(problem, "dataset");
    writeRefused();
    const unusedNow = unused();
    writeLine({ unused: unusedNow });
    const record: Gathered = {
      ...(ended.returned ? { result: asJson(ended.returned.value) } : {}),
      stages: asJson(ended.stages) as Gathered["stages"],
      stubbedStages: asJson(ended.stubbed) as Gathered["stubbedStages"],
      ...(ended.stoppedAfter !== undefined ? { stoppedAfter: ended.stoppedAfter } : {}),
      calls: mocks.calls(),
      requests: state.requests.map((request) => ({ ...request })),
      ...(gathered?.values !== undefined ? { values: asJson(gathered.values) } : {}),
      files: [...(gathered?.files ?? [])],
    };
    writeLine({ end: record });
    await run.teardown(Math.max(evidenceTimer.left(), 1_000));
    run.end();
    if (ended.rethrow !== undefined) throw ended.rethrow;
    return {
      ...(ended.workflow ? { workflow: ended.workflow } : {}),
      ...record,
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
    if (typeof applied !== "object" || applied === null) {
      return run.fail(
        new DatasetFailure("threw", "answer returned no { result }: return { result, stages? }"),
        "dataset",
      );
    }
    const unmetInAnswer = unmet();
    if (unmetInAnswer) return run.fail(unmetInAnswer, "dataset");
    writeRefused();
    const { result, stages } = applied as AppliedAnswer<unknown>;
    return gatherAndEnd({
      ...(stopAfter === undefined ? { returned: { value: result ?? null } } : {}),
      stages: stages ?? {},
      stubbed: {},
      ...(stopAfter !== undefined ? { stoppedAfter: stopAfter } : {}),
    });
  }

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
  const workflow = {
    name: inner.meta?.name ?? "",
    ...(inner.meta?.version ? { version: inner.meta.version } : {}),
  };
  writeLine({ workflow });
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
  let args: unknown = null;
  try {
    args = inner.prepare ? inner.prepare({ argv: setup.argv ?? [], cwd: wf.cwd }) : null;
  } catch (error) {
    return refuse("prepare", `the workflow's prepare refused the case's argv: ${messageOf(error)}`);
  }

  const reached = {
    stopped: false,
    entered: new Set<string>(),
    values: {} as Record<string, unknown>,
    stubbed: {} as Record<string, unknown>,
  };
  let stubProblem: DatasetFailure | undefined;
  const stage = async (name: string, ...rest: unknown[]) => {
    if (reached.stopped && stopAfter !== undefined) throw new StoppedAfter(stopAfter);
    reached.entered.add(name);
    const stub = Object.hasOwn(stubs, name);
    const value = stub ? stubs[name] : undefined;
    const work = stub
      ? async () => {
          try {
            return typeof value === "function" ? await value() : value;
          } catch (error) {
            stubProblem ??= new DatasetFailure(
              "threw",
              `the value stubStages gave ${name} threw: ${messageOf(error)}`,
            );
            throw error;
          }
        }
      : rest.at(-1);
    let returned: unknown;
    try {
      returned = await wf.stage(name, ...rest.slice(0, -1), work);
    } catch (error) {
      if (stub && !isStop(error)) {
        stubProblem ??= new DatasetFailure(
          "given-refused",
          `${name} refused the value stubStages gave it: ${messageOf(error)}`,
        );
      }
      throw error;
    }
    // A stage with no result is `undefined`, which a run's value can't hold. A stubbed stage's
    // value is the case's, kept apart from the workflow's own work.
    if (returned !== undefined) (stub ? reached.stubbed : reached.values)[name] = returned;
    if (name === stopAfter) {
      reached.stopped = true;
      throw new StoppedAfter(name);
    }
    return returned;
  };
  const labWf = Object.create(wf, { stage: { value: stage } });

  let ending: { returned: unknown } | { threw: unknown };
  try {
    ending = { returned: await body.race(Promise.resolve().then(() => inner.run(labWf, args))) };
  } catch (error) {
    ending = { threw: error };
  } finally {
    body.clear();
  }
  if (stubProblem) return run.fail(stubProblem, "dataset");
  // A precondition not awaited that failed while the body ran: the workflow ran unready.
  const unmetInBody = unmet();
  if (unmetInBody) return run.fail(unmetInBody, "dataset");

  writeRefused();
  const gathered = { stages: reached.values, stubbed: reached.stubbed, workflow };
  if ("threw" in ending && ending.threw instanceof TimedOut) {
    // The workflow's own timeout: the world is gathered still, then the trial fails as its.
    const timedOut = ending.threw;
    try {
      await gatherAndEnd({ ...gathered, rethrow: timedOut });
    } catch (error) {
      if (error !== timedOut) throw error;
    }
    return run.fail(timedOut, "workflow");
  }
  if (!reached.stopped && "threw" in ending) {
    const stop = isStop(ending.threw) ? (ending.threw as Error) : undefined;
    if (stop) writeLine({ stopped: { reason: stop.message } });
    else if (!refusedWritten) {
      writeLine({ error: { by: "workflow", phase: "body", reason: messageOf(ending.threw) } });
    }
    return gatherAndEnd({ ...gathered, rethrow: ending.threw });
  }
  // A stage the case named that the run never entered, misspelt or skipped, is the dataset's: no
  // source scan, which can't see a stage named at run time or in another package.
  const named = [...Object.keys(stubs), ...(stopAfter !== undefined ? [stopAfter] : [])];
  const missed = [...new Set(named.filter((name) => !reached.entered.has(name)))];
  if (missed.length > 0) {
    const field = Object.hasOwn(stubs, missed[0]!) ? "stubStages" : "stopAfterStage";
    return run.fail(
      new DatasetFailure(
        "stage-not-entered",
        `the run never entered stage ${missed.join(", ")}, which ${field} names: check its spelling, or leave it out of what setup returns for a case whose workflow ends before it`,
      ),
      "dataset",
    );
  }
  // A `wf.stop` once the run stopped after its stage passes through, the record written first.
  const stop = "threw" in ending && isStop(ending.threw) ? (ending.threw as Error) : undefined;
  if (stop) writeLine({ stopped: { reason: stop.message } });
  return gatherAndEnd({
    ...gathered,
    ...(stop ? { rethrow: stop } : {}),
    ...(reached.stopped && stopAfter !== undefined
      ? { stoppedAfter: stopAfter }
      : { returned: { value: (ending as { returned: unknown }).returned } }),
  });
}

const SETUP_FIELDS = ["argv", "stubStages", "stopAfterStage", "evidence", "answer"];
const GONE: Record<string, string> = {
  observe: "facts are read off the trial record by grading.ts's facts",
  stages: "it is stubStages",
  until: "it is stopAfterStage",
};

/** What is wrong with what `setup` returned, if anything. */
function setupProblem(setup: unknown): string | undefined {
  if (typeof setup !== "object" || setup === null || Array.isArray(setup)) {
    return "setup returned no object: return { argv, stubStages?, stopAfterStage?, evidence? }";
  }
  for (const field of Object.keys(setup)) {
    if (SETUP_FIELDS.includes(field)) continue;
    return `setup returned ${field}, which it doesn't take${GONE[field] ? `: ${GONE[field]}` : ""}; it returns ${SETUP_FIELDS.join(", ")}`;
  }
  const { evidence, stubStages, stopAfterStage } = setup as Setup<unknown>;
  if (evidence !== undefined && typeof evidence !== "function") {
    return "setup's evidence is a function: evidence: ({ result, stages }) => ({ files?, values? })";
  }
  if (stubStages !== undefined && (typeof stubStages !== "object" || stubStages === null)) {
    return "setup's stubStages is an object: { stage: value }";
  }
  if (stopAfterStage !== undefined && typeof stopAfterStage !== "string") {
    return "setup's stopAfterStage is a stage's name";
  }
  return undefined;
}

/** What is wrong with what `evidence` returned, if anything. */
function evidenceProblem(evidence: unknown): DatasetFailure | undefined {
  if (evidence === undefined) return undefined;
  const bad = (reason: string) => new DatasetFailure("evidence", reason);
  if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence)) {
    return bad("evidence returned no object: return { files?, values? }");
  }
  const extra = Object.keys(evidence).filter((field) => field !== "files" && field !== "values");
  if (extra.length > 0) {
    return bad(`evidence returned ${extra.join(", ")}: it returns files and values`);
  }
  const { files } = evidence as Evidence;
  if (files === undefined) return undefined;
  if (!Array.isArray(files) || files.some((file) => typeof file !== "string" || file === "")) {
    return bad("evidence's files is a list of paths in trial.scratch");
  }
  const outside = files.find((file) => file.startsWith("/") || file.split(/[\\/]/).includes(".."));
  if (outside) return bad(`evidence's files: ${outside} reaches outside trial.scratch`);
  return undefined;
}
