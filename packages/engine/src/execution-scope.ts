import { AsyncLocalStorage } from "node:async_hooks";
import { type AbsoluteDeadline, DeadlineExceededError } from "@agentswf/contract/workflow";
import { assertDeadline, scheduleAt } from "./deadlines";
import type { Scope as MessagingScope } from "./messaging/routes";
import type { OperationStop } from "./operation-liveness";
import type { GroupProgress } from "./run-progress";
import type { OperationTags } from "./run-usage";

export const scopes = new AsyncLocalStorage<ExecutionScope>();

export class ExecutionScope {
  readonly #cancellers = new Set<(stop: OperationStop) => Promise<unknown>>();
  readonly #owned = new Set<Promise<unknown>>();
  #cancelled = false;
  #stop: OperationStop | undefined;
  #sealed = false;
  #cancellation: Promise<void> | undefined;

  constructor(
    readonly deadline: AbsoluteDeadline | undefined,
    /** The labelled `parallel` it runs in, for progress. */
    readonly group?: GroupProgress,
    /** The workflow stage everything in this scope runs in. */
    readonly stage?: string,
    /** The stage's messaging scope, where routes granted in it live and close. */
    readonly messages?: MessagingScope,
  ) {}

  get cancelled(): boolean {
    return this.#cancelled;
  }

  assertActive(): void {
    if (this.#cancelled || (this.deadline && Date.now() >= this.deadline.unixMilliseconds)) {
      throw new DeadlineExceededError(this.deadline ?? { unixMilliseconds: Date.now() });
    }
  }

  assertAccepting(): void {
    this.assertActive();
    if (this.#sealed) throw new Error("parallel execution scope is closed");
  }

  add(cancel: (stop: OperationStop) => Promise<unknown>): () => void {
    if (this.#cancelled) {
      try {
        void cancel(this.#stop!).catch(() => undefined);
      } catch {
        // Late registration keeps the stop fence synchronous, including a throwing canceller.
      }
      return () => undefined;
    }
    this.#cancellers.add(cancel);
    return () => this.#cancellers.delete(cancel);
  }

  track(promise: Promise<unknown>): void {
    this.assertAccepting();
    this.#owned.add(promise);
    promise.catch(() => undefined);
  }

  /**
   * Owns a message operation one of the stage's routes opened, even once the stage's function has
   * returned: a message held before then can open one after.
   */
  adopt(promise: Promise<unknown>): void {
    this.#owned.add(promise);
    promise.catch(() => undefined);
  }

  /** Until everything it owns has settled, what was adopted meanwhile included. */
  async settleOwned(): Promise<void> {
    let seen = 0;
    while (this.#owned.size > seen) {
      seen = this.#owned.size;
      const settled = await Promise.allSettled([...this.#owned]);
      const rejected = settled.find((result) => result.status === "rejected");
      if (rejected?.status === "rejected") throw rejected.reason;
    }
  }

  seal(): void {
    this.#sealed = true;
  }

  cancel(
    stop: OperationStop = { kind: "cancelled", reason: "parallel execution cancelled" },
  ): Promise<void> {
    if (this.#cancellation) return this.#cancellation;
    this.#cancelled = true;
    this.#stop = stop;
    this.#cancellation = Promise.allSettled(
      [...this.#cancellers].map((cancel) => Promise.resolve().then(() => cancel(stop))),
    ).then(() => undefined);
    return this.#cancellation;
  }
}

export function runParallel<Item, Result>(
  items: readonly Item[],
  operation: (item: Item, index: number) => Promise<Result>,
  deadline: AbsoluteDeadline | undefined,
  requestedConcurrency?: number,
  openGroup?: () => GroupProgress | undefined,
): Promise<Result[]> {
  assertDeadline(deadline);
  const concurrency = requestedConcurrency ?? Math.max(1, items.length);
  if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
    throw new Error("parallel concurrency must be a positive safe integer");
  }
  const parent = scopes.getStore();
  parent?.assertAccepting();
  if (items.length === 0) return Promise.resolve([]);
  const execution = executeParallel(items, operation, deadline, concurrency, parent, openGroup?.());
  parent?.track(execution);
  return execution;
}

async function executeParallel<Item, Result>(
  items: readonly Item[],
  operation: (item: Item, index: number) => Promise<Result>,
  deadline: AbsoluteDeadline | undefined,
  concurrency: number,
  parent: ExecutionScope | undefined,
  group?: GroupProgress,
): Promise<Result[]> {
  // An unlabelled parallel inside a labelled one stays part of it.
  const scope = new ExecutionScope(
    deadline,
    group ?? parent?.group,
    parent?.stage,
    parent?.messages,
  );
  const removeFromParent = parent?.add((stop) => scope.cancel(stop));
  const results = new Array<Result>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    await scopes.run(scope, async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        scope.assertActive();
        if (group) group.started += 1;
        try {
          results[index] = await operation(items[index]!, index);
        } finally {
          if (group) group.done += 1;
        }
      }
    });
  });
  const completion = Promise.all(workers).then(async () => {
    scope.seal();
    await scope.settleOwned();
  });
  let cancelTimer: (() => void) | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    if (!deadline) return;
    cancelTimer = scheduleAt(deadline, () => {
      void scope
        .cancel({ kind: "timed-out", reason: "parallel deadline exceeded" })
        .then(() => reject(new DeadlineExceededError(deadline)));
    });
  });
  try {
    await Promise.race([completion, expiry]);
    if (scope.cancelled || (deadline && Date.now() >= deadline.unixMilliseconds)) {
      await scope.cancel({ kind: "timed-out", reason: "parallel deadline exceeded" });
      throw new DeadlineExceededError(deadline ?? { unixMilliseconds: Date.now() });
    }
    return results;
  } catch (error) {
    await scope.cancel();
    completion.catch(() => undefined);
    throw error;
  } finally {
    if (group) group.endedAt = Date.now();
    cancelTimer?.();
    removeFromParent?.();
  }
}

export function tagsOf(scope: ExecutionScope | undefined, label?: string): OperationTags {
  return {
    ...(scope?.stage === undefined ? {} : { stage: scope.stage }),
    ...(label === undefined ? {} : { label }),
  };
}
