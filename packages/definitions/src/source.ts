// A definition's .md file: its frontmatter, then its text.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Body, bodyOf } from "./markdown";
import { DefinitionError, refuse } from "./problems";
import { Report } from "./report";
import { parseFront, type Spot } from "./spot";

export type Source = Body & {
  path: string;
  /** Not yet held to a shape. */
  front: Spot;
  report: Report;
};

/**
 * What `define` makes of a file, if neither found a problem. Otherwise throws them all or, while the engine
 * is loading and gathers them, gives the error to throw once the definition is used.
 */
export function readDefinition<Defined>(
  file: URL,
  define: (source: Source) => Defined,
): Defined | DefinitionError {
  const path = pathOf(file);
  const report = new Report(path);
  try {
    const defined = define(readSource(path, report));
    report.throwIfWrong();
    return defined;
  } catch (error) {
    if (!(error instanceof DefinitionError)) throw error;
    refuse(error);
    return error;
  }
}

/** A relative path would follow where awf was typed, not the workflow. */
function pathOf(file: URL): string {
  if (!(file instanceof URL) || file.protocol !== "file:")
    throw new Error(
      `a definition's file is beside its workflow, new URL("./agents/tester.md", import.meta.url); not ${String(file)}`,
    );
  return fileURLToPath(file);
}

function readSource(path: string, report: Report): Source {
  const lines = linesOf(path, report);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (lines[0]?.trimEnd() !== "---")
    report.tell(1, "starts with its frontmatter: a line ---, YAML, and a line ---");
  else if (end < 0) report.tell(1, "its frontmatter has no closing ---");
  report.throwIfWrong();
  return { path, report, front: parseFront(lines, end, report), ...bodyOf(lines, end + 1, report) };
}

function linesOf(path: string, report: Report): string[] {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    report.tell(1, code === "ENOENT" ? "there is no such file" : `can't be read: ${code}`);
  }
  report.throwIfWrong();
  return text.replace(/^\uFEFF/, "").split(/\r?\n/);
}
