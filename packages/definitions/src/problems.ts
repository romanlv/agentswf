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

/** A definition's file that is wrong, or doesn't fit the code that reads it. */
export class DefinitionError extends Error {
  /** Each once, by file and line: two modules may read one file, and two events tell one section. */
  readonly problems: readonly DefinitionProblem[];

  constructor(problems: readonly DefinitionProblem[]) {
    const once = new Map(problems.map((each) => [JSON.stringify(each), each]));
    const sorted = [...once.values()].sort(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
    );
    super(sorted.map(problemLine).join("\n"));
    this.name = "DefinitionError";
    this.problems = sorted;
  }
}

/** `agents/tester.md:12: …`, its path as typed from here. */
function problemLine({ file, line, problem }: DefinitionProblem): string {
  const from = relative(process.cwd(), file);
  const path = from.startsWith("..") || isAbsolute(from) ? file : from;
  return `${path}:${line}: ${problem}`;
}

/** What a file names that only the engine can check. */
export type OperatorName =
  | { kind: "runtime"; runtime: RuntimeSelection }
  | { kind: "skill"; skill: SkillSource }
  /** A router's decision model. */
  | { kind: "model"; model: string }
  /** For its cron and zone. */
  | { kind: "timetable"; timetable: Schedule };

export type NamedAt = { file: string; line: number; name: OperatorName };

export type Collected = { problems: DefinitionProblem[]; names: NamedAt[] };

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

/** Hands the engine a name to check, if it is loading. */
export function noteName(name: NamedAt): void {
  collecting?.names.push(name);
}

/** Throws what is wrong with a file or, while the engine is loading, leaves it to the engine. */
export function refuse(error: DefinitionError): void {
  if (!collecting) throw error;
  collecting.problems.push(...error.problems);
}
