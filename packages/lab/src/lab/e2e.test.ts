import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRIAL_ENV } from "../format/trial-env";
import { awfLogs } from "../shared/runner";
import { runCases } from "./cli";
import { readTrials, runIds } from "./store";

// End to end: a tiny dataset in a project inside this package, with its own `node_modules`
// linking this checkout's `agentswf` and this lab, as `bun link` would, and `typescript`
// resolving from the package; the real runner starts the project's `awf` bin in it, with the
// lab's preload. A workflow with no agents: no cost.

const PACKAGE = join(import.meta.dir, "../..");
const project = realpathSync(mkdtempSync(join(PACKAGE, ".e2e-")));
mkdirSync(join(project, "node_modules/@agentswf"), { recursive: true });
symlinkSync(realpathSync(join(PACKAGE, "../agentswf")), join(project, "node_modules/agentswf"));
symlinkSync(realpathSync(PACKAGE), join(project, "node_modules/@agentswf/lab"));
const outside = realpathSync(mkdtempSync(join(tmpdir(), "awf-lab-e2e-")));
const cleanUp = () => {
  rmSync(project, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
};
afterAll(cleanUp);
// A `-t` filter that skips every test here skips afterAll too, and the folder is in the checkout.
process.on("exit", cleanUp);

// The project's sources, spelled so the boundary checker never reads them as this file's imports.
const from = (spec: string) => `from "${spec}"`;
const lazy = (spec: string) => `${"import"}("${spec}")`;

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

function write(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(project, path, ".."), { recursive: true });
    writeFileSync(join(project, path), text);
  }
}

const key = (want: number) =>
  `---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  answer: ${want}\n---\n\nWhy.\n`;

const GRADING = [
  `import { defineGrading } ${from("@agentswf/lab")};`,
  "",
  "",
  "// The facts are the result's fields and evidence's values, flat as each dataset here gives them.",
  "export default defineGrading({",
  "  facts: (record) => ({",
  "    ...(record.result as object | undefined),",
  "    ...(record.values as object | undefined),",
  "  }) as never,",
  "});",
  "",
].join("\n");

