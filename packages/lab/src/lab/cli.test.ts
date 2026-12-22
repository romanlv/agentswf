import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { OUTPUT_RECORD_VERSION } from "@agentswf/contract/records";
import { type GradeCase, gradeCase } from "../env/grade-case";
import { parseKey } from "../format/key";
import { TRIAL_ENV } from "../format/trial-env";
import type { TrialLine } from "../format/trial-file";
import { DEFAULT_PROPOSER } from "../loop/propose.workflow";
import type { Runner, RunOutput, RunRequest } from "../shared/runner";
import { runCases } from "./cli";
import type { CasesEnvironment, Options } from "./command-context";
import { folderDigest } from "./dataset";
import { buildCase } from "./folders";
import type { LabGrader } from "./grading";
import { type FolderSetup, inspectFolder, MIN_AGENTSWF } from "./inspect";
import { PROPOSER } from "./loop-command";
import { newestEntries, trialOutcome } from "./outcome";
import { Refusal } from "./refusal";
import { run as runCommand } from "./run-command";
import { readRunRecord, readTrials, runIds } from "./store";
import { usageProblems } from "./usage";
import { EXITS } from "./verdict";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// A commit starts `git maintenance run --auto --detach`, which outlives it and writes into .git:
// a test that then removes .git races it.
function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", "-c", "maintenance.auto=false", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

// The project's sources, spelled so the boundary checker never reads them as this file's imports.
const lazy = (spec: string) => `${"import"}(${JSON.stringify(spec)})`;

const LAB_ENTRY = JSON.stringify(join(import.meta.dir, "../env/index.ts"));
const IMPORTS = `import { better, defineGrader, defineGrading, defineLab, defineTarget, required, sentences, workflowGrader } from ${LAB_ENTRY};\n`;

/**
 * A `target.ts` the lab reads for its settings. The runner here is scripted, so its workflow and
 * setup never run.
 */
function targetTs(settings: object = {}, params = "") {
  const spec = { version: "1.0.0", sandbox: { by: "workflow" }, ...settings };
  return `${IMPORTS}export default defineTarget({
  ...${JSON.stringify(spec)},${params ? `\n  params: ${params},` : ""}
  workflow: async () => ({ default: { run: async () => null } }),
  setup: () => ({}),
} as never);
`;
}

/** Sets the version of a checkout's `target.ts` for dataset `ds`, as another branch would. */
function setVersion(checkout: string, version: string) {
  const file = join(checkout, "evals", "ds", "target.ts");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(/"version":"[^"]*"/, `"version":${JSON.stringify(version)}`),
  );
}

/** A dataset's settings, as the tests give them: each goes to the file that holds it now. */
type DatasetSpec = {
  /** `target.ts`'s; `{ by: "workflow" }` unless given, and the lab's default when given undefined. */
  sandbox?: unknown;
  limits?: { setup?: string; workflow?: string; after?: string };
  /** `target.ts`'s `params`, as TypeScript. */
  params?: string;
  pass?: string;
  /**
   * `grading.ts`'s graders: a grader `code` defines, by its name there, or a grader workflow in
   * the eval folder's `graders/`, named for its file.
   */
  graders?: (
    | string
    | {
        workflow: string;
        version?: string;
        reads?: "facts" | "trial";
        manual?: boolean;
        timeout?: string;
      }
  )[];
  /** TypeScript defining the code graders `graders` names. */
  code?: string;
  /** `grading.ts`'s compare, as TypeScript. */
  compare?: string;
  /** `grading.ts`'s facts, as TypeScript; the evidence's values unless given. */
  facts?: string;
  /** The `sentences` grader's agent. */
  judge?: { harness: string; model: string; voters?: number; version?: string };
  /** Cases whose keys say `holdout: true`. */
  holdout?: string[];
  /** The local file's. */
  concurrency?: number;
  /** The config's `reuse.days`. */
  reuseDays?: number;
};

/** `target.ts`'s params for a test that varies the model: no default, so each run names one. */
const MODEL = "{ model: required() }";

const TRIAL_FIELDS = ["sandbox", "limits"];

/** `grading.ts`'s source for a dataset's settings. */
function gradingTs(spec: DatasetSpec = {}) {
  const graders = [
    ...(spec.graders ?? []).map((g) =>
      typeof g === "string"
        ? g
        : `workflowGrader(() => ${lazy(`./${g.workflow}`)}, ${JSON.stringify({
            name: g.workflow.replace(/^graders\//, "").replace(/\.ts$/, ""),
            version: g.version ?? "1.0.0",
            reads: g.reads ?? "trial",
            ...(g.manual ? { manual: true } : {}),
            ...(g.timeout ? { timeout: g.timeout } : {}),
          })})`,
    ),
    ...(spec.judge
      ? [
          `sentences(${JSON.stringify({
            agent: `${spec.judge.harness}/${spec.judge.model}`,
            version: spec.judge.version ?? "1.0.0",
            ...(spec.judge.voters ? { voters: spec.judge.voters } : {}),
          })})`,
        ]
      : []),
  ];
  // The scripted trials give their facts as evidence's values, which `facts` reads back.
  const fields = [
    `facts: ${spec.facts ?? "(record) => (record.values ?? {}) as never"}`,
    ...(graders.length > 0 ? [`graders: [${graders.join(", ")}]`] : []),
    ...(spec.pass ? [`pass: ${JSON.stringify(spec.pass)}`] : []),
    ...(spec.compare ? [`compare: ${spec.compare}`] : []),
  ];
  return `${IMPORTS}${spec.code ?? ""}\nexport default defineGrading({ ${fields.join(", ")} });\n`;
}

/** Each dataset folder's settings as last written, for `writeCode` to add to. */
const specs = new Map<string, DatasetSpec>();

/** Writes a dataset's `target.ts` and `grading.ts` from its settings. */
function writeDataset(ds: string, spec: DatasetSpec = {}) {
  specs.set(ds, spec);
  const trial = Object.fromEntries(
    Object.entries(spec).filter(([field]) => TRIAL_FIELDS.includes(field)),
  );
  writeFileSync(join(ds, "target.ts"), targetTs(trial, spec.params));
  writeFileSync(join(ds, "grading.ts"), gradingTs(spec));
}

/**
 * Gives a dataset's `grading.ts` the code its `graders` names, as `const {name} = …`; an
 * `export const compare` becomes its compare.
 */
function writeCode(ds: string, code: string) {
  const compare = /export const compare\b/.test(code);
  writeDataset(ds, {
    ...specs.get(ds),
    code: code.replace(/export const /g, "const "),
    ...(compare ? { compare: "compare" } : {}),
  });
}

/** Gives a dataset's `grading.ts` a `sentences` grader of this agent. */
function writeJudge(ds: string, judge: NonNullable<DatasetSpec["judge"]>) {
  writeDataset(ds, { ...specs.get(ds), judge });
}

/** Writes `evals/awf-lab.config.ts`. */
function writeConfig(evals: string, config: object) {
  writeFileSync(
    join(evals, "awf-lab.config.ts"),
    `${IMPORTS}export default defineLab(${JSON.stringify(config)});\n`,
  );
}

/** Writes `evals/awf-lab.local.json`, which git must ignore. */
function writeLocal(evals: string, local: object) {
  writeFileSync(join(evals, ".gitignore"), "awf-lab.local.json\n");
  writeFileSync(join(evals, "awf-lab.local.json"), JSON.stringify(local));
}

type CaseSpec = {
  key?: string;
  files?: Record<string, string>;
  keyFiles?: Record<string, string>;
};

/** A project outside the repository: evals/ with one dataset `ds`, a folder of its own. */
function project(cases: Record<string, CaseSpec>, dataset: DatasetSpec = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-cases-test-")));
  roots.push(top);
  const root = join(top, "project");
  const evals = join(root, "evals");
  const ds = join(evals, "ds");
  mkdirSync(join(ds, "cases"), { recursive: true });
  writeDataset(ds, dataset);
  if (dataset.concurrency !== undefined) writeLocal(evals, { concurrency: dataset.concurrency });
  if (dataset.reuseDays !== undefined) writeConfig(evals, { reuse: { days: dataset.reuseDays } });
  for (const [name, spec] of Object.entries(cases)) {
    const key = spec.key ?? expectOk;
    const held = dataset.holdout?.includes(name);
    addCase(
      ds,
      name,
      held ? { ...spec, key: key.replace(/^---\n/, "---\nholdout: true\n") } : spec,
    );
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  const home = join(top, "home");
  const tmp = join(top, "tmp");
  mkdirSync(home);
  mkdirSync(tmp);
  return { top, root, evals, ds, home, tmp };
}

const MARKER = "lantern-copper-walrus-tangerine";
const keyMd = (front: string) => `---\nmarker: ${MARKER}\n${front}---\n\nWhy.\n`;
const expectOk = keyMd("expect:\n  ok: true\n");

function addCase(ds: string, name: string, spec: CaseSpec) {
  const dir = join(ds, "cases", name);
  mkdirSync(join(dir, "input"), { recursive: true });
  writeFileSync(join(dir, "key.md"), spec.key ?? expectOk);
  writeFileSync(join(dir, "input", "name.txt"), name);
  for (const [path, text] of Object.entries(spec.files ?? {})) {
    mkdirSync(dirname(join(dir, "input", path)), { recursive: true });
    writeFileSync(join(dir, "input", path), text);
  }
  for (const [path, text] of Object.entries(spec.keyFiles ?? {})) {
    mkdirSync(dirname(join(dir, "key", path)), { recursive: true });
    writeFileSync(join(dir, "key", path), text);
  }
}

/** What a trial's process does, scripted: the lines it writes and how its run ends. */
type Behaviour =
  | { facts: Record<string, unknown>; unused?: string[] }
  | { workflowError: string }
  | { setupError: string }
  | { refused: string }
  | { stop: string }
  | { login: true }
  | { breaks: true }
  | { scratch: Record<string, string>; facts: Record<string, unknown> }
  /** Files written in the scratch folder that `evidence` names, so the lab keeps them. */
  | { kept: Record<string, string>; facts: Record<string, unknown> }
  | { log: object[]; sandboxes?: object[]; facts: Record<string, unknown> }
  /** The trial file's lines as written, and the run's ending. */
  | { lines: (TrialLine | string)[]; outcome: string; reason: string }
  /** awf printed a record this lab can't read. */
  | { unread: string }
  /** The run's own folder holds these files, beside its records. */
  | { runFiles: Record<string, string>; facts: Record<string, unknown> }
  /** The run record's stages: name, milliseconds, and whether the case gave its value. */
  | { facts: Record<string, unknown>; runStages: [string, number, boolean?][] };

const pass: Behaviour = { facts: { ok: true } };
const fail: Behaviour = { facts: { ok: false } };

function record(request: RunRequest, runDir: string, outcome: string, extra: object): RunOutput {
  return {
    version: OUTPUT_RECORD_VERSION,
    ref: `lab-trial-ds/${request.id}`,
    runId: request.id,
    attempt: 1,
    workflow: { name: "lab-trial-ds", file: request.workflow },
    accounting: {
      wallMs: 5,
      totals: { agents: 0, known: 0, priced: 0, estimate: 0.001 },
      byModel: [],
    },
    usage: [],
    artifacts: runDir,
    outcome,
    ...extra,
  } as unknown as RunOutput;
}

/** A grader workflow's run, scripted: what it answers, given what `gradeCase()` read. */
type GraderPlay = (
  input: GradeCase,
  request: RunRequest,
) => { value: unknown; estimate?: number } | { outcome: "failed"; reason: string };

/** A runner that plays each case's behaviours in turn, as a trial's `defineEnv` would. */
function scripted(
  plays: Record<string, Behaviour[]>,
  grader?: GraderPlay,
  /** Plays for the trials of another code folder, by its root. */
  byRoot: Record<string, Record<string, Behaviour[]>> = {},
  /** Plays for the trials under some parameters, by them as `name=value`, space-separated. */
  byParams: Record<string, Record<string, Behaviour[]>> = {},
) {
  const calls: RunRequest[] = [];
  const graded: { input: GradeCase; files: string[]; request: RunRequest }[] = [];
  const seen: { name: string; caseFiles: string[]; scratchFiles: string[] }[] = [];
  const count = new Map<string, number>();
  const runner: Runner = async (request) => {
    calls.push(request);
    const env = request.env ?? {};
    const gradeDir = env[TRIAL_ENV.grade];
    if (gradeDir) {
      if (!grader) throw new Error("a grader workflow ran with no grader play");
      const was = process.env[TRIAL_ENV.grade];
      process.env[TRIAL_ENV.grade] = gradeDir;
      let input: GradeCase;
      try {
        input = gradeCase();
      } finally {
        if (was === undefined) delete process.env[TRIAL_ENV.grade];
        else process.env[TRIAL_ENV.grade] = was;
      }
      graded.push({
        input,
        files: readdirSync(gradeDir, { recursive: true }).map(String).sort(),
        request,
      });
      const runDir = join(request.runRoot, "grader", request.id);
      mkdirSync(runDir, { recursive: true });
      const played = grader(input, request);
      const base = record(request, runDir, "completed", {});
      const accounting = {
        ...base.accounting,
        wallMs: 7,
        totals: {
          ...base.accounting.totals,
          estimate: "estimate" in played ? (played.estimate ?? 0) : 0,
        },
        byModel: [{ model: "claude-haiku-5-5" }],
      };
      return {
        exitCode: 0,
        stderr: "",
        ms: 7,
        record:
          "outcome" in played
            ? record(request, runDir, "failed", { reason: played.reason, accounting })
            : record(request, runDir, "completed", { value: played.value, accounting }),
      };
    }
    const caseDir = env[TRIAL_ENV.case]!;
    const name = readFileSync(join(caseDir, "name.txt"), "utf8");
    const root = env[TRIAL_ENV.root] ?? "";
    const params = Object.entries(JSON.parse(env[TRIAL_ENV.params] ?? "{}") as object)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
    const at = count.get(`${root}\0${params}\0${name}`) ?? 0;
    count.set(`${root}\0${params}\0${name}`, at + 1);
    const list = (byParams[params] ?? byRoot[root] ?? plays)[name] ?? [pass];
    const play = list[Math.min(at, list.length - 1)]!;
    seen.push({
      name,
      caseFiles: readdirSync(caseDir, { recursive: true }).map(String),
      scratchFiles: readdirSync(request.cwd, { recursive: true }).map(String),
    });
    const trialFile = env[TRIAL_ENV.trial]!;
    const write = (line: TrialLine) =>
      writeFileSync(trialFile, `${JSON.stringify(line)}\n`, { flag: "a" });
    const runDir = join(request.runRoot, "lab-trial-ds", request.id);
    mkdirSync(runDir, { recursive: true });
    const done = (facts: Record<string, unknown>, extra: object = {}) => {
      write({ phase: "setup" });
      write({ phase: "body" });
      write({ phase: "evidence" });
      return {
        exitCode: 0,
        stderr: "",
        ms: 5,
        record: record(request, runDir, "completed", {
          value: {
            workflow: { name: "w" },
            result: { done: true },
            stages: {},
            stubbedStages: {},
            calls: {},
            requests: [],
            values: facts,
            files: [],
            unused: [],
            refused: [],
            ...extra,
          },
        }),
      };
    };
    const failed = (reason: string) => ({
      exitCode: 1,
      stderr: "",
      ms: 5,
      record: record(request, runDir, "failed", { reason }),
    });
    if ("breaks" in play) throw new Error("the disk is full");
    if ("unread" in play) return { exitCode: 0, stderr: "", ms: 5, unread: play.unread };
    if ("lines" in play) {
      for (const line of play.lines) {
        writeFileSync(trialFile, `${typeof line === "string" ? line : JSON.stringify(line)}\n`, {
          flag: "a",
        });
      }
      return {
        exitCode: 1,
        stderr: "",
        ms: 5,
        record: record(request, runDir, play.outcome, { reason: play.reason }),
      };
    }
    if ("runFiles" in play) {
      for (const [path, text] of Object.entries(play.runFiles)) {
        writeFileSync(join(runDir, path), text);
      }
    }
    if ("login" in play) {
      return failed("subscription authentication is required for claude: log in");
    }
    if ("setupError" in play) {
      write({ phase: "setup" });
      write({ error: { by: "dataset", phase: "setup", code: "threw", reason: play.setupError } });
      return failed(play.setupError);
    }
    if ("workflowError" in play) {
      write({ phase: "setup" });
      write({ phase: "body" });
      write({ error: { by: "workflow", phase: "body", reason: play.workflowError } });
      return failed(play.workflowError);
    }
    if ("refused" in play) {
      write({ phase: "setup" });
      write({ phase: "body" });
      write({
        refused: { what: "store.drop", by: "function", phase: "body", message: play.refused },
      });
      return done({ ok: true });
    }
    if ("stop" in play) {
      write({ phase: "setup" });
      write({ phase: "body" });
      write({ stopped: { reason: play.stop } });
      return {
        exitCode: 1,
        stderr: "",
        ms: 5,
        record: record(request, runDir, "stopped", { reason: play.stop }),
      };
    }
    if ("scratch" in play) {
      for (const [path, text] of Object.entries(play.scratch)) {
        mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
        writeFileSync(join(request.cwd, path), text);
      }
    }
    if ("kept" in play) {
      for (const [path, text] of Object.entries(play.kept)) {
        mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
        writeFileSync(join(request.cwd, path), text);
      }
      return done(play.facts, { files: Object.keys(play.kept) });
    }
    if ("log" in play) {
      writeFileSync(join(runDir, "log.jsonl"), play.log.map((l) => JSON.stringify(l)).join("\n"));
      return done(play.facts, {});
    }
    if ("runStages" in play) {
      const completed = done(play.facts, {
        stubbedStages: Object.fromEntries(
          play.runStages.filter(([, , stub]) => stub).map(([stage]) => [stage, null]),
        ),
      });
      return {
        ...completed,
        record: {
          ...completed.record,
          // A stubbed stage runs through the engine as any other, its work handing the value back.
          stages: play.runStages.map(([stage, spanMs]) => ({
            stage,
            source: "ran",
            outcome: "completed",
            attempt: 1,
            spanMs,
          })),
        } as unknown as RunOutput,
      };
    }
    return done(play.facts, "unused" in play && play.unused ? { unused: play.unused } : {});
  };
  return { runner, calls, seen, graded };
}

/** Where a dataset's `records` folder keeps this project's: named by its first commit. */
const recordsIn = (folder: string, root: string) =>
  join(
    folder,
    Bun.spawnSync(["git", "rev-list", "--max-parents=0", "HEAD"], { cwd: root })
      .stdout.toString()
      .trim()
      .slice(0, 12),
  );

/** The store a project's runs went to, under its home. */
/** The store's nth run, from 1, oldest first. */
const nthRun = (store: string, n: number) => runIds(store)[n - 1]!;

const storeOf = (where: { home: string }) =>
  join(
    where.home,
    ".awf/lab",
    readdirSync(join(where.home, ".awf/lab")).find((n) => n.startsWith("project-"))!,
  );

const fakeFolder = (root: string): FolderSetup => ({
  root,
  awf: { bin: join(root, "node_modules/agentswf/src/awf.ts"), dir: root, preload: "/fetch.ts" },
  version: MIN_AGENTSWF,
  bin: join(root, "node_modules/.bin"),
});

async function lab(
  where: { root: string; home: string; tmp: string; evals: string },
  argv: string[],
  extra: CasesEnvironment = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCases(argv, {
    cwd: where.root,
    home: where.home,
    tmp: where.tmp,
    env: { PATH: "/usr/bin:/bin" },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    inspect: async (root) => fakeFolder(root),
    logs: async () => ({ text: "" }),
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function run(
  cases: Record<string, CaseSpec>,
  plays: Record<string, Behaviour[]>,
  trials = 1,
  extra: CasesEnvironment = {},
  dataset: DatasetSpec = {},
) {
  const where = project(cases, dataset);
  const fake = scripted(plays);
  const result = await lab(where, ["run", "--yes", "--trials", String(trials)], {
    runner: fake.runner,
    ...extra,
  });
  return { ...result, where, fake };
}

const undecided: LabGrader = {
  name: "unsure",
  grade: async () => ({ verdict: "undecided", reasons: [{ about: "x", text: "could not tell" }] }),
};

describe("a case's verdict and the exit code, through the command line", () => {
  test("every case passed: 0", async () => {
    const { code, out } = await run({ a: {}, b: {} }, {}, 1);
    expect(code).toBe(0);
    expect(out).toMatch(/\npassed 2\nrate: [^\n]+\ntrials 2\n/);
    expect(out).not.toMatch(/failed 0|errored 0|leaked 0/);
    expect(out).toContain("exit 0");
  });

  test("a case that must pass failed: 1, with the failing fact", async () => {
    const { code, out } = await run({ a: {}, b: {} }, { b: [fail] });
    expect(code).toBe(1);
    expect(out).toContain("failed, must pass");
    expect(out).toContain("ok is false, the key wants true");
  });

  test("2 of 3 passed with one failed: flaky, 3", async () => {
    const { code, out } = await run({ a: {} }, { a: [pass, fail, pass] }, 3);
    expect(code).toBe(3);
    expect(out).toContain("flaky");
    expect(out).toContain("2/3");
  });

  test("a grader that can't tell leaves the case unclear: 3", async () => {
    const { code, out } = await run({ a: {} }, {}, 1, { graders: [undecided] });
    expect(code).toBe(3);
    expect(out).toContain("unclear");
  });

  test("the workflow erring on every trial fails the case: 1", async () => {
    const { code, out } = await run({ a: {} }, { a: [{ workflowError: "it crashed" }] }, 2);
    expect(code).toBe(1);
    expect(out).toContain("the workflow erred: it crashed");
  });

  test("setup erring on every trial is the dataset's: 5", async () => {
    const { code, out } = await run({ a: {} }, { a: [{ setupError: "no such file" }] }, 2);
    expect(code).toBe(5);
    expect(out).toContain("errored by dataset (threw): no such file");
  });

  test("a stopped run fails the case: 1", async () => {
    const { code, out } = await run({ a: {} }, { a: [{ stop: "nothing to do" }] });
    expect(code).toBe(1);
    expect(out).toContain("stopped: nothing to do");
  });

  test("a refused call errors the trial as the dataset's, though the run completed", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ refused: "no fake for store.drop in this case" }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("no fake for store.drop");
  });

  test("a known-failing case that fails leaves 0; one errored by the dataset gives 5", async () => {
    const known = { key: keyMd("expect:\n  ok: true\nknown-failing: true\n") };
    const failing = await run({ a: {}, k: known }, { k: [fail] });
    expect(failing.code).toBe(0);
    expect(failing.out).toContain("known failing 1");
    const broken = await run({ a: {}, k: known }, { k: [{ setupError: "bad" }] });
    expect(broken.code).toBe(5);
  });

  test("a known-failing case passing at three trials: 0, now passing", async () => {
    const known = { key: keyMd("expect:\n  ok: true\nknown-failing: true\n") };
    const { code, out } = await run({ k: known }, {}, 3);
    expect(code).toBe(0);
    expect(out).toContain("known failing, now passing");
    expect(out).toContain("remove known-failing from its key?");
  });

  test("a pass: 2/3 case with one failed trial passes", async () => {
    const twoOfThree = { key: keyMd("expect:\n  ok: true\npass: 2/3\n") };
    const { code } = await run({ a: twoOfThree }, { a: [pass, fail, pass] }, 3);
    expect(code).toBe(0);
  });

  test("a run where no case is graded exits 3", async () => {
    const { code, out } = await run({ a: { key: keyMd("") } }, {});
    expect(code).toBe(3);
    expect(out).toContain("no case was graded");
  });

  test("a grader that throws on every trial exits 5", async () => {
    const throws: LabGrader = {
      name: "broken",
      grade: async () => {
        throw new Error("grader bug");
      },
    };
    const { code, out } = await run({ a: {} }, {}, 2, { graders: [throws] });
    expect(code).toBe(5);
    expect(out).toContain("by grading");
  });

  test("a dataset's own grader in grading.ts fails a trial expect passed: 1, with its reason", async () => {
    const where = project({ a: {} }, { graders: ["strict"] });
    writeCode(
      where.ds,
      `export const strict = { kind: "awf.lab-grader/0", name: "strict", version: "1.0.0", reads: "trial",
        grade: ({ facts }) => ({ verdict: "failed", reasons: [{ about: "ok", text: "ok is " + facts.ok + ", and strict wants more" }] }) };`,
    );
    const fake = scripted({});
    const { code, out } = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(code).toBe(1);
    expect(out).toContain("strict: ok is true, and strict wants more");
  });

  test("a dataset's graders run after expect, in grading.ts's order, and are given limits.after", async () => {
    const where = project(
      { a: { key: keyMd("expect:\n  ok: true\n") } },
      { graders: ["counts", "slow"], limits: { after: "1s" } },
    );
    writeCode(
      where.ds,
      `const kind = "awf.lab-grader/0";
      export const counts = { kind, name: "counts", version: "1.0.0", reads: "trial", grade: () => ({ numbers: { hits: { count: 1, of: 2 } } }) };
      export const slow = { kind, name: "slow", version: "1.0.0", reads: "trial", grade: () => new Promise(() => setInterval(() => {}, 1000)) };`,
    );
    const { code } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(5);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    const entries = trial!.scores.at(-1)!.entries;
    expect(entries.map((e) => [e.grader, e.verdict ?? e.errored?.reason ?? e.numbers])).toEqual([
      ["expect", "passed"],
      ["counts", { hits: { count: 1, of: 2 } }],
      ["slow", "grader slow took longer than 1s"],
    ]);
  });

  test("the lab breaking mid-run exits 4 and leaves the run partial", async () => {
    const { code, where } = await run({ a: {}, b: {} }, { b: [{ breaks: true }] });
    expect(code).toBe(4);
    const runs = await lab(where, ["runs"]);
    expect(runs.out).toContain("the lab broke");
    // Stamped as it broke, so later grades are never counted as the run's.
    const store = storeOf(where);
    const record = JSON.parse(
      readFileSync(join(store, "runs", nthRun(store, 1), "run.json"), "utf8"),
    );
    expect(record.finished).toBeString();
    const report = await lab(where, ["report"]);
    expect(report.out).toContain("(partial)");
  }, 20_000);

  test("a provider's login refusal is tried once more at the end of its round", async () => {
    const { code, fake, out } = await run({ a: {} }, { a: [{ login: true }, pass] });
    expect(fake.calls).toHaveLength(2);
    expect(code).toBe(0);
    expect(out).toContain("passed 1");
  }, 20_000);

  test("a fact of no flat type errors the trial as fact-type", async () => {
    const { code, out } = await run({ a: {} }, { a: [{ facts: { ok: { nested: true } } }] });
    expect(code).toBe(5);
    expect(out).toContain("fact-type");
  });

  test("an unused mock is noted on a passing case", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ facts: { ok: true }, unused: ["store.list"] }] },
    );
    expect(code).toBe(0);
    expect(out).toContain("passed, with notes");
    expect(out).toContain("store.list was faked but never called");
  });

  test("a teardown that throws after the workflow failed errors the trial as the dataset's: 5", async () => {
    const lines: TrialLine[] = [
      { phase: "setup" },
      { phase: "body" },
      { error: { by: "workflow", phase: "body", reason: "the workflow broke" } },
      { phase: "teardown" },
      { error: { by: "dataset", phase: "teardown", code: "threw", reason: "teardown broke" } },
    ];
    const { code, out } = await run(
      { a: {} },
      { a: [{ lines, outcome: "failed", reason: "the workflow broke" }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("errored by dataset (threw): teardown broke");
  });

  test("a cancelled run errors the trial as the lab's: 4", async () => {
    const lines: TrialLine[] = [{ phase: "setup" }, { phase: "body" }, { cancelled: "body" }];
    const { code, out } = await run(
      { a: {} },
      { a: [{ lines, outcome: "cancelled", reason: "cancelled" }] },
    );
    expect(code).toBe(4);
    expect(out).toContain("1 by lab");
  });
});

describe("what the lab can't read errors the trial as the lab's, never graded: 4", () => {
  test("a run record of another version", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ unread: "awf printed a run record of version 99; this lab reads version 6" }] },
    );
    expect(code).toBe(4);
    expect(out).toContain("errored 1 (1 by lab)");
    expect(out).toContain("exit 4");
  });

  test("a trial file line that fits no shape", async () => {
    const lines = [{ phase: "setup" }, "not a line", { phase: "body" }] as (TrialLine | string)[];
    const { code, where } = await run(
      { a: {} },
      { a: [{ lines, outcome: "failed", reason: "x" }] },
    );
    expect(code).toBe(4);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toMatchObject({ by: "lab", phase: "after" });
    expect(trial!.record.errored?.reason).toContain("1 line of the trial file fit no shape");
    expect(trial!.scores).toEqual([]);
  });

  test("a run that printed no record is priced from its folder", async () => {
    let asked = 0;
    const { where } = await run({ a: {} }, { a: [{ unread: "awf printed no record" }] }, 1, {
      estimate: async () => {
        asked++;
        return 0.42;
      },
    });
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(asked).toBe(1);
    expect(trial!.record.estimate).toBe(0.42);
  });

  test("a run that printed its record is priced from it, never its folder", async () => {
    let asked = 0;
    await run({ a: {} }, { a: [pass] }, 1, {
      estimate: async () => {
        asked++;
        return 0.42;
      },
    });
    expect(asked).toBe(0);
  });

  test("awf logs that can't be read whole: fail closed", async () => {
    const { code, out } = await run({ a: {} }, {}, 1, {
      logs: async () => ({ unread: "awf logs left out the run's oldest events" }),
    });
    expect(code).toBe(4);
    expect(out).toContain("1 by lab");
  });
});

describe("the marker search reads the run's own folder", () => {
  test("a run file holding the marker is leaked, though awf logs showed nothing", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ runFiles: { "out.json": `{"x":"${MARKER}"}` }, facts: { ok: true } }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });
});

/**
 * `awf logs --json`'s page for a run whose turns ended so, each `agent:outcome[:stage]`, or
 * `opened:agent` for an agent the run opened.
 */
function logsPage(...turns: string[]): string {
  return JSON.stringify({
    v: 1,
    run: {},
    events: turns.map((turn, i) => {
      const [agent, outcome, stage] = turn.split(":");
      const at = { handle: `l${i + 1}`, at: "2026-11-27T10:00:00.000Z", attempt: 1 };
      if (agent === "opened") {
        return { ...at, kind: "agent-opened", agent: outcome, callPath: [], harness: "claude" };
      }
      return {
        ...at,
        kind: "turn",
        agent,
        outcome,
        operationId: `op${i + 1}`,
        callPath: [],
        ...(stage ? { stage } : {}),
      };
    }),
  });
}

/** The `awf logs` reader for a trial's run, its page by the trial's case. */
const logsByCase =
  (pages: Record<string, string>): CasesEnvironment["logs"] =>
  async (_awf, _root, _ref, env) => {
    const name = readFileSync(join(env[TRIAL_ENV.case]!, "name.txt"), "utf8");
    return { text: pages[name] ?? logsPage() };
  };

/** A trial whose setup found a precondition failed. */
const unmet = (what = "the site answers"): Behaviour => ({
  lines: [
    { phase: "setup" },
    {
      error: {
        by: "dataset",
        phase: "setup",
        code: "precondition",
        reason: `precondition "${what}" failed`,
      },
    },
  ],
  outcome: "failed",
  reason: `precondition "${what}" failed`,
});

describe("a harness's stop is the harness's, not the workflow's", () => {
  test("a blocked turn in a run the workflow erred: errored by harness, 5, not tried again", async () => {
    const { code, out, where, fake } = await run(
      { a: {} },
      { a: [{ workflowError: "the build agent gave no answer" }, pass] },
      1,
      { logs: logsByCase({ a: logsPage("planner:answered:plan", "builder:blocked:build") }) },
    );
    expect(code).toBe(5);
    expect(fake.calls).toHaveLength(1);
    expect(out).toContain("errored 1 (1 by harness)");
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toEqual({
      by: "harness",
      phase: "body",
      reason:
        "builder's turn in stage build ended blocked; the run: the build agent gave no answer",
    });
  });

  test("a failed turn between stages is the harness's too", async () => {
    const { code, where } = await run({ a: {} }, { a: [{ workflowError: "boom" }] }, 1, {
      logs: logsByCase({ a: logsPage("helper:failed") }),
    });
    expect(code).toBe(5);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored?.reason).toBe(
      "helper's turn between stages ended failed; the run: boom",
    );
  });

  test("a timed-out or unanswered turn stays the workflow's: failed", async () => {
    const { code, out } = await run({ a: {} }, { a: [{ workflowError: "out of time" }] }, 1, {
      logs: logsByCase({ a: logsPage("builder:timed-out:build", "checker:unanswered:check") }),
    });
    expect(code).toBe(1);
    expect(out).toContain("failed: the workflow erred: out of time");
  });

  test("a blocked turn the workflow answered past is the workflow's: failed", async () => {
    const { code, where } = await run({ a: {} }, { a: [{ workflowError: "bad plan" }] }, 1, {
      logs: logsByCase({ a: logsPage("builder:blocked:build", "builder:answered:build") }),
    });
    expect(code).toBe(1);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toBeUndefined();
    expect(trial!.record.workflowError).toBe("bad plan");
  });

  test("the body's timeout with the last turn blocked stays the workflow's", async () => {
    const timedOut: Behaviour = {
      lines: [{ phase: "setup" }, { phase: "body" }, { timedOut: "body" }],
      outcome: "failed",
      reason: "timed out",
    };
    const { code, where } = await run({ a: {} }, { a: [timedOut] }, 1, {
      logs: logsByCase({ a: logsPage("builder:blocked:build") }),
    });
    expect(code).toBe(1);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toBeUndefined();
    expect(trial!.record.workflowError).toBe("timed out in body");
  });

  test("the workflow stopping itself after a blocked last turn: errored by harness", async () => {
    const { code, where } = await run({ a: {} }, { a: [{ stop: "the builder is stuck" }] }, 1, {
      logs: logsByCase({ a: logsPage("builder:blocked:build") }),
    });
    expect(code).toBe(5);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toEqual({
      by: "harness",
      phase: "body",
      reason:
        "builder's turn in stage build ended blocked; the workflow stopped: the builder is stuck",
    });
  });

  test("the workflow stopping itself after an answered last turn stays stopped", async () => {
    const { code, out, where } = await run({ a: {} }, { a: [{ stop: "nothing to do" }] }, 1, {
      logs: logsByCase({ a: logsPage("builder:blocked:build", "builder:answered:build") }),
    });
    expect(code).toBe(1);
    expect(out).toContain("stopped: nothing to do");
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toBeUndefined();
  });

  test("a login lost mid-run, as the turn's reason says, is the provider's and tried again", async () => {
    const lost = "claude needs a login: run `claude`, then /login (claude said: Please run /login)";
    const { code, where, fake } = await run({ a: {} }, { a: [{ workflowError: lost }, pass] }, 1, {
      logs: logsByCase({ a: logsPage("builder:failed:build") }),
    });
    expect(fake.calls).toHaveLength(2);
    expect(code).toBe(0);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.retried).toBe(true);
  });

  test("a graded failure with a blocked turn stays failed", async () => {
    const { code, where } = await run({ a: {} }, { a: [fail] }, 1, {
      logs: logsByCase({ a: logsPage("builder:blocked:build") }),
    });
    expect(code).toBe(1);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.errored).toBeUndefined();
  });
});

