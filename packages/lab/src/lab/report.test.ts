import { expect, test } from "bun:test";
import type { Outcome, RunRecord } from "../format/records";
import type { CaseRow, StoredTrialView } from "./outcome";
import { renderCase, renderRun } from "./report";
import { resolveSettings } from "./trial-settings";

const run = (cases: readonly string[], columns: number): RunRecord => ({
  kind: "awf.lab-run/1",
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
        kind: "awf.lab-score/1",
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

/** A trial that ran, its expect's verdict given, in a column. */
const ran = (name: string, column: number, verdict: "passed" | "failed", extra: object = {}) =>
  ({
    record: {
      case: name,
      column,
      trial: 1,
      trialId: `20261125T000000Z-${name}${column}`,
      ms: 2000 * (column + 1),
      estimate: 0.01 * (column + 1),
      agents: 1,
      priced: 1,
      unused: [],
      refused: [],
      files: [],
      leaked: false,
      ...extra,
    },
    scores: [
      {
        kind: "awf.lab-score/1",
        at: "2026-11-25T00:01:00.000Z",
        entries: [
          {
            grader: "expect",
            version: "1.0.0",
            key: "0".repeat(64),
            verdict,
            reasons: verdict === "failed" ? [{ about: "action", text: "the key wants ask" }] : [],
          },
        ],
      },
    ],
  }) as never as StoredTrialView;

const failedRow = (name: string): CaseRow => ({
  ...row(name, "passed"),
  tally: { passed: 0, failed: 1, trials: 1, need: 1, verdict: "failed" },
  outcomes: ["failed"],
});

test("a budget stop is the exit line's reason, and exits 3 though every case that ran passed", () => {
  const stopped = { ...run(["a", "b"], 1), stopped: "budget" as const };
  stopped.asked = [
    { case: "a", trials: 1 },
    { case: "b", trials: 2 },
  ];
  const passing = {
    ...row("b", "passed"),
    tally: { passed: 1, failed: 0, trials: 2, need: 1, verdict: "passed" as const },
  };
  const { text, exit } = renderRun({
    run: stopped,
    rows: [row("a", "passed"), passing],
    trials: [ran("a", 0, "passed"), ran("b", 0, "passed")],
    criteria: 0,
  });
  expect(exit).toBe(3);
  expect(text).toContain("stopped at --budget: 1 trial not run");
  expect(text).toEndWith("exit 3: stopped at --budget; run again to go on");
  // A case unclear for the trial it never ran has no detail to show.
  const short = renderRun({
    run: stopped,
    rows: [row("a", "passed"), row("b", undefined)],
    trials: [ran("a", 0, "passed")],
    criteria: 0,
  }).text;
  expect(short).toEndWith("exit 3: stopped at --budget; run again to go on");
  expect(short).toContain("stopped at --budget: 2 trials not run\n");
});

test("history has a legend, only when a row shows it; a failed case ends with its detail command", () => {
  const plain = renderRun({
    run: run(["a"], 1),
    rows: [failedRow("a")],
    trials: [ran("a", 0, "failed")],
    criteria: 0,
  }).text;
  expect(plain).not.toContain("history");
  expect(plain).toEndWith(
    "exit 1: a case that must pass failed\ndetail: awf-lab report abcd --case a",
  );
  const { text } = renderRun({
    run: run(["a"], 1),
    rows: [{ ...failedRow("a"), history: ["passed", "flaky"] }],
    trials: [ran("a", 0, "failed")],
    criteria: 0,
  });
  expect(text).toContain("   history ✓~\n");
  expect(text).toContain(
    "history: the earlier runs' verdicts, oldest first: ✓ passed · ✗ failed · ~ flaky · ? unclear",
  );
  const passed = renderRun({
    run: run(["a"], 1),
    rows: [row("a", "passed")],
    trials: [ran("a", 0, "passed")],
    criteria: 0,
  }).text;
  expect(passed).not.toContain("detail:");
  expect(passed).toContain("time per trial, median 2.0s · est. cost per trial, median $0.01");
});

test("columns where no case came out differently say only that; each column's medians are its row's", () => {
  const cases = ["a", "b", "c"];
  const rows = cases.map((c) => row(c, "passed"));
  const trials = [0, 1].flatMap((column) => cases.map((c) => ran(c, column, "passed")));
  const { text } = renderRun({ run: run(cases, 2), rows, others: [rows], trials, criteria: 0 });
  expect(text).toContain("no case came out differently in m=v1\n");
  // One trial a case: examples, so no rates lines beside the line that says so.
  expect(text).not.toContain("rates,");
  expect(text).toContain("One trial each: these are examples, not rates.");
  expect(text).not.toContain("more passes");
  expect(text).not.toContain("difference from");
  expect(text).toMatch(/ {2}m=v0 +3 +0 +0 +0 +2\.0s +\$0\.01\n/);
  expect(text).toMatch(/ {2}m=v1 +3 +0 +0 +0 +4\.0s +\$0\.02\n/);
  expect(text).not.toContain("time per trial");
  expect(text).not.toContain("est. cost per trial");
  expect(text).toContain("all trials $0.09");
});

test("report --case says the label and logs commands once, the run facts that are some, and a failed trial's stages", () => {
  const reply = "x".repeat(400);
  const trials = [
    ran("a", 0, "failed", {
      runFacts: { _turns: 1, _turns_blocked: 0, _turns_failed: 0 },
      stages: { read: { ticket: "t" }, decide: { action: "decline", reply } },
      stubbedStages: { read: { ticket: "t" } },
    }),
    ran("a", 0, "passed", {
      trial: 2,
      trialId: "20261125T000001Z-a2",
      stages: { decide: { ok: 1 } },
    }),
  ];
  const text = renderCase({
    run: run(["a"], 1),
    row: failedRow("a"),
    trials,
    logsCommand: (_, shown) => `awf logs ${shown}`,
  });
  expect(text).toContain("  run facts: _turns 1\n");
  expect(text).not.toContain("_turns_blocked");
  const stage = text.split("\n").find((l) => l.startsWith("  stage decide: "))!;
  expect(stage.length).toBeLessThan(330);
  expect(stage).toEndWith("…");
  expect(text).not.toContain("stage read");
  expect(text.match(/stage decide/g)).toHaveLength(1);
  expect(text.match(/awf-lab label/g)).toHaveLength(1);
  expect(text).toEndWith(
    'label a trial: awf-lab label {trial id} --good | --needs-work "{note}"\na trial\'s logs: awf logs {trial id}',
  );
});
