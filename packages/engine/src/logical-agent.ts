import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { PARTICIPANT } from "@agentswf/contract/participant";
import type { AgentOp, TurnRecord } from "@agentswf/contract/records";
import { type JsonSchema, parseJsonSchema } from "@agentswf/contract/schema";
import {
  type AbsoluteDeadline,
  type AgentEnded,
  type AgentEndOf,
  type AgentExecution,
  type AgentForkSpec,
  type AgentKey,
  type AgentRef,
  type AgentRunStructuredSpec,
  type AgentRunTextSpec,
  type AgentStartSpec,
  type CompactionId,
  type CompactSpec,
  DeadlineExceededError,
  type EventLike,
  isJsonValue,
  type JsonValue,
  type KeepPane,
  type NativeSessionRef,
  type OperationRecord,
  type OutputSchema,
  placementOf,
  type RunResult,
  type SettingsSpec,
  type Source,
  type StartedTurn,
  type Taken,
  type Timeout,
  type TurnId,
  type TurnOutcome,
} from "@agentswf/contract/workflow";
import { effortRefusal, findHarness, settingsRefusal, withinForkLimit } from "@agentswf/harness";
import type {
  AuthoredMessage,
  AuthoredTurn,
  HarnessReleaseDisposition,
  HarnessSession,
  HarnessTurn,
  HarnessTurnOutcome,
  NativeFork,
  SessionCopy,
  SessionSettings,
} from "@agentswf/harness/adapter";
import {
  boundedDeadline,
  CLEANUP_GRACE_MILLISECONDS,
  earlierDeadline,
  harnessDeadline,
  scheduleAt,
  waitForDeadline,
} from "./deadlines";
import { messageOf } from "./errors";
import { type ExecutionScope, scopes, tagsOf } from "./execution-scope";
import { inTimeoutHandler, type KeepAlive } from "./keep-alive";
import { superviseMessageOperation } from "./message-operation";
import type { Delivery, Messaging, OperationEnd } from "./messaging/messaging";
import type { Scope as MessagingScope } from "./messaging/routes";
import { createOperationEvents } from "./operation-events";
import {
  type LivenessEvent,
  type LivenessPolicy,
  type OperationMessages,
  type OperationStop,
  type SupervisedOutcome,
  superviseOperation,
} from "./operation-liveness";
import { type OpIds, writeScreen } from "./ops";
import { keepsPane } from "./pane-layout";
import type { ResultSlotRegistry } from "./result-slots";
import type { RunEventLog } from "./run-event-log";
import { matches, type RestoredTurn } from "./run-policy/waits";
import type { RunProgress } from "./run-progress";
import type { AgentLedger, OperationTags } from "./run-usage";
import { QUOTING_RULE, simpleInput, takesText, usageLine } from "./simple-input";
import { asSource } from "./sources";
import { outsideTools, refusedInTool, type ToolCalls, toolsLesson } from "./tools";
import { unrunUsage } from "./turn-ends";

/** How long after a pane's turn ends its receipt may still be read from the session's file. */
const RECEIPT_GRACE_MS = 10_000;

/** A fork asks no model: it copies a session file, in seconds (F7). */
export const FORK_TIMEOUT_MS = 60_000;

// What a wait takes of it is type-only, and `asSource` marks it at run time.
export interface LogicalAgent extends Source<Taken<AgentEnded>> {}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: the interface adds a type-only member.
export class LogicalAgent implements AgentRef {
  readonly [PARTICIPANT] = true as const;
  readonly #operationStops = new Set<(stop: OperationStop) => Promise<void>>();
  /** Its settings now; see `AgentRef.execution`. */
  #execution: AgentExecution;
  /** What each `set` queued and not yet settled changes, in queue order. */
  readonly #pendingSets: SettingsChange[] = [];
  #tail: Promise<void> = Promise.resolve();
  /** How its last operation ended, which `keepPane: "on-failure"` reads. */
  #last: TurnOutcome<never>["kind"] | undefined;
  #closed = false;
  #closePromise: Promise<void> | undefined;
  #sessionClosed = false;
  /** Why it closed, once it has. */
  #closedReason: string | undefined;
  /** The operation delivered last, which a fork taken now is copied after. */
  #lastOperation: string | undefined;
  /** Operations queued or running: a message waits for them rather than waking it. */
  #queued = 0;
  /** An operation of its own has been delivered: a message to it continues its session. */
  #hasRun = false;
  /** A turn, not only a compaction, has been delivered. */
  #hasTurn = false;
  /** Supervisors of its open operation, woken when something arrives for it. */
  readonly #watchers = new Set<() => void>();
  /** When its last turn this attempt that opens a window ended. */
  #lastEnd: number | undefined;
  /** A turn that opens a window ended since its `onTimeout` was last called. */
  #timeoutOwed = false;

