import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { participantRef, RESERVED_PARTICIPANT_KEYS } from "@agentswf/contract/participant";
import type {
  AgentPaneRecord,
  AgentSkillsRecord,
  RunAccounting,
  RunLine,
  RunPanes,
  RunView,
  SandboxRecord,
  SettledDecision,
  SettledOperation,
} from "@agentswf/contract/records";
import {
  TURN_OPERATION_FIELDS,
  TURN_RECORD_VERSION,
  type TurnRecord,
  type WaitTake,
} from "@agentswf/contract/records";
import {
  formatErrors,
  type JsonSchema,
  parseJsonSchema,
  validate,
} from "@agentswf/contract/schema";
import {
  type AbsoluteDeadline,
  type AgentExecution,
  type AgentForkSpec,
  type AgentKey,
  type AgentOpenSpec,
  type AgentRef,
  type AgentRunTextSpec,
  type AnswerOutcome,
  awfEventOf,
  type Branches,
  type CallerForkSpec,
  type CallerRef,
  DeadlineExceededError,
  type Duration,
  durationMilliseconds,
  type EmitOutcome,
  type ForkRuntime,
  type HarnessAllowance,
  type HarnessKind,
  isEventWorkflow,
  isJsonValue,
  type JsonObject,
  type JsonValue,
  type MessageAccess,
  type Next,
  nameProblem,
  type PaneLayout,
  type PaneSpec,
  type ParticipantDirectory,
  type ParticipantRef,
  type ParticipantSpec,
  placementOf,
  positiveDurationMilliseconds,
  type RaceBranches,
  type RuntimeSelection,
  type Schedule,
  type Scheduled,
  type SkillSource,
  type StageOptions,
  type StageSummary,
  type Timer,
  type WaitOptions,
  type When,
  type WorkflowContext,
  type WorkflowEvent,
  type WorkflowMeta,
} from "@agentswf/contract/workflow";
import {
  type AgentSkills,
  ForkLimitError,
  findHarness,
  HARNESS_NAMES,
  type Harness,
  type HarnessHomes,
  OPERATOR_HOMES,
  skillsLayout,
  withinForkLimit,
} from "@agentswf/harness";
import type {
  AgentRunHost,
  AgentRuntimeConfig,
  HarnessActivation,
  HarnessSession,
  NativeFork,
} from "@agentswf/harness/adapter";
import { PUBLISHED_PRICES } from "./accounting/prices";
import { summarizeRun } from "./accounting/summary";
import { buildAgentBundle, installAgentLauncher, installSandboxedDoor } from "./agent-launcher";
import {
  type ResultChannel,
  type ResultControlPlane,
  startResultControlPlane,
} from "./control-plane";
import type { CoordinatorPort } from "./coordinator-port";
import { dueAt, timetableProblem } from "./cron";
import {
  assertDeadline,
  boundedDeadline,
  CLEANUP_GRACE_MILLISECONDS,
  harnessDeadline,
  runUntilStopped,
  scheduleAt,
  WorkflowCancelledError,
  waitForDeadline,
} from "./deadlines";
import { RunDecisions } from "./decisions/directory";
import type { DecisionInstallation } from "./decisions/seam";
import { parseWhen } from "./duration";
import { emitEvent } from "./emit";
import { messageOf } from "./errors";
import { knownPlacement, resolveExecution, storedPlacement, withKnownEffort } from "./execution";
import { ExecutionScope, runParallel, scopes } from "./execution-scope";
import {
  asTimeoutHandler,
  checkedKeepAlive,
  DEFAULT_WINDOW_MS,
  type KeepAlive,
} from "./keep-alive";
import {
  FORK_TIMEOUT_MS,
  isStartedTurn,
  LogicalAgent,
  type LogicalAgentTurns,
  type RecordTurn,
  type TakeFork,
} from "./logical-agent";
import { canAwaitReply } from "./messaging/limits";
import type { HolderRequest } from "./messaging/messaging";
import { type AgentView, Messaging } from "./messaging/messaging";
import type { Scope as MessagingScope } from "./messaging/routes";
import type { LivenessPolicy } from "./operation-liveness";
import { type EarlierOps, OpIds } from "./ops";
import { besideOf, checkPaneOptions, type PaneAsked, paneAsked, storedPane } from "./pane-layout";
import { ParticipantAnswers } from "./participant-answers";
import { createResultSlotRegistry, type ResultSlotRegistry } from "./result-slots";
import { RunEventLog } from "./run-event-log";
import { type RunLines, readRunLines } from "./run-lines";
import { repeatTake, timetableKey } from "./run-policy/repeats";
import { branchOf, type RestoredTurn, unfenced, type WaitState } from "./run-policy/waits";
import {
  type AgentProgress,
  type GroupProgress,
  type MessageProgress,
  RunProgress,
} from "./run-progress";
import {
  type AccountedAgent,
  type AgentLedger,
  createRunLedger,
  type RunLedger,
} from "./run-usage";
import { endLogLine, readAttempts, readEvents, workDir } from "./runs";
import { type CredentialLocks, placeCarried, seedHome } from "./sandbox-homes";
import {
  RUN_SANDBOX_ONLY,
  RunSandboxes,
  type RunSandboxOptions,
  type SeatedAgent,
} from "./sandboxes";
import { SessionLines, type SessionPlace } from "./session-lines";
import { placeSkills, RunSkills, readSkillSources } from "./skills/run-skills";
import { branchValue, isSignal, presented, signalOf, source, takeOf } from "./sources";
import { keepSpend, settleEarlier } from "./spend";
import { StageLedger, type StageProgress } from "./stage-ledger";
import { FromStageUnreached } from "./stopped";
import { repeating, type TimedSource, timedOf, timeRead } from "./timed-sources";
import { inToolHandler, refusedInTool, ToolCalls } from "./tools";
import { type AnsweredLine, RunParked, RunWaits, type TurnEnd } from "./waits";
import type { EventWorkflow } from "./workflow-loader";

export { WorkflowCancelledError } from "./deadlines";

/** What the runner needs of a workflow: its meta and its run. */
export type RunnableWorkflow<Args extends JsonValue, Result extends JsonValue> = {
  readonly meta: WorkflowMeta;
  run(context: WorkflowContext, args: Args): Promise<Result>;
};

export type RunWorkflowOptions = {
  /** Internal timing policy; workflow authors use the operation deadline. */
  livenessPolicy?: LivenessPolicy;
  /** A `keepAlive` that gives no `window`; absent, an hour. A test's is short. */
  defaultWindowMs?: number;
  /** How often a wait looks with no nudge; absent, each second. A test's is short. */
  waitPollMs?: number;
  /** The run's time, which its timers and `wf.now()` read; absent, the clock's. A test's is virtual. */
  now?: () => number;
  /** Where the control plane's socket directory is made; `/tmp` unless a test watches its own. */
  socketRoot?: string;
  runRoot: string;
  /** The run this is an attempt of, whose folder the operator claimed under `runRoot`. */
  run: {
    dir: string;
    id: string;
    /** The attempt's writer on `run.jsonl`, which its claim made; its `attempt` is this attempt. */
    lines: RunLines;
    /** What the claim's listing of `ops/` found: each key's last `n`, numbered on from. */
    ops: EarlierOps;
    /** How the attempt is named to a person: its Herdr workspace's label. */
    label?: string;
    /** `--from-stage`: the stage this attempt starts at, reusing those before it. */
    fromStage?: string;
    /** `--values`: the values of stages before `fromStage` that have no record to reuse. */
    values?: ReadonlyMap<string, JsonValue>;
    /** The schedule that started the run, as its record has it; absent for any other run. */
    scheduled?: Scheduled;
    /** `--workspace` and `--keep-panes`, as the run's record keeps them for every attempt. */
    panes?: RunPanes;
    /** A run of a workflow with `events`. */
    events?: true;
    /** With `events`: runs `work` holding the run's lock, as every sender appends to `in.jsonl`. */
    locked?<T>(work: () => Promise<T>): Promise<T>;
    /**
     * With `events`: false when the attempt before this one has no ending, its process gone with its
     * agents perhaps still running: its sessions aren't reopened until they are stopped (Q17).
     */
    resumeSessions?: boolean;
    /** With `events`: calls `nudge` whenever awf tells the run it has a new event. */
    listenNudges?(nudge: () => void): void;
    /**
     * Writes the attempt's `parked` ending, which the run's wait calls holding the run's lock: an
     * event run's, or a test's. Absent, the run never parks and waits in its process.
     */
    park?(wait: { label?: string; until?: string }): Promise<void>;
    /** With `park`: the wait stays live to `until` for an agent's window instead. A test's hook. */
    live?(until: number): Promise<void>;
    /** With `park`: moves a virtual clock to the timer due at `until` rather than parking. A test's hook. */
    skip?(until: number): Promise<boolean>;
  };
  runtime: AgentRuntimeConfig;
  /** The run's deadline; absent, it has none, and only deadlines the workflow sets bound it. */
  deadline?: AbsoluteDeadline;
  cwd?: string;
  onLog?: (message: string, fields?: JsonObject) => void;
  /** The operator hands the session back once close() has released it. */
  onCallerStopped?: (reason: string) => Promise<void>;
  signal?: AbortSignal;
  /** The sandbox providers agents may run in; without them, a sandboxed agent is refused. */
  sandboxes?: RunSandboxOptions;
  /** Where public skills are fetched to, shared by runs; `$XDG_CACHE_HOME/awf/skills` by default. */
  skillCache?: string;
  /** The decision models workflows may ask; without them, `decisions.decide` is refused. */
  decisions?: DecisionInstallation;
  /** How `wf.allowance` reads a harness's plan; without it, every harness reads `none`. */
  allowance?: (harness: Harness) => Promise<HarnessAllowance>;
  /**
   * Where an agent may `--await-reply`: the engine's list by harness and placement unless given. A
   * workflow's test allows it everywhere, as the fake harness can.
   */
  awaitReply?: (execution: AgentExecution, confirmsDelivery: boolean) => boolean;
  /**
   * Whatever answers for the run's outside participants, each told everything: `awf run`'s prompt,
   * the socket `awf reply` and `awf send` reach, or a test's scripts. Unsupported outside the engine.
   * @internal
   */
  coordinators?: readonly CoordinatorPort[];
  /**
   * Sends `wf.emit`'s event through the one way in; absent, `emitEvent` on this machine. A
   * test records them instead.
   */
  emit?: Emitter;
};

/** Sends an event from a run to its target. */
export type Emitter = (
  target: EventWorkflow,
  event: { run: string; name: string; data: JsonValue; id?: string },
  from: string,
) => Promise<EmitOutcome>;

const machineEmitter: Emitter = async (target, event, from) =>
  (await emitEvent(target, event, { from, home: homedir(), environment: process.env })).outcome;

/** What a run is known by once it has ended, whether or not it succeeded. */
export type SettledRun = {
  runId: string;
  /** The stages entered, in order, each run or reused; absent when none was. */
  stages?: StageSummary[];
  /** The stage a run that didn't complete ended in; absent between stages. */
  endedIn?: string;
  /** Every operation's record, completed with the spend read when the run ended. */
  usage: SettledOperation[];
  /** ISO times the run started and its own work, cleanup included, ended. */
  startedAt: string;
  finishedAt: string;
  /**
   * Derived from `usage` and the two times, which are what a record keeps; `summarizeRun` prices
   * them again with another table.
   */
  accounting: RunAccounting;
  /** Each sandbox the run opened, with its agents; absent when it opened none. */
  sandboxes?: SandboxRecord[];
  /** Each agent's skills; absent when no agent opened. */
  skills?: AgentSkillsRecord[];
  /** Where each TUI agent's pane went; absent when the run placed none. */
  panes?: AgentPaneRecord[];
  /** Every decision the run asked, in the order asked; absent when it asked none. */
  decisions?: SettledDecision[];
};

export type WorkflowRunResult<Result extends JsonValue> = SettledRun & { value: Result };

/**
 * A run that failed after its host opened, carrying what it spent. `cause` is the run's own error:
 * the body's, or an `AggregateError` with the cleanup's.
 */
