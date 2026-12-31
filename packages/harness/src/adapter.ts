import type { PanePlacement } from "@agentswf/contract/records";
import type {
  AbsoluteDeadline,
  AgentExecution,
  AgentKey,
  AgentStructuredTurnSpec,
  AgentTextTurnSpec,
  CompactionId,
  Effort,
  HarnessKind,
  JsonValue,
  KeepPane,
  NudgeOptions,
  OperationCause,
  OutputSchema,
  PaneLayout,
  PaneWorkspace,
  RuntimeAliases,
  TurnId,
  TurnLogin,
} from "@agentswf/contract/workflow";
import type { Occupant } from "@agentswf/sandbox";
import type { AgentSkills } from "./capabilities/skills";
import type { SessionAccounting } from "./usage/accounting";

export type AgentState =
  | "starting"
  | "idle"
  | "working"
  | "blocked"
  | "dormant"
  | "quarantined"
  | "missing"
  | "unknown";

export interface HarnessSessionStatus {
  state: AgentState;
  detail?: string;
}

/**
 * The turn as the workflow wrote it, beside the prompt the engine wraps for delivery. A production
 * adapter delivers the wrapped prompt and never reads this; a host that answers as the agent, as a
 * workflow's test does, reads it instead of parsing the wrapped prompt apart.
 */
export interface HarnessAuthored {
  authored?: AuthoredTurn;
}

export interface HarnessTurnHooks {
  /**
   * Told the native session a new turn runs in as soon as the host names it, before the turn
   * settles: the session may yet turn out never to have been made.
   */
  onSession?(sessionRef: string): void;
}

/** A turn as the workflow wrote it. A nudge has its own prompt and its turn's label and schema. */
export type AuthoredTurn = {
  prompt: string;
  label?: string;
  /** The workflow stage it runs in. */
  stage?: string;
  schema?: OutputSchema<JsonValue>;
  /** Present on a message operation's turns: who woke it. */
  cause?: OperationCause;
  /** The messages this turn delivers, in the order shown, unwrapped. */
  messages?: readonly AuthoredMessage[];
};

/** A message as delivered, or a failure in place of the answer the operation awaited. */
export type AuthoredMessage =
  | {
      kind: "message";
      from: AgentKey;
      text: string;
      /** The answer this operation awaited from `from`. */
      answers?: true;
      /** A question: the agent now owes `from` an answer. An answer may ask one back. */
      asks?: true;
    }
  | { kind: "no-reply"; from: AgentKey; reason: string };

/**
 * A continuation of an operation already open: its own turn id, the wrapped prompt, and the turn as
 * the engine wrote it, as a nudge has.
 */
export interface HarnessDeliverySpec extends HarnessAuthored {
  id: TurnId;
  prompt: string;
  /** Bounds presentation and the turn it starts: its operation's deadline, as it stands. */
  deadline: AbsoluteDeadline;
  /** Cancels only a delivery still waiting to dispatch, never submitted native work. */
  deliverySignal?: AbortSignal;
}

/** `prompt` is the wrapped prompt the agent is sent. */
export interface HarnessNudgeSpec extends NudgeOptions, HarnessAuthored {
  id: TurnId;
  /** Cancels only a successor still waiting to dispatch, never submitted native work. */
  deliverySignal?: AbortSignal;
}

/**
 * Which call this turn answers. Nothing here is secret: the agent reaches the control plane over a
 * socket only it can open, so the authority is the connection rather than anything a harness has
 * to carry into the agent's environment.
 */
export type HarnessOperationBinding = {
  /**
   * The socket this operation's result goes to. A production adapter never reads it — the prompt
   * names a launcher that already points there — only a test adapter playing the agent does.
   */
  endpoint: string;
  operationId: string;
};

type HarnessResultEvidence = { kind: "transcript"; text: string } | { kind: "unavailable" };

