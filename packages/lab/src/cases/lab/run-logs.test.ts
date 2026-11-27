import { describe, expect, test } from "bun:test";
import { harnessStop } from "./blame";
import { runFactsOf, turnsOf } from "./run-logs";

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

describe("runFactsOf", () => {
  test("counts turns by outcome and agent, and times each agent's turns; compactions left out", () => {
    const turns = turnsOf(
      page([
        turn({
          agent: "checker",
          outcome: "answered",
          deliveredAt: "2026-11-27T10:00:00.000Z",
          settledAt: "2026-11-27T10:01:00.000Z",
        }),
        turn({ agent: "checker", outcome: "timed-out" }),
        turn({
          agent: "builder",
          outcome: "blocked",
          deliveredAt: "2026-11-27T10:02:00.000Z",
          settledAt: "2026-11-27T10:02:30.000Z",
        }),
        turn({ kind: "compact", agent: "builder", outcome: "answered" }),
      ]),
    )!;
    expect(runFactsOf(turns, 1234)).toEqual({
      _ms: 1234,
      _turns: 3,
      _turns_answered: 1,
      _turns_unanswered: 0,
      _turns_blocked: 1,
      _turns_timed_out: 1,
      _turns_failed: 0,
      _turns_cancelled: 0,
      _turns_by_checker: 2,
      _ms_by_checker: 60_000,
      _turns_by_builder: 1,
      _ms_by_builder: 30_000,
    });
  });
});