describe("run facts: what the run's own record says of its path", () => {
  const blockedOnce = { logs: logsByCase({ a: logsPage("builder:blocked:build") }) };
  /** Each case's outcome in the run's first trial. */
  const outcomes = (where: ReturnType<typeof project>, n = 1) =>
    Object.fromEntries(
      readTrials(storeOf(where), nthRun(storeOf(where), n)).map((t) => [
        t.record.case,
        trialOutcome(t.record, t.scores).outcome,
      ]),
    );

  test("a blocked turn is _turns_blocked 1, which a key's expect fails with its reason", async () => {
    const { code, out, where } = await run(
      { a: { key: keyMd("expect:\n  ok: true\n  _turns_blocked: 0\n") } },
      { a: [pass] },
      1,
      blockedOnce,
    );
    expect(code).toBe(1);
    expect(outcomes(where)).toEqual({ a: "failed" });
    expect(out).toContain("_turns_blocked is 1, the key wants 0");
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.record.runFacts).toMatchObject({
      _turns: 1,
      _turns_blocked: 1,
      _turns_by_builder: 1,
    });
    const shown = await lab(where, ["report", "--case", "a"]);
    expect(shown.out).toContain("run facts: _turns 1, _turns_blocked 1, _turns_by_builder 1\n");
  });

  test("an at-most bound on rounds passes at it and fails past it", async () => {
    const { code, out, where } = await run(
      {
        a: { key: keyMd("expect:\n  _turns_by_checker: { max: 2 }\n") },
        b: { key: keyMd("expect:\n  _turns_by_checker: { max: 2 }\n") },
      },
      { a: [pass], b: [pass] },
      1,
      {
        logs: logsByCase({
          a: logsPage("checker:answered:check", "checker:answered:check"),
          b: logsPage("checker:answered:check", "checker:answered:check", "checker:answered:check"),
        }),
      },
    );
    expect(code).toBe(1);
    expect(outcomes(where)).toEqual({ a: "passed", b: "failed" });
    expect(out).toContain("_turns_by_checker is 3, the key wants at most 2");
    expect(out).not.toContain("_turns_by_checker is 2");
  });

  test("an agent the run opened that took no turn counts 0; one never opened is facts-missing", async () => {
    const { code, out, where } = await run(
      {
        a: { key: keyMd("expect:\n  _turns_by_checker: 0\n") },
        b: { key: keyMd("expect:\n  _turns_by_checker: 1\n") },
      },
      { a: [pass], b: [pass] },
      1,
      {
        logs: logsByCase({
          a: logsPage("opened:checker", "opened:builder", "builder:answered:build"),
          b: logsPage("opened:builder", "builder:answered:build"),
        }),
      },
    );
    expect(code).toBe(5);
    expect(outcomes(where)).toEqual({ a: "passed", b: "errored" });
    const [a] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(a!.record.runFacts).toMatchObject({ _turns_by_checker: 0, _turns_by_builder: 1 });
    expect(out).toContain("the run's record gave no _turns_by_checker");
  });

  test("score reads facts off the kept record again: a fixed facts grades again, running nothing", async () => {
    const where = project({ a: {} });
    const fake = scripted({ a: [{ facts: { ok: false } }] });
    const first = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(first.code).toBe(1);
    const ran = fake.calls.length;
    const again = await lab(where, ["score", "--yes"], { runner: fake.runner });
    // Nothing to grade: the line alone, and the run's own exit code.
    expect(again.out).toMatch(/^nothing to grade: every grade in run \S+ is current$/);
    expect(again.code).toBe(1);
    writeDataset(where.ds, {
      facts: "(record) => ({ ok: !(record.values as { ok: boolean }).ok })",
    });
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.out).toContain("graded again: expect ×1");
    expect(scored.code).toBe(0);
    expect(fake.calls).toHaveLength(ran);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.scores.map((score) => score.facts)).toEqual([{ ok: false }, { ok: true }]);
    expect(trial!.record).not.toHaveProperty("facts");
  });

  test("a trial whose facts errored is graded by score once grading.ts is fixed, running nothing", async () => {
    const where = project({ a: {} }, { facts: "() => ({ ok: undefined })" });
    const fake = scripted({ a: [pass] });
    const first = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(first.code).toBe(5);
    expect(first.out).toContain("errored by dataset (facts-missing): fact ok is undefined");
    writeDataset(where.ds, {});
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.out).toContain("graded again: expect ×1");
    expect(scored.code).toBe(0);
    expect(fake.calls).toHaveLength(1);
    expect(outcomes(where)).toEqual({ a: "passed" });
  });

  test("a facts that throws, or gives a fact undefined, errors the trial as the dataset's", async () => {
    for (const facts of ["() => { throw new Error('no record') }", "() => ({ ok: undefined })"]) {
      const { code, where } = await run({ a: {} }, { a: [pass] }, 1, {}, { facts });
      expect(code).toBe(5);
      const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
      expect(trial!.record.errored).toMatchObject({
        by: "dataset",
        phase: "facts",
        code: "facts-missing",
      });
      expect(trial!.record.errored?.reason).toMatch(/facts threw: no record|fact ok is undefined/);
    }
  });

  test("every grader is given the facts: its grade is kept while they're the same, and graded again once they change", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      {
        graders: [
          { workflow: "graders/judge.ts", reads: "facts" },
          { workflow: "graders/plain.ts" },
        ],
      },
    );
    graderWorkflow(where, "judge");
    graderWorkflow(where, "plain");
    const fake = scripted({ a: [{ facts: { ok: true, n: 1 } }] }, judged("passed"));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(2);
    const same = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(same.out).toContain("nothing to grade: every grade in run");
    writeDataset(where.ds, {
      ...specs.get(where.ds),
      facts: "(record) => ({ ...(record.values as object), n: 2 }) as never",
    });
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.out).toContain("graded again: expect ×1, judge ×1, plain ×1");
    expect(fake.graded).toHaveLength(4);
    expect(fake.graded[2]!.input.facts).toEqual({ ok: true, n: 2 });
    // A grader of the facts alone is given nothing else of the trial; one of the trial is.
    expect(fake.graded[2]!.input.result).toBeUndefined();
    expect(fake.graded[3]!.input.result).toBeDefined();
  });

  test("score grades a key's new run fact on a kept trial, running nothing", async () => {
    const where = project({ a: {} });
    const fake = scripted({ a: [pass] });
    const first = await lab(where, ["run", "--yes"], { runner: fake.runner, ...blockedOnce });
    expect(first.code).toBe(0);
    const ran = fake.calls.length;
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: true\n  _turns_blocked: 0\n"),
    );
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.code).toBe(1);
    expect(scored.out).toContain("graded again: expect ×1");
    expect(fake.calls).toHaveLength(ran);
    expect(outcomes(where)).toEqual({ a: "failed" });
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    const newest = newestEntries(trial!.scores).find((e) => e.grader === "expect");
    expect(newest?.reasons).toEqual([
      { about: "_turns_blocked", text: "_turns_blocked is 1, the key wants 0" },
    ]);
  });

  test("score on a trial kept before the lab read run facts errors its grading", async () => {
    const where = project({ a: {} });
    const fake = scripted({ a: [pass] });
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(0);
    const [kept] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    const file = join(kept!.dir, "trial.json");
    const { runFacts: _, ...before } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(before));
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  _turns_blocked: 0\n"));
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.code).toBe(5);
    expect(outcomes(where)).toEqual({ a: "errored" });
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trial!.scores.at(-1)?.errored).toEqual({
      by: "dataset",
      phase: "facts",
      code: "facts-missing",
      reason: "_turns_blocked: kept before the lab read run facts; run it again",
    });
  });
});

describe("preconditions", () => {
  const runJson = (where: ReturnType<typeof project>) =>
    JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );

  test("one failed alone errors its trial by the dataset, 5, and the run goes on", async () => {
    const { code, out, where, fake } = await run(
      { a: {}, b: {}, c: {} },
      { a: [unmet()], c: [unmet()] },
    );
    expect(code).toBe(5);
    expect(fake.calls).toHaveLength(3);
    expect(runJson(where).stopped).toBeUndefined();
    expect(out).toContain(
      'errored by dataset (precondition): precondition "the site answers" failed',
    );
  });

  test("one case failing one in both columns stays its own: 5, the run goes on", async () => {
    for (const concurrency of [1, 2]) {
      const where = project({ a: {}, b: {}, c: {} }, { concurrency, params: MODEL });
      const fake = scripted({ a: [unmet()] });
      const { code } = await lab(where, ["run", "--yes", "--vary", "model=x,y"], {
        runner: fake.runner,
      });
      expect(fake.calls).toHaveLength(6);
      expect(code).toBe(5);
      expect(runJson(where).stopped).toBeUndefined();
    }
  });

  test("two cases in a row under concurrency stop the run", async () => {
    const where = project({ a: {}, b: {}, c: {} }, { concurrency: 2, params: MODEL });
    const fake = scripted({ a: [unmet()], b: [unmet()] });
    const { code } = await lab(where, ["run", "--yes", "--vary", "model=x,y"], {
      runner: fake.runner,
    });
    expect(code).toBe(3);
    expect(runJson(where).stopped).toBe("precondition");
    expect(fake.calls.length).toBeLessThan(6);
  });

  test("a comparison's stop that settles after a precondition stop leaves it standing", async () => {
    const where = project({ a: {}, b: {}, c: {} }, { concurrency: 3 });
    const fake = scripted({ b: [unmet()], c: [unmet()] });
    let stopsDone: () => void = () => {};
    const bothFailed = new Promise<void>((resolve) => {
      stopsDone = resolve;
    });
    let ended = 0;
    const runner: Runner = async (request) => {
      const name = readFileSync(join(request.env![TRIAL_ENV.case]!, "name.txt"), "utf8");
      if (name !== "a") await Bun.sleep(20);
      const result = await fake.runner(request);
      if (name !== "a" && ++ended === 2) setTimeout(stopsDone, 200);
      return result;
    };
    const options: Options = {
      failed: false,
      yes: true,
      dryRun: false,
      json: false,
      help: false,
      against: [],
      param: [],
      limit: [],
      vary: [],
      fresh: false,
      holdout: false,
      clear: false,
      md: false,
      good: false,
      replace: false,
      new: false,
    };
    await runCommand(
      {
        cwd: where.root,
        home: where.home,
        options,
        environment: {
          tmp: where.tmp,
          env: { PATH: "/usr/bin:/bin" },
          inspect: async (root) => fakeFolder(root),
          logs: async () => ({ text: "" }),
          runner,
        },
        stdout: () => {},
        stderr: () => {},
      },
      {
        report: false,
        stop: async () => {
          await bothFailed;
          return true;
        },
      },
    );
    expect(runJson(where).stopped).toBe("precondition");
  });

  test("two in a row stop the run: stopped precondition, 3, the rest not run", async () => {
    const { code, out, where, fake } = await run(
      { a: {}, b: {}, c: {} },
      { a: [unmet()], b: [unmet("a fresh name")] },
    );
    expect(fake.calls).toHaveLength(2);
    expect(code).toBe(3);
    expect(runJson(where).stopped).toBe("precondition");
    expect(out).toContain(
      'stopped: two trials in a row failed a precondition: "a fresh name" failed; 1 trial not run',
    );
    expect(out).toContain("exit 3: the run stopped: two trials in a row failed a precondition");
  });
});

describe("a stage a case named that its run never entered", () => {
  const runJson = (where: ReturnType<typeof project>) =>
    JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );
  const unentered: Behaviour = {
    lines: [
      { phase: "setup" },
      { phase: "body" },
      {
        error: {
          by: "dataset",
          phase: "body",
          code: "stage-not-entered",
          reason: "the run never entered stage decied, which stopAfterStage names",
        },
      },
    ],
    outcome: "failed",
    reason: "the run never entered stage decied",
  };

  test("errors the trial as the dataset's and stops the run at the first: 5, the rest not run", async () => {
    const { code, out, where, fake } = await run({ a: {}, b: {}, c: {} }, { a: [unentered] });
    expect(fake.calls).toHaveLength(1);
    expect(code).toBe(5);
    expect(runJson(where).stopped).toBe("stage");
    expect(out).toContain(
      "stopped: the run never entered stage decied, which stopAfterStage names; 2 trials not run",
    );
  });
});

describe("the code folder", () => {
  test("is the nearest folder above evals/ holding node_modules/agentswf, not the repository's top", async () => {
    const where = project({ a: {} });
    // A monorepo: the package `app` has its own agentswf and its own evals/.
    const app = join(where.root, "app");
    mkdirSync(join(app, "node_modules", "agentswf"), { recursive: true });
    renameSync(where.evals, join(app, "evals"));
    const roots: string[] = [];
    const { code } = await lab({ ...where, root: app }, ["run", "--yes"], {
      runner: scripted({}).runner,
      inspect: async (root) => {
        roots.push(root);
        return fakeFolder(root);
      },
    });
    expect(code).toBe(0);
    expect(roots).toEqual([app]);
  });

  test("a store inside the repository is refused, though the code folder is a package of it", async () => {
    const where = project({ a: {} });
    const app = join(where.root, "app");
    mkdirSync(join(app, "node_modules", "agentswf"), { recursive: true });
    renameSync(where.evals, join(app, "evals"));
    writeConfig(join(app, "evals"), { store: "../../runs" });
    const { code, err } = await lab({ ...where, root: app }, ["run", "--yes"], {
      runner: scripted({}).runner,
    });
    expect(code).toBe(2);
    expect(err).toContain("is inside the repository");
  });

  test("the lock is the store's: another project's run doesn't stop this one, its own does", async () => {
    const { where } = await run({ a: {} }, { a: [pass] });
    const held = JSON.stringify({ pid: process.ppid });
    mkdirSync(join(where.home, ".awf/lab/other-0123"), { recursive: true });
    writeFileSync(join(where.home, ".awf/lab/other-0123/lock"), held);
    // Where every lab's lock was, machine-wide, before each store had its own.
    writeFileSync(join(where.home, ".awf/lab/lock"), held);
    const again = await lab(where, ["run", "--yes", "--fresh"], {
      runner: scripted({ a: [pass] }).runner,
    });
    expect(again.code).toBe(0);
    writeFileSync(join(storeOf(where), "lock"), held);
    const refused = await lab(where, ["run", "--yes", "--fresh"], { runner: scripted({}).runner });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain(
      `another awf-lab command (process ${process.ppid}) holds this project's store`,
    );
    // A lock names the command that holds it.
    writeFileSync(
      join(storeOf(where), "lock"),
      JSON.stringify({ pid: process.ppid, command: "loop run desk" }),
    );
    const named = await lab(where, ["run", "--yes", "--fresh"], { runner: scripted({}).runner });
    expect(named.err).toContain(
      `awf-lab loop run desk (process ${process.ppid}) holds this project's store`,
    );
  });
});

describe("the checks of a folder before the first trial: exit 2", () => {
  /** A project whose node_modules hold an agentswf of `version`, its bin `awf`, and a lab. */
  function installed(version: string, awf: string, lab: "this" | "another" | "broken") {
    const where = project({ a: {} });
    const pkg = join(where.root, "node_modules", "agentswf");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ version, bin: { awf: "awf.ts" } }));
    writeFileSync(join(pkg, "awf.ts"), awf);
    const scope = join(where.root, "node_modules", "@agentswf");
    mkdirSync(scope, { recursive: true });
    if (lab === "this") symlinkSync(join(import.meta.dir, "../.."), join(scope, "lab"));
    else if (lab === "broken") symlinkSync(join(where.root, "gone"), join(scope, "lab"));
    else {
      mkdirSync(join(scope, "lab"));
      writeFileSync(
        join(scope, "lab", "package.json"),
        JSON.stringify({
          name: "@agentswf/lab",
          exports: { ".": "./index.ts", "./fetch": "./fetch.ts" },
        }),
      );
      writeFileSync(join(scope, "lab", "index.ts"), "export {};\n");
      writeFileSync(join(scope, "lab", "fetch.ts"), "export {};\n");
    }
    return where;
  }

  async function checked(where: ReturnType<typeof installed>) {
    const fake = scripted({});
    const result = await lab(where, ["run", "--yes"], {
      runner: fake.runner,
      inspect: inspectFolder,
    });
    expect(fake.calls).toHaveLength(0);
    return result;
  }

  const prints = (record: object) => `console.log(${JSON.stringify(JSON.stringify(record))});\n`;

  test("an agentswf older than the lab reads: upgrade it", async () => {
    const { code, err } = await checked(
      installed("0.1.0-beta.2", prints({ version: OUTPUT_RECORD_VERSION }), "this"),
    );
    expect(code).toBe(2);
    expect(err).toContain(`agentswf 0.1.0-beta.2 in`);
    expect(err).toContain(
      `is older than ${MIN_AGENTSWF}, the oldest this lab reads: upgrade agentswf there`,
    );
  });

  test("an awf printing another record version, named with the lab's", async () => {
    const { code, err } = await checked(installed(MIN_AGENTSWF, prints({ version: 99 }), "this"));
    expect(code).toBe(2);
    expect(err).toContain(
      `prints run records of version 99; this lab reads version ${OUTPUT_RECORD_VERSION}`,
    );
  });

  test("an awf printing no record at all", async () => {
    const { code, err } = await checked(installed(MIN_AGENTSWF, "process.exit(3);\n", "this"));
    expect(code).toBe(2);
    expect(err).toContain("its awf run printed no record (exit 3)");
  });

  test("@agentswf/lab resolving to another copy of the lab", async () => {
    const { code, err } = await checked(
      installed(MIN_AGENTSWF, prints({ version: OUTPUT_RECORD_VERSION }), "another"),
    );
    expect(code).toBe(2);
    expect(err).toContain("@agentswf/lab resolves from");
    expect(err).toContain(
      `another copy than the one running, ${realpathSync(join(import.meta.dir, "../.."))}`,
    );
  });

  test("a broken @agentswf/lab link, the running lab named as not the project's", async () => {
    const where = installed(MIN_AGENTSWF, prints({ version: OUTPUT_RECORD_VERSION }), "broken");
    const { code, err } = await checked(where);
    expect(code).toBe(2);
    expect(err).toContain(
      `  node_modules/@agentswf/lab is a broken link, so this awf-lab, ${realpathSync(join(import.meta.dir, "../.."))}, is not the project's`,
    );
    expect(err.match(/@agentswf\/lab/g)?.length).toBe(2);
  });
});

describe("refusals before any trial: exit 2", () => {
  test("the files they replaced, a config field it doesn't have, and a local file git doesn't ignore are refused", async () => {
    const cases: [(where: ReturnType<typeof project>) => void, string][] = [
      [
        (where) => writeFileSync(join(where.evals, "awf-lab.json"), "{}"),
        "awf-lab.json is replaced by evals/awf-lab.config.ts",
      ],
      [
        (where) => writeFileSync(join(where.ds, "dataset.json"), "{}"),
        "dataset.json, env.ts and graders.ts are replaced by target.ts",
      ],
      [
        (where) => {
          mkdirSync(join(where.evals, "old"));
          writeFileSync(join(where.evals, "old", "trial.ts"), "");
        },
        "trial.ts is renamed target.ts, defineTrial defineTarget",
      ],
      [(where) => writeConfig(where.evals, { clones: "x" }), "clones"],
      [(where) => writeConfig(where.evals, { reuse: { days: -1 } }), "reuse/days"],
      [
        (where) => writeFileSync(join(where.evals, "awf-lab.local.json"), "{}"),
        "awf-lab.local.json is not ignored by git",
      ],
      [(where) => writeLocal(where.evals, { store: "x", kind: "y" }), "kind"],
      [(where) => writeLocal(where.evals, { concurrency: 0 }), "concurrency"],
      [
        (where) => writeLocal(where.evals, { datasets: { ds: { params: { model: "x" } } } }),
        "gives parameter model, which",
      ],
      [
        (where) => writeLocal(where.evals, { datasets: { other: { eval: "./ds" } } }),
        "dataset other names no data folder",
      ],
    ];
    for (const [make, said] of cases) {
      const where = project({ a: {} });
      if (said.startsWith("dataset.json")) rmSync(join(where.ds, "target.ts"));
      make(where);
      const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
      expect({ said, code }).toEqual({ said, code: 2 });
      expect(err).toContain(said);
    }
  });

  test("a flag of another command, and a loop's name that isn't safe, are refused", async () => {
    const where = project({ a: {} });
    const cases: [string[], string][] = [
      [["show", "x"], "unknown command show"],
      [["run", "--allowance", "80"], "--allowance is not an option of run: it is loop run's"],
      [["score", "--allowance", "off"], "--allowance is not an option of score: it is loop run's"],
      [
        ["loop", "run", "constructor", "--budget", "1"],
        "no loop constructor: a loop is an entry of loops",
      ],
    ];
    const fake = scripted({});
    for (const [argv, said] of cases) {
      const { code, err } = await lab(where, argv, { runner: fake.runner });
      expect(code).toBe(2);
      expect(err).toContain(said);
    }
    expect(fake.calls).toHaveLength(0);
  });

  test("graders a dataset can't have: one not defined, a missing or outside workflow, the lab's own names", async () => {
    const grader = (name: string) =>
      `const ${name.replace(/\W/g, "_")} = defineGrader({ name: ${JSON.stringify(name)}, version: "1.0.0", reads: "facts", grade: () => ({}) });\n`;
    const cases: [DatasetSpec, string][] = [
      [{ graders: ["missing"] }, "missing is not defined"],
      [{ graders: [{ workflow: "graders/judge.ts" }] }, "does not resolve"],
      [
        {
          graders: [
            `workflowGrader(() => ${lazy("../outside.ts")}, { name: "outside", version: "1.0.0", reads: "trial" })`,
          ],
        },
        "is outside the eval folder",
      ],
      [{ graders: ["expect"], code: grader("expect") }, "expect is the lab's own"],
      [
        {
          graders: [
            'sentences({ agent: "claude/m", version: "1.0.0" })',
            'sentences({ agent: "codex/m", version: "1.0.0", manual: true })',
          ],
        },
        "a second sentences needs its own name",
      ],
      [
        {
          graders: ["x"],
          code: 'const x = defineGrader({ name: "x", version: "1.0.0", grade: () => ({}) } as never);\n',
        },
        'reads is "facts"',
      ],
      [{ graders: ["a_b"], code: grader("a.b") }, 'name "a.b" is letters'],
      [{ graders: ["x", "x"], code: grader("x") }, "x is named twice"],
      [{ graders: ["{}"] }, "graders[0] is no grader"],
      [
        {
          graders: [
            `workflowGrader((at = "./graders/x") => ${"import"}(at), { name: "x", version: "1.0.0", reads: "trial" })`,
          ],
        },
        "a literal path",
      ],
      [{ graders: ["x"], code: grader("x"), pass: "3/2" }, "pass 3/2 is more than all"],
    ];
    for (const [spec, said] of cases) {
      const where = project({ a: {} }, spec);
      writeFileSync(join(where.evals, "outside.ts"), "export default {};\n");
      const fake = scripted({});
      const { code, err } = await lab(where, ["run", "--yes"], { runner: fake.runner });
      expect({ said, code }).toEqual({ said, code: 2 });
      expect(err).toContain(said);
      expect(fake.calls).toHaveLength(0);
    }
  });

  test("a symlink in a case's input/ or key/, or the data folder's shared/", async () => {
    for (const where of ["case input", "case key", "shared"] as const) {
      const at = project({ a: {} });
      const caseDir = join(at.ds, "cases", "a");
      const dir =
        where === "case input"
          ? join(caseDir, "input")
          : where === "case key"
            ? join(caseDir, "key")
            : join(at.ds, "shared");
      mkdirSync(dir, { recursive: true });
      // A case's file that is a link to its own key: copied as a link, the workflow reads the key.
      symlinkSync(join(caseDir, "key.md"), join(dir, "notes.md"));
      const fake = scripted({});
      const { code, err } = await lab(at, ["run", "--yes"], { runner: fake.runner });
      expect({ where, code }).toEqual({ where, code: 2 });
      expect(err).toContain("notes.md: a symlink");
      expect(fake.calls).toHaveLength(0);
    }
  });

  test("a missing grading.ts, or a target.ts whose default export is no trial", async () => {
    const where = project({ a: {} });
    rmSync(join(where.ds, "grading.ts"));
    const fake = scripted({});
    const missing = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("has no grading.ts");
    writeDataset(where.ds);
    writeFileSync(join(where.ds, "target.ts"), "export default { sandbox: 'workflow' };\n");
    const none = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(none.code).toBe(2);
    expect(none.err).toContain("has no target as its default export: export default defineTarget");
    expect(fake.calls).toHaveLength(0);
  });

  test("a sandbox by no one the lab knows", async () => {
    const where = project({ a: {} }, { sandbox: { by: "docker" } });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain(`sandbox/by "docker": "lab"`);
    expect(err).not.toContain("anyOf");
  });

  test("target.ts's fields from before sandbox and limits, each refused naming what replaced it", async () => {
    const refused = async (settings: object) => {
      const where = project({ a: {} });
      writeFileSync(join(where.ds, "target.ts"), targetTs(settings));
      const fake = scripted({});
      const { code, err } = await lab(where, ["run", "--yes"], { runner: fake.runner });
      expect(code).toBe(2);
      expect(fake.calls).toHaveLength(0);
      return err;
    };
    expect(await refused({ agentReach: { network: [] } })).toContain(
      "defineTarget takes no agentReach: it is sandbox.network",
    );
    expect(await refused({ timeout: "5m" })).toContain("takes no timeout: it is limits.workflow");
    expect(await refused({ setupTimeout: "5m" })).toContain(
      "takes no setupTimeout: it is limits.setup for setup and limits.after for evidence and cleanup",
    );
    expect(await refused({ realHosts: ["a.example"] })).toContain(
      "takes no realHosts: it is sandbox.network.code",
    );
    expect(await refused({ sandbox: "workflow" })).toContain(
      'sandbox "workflow" is sandbox: { by: "workflow" }',
    );
    expect(await refused({ sandbox: { lab: "srt" } })).toContain(
      'sandbox { lab: "srt" } is sandbox: { by: "lab", provider: "srt" }, the default',
    );
  });

  test("a key with an unknown field", async () => {
    const where = project({ a: { key: keyMd("expects:\n  ok: true\n") } });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain("key.md is not valid");
  });

  test("an empty key/ file", async () => {
    const where = project({ a: { keyFiles: { "empty.txt": "" } } });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain("is empty");
  });

  test("keys with criteria and no sentences grader", async () => {
    const where = project({ a: { key: keyMd("must:\n  - says hello\n") } });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain("list sentences(");
  });

  test("a declined plan runs nothing", async () => {
    const where = project({ a: {} });
    const fake = scripted({});
    const { code } = await lab(where, ["run"], { runner: fake.runner, confirm: async () => false });
    expect(code).toBe(2);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("case new", () => {
  test("writes stub target.ts and grading.ts, the case and the ignore line; run refuses the stub, then runs", async () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-new-test-")));
    roots.push(top);
    const root = join(top, "project");
    mkdirSync(root);
    git(root, "init", "-q", "-b", "main");
    const home = join(top, "home");
    const tmp = join(top, "tmp");
    mkdirSync(home);
    mkdirSync(tmp);
    const where = { root, home, tmp, evals: join(root, "evals") };
    const made = await lab(where, ["case", "new", "ds/first"]);
    expect(made.code).toBe(0);
    for (const file of ["ds/target.ts", "ds/grading.ts", "ds/cases/first/key.md", ".gitignore"]) {
      expect(existsSync(join(root, "evals", file))).toBe(true);
    }
    expect(existsSync(join(root, "evals/ds/cases/first/input"))).toBe(true);
    expect(readFileSync(join(root, "evals/.gitignore"), "utf8")).toBe("awf-lab.local.json\n");
    const key = readFileSync(join(root, "evals/ds/cases/first/key.md"), "utf8");
    expect(key).toMatch(/^---\nmarker: [a-z]+(-[a-z]+){3}\ndraft: true\n/);
    expect(made.out).toContain("made evals/ds/cases/first/input/");
    expect(made.out).not.toContain("make evals/ here");

    const fake = scripted({});
    const refused = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("target.ts");
    expect(refused.err).toContain("stub");
    expect(fake.calls).toHaveLength(0);

    // The stub's own imports resolve where @agentswf/lab is linked: here it is the lab's path.
    const stub = readFileSync(join(root, "evals/ds/target.ts"), "utf8");
    expect(stub).toContain(`import { defineTarget } ${"from"} "@agentswf/lab";`);
    expect(stub).toContain('  version: "1.0.0",');
    writeDataset(join(root, "evals/ds"));
    writeFileSync(join(root, "evals/ds/cases/first/input/name.txt"), "first");
    writeFileSync(
      join(root, "evals/ds/cases/first/key.md"),
      key.replace("draft: true\n", "").replace("# expect:\n#   done: true", "expect:\n  ok: true"),
    );
    const ran = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(ran.code).toBe(0);
    expect(fake.calls).toHaveLength(1);

    expect(made.out).toContain(
      "next: fill evals/ds/target.ts and delete its first line, then the case's input/ and its key's expect, and remove the key's draft: true",
    );
    // A case of a dataset already there writes its case alone, the ignore line or not.
    rmSync(join(root, "evals/.gitignore"));
    const second = await lab(where, ["case", "new", "second"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain(
      "case evals/ds/cases/second: fill its input/ and key.md, then remove the key's draft: true",
    );
    expect(second.out).toContain("made evals/ds/cases/second/input/");
    expect(second.out).not.toContain(".gitignore");
    expect(existsSync(join(root, "evals/.gitignore"))).toBe(false);
    expect(existsSync(join(root, "evals/ds/cases/second/key.md"))).toBe(true);
    expect(existsSync(join(root, "evals/ds/cases/second/input"))).toBe(true);
    // The draft's trial is never graded as a case.
    writeFileSync(join(root, "evals/ds/cases/second/input/name.txt"), "second");
    const drafted = await lab(where, ["run", "--yes", "--cases", "second"], {
      runner: fake.runner,
    });
    expect(drafted.out).toContain("not graded: the key is a draft");
  });

  test("with no evals/ yet, evals/ goes in the code folder, not the repository's top", async () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-new-test-")));
    roots.push(top);
    const root = join(top, "project");
    const workflows = join(root, "workflows");
    mkdirSync(join(workflows, "node_modules", "agentswf"), { recursive: true });
    mkdirSync(join(workflows, "agent-qa"));
    git(root, "init", "-q", "-b", "main");
    const home = join(top, "home");
    const tmp = join(top, "tmp");
    mkdirSync(home);
    mkdirSync(tmp);
    const where = { root: join(workflows, "agent-qa"), home, tmp, evals: "" };
    const made = await lab(where, ["case", "new", "ds/first"]);
    expect(made.code).toBe(0);
    expect(existsSync(join(workflows, "evals/ds/cases/first/key.md"))).toBe(true);
    expect(existsSync(join(root, "evals"))).toBe(false);
    expect(made.out).toContain("wrote ../evals/ds/target.ts");
    expect(made.out).toContain(
      "evals/ is in ../; to keep cases beside this workflow, make evals/ here first",
    );
  });

  test("a case of a dataset whose data is elsewhere goes to its data folder", async () => {
    const where = project({ a: {} });
    const data = join(where.top, "data");
    mkdirSync(join(data, "cases"), { recursive: true });
    writeConfig(where.evals, { datasets: { far: { eval: "./ds", data: "../../data" } } });
    const made = await lab(where, ["case", "new", "far/x"]);
    expect(made.code).toBe(0);
    expect(existsSync(join(data, "cases/x/key.md"))).toBe(true);
    expect(made.out).not.toContain("target.ts");
  });
});

describe("the key stays hidden", () => {
  test("the lab copies neither key.md nor key/ into the case or scratch folder", async () => {
    const { code, fake } = await run(
      { a: { keyFiles: { "evidence.txt": "the evidence itself" } } },
      {},
    );
    expect(code).toBe(0);
    const [seen] = fake.seen;
    expect(seen!.caseFiles.sort()).toEqual(["name.txt"]);
    expect(seen!.scratchFiles).toEqual([]);
  });

  test("a case folder holding the marker is leaked without running", async () => {
    const { code, fake, out } = await run({ a: { files: { "notes.md": `copied ${MARKER}` } } }, {});
    expect(fake.calls).toHaveLength(0);
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });

  test("a scratch folder holding the marker after the run is leaked", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ scratch: { "out/x.md": MARKER }, facts: { ok: true } }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });

  test("a copy of a key/ file in the scratch folder is found by its digest", async () => {
    const evidence = "the answer is forty-two, as the evidence shows";
    const { code, out } = await run(
      { a: { keyFiles: { "evidence.txt": evidence } } },
      { a: [{ scratch: { "renamed.bin": evidence }, facts: { ok: true } }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });

  test("a marker only in a commit of a repository in the scratch folder is caught", async () => {
    const runner: Runner = async (request) => {
      const repo = join(request.cwd, "repo");
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, "k.md"), MARKER);
      git(repo, "add", "-A");
      git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "k");
      git(repo, "rm", "-q", "k.md");
      git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "gone");
      return scripted({}).runner(request);
    };
    const { code, out } = await run({ a: {} }, {}, 1, { runner });
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });

  test("a marker in a commit no ref reaches, after a reset, is caught", async () => {
    const runner: Runner = async (request) => {
      const repo = join(request.cwd, "repo");
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, "a.md"), "plain");
      git(repo, "add", "-A");
      git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
      writeFileSync(join(repo, "k.md"), MARKER);
      git(repo, "add", "-A");
      git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "k");
      git(repo, "reset", "-q", "--hard", "HEAD~1");
      git(repo, "reflog", "expire", "--expire=now", "--all");
      return scripted({}).runner(request);
    };
    const { code, out } = await run({ a: {} }, {}, 1, { runner });
    expect(code).toBe(5);
    expect(out).toContain("leaked 1");
  });
});