export type HarnessTurnOutcome = {
  state: "completed" | "blocked" | "timed-out" | "failed" | "cancelled";
  detail?: string;
  resultEvidence: HarnessResultEvidence;
  /** The dollars the harness printed for each native turn behind this outcome. */
  reportedCostsUsd: readonly number[];
  /**
   * Set only on a compaction the harness confirmed: its summary as the harness wrote it, or `""`
   * where it keeps it opaque, as codex does.
   */
  summary?: string;
  /** On a failed turn whose harness showed it cannot sign in; see `HarnessSpec.login`. */
  login?: TurnLogin;
  /**
   * The harness's own record shows the model was given this turn's prompt: what a headless turn
   * can say of messages it delivered, where a pane has its delivery evidence instead.
   */
  observed?: true;
};

export type HarnessReleaseDisposition =
  /**
   * `stopped`: an answered turn that outlasted its release and was stopped by the host, so its
   * outcome is the stop's and not a completion.
   */
  | { kind: "released"; outcome: HarnessTurnOutcome; stopped?: true }
  /**
   * Answered and left to end on its own, so the session a follow-up resumes is whole. Its outcome
   * arrives through the turn's `settled`. The host stops it after a bounded grace, the session's
   * next start waits for it, and close ends it.
   */
  | { kind: "finishing" }
  | { kind: "quarantined"; reason: string };

export interface HarnessTurn {
  /** Native delivery evidence; absent when this host cannot observe model receipt. */
  readonly delivery?: {
    dispatched: Promise<number>;
    accepted: Promise<number>;
    received: Promise<number>;
    /** Resolves if native delivery observation fails; it never rejects. */
    failed: Promise<string>;
  };
  /** Native evidence only; the engine combines it with the atomically settled result slot. */
  readonly settled: Promise<HarnessTurnOutcome>;
  /**
   * What its agent's pane shows now, or showed as it closed during this operation: kept as evidence
   * of a turn that ended without an answer, never read to settle one. Absent where there is no pane.
   */
  screen?(): Promise<string | undefined>;
  /**
   * Continues this operation at its next turn boundary, once this turn has settled: typed into an
   * idle pane, or a resumed turn once a headless one has exited. Returns the turn that carries it,
   * with native delivery evidence as `nudge` has; absent evidence leaves presentation unconfirmed.
   * Unlike a nudge it may repeat, on each turn it returns.
   */
  deliver(spec: HarnessDeliverySpec & HarnessTurnHooks): Promise<HarnessTurn>;
  /** Makes one more delivery attempt using this operation's existing result authority. */
  nudge(spec: HarnessNudgeSpec): Promise<HarnessTurn>;
  /**
   * Requests termination and distinguishes observed release from unresolved native work. An
   * answered turn on a session that continues may instead be left to finish.
   */
  release(
    reason: string,
    deadline: AbsoluteDeadline,
    options?: HarnessReleaseOptions,
  ): Promise<HarnessReleaseDisposition>;
}

type HarnessReleaseOptions = {
  /** Await natural completion within the release deadline, without an observer-only stop. */
  awaitCompletion?: true;
  /**
   * With `awaitCompletion`: a turn still going at the release deadline is stopped, where the host
   * may stop it, and released as `stopped` once that is confirmed by this time. Its distance from
   * the release deadline is what the stop is given, from when the host sees that deadline pass: a
   * frozen event loop moves both.
   */
  stopBy?: AbsoluteDeadline;
  /**
   * The operation's result is in, or nothing waits on it any more without ending the session, as
   * for a compaction past its deadline. A host whose next operation resumes this session may answer
   * `finishing` instead of stopping the turn; one that ignores this stops it, which is safe.
   */
  answered?: boolean;
};

