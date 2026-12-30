import { afterAll, describe, expect, test } from "bun:test";
import { defineWorkflow, type Schedule } from "@agentswf/contract/workflow";
import Type from "typebox";
import { appendIn } from "./in-lines";
import { claimRunLines, readRunLines } from "./run-lines";
import { createTempRunDirs } from "./testing";
import { RunWaits } from "./waits";
import { testWorkflow } from "./workflow-testing";

const Stop = Type.Object({ reason: Type.String() });
const AT = /^\d{4}-/;
const runDirs = createTempRunDirs();
afterAll(() => runDirs.cleanup());

/** A run that takes `count` firings of `every(schedule)` and returns what each carried. */
function repeating(schedule: Schedule | undefined, count: number) {
  return defineWorkflow({
    meta: { name: "repeating", description: "takes a few firings" },
    file: import.meta.path,
    events: { "repeating.stop": Stop },
    async run(wf) {
      const seen: { id: string; at: string; since: string }[] = [];
      const began = wf.now().toISOString();
      for await (const next of wf.select({
        tick: wf.every(schedule),
        stop: wf.signal("repeating.stop"),
      })) {
        if (next.stop) break;
        seen.push({ id: next.tick.id, at: next.tick.at, since: next.tick.since });
        if (seen.length === count) break;
      }
      return { began, seen };
    },
  });
}

type Seen = { began: string; seen: { id: string; at: string; since: string }[] };
const ms = (iso: string) => Date.parse(iso);
const until = (ending: object) => (ending as { until?: string }).until;