describe("--failed and history across runs", () => {
  test("runs the cases whose newest verdict was failed, flaky or unclear, with that run's trials", async () => {
    const where = project({ a: {}, b: {}, c: {} });
    const first = scripted({ a: [fail], b: [pass, fail, pass], c: [pass] });
    expect(
      (await lab(where, ["run", "--yes", "--fresh", "--trials", "3"], { runner: first.runner }))
        .code,
    ).toBe(1);
    const second = scripted({ a: [pass] });
    const again = await lab(where, ["run", "--yes", "--fresh", "--failed", "--cases", "a"], {
      runner: second.runner,
    });
    expect(again.code).toBe(0);
    expect(second.calls).toHaveLength(3);
    const third = scripted({});
    const rest = await lab(where, ["run", "--yes", "--fresh", "--failed"], {
      runner: third.runner,
    });
    // a passed in run 2; b is still flaky from run 1, at its three trials.
    expect(third.calls).toHaveLength(3);
    expect(third.seen.map((s) => s.name)).toEqual(["b", "b", "b"]);
    expect(rest.code).toBe(0);
    const firstRun = nthRun(storeOf(where), 1);
    const report = await lab(where, ["report", firstRun.slice(-4)]);
    expect(report.code).toBe(1);
    expect(report.out).toContain(`run ${firstRun}`);
    const shown = await lab(where, ["report", "--case", "b"]);
    expect(shown.out).toContain("trial 1: passed");
    expect(shown.out).toContain("logs:");
    const listed = await lab(where, ["runs"]);
    expect(listed.out.split("\n")[0]!.startsWith(nthRun(storeOf(where), 3))).toBe(true);
  });

  test("a case's earlier verdicts show as its history", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes", "--fresh"], { runner: scripted({ a: [pass] }).runner });
    await lab(where, ["run", "--yes", "--fresh"], { runner: scripted({ a: [pass] }).runner });
    const last = await lab(where, ["run", "--yes", "--fresh"], {
      runner: scripted({ a: [fail] }).runner,
    });
    expect(last.out).toContain("history ✓✓");
    const store = readdirSync(join(where.home, ".awf/lab")).find((n) => n.startsWith("project-"))!;
    expect(runIds(join(where.home, ".awf/lab", store))).toHaveLength(3);
    const trials = readTrials(
      join(where.home, ".awf/lab", store),
      nthRun(join(where.home, ".awf/lab", store), 3),
    );
    expect(trials[0]!.record.input).toMatch(/^[0-9a-f]{64}$/);
    expect(trials[0]!.scores[0]!.entries[0]!.grader).toBe("expect");
  });
});

describe("reach, end to end", () => {
  const opened = (agent: string, extra: object = {}) => ({
    version: 1,
    attempt: 1,
    at: "2026-11-15T00:00:00Z",
    kind: "agent-opened",
    agent,
    callPath: [],
    harness: "claude",
    cwd: "/x",
    ...extra,
  });
  const sandbox = (key: string, spec: object) => ({
    version: 1,
    attempt: 1,
    at: "2026-11-15T00:00:00Z",
    kind: "sandbox-opened",
    callPath: [],
    key,
    provider: "srt",
    spec: { srt: {}, cwd: "/x", ...spec },
    directory: "/d",
    gitdirs: [],
    domains: [],
    agents: [],
  });

  test("an agent with no sandbox errors the trial as reach: 5", async () => {
    const { code, out } = await run(
      { a: {} },
      { a: [{ log: [opened("reader")], facts: { ok: true } }] },
    );
    expect(code).toBe(5);
    expect(out).toContain("(reach): agent reader ran with no sandbox");
  });

  test("a sandbox within sandbox.network.agents and its model domains passes", async () => {
    const { code } = await run(
      { a: {} },
      {
        a: [
          {
            log: [
              sandbox("box", { network: ["api.anthropic.com", "a.example.com"] }),
              opened("reader", { sandbox: "box", domains: ["api.anthropic.com"] }),
            ],
            facts: { ok: true },
          },
        ],
      },
      1,
      {},
      { sandbox: { by: "workflow", network: { agents: ["*.example.com"] } } },
    );
    expect(code).toBe(0);
  });
});

/**
 * A grader workflow in the dataset's `graders/`, never loaded: the scripted runner answers for it.
 * Its version is the one `grading.ts`'s `workflowGrader` gives it, written there.
 */
function graderWorkflow(where: { ds: string }, name: string, version = "1.0.0") {
  mkdirSync(join(where.ds, "graders"), { recursive: true });
  writeFileSync(
    join(where.ds, "graders", `${name}.ts`),
    `export default { kind: "awf.workflow", meta: { name: "${name}" } };\n`,
  );
  const spec = specs.get(where.ds);
  if (!spec) return;
  writeDataset(where.ds, {
    ...spec,
    graders: spec.graders?.map((g) =>
      typeof g !== "string" && g.workflow === `graders/${name}.ts` ? { ...g, version } : g,
    ),
  });
}

const judged =
  (verdict: string, estimate = 0.25): GraderPlay =>
  () => ({
    value: {
      verdict,
      numbers: { recall: { count: 2, of: 3 } },
      reasons: [{ about: "finding 0", text: "gives K1's cause" }],
      parts: [
        {
          about: "finding 0",
          label: "hit",
          data: { issue: "K1" },
          settled: "majority",
          votes: [
            { by: "v1", label: "hit" },
            { by: "v2", label: "hit" },
            { by: "v3", label: "noise", why: "vague" },
          ],
        },
      ],
    },
    estimate,
  });

const keyWith = (front: string) => ({ key: keyMd(front), keyFiles: { "answer.json": '{"n":1}' } });

describe("grader workflows and score", () => {
  test("graders run in grading.ts's order, stopping at the first that fails; a manual one stops nothing", async () => {
    const verdict = (name: string, v: string) =>
      `const ${name} = defineGrader({ name: "${name}", version: "1.0.0", reads: "facts",
        grade: () => ({ verdict: "${v}", reasons: [{ about: "x", text: "${name} says ${v}" }] }) });\n`;
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      {
        graders: [{ workflow: "graders/judge.ts" }, "aside", "strict", "after"],
        code: [
          verdict("strict", "failed"),
          verdict("after", "passed"),
          verdict("aside", "failed").replace('reads: "facts",', 'reads: "facts", manual: true,'),
        ].join(""),
      },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed"));
    const ran = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("strict: strict says failed");
    // The grader workflow listed first runs first; the manual one isn't run; after the failure, none.
    const entries = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores.at(
      -1,
    )!.entries;
    expect(entries.map((e) => [e.grader, e.skipped ? "skipped" : e.verdict])).toEqual([
      ["expect", "passed"],
      ["judge", "passed"],
      ["strict", "failed"],
      ["after", "skipped"],
    ]);
    // Once the failing grader passes, score grades the one after it, and nothing before it.
    writeCode(
      where.ds,
      [
        verdict("strict", "passed").replace('version: "1.0.0"', 'version: "1.1.0"'),
        verdict("after", "passed"),
        verdict("aside", "failed").replace('reads: "facts",', 'reads: "facts", manual: true,'),
      ].join(""),
    );
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.code).toBe(0);
    expect(scored.out).toContain("graded again: strict ×1, after ×1");
    expect(fake.graded).toHaveLength(1);
    // A manual grader that fails decides nothing.
    const aside = await lab(where, ["score", "--yes", "--grader", "aside"], {
      runner: fake.runner,
    });
    expect(aside.code).toBe(0);
    expect(aside.out).toContain("graded again: aside ×1");
  });

  test("a grader workflow is given its grade folder; its parts, numbers and cost reach the score entry", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/judge.ts", reads: "trial" }] },
    );
    graderWorkflow(where, "judge", "1.2.0");
    let answer = "";
    let cwdFiles: string[] = ["unread"];
    const fake = scripted({}, (input, request) => {
      answer = readFileSync(join(input.case.keyDir!, "answer.json"), "utf8");
      cwdFiles = readdirSync(request.cwd);
      return judged("passed")(input, request);
    });
    const { code, out } = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(code).toBe(0);
    const [{ input, files, request }] = fake.graded as [(typeof fake.graded)[number]];
    expect(input.case.name).toBe("a");
    expect(input.case.key).toEqual({ expect: { ok: true } });
    expect(answer).toBe('{"n":1}');
    expect(input.facts).toEqual({ ok: true });
    expect(input.result).toEqual({ done: true });
    expect(typeof input.scratch).toBe("string");
    expect(input.params).toEqual({});
    expect(input.previous).toBeUndefined();
    expect(files).toEqual(
      expect.arrayContaining([
        "grade.json",
        "case/name.txt",
        "key.json",
        "key/answer.json",
        "result.json",
        "facts.json",
        "kept",
      ]),
    );
    expect(request.workflow).toBe(join(where.ds, "graders", "judge.ts"));
    expect(request.awf?.preload).toBeUndefined();
    expect(cwdFiles).toEqual([]);
    const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    const entry = trial!.scores[0]!.entries.find((e) => e.grader === "judge")!;
    expect(entry).toMatchObject({
      version: "1.2.0",
      verdict: "passed",
      estimate: 0.25,
      models: ["claude-haiku-5-5"],
      numbers: { recall: { count: 2, of: 3 } },
    });
    expect(entry.runId).toBe(request.id);
    expect(entry.parts![0]!.votes).toHaveLength(3);
    expect(out).toContain("numbers: judge recall 2/3 (67%)");
    // The grade folder, which holds the key, is gone.
    expect(existsSync(dirname(input.case.dir))).toBe(false);
  });

  test("a grader workflow is skipped when expect failed; score judges it once the key's expect passes", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: false\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed"));
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(1);
    expect(fake.graded).toHaveLength(0);
    const unchanged = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(unchanged.out).toMatch(/nothing to grade: every grade in run \S+ is current/);
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: true\n"));
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.code).toBe(0);
    expect(scored.out).toContain("graded again: expect ×1, judge ×1");
    expect(fake.graded).toHaveLength(1);
    expect(fake.graded[0]!.input.scratch).toBeNull();
  });

  test("score --grader names a grader workflow, and a trial a cheap grader fails still skips it", async () => {
    const where = project({ a: {} }, { graders: ["strict", { workflow: "graders/judge.ts" }] });
    writeCode(
      where.ds,
      `export const strict = { kind: "awf.lab-grader/0", name: "strict", version: "1.0.0", reads: "trial",
        grade: () => ({ verdict: "failed", reasons: [{ about: "ok", text: "strict wants more" }] }) };`,
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed"));
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(1);
    expect(fake.graded).toHaveLength(0);
    const named = await lab(where, ["score", "--grader", "judge", "--yes"], {
      runner: fake.runner,
    });
    expect(named.out).toMatch(/nothing to grade: every grade in run \S+ is current/);
    expect(fake.graded).toHaveLength(0);
  });

  test("score never runs env.ts, grades again on a key edit with previous.json, on a minor bump without it, never on a patch", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge", "1.0.0");
    const fake = scripted({}, judged("passed"));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const trialRuns = () => fake.calls.filter((c) => !c.env?.[TRIAL_ENV.grade]).length;
    expect(trialRuns()).toBe(1);
    const firstKey = readTrials(
      storeOf(where),
      nthRun(storeOf(where), 1),
    )[0]!.scores[0]!.entries.find((e) => e.grader === "judge")!.key;

    writeFileSync(join(where.ds, "cases/a/key/answer.json"), '{"n":2}');
    const edited = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(edited.code).toBe(0);
    expect(fake.graded).toHaveLength(2);
    expect(fake.graded[1]!.input.previous).toEqual({
      key: firstKey,
      parts: expect.arrayContaining([
        expect.objectContaining({ about: "finding 0", label: "hit" }),
      ]),
    });

    graderWorkflow(where, "judge", "1.0.1");
    const patch = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(patch.out).toMatch(/nothing to grade: every grade in run \S+ is current/);

    graderWorkflow(where, "judge", "1.1.0");
    await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(3);
    expect(fake.graded[2]!.input.previous).toBeUndefined();
    expect(trialRuns()).toBe(1);
    const scores = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores;
    expect(scores).toHaveLength(3);
  });

  test("score leaves trials the workflow failed, drafts, and cases changed since they ran", async () => {
    const where = project(
      {
        a: keyWith("expect:\n  ok: true\n"),
        b: keyWith("expect:\n  ok: true\n"),
        c: { key: keyMd("expect:\n  ok: true\ndraft: true\n"), keyFiles: { "answer.json": "{}" } },
        d: keyWith("expect:\n  ok: true\n"),
      },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({ b: [{ workflowError: "it crashed" }] }, judged("passed"));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(fake.graded.map((g) => g.input.case.name)).toEqual(["a", "d"]);
    for (const name of ["a", "b", "c", "d"]) {
      writeFileSync(join(where.ds, "cases", name, "key/answer.json"), '{"n":9}');
    }
    writeFileSync(join(where.ds, "cases/d/input/name.txt"), "d, changed");
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded.map((g) => g.input.case.name)).toEqual(["a", "d", "a"]);
    expect(scored.err).toContain(
      "1 trial left: the case changed since it ran; run it again: awf-lab run --cases d",
    );
  });

  test("a manual grader runs only with score --grader, and never decides a verdict", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: ["first", { workflow: "graders/second.ts", manual: true }] },
    );
    graderWorkflow(where, "second");
    writeCode(
      where.ds,
      `export const first = { kind: "awf.lab-grader/0", name: "first", version: "1.0.0", reads: "trial", grade: () => ({ verdict: "passed" }) };`,
    );
    const fake = scripted({}, judged("failed"));
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(0);
    expect(fake.graded).toHaveLength(0);
    expect((await lab(where, ["score", "--yes"], { runner: fake.runner })).out).toMatch(
      /nothing to grade: every grade in run \S+ is current/,
    );
    const scored = await lab(where, ["score", "--grader", "second", "--yes"], {
      runner: fake.runner,
    });
    expect(fake.graded).toHaveLength(1);
    expect(scored.code).toBe(0);
    const entry = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores.at(-1)!
      .entries[0]!;
    expect(entry).toMatchObject({ grader: "second", verdict: "failed" });
    expect(scored.out).toContain("agreement, first and second: the same verdict on 0 of 1 trial");
    expect(scored.out).not.toContain("agreement, expect");
    const shown = await lab(where, ["report", "--case", "a"]);
    expect(shown.out).toContain("second: failed (1.0.0, not in the verdict");
  });

  test("a grader that throws leaves the trial errored by grading, and score grades it again", async () => {
    const where = project({ a: {} }, { graders: ["flaky"] });
    writeCode(
      where.ds,
      `import { existsSync } from "node:fs";
      export const flaky = { kind: "awf.lab-grader/0", name: "flaky", version: "1.0.0", reads: "trial",
        grade: () => { if (existsSync(${JSON.stringify(join(where.ds, "broken"))})) throw new Error("no order.json"); return { verdict: "passed" }; } };`,
    );
    writeFileSync(join(where.ds, "broken"), "");
    const fake = scripted({});
    const ran = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(ran.code).toBe(5);
    expect(ran.out).toContain("1 by grading");
    rmSync(join(where.ds, "broken"));
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.out).toContain("graded again: flaky ×1");
    expect(scored.code).toBe(0);
    expect(fake.calls).toHaveLength(1);
  });

  test("pooled numbers leave out trials the workflow failed, and say how many", async () => {
    const where = project({ a: {} }, { graders: ["counts"] });
    writeCode(
      where.ds,
      `export const counts = { kind: "awf.lab-grader/0", name: "counts", version: "1.0.0", reads: "trial",
        grade: () => ({ numbers: { hits: { count: 1, of: 2 }, words: { value: 40 } } }) };`,
    );
    const { out } = await run({ a: {} }, {}, 1, {}, {});
    expect(out).not.toContain("numbers:");
    const fake = scripted({ a: [pass, { workflowError: "it crashed" }, pass] });
    const ran = await lab(where, ["run", "--yes", "--trials", "3"], { runner: fake.runner });
    expect(ran.out).toContain(
      "numbers: counts hits 2/4 (50%), words median 40; 1 trial the workflow failed left out",
    );
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.numbers).toEqual({
      counts: { hits: { count: 2, of: 4 }, words: { values: [40, 40] } },
    });
    expect(json.numbersLeftOut).toBe(1);
    expect(json.cases[0]).toMatchObject({ name: "a", verdict: "flaky", passed: 2, trials: 3 });
  });

  test("score's plan prices from earlier grades; --dry-run grades nothing; --budget stops and exits 3", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n"), b: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed", 0.25));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    for (const name of ["a", "b"])
      writeFileSync(join(where.ds, "cases", name, "key/answer.json"), "{}");
    const report = await lab(where, ["report"]);
    expect(report.out).toMatch(
      /2 grades out of date, a key or grader changed: awf-lab score [0-9a-f]{4}$/m,
    );
    const dry = await lab(where, ["score", "--dry-run"], { runner: fake.runner });
    expect(dry.out).toMatch(/score run \S+: 2 trials · judge ×2/);
    expect(dry.out).toContain("est. $0.50");
    expect(fake.graded).toHaveLength(2);
    const json = JSON.parse((await lab(where, ["score", "--dry-run", "--json"])).out);
    expect(json).toMatchObject({
      kind: "awf.lab-plan/1",
      command: "score",
      trials: 2,
      cases: [
        { case: "a", trials: 1 },
        { case: "b", trials: 1 },
      ],
      grades: { judge: 2 },
      estimate: { usd: 0.5 },
    });
    const capped = await lab(where, ["score", "--yes", "--budget", "0.2"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(3);
    expect(capped.code).toBe(3);
    expect(capped.out).toContain("stopped at the budget, $0.20");
  });

  test("only the graders grading.ts and the key name now decide: one removed, made manual, or an expect taken out", async () => {
    const g = (manual: boolean) =>
      `const g = defineGrader({ name: "g", version: "1.0.0", reads: "facts", manual: ${manual},
        grade: () => ({ verdict: "failed", reasons: [{ about: "x", text: "no" }] }) });`;
    const where = project(
      { a: { key: keyMd("expect:\n  ok: true\n") } },
      { graders: ["g"], code: g(false) },
    );
    const fake = scripted({});
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(1);
    // expect taken out of the key: its old failed grade is shown, never deciding.
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd(""));
    expect((await lab(where, ["report"])).code).toBe(1);
    writeDataset(where.ds, { graders: ["g"], code: g(true) });
    const aside = await lab(where, ["report"]);
    expect(aside.code).toBe(3);
    expect(aside.out).toContain("no case was graded");
    writeDataset(where.ds, {});
    expect((await lab(where, ["report"])).code).toBe(3);
    // Back as a deciding grader, its grade decides again without grading.
    writeDataset(where.ds, { graders: ["g"], code: g(false) });
    expect((await lab(where, ["report"])).code).toBe(1);
  });

  test("--budget stops between two grader workflows of one trial", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/j1.ts" }, { workflow: "graders/j2.ts" }] },
    );
    graderWorkflow(where, "j1");
    graderWorkflow(where, "j2");
    const fake = scripted({}, judged("passed", 0.25));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(2);
    writeFileSync(join(where.ds, "cases/a/key/answer.json"), "{}");
    const capped = await lab(where, ["score", "--yes", "--budget", "0.1"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(3);
    expect(capped.code).toBe(3);
    expect(capped.out).toContain("graded again: j1 ×1");
  });

  test("a skipped grader workflow is planned only if the graders before it, graded again, now pass, and priced as up to", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: false\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed", 0.25));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    // A key change that keeps expect failing: the judge is a maybe, and stays skipped.
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: 3\n"));
    const dry = await lab(where, ["score", "--dry-run"], { runner: fake.runner });
    expect(dry.out).toContain("judge ×1 if the graders before it now pass");
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: false\n"));
    await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(0);
  });

  test("report --json and score --json print their schemas' shapes", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed"));
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const report = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(report).toMatchObject({
      kind: "awf.lab-report/1",
      labRun: nthRun(storeOf(where), 1),
      exit: 0,
      stale: 0,
    });
    const one = JSON.parse((await lab(where, ["report", "--case", "a", "--json"])).out);
    expect(one.trials).toHaveLength(1);
    writeFileSync(join(where.ds, "cases/a/key/answer.json"), "{}");
    const scored = JSON.parse(
      (await lab(where, ["score", "--yes", "--json"], { runner: fake.runner })).out,
    );
    expect(scored).toMatchObject({
      kind: "awf.lab-report/1",
      exit: 0,
      scored: { graded: { judge: 1 }, stopped: false },
    });
  });
});

describe("the criteria judge, through the command line", () => {
  const JUDGE = { harness: "claude", model: "claude-haiku-5-5" };
  /** A project whose grading.ts names a judge, and a key with `expect` and criteria. */
  function judged(expectOk = "true", must = ["the reply is short"]) {
    const where = project({
      a: {
        key: keyMd(`expect:\n  ok: ${expectOk}\nmust:\n${must.map((m) => `  - ${m}\n`).join("")}`),
      },
    });
    writeJudge(where.ds, JUDGE);
    return where;
  }
  /** The judge, scripted: every criterion met, all three voters agreeing. */
  const judge: GraderPlay = (input) => ({
    value: {
      verdict: "passed",
      reasons: [],
      parts: [...(input.case.key.must ?? [])].map((text) => ({
        about: `must: ${text}`,
        verdict: "passed",
        settled: "agreed",
        why: "short enough",
        votes: [],
      })),
    },
    estimate: 0.01,
  });

  test("labels clear the judge's mark: 10 labeled trials it graded, 3 of them needs-work", async () => {
    const where = judged();
    await lab(where, ["run", "--yes", "--trials", "10"], { runner: scripted({}, judge).runner });
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    for (const [i, t] of trials.entries()) {
      const mark = i < 3 ? ["--needs-work", "too long"] : ["--good"];
      if (i < 9) await lab(where, ["label", t.record.trialId!, ...mark]);
    }
    const nine = (await lab(where, ["report"])).out;
    expect(nine).toContain("not checked against a person (labeled 9 of 10, needs-work 3 of 3");
    await lab(where, ["label", trials[9]!.record.trialId!, "--good"]);
    const ten = (await lab(where, ["report"])).out;
    expect(ten).toContain("judge: claude/claude-haiku-5-5 ×3\n");
    expect(ten).toContain("labels: 10 trials · good 7, passed 7 · needs-work 3, failed 0");
  });

  test("a manual sentences grades only under score --grader, never in the verdict; the report compares each judge on labels and cost", async () => {
    const where = judged();
    // Another judge to try, listed before the one that decides: manual, so it stops nothing.
    writeDataset(where.ds, {
      ...specs.get(where.ds),
      graders: [
        'sentences({ name: "sonnet", agent: "claude/claude-sonnet-5-5", voters: 5, version: "1.0.0", manual: true })',
      ],
    });
    await lab(where, ["run", "--yes", "--trials", "4"], { runner: scripted({}, judge).runner });
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    // The person says two of the four need work: the configured judge passed them all.
    for (const [i, t] of trials.entries()) {
      await lab(where, [
        "label",
        t.record.trialId!,
        ...(i < 2 ? ["--needs-work", "too long"] : ["--good"]),
      ]);
    }
    // Sonnet, five voters, fails the first two: it agrees with the person.
    let seen = 0;
    const sonnet: GraderPlay = (input, request) => {
      expect(request.argv).toEqual([
        "--harness",
        "claude",
        "--model",
        "claude-sonnet-5-5",
        "--voters",
        "5",
      ]);
      const fails = seen++ < 2;
      return {
        value: {
          verdict: fails ? "failed" : "passed",
          reasons: [],
          parts: [...(input.case.key.must ?? [])].map((text) => ({
            about: `must: ${text}`,
            verdict: fails ? "failed" : "passed",
            settled: "agreed",
            votes: [],
          })),
        },
        estimate: 0.05,
      };
    };
    // Adding a manual grader makes no grade stale.
    expect((await lab(where, ["score", "--dry-run"])).out).toMatch(
      /nothing to grade: every grade in run \S+ is current/,
    );
    const scored = await lab(where, ["score", "--yes", "--grader", "sonnet"], {
      runner: scripted({}, sonnet).runner,
    });
    expect(scored.code).toBe(0);
    // trials run in order of their trial number: the first two judged are trials 1 and 2.
    expect(scored.out).toContain(
      "  sentences (claude/claude-haiku-5-5 ×3 1.0): good 2, passed 2 · needs-work 2, failed 0 · grading $0.04",
    );
    expect(scored.out).toContain(
      "  sonnet (claude/claude-sonnet-5-5 ×5 1.0), manual: good 2, passed 2 · needs-work 2, failed 2 · grading $0.20",
    );
    expect(scored.out).toContain(
      "manual: sonnet on 4 trials · grading $0.20 · differs from the deciding verdict on 2",
    );
    // The verdict is still the configured judge's: every case passed.
    expect(scored.out).toContain("\npassed 1\n");
    const entry = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores.at(-1)!
      .entries[0]!;
    expect(entry).toMatchObject({
      grader: "sonnet",
      agent: { model: "claude-sonnet-5-5", voters: 5 },
    });
    // Asked again, the manual judge has nothing new to grade, and a plain score never runs it.
    const again = await lab(where, ["score", "--yes", "--grader", "sonnet"], {
      runner: scripted({}, sonnet).runner,
    });
    expect(again.out).toMatch(/nothing to grade: every grade in run \S+ is current/);
    // score --judge and --voters are gone.
    expect((await lab(where, ["score", "--judge", "claude/m"])).code).toBe(2);
  });

  test("criteria are judged after expect, on the lab's own awf, recording the judge's agent", async () => {
    const where = judged();
    const fake = scripted({}, judge);
    const { code, out } = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(code).toBe(0);
    const [{ request, input }] = fake.graded as [(typeof fake.graded)[number]];
    expect(request.workflow).toEndWith("judge/criteria.workflow.ts");
    expect(request.argv).toEqual(["--harness", "claude", "--model", "claude-haiku-5-5"]);
    expect(request.awf).toBeUndefined();
    expect(input.facts).toEqual({ ok: true });
    const entry = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores[0]!.entries.find(
      (e) => e.grader === "sentences",
    )!;
    expect(entry).toMatchObject({ version: "1.0.0", agent: JUDGE, verdict: "passed" });
    expect(out).toContain("sentences judged 1\n");
    // Its grade folder holds the criteria alone: no expect, no key/.
    expect(input.case.key).toEqual({ must: ["the reply is short"] });
    expect(input.case.keyDir).toBeUndefined();
    expect(out).toContain("judge: claude/claude-haiku-5-5 ×3, not checked against a person");
  });

  test("a trial expect failed skips the judge; score judges it once the key's expect passes", async () => {
    const where = judged("false");
    const fake = scripted({}, judge);
    const ran = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(ran.code).toBe(1);
    expect(fake.graded).toHaveLength(0);
    expect(ran.out).toContain("not judged on 1 trial a grader before it failed");
    // While expect still fails, a key edit leaves the criteria not judged.
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: 7\nmust:\n  - the reply is short\n"),
    );
    await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(0);
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: true\nmust:\n  - the reply is short\n"),
    );
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(scored.code).toBe(0);
    expect(scored.out).toContain("graded again: expect ×1, sentences ×1");
  });

  test("an edited criterion is judged again with the earlier parts; an expect edit leaves the judge alone", async () => {
    const where = judged("true", ["the reply is short", "the reply is polite"]);
    const fake = scripted({}, judge);
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    // The judge's grades are kept against the criteria alone: an expect edit plans expect only.
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: false\nmust:\n  - the reply is short\n  - the reply is polite\n"),
    );
    const dry = await lab(where, ["score", "--dry-run"], { runner: fake.runner });
    expect(dry.out).toMatch(/score run \S+: 1 trial · expect ×1/);
    expect(dry.out).not.toContain("sentences");
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: true\nmust:\n  - the reply is short\n  - the reply is kind\n"),
    );
    await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(2);
    expect(fake.graded[1]!.input.previous?.parts.map((p) => p.about)).toEqual([
      "must: the reply is short",
      "must: the reply is polite",
    ]);
  });

  test("after the sentences agent changes, score judges every criterion again, with no earlier parts", async () => {
    const where = judged();
    const fake = scripted({}, judge);
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const other = { harness: "codex", model: "gpt-6-luna" };
    writeJudge(where.ds, other);
    expect((await lab(where, ["report"])).out).toContain("1 grade out of date");
    await lab(where, ["score", "--yes"], { runner: fake.runner });
    expect(fake.graded).toHaveLength(2);
    expect(fake.graded[1]!.input.previous).toBeUndefined();
    expect(fake.graded[1]!.request.argv).toEqual(["--harness", "codex", "--model", "gpt-6-luna"]);
    const newest = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.scores.at(-1)!
      .entries[0]!;
    expect(newest.agent).toEqual(other);
  });
});

test("a run whose records don't read is left out of history and named by runs alone, not a stop", async () => {
  const where = project({ a: {} });
  const fake = scripted({});
  await lab(where, ["run", "--yes"], { runner: fake.runner });
  const [trial] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
  writeFileSync(join(trial!.dir, "scores.jsonl"), '{"kind":"awf.lab-score/0","old":true}\n');
  const again = await lab(where, ["run", "--yes"], { runner: fake.runner });
  expect(again.code).toBe(0);
  const listed = await lab(where, ["runs"]);
  expect(listed.out).toContain("1 run or loop whose records don't read, left out");
  const json = JSON.parse((await lab(where, ["runs", "--json"])).out);
  expect(json.unread[0].why).toContain("scores.jsonl");
  expect(again.out).not.toContain("records don't read");
});

test("a store kept before versions: its runs are left out, never reused, and runs and report go on", async () => {
  const where = project({ a: {} });
  await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
  const id = nthRun(storeOf(where), 1);
  const file = join(storeOf(where), "runs", id, "run.json");
  const run = JSON.parse(readFileSync(file, "utf8"));
  run.folders = run.folders.map(({ version: _, ...f }: { version: string }) => ({
    ...f,
    env: "0".repeat(64),
  }));
  writeFileSync(file, JSON.stringify(run));
  const again = scripted({});
  expect((await lab(where, ["run", "--yes"], { runner: again.runner })).code).toBe(0);
  expect(again.calls).toHaveLength(1);
  const listed = await lab(where, ["runs"]);
  expect(listed.code).toBe(0);
  expect(listed.out).toContain("1 run or loop whose records don't read, left out");
  const json = JSON.parse((await lab(where, ["runs", "--json"])).out);
  expect(json.unread).toEqual([expect.objectContaining({ id })]);
  expect(json.unread[0].why).toContain("run.json: /folders/0");
  expect((await lab(where, ["report"])).code).toBe(0);
});

