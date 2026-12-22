// A timetable against the machine: cron's arithmetic is Bun's, and a cron without `timezone` is
// read in the system's zone, whatever `TZ` the shell that ran awf had.
import { realpathSync } from "node:fs";
import { type Schedule, scheduleProblem } from "@agentswf/contract/workflow";
import { messageOf } from "./errors";
import { dueTime, type NextCron } from "./run-policy/schedule-times";

let zone: string | undefined;

/** The machine's zone, by what `/etc/localtime` links to; Bun's own where it links to none. */
export function systemZone(): string {
  if (zone !== undefined) return zone;
  try {
    zone = /zoneinfo\/(.+)$/.exec(realpathSync("/etc/localtime"))?.[1];
  } catch {
    // No link to read.
  }
  zone ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone;
}

function nextCron(schedule: Schedule): NextCron {
  return (after) =>
    Bun.cron
      .parse(schedule.cron as string, new Date(after), { tz: schedule.timezone ?? systemZone() })
      ?.getTime();
}

/** What is wrong with a timetable; undefined when it is one that comes due. */
export function timetableProblem(schedule: unknown): string | undefined {
  const shape = scheduleProblem(schedule);
  if (shape) return shape;
  const given = schedule as Schedule;
  if (given.every !== undefined) return undefined;
  try {
    if (nextCron(given)(Date.now()) === undefined) return `cron "${given.cron}" never comes`;
  } catch (error) {
    return `cron "${given.cron}": ${messageOf(error).replace(/^Bun\.cron(\.parse)?:\s*/, "")}`;
  }
  return undefined;
}

/** `dueTime` of a timetable already checked. */
export function dueAt(schedule: Schedule, from: number, now: number): number {
  const due = dueTime(schedule, from, now, nextCron(schedule));
  if (due === undefined) throw new Error(`cron "${schedule.cron}" never comes`);
  return due;
}
