import type { HarnessRunSnapshot } from "./adapter";

/**
 * A run host's state, and the cleanup that ends it. Closing is idempotent and shared by everyone
 * who asks at once; one that failed says every reason, and may be tried again.
 */
export function runHostCleanup(
  settle: (reason?: string) => Promise<readonly PromiseSettledResult<unknown>[]>,
) {
  let state: HarnessRunSnapshot["state"] = "running";
  let attempt: Promise<void> | undefined;
  const cleanUp = async (reason?: string) => {
    state = "closing";
    const failures = (await settle(reason)).flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length > 0) throw new AggregateError(failures, "run host cleanup failed");
    state = "closed";
  };
  return {
    get state() {
      return state;
    },
    async close(reason?: string): Promise<void> {
      if (state === "closed") return;
      attempt ??= cleanUp(reason);
      try {
        await attempt;
      } catch (error) {
        attempt = undefined;
        throw error;
      }
    },
  };
}