describe("--against: the same cases on code in another folder", () => {
  /** Your checkout and a clone of it, the other folder. */
  function twoFolders(cases: Record<string, CaseSpec>) {
    const where = project(cases);
    const other = join(where.top, "other");
    git(where.top, "clone", "-q", where.root, other);
    // Other code, so another version: the lab never looks at the code to see it differs.
    setVersion(other, "1.1.0");
    // Its own install, as a checkout that runs trials has.
    mkdirSync(join(other, "node_modules", "agentswf"), { recursive: true });
    return { where, other };
  }
  const inspect = async (root: string) => ({
    ...fakeFolder(root),
    version: root.endsWith("other") ? "0.1.2" : "0.1.1",
  });

  test("two folders whose workflows answer differently: two columns, and the case that came out differently", async () => {
    const { where, other } = twoFolders({ a: {}, b: {}, c: {} });
    // The other folder's own cases, keys and graders are never read: break them.
    writeFileSync(join(other, "evals/ds/cases/a/key.md"), "not a key");
    addCase(join(other, "evals/ds"), "only-there", {});
    writeFileSync(
      join(other, "evals/ds/grading.ts"),
      "throw new Error('the other grading.ts loaded');",
    );
    const fake = scripted({ b: [fail], c: [fail] }, undefined, {
      [other]: { a: [fail], c: [fail] },
    });
    const { code, out, err } = await lab(where, ["run", "--yes", "--against", other], {
      runner: fake.runner,
      inspect,
    });
    expect(code).toBe(1);
    expect(fake.calls).toHaveLength(6);
    expect(out).toContain("columns");
    // The plan names the folders; the report after it, the run's id alone.
    expect(err).toContain(`against 1: ${other}, branch main`);
    expect(out).toMatch(/^run \S+\n\n/);
    expect((await lab(where, ["report"])).out).toContain(`against 1: ${other}, branch main`);
    expect(out).toContain("came out differently in against 1, largest difference first");
    expect(out).toMatch(/\n {2}a\s+this checkout 1\/1 passed · against 1 0\/1 failed/);
    expect(out).toMatch(/\n {2}b\s+this checkout 0\/1 failed · against 1 1\/1 passed/);
    expect(out).toContain("more passes: against 1 on 1 case, this checkout on 1 case");
    expect(out).toContain("also fails in against 1");
    expect(out).toContain("One trial each: these are examples, not rates.");
    const record = JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );
    expect(record.folders.map((f: { path: string }) => f.path)).toEqual([where.root, other]);
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.columns[0]).toMatchObject({ path: other, version: "1.1.0" });
    expect(json.columns[0].cases.map((c: { verdict: string }) => c.verdict)).toEqual([
      "failed",
      "passed",
      "failed",
    ]);
  });

  test("each folder's trials run on its own awf, started there, on its own target.ts", async () => {
    const { where, other } = twoFolders({ a: {} });
    setVersion(other, "2.0.0-theirs");
    const fake = scripted({});
    await lab(where, ["run", "--yes", "--against", other], { runner: fake.runner, inspect });
    const theirs = fake.calls.find((c) => c.awf?.dir === other)!;
    expect(theirs.workflow).toBe(join(other, "evals/ds/target.ts"));
    expect(theirs.env?.[TRIAL_ENV.root]).toBe(other);
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => [t.record.column, t.record.awf.version])).toEqual([
      [0, "0.1.1"],
      [1, "0.1.2"],
    ]);
    const report = (await lab(where, ["report"])).out;
    expect(report).toContain("code: this checkout, branch main");
    expect(report).toContain(`against 1: ${other}, branch main, commit `);
    expect(report).toContain(", with uncommitted changes · version 2.0.0-theirs");
  });

  test("each column runs under its own target.ts's sandbox and limits, --limit over every column's", async () => {
    const { where, other } = twoFolders({ a: {} });
    writeFileSync(
      join(other, "evals/ds/target.ts"),
      targetTs({
        version: "1.1.0",
        sandbox: { by: "lab" },
        limits: { workflow: "5m", after: "2m" },
      }),
    );
    const fake = scripted({});
    const { code } = await lab(
      where,
      ["run", "--yes", "--against", other, "--limit", "setup=90s"],
      { runner: fake.runner, inspect },
    );
    expect(code).toBe(0);
    const ours = fake.calls.find((c) => c.awf?.dir !== other)!;
    const theirs = fake.calls.find((c) => c.awf?.dir === other)!;
    expect(ours.in).toBeUndefined();
    expect(theirs.in).toBeDefined();
    const told = (request: RunRequest) => JSON.parse(request.env![TRIAL_ENV.settings]!);
    expect(told(ours)).toMatchObject({ setupMs: 90_000, workflowMs: 1_800_000, afterMs: 600_000 });
    expect(told(theirs)).toMatchObject({ setupMs: 90_000, workflowMs: 300_000, afterMs: 120_000 });
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => [t.record.sandbox.by, t.record.limits])).toEqual([
      ["workflow", { setup: "90s", workflow: "30m", after: "10m" }],
      ["lab", { setup: "90s", workflow: "5m", after: "2m" }],
    ]);
    const record = JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );
    expect(record.folders.map((f: { sandbox: { by: string } }) => f.sandbox.by)).toEqual([
      "workflow",
      "lab",
    ]);
    expect((await lab(where, ["report"])).out).toContain(
      "sandbox: by column, this checkout the workflow's own, against 1 the lab's box",
    );
  });

  test("a case failing in the other folder alone leaves the exit code 0", async () => {
    const { where, other } = twoFolders({ a: {} });
    const fake = scripted({}, undefined, { [other]: { a: [fail] } });
    const { code } = await lab(where, ["run", "--yes", "--against", other], {
      runner: fake.runner,
      inspect,
    });
    expect(code).toBe(0);
  });

  test("a folder missing what it needs stops run before the first trial: 2", async () => {
    const { where, other } = twoFolders({ a: {} });
    const refused = async (args: string[], extra: CasesEnvironment = {}) => {
      const fake = scripted({});
      const result = await lab(where, ["run", "--yes", ...args], {
        runner: fake.runner,
        inspect,
        ...extra,
      });
      expect(result.code).toBe(2);
      expect(fake.calls).toHaveLength(0);
      return result.err;
    };
    expect(await refused(["--against", join(where.top, "nowhere")])).toContain("no such folder");
    expect(await refused(["--against", where.root])).toContain("your checkout");
    expect(
      await refused(["--against", other], {
        inspect: async (root) => {
          if (root === other) {
            throw new Refusal(`${root} can't run trials:\n  @agentswf/lab does not resolve`);
          }
          return inspect(root);
        },
      }),
    ).toContain("@agentswf/lab does not resolve");
    rmSync(join(other, "evals/ds/target.ts"));
    expect(await refused(["--against", other])).toContain("no evals/ds/target.ts there");
  });
});

test("the plan's estimate counts the grading earlier trials were given", async () => {
  const where = project(
    { a: keyWith("expect:\n  ok: true\n") },
    { graders: [{ workflow: "graders/judge.ts" }] },
  );
  graderWorkflow(where, "judge");
  const fake = scripted({}, judged("passed", 0.25));
  await lab(where, ["run", "--yes", "--fresh"], { runner: fake.runner });
  const again = await lab(where, ["run", "--yes", "--fresh", "--trials", "2"], {
    runner: fake.runner,
  });
  expect(again.err).toContain("est. $0.50, grading $0.50 of it");
});

test("a plan of several columns counts each one's grading too", async () => {
  const where = project(
    { a: keyWith("expect:\n  ok: true\n") },
    { graders: [{ workflow: "graders/judge.ts" }], params: MODEL },
  );
  graderWorkflow(where, "judge");
  const fake = scripted({}, judged("passed", 0.25));
  for (const model of ["a", "b"]) {
    await lab(where, ["run", "--yes", "--param", `model=${model}`], { runner: fake.runner });
  }
  const plan = await lab(where, ["run", "--dry-run", "--fresh", "--vary", "model=a,b"]);
  expect(plan.out).toContain("from earlier trials: about 0.0s, est. $0.50, grading $0.50 of it");
});

describe("--against, its report and refusals", () => {
  function twoFolders(cases: Record<string, CaseSpec>, dataset: DatasetSpec = {}) {
    const where = project(cases, dataset);
    const other = join(where.top, "other");
    git(where.top, "clone", "-q", where.root, other);
    setVersion(other, "1.1.0");
    mkdirSync(join(other, "node_modules", "agentswf"), { recursive: true });
    return { where, other };
  }
  const inspect = async (root: string) => fakeFolder(root);

  test("a checkout with no install of its own is refused, never one above it", async () => {
    const where = project({ a: {} });
    mkdirSync(join(where.root, "node_modules", "agentswf"), { recursive: true });
    const nested = join(where.root, ".worktrees", "b");
    git(where.root, "worktree", "add", "-q", nested);
    const fake = scripted({});
    const { code, err } = await lab(where, ["run", "--yes", "--against", nested], {
      runner: fake.runner,
      inspect,
    });
    expect(code).toBe(2);
    expect(err).toContain("no agentswf installed in it");
    expect(fake.calls).toHaveLength(0);
  });

  test("the cases that came out differently, largest difference first; per-column numbers, time and case tallies; score on two columns", async () => {
    const { where, other } = twoFolders({ x: {}, y: {} }, { graders: ["counts"] });
    writeCode(
      where.ds,
      `export const counts = { kind: "awf.lab-grader/0", name: "counts", version: "1.0.0", reads: "trial",
        grade: ({ facts }) => ({ numbers: { hits: { count: facts.ok ? 1 : 0, of: 1 } } }) };`,
    );
    const fake = scripted({}, undefined, {
      [other]: { x: [fail, fail, fail], y: [pass, fail, pass] },
    });
    const ran = await lab(where, ["run", "--yes", "--trials", "3", "--against", other], {
      runner: fake.runner,
      inspect,
    });
    expect(ran.code).toBe(0);
    const differ = ran.out.split("came out differently in against 1")[1]!.split("\n");
    expect(differ[1]).toMatch(/^ {2}x\s+this checkout 3\/3 passed · against 1 0\/3 failed/);
    expect(differ[2]).toMatch(/^ {2}y\s+this checkout 3\/3 passed · against 1 2\/3 flaky/);
    expect(ran.out).toContain("numbers, against 1: counts hits 2/2 (100%)");
    expect(ran.out).toContain("numbers: counts hits 6/6 (100%)");
    expect(ran.out).toContain("time, median");
    expect(ran.out).toContain("No compare in grading.ts says which is better. Read the cases.");
    const one = await lab(where, ["report", "--case", "x"]);
    expect(one.out).toMatch(/x · run \S+ · passed 3\/3\nagainst 1: failed 0\/3/);
    expect(one.out).toContain("trial 1 (against 1): failed");
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.columns[0].numbers).toEqual({ counts: { hits: { count: 2, of: 2 } } });
    // Every grade is current: score says so, and leaves the report to report.
    const scored = await lab(where, ["score", "--yes"], { runner: fake.runner, inspect });
    expect(scored.code).toBe(0);
    expect(scored.out).toMatch(/^nothing to grade: every grade in run \S+ is current$/);
  });

  test("a trial errored in the other column is counted as its own, and still exits 5", async () => {
    const { where, other } = twoFolders({ a: {} });
    const fake = scripted({}, undefined, {
      [other]: { a: [{ setupError: "their env.ts broke" }] },
    });
    const { code, out } = await lab(where, ["run", "--yes", "--against", other], {
      runner: fake.runner,
      inspect,
    });
    expect(out).toContain("errored 1 (1 by dataset), 1 in against 1");
    expect(code).toBe(0);
  });
});

test("each stage's time, recorded per trial and shown as a median; a given stage ran nothing", async () => {
  const where = project({ a: {}, b: {} });
  const fake = scripted({
    a: [
      {
        facts: { ok: true },
        runStages: [
          ["read", 1000, true],
          ["decide", 4000],
          ["act", 300],
        ],
      },
    ],
    b: [
      {
        facts: { ok: true },
        runStages: [
          ["read", 1000, true],
          ["decide", 6000],
          ["act", 500],
        ],
      },
    ],
  });
  const { out } = await lab(where, ["run", "--yes"], { runner: fake.runner });
  expect(out).toContain("time per stage, median across cases: decide 5.0s · act 0.4s");
  const [first] = readTrials(storeOf(where), nthRun(storeOf(where), 1));
  expect(first!.record.stageMs).toEqual({ decide: 4000, act: 300 });
  expect((await lab(where, ["report", "--case", "a"])).out).toContain(
    "time per stage, median: decide 4.0s · act 0.3s",
  );
});

describe("capture: a past run becomes a case", () => {
  test("a trial's run is captured from its case without capture.ts; a taken name gets a number; the key is a draft no grader runs on", async () => {
    const where = project({
      a: { files: { "ticket.md": "a broken lid", "input.json": '{"day":3}' } },
    });
    const prose =
      "Thank you for writing: we refunded the chipped lid, and we're sorry it arrived so.";
    const fake = scripted({ a: [{ facts: { ok: true, error: null, words: 12, reply: prose } }] });
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const runId = fake.calls[0]!.id;
    const good = await lab(where, ["case", "capture", runId, "--good"]);
    expect(good.code).toBe(0);
    expect(good.out).toMatch(/evals\/ds\/cases\/a-2, from trial 1 of case a in run \S+/);
    const made = join(where.ds, "cases/a-2");
    expect(readFileSync(join(made, "input/ticket.md"), "utf8")).toBe("a broken lid");
    expect(readFileSync(join(made, "input/input.json"), "utf8")).toBe('{"day":3}');
    const key = readFileSync(join(made, "key.md"), "utf8");
    expect(key).toContain("draft: true");
    expect(key).toContain(`run: "${runId}"`);
    expect(key).toContain("mark: good");
    expect(key).toContain("expect:\n  ok: true\n  words: 12\n  # reply: ");
    // The draft reads as a key, the prose left commented for the person.
    expect(parseKey(key).ok).toBe(true);
    expect(key).not.toContain("error");
    const again = await lab(where, [
      "case",
      "capture",
      runId,
      "--needs-work",
      "the reply was rude",
    ]);
    expect(again.out).toContain("cases/a-3");
    const rude = readFileSync(join(where.ds, "cases/a-3/key.md"), "utf8");
    expect(rude).toContain('note: "the reply was rude"');
    expect(rude).not.toContain("expect:");
    // The drafts run, and no grader runs on them.
    const ran = await lab(where, ["run", "--yes", "--cases", "a-2,a-3"], {
      runner: scripted({}).runner,
    });
    expect(ran.out).toContain("no verdict");
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 2));
    // A draft's facts are read and kept for capture and the report; no grader runs on it.
    expect(trials.every((t) => t.scores.every((score) => score.entries.length === 0))).toBe(true);
  });

  test("a real run becomes cases through the dataset's capture.ts", async () => {
    const where = project({ a: {} });
    const runDir = join(where.root, ".awf/runs/mail-triage/R-7");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "run.json"),
      JSON.stringify({
        format: 1,
        id: "R-7",
        workflow: "mail-triage",
        argv: ["--dry-run"],
        cwd: where.root,
      }),
    );
    writeFileSync(
      join(runDir, "out.json"),
      JSON.stringify({
        outcome: "completed",
        value: {
          read: [
            { id: "m1", short: true },
            { id: "m2", short: false },
          ],
        },
      }),
    );
    writeFileSync(
      join(where.ds, "capture.ts"),
      `export default { kind: "awf.lab-capture/0", capture: ({ run }) =>
        run.result.read.map((m) => ({ name: m.id === "m1" ? "a" : m.id, input: { id: m.id }, files: { "email.md": "mail " + m.id }, facts: { short: m.short } })) };`,
    );
    const { code, out } = await lab(where, ["case", "capture", "R-7", "--good"]);
    expect(code).toBe(0);
    expect(out).toContain("cases/a-2, from mail-triage's run R-7");
    expect(out).toContain("cases/m2, from mail-triage's run R-7");
    expect(readFileSync(join(where.ds, "cases/m2/input/email.md"), "utf8")).toBe("mail m2");
    expect(readFileSync(join(where.ds, "cases/m2/key.md"), "utf8")).toContain(
      "expect:\n  short: false",
    );
  });

  test("refusals: no such run, a real run without capture.ts, neither mark or both", async () => {
    const where = project({ a: {} });
    expect((await lab(where, ["case", "capture", "R-1", "--good"])).err).toContain(
      "no trial or run R-1: neither a trial in",
    );
    expect((await lab(where, ["case", "capture", "R-1"])).err).toContain("--good or --needs-work");
    expect((await lab(where, ["case", "capture", "R-1", "--good", "--needs-work", "x"])).code).toBe(
      2,
    );
    const runDir = join(where.root, ".awf/runs/w/R-2");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "run.json"),
      JSON.stringify({ format: 1, id: "R-2", workflow: "w", argv: [] }),
    );
    const none = await lab(where, ["case", "capture", "R-2", "--good"]);
    expect(none.code).toBe(2);
    expect(none.err).toContain("is a real run");
  });
});

describe("capture, what it refuses and keeps whole", () => {
  test("a --good capture whose facts are all prose still writes a key the reader takes", async () => {
    const where = project({ a: {} });
    const prose = "A long reply the agent wrote, which no later run would give back word for word.";
    const fake = scripted({ a: [{ facts: { summary: prose } }] });
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    await lab(where, ["case", "capture", fake.calls[0]!.id, "--good"]);
    const key = readFileSync(join(where.ds, "cases/a-2/key.md"), "utf8");
    expect(key).toContain("# expect:\n  # summary: ");
    expect(parseKey(key).ok).toBe(true);
    expect((await lab(where, ["report"])).code).not.toBe(2);
  });

  test("a real run: --good refused unless its last attempt completed; an id in two workflows refused; a file path that is no file refused", async () => {
    const where = project({ a: {} });
    const realRun = (workflow: string, id: string, attempts: object[], out?: object) => {
      const dir = join(where.root, ".awf/runs", workflow, id);
      mkdirSync(join(dir, "attempts"), { recursive: true });
      writeFileSync(join(dir, "run.json"), JSON.stringify({ format: 1, id, workflow, argv: [] }));
      for (const [i, a] of attempts.entries()) {
        writeFileSync(join(dir, "attempts", `${i + 1}.json`), JSON.stringify(a));
      }
      if (out) writeFileSync(join(dir, "out.json"), JSON.stringify(out));
    };
    writeFileSync(
      join(where.ds, "capture.ts"),
      `export default { kind: "awf.lab-capture/0", capture: ({ run }) => [{ name: "c", files: run.argv.includes("dot") ? { ".": "x" } : { "a.md": "x" } }] };`,
    );
    // Attempt 1 completed, attempt 2 is still going: not ended.
    realRun("w", "R-1", [{ outcome: "completed" }, {}], {
      attempt: 1,
      outcome: "completed",
      value: {},
    });
    const going = await lab(where, ["case", "capture", "R-1", "--good"]);
    expect(going.code).toBe(2);
    expect(going.err).toContain("has not ended");
    expect((await lab(where, ["case", "capture", "R-1", "--needs-work", "slow"])).code).toBe(0);
    realRun("w", "R-2", [{ outcome: "completed" }], {
      attempt: 1,
      outcome: "completed",
      value: {},
    });
    realRun("v", "R-2", [{ outcome: "completed" }], {
      attempt: 1,
      outcome: "completed",
      value: {},
    });
    expect((await lab(where, ["case", "capture", "R-2", "--good"])).err).toContain(
      "in more than one workflow's runs",
    );
    const dir = join(where.root, ".awf/runs/w/R-3");
    realRun("w", "R-3", [{ outcome: "completed" }], {
      attempt: 1,
      outcome: "completed",
      value: {},
    });
    writeFileSync(
      join(dir, "run.json"),
      JSON.stringify({ format: 1, id: "R-3", workflow: "w", argv: ["dot"] }),
    );
    const dot = await lab(where, ["case", "capture", "R-3", "--good"]);
    expect(dot.code).toBe(2);
    expect(dot.err).toContain("is no file inside its input/");
    // Nothing half-made is left among the cases.
    expect(readdirSync(join(where.ds, "cases")).sort()).toEqual(["a", "c"]);
    expect(readdirSync(where.ds).filter((n) => n.startsWith(".capture-"))).toEqual([]);
  });
});

describe("--param and --vary: a column per combination of parameters", () => {
  const paramsOf = (calls: readonly RunRequest[]) =>
    calls.map((c) => JSON.parse(c.env?.[TRIAL_ENV.params] ?? "null"));

  test("--vary runs every combination, each trial and grader given its parameters; the reference column decides the exit code", async () => {
    const where = project(
      { a: {}, b: {} },
      { params: "{ tz: required(), model: required(), effort: required() }" },
    );
    const given: Record<string, string>[] = [];
    const sees: LabGrader = {
      name: "sees",
      grade: async (call) => {
        given.push(call.params);
        return { verdict: "passed", reasons: [] };
      },
    };
    // model=b fails a; the reference column, model=a, passes both.
    const fake = scripted(
      {},
      undefined,
      {},
      {
        "tz=utc model=b effort=low": { a: [fail] },
        "tz=utc model=b effort=high": { a: [fail] },
      },
    );
    const { code, out } = await lab(
      where,
      ["run", "--yes", "--param", "tz=utc", "--vary", "model=a,b", "--vary", "effort=low,high"],
      { runner: fake.runner, graders: [sees] },
    );
    expect(code).toBe(0);
    expect(fake.calls).toHaveLength(8);
    expect(new Set(paramsOf(fake.calls).map((p) => JSON.stringify(p)))).toEqual(
      new Set([
        JSON.stringify({ tz: "utc", model: "a", effort: "low" }),
        JSON.stringify({ tz: "utc", model: "a", effort: "high" }),
        JSON.stringify({ tz: "utc", model: "b", effort: "low" }),
        JSON.stringify({ tz: "utc", model: "b", effort: "high" }),
      ]),
    );
    // The two trials expect failed are graded by nothing after it.
    expect(given).toHaveLength(6);
    expect(given.every((p) => p.tz === "utc")).toBe(true);
    const record = JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );
    expect(record.columns).toEqual([
      { folder: 0, params: { tz: "utc", model: "a", effort: "low" } },
      { folder: 0, params: { tz: "utc", model: "a", effort: "high" } },
      { folder: 0, params: { tz: "utc", model: "b", effort: "low" } },
      { folder: 0, params: { tz: "utc", model: "b", effort: "high" } },
    ]);
    const trial = JSON.parse(
      readFileSync(
        join(storeOf(where), "runs", nthRun(storeOf(where), 1), "trials", "a", "2-1", "trial.json"),
        "utf8",
      ),
    );
    expect(trial).toMatchObject({ column: 2, params: { model: "b", effort: "low" } });
    const again = (await lab(where, ["report"])).out;
    expect(again).toContain("params: tz=utc");
    expect(again).toContain(
      "reference column: model=a effort=low; the exit code and history are its",
    );
    expect(out).toMatch(/\n {2}model=b effort=low\s+1\s+1\s/);
    expect(out).toContain("came out differently in model=b effort=high");
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.params).toEqual({ tz: "utc", model: "a", effort: "low" });
    expect(json.columns.map((c: { label: string }) => c.label)).toEqual([
      "model=a effort=high",
      "model=b effort=low",
      "model=b effort=high",
    ]);
  });

  test("a failure in the reference column alone sets the exit code; another column's never does", async () => {
    const where = project({ a: {} }, { params: MODEL });
    const fake = scripted({}, undefined, {}, { "model=a": { a: [fail] } });
    const { code } = await lab(where, ["run", "--yes", "--vary", "model=b,a"], {
      runner: fake.runner,
    });
    expect(code).toBe(0);
    const again = scripted({}, undefined, {}, { "model=a": { a: [fail] } });
    expect(
      (await lab(where, ["run", "--yes", "--vary", "model=a,b"], { runner: again.runner })).code,
    ).toBe(1);
  });

  test("--vary with --against: each folder under each combination, the folders outermost", async () => {
    const where = project({ a: {} }, { params: MODEL });
    const other = join(where.top, "other");
    git(where.top, "clone", "-q", where.root, other);
    setVersion(other, "1.1.0");
    mkdirSync(join(other, "node_modules", "agentswf"), { recursive: true });
    const fake = scripted({});
    const { out } = await lab(where, ["run", "--yes", "--against", other, "--vary", "model=a,b"], {
      runner: fake.runner,
    });
    const record = JSON.parse(
      readFileSync(join(storeOf(where), "runs", nthRun(storeOf(where), 1), "run.json"), "utf8"),
    );
    expect(record.columns).toEqual([
      { folder: 0, params: { model: "a" } },
      { folder: 0, params: { model: "b" } },
      { folder: 1, params: { model: "a" } },
      { folder: 1, params: { model: "b" } },
    ]);
    expect(fake.calls.map((c) => c.env?.[TRIAL_ENV.root])).toEqual([
      where.root,
      where.root,
      other,
      other,
    ]);
    expect(out).toContain("against 1 model=b");
  });

  test("history and --failed follow the reference column: your checkout under the same parameters", async () => {
    const where = project({ a: {}, b: {} }, { params: MODEL });
    // model=a fails a; model=b fails b.
    const plays = { "model=a": { a: [fail] }, "model=b": { b: [fail] } };
    await lab(where, ["run", "--yes", "--fresh", "--vary", "model=a,b"], {
      runner: scripted({}, undefined, {}, plays).runner,
    });
    const onB = scripted({}, undefined, {}, plays);
    await lab(where, ["run", "--yes", "--fresh", "--failed", "--param", "model=b"], {
      runner: onB.runner,
    });
    // Under model=b, the newest verdict that failed is b's, from the earlier run's second column.
    expect(onB.seen.map((s) => s.name)).toEqual(["b"]);
    const shown = await lab(where, ["report", "--json"]);
    const b = JSON.parse(shown.out).cases.find((c: { name: string }) => c.name === "b");
    expect(b.history).toEqual(["failed"]);
    const none = scripted({});
    const plain = await lab(where, ["run", "--yes", "--fresh", "--failed", "--param", "model=c"], {
      runner: none.runner,
    });
    // No earlier run had that column: nothing to run again.
    expect(none.calls).toHaveLength(0);
    expect(plain.out).toContain("nothing to run");
  });

  test("bad parameters are refused before any trial", async () => {
    const where = project({ a: {} });
    const refused = async (argv: string[]) => {
      const { code, err } = await lab(where, ["run", "--yes", ...argv], {
        runner: scripted({}).runner,
      });
      expect(code).toBe(2);
      return err;
    };
    expect(await refused(["--param", "model"])).toContain("give {name}={value}");
    expect(await refused(["--param", "1x=a"])).toContain("give {name}={value}");
    expect(await refused(["--param", "judge.model=a"])).toContain("give {name}={value}");
    expect(await refused(["--param", "m=a", "--vary", "m=b,c"])).toContain("m is given twice");
    expect(await refused(["--vary", "m=a"])).toContain("one is --param m=a");
    expect(await refused(["--vary", "m=a,,b"])).toContain("none empty");
    expect(await refused(["--vary", "m=a,a"])).toContain("each value once");
    // target.ts declares no params, so none is taken.
    expect(await refused(["--param", "m=a"])).toContain(
      "parameter m is not one evals/ds/target.ts declares; it declares no params",
    );
  });

  test("target.ts's defaults, under the config's entry, under the local file's, under --param", async () => {
    const where = project(
      { a: {} },
      { params: '{ model: "base", effort: required(), tz: "utc" }' },
    );
    const given = async (argv: string[] = []) => {
      const fake = scripted({});
      const { code, err } = await lab(where, ["run", "--yes", "--fresh", ...argv], {
        runner: fake.runner,
      });
      return code === 0 ? paramsOf(fake.calls)[0] : err;
    };
    expect(await given()).toContain(
      "evals/ds/target.ts requires parameter effort: give --param effort={value}",
    );
    writeConfig(where.evals, { datasets: { ds: { params: { effort: "low", model: "config" } } } });
    expect(await given()).toEqual({ model: "config", effort: "low", tz: "utc" });
    writeLocal(where.evals, { datasets: { ds: { params: { model: "local" } } } });
    expect(await given()).toEqual({ model: "local", effort: "low", tz: "utc" });
    expect(await given(["--param", "model=flag"])).toEqual({
      model: "flag",
      effort: "low",
      tz: "utc",
    });
    expect(await given(["--param", "other=x"])).toContain(
      "parameter other is not one evals/ds/target.ts declares (it declares model, effort, tz)",
    );
    const shown = await lab(where, ["config", "--dataset", "ds"]);
    expect(shown.out).toMatch(/params\.model\s+local\s+evals\/awf-lab\.local\.json/);
    expect(shown.out).toMatch(/params\.effort\s+low\s+evals\/awf-lab\.config\.ts/);
    expect(shown.out).toMatch(/params\.tz\s+utc\s+evals\/ds\/target\.ts/);
  });
});

