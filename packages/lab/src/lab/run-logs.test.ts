import { describe, expect, test } from "bun:test";
import { harnessStop } from "./blame";
import { agentsOpenedOf, runFactsOf, turnsOf } from "./run-logs";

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
      turn({ agent: "a", outcome: "answered", stage: "one" }),
      turn({ agent: "b", outcome: "blocked", stage: "two" }),
      turn({ kind: "compact", agent: "d", outcome: "answered" }),
    ]),
  )!;
  const body = { workflowError: "boom", erred: "body" as const };

  test("names the last settled turn when it ended blocked or failed, then the body failed", () => {
    expect(harnessStop(body, turns)).toEqual({
      by: "harness",
      phase: "body",
      reason: "b's turn in stage two ended blocked; the run: boom",
    });
  });

  test("or the workflow stopped itself", () => {
    expect(harnessStop({ stopped: "stuck" }, turns)?.reason).toBe(
      "b's turn in stage two ended blocked; the workflow stopped: stuck",
    );
  });

  test("nothing when a turn settled after it, or the ending was a timeout or an error fact", () => {
    const later = turnsOf(
      page([
        turn({ agent: "b", outcome: "blocked", stage: "two" }),
        turn({ agent: "c", outcome: "timed-out", stage: "three" }),
      ]),
    )!;
    expect(harnessStop(body, later)).toBeUndefined();
    expect(harnessStop({}, turns)).toBeUndefined();
    expect(harnessStop({ workflowError: "timed out in body", erred: "timeout" }, turns)).toBe(
      undefined,
    );
    expect(harnessStop({ workflowError: "no build", erred: "facts" }, turns)).toBeUndefined();
  });

  test("a failed turn whose reason the ending quotes as a lost login is the provider's", () => {
    const failed = turnsOf(page([turn({ agent: "b", outcome: "failed", stage: "two" })]))!;
    const lost = {
      workflowError: "pi needs a login for openai: run `pi`, then /login",
      erred: "body" as const,
    };
    expect(harnessStop(lost, failed)).toMatchObject({ by: "provider", code: "login" });
    expect(harnessStop(lost, turns)).toMatchObject({ by: "harness" });
  });
});

describe("runFactsOf", () => {
  const opened = (agent: string, fields: object = {}) => ({
    handle: "o1",
    at: "2026-11-27T10:00:00.000Z",
    kind: "agent-opened",
    attempt: 1,
    agent,
    callPath: [],
    harness: "claude",
    cwd: "/w",
    ...fields,
  });

  test("counts turns by outcome and by agent over call paths and attempts; compactions left out", () => {
    const text = page([
      opened("checker"),
      opened("builder"),
      opened("idle"),
      opened("operator", { caller: true }),
      turn({ agent: "checker", outcome: "answered" }),
      turn({ agent: "checker", outcome: "timed-out", attempt: 2, callPath: ["c1"] }),
      turn({ agent: "builder", outcome: "blocked" }),
      turn({ kind: "compact", agent: "builder", outcome: "answered" }),
    ]);
    expect(agentsOpenedOf(text)).toEqual(["checker", "builder", "idle"]);
    expect(runFactsOf(turnsOf(text)!, agentsOpenedOf(text)!)).toEqual({
      _turns: 3,
      _turns_answered: 1,
      _turns_unanswered: 0,
      _turns_blocked: 1,
      _turns_timed_out: 1,
      _turns_failed: 0,
      _turns_cancelled: 0,
      _turns_by_checker: 2,
      _turns_by_builder: 1,
      _turns_by_idle: 0,
    });
  });

  test("a turn a message started counts among the turns, not as its agent's", () => {
    const text = page([
      opened("checker"),
      turn({ agent: "checker", outcome: "answered" }),
      turn({ agent: "checker", outcome: "answered", cause: { message: { from: "builder" } } }),
    ]);
    const turns = turnsOf(text)!;
    expect(turns[1]!.caused).toBe(true);
    expect(runFactsOf(turns, ["checker"])).toMatchObject({
      _turns: 2,
      _turns_answered: 2,
      _turns_by_checker: 1,
    });
  });
});
