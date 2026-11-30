/** An absolute wall-clock deadline. `unixMilliseconds` is a non-negative finite integer. */
export type AbsoluteDeadline = {
  unixMilliseconds: number;
};

/**
 * The single machine-readable rejection used by workflow waits without terminal outcomes, for a
 * deadline someone set: the run's, a stage's or `parallel` scope's, or a call's own `timeout`. One
 * whose `deadline` is not `wf.deadline` came from a scope or the call. A limit the engine keeps for
 * itself, as a fork's, fails as a plain `Error` instead.
 */
export class DeadlineExceededError extends Error {
  readonly code = "deadline-exceeded" as const;

  /** When it passed, a `Date` as every deadline an author sets is. */
  readonly deadline: Date;

  constructor(deadline: AbsoluteDeadline) {
    super(`Deadline exceeded at ${new Date(deadline.unixMilliseconds).toISOString()}`);
    this.name = "DeadlineExceededError";
    this.deadline = new Date(deadline.unixMilliseconds);
  }
}
