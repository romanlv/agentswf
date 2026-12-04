import { createHash } from "node:crypto";
import { parseRow, record, text } from "../json";
import { readable } from "../screen";
import {
  deadlineExceeded,
  localOutcome,
  MAX_TIMER_MS,
  type NativeTurnOutcome,
} from "../session-core";
import type { SettledState } from "../types";

export type HerdrResult =
  | { ok: true; result: Record<string, unknown>; stdout: string }
  | { ok: false; error: string; timedOut: boolean; cancelled: boolean };

/** One Herdr invocation, already bound to a session. */
export type HerdrCommand = (
  args: string[],
  timeoutMs?: number,
  signal?: AbortSignal,
) => Promise<HerdrResult>;

/**
 * Herdr reports the settled agent itself; the process kill is only a backstop for a herdr that
 * never returns. Without slack the kill lands on the same tick as the report, and an agent that
 * used its whole settle window is misread as a timeout with its transcript, session ref and usage
 * discarded.
 */
export const HERDR_REPORT_GRACE_MS = 30_000;

/** How long a prompt sent without Herdr's wait may take to be submitted. */
const PROMPT_SUBMIT_MS = 60_000;

export function readId(value: unknown, key: string): string | undefined {
  return text(record(value)?.[key]);
}

/** Herdr reports the harness's own session as `{ kind, value }`, not as a bare string. */
export function readSessionRef(agent: Record<string, unknown>): string | undefined {
  return readId(agent.agent_session, "value");
}

/** The agent an `agent` call reports, nested under `agent` or as the result itself. */
export function reportedAgent(result: Record<string, unknown>): Record<string, unknown> {
  return record(result.agent) ?? result;
}

export function readPaneId(result: Record<string, unknown>): string | null {
  const direct = result.pane_id;
  if (typeof direct === "string") return direct;
  return readId(result.root_pane ?? result.pane, "pane_id") ?? null;
}

function statusText(result: Record<string, unknown>): string | undefined {
  const status = result.agent_status ?? result.status ?? result.state;
  return typeof status === "string" ? status : undefined;
}

/** Anything Herdr reports that we do not recognize is `unknown`, never `done`. */
export function settledState(result: Record<string, unknown>): SettledState {
  switch (statusText(result)) {
    case "idle":
      return "idle";
    case "done":
      return "done";
    case "blocked":
      return "blocked";
    default:
      return "unknown";
  }
}

function herdrErrorCode(error: string): string | undefined {
  return readId(parseRow(error)?.error, "code");
}

/**
 * The envelope is truncated to 400 characters and may carry a preamble, so a parse failure is
 * ordinary and no decision can depend on one. The raw fallback matches the code field, never a
 * message that merely names the code: the prompt argv carries workflow-authored text that can
 * quote a code straight back.
 */
export function hasHerdrErrorCode(error: string, code: string): boolean {
  const parsed = herdrErrorCode(error);
  if (parsed !== undefined) return parsed === code;
  return new RegExp(`"code"\\s*:\\s*"${code}"`).test(error) || error.trim() === code;
}

export type ScreenSource = "recent-unwrapped" | "visible";

/**
 * The end of a pane's history, or its visible screen where Herdr refuses that history: it reads no
 * alternate-screen history of an agent it sees working (`agent_not_idle`). A read whose text is
 * compared with another's passes the `source` the first came from, so both come from one.
 */
