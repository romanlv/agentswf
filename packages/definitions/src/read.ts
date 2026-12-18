// What reading an agent's file and a router's have in common.
import { type DefinitionFile, pathOf, readDefinition } from "./file";
import { type DefinitionProblem, refuse, type Tell } from "./problems";

/** What a file defines or, when it is wrong and the engine is loading, what to throw once it is used. */
export type Read<Defined> = { value: Defined; fail?: undefined } | { fail: () => never };

/**
 * Reads a file, and gives what `parse` makes of it if neither told a problem. Otherwise throws them all, or
 * leaves them to the engine.
 */
export function readChecked<Defined>(
  file: URL,
  parse: (file: DefinitionFile, tell: Tell) => Defined | undefined,
): Read<Defined> {
  const path = pathOf(file);
  // Each once: two events that do one section have its mistakes in common.
  const problems = new Map<string, DefinitionProblem>();
  const tell: Tell = (line, problem) =>
    void problems.set(`${line} ${problem}`, { file: path, line, problem });
  const read = readDefinition(path, tell);
  const value = read && parse(read, tell);
  if (value !== undefined && problems.size === 0) return { value };
  return { fail: refuse([...problems.values()].sort((a, b) => a.line - b.line)) };
}
