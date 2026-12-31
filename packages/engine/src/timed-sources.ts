import type { Repeating, Schedule, TimeRead } from "@agentswf/contract/workflow";

/** A select's branch due by the clock: at a time the run's state holds, or on a timetable. */
export type TimedSource =
  | { kind: "at"; read: () => Date | null }
  | { kind: "every"; schedule: Schedule | undefined };

/** What each timed source the run issued is: only awf makes one, so only these are. */
const issued = new WeakMap<object, TimedSource>();

function issue(timed: TimedSource): object {
  const value = Object.freeze({});
  issued.set(value, timed);
  return value;
}

/** `wf.at(read)`: due at the time `read` returns. */
export function timeRead(read: () => Date | null): TimeRead {
  if (typeof read !== "function")
    throw new Error(
      "wf.at takes a function that reads a Date or null from the run's state, as () => new Date(asked.value.next)",
    );
  return issue({ kind: "at", read }) as TimeRead;
}

/** `wf.every(schedule)`: due again and again. */
export function repeating(schedule: Schedule | undefined): Repeating {
  return issue({ kind: "every", schedule }) as Repeating;
}

/** The timed source `value` is; undefined for anything else. */
export function timedOf(value: unknown): TimedSource | undefined {
  return typeof value === "object" && value !== null ? issued.get(value) : undefined;
}