  constructor(
    private readonly options: {
      key: string;
      runDir: string;
      messaging: Messaging;
      tools: ToolCalls<ExecutionScope>;
      /**
       * What owns a message operation a route in `scope` opens: its stage, or the attempt outside
       * any stage. Undefined once that scope has closed: nothing opens for it then.
       */
      messageOwner(
        scope: MessagingScope,
      ): { stage?: ExecutionScope; adopt(operation: Promise<unknown>): void } | undefined;
      execution: AgentExecution;
      session: HarnessSession;
      /** Its session held turns when it opened: a kept one, a fork's copy or the operator's. */
      remembers: boolean;
      slots: ResultSlotRegistry;
      /** Numbers its operations, `{key}.{n}`. */
      ops: OpIds;
      endpoint: string;
      /** The path this agent is told to run; see `installAgentLauncher`. */
      launcher: string;
      deadline: AbsoluteDeadline | undefined;
      ledger: AgentLedger;
      progress: RunProgress;
      recordTurn: RecordTurn;
      events: RunEventLog;
      /** Records the sessions it is seen with, in `operation` when one is named. */
      sessionsKnown(sessions: readonly NativeSessionRef[], operation?: string): void;
      track<T>(promise: Promise<T>): Promise<T>;
      isRunClosing(): boolean;
      /** Throws when no turn may start: the attempt is looking on for values it needs. */
      checkOperation(): void;
      cleanupUnresolved(reason: string): void;
      livenessPolicy?: LivenessPolicy;
      /** After each operation settles, whatever its outcome. */
      afterOperation?(): Promise<void>;
      turns?: LogicalAgentTurns;
      /**
       * Opens `spec`'s agent on the native fork `take` queues in this agent's operations, at
       * `settings`, this agent's once the operations before the fork have run.
       */
      fork(
        spec: AgentForkSpec,
        take: TakeFork | string,
        settings: AgentExecution,
      ): Promise<AgentRef>;
      /** The workflow ends it: the run tears it down and its key is not opened again. */
      close(reason: string | undefined): Promise<boolean>;
      /** As the operator gave it; decides, at close, whether its pane stays. */
      keepPane(): KeepPane | undefined;
      /** As the workflow's last open of it gave it. */
      keepAlive(): KeepAlive | undefined;
      /** Its window when `keepAlive` gives no `window`. */
      defaultWindowMs: number;
      /** Its run was asked to park: it holds no window. */
      windowsClosed(): boolean;
      /** The run's time, which its window is measured on. */
      now: () => number;
      /** Closes its result channel, once its pane is kept. */
      revoke(): Promise<void> | undefined;
    },
  ) {
    this.#execution = options.execution;
    asSource(this, { name: "agent:ended", from: options.key });
    // A turn an earlier attempt started whose end no wait took is this agent's turn again.
    const restored = options.turns?.restored();
    if (restored)
      this.#started = {
        ref: turnRef(restored.turn, async () => false),
        meta: restored.meta,
        ended: true,
        done: Promise.resolve(),
      };
  }

  get key(): string {
    return this.options.key;
  }

  get execution(): AgentExecution {
    return this.#execution;
  }

  get fresh(): boolean {
    return !this.options.remembers && !this.#hasTurn;
  }

  get launcher(): string {
    return this.options.launcher;
  }

  /** It can confirm what a pane was sent, as waiting in a pane needs. */
  get confirmsDelivery(): boolean {
    return this.options.session.supportsWaiting === true;
  }

  get busy(): boolean {
    return this.#queued > 0;
  }

  async idle(): Promise<void> {
    while (this.busy) await this.#tail;
  }

  get hasRun(): boolean {
    return this.#hasRun;
  }

  get sessionClosed(): boolean {
    return this.#sessionClosed;
  }

  get closedReason(): string | undefined {
    return this.#closed ? (this.#closedReason ?? "closed") : undefined;
  }

  /** The end of its window while one is open; a closed agent holds none. */
  liveUntil(now = this.options.now()): number | undefined {
    const keepAlive = this.options.keepAlive();
    if (this.#closed || !keepAlive || this.#lastEnd === undefined || this.options.windowsClosed())
      return undefined;
    const until = this.#lastEnd + (keepAlive.windowMs ?? this.options.defaultWindowMs);
    return until > now ? until : undefined;
  }

  /**
   * Its `onTimeout`, once its window has passed with it idle and a turn owed it, taken: it isn't
   * due again until another turn ends.
   */
  takeTimeout(now = this.options.now()): KeepAlive["onTimeout"] {
    const onTimeout = this.options.keepAlive()?.onTimeout;
    if (!onTimeout || !this.#timeoutOwed || this.#closed || this.busy || this.#started)
      return undefined;
    if (this.liveUntil(now) !== undefined) return undefined;
    // Once after a park: an `onTimeout` whose turn would owe another would keep the run from parking.
    if (this.options.windowsClosed()) {
      if (this.#parkTimedOut) return undefined;
      this.#parkTimedOut = true;
    }
    this.#timeoutOwed = false;
    return onTimeout;
  }
  #parkTimedOut = false;

  /**
   * Something arrived for it: its open operation's supervisor looks again, and an agent with
   * nothing queued wakes for a held message, in a message operation.
   */
  messagesChanged(): void {
    for (const wake of this.#watchers) wake();
    // A started turn holds messages until a wait has taken its end.
    if (this.#queued > 0 || this.#started || this.#closed || this.options.isRunClosing()) return;
    const opening = this.options.messaging.opening(this.key);
    if (opening) this.startMessageOperation(opening.scope);
  }

  /** The turn `start()` began, until a wait takes its end. */
  #started: { ref: StartedTurn; meta: JsonValue; ended: boolean; done: Promise<void> } | undefined;
  /** While `start()` hands its turn to `run()`, which refuses one otherwise. */
  #launching = false;
  /** Each running turn's own stop, by its id: what a started turn's `cancel()` stops. */
  readonly #stopsByTurn = new Map<string, (stop: OperationStop) => Promise<void>>();
  /** Started turns cancelled while still queued behind other work: they settle cancelled. */
  readonly #cancelledTurns = new Map<string, string>();

  get turn(): StartedTurn | null {
    return this.#started?.ref ?? null;
  }

  /** Whether a started turn is set: messages wait, and awaited replies are refused. */
  get hasStartedTurn(): boolean {
    return this.#started !== undefined;
  }

  /** A wait took this turn's end: the agent takes other work again. */
  endTaken(turn: TurnId): void {
    if (this.#started?.ref.id !== turn) return;
    this.#started = undefined;
    this.messagesChanged();
  }

  /** Cancels a started turn still running and waits for its end: the code returned or threw. */
  async endStarted(reason: string): Promise<void> {
    const started = this.#started;
    if (!started || started.ended) return;
    await started.ref.cancel(reason);
  }

  async start(spec: AgentStartSpec): Promise<StartedTurn> {
    const { turns } = this.options;
    if (!turns)
      throw new Error(
        `agent ${this.key}: start() is for a workflow with events, at whose waits its end arrives; run() waits for the end here`,
      );
    if (this.#closed) throw new Error("logical agent is closed");
    turns.checkDeclared();
    const inTool = refusedInTool(this.key, "start()");
    if (inTool) throw inTool;
    const scope = scopes.getStore();
    if (scope !== undefined)
      throw new Error(
        `agent ${this.key}: start() is called at the run's root, as a turn not awaited would outlive a stage or a parallel`,
      );
    const refused = this.#refusedWhileStarted("start");
    if (refused) throw refused;
    const { meta = null, ...run } = spec;
    const id = randomUUID();
    if (!isJsonValue(meta)) throw new Error("a turn's meta is a JSON value");
    const ended = Promise.withResolvers<void>();
    let written: TurnOutcome<JsonValue>["kind"] | undefined;
    const started = {
      ref: turnRef(id, async (reason?: string) => {
        if (started.ended) return false;
        // Its turn waits for the handler, which would wait for the turn's end.
        const inTool = refusedInTool(this.key, "cancel()");
        if (inTool) throw inTool;
        const stop = { kind: "cancelled" as const, reason: reason ?? "the turn was cancelled" };
        // Its own operation only: one queued behind a message settles cancelled when it is reached.
        const own = this.#stopsByTurn.get(id);
        if (own) await own(stop);
        else this.#cancelledTurns.set(id, stop.reason);
        await started.done;
        return written === "cancelled";
      }),
      meta,
      ended: false,
      done: ended.promise,
    };
    // Claimed before anything is awaited, so a second start() at once is refused.
    this.#started = started;
    try {
      // Recorded before the agent is launched: a crash between leaves a turn a continue ends.
      await turns.begin(id, meta, this.options.execution);
    } catch (error) {
      this.#started = undefined;
      // A message held while it began is taken now.
      this.messagesChanged();
      throw error;
    }
    this.#launching = true;
    let launched: Promise<RunResult<JsonValue>>;
    try {
      launched = outsideTools(() => this.#runTurn(run, id));
    } catch (error) {
      launched = Promise.reject(error);
    } finally {
      this.#launching = false;
    }
    // Tracked until the end is written, so the run doesn't park with a turn's end on its way.
    this.options.track(
      launched
        .then(
          ({ outcome }) => outcome,
          (error: unknown): TurnOutcome<JsonValue> => ({
            answered: false,
            kind: "failed",
            reason: messageOf(error),
            retryable: false,
            usage: unrunUsage(this.key, id, this.options.execution),
          }),
        )
        .then(async (outcome) => {
          await turns.end(id, meta, outcome);
          written = outcome.kind;
        })
        // An end that can't be written leaves the turn set for good: the run can't go on.
        .catch((error: unknown) =>
          this.options.cleanupUnresolved(
            `agent ${this.key}'s turn ${id} ended, and its end was not written: ${messageOf(error)}`,
          ),
        )
        .finally(() => {
          started.ended = true;
          ended.resolve();
        }),
    );
    return started.ref;
  }

  #refusedWhileStarted(what: string): Error | undefined {
    // First: from a handler this agent is in, its turn waits for the handler, started or not.
    const inTool = refusedInTool(this.key, `${what}()`);
    if (inTool) return inTool;
    if (this.#started && !this.#launching)
      return new Error(
        `agent ${this.key} has a turn started (${this.#started.ref.id}) whose end no wait has taken; ${what}() waits for it`,
      );
  }

  is<
    Meta extends JsonValue = JsonValue,
    T extends JsonValue = JsonValue,
    E extends EventLike = EventLike,
  >(event: E): event is E & AgentEndOf<Meta, T> {
    return matches(event, { name: "agent:ended", from: this.key });
  }

  run(spec: AgentRunTextSpec): Promise<RunResult<string>>;
  run<T extends JsonValue>(spec: AgentRunStructuredSpec<T>): Promise<RunResult<T>>;
  run<T extends JsonValue>(
    spec: AgentRunTextSpec | AgentRunStructuredSpec<T>,
  ): Promise<RunResult<string | T>> {
    return this.#runTurn(spec, randomUUID()) as Promise<RunResult<string | T>>;
  }

  /** A turn under `id`: `start()`'s, which its end is recorded by, or a new one. */
  #runTurn(
    spec: AgentRunTextSpec | AgentRunStructuredSpec<JsonValue>,
    id: TurnId,
  ): Promise<RunResult<JsonValue>> {
    const admitted = this.#admit<RunResult<JsonValue>, AbsoluteDeadline | undefined>(
      "run",
      { checkOperation: true },
      (scope) => this.operationDeadline(spec, scope),
    );
    if ("rejected" in admitted) return admitted.rejected;
    const { scope, prepared: deadline } = admitted;
    const opensWindow = !inTimeoutHandler();
    const completeSpec: TurnSpec = structuredClone({ ...spec, id });
    const result = this.#queueActive(scope, async () => {
      const cancelled = this.#cancelledTurns.get(id);
      if (cancelled !== undefined) {
        this.#cancelledTurns.delete(id);
        return {
          outcome: {
            kind: "cancelled",
            reason: cancelled,
            usage: unrunUsage(this.key, id, this.options.execution),
          },
        } as RunResult<JsonValue>;
      }
      const tags = tagsOf(scope, completeSpec.label);
      // Drawn here, so a turn that throws before it is delivered is still written as failed.
      let schema: JsonSchema | undefined;
      try {
        schema = resultSchema(completeSpec.schema);
      } catch {
        // Thrown again as the turn runs, under its id, so it is written as failed.
      }
      const { id: drawn, lost } = this.options.ops.draw(this.key, {
        kind: "turn",
        ...this.opWhere(tags),
        question: completeSpec.prompt,
        ...(schema === undefined ? {} : { schema }),
      });
      const operation = this.operationLog(drawn, "turn", tags, lost);
      this.options.progress.turnStarted(this.key, tags);
      try {
        const settled = await this.executeOperation(completeSpec, scope, deadline, operation);
        this.turnEnded(settled.outcome, "turn", opensWindow);
        return settled;
      } catch (error) {
        operation.failed(error);
        this.options.progress.turnSettled(this.key, "failed", messageOf(error));
        throw error;
      } finally {
        await this.options.afterOperation?.();
      }
    });
    return this.#tracked(scope, result);
  }

  compact(spec: CompactSpec): Promise<TurnOutcome<string>> {
    const admitted = this.#admit<TurnOutcome<string>, AbsoluteDeadline>(
      "compact",
      { checkOperation: true },
      (scope) => harnessDeadline(this.operationDeadline(spec, scope)),
    );
    if ("rejected" in admitted) return admitted.rejected;
    const { scope, prepared: deadline } = admitted;
    const id = randomUUID();
    const result = this.#queueActive(scope, async () => {
      const tags = tagsOf(scope);
      const drawn = this.options.ops.draw(this.key, { kind: "compact", ...this.opWhere(tags) });
      const operation = this.operationLog(drawn.id, "compact", tags);
      this.options.progress.turnStarted(this.key, tags, "compact");
      try {
        if (drawn.lost !== undefined) throw new Error(drawn.lost);
        const outcome = await this.executeCompaction(id, spec.prompt, deadline, scope, operation);
        this.turnEnded(outcome, "compact");
        return outcome;
      } catch (error) {
        operation.failed(error);
        this.options.progress.turnSettled(this.key, "failed", messageOf(error));
        throw error;
      } finally {
        await this.options.afterOperation?.();
      }
    });
    return this.#tracked(scope, result);
  }

  /** Not a turn: progress counts none for it, and it asks the model nothing. */
  set(spec: SettingsSpec): Promise<TurnOutcome<null>> {
    const admitted = this.#admit<
      TurnOutcome<null>,
      { change: SettingsChange; deadline: AbsoluteDeadline }
    >("set", { checkOperation: false }, (scope) => ({
      change: this.settingsChange(spec),
      deadline: harnessDeadline(this.operationDeadline(spec, scope)),
    }));
    if ("rejected" in admitted) return admitted.rejected;
    const {
      scope,
      prepared: { change, deadline },
    } = admitted;
    this.#pendingSets.push(change);
    const result = this.queue(async () => {
      try {
        if (this.#closed || this.options.isRunClosing()) {
          throw new Error("logical agent is closed");
        }
        scope?.assertActive();
        const outcome = await this.executeSet(change, deadline, scope);
        this.#last = outcome.kind;
        return outcome;
      } finally {
        this.#pendingSets.splice(this.#pendingSets.indexOf(change), 1);
      }
    });
    return this.#tracked(scope, result);
  }

  /**
   * The checks before an operation is queued, in order: the agent open, no started turn in its
   * way, the scope accepting and, with `checkOperation`, the stage; then `prepare`, whose refusal
   * the scope tracks. A refusal is a rejection, never a throw.
   */
  #admit<T, P>(
    what: string,
    options: { checkOperation: boolean },
    prepare: (scope: ExecutionScope | undefined) => P,
  ): { scope: ExecutionScope | undefined; prepared: P } | { rejected: Promise<T> } {
    if (this.#closed) return { rejected: Promise.reject(new Error("logical agent is closed")) };
    const refused = this.#refusedWhileStarted(what);
    if (refused) return { rejected: Promise.reject(refused) };
    const scope = scopes.getStore();
    try {
      scope?.assertAccepting();
      if (options.checkOperation) this.options.checkOperation();
    } catch (error) {
      return { rejected: Promise.reject(error) };
    }
    try {
      return { scope, prepared: prepare(scope) };
    } catch (error) {
      const rejected = Promise.reject<T>(error);
      scope?.track(rejected);
      return { rejected };
    }
  }

  /** `work` once the queue reaches it, the agent and run still open and `scope` still active. */
  #queueActive<T>(scope: ExecutionScope | undefined, work: () => Promise<T>): Promise<T> {
    return this.queue(async () => {
      if (this.#closed || this.options.isRunClosing()) {
        throw new Error("logical agent is closed");
      }
      scope?.assertActive();
      return work();
    });
  }

  #tracked<T>(scope: ExecutionScope | undefined, result: Promise<T>): Promise<T> {
    const tracked = this.options.track(result);
    scope?.track(tracked);
    return tracked;
  }

  /**
   * Whose an operation is, the settings it runs at and where, as its `op.json` says: what its spend
   * is read with, by the next attempt when this one never settles it.
   */
  private opWhere(tags: { stage?: string }): AgentOp & { stage?: string } {
    return {
      agent: this.key,
      execution: this.#execution,
      cwd: this.options.ledger.cwd(),
      ...(tags.stage === undefined ? {} : { stage: tags.stage }),
    };
  }

  /**
   * An operation's start and failure in the run's event log, under the id its record keeps. Its
   * settling is the turn line `recordTurn` writes.
   */
  private operationLog(
    operationId: string,
    of: TurnRecord["kind"],
    tags: OperationTags,
    unrecorded?: string,
  ): OperationLog {
    let deliveredAt: number | undefined;
    /** Named by its host before delivery, for its start to carry. */
    const named: string[] = [];
    // Its sessions as of now, recorded before the line that names it, as a turn's are.
    const fields = () => {
      const { callPath, sessions, ...record } = this.options.ledger.unsettled(
        operationId,
        this.#execution,
        tags,
        deliveredAt,
      );
      const harness = this.#execution.harness;
      const fresh = named.filter((id) => !sessions.some((known) => known.id === id));
      this.options.sessionsKnown(
        [...sessions, ...fresh.map((id) => ({ harness, id }))],
        operationId,
      );
      return { of, callPath, ...record };
    };
    return {
      operationId,
      tags,
      ...(unrecorded === undefined ? {} : { unrecorded }),
      delivered: (at: number) => {
        deliveredAt = at;
        this.#hasRun = true;
        if (of !== "compact") this.#hasTurn = true;
        this.#lastOperation = operationId;
        this.options.events.event({ kind: "operation-started", ...fields() }, at);
      },
      session: (id: string) => {
        if (deliveredAt === undefined) {
          named.push(id);
          return;
        }
        this.options.sessionsKnown([{ harness: this.#execution.harness, id }], operationId);
      },
      failed: (error: unknown) =>
        this.options.events.event({
          kind: "operation-failed",
          ...fields(),
          error: messageOf(error),
        }),
    };
  }

  /** A turn or compaction that settled, as the view shows it and `log.jsonl` keeps it. */
  private turnEnded(
    outcome: TurnOutcome<JsonValue>,
    kind: TurnRecord["kind"],
    opensWindow = false,
  ): void {
    // A failure has closed it by now, and a closed agent holds no window.
    if (opensWindow && !this.#closed) {
      this.#lastEnd = this.options.now();
      this.#timeoutOwed = true;
    }
    this.#last = outcome.kind;
    const reason = "reason" in outcome ? outcome.reason : undefined;
    this.options.progress.turnSettled(this.key, outcome.kind, reason);
    this.options.sessionsKnown(outcome.usage.sessions, outcome.usage.operationId);
    this.options.recordTurn(outcome, kind);
  }

  fork(spec: AgentForkSpec): Promise<AgentRef> {
    if (this.#closed) return Promise.reject(new Error("logical agent is closed"));
    const refused = this.#refusedWhileStarted("fork");
    if (refused) return Promise.reject(refused);
    const scope = scopes.getStore();
    const { session, execution } = this.options;
    const settings = this.queuedExecution();
    const fork = session.fork?.bind(session);
    if (!fork) {
      try {
        return this.options.fork(
          spec,
          execution.caller
            ? `agent ${this.key} is the calling session, which this run cannot fork; forkCaller answers null and the run's output says why`
            : `agent ${this.key} cannot be forked: ${execution.harness} ${placementOf(execution)} agents have no fork yet`,
          settings,
        );
      } catch (error) {
        return Promise.reject(error);
      }
    }
    // The harness bounds its fork by this deadline and stops it there, so the session is idle again
    // when the fork rejects.
    const take: TakeFork = (deadline, into) =>
      this.#queueActive(scope, async () => {
        // The fork was opened at the settings it would copy; a `set` before it that did not take
        // would leave it recording settings it never ran at.
        if (!isDeepStrictEqual(sessionSettings(this.#execution), sessionSettings(settings))) {
          throw new Error(
            `agent ${this.key} was not at the settings its fork was opened at: a set queued before the fork did not take`,
          );
        }
        const after = this.#lastOperation ?? null;
        const native = await withinForkLimit(FORK_TIMEOUT_MS, deadline, (bound) =>
          fork(bound, into),
        );
        return { native, after };
      });
    try {
      return this.options.fork(spec, take, settings);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** Its `timeout`, never later than the scope's or the run's; else the earlier of those. */
  private operationDeadline(
    spec: { timeout?: Timeout },
    scope: ExecutionScope | undefined,
  ): AbsoluteDeadline | undefined {
    return boundedDeadline(spec.timeout, this.deadlineCeiling(scope));
  }

  /** The deadlines around an operation: its scope's and the run's, if either has one. */
  private deadlineCeiling(scope: ExecutionScope | undefined): AbsoluteDeadline | undefined {
    return earlierDeadline(scope?.deadline, this.options.deadline);
  }

  /** Its settings once every `set` queued so far has run. */
  private queuedExecution(): AgentExecution {
    return Object.assign({}, this.#execution, ...this.#pendingSets);
  }

  /** What `spec` changes, or why it is refused before it is queued. */
  private settingsChange(spec: SettingsSpec): SettingsChange {
    const { execution, session } = this.options;
    if (execution.caller) {
      throw new Error(
        `agent ${this.key} is the calling session, whose model and effort are the operator's`,
      );
    }
    const removed = Object.keys(spec).filter(
      (field) =>
        REMOVED_SETTINGS_FIELDS.has(field) && (spec as Record<string, unknown>)[field] != null,
    );
    if (removed.length > 0) {
      const bound = removed.some((field) => field !== "id") ? ": bound it with timeout" : "";
      throw new Error(`set takes no ${removed.join(", ")}${bound}`);
    }
    // A workflow is untyped JavaScript at run time: a harness or placement asked for must not be
    // dropped in silence.
    const others = Object.keys(spec).filter(
      (field) => !SETTINGS_FIELDS.has(field) && !REMOVED_SETTINGS_FIELDS.has(field),
    );
    if (others.length > 0) {
      throw new Error(
        `set changes an agent's model and effort, not its ${others.join(", ")}: another harness or placement is another agent`,
      );
    }
    if (spec.model === undefined && spec.effort === undefined) {
      throw new Error("set names neither a model nor an effort");
    }
    if (spec.model !== undefined && (typeof spec.model !== "string" || spec.model === "")) {
      throw new Error(`set names no model: ${JSON.stringify(spec.model)}`);
    }
    if (spec.effort !== undefined && typeof spec.effort !== "string") {
      throw new Error(`an effort is a level's name, not ${JSON.stringify(spec.effort)}`);
    }
    const refused =
      (spec.effort === undefined ? undefined : effortRefusal(execution.harness, spec.effort)) ??
      (session.set
        ? undefined
        : (settingsRefusal(execution) ??
          `${execution.harness} ${placementOf(execution)} agents cannot switch model or effort yet`));
    if (refused) throw new Error(`agent ${this.key}: ${refused}`);
    return {
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
    };
  }

  /**
   * Switches the session's settings. Nothing answers through a result slot: the host confirms the
   * switch by resolving. A pane's that did not is in settings nobody knows, so it is closed.
   */
  private async executeSet(
    change: SettingsChange,
    deadline: AbsoluteDeadline,
    scope: ExecutionScope | undefined,
  ): Promise<TurnOutcome<null>> {
    const entry = this.options.ledger.reserve(randomUUID(), () => this.#execution, tagsOf(scope));
    const usage = () =>
      entry.settle({ settledAt: Math.min(Date.now(), deadline.unixMilliseconds) }, []);
    if (Date.now() >= deadline.unixMilliseconds) {
      return {
        answered: false,
        kind: "timed-out",
        reason: "settings deadline exceeded",
        usage: usage(),
      };
    }
    const next: AgentExecution = { ...this.#execution, ...change };
    const pane = placementOf(next) === "tui";
    let cancelled: string | undefined;
    // A pane's switch waits on its screen; a scope cancelled meanwhile closes the agent, as a
    // half-made switch leaves it at settings nobody knows. A headless one takes no time.
    const removeCanceller = pane
      ? scope?.add(async (stop) => {
          cancelled = stop.reason;
          this.#last = "cancelled";
          await this.terminate(stop.reason);
        })
      : undefined;
    try {
      await waitForDeadline(
        Promise.resolve().then(() => this.options.session.set!(sessionSettings(next), deadline)),
        deadline,
      );
    } catch (error) {
      const expired = error instanceof DeadlineExceededError;
      const reason = cancelled ?? (expired ? "settings deadline exceeded" : messageOf(error));
      if (pane) {
        this.closeAfterFailure(
          reason,
          cancelled !== undefined ? "cancelled" : expired ? "timed-out" : "failed",
        );
      }
      if (cancelled !== undefined)
        return { answered: false, kind: "cancelled", reason, usage: usage() };
      return expired
        ? { answered: false, kind: "timed-out", reason, usage: usage() }
        : { answered: false, kind: "failed", reason, retryable: false, usage: usage() };
    } finally {
      removeCanceller?.();
    }
    this.#execution = next;
    return { answered: true, kind: "answered", value: null, usage: usage() };
  }

  /**
   * An operation that failed, was cancelled or timed out ends a session the run owns. The calling
   * session is the operator's and goes on: its next turn waits for it to settle (ADR 0010).
   */
  private closeAfterFailure(reason: string, ended: TurnOutcome<never>["kind"] = "failed"): void {
    if (this.options.execution.caller) return;
    // Before its outcome is recorded: whether its pane stays turns on how this one ended.
    this.#last = ended;
    void this.terminate(reason).catch(() => undefined);
  }

  close(reason?: string): Promise<boolean> {
    return this.options.close(reason);
  }

  /** What `close()`, a failed operation and the run's end each come to. */
  terminate(reason?: string): Promise<void> {
    const first = !this.#closed;
    this.#closed = true;
    if (first) {
      this.#closedReason = reason ?? "closed";
      // Its routes close, what it asked is dropped and what it owed fails, before the operation it
      // is running ends, so an answer it asked back on still reaches its asker.
      this.options.messaging.agentStopped(this.key, this.#closedReason);
    }
    // An operation still going is cancelled by this close.
    const keep = keepsPane(
      this.options.keepPane(),
      this.#operationStops.size > 0 ? "cancelled" : this.#last,
    );
    const stopped = this.stopOperations({ kind: "cancelled", reason: reason ?? "agent closed" });
    if (!this.#closePromise) {
      let attempt: Promise<void>;
      try {
        attempt = Promise.resolve(
          this.options.session.close(reason, keep ? { keep: true } : undefined),
        ).then(() => {
          this.#sessionClosed = true;
          return keep ? this.options.revoke() : undefined;
        });
      } catch (error) {
        attempt = Promise.reject(error);
      }
      this.#closePromise = attempt;
      void attempt.catch(() => {
        if (this.#closePromise === attempt) this.#closePromise = undefined;
      });
    }
    const closed = Promise.all([this.#closePromise, stopped]).then(() => undefined);
    // Once what it was running has ended, so its last operation's line comes first.
    if (first) {
      const { key, execution } = this.options;
      const stoppedLine = () => {
        const placed = this.options.session.pane?.();
        this.options.events.event({
          kind: "agent-stopped",
          agent: key,
          callPath: [],
          harness: execution.harness,
          ...(placed?.kept ? { kept: true } : {}),
          ...(placed?.notKept === undefined ? {} : { notKept: placed.notKept }),
        });
      };
      closed.then(stoppedLine, stoppedLine);
    }
    return closed;
  }

  /**
   * The standard recovery, except for a calling session whose harness's interrupt cannot be told
   * from a turn that ended without answering: nudging it could be prompting an operator who just
   * stopped it (ADR 0010).
   */
  async stopOperations(request: OperationStop): Promise<void> {
    // Before they settle, which records it later than a close that follows reads it.
    if (this.#operationStops.size > 0 || this.#pendingSets.length > 0) this.#last = request.kind;
    await Promise.all([...this.#operationStops].map((stop) => stop(request)));
  }

  private defaultNudge(): Exclude<AgentRunTextSpec["nudge"], false> {
    const { execution } = this.options;
    return execution.caller && !findHarness(execution.harness)?.interrupted ? undefined : {};
  }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    this.#queued += 1;
    const result = this.#tail.then(operation, operation);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    void this.#tail.then(() => {
      this.#queued -= 1;
      // With nothing queued, a message held meanwhile opens the next operation.
      if (this.#queued === 0) this.messagesChanged();
    });
    return result;
  }

  private async executeOperation(
    spec: TurnSpec,
    scope: ExecutionScope | undefined,
    operationDeadline: AbsoluteDeadline | undefined,
    operation: OperationLog,
  ): Promise<RunResult<JsonValue>> {
    const nudge = spec.nudge === false ? undefined : (spec.nudge ?? this.defaultNudge());
    scope?.assertActive();
    return this.executeWaitingOperation(spec, scope, operationDeadline, operation, nudge);
  }

  private async executeWaitingOperation(
    spec: TurnSpec,
    scope: ExecutionScope | undefined,
    initial: AbsoluteDeadline | undefined,
    { operationId, tags, delivered, session, unrecorded }: OperationLog,
    nudge: Exclude<AgentRunTextSpec["nudge"], false>,
  ): Promise<RunResult<JsonValue>> {
    const schema = resultSchema(spec.schema);
    const binding = { endpoint: this.options.endpoint, operationId };
    const entry = this.options.ledger.reserve(operationId, () => this.#execution, tags);
    const { messaging } = this.options;
    // Moves out by any wait on an outside participant, within the deadlines around it.
    let deadline = initial;
    const ceiling = this.deadlineCeiling(scope);
    messaging.opened({
      id: operationId,
      agent: this.key,
      kind: "workflow",
      ...(deadline ? { deadline: deadline.unixMilliseconds } : {}),
      ...(ceiling ? { ceiling: ceiling.unixMilliseconds } : {}),
      scope: scope?.messages ?? messaging.attempt,
    });
    this.options.tools.opened({
      id: operationId,
      agent: this.key,
      callPath: [],
      ...(scope?.stage === undefined ? {} : { stage: scope.stage }),
      scope,
      deadline: () => deadline?.unixMilliseconds,
    });
    // After its prompt: how to use its routes, then each message held for it, wrapped.
    const joined = messaging.take(operationId, "joins");
    const prompt = [spec.prompt, messaging.lesson(this.key), joined?.text]
      .filter(Boolean)
      .join("\n\n");
    const authored: AuthoredTurn = {
      prompt: spec.prompt,
      ...(spec.label === undefined ? {} : { label: spec.label }),
      ...(tags.stage === undefined ? {} : { stage: tags.stage }),
      ...(spec.schema ? { schema: spec.schema } : {}),
      ...(joined ? { messages: joined.messages } : {}),
    };
    const waitingSupported = this.options.session.supportsWaiting === true;
    const recoveryPrompt =
      nudge?.prompt ??
      (waitingSupported
        ? "Report the result now, or use wfa waiting with a reason if you still need time."
        : "You finished without reporting the requested result. Report it now.");
    // The first prompt carries only the result command; waiting is rare, so it is offered only
    // once a check-in finds the agent idle without an answer.
    const checkInPrompt = (text: string) =>
      operationPrompt(text, schema, this.options.launcher, operationId) +
      (waitingSupported
        ? [
            "",
            "Finish or stop work needed for this answer before submitting the result.",
            `If waiting for work to finish, report it now using: ${this.options.launcher} waiting ${operationId} --reason 'what you are waiting for' [--timeout 2m]`,
            "Omit the square brackets when running the optional timeout flag. This command acknowledges your wait immediately; it does not sleep.",
            ...(deadline
              ? [
                  `The answer deadline is ${new Date(deadline.unixMilliseconds).toISOString()}. ${this.options.launcher} waiting never extends it.`,
                ]
              : []),
          ].join("\n")
        : "");
    const events = createOperationEvents(this.options.runDir, operationId);
    const messages = this.operationMessages(operationId, `${spec.id}:message`, {
      deadline: () => harnessDeadline(deadline),
      authored,
      session,
      record: events.record,
    });
    const outcome = await superviseOperation({
      messages,
      event: events.record,
      operationId,
      agentId: this.key,
      ...(unrecorded === undefined ? {} : { unrecorded }),
      question: spec.prompt,
      schema,
      ...(deadline ? { deadline } : {}),
      ...(ceiling ? { ceiling: ceiling.unixMilliseconds } : {}),
      extended: (moved, waiting) => {
        const next = moved === undefined ? undefined : { unixMilliseconds: moved };
        this.options.slots.extend(operationId, next);
        if (waiting || moved === undefined || moved <= (deadline?.unixMilliseconds ?? Infinity))
          return;
        deadline = next;
        messaging.extended(operationId, moved);
        events.record({ kind: "deadline-extended", at: Date.now(), sequence: 0, until: moved });
      },
      slots: this.options.slots,
      waitingSupported,
      nudge: nudge !== undefined,
      policy: this.options.livenessPolicy,
      start: () =>
        this.options.session
          .start(
            {
              id: spec.id,
              prompt: [
                operationPrompt(prompt, schema, this.options.launcher, operationId),
                toolsLesson(
                  this.options.tools.taught(this.key),
                  this.options.launcher,
                  resultSaysQuoting(schema),
                ),
              ]
                .filter(Boolean)
                .join("\n\n"),
              deadline: harnessDeadline(deadline),
              authored,
              onSession: session,
            },
            binding,
          )
          .then((turn) => this.confirmed(operationId, joined?.numbers ?? [], turn)),
      successor: (turn, sequence, deliverySignal) =>
        turn.nudge({
          id: `${spec.id}:check-in:${sequence}`,
          deadline: harnessDeadline(deadline),
          deliverySignal,
          prompt: checkInPrompt(recoveryPrompt),
          // A check-in delivers no messages: those its first prompt carried are not its own.
          authored: { ...withoutMessages(authored), prompt: recoveryPrompt },
        }),
      onStop: (settle) => {
        // A cancel or stop reaches a running tool call at once: the turn may be waiting on it.
        const stop = (request: OperationStop) => {
          this.options.tools.abort(operationId, request.kind);
          return settle(request);
        };
        this.#operationStops.add(stop);
        this.#stopsByTurn.set(spec.id, stop);
        const remove = scope?.add(stop);
        return () => {
          this.#operationStops.delete(stop);
          if (this.#stopsByTurn.get(spec.id) === stop) this.#stopsByTurn.delete(spec.id);
          remove?.();
        };
      },
      phase: (phase, reason, until) =>
        this.options.progress.turnPhase(this.key, phase, reason, until),
      delivered,
      keepScreen: (turn) => keepScreen(this.options.runDir, operationId, turn),
    })
      .catch(
        (error: unknown): SupervisedOutcome => ({
          kind: "failed",
          reason: messageOf(error),
          cleanupUnresolved: true,
          reportedCosts: [],
          settledAt: Date.now(),
        }),
      )
      .finally(() => events.close());
    // A call still running is stopped and waited for: run() resolves once its calls have settled.
    await this.options.tools.ended(operationId);
    // Its wait is dropped and what it still owed fails, before a failure closes the agent.
    messaging.ended(operationId, operationEnd(outcome.kind));
    if (outcome.cleanupUnresolved) {
      this.options.cleanupUnresolved(`cleanup-unresolved: ${this.key} operation ${operationId}`);
      this.closeAfterFailure("cleanup-unresolved");
    }
    if (outcome.kind === "timed-out" || outcome.kind === "failed")
      this.closeAfterFailure(outcome.reason, outcome.kind);
    const usage = entry.settle(
      {
        ...(outcome.deliveredAt === undefined ? {} : { deliveredAt: outcome.deliveredAt }),
        settledAt: outcome.settledAt,
      },
      outcome.reportedCosts,
    );
    if (outcome.kind === "answered")
      return {
        outcome: { answered: true, kind: "answered", value: outcome.value as JsonValue, usage },
      };
    if (outcome.kind === "failed") {
      const login = outcome.login ? { login: outcome.login } : {};
      return {
        outcome: {
          answered: false,
          kind: "failed",
          reason: outcome.reason,
          retryable: false,
          ...login,
          usage,
        },
      };
    }
    return { outcome: { answered: false, kind: outcome.kind, reason: outcome.reason, usage } };
  }

  /**
   * What an operation's supervisor asks of its messages: what is held, what it awaits, where its
   * turn's end goes, and the turn that carries a delivery or the reminder.
   */
  private operationMessages(
    operationId: string,
    turnIds: string,
    turn: {
      deadline: () => AbsoluteDeadline;
      authored: AuthoredTurn;
      session: (id: string) => void;
      record: (event: LivenessEvent) => void;
      /** A message operation's deadline moved later, for the askers it now answers. */
      extended?: (deadline: number) => void;
    },
  ): OperationMessages {
    const { messaging } = this.options;
    return {
      pending: () => messaging.pending(operationId),
      awaiting: () => messaging.awaiting(operationId),
      turnEnded: () => messaging.turnEnded(operationId),
      reminderExpired: () => messaging.reminderExpired(operationId),
      continueWith: async (previous, sequence, signal, reminder) => {
        const delivery =
          reminder === undefined ? messaging.take(operationId, "continues") : undefined;
        if (reminder === undefined && !delivery) {
          throw new Error("nothing was held to continue the operation with");
        }
        if (delivery?.deadline !== undefined) turn.extended?.(delivery.deadline);
        const prompt = reminder ?? delivery!.text;
        const messages = delivery?.messages ?? [];
        if (reminder === undefined) {
          turn.record({
            kind: "continued",
            at: Date.now(),
            sequence,
            reason: continuedBy(messages),
          });
        }
        const next = await previous.deliver({
          id: `${turnIds}:${sequence}`,
          prompt,
          deadline: turn.deadline(),
          deliverySignal: signal,
          authored: {
            ...withoutMessages(turn.authored),
            prompt,
            ...(messages.length ? { messages } : {}),
          },
          onSession: turn.session,
        });
        return this.confirmed(operationId, delivery?.numbers ?? [], next);
      },
      onChange: (wake) => {
        this.#watchers.add(wake);
        return () => this.#watchers.delete(wake);
      },
    };
  }

  /**
   * What the harness confirms of a delivery: received, or a session record showing the prompt, is
   * `observed`; a failure, or no evidence by the turn's end, `unconfirmed`.
   */
  private confirmed(
    operationId: string,
    numbers: readonly number[],
    turn: HarnessTurn,
  ): HarnessTurn {
    if (numbers.length === 0) return turn;
    const { messaging } = this.options;
    let said = false;
    const say = (state: "observed" | "unconfirmed") => {
      if (said) return;
      said = true;
      messaging.confirmed(operationId, numbers, state);
    };
    if (turn.delivery) {
      const { received, failed } = turn.delivery;
      void received.then(() => say("observed"));
      void failed.then(() => say("unconfirmed"));
      // A receipt read from the session's file may come just after the turn has ended.
      void turn.settled.then(() =>
        Promise.race([
          received,
          failed,
          new Promise((resolve) => setTimeout(resolve, RECEIPT_GRACE_MS).unref()),
        ]).then(() => say("unconfirmed")),
      );
      return turn;
    }
    // Headless, the resumed session's own record is the evidence, read as the turn ends.
    void turn.settled.then((outcome) => say(outcome.observed ? "observed" : "unconfirmed"));
    return turn;
  }

  /**
   * Wakes this idle agent in a message operation: its route's stage owns it, or the attempt outside
   * any stage. Queued as any operation is, so nothing else runs beside it.
   */
  private startMessageOperation(scope: MessagingScope): void {
    const owner = this.options.messageOwner(scope);
    if (!owner) return;
    // Whatever code made the message due, a handler included, nothing waits for its operation.
    const result = outsideTools(() =>
      this.queue(async () => {
        if (this.#closed || this.options.isRunClosing()) return;
        // What is first now: a message dropped since this was queued leaves another route's, which
        // waits for an operation of its own scope.
        const opening = this.options.messaging.opening(this.key);
        if (opening?.scope !== scope) return;
        await this.executeMessageOperation(opening.from, scope, owner.stage);
      }),
    );
    this.options.track(result).catch(() => undefined);
    owner.adopt(result);
  }

  private async executeMessageOperation(
    from: AgentKey,
    scope: MessagingScope,
    stage: ExecutionScope | undefined,
  ): Promise<void> {
    const { messaging } = this.options;
    const { id: operationId, lost } = this.options.ops.draw(this.key, {
      kind: "message",
      ...this.opWhere(stage?.stage === undefined ? {} : { stage: stage.stage }),
    });
    const ceiling = this.deadlineCeiling(stage)?.unixMilliseconds;
    let deadline = Math.min(Date.now() + messaging.limits.operationMs, ceiling ?? Infinity);
    messaging.opened({
      id: operationId,
      agent: this.key,
      kind: "message",
      deadline,
      ceiling,
      scope,
    });
    this.options.tools.opened({
      id: operationId,
      agent: this.key,
      callPath: [],
      ...(stage?.stage === undefined ? {} : { stage: stage.stage }),
      scope: stage,
      deadline: () => deadline,
    });
    /** How it ended; unset until its supervisor says, or if it never opened. */
    let end: SupervisedOutcome["kind"] | undefined;
    try {
      const opening = messaging.take(operationId, "opens");
      // Withdrawn before it could be shown: nothing to wake it for. Its folder stays, its number used.
      if (!opening) return;
      if (opening.deadline !== undefined) deadline = opening.deadline;
      const cause = { message: { from } };
      const tags: OperationTags = {
        ...(stage?.stage === undefined ? {} : { stage: stage.stage }),
        cause,
      };
      const operation = this.operationLog(operationId, "turn", tags);
      this.options.progress.turnStarted(this.key, tags);
      try {
        if (lost !== undefined) throw new Error(lost);
        const outcome = await this.superviseMessage(operationId, deadline, opening, {
          cause,
          tags,
          stage,
          operation,
        });
        end = outcome.kind;
        if (outcome.kind === "timed-out" || outcome.kind === "failed") {
          throw new Error(
            `agent ${this.key}'s message operation ${outcome.kind}: ${outcome.reason}`,
          );
        }
      } catch (error) {
        if (end === undefined) {
          end = "failed";
          operation.failed(error);
          this.options.progress.turnSettled(this.key, "failed", messageOf(error));
        }
        throw error;
      } finally {
        // Its agent ended its turn with a call running, say: the call is stopped and waited for, so
        // nothing after it, nor the next operation, runs with this one's call still running.
        await this.options.tools.ended(operationId);
        await this.options.afterOperation?.();
      }
    } finally {
      await this.options.tools.ended(operationId);
      // A message operation that simply ends settles; its wait is dropped and what it owed fails.
      messaging.ended(
        operationId,
        end === undefined ? "cancelled" : end === "answered" ? "settled" : operationEnd(end),
      );
    }
  }

  /** Supervises a message operation's turns, records its turn and usage, and says how it ended. */
  private async superviseMessage(
    operationId: string,
    initial: number,
    opening: Delivery,
    context: {
      cause: { message: { from: AgentKey } };
      tags: OperationTags;
      stage: ExecutionScope | undefined;
      operation: OperationLog;
    },
  ): Promise<SupervisedOutcome> {
    const { messaging } = this.options;
    const { cause, tags, stage, operation } = context;
    let deadline = initial;
    const entry = this.options.ledger.reserve(operationId, () => this.#execution, tags);
    const events = createOperationEvents(this.options.runDir, operationId);
    const authored: AuthoredTurn = {
      prompt: opening.text,
      ...(tags.stage === undefined ? {} : { stage: tags.stage }),
      cause,
      messages: opening.messages,
    };
    const extended = (later: number) => {
      if (later <= deadline) return;
      deadline = later;
      messaging.extended(operationId, later);
      this.options.tools.extended(operationId, later);
      events.record({ kind: "deadline-extended", at: Date.now(), sequence: 0, until: later });
    };
    const ceiling = this.deadlineCeiling(stage)?.unixMilliseconds;
    let outcome: SupervisedOutcome;
    try {
      outcome = await superviseMessageOperation({
        deadline: () => deadline,
        ...(ceiling === undefined ? {} : { ceiling }),
        extended,
        start: () =>
          this.options.session
            .start(
              {
                id: operationId,
                // A message turn's tools block, as a workflow turn's: after what it opens on.
                prompt: [
                  opening.text,
                  toolsLesson(this.options.tools.taught(this.key), this.options.launcher, false),
                ]
                  .filter(Boolean)
                  .join("\n\n"),
                deadline: { unixMilliseconds: deadline },
                authored,
                onSession: operation.session,
              },
              { endpoint: this.options.endpoint, operationId },
            )
            .then((turn) => this.confirmed(operationId, opening.numbers, turn)),
        messages: this.operationMessages(operationId, `${operationId}:message`, {
          deadline: () => ({ unixMilliseconds: deadline }),
          authored,
          session: operation.session,
          record: events.record,
          extended,
        }),
        onStop: (settle) => {
          const stop = (request: OperationStop) => {
            this.options.tools.abort(operationId, request.kind);
            return settle(request);
          };
          this.#operationStops.add(stop);
          const remove = stage?.add(stop);
          return () => {
            this.#operationStops.delete(stop);
            remove?.();
          };
        },
        event: events.record,
        phase: (phase, reason, until) =>
          this.options.progress.turnPhase(this.key, phase, reason, until),
        delivered: operation.delivered,
        keepScreen: (turn) => keepScreen(this.options.runDir, operationId, turn),
        ...(this.options.livenessPolicy ? { policy: this.options.livenessPolicy } : {}),
      });
    } finally {
      await events.close();
    }
    if (outcome.cleanupUnresolved) {
      this.options.cleanupUnresolved(`cleanup-unresolved: ${this.key} operation ${operationId}`);
    }
    // A timeout or a harness failure stops the agent, as any operation's does (Q10).
    if (outcome.kind === "timed-out" || outcome.kind === "failed")
      this.closeAfterFailure(outcome.reason, outcome.kind);
    const usage = entry.settle(
      {
        ...(outcome.deliveredAt === undefined ? {} : { deliveredAt: outcome.deliveredAt }),
        settledAt: outcome.settledAt,
      },
      outcome.reportedCosts,
    );
    // Recorded `answered` with no value: it did what it was woken for, and takes no result.
    this.turnEnded(
      outcome.kind === "answered"
        ? { answered: true, kind: "answered", value: null, usage }
        : outcome.kind === "failed"
          ? { answered: false, kind: "failed", reason: outcome.reason, retryable: false, usage }
          : { answered: false, kind: outcome.kind, reason: outcome.reason, usage },
      "turn",
      true,
    );
    return outcome;
  }

  /**
   * The harness's own compaction, with the spec's prompt as its focus (ADR 0007). Nothing answers
   * through a result slot: the harness confirms it compacted by setting `summary`. One past its
   * deadline is left to end on its own rather than stopped, which would close a pane's agent.
   */
  private async executeCompaction(
    id: CompactionId,
    prompt: string,
    deadline: AbsoluteDeadline,
    scope: ExecutionScope | undefined,
    { operationId, tags, delivered }: OperationLog,
  ): Promise<TurnOutcome<string>> {
    const entry = this.options.ledger.reserve(operationId, () => this.#execution, tags);
    const times: { deliveredAt?: number } = {};
    const settle = (
      native: HarnessTurnOutcome | "expired",
      /** A compaction left to end on its own, whose reported costs come when it does. */
      later?: Promise<HarnessTurnOutcome>,
    ): TurnOutcome<string> => {
      const usage = entry.settle(
        {
          ...times,
          settledAt: Math.min(Date.now(), deadline.unixMilliseconds),
        },
        native === "expired" ? [] : native.reportedCostsUsd,
        later,
      );
      if (native === "expired") {
        return {
          answered: false,
          kind: "timed-out",
          reason: "compaction deadline exceeded",
          usage,
        };
      }
      if (native.state === "completed") {
        return native.summary === undefined
          ? {
              answered: false,
              kind: "failed",
              reason: native.detail ?? "the harness did not confirm a compaction",
              retryable: false,
              usage,
            }
          : { answered: true, kind: "answered", value: native.summary, usage };
      }
      return reconcile<string>(native, usage);
    };
    if (Date.now() >= deadline.unixMilliseconds) return settle("expired");
    let turn: HarnessTurn;
    const acquiring = Promise.resolve().then(() =>
      this.options.session.compact(id, prompt, deadline),
    );
    try {
      turn = await waitForDeadline(acquiring, deadline);
    } catch (error) {
      if (error instanceof DeadlineExceededError) {
        // A compaction that starts after all is left to end on its own, as one past its deadline.
        // The agent's next operation waits for it to start, or would race it for the session.
        const late = await waitForDeadline(acquiring, {
          unixMilliseconds: Date.now() + CLEANUP_GRACE_MILLISECONDS,
        }).catch(() => undefined);
        if (!late) {
          this.abandonTurnAcquisition(acquiring, "compaction deadline exceeded before it started");
          return settle("expired");
        }
        return settle("expired", (await this.leaveFinishing(late)).later);
      }
      return settle({
        state: "failed",
        detail: messageOf(error),
        resultEvidence: { kind: "unavailable" },
        reportedCostsUsd: [],
      });
    }
    times.deliveredAt = Date.now();
    delivered(times.deliveredAt);
    const removeCanceller = scope?.add((stop) => releaseTurn(turn, stop.reason));
    try {
      let cancelTimer: (() => void) | undefined;
      const native = await Promise.race([
        turn.settled,
        new Promise<"expired">((resolve) => {
          cancelTimer = scheduleAt(deadline, () => resolve("expired"));
        }),
      ]).finally(() => cancelTimer?.());
      if (native === "expired") {
        await keepScreen(this.options.runDir, operationId, turn);
        return settle(native, (await this.leaveFinishing(turn)).later);
      }
      const outcome = settle(native);
      if (!outcome.answered && outcome.kind !== "cancelled")
        await keepScreen(this.options.runDir, operationId, turn);
      return outcome;
    } finally {
      removeCanceller?.();
    }
  }

  /** Releases a compaction past its deadline to end on its own; its end, when the host left it. */
  private async leaveFinishing(
    turn: HarnessTurn,
  ): Promise<{ later?: Promise<HarnessTurnOutcome> }> {
    const disposition = await releaseTurn(turn, "compaction deadline exceeded", true);
    return disposition?.kind === "finishing" ? { later: turn.settled } : {};
  }

  private abandonTurnAcquisition(acquiring: Promise<HarnessTurn>, reason: string): void {
    const lateRelease = acquiring.then(
      (turn) => releaseTurn(turn, reason),
      () => undefined,
    );
    this.options.track(lateRelease);
    this.closeAfterFailure(reason);
  }
}

/** The turns `start()` handed out, which a wait refuses by name. */
const startedTurns = new WeakSet<object>();

/** Whether `value` is a turn `start()` handed out. */
export function isStartedTurn(value: unknown): boolean {
  return typeof value === "object" && value !== null && startedTurns.has(value);
}

/** A started turn, as the code holds it: its id and its cancel. A wait names its agent. */
function turnRef(id: string, cancel: (reason?: string) => Promise<boolean>): StartedTurn {
  const turn = Object.freeze({ id, cancel });
  startedTurns.add(turn);
  return turn;
}

/** How long reading a pane for an operation's evidence may hold up its release. */
const SCREEN_READ_MS = 5_000;

/** Keeps what `turn`'s pane shows, the evidence of an operation that ended without an answer. */
async function keepScreen(runDir: string, operationId: string, turn: HarnessTurn): Promise<void> {
  if (!turn.screen) return;
  const deadline = { unixMilliseconds: Date.now() + SCREEN_READ_MS };
  const screen = await waitForDeadline(turn.screen(), deadline).catch(() => undefined);
  if (screen?.trim()) await writeScreen(runDir, operationId, screen).catch(() => undefined);
}

/**
 * Compaction keeps its existing bounded release behavior. Structured operations use the
 * supervisor, which requires confirmed native completion before returning an answer.
 */
async function releaseTurn(
  turn: HarnessTurn,
  reason: string,
  answered = false,
): Promise<HarnessReleaseDisposition | undefined> {
  const deadline = { unixMilliseconds: Date.now() + CLEANUP_GRACE_MILLISECONDS };
  try {
    return await waitForDeadline(
      turn.release(reason, deadline, answered ? { answered } : undefined),
      deadline,
    );
  } catch {
    return undefined;
  }
}

function reconcile<T extends JsonValue>(
  native: HarnessTurnOutcome,
  usage: OperationRecord,
): TurnOutcome<T> {
  switch (native.state) {
    case "completed":
      return {
        answered: false,
        kind: "unanswered",
        reason: "agent settled without an accepted result",
        usage,
      };
    case "blocked":
      return {
        answered: false,
        kind: "blocked",
        reason: native.detail ?? "agent is blocked",
        usage,
      };
    case "timed-out":
      return {
        answered: false,
        kind: "timed-out",
        reason: native.detail ?? "operation timed out",
        usage,
      };
    case "failed":
      return {
        answered: false,
        kind: "failed",
        reason: native.detail ?? "harness operation failed",
        retryable: false,
        usage,
      };
    case "cancelled":
      return {
        answered: false,
        kind: "cancelled",
        reason: native.detail ?? "operation cancelled",
        usage,
      };
  }
}

/** An operation's start and failure, written under the id its record keeps. */
type OperationLog = {
  operationId: string;
  tags: OperationTags;
  /** Why its `op.json` wasn't written as it was drawn: a turn fails as its result slot would. */
  unrecorded?: string;
  delivered(at: number): void;
  /** A session its host named while it ran: on its start if that is still to come. */
  session(id: string): void;
  failed(error: unknown): void;
};

/** A turn as the agent runs it: its spec, under the id it is recorded by. */
type TurnSpec = (AgentRunTextSpec | AgentRunStructuredSpec<JsonValue>) & { id: TurnId };

/** A native fork, and the parent's operation it was copied after: null when it ran none. */
type TakenFork = { native: NativeFork; after: string | null };

export type TakeFork = (
  deadline: AbsoluteDeadline | undefined,
  into?: SessionCopy,
) => Promise<TakenFork>;

/** A settled turn or compaction, kept in the run's `log.jsonl`. */
export type RecordTurn = (outcome: TurnOutcome<JsonValue>, kind: TurnRecord["kind"]) => void;

/** How an operation's end reads to messaging: a result, or a turn that simply ended, or worse. */
function operationEnd(kind: SupervisedOutcome["kind"]): OperationEnd {
  switch (kind) {
    case "answered":
      return "result";
    case "unanswered":
    case "blocked":
      return "settled";
    default:
      return kind;
  }
}

/** A turn as the workflow wrote it, without the messages an earlier turn of it delivered. */
function withoutMessages(authored: AuthoredTurn): AuthoredTurn {
  const { messages: _messages, ...rest } = authored;
  return rest;
}

/** What continued an operation, as its liveness record says. */
function continuedBy(messages: readonly AuthoredMessage[]): string {
  if (messages.some((each) => each.kind === "no-reply")) return "no-reply";
  if (messages.some((each) => each.kind === "message" && each.answers)) return "reply";
  if (messages.some((each) => each.kind === "message" && each.asks)) return "request";
  return "messages";
}

function resultSchema<T extends JsonValue>(schema: OutputSchema<T> | undefined): JsonSchema {
  return schema ? parseJsonSchema(schema) : { type: "string" };
}

function resultSaysQuoting(schema: JsonSchema): boolean {
  const simple = simpleInput(schema);
  return simple !== undefined && takesText(simple);
}

function operationPrompt(
  prompt: string,
  schema: JsonSchema,
  launcher: string,
  callId: string,
): string {
  // The full path, because the command is not on the agent's PATH and in some harnesses cannot be.
  // A quoted heredoc passes the JSON through untouched: a quoted argument broke on shell quoting
  // (story 002). Not indented: a copied terminator with leading spaces never closes the heredoc.
  // The schema itself, not a rendering of it: without its bounds, first answers were 0/160 valid
  // (E5). `wfa` says what to do about a rejection, so the prompt does not. A simple schema is taught
  // as flags instead, its usage line carrying every bound, which held them as well (story 035, M1).
  const simple = simpleInput(schema);
  if (simple) {
    return [
      prompt,
      "",
      "When the answer is ready, return it by running:",
      "",
      `${launcher} result ${callId} ${usageLine(simple)}`,
      ...(takesText(simple) ? ["", QUOTING_RULE] : []),
    ].join("\n");
  }
  return [
    prompt,
    "",
    "When the answer is ready, return it by running:",
    "",
    `${launcher} result ${callId} <<'WF_JSON'`,
    "<json>",
    "WF_JSON",
    "",
    "The JSON must match this schema:",
    JSON.stringify(schema),
  ].join("\n");
}

/** What `set` changes. */
type SettingsChange = Partial<Pick<AgentExecution, "model" | "effort">>;

const SETTINGS_FIELDS = new Set(["model", "effort", "timeout"]);

/** Removed in 0.1.0-beta.6; refused, as the switch would run otherwise than written. */
const REMOVED_SETTINGS_FIELDS = new Set(["id", "deadline", "timeoutMs"]);

function sessionSettings({ model, effort }: AgentExecution): SessionSettings {
  return { model, ...(effort === undefined ? {} : { effort }) };
}

/**
 * In a run of a workflow with `events`: how an agent records a turn `start()` begins and its end,
 * and the turn an earlier attempt started whose end no wait took, which `turn` is from the start.
 */
export type LogicalAgentTurns = {
  begin(turn: TurnId, meta: JsonValue, execution: AgentExecution): Promise<void>;
  end(turn: TurnId, meta: JsonValue, outcome: TurnOutcome<JsonValue>): Promise<void>;
  restored(): RestoredTurn | undefined;
  /** Throws unless the workflow declares this agent's `{key}:ended`. */
  checkDeclared(): void;
};
