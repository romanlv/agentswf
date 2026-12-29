// The record of one workflow turned on, and how each of its schedules moves on. It is no timetable
// to run by: the workflow's file is read each time. Nothing here reads, writes or changes what it
// is given.
import type { Schedule, Schedules } from "@agentswf/contract/workflow";
import { dueAt } from "../cron";
import { scheduleKey } from "../run-policy/schedule-times";

export const SCHEDULE_FORMAT = 1;

/** What one schedule's name has done. */
export type ScheduleEntry = {
  /** As last read from the file, by `add` or a tick; an edit is told by comparing with it. */
  timetable: Schedule;
  /** When it was first read as it is. */
  read: string;
  /** When the name was first read, whatever it said. */
  first: string;
  /** The time the last run was started for. */
  last?: string;
  /** The id of the last run a tick started. */
  run?: string;
  /** The ids of its runs not seen finished, each written before its run is made. */
  open?: string[];
  /** The file no longer has it: kept, so a line put back goes on from its last run. */
  off?: true;
};

export type ScheduleEntries = Record<string, ScheduleEntry>;

export type ScheduleRecord = {
  v: typeof SCHEDULE_FORMAT;
  workflow: string;
  project: string;
  file: string;
  /** The `PATH` of the shell that turned it on, which its runs are started with. */
  path: string;
  names: ScheduleEntries;
};

/** The record's entries for the timetables the file has now: an edited one counts from `now`. */
export function reconcile(
  names: ScheduleEntries,
  schedules: Schedules,
  now: number,
): ScheduleEntries {
  const read = new Date(now).toISOString();
  const gone = Object.entries(names)
    .filter(([name]) => !Object.hasOwn(schedules, name))
    .map(([name, entry]) => [name, { ...entry, off: true as const }] as const);
  const here = Object.entries(schedules).map(([name, timetable]) => {
    const known = names[name];
    if (known && !known.off && scheduleKey(known.timetable) === scheduleKey(timetable))
      return [name, known] as const;
    const { off: _, ...kept } = known ?? { first: read };
    return [name, { ...kept, timetable, read }] as const;
  });
  return Object.fromEntries([...gone, ...here]);
}

/** The entries the file has. */
export function entriesOn(record: ScheduleRecord): [string, ScheduleEntry][] {
  return Object.entries(record.names).filter(([, entry]) => !entry.off);
}

/** The time `entry` is at: passed and to be started, or the next to come. */
export function entryDue(entry: ScheduleEntry, now: number): number {
  const from = Math.max(Date.parse(entry.read), entry.last ? Date.parse(entry.last) : 0);
  return dueAt(entry.timetable, from, now);
}

/** The time of the run before the next one, or when the schedule was turned on. */
export const sinceOf = (entry: ScheduleEntry): string => entry.last ?? entry.first;

export const withEntry = (
  record: ScheduleRecord,
  name: string,
  entry: ScheduleEntry,
): ScheduleRecord => ({ ...record, names: { ...record.names, [name]: entry } });

/** `entry` with only `open` of its runs still to finish. */
export const leftOpen = (entry: ScheduleEntry, open: string[]): ScheduleEntry => ({
  ...entry,
  open,
});

/** `entry` with run `id` about to be made. */
export const runStarting = (entry: ScheduleEntry, id: string): ScheduleEntry =>
  leftOpen(entry, [...new Set([...(entry.open ?? []), id])]);

/** `entry` once run `id` was started for the time `at`. */
export const runStarted = (entry: ScheduleEntry, id: string, at: number): ScheduleEntry => ({
  ...entry,
  last: new Date(at).toISOString(),
  run: id,
});

/** `names` in another project: runs are kept by project, so the ones it had stay in the old. */
export function withoutRuns(names: ScheduleEntries): ScheduleEntries {
  return Object.fromEntries(
    Object.entries(names).map(([name, { run: _, open: __, ...entry }]) => [name, entry]),
  );
}
