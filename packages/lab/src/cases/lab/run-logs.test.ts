import { describe, expect, test } from "bun:test";
import { harnessStop } from "./blame";
import { turnsOf } from "./run-logs";

const page = (events: unknown[]) => JSON.stringify({ v: 1, run: {}, events });
const turn = (fields: object) => ({
  handle: "l1",
  at: "2026-11-27T10:00:00.000Z",
  kind: "turn",
  attempt: 1,
  operationId: "op1",
  ...fields,
});

describe("turnsOf", () => {
  test("reads the turns and compactions, with their stage and times, skipping other events", () => {
    const turns = turnsOf(
      page([
        { handle: "a1", at: "x", kind: "activity", operation: null, activity: {} },
        turn({
          agent: "builder",
          outcome: "blocked",
          stage: "build",
          deliveredAt: "2026-11-27T10:00:00.000Z",
          settledAt: "2026-11-27T10:05:00.000Z",
        }),
        turn({ kind: "compact", agent: "builder", outcome: "answered" }),
        { handle: "r1", kind: "session", agent: "builder" },
        turn({ agent: 7, outcome: "failed" }),
      ]),
    );
    expect(turns).toEqual([
      {
        kind: "turn",
        attempt: 1,
        agent: "builder",
        outcome: "blocked",
        stage: "build",
        deliveredAt: "2026-11-27T10:00:00.000Z",
        settledAt: "2026-11-27T10:05:00.000Z",
      },
      { kind: "compact", attempt: 1, agent: "builder", outcome: "answered" },
    ]);
  });

  test("text that is no page is undefined", () => {
    expect(turnsOf("")).toBeUndefined();
    expect(turnsOf('{"v":1}')).toBeUndefined();
  });
});

describe("harnessStop", () => {
  const turns = turnsOf(
    page([
      turn({ agent: "a", outcome: "failed", stage: "one" }),
      turn({ agent: "b", outcome: "blocked", stage: "two" }),
      turn({ agent: "c", outcome: "timed-out", stage: "three" }),
      turn({ kind: "compact", agent: "d", outcome: "failed" }),
    ]),
  )!;

  test("names the last turn that ended blocked or failed, when the workflow erred", () => {
    expect(harnessStop("boom", turns)).toEqual({
      by: "harness",
      phase: "body",
      reason: "b's turn in stage two ended blocked; the run: boom",
    });
  });

  test("nothing when the workflow didn't err, or no turn was the harness's", () => {
    expect(harnessStop(undefined, turns)).toBeUndefined();
    expect(harnessStop("boom", turns.slice(2))).toBeUndefined();
  });
});
