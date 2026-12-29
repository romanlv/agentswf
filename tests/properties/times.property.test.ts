import * as fc from "fast-check";
import { dueTime } from "../../packages/engine/src/run-policy/schedule-times";
import { claudeReset } from "../../packages/harness/src/usage/allowance";
import { property } from "./property";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const minutes = (from: number, to: number) =>
  fc.integer({ min: from / MINUTE, max: to / MINUTE }).map((minute) => minute * MINUTE);
const now = minutes(Date.UTC(2026, 0, 1), Date.UTC(2030, 0, 1));

property(
  "a timetable is at its latest time passed, or else its first to come",
  fc.record({
    from: fc.nat({ max: 50 }),
    now: fc.nat({ max: 100 }),
    every: fc.integer({ min: 1, max: 20 }),
    named: fc.uniqueArray(fc.nat({ max: 120 }), { maxLength: 10 }),
  }),
  ({ from, now, every, named }) => {
    const latest = (times: number[]) => {
      const counted = times.filter((time) => time > from).sort((a, b) => a - b);
      return counted.findLast((time) => time <= now) ?? counted[0];
    };
    const inMinutes = (time: number) => time * MINUTE;
    const everyTimes = Array.from({ length: 200 }, (_, n) => from + (n + 1) * every);
    const byEvery = dueTime(
      { every: `${every}m` },
      inMinutes(from),
      inMinutes(now),
      () => undefined,
    );
    if (byEvery !== inMinutes(latest(everyTimes)!)) throw new Error(`every: ${byEvery}`);
    const byCron = dueTime({ cron: "* * * * *" }, from, now, (after) =>
      named
        .filter((time) => time > after)
        .reduce<number | undefined>(
          (first, time) => (first === undefined || time < first ? time : first),
          undefined,
        ),
    );
    if (byCron !== latest(named)) throw new Error(`cron: ${byCron}, not ${latest(named)}`);
  },
);

/** As claude's `/usage` prints a reset. */
function printed(at: number, timeZone: string, dated: boolean): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  const time = `${parts.hour}${parts.minute === "00" ? "" : `:${parts.minute}`}${parts.dayPeriod?.toLowerCase()}`;
  return `${dated ? `${parts.month} ${parts.day} at ` : ""}${time} (${timeZone})`;
}

property(
  "claude's printed reset reads back as the time it names, in any zone",
  fc.record({
    now,
    // A whole day on, a time alone is today's again, and clocks go back as much as an hour.
    ahead: minutes(MINUTE, DAY - 70 * MINUTE),
    days: fc.nat({ max: 30 }),
    dated: fc.boolean(),
    zone: fc.constantFrom(
      "America/New_York",
      "Europe/Berlin",
      "Asia/Kolkata",
      "Australia/Lord_Howe",
      "America/Santiago",
    ),
  }),
  ({ now, ahead, days, dated, zone }) => {
    const reset = now + ahead + (dated ? days * DAY : 0);
    const said = printed(reset, zone, dated);
    const read = Date.parse(claudeReset(said, now) ?? "");
    // Clocks going back name an hour twice, and either is right.
    const right = Math.abs(read - reset) <= 60 * MINUTE && printed(read, zone, dated) === said;
    if (!right) throw new Error(`${said} read as ${new Date(read).toISOString()}`);
  },
);
