import type { TSchema } from "typebox";
import { type EnvValue, TRIAL_ENV, type TrialSettings } from "../format/trial-env";
import type { DatasetError, Gathered, Phase } from "../format/trial-file";
import { checkSchema } from "../shared/validate";
import { describing, type RequiredParam, TARGET_SPEC } from "./files";
import { isEventId, isRunId } from "./ids";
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
  type Decision,
  defineComparison,
  type MetricOptions,
  type Room,
  type RoomCall,
} from "./compare";
export {
  defineGrading,
  defineLab,
  type Grader,
  type Grading,
  type GradingSpec,
  type Lab,
  type LabSpec,
  type LoopSpec,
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
  type Grade,
  type GradeInput,
  type GradeNumber,
  type Reads,
  type TrialInput,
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

/**
 * The event a trial of a workflow with `events` starts with, as `awf emit --id {runId} {name}
 * {data}` sends it. The trial is still a plain run: no event reaches it after this one.
 */
export type StartEvent = {
  /** The run's id, as its sender names it: `wf.runId`. */
  runId: string;
  /** One of the workflow's `starts`, or of its `events` when it has no `starts`. */
  name: string;
  /** Checked against the event's schema. */
  data: unknown;
  /**
   * The event's own id, as `awf emit --event-id` gives it, for a workflow that names a stage by
   * it; absent, awf makes one, `awf.` and random hex.
   */
  eventId?: string;
};

/** What `setup` returns: what the run needs. */
export type Setup<R, V = unknown> = (
  | {
      /** The workflow's arguments, as `awf run … -- {argv}` would give them. */
      argv?: readonly string[];
      event?: never;
    }
  | {
      /** The event that starts the run, for a workflow with `events`; it has no `argv`. */
      event: StartEvent;
      argv?: never;
    }
) & {
  /** Stages given a value in place of their work. */
  stubStages?: StubStages;
  /** Ends the run once this stage returns: the stages after it never run, and there's no result. */
  stopAfterStage?: string;
  /**
   * Runs once, in the world, after the workflow ends however it ended: what grading needs that
   * only the world can tell. It gathers and never grades.
   */
  evidence?: (ended: Ended<R>) => Evidence<V> | Promise<Evidence<V>>;
};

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

/** The trial record a `target.ts`'s trials end in, typed from it. */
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

export type TargetSpec<M extends WorkflowModule, P extends ParamsSpec, V = undefined> = {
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
  /** Who isolates a trial, with what, and where it may go; each part closed when absent. */
  sandbox?: {
    /** `"lab"`, the default: the whole trial in the lab's sandbox. `"workflow"`: the workflow's own sandboxes, its network checked after each trial. */
    by?: "lab" | "workflow";
    /** The lab's sandbox, `"srt"` by default; used only with `by: "lab"`. */
    provider?: "srt";
    /**
     * Folders the box reads besides your code, each relative to `target.ts`, such as a sibling
     * checkout; read-only, and hidden in as your code is. Only with `by: "lab"`.
     */
    read?: readonly string[];
    network?: {
      /** Where an agent's own commands may go besides its model. */
      agents?: readonly string[];
      /** Where the workflow's own code may `fetch` unfaked. */
      code?: readonly string[];
      /** Whether agents keep their web search. */
      webSearch?: boolean;
      /** Host unix sockets an agent may connect to: a socket, or a folder of them. */
      sockets?: readonly string[];
    };
  };
  /** Each phase's limit: `setup` 10m, `workflow` 30m, `after` (evidence and cleanup) 10m unless set. */
  limits?: { setup?: Duration; workflow?: Duration; after?: Duration };
};

/**
 * The workflow `defineTarget` makes, which `awf run` loads; opaque to `target.ts`. It carries the
 * types of its record for `defineGrading<typeof trial>`.
 */
export type TargetDefinition<R = unknown, V = unknown> = {
  readonly kind: string;
  readonly meta: { readonly name: string };
  readonly [RECORD]?: { result: R; values: V };
};

const NOT_IN_A_TRIAL = `this is a trial, run by awf-lab: \`awf-lab run\` in the project runs its cases, and sets ${TRIAL_ENV.case} and the rest for each trial`;

/** How a case becomes a run of one workflow, as `target.ts`'s default export. */
export function defineTarget<
  M extends WorkflowModule,
  const P extends ParamsSpec = Record<never, never>,
  V = undefined,
>(spec: TargetSpec<M, P, V>): TargetDefinition<ResultOf<M>, V> {
  const made = describing()
    ? {}
    : defineWorkflow({
        meta: {
          name: trialSettings()?.dataset ? `lab-trial-${trialSettings()?.dataset}` : "lab-trial",
          description: "Runs a workflow on one case of an awf-lab dataset.",
        },
        prepare: () => {
          if (!process.env[TRIAL_ENV.case] || !trialSettings()) throw new Error(NOT_IN_A_TRIAL);
          return null;
        },
        // biome-ignore lint/suspicious/noExplicitAny: the engine's context, typed structurally here.
        run: async (wf: any) =>
          (await runInTrial(spec as unknown as TargetSpec<M, ParamsSpec, unknown>, wf)) as never,
      });
  Object.defineProperty(made, TARGET_SPEC, { value: spec });
  return made as TargetDefinition<ResultOf<M>, V>;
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
  readonly agents: object;
  race(...rest: unknown[]): Promise<unknown>;
  select(...rest: unknown[]): unknown;
};

type InnerWorkflow = {
  meta?: { name?: string; version?: string };
  events?: Record<string, unknown>;
  starts?: readonly string[];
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
      void this.teardown(this.settings.afterMs).then(() => {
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
      await this.teardown(this.settings.afterMs);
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
    await this.teardown(this.settings.afterMs);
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
  spec: TargetSpec<M, ParamsSpec, unknown>,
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
  const setupTimer = run.timer("setup", settings.setupMs);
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
    const evidenceTimer = run.timer("evidence", settings.afterMs);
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

  run.enter("body");
  const body = run.timer("body", settings.workflowMs);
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
      `${file} was loaded before setup, so mocks missed what it took as it loaded: target.ts reaches the workflow only through its lazy workflow import, and imports its types with import type`,
    );
  }
  const event = setup.event;
  const wrongEvent = startProblem(inner, event);
  if (wrongEvent) return refuse("events", wrongEvent);
  const copied = copiedModule(mocks.files, folders.root, folders.scratch);
  if (copied) {
    return refuse(undefined, `mocked ${copied} in your checkout; the workflow loads the copy`);
  }
  let args: unknown = null;
  try {
    args = inner.prepare ? inner.prepare({ argv: setup.argv ?? [], cwd: wf.cwd }) : null;
  } catch (error) {
    return refuse(
      "prepare",
      event
        ? `the workflow's prepare refused a run an event starts, which has no arguments: ${messageOf(error)}`
        : `the workflow's prepare refused the case's argv: ${messageOf(error)}`,
    );
  }

  const reached = {
    stopped: false,
    entered: new Set<string>(),
    values: {} as Record<string, unknown>,
    stubbed: {} as Record<string, unknown>,
  };
  let stubProblem: DatasetFailure | undefined;
  let open: string | undefined;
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
      open = name;
      returned = await wf.stage(name, ...rest.slice(0, -1), work);
    } catch (error) {
      if (stub && !isStop(error)) {
        stubProblem ??= new DatasetFailure(
          "given-refused",
          `${name} refused the value stubStages gave it: ${messageOf(error)}`,
        );
      }
      throw error;
    } finally {
      open = undefined;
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
  let pastTheTrial: DatasetFailure | undefined;
  const labWf = Object.create(wf, {
    stage: { value: stage },
    ...(event
      ? eventRun(wf, event, {
          declared: Object.keys(inner.events ?? {}),
          openStage: () => open,
          past: (failure) => (pastTheTrial ??= failure),
        })
      : {}),
  });

  let ending: { returned: unknown } | { threw: unknown };
  try {
    ending = { returned: await body.race(Promise.resolve().then(() => inner.run(labWf, args))) };
  } catch (error) {
    ending = { threw: error };
  } finally {
    body.clear();
  }
  if (stubProblem) return run.fail(stubProblem, "dataset");
  if (pastTheTrial) return run.fail(pastTheTrial, "dataset");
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

/** The signals a trial's `wf.signal` makes, which only its own waits take. */
const signals = new WeakSet<object>();

/**
 * What an event-started run's context has that the trial's plain run lacks: the run's id as its
 * sender named it, and the start event, which the first wait on it takes. Anything a plain run
 * can't give as an event run would, a later event or a kept-alive agent, errors the trial as the
 * dataset's at once rather than hang to the workflow's limit or fail as the workflow's.
 */
function eventRun(
  wf: EngineContext,
  event: StartEvent,
  run: {
    declared: readonly string[];
    openStage: () => string | undefined;
    past: (failure: DatasetFailure) => void;
  },
): PropertyDescriptorMap {
  const started = {
    id: event.eventId ?? `awf.${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    name: event.name,
    data: event.data,
    from: "operator",
    at: new Date().toISOString(),
  };
  const plain = "a trial is a plain run, which no event reaches after the one that started it";
  const beyond = (
    reason: string,
    remedy = "end the case before it, with stopAfterStage",
  ): never => {
    const failure = new DatasetFailure("events", `${reason}, and ${plain}: ${remedy}`);
    run.past(failure);
    throw failure;
  };
  let taken = false;
  /** The start event, under the first branch a signal of its name has; a wait on any other fails. */
  const take = (what: string, branches: Record<string, unknown>) => {
    const waited = Object.entries(branches).flatMap(([branch, source]) =>
      signals.has(source as object) ? [[branch, (source as { name: string }).name] as const] : [],
    );
    const branch = waited.find(([, name]) => name === started.name)?.[0];
    if (taken || branch === undefined) {
      const [first, name] = waited[0] ?? [];
      return beyond(`${what}'s ${first} waits for ${name}`);
    }
    taken = true;
    return { key: branch, [branch]: started };
  };
  const ours = (branches: unknown) =>
    typeof branches === "object" &&
    branches !== null &&
    Object.values(branches).some((source) => signals.has(source as object));
  const agents = wf.agents as Record<string, unknown> & { open(spec: unknown): unknown };
  return {
    runId: { value: event.runId },
    started: { value: started },
    signal: {
      value: (name: string) => {
        // As the engine refuses a name at the call: only a wait on it is past the trial.
        if (!run.declared.includes(name)) {
          throw new Error(
            `signal ${name}: the workflow declares no such event; its events are ${run.declared.join(", ")}`,
          );
        }
        if (name.endsWith(":ended")) {
          throw new Error(
            `signal ${name}: an agent's end is waited on by naming the agent, { done: ${name.slice(0, -":ended".length)} }, not a signal`,
          );
        }
        const made = Object.freeze({ name, is: (each: { name: string }) => each.name === name });
        signals.add(made);
        return made;
      },
    },
    receive: {
      value: async () => {
        const stage = run.openStage();
        if (stage !== undefined) {
          throw new Error(
            `receive() is refused in stage ${stage}: wait outside it with wf.race(name, …), which is recorded under its name`,
          );
        }
        if (taken)
          return beyond("a receive() after the one that took the start event waits for another");
        taken = true;
        return [started];
      },
    },
    race: {
      value: async (name: string, branches: Record<string, unknown>, ...rest: unknown[]) =>
        ours(branches) ? take(`race ${name}`, branches) : wf.race(name, branches, ...rest),
    },
    select: {
      value: (branches: Record<string, unknown>, ...rest: unknown[]) =>
        ours(branches)
          ? {
              [Symbol.asyncIterator]: () => ({
                next: async () => {
                  const stage = run.openStage();
                  if (stage !== undefined) {
                    throw new Error(`select is in stage ${stage}: a loop's wait is not a stage's`);
                  }
                  return { done: false, value: take("select", branches) };
                },
                return: async () => ({ done: true, value: undefined }),
              }),
            }
          : wf.select(branches, ...rest),
    },
    agents: {
      value: new Proxy(agents, {
        get: (target, key) => {
          if (key === "open") {
            return (spec: { key?: string; keepAlive?: unknown } | undefined) =>
              spec?.keepAlive !== undefined
                ? beyond(
                    `agent ${spec.key} has keepAlive, which only a run that parks takes`,
                    "a trial can't run a workflow whose agents have it",
                  )
                : target.open(spec);
          }
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    },
  };
}

/** What is wrong with the event the case starts the workflow with, or its lack of one. */
function startProblem(inner: InnerWorkflow, event: StartEvent | undefined): string | undefined {
  const workflow = inner.meta?.name || "the workflow";
  if (inner.events === undefined) {
    return event && `setup returned an event, and ${workflow} declares no events: give it argv`;
  }
  if (!event) {
    return `${workflow} starts on events: setup returns event: { runId, name, data }, as awf emit sends one, in place of argv`;
  }
  const own = Object.keys(inner.events).filter((name) => !name.includes(":"));
  if (event.name.includes(":")) return `event ${event.name} is awf's own, and starts no run`;
  if (!own.includes(event.name)) {
    return `${workflow} declares no event ${event.name}; its events are ${own.join(", ")}`;
  }
  if (inner.starts && !inner.starts.includes(event.name)) {
    return `${event.name} starts no run of ${workflow}; its starts are ${inner.starts.join(", ")}`;
  }
  const checked = checkSchema(inner.events[event.name] as TSchema, event.data);
  if (checked.ok) return undefined;
  return `${event.name}'s data does not fit its schema: ${checked.problems.map((each) => `${each.path}: ${each.message}`).join("; ")}`;
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every(isJson);
}

const SETUP_FIELDS = ["argv", "event", "stubStages", "stopAfterStage", "evidence"];
const GONE: Record<string, string> = {
  answer:
    "a case's known good record is its key/good/record.json, which case check grades with no setup",
  observe: "facts are read off the trial record by grading.ts's facts",
  stages: "it is stubStages",
  until: "it is stopAfterStage",
};

/** What is wrong with what `setup` returned, if anything. */
function setupProblem(setup: unknown): string | undefined {
  if (typeof setup !== "object" || setup === null || Array.isArray(setup)) {
    return "setup returned no object: return { argv or event, stubStages?, stopAfterStage?, evidence? }";
  }
  for (const field of Object.keys(setup)) {
    if (SETUP_FIELDS.includes(field)) continue;
    return `setup returned ${field}, which it doesn't take${GONE[field] ? `: ${GONE[field]}` : ""}; it returns ${SETUP_FIELDS.join(", ")}`;
  }
  const { argv, event, evidence, stubStages, stopAfterStage } = setup as Setup<unknown>;
  if (event !== undefined) {
    if (argv !== undefined) {
      return "setup returned argv and event: a run an event starts has no argv, so return one of them";
    }
    const { runId, name, eventId } = (event ?? {}) as Partial<StartEvent>;
    if (typeof event !== "object" || event === null || typeof name !== "string") {
      return "setup's event is { runId, name, data }, as awf emit sends one";
    }
    if (!isJson((event as { data?: unknown }).data)) {
      return "setup's event.data is JSON, as awf emit sends it: objects, arrays, strings, finite numbers, booleans and null";
    }
    if (!isRunId(runId)) {
      return `setup's event.runId, ${JSON.stringify(runId)}, is the run's id as its sender names it: letters, digits, '.', '_', '@' and '-', starting with a letter or digit, up to 128`;
    }
    if (eventId !== undefined && !isEventId(eventId)) {
      return `setup's event.eventId, ${JSON.stringify(eventId)}, is the event's id as its sender names it: lowercase letters, digits, '.', '_', '@' and '-', starting with a letter or digit, up to 128, and not awf.`;
    }
  }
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
