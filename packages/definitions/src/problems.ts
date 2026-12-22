// What is wrong in a definition's file, and who is told. Read on its own, a wrong file throws; while the
// engine loads a workflow its problems are collected instead, so every file's are told at once. Loads no
// YAML parser: the engine imports this for every workflow.
import { isAbsolute, relative } from "node:path";
import type { RuntimeSelection, Schedule, SkillSource } from "@agentswf/contract/workflow";

export type DefinitionProblem = {
  /** The file's absolute path. */
  file: string;
  line: number;
  problem: string;
};

export type Tell = (line: number, problem: string) => void;

/** A definition's file that is wrong, or doesn't fit the code that reads it. */
export class DefinitionError extends Error {
  readonly problems: readonly DefinitionProblem[];

  constructor(problems: readonly DefinitionProblem[]) {
    super(problems.map(problemLine).join("\n"));
    this.name = "DefinitionError";
    this.problems = problems;
  }
}

/** `agents/tester.md:12: …`, its path as typed from here. */
export function problemLine({ file, line, problem }: DefinitionProblem): string {
  const from = relative(process.cwd(), file);
  const path = from.startsWith("..") || isAbsolute(from) ? file : from;
  return `${path}:${line}: ${problem}`;
}

/** What a file names that only the engine can check. */
export type OperatorName = { file: string; line: number } & (
  | { runtime: RuntimeSelection }
  | { skill: SkillSource }
  /** A router's decision model. */
  | { model: string }
  /** A timetable, for its cron and zone. */
  | { timetable: Schedule }
);

export type Collected = { problems: DefinitionProblem[]; names: OperatorName[] };

let collecting: Collected | undefined;

/**
 * Runs `load`, gathering what the files it reads get wrong. awf loads one workflow per process: a second
 * load of the same module reads no file again, and would gather nothing.
 */
export async function collect<T>(load: (into: Collected) => Promise<T>): Promise<T> {
  const outer = collecting;
  const into: Collected = { problems: [], names: [] };
  collecting = into;
  try {
    return await load(into);
  } finally {
    collecting = outer;
  }
}

/** Notes a name for the engine to check, if it is loading. */
export function noteName(name: OperatorName): void {
  collecting?.names.push(name);
}

/** Throws what is wrong or, while the engine is loading, notes it and gives what throws it later. */
export function refuse(problems: DefinitionProblem[]): () => never {
  const error = new DefinitionError(problems);
  if (!collecting) throw error;
  collecting.problems.push(...problems);
  return () => {
    throw error;
  };
}
