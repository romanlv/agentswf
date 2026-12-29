import { nameProblem } from "./events";
import type { OutputSchema } from "./json";
import { durationMilliseconds } from "./waits";

/**
 * A timetable: every so often, `m`, `h` or `d`, or five cron fields (or `@hourly`, `@daily`,
 * `@weekly`, `@monthly`), read in `timezone`, else the machine's zone. `schedules` starts a run on
 * one; `wf.every` repeats in a run on one.
 */
export type Schedule =
  | {
      readonly every: `${number}m` | `${number}h` | `${number}d`;
      readonly cron?: never;
      readonly timezone?: never;
    }
  | { readonly cron: string; readonly timezone?: string; readonly every?: never };

/** When a workflow starts a run, by the name of each schedule. */
export type Schedules = Readonly<Record<string, Schedule>>;

/**
 * What a schedule hands the code: `at`, the time it came for, and `since`, the `at` of the one
 * before, or when the schedule was turned on or first waited on. ISO times.
 */
export type Tick = { at: string; since: string };

export const TICK_ID = "agentswf:Tick";

/** The schema of a `Tick`, which an agent's file declares a scheduled event's input with. */
export const Tick = {
  $id: TICK_ID,
  type: "object",
  properties: { at: { type: "string" }, since: { type: "string" } },
  required: ["at", "since"],
} as unknown as OutputSchema<Tick> & { readonly $id: typeof TICK_ID };

/** The schedule that started a run, as `wf.scheduled` has it. */
export type Scheduled = Tick & { name: string };

const SHORTEST = 60_000;

/**
 * What is wrong with a timetable's shape; undefined when it is sound. Whether a cron expression or
 * a time zone is one is the engine's to say.
 */
export function scheduleProblem(schedule: unknown): string | undefined {
  if (typeof schedule !== "object" || schedule === null || Array.isArray(schedule))
    return 'a schedule is { every: "30m" } or { cron: "0 9 * * *" }';
  const unknown = Object.keys(schedule).find((key) => !["every", "cron", "timezone"].includes(key));
  if (unknown !== undefined)
    return `a schedule has no ${unknown}: it is every, or cron and timezone`;
  const { every, cron, timezone } = schedule as Record<string, unknown>;
  if ((every === undefined) === (cron === undefined))
    return "a schedule has every or cron, one of them";
  if (every !== undefined) {
    if (timezone !== undefined) return "timezone goes with cron";
    let milliseconds: number;
    try {
      milliseconds = durationMilliseconds(every);
    } catch (error) {
      return (error as Error).message;
    }
    if (String(every).endsWith("s") || milliseconds < SHORTEST)
      return `every is minutes, hours or days, at least 1m, as a tick comes once a minute; not ${every}`;
    return undefined;
  }
  if (typeof cron !== "string" || cron.trim() === "") return "cron is a cron expression";
  if (timezone !== undefined && (typeof timezone !== "string" || timezone === ""))
    return 'timezone is a zone\'s name, such as "Europe/London"';
  return undefined;
}

/**
 * Why a workflow's `schedules` are not as `tsc` would have them for a file it never saw; undefined
 * when they are. A schedule's name is part of its runs' ids.
 */
export function schedulesProblem(schedules: unknown): string | undefined {
  if (schedules === undefined) return undefined;
  if (typeof schedules !== "object" || schedules === null || Array.isArray(schedules))
    return 'schedules names each schedule: { nightly: { cron: "0 2 * * *" } }';
  for (const [name, schedule] of Object.entries(schedules)) {
    const named = nameProblem(name);
    if (named) return `schedules: the name ${JSON.stringify(name)}: ${named}`;
    if (name.length > 100) return `schedules: the name ${name} is at most 100 characters`;
    const problem = scheduleProblem(schedule);
    if (problem) return `schedules: ${name}: ${problem}`;
  }
  return undefined;
}
