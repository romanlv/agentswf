import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type Type from "typebox";
import {
  type GradingFile,
  GradingFileSchema,
  type LabConfig,
  LabConfigSchema,
  type LocalFile,
  LocalFileSchema,
  passProblem,
  SETTINGS_PATTERNS,
  type TargetFile,
  TargetFileSchema,
} from "../format/settings";
import { checkSchema, describeProblems, explainProblems } from "../shared/validate";
import { Refusal } from "./refusal";

// The files a person writes for the lab: `target.ts` and `grading.ts` in an eval folder,
// `evals/awf-lab.config.ts`, and the one JSON file, `evals/awf-lab.local.json`. The TypeScript ones
// are read in the grade helper, in your checkout, which runs nothing they define; each comes back
// as JSON and is checked here, strictly.

export const TARGET_FILE = "target.ts";
export const GRADING_FILE = "grading.ts";
export const CONFIG_FILE = "awf-lab.config.ts";
export const LOCAL_FILE = "awf-lab.local.json";
/** The line `case new` writes into a stub `target.ts`; `run` refuses the file while it is there. */
export const STUB_LINE = "// awf-lab: a stub.";

/** Refuses the stub `case new` wrote, before anything loads it. */
export function refuseStub(file: string): void {
  if (readFileSync(file, "utf8").includes(STUB_LINE)) {
    throw new Refusal(
      `${file} is the stub awf-lab case new wrote: fill in its workflow and setup, then delete its first line`,
    );
  }
}

const HELPER = join(import.meta.dir, "../env/grade-helper.ts");
/** How long the helper may take to load the files: they define, and should run nothing. */
const DESCRIBE_MS = 120_000;

/** Where the helper runs: your checkout, its environment, and a folder for its request. */
export type HelperPlace = { root: string; env: Record<string, string>; tmp: string };

type Described = { target?: unknown; grading?: unknown; lab?: unknown };