export async function readShown(
  herdr: HerdrCommand,
  target: ["pane" | "agent", string],
  options: { lines?: number; source?: ScreenSource; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<HerdrResult & { source: ScreenSource }> {
  const [noun, id] = target;
  const read = (source: ScreenSource) =>
    herdr(
      [
        noun,
        "read",
        id,
        "--source",
        source,
        ...(source === "visible" || options.lines === undefined
          ? []
          : ["--lines", String(options.lines)]),
      ],
      options.timeoutMs,
      options.signal,
    );
  const first = options.source ?? "recent-unwrapped";
  const shown = await read(first);
  if (options.source || shown.ok || !hasHerdrErrorCode(shown.error, "agent_not_idle")) {
    return { ...shown, source: first };
  }
  return { ...(await read("visible")), source: "visible" };
}

const RESERVED_WORKSPACE_ENVIRONMENT = new Set(["PATH"]);

export function emptyEnvironmentArgs(names: readonly string[] | undefined): string[] {
  const args: string[] = [];
  for (const name of names ?? []) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`invalid Herdr workspace environment name: ${name}`);
    }
    if (RESERVED_WORKSPACE_ENVIRONMENT.has(name)) {
      throw new Error(`Herdr workspace environment is adapter-owned: ${name}`);
    }
    args.push("--env", `${name}=`);
  }
  return args;
}

export function safeAgentName(value: string, identity = value): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const rooted = /^[a-z]/.test(normalized) ? normalized : `a-${normalized}`;
  if (rooted === value && rooted.length <= 32 && identity === value) return rooted;

  const suffix = createHash("sha256").update(identity).digest("hex").slice(0, 12);
  const prefix = rooted.slice(0, 19).replace(/[-_]+$/, "");
  return `${prefix}-${suffix}`;
}

/** The terminal state an agent's own settled status proves, before any evidence is attached. */
export function settledOutcome(agent: Record<string, unknown>): {
  state: "completed" | "blocked" | "failed";
  detail?: string;
} {
  const status = statusText(agent);
  switch (settledState(agent)) {
    case "idle":
    case "done":
      return { state: "completed", ...(status ? { detail: status } : {}) };
    case "blocked":
      return { state: "blocked", ...(status ? { detail: status } : {}) };
    case "unknown":
      return { state: "failed", detail: status ?? "unknown agent status" };
  }
}

/**
 * Why a turn is blocked, from its pane's screen: Herdr's status says only `blocked`, so the
 * question the dialog asks, its last line ending in one, its frame dropped.
 */
export function blockedDetail(screen: string | undefined): string {
  const asked = readable(screen ?? "")
    .split("\n")
    .map((line) => line.replace(/^[\s│┃|╭╰─❯>]+|[\s│┃|╮╯─]+$/g, ""))
    .findLast((line) => line.endsWith("?"));
  return asked ? `its harness asks: ${asked.slice(0, 200)}` : "its harness is waiting at a prompt";
}

export const paneCancelled = () => localOutcome("cancelled", "pane operation cancelled");

export function herdrFailure(result: Extract<HerdrResult, { ok: false }>, remainingMs: number) {
  if (result.cancelled) return paneCancelled();
  if (result.timedOut || remainingMs <= 0) {
    return localOutcome("timed-out", "pane operation timed out");
  }
  return localOutcome("failed", result.error);
}

export const releaseDeadlineExceeded = () => localOutcome("timed-out", "release deadline exceeded");

/**
 * Watches an answered turn's release until `deadline`, under a signal of its own that `observers`
 * can abort.
 */
export async function observeRelease(
  deadline: number,
  observers: Set<AbortController>,
  observe: (signal: AbortSignal, remainingMs: number) => Promise<NativeTurnOutcome>,
): Promise<NativeTurnOutcome> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return releaseDeadlineExceeded();
  const observing = new AbortController();
  observers.add(observing);
  const timer = setTimeout(() => observing.abort(), Math.min(remaining, MAX_TIMER_MS));
  try {
    return await observe(observing.signal, remaining);
  } finally {
    clearTimeout(timer);
    observers.delete(observing);
  }
}

/** Herdr's report of `target`'s agent once its turn ends, or the outcome that ended the wait. */
export async function waitForTurnEnd(
  herdr: HerdrCommand,
  target: string,
  deadline: number,
  remainingMs: number,
  signal: AbortSignal,
): Promise<{ agent: Record<string, unknown> } | { failed: NativeTurnOutcome }> {
  const ended = await herdr(
    ["agent", "wait", target, "--timeout", String(remainingMs)],
    remainingMs,
    signal,
  );
  if (!ended.ok) return { failed: herdrFailure(ended, deadline - Date.now()) };
  return { agent: reportedAgent(ended.result) };
}

