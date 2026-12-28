import { expect } from "bun:test";
import * as fc from "fast-check";
import type { RunLine } from "../../packages/contract/src/records";
import { DERIVED_IDS } from "../../packages/engine/src/event-ids";
import { foldWaits, hasWork, nextTimer } from "../../packages/engine/src/run-policy/waits";
import { property } from "./property";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const due = fc.integer({ min: 1, max: 6 });

property(
  "a parked run has work from the time it is parked until, and none before",
  fc.record({
    timers: fc.array(fc.record({ due, named: fc.boolean(), cancelled: fc.boolean() })),
    times: fc.array(due),
  }),
  ({ timers, times }) => {
    const head = { attempt: 1, at: iso(T0) };
    const lines = timers.flatMap(({ due, cancelled }, n): RunLine[] => {
      const timer = {
        kind: "timer",
        ...head,
        name: `t${n}`,
        due: iso(T0 + due),
        when: "",
      } as const;
      return cancelled ? [timer, { ...timer, cancelled }] : [timer];
    });
    const takes = [
      ...timers.flatMap(({ named }, n) => (named ? [{ name: "timer:due", from: `t${n}` }] : [])),
      ...times.map((due, n) => ({ name: "at:due", from: `s${n}`, due: iso(T0 + due) })),
    ];
    const at = (now: number) => foldWaits({ lines, events: [], now, ids: DERIVED_IDS });
    const until = nextTimer(at(T0), takes) ?? Number.POSITIVE_INFINITY;
    for (let now = T0; now <= T0 + 7; now += 1)
      expect(hasWork(at(now), takes), iso(now)).toBe(now >= until);
  },
);