describe("one store per project, run ids, and records to commit", () => {
  const commit = (dir: string, message: string) => {
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
  };

  test("every worktree of a project shares one store, named by the project and its first commit", async () => {
    const where = project({ a: {} });
    const tree = join(where.top, "tree");
    git(where.root, "worktree", "add", "-q", tree);
    const first = Bun.spawnSync(["git", "rev-list", "--max-parents=0", "HEAD"], { cwd: where.root })
      .stdout.toString()
      .trim()
      .slice(0, 12);
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    await lab({ ...where, root: tree }, ["run", "--yes"], { runner: scripted({}).runner });
    expect(
      readdirSync(join(where.home, ".awf/lab")).filter((n) => n.startsWith("project-")),
    ).toEqual([`project-${first}`]);
    const listed = await lab({ ...where, root: tree }, ["runs"]);
    expect(listed.out.split("\n")).toHaveLength(2);
    // History is your checkout's: the worktree's run has none from the main checkout.
    const json = JSON.parse((await lab({ ...where, root: tree }, ["report", "--json"])).out);
    expect(json.cases[0].history).toEqual([]);
  });

  test("a run is named by its id or the last four characters of it; a built case is kept once", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes", "--trials", "3"], { runner: scripted({}).runner });
    const id = nthRun(storeOf(where), 1);
    expect(id).toMatch(/^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/);
    expect((await lab(where, ["report", id])).out).toContain(`run ${id}`);
    expect((await lab(where, ["report", id.slice(-4)])).out).toContain(`run ${id}`);
    const unknown = await lab(where, ["report", "ffff"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("no run ffff");
    const wrong = await lab(where, ["report", "7"]);
    expect(wrong.code).toBe(2);
    expect(wrong.err).toContain("or its last four characters");
    expect(readdirSync(join(storeOf(where), "inputs"))).toHaveLength(1);
    const trial = readTrials(storeOf(where), id)[0]!;
    expect(existsSync(join(trial.dir, "input"))).toBe(false);
  });

  test("records: each run's records are written under the project's first commit, and a fresh clone elsewhere reads and grades them", async () => {
    const where = project({ a: {} });
    writeConfig(where.evals, { datasets: { ds: { records: "records" } } });
    await lab(where, ["run", "--yes", "--trials", "2"], { runner: scripted({}).runner });
    const id = nthRun(storeOf(where), 1);
    const recorded = join(recordsIn(join(where.evals, "records"), where.root), "runs", id);
    expect(existsSync(join(recorded, "run.json"))).toBe(true);
    expect(readdirSync(join(recorded, "trials/a")).sort()).toEqual(["0-1", "0-2"]);
    // Each grade is a file of its own in the records: two branches that grade never conflict.
    expect(readdirSync(join(recorded, "trials/a/0-1")).sort()).toEqual(["scores", "trial.json"]);
    expect(readdirSync(join(recorded, "trials/a/0-1/scores"))).toHaveLength(1);
    commit(where.root, "records");

    // Another machine: a clone, and a home with no store. It reads the run, and reuses its trials.
    const clone = join(where.top, "clone");
    git(where.top, "clone", "-q", where.root, clone);
    const elsewhere = { ...where, root: clone, home: join(where.top, "home2") };
    mkdirSync(elsewhere.home);
    const shown = await lab(elsewhere, ["report", id.slice(-4)]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(`run ${id}`);
    const reran = scripted({});
    const reusedThere = await lab(elsewhere, ["run", "--yes", "--trials", "2"], {
      runner: reran.runner,
    });
    expect(reran.calls).toHaveLength(0);
    expect(reusedThere.err).toContain("reuses 2 of 2 trials");

    // Both machines change the key and grade the run again; both grades survive the merge.
    const failing = keyMd("expect:\n  ok: false\n");
    for (const [at, dir] of [
      [where, where.root],
      [elsewhere, clone],
    ] as const) {
      writeFileSync(join(dir, "evals/ds/cases/a/key.md"), failing);
      const scored = await lab(at, ["score", "--yes", id.slice(-4)], {
        runner: scripted({}).runner,
        now: () => new Date(dir === clone ? "2026-11-18T10:00:01Z" : "2026-11-18T10:00:00Z"),
      });
      expect(scored.code).toBe(1);
      commit(dir, "scored");
    }
    git(
      where.root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "pull",
      "-q",
      "--no-rebase",
      clone,
      "main",
    );
    expect(readdirSync(join(recorded, "trials/a/0-1/scores"))).toHaveLength(3);
    await lab(where, ["report", id.slice(-4)]);
    const store = readTrials(storeOf(where), id).find((t) => t.record.trial === 1)!;
    expect(store.scores).toHaveLength(3);
  });

  test("a dataset's records may be anywhere: kept under the project's first commit", async () => {
    const where = project({ a: {} });
    const data = join(where.top, "data-repo");
    writeConfig(where.evals, { datasets: { ds: { records: "../../data-repo/records" } } });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const id = nthRun(storeOf(where), 1);
    expect(existsSync(join(recordsIn(join(data, "records"), where.root), "runs", id))).toBe(true);
  });

  test("ignore names globs inside the project only, and never one that takes in a target.ts", async () => {
    const where = project({ a: {} });
    for (const [glob, said] of [
      ["../elsewhere", "must be a glob inside the project"],
      ["/etc", "must be a glob inside the project"],
      [".", "must be a glob inside the project"],
      ["evals/**", "takes in evals/ds/target.ts"],
      ["**/*.ts", "takes in evals/ds/target.ts"],
    ] as const) {
      writeConfig(where.evals, { ignore: [glob] });
      const { code, err } = await lab(where, ["runs"]);
      expect({ glob, code }).toEqual({ glob, code: 2 });
      expect(err).toContain(`ignore ${glob} ${said}`);
    }
  });
});

describe("trials reused when nothing that shaped them changed", () => {
  const commit = (dir: string) => {
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "change");
  };

  test("an unchanged run reuses every trial; more trials run only the difference; --fresh runs all", async () => {
    const where = project({ a: {}, b: {} });
    const first = scripted({});
    await lab(where, ["run", "--yes", "--trials", "2"], { runner: first.runner });
    expect(first.calls).toHaveLength(4);
    const again = scripted({ a: [fail] });
    const reused = await lab(where, ["run", "--yes", "--trials", "2"], { runner: again.runner });
    expect(again.calls).toHaveLength(0);
    expect(reused.code).toBe(0);
    expect(reused.err).toContain(
      "reuses 4 of 4 trials: the same version, settings and cases; --fresh runs new ones",
    );
    expect(reused.out).toContain("trials 4 · reused 4");
    const trial = readTrials(storeOf(where), nthRun(storeOf(where), 2))[0]!;
    expect(trial.record.reused?.labRun).toBe(nthRun(storeOf(where), 1));
    expect(trial.scores).toHaveLength(1);
    // A copy is never counted twice: three trials of a run 1, 2 and 2 again need one new.
    const more = scripted({});
    await lab(where, ["run", "--yes", "--trials", "3"], { runner: more.runner });
    expect(more.calls).toHaveLength(2);
    const fresh = scripted({});
    await lab(where, ["run", "--yes", "--fresh"], { runner: fresh.runner });
    expect(fresh.calls).toHaveLength(2);
  });

  test("a case edited while its run goes changes none of the run's later trials", async () => {
    const where = project({ a: { files: { "email.json": '{"v":1}' } } });
    const caseDir = join(where.ds, "cases", "a");
    const built = join(where.tmp, "built");
    mkdirSync(built);
    buildCase(where.ds, { dir: caseDir, key: {} } as never, built);
    const started = folderDigest(built);
    const fake = scripted({});
    const emails: string[] = [];
    const runner: Runner = async (request) => {
      emails.push(readFileSync(join(request.env![TRIAL_ENV.case]!, "email.json"), "utf8"));
      if (emails.length === 1) {
        renameSync(join(caseDir, "input", "email.json"), join(caseDir, "input", "mail.json"));
        writeFileSync(join(caseDir, "input", "name.txt"), "edited");
      }
      return fake.runner(request);
    };
    const ran = await lab(where, ["run", "--yes", "--trials", "3"], { runner });
    expect(ran.code).toBe(0);
    expect(emails).toEqual(['{"v":1}', '{"v":1}', '{"v":1}']);
    expect(fake.seen.map((s) => s.name)).toEqual(["a", "a", "a"]);
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => t.record.input)).toEqual([started, started, started]);
    // The next run builds the case as the checkout has it now.
    const after = scripted({});
    await lab(where, ["run", "--yes"], { runner: after.runner });
    expect(readTrials(storeOf(where), nthRun(storeOf(where), 2))[0]!.record.input).not.toBe(
      started,
    );
    expect(after.seen[0]!.caseFiles.sort()).toEqual(["mail.json", "name.txt"]);
  });

  test("a new version, agentswf, parameter, case or trial setting runs it again; code the version doesn't name never does", async () => {
    const where = project({ a: {}, b: {} }, { params: '{ model: "a" }' });
    let agentswf = "0.1.1";
    const runs = async (argv: string[] = []) => {
      const fake = scripted({});
      const { code, err } = await lab(where, ["run", "--yes", "--dataset", "ds", ...argv], {
        runner: fake.runner,
        inspect: async (root: string) => ({ ...fakeFolder(root), version: agentswf }),
      });
      expect({ code, err }).toMatchObject({ code: 0 });
      return fake.seen.map((s) => s.name).sort();
    };
    expect(await runs()).toEqual(["a", "b"]);
    expect(await runs()).toEqual([]);
    // The lab never looks at the code: the person's version says when it matters.
    writeFileSync(join(where.root, "workflow.ts"), "export const changed = true;\n");
    writeFileSync(
      join(where.ds, "target.ts"),
      `${readFileSync(join(where.ds, "target.ts"), "utf8")}// changed\n`,
    );
    expect(await runs()).toEqual([]);
    commit(where.root);
    expect(await runs()).toEqual([]);
    setVersion(where.root, "1.0.1");
    expect(await runs()).toEqual([]);
    setVersion(where.root, "1.0.1+typo");
    expect(await runs()).toEqual([]);
    setVersion(where.root, "1.1.0");
    expect(await runs()).toEqual(["a", "b"]);
    setVersion(where.root, "1.1.0-tone");
    expect(await runs()).toEqual(["a", "b"]);
    setVersion(where.root, "1.1.3");
    expect(await runs()).toEqual([]);
    const record = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!.record;
    expect(record.version).toBe("1.0.0");
    agentswf = "0.1.2";
    expect(await runs()).toEqual(["a", "b"]);
    expect(await runs(["--param", "model=b"])).toEqual(["a", "b"]);
    expect(await runs(["--param", "model=b"])).toEqual([]);
    // The default named as a flag is the same trial.
    expect(await runs(["--param", "model=a"])).toEqual([]);
    writeFileSync(join(where.ds, "cases/a/input/more.txt"), "more");
    expect(await runs()).toEqual(["a"]);
    writeFileSync(join(where.ds, "shared.txt"), "not input: shared/ is");
    mkdirSync(join(where.ds, "shared"));
    writeFileSync(join(where.ds, "shared/policy.md"), "30 days");
    expect(await runs()).toEqual(["a", "b"]);
    writeDataset(where.ds, { params: '{ model: "a" }', limits: { workflow: "5m" } });
    expect(await runs()).toEqual(["a", "b"]);
    // What only grades is not: the bar and the graders in grading.ts, and the config's datasets.
    writeDataset(where.ds, { params: '{ model: "a" }', limits: { workflow: "5m" }, pass: "2/3" });
    writeFileSync(
      join(where.ds, "grading.ts"),
      `${readFileSync(join(where.ds, "grading.ts"), "utf8")}// changed\n`,
    );
    writeConfig(where.evals, { datasets: { other: { eval: "./ds", data: "./ds" } } });
    expect(await runs()).toEqual([]);
    // A limit is a trial setting, whether target.ts or --limit gives it; the same value is the same.
    expect(await runs(["--limit", "workflow=1h"])).toEqual(["a", "b"]);
    expect(await runs(["--limit", "workflow=1h"])).toEqual([]);
    expect(await runs(["--limit", "workflow=5m"])).toEqual([]);
    // A limit is its length, however it is written.
    expect(await runs(["--limit", "workflow=300s"])).toEqual([]);
    writeDataset(where.ds, {
      params: '{ model: "a" }',
      limits: { workflow: "5m" },
      pass: "2/3",
      sandbox: { by: "workflow", network: { code: ["api.example.com"] } },
    });
    expect(await runs()).toEqual(["a", "b"]);
    // Some twenty commands: past the default 5s under a full suite's load.
  }, 20_000);

  test("--limit takes a phase it knows, once, and a duration", async () => {
    const where = project({ a: {} });
    const refused = async (...limit: string[]) => {
      const fake = scripted({});
      const args = limit.flatMap((l) => ["--limit", l]);
      const { code, err } = await lab(where, ["run", "--yes", ...args], { runner: fake.runner });
      expect(code).toBe(2);
      expect(fake.calls).toHaveLength(0);
      return err;
    };
    expect(await refused("body=5m")).toContain(
      "--limit body=5m: give {phase}={duration}, the phase setup, workflow, after",
    );
    expect(await refused("workflow=soon")).toContain("a number and a unit, such as 30m or 90s");
    expect(await refused("workflow=5m", "workflow=6m")).toContain("workflow is given twice");
    expect(
      (await lab(where, ["score", "--limit", "workflow=5m"], { runner: scripted({}).runner })).err,
    ).toContain("--limit");
  });

  test("a key edit grades the reused trials again and runs nothing", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: false\n"));
    const fake = scripted({});
    const { code, err } = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(fake.calls).toHaveLength(0);
    expect(err).toContain("grades 1 reused trial again, a key or grader changed");
    expect(err).not.toContain("grading 1 reused trial again");
    expect(code).toBe(1);
    const trial = readTrials(storeOf(where), nthRun(storeOf(where), 2))[0]!;
    expect(trial.scores).toHaveLength(2);
  });

  test("never an errored or leaked trial, nor one older than reuse.days; 0 never reuses", async () => {
    const where = project({ a: {}, b: {} }, { reuseDays: 3 });
    const at = new Date("2026-11-10T12:00:00Z");
    await lab(where, ["run", "--yes"], {
      runner: scripted({ a: [{ setupError: "setup broke" }] }).runner,
      now: () => at,
    });
    const later = scripted({});
    await lab(where, ["run", "--yes"], {
      runner: later.runner,
      now: () => new Date("2026-11-12T12:00:00Z"),
    });
    expect(later.seen.map((s) => s.name)).toEqual(["a"]);
    const past = scripted({});
    await lab(where, ["run", "--yes"], {
      runner: past.runner,
      now: () => new Date("2026-11-20T12:00:00Z"),
    });
    expect(past.seen.map((s) => s.name).sort()).toEqual(["a", "b"]);
    writeConfig(where.evals, { reuse: { days: 0 } });
    const never = scripted({});
    await lab(where, ["run", "--yes"], {
      runner: never.runner,
      now: () => new Date("2026-11-20T12:00:01Z"),
    });
    expect(never.calls).toHaveLength(2);
  });

  test("a trial whose workflow threw runs again, its version unbumped", async () => {
    const where = project({ a: {}, b: {} });
    await lab(where, ["run", "--yes"], {
      runner: scripted({ a: [{ workflowError: "it crashed" }] }).runner,
    });
    const fixed = scripted({});
    const { code } = await lab(where, ["run", "--yes"], { runner: fixed.runner });
    expect(code).toBe(0);
    expect(fixed.seen.map((s) => s.name)).toEqual(["a"]);
  });
});

describe("the person's labels", () => {
  const runIdOf = (where: { home: string }, run: number, name: string, trial = 1) =>
    readTrials(storeOf(where), nthRun(storeOf(where), run)).find(
      (t) => t.record.case === name && t.record.trial === trial,
    )!.record.trialId!;

  test("labels give agreement for good and needs-work apart, with each disagreement", async () => {
    const where = project({ a: {}, b: {}, c: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({ c: [fail] }).runner });
    expect((await lab(where, ["label", runIdOf(where, 1, "a"), "--good"])).out).toBe(
      "labeled a trial 1 good",
    );
    // The lab passed b; the person says it needs work. The lab failed c; the person agrees.
    await lab(where, ["label", runIdOf(where, 1, "b"), "--needs-work", "the date is wrong"]);
    await lab(where, ["label", runIdOf(where, 1, "c"), "--needs-work", "no reply"]);
    const { out } = await lab(where, ["report"]);
    expect(out).toContain("labels: 3 trials · good 1, passed 1 · needs-work 2, failed 1");
    expect(out).toContain("  expect: good 1, passed 1 · needs-work 2, failed 1");
    expect(out).toContain(
      "  disagrees: b trial 1 labeled needs-work: the date is wrong; the lab: passed",
    );
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.labels).toMatchObject({
      good: { labeled: 1, agreed: 1 },
      needsWork: { labeled: 2, agreed: 1 },
      notCompared: 0,
    });
    const shown = await lab(where, ["report", "--case", "b"]);
    expect(shown.out).toContain("labeled needs-work: the date is wrong");
  });

  test("a label survives reuse, follows a score that grades again, and a newer one or --clear replaces it", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const id = runIdOf(where, 1, "a");
    await lab(where, ["label", id, "--needs-work", "wrong"]);
    // Reused: the copy is the same workflow run, so it keeps the label.
    const reused = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(reused.out).toContain("labels: 1 trial · needs-work 1, failed 0");
    // The key is fixed to fail it: score grades again, and the lab now agrees.
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: false\n"));
    const scored = await lab(where, ["score", "--yes"], { runner: scripted({}).runner });
    expect(scored.out).toContain("labels: 1 trial · needs-work 1, failed 1");
    await lab(where, ["label", id, "--good"]);
    expect((await lab(where, ["report"])).out).toContain("labels: 1 trial · good 1, passed 0");
    expect((await lab(where, ["label", id, "--clear"])).out).toBe("cleared the label of a trial 1");
    expect((await lab(where, ["report"])).out).not.toContain("labels:");
    expect((await lab(where, ["label", id, "--clear"])).out).toBe(`${id} had no label`);
  });

  test("capture of a trial labels it; labels go to the records folder and come back", async () => {
    const where = project({ a: {} });
    writeConfig(where.evals, { datasets: { ds: { records: "records" } } });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const id = runIdOf(where, 1, "a");
    await lab(where, ["case", "capture", id, "--needs-work", "too long"]);
    // Each label is a file of its own in the records: two branches that label never conflict.
    const dir = join(recordsIn(join(where.evals, "records"), where.root), "labels/ds");
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    const label = readFileSync(join(dir, files[0]!), "utf8");
    expect(JSON.parse(label).note).toBe("too long");
    expect(label).toContain('\n  "');
    // Another machine with the committed records sees the label.
    git(where.root, "add", "-A");
    git(where.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "labels");
    const clone = join(where.top, "clone");
    git(where.top, "clone", "-q", where.root, clone);
    const elsewhere = { ...where, root: clone, home: join(where.top, "home2") };
    mkdirSync(elsewhere.home);
    expect((await lab(elsewhere, ["report"])).out).toContain("labels: 1 trial · needs-work 1");
  });

  test("label refuses an unknown trial and a missing or doubled mark", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const id = runIdOf(where, 1, "a");
    expect((await lab(where, ["label", "nope", "--good"])).err).toContain("no trial nope in");
    const none = await lab(where, ["label", id]);
    expect(none.code).toBe(2);
    expect(none.err).toBe('awf-lab: label needs --good, --needs-work "{note}" or --clear');
    const both = await lab(where, ["label", id, "--good", "--clear"]);
    expect(both.code).toBe(2);
    expect(both.err).toContain("label takes one of --good");
    const run = nthRun(storeOf(where), 1);
    const lab4 = await lab(where, ["label", run.slice(-4), "--good"]);
    expect(lab4.code).toBe(2);
    expect(lab4.err).toBe(
      `awf-lab: ${run.slice(-4)} is a run's id: label takes a trial's id, which report --case {case} lists`,
    );
    expect((await lab(where, ["case", "capture", run, "--good"])).err).toContain(
      `${run} is a run's id: case capture takes a trial's id`,
    );
    const trialAsRun = await lab(where, ["report", id]);
    expect(trialAsRun.code).toBe(2);
    expect(trialAsRun.err).toBe(
      `awf-lab: ${id} is a trial's id: report takes a run from awf-lab runs; label and capture take trial ids`,
    );
  });
});

describe("tags and rates in the report", () => {
  const tagged = (tags: string, expect = "ok: true") =>
    keyMd(`expect:\n  ${expect}\ntags: [${tags}]\n`);

  test("tags group the report and --tags picks cases on run and score; editing tags grades nothing", async () => {
    const where = project({
      a: { key: tagged("forms, school") },
      b: { key: tagged("school") },
      c: { key: tagged("newsletter") },
    });
    const first = await lab(where, ["run", "--yes", "--trials", "2"], {
      runner: scripted({ b: [fail, fail] }).runner,
    });
    expect(first.out).toContain("by tag:");
    expect(first.out).toMatch(/\n {2}forms\s+1\/1 passed\n/);
    expect(first.out).toMatch(/\n {2}school\s+1\/2 passed · failing: b\n/);
    expect(first.out).toContain("rate: 2/3 cases passed, 95% ");
    expect(first.out).toContain("pass^2 2/3 · pass@2 2/3");
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.tags).toContainEqual({ tag: "school", cases: 2, passed: 1, failing: ["b"] });
    expect(json.rates).toMatchObject({ cases: 3, passed: 2, k: 2, passAll: 2, passAny: 2 });

    const picked = scripted({});
    await lab(where, ["run", "--yes", "--fresh", "--tags", "forms,newsletter"], {
      runner: picked.runner,
    });
    expect(picked.seen.map((s) => s.name).sort()).toEqual(["a", "c"]);

    writeFileSync(join(where.ds, "cases/a/key.md"), tagged("forms, school, trips"));
    const scored = await lab(where, ["score", "--yes"], { runner: scripted({}).runner });
    expect(scored.out).toMatch(/nothing to grade: every grade in run \S+ is current/);
  });

  test("columns give each one's rates and its paired difference from the reference", async () => {
    const where = project({ a: {}, b: {}, c: {} }, { params: MODEL });
    const fake = scripted({}, undefined, {}, { "model=b": { a: [fail], b: [fail], c: [fail] } });
    const { out } = await lab(where, ["run", "--yes", "--vary", "model=a,b", "--trials", "2"], {
      runner: fake.runner,
    });
    expect(out).toContain(
      "difference from model=a: −100 points on 3 cases, 95% CI −100 to −100: no difference shown",
    );
    expect(out).toContain("rates, model=a: 3/3 cases passed");
    expect(out).toContain("rates, model=b: 0/3 cases passed");
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.columns[0].difference).toMatchObject({ cases: 3, mean: -1, shown: false });
  });
});

describe("compare: a verdict per column, from grading.ts", () => {
  test("the dataset's compare judges each column against the reference; run still runs every trial", async () => {
    const where = project({ a: {}, b: {} }, { params: MODEL });
    // As defineComparison makes it; it sees the reference's and the column's trials.
    writeCode(
      where.ds,
      `export const compare = {
  kind: "awf.lab-comparison/0",
  compare: ({ reference, column, planned }) => ({
    decision: column.filter((t) => t.passed).length > reference.filter((t) => t.passed).length ? "better" : "worse",
    stop: true,
    reason: reference.length + " and " + column.length + " trials of " + planned + " cases",
    metrics: [],
  }),
};
`,
    );
    const fake = scripted({ a: [fail, fail] }, undefined, {}, { "model=b": {} });
    const { out } = await lab(where, ["run", "--yes", "--trials", "2", "--vary", "model=a,b"], {
      runner: fake.runner,
    });
    expect(fake.calls).toHaveLength(8);
    expect(out).toContain("compare, model=b: better · 4 and 4 trials of 2 cases");
    expect(out).not.toContain("No compare in grading.ts");
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.columns[0].compare).toMatchObject({ decision: "better" });
  });

  test("a compare that is not a comparison is refused before any trial", async () => {
    const where = project({ a: {} }, { params: MODEL });
    writeCode(where.ds, "export const compare = 7;\n");
    const fake = scripted({});
    const { code, err } = await lab(where, ["run", "--yes", "--vary", "model=a,b"], {
      runner: fake.runner,
    });
    expect(code).toBe(2);
    expect(err).toContain("compare is not a comparison");
    expect(fake.calls).toHaveLength(0);
  });
});

describe("run --dry-run, --budget and --json; report --md", () => {
  test("--dry-run prints the plan and runs nothing", async () => {
    const where = project({ a: {}, b: {} }, { params: MODEL });
    const fake = scripted({});
    const { code, out } = await lab(where, ["run", "--dry-run", "--vary", "model=a,b"], {
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(fake.calls).toHaveLength(0);
    expect(out).toContain("ds · 2 cases · 1 trial each");
    expect(out).toContain("vary: model=a,b · 2 columns");
    expect(out).toContain(
      "no estimate for model=a: no earlier trials under it\nno estimate for model=b: no earlier trials under it",
    );
    expect(existsSync(join(where.home, ".awf/lab"))).toBe(false);
  });

  test("--budget stops starting trials once their estimates reach it: exit 3, the rest not run", async () => {
    const where = project({ a: {}, b: {}, c: {} });
    const fake = scripted({});
    // Each scripted trial is estimated at $0.001: two reach $0.0015.
    const { code, out, err } = await lab(where, ["run", "--yes", "--budget", "0.0015"], {
      runner: fake.runner,
    });
    expect(err).toContain("stops starting trials once their estimates reach $0.00");
    expect(fake.calls).toHaveLength(2);
    expect(code).toBe(3);
    expect(out).toContain("stopped at --budget: 1 trial not run");
    expect(out).toContain("exit 3: stopped at --budget; run again to go on");

    // The report's JSON says what its text does: the stop, the code, the sums and the trials.
    const report = await lab(where, ["report", "--json"]);
    expect(report.code).toBe(3);
    const json = JSON.parse(report.out);
    expect(json.stop).toEqual({ why: "budget", notRun: 1 });
    expect(json.code).toMatchObject({
      path: where.root,
      branch: "main",
      dirty: false,
      version: "1.0.0",
    });
    expect(json.sums).toMatchObject({
      estimate: 0.002,
      reusedEstimate: 0,
      gradingEstimate: 0,
      unpriced: false,
    });
    expect(json.sums.msMedian).toBe(5);
    expect(json.sums.estimateMedian).toBe(0.001);
    const ids = readTrials(storeOf(where), nthRun(storeOf(where), 1)).map((t) => t.record.trialId);
    expect(json.cases.map((c: { trialIds: string[] }) => c.trialIds)).toEqual([
      [ids[0]],
      [ids[1]],
      [],
    ]);

    // runs counts the trials that ran, and calls the case its report does.
    const listed = (await lab(where, ["runs"])).out;
    expect(listed).toMatch(
      /ds {2}3 cases, 2 trials {2}stopped at --budget {2}passed 2 · unclear 1$/m,
    );
    const runsJson = JSON.parse((await lab(where, ["runs", "--json"])).out);
    expect(runsJson.runs[0]).toMatchObject({
      trials: 2,
      state: "finished",
      stopped: "budget",
      verdicts: { passed: 2, unclear: 1 },
    });
  });

  test("a --vary plan estimates each column from the trials under its own parameters", async () => {
    const where = project({ a: {}, b: {} }, { params: MODEL });
    await lab(where, ["run", "--yes", "--param", "model=a"], { runner: scripted({}).runner });
    const plan = await lab(where, ["run", "--dry-run", "--fresh", "--vary", "model=a,b"]);
    expect(plan.out).toContain(
      "from earlier trials: about 0.0s, est. $0.0020, for model=a alone\nno estimate for model=b: no earlier trials under it",
    );
    const json = JSON.parse(
      (await lab(where, ["run", "--dry-run", "--json", "--fresh", "--vary", "model=a,b"])).out,
    );
    expect(json.estimate.usd).toBeCloseTo(0.002, 6);
    expect(json.unestimated).toEqual(["model=b"]);
    // Once both have run, each column is priced by its own.
    await lab(where, ["run", "--yes", "--param", "model=b"], { runner: scripted({}).runner });
    const both = await lab(where, ["run", "--dry-run", "--fresh", "--vary", "model=a,b"]);
    expect(both.out).toContain("from earlier trials: about 0.0s, est. $0.0040");
    expect(both.out).not.toContain("no estimate");
    // The plan names the parameters the report will, and says when every trial is reused.
    const reused = await lab(where, ["run", "--dry-run", "--param", "model=a"]);
    expect(reused.out).toContain("params: model=a\n");
    expect(reused.out).toContain("every trial reused: nothing to run");
    expect(reused.out).not.toContain("about 0.0s");
    const reusedJson = JSON.parse(
      (await lab(where, ["run", "--dry-run", "--json", "--param", "model=a"])).out,
    );
    expect(reusedJson).toMatchObject({
      trials: 0,
      reused: 2,
      nothing: "every trial reused: nothing to run",
    });
  });

  test("nothing to run under --json is an empty plan; refusals go to stderr", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const text = await lab(where, ["run", "--failed", "--dry-run"]);
    expect(text.code).toBe(0);
    expect(text.out).toBe("nothing to run: no case's newest verdict is failed, flaky or unclear");
    const json = await lab(where, ["run", "--failed", "--dry-run", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toEqual({
      kind: "awf.lab-plan/1",
      command: "run",
      dataset: "ds",
      cases: [],
      columns: 1,
      trials: 0,
      nothing: "nothing to run: no case's newest verdict is failed, flaky or unclear",
      concurrency: 1,
    });
    // score with every grade current says so, and prints no report.
    const scored = await lab(where, ["score", "--yes", "--json"]);
    expect(scored.code).toBe(0);
    expect(JSON.parse(scored.out)).toMatchObject({
      kind: "awf.lab-plan/1",
      command: "score",
      trials: 0,
      nothing: "every grade is current",
    });
  });

  test("run --json prints the report's JSON; report --md a table to paste", async () => {
    const where = project({ a: {}, b: {} }, { params: MODEL });
    const ran = await lab(where, ["run", "--yes", "--json", "--vary", "model=a,b"], {
      runner: scripted({}, undefined, {}, { "model=b": { b: [fail] } }).runner,
    });
    const json = JSON.parse(ran.out);
    expect(json).toMatchObject({ kind: "awf.lab-report/1", exit: 0 });
    expect(json.columns[0].label).toBe("model=b");
    const md = (await lab(where, ["report", "--md"])).out;
    expect(md).toContain("| case | model=a | model=b |");
    expect(md).toContain("| b | passed 1/1 | failed 0/1 |");
    expect(md).toContain("- **model=b**: 1/2 cases passed");
    expect(md).toContain("; per trial, median 0.0s, est. $0.0010");
    expect(md).toContain("- **all trials**: est. $0.0040");
    expect((await lab(where, ["runs"])).out).toMatch(
      /ds {2}2 cases, 4 trials in 2 columns {2}finished {2}passed 2$/m,
    );
  });
});

describe("reuse, history, and which run is newest", () => {
  test("--failed runs its cases fresh: the trials that failed are never its answer", async () => {
    const where = project({ a: {}, b: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({ a: [fail] }).runner });
    const again = scripted({});
    const { code } = await lab(where, ["run", "--yes", "--failed"], { runner: again.runner });
    expect(again.seen.map((t) => t.name)).toEqual(["a"]);
    expect(code).toBe(0);
  });

  test("a run that only reused trials adds nothing to history", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    for (let i = 0; i < 3; i++) await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const json = JSON.parse((await lab(where, ["report", "--json"])).out);
    expect(json.reused).toBe(1);
    expect(json.cases[0].history).toEqual(["passed"]);
  });

  test("an --against checkout of the same version is refused, a patch included; its own version is read there", async () => {
    const where = project({ a: {} });
    const other = join(where.top, "other");
    git(where.top, "clone", "-q", where.root, other);
    mkdirSync(join(other, "node_modules", "agentswf"), { recursive: true });
    const fake = scripted({});
    const same = await lab(where, ["run", "--yes", "--against", other], { runner: fake.runner });
    expect(same.code).toBe(2);
    expect(same.err).toContain(
      `--against ${other}: both columns are version 1.0, so they would share each other's kept trials: bump it in the one you changed`,
    );
    setVersion(other, "1.0.3");
    expect(
      (await lab(where, ["run", "--yes", "--against", other], { runner: fake.runner })).code,
    ).toBe(2);
    expect(fake.calls).toHaveLength(0);
    // A function, called once in that checkout.
    const file = join(other, "evals/ds/target.ts");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /"version":"[^"]*"/,
        `"version":"1.0.0", version: () => require("node:fs").readFileSync(${JSON.stringify(join(other, "VERSION"))}, "utf8").trim()`,
      ),
    );
    writeFileSync(join(other, "VERSION"), "1.1.0-faster\n");
    const ran = await lab(where, ["run", "--yes", "--against", other], { runner: fake.runner });
    expect(ran.code).toBe(0);
    expect(ran.err).toMatch(
      /against 1: \S+other, branch main, commit \w+, with uncommitted changes · version 1\.1\.0-faster/,
    );
    const record = readRunRecord(storeOf(where), nthRun(storeOf(where), 1))!;
    expect(record.folders.map((f) => f.version)).toEqual(["1.0.0", "1.1.0-faster"]);
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => [t.record.column, t.record.version])).toEqual([
      [0, "1.0.0"],
      [1, "1.1.0-faster"],
    ]);
  });

  test("--vary columns share a version, and are never refused for it", async () => {
    const where = project({ a: {} }, { params: MODEL });
    const fake = scripted({});
    const { code } = await lab(where, ["run", "--yes", "--vary", "model=a,b"], {
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(fake.calls).toHaveLength(2);
  });

  test("a path added to ignore runs nothing again: only the version decides", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    mkdirSync(join(where.root, "old"));
    writeConfig(where.evals, { ignore: ["old"] });
    const again = scripted({});
    await lab(where, ["run", "--yes"], { runner: again.runner });
    expect(again.seen.map((t) => t.name)).toEqual([]);
  });

  test("a reused trial is a pointer: its grades stay one list where it ran", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const second = nthRun(storeOf(where), 2);
    const slot = join(storeOf(where), "runs", second, "trials/a/0-1");
    expect(readdirSync(slot)).toEqual(["reused.json"]);
    writeFileSync(join(where.ds, "cases/a/key.md"), keyMd("expect:\n  ok: false\n"));
    await lab(where, ["score", "--yes", second.slice(-4)], { runner: scripted({}).runner });
    const first = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!;
    expect(first.scores).toHaveLength(2);
  });

  test("the plan prices grading reused trials again, and --budget covers it", async () => {
    const where = project(
      { a: keyWith("expect:\n  ok: true\n") },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed", 0.25));
    await lab(where, ["run", "--yes", "--trials", "2"], { runner: fake.runner });
    graderWorkflow(where, "judge", "1.1.0");
    const again = scripted({}, judged("passed", 0.25));
    const { code, err, out } = await lab(
      where,
      ["run", "--yes", "--trials", "2", "--budget", "0.2"],
      {
        runner: again.runner,
      },
    );
    expect(err).toContain("grades 2 reused trials again, a key or grader changed: est. $0.50");
    expect(again.graded).toHaveLength(1);
    expect(code).toBe(3);
    expect(out).toContain("stopped at --budget");
  });

  test("report with no run named shows your checkout's newest, not another worktree's", async () => {
    const where = project({ a: {} });
    const tree = join(where.top, "tree");
    git(where.root, "worktree", "add", "-q", tree);
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    await lab({ ...where, root: tree }, ["run", "--yes", "--fresh"], {
      runner: scripted({}).runner,
    });
    const mine = (await lab(where, ["report"])).out;
    expect(mine).toContain(`run ${nthRun(storeOf(where), 1)}`);
  });

  test("never a leaked or stopped trial is reused", async () => {
    const where = project({ a: {}, b: {} });
    await lab(where, ["run", "--yes"], {
      runner: scripted({
        a: [{ stop: "out of turns" }],
        b: [{ facts: { ok: true, leak: MARKER } }],
      }).runner,
    });
    const again = scripted({});
    await lab(where, ["run", "--yes"], { runner: again.runner });
    expect(again.seen.map((t) => t.name).sort()).toEqual(["a", "b"]);
  });

  test("run ids stay in the order runs were made, a second apart when they share one", async () => {
    const where = project({ a: {} });
    const at = () => new Date("2026-11-18T10:00:00.500Z");
    for (let i = 0; i < 3; i++) {
      await lab(where, ["run", "--yes", "--fresh"], { runner: scripted({}).runner, now: at });
    }
    const ids = runIds(storeOf(where));
    expect(ids.map((id) => id.slice(0, 15))).toEqual([
      "20261118-100000",
      "20261118-100001",
      "20261118-100002",
    ]);
  });
});

describe('the lab\'s box: sandbox: { by: "lab" }', () => {
  test("the trial's awf runs --in srt, reading the code and the case, writing its own folders, hiding keys", async () => {
    const where = project({ a: {} }, { sandbox: { by: "lab" } });
    const fake = scripted({});
    let spec: Record<string, unknown> | undefined;
    const runner: typeof fake.runner = (request) => {
      spec = JSON.parse(readFileSync(request.in!, "utf8"));
      return fake.runner(request);
    };
    const { code, out } = await lab(where, ["run", "--yes"], { runner });
    expect(code).toBe(0);
    const [request] = fake.calls;
    const parent = join(request!.cwd, "..");
    expect(request!.env?.HOME).toBeUndefined();
    expect(request!.env?.[TRIAL_ENV.trial]).toBe(join(parent, "trial", "trial.jsonl"));
    expect(request!.runRoot).toBe(join(parent, "runs"));
    expect(spec).toMatchObject({
      srt: {},
      read: [where.root, join(parent, "case")],
      write: [".", join(parent, "trial")],
      webSearch: false,
    });
    expect(spec!.hide).toEqual(
      expect.arrayContaining([join(where.root, ".git"), join(where.ds, "cases/a/key.md")]),
    );
    const trial = readTrials(storeOf(where), nthRun(storeOf(where), 1))[0]!;
    expect(trial.record.sandbox).toEqual({
      by: "lab",
      provider: "srt",
      network: { agents: [], code: [], webSearch: false, sockets: [] },
    });
    expect(trial.record.reach?.sandboxes[0]).toMatchObject({ key: "lab", provider: "srt" });
    expect(out).toContain("passed 1");
  });
});

describe("holdouts: cases set aside for a final check", () => {
  test("run, --failed and history leave held-out cases out; run --holdout runs them alone", async () => {
    const where = project({ a: {}, b: {}, kept: {} }, { holdout: ["kept"] });
    const plain = scripted({});
    await lab(where, ["run", "--yes"], { runner: plain.runner });
    expect(plain.seen.map((s) => s.name).sort()).toEqual(["a", "b"]);
    const named = await lab(where, ["run", "--yes", "--cases", "kept"], { runner: plain.runner });
    expect(named.code).toBe(2);
    expect(named.err).toContain("no case kept");
    const held = scripted({});
    const final = await lab(where, ["run", "--yes", "--holdout"], { runner: held.runner });
    expect(held.seen.map((s) => s.name)).toEqual(["kept"]);
    expect(final.code).toBe(0);
    // The held-out run reports and scores with its own case.
    expect((await lab(where, ["report"])).out).toContain("ds · 1 case");
    const none = project({ a: {} });
    expect(
      (await lab(none, ["run", "--yes", "--holdout"], { runner: plain.runner })).err,
    ).toContain("ds holds out no case: a key sets holdout: true");
  });
});

