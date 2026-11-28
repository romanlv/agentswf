import { describe, expect, test } from "bun:test";
import type { Outcome } from "../format/records";
import { gradeExpect } from "./expect";
import { type CaseTally, caseVerdict, exitCodeOf, isBroken, needOf, outcomeOf } from "./verdict";

const base = {
  leaked: false,
  workflowErred: false,
  stopped: false,
  verdicts: [],
  numbers: false,
  notGraded: false,
} as const;

describe("outcomeOf", () => {
  test("takes the first that applies: leaked, errored, stopped, failed, …, passed", () => {
    expect(outcomeOf({ ...base, leaked: true, errored: { by: "dataset" } })).toBe("leaked");
    expect(outcomeOf({ ...base, errored: { by: "grading" }, verdicts: ["failed"] })).toBe(
      "errored",
    );
    expect(outcomeOf({ ...base, stopped: true })).toBe("stopped");
    expect(outcomeOf({ ...base, workflowErred: true, verdicts: ["passed"] })).toBe("failed");
    expect(outcomeOf({ ...base, verdicts: ["passed", "undecided"] })).toBe("undecided");
    expect(outcomeOf({ ...base, verdicts: ["passed"] })).toBe("passed");
    expect(outcomeOf({ ...base, numbers: true })).toBe("graded by numbers");
    expect(outcomeOf({ ...base, notGraded: true })).toBe("not graded");
  });
});

const tally = (outcomes: Outcome[], trials = outcomes.length, pass = "all") =>
  caseVerdict(outcomes, trials, pass);

describe("caseVerdict", () => {
  test("three trials at the default bar", () => {
    expect(tally(["passed", "passed", "passed"]).verdict).toBe("passed");
    expect(tally(["passed", "passed", "failed"]).verdict).toBe("flaky");
    expect(tally(["passed", "failed", "failed"]).verdict).toBe("failed");
    expect(tally(["failed", "failed", "failed"]).verdict).toBe("failed");
    expect(tally(["passed", "passed", "undecided"]).verdict).toBe("unclear");
    expect(tally(["passed", "passed", "undecided"]).note).toBe("1 undecided");
  });

  test("a stopped trial counts as failed; errored trials leave a case unclear", () => {
    expect(tally(["stopped", "stopped", "passed"]).verdict).toBe("failed");
    expect(tally(["errored", "errored", "errored"]).verdict).toBe("unclear");
  });

  test("an unclear note leaves out the one trial's outcome the row already names", () => {
    expect(caseVerdict(["passed", "passed", "errored"], 4, "all", "errored").note).toBe(
      "1 not run",
    );
    expect(caseVerdict(["errored", "errored", "leaked"], 3, "all", "errored").note).toBe(
      "2 errored, 1 leaked",
    );
  });

  test("a 2/3 bar passes with one failed trial, and asks every trial at one or two", () => {
    expect(tally(["passed", "passed", "failed"], 3, "2/3").verdict).toBe("passed");
    expect(needOf("2/3", 1)).toBe(1);
    expect(needOf("2/3", 2)).toBe(2);
    expect(tally(["passed"], 1, "2/3").note).toContain("asks every one");
  });

  test("no verdict when no trial was graded, or only by numbers", () => {
    expect(tally(["not graded", "not graded"]).none).toBe("not graded");
    expect(tally(["graded by numbers", "not graded"]).none).toBe("graded by numbers");
  });
});

const row = (
  tally: Partial<CaseTally>,
  extra: { knownFailing?: boolean; brokenTrial?: boolean; onlyPreconditions?: boolean } = {},
) => ({
  tally: { passed: 0, failed: 0, trials: 1, need: 1, ...tally },
  knownFailing: extra.knownFailing ?? false,
  brokenTrial: extra.brokenTrial ?? false,
  ...(extra.onlyPreconditions ? { onlyPreconditions: true } : {}),
});