/** A release Herdr or the turn's record confirmed, in session `sessionRef` where it is known. */
export function releasedOutcome(
  outcome: Pick<NativeTurnOutcome, "state" | "detail">,
  sessionRef: string | undefined,
): NativeTurnOutcome {
  return {
    ...outcome,
    resultEvidence: { kind: "unavailable" },
    reportedCostsUsd: [],
    ...(sessionRef ? { sessionRef } : {}),
  };
}

/**
 * Herdr reported the prompt stalled after it accepted the submission, so the turn may be running:
 * settling would close the result slot under a live agent and arm the nudge, and resending would
 * duplicate a delivered prompt. It is waited out to `deadline`, then `after` runs.
 */
export async function waitOutStalledPrompt(
  deadline: number,
  signal: AbortSignal,
  after?: () => Promise<void>,
): Promise<NativeTurnOutcome> {
  if (!(await abortableDelay(Math.max(0, deadline - Date.now()), signal))) return paneCancelled();
  await after?.();
  return localOutcome(
    "timed-out",
    "operation deadline exceeded after a stalled prompt observation",
  );
}

/**
 * Herdr owns paste framing and writes Enter only after the text reaches the PTY. A `lead` is typed
 * into `pane` first, short: `pane send-text` writes raw keys, and a long text so typed lost its
 * start to the harness's own paste detection.
 */
export async function submitPrompt(
  herdr: HerdrCommand,
  target: string,
  pane: string,
  prompt: string,
  lead: string | undefined,
  waitMs: number,
  signal: AbortSignal,
  /** Waits for Herdr to see the turn end; without, returns once the prompt is submitted. */
  wait = true,
): Promise<HerdrResult> {
  if (lead && prompt.includes("\n")) {
    const typed = await herdr(["pane", "send-text", pane, lead], waitMs, signal);
    if (!typed.ok) return typed;
  }
  return herdr(
    wait
      ? ["agent", "prompt", target, prompt, "--wait", "--timeout", String(waitMs)]
      : ["agent", "prompt", target, prompt],
    // Submitting returns once the prompt is in; one that hangs is left to the turn's record.
    wait ? waitMs + HERDR_REPORT_GRACE_MS : Math.min(waitMs, PROMPT_SUBMIT_MS),
    signal,
  );
}

/**
 * Waits for `target`'s agent to stop working, before it is prompted again. Undefined once it has;
 * otherwise the outcome that ends the operation instead.
 */
export async function settleAgent(
  herdr: HerdrCommand,
  target: string,
  deadline: number,
  signal: AbortSignal,
): Promise<NativeTurnOutcome | undefined> {
  const waitMs = deadline - Date.now();
  if (waitMs <= 0) return deadlineExceeded();
  const waited = await herdr(
    ["agent", "wait", target, "--timeout", String(waitMs)],
    waitMs + HERDR_REPORT_GRACE_MS,
    signal,
  );
  if (!waited.ok) {
    if (waited.cancelled || signal.aborted) {
      return paneCancelled();
    }
    return herdrFailure(waited, deadline - Date.now());
  }
  return blockedBy(waited);
}

/** The outcome a dialog Herdr shows ends a turn with, where it shows one. */
export function blockedBy(result: HerdrResult): NativeTurnOutcome | undefined {
  const agent = result.ok ? reportedAgent(result.result) : undefined;
  return agent && settledState(agent) === "blocked"
    ? { ...settledOutcome(agent), resultEvidence: { kind: "unavailable" }, reportedCostsUsd: [] }
    : undefined;
}

/**
 * The clamp matters: this carries a whole operation deadline, and a `setTimeout` above 2^31−1 ms
 * fires at once, which would read as an expired wait.
 */
export function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => {
        signal?.removeEventListener("abort", abort);
        resolve(true);
      },
      Math.min(milliseconds, MAX_TIMER_MS),
    );
    const abort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
