// What `run.jsonl` says of each `wf.every` branch, and when the branch is next due.
import type { WaitTake } from "@agentswf/contract/records";
import type { Schedule } from "@agentswf/contract/workflow";
import { scheduleKey } from "./schedule-times";

/** What the lines say of a `wf.every` branch. */
export type RepeatState = {
  /** Its timetable as last read, by `timetableKey`. */
  key: string;
  /** The wait that first read this timetable, since the last one that read another. */
  counted: string;
  /** When the run first waited on it with a timetable. */
  first?: string;
  /** The last time taken. */
  fired?: string;
};

/** Every `wf.every` branch, by its name. */
export type Repeats = ReadonlyMap<string, RepeatState>;

/** A branch's timetable as one string; empty while it has none. */
export function timetableKey(schedule: Schedule | null | undefined): string {
  return schedule ? scheduleKey(schedule) : "";
}

/** Folds the timetables a wait at `at` read. */
export function foldTimetables(
  repeats: Map<string, RepeatState>,
  takes: readonly WaitTake[],
  at: string,
): void {
  for (const { from, schedule, counted = at } of takes) {
    if (schedule === undefined || from === undefined) continue;
    const key = timetableKey(schedule);
    const known = repeats.get(from);
    if (known?.key === key) continue;
    const first = known?.first ?? (schedule === null ? undefined : counted);
    repeats.set(from, { ...known, key, counted, ...(first === undefined ? {} : { first }) });
  }
}

/** Folds the time `due` of `branch`, taken. */
export function foldFired(repeats: Map<string, RepeatState>, branch: string, due: string): void {
  const known = repeats.get(branch);
  if (known) repeats.set(branch, { ...known, fired: due });
}

/**
 * What a `wf.every` branch takes at a wait, by the clock the lines were folded at. Its timetable is
 * counted from the wait that first read it, or its last firing since, so a changed one fires
 * nothing past. `dueAt` gives the latest time passed since then, or the first to come.
 */
export function repeatTake(
  { repeats, now }: { repeats: Repeats; now: number },
  branch: string,
  schedule: Schedule | undefined,
  dueAt: (schedule: Schedule, from: number, now: number) => number,
): WaitTake {
  const take = { name: "at:due", from: branch };
  if (schedule === undefined) return { ...take, schedule: null };
  const known = repeats.get(branch);
  const counted =
    known?.key === timetableKey(schedule) ? known.counted : new Date(now).toISOString();
  const fired = known?.fired;
  const from = Math.max(Date.parse(counted), fired === undefined ? 0 : Date.parse(fired));
  const due = new Date(dueAt(schedule, from, now)).toISOString();
  return { ...take, schedule, counted, due, since: fired ?? known?.first ?? counted };
}