describe("the loop: a proposer's copy kept only when better", () => {
  const COMPARE = `export const compare = {
  kind: "awf.lab-comparison/0",
  version: "1.0.0",
  compare: ({ reference, column, planned }) => {
    const r = reference.filter((t) => t.passed).length;
    const c = column.filter((t) => t.passed).length;
    const cases = new Set(column.map((t) => t.case)).size;
    const decision = c > r ? "better" : c < r ? "worse" : "tie";
    return { decision, stop: decision === "worse" || cases >= planned, reason: c + " against " + r + " passed of " + cases + " cases", metrics: [] };
  },
};
`;

  /** Loop `l`'s entry, over the one every test starts from, and the config's other fields. */
  const writeLoop = (where: ReturnType<typeof project>, entry: object = {}, config: object = {}) =>
    writeConfig(where.evals, {
      ignore: ["old-keys"],
      ...config,
      loops: {
        l: { dataset: "ds", brief: "./ds/brief.md", edit: { allow: ["**"] }, ...entry },
      },
    });

  /**
   * A project whose workflow.ts says how good it is: the higher its `quality`, the more pass. Its
   * config's loop `l` tunes on `ds`, editing anything, unless `entry` says otherwise.
   */
  function loopProject(
    quality: number,
    dataset: DatasetSpec = {},
    compare = COMPARE,
    entry: object = {},
  ) {
    const where = project(
      { a: {}, b: {}, c: {}, h: {} },
      { sandbox: { by: "lab" }, holdout: ["h"], ...dataset },
    );
    writeFileSync(join(where.root, "workflow.ts"), `export const quality = ${quality};\n`);
    writeCode(where.ds, compare);
    mkdirSync(join(where.root, "old-keys"));
    writeFileSync(join(where.root, "old-keys", "key.json"), "{}\n");
    writeFileSync(join(where.ds, "brief.md"), "Make it pass more cases.\n");
    writeLoop(where, entry);
    writeFileSync(join(where.root, ".gitignore"), "node_modules/\n");
    mkdirSync(join(where.root, "node_modules", "agentswf"), { recursive: true });
    git(where.root, "add", "-A");
    git(where.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "workflow");
    return { where };
  }

  /** The newest loop `l`'s folder in a store's or a records folder's `loops/`. */
  const newestIn = (folder: string) => {
    const ids = readdirSync(join(folder, "loops"))
      .filter((id) => id.startsWith("l-"))
      .sort();
    return join(folder, "loops", ids.at(-1)!);
  };
  const loopDirOf = (where: ReturnType<typeof project>) => newestIn(storeOf(where));

  const qualityOf = (root: string) =>
    Number(/quality = (\d+)/.exec(readFileSync(join(root, "workflow.ts"), "utf8"))![1]);

  /**
   * Trials pass by the quality of the code they run in; the proposer writes the qualities given,
   * one a try, and remembers what it was shown.
   */
  function loopRunner(
    proposals: (
      | number
      | "evals"
      | "copy"
      | "fail"
      | "lost"
      | "vendored"
      // Files written into the copy, by their path in it.
      | { files: Record<string, string> }
    )[],
    grader?: GraderPlay,
  ) {
    const shown: string[] = [];
    const ran: { root: string; name: string }[] = [];
    let n = 0;
    const plays = (root: string) => {
      const q = qualityOf(root);
      // The quality each case needs to pass: the held-out one as much as the hardest.
      const needs: Record<string, number> = { a: 1, b: 2, c: 3, h: 3 };
      return Object.fromEntries(
        Object.entries(needs).map(([name, at]) => [name, [q >= at ? pass : fail]]),
      );
    };
    const runner: Runner = async (request) => {
      const env = request.env ?? {};
      if (request.workflow === PROPOSER) {
        const proposal = proposals[n++] ?? "fail";
        const bundle = join(request.cwd, "bundle");
        shown.push(
          readdirSync(bundle)
            .map((f) => readFileSync(join(bundle, f), "utf8"))
            .join("\n"),
        );
        const code = join(request.cwd, "code");
        if (typeof proposal === "object") {
          for (const [path, text] of Object.entries(proposal.files)) {
            mkdirSync(join(code, path, ".."), { recursive: true });
            writeFileSync(join(code, path), text);
          }
        } else if (proposal === "evals")
          writeFileSync(join(code, "evals/ds/target.ts"), "// changed\n");
        else if (proposal === "copy") writeFileSync(join(code, "notes.ts"), `// ${MARKER}\n`);
        else if (proposal === "vendored") {
          // Code where git doesn't look, beside a change it does see.
          mkdirSync(join(code, "lib/node_modules/q"), { recursive: true });
          writeFileSync(join(code, "lib/node_modules/q/index.ts"), "export const q = 9;\n");
          writeFileSync(join(code, "workflow.ts"), "export const quality = 3;\n");
        } else if (proposal !== "fail") {
          writeFileSync(join(code, "workflow.ts"), `export const quality = ${proposal};\n`);
        }
        const runDir = join(request.runRoot, "loop-proposer", request.id);
        mkdirSync(runDir, { recursive: true });
        if (proposal === "lost") return { exitCode: 137, stderr: "killed", ms: 5 };
        return proposal === "fail"
          ? {
              exitCode: 1,
              stderr: "",
              ms: 5,
              record: record(request, runDir, "failed", { reason: "no answer" }),
            }
          : {
              exitCode: 0,
              stderr: "",
              ms: 5,
              record: record(request, runDir, "completed", {
                value: {
                  change: `quality ${JSON.stringify(proposal)}`,
                  hypothesis: "more passes",
                  predicted: "+1 case",
                  mechanism: "the case passes",
                },
              }),
            };
      }
      const root = env[TRIAL_ENV.root];
      // A grader's run is no trial: it grades one.
      if (root === undefined) return scripted({}, grader).runner(request);
      const name = readFileSync(join(env[TRIAL_ENV.case]!, "name.txt"), "utf8");
      ran.push({ root, name });
      return scripted(plays(root), grader).runner(request);
    };
    return { runner, shown, ran };
  }

  const loop = (where: ReturnType<typeof project>, argv: string[], runner: Runner) =>
    lab(where, ["loop", ...argv], { runner });

  test("keeps a better try, drops a worse one, and compares each with the last kept; never shows a holdout", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([2, 1, 3]);
    const first = await loop(where, ["run", "l", "--budget", "5", "--tries", "3"], fake.runner);
    expect(first.err).toContain("try 1: kept");
    expect(first.err).toContain("try 2: discarded: worse");
    expect(first.err).toContain("try 3: kept");
    expect(first.code).toBe(0);
    const dir = loopDirOf(where);
    const tries = readdirSync(join(dir, "tries"))
      .sort()
      .map((n) => JSON.parse(readFileSync(join(dir, "tries", n, "try.json"), "utf8")));
    expect(tries.map((t) => [t.n, t.parent, t.outcome])).toEqual([
      [1, 0, "kept"],
      [2, 1, "discarded"],
      [3, 1, "kept"],
    ]);
    expect(tries[0].changed).toEqual(["workflow.ts"]);
    // The held-out case is never run by a try, nor in what the proposer reads.
    expect(fake.ran.filter((r) => r.name === "h")).toEqual([]);
    for (const text of fake.shown) expect(text).not.toContain('"h"');
    // The copies hold no case, nor what ignore names.
    expect(existsSync(join(dir, "start", "evals/ds/cases"))).toBe(false);
    expect(existsSync(join(dir, "start", "old-keys"))).toBe(false);
    expect(existsSync(join(dir, "start", "workflow.ts"))).toBe(true);
    const patch = await loop(where, ["patch", "l"], fake.runner);
    expect(patch.out).toContain("+export const quality = 3;");
    const final = await loop(where, ["final", "l", "--budget", "5"], fake.runner);
    expect(final.out).toContain(
      "final check 1: try 3 against the start on 1 held-out cases: better",
    );
    expect(fake.ran.filter((r) => r.name === "h")).toHaveLength(2);
  }, 30_000);

  test("a start that leaves too few cases to win stops before the first try, 3, with no proposer", async () => {
    const withRoom = (needed: number) =>
      COMPARE.replace(
        "compare: ({",
        `room: ({ reference }) => {
    const cases = new Set(reference.map((t) => t.case));
    const canWin = [...cases].filter((c) => reference.some((t) => t.case === c && !t.passed)).length;
    return { canWin, needed: ${needed}, what: canWin + " of " + cases.size + " cases left" };
  },
  compare: ({`,
      );
    // Quality 3 passes every tuning case: none left to win.
    const full = loopProject(3, {}, withRoom(1));
    const stopped = loopRunner([3]);
    const ran = await loop(full.where, ["run", "l", "--budget", "5"], stopped.runner);
    expect(ran.code).toBe(3);
    expect(ran.out + ran.err).toContain("no try could be kept on these cases: 0 of 3 cases left");
    expect(stopped.shown).toHaveLength(0);
    // Quality 1 fails two of three: room enough for a try to be kept.
    const room = loopProject(1, {}, withRoom(1));
    const kept = await loop(
      room.where,
      ["run", "l", "--budget", "5", "--tries", "1"],
      loopRunner([3]).runner,
    );
    expect(kept.err).toContain("try 1: kept");
  }, 20_000);

  test("under concurrency the comparison still decides each try, from the cases both ran", async () => {
    const { where } = loopProject(1, { concurrency: 2 });
    const fake = loopRunner([2, 1, 3]);
    const { code, err } = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "3"],
      fake.runner,
    );
    expect(code).toBe(0);
    expect(err).toContain("try 1: kept");
    expect(err).toContain("try 2: discarded: worse");
    expect(err).toContain("try 3: kept");
  }, 20_000);

  test("a final check runs under the loop's own parameters and trials, and takes no --param", async () => {
    const { where } = loopProject(1, { params: '{ m: "0" }' }, COMPARE, {
      params: { m: "x" },
      trials: 2,
    });
    const fake = loopRunner([3]);
    const args = ["run", "l", "--budget", "5", "--tries", "1"];
    expect((await loop(where, args, fake.runner)).err).toContain("try 1: kept");
    const final = await loop(where, ["final", "l", "--budget", "5"], fake.runner);
    expect(final.code).toBe(0);
    const store = storeOf(where);
    const newest = runIds(store).at(-1)!;
    const run = JSON.parse(readFileSync(join(store, "runs", newest, "run.json"), "utf8"));
    expect(run.columns.map((c: { params: unknown }) => c.params)).toEqual([{ m: "x" }, { m: "x" }]);
    expect(run.asked.every((a: { trials: number }) => a.trials === 2)).toBe(true);
    const given = await loop(where, ["final", "l", "--budget", "5", "--param", "m=y"], fake.runner);
    expect(given.code).toBe(2);
    expect(given.err).toContain(
      "--param is not an option of loop final: a loop's params is its entry's",
    );
  }, 20_000);

  test("the entry's values reach every trial and the proposer, and a resume goes on under them", async () => {
    const { where } = loopProject(1, { params: '{ m: "0" }' }, COMPARE, {
      cases: ["a", "b"],
      trials: 2,
      params: { m: "x" },
      proposer: "claude/claude-haiku-5-5",
      spread: false,
    });
    const fake = loopRunner([2, 3]);
    const proposers: string[] = [];
    const runner: Runner = async (request) => {
      if (request.workflow === PROPOSER) proposers.push(request.argv.join(" "));
      return fake.runner(request);
    };
    const first = await loop(where, ["run", "l", "--budget", "5"], runner);
    expect(first.err).toContain("try 1: kept");
    const recorded = JSON.parse(readFileSync(join(loopDirOf(where), "loop.json"), "utf8"));
    expect(recorded).toMatchObject({
      dataset: "ds",
      edit: { allow: ["**"], deny: [] },
      proposer: "claude/claude-haiku-5-5",
      trials: 2,
      params: ["m=x"],
      cases: ["a", "b"],
      spread: false,
    });
    expect(recorded.brief).toMatch(/^sha256:/);
    expect(readFileSync(join(loopDirOf(where), "brief.md"), "utf8")).toBe(
      "Make it pass more cases.\n",
    );
    const resumed = await loop(where, ["run", "l", "--budget", "5"], runner);
    expect(resumed.code).toBe(0);
    expect(resumed.err).toMatch(/loop l-\d{8}-\d{6} goes on\n/);
    expect(resumed.err).toContain("try 2: ");
    expect(proposers).toEqual([
      "--runtime claude/claude-haiku-5-5",
      "--runtime claude/claude-haiku-5-5",
    ]);
    // The proposer is shown what it may edit.
    const rules = JSON.parse(
      readFileSync(join(loopDirOf(where), "tries/2/bundle/rules.json"), "utf8"),
    );
    expect(rules.edit).toEqual({
      root: "",
      allow: ["**"],
      deny: [],
      alwaysDenied: [
        "evals/",
        "node_modules",
        "files git ignores",
        "a key's text copied into code",
      ],
    });
    const store = storeOf(where);
    const newest = runIds(store).at(-1)!;
    const run = JSON.parse(readFileSync(join(store, "runs", newest, "run.json"), "utf8"));
    expect(run.columns.map((c: { params: unknown }) => c.params)).toEqual([{ m: "x" }, { m: "x" }]);
    expect(run.asked.map((a: { case: string }) => a.case).sort()).toEqual(["a", "b"]);
    expect(run.asked.every((a: { trials: number }) => a.trials === 2)).toBe(true);
    const trials = readTrials(store, newest);
    expect(trials.every((t) => JSON.stringify(t.record.params) === '{"m":"x"}')).toBe(true);
  }, 20_000);

  test("the entry's tags pick the tuning cases; a name or tag that picks none is refused", async () => {
    const { where } = loopProject(1, {}, COMPARE, { tags: ["hard"], spread: false });
    const tagged = (name: string) =>
      writeFileSync(
        join(where.ds, "cases", name, "key.md"),
        readFileSync(join(where.ds, "cases", name, "key.md"), "utf8").replace(
          /^---\n/,
          "---\ntags: [hard]\n",
        ),
      );
    const none = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(none.code).toBe(2);
    expect(none.err).toContain("loop l's tags: no tuning case of ds has hard");
    tagged("b");
    tagged("c");
    const fake = loopRunner([3]);
    const ran = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(ran.code).toBe(0);
    expect(new Set(fake.ran.map((r) => r.name))).toEqual(new Set(["b", "c"]));
    expect(
      JSON.parse(readFileSync(join(loopDirOf(where), "loop.json"), "utf8")).tuning.sort(),
    ).toEqual(["b", "c"]);
  });

  test("a resume is refused an entry that changed, each field named; --new starts again from it and keeps the old", async () => {
    const { where } = loopProject(1, { params: '{ m: "0", n: "0" }' }, COMPARE, {
      cases: ["a", "b"],
      params: { m: "x" },
      spread: false,
    });
    const fake = loopRunner([2, 3]);
    const base = { cases: ["a", "b"], params: { m: "x" }, spread: false };
    const first = await lab(where, ["loop", "run", "l", "--budget", "5"], {
      runner: fake.runner,
      now: ticking(),
    });
    expect(first.err).toContain("try 1: kept");
    const old = loopDirOf(where);
    const oldId = old.split("/").at(-1)!;
    const refused = async (entry: object) => {
      writeLoop(where, { ...base, ...entry });
      const done = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
      expect(done.code).toBe(2);
      return done.err;
    };
    expect(await refused({ cases: ["a", "b", "c"] })).toContain(
      `loop l's entry changed since ${oldId} started: cases a, b, now a, b, c: put it back to go on, or loop run l --new starts a new loop from the entry as it is now`,
    );
    expect(await refused({ trials: 3 })).toContain("trials 1, now 3");
    expect(await refused({ params: { m: "y" } })).toContain("params m=x, now m=y");
    expect(await refused({ proposer: "codex/gpt-5.5" })).toContain(
      `proposer ${DEFAULT_PROPOSER}, now codex/gpt-5.5`,
    );
    expect(await refused({ edit: { allow: ["workflow.ts"] } })).toContain(
      "edit allow **, now allow workflow.ts",
    );
    expect(await refused({ spread: true })).toContain("spread false, now true");
    mkdirSync(join(where.evals, "other", "cases"), { recursive: true });
    writeDataset(join(where.evals, "other"));
    expect(await refused({ dataset: "other" })).toContain("dataset ds, now other");
    // Two at once, each named.
    expect(await refused({ trials: 3, params: { m: "y" } })).toContain(
      "trials 1, now 3; params m=x, now m=y: put it back",
    );
    writeLoop(where, base);
    writeFileSync(join(where.ds, "brief.md"), "Make it pass every case.\n");
    const brief = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(brief.code).toBe(2);
    expect(brief.err).toContain("changed since");
    expect(brief.err).toContain("started: its brief: put it back");
    // --new: a loop of its own from the entry as it is, the old one kept and still read.
    writeLoop(where, { ...base, trials: 2 });
    const again = await lab(where, ["loop", "run", "l", "--budget", "5", "--new"], {
      runner: loopRunner([3]).runner,
      now: ticking("2026-11-28T10:00:00Z"),
    });
    expect(again.code).toBe(0);
    expect(again.err).toContain("try 1: kept");
    const fresh = loopDirOf(where);
    expect(fresh).not.toBe(old);
    expect(JSON.parse(readFileSync(join(fresh, "loop.json"), "utf8")).trials).toBe(2);
    expect(readFileSync(join(fresh, "brief.md"), "utf8")).toBe("Make it pass every case.\n");
    expect(existsSync(join(old, "tries/1/try.json"))).toBe(true);
    // patch acts on the newest; report --loop {id} reads the older.
    expect((await loop(where, ["patch", "l"], fake.runner)).out).toContain(
      "+export const quality = 3;",
    );
    const older = await lab(where, ["report", "--loop", oldId]);
    expect(older.out).toContain(`loop l · ${oldId} · ds`);
    expect(older.out).toContain("try 1 against the start: kept");
    expect((await lab(where, ["runs"])).out.split("\n")).toHaveLength(2);
    // A tuning case gone since the newest loop started is refused too.
    rmSync(join(where.ds, "cases", "b"), { recursive: true });
    const gone = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(gone.code).toBe(2);
    expect(gone.err).toContain(
      "loop l's tuning case b is no longer in ds: a loop's tuning cases are fixed",
    );
  }, 20_000);

  test("the loop's old flags are refused, each naming the entry's field; a loop no entry names is refused", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([]);
    const said = async (argv: string[]) => {
      const done = await loop(where, argv, fake.runner);
      expect(done.code).toBe(2);
      return done.err;
    };
    expect(await said(["run", "l", "--budget", "5", "--program", "brief.md"])).toContain(
      "--program is gone: a loop's brief is its entry's brief",
    );
    expect(await said(["run", "l", "--budget", "5", "--proposer", "codex/gpt-5.5"])).toContain(
      "--proposer is gone: a loop's proposer is its entry's proposer",
    );
    expect(await said(["run", "l", "--budget", "5", "--no-spread"])).toContain(
      "--no-spread is gone: spread: false in the loop's entry",
    );
    for (const [flag, value, field] of [
      ["--trials", "2", "trials"],
      ["--cases", "a", "cases"],
      ["--param", "m=x", "params"],
      ["--dataset", "ds", "dataset"],
    ]) {
      expect(await said(["run", "l", "--budget", "5", flag!, value!])).toContain(
        `${flag} is not an option of loop run: a loop's ${field} is its entry's, in loops of evals/awf-lab.config.ts or the local file`,
      );
    }
    expect(await said(["run", "zz", "--budget", "5"])).toContain(
      "no loop zz: a loop is an entry of loops in evals/awf-lab.config.ts or evals/awf-lab.local.json; known: l",
    );
    expect(await said(["final", "l", "--budget", "5"])).toContain("no loop l in");
  });

  test("a local entry adds to the config's of its name, field by field; one missing a field it needs is refused", async () => {
    const { where } = loopProject(1, { params: '{ m: "0", n: "0" }' }, COMPARE, {
      params: { m: "x" },
      spread: false,
    });
    writeLocal(where.evals, {
      loops: {
        l: { trials: 2, params: { n: "y" } },
        mine: { dataset: "ds", brief: "./ds/brief.md" },
      },
    });
    const config = await lab(where, ["config"]);
    expect(config.code).toBe(2);
    expect(config.err).toContain(
      `evals/awf-lab.local.json: loop mine needs edit.allow, the files a try may edit; ["**"] for anything`,
    );
    writeLocal(where.evals, { loops: { l: { trials: 2, params: { n: "y" } } } });
    const shown = await lab(where, ["config", "--loop", "l"]);
    expect(shown.code).toBe(0);
    const row = (name: string) =>
      shown.out.split("\n").find((l) => l.trim().startsWith(`${name} `));
    expect(row("trials")).toMatch(/2\s+evals\/awf-lab\.local\.json$/);
    expect(row("params.m")).toMatch(/x\s+evals\/awf-lab\.config\.ts$/);
    expect(row("params.n")).toMatch(/y\s+evals\/awf-lab\.local\.json$/);
    expect(row("proposer")).toMatch(/claude\/claude-sonnet-5-5\s+default$/);
    expect(row("edit.allow")).toMatch(/\*\*\s+evals\/awf-lab\.config\.ts$/);
    expect(row("edit.deny")).toMatch(/none\s+default$/);
    expect(row("edit.always-denied")).toContain(
      "evals/, node_modules, files git ignores, a key's text copied into code  built in",
    );
    const ran = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(ran.code).toBe(0);
    expect(JSON.parse(readFileSync(join(loopDirOf(where), "loop.json"), "utf8"))).toMatchObject({
      trials: 2,
      params: ["m=x", "n=y"],
    });
  }, 20_000);

  test("a loop from before its entry is listed as unreadable, and stands in no command's way", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const first = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(first.err).toContain("try 1: kept");
    const old = join(storeOf(where), "loops", "l");
    mkdirSync(old, { recursive: true });
    writeFileSync(
      join(old, "loop.json"),
      JSON.stringify({ kind: "awf.lab-loop/1", name: "l", program: "sha256:0" }),
    );
    const listed = await lab(where, ["runs"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("1 run or loop whose records don't read, left out");
    expect(listed.out).toContain("ds  loop, 1 try, keeps try 1");
    expect((await lab(where, ["report", "--loop", "l"])).out).toContain("keeps try 1");
    const again = await loop(where, ["run", "l", "--budget", "5"], loopRunner([3]).runner);
    expect(again.code).toBe(0);
    expect(again.err).toContain("try 2: kept");
  }, 20_000);

  test("a proposer cut short before its record is priced from its folder", async () => {
    const { where } = loopProject(1);
    const { code, err } = await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner: loopRunner(["lost"]).runner,
      estimate: async () => 0.25,
    });
    expect(code).toBe(0);
    expect(err).toContain("printed no record");
    const ledger = readFileSync(join(loopDirOf(where), "tries/1/proposer.jsonl"), "utf8");
    expect(JSON.parse(ledger.trim()).usd).toBe(0.25);
  });

  const commitAll = (dir: string, message: string) => {
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
  };

  // Two loops of trials, each read by grading.ts's facts in a process of its own.
  test("a loop's own records reach the records folder, and a clone goes on from them", async () => {
    const { where } = loopProject(1);
    writeLoop(where, {}, { datasets: { ds: { records: "records" } } });
    commitAll(where.root, "records");
    const first = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "2"],
      loopRunner([2, 1]).runner,
    );
    expect(first.err).toContain("try 1: kept");
    expect(first.err).toContain("try 2: discarded");
    const recorded = newestIn(recordsIn(join(where.evals, "records"), where.root));
    expect(readFileSync(join(recorded, "tries/1/change.patch"), "utf8")).toContain(
      "+export const quality = 2;",
    );
    for (const file of ["loop.json", "brief.md", "tries/2/try.json", "tries/1/proposer.jsonl"]) {
      expect(existsSync(join(recorded, file))).toBe(true);
    }
    // Never the code: a copy, its bundle or the proposer's runs.
    expect(existsSync(join(recorded, "start"))).toBe(false);
    expect(existsSync(join(recorded, "tries/1/code"))).toBe(false);
    commitAll(where.root, "the loop");

    // Another machine: a clone, and a home with no store.
    const clone = join(where.top, "clone");
    git(where.top, "clone", "-q", where.root, clone);
    const elsewhere = {
      ...where,
      root: clone,
      evals: join(clone, "evals"),
      home: join(where.top, "home2"),
    };
    mkdirSync(elsewhere.home);
    mkdirSync(join(clone, "node_modules", "agentswf"), { recursive: true });
    const patch = await loop(elsewhere, ["patch", "l"], loopRunner([]).runner);
    expect(patch.out).toContain("+export const quality = 2;");
    const goes = loopRunner([3]);
    const on = await loop(elsewhere, ["run", "l", "--budget", "5", "--tries", "1"], goes.runner);
    expect(on.err).toContain("try 3: kept");
    // It ran against try 1, its code built again from its change; try 2's was never needed.
    const third = JSON.parse(
      readFileSync(
        join(newestIn(recordsIn(join(clone, "evals/records"), clone)), "tries/3/try.json"),
        "utf8",
      ),
    );
    expect(third.parent).toBe(1);
    expect(goes.ran.every((r) => !r.root.includes("tries/2/"))).toBe(true);
  }, 30_000);

  test("a loop of the same id recorded otherwise is refused, never merged", async () => {
    const { where } = loopProject(1);
    writeLoop(where, {}, { datasets: { ds: { records: "records" } } });
    commitAll(where.root, "records");
    await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    const recorded = newestIn(recordsIn(join(where.evals, "records"), where.root));
    const loopJson = join(recorded, "loop.json");
    const elsewhere = JSON.parse(readFileSync(loopJson, "utf8"));
    writeFileSync(
      loopJson,
      JSON.stringify({ ...elsewhere, from: { ...elsewhere.from, path: "/elsewhere" } }),
    );
    const refused = await loop(where, ["run", "l", "--budget", "5"], loopRunner([3]).runner);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain(
      `loop ${recorded.split("/").at(-1)} in the records was started elsewhere`,
    );
  });

  test("a dataset graded by numbers alone is compared on them", async () => {
    const byNumbers = `export const compare = {
  kind: "awf.lab-comparison/0",
  version: "1.0.0",
  compare: ({ column, planned }) => {
    const n = column.filter((t) => t.numbers["judge.recall"] !== undefined).length;
    return { decision: n > 0 ? "better" : "tie", stop: n >= planned, reason: n + " with judge.recall", metrics: [] };
  },
};
`;
    const { where } = loopProject(3, { graders: [{ workflow: "graders/judge.ts" }] }, byNumbers);
    graderWorkflow(where, "judge");
    git(where.root, "add", "-A");
    git(where.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "judge");
    const fake = loopRunner([4], judged("passed", 0.01));
    const { err } = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(err).toContain("try 1: kept: better: 3 with judge.recall");
  });

  test("a try that changes evals/ or copies a tuning key is refused before it runs", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner(["evals", "copy"]);
    const { err } = await loop(where, ["run", "l", "--budget", "5", "--tries", "2"], fake.runner);
    expect(err).toContain("try 1: refused: evals/ds/target.ts: under evals/");
    expect(err).toContain("try 2: refused: notes.ts: holds a tuning key's marker");
    const vendored = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "1"],
      loopRunner(["vendored"]).runner,
    );
    expect(vendored.err).toContain(
      "try 3: refused: lib: outside git, so the scope check can't read it",
    );
    // Only the best version so far's feedback runs: the refused copies never run a trial.
    expect(new Set(fake.ran.map((r) => r.root)).size).toBe(1);
  }, 20_000);

  test("a try that edits a file edit doesn't allow, one deny names, or one git ignores is refused before it runs", async () => {
    const { where } = loopProject(1, {}, COMPARE, {
      edit: { allow: ["workflow.ts", "prompts/**", ".gitignore"], deny: ["prompts/secret.md"] },
      spread: false,
    });
    writeFileSync(join(where.root, ".gitignore"), "node_modules/\n*.log\n");
    commitAll(where.root, "logs ignored");
    const better = "export const quality = 2;\n";
    const fake = loopRunner([
      { files: { "notes.ts": "export const n = 1;\n", "workflow.ts": better } },
      { files: { "prompts/secret.md": "x\n", "workflow.ts": better } },
      { files: { "prompts/decide.md": "Decide well.\n", "workflow.ts": better } },
      {
        files: {
          ".gitignore": "node_modules/\n",
          "debug.log": "x\n",
          "workflow.ts": "export const quality = 3;\n",
        },
      },
    ]);
    const { code, err } = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "4"],
      fake.runner,
    );
    expect(code).toBe(0);
    expect(err).toContain("try 1: refused: notes.ts: not in edit.allow");
    expect(err).toContain("try 2: refused: prompts/secret.md: edit.deny has prompts/secret.md");
    expect(err).toContain("try 3: kept");
    expect(err).toContain("try 4: refused: debug.log: a file git ignores");
    const tried = JSON.parse(readFileSync(join(loopDirOf(where), "tries/3/try.json"), "utf8"));
    expect(tried.changed).toEqual(["prompts/decide.md", "workflow.ts"]);
  }, 20_000);

  test("stops at the cap with exit 3; three tries that kept nothing stop the command, and a run again goes on", async () => {
    const { where } = loopProject(1);
    const stalled = loopRunner(["fail", "fail", "fail", 2]);
    // Said as the third is decided, whatever --tries asked for.
    const third = await loop(where, ["run", "l", "--budget", "5", "--tries", "3"], stalled.runner);
    expect(third.out).toContain("3 tries in a row kept nothing");
    const more = loopProject(1);
    const asked = await loop(
      more.where,
      ["run", "l", "--budget", "5", "--tries", "5"],
      loopRunner(["fail", "fail", "fail", 2]).runner,
    );
    expect(asked.out).toContain("3 tries in a row kept nothing");
    expect(asked.err).not.toContain("try 4");
    const again = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "1"],
      loopRunner([2]).runner,
    );
    // The tries are the loop's own, kept from its start: the next is the fourth.
    expect(again.err).toContain("try 4: kept");
    const other = loopProject(1, {}, COMPARE, { spread: false });
    const cheap = await loop(
      other.where,
      ["run", "l", "--budget", "0.002", "--tries", "5"],
      loopRunner([2, 3]).runner,
    );
    expect(cheap.code).toBe(3);
    expect(cheap.out).toContain("this command's estimates reach its --budget of $0.0020");
    expect(cheap.out).not.toContain("by the start's spread");
  }, 20_000);

  test("a budget the best version so far's run reaches stops before the proposer; the next command has its own", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    // Three tuning trials at $0.001 each: the cap is reached before the proposer would start.
    const capped = await loop(where, ["run", "l", "--budget", "0.002"], fake.runner);
    expect(capped.code).toBe(3);
    expect(capped.out).toContain(
      "this command's estimates reach its --budget of $0.0020 by the best version so far's run",
    );
    expect(capped.out).toContain("loop run l again goes on");
    expect(fake.shown).toHaveLength(0);
    // No budget is remembered: the next command's is its own, the estimates before it not in it.
    const raised = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(raised.err).toContain("try 1: kept");
    const decided = JSON.parse(readFileSync(join(loopDirOf(where), "tries/1/try.json"), "utf8"));
    // The capped run's trials, and the try's: none counted twice, none lost.
    expect(decided.estimate.trials).toBeCloseTo(0.006, 6);
  });

  test("a run of the best version so far the lab broke during is counted when the try is proposed again", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    let ran = 0;
    const breaking: Runner = async (request) => {
      if (request.workflow !== PROPOSER && request.env?.[TRIAL_ENV.root] && ++ran === 2) {
        throw new Error("the disk is full");
      }
      return fake.runner(request);
    };
    const cut = await loop(where, ["run", "l", "--budget", "5"], breaking);
    expect(cut.code).toBe(4);
    const resumed = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(resumed.err).toContain("try 1: kept");
    const decided = JSON.parse(readFileSync(join(loopDirOf(where), "tries/1/try.json"), "utf8"));
    expect(decided.estimate.trials).toBeCloseTo(0.006, 6);
  });

  test("a try cut short after its proposal resumes with it, and a loop is refused another holdout", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    // The try's first trial runs before the lab breaks: the resumed run reuses it.
    let ranOfTry = 0;
    let broken = true;
    const breaking: Runner = async (request) => {
      const root = request.env?.[TRIAL_ENV.root] ?? "";
      if (broken && root.includes("/tries/1/") && ++ranOfTry > 1) {
        throw new Error("the disk is full");
      }
      return fake.runner(request);
    };
    const cut = await loop(where, ["run", "l", "--budget", "5"], breaking);
    expect(cut.code).toBe(4);
    broken = false;
    const resumed = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(resumed.err).toContain("try 1: resumed against try 0, $5.00 left");
    expect(resumed.err).toContain("try 1: kept");
    expect(fake.shown).toHaveLength(1);
    // Every trial of the try's code counts once, the reused one too: three each column, $0.001 each.
    const decided = JSON.parse(readFileSync(join(loopDirOf(where), "tries/1/try.json"), "utf8"));
    expect(decided.estimate.trials).toBeCloseTo(0.006, 6);
    writeFileSync(
      join(where.ds, "cases/c/key.md"),
      readFileSync(join(where.ds, "cases/c/key.md"), "utf8").replace(
        /^---\n/,
        "---\nholdout: true\n",
      ),
    );
    const refused = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("was started with another holdout");
  }, 20_000);

  test("a run stopped on its preconditions ends the loop undecided, 3; run again, it resumes", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    // Which trials find the environment unready: every one, the try's copy's, or none.
    let unready: "all" | "copy" | "none" = "all";
    const runner: Runner = async (request) => {
      const root = request.env?.[TRIAL_ENV.root];
      const hit = unready === "all" || (unready === "copy" && root?.includes("/tries/"));
      if (request.workflow !== PROPOSER && root !== undefined && hit) {
        return scripted({ a: [unmet()], b: [unmet()], c: [unmet()] }).runner(request);
      }
      return fake.runner(request);
    };
    const args = ["run", "l", "--budget", "5", "--tries", "1"];
    const first = await loop(where, args, runner);
    const dir = loopDirOf(where);
    expect(first.code).toBe(3);
    expect(first.out).toContain(`try 1: the best version so far's run`);
    expect(first.out).toContain(
      'stopped: two trials in a row failed a precondition: "the site answers" failed; nothing decided: awf-lab loop run l again once it holds',
    );
    expect(fake.shown).toHaveLength(0);
    expect(existsSync(join(dir, "tries", "1", "try.json"))).toBe(false);

    unready = "copy";
    const second = await loop(where, args, runner);
    expect(second.code).toBe(3);
    expect(second.out).toContain("try 1: its run");
    expect(fake.shown).toHaveLength(1);
    expect(existsSync(join(dir, "tries", "1", "try.json"))).toBe(false);

    unready = "none";
    const third = await loop(where, args, runner);
    expect(third.code).toBe(0);
    expect(third.err).toContain("try 1: resumed against try 0");
    expect(third.err).toContain("try 1: kept");
    expect(fake.shown).toHaveLength(1);
  }, 20_000);

  test("the proposer reads only the trials whose outcome is the workflow's; the rest are listed", async () => {
    const { where } = loopProject(3);
    const fake = loopRunner([2]);
    const runner: Runner = async (request) => {
      const env = request.env ?? {};
      if (request.workflow !== PROPOSER && env[TRIAL_ENV.root] !== undefined) {
        const plays: Record<string, Behaviour[]> = {
          a: [{ workflowError: "the build agent gave no answer" }],
          b: [{ scratch: { "out.txt": MARKER }, facts: { ok: true } }],
        };
        const name = readFileSync(join(env[TRIAL_ENV.case]!, "name.txt"), "utf8");
        if (plays[name]) return scripted(plays).runner(request);
      }
      return fake.runner(request);
    };
    const { err } = await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner,
      logs: logsByCase({
        a: logsPage("builder:blocked:build"),
        c: logsPage("checker:answered:check", "checker:timed-out:check"),
      }),
    });
    expect(err).toContain(
      "try 1: 2 trials not the workflow's, left out of the proposer's feedback:",
    );
    expect(err).toContain(
      "  a trial 1: errored by harness: builder's turn in stage build ended blocked; the run: the build agent gave no answer",
    );
    expect(err).toContain("  b trial 1: leaked: the key turned up where the workflow ran");
    const feedback = JSON.parse(
      readFileSync(join(loopDirOf(where), "tries", "1", "bundle", "feedback.json"), "utf8"),
    ) as { case: string; ms: number; runFacts?: Record<string, number> }[];
    expect(feedback.map((t) => t.case)).toEqual(["c"]);
    expect(feedback[0]!.runFacts).toMatchObject({ _turns_by_checker: 2, _turns_timed_out: 1 });
    expect(feedback[0]!.ms).toBeNumber();
  }, 20_000);

  test("with no trial the workflow's, the proposer isn't run: 3, the try undecided", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    const runner: Runner = async (request) => {
      if (request.workflow !== PROPOSER && request.env?.[TRIAL_ENV.root] !== undefined) {
        const broke: Behaviour[] = [{ workflowError: "no answer" }];
        return scripted({ a: broke, b: broke, c: broke }).runner(request);
      }
      return fake.runner(request);
    };
    const { code, out } = await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner,
      logs: async () => ({ text: logsPage("builder:blocked:build") }),
    });
    expect(code).toBe(3);
    expect(fake.shown).toHaveLength(0);
    expect(out).toMatch(
      /try 1: every trial of the best version so far's run \S+ was errored or leaked, so the proposer has nothing to read; nothing decided: awf-lab report \S+/,
    );
    expect(existsSync(join(loopDirOf(where), "tries", "1", "try.json"))).toBe(false);
  }, 20_000);

  test("a stopped trial reaches the proposer with why it stopped", async () => {
    const { where } = loopProject(2);
    const fake = loopRunner([2]);
    const runner: Runner = async (request) => {
      const env = request.env ?? {};
      if (request.workflow !== PROPOSER && env[TRIAL_ENV.root] !== undefined) {
        const name = readFileSync(join(env[TRIAL_ENV.case]!, "name.txt"), "utf8");
        if (name === "a") return scripted({ a: [{ stop: "nothing to do" }] }).runner(request);
      }
      return fake.runner(request);
    };
    await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner,
    });
    const feedback = JSON.parse(
      readFileSync(join(loopDirOf(where), "tries", "1", "bundle", "feedback.json"), "utf8"),
    ) as { case: string; outcome: string; stopped?: string }[];
    expect(feedback.find((t) => t.case === "a")).toMatchObject({
      outcome: "stopped",
      stopped: "nothing to do",
    });
  });

  test("refused without --budget, without compare, or outside the lab's box", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([]);
    expect((await loop(where, ["final", "l"], fake.runner)).err).toContain(
      "loop final runs trials at a cost and never asks: --budget {usd} caps this command's estimates",
    );
    expect(
      (await loop(where, ["run", "l", "--budget", "1", "--tags", "x", "--fresh"], fake.runner)).err,
    ).toContain("--tags is not an option of loop run: a loop's tags is its entry's");
    expect((await loop(where, ["run", "l"], fake.runner)).err).toContain(
      "--budget {usd} caps this command's estimates",
    );
    writeDataset(where.ds, { sandbox: { by: "lab" } });
    expect((await loop(where, ["run", "l", "--budget", "1"], fake.runner)).err).toContain(
      "needs compare in grading.ts",
    );
    const plain = project({ a: {} });
    writeFileSync(join(plain.ds, "brief.md"), "Better.\n");
    writeLoop(plain);
    expect((await loop(plain, ["run", "l", "--budget", "1"], fake.runner)).err).toContain(
      'needs the lab\'s sandbox, sandbox.by "lab", the default',
    );
  });

  test("a tuning case whose known good record fails refuses the loop, 2, running nothing; a held-out one refuses --final", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const goodRecord = (name: string, ok: boolean) => {
      mkdirSync(join(where.ds, "cases", name, "key/good"), { recursive: true });
      writeFileSync(
        join(where.ds, "cases", name, "key/good/record.json"),
        JSON.stringify({ values: { ok } }),
      );
    };
    goodRecord("a", true);
    goodRecord("b", false);
    goodRecord("h", false);
    git(where.root, "add", "-A");
    git(where.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "good records");
    const fake = loopRunner([2]);
    const { code, err } = await loop(where, ["run", "l", "--budget", "5"], fake.runner);
    expect(code).toBe(2);
    expect(err).toContain(
      "  b: the known good record fails: expect: ok is false, the key wants true",
    );
    expect(err).toContain("the known good record of tuning case b fails");
    expect(err).toContain("awf-lab case check --cases b checks it again");
    // Graded with no trial: nothing ran, not even the spread.
    expect(fake.ran).toHaveLength(0);
    expect(fake.shown).toHaveLength(0);
    // Checked before the loop is made: nothing of it is left, and a fixed case starts afresh.
    expect(existsSync(join(where.home, ".awf/lab"))).toBe(false);
    goodRecord("b", true);
    git(where.root, "add", "-A");
    git(where.root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "b fixed");
    const fixed = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(fixed.code).toBe(0);
    expect(fixed.err).toContain(
      "the known good records: a: the known good record passes; b: the known good record passes",
    );
    expect(existsSync(join(loopDirOf(where), "loop.json"))).toBe(true);
    // A resume checks them again: one broken since refuses it.
    goodRecord("a", false);
    const resumed = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(resumed.code).toBe(2);
    expect(resumed.err).toContain("the known good record of tuning case a fails");
    goodRecord("a", true);
    // The final check checks the held-out cases' first.
    const final = loopRunner([]);
    const refused = await loop(where, ["final", "l", "--budget", "5"], final.runner);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("the known good record of held-out case h fails");
    expect(final.ran).toHaveLength(0);
  }, 20_000);

  test("starting a loop, an unknown name in the entry's cases is refused before anything is written", async () => {
    const { where } = loopProject(1, {}, COMPARE, { cases: ["a", "zz"] });
    const { code, err } = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(code).toBe(2);
    expect(err).toContain("loop l's cases: no tuning case zz in ds; known: a, b, c");
    expect(existsSync(join(where.home, ".awf/lab"))).toBe(false);
  });

  /** A clock a second on each time it is read: trials' times in the order they ran. */
  const ticking = (from = "2026-11-27T10:00:00Z") => {
    let at = Date.parse(from);
    return () => {
      at += 1000;
      return new Date(at);
    };
  };

  test("the start's spread: the start twice before try 1, its differences in rules.json, counted in the cap, never measured again", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([0]);
    // The start's b fails, then passes, then fails again: it moves on its own.
    let flips = 0;
    let ranAtProposer = -1;
    const runner: Runner = async (request) => {
      if (request.workflow === PROPOSER) ranAtProposer = fake.ran.length;
      const root = request.env?.[TRIAL_ENV.root];
      const name = request.env?.[TRIAL_ENV.case]
        ? readFileSync(join(request.env[TRIAL_ENV.case]!, "name.txt"), "utf8")
        : undefined;
      if (root && /\/loops\/l-[0-9-]+\/start$/.test(root) && name === "b" && flips++ % 2 === 1) {
        fake.ran.push({ root, name });
        return scripted({ b: [pass] }).runner(request);
      }
      return fake.runner(request);
    };
    const first = await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner,
      now: ticking(),
    });
    expect(first.code).toBe(0);
    expect(first.err).toContain("the start twice: better, 1 of 3 cases differed (b)");
    const warning =
      "the comparison told the start from itself (better): its decisions are noise-prone at 1 trial; raise the entry's trials, and loop run l --new starts another";
    expect(first.err).toContain(warning);
    const dir = loopDirOf(where);
    // Both columns are the loop's copy of the code, named so: never "this checkout".
    const copy = realpathSync(join(dir, "start"));
    expect(first.err).toMatch(new RegExp(`\ncode: ${copy}\\S*, `));
    expect(first.err).toContain(`the same code again: ${copy}`);
    expect(first.err).not.toContain("code: this checkout");
    // Said again in the closing block, as on every command of the loop.
    expect(first.out).toContain(warning);
    const spread = JSON.parse(readFileSync(join(dir, "spread.json"), "utf8"));
    expect(spread.unsteady).toEqual([{ case: "b", a: "0/1 failed", b: "1/1 passed" }]);
    expect(spread.decision).toBe("better");
    expect(spread.estimate).toBeCloseTo(0.006, 6);
    // Try 1's run of the start reused the spread's trials: six ran before the proposer, none since.
    expect(ranAtProposer).toBe(6);
    expect(fake.shown[0]).toContain('"unsteady"');
    // The try failed b, which the start's newest trial passed: noise the start showed too.
    const tried = JSON.parse(readFileSync(join(dir, "tries/1/try.json"), "utf8"));
    expect(tried.why).toContain(
      "(1 of the cases it won or lost also differed between two runs of the start)",
    );
    const again = await lab(where, ["loop", "run", "l", "--budget", "5", "--tries", "1"], {
      runner: loopRunner([2]).runner,
      now: ticking(),
    });
    expect(again.err).not.toContain("the start twice");
    expect(again.out).toContain(warning);
    expect(JSON.parse(readFileSync(join(dir, "spread.json"), "utf8"))).toEqual(spread);
    // The cap counts the spread: below its spend, a new loop stops there.
    const other = loopProject(1);
    const capped = await loop(
      other.where,
      ["run", "l", "--budget", "0.004"],
      loopRunner([2]).runner,
    );
    expect(capped.code).toBe(3);
    expect(capped.out).toContain("by the start's spread");
  }, 20_000);

  test("a spread cut short resumes, its finished trials reused", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([2]);
    let spreadTrials = 0;
    const cut: Runner = async (request) => {
      const root = request.env?.[TRIAL_ENV.root];
      if (/\/loops\/l-[0-9-]+\/start$/.test(root ?? "") && ++spreadTrials === 4) {
        throw new Error("killed");
      }
      return fake.runner(request);
    };
    const first = await loop(where, ["run", "l", "--budget", "5"], cut);
    expect(first.code).toBe(4);
    const dir = loopDirOf(where);
    expect(existsSync(join(dir, "spread.json"))).toBe(false);
    const ranBefore = fake.ran.length;
    const again = await loop(where, ["run", "l", "--budget", "5", "--tries", "1"], fake.runner);
    expect(again.code).toBe(0);
    expect(again.err).toContain("the start twice: ");
    expect(again.err).toContain("reuses 3 of 6 trials");
    // Three of the spread's six trials ran again, then the try's own three.
    expect(fake.ran.length - ranBefore).toBe(6);
    expect(existsSync(join(dir, "spread.json"))).toBe(true);
    // The loop's own ids stand in for the version: the start's, and each try's.
    const { started } = JSON.parse(readFileSync(join(dir, "loop.json"), "utf8"));
    const versions = runIds(storeOf(where)).map((id) =>
      readRunRecord(storeOf(where), id)!.folders.map((f) => f.version),
    );
    expect(versions).toContainEqual([`loop l ${started}`, `loop l ${started}`]);
    expect(versions).toContainEqual([`loop l ${started}`, `loop l ${started} try 1`]);
  }, 20_000);

  test("a spread whose trials are none the workflow's measures nothing: 3, unrecorded, no try", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([2]);
    const runner: Runner = async (request) => {
      if (request.workflow !== PROPOSER && request.env?.[TRIAL_ENV.root] !== undefined) {
        const broke: Behaviour[] = [{ setupError: "workflow file not found" }];
        return scripted({ a: broke, b: broke, c: broke }).runner(request);
      }
      return fake.runner(request);
    };
    const { code, out, err } = await lab(where, ["loop", "run", "l", "--budget", "5"], {
      runner,
    });
    expect(code).toBe(3);
    expect(out).toMatch(
      /the start's spread: every trial of a column of run \S+ was errored or leaked, so it measures nothing; nothing decided: awf-lab report \S+/,
    );
    expect(err).not.toContain("the start twice: ");
    expect(fake.shown).toHaveLength(0);
    const dir = loopDirOf(where);
    expect(existsSync(join(dir, "spread.json"))).toBe(false);
    expect(existsSync(join(dir, "tries", "1"))).toBe(false);
  });

  test("a measured spread no try's cases overlap says so in the try's why", async () => {
    const { where } = loopProject(1);
    const { code, err } = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(code).toBe(0);
    expect(err).toContain("the start twice: tie, 0 of 3 cases differed");
    expect(err).toContain("(none of them differed between two runs of the start)");
  });

  test("spread: false is recorded, and each try's why says the spread was not measured", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const { code, err } = await loop(where, ["run", "l", "--budget", "5"], loopRunner([2]).runner);
    expect(code).toBe(0);
    expect(err).toContain(
      "try 1: kept: better: 2 against 1 passed of 3 cases (the start's spread not measured)",
    );
    const spread = JSON.parse(readFileSync(join(loopDirOf(where), "spread.json"), "utf8"));
    expect(spread).toMatchObject({ kind: "awf.lab-spread/1", skipped: true });
  });

  test("loop run --dry-run prints the plan and runs nothing, --budget left out; --json the plan", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([2]);
    const dry = await loop(where, ["run", "l", "--dry-run"], fake.runner);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("loop l · ds · 3 tuning cases · 1 trial each · up to 1 try");
    expect(dry.out).toContain("first: the start twice on the tuning cases");
    expect(dry.out).toContain("no estimate yet: no earlier trials of these cases");
    expect(fake.ran).toHaveLength(0);
    expect(existsSync(join(where.home, ".awf/lab"))).toBe(false);
    const json = JSON.parse(
      (await loop(where, ["run", "l", "--dry-run", "--json", "--budget", "2"], fake.runner)).out,
    );
    expect(json).toMatchObject({
      kind: "awf.lab-plan/1",
      command: "loop run",
      dataset: "ds",
      loop: "l",
      columns: 2,
      tries: 1,
      spread: true,
      trials: 9,
      budget: 2,
      concurrency: 1,
    });
    expect(json.cases).toHaveLength(3);
  });

  test("report --loop gives each try and the total so far; runs lists the loop, never its runs; report takes none of them unasked", async () => {
    const { where } = loopProject(1);
    const fake = loopRunner([2, 1]);
    const ran = await loop(
      where,
      ["run", "l", "--budget", "5", "--tries", "2", "--json"],
      fake.runner,
    );
    expect(ran.code).toBe(0);
    expect(ran.err).toContain("loop l: 2 tries made");
    const printed = JSON.parse(ran.out);
    expect(printed).toMatchObject({ kind: "awf.lab-loop-report/1", name: "l", kept: 1 });
    const { started } = JSON.parse(readFileSync(join(loopDirOf(where), "loop.json"), "utf8"));
    const id = `l-${started.replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}`;
    const text = await lab(where, ["report", "--loop", "l"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain(`loop l · ${id} · ds`);
    expect(text.out).toContain("try 1 against the start: kept: better");
    expect(text.out).toContain("try 2 against try 1: discarded: worse");
    expect(text.out).toMatch(/keeps try 1 · est\. \$[0-9.]+ so far$/);
    const byId = JSON.parse((await lab(where, ["report", "--loop", id, "--json"])).out);
    expect(byId).toMatchObject({ id, kept: 1, tries: [{ n: 1 }, { n: 2 }] });
    expect(byId.estimate).toBeGreaterThan(0);
    expect(byId.estimate).toBeCloseTo(
      byId.tries.reduce((sum: number, t: { estimate: number }) => sum + t.estimate, 0) +
        byId.spread.estimate,
      6,
    );
    expect((await lab(where, ["report", "--loop", "zz"])).err).toContain(`no loop zz in`);
    // The loop's runs are its report's: runs lists the loop alone, and report takes none unasked.
    const listed = await lab(where, ["runs"]);
    expect(listed.out).toBe(`${id}  ds  loop, 2 tries, keeps try 1`);
    const runsJson = JSON.parse((await lab(where, ["runs", "--json"])).out);
    expect(runsJson).toMatchObject({ kind: "awf.lab-runs/1", runs: [], loops: [{ id, kept: 1 }] });
    expect((await lab(where, ["runs", "--dataset", "other"])).out).toBe(
      "no runs yet of other: awf-lab run makes one",
    );
    const none = await lab(where, ["report"]);
    expect(none.code).toBe(2);
    expect(none.err).toContain("no runs in");
    const loopRun = readTrials(storeOf(where), byId.tries[0].labRun)[0]!;
    expect(loopRun.record.case).toBeDefined();
    expect((await lab(where, ["report", byId.tries[0].labRun])).out).toContain(
      `run ${byId.tries[0].labRun}`,
    );
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const own = runIds(storeOf(where)).at(-1)!;
    expect((await lab(where, ["report"])).out).toContain(`run ${own}`);
  }, 20_000);

  test("a loop lets go of the store between its runs, and waits for it at a later one; held at its first, it is refused", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    const fake = loopRunner([2]);
    const lock = () => join(storeOf(where), "lock");
    const held: boolean[] = [];
    let freed = false;
    const runner: Runner = async (request) => {
      if (request.workflow === PROPOSER) {
        // The proposer works with the store free; another command takes it meanwhile.
        held.push(existsSync(lock()));
        writeFileSync(lock(), JSON.stringify({ pid: process.ppid, command: "score" }));
        setTimeout(() => {
          freed = true;
          rmSync(lock(), { force: true });
        }, 1500);
      }
      return fake.runner(request);
    };
    const done = await lab(where, ["loop", "run", "l", "--budget", "5"], {
      runner,
      storePollMs: 5,
    });
    expect(done.code).toBe(0);
    expect(held).toEqual([false]);
    expect(freed).toBe(true);
    expect(done.err).toContain(
      `waiting for the store: awf-lab score (process ${process.ppid}) holds this project's store`,
    );
    expect(done.err).toContain("try 1: kept");
    writeFileSync(lock(), JSON.stringify({ pid: process.ppid, command: "run" }));
    const refused = await lab(where, ["loop", "run", "l", "--budget", "5"], {
      runner: loopRunner([3]).runner,
      storePollMs: 5,
    });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain(
      `awf-lab run (process ${process.ppid}) holds this project's store`,
    );
    rmSync(lock());
  }, 20_000);

  test("loop final --dry-run prints its plan; it and loop patch exit 1 when nothing is kept", async () => {
    const { where } = loopProject(1, {}, COMPARE, { spread: false });
    await loop(where, ["run", "l", "--budget", "5"], loopRunner([1]).runner);
    const nothing = await loop(where, ["final", "l", "--dry-run"], loopRunner([]).runner);
    expect(nothing.code).toBe(1);
    expect((await loop(where, ["patch", "l"], loopRunner([]).runner)).code).toBe(1);
    await loop(where, ["run", "l", "--budget", "5"], loopRunner([3]).runner);
    const dry = await loop(where, ["final", "l", "--dry-run", "--json"], loopRunner([]).runner);
    expect(dry.code).toBe(0);
    expect(JSON.parse(dry.out)).toMatchObject({
      kind: "awf.lab-plan/1",
      command: "loop final",
      cases: [{ case: "h", trials: 1 }],
      trials: 2,
    });
  }, 20_000);
});