export interface HarnessSession {
  /** This session can confirm delivery for repeated cooperative check-ins. */
  readonly supportsWaiting?: true;
  status(): Promise<HarnessSessionStatus>;
  /** `turn.prompt` is the wrapped prompt the agent is sent. */
  start(
    turn: AgentTextTurnSpec & HarnessAuthored & HarnessTurnHooks,
    binding: HarnessOperationBinding,
  ): Promise<HarnessTurn>;
  start<T extends JsonValue>(
    turn: AgentStructuredTurnSpec<T> & HarnessAuthored & HarnessTurnHooks,
    binding: HarnessOperationBinding,
  ): Promise<HarnessTurn>;
  compact(id: CompactionId, prompt: string, deadline: AbsoluteDeadline): Promise<HarnessTurn>;
  /**
   * Switches the session's model and effort for every later turn, its context kept, once any turn
   * left finishing has ended; resolves once they are in force. Absent where the host cannot switch
   * this agent; see `settingsRefusal`. A pane whose switch rejects is in settings nobody knows; a
   * headless switch applies whole or not at all.
   */
  set?(settings: SessionSettings, deadline: AbsoluteDeadline): Promise<void>;
  /**
   * A copy of this session, taken by the harness's own fork with no model call, once any turn left
   * finishing has ended (ADR 0009). Absent where the host cannot fork; rejects before the agent's
   * own first turn and where its harness cannot.
   */
  fork?(deadline: AbsoluteDeadline, into?: SessionCopy): Promise<NativeFork>;
  /**
   * Ends the agent. With `keep`, a host whose agent has a pane of its own leaves it open, its
   * harness released from the run; one that can't, or whose harness won't settle, closes it.
   */
  close(reason?: string, options?: CloseOptions): Promise<void>;
  /** Every native session id the adapter has seen for this agent, in the order first seen. */
  sessions?(): readonly string[];
  /**
   * When the host first prompted the agent, for a host that waits on the agent after a turn starts:
   * the calling session's, which may still be the operator's own turn until then (ADR 0010).
   */
  promptedAt?(): number | undefined;
  /** Where its pane was placed, for a host that places panes; see `PanePlacement`. */
  pane?(): PanePlacement | undefined;
}

export type { PanePlacement };

export type CloseOptions = { keep?: boolean };

/** The settings a session runs at, whole: an absent effort is the harness's default. */
export type SessionSettings = { model: string; effort?: Effort };

/**
 * Where a fork's session is carried when the new agent's harness home is not its parent's: the
 * parent's session files are copied into `directory`, by their paths in its home, for the engine
 * to place in the new one before it is admitted.
 */
export type SessionCopy = { directory: string };

/**
 * A session the harness forked, for a new agent to continue. The engine hands it from the parent's
 * `fork` to the child's activation and reads only its `model`: everything native about a fork stays
 * here.
 */
export type NativeFork = {
  readonly harness: HarnessKind;
  readonly sessionRef: string;
  /** The running total the harness printed at the fork, where it prints one: the parent's. */
  readonly costTotal?: number;
  /**
   * The parent's session was copied, not forked: into a home not its own, which the new agent's
   * harness forks it in when it is activated, through its own place.
   */
  readonly copied?: true;
  /**
   * The model the parent's files show it last ran, for a parent whose model awf did not choose:
   * the calling session's (ADR 0010). The new agent runs on it, as a fork runs on its parent's.
   */
  readonly model?: string;
};

export interface HarnessActivation {
  key: AgentKey;
  deadline: AbsoluteDeadline;
  cwd: string;
  instructions?: string;
  execution: AgentExecution;
  /**
   * The agent's place in a sandbox: every process it runs goes through `occupant.launch`. An
   * adapter that cannot launch through one refuses the agent.
   */
  occupant?: Occupant;
  /**
   * It runs in its run's box (`awf run --in`), as every agent of the run does: launched as a
   * sandboxed agent's harness is, though no occupant launches it.
   */
  boxed?: true;
  /** Inside an occupant or a box, its harness keeps its model-side web tools: its spec says so. */
  webSearch?: true;
  /**
   * The skills the workflow named, copied where this harness reads them. Absent, the harness finds
   * whatever it would on its own.
   */
  skills?: AgentSkills;
  /**
   * The path of this agent's own `wfa`, as its prompts name it: a promise while it is being written,
   * so that agents are still opened in the workflow's order.
   */
  wfa?: string | Promise<string>;
  /**
   * The forked session this agent continues instead of starting one. An adapter that cannot
   * continue one, or one forked by another harness, refuses the agent.
   */
  continues?: NativeFork;
  /**
   * The harness home it runs with, where its sessions are: a sandbox's, or one of its own on the
   * host. Absent, the operator's.
   */
  home?: string;
  /**
   * Where a TUI agent's pane goes: the workflow's tab or neighbour, in the workspace the operator
   * names. A host with no panes ignores it.
   */
  layout?: PaneLayout;
  /**
   * The pane the operator should see: its tab is brought to the front as it is placed, where that
   * is the operator's own workspace.
   */
  front?: true;
  /**
   * The operator's workspace, for a `beside` pane whose target has no pane: its own tab opens
   * there rather than in the run's workspace.
   */
  fallbackWorkspace?: PaneWorkspace;
  /**
   * Why `layout` can't be used, where the engine already knows: a `beside` naming an agent with no
   * pane. The host then places the pane as if there were no layout, and says this.
   */
  layoutFallback?: string;
  /**
   * The operator's `--keep-panes`, for a host that records it; never decided on: the engine
   * decides at close.
   */
  keepPane?: KeepPane;
  /**
   * Its pane is placed at its first turn, not as it opens: a run of a workflow with `events`
   * reopens its agents at every wake, and one with no turn to take then shows nothing.
   */
  paneAtFirstTurn?: true;
}