export class WorkflowRunError extends Error implements SettledRun {
  readonly runId: string;
  readonly stages?: StageSummary[];
  readonly endedIn?: string;
  readonly usage: SettledOperation[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly accounting: RunAccounting;
  readonly sandboxes?: SandboxRecord[];
  readonly skills?: AgentSkillsRecord[];
  readonly panes?: AgentPaneRecord[];
  readonly decisions?: SettledDecision[];

  constructor(cause: unknown, run: SettledRun) {
    super(messageOf(cause), { cause });
    this.name = "WorkflowRunError";
    this.runId = run.runId;
    if (run.stages) this.stages = run.stages;
    if (run.endedIn !== undefined) this.endedIn = run.endedIn;
    this.usage = run.usage;
    this.startedAt = run.startedAt;
    this.finishedAt = run.finishedAt;
    this.accounting = run.accounting;
    if (run.sandboxes) this.sandboxes = run.sandboxes;
    if (run.skills) this.skills = run.skills;
    if (run.panes) this.panes = run.panes;
    if (run.decisions) this.decisions = run.decisions;
  }
}

export type WorkflowRunHandle<Result extends JsonValue> = {
  runId: string;
  result: Promise<WorkflowRunResult<Result>>;
  inspect(): WorkflowRunSnapshot;
  stop(reason?: unknown): Promise<void>;
};

export type WorkflowRunSnapshot = {
  state: "starting" | "running" | "closing" | "closed";
  /** Labelled `parallel` calls, in the order they began. */
  groups: readonly GroupProgress[];
  /** The workflow stages this attempt entered, in order. */
  stages: readonly StageProgress[];
  /** Stages an earlier attempt recorded that this one hasn't entered yet. */
  upcoming: readonly string[];
  /** Messages admitted this attempt, in order. */
  messages: readonly MessageProgress[];
  agents: readonly (Partial<AgentProgress> & {
    key: AgentKey;
    /** Messages held for it and not yet shown; absent when none are. */
    queued?: number;
    /** Idle with `keepAlive`, the end of its window: the run stays live to it. */
    liveUntil?: number;
    execution: AgentExecution;
    state:
      | "starting"
      | "idle"
      | "working"
      | "blocked"
      | "dormant"
      | "quarantined"
      | "missing"
      | "unknown";
    observedAt: number;
    detail?: string;
  })[];
};

type AgentEntry = {
  identity: AgentIdentity;
  state: Promise<LogicalAgent>;
  /**
   * Closed with the agent: its socket is its authority, so it must not outlive it.
   * `undefined` when the channel never opened; the agent state carries the reason.
   */
  channel: Promise<ResultChannel | undefined>;
  /** Why `close()` ended it; its key is not opened again. */
  stopped?: string;
  stopping?: Promise<boolean>;
  stopComplete?: boolean;
  releasedAt?: number;
  /** As the open last gave it: a reopen that gives one replaces it. */
  keepAlive?: KeepAlive;
  /** How it was opened, or found for the calling session, which its forks reuse. */
  opening?: {
    sessions: AgentSessions;
    accounted: AccountedAgent;
    /** Its skills as placed for its harness; absent when it has the operator's. */
    skills: Promise<PlacedSkills | undefined>;
  };
};

type AgentIdentity = {
  execution: AgentExecution;
  cwd: string;
  /** As the agent was first opened with it: a ref, an inline spec, or absent. */
  sandbox?: unknown;
  /** Its skills' sources, checked; absent when it has the operator's. */
  skills?: SkillSource[];
  instructions?: string;
  /** The agent it was forked from, and the spec it was forked with. */
  forkedFrom?: { parent: AgentKey; spec: CallerForkSpec };
  /** As written; a reopen compares it so, never where the pane ended up. */
  pane?: PaneSpec;
  /** What its host is asked for its pane: it, with the operator's flags applied. */
  asked?: PaneAsked;
};

/** Added to the agents' cleanup for each pane still open: a host closes its panes one at a time. */
const PANE_CLOSE_MILLISECONDS = 1_000;
/** What a fork of the session the run was started from names as its parent. */
const CALLING = "the calling session";

export async function runWorkflow<Args extends JsonValue, Result extends JsonValue>(
  definition: RunnableWorkflow<Args, Result>,
  args: Args,
  options: RunWorkflowOptions,
): Promise<WorkflowRunResult<Result>> {
  return (await startWorkflow(definition, args, options)).result;
}

/**
 * Opens the run and starts the workflow's body. It throws only when the run never started: it was
 * cancelled, or its records, host or sandbox did not open; from the body on, every failure is the
 * handle's `result`'s.
 */
export async function startWorkflow<Args extends JsonValue, Result extends JsonValue>(
  definition: RunnableWorkflow<Args, Result>,
  args: Args,
  options: RunWorkflowOptions,
): Promise<WorkflowRunHandle<Result>> {
  // Cancellation wins when the deadline has passed too, as runUntilStopped has it.
  if (options.signal?.aborted) throw new WorkflowCancelledError(options.signal.reason);
  assertDeadline(options.deadline);
  // Before anything opens, so a refusal leaves nothing to close.
  const withEvents = isEventWorkflow(definition);
  const locked = options.run.locked ?? (<T>(work: () => Promise<T>) => work());
  if (withEvents && options.run.values)
    throw new Error(
      "a run of a workflow with events takes no --values: before --from-stage, a stage with no record runs",
    );
  const { dir: runDir, id: runId } = options.run;
  const { attempt } = options.run.lines;
  const cwd = options.cwd ?? process.cwd();
  // Before anything opens: a line this awf can't read refuses the attempt.
  const { lines: written, view: recorded } = await readRunLines(runDir);
  // The version each earlier attempt ran, which a line it wrote is reused under.
  const earlier = await readAttempts({ dir: runDir });
  // While no agent of this attempt can resume a session an earlier one's spend is still in.
  await settleEarlier(runDir, {
    attempt,
    attempts: earlier,
    lines: written,
    accounting: options.runtime.host.accounting,
    now: Date.now(),
    ...(options.signal ? { signal: options.signal } : {}),
  }).then(
    ({ failed }) => {
      for (const each of failed) options.onLog?.(`awf: spend.json not written for ${each}`);
    },
    (error: unknown) =>
      options.onLog?.(`awf: earlier attempts' spend was not settled: ${messageOf(error)}`),
  );
  const startedAt = Date.now();
  const versions = new Map(
    earlier.flatMap(({ attempt: n, workflowVersion }) =>
      workflowVersion === undefined ? [] : [[n, workflowVersion] as const],
    ),
  );
  // The log is observation: one that cannot be written says so as it is, and fails nothing.
  await endLogLine(runDir).catch(() => undefined);
  const slots = createResultSlotRegistry({
    runDir,
    ...(options.livenessPolicy
      ? {
          waitMinimumMs: options.livenessPolicy.quietMs,
          waitDefaultMs: Math.max(1, options.livenessPolicy.quietMs * 4),
        }
      : {}),
  });
  const control = await startResultControlPlane({
    slots,
    ...(options.socketRoot ? { socketRoot: options.socketRoot } : {}),
  });
  let host: AgentRunHost;
  const openingHost = Promise.resolve().then(() =>
    options.runtime.host.openRun({
      runId,
      ...(options.run.label === undefined ? {} : { label: options.run.label }),
      cwd,
      deadline: harnessDeadline(options.deadline),
    }),
  );
  try {
    host = await runUntilStopped(() => openingHost, options.signal, options.deadline);
  } catch (error) {
    void openingHost
      .then((lateHost) => lateHost.close("run ended before host acquisition"))
      .catch(() => undefined);
    await control.close();
    throw error;
  }
  // A failed write is said on stderr only: as a warning, it would be written to the log again.
  const events = new RunEventLog({
    runDir,
    attempt,
    failed: (message) => options.onLog?.(message),
  });
  const say =
    (kind: "log" | "warning") =>
    (text: string, fields?: JsonObject, stage = scopes.getStore()?.stage): void => {
      options.onLog?.(text, fields);
      events.event({
        kind,
        text,
        ...(fields === undefined ? {} : { fields }),
        ...(stage === undefined ? {} : { stage }),
      });
    };
  const warn = say("warning");
  const sessionLines = new SessionLines({ lines: options.run.lines, failed: (text) => warn(text) });
  const ledger = createRunLedger({ accounting: options.runtime.host.accounting, startedAt });
  const recordTurn: RecordTurn = (outcome, kind) => {
    const turn: TurnRecord = {
      version: TURN_RECORD_VERSION,
      attempt,
      kind,
      outcome: outcome.kind,
      callPath: outcome.usage.callPath,
      ...pick(outcome.usage, TURN_OPERATION_FIELDS),
    };
    events.turn(turn);
  };
  const stages = new StageLedger({
    lines: options.run.lines,
    run: recorded,
    versions,
    ...(options.run.fromStage === undefined ? {} : { fromStage: options.run.fromStage }),
    ...(options.run.values === undefined ? {} : { values: options.run.values }),
    ...(definition.meta.version === undefined ? {} : { workflowVersion: definition.meta.version }),
    ...(withEvents ? { byContent: true } : {}),
    event: (body, at) => events.event(body, at),
  });
  const progress = new RunProgress();
  // Shared by sandboxed agents' homes and a host agent's own: they may copy one credential.
  const locks: CredentialLocks = new Map();
  const environment = options.sandboxes?.environment ?? process.env;
  const sandboxes = new RunSandboxes({
    ...(options.sandboxes ? { sandboxes: options.sandboxes } : {}),
    locks,
    runRoot: options.runRoot,
    cwd,
    deadline: options.deadline,
    log: (message) => warn(message),
    opened: (record) => events.event({ kind: "sandbox-opened", ...record }),
  });
  if (sandboxes.hasRunSandbox) {
    try {
      await runUntilStopped(() => sandboxes.openRunSandbox(), options.signal, options.deadline);
    } catch (error) {
      await sandboxes.close().catch(() => undefined);
      await host.close("the run's sandbox did not open").catch(() => undefined);
      await control.close();
      if (error instanceof WorkflowCancelledError || error instanceof DeadlineExceededError) {
        throw error;
      }
      throw new Error(`the run's sandbox did not open: ${messageOf(error)}`);
    }
  }
  const ops = new OpIds(runDir, options.run.lines.attempt, options.run.ops);
  const decisions = new RunDecisions({
    ...(options.decisions ? { installation: options.decisions } : {}),
    runDir,
    ops,
    event: (body) => events.event(body),
  });
  const skills = new RunSkills({
    runDir,
    ...(options.skillCache === undefined ? {} : { cacheRoot: options.skillCache }),
    environment,
  });
  const fatal = Promise.withResolvers<never>();
  void fatal.promise.catch(() => undefined);
  const now = options.now ?? Date.now;
  // An event run's agents reopen on the sessions its earlier attempts recorded.
  const keptSessions =
    withEvents && options.run.resumeSessions !== false
      ? keptSessionsOf(recorded.sessions)
      : undefined;
  // Every run's timers are its own lines; a run of a workflow with events takes its events with them.
  // A plain run without `park` waits for its timers in its process.
  const { park } = options.run;
  /** Each agent's window end as last written, so a wait that stays live writes it once. */
  const warm = new Map<AgentKey, number>();
  const waits = new RunWaits({
    runDir,
    lines: options.run.lines,
    locked,
    now,
    ...(options.waitPollMs === undefined ? {} : { pollMs: options.waitPollMs }),
    ...(park
      ? {
          parking: {
            idle: () => owner.idle(),
            timeout: (signal) => owner.timeout(signal),
            liveUntil: () => owner.liveUntil(),
            closeWindows: () => owner.closeWindows(),
            park: async (wait) => {
              // No wake carries `--from-stage`: parked short of it, the redo would be lost unsaid.
              const unreached = stages.fromStageUnreached;
              if (unreached === undefined) return park(wait);
              const stop = new FromStageUnreached(unreached, stages.recorded);
              fatal.reject(stop);
              throw stop;
            },
            live: async (until) => {
              for (const key of owner.agentKeys()) {
                const end = owner.liveUntilOf(key);
                if (end === undefined || warm.get(key) === end) continue;
                warm.set(key, end);
                events.event({
                  kind: "agent-warm",
                  agent: key,
                  until: new Date(end).toISOString(),
                });
              }
              await options.run.live?.(until);
            },
            ...(options.run.skip ? { skip: options.run.skip } : {}),
          },
        }
      : {}),
  });
  await waits.open();
  const eventWaits = withEvents ? waits : undefined;
  if (eventWaits) options.run.listenNudges?.(() => eventWaits.nudge());
  // A turn an earlier attempt started whose end no wait took is its agent's turn again (the claim
  // ended any a crash left running).
  const restoredTurns = eventWaits?.restored;
  // The waits' parking asks the owner, made after it: by then it is.
  const owner: WorkflowOwner = new WorkflowOwner({
    ...(eventWaits ? { eventWaits } : {}),
    ...(options.run.scheduled ? { scheduled: options.run.scheduled } : {}),
    waits,
    ...(keptSessions ? { keptSessions } : {}),
    sessionLines,
    ...(restoredTurns ? { restoredTurns } : {}),
    failRun: (error) => fatal.reject(error),
    decisions,
    ops,
    ...(options.allowance ? { allowance: options.allowance } : {}),
    sandboxes,
    skills,
    runDir,
    ...(options.sandboxes ? { skillsDir: options.sandboxes.skillsDir } : {}),
    locks,
    environment,
    ...(options.sandboxes?.homes ? { homes: options.sandboxes.homes } : {}),
    progress,
    recordTurn,
    stages,
    runId,
    attempt,
    cwd,
    now,
    deadline: options.deadline,
    runtime: options.runtime,
    host,
    slots,
    control,
    ledger,
    onLog: warn,
    log: say("log"),
    events,
    onCallerStopped: options.onCallerStopped,
    livenessPolicy: options.livenessPolicy,
    ...(options.defaultWindowMs === undefined ? {} : { defaultWindowMs: options.defaultWindowMs }),
    awaitReply: options.awaitReply ?? ((execution, confirms) => canAwaitReply(execution, confirms)),
    coordinators: options.coordinators ?? [],
    emit: options.emit ?? machineEmitter,
    workflow: definition.meta.name,
    declared: new Set(withEvents ? Object.keys(definition.events) : []),
    ...(options.run.panes ? { panes: options.run.panes } : {}),
  });
  if (eventWaits)
    await owner
      .copyMissingAnswers()
      .catch((error: unknown) =>
        warn(`awf: answers missing from awf inbox were not looked for: ${messageOf(error)}`),
      );
  const stopped = new AbortController();
  // Aborted by a second stop: the first, whether it ended the body or came after, lets the read of
  // what was spent run to its grace.
  const reading = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, stopped.signal])
    : stopped.signal;
  const result = (async (): Promise<WorkflowRunResult<Result>> => {
    let value: Result | undefined;
    let failure: unknown;
    let failed = false;
    try {
      value = await runUntilStopped(
        () =>
          Promise.race([
            // Its value waits for the message operations its routes outside any stage opened.
            definition.run(owner.context, args).then(async (returned) => {
              await owner.settleMessages();
              return returned;
            }),
            fatal.promise,
            // A park ends the body, even code that caught it.
            waits.whenParked,
          ]),
        signal,
        options.deadline,
      );
      if (!isJsonValue(value)) throw new Error("workflow result must contain only JSON values");
      const caught = stages.caught();
      if (caught) throw caught;
      if (stages.fromStageUnreached !== undefined) {
        throw new FromStageUnreached(stages.fromStageUnreached, stages.recorded);
      }
    } catch (error) {
      failed = true;
      failure = error;
      // A turn ends at the run's deadline too, and a workflow that stops on that may do so before
      // the run's own timer fires: the deadline still ended it.
      const { deadline } = options;
      const passed = deadline !== undefined && Date.now() >= deadline.unixMilliseconds;
      if (passed && !signal.aborted && stages.isOwnStop(error))
        failure = new DeadlineExceededError(deadline);
    }
    if (eventWaits && !eventWaits.parked)
      await owner.endStartedTurns(failed ? "the workflow failed" : "the workflow returned");
    // Once `parked` is written, the attempt is parked, whatever the code did after.
    if (waits.parked) {
      failed = true;
      failure = waits.parked;
    }
    const ending = stages.settle(
      failed ? failure : undefined,
      signal.aborted || failure instanceof DeadlineExceededError,
    );
    if (ending !== undefined) {
      failed = true;
      failure = ending;
    }
    // What the body left running enters no stage; one left open is failed once its turns settle.
    stages.seal(failed ? messageOf(failure) : "the workflow returned before the stage ended");

    if (!failed) await ledger.letFinish(options.deadline, signal);
    const cleanupErrors: unknown[] = [];
    try {
      cleanupErrors.push(...(await owner.close()));
    } catch (error) {
      cleanupErrors.push(error);
    }
    const controlCleanupDeadline = {
      unixMilliseconds: Date.now() + CLEANUP_GRACE_MILLISECONDS,
    };
    try {
      await waitForDeadline(control.close(), controlCleanupDeadline);
    } catch (error) {
      cleanupErrors.push(
        error instanceof DeadlineExceededError
          ? new Error(
              `control-plane cleanup exceeded ${CLEANUP_GRACE_MILLISECONDS}ms shutdown grace`,
            )
          : error,
      );
    }

    // Before the wait for session files, which is bookkeeping rather than the run's own time.
    const finishedAt = new Date().toISOString();
    // A session that moved as its agent closed is recorded before the attempt ends.
    owner.recordSessions();
    await sessionLines.flushed();
    await stages
      .close()
      .catch((error) => warn(`awf: a stage's line was not written: ${messageOf(error)}`));
    await events.close();
    const usage = await ledger.settle(reading.signal);
    // What a stop or the read's deadline left unread is the next attempt's to read again.
    const reader = options.runtime.host.accounting;
    const failedSpend = await keepSpend(runDir, attempt, usage, {
      reads: (execution) => reader !== undefined && (reader.canRead?.(execution) ?? true),
    }).catch((error: unknown) => [messageOf(error)]);
    for (const each of failedSpend) options.onLog?.(`awf: spend.json not written for ${each}`);
    const times = { startedAt: new Date(startedAt).toISOString(), finishedAt };
    const opened = sandboxes.records();
    const given = skills.records();
    const placed = owner.panes();
    const asked = decisions.records();
    const endedIn = failed ? stages.endedIn(failure) : undefined;
    const settled: SettledRun = {
      runId,
      ...(endedIn === undefined ? {} : { endedIn }),
      ...(stages.summaries.length > 0 ? { stages: stages.summaries } : {}),
      usage,
      ...times,
      accounting: summarizeRun(usage, PUBLISHED_PRICES, times, asked, stages.summaries),
      ...(opened.length > 0 ? { sandboxes: opened } : {}),
      ...(given.length > 0 ? { skills: given } : {}),
      ...(placed.length > 0 ? { panes: placed } : {}),
      ...(asked.length > 0 ? { decisions: asked } : {}),
    };
    if (failed) {
      throw new WorkflowRunError(
        cleanupErrors.length > 0
          ? new AggregateError([failure, ...cleanupErrors], "workflow and cleanup failed")
          : failure,
        settled,
      );
    }
    if (cleanupErrors.length > 0) {
      throw new WorkflowRunError(
        new AggregateError(cleanupErrors, "workflow cleanup failed"),
        settled,
      );
    }
    return { ...settled, value: value as Result };
  })();

  return {
    runId,
    result,
    inspect: () => {
      const { state, agents } = structuredClone(host.inspect());
      const known = progress.snapshot();
      return {
        state,
        groups: known.groups,
        ...stages.progress(),
        messages: known.messages,
        agents: agents.map((agent) => {
          const queued = owner.held(agent.key);
          const liveUntil = owner.liveUntilOf(agent.key);
          return {
            ...known.agents.get(agent.key),
            ...agent,
            ...(queued > 0 ? { queued } : {}),
            ...(liveUntil === undefined ? {} : { liveUntil }),
          };
        }),
      };
    },
    async stop(reason) {
      const again = signal.aborted;
      stopped.abort(reason);
      if (again) reading.abort();
      try {
        await result;
      } catch (error) {
        const cause = error instanceof WorkflowRunError ? error.cause : error;
        if (!(cause instanceof WorkflowCancelledError)) throw error;
      }
    },
  };
}

