import { expect } from "bun:test";
import * as fc from "fast-check";
import { createResultSlotRegistry } from "../../packages/engine/src/result-slots";
import { property } from "./property";

type Act = { do: "submit"; valid: boolean } | { do: "close" } | { do: "pass" } | { do: "extend" };
const act: fc.Arbitrary<Act> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constant("submit" as const), valid: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constantFrom<Act>({ do: "close" }, { do: "pass" }, { do: "extend" }) },
);

property(
  "answers racing each other, a close and the deadline: at most one is accepted, and all say which",
  fc.tuple(fc.scheduler(), fc.array(act, { minLength: 2, maxLength: 8 })),
  async ([scheduler, acts]) => {
    let now = 0;
    let deadline = 10;
    const timers = new Set<{ at: number; fire: () => void }>();
    const written: unknown[] = [];
    const recorded: { raw?: unknown; accepted: boolean }[] = [];
    let ended = false;
    const slots = createResultSlotRegistry({
      runDir: "/nowhere",
      now: () => now,
      schedule: (delay, fire) => {
        const timer = { at: now + delay, fire };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
      persistence: {
        writeAcceptedExclusive: async (_dir, _op, value) => {
          await scheduler.schedule(Promise.resolve(), "write");
          return written.push(value) === 1;
        },
        recordAnswer: async (_dir, _op, line) => {
          await scheduler.schedule(Promise.resolve(), "record");
          recorded.push(line);
        },
      },
    });
    const { settled } = await slots.open({
      operationId: "op",
      agentId: "agent",
      question: "review",
      deadline: { unixMilliseconds: deadline },
      semantic: async ({ value }) => {
        await scheduler.schedule(Promise.resolve(), "check");
        return (value as { valid: boolean }).valid
          ? { kind: "accepted" }
          : { kind: "rejected", reason: "wrong" };
      },
      onEvent: (event) => {
        if (event.kind !== "admitted") return;
        expect(ended, "admitted after the slot was closed").toBe(false);
        expect(event.admittedAt).toBeLessThan(deadline);
      },
    });
    let expiredEarly = false;
    void settled.then(({ kind }) => {
      expiredEarly = kind === "expired" && now < deadline;
    });
    const answers = scheduler.scheduleSequence(
      acts.map((each, n) => async () => {
        if (each.do === "submit") submitted.push(submit(n, each.valid));
        else if (each.do === "close") ended = (await slots.close("op")) || ended;
        else if (each.do === "extend") {
          slots.extend("op", { unixMilliseconds: deadline + 5 });
          deadline += 5;
        } else {
          now += 6;
          for (const timer of [...timers])
            if (timer.at <= now && timers.delete(timer)) timer.fire();
        }
      }),
    );
    const submitted: Promise<{ n: number; accepted: boolean }>[] = [];
    const submit = async (n: number, valid: boolean) => {
      const raw = JSON.stringify({ n, valid });
      const answer = { operationId: "op", agentId: "agent", source: "control-plane", raw } as const;
      return { n, accepted: (await slots.submit(answer)).kind === "accepted" };
    };
    await scheduler.waitIdle();
    await answers.task;
    const all = await Promise.all(submitted);
    await slots.close("op");
    const settlement = await settled;

    const accepted = all.filter((each) => each.accepted).map(({ n }) => ({ n, valid: true }));
    expect(expiredEarly).toBe(false);
    expect(accepted.length).toBeLessThanOrEqual(1);
    expect(written).toEqual(accepted);
    const said = recorded.filter((each) => each.accepted).map(({ raw }) => JSON.parse(String(raw)));
    expect(said).toEqual(accepted);
    expect(recorded).toHaveLength(all.length);
    if (settlement.kind === "accepted") expect([settlement.value]).toEqual(accepted);
    else if (!ended) expect(accepted).toEqual([]);
  },
  { runs: 2_000 },
);
