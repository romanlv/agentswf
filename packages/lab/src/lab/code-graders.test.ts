import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeGraders } from "./code-graders";
import type { DatasetInfo } from "./dataset";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// The helper checks each grader's kind, not where `defineGrader` came from, so this file needs
// no linked lab.
const GRADERS = `
const kind = "awf.case-grader/0";
const sees = {
  kind,
  name: "sees",
  reads: "trial",
  grade: (input) => ({
    verdict: "passed",
    reasons: [{ about: "input", text: JSON.stringify(Object.keys(input).sort()) + " " + input.case.name + " " + process.cwd() }],
  }),
};
const seesFacts = {
  kind,
  name: "seesFacts",
  reads: "facts",
  grade: (input) => ({
    verdict: "passed",
    reasons: [{ about: "input", text: JSON.stringify(Object.keys(input).sort()) }],
  }),
};
const facts = {
  kind,
  name: "facts",
  reads: "trial",
  grade: ({ facts, stages }) => ({
    verdict: facts.n === 2 ? "passed" : "failed",
    numbers: { hits: { count: facts.n, of: 3 } },
    reasons: [{ about: "stages", text: JSON.stringify(stages) }],
  }),
};
const skips = { kind, name: "skips", reads: "trial", grade: () => ({ notApplies: "no refund" }) };
const throws = { kind, name: "throws", reads: "trial", grade: () => { throw new Error("no order.json"); } };
const wrong = { kind, name: "wrong", reads: "trial", grade: () => ({ verdict: "maybe" }) };
const slow = { kind, name: "slow", reads: "trial", grade: () => new Promise(() => setInterval(() => {}, 1000)) };
const plain = () => ({ verdict: "passed" });
const versioned = { kind, name: "versioned", version: "1.2.0", reads: "trial", grade: () => ({ verdict: "passed" }) };
const throwsVersioned = { kind, name: "throwsVersioned", version: "2.0.1", reads: "trial", grade: () => { throw new Error("broke"); } };
const badVersion = { kind, name: "badVersion", version: "1.2", reads: "trial", grade: () => ({ verdict: "passed" }) };
const forgot = { kind, name: "forgot", reads: "trial", grade: () => {} };
const both = { kind, name: "both", reads: "trial", grade: () => ({ verdict: "failed", notApplies: "n/a" }) };
const lingers = {
  kind,
  name: "lingers",
  reads: "trial",
  grade: () => {
    Bun.spawn(["sleep", "20"], { stderr: "inherit", stdout: "inherit" });
    return new Promise(() => setInterval(() => {}, 1000));
  },
};
export default { kind: "awf.case-grading/0", graders: [sees, seesFacts, facts, skips, throws, wrong, slow, plain, versioned, throwsVersioned, badVersion, forgot, both, lingers] };
`;

function setup(names: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "code-graders-")));
  roots.push(root);
  const dir = join(root, "evals", "set");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "grading.ts"), GRADERS);
  const trial = join(root, "trial");
  mkdirSync(join(trial, "scratch"), { recursive: true });
  mkdirSync(join(trial, "case"), { recursive: true });
  const dataset = {
    name: "set",
    evalDir: dir,
    grading: {
      graders: names.map((name) => ({
        grader: "code",
        name,
        version: "1.0.0",
        reads: name === "seesFacts" ? "facts" : "trial",
        manual: false,
      })),
    },
  } as unknown as DatasetInfo;
  return { root, dataset, trial };
}

const input = (trial: string) => ({
  case: {
    name: "one",
    dir: join(trial, "case"),
    input: {},
    key: {},
  },
  facts: { n: 2 },
  stages: { read: { ok: true } },
  result: { done: true },
  scratch: join(trial, "scratch"),
  kept: join(trial, "kept"),
  work: trial,
  env: { ...(process.env as Record<string, string>) },
  params: {},
});

describe("a dataset's own graders, run in a process of their own", () => {
  test("a grader that reads the trial is given the case, the facts, the record's values and the saved files, in the checkout", async () => {
    const { root, dataset, trial } = setup(["sees"]);
    const [grader] = codeGraders(dataset, root, 30_000);
    const out = await grader!.grade(input(trial));
    expect(out.verdict).toBe("passed");
    expect(out.reasons[0]!.text).toBe(
      `["case","facts","kept","params","result","scratch","stages"] one ${root}`,
    );
  });

  test("a grader that reads the facts is given the case, the facts and the params alone", async () => {
    const { root, dataset, trial } = setup(["seesFacts"]);
    const out = await codeGraders(dataset, root, 30_000)[0]!.grade(input(trial));
    expect(out.reasons[0]!.text).toBe('["case","facts","params"]');
  });

  test("it is given the facts and the stages; numbers come back", async () => {
    const { root, dataset, trial } = setup(["facts"]);
    const out = await codeGraders(dataset, root, 30_000)[0]!.grade(input(trial));
    expect(out).toEqual({
      verdict: "passed",
      numbers: { hits: { count: 2, of: 3 } },
      reasons: [{ about: "stages", text: '{"read":{"ok":true}}' }],
    });
  });

  test("a grader that doesn't apply says why", async () => {
    const { root, dataset, trial } = setup(["skips"]);
    const out = await codeGraders(dataset, root, 30_000)[0]!.grade(input(trial));
    expect(out).toEqual({ notApplies: "no refund", reasons: [] });
  });

  test("a throw, a wrong answer, a missing export or a hang errors the grade", async () => {
    const { root, dataset, trial } = setup([
      "throws",
      "wrong",
      "absent",
      "plain",
      "slow",
      "forgot",
      "both",
    ]);
    const graders = codeGraders(dataset, root, 2_000);
    const reasons = await Promise.all(
      graders.map((g) =>
        g.grade(input(trial)).then(
          () => "graded",
          (error: Error) => error.message,
        ),
      ),
    );
    expect(reasons[0]).toBe("no order.json");
    expect(reasons[1]).toContain("grader wrong's answer");
    expect(reasons[2]).toContain("lists no code grader absent");
    expect(reasons[3]).toContain("lists no code grader plain");
    expect(reasons[4]).toBe("grader slow took longer than 2s");
    expect(reasons[5]).toContain("gave no verdict, numbers or notApplies");
    expect(reasons[6]).toContain("notApplies with a verdict or numbers");
  });

  test("a grader whose own child outlives the kill doesn't hold the lab", async () => {
    const { root, dataset, trial } = setup(["lingers"]);
    const started = Date.now();
    const error = await codeGraders(dataset, root, 1_000)[0]!
      .grade(input(trial))
      .catch((e) => e);
    expect((error as Error).message).toBe("grader lingers took longer than 1s");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("a grade carries the grader's version, kept when it throws; a bad one errors", async () => {
    const { root, dataset, trial } = setup(["versioned", "throwsVersioned", "badVersion"]);
    const [ok, thrown, bad] = codeGraders(dataset, root, 30_000);
    expect((await ok!.grade(input(trial))).version).toBe("1.2.0");
    const error = await thrown!.grade(input(trial)).catch((e) => e);
    expect({ message: error.message, version: error.version }).toEqual({
      message: "broke",
      version: "2.0.1",
    });
    const refused = await bad!.grade(input(trial)).catch((e) => e);
    expect(refused.message).toStartWith("grader badVersion: version 1.2 is not semver");
    expect(refused.version).toBeUndefined();
  });
});
