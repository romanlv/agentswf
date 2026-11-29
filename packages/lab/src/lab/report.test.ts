import { expect, test } from "bun:test";
import type { Outcome, RunRecord } from "../format/records";
import type { CaseRow, StoredTrialView } from "./outcome";
import { renderRun } from "./report";
import { resolveSettings } from "./trial-settings";

const run = (cases: readonly string[], columns: number): RunRecord => ({
  kind: "awf.case-run/1",
  id: "20261125-000000-abcd",
  dataset: "ds",
  folders: [
    {
      path: "/p",
      branch: "main",
      commit: null,
      dirty: false,
      version: "1.0.0",
      ...resolveSettings({} as never),
    },
  ],
  columns: Array.from({ length: columns }, (_, i) => ({ folder: 0, params: { m: `v${i}` } })),
  asked: cases.map((c) => ({ case: c, trials: 1 })),
  started: "2026-11-25T00:00:00.000Z",
  finished: "2026-11-25T00:01:00.000Z",
});

const row = (name: string, outcome: Outcome | undefined): CaseRow => ({
  name,
  tally:
    outcome === "graded by numbers"
      ? { passed: 0, failed: 0, trials: 1, need: 1, none: "graded by numbers" }
      : outcome === "passed"
        ? { passed: 1, failed: 0, trials: 1, need: 1, verdict: "passed" }
        : { passed: 0, failed: 0, trials: 1, need: 1, verdict: "unclear", note: "1 not run" },
  knownFailing: false,
  brokenTrial: false,
  onlyPreconditions: false,
  labTrial: false,
  outcomes: outcome ? [outcome] : [],
  notes: [],
  history: [],
});

const trial = (name: string, column: number, numbers: boolean): StoredTrialView =>
  ({
    record: { case: name, column, runId: "r", ms: 1000, unused: [], kept: [], agents: 0 },
    scores: [
      {
        kind: "awf.case-score/1",
        at: "2026-11-25T00:01:00.000Z",
        entries: [
          numbers
            ? {
                grader: "counts",
                version: "1.0.0",
                key: "0".repeat(64),
                numbers: { hits: { count: 1, of: 2 } },
              }
            : {
                grader: "expect",
                version: "1.0.0",
                key: "0".repeat(64),
                verdict: "passed",
                reasons: [],
              },
        ],
      },
    ],
  }) as never;

test("a dataset graded by numbers only gets no pass or fail lines, in any column", () => {
  const cases = ["a", "b"];
  const rows = cases.map((c) => row(c, "graded by numbers"));
  const trials = [0, 1, 2].flatMap((column) => cases.map((c) => trial(c, column, true)));
  const { text } = renderRun({
    run: run(cases, 3),
    rows,
    others: [rows, rows],
    trials,
    criteria: 0,
  });
  expect(text).toContain("numbers, m=v1: counts hits 2/4 (50%)");
  expect(text).not.toContain("came out differently");
  expect(text).not.toContain("more passes");
  expect(text).not.toContain("rates,");
  expect(text).not.toContain("no case graded");
});

test("columns a budget left short of different cases say which, once each", () => {
  const cases = ["a", "b", "c"];
  const full = cases.map((c) => row(c, "passed"));
  const short = [row("a", "passed"), row("b", undefined), row("c", undefined)];
  const trials = [
    ...cases.map((c) => trial(c, 0, false)),
    trial("a", 1, false),
    ...["a", "b"].map((c) => trial(c, 2, false)),
  ];
  const { text } = renderRun({
    run: run(cases, 3),
    rows: full,
    others: [short, [...full.slice(0, 2), row("c", undefined)]],
    trials,
    criteria: 0,
  });
  expect(text).toContain("  m=v1: 2 cases not run (b, c)\n  m=v2: 1 case not run (c)\n");
  expect(text).not.toMatch(/^ {2}m=v0: /m);
  expect(text.match(/not run \(/g)).toHaveLength(2);
  expect(text).toContain("more passes");
});

test("columns that ran the same cases name none not run", () => {
  const cases = ["a", "b"];
  const rows = [row("a", "passed"), row("b", undefined)];
  const trials = [0, 1].map((column) => trial("a", column, false));
  const { text } = renderRun({ run: run(cases, 2), rows, others: [rows], trials, criteria: 0 });
  expect(text).not.toContain("not run (");
});
