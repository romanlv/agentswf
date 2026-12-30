import {
  type AbsoluteDeadline,
  DeadlineExceededError,
  positiveDurationMilliseconds,
  type Timeout,
} from "@agentswf/contract/workflow";

export class WorkflowCancelledError extends Error {
  constructor(readonly reason: unknown) {
    super("workflow cancelled by operator");
    this.name = "WorkflowCancelledError";
  }
}

/**
 * Races `execute` against `signal` and `deadline`, if there is one; losing the race does not stop
 * `execute`.
 */
export async function runUntilStopped<T>(
  execute: () => Promise<T>,
  signal: AbortSignal | undefined,
  deadline: AbsoluteDeadline | undefined,
): Promise<T> {
  if (signal?.aborted) throw new WorkflowCancelledError(signal.reason);
  if (deadline && Date.now() >= deadline.unixMilliseconds)
    throw new DeadlineExceededError(deadline);
  let rejectStopped!: (error: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  const abort = () => rejectStopped(new WorkflowCancelledError(signal?.reason));
  signal?.addEventListener("abort", abort, { once: true });
  const cancelDeadline = deadline
    ? scheduleAt(deadline, () => {
        rejectStopped(new DeadlineExceededError(deadline));
      })
    : () => undefined;
  try {
    return await Promise.race([execute(), stopped]);
  } finally {
    cancelDeadline();
    signal?.removeEventListener("abort", abort);
  }
}

export function waitForDeadline<T>(
  promise: Promise<T>,
  deadline: AbsoluteDeadline | undefined,
): Promise<T> {
  if (!deadline) return promise;
  let cancelTimer: (() => void) | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    cancelTimer = scheduleAt(deadline, () => reject(new DeadlineExceededError(deadline)));
  });
  return Promise.race([promise, expired]).finally(() => cancelTimer?.());
}

export function scheduleAt(deadline: AbsoluteDeadline, action: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const schedule = () => {
    if (cancelled) return;
    const remaining = deadline.unixMilliseconds - Date.now();
    if (remaining <= 0) {
      action();
      return;
    }
    timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    timer.unref();
  };
  schedule();
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}

/** How late a timer fires before the event loop is taken to have been frozen. */
export const FROZEN_LOOP_LATE_MS = 100;
/** How long a bound held up by a frozen loop waits on a running one before it expires. */
export const FROZEN_LOOP_GRACE_MS = 1_000;
/** How many freezes one bound waits out: code that blocks every second can't hold it open. */
export const FROZEN_LOOP_REARMS = 3;

/**
 * Calls `expire` after `milliseconds`, as `schedule` does, for a short bound on engine I/O. A timer
 * that fires more than FROZEN_LOOP_LATE_MS late was held up by a frozen loop, a synchronous call
 * in workflow code, during which the I/O it bounds may have finished unseen: the bound gives it
 * FROZEN_LOOP_GRACE_MS of a running loop before it expires, up to FROZEN_LOOP_REARMS times.
 */
export function scheduleBound(
  milliseconds: number,
  expire: () => void,
  schedule: (delayMilliseconds: number, action: () => void) => () => void,
  now: () => number = Date.now,
): () => void {
  let due = now() + milliseconds;
  let rearms = 0;
  const fire = () => {
    if (now() - due <= FROZEN_LOOP_LATE_MS || rearms === FROZEN_LOOP_REARMS) return expire();
    rearms += 1;
    due = now() + FROZEN_LOOP_GRACE_MS;
    cancel = schedule(FROZEN_LOOP_GRACE_MS, fire);
  };
  let cancel = schedule(milliseconds, fire);
  return () => cancel();
}

/** The earlier of two deadlines, an absent one being none. */
export function earlierDeadline(
  left: AbsoluteDeadline,
  right: AbsoluteDeadline | undefined,
): AbsoluteDeadline;
export function earlierDeadline(
  left: AbsoluteDeadline | undefined,
  right: AbsoluteDeadline | undefined,
): AbsoluteDeadline | undefined;
export function earlierDeadline(
  left: AbsoluteDeadline | undefined,
  right: AbsoluteDeadline | undefined,
): AbsoluteDeadline | undefined {
  if (!left || !right) return left ?? right;
  return left.unixMilliseconds <= right.unixMilliseconds ? left : right;
}

export function deadlineWithin(
  milliseconds: number,
  ceiling: AbsoluteDeadline | undefined,
): AbsoluteDeadline {
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new Error(`timeoutMs is a positive duration, in whole milliseconds: not ${milliseconds}`);
  }
  return earlierDeadline({ unixMilliseconds: Date.now() + milliseconds }, ceiling);
}

/**
 * The deadline a call's `timeout` sets, never past `ceiling`, the deadlines around it; `ceiling`
 * when it sets none of its own. `null` from an untyped caller is no bound.
 */
export function boundedDeadline(
  timeout: Timeout | null | undefined,
  ceiling: AbsoluteDeadline | undefined,
): AbsoluteDeadline | undefined {
  return timeout == null ? ceiling : timeoutDeadline(timeout, ceiling);
}

/** The deadline `timeout` sets from now, never past `ceiling`; `ceiling` for `false`. */
function timeoutDeadline(
  timeout: Timeout,
  ceiling: AbsoluteDeadline | undefined,
): AbsoluteDeadline | undefined {
  if (timeout === false) return ceiling;
  if (timeout instanceof Date) {
    const at = timeout.getTime();
    if (!Number.isSafeInteger(at) || at < 0) throw new Error("a timeout's Date is a valid time");
    return earlierDeadline({ unixMilliseconds: at }, ceiling);
  }
  if (typeof timeout !== "string")
    throw new Error(
      `a timeout is a Duration such as "10m", a Date, or false; not ${JSON.stringify(timeout)}`,
    );
  return earlierDeadline(
    { unixMilliseconds: Date.now() + positiveDurationMilliseconds(timeout, "a timeout") },
    ceiling,
  );
}

export function assertDeadline(deadline: AbsoluteDeadline | undefined): void {
  if (!deadline) return;
  assertDeadlineValue(deadline);
  if (Date.now() >= deadline.unixMilliseconds) {
    throw new DeadlineExceededError(deadline);
  }
}

function assertDeadlineValue(deadline: AbsoluteDeadline): void {
  if (!Number.isSafeInteger(deadline.unixMilliseconds) || deadline.unixMilliseconds < 0) {
    throw new Error("deadline.unixMilliseconds must be a non-negative safe integer");
  }
}

export const CLEANUP_GRACE_MILLISECONDS = 5_000;

/**
 * What a harness bounds a run, an agent or a turn by when nothing else does. Workflow code sees no
 * deadline then; a harness needs one, and a timer cannot wait past about 24.8 days.
 */
const HARNESS_BOUND_MS = 7 * 24 * 60 * 60_000;

export function harnessDeadline(deadline: AbsoluteDeadline | undefined): AbsoluteDeadline {
  return deadline ?? { unixMilliseconds: Date.now() + HARNESS_BOUND_MS };
}

/** Waits `milliseconds`, or until `signal` aborts, whichever is first. */
export function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