/**
 * An agent's sessions, as its launcher reports them and as its harness session knows them, and its
 * forks', whose copied context may reach its launcher with a fork's own session (ADR 0009).
 */
type AgentSessions = {
  launcher: Set<string>;
  harness?: HarnessSession;
  forks: AgentSessions[];
  /** A fork's parent's, whose session the fork's copied context can name (pi keeps its id). */
  parent?: AgentSessions;
};

/**
 * What the agent reported or its harness saw, less any session one of its forks runs, and less
 * any its parent has: a fork answering under its parent's id is its parent's session, not its own.
 */
function reportedSessions(sessions: AgentSessions): string[] {
  const own = sessions.harness?.sessions?.() ?? [];
  const others = new Set(forkSessions(sessions));
  for (let parent = sessions.parent; parent; parent = parent.parent) {
    for (const id of [...parent.launcher, ...(parent.harness?.sessions?.() ?? [])]) {
      // What its own harness saw is its own, even reported through its parent's channel.
      if (!own.includes(id)) others.add(id);
    }
  }
  return [...new Set([...sessions.launcher, ...own])].filter((id) => !others.has(id));
}

function forkSessions(sessions: AgentSessions): string[] {
  return sessions.forks.flatMap((fork) => [
    ...(fork.harness?.sessions?.() ?? []),
    ...forkSessions(fork),
  ]);
}

type PlacedSkills = { given: AgentSkills; writeBack?: () => Promise<void> };

/** What both ways of opening an agent share. */
type AgentOpening = {
  spec: AgentOpenSpec;
  execution: AgentExecution;
  deadline: AbsoluteDeadline | undefined;
  sessions: AgentSessions;
  ledger: AgentLedger;
  /** Its skills' sources, resolved when it opens; absent when it has the operator's. */
  skills?: SkillSource[];
  /** The host's activation for the agent, working in `cwd`, inside its seat's occupant if sandboxed. */
  activation(
    cwd: string,
    seated?: Pick<SeatedAgent, "occupant" | "webSearch">,
    skills?: AgentSkills,
    /** Its harness home: a sandbox's, or its own on the host. */
    home?: string,
  ): HarnessActivation;
  /**
   * A fork whose parent has a harness home of its own: the parent's session, copied into `copy` by
   * `forked`, is placed in this agent's home before it is admitted, in the parent's sandbox.
   */
  carried?: { parent: AgentKey; forked: Promise<unknown>; copy: string };
  /**
   * Settles before the host places the pane: once a `beside` target has opened, with why the
   * layout can't be used where the engine knows already.
   */
  layoutFallback?: Promise<string | undefined>;
};

class WorkflowOwner {
  readonly #cleanupFailures: Error[] = [];
  /** The operator asked this attempt to park: no agent's window holds it live. */
  #windowsClosed = false;
  readonly context: WorkflowContext;
  readonly #agents = new Map<string, AgentEntry>();
  /** The skills each agent's harness was given, as placed: what its session lines record. */
  readonly #givenSkills = new Map<string, AgentSkills>();
  /** Each agent once it has opened, by key: what messaging asks about, and what a ref must be. */
  readonly #logical = new Map<string, LogicalAgent>();
  readonly #messaging: Messaging;
  readonly #tools: ToolCalls<ExecutionScope>;
  /** A stage's execution scope, by its messaging scope: what owns the operations its routes open. */
  readonly #stageScopes = new Map<MessagingScope, ExecutionScope>();
  /** Message operations routes outside any stage opened, which the attempt owns. */
  readonly #attemptOwned = new Set<Promise<unknown>>();
  /** Resolves on any change to messaging, for a drain waiting on it. */
  #messagingChange = Promise.withResolvers<void>();
  readonly #inFlight = new Set<Promise<unknown>>();
  #closed = false;
  #closing: Promise<unknown[]> | undefined;
  /** The bundled `wfa`'s source, built once, at the first sandboxed agent. */
  #bundle: Promise<string> | undefined;
  /** The calling session, once the workflow has asked for it (ADR 0010). */
  #caller: { key: string; state: Promise<LogicalAgent> } | undefined;
  /** Stops a fork of the session the run was started from, whose process is not an agent's. */
  readonly #closingRun = new AbortController();
  /** Outside participants the workflow connected, by key: the refs a route's ends must be. */
  readonly #outsideRefs = new Map<string, ParticipantRef>();

