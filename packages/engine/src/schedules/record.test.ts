import { expect, test } from "bun:test";
import { runStarted, runStarting, type ScheduleEntry, sinceOf, withoutRuns } from "./record";

const at = "2026-12-21T10:00:00.000Z";
const entry: ScheduleEntry = { timetable: { every: "1h" }, read: at, first: at, open: ["parked"] };

test("a run about to start is watched beside the ones still open, once, and counts only once started", () => {
  const starting = runStarting(runStarting(entry, "next"), "next");
  expect(starting).toEqual({ ...entry, open: ["parked", "next"] });
  expect(sinceOf(starting)).toBe(at);
  const due = Date.parse(at) + 3_600_000;
  const started = runStarted(starting, "next", due);
  expect(started).toEqual({ ...starting, run: "next", last: "2026-12-21T11:00:00.000Z" });
  expect(sinceOf(started)).toBe("2026-12-21T11:00:00.000Z");
});

test("in another project a schedule keeps when it last ran, and none of its runs", () => {
  const { open: _, ...kept } = entry;
  expect(withoutRuns({ hourly: { ...entry, run: "last", last: at } })).toEqual({
    hourly: { ...kept, last: at },
  });
});