describe("wf.every", () => {
  test("fires every step from when the run first waits, since the one before", async () => {
    const run = await testWorkflow(repeating({ every: "30m" }, 3), {});
    const { began, seen } = run.value as Seen;
    expect(seen).toHaveLength(3);
    const steps = seen.map((each) => Math.round((ms(each.at) - ms(began)) / 60_000));
    expect(steps).toEqual([30, 60, 90]);
    expect(seen[1]?.since).toBe(seen[0]!.at);
    expect(seen[2]?.since).toBe(seen[1]!.at);
    expect(Math.round((ms(seen[0]!.at) - ms(seen[0]!.since)) / 60_000)).toBe(30);
    expect(new Set(seen.map((each) => each.id)).size).toBe(3);
  });

  test("comes at a cron expression's times", async () => {
    const run = await testWorkflow(repeating({ cron: "15 * * * *", timezone: "UTC" }, 2), {});
    const { seen } = run.value as Seen;
    expect(seen.map((each) => new Date(each.at).getUTCMinutes())).toEqual([15, 15]);
    expect(ms(seen[1]!.at) - ms(seen[0]!.at)).toBe(3_600_000);
  });

  test("keeps a weekday cron over a weekend, from the time the test starts at", async () => {
    const weekdays = { cron: "0 9 * * MON-FRI", timezone: "UTC" };
    // A Friday, after that day's time.
    const now = new Date("2027-01-08T10:00:00Z");
    const run = await testWorkflow(repeating(weekdays, 2), { now });
    const { seen } = run.value as Seen;
    expect(seen.map((each) => each.at)).toEqual([
      "2027-01-11T09:00:00.000Z",
      "2027-01-12T09:00:00.000Z",
    ]);
  });

  test("several missed while the run was busy come once, the latest", async () => {
    const workflow = defineWorkflow({
      meta: { name: "busy", description: "a body that sleeps through several times" },
      file: import.meta.path,
      events: { "busy.stop": Stop },
      async run(wf) {
        const seen: string[] = [];
        const began = wf.now().toISOString();
        for await (const next of wf.select({ tick: wf.every({ every: "10m" }) })) {
          seen.push(next.tick.at);
          if (seen.length === 1) await wf.sleep("busy", "55m");
          if (seen.length === 3) break;
        }
        return { began, seen };
      },
    });
    const run = await testWorkflow(workflow, {});
    const { began, seen } = run.value as { began: string; seen: string[] };
    expect(seen.map((at) => Math.round((ms(at) - ms(began)) / 60_000))).toEqual([10, 60, 70]);
  });

  test("a timetable with none never fires, and the run parks", async () => {
    const run = await testWorkflow(repeating(undefined, 1), {});
    expect(run.ending).toMatchObject({ kind: "parked" });
    expect(until(run.ending)).toBeUndefined();
  });

  test("parks until the next time", async () => {
    const run = await testWorkflow(repeating({ every: "1d" }, 1), { maxTimers: 0 });
    expect(until(run.ending)).toMatch(AT);
    expect(ms(until(run.ending)!) - Date.now()).toBeGreaterThan(23 * 3_600_000);
  });

  test("a continue counts a changed timetable from when it reads it, firing nothing past", async () => {
    const first = await testWorkflow(repeating({ every: "1d" }, 1), { maxTimers: 0 });
    // Two days on, the earlier attempt's time is long past; the changed timetable is not due yet.
    const old = first.run.map((line) => ({
      ...line,
      at: new Date(ms(line.at) - 2 * 86_400_000).toISOString(),
      ...("takes" in line && line.takes
        ? {
            takes: line.takes.map((take) =>
              take.counted
                ? {
                    ...take,
                    counted: new Date(ms(take.counted) - 2 * 86_400_000).toISOString(),
                    due: new Date(ms(take.due!) - 2 * 86_400_000).toISOString(),
                  }
                : take,
            ),
          }
        : {}),
    }));
    const changed = await testWorkflow(repeating({ every: "2d" }, 1), {
      maxTimers: 0,
      earlier: { run: old },
    });
    expect(ms(until(changed.ending)!) - Date.now()).toBeGreaterThan(47 * 3_600_000);

    const same = await testWorkflow(repeating({ every: "1d" }, 1), {
      maxTimers: 0,
      earlier: { run: old },
    });
    expect((same.value as Seen).seen).toHaveLength(1);
  });

  test("a time taken before a crash comes back", async () => {
    const first = await testWorkflow(repeating({ every: "1h" }, 1), {});
    const taken = (first.value as Seen).seen[0]!;
    // The crash: the took is written, the loop never asked for the next.
    const upTo = first.run.findIndex((line) => line.kind === "took") + 1;
    const again = await testWorkflow(repeating({ every: "1h" }, 1), {
      maxTimers: 0,
      earlier: { run: first.run.slice(0, upTo) },
    });
    expect((again.value as Seen).seen).toEqual([taken]);
  });

  test("is refused without events, for a wrong timetable, twice under a name, and in a race", async () => {
    const plain = defineWorkflow({
      meta: { name: "plain", description: "no events" },
      async run(wf) {
        wf.every({ every: "1h" });
        return null;
      },
    });
    await expect(testWorkflow(plain, {}).then((run) => run.value)).rejects.toThrow(
      "declares events",
    );
    const wrong = await testWorkflow(repeating({ cron: "61 * * * *" }, 1), {});
    expect(() => wrong.value).toThrow("wf.every: cron");
    const never = await testWorkflow(repeating({ cron: "0 0 30 2 *" }, 1), {});
    expect(() => never.value).toThrow("never comes");
    const seconds = await testWorkflow(repeating({ every: "90s" } as never, 1), {});
    expect(() => seconds.value).toThrow("at least 1m");

    const two = defineWorkflow({
      meta: { name: "two", description: "two timetables under one name" },
      file: import.meta.path,
      events: { "two.stop": Stop },
      async run(wf) {
        for await (const _ of wf.select({ tick: wf.every({ every: "1h" }) })) break;
        for await (const _ of wf.select({ tick: wf.every({ every: "2h" }) })) break;
        return null;
      },
    });
    const both = await testWorkflow(two, {});
    expect(() => both.value).toThrow("one timetable under a branch's name");

    const refused = defineWorkflow({
      meta: { name: "refused", description: "refused selects leave their names" },
      file: import.meta.path,
      events: { "refused.stop": Stop },
      async run(wf) {
        const hourly = () => wf.every({ every: "1h" });
        const daily = () => wf.every({ every: "1d" });
        const refusal = async (branches: Parameters<typeof wf.select>[0]) => {
          try {
            for await (const _ of wf.select(branches)) break;
          } catch (error) {
            return String(error);
          }
          return "";
        };
        const wrong = await refusal({ tick: hourly(), bad: 5 as never });
        for await (const _ of wf.select({ tick: daily() })) break;
        const conflicting = await refusal({ other: hourly(), tick: hourly() });
        for await (const _ of wf.select({ other: daily() })) break;
        return [wrong, conflicting];
      },
    });
    expect((await testWorkflow(refused, {})).value).toEqual([
      expect.stringContaining("bad"),
      expect.stringContaining("select's tick"),
    ]);

    const raced = defineWorkflow({
      meta: { name: "raced", description: "a race on wf.every" },
      file: import.meta.path,
      events: { "raced.stop": Stop },
      async run(wf) {
        await wf.race("once", { tick: wf.every({ every: "1h" }) as never });
        return null;
      },
    });
    const race = await testWorkflow(raced, {});
    expect(() => race.value).toThrow("a select's");
  });
});

test("a scheduled run reads which schedule started it", async () => {
  const workflow = defineWorkflow({
    meta: { name: "nightly", description: "says when it was started" },
    schedules: { nightly: { cron: "0 2 * * *" } },
    async run(wf) {
      return wf.scheduled ?? null;
    },
  });
  const at = "2026-12-21T07:00:00.000Z";
  const run = await testWorkflow(workflow, { scheduled: { name: "nightly", at } });
  expect(run.value).toEqual({ name: "nightly", at, since: at });
  expect((await testWorkflow(workflow, {})).value).toBeNull();
});

test("a time that moves at every read keeps no event from being taken", async () => {
  const runDir = runDirs.tempRunDir();
  const box = new RunWaits({
    runDir,
    lines: await claimRunLines(runDir, 1, new Date().toISOString()),
    locked: (work) => work(),
  });
  let reads = 0;
  const moving = () => {
    reads += 1;
    const due = new Date(Date.now() + 60_000 + reads).toISOString();
    return [{ name: "at:due", from: "soon", due }, { name: "ping.sent" }];
  };
  const taken = box.select(moving, undefined);
  await Bun.sleep(50);
  const at = new Date().toISOString();
  await appendIn(runDir, { id: "one", name: "ping.sent", data: {}, from: "operator", at });
  box.nudge();
  expect((await taken).id).toBe("one");
  expect((await readRunLines(runDir)).lines.length).toBeLessThan(20);
}, 10_000);
