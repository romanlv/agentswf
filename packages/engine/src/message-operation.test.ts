import { describe, expect, test } from "bun:test";
import type { HarnessTurn } from "@agentswf/harness/adapter";
import { superviseMessageOperation } from "./message-operation";
import type { OperationMessages } from "./operation-liveness";

const turn = () =>
  ({
    settled: Promise.resolve({ state: "completed", reportedCostsUsd: [] }),
    release: async () => ({ kind: "released" }),
  }) as unknown as HarnessTurn;

/** A message operation whose turn asked a coordinator, answered after `answerMs` if given. */
function asking(answerMs?: number) {
  let answered = false;
  let wake = () => {};
  if (answerMs !== undefined)
    setTimeout(() => {
      answered = true;
      wake();
    }, answerMs);
  let turns = 0;
  const messages: OperationMessages = {
    pending: () => (answered && turns === 1 ? "continues" : "none"),
    awaiting: () => (answered ? undefined : { peer: "coordinator", outside: true }),
    turnEnded: () =>
      turns === 1 && !answered
        ? { kind: "wait", peer: "coordinator" }
        : turns === 1
          ? { kind: "continue" }
          : { kind: "settle" },
    continueWith: async () => {
      turns += 1;
      return turn();
    },
    reminderExpired: () => {},
    onChange: (changed) => {
      wake = changed;
      return () => {};
    },
  };
  return {
    messages,
    start: async () => {
      turns = 1;
      return turn();
    },
  };
}

describe("a message operation awaiting an outside participant", () => {
  test("its deadline does not cut the wait, and moves out by it", async () => {
    const started = Date.now();
    let deadline = started + 500;
    const moved: number[] = [];
    const { messages, start } = asking(800);
    const outcome = await superviseMessageOperation({
      deadline: () => deadline,
      extended: (later) => {
        moved.push(later);
        deadline = later;
      },
      start,
      messages,
      onStop: () => () => {},
    });
    expect(outcome.kind).toBe("answered");
    expect(moved).toHaveLength(1);
    expect(moved[0]! - (started + 500)).toBeGreaterThanOrEqual(400);
  });

  test("a deadline around it still ends the wait", async () => {
    const started = Date.now();
    const { messages, start } = asking();
    const outcome = await superviseMessageOperation({
      deadline: () => started + 20,
      ceiling: started + 120,
      start,
      messages,
      onStop: () => () => {},
    });
    expect(outcome).toMatchObject({
      kind: "timed-out",
      reason: "a deadline around it passed while it waited",
    });
    expect(outcome.settledAt).toBeGreaterThanOrEqual(started + 120);
  });
});

test("a message operation that times out keeps its screen; one that answers doesn't", async () => {
  const kept: string[] = [];
  const late = asking();
  let lateEnd = Number.POSITIVE_INFINITY;
  const timedOut = await superviseMessageOperation({
    deadline: () => lateEnd,
    ceiling: Date.now() + 200,
    start: async () => {
      const started = await late.start();
      lateEnd = Date.now() + 1_000;
      return started;
    },
    messages: late.messages,
    onStop: () => () => {},
    keepScreen: async () => {
      kept.push("timed-out");
    },
  });
  expect(timedOut.kind).toBe("timed-out");
  const answering = asking(10);
  const answeringEnd = Date.now() + 1_000;
  const answered = await superviseMessageOperation({
    deadline: () => answeringEnd,
    start: answering.start,
    messages: answering.messages,
    onStop: () => () => {},
    keepScreen: async () => {
      kept.push("answered");
    },
  });
  expect(answered.kind).toBe("answered");
  expect(kept).toEqual(["timed-out"]);
});