  constructor(
    private readonly options: {
      sandboxes: RunSandboxes;
      skills: RunSkills;
      failRun(error: Error): void;
      runDir: string;
      /** Where host agents' skills go; absent, the run's `work/agents`. */
      skillsDir?: string;
      livenessPolicy?: LivenessPolicy;
      defaultWindowMs?: number;
      locks: CredentialLocks;
      environment: Readonly<Record<string, string | undefined>>;
      homes?: HarnessHomes;
      decisions: RunDecisions;
      ops: OpIds;
      allowance?: (harness: Harness) => Promise<HarnessAllowance>;
      stages: StageLedger;
      runId: string;
      attempt: number;
      cwd: string;
      deadline: AbsoluteDeadline | undefined;
      runtime: AgentRuntimeConfig;
      host: AgentRunHost;
      slots: ResultSlotRegistry;
      control: ResultControlPlane;
      ledger: RunLedger;
      progress: RunProgress;
      recordTurn: RecordTurn;
      /** Engine warnings, written to the event log as well, under `stage` or the scope's. */
      onLog?: Warn;
      /** The workflow's own log lines. */
      log(message: string, fields?: JsonObject): void;
      events: RunEventLog;
      onCallerStopped?: RunWorkflowOptions["onCallerStopped"];
      awaitReply: NonNullable<RunWorkflowOptions["awaitReply"]>;
      coordinators: readonly CoordinatorPort[];
      /** A run of a workflow with `events`: its waits, which take its events. */
      eventWaits?: RunWaits;
      /** The run's time. */
      now: () => number;
      /** Its timers and waits, every run's. */
      waits: RunWaits;
      /** With `eventWaits`: each agent's latest session in earlier attempts, which it reopens on. */
      keptSessions?: ReadonlyMap<string, NativeFork>;
      /** Where each session an agent is seen with is recorded, as it is. */
      sessionLines: SessionLines;
      /** With `eventWaits`: each agent's turn an earlier attempt started whose end no wait took. */
      restoredTurns?: ReadonlyMap<string, RestoredTurn>;
      emit: Emitter;
      /** The workflow's name, which with the run's id is the ref its events are `from`. */
      workflow: string;
      /** The names its `events` declares, which `signal` takes. */
      declared: ReadonlySet<string>;
      /** The schedule that started the run, which `wf.scheduled` reads. */
      scheduled?: Scheduled;
      /** The operator's choices for every TUI agent's pane on the host. */
      panes?: RunPanes;
    },
  ) {
    this.#restored = new Map(options.restoredTurns ?? []);
    this.#messaging = new Messaging({
      agent: (key) => this.#agentView(key),
      canAwait: (key) => {
        const agent = this.#logical.get(key);
        // One with a started turn takes messages only once a wait has its end: a reply awaited from
        // it could wait on code that is itself waiting.
        if (!agent || agent.hasStartedTurn) return false;
        return options.awaitReply(agent.execution, agent.confirmsDelivery);
      },
      launcher: (key) => this.#logical.get(key)?.launcher ?? "wfa",
      changed: (key) => {
        this.#messagesChanged();
        this.#logical.get(key)?.messagesChanged();
      },
      schedule: (at, action) => scheduleAt({ unixMilliseconds: at }, action),
      now: Date.now,
      question: (n) => `${options.attempt}.${n}`,
      record: async (event) => {
        this.#messagesChanged();
        if (event.kind === "message-sent") {
          options.progress.messageSent({
            from: event.from,
            to: event.to,
            bytes: event.bytes,
            at: Date.now(),
            ...(event.awaitsReply ? { asks: true as const } : {}),
            ...(event.replyTo === undefined ? {} : { answers: true as const }),
          });
        }
        if (!(await options.events.event({ ...event, callPath: [] }))) {
          throw new Error("the run's event log was not written");
        }
        for (const port of options.coordinators) {
          try {
            port.recorded(event);
          } catch (error) {
            options.onLog?.(`awf: a coordinator did not take an event: ${messageOf(error)}`);
          }
        }
      },
    });
    options.control.attach(this.#messaging);
    this.#tools = new ToolCalls<ExecutionScope>({
      record: (event) => options.events.event(event),
      runIn: (scope, fn) => (scope ? scopes.run(scope, fn) : scopes.exit(fn)),
    });
    options.control.attachTools(this.#tools);
    const holder = {
      reply: (request: HolderRequest) => this.#messaging.holderReply(request),
      send: (request: HolderRequest) => this.#messaging.holderSend(request),
      open: () => this.#messaging.openQuestions(),
    };
    for (const port of options.coordinators) port.attach(holder);
    this.context = {
      runId: options.runId,
      attempt: options.attempt,
      cwd: options.cwd,
      // A new `Date` each time, so one a workflow changes isn't the run's.
      get deadline() {
        return options.deadline && new Date(options.deadline.unixMilliseconds);
      },
      agents: {
        open: (spec) => {
          try {
            return this.openAgent(spec);
          } catch (error) {
            return Promise.reject(error);
          }
        },
        caller: (spec) => {
          try {
            return this.caller(spec.key);
          } catch (error) {
            return Promise.reject(error);
          }
        },
        forkCaller: (spec) => {
          if ((spec as AgentForkSpec).tools !== undefined)
            return Promise.reject(new Error("a fork of the calling session takes no tools"));
          try {
            return this.forkCaller(spec);
          } catch (error) {
            return Promise.reject(error);
          }
        },
      },
      sandboxes: {
        open: (spec) => {
          if (this.#closed || this.#cleanupFailures.length)
            return Promise.reject(new Error("workflow context is closed"));
          try {
            this.options.stages.checkOperation();
          } catch (error) {
            return Promise.reject(error);
          }
          return this.track(options.sandboxes.open(spec));
        },
      },
      decisions: {
        decide: (spec) => {
          if (this.#closed || this.#cleanupFailures.length)
            return Promise.reject(new Error("workflow context is closed"));
          const scope = scopes.getStore();
          try {
            scope?.assertAccepting();
            this.options.stages.checkOperation();
          } catch (error) {
            return Promise.reject(error);
          }
          const decided = this.track(
            options.decisions.decide(spec, {
              deadline: scope?.deadline ?? options.deadline,
              ...(scope ? { add: (cancel) => scope.add((stop) => cancel(stop.reason)) } : {}),
              ...(scope?.stage === undefined ? {} : { stage: scope.stage }),
            }),
          );
          scope?.track(decided);
          return decided;
        },
      },
      participants: {
        connect: (async (spec: ParticipantSpec) =>
          this.connectParticipant(spec)) satisfies ParticipantDirectory["connect"],
      },
      messages: { allow: async (access) => this.allowRoute(access) },
      emit: async (target, run, name, data, emitOptions) => {
        if (this.#closed || this.#cleanupFailures.length)
          throw new Error("workflow context is closed");
        scopes.getStore()?.assertAccepting();
        if (!isEventWorkflow(target))
          throw new Error("emit's target is a workflow with events, as its file exports it");
        return this.track(
          options.emit(
            target,
            {
              run,
              name,
              data: data as JsonValue,
              ...(emitOptions?.eventId === undefined ? {} : { id: emitOptions.eventId }),
            },
            `${options.workflow}/${options.runId}`,
          ),
        );
      },
      parallel: (items, operation, parallelOptions) => {
        const inherited = scopes.getStore()?.deadline ?? options.deadline;
        let deadline: AbsoluteDeadline | undefined;
        try {
          deadline = boundedDeadline(parallelOptions?.timeout, inherited);
        } catch (error) {
          return Promise.reject(error);
        }
        const label = parallelOptions?.label;
        return runParallel(items, operation, deadline, parallelOptions?.concurrency, () =>
          label === undefined ? undefined : options.progress.group(label, items.length),
        );
      },
      stop: (reason: string): never => {
        // The stage it is called in, by scope: not whichever one is open beside it.
        throw this.options.stages.stop(String(reason), scopes.getStore()?.stage);
      },
      stage: ((name: string, ...rest: unknown[]) =>
        this.runStage(name, rest)) as WorkflowContext["stage"],
      usage: () => options.ledger.records(),
      allowance: async (harness) => {
        if (this.#closed || this.#cleanupFailures.length)
          throw new Error("workflow context is closed");
        if (!(HARNESS_NAMES as readonly string[]).includes(harness))
          throw new Error(`allowance: no harness ${harness}; awf has ${HARNESS_NAMES.join(", ")}`);
        if (!options.allowance)
          return { harness, read: "none", reason: "this run has no allowance reader" };
        return this.track(options.allowance(harness as Harness));
      },
      log: (message, fields) => options.log(message, fields),
      now: () => {
        this.#notReading("wf.now()");
        return new Date(options.now());
      },
      sleep: async (name, when) => {
        await this.race(
          options.waits,
          name,
          { sleep: checkedWhen(when) } as RaceBranches,
          undefined,
        );
      },
      // Every run waits on its own lines; one without events never parks, so it waits here.
      receive: (spec?: WaitOptions) => this.receive(options.waits, spec),
      race: ((name: string, branches: RaceBranches, raceOptions?: WaitOptions) =>
        this.race(options.waits, name, branches, raceOptions)) as WorkflowContext["race"],
      select: ((branches: Branches, selectOptions?: WaitOptions) =>
        this.select(options.waits, branches, selectOptions)) as WorkflowContext["select"],
      timer: (name: string, when: When) => this.timer(options.waits, name, when),
      at: (read: () => Date | null) => timeRead(read),
      every: (schedule: Schedule | undefined) => {
        if (!options.eventWaits)
          throw new Error(
            "wf.every needs a workflow that declares events: its run parks between times, and is retried when it dies",
          );
        const problem = schedule === undefined ? undefined : timetableProblem(schedule);
        if (problem) throw new Error(`wf.every: ${problem}`);
        return repeating(schedule);
      },
      ...(options.scheduled ? { scheduled: Object.freeze({ ...options.scheduled }) } : {}),
      after: (duration: Duration) => {
        this.#notReading("wf.after()");
        let milliseconds: number;
        try {
          milliseconds = durationMilliseconds(duration);
        } catch (error) {
          throw new Error(`wf.after takes a duration: ${messageOf(error)}`);
        }
        return new Date(options.now() + milliseconds);
      },
      signal: ((name: string) => signalSource(name, options.declared)) as WorkflowContext["signal"],
      ...(options.eventWaits?.started
        ? { started: options.eventWaits.started as WorkflowContext["started"] }
        : {}),
    };
  }

  /** Set while a select reads a time from state. */
  #reading = false;

  /** Refuses `what` in a time read from state: a time made at the read is never due. */
  #notReading(what: string): void {
    if (this.#reading)
      throw new Error(
        `${what} in wf.at's read: a time made at the read moves with every wait and never comes due; keep the time in the run's state where it is set`,
      );
  }

  /** Branch `branch`'s time, read from state now: an ISO time, or undefined for `null`. */
  #readTime(branch: string, read: () => Date | null): string | undefined {
    this.#reading = true;
    let value: unknown;
    try {
      value = read();
    } finally {
      this.#reading = false;
    }
    if (value === null) return undefined;
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
      throw new Error(
        `select's ${branch}: wf.at reads a valid Date or null from the run's state, not ${
          value instanceof Date ? "an invalid Date" : (JSON.stringify(value) ?? String(value))
        }`,
      );
    return value.toISOString();
  }

  /** What a select's timed branch takes at a wait that sees `state`. */
  #timedTake(state: WaitState, branch: string, source: TimedSource): WaitTake {
    if (source.kind === "every") return repeatTake(state, branch, source.schedule, dueAt);
    const due = this.#readTime(branch, source.read);
    return { name: "at:due", from: branch, ...(due === undefined ? {} : { due }) };
  }

  /** Refuses a second timetable under a branch's name, by which the lines know a `wf.every`. */
  #keepTimetable(branch: string, schedule: Schedule | undefined): void {
    const key = timetableKey(schedule);
    if ((this.#repeated.get(branch) ?? key) !== key)
      throw new Error(
        `select's ${branch}: wf.every has one timetable under a branch's name; name the other branch something else`,
      );
    this.#repeated.set(branch, key);
  }

  /** Checks a wait may begin here: one at a time, outside a tool's handler, in an open scope. */
  #beginWait(what: string): ExecutionScope | undefined {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    if (inToolHandler())
      throw new Error(`${what} is refused in a tool's handler: it would take the run's events`);
    const scope = scopes.getStore();
    scope?.assertAccepting();
    if (this.#waiting)
      throw new Error(`${what} was called while another wait is waiting; one wait at a time`);
    return scope;
  }

  /** Runs a wait, which ends with the run, as its owner closes, or with the scope it waits in. */
  async #holdingWait(
    scope: ExecutionScope | undefined,
    wait: (signal: AbortSignal) => Promise<WorkflowEvent<string, JsonValue>[]>,
  ): Promise<WorkflowEvent<string, JsonValue>[]> {
    this.#waiting = true;
    const cancelled = new AbortController();
    const removeFromScope = scope?.add(async (stop) =>
      cancelled.abort(new Error(String(stop.reason ?? "the wait's scope was cancelled"))),
    );
    try {
      const taken = await wait(AbortSignal.any([this.#closingRun.signal, cancelled.signal]));
      // A turn's end taken: its agent takes other work again.
      for (const event of taken) {
        if (event.name !== "agent:ended") continue;
        const { turn } = event.data as unknown as TurnEnd;
        if (this.#restored.get(event.from)?.turn === turn) this.#restored.delete(event.from);
        this.#logical.get(event.from)?.endTaken(turn);
      }
      // `in.jsonl` and the turns' ends keep awf's record names; the code is handed the names it declares.
      return taken.map((event) => presented(event, this.options.declared));
    } finally {
      removeFromScope?.();
      this.#waiting = false;
    }
  }

  /** A timer, by name: the recorded one, or set now. A race's own are named `{race}@{branch}`. */
  private timer(waits: RunWaits, name: string, when: When, own = false): Timer {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    if (typeof name !== "string") throw new Error("a timer's name is a string");
    if (!own) {
      const problem = name.includes("@")
        ? "without @, which a race's own timers use"
        : nameProblem(name);
      if (problem) throw new Error(`timer ${name}: its name is ${problem}`);
    }
    const given = parseWhen(when, this.options.now());
    const { timer, asked } = waits.setTimer(name, given.due, given.when);
    if (timer.cancelled)
      this.options.onLog?.(
        `awf: timer ${name} was cancelled; a name stays cancelled, so it won't fire`,
      );
    else if (asked !== undefined)
      this.options.onLog?.(
        `awf: timer ${name} is due ${timer.due}, as first set (${timer.when}); ${asked} is ignored`,
      );
    return timerSource(waits, name, timer.due);
  }

  /** Waits for the first of `branches`, recorded under `name`. */
  private async race(
    waits: RunWaits,
    name: string,
    branches: RaceBranches,
    raceOptions: WaitOptions | undefined,
  ): Promise<Next<RaceBranches>> {
    const scope = this.#beginWait(`race ${name}`);
    if (typeof name !== "string" || nameProblem(name))
      throw new Error(
        `a race's name is ${typeof name === "string" ? nameProblem(name) : "a string"}`,
      );
    if (scope?.stage !== undefined)
      throw new Error(`race ${name} is in stage ${scope.stage}: a race is recorded on its own`);
    if (this.#raced.has(name))
      throw new Error(
        `race ${name} has answered in this attempt; a wait in a loop is named per round, as approval-\${round}`,
      );
    const label = labelOf(raceOptions?.label);
    const given = branchesOf(`race ${name}`, branches, true);
    // A sleep's time may be a Date, its own timer as a duration is.
    const own = (source: unknown) => typeof source === "string" || source instanceof Date;
    // Every branch checked before a timer is set, so a refused race leaves none behind.
    const takes = new Map(
      given.flatMap(([branch, source]) =>
        own(source) ? [] : [[branch, sourceTake(`race ${name}`, branch, source)] as const],
      ),
    );
    this.#checkSources(`race ${name}`, takes.entries());
    // Only once its label and branches are checked: a refused race leaves its name to a retry.
    this.#raced.add(name);
    const owned = new Map<string, string>();
    const pairs: (readonly [string, WaitTake])[] = given.map(([branch, source]) => {
      if (!own(source)) return [branch, takes.get(branch) as WaitTake] as const;
      const timer = this.timer(waits, `${name}@${branch}`, source as When, true);
      owned.set(branch, timer.name);
      return [branch, { name: "timer:due", from: timer.name }] as const;
    });
    let branch: string | undefined;
    let event: WorkflowEvent<string, JsonValue>;
    try {
      [event] = (await this.#holdingWait(scope, async (signal) => {
        const won = await waits.race(name, pairs, owned, label, signal);
        branch = won.branch;
        return [won.event];
      })) as [WorkflowEvent<string, JsonValue>];
    } catch (error) {
      // Cut short, not parked: its own timers would fire into a later wait. A park's rerun races
      // again, and so does a continue's after a park refused short of its --from-stage.
      if (!(error instanceof RunParked || error instanceof FromStageUnreached))
        await Promise.all([...owned.values()].map((timer) => waits.cancelTimer(timer))).catch(
          () => undefined,
        );
      throw error;
    }
    const key = branch as string;
    const whole = isSignal(given.find(([each]) => each === key)?.[1]);
    return { key, [key]: branchValue(event, whole) } as Next<RaceBranches>;
  }

  /** A loop over the events `branches` take, one at a time. */
  private select(
    waits: RunWaits,
    branches: Branches,
    selectOptions: WaitOptions | undefined,
  ): AsyncIterable<Next<Branches>> {
    const given = branchesOf("select", branches, false);
    const timed = new Map(
      given.flatMap(([branch, source]) => {
        const found = timedOf(source);
        return found ? [[branch, found] as const] : [];
      }),
    );
    for (const [branch, source] of timed)
      if (source.kind === "every") this.#keepTimetable(branch, source.schedule);
    const pairs = given.map(
      ([branch, source]) =>
        [
          branch,
          timed.has(branch)
            ? { name: "at:due", from: branch }
            : sourceTake("select", branch, source),
        ] as const,
    );
    this.#checkSources("select", pairs);
    const fixed = pairs.map(([, take]) => take);
    // Read at each pass of the wait: a time follows the state, or its timetable, as it moves.
    const moving = (state: WaitState): WaitTake[] =>
      pairs.map(([branch, take]) => {
        const source = timed.get(branch);
        return source ? this.#timedTake(state, branch, source) : take;
      });
    const takes = timed.size > 0 ? moving : fixed;
    const next = async (): Promise<Next<Branches>> => {
      const scope = this.#beginWait("select");
      if (scope?.stage !== undefined)
        throw new Error(`select is in stage ${scope.stage}: a loop's wait is not a stage's`);
      const [event] = await this.#holdingWait(scope, async (signal) => [
        await waits.select(takes, labelOf(selectOptions?.label), signal),
      ]);
      const taken = event as WorkflowEvent<string, JsonValue>;
      const branch = branchOf(pairs, taken) as string;
      const whole = isSignal(given.find(([each]) => each === branch)?.[1]);
      return { key: branch, [branch]: branchValue(taken, whole) } as Next<Branches>;
    };
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: await next() }),
        return: async () => ({ done: true, value: undefined }),
      }),
    };
  }

  /**
   * A wait's branches as a run can take them: a run without events, which hears no agent's end or
   * reply to the code, refuses a branch waiting on one, which would never come.
   */
  #checkSources(what: string, takes: Iterable<readonly [string, WaitTake]>): void {
    const given = [...takes];
    if (!this.options.eventWaits) {
      const unheard = given.find(([, take]) => HEARD_WITH_EVENTS.has(take.name));
      if (unheard)
        throw new Error(
          `${what}'s ${unheard[0]} waits on ${unheard[1].name === "agent:ended" ? "an agent's end" : "a participant's reply to the code"}, which a run without events never hears; declare events in the workflow`,
        );
    }
  }

  #waiting = false;
  /** The timetable each `wf.every` branch name has had in this attempt. */
  readonly #repeated = new Map<string, string>();
  /** The races and sleeps this attempt has run, each by its name once. */
  readonly #raced = new Set<string>();
  /** Each agent's turn an earlier attempt started whose end no wait has taken yet. */
  readonly #restored: Map<string, RestoredTurn>;

  /** How an agent of an event run records its started turns in `run.jsonl`. */
  #turnsOf(key: string, waits: RunWaits): LogicalAgentTurns {
    return {
      begin: (turn, meta, execution) => waits.beginTurn(key, turn, meta, execution),
      end: (turn, meta, outcome) => waits.endTurn(key, { turn, meta, outcome }),
      checkDeclared: () => {
        if (!this.options.declared.has(`${key}:ended`))
          throw new Error(
            `agent ${key}: start()'s end arrives as ${key}:ended, which the workflow declares in events, "${key}:ended": AgentEnded`,
          );
      },
      // Read when the agent opens: a wait before then may have taken the end.
      restored: () => this.#restored.get(key),
    };
  }

  /**
   * The code returned or threw: each started turn still running is cancelled, and its end written,
   * before the attempt's ending.
   */
  async endStartedTurns(reason: string): Promise<void> {
    // Bounded as cleanup is: what is cut, a continue's recovery ends.
    await waitForDeadline(
      Promise.all([...this.#logical.values()].map((agent) => agent.endStarted(reason))),
      { unixMilliseconds: Date.now() + CLEANUP_GRACE_MILLISECONDS },
    ).catch((error: unknown) =>
      this.options.onLog?.(`awf: a started turn's end was not written: ${messageOf(error)}`),
    );
  }

  /**
   * Nothing of the run is working but its wait: no agent's turn, message or compaction, and no
   * decision, sandbox or agent opening in flight.
   */
  idle(): boolean {
    return (
      !this.options.stages.working &&
      this.#inFlight.size === 0 &&
      [...this.#logical.values()].every((agent) => !agent.busy)
    );
  }

  /** Every logical agent's key. */
  agentKeys(): AgentKey[] {
    return [...this.#logical.keys()];
  }

  /** The end of an idle agent's open window. */
  liveUntilOf(key: AgentKey): number | undefined {
    const agent = this.#logical.get(key);
    return agent && !agent.busy ? agent.liveUntil() : undefined;
  }

  /** Every agent's window ends now, its `onTimeout` due, for `awf park`. */
  closeWindows(): void {
    this.#windowsClosed = true;
  }

  /** The end of the earliest window an agent holds open: the run stays live to it. */
  liveUntil(): number | undefined {
    const ends = [...this.#logical.values()].flatMap((agent) => agent.liveUntil() ?? []);
    return ends.length > 0 ? Math.min(...ends) : undefined;
  }

  /**
   * Calls one agent's due `onTimeout`, in the scope of the wait that calls this, and says whether
   * it did. A stop or the scope's cancellation stops waiting on it.
   */
  async timeout(signal?: AbortSignal): Promise<boolean> {
    for (const agent of this.#logical.values()) {
      const onTimeout = agent.takeTimeout();
      if (!onTimeout) continue;
      try {
        await runUntilStopped(
          async () => asTimeoutHandler(() => onTimeout(agent)),
          signal,
          undefined,
        );
      } catch (error) {
        if (signal?.aborted) throw error;
        this.options.onLog?.(`awf: agent ${agent.key}'s onTimeout threw: ${messageOf(error)}`);
      }
      return true;
    }
    return false;
  }
  /** A wait, outside any stage: a wait a rerun gets the same answer from is a `race`. */
  private async receive(
    waits: RunWaits,
    spec: WaitOptions | undefined,
  ): Promise<WorkflowEvent<string, JsonValue>[]> {
    const scope = this.#beginWait("receive()");
    if (scope?.stage !== undefined)
      throw new Error(
        `receive() is refused in stage ${scope.stage}: wait outside it with wf.race(name, …), which is recorded under its name`,
      );
    return this.#holdingWait(scope, (signal) => waits.receive(receiveLabel(spec), signal));
  }

  /** An agent as messaging sees it, from its entry and its operations. */
  #agentView(key: string): AgentView | undefined {
    const agent = this.#logical.get(key);
    if (!agent) return undefined;
    const caller = agent.execution.caller ? { caller: true as const } : {};
    const stopped = this.#agents.get(key)?.stopped ?? agent.closedReason;
    if (stopped !== undefined) return { state: "stopped", reason: stopped, ...caller };
    return { state: agent.busy ? "working" : agent.hasRun ? "idle" : "not-started", ...caller };
  }

  /** Connects a participant outside the run under a key no agent holds and none reserved. */
  private async connectParticipant(spec: ParticipantSpec): Promise<ParticipantRef> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    scopes.getStore()?.assertAccepting();
    if (typeof spec !== "object" || spec === null || typeof spec.key !== "string" || !spec.key)
      throw new Error("a participant is connected as { key, labels? }");
    const { key, labels } = spec;
    this.#assertFreeKey(key, "a participant");
    if (this.#agents.has(key) || this.#logical.has(key) || this.#caller?.key === key)
      throw new Error(`${key} is an agent's key; a participant takes a key of its own`);
    if (
      labels !== undefined &&
      (typeof labels !== "object" ||
        labels === null ||
        Array.isArray(labels) ||
        !isJsonValue(labels))
    )
      throw new Error("a participant's labels are a JSON object");
    if ((spec as { to?: unknown }).to !== undefined)
      throw new Error(
        `participant ${key} is connected without to: its messages reach the code when the workflow declares "${key}:reply": ParticipantReply in events`,
      );
    const heard = this.options.declared.has(`${key}:reply`);
    if (spec.answers !== undefined && spec.answers !== true)
      throw new Error("a participant's answers is true, or left out");
    if (spec.answers && !heard)
      throw new Error(
        `participant ${key} is connected with answers, but the run never hears its messages; declare "${key}:reply": ParticipantReply in the workflow's events`,
      );
    this.#messaging.connect(
      key,
      labels === undefined ? undefined : structuredClone(labels),
      heard ? "code" : undefined,
    );
    const answers = spec.answers ? this.#answersOf(key) : undefined;
    const answering = (what: string): ParticipantAnswers => {
      if (!answers)
        throw new Error(
          `${what} needs participant ${key} connected with answers: connect({ key: ${JSON.stringify(key)}, answers: true })`,
        );
      return answers;
    };
    const ref: ParticipantRef = {
      ...participantRef(key),
      post: async (text: string) => {
        if (typeof text !== "string" || text.trim() === "")
          throw new Error("post takes the text to write");
        // Counted as work: the run must not park while its code is still writing to the team.
        await this.track(this.#messaging.post(key, text));
      },
      release: async (reason) => {
        if (reason !== undefined && typeof reason !== "string")
          throw new Error("a release's reason is a string");
        return this.#messaging.release(key, reason);
      },
      // Counted as work throughout: the run must not park between a turn's end and its record.
      answerWith: async (agent, turn) =>
        this.track(this.#answerWith(answering("answerWith"), key, agent, turn)),
      answer: async (message, text) => {
        const own = answering("answer");
        if (typeof text !== "string" || text.trim() === "")
          throw new Error("answer takes the text to post");
        this.#assertAnswerable(key);
        return this.track(own.answer(message, text));
      },
      retryAt: () => {
        answering("retryAt");
        return this.options.waits.retryAt(key);
      },
    };
    this.#outsideRefs.set(key, ref);
    if (answers) await this.track(this.options.waits.beginAnswering(key));
    return ref;
  }

  #answersOf(participant: string): ParticipantAnswers {
    const { waits, runDir, now, deadline, onLog } = this.options;
    return new ParticipantAnswers({
      participant,
      waits,
      textDir: join(workDir(runDir), "messages"),
      now,
      ending: () =>
        this.#closed || (deadline !== undefined && Date.now() >= deadline.unixMilliseconds),
      copy: (line) => this.#copyAnswer(line),
      warn: (message) => onLog?.(message),
      beside: (work) => void this.track(work),
    });
  }

  #assertAnswerable(participant: string): void {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    scopes.getStore()?.assertAccepting();
    if (!this.#messaging.connected().includes(participant))
      throw new Error(`${participant} was released; nothing is posted to it`);
  }

  async #answerWith(
    answers: ParticipantAnswers,
    participant: string,
    ref: CallerRef,
    turn: (messages: string) => AgentRunTextSpec,
  ): Promise<AnswerOutcome> {
    this.#assertAnswerable(participant);
    const agent = this.#logical.get(ref?.key);
    if (!agent || (agent as unknown) !== ref)
      throw new Error(
        "answerWith takes an agent this workflow opened, and a function for its turn",
      );
    if (typeof turn !== "function")
      throw new Error("answerWith takes a function that makes the turn's spec from the messages");
    const sandboxed =
      this.options.sandboxes.hasRunSandbox ||
      this.#agents.get(agent.key)?.identity.sandbox !== undefined;
    return answers.answerWith(
      {
        key: agent.key,
        closedReason: () => agent.closedReason,
        busy: () => agent.busy,
        hasStartedTurn: () => agent.hasStartedTurn,
        idle: () => agent.idle(),
        readsRunFolder: !sandboxed,
        run: async (spec) => (await agent.run(spec)).outcome,
      },
      turn,
    );
  }

  /** An answer is settled by its line in `run.jsonl`: a copy not written is the next attempt's. */
  async #copyAnswer(line: AnsweredLine): Promise<void> {
    await this.#messaging
      .copyAnswer(line)
      .catch((error: unknown) =>
        this.options.onLog?.(
          `awf: an answer to ${line.participant} isn't in awf inbox until the run's next attempt: ${messageOf(error)}`,
        ),
      );
  }

  /** Copies to `log.jsonl` the answers earlier attempts settled and didn't. */
  async copyMissingAnswers(): Promise<void> {
    const { runDir } = this.options;
    const settled = unfenced((await readRunLines(runDir)).lines).filter(
      (line): line is AnsweredLine & RunLine => line.kind === "answered",
    );
    if (settled.length === 0) return;
    const copied = new Set(
      (await readEvents(runDir)).flatMap((event) =>
        event.kind === "participant-post" || event.kind === "participant-settled"
          ? (event.answers ?? [])
          : [],
      ),
    );
    for (const line of settled)
      if (!line.events.some((id) => copied.has(id))) await this.#copyAnswer(line);
  }

  /** A key an agent may not take: a reserved one, or an outside participant's. */
  #assertFreeKey(key: string, who: string): void {
    if (typeof key === "string" && key.includes(":"))
      throw new Error(
        `${key} has a colon, kept for awf's own event names, {key}:ended and {key}:reply; ${who} takes another key, such as ${key.replaceAll(":", "-")}`,
      );
    if ((RESERVED_PARTICIPANT_KEYS as readonly string[]).includes(key.toLowerCase()))
      throw new Error(
        `${key} is reserved: an agent could read a message from it as authority; ${who} takes another key`,
      );
    if (this.#messaging.isOutside(key))
      throw new Error(`${key} is a participant outside the run; ${who} takes another key`);
  }

  #messagesChanged(): void {
    const change = this.#messagingChange;
    this.#messagingChange = Promise.withResolvers<void>();
    change.resolve();
  }

  /**
   * Grants a route in the current stage, or for the attempt outside any. Its ends must be the refs
   * this run issued: a spread or cast of one names an agent it did not hand out.
   */
  private allowRoute(access: MessageAccess): void {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    const scope = scopes.getStore();
    scope?.assertAccepting();
    const end = (ref: unknown): string => {
      const key =
        typeof ref === "object" && ref !== null ? (ref as { key?: unknown }).key : undefined;
      const issued =
        typeof key === "string"
          ? (this.#logical.get(key) ?? this.#outsideRefs.get(key))
          : undefined;
      if (!issued || issued !== ref) {
        throw new Error(
          `a route's ends are agents this workflow opened or participants it connected; ${typeof key === "string" ? key : "this"} is not one`,
        );
      }
      return issued.key;
    };
    if (typeof access !== "object" || access === null)
      throw new Error("a route is { from, to } or { between }, with a purpose");
    const shape = access as { from?: unknown; to?: unknown; between?: unknown };
    let ends: { from: string; to: string } | { between: [string, string] };
    if (shape.between !== undefined) {
      if (shape.from !== undefined || shape.to !== undefined)
        throw new Error("a route is between two agents, or from one to another, not both");
      if (!Array.isArray(shape.between) || shape.between.length !== 2)
        throw new Error("a route between agents names two of them");
      ends = { between: [end(shape.between[0]), end(shape.between[1])] };
    } else ends = { from: end(shape.from), to: end(shape.to) };
    const timeoutMs =
      access.timeout == null
        ? undefined
        : positiveDurationMilliseconds(access.timeout, "a route's timeout");
    this.#messaging.grant(ends, {
      purpose: access.purpose,
      maxMessages: access.maxMessages,
      timeoutMs,
      scope: scope?.messages ?? this.#messaging.attempt,
    });
  }

  /** Who owns a message operation a route in `scope` opens: its stage, or the attempt. */
  #messageOwner(
    scope: MessagingScope,
  ): { stage?: ExecutionScope; adopt(operation: Promise<unknown>): void } | undefined {
    if (scope.state === "closed") return undefined;
    const stage = this.#stageScopes.get(scope);
    if (stage) {
      return {
        stage,
        adopt: (operation) => {
          stage.adopt(operation);
          this.#messagesChanged();
        },
      };
    }
    if (scope !== this.#messaging.attempt) return undefined;
    return {
      adopt: (operation) => {
        this.#attemptOwned.add(operation);
        this.#messagesChanged();
        // The attempt owns it: one that times out or whose harness fails ends the run, even after
        // the workflow returned a value.
        operation.catch((error: unknown) => this.options.failRun(error as Error));
      },
    };
  }

  /**
   * Until nothing a scope owns is in flight: its operations settled, and no answer owed or message
   * held on its routes. A message held for an idle agent opens an operation meanwhile, which the
   * scope then owns too.
   */
  private async drainMessages(scope: MessagingScope, settle: () => Promise<void>): Promise<void> {
    for (;;) {
      const change = this.#messagingChange.promise;
      await settle();
      if (!this.#messaging.busy(scope)) {
        await settle();
        if (!this.#messaging.busy(scope)) return;
      }
      await change;
    }
  }

  /** Messages held for `key` and not yet shown. */
  held(key: AgentKey): number {
    return this.#messaging.held(key);
  }

  /**
   * The workflow returned: its routes outside any stage take nothing new, and the message
   * operations they opened are waited for, as a stage waits for its own. A question open to an
   * outside participant keeps it waiting too; once none is, each one still connected is released.
   */
  async settleMessages(): Promise<void> {
    const attempt = this.#messaging.attempt;
    this.#messaging.finishing(attempt);
    await this.drainMessages(attempt, async () => {
      const settled = await Promise.allSettled([...this.#attemptOwned]);
      const failed = settled.find((each) => each.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    });
    for (const key of this.#messaging.connected()) {
      this.#messaging.release(key, "the workflow returned");
    }
  }

  /** Agents whose pane this run opened and has not finished closing. */
  private openPanes(): number {
    return [...this.#agents].filter(
      ([key, entry]) =>
        key !== this.#caller?.key &&
        placementOf(entry.identity.execution) === "tui" &&
        !this.#logical.get(key)?.sessionClosed,
    ).length;
  }

  async close(): Promise<unknown[]> {
    this.#closing ??= (async (): Promise<unknown[]> => {
      const sandboxGrace = CLEANUP_GRACE_MILLISECONDS + this.options.sandboxes.closeMilliseconds();
      const grace = sandboxGrace + PANE_CLOSE_MILLISECONDS * this.openPanes();
      const deadline = { unixMilliseconds: Date.now() + grace };
      this.#closed = true;
      // Nothing more is delivered; what was held is recorded undelivered.
      this.#messaging.close();
      this.#closingRun.abort();
      // Each agent is closed by itself first, which knows whether its pane stays; then the host,
      // which closes whatever is left.
      const stopping = [...this.#agents.values()].map((agent) =>
        agent.state.then(
          (state) =>
            state
              .stopOperations({
                kind:
                  this.options.deadline && Date.now() >= this.options.deadline.unixMilliseconds
                    ? "timed-out"
                    : "cancelled",
                reason: "workflow closing",
              })
              .then(() => state.terminate("workflow complete")),
          () => undefined,
        ),
      );
      const cleanup = Promise.all([
        Promise.allSettled(stopping).then(async (stopped) => [
          ...stopped,
          ...(await Promise.allSettled([this.options.host.close("workflow complete")])),
        ]),
        // A call nobody awaited any more is cancelled and recorded, not left to its deadline.
        this.options.decisions.close().then(() => Promise.allSettled([...this.#inFlight])),
      ]).then(async ([settled]) => {
        // Once their sessions are closed: nothing of theirs runs inside any more.
        const released = await this.options.sandboxes.release();
        // Only now: an agent can still be submitting from inside its own close, and taking its
        // socket away first turns that into a connection error it cannot report.
        await Promise.allSettled(
          [...this.#agents.values()].map((agent) => agent.channel.then((c) => c?.close())),
        );
        // Last, after every agent in each: closing a sandbox ends what runs in it.
        const closed = await this.options.sandboxes.close();
        return [
          ...settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
          ...released,
          ...closed,
          ...this.#cleanupFailures,
        ];
      });
      try {
        return await waitForDeadline(cleanup, deadline);
      } catch (error) {
        if (error instanceof DeadlineExceededError) {
          // A session that would not close still must not outlive its sandbox: its agents are
          // released and the sandboxes closed, which ends everything inside, on a grace of their own.
          const sandboxes = this.options.sandboxes;
          // A slow agent close may be what overran: the host still closes what it made, though
          // nothing waits on it here, as an agent that never closes would hold it too.
          void this.options.host.close("workflow complete").catch(() => undefined);
          const closed = await waitForDeadline(
            sandboxes
              .release()
              .then(async (released) => [...released, ...(await sandboxes.close())]),
            { unixMilliseconds: Date.now() + sandboxGrace },
          ).catch((late: unknown) => [late]);
          return [new Error(`agent cleanup exceeded ${grace}ms shutdown grace`), ...closed];
        }
        throw error;
      }
    })();
    return this.#closing;
  }

  /**
   * Runs one stage's work in a scope of its own, which cancels what is still open in it when the
   * work fails, then writes the stage's record.
   */
  private async runStage(name: string, rest: unknown[]): Promise<JsonValue | undefined> {
    const [options, work] = (rest.length === 1 ? [undefined, rest[0]] : rest) as [
      StageOptions<JsonValue> | undefined,
      unknown,
    ];
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    if (typeof work !== "function") throw new Error(`stage ${name} needs its work as a function`);
    // Before anything is spent on it.
    let result: JsonSchema | undefined;
    if (options) {
      try {
        result = parseJsonSchema(options.result);
      } catch (error) {
        throw new Error(`stage ${name}'s result: ${messageOf(error)}`);
      }
    }
    const parent = scopes.getStore();
    parent?.assertAccepting();
    const entered = await this.options.stages.enter(name, {
      ...(result === undefined ? {} : { result }),
      summary: (value) => summaryOf(name, options, value, this.options.onLog),
    });
    if (entered.kind === "reuse") {
      entered.release();
      return entered.value;
    }
    const open = entered.stage;
    const messages = this.#messaging.scope(name);
    const scope = new ExecutionScope(
      parent?.deadline ?? this.options.deadline,
      parent?.group,
      name,
      messages,
    );
    this.#stageScopes.set(messages, scope);
    const removeFromParent = parent?.add((stop) => scope.cancel(stop));
    try {
      const returned: unknown = await scopes.run(scope, () => work());
      // Its routes take nothing new; what they carry still goes before the stage ends.
      this.#messaging.finishing(messages);
      scope.seal();
      await this.drainMessages(messages, () => scope.settleOwned());
      // A timer it set is written before its line, which a rerun reuses without its work.
      await this.options.waits.flush();
      if (this.options.stages.stopped?.stage === name) throw this.options.stages.caught();
      const value = stageValue(name, options, returned);
      await open.succeed(value, summaryOf(name, options, value, this.options.onLog));
      return value;
    } catch (error) {
      // Its turns settle once cancelled, so its record names the sessions they ran on.
      await scope.cancel();
      await waitForDeadline(scope.settleOwned(), {
        unixMilliseconds: Date.now() + CLEANUP_GRACE_MILLISECONDS,
      }).catch(() => undefined);
      const stopped = this.options.stages.stopped;
      if (stopped && error === stopped && stopped.stage === name) await open.stop(stopped.reason);
      // Parked at a wait in it: not ended, so the next attempt runs it again.
      else if (error instanceof RunParked) this.options.stages.abandon(name);
      else {
        this.options.stages.failedIn(name, error);
        await open.fail(messageOf(error));
      }
      throw error;
    } finally {
      this.#messaging.closeScope(messages);
      this.#stageScopes.delete(messages);
      removeFromParent?.();
    }
  }

  /** What an agent's activation says of the run's box, where the run runs in one. */
  private boxed(): { boxed?: true; webSearch?: true } {
    const sandboxes = this.options.sandboxes;
    if (!sandboxes.setAside) return {};
    return { boxed: true, ...(sandboxes.boxWebSearch ? { webSearch: true } : {}) };
  }

  private openAgent(spec: AgentOpenSpec): Promise<AgentRef> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    scopes.getStore()?.assertAccepting();
    this.#assertFreeKey(spec.key, "an agent");
    if (this.#caller?.key === spec.key) {
      throw new Error(`agent ${spec.key} is the calling session; it is not opened`);
    }
    this.options.ops.claim(spec.key, "agent");
    const inRunSandbox = this.options.sandboxes.hasRunSandbox;
    // Under `awf run --in` the agent's own sandbox is set aside: it runs in the run's box.
    if (this.options.sandboxes.setAside) this.options.sandboxes.checkSetAside(spec.sandbox);
    const ownSandbox = this.options.sandboxes.setAside ? undefined : spec.sandbox;
    if (inRunSandbox && ownSandbox !== undefined)
      throw new Error(`agent ${spec.key}: ${RUN_SANDBOX_ONLY}`);
    const existing = this.#agents.get(spec.key);
    if (existing?.stopped !== undefined) throw stoppedError(spec.key, existing.stopped);
    const given = spec.keepAlive;
    if (given !== undefined && !this.options.eventWaits)
      throw new Error(
        `agent ${spec.key}: keepAlive is for a workflow with events, whose runs park; this one's never do`,
      );
    const keepAlive = given === undefined ? undefined : checkedKeepAlive(spec.key, given);
    const execution = existing
      ? constrainExistingExecution(spec.runtime, existing.identity.execution)
      : withKnownEffort(resolveExecution(spec.runtime, this.options.runtime.aliases));
    const paneless = {
      headless: placementOf(execution) === "headless",
      sandboxed:
        ownSandbox !== undefined || existing?.identity.sandbox !== undefined || inRunSandbox,
    };
    checkPaneOptions(spec.key, spec, paneless);
    const pane = spec.pane === undefined ? undefined : storedPane(spec.pane);
    const identity: AgentIdentity = {
      execution,
      cwd: spec.cwd ?? this.options.cwd,
      ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
      ...(ownSandbox === undefined ? {} : { sandbox: ownSandbox }),
      ...(spec.skills === undefined ? {} : { skills: readSkillSources(spec.skills) }),
      ...(pane === undefined ? {} : { pane }),
      asked: paneAsked(pane, this.options.panes, !paneless.headless && !paneless.sandboxed),
    };
    const scope = scopes.getStore();
    const inheritedDeadline = scope?.deadline ?? this.options.deadline;
    const effectiveDeadline = boundedDeadline(spec.timeout, inheritedDeadline);
    assertDeadline(effectiveDeadline);
    if (existing) {
      assertCompatibleAgent(spec.key, existing.identity, identity, spec);
      this.#tools.reopen(spec.key, spec.tools);
      if (keepAlive) existing.keepAlive = keepAlive;
      const seated =
        ownSandbox === undefined
          ? existing.state
          : this.assertSameSandbox(spec.key, existing.identity, ownSandbox).then(
              () => existing.state,
            );
      const attached = this.track(waitForDeadline(seated, effectiveDeadline));
      scope?.track(attached);
      return attached;
    }

    this.#tools.give(spec.key, spec.tools ?? {});
    this.options.progress.agentOpened(spec.key, scope?.group);
    const found = this.options.keptSessions?.get(spec.key);
    // Reopened only where it can be: a key the code now opens on another harness starts afresh, and
    // so does an agent with a home of its own, skills or a sandbox, made anew at every open, which
    // its kept session isn't in. Either is given its instructions again.
    const homeOfItsOwn = spec.skills !== undefined || ownSandbox !== undefined || inRunSandbox;
    const kept = found?.harness === execution.harness && !homeOfItsOwn ? found : undefined;
    if (found && !kept)
      this.options.onLog?.(
        homeOfItsOwn
          ? `agent ${spec.key} has skills or a sandbox, whose home is made anew; it starts a new session`
          : `agent ${spec.key} now runs ${execution.harness}, not the ${found.harness} its session was kept on; it starts a new session`,
      );
    // Opened before the session so registration below stays synchronous: two concurrent `agent()`
    // calls for one key must not each build an agent.
    const sessions: AgentSessions = { launcher: new Set(), forks: [] };
    const accounted: AccountedAgent = {
      key: spec.key,
      execution,
      cwd: identity.cwd,
      sessions: () => reportedSessions(sessions),
    };
    const opening: AgentOpening = {
      spec,
      execution,
      deadline: effectiveDeadline,
      sessions,
      ledger: this.options.ledger.agent(accounted),
      ...(identity.skills ? { skills: identity.skills } : {}),
      activation: (cwd, seated, skills, home) => ({
        key: spec.key,
        deadline: harnessDeadline(effectiveDeadline),
        cwd,
        execution,
        // A kept session already holds the instructions; they are not sent again.
        ...(kept ? { continues: kept } : {}),
        ...(spec.instructions === undefined || kept ? {} : { instructions: spec.instructions }),
        ...(this.options.eventWaits ? { paneAtFirstTurn: true as const } : {}),
        ...(seated ? { occupant: seated.occupant } : {}),
        ...(seated?.webSearch ? { webSearch: true } : {}),
        ...this.boxed(),
        ...(skills ? { skills } : {}),
        ...(home ? { home } : {}),
        ...identity.asked,
      }),
      layoutFallback: this.besideFallback(identity.asked?.layout, effectiveDeadline)(),
    };
    let skills: Promise<PlacedSkills | undefined> = Promise.resolve(undefined);
    let opened: { state: Promise<LogicalAgent>; channel: Promise<ResultChannel> };
    if (ownSandbox === undefined && !inRunSandbox) {
      skills = this.placeHostSkills(spec.key, execution, identity.cwd, identity.skills);
      skills.catch(() => undefined);
      opened = this.openHostAgent(opening, identity.cwd, accounted, skills);
    } else {
      opened = this.openSandboxedAgent(opening, identity.cwd, accounted);
    }
    const { state, channel } = opened;
    const ownedState = this.track(state);
    this.agentOpened(ownedState, accounted);
    this.#agents.set(spec.key, {
      identity,
      opening: { sessions, accounted, skills },
      state: ownedState,
      // Never rejects: the failure is already carried by `state`, and a second copy with no
      // reader is an unhandled rejection that takes the process down with it.
      channel: channel.then(
        (opened) => opened,
        () => undefined,
      ),
      ...(keepAlive ? { keepAlive } : {}),
    });
    const activated = this.track(waitForDeadline(ownedState, effectiveDeadline));
    scope?.track(activated);
    return activated;
  }

  /**
   * Ends an agent the workflow has no more use for, as an operation that fails ends it: what it
   * is running is cancelled, and its pane closed or, where `--keep-panes` says, kept and released.
   */
  private stopAgent(key: string, reason: string | undefined, what: string): Promise<boolean> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    const inTool = refusedInTool(key, what);
    if (inTool) throw inTool;
    const scope = scopes.getStore();
    scope?.assertAccepting();
    this.options.stages.checkOperation();
    const deadline = scope?.deadline ?? this.options.deadline;
    assertDeadline(deadline);
    const wait = (pending: Promise<boolean>) => {
      const bounded = this.track(waitForDeadline(pending, deadline));
      scope?.track(bounded);
      return bounded;
    };
    const entry = this.#agents.get(key);
    if (!entry || entry.stopComplete) return Promise.resolve(false);
    if (entry.stopping) return wait(entry.stopping);
    entry.stopped ??= reason ?? "stopped by the workflow";
    const stopping = this.track(
      (async () => {
        const state = await entry.state.catch(() => undefined);
        if (!state) {
          delete entry.stopped;
          return false;
        }
        this.options.progress.agentStopped(key, entry.stopped!);
        try {
          await state.terminate(entry.stopped);
        } finally {
          await entry.channel.then((channel) => channel?.close());
        }
        if (this.#caller?.key === key) {
          entry.releasedAt = Date.now();
          try {
            await this.options.onCallerStopped?.(entry.stopped!);
          } catch (error) {
            this.options.onLog?.(
              `awf: the calling session was not handed back: ${messageOf(error)}`,
            );
          }
        }
        entry.stopComplete = true;
        return true;
      })(),
    );
    entry.stopping = stopping;
    stopping
      .finally(() => {
        if (entry.stopping === stopping) delete entry.stopping;
      })
      .catch(() => undefined);
    return wait(stopping);
  }

  /**
   * The session the run was started from, under the key the workflow names: `null` when there is
   * none. It is found, not opened: its harness, directory and skills are the operator's, and it
   * answers through a launcher by path as any TUI agent does (ADR 0010).
   */
  private caller(key: string): Promise<AgentRef | null> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    const scope = scopes.getStore();
    scope?.assertAccepting();
    this.#assertFreeKey(key, "an agent");
    this.options.ops.claim(key, "agent");
    const found = this.options.runtime.host.caller;
    if (!found) return Promise.resolve(null);
    if (this.#caller) {
      if (this.#caller.key !== key) {
        throw new Error(
          `the calling session is already agent ${this.#caller.key}; it cannot also be ${key}`,
        );
      }
      const stopped = this.#agents.get(key)?.stopped;
      if (stopped !== undefined) throw stoppedError(key, stopped);
      return this.#caller.state;
    }
    if (this.#agents.has(key))
      throw new Error(`agent ${key} is already open; the caller needs a key of its own`);
    const execution: AgentExecution = { harness: found.harness, model: "", caller: true };
    this.options.progress.agentOpened(key, scope?.group);
    const sessions: AgentSessions = { launcher: new Set(), forks: [] };
    const accounted: AccountedAgent = {
      key,
      execution,
      cwd: found.cwd,
      sessions: () => reportedSessions(sessions),
      promptedAt: () => sessions.harness?.promptedAt?.(),
      releasedAt: () => this.#agents.get(key)?.releasedAt,
    };
    const ledger = this.options.ledger.agent(accounted);
    this.options.skills.record(key, "operator");
    const opened = this.options.control.openChannel(key, (id) =>
      this.launcherReported(key, execution.harness, sessions, id),
    );
    const state = opened.then(async (channel) => {
      try {
        const launcher = await installAgentLauncher(
          dirname(channel.endpoint),
          channel.endpoint,
          findHarness(execution.harness)?.sessionEnv,
        );
        const session = await this.options.host.openAgent({
          key,
          deadline: harnessDeadline(this.options.deadline),
          cwd: found.cwd,
          execution,
        });
        sessions.harness = session;
        return this.logicalAgent(key, execution, session, channel.endpoint, launcher, ledger);
      } catch (error) {
        await channel.close().catch(() => undefined);
        throw error;
      }
    });
    const owned = this.track(state);
    this.agentOpened(owned, accounted, { caller: true });
    this.#caller = { key, state: owned };
    this.#agents.set(key, {
      identity: { execution, cwd: found.cwd },
      opening: { sessions, accounted, skills: Promise.resolve(undefined) },
      state: owned,
      channel: opened.then(
        (channel) => channel,
        () => undefined,
      ),
    });
    const ready = this.track(waitForDeadline(owned, scope?.deadline ?? this.options.deadline));
    scope?.track(ready);
    return ready;
  }

  /**
   * A fork of the session the run was started from (story 027). Handed over and held as the caller,
   * it is that agent's own fork, taken in its queue; otherwise it is taken now, from a parent the
   * run never opened. `null`, and the reason logged, where there is none to fork.
   */
  private forkCaller(spec: CallerForkSpec): Promise<AgentRef | null> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    const scope = scopes.getStore();
    scope?.assertAccepting();
    this.options.stages.checkOperation();
    if (this.#caller) {
      const stopped = this.#agents.get(this.#caller.key)?.stopped;
      if (stopped !== undefined) throw stoppedError(this.#caller.key, stopped);
    }
    const calling = this.options.runtime.host.calling;
    if (calling === undefined || typeof calling === "string") {
      this.options.onLog?.(
        `awf: forkCaller: no session to fork${calling === undefined ? "" : `: ${calling}`}`,
      );
      return Promise.resolve(null);
    }
    if (this.#caller) return this.#caller.state.then((caller) => caller.fork(spec));
    const execution: AgentExecution = { harness: calling.harness, model: "", caller: true };
    const parent: AgentEntry = {
      identity: { execution, cwd: calling.cwd },
      opening: {
        sessions: { launcher: new Set(), forks: [] },
        accounted: { key: CALLING, execution, cwd: calling.cwd, sessions: () => [calling.session] },
        skills: Promise.resolve(undefined),
      },
      state: Promise.reject(new Error("the calling session is not an agent of this run")),
      channel: Promise.resolve(undefined),
    };
    parent.state.catch(() => undefined);
    return this.forkAgent(
      CALLING,
      spec,
      (deadline, into) =>
        withinForkLimit(FORK_TIMEOUT_MS, deadline, (bound) =>
          calling.fork(bound, into, this.#closingRun.signal),
        ).then((native) => ({ native, after: null })),
      execution,
      parent,
    );
  }

  /**
   * An agent on the host: its skills placed first, since a source that will not resolve refuses the
   * agent before it holds anything, then its channel and session together.
   */
  private openHostAgent(
    { spec, execution, sessions, ledger, activation, layoutFallback }: AgentOpening,
    cwd: string,
    accounted: AccountedAgent,
    placed: Promise<PlacedSkills | undefined>,
  ): { state: Promise<LogicalAgent>; channel: Promise<ResultChannel> } {
    const opened = placed.then((skills) => {
      if (skills?.given.ownHome) accounted.home = skills.given.ownHome;
      if (skills) this.#givenSkills.set(spec.key, skills.given);
      return this.options.control.openChannel(spec.key, (id) =>
        this.launcherReported(spec.key, execution.harness, sessions, id),
      );
    });
    const reachable = opened.then(async (channel) => ({
      channel,
      // Beside the socket, in the directory the control plane made for this agent alone. Deriving
      // a directory from the key instead would let two keys that differ only in punctuation share
      // one, and the second install would point the first agent at the wrong socket.
      launcher: await installAgentLauncher(
        dirname(channel.endpoint),
        channel.endpoint,
        findHarness(execution.harness)?.sessionEnv,
      ),
    }));
    // Read below only once the session exists; a failure before then is reported through `state`.
    reachable.catch(() => undefined);
    // An open socket authorizes an agent until something closes it, so every failure path does.
    const closeChannel = () => opened.then((channel) => channel.close()).catch(() => undefined);
    const state = placed
      .then(async (skills) => {
        const fallback = await layoutFallback;
        return this.options.host.openAgent({
          ...activation(cwd, undefined, skills?.given, skills?.given.ownHome),
          ...(fallback === undefined ? {} : { layoutFallback: fallback }),
        });
      })
      .catch(async (error: unknown) => {
        await closeChannel();
        throw error;
      })
      .then(async (session) => {
        sessions.harness = session;
        let channel: ResultChannel;
        let launcher: string;
        try {
          ({ channel, launcher } = await reachable);
        } catch (error) {
          // A session with no way to answer is no agent at all; neither half outlives the other.
          await Promise.allSettled([session.close(messageOf(error)), closeChannel()]);
          throw error;
        }
        const writeBack = (await placed)?.writeBack;
        return this.logicalAgent(
          spec.key,
          execution,
          session,
          channel.endpoint,
          launcher,
          ledger,
          writeBack ? { writeBack } : undefined,
        );
      });
    return { state, channel: opened };
  }

  /**
   * Copies an agent's skills where its harness reads them on the host: a directory of the agent's
   * own, or, for a harness that finds skills only in its home, a home of its own seeded as a
   * sandboxed agent's is. An agent the workflow named none for keeps the operator's.
   */
  private async placeHostSkills(
    key: string,
    execution: AgentExecution,
    cwd: string,
    sources: SkillSource[] | undefined,
    /** A forked session's files, placed in the home it is given with its skills. */
    carry?: string,
  ): Promise<PlacedSkills | undefined> {
    if (!sources) {
      this.options.skills.record(key, "operator");
      return undefined;
    }
    const resolved = await this.options.skills.resolve(sources);
    const id = randomUUID();
    // Real paths: claude compares them with its working directory, codex keys its trust by them.
    const parent = this.options.skillsDir ?? join(workDir(this.options.runDir), "agents");
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const [root, realCwd] = await Promise.all([realpath(parent), realpath(cwd)]);
    const given = skillsLayout(
      execution.harness,
      resolved.map((skill) => skill.name),
      { bundle: join(root, id), cwd: realCwd },
    );
    this.options.skills.record(key, resolved, given.ownHome);
    const { ownHome } = given;
    if (!ownHome) {
      await placeSkills(resolved, given.directory);
      return { given };
    }
    await mkdir(dirname(ownHome), { recursive: true });
    const seeded = await seedHome(
      ownHome,
      join(root, ".staging", id),
      (this.options.homes ?? OPERATOR_HOMES).host(
        execution.harness,
        ownHome,
        this.options.environment,
      ),
      realCwd,
      this.options.locks,
      async (staged) => {
        await placeSkills(resolved, join(staged, relative(ownHome, given.directory)));
        if (carry) await placeCarried(carry, staged);
      },
    );
    return { given, writeBack: () => seeded.writeBack() };
  }

  /**
   * A sandboxed agent opens in order, each step before the next: its sandbox (a private one opened
   * now), its channel, its door, its home, its admission, then its session. Everything refused
   * about where it runs is refused before a channel opens.
   */
  private openSandboxedAgent(
    {
      spec,
      execution,
      deadline,
      sessions,
      ledger,
      activation,
      skills: sources,
      carried,
    }: AgentOpening,
    cwd: string,
    accounted: AccountedAgent,
  ): { state: Promise<LogicalAgent>; channel: Promise<ResultChannel> } {
    const scope = scopes.getStore();
    const opened = (async () => {
      // A fork is seated once its parent's session is copied, in its parent's sandbox.
      await carried?.forked;
      const skills = sources ? await this.options.skills.resolve(sources) : undefined;
      const seat = await this.options.sandboxes.seat({
        key: spec.key,
        sandbox: spec.sandbox,
        cwd,
        execution,
        ...(skills ? { skills } : {}),
        ...(carried ? { joins: carried.parent } : {}),
      });
      // Once it has a place: an agent refused one was given nothing. In a sandbox, none named is
      // none had, as its fresh home holds none of the operator's.
      this.options.skills.record(spec.key, skills ?? []);
      // What the agent really ran in, which is where accounting finds its sessions.
      accounted.cwd = seat.cwd;
      accounted.home = seat.home;
      if (seat.skills) this.#givenSkills.set(spec.key, seat.skills);
      let channel: ResultChannel | undefined;
      try {
        channel = await this.options.control.openChannel(spec.key, (id) =>
          this.launcherReported(spec.key, execution.harness, sessions, id),
        );
        const door = await installSandboxedDoor(
          dirname(channel.endpoint),
          channel.endpoint,
          await this.bundle(),
          findHarness(execution.harness)?.sessionEnv,
        );
        // The last step before the agent holds anything inside; its bound may be gone by now.
        assertDeadline(deadline);
        scope?.assertActive();
        const seated = await seat.admit(door, carried?.copy);
        return { seat, seated, channel, launcher: door.launcher };
      } catch (error) {
        // The channel first, as at run end; neither undoing masks why the agent did not open.
        await channel?.close().catch(() => undefined);
        await seat.abandon();
        throw error;
      }
    })();
    const state = opened.then(async ({ seat, seated, channel, launcher }) => {
      let session: HarnessSession;
      try {
        session = await this.options.host.openAgent(
          activation(seat.cwd, seated, seat.skills, seat.home),
        );
      } catch (error) {
        await seated.release().catch(() => undefined);
        await channel.close().catch(() => undefined);
        await seat.abandon();
        throw error;
      }
      sessions.harness = session;
      return this.logicalAgent(
        spec.key,
        execution,
        session,
        channel.endpoint,
        launcher,
        ledger,
        seated,
      );
    });
    return { state, channel: opened.then(({ channel }) => channel) };
  }

  private logicalAgent(
    key: string,
    execution: AgentExecution,
    session: HarnessSession,
    endpoint: string,
    launcher: string,
    ledger: AgentLedger,
    seated?: Pick<SeatedAgent, "writeBack">,
  ): LogicalAgent {
    const agent = new LogicalAgent({
      key,
      runDir: this.options.runDir,
      messaging: this.#messaging,
      tools: this.#tools,
      messageOwner: (scope) => this.#messageOwner(scope),
      execution,
      session,
      slots: this.options.slots,
      ops: this.options.ops,
      endpoint,
      launcher,
      deadline: this.options.deadline,
      ledger,
      progress: this.options.progress,
      recordTurn: this.options.recordTurn,
      events: this.options.events,
      sessionsKnown: (sessions, operation) =>
        this.options.sessionLines.known(key, sessions, {
          ...(operation === undefined ? {} : { operation }),
          ...this.placeOf(key),
        }),
      track: (promise) => this.track(promise),
      isRunClosing: () => this.#closed || this.#cleanupFailures.length > 0,
      checkOperation: () => this.options.stages.checkOperation(),
      cleanupUnresolved: (reason) => {
        const error = new Error(reason);
        this.#cleanupFailures.push(error);
        this.options.failRun(error);
      },
      livenessPolicy: this.options.livenessPolicy,
      ...(this.options.eventWaits ? { turns: this.#turnsOf(key, this.options.eventWaits) } : {}),
      fork: (spec, take, settings) => this.forkAgent(key, spec, take, settings),
      close: (reason) => {
        try {
          return this.stopAgent(key, reason, "close()");
        } catch (error) {
          return Promise.reject(error);
        }
      },
      keepPane: () => this.#agents.get(key)?.identity.asked?.keepPane,
      keepAlive: () => this.#agents.get(key)?.keepAlive,
      defaultWindowMs: this.options.defaultWindowMs ?? DEFAULT_WINDOW_MS,
      windowsClosed: () => this.#windowsClosed,
      now: this.options.now,
      // Its socket is its authority: a kept agent's harness lives on, and must not answer.
      revoke: () =>
        this.#agents
          .get(key)
          ?.channel.then((channel) => channel?.close())
          .catch(() => undefined),
      ...(seated
        ? {
            // A turn may have refreshed the agent's credential; the operator's copy follows it.
            afterOperation: () =>
              seated
                .writeBack()
                .catch((error) => this.options.onLog?.(`agent ${key}: ${messageOf(error)}`)),
          }
        : {}),
    });
    this.#logical.set(key, agent);
    return agent;
  }

  /**
   * A new agent on a copy of `parentKey`'s session (ADR 0009). Its key is taken now, so two forks or
   * a fork and an open of one key never build two agents; `take` queues the native fork in the
   * parent's operations, and the child opens after it, so its opening never holds them.
   */
  private forkAgent(
    parentKey: string,
    spec: AgentForkSpec,
    /**
     * Queues the native fork, or its copy `into` another home, within the fork's `deadline`; or why
     * its host cannot fork.
     */
    take: TakeFork | string,
    /** The parent's settings once every `set` queued before the fork has run. */
    parentSettings: AgentExecution,
    /** A parent the run never opened: the session it was started from. */
    unopened?: AgentEntry,
  ): Promise<AgentRef> {
    if (this.#closed || this.#cleanupFailures.length) throw new Error("workflow context is closed");
    const scope = scopes.getStore();
    scope?.assertAccepting();
    this.options.stages.checkOperation();
    if (this.#caller?.key === spec.key) {
      throw new Error(`agent ${spec.key} is the calling session; it is not opened`);
    }
    this.#assertFreeKey(spec.key, "an agent");
    this.options.ops.claim(spec.key, "agent");
    // Out before the clone, which throws on a handler, and out of the spec a repeat is compared by.
    // A bound is the call's, not the fork's: a repeat with another is the same fork.
    const { tools, timeout, ...given } = spec;
    const forkSpec = structuredClone(forkSpecOf(given));
    if (forkSpec.pane !== undefined) forkSpec.pane = storedPane(forkSpec.pane);
    const deadline = boundedDeadline(timeout, scope?.deadline ?? this.options.deadline);
    assertDeadline(deadline);
    // A fork of the calling session is one whichever way it was asked for.
    const from = unopened || this.#caller?.key === parentKey ? CALLING : parentKey;
    if (from === CALLING && tools !== undefined)
      throw new Error(`agent ${spec.key}: a fork of the calling session takes no tools`);
    const existing = this.#agents.get(spec.key);
    if (existing) {
      if (existing.stopped !== undefined) throw stoppedError(spec.key, existing.stopped);
      const forked = existing.identity.forkedFrom;
      if (forked?.parent !== from || !isDeepStrictEqual(forked.spec, forkSpec)) {
        throw new Error(`agent ${spec.key} is already open, not as this fork of ${from}`);
      }
      this.#tools.reopen(spec.key, tools);
      const attached = this.track(waitForDeadline(existing.state, deadline));
      scope?.track(attached);
      return attached;
    }
    const parent = unopened ?? this.#agents.get(parentKey)!;
    const opening = parent.opening!;
    if (typeof take === "string") throw new Error(take);
    // The parent's tools, with the handlers they have now, unless it gives its own.
    this.#tools.give(spec.key, tools ?? this.#tools.of(parentKey));
    const sandboxed = parent.identity.sandbox !== undefined || this.options.sandboxes.hasRunSandbox;
    // A parent with a harness home of its own has its session copied out, and the fork made in the
    // child's home: anything added to the parent's would be read as the parent's.
    const copy =
      sandboxed || opening.accounted.home !== undefined
        ? join(workDir(this.options.runDir), "forks", randomUUID())
        : undefined;
    const forkFailure = (error: unknown) =>
      forkLimitPassed(error, from === CALLING ? CALLING : `agent ${parentKey}`, spec.key);
    const execution = withKnownEffort(forkExecution(parentSettings, forkSpec.runtime));
    // A fork of the calling session is an agent the run opened, on the model the session's files
    // show, which the fork reads: `""` until then (ADR 0010).
    const ofCaller = execution.caller === true;
    delete execution.caller;
    const headless = placementOf(execution) === "headless";
    checkPaneOptions(spec.key, forkSpec, { headless, sandboxed });
    const identity: AgentIdentity = {
      execution,
      cwd: parent.identity.cwd,
      ...(forkSpec.instructions === undefined ? {} : { instructions: forkSpec.instructions }),
      ...(parent.identity.skills ? { skills: parent.identity.skills } : {}),
      ...(parent.identity.sandbox === undefined ? {} : { sandbox: parent.identity.sandbox }),
      forkedFrom: { parent: from, spec: forkSpec },
      ...(forkSpec.pane === undefined ? {} : { pane: forkSpec.pane }),
      asked: paneAsked(forkSpec.pane, this.options.panes, !headless && !sandboxed),
    };

    this.options.progress.agentOpened(spec.key, scope?.group);
    const sessions: AgentSessions = { launcher: new Set(), forks: [], parent: opening.sessions };
    opening.sessions.forks.push(sessions);
    let forkedAt: number | undefined;
    const accounted: AccountedAgent = {
      key: spec.key,
      execution,
      cwd: identity.cwd,
      sessions: () => reportedSessions(sessions),
      forkedAt: () => forkedAt,
    };
    const besideAtFork = this.besideFallback(identity.asked?.layout, deadline);
    let continues: NativeFork | undefined;
    // The fork is asked for now, in the parent's queue; the child opens once it is made. One that
    // was not made leaves nothing behind: its key may be forked again, after the parent's turn.
    const forked = take(deadline, copy === undefined ? undefined : { directory: copy })
      .then(({ native: fork, after }) => {
        if (ofCaller) {
          if (!fork.model) throw new Error(`agent ${parentKey}'s fork named no model to run on`);
          // The one object its identity, ledger and activation all hold, before it activates.
          execution.model = fork.model;
        }
        continues = fork;
        forkedAt = Date.now();
        this.options.progress.agentForked(spec.key, from);
        this.options.events.event({
          kind: "agent-forked",
          agent: spec.key,
          from: from === CALLING ? (this.#caller?.key ?? null) : from,
          after,
        });
        return fork;
      })
      .catch((error: unknown) => {
        if (this.#agents.get(spec.key)?.opening?.sessions === sessions) {
          this.#agents.delete(spec.key);
          this.options.progress.agentDropped(spec.key);
        }
        opening.sessions.forks.splice(opening.sessions.forks.indexOf(sessions), 1);
        throw forkFailure(error);
      });
    const sources = parent.identity.skills;
    const forkOpening: AgentOpening = {
      spec: {
        key: spec.key,
        runtime: execution,
        ...(parent.identity.sandbox === undefined
          ? {}
          : { sandbox: parent.identity.sandbox as AgentOpenSpec["sandbox"] }),
      },
      execution,
      deadline,
      sessions,
      ledger: this.options.ledger.agent(accounted),
      ...(sources ? { skills: sources } : {}),
      ...(sandboxed && copy ? { carried: { parent: parentKey, forked, copy } } : {}),
      activation: (cwd, seated, given, home) => ({
        key: spec.key,
        deadline: harnessDeadline(deadline),
        cwd,
        execution,
        ...(forkSpec.instructions === undefined ? {} : { instructions: forkSpec.instructions }),
        ...(seated ? { occupant: seated.occupant } : {}),
        ...(seated?.webSearch ? { webSearch: true } : {}),
        ...this.boxed(),
        ...(given ? { skills: given } : {}),
        ...(home ? { home } : {}),
        ...(continues ? { continues } : {}),
        ...identity.asked,
      }),
      // The target as it stands when `fork` is called, waited for once the fork is made.
      layoutFallback: forked.then(besideAtFork, () => undefined),
    };
    let skills: Promise<PlacedSkills | undefined> = Promise.resolve(undefined);
    let opened: { state: Promise<LogicalAgent>; channel: Promise<ResultChannel> };
    if (sandboxed) {
      forked.catch(() => undefined);
      opened = this.openSandboxedAgent(forkOpening, identity.cwd, accounted);
    } else {
      // On the host, its parent's copy of its skills, the same files at the same paths: its
      // context is its parent's, skills included, and so is its cache. A home of its own, codex's
      // for skills, holds the same skills and the parent's session copied in.
      skills = forked.then(async () => {
        if (copy) return this.placeHostSkills(spec.key, execution, identity.cwd, sources, copy);
        if (!sources) {
          this.options.skills.record(spec.key, "operator");
          return undefined;
        }
        this.options.skills.record(spec.key, await this.options.skills.resolve(sources));
        const placed = await opening.skills;
        return placed ? { given: placed.given } : undefined;
      });
      skills.catch(() => undefined);
      opened = this.openHostAgent(forkOpening, identity.cwd, accounted, skills);
    }
    const { channel } = opened;
    const state = opened.state.catch((error: unknown) => {
      throw forkFailure(error);
    });
    // Once the child's home holds it, or it never will, the copy has served.
    if (copy) {
      void state
        .catch(() => undefined)
        .finally(() => rm(copy, { recursive: true, force: true }).catch(() => undefined));
    }
    const ownedState = this.track(state);
    this.agentOpened(ownedState, accounted, { fork: true });
    this.#agents.set(spec.key, {
      identity,
      opening: { sessions, accounted, skills },
      state: ownedState,
      channel: channel.then(
        (opened) => opened,
        () => undefined,
      ),
    });
    const activated = this.track(waitForDeadline(ownedState, deadline));
    scope?.track(activated);
    return activated;
  }

  /** Once it is open, where its native files are: a sandboxed agent's are known only then. */
  private agentOpened(
    state: Promise<LogicalAgent>,
    accounted: AccountedAgent,
    as?: { caller: true } | { fork: true },
  ): void {
    state.then(
      () => {
        const entry = this.#agents.get(accounted.key);
        const skills = this.options.skills.of(accounted.key);
        const pane = entry && paneOf(entry);
        const seat = this.options.sandboxes.admitted(accounted.key);
        this.options.events.event({
          kind: "agent-opened",
          agent: accounted.key,
          callPath: [],
          harness: accounted.execution.harness,
          cwd: accounted.cwd,
          ...(accounted.home === undefined ? {} : { home: accounted.home }),
          ...(seat ? { sandbox: seat.sandbox, domains: seat.domains } : {}),
          ...(as && "caller" in as ? { caller: true } : {}),
          ...(skills
            ? {
                skills: {
                  skills: skills.skills,
                  ...(skills.home === undefined ? {} : { home: skills.home }),
                },
              }
            : {}),
          ...(pane ? { pane } : {}),
        });
        // A fork's session is made before its first operation names it.
        if (!as || !("fork" in as)) return;
        const { harness } = accounted.execution;
        this.options.sessionLines.known(
          accounted.key,
          accounted.sessions().map((id) => ({ harness, id })),
          this.placeOf(accounted.key),
        );
      },
      () => undefined,
    );
  }

  private bundle(): Promise<string> {
    this.#bundle ??= buildAgentBundle();
    const building = this.#bundle;
    // A build that failed is tried again by the next agent, not remembered.
    building.catch(() => {
      if (this.#bundle === building) this.#bundle = undefined;
    });
    return building;
  }

  /**
   * Why a pane can't go beside the agent `layout` names, where the engine knows: that agent
   * is not open now, or has no pane awf places. The wait it returns waits for a target still
   * opening, so its pane is there to split.
   */
  private besideFallback(
    layout: PaneLayout | undefined,
    deadline: AbsoluteDeadline | undefined,
  ): () => Promise<string | undefined> {
    const known = (reason: string | undefined) => () => Promise.resolve(reason);
    const target = besideOf(layout);
    if (target === undefined) return known(undefined);
    if (this.#caller?.key === target) {
      return known(`${target} is the calling session, whose pane is the operator's`);
    }
    const entry = this.#agents.get(target);
    if (!entry) return known(`${target} is not open`);
    if (entry.stopped !== undefined) return known(`${target} was stopped`);
    if (placementOf(entry.identity.execution) === "headless") return known(`${target} is headless`);
    if (entry.identity.sandbox !== undefined) {
      return known(`${target} runs in a sandbox, whose panes are in its own Herdr`);
    }
    // Registered before this agent, so it can't be waiting on this one in turn.
    return () =>
      waitForDeadline(entry.state, deadline).then(
        () => (entry.stopped === undefined ? undefined : `${target} was stopped`),
        () => `${target} did not open`,
      );
  }

  /** Where each TUI agent's pane went, as its host reported it, in the order opened. */
  panes(): AgentPaneRecord[] {
    return [...this.#agents].flatMap(([agent, entry]) => {
      const pane = paneOf(entry);
      return pane ? [{ callPath: [], agent, ...pane }] : [];
    });
  }

  /**
   * Where an agent's sessions live, once it is known: its own harness home, the sandbox that home is
   * in, and the skills its harness was given, which `awf open` reopens (story 042).
   */
  private placeOf(key: string): SessionPlace {
    const home = this.#agents.get(key)?.opening?.accounted.home;
    const sandbox = this.options.sandboxes.sessionSandbox(key);
    const skills = this.#givenSkills.get(key);
    return {
      ...(home === undefined ? {} : { home }),
      ...(sandbox ? { sandbox } : {}),
      ...(skills ? { skills: { names: [...skills.names], directory: skills.directory } } : {}),
    };
  }

  /** A session an agent's `wfa` named: recorded at once, less one a fork or parent holds. */
  private launcherReported(
    key: string,
    harness: HarnessKind,
    sessions: AgentSessions,
    id: string,
  ): void {
    sessions.launcher.add(id);
    this.options.sessionLines.known(
      key,
      reportedSessions(sessions).map((session) => ({ harness, id: session })),
      this.placeOf(key),
    );
  }

  /**
   * Every agent's sessions as its close left them: one that moved in a compaction or fork at close,
   * or that its harness saw after its last operation, is what the next continue resumes.
   */
  recordSessions(): void {
    for (const [key, entry] of this.#agents) {
      if (!entry.opening) continue;
      const { harness } = entry.opening.accounted.execution;
      this.options.sessionLines.known(
        key,
        reportedSessions(entry.opening.sessions).map((id) => ({ harness, id })),
        this.placeOf(key),
      );
    }
  }

  /** A reopened agent names the sandbox it runs in, or none: a different one is a conflict. */
  private async assertSameSandbox(
    key: string,
    existing: AgentIdentity,
    sandbox: unknown,
  ): Promise<void> {
    if (!(await this.options.sandboxes.same(key, existing.sandbox, sandbox, existing.cwd))) {
      conflict(key, "sandbox");
    }
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.#inFlight.add(promise);
    promise.finally(() => this.#inFlight.delete(promise)).catch(() => undefined);
    return promise;
  }
}

/** An agent's pane as its workflow wrote it and as its host placed it; undefined for no pane. */
function paneOf(entry: AgentEntry): Omit<AgentPaneRecord, "callPath" | "agent"> | undefined {
  const placed = entry.opening?.sessions.harness?.pane?.();
  if (!placed) return undefined;
  const { pane } = entry.identity;
  return { ...(pane === undefined ? {} : { pane }), placed };
}

/** A sleep's time, checked where it is given. */
function checkedWhen(when: unknown): string | Date {
  if (when instanceof Date || typeof when === "string") return when;
  if (timedOf(when)?.kind === "at")
    throw new Error(
      "sleep is for a duration or a Date; wf.at() is a select's branch, read at each of its waits",
    );
  throw new Error('sleep is for a duration, "2h", or until a Date');
}

/** Receive's options as given, checked: what a typed caller can't get wrong, a plain one can. */
function receiveLabel(options: unknown): string | undefined {
  if (options === undefined) return undefined;
  if (typeof options !== "object" || options === null) throw new Error("receive takes { label? }");
  // `take: "all"` was the default, so only "oldest" asked for what receive no longer does.
  const { take } = options as { take?: unknown };
  if (take !== undefined && take !== "all")
    throw new Error(
      "receive takes every event not yet acknowledged; wf.select takes one at a time",
    );
  if ("until" in options)
    throw new Error("receive has no until: a timer, wf.timer(name, when), wakes it");
  return labelOf((options as WaitOptions).label);
}

/** A wait's label, a function's asked now. */
function labelOf(label: unknown): string | undefined {
  const given = typeof label === "function" ? label() : label;
  if (given !== undefined && typeof given !== "string")
    throw new Error("a wait's label is a string, or a function that returns one");
  return given;
}

/** A wait's branches, by name, checked: a race may give a duration where a select may not. */
function branchesOf(what: string, branches: unknown, durations: boolean): [string, unknown][] {
  if (typeof branches !== "object" || branches === null || Array.isArray(branches))
    throw new Error(`${what} takes its branches as an object, { name: source }`);
  const entries = Object.entries(branches);
  if (entries.length === 0) throw new Error(`${what} has no branches: it would never return`);
  if ("key" in branches) throw new Error(`${what}: no branch is named key, which the answer uses`);
  for (const [branch, source] of entries)
    if (typeof source === "string" && !durations)
      throw new Error(`${what}'s ${branch} is a duration: a timer in a loop is wf.timer()'s`);
  return entries;
}

/** What a race's timer is given in place of each timed source. */
const TIMER_WHEN: Record<TimedSource["kind"], string> = { at: "date", every: '"30m"' };

/** What `source` takes, as a branch gives it. */
function sourceTake(what: string, branch: string, source: unknown): WaitTake {
  const take = takeOf(source);
  if (take) return take;
  const timed = timedOf(source);
  if (timed)
    throw new Error(
      `${what}'s ${branch} is wf.${timed.kind}(), a select's: a race answers once, so it takes a timer, wf.timer(name, ${TIMER_WHEN[timed.kind]})`,
    );
  if (isStartedTurn(source))
    throw new Error(
      `${what}'s ${branch} is a started turn: name its agent, { ${branch}: agent }, which has at most one`,
    );
  throw new Error(`${what}'s ${branch} is not a source: a timer, a signal, or an agent`);
}

/** The sources only a run of a workflow with events hears. */
const HEARD_WITH_EVENTS: ReadonlySet<string> = new Set(["agent:ended", "participant:reply"]);

/** One of the workflow's own events, by name, as a source. */
function signalSource(name: string, declared: ReadonlySet<string>): unknown {
  if (typeof name !== "string")
    throw new Error(
      `a signal is one of the workflow's declared events, by name; not ${String(name)}`,
    );
  if (!declared.has(name))
    throw new Error(
      declared.size === 0
        ? `signal ${name}: the workflow declares no events`
        : `signal ${name}: the workflow declares no such event; its events are ${[...declared].join(", ")}`,
    );
  const awf = awfEventOf(name);
  if (awf?.kind === "ended")
    throw new Error(
      `signal ${name}: an agent's end is waited on by naming the agent, { done: ${awf.key} }, not a signal`,
    );
  // `in.jsonl` keeps a reply under its record name, from the participant's key.
  const take = awf ? { name: "participant:reply", from: awf.key } : { name };
  return signalOf({ name }, take);
}

/** Timer `name`'s source. */
function timerSource(waits: RunWaits, name: string, due: string): Timer {
  return source(
    { name, due, cancel: () => waits.cancelTimer(name) },
    { name: "timer:due", from: name },
  ) as unknown as Timer;
}

/** A stage's one line, which a summary that throws leaves out rather than failing the stage. */
function summaryOf(
  name: string,
  options: StageOptions<JsonValue> | undefined,
  value: JsonValue | undefined,
  log: Warn | undefined,
): string | undefined {
  if (!options?.summary || value === undefined) return undefined;
  try {
    return String(options.summary(value));
  } catch (error) {
    log?.(`awf: stage ${name}'s summary failed: ${messageOf(error)}`, undefined, name);
    return undefined;
  }
}

type Warn = (message: string, fields?: JsonObject, stage?: string) => void;

/**
 * A fork past the engine's limit for it, as it is taken or as a copy activates, fails as a fork,
 * naming it: a `DeadlineExceededError` is only a deadline the run, a scope or the call set.
 */
function forkLimitPassed(error: unknown, parent: string, key: string): unknown {
  if (!(error instanceof ForkLimitError)) return error;
  return new Error(
    `the fork of ${parent} as ${key} took longer than ${error.limitMs / 1000}s, the engine's limit for a fork`,
  );
}

function pick<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(
    keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])),
  ) as Pick<T, K>;
}

/**
 * A stage's value as it is recorded and handed back: through JSON, as a continue reads it, and
 * checked by its `result`. A stage without one returns nothing.
 */
function stageValue(
  name: string,
  options: StageOptions<JsonValue> | undefined,
  value: unknown,
): JsonValue | undefined {
  if (!options) {
    if (value === undefined) return undefined;
    throw new Error(
      `stage ${name} has no result schema, so it returns nothing, and it returned a value`,
    );
  }
  let text: string | undefined;
  try {
    text = value === undefined ? undefined : JSON.stringify(value);
  } catch (error) {
    throw new Error(`stage ${name}'s value is not JSON: ${messageOf(error)}`);
  }
  if (text === undefined) {
    throw new Error(`stage ${name} returned nothing; its result expects a value`);
  }
  const recorded = JSON.parse(text) as JsonValue;
  const errors = validate(parseJsonSchema(options.result), recorded);
  if (errors.length > 0) {
    throw new Error(`stage ${name}'s value does not fit its result: ${formatErrors(errors)}`);
  }
  return recorded;
}

/**
 * The parent's harness, model and effort, in the placement and at the effort the fork names, else
 * its parent's.
 */
function forkExecution(parent: AgentExecution, runtime: ForkRuntime = {}): AgentExecution {
  const { placement: _placement, ...target } = parent;
  const choice = runtime.placement === undefined ? parent : runtime;
  return {
    ...target,
    ...(runtime.effort === undefined ? {} : { effort: runtime.effort }),
    ...storedPlacement(choice),
  };
}

const FORK_RUNTIME_FIELDS = ["placement", "effort"] as const;

/** A fork's spec, its `runtime` checked: what a typed caller can't get wrong, a plain one can. */
function forkSpecOf(spec: CallerForkSpec): CallerForkSpec {
  const { runtime, ...rest } = spec;
  // Removed in 0.1.0-beta.6; refused, as the fork would run otherwise than written.
  const flat = FORK_RUNTIME_FIELDS.filter(
    (field) => (rest as Record<string, unknown>)[field] !== undefined,
  );
  if (flat.length > 0)
    throw new Error(
      `agent ${spec.key}: a fork's ${flat.join(", ")} ${flat.length === 1 ? "goes" : "go"} in its runtime: fork({ key, runtime: { ${flat.join(", ")} } })`,
    );
  if (runtime === undefined) return rest;
  if (typeof runtime !== "object" || runtime === null || Array.isArray(runtime)) {
    throw new Error(
      `agent ${spec.key}: a fork's runtime is { placement?, effort? }, not ${JSON.stringify(runtime)}`,
    );
  }
  // A workflow is untyped JavaScript at run time; a harness or model asked for must not be dropped.
  const others = Object.keys(runtime).filter(
    (field) =>
      !(FORK_RUNTIME_FIELDS as readonly string[]).includes(field) &&
      (runtime as Record<string, unknown>)[field] !== undefined,
  );
  if (others.length > 0) {
    throw new Error(
      `agent ${spec.key}: a fork continues its parent's session on its harness and model; its runtime takes placement and effort, not ${others.join(", ")}`,
    );
  }
  const given = definedFields({
    placement: runtime.placement,
    effort: runtime.effort,
  });
  return Object.keys(given).length === 0 ? rest : { ...rest, runtime: given };
}

function definedFields<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function constrainExistingExecution(
  selection: RuntimeSelection,
  existing: AgentExecution,
): AgentExecution {
  if (typeof selection === "string") {
    return constrainExistingExecution({ alias: selection }, existing);
  }
  if ("alias" in selection) {
    if (existing.alias !== selection.alias) {
      throw new Error(`existing agent does not use runtime alias ${selection.alias}`);
    }
    for (const field of ["harness", "model"] as const) {
      const required = selection[field];
      if (required !== undefined && !isDeepStrictEqual(required, existing[field])) {
        throw new Error(`existing agent does not satisfy required ${field}`);
      }
    }
  } else if (selection.harness !== existing.harness || selection.model !== existing.model) {
    throw new Error("existing agent uses a different runtime configuration");
  }
  // As opened: a `set` since does not change what reopening it compares with.
  if (selection.effort !== undefined && selection.effort !== existing.effort) {
    throw new Error("existing agent was opened at a different effort");
  }
  knownPlacement(selection);
  const placed = placementOf(existing);
  if (selection.placement !== undefined && placementOf(selection) !== placed) {
    throw new Error("existing agent uses a different placement");
  }
  return existing;
}

function assertCompatibleAgent(
  key: string,
  existing: AgentIdentity,
  requested: AgentIdentity,
  spec: AgentOpenSpec,
): void {
  if (!isDeepStrictEqual(existing.execution, requested.execution)) conflict(key, "runtime");
  if (spec.cwd !== undefined && existing.cwd !== requested.cwd) conflict(key, "cwd");
  if (spec.skills !== undefined && !isDeepStrictEqual(existing.skills, requested.skills)) {
    conflict(key, "skills");
  }
  for (const field of ["instructions", "pane"] as const) {
    if (spec[field] !== undefined && !isDeepStrictEqual(existing[field], requested[field])) {
      conflict(key, field);
    }
  }
}

function conflict(key: string, field: string): never {
  throw new Error(`agent ${key} is already open with different ${field}`);
}

function stoppedError(key: string, reason: string): Error {
  return new Error(`agent ${key} was stopped (${reason}); its key is not opened again`);
}

/** Each agent's latest `session` line: what an event run's continue reopens it on. */
export function keptSessionsOf(sessions: RunView["sessions"]): Map<string, NativeFork> {
  return new Map(
    Object.values(sessions.latest).map((line) => [
      line.agent,
      { harness: line.harness, sessionRef: line.session },
    ]),
  );
}
