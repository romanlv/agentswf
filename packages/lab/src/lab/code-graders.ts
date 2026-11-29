import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkVersion } from "../shared/version";
import { checkAnswer } from "./answer";
import { type DatasetInfo, graderSpecs } from "./dataset";
import { GRADING_FILE } from "./eval-files";
import type { LabGrader } from "./grading";

const HELPER = join(import.meta.dir, "../env/grade-helper.ts");

let requests = 0;

/**
 * Starts the grade helper in `root` on a request and reads its answer. Its output goes to a file,
 * never a pipe: a process the grader left running would hold a pipe open, and the lab would wait
 * on it after the kill.
 */
export async function runHelper(
  request: Record<string, unknown>,
  options: {
    root: string;
    work: string;
    env: Record<string, string>;
    timeoutMs: number;
    name: string;
  },
): Promise<Record<string, unknown>> {
  mkdirSync(options.work, { recursive: true });
  const stem = join(options.work, `helper-${options.name}-${process.pid}-${++requests}`);
  const file = `${stem}.json`;
  const out = `${stem}.out.json`;
  const said = `${stem}.err.txt`;
  writeFileSync(file, JSON.stringify({ ...request, out }));
  try {
    const child = Bun.spawn([process.execPath, HELPER, file], {
      cwd: options.root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: Bun.file(said),
      env: options.env,
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
    await child.exited;
    clearTimeout(timer);
    if (!existsSync(out)) {
      const last = existsSync(said)
        ? readFileSync(said, "utf8").trim().split("\n").at(-1)
        : undefined;
      throw new Error(
        child.signalCode
          ? `grader ${options.name} took longer than ${Math.round(options.timeoutMs / 1000)}s`
          : `grader ${options.name} exited ${child.exitCode}${last ? `: ${last}` : ""}`,
      );
    }
    return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
  } finally {
    for (const each of [file, out, said]) rmSync(each, { force: true });
  }
}

/**
 * The dataset's own code graders, each run in a Bun process started in `root`, your checkout, so
 * `grading.ts` resolves its imports there and never loads into the lab's process.
 */
export function codeGraders(dataset: DatasetInfo, root: string, timeoutMs: number): LabGrader[] {
  const file = join(dataset.evalDir, GRADING_FILE);
  return graderSpecs(dataset)
    .filter((spec) => spec.kind === "code")
    .map(({ name, version, readsFacts, onDemand }) => ({
      name,
      version,
      readsFacts,
      ...(onDemand ? { onDemand: true } : {}),
      async grade(input) {
        const answer = (await runHelper(
          {
            mode: "grade",
            file,
            name,
            input: {
              case: input.case,
              result: input.result ?? null,
              scratch: input.scratch,
              kept: input.kept,
              params: input.params,
            },
            facts: input.facts,
            stages: input.stages,
          },
          { root, work: input.work, env: input.env, timeoutMs, name },
        )) as { grade?: unknown; error?: string; version?: string };
        if (answer.version !== undefined && checkVersion(answer.version)) {
          throw new Error(`grader ${name}: ${checkVersion(answer.version)}`);
        }
        const withVersion = (error: Error) =>
          Object.assign(error, answer.version ? { version: answer.version } : {});
        if (answer.error !== undefined) throw withVersion(new Error(answer.error));
        try {
          return {
            ...checkAnswer(name, answer.grade),
            ...(answer.version ? { version: answer.version } : {}),
          };
        } catch (error) {
          throw withVersion(error as Error);
        }
      },
    }));
}