/** Loads the TypeScript files in the helper, as JSON; refused naming the first that doesn't load. */
export function describeFiles(
  files: { target?: string; grading?: string; lab?: string },
  place: HelperPlace,
): Described {
  const work = mkdtempSync(join(place.tmp, "awf-lab-describe-"));
  try {
    const request = join(work, "request.json");
    const out = join(work, "out.json");
    writeFileSync(request, JSON.stringify({ mode: "describe", files, out }));
    const child = Bun.spawnSync([process.execPath, HELPER, request], {
      cwd: place.root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      env: place.env,
      timeout: DESCRIBE_MS,
    });
    if (!existsSync(out)) {
      const said = child.stderr.toString().trim().split("\n").at(-1);
      const named = Object.values(files).join(", ");
      throw new Refusal(
        child.signalCode
          ? `${named} took longer than ${DESCRIBE_MS / 1000}s to load: a file the lab reads should define, not run`
          : `${named} did not load${said ? `: ${said}` : ""}`,
      );
    }
    const answer = JSON.parse(readFileSync(out, "utf8")) as Described & { error?: string };
    if (answer.error !== undefined) throw new Refusal(answer.error);
    return answer;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function checked<S extends Type.TSchema>(
  schema: S,
  file: string,
  noun: string,
  raw: unknown,
): Type.Static<S> {
  const result = checkSchema(schema, raw);
  if (!result.ok) {
    const problems = explainProblems(result.problems, {
      schema,
      value: raw,
      noun,
      patterns: SETTINGS_PATTERNS,
    });
    throw new Refusal(describeProblems(file, problems));
  }
  return result.value;
}

/** The fields `target.ts` no longer takes, each with what replaced it. */
const GONE_TARGET_FIELDS: Readonly<Record<string, string>> = {
  agentReach:
    "it is sandbox.network: its network is agents, and webSearch and sockets (now a list of socket paths) moved with it",
  timeout: "it is limits.workflow",
  setupTimeout: "it is limits.setup for setup and limits.after for evidence and cleanup",
  realHosts: "it is sandbox.network.code",
};

/** What an old `sandbox` string or `{ lab }` is now. */
function goneSandbox(sandbox: unknown): string | undefined {
  if (sandbox === "workflow") return 'sandbox "workflow" is sandbox: { by: "workflow" }';
  if (typeof sandbox === "string")
    return `sandbox ${JSON.stringify(sandbox)}: sandbox is an object, { by: "lab" } or { by: "workflow" }`;
  if (sandbox && typeof sandbox === "object" && "lab" in sandbox) {
    return 'sandbox { lab: "srt" } is sandbox: { by: "lab", provider: "srt" }, the default, so it may be left out';
  }
  return undefined;
}

export function checkTargetFile(file: string, raw: unknown): TargetFile {
  if (raw && typeof raw === "object") {
    const gone = Object.keys(raw).find((field) => field in GONE_TARGET_FIELDS);
    if (gone)
      throw new Refusal(`${file}: defineTarget takes no ${gone}: ${GONE_TARGET_FIELDS[gone]}`);
    const sandbox = goneSandbox((raw as { sandbox?: unknown }).sandbox);
    if (sandbox) throw new Refusal(`${file}: ${sandbox}`);
  }
  const target = checked(TargetFileSchema, file, "defineTarget", raw);
  const read = readProblem(target.sandbox);
  if (read) throw new Refusal(`${file}: ${read}`);
  return target;
}

/** Why `sandbox.read` can't be taken: it is the box's, and names folders beside `target.ts`. */
function readProblem(sandbox: TargetFile["sandbox"]): string | undefined {
  const read = sandbox?.read ?? [];
  if (read.length > 0 && sandbox?.by === "workflow") {
    return 'sandbox.read is what the lab\'s box reads, and needs by: "lab": under by: "workflow", the workflow\'s own sandboxes say what its agents read';
  }
  const absolute = read.find((path) => isAbsolute(path) || path.startsWith("~"));
  if (absolute) {
    return `sandbox.read ${absolute}: give a path relative to target.ts, such as ../../../other-checkout`;
  }
  return undefined;
}

export function checkGradingFile(file: string, raw: unknown): GradingFile {
  const grading = checked(GradingFileSchema, file, "defineGrading", raw);
  const pass = passProblem(grading.pass);
  if (pass) throw new Refusal(`${file}: ${pass}`);
  const seen = new Set<string>();
  for (const grader of grading.graders ?? []) {
    if (seen.has(grader.name)) {
      throw new Refusal(
        grader.grader === "sentences" && grader.name === "sentences"
          ? `${file}: graders: a second sentences needs its own name: sentences({ name: "…", … })`
          : `${file}: graders: ${grader.name} is named twice; give each its own name`,
      );
    }
    seen.add(grader.name);
    // The judge refuses an even count only once it runs, after the trials are paid for.
    if (grader.grader === "sentences" && grader.voters !== undefined && grader.voters % 2 === 0) {
      throw new Refusal(
        `${file}: graders: ${grader.name}'s voters is odd, from 1 to 9, so a majority decides: got ${grader.voters}`,
      );
    }
  }
  return grading;
}

export function checkLabConfig(file: string, raw: unknown): LabConfig {
  return checked(LabConfigSchema, file, "defineLab", raw);
}

/**
 * The local file, read only while git ignores it: it holds private names and paths, and an
 * untracked file isn't enough, since `git add -A` would commit it.
 */
export function readLocalFile(file: string): LocalFile {
  const folder = join(file, "..");
  const ignored = Bun.spawnSync(["git", "check-ignore", "-q", file], {
    cwd: folder,
    stdout: "ignore",
    stderr: "pipe",
    stdin: "ignore",
  });
  // 1 is "not ignored"; anything else is git failing, as in a worktree whose repository moved.
  if (ignored.exitCode !== 0 && ignored.exitCode !== 1) {
    const said = ignored.stderr.toString().trim();
    const moved = /not a git repository|does not point to a valid repository/.test(said)
      ? "; a worktree whose repository moved: git worktree repair"
      : "";
    throw new Refusal(
      `git check-ignore fails in ${folder} (exit ${ignored.exitCode})${said ? `: ${said}` : ""}; the lab asks git whether ${LOCAL_FILE} is ignored${moved}`,
    );
  }
  if (ignored.exitCode !== 0) {
    throw new Refusal(
      `${file} is not ignored by git, and the lab reads it only then: add ${LOCAL_FILE} to evals/.gitignore`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Refusal(`${file}: ${(error as Error).message}`);
  }
  return checked(LocalFileSchema, file, LOCAL_FILE, raw);
}