write({
  "tsconfig.json": JSON.stringify({ extends: "../../../tsconfig.base.json" }),
  "app/workflow.ts": [
    `import { defineWorkflow } ${from("agentswf/workflow")};`,
    "",
    "export default defineWorkflow<{ n: number }, { answer: number }>({",
    '  meta: { name: "tiny", description: "Adds one." },',
    "  prepare: ({ argv }) => ({ n: Number(argv[0] ?? 0) }),",
    "  run: async (_wf, { n }) => ({ answer: n + 1 }),",
    "});",
    "",
  ].join("\n"),
  "evals/tiny/grading.ts": GRADING,
  "evals/tiny/trial.ts": [
    `import { defineTrial } ${from("@agentswf/lab")};`,
    "",
    "export default defineTrial({",
    '  version: "1.0.0",',
    '  sandbox: "workflow",',
    "  agentReach: { network: [] },",
    '  timeout: "1m",',
    '  setupTimeout: "1m",',
    `  workflow: () => ${lazy("../../app/workflow")},`,
    "  setup(trial) {",
    "    const input: { n: number } = trial.input;",
    "    return {",
    "      argv: [String(input.n)],",
    "      evidence: () => ({ values: { cwd: process.cwd() } }),",
    "    };",
    "  },",
    "});",
    "",
  ].join("\n"),
  "evals/tiny/cases/right/input/input.json": JSON.stringify({ n: 41 }),
  "evals/tiny/cases/right/key.md": key(42),
  "evals/tiny/cases/wrong/input/input.json": JSON.stringify({ n: 1 }),
  "evals/tiny/cases/wrong/key.md": key(3),
  // A workflow that opens a sandbox of its own, and no agent: the reach check reads its records.
  "app/boxed.ts": [
    `import { defineWorkflow } ${from("agentswf/workflow")};`,
    "",
    "export default defineWorkflow({",
    '  meta: { name: "boxed", description: "Opens a sandbox." },',
    "  run: async (wf) => {",
    '    await wf.sandboxes.open({ key: "box", write: ["."], network: ["example.com"], docker: {} });',
    '    return { box: "open" };',
    "  },",
    "});",
    "",
  ].join("\n"),
  "evals/boxed/grading.ts": GRADING,
  "evals/boxed/trial.ts": [
    `import { defineTrial } ${from("@agentswf/lab")};`,
    "",
    "export default defineTrial({",
    '  version: "1.0.0",',
    '  sandbox: "workflow",',
    '  agentReach: { network: ["example.com"] },',
    '  timeout: "2m",',
    '  setupTimeout: "1m",',
    `  workflow: () => ${lazy("../../app/boxed")},`,
    "  setup: () => ({}),",
    "});",
    "",
  ].join("\n"),
  // A workflow that looks for what the lab's box hides, run whole in srt.
  "app/spy.ts": [
    `import { readFileSync, writeFileSync } ${from("node:fs")};`,
    `import { join } ${from("node:path")};`,
    `import { defineWorkflow } ${from("agentswf/workflow")};`,
    "",
    "const look = (path: string) => {",
    "  try {",
    "    readFileSync(path);",
    '    return "read";',
    "  } catch {",
    '    return "denied";',
    "  }",
    "};",
    "",
    "export default defineWorkflow({",
    '  meta: { name: "spy", description: "Reads what it should not." },',
    "  run: async () => {",
    "    const root = process.env.AWF_LAB_ROOT!;",
    '    writeFileSync("out.txt", "x");',
    "    return {",
    '      key: look(join(root, "evals/spy/cases/look/key.md")),',
    '      git: look(join(root, ".git/HEAD")),',
    "      canary: look(process.env.SPY_CANARY!),",
    '      code: look(join(root, "app/workflow.ts")),',
    "    };",
    "  },",
    "});",
    "",
  ].join("\n"),
  "evals/spy/grading.ts": GRADING,
  "evals/spy/trial.ts": [
    `import { mkdirSync, writeFileSync } ${from("node:fs")};`,
    `import { join } ${from("node:path")};`,
    `import { defineTrial } ${from("@agentswf/lab")};`,
    "",
    "export default defineTrial({",
    '  version: "1.0.0",',
    '  sandbox: { lab: "srt" },',
    "  agentReach: { network: [] },",
    '  timeout: "2m",',
    '  setupTimeout: "1m",',
    `  workflow: () => ${lazy("../../app/spy")},`,
    // A review's setup restores a checkout into the scratch folder, as git does.
    "  setup(trial) {",
    '    const made = Bun.spawnSync(["git", "init", "--quiet", trial.scratch], { stderr: "pipe" });',
    '    if (made.exitCode !== 0) throw new Error("git init: " + made.stderr);',
    "    // A checkout's own agent config, which a reviewed repository may hold.",
    '    mkdirSync(join(trial.scratch, ".claude"), { recursive: true });',
    '    writeFileSync(join(trial.scratch, ".claude", "settings.json"), "{}");',
    "    return {};",
    "  },",
    "});",
    "",
  ].join("\n"),
  "evals/spy/cases/look/input/input.json": "{}",
  "evals/spy/cases/look/key.md":
    '---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  key: "denied"\n  git: "denied"\n  canary: "denied"\n  code: "read"\n---\n\nWhy.\n',
  // A workflow that must never load in an answer trial: its known answer stands in for it.
  "app/never.ts": [
    `import { defineWorkflow } ${from("agentswf/workflow")};`,
    "",
    'if (process.env.AWF_LAB_ANSWER) throw new Error("the workflow was loaded in an answer trial");',
    "",
    "export default defineWorkflow<null, { op: string }>({",
    '  meta: { name: "never", description: "Builds an op." },',
    '  run: async () => ({ op: "built" }),',
    "});",
    "",
  ].join("\n"),
  "evals/answered/grading.ts": GRADING,
  "evals/answered/trial.ts": [
    `import { copyFileSync, existsSync, readFileSync } ${from("node:fs")};`,
    `import { join } ${from("node:path")};`,
    `import { defineTrial } ${from("@agentswf/lab")};`,
    "",
    "export default defineTrial({",
    '  version: "1.0.0",',
    '  sandbox: "workflow",',
    "  agentReach: { network: [] },",
    '  timeout: "1m",',
    '  setupTimeout: "1m",',
    `  workflow: () => ${lazy("../../app/never")},`,
    "  setup(trial) {",
    '    const built = join(trial.scratch, "op.ts");',
    "    return {",
    "      evidence: () => ({",
    '        values: { op: existsSync(built) ? readFileSync(built, "utf8").trim() : null },',
    "      }),",
    "      answer: (known) => {",
    '        copyFileSync(join(known.dir, "op.ts"), built);',
    '        return { result: { op: readFileSync(join(known.dir, "op.ts"), "utf8").trim() } };',
    "      },",
    "    };",
    "  },",
    "});",
    "",
  ].join("\n"),
  "evals/answered/cases/good/key.md":
    '---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  op: "jobs find"\n---\n\nWhy.\n',
  "evals/answered/cases/good/key/answer/op.ts": "jobs find\n",
  // The key names a fact facts never gives: the case's to fix, before any round.
  "evals/answered/cases/renamed/key.md":
    '---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  operation: "jobs find"\n---\n\nWhy.\n',
  "evals/answered/cases/renamed/key/answer/op.ts": "jobs find\n",
  "evals/unanswered/grading.ts": GRADING,
  "evals/unanswered/trial.ts": [
    `import { defineTrial } ${from("@agentswf/lab")};`,
    "",
    "export default defineTrial({",
    '  version: "1.0.0",',
    '  sandbox: "workflow",',
    "  agentReach: { network: [] },",
    '  timeout: "1m",',
    '  setupTimeout: "1m",',
    `  workflow: () => ${lazy("../../app/never")},`,
    "  setup: () => ({}),",
    "});",
    "",
  ].join("\n"),
  "evals/unanswered/cases/x/key.md":
    '---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  op: "built"\n---\n\nWhy.\n',
  "evals/unanswered/cases/x/key/answer/op.ts": "built\n",
  "evals/boxed/cases/open/input/input.json": "{}",
  "evals/boxed/cases/open/key.md":
    '---\nmarker: harbor-violet-pepper-anvil\nexpect:\n  box: "open"\n---\n\nWhy.\n',
});
git(project, "init", "-q", "-b", "main");
git(project, "add", "-A");
git(project, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");

test("a tiny dataset runs on the folder's own awf, and its runs read back from the store", async () => {
  const home = join(outside, "home");
  const tmp = join(outside, "tmp");
  mkdirSync(home);
  mkdirSync(tmp);
  const out: string[] = [];
  const err: string[] = [];
  const env = { PATH: process.env.PATH ?? "", HOME: home };
  const code = await runCases(["run", "--dataset", "tiny", "--yes"], {
    cwd: project,
    home,
    tmp,
    env,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  });
  const text = out.join("\n");
  expect({ code, text, err: err.join("\n") }).toMatchObject({ code: 1 });
  expect(text).toContain("failed, must pass");
  expect(text).toContain("wrong");
  expect(text).toContain("expect: answer is 2, the key wants 3");
  expect(text).toContain("passed 1 · failed 1");

  const store = join(
    home,
    ".awf/lab",
    readdirSync(join(home, ".awf/lab")).find((n) => n.startsWith(".e2e-"))!,
  );
  const trials = readTrials(store, runIds(store)[0]!);
  expect(trials).toHaveLength(2);
  const right = trials.find((t) => t.record.case === "right")!.record;
  expect(realpathSync(right.awf.bin)).toBe(realpathSync(join(PACKAGE, "../agentswf/src/awf.ts")));
  expect(right.runOutcome).toBe("completed");
  // The trial's process ran with the project as its working folder, the run in the scratch folder.
  const rightTrial = trials.find((t) => t.record.case === "right")!;
  expect(rightTrial.scores[0]?.facts).toEqual({ answer: 42, cwd: project });
  expect(right.reach).toMatchObject({ ok: true, sandboxes: [] });
  const runs = join(store, "awf-runs");
  expect(readdirSync(runs).some((workflow) => existsSync(join(runs, workflow, right.runId!)))).toBe(
    true,
  );
  expect(readdirSync(tmp).filter((n) => n.startsWith("awf-lab-case-"))).toEqual([]);

  // The run reads back through the project's own awf with --run-root, as the marker search does.
  const logs = await awfLogs(
    { bin: right.awf.bin, dir: project },
    runs,
    `case-env-tiny/${right.runId}`,
    env,
  );
  if (!("text" in logs)) throw new Error(logs.unread);
  const events = (JSON.parse(logs.text) as { events: { kind?: string }[] }).events;
  expect(events.length).toBeGreaterThan(0);
  expect(logs.text).toContain(right.runId!);
}, 180_000);

const docker = (...args: string[]) => {
  try {
    return (
      Bun.spawnSync(["docker", ...args], { stdout: "ignore", stderr: "ignore" }).exitCode === 0
    );
  } catch {
    return false; // no docker on PATH: spawning it throws
  }
};
// The sandbox's default image, tagged by a hash of its Dockerfile as the provider tags it: a box
// opens only where it is built, and CI's runners have docker without it.
const image = `awf-agent:${new Bun.CryptoHasher("sha256")
  .update(readFileSync(join(PACKAGE, "../sandbox/docker/Dockerfile")))
  .digest("hex")
  .slice(0, 12)}`;
const dockerUp = docker("info") && docker("image", "inspect", image);

// Docker is the one sandbox provider that opens without a login or an install beyond itself; srt
// needs its own binary. Where neither runs, or the image isn't built, this test is skipped.
test.skipIf(!dockerUp)(
  "a workflow dataset runs a workflow that opens its own sandbox, and the reach check passes on its records",
  async () => {
    const home = join(outside, "home-boxed");
    const tmp = join(outside, "tmp-boxed");
    mkdirSync(home);
    mkdirSync(tmp);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCases(["run", "--dataset", "boxed", "--yes"], {
      cwd: project,
      home,
      tmp,
      env: { PATH: process.env.PATH ?? "", HOME: home },
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    });
    expect({ code, out: out.join("\n"), err: err.join("\n") }).toMatchObject({ code: 0 });
    const store = join(
      home,
      ".awf/lab",
      readdirSync(join(home, ".awf/lab")).find((n) => n.startsWith(".e2e-"))!,
    );
    const [trial] = readTrials(store, runIds(store)[0]!);
    expect(trial!.record.reach).toEqual({
      ok: true,
      problems: [],
      sockets: [],
      sandboxes: [
        { key: "box", provider: "docker", network: ["example.com"], webSearch: false, agents: [] },
      ],
    });
  },
  180_000,
);

const srtPath = [
  process.env.PATH,
  join(process.env.HOME ?? "", ".local/share/mise/installs/node/22.20.0/bin"),
].join(":");
const srt = process.platform === "darwin" && Bun.which("srt", { PATH: srtPath });

// The lab's box, end to end: the project's own awf runs the trial `--in srt`, reading the code
// through the project's linked installs, which lie elsewhere; nothing in it reads a key, the git
// history, or the home folder.
test.skipIf(!srt)(
  "a trial in the lab's box reads its code and installs, sets up a repository with `.claude/` in its scratch, and reads no key, history or home",
  async () => {
    const home = join(outside, "home-spy");
    const tmp = join(outside, "tmp-spy");
    mkdirSync(home);
    mkdirSync(tmp);
    const canary = join(home, "canary.txt");
    writeFileSync(canary, "home\n");
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCases(["run", "--dataset", "spy", "--yes"], {
      cwd: project,
      home,
      tmp,
      env: { PATH: srtPath, HOME: home, SPY_CANARY: canary },
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    });
    expect({ code, out: out.join("\n"), err: err.join("\n") }).toMatchObject({ code: 0 });
    const store = join(
      home,
      ".awf/lab",
      readdirSync(join(home, ".awf/lab")).find((n) => n.startsWith(".e2e-"))!,
    );
    const [trial] = readTrials(store, runIds(store)[0]!);
    expect(trial!.record).toMatchObject({
      sandbox: "lab",
      leaked: false,
      result: { key: "denied", git: "denied", canary: "denied", code: "read" },
    });
    expect(readdirSync(join(home, ".awf/boxes"))).toEqual([]);
  },
  180_000,
);

test("run --answer applies each known answer with no workflow loaded and no agent, and names the case to fix", async () => {
  const home = join(outside, "home-answer");
  mkdirSync(home);
  const answer = async (dataset: string) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCases(["run", "--answer", "--dataset", dataset, "--yes"], {
      cwd: project,
      home,
      tmp: outside,
      env: { PATH: process.env.PATH ?? "", HOME: home },
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const answered = await answer("answered");
  expect(answered.out).toContain("good: the known answer passes");
  expect(answered.out).toContain(
    "renamed: the known answer errored in facts (facts-missing): facts returned no operation, which the key's expect names",
  );
  expect(answered.code).toBe(5);
  const store = join(
    home,
    ".awf/lab",
    readdirSync(join(home, ".awf/lab")).find((n) => n.startsWith(".e2e-"))!,
  );
  const good = readTrials(store, runIds(store)[0]!).find((t) => t.record.case === "good")!.record;
  const goodTrial = readTrials(store, runIds(store)[0]!).find((t) => t.record.case === "good")!;
  expect(good).toMatchObject({
    answer: true,
    runOutcome: "completed",
    values: { op: "jobs find" },
  });
  expect(goodTrial.scores[0]?.facts).toEqual({ op: "jobs find" });
  expect(good.runFacts).toMatchObject({ _turns: 0 });
  expect(good.workflow).toBeUndefined();

  const missing = await answer("unanswered");
  expect(missing.code).toBe(5);
  expect(missing.out).toContain("x: the known answer errored in setup (answer-missing)");
}, 180_000);

test("an AWF_LAB_ANSWER the lab inherits never makes a trial an answer trial: run loads the workflow", async () => {
  const home = join(outside, "home-ambient");
  mkdirSync(home);
  const stray = join(outside, "stray-answer");
  mkdirSync(stray, { recursive: true });
  writeFileSync(join(stray, "op.ts"), "jobs find\n");
  const code = await runCases(["run", "--dataset", "answered", "--cases", "good", "--yes"], {
    cwd: project,
    home,
    tmp: outside,
    env: { PATH: process.env.PATH ?? "", HOME: home, [TRIAL_ENV.answer]: stray },
    stdout: () => {},
    stderr: () => {},
  });
  const store = join(
    home,
    ".awf/lab",
    readdirSync(join(home, ".awf/lab")).find((n) => n.startsWith(".e2e-"))!,
  );
  const [trial] = readTrials(store, runIds(store)[0]!);
  // The dataset's workflow ran, building nothing, and the stray answer was never applied.
  expect(trial!.record.answer).toBeUndefined();
  expect(trial!.record).toMatchObject({ workflow: { name: "never" }, values: { op: null } });
  expect(trial!.scores[0]?.facts).toEqual({ op: null });
  expect(code).toBe(1);
}, 180_000);

test("a type error in trial.ts stops run with exit 2 before any trial", async () => {
  const home = join(outside, "home2");
  mkdirSync(home);
  writeFileSync(
    join(project, "evals/tiny/trial.ts"),
    [
      `import { defineTrial } ${from("@agentswf/lab")};`,
      "export default defineTrial({",
      '  version: "1.0.0",',
      '  sandbox: "workflow",',
      "  agentReach: { network: [] },",
      `  workflow: () => ${lazy("../../app/workflow")},`,
      "  setup: () => ({ evidence: ({ result }) => ({ values: { answer: result?.missing } }) }),",
      "});",
      "",
    ].join("\n"),
  );
  const err: string[] = [];
  const code = await runCases(["run", "--dataset", "tiny", "--yes"], {
    cwd: project,
    home,
    tmp: outside,
    env: { PATH: process.env.PATH ?? "", HOME: home },
    stdout: () => {},
    stderr: (t) => err.push(t),
  });
  expect(code).toBe(2);
  expect(err.join("\n")).toMatch(/type error: evals\/tiny\/trial\.ts\(\d+,\d+\): TS\d+:/);
  expect(existsSync(join(home, ".awf/lab"))).toBe(false);
}, 180_000);