/** An opaque locator for a session the engine did not start; only the adapter interprets it. */
export type OutsideSessionHandle = string;

export interface OutsideSessionControl {
  status(session: OutsideSessionHandle): Promise<HarnessSessionStatus>;
  /**
   * Causes the session to take a turn. It carries no message — content stays in the inbox — so a
   * lost wake costs nothing and is retried against `status` rather than confirmed by this call.
   */
  wake(session: OutsideSessionHandle): Promise<void>;
}

export interface AgentSessionAdapter {
  readonly harnesses: readonly [HarnessKind, ...HarnessKind[]];
  readonly capabilities: {
    outsideWake: boolean;
  };
  activate(request: HarnessActivation): Promise<HarnessSession>;
  /** Present only when the adapter advertises `outsideWake`; never a logical-agent operation. */
  readonly outside?: OutsideSessionControl;
}

type HarnessRunSpec = {
  runId: string;
  /** How the run is named to a person, such as its Herdr workspace's label; its id when absent. */
  label?: string;
  cwd: string;
  deadline: AbsoluteDeadline;
};

export type HarnessAgentSnapshot = {
  key: AgentKey;
  execution: AgentExecution;
  state: AgentState;
  observedAt: number;
  detail?: string;
};

export type HarnessRunSnapshot = {
  state: "starting" | "running" | "closing" | "closed";
  agents: readonly HarnessAgentSnapshot[];
};

export interface AgentRunHost {
  openAgent(request: HarnessActivation): Promise<HarnessSession>;
  inspect(): HarnessRunSnapshot;
  close(reason?: string): Promise<void>;
}

export interface AgentRunHostFactory {
  openRun(request: HarnessRunSpec): Promise<AgentRunHost>;
  /**
   * How this host's agents are billed and where their spend is read. It belongs to the host,
   * because how an agent is launched decides who pays. Absent, nothing is read.
   */
  readonly accounting?: SessionAccounting;
  /**
   * The session `awf run --here` was started from, when this host drives one (ADR 0010). An agent
   * whose execution says `caller` is that session, and a run whose host has none has no caller.
   */
  readonly caller?: { harness: HarnessKind; cwd: string };
  /**
   * The session the run was started from, which a workflow may fork (story 027): handed over with
   * `--here`, or waiting on `awf run`. A string says why there is none to fork; absent, the host
   * looks for none.
   */
  readonly calling?: CallingSession | string;
}

/** A session the run was started from and did not start, which it may fork. */
export type CallingSession = {
  readonly harness: HarnessKind;
  readonly session: string;
  /** Where it works, as its file records it. */
  readonly cwd: string;
  /**
   * The harness's own fork of it, or its copy `into` another home, on its last request's model;
   * `stop` ends it early, as the run closing does.
   */
  fork(deadline: AbsoluteDeadline, into?: SessionCopy, stop?: AbortSignal): Promise<NativeFork>;
};

/** Engine-owned configuration assembled once, outside workflow definitions. */
export interface AgentRuntimeConfig {
  aliases: RuntimeAliases;
  /**
   * Exactly one host serves every agent's placement and owns inspection, continuation, and cleanup
   * for this run.
   */
  host: AgentRunHostFactory;
}
