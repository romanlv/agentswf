// When a timetable is next due. Pure: cron's own arithmetic is passed in.
import { durationMilliseconds, type Schedule } from "@agentswf/contract/workflow";

/** The first time after `after` a cron expression names, epoch ms; undefined when it never comes. */
export type NextCron = (after: number) => number | undefined;

/**
 * The one time a timetable counted from `from` is at: the latest passed by `now`, or else the first
 * to come. Several missed are one, so late runs once. Undefined for a cron that never comes.
 */
export function dueTime(
  schedule: Schedule,
  from: number,
  now: number,
  cron: NextCron,
): number | undefined {
  if (schedule.every !== undefined) {
    const every = durationMilliseconds(schedule.every);
    return from + Math.max(1, Math.floor((now - from) / every)) * every;
  }
  let due = cron(from);
  if (due === undefined || due > now) return due;
  for (;;) {
    const next = cron(due);
    if (next === undefined || next > now) return due;
    due = next;
  }
}

/** A timetable as one string, equal for two that say the same. */
export function scheduleKey({ every, cron, timezone }: Schedule): string {
  return JSON.stringify([every ?? null, cron ?? null, timezone ?? null]);
}

/** A timetable as a person reads it. */
export function scheduleText(schedule: Schedule): string {
  if (schedule.every !== undefined) return `every ${schedule.every}`;
  return schedule.timezone === undefined
    ? schedule.cron
    : `${schedule.cron} (${schedule.timezone})`;
}