describe("the command line says what is wrong, and what to do", () => {
  test("a flag another command takes is refused, naming whose it is and a near miss's other", async () => {
    const where = project({ a: {} });
    const fake = scripted({});
    const cases: [string[], string][] = [
      [
        ["run", "--case", "a"],
        "--case is not an option of run: --case is report's and config's; run takes --cases {a,b}",
      ],
      [
        ["report", "--cases", "a"],
        "--cases is not an option of report: --cases is case check's, run's and score's; report takes --case {name}",
      ],
      [["run", "--md"], "--md is not an option of run: it is report's"],
      [
        ["label", "x", "--good", "--json"],
        "--json is not an option of label: it is case check's, run's, report's, score's, loop run's, loop final's, runs's and config's",
      ],
      [
        ["report", "--budget", "5"],
        "--budget is not an option of report: it is run's, score's, loop run's and loop final's",
      ],
      [
        ["label", "x", "--dataset", "ds", "--good"],
        "--dataset is not an option of label: it is case capture's, case check's, run's, runs's and config's",
      ],
      [
        ["case", "pin", "x", "--concurrency", "2"],
        "--concurrency is not an option of case pin: it is run's, score's, loop run's and loop final's",
      ],
      [
        ["run", "--config", "evals"],
        "--config is gone: -C {folder} runs as if started in {folder}, as git -C does",
      ],
      [["loop", "l", "--final"], "loop --final is loop final {name} now"],
      [
        ["loop", "l"],
        "loop takes run, final, patch, then the loop's name, not l: awf-lab loop run {name}",
      ],
      [["-C", "nowhere", "runs"], "-C nowhere: no such folder"],
    ];
    for (const [argv, said] of cases) {
      const { code, err } = await lab(where, argv, { runner: fake.runner });
      expect(code).toBe(2);
      expect(err).toBe(`awf-lab: ${said}`);
    }
    expect(fake.calls).toHaveLength(0);
  });

  test("each command's help is its synopsis, its flags and its exit codes; compare is no command", async () => {
    const where = project({ a: {} });
    const run = await lab(where, ["run", "--help"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain("[--holdout]");
    expect(run.out).toContain("--trials {n}      trials per case; 1 by default");
    expect(run.out).not.toContain("--grader");
    expect(run.out).toContain("a budget stop");
    const label = await lab(where, ["label", "-h"]);
    expect(label.out).toContain("label {trial id}");
    expect(label.out).toContain("exit: 0 done, 2 refused, 4 the lab broke");
    expect(label.out).not.toContain("--trials");
    const full = await lab(where, ["--help"]);
    expect(full.out).toContain("-C {folder}            run as if started in {folder}");
    for (const line of full.out.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
    const compare = await lab(where, ["compare"]);
    expect(compare.code).toBe(2);
    expect(compare.err).toContain("compare is grading.ts's, not a command: run --against");
    const verdicts = Object.entries(EXITS).map(([code, meaning]) => `${code} ${meaning}`);
    expect(
      usageProblems((name) => (["run", "report", "score"].includes(name) ? verdicts : [])),
    ).toEqual([]);
  });

  test("an unknown option names the command and the option it is near", async () => {
    const where = project({ a: {} });
    expect((await lab(where, ["run", "--datset", "ds"])).err).toBe(
      "awf-lab: unknown option --datset for run; did you mean --dataset? awf-lab run --help lists its options",
    );
    expect((await lab(where, ["run", "--zzz"])).err).toBe(
      "awf-lab: unknown option --zzz for run; awf-lab run --help lists its options",
    );
    expect((await lab(where, ["--zzz"])).err).toBe(
      "awf-lab: unknown option --zzz; awf-lab --help lists the options",
    );
    // An option renamed names its new name.
    expect((await lab(where, ["run", "--limit", "run=1m"])).err).toBe(
      "awf-lab: --limit run is now --limit workflow: --limit workflow=1m",
    );
    expect((await lab(where, ["loop", "run", "desk", "--rounds", "2"])).err).toBe(
      "awf-lab: --rounds is now --tries: loop run {name} --tries {n}",
    );
  });

  test("git failing in the project is said as itself, not as a file it doesn't ignore", async () => {
    const where = project({ a: {} });
    writeLocal(where.evals, { concurrency: 2 });
    // A worktree whose repository moved: every git command in it fails.
    rmSync(join(where.root, ".git"), { recursive: true, force: true });
    writeFileSync(join(where.root, ".git"), `gitdir: ${join(where.top, "moved")}\n`);
    const { code, err } = await lab(where, ["runs"]);
    expect(code).toBe(2);
    expect(err).toStartWith("awf-lab: git check-ignore fails in evals (exit 128): fatal: ");
    expect(err).toEndWith(
      "; the lab asks git whether awf-lab.local.json is ignored; a worktree whose repository moved: git worktree repair",
    );
    expect(err).not.toContain("not ignored");
  });

  test("run and runs take no words; loop takes the flags of its verb's synopsis", async () => {
    const where = project({ a: {} });
    const fake = scripted({});
    const stray = await lab(where, ["run", "a"], { runner: fake.runner });
    expect(stray.code).toBe(2);
    expect(stray.err).toBe(
      "awf-lab: run takes no words, only flags; got a: --cases {a,b} picks cases, --dataset {name} a dataset",
    );
    expect(fake.calls).toHaveLength(0);
    expect((await lab(where, ["run", "ds"], { runner: fake.runner })).err).toBe(
      "awf-lab: run takes no words, only flags; ds is a dataset: awf-lab run --dataset ds",
    );
    expect(fake.calls).toHaveLength(0);
    expect((await lab(where, ["runs", "x", "y"])).err).toBe(
      "awf-lab: runs takes no words; got x y",
    );
    expect((await lab(where, ["loop", "patch", "l", "--budget", "5"])).err).toBe(
      "awf-lab: --budget is not an option of loop patch: it is loop run's; loop patch is loop patch {name}",
    );
    expect((await lab(where, ["loop", "final", "l", "--budget", "5", "--cases", "a"])).err).toBe(
      "awf-lab: --cases is not an option of loop final: a loop's cases is its entry's, in loops of evals/awf-lab.config.ts or the local file",
    );
    expect((await lab(where, ["report", "--loop", "l", "--md"])).err).toBe(
      "awf-lab: --md is not an option of report --loop: it is report's without --loop; report --loop is report --loop {name or id} [--json]",
    );
  });

  test("help: bare awf-lab is a refusal; help and --help the full help; a command's own words", async () => {
    const where = project({ a: {} });
    const bare = await lab(where, []);
    expect(bare.code).toBe(2);
    expect(bare.out).toBe("");
    expect(bare.err).toStartWith("awf-lab needs a command:\nawf-lab runs a workflow on cases");
    const help = await lab(where, ["help"]);
    expect(help.code).toBe(0);
    expect(help.out).toBe((await lab(where, ["--help"])).out);
    expect(help.out).toContain("usage: awf-lab [-C {folder}] {command} [arguments]");
    const run = (await lab(where, ["run", "--help"])).out;
    expect(run).toStartWith("usage: awf-lab [-C {folder}] run [--dataset {name}]");
    expect(run).toContain(
      "--budget {usd}    stop starting trials once their estimates reach it: exit 3",
    );
    expect(run).toContain("--json            the report as JSON");
    expect(run).not.toContain("score");
    const label = (await lab(where, ["label", "--help"])).out;
    expect(label).toContain("--good            the trial went well\n");
    const loop = (await lab(where, ["loop", "--help"])).out;
    expect(loop).toContain("       awf-lab [-C {folder}] loop patch {name}");
    expect(loop).toContain("loop final: the newest loop's kept code against its start");
    expect(loop).toContain(
      "exit: 0 done, whatever was decided, a stall included; 1 loop final or loop patch: nothing kept to",
    );
    expect(loop).not.toContain("flaky");
    for (const argv of [
      ["--help"],
      ...["case", "run", "report", "score", "label", "loop", "runs", "config"].map((name) => [
        name,
        "--help",
      ]),
    ]) {
      for (const line of (await lab(where, argv)).out.split("\n")) {
        expect(line.length).toBeLessThanOrEqual(100);
      }
    }
  });

  test("runs with none says how to make one", async () => {
    const where = project({ a: {} });
    expect((await lab(where, ["runs"])).out).toBe("no runs yet: awf-lab run makes one");
  });

  test("a key's fields of the wrong kind, and a pass bar over all, each in one line", async () => {
    const where = project({
      a: { key: keyMd('must: one thing\ntags: forms\nexpect: 42\nknown-failing: "yes"\n') },
    });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain('must is a list: write each criterion on its own line, starting "- "');
    expect(err).toContain("tags is a list, such as tags: [forms]");
    expect(err).toContain("expect maps fact names to values, such as expect: { answer: 42 }");
    expect(err).toContain('known-failing is true or left out, not "yes"');
    expect(err).not.toContain("must be");
    const over = project({ a: { key: keyMd("expect:\n  ok: true\npass: 3/2\n") } });
    expect((await lab(over, ["run", "--yes"], { runner: scripted({}).runner })).err).toContain(
      "pass 3/2 is more than all: give all, or a fraction up to 1, such as 2/3",
    );
    const dataset = project({ a: {} }, { pass: "4/3" });
    expect((await lab(dataset, ["run", "--yes"], { runner: scripted({}).runner })).err).toContain(
      "grading.ts: pass 4/3 is more than all",
    );
  });

  test("a usage mistake says what is wrong first", async () => {
    const where = project({ a: {} });
    const words = await lab(where, ["case", "new", "ds/Right", "Case"]);
    expect(words.err).toBe(
      "awf-lab: case new takes one {dataset}/{case}; got 2 words: ds/Right Case",
    );
    expect((await lab(where, ["report", "a", "b"])).err).toBe(
      "awf-lab: report takes one run; got 2: a b",
    );
    expect((await lab(where, ["report", "nope"])).err).toContain("nope is no run: a run is its id");
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect((await lab(where, ["report", "--json", "--md"])).err).toBe(
      "awf-lab: report takes --json or --md, not both",
    );
    const wrong = await lab(where, ["report", "--case", "b"]);
    expect(wrong.code).toBe(2);
    expect(wrong.err).toMatch(/has no case b; its cases: a$/);
  });

  test("--tags that leave no case say which tags there are", async () => {
    const where = project({
      a: { key: keyMd("expect:\n  ok: true\ntags: [forms]\n") },
      b: { key: keyMd("expect:\n  ok: true\ntags: [school]\n") },
    });
    const fake = scripted({});
    const none = await lab(where, ["run", "--yes", "--tags", "nope"], { runner: fake.runner });
    expect(none.code).toBe(2);
    expect(none.out).toBe("");
    expect(none.err).toBe("awf-lab: no case in ds has tag nope; its tags: forms, school");
    const picked = await lab(where, ["run", "--yes", "--cases", "a", "--tags", "school"], {
      runner: fake.runner,
    });
    expect(picked.err).toBe("awf-lab: none of --cases a has tag school");
    const untagged = project({ a: {} });
    const json = await lab(untagged, ["run", "--dry-run", "--json", "--tags", "x"], {
      runner: fake.runner,
    });
    expect(json.code).toBe(2);
    expect(json.out).toBe("");
    expect(json.err).toBe("awf-lab: no case in ds has tag x; its cases have no tags");
    expect(fake.calls).toHaveLength(0);
  });

  test("a case not graded says why; an errored trial is said once", async () => {
    const { out } = await run(
      {
        bare: { key: keyMd("") },
        draft: { key: keyMd("draft: true\nexpect:\n  ok: true\n") },
        broke: {},
      },
      { broke: [{ setupError: "no such file" }] },
    );
    expect(out).toMatch(/\n {2}bare\s+0\/1\s+not graded: key.md has no expect, must or must-not\n/);
    expect(out).toMatch(/\n {2}draft\s+0\/1\s+not graded: the key is a draft\n/);
    expect(out).toMatch(/\n {2}broke\s+0\/1\s+errored by dataset \(threw\): no such file\n/);
    expect(out).toContain("trials 3 · errored 1 (1 by dataset)");
  });

  test("the cost line prices only where agents ran", async () => {
    const where = project({ a: {} });
    await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    const file = join(
      storeOf(where),
      "runs",
      nthRun(storeOf(where), 1),
      "trials",
      "a",
      "0-1",
      "trial.json",
    );
    const trial = JSON.parse(readFileSync(file, "utf8"));
    const { estimate: _, ...unpriced } = trial;
    writeFileSync(file, JSON.stringify({ ...unpriced, agents: 0, priced: 0 }));
    const none = (await lab(where, ["report"])).out;
    expect(none).toContain("· the workflow ran no agents");
    expect(none).not.toContain("unpriced");
    writeFileSync(file, JSON.stringify({ ...unpriced, agents: 1, priced: 0 }));
    expect((await lab(where, ["report"])).out).toContain("all trials $0.00, partly unpriced");
  });

  test("target.ts's problems in words, its path relative to where the lab runs", async () => {
    const where = project({ a: {} });
    writeFileSync(
      join(where.ds, "target.ts"),
      targetTs({ limits: { workflow: "30 min" }, extra: 1 }),
    );
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain("awf-lab: evals/ds/target.ts is not valid:");
    expect(err).toContain(
      'limits/workflow is a number and a unit, such as 30m or 90s, not "30 min"',
    );
    expect(err).toContain(
      "unknown field extra; defineTarget's fields: version, workflow, setup, params",
    );
  });

  test("a trial or grader version that isn't semver, or none, is refused before any trial", async () => {
    const where = project({ a: {} });
    const fake = scripted({});
    const refused = async () => {
      const { code, err } = await lab(where, ["run", "--yes"], { runner: fake.runner });
      expect(code).toBe(2);
      return err;
    };
    writeFileSync(join(where.ds, "target.ts"), targetTs({ version: "3.2" }));
    expect(await refused()).toContain(
      "version is semver, such as 1.0.0, 1.1.0-{tag} or 1.0.1+{build}",
    );
    writeFileSync(join(where.ds, "target.ts"), targetTs({ version: undefined }));
    expect(await refused()).toContain("no version");
    writeFileSync(
      join(where.ds, "target.ts"),
      targetTs().replace(
        '"version":"1.0.0"',
        '"version": "1.0.0", version: () => { throw new Error("no VERSION file"); }',
      ),
    );
    expect(await refused()).toContain("version() threw: no VERSION file");
    writeDataset(where.ds, {
      graders: ["g"],
      code: 'const g = defineGrader({ name: "g", version: "next", grade: () => ({}) });',
    });
    expect(await refused()).toContain("defineGrader g: version next is not semver");
    writeDataset(where.ds, { judge: { harness: "claude", model: "m", version: "1" } });
    expect(await refused()).toContain("sentences: version 1 is not semver");
    expect(fake.calls).toHaveLength(0);
  });
});

describe("trials at once: the local file's concurrency", () => {
  /** Holds each trial until another starts, or 100ms pass; counts the most that ran together. */
  function together(runner: Runner) {
    let live = 0;
    let most = 0;
    const waiting: (() => void)[] = [];
    const wrapped: Runner = async (request) => {
      live++;
      most = Math.max(most, live);
      try {
        if (live > 1) for (const go of waiting.splice(0)) go();
        else await new Promise<void>((go) => waiting.push(go) && setTimeout(go, 100));
        return await runner(request);
      } finally {
        live--;
      }
    };
    return { runner: wrapped, most: () => most };
  }

  test("two trials run at once, across cases and columns; the records come out whole, in order", async () => {
    const where = project({ a: {}, b: {}, c: {} }, { params: MODEL, concurrency: 2 });
    const fake = scripted({}, undefined, {}, { "model=y": { b: [fail] } });
    const held = together(fake.runner);
    const { code, out, err } = await lab(where, ["run", "--yes", "--vary", "model=x,y"], {
      runner: held.runner,
    });
    expect(err).toContain("runs up to 2 trials at once");
    expect(held.most()).toBe(2);
    expect(fake.calls).toHaveLength(6);
    expect(err.match(/^ {2}[abc] 1/gm)).toHaveLength(6);
    expect(code).toBe(0);
    expect(out).toContain("trials 6 in 2 columns");
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => `${t.record.case} ${t.record.column}`)).toEqual([
      "a 0",
      "b 0",
      "c 0",
      "a 1",
      "b 1",
      "c 1",
    ]);
    expect(
      trials.find((t) => t.record.case === "b" && t.record.column === 1)?.scores[0]?.facts,
    ).toEqual({ ok: false });
  });

  test("without it, one trial at a time", async () => {
    const where = project({ a: {}, b: {} });
    const held = together(scripted({}).runner);
    const { code, err } = await lab(where, ["run", "--yes", "--trials", "2"], {
      runner: held.runner,
    });
    expect(code).toBe(0);
    expect(held.most()).toBe(1);
    expect(err).not.toContain("at once");
  });

  test("--budget stops starting trials; the ones running finish", async () => {
    const where = project({ a: {}, b: {}, c: {}, d: {} }, { concurrency: 2 });
    const fake = scripted({});
    const held = together(fake.runner);
    // Two start before either is estimated; the first to end reaches $0.001.
    const { code, out } = await lab(where, ["run", "--yes", "--budget", "0.001"], {
      runner: held.runner,
    });
    expect(held.most()).toBe(2);
    expect(fake.calls).toHaveLength(2);
    expect(code).toBe(3);
    expect(out).toContain("stopped at --budget: 2 trials not run");
  });

  test("the lab breaking in one trial starts no more, and waits for the one running", async () => {
    const where = project({ a: {}, b: {}, c: {} }, { concurrency: 2 });
    const fake = scripted({ a: [{ breaks: true }] });
    const held = together(fake.runner);
    const { code, err } = await lab(where, ["run", "--yes"], { runner: held.runner });
    expect(code).toBe(4);
    expect(err).toContain("the disk is full");
    expect(fake.calls).toHaveLength(2);
    const trials = readTrials(storeOf(where), nthRun(storeOf(where), 1));
    expect(trials.map((t) => t.record.case)).toEqual(["b"]);
  });

  test("a concurrency below 1 is refused", async () => {
    const where = project({ a: {} }, { concurrency: 0 });
    const { code, err } = await lab(where, ["run", "--yes"], { runner: scripted({}).runner });
    expect(code).toBe(2);
    expect(err).toContain("concurrency");
  });
});

describe("known good records: case check, case pin and case capture --good", () => {
  const record = (values: object, more: object = {}) =>
    JSON.stringify({ stoppedAfter: "decide", stages: { decide: {} }, values, ...more });
  const good = (values: object, files: Record<string, string> = {}) => ({
    "good/record.json": record(values),
    ...Object.fromEntries(Object.entries(files).map(([p, t]) => [`good/${p}`, t])),
  });
  /** A runner that fails the test if anything runs: case check runs no trial or grader. */
  const nothingRuns: Runner = async () => {
    throw new Error("case check ran something");
  };

  test("grades every case's known good record by facts and expect, held out and drafts too, running nothing", async () => {
    const where = project(
      {
        a: { keyFiles: { ...good({ ok: true }), "notes.txt": "a grader's notes" } },
        b: { keyFiles: good({ ok: false }) },
        c: {},
        held: { keyFiles: good({ ok: true }) },
        drafted: {
          key: keyMd("draft: true\nexpect:\n  ok: true\n"),
          keyFiles: good({ ok: false }),
        },
      },
      { holdout: ["held"], graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const { code, out } = await lab(where, ["case", "check"], { runner: nothingRuns });
    // A case that passed every check has no line of its own: the closing line counts it.
    expect(out).toBe(
      [
        "b: the known good record fails: expect: ok is false, the key wants true: the case's to fix",
        "drafted: the known good record fails: expect: ok is false, the key wants true: the case's to fix",
        "checked 5 cases, 4 with a known good record: 2 failed",
      ].join("\n"),
    );
    expect(code).toBe(1);
    expect(existsSync(join(where.home, ".awf/lab"))).toBe(false);
    const json = JSON.parse(
      (await lab(where, ["case", "check", "--json"], { runner: nothingRuns })).out,
    );
    expect(json.kind).toBe("awf.lab-check/1");
    expect(json.datasets).toHaveLength(1);
    expect(json.datasets[0]).toMatchObject({
      dataset: "ds",
      checked: 5,
      good: 4,
      failing: ["b", "drafted"],
    });
    expect(
      json.datasets[0].cases.map((c: { case: string; passed: boolean }) => [c.case, c.passed]),
    ).toEqual([
      ["a", true],
      ["b", false],
      ["drafted", false],
      ["held", true],
    ]);
    const picked = await lab(where, ["case", "check", "--cases", "a,c"], { runner: nothingRuns });
    expect(picked).toMatchObject({ code: 0 });
    expect(picked.out).toBe("checked 2 cases, 1 with a known good record: every one passed");
    const none = await lab(where, ["case", "check", "--cases", "c"], { runner: nothingRuns });
    expect(none).toMatchObject({
      code: 0,
      out: "checked 1 case, 0 with a known good record: every one passed",
    });
    expect((await lab(where, ["case", "check", "--cases", "zz"])).err).toContain(
      "no case zz in ds",
    );
    const flag = await lab(where, ["case", "check", "--yes"]);
    expect(flag.code).toBe(2);
    expect(flag.err).toContain("--yes is not an option of case check");
  });

  test("with no --dataset, checks every dataset's cases, grouped by dataset", async () => {
    const where = project({
      a: { keyFiles: good({ ok: true }) },
      b: { keyFiles: good({ ok: false }) },
    });
    const other = join(where.evals, "other");
    mkdirSync(join(other, "cases"), { recursive: true });
    writeDataset(other);
    addCase(other, "c", { keyFiles: good({ ok: false }) });
    addCase(other, "d", { keyFiles: good({ ok: true }) });
    const all = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(all.out).toBe(
      [
        "ds",
        "  b: the known good record fails: expect: ok is false, the key wants true: the case's to fix",
        "other",
        "  c: the known good record fails: expect: ok is false, the key wants true: the case's to fix",
        "checked 4 cases in 2 datasets, 4 with a known good record: 2 failed",
      ].join("\n"),
    );
    expect(all.code).toBe(1);
    const json = JSON.parse(
      (await lab(where, ["case", "check", "--json"], { runner: nothingRuns })).out,
    );
    expect(
      json.datasets.map((d: { dataset: string; failing: string[] }) => [d.dataset, d.failing]),
    ).toEqual([
      ["ds", ["b"]],
      ["other", ["c"]],
    ]);
    // --cases across datasets: a dataset it picks nothing of isn't checked.
    const picked = await lab(where, ["case", "check", "--cases", "a,d"], { runner: nothingRuns });
    expect(picked).toMatchObject({
      code: 0,
      out: "checked 2 cases in 2 datasets, 2 with a known good record: every one passed",
    });
    const one = await lab(where, ["case", "check", "--cases", "c"], { runner: nothingRuns });
    expect(one.out).toBe(
      [
        "c: the known good record fails: expect: ok is false, the key wants true: the case's to fix",
        "checked 1 case, 1 with a known good record: 1 failed",
      ].join("\n"),
    );
    expect((await lab(where, ["case", "check", "--cases", "zz"])).err).toContain(
      "no case zz in any dataset",
    );
    const named = await lab(where, ["case", "check", "--dataset", "other"], {
      runner: nothingRuns,
    });
    expect(named.out).toContain("checked 2 cases, 2 with a known good record: 1 failed");
  });

  test("a key that doesn't read, sentences with no grader, a key/answer/ and a record that doesn't read each fail their case", async () => {
    const where = project({
      bad: { key: "---\nexpect:\n  ok: true\n---\n" },
      said: { key: keyMd("must:\n  - says sorry\n") },
      old: { keyFiles: { "answer/op.ts": "built\n" } },
      broken: { keyFiles: { "good/record.json": "{ not json" } },
      shaped: { keyFiles: { "good/record.json": JSON.stringify({ stages: {}, given: {} }) } },
    });
    const { code, out } = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(code).toBe(1);
    expect(out).toContain("bad: ");
    expect(out).toContain("marker");
    expect(out).toContain(
      "broken: the known good record doesn't read: key/good/record.json is no JSON",
    );
    expect(out).toContain("old: ");
    expect(out).toContain("a known answer is now a known good record, key/good/record.json");
    expect(out).toContain(
      "said: its key has must or must-not, and ds's grading.ts lists no sentences grader to judge them",
    );
    expect(out).toContain(
      "shaped: the known good record doesn't read: key/good/record.json is not valid",
    );
    expect(out).toContain("checked 5 cases, 2 with a known good record: 5 failed");
    // Any other command refuses the key/answer/ as it reads the cases.
    const ran = await lab(where, ["run", "--yes"], { runner: nothingRuns });
    expect(ran.code).toBe(2);
  });

  test("a key's sentences need a sentences grader that isn't manual, in case check and run", async () => {
    const where = project({ said: { key: keyMd("must:\n  - says sorry\n") } });
    writeDataset(where.ds, {
      graders: ['sentences({ agent: "claude/m", version: "1.0.0", manual: true })'],
    });
    const checked = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(checked.code).toBe(1);
    expect(checked.out).toContain(
      "said: its key has must or must-not, and ds's grading.ts lists no sentences grader to judge them, other than a manual one",
    );
    const ran = await lab(where, ["run", "--yes"], { runner: nothingRuns });
    expect(ran.code).toBe(2);
    expect(ran.err).toContain("one not manual");
  });

  test("the code graders run on it; one that reads the trial's files only when files are saved beside it", async () => {
    const code = [
      `const facts = defineGrader({ name: "facts", version: "1.0.0", reads: "facts",
        grade: (t) => ({ verdict: t.facts.ok === true ? "passed" : "failed", reasons: [{ about: "ok", text: "not ok" }] }) });`,
      `const files = defineGrader({ name: "files", version: "1.0.0", reads: "trial",
        grade: (t) => { const { readFileSync } = require("node:fs"); const text = readFileSync(t.kept + "/out/report.txt", "utf8");
          return { verdict: text === "fine\\n" ? "passed" : "failed", reasons: [{ about: "report", text }] }; } });`,
    ].join("\n");
    const where = project(
      {
        bare: { key: keyMd(""), keyFiles: good({ ok: true }) },
        saved: { key: keyMd(""), keyFiles: good({ ok: true }, { "out/report.txt": "fine\n" }) },
        wrong: { key: keyMd(""), keyFiles: good({ ok: true }, { "out/report.txt": "broken\n" }) },
      },
      { graders: ["facts", "files"], code },
    );
    const { code: exit, out } = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(out).toBe(
      [
        "bare: the known good record passes; not graded by files, which reads the trial's files, and none is saved beside it",
        "wrong: the known good record fails: files: broken\n: the case's to fix",
        "checked 3 cases, 3 with a known good record: 1 failed",
      ].join("\n"),
    );
    expect(exit).toBe(1);
  });

  test("its expect leaves out the key's run facts, which only a trial's run has", async () => {
    const where = project({
      a: {
        key: keyMd("expect:\n  ok: true\n  _turns_blocked: 0\n"),
        keyFiles: good({ ok: true }),
      },
      runs: { key: keyMd("expect:\n  _turns_blocked: 0\n"), keyFiles: good({ ok: true }) },
    });
    const { code, out } = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(out).not.toContain("a: ");
    expect(out).toContain("runs: the known good record is graded by nothing");
    expect(code).toBe(0);
  });

  test("key/good/ reaches neither a grader's folder, its key digest, nor the marker search", async () => {
    const where = project(
      { a: { keyFiles: { ...good({ ok: true }, { "op.ts": "built\n" }), "notes.txt": "notes" } } },
      { sandbox: { by: "lab" }, graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted(
      // A right result may hold the good record's saved file byte for byte: no leak.
      { a: [{ scratch: { "op.ts": "built\n" }, facts: { ok: true } }] },
      judged("passed", 0),
    );
    const { code } = await lab(where, ["run", "--yes"], { runner: fake.runner });
    expect(code).toBe(0);
    expect(fake.graded[0]!.files).toContain("key/notes.txt");
    expect(fake.graded[0]!.files.some((f) => f.includes("good"))).toBe(false);
    // A good record added or changed grades nothing again.
    writeFileSync(join(where.ds, "cases/a/key/good/record.json"), record({ ok: false }));
    const scored = await lab(where, ["score", "--dry-run"], { runner: fake.runner });
    expect(scored.out).toContain("nothing to grade: every grade in run");
  });

  test("case pin keeps a trial's record and saved files as its case's known good record, and labels it good", async () => {
    const where = project({ a: {}, b: { key: keyMd("expect:\n  ok: false\n") } });
    const fake = scripted({ a: [{ kept: { "out/report.txt": "fine\n" }, facts: { ok: true } }] });
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(1);
    const trials = readTrials(storeOf(where), runIds(storeOf(where))[0]!);
    const idOf = (name: string) => trials.find((t) => t.record.case === name)!.record.trialId!;
    const pinned = await lab(where, ["case", "pin", idOf("a")]);
    expect(pinned.code).toBe(0);
    expect(pinned.out).toContain("wrote evals/ds/cases/a/key/good/record.json");
    expect(pinned.out).toContain("and labeled the trial good");
    const dir = join(where.ds, "cases/a/key/good");
    expect(JSON.parse(readFileSync(join(dir, "record.json"), "utf8"))).toMatchObject({
      result: { done: true },
      values: { ok: true },
      files: ["out/report.txt"],
    });
    expect(readFileSync(join(dir, "out/report.txt"), "utf8")).toBe("fine\n");
    const labels = readFileSync(join(storeOf(where), "labels", "ds.jsonl"), "utf8");
    expect(labels).toContain(`"trialId":"${idOf("a")}"`);
    expect(labels).toContain('"mark":"good"');
    // A second pin replaces only with --replace.
    const again = await lab(where, ["case", "pin", idOf("a")]);
    expect(again.code).toBe(2);
    expect(again.err).toContain("case a has a known good record");
    expect(again.err).toContain("--replace replaces it");
    expect((await lab(where, ["case", "pin", idOf("a"), "--replace"])).code).toBe(0);
    // A trial that failed is taken: the person vouches for it, and case check fails on the key.
    expect((await lab(where, ["case", "pin", idOf("b")])).code).toBe(0);
    const checked = await lab(where, ["case", "check"], { runner: nothingRuns });
    expect(checked.out).not.toContain("a: ");
    expect(checked.out).toContain(
      "b: the known good record fails: expect: ok is true, the key wants false",
    );
    expect(checked.code).toBe(1);
    expect((await lab(where, ["case", "pin"])).err).toContain("case pin needs a trial's id");
    const run = runIds(storeOf(where))[0]!;
    expect((await lab(where, ["case", "pin", run])).err).toContain(`${run} is a run's id`);
  });

  test("case pin refuses a trial that errored, leaked or whose workflow threw", async () => {
    const where = project({ e: {}, t: {}, l: {} });
    const fake = scripted({
      e: [{ setupError: "the site is down" }],
      t: [{ workflowError: "boom" }],
      l: [{ scratch: { "x.txt": MARKER }, facts: { ok: true } }],
    });
    await lab(where, ["run", "--yes"], { runner: fake.runner });
    const trials = readTrials(storeOf(where), runIds(storeOf(where))[0]!);
    const pin = (name: string) =>
      lab(where, ["case", "pin", trials.find((t) => t.record.case === name)!.record.trialId!]);
    const errored = await pin("e");
    expect(errored.code).toBe(2);
    expect(errored.err).toContain("can't be a known good record: it errored by dataset");
    expect((await pin("t")).err).toContain("its workflow threw: boom");
    expect((await pin("l")).err).toContain("it leaked");
    for (const name of ["e", "t", "l"]) {
      expect(existsSync(join(where.ds, "cases", name, "key/good"))).toBe(false);
    }
  });

  test("case takes its verbs, each with its own flags; capture and run --answer are gone", async () => {
    const where = project({ a: {} });
    const verb = await lab(where, ["case", "frob"]);
    expect(verb.code).toBe(2);
    expect(verb.err).toContain("case takes new, capture, pin, check, not frob");
    const pin = await lab(where, ["case", "pin", "x", "--dataset", "ds"]);
    expect(pin.err).toContain("--dataset is not an option of case pin: it is case capture's");
    const check = await lab(where, ["case", "check", "--replace"]);
    expect(check.err).toContain("--replace is not an option of case check: it is case pin's");
    expect((await lab(where, ["capture", "x", "--good"])).err).toContain(
      "capture is case capture now: awf-lab case capture {id}",
    );
    expect((await lab(where, ["run", "--answer"])).err).toContain("unknown option --answer");
    const help = (await lab(where, ["case", "--help"])).out;
    expect(help).toContain("awf-lab [-C {folder}] case pin {trial id} [--replace]");
  });

  test("case capture --good keeps the trial's record as the new case's known good record", async () => {
    const where = project({ a: {} });
    const fake = scripted({ a: [{ kept: { "out/report.txt": "fine\n" }, facts: { ok: true } }] });
    expect((await lab(where, ["run", "--yes"], { runner: fake.runner })).code).toBe(0);
    const [trial] = readTrials(storeOf(where), runIds(storeOf(where))[0]!);
    const captured = await lab(where, ["case", "capture", trial!.record.trialId!, "--good"]);
    expect(captured.code).toBe(0);
    expect(captured.out).toContain("its record the known good record");
    const dir = join(where.ds, "cases/a-2/key/good");
    expect(JSON.parse(readFileSync(join(dir, "record.json"), "utf8"))).toMatchObject({
      values: { ok: true },
    });
    expect(readFileSync(join(dir, "out/report.txt"), "utf8")).toBe("fine\n");
    const noted = await lab(where, [
      "case",
      "capture",
      trial!.record.trialId!,
      "--needs-work",
      "too slow",
    ]);
    expect(noted.code).toBe(0);
    expect(existsSync(join(where.ds, "cases/a-3/key/good"))).toBe(false);
    const checked = await lab(where, ["case", "check", "--json"], { runner: nothingRuns });
    expect(JSON.parse(checked.out).datasets[0].cases).toContainEqual({
      case: "a-2",
      passed: true,
      said: "a-2: the known good record passes",
    });
  });

  test("refund-desk's keys read and its known good records pass its own grading, in every dataset", async () => {
    const desk = join(import.meta.dir, "../../../../examples/refund-desk");
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-desk-")));
    roots.push(top);
    const where = { root: desk, home: top, tmp: top, evals: join(desk, "evals") };
    const checked = await lab(where, ["case", "check", "--json"], { runner: nothingRuns });
    expect(checked.code).toBe(0);
    const datasets = JSON.parse(checked.out).datasets as {
      dataset: string;
      checked: number;
      good: number;
      failing: string[];
    }[];
    expect(datasets.map((d) => d.dataset)).toEqual(["decide", "refunds", "tricky"]);
    expect(datasets.flatMap((d) => d.failing)).toEqual([]);
    // A loop checks its cases' known good records before a try: every case of its dataset has one.
    const tricky = datasets.find((d) => d.dataset === "tricky")!;
    expect(tricky.checked).toBeGreaterThan(0);
    expect(tricky.good).toBe(tricky.checked);
  });
});

describe("datasets named in the config and the local file, and awf-lab config", () => {
  test("refund-desk's config names its desk loop, and config --loop shows it resolved", async () => {
    const desk = join(import.meta.dir, "../../../../examples/refund-desk");
    const top = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-desk-")));
    roots.push(top);
    const where = { root: desk, home: top, tmp: top, evals: join(desk, "evals") };
    const listed = await lab(where, ["config"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(
      "loops\n  desk  dataset tricky  defined in evals/awf-lab.config.ts",
    );
    const shown = await lab(where, ["config", "--loop", "desk", "--json"]);
    expect(shown.code).toBe(0);
    const values = Object.fromEntries(
      (JSON.parse(shown.out).loop.values as { name: string; value: string }[]).map((v) => [
        v.name,
        v.value,
      ]),
    );
    expect(values).toMatchObject({
      dataset: "tricky",
      brief: "evals/tricky/brief.md",
      "edit.allow": "*.ts",
      "edit.always-denied":
        "evals/, node_modules, files git ignores, a key's text copied into code",
      spread: "true",
    });
    expect(values["edit.deny"]).toBe("days.ts, shop.ts, helpdesk.ts");
  });

  /** `ds` of its own, an eval folder with no cases, and two data folders outside the project. */
  function named() {
    const where = project({ a: {} }, { limits: { workflow: "5m" } });
    const review = join(where.evals, "review");
    mkdirSync(review);
    writeDataset(review, { sandbox: { by: "lab" }, pass: "2/3" });
    for (const [folder, names] of [
      ["bench", ["b1", "b2"]],
      ["private", ["p1"]],
    ] as const) {
      const data = join(where.top, folder);
      mkdirSync(join(data, "cases"), { recursive: true });
      for (const name of names) addCase(data, name, {});
      mkdirSync(join(data, "shared"), { recursive: true });
      writeFileSync(join(data, "shared", "policy.md"), `${folder}'s policy`);
    }
    writeConfig(where.evals, {
      datasets: { bench: { eval: "./review", data: "../../bench" } },
    });
    writeLocal(where.evals, {
      concurrency: 2,
      datasets: {
        private: { eval: "./review", data: "../../private", records: "../../private-records" },
        bench: { data: "../../private" },
      },
    });
    return where;
  }

  test("an entry runs its eval folder on its data folder, shared/ under each case's input", async () => {
    const where = named();
    const fake = scripted({});
    const { code } = await lab(where, ["run", "--yes", "--dataset", "private"], {
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(fake.seen.map((s) => s.name)).toEqual(["p1"]);
    expect(fake.seen[0]!.caseFiles.sort()).toEqual(["name.txt", "policy.md"]);
    expect(fake.calls[0]!.workflow).toBe(join(where.evals, "review/target.ts"));
    // The local file's data over the config's: field by field, its eval kept.
    const bench = scripted({});
    await lab(where, ["run", "--yes", "--dataset", "bench"], { runner: bench.runner });
    expect(bench.seen.map((s) => s.name)).toEqual(["p1"]);
    expect(existsSync(recordsIn(join(where.top, "private-records"), where.root))).toBe(true);
  });

  test("config lists every dataset and the files that define it; --dataset and --case trace each value", async () => {
    const where = named();
    const listed = await lab(where, ["config"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("config  evals/awf-lab.config.ts");
    expect(listed.out).toContain("local   evals/awf-lab.local.json");
    expect(listed.out).toMatch(
      /bench\s+eval evals\/review · data \S+\/private\s+defined in evals\/awf-lab\.config\.ts, evals\/awf-lab\.local\.json/,
    );
    expect(listed.out).toMatch(/\n {2}ds\s+eval and data evals\/ds\s+defined in evals\/ds\n/);
    const traced = (await lab(where, ["config", "--dataset", "bench"])).out;
    expect(traced).toMatch(/eval\s+evals\/review\s+evals\/awf-lab\.config\.ts/);
    expect(traced).toMatch(/data\s+\S+\/private\s+evals\/awf-lab\.local\.json/);
    expect(traced).toMatch(/pass\s+2\/3\s+evals\/review\/grading\.ts/);
    expect(traced).toMatch(/limits\.workflow\s+30m\s+default/);
    expect(traced).toMatch(/sandbox\.by\s+lab\s+evals\/review\/target\.ts/);
    expect(traced).toMatch(/sandbox\.provider\s+srt\s+default/);
    expect(traced).toMatch(/sandbox\.read\s+none\s+default/);
    expect(traced).toMatch(/sandbox\.network\.agents\s+none\s+default/);
    expect(traced).toMatch(/concurrency\s+2\s+evals\/awf-lab\.local\.json/);
    expect(traced).toMatch(/reuse\.days\s+14\s+default/);
    const own = (await lab(where, ["config", "--dataset", "ds"])).out;
    expect(own).toMatch(/limits\.workflow\s+5m\s+evals\/ds\/target\.ts/);
    expect(own).toMatch(/limits\.setup\s+10m\s+default/);
    expect(own).toMatch(/sandbox\.by\s+workflow\s+evals\/ds\/target\.ts/);
    expect(own).not.toContain("sandbox.provider");
    writeFileSync(
      join(where.ds, "cases/a/key.md"),
      keyMd("expect:\n  ok: true\npass: 1/2\nholdout: true\ntags: [x]\n"),
    );
    const one = (await lab(where, ["config", "--dataset", "ds", "--case", "a"])).out;
    expect(one).toMatch(/pass\s+1\/2\s+evals\/ds\/cases\/a\/key\.md/);
    expect(one).toMatch(/holdout\s+yes\s+evals\/ds\/cases\/a\/key\.md/);
    expect(one).toMatch(/draft\s+no\s+default/);
    const json = JSON.parse((await lab(where, ["config", "--json"])).out);
    expect(json).toMatchObject({
      kind: "awf.lab-config/1",
      config: "evals/awf-lab.config.ts",
      local: "evals/awf-lab.local.json",
      loops: [],
    });
    expect(json.datasets.map((d: { name: string }) => d.name)).toEqual(
      expect.arrayContaining(["bench", "ds"]),
    );
    const values = JSON.parse(
      (await lab(where, ["config", "--dataset", "ds", "--case", "a", "--json"])).out,
    );
    expect(values.dataset.values).toContainEqual({
      name: "limits.workflow",
      value: "5m",
      from: "evals/ds/target.ts",
    });
    expect(values.case).toMatchObject({ name: "a" });
    expect(values.case.values).toContainEqual({
      name: "holdout",
      value: "yes",
      from: "evals/ds/cases/a/key.md",
    });
  });

  test("config checks every eval folder, a dataset's or not, and refuses with 2", async () => {
    const where = named();
    const spare = join(where.evals, "spare");
    mkdirSync(spare);
    writeFileSync(join(spare, "target.ts"), targetTs({ sandbox: { by: "nowhere" } }));
    writeFileSync(join(spare, "grading.ts"), gradingTs());
    const { code, err } = await lab(where, ["config"]);
    expect(code).toBe(2);
    expect(err).toContain("evals/spare/target.ts is not valid");
  });

  test("a sentences grader with an even count of voters is refused when grading.ts loads, not once its judge runs", async () => {
    const where = project(
      { a: {} },
      { judge: { harness: "claude", model: "claude-sonnet-5-5", voters: 4 } },
    );
    const { code, err } = await lab(where, ["config"]);
    expect(code).toBe(2);
    expect(err).toContain(
      "grading.ts: graders: sentences's voters is odd, from 1 to 9, so a majority decides: got 4",
    );
  });
});

describe("one grammar: -C, the shared flags and their JSON", () => {
  test("-C runs as if started in that folder; a relative path in a flag is read from there", async () => {
    const where = project({ a: {} });
    const fake = scripted({});
    const away = { ...where, root: where.top };
    const ran = await lab(away, ["-C", "project", "run", "--yes"], { runner: fake.runner });
    expect(ran.code).toBe(0);
    expect(fake.calls).toHaveLength(1);
    expect((await lab(away, ["runs", "-C", "project/evals"])).out).toContain("ds  1 case, 1 trial");
    const against = await lab(away, ["-C", "project", "run", "--yes", "--against", "missing"], {
      runner: fake.runner,
    });
    expect(against.err).toBe("awf-lab: --against missing: no such folder");
    expect((await lab(away, ["runs"])).err).toContain("no evals/ here or above");
  });

  test("run --dry-run --json prints the plan; --concurrency is the trials at once, over the local file's", async () => {
    const where = project({ a: {}, b: {} }, { concurrency: 3 });
    const fake = scripted({});
    const dry = await lab(where, ["run", "--dry-run", "--concurrency", "2", "--trials", "2"], {
      runner: fake.runner,
    });
    expect(dry.out).toContain("runs up to 2 trials at once");
    const json = JSON.parse(
      (await lab(where, ["run", "--dry-run", "--json", "--budget", "1"], { runner: fake.runner }))
        .out,
    );
    expect(json).toEqual({
      kind: "awf.lab-plan/1",
      command: "run",
      dataset: "ds",
      cases: [
        { case: "a", trials: 1 },
        { case: "b", trials: 1 },
      ],
      columns: 1,
      trials: 2,
      reused: 0,
      budget: 1,
      concurrency: 3,
    });
    expect(fake.calls).toHaveLength(0);
    expect((await lab(where, ["run", "--concurrency", "0"])).err).toBe(
      "awf-lab: --concurrency is a whole number from 1",
    );
  });

  test("--failed picks a case that errored, and never one known to fail", async () => {
    const where = project({
      a: {},
      b: {},
      c: {},
      known: { key: keyMd("expect:\n  ok: true\nknown-failing: true\n") },
    });
    const first = scripted({ a: [fail], b: [{ setupError: "no site" }], c: [pass], known: [fail] });
    await lab(where, ["run", "--yes"], { runner: first.runner });
    const again = scripted({});
    await lab(where, ["run", "--yes", "--failed"], { runner: again.runner });
    expect(again.seen.map((s) => s.name).sort()).toEqual(["a", "b"]);
  });

  test("score --cases and --tags pick within the run, together the cases that match both", async () => {
    const where = project(
      {
        a: keyWith("expect:\n  ok: true\ntags: [x]\n"),
        b: keyWith("expect:\n  ok: true\ntags: [x]\n"),
        c: keyWith("expect:\n  ok: true\n"),
      },
      { graders: [{ workflow: "graders/judge.ts" }] },
    );
    graderWorkflow(where, "judge");
    const fake = scripted({}, judged("passed", 0.25));
    await lab(where, ["run", "--yes", "--cases", "a,b"], { runner: fake.runner });
    for (const name of ["a", "b", "c"]) {
      writeFileSync(join(where.ds, "cases", name, "key/answer.json"), "{}");
    }
    const plan = async (argv: string[]) =>
      JSON.parse((await lab(where, ["score", "--dry-run", "--json", ...argv])).out).cases;
    expect(await plan([])).toEqual([
      { case: "a", trials: 1 },
      { case: "b", trials: 1 },
    ]);
    expect(await plan(["--cases", "b"])).toEqual([{ case: "b", trials: 1 }]);
    expect(await plan(["--cases", "a", "--tags", "x"])).toEqual([{ case: "a", trials: 1 }]);
    const refused = await lab(where, ["score", "--cases", "c"]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("ran no case c; its cases: a, b");
  });
});