describe("exitCodeOf", () => {
  test("0 when all passed, 1 on a failed case, 3 on flaky or unclear", () => {
    expect(exitCodeOf({ cases: [row({ verdict: "passed" })], partial: false })).toBe(0);
    expect(
      exitCodeOf({
        cases: [row({ verdict: "failed" }), row({ verdict: "passed" })],
        partial: false,
      }),
    ).toBe(1);
    expect(exitCodeOf({ cases: [row({ verdict: "flaky" })], partial: false })).toBe(3);
    expect(exitCodeOf({ cases: [row({ verdict: "unclear" })], partial: false })).toBe(3);
  });

  test("5 when a trial errored by the dataset or grading, or leaked, unless a case failed", () => {
    expect(
      exitCodeOf({ cases: [row({ verdict: "unclear" }, { brokenTrial: true })], partial: false }),
    ).toBe(5);
    expect(
      exitCodeOf({
        cases: [row({ verdict: "failed" }), row({ verdict: "unclear" }, { brokenTrial: true })],
        partial: false,
      }),
    ).toBe(1);
  });

  test("a known-failing case never changes it by its verdict, but its broken trial still gives 5", () => {
    const known = { knownFailing: true };
    expect(
      exitCodeOf({
        cases: [row({ verdict: "failed" }, known), row({ verdict: "passed" })],
        partial: false,
      }),
    ).toBe(0);
    expect(
      exitCodeOf({
        cases: [
          row({ verdict: "unclear" }, { ...known, brokenTrial: true }),
          row({ verdict: "passed" }),
        ],
        partial: false,
      }),
    ).toBe(5);
  });

  test("3 for a partial run, or when no case was graded; numbers count as graded", () => {
    expect(exitCodeOf({ cases: [row({ verdict: "passed" })], partial: true })).toBe(3);
    expect(exitCodeOf({ cases: [row({ none: "not graded" })], partial: false })).toBe(3);
    expect(exitCodeOf({ cases: [row({ none: "graded by numbers" })], partial: false })).toBe(0);
  });

  test("a precondition stop is 3 over its own failures only, never over a failed case or the lab's", () => {
    const broken = row({ verdict: "unclear" }, { brokenTrial: true, onlyPreconditions: true });
    const stop = { partial: false, preconditionStop: true };
    expect(exitCodeOf({ cases: [broken], ...stop })).toBe(3);
    const other = row({ verdict: "unclear" }, { brokenTrial: true });
    expect(exitCodeOf({ cases: [broken, other], ...stop })).toBe(5);
    expect(exitCodeOf({ cases: [row({ verdict: "passed" }), broken], ...stop })).toBe(3);
    expect(exitCodeOf({ cases: [row({ verdict: "failed" }), broken], ...stop })).toBe(1);
    expect(exitCodeOf({ cases: [{ ...broken, labTrial: true }], ...stop })).toBe(4);
  });

  test("isBroken: dataset, grading, harness and leaked; never the provider's", () => {
    expect(isBroken("errored", { by: "dataset" })).toBe(true);
    expect(isBroken("errored", { by: "harness" })).toBe(true);
    expect(isBroken("errored", { by: "provider" })).toBe(false);
    expect(isBroken("leaked")).toBe(true);
  });
});

describe("gradeExpect", () => {
  test("passes on exact values and fails on others, null against a value included", () => {
    expect(gradeExpect({ relevant: true }, { relevant: true, extra: "x" })).toEqual({
      verdict: "passed",
      reasons: [],
    });
    const failed = gradeExpect({ reply: null, short: false }, { reply: "hi", short: null });
    expect("verdict" in failed && failed.verdict).toBe("failed");
  });

  test("a missing fact or a type mismatch is the dataset's", () => {
    expect(gradeExpect({ relevant: true }, {})).toMatchObject({ errored: "facts-missing" });
    expect(gradeExpect({ relevant: true }, { relevant: "true" })).toMatchObject({
      errored: "fact-type",
    });
  });

  test("a number fact within a bound passes at it and fails past it", () => {
    const at = (n: number) => gradeExpect({ rounds: { max: 3 } }, { rounds: n });
    expect(at(3)).toEqual({ verdict: "passed", reasons: [] });
    expect(at(4)).toEqual({
      verdict: "failed",
      reasons: [{ about: "rounds", text: "rounds is 4, the key wants at most 3" }],
    });
    expect(gradeExpect({ n: { min: 1 } }, { n: 0 })).toEqual({
      verdict: "failed",
      reasons: [{ about: "n", text: "n is 0, the key wants at least 1" }],
    });
    expect(gradeExpect({ n: { min: 1, max: 3 } }, { n: 5 })).toEqual({
      verdict: "failed",
      reasons: [{ about: "n", text: "n is 5, the key wants between 1 and 3" }],
    });
    expect(gradeExpect({ n: { min: 1, max: 3 } }, { n: 2 })).toMatchObject({ verdict: "passed" });
    // null against a bound is the workflow's fail; a string against one, the dataset's wiring.
    expect(gradeExpect({ n: { max: 3 } }, { n: null })).toMatchObject({ verdict: "failed" });
    expect(gradeExpect({ n: { max: 3 } }, { n: "2" })).toMatchObject({ errored: "fact-type" });
  });

  test("a string is an exact value, never a bound", () => {
    expect(gradeExpect({ s: "<= 3" }, { s: "<= 3" })).toMatchObject({ verdict: "passed" });
    expect(gradeExpect({ n: "<= 3" }, { n: 1 })).toMatchObject({ errored: "fact-type" });
  });

  test("a _ name is read from the run facts alone; one they lack is facts-missing", () => {
    expect(gradeExpect({ _turns: 2 }, { _turns: 2 }, {})).toEqual({
      errored: "facts-missing",
      reason: "the run's record gave no _turns, which the key's expect names",
    });
    expect(gradeExpect({ _turns: 2, ok: true }, { ok: true }, { _turns: 2 })).toEqual({
      verdict: "passed",
      reasons: [],
    });
  });

  test("a trial kept before the lab read run facts has none, told apart from an empty set", () => {
    expect(gradeExpect({ _turns: 2 }, {})).toEqual({
      errored: "facts-missing",
      reason: "_turns: kept before the lab read run facts; run it again",
    });
    expect(gradeExpect({ ok: true }, { ok: true })).toMatchObject({ verdict: "passed" });
  });
});
