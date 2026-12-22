// Reads a definition's .md file: its frontmatter, then its text, cut into `##` sections.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Front, parseFront, type Text } from "./front";
import type { Tell } from "./problems";

/** A `##` heading, and the text under it. */
export type Section = Text & { title: string; line: number };

type Body = {
  /** Everything after the frontmatter. */
  body: Text;
  /** The line of the --- above it. */
  bodyLine: number;
  /** The text before the first section. */
  introduction: Text;
  sections: Section[];
};

export type DefinitionFile = Body & { path: string; front: Front };

/** A definition's file by its path. A relative path would follow where awf was typed, not the workflow. */
export function pathOf(file: URL): string {
  if (!(file instanceof URL) || file.protocol !== "file:")
    throw new Error(
      `a definition's file is beside its workflow, new URL("./agents/tester.md", import.meta.url); not ${String(file)}`,
    );
  return fileURLToPath(file);
}

/** The file at `path`; undefined when it can't be made out, which is told. */
export function readDefinition(path: string, tell: Tell): DefinitionFile | undefined {
  const lines = linesOf(path, tell);
  if (!lines) return undefined;
  if (lines[0]?.trimEnd() !== "---") {
    tell(1, "starts with its frontmatter: a line ---, YAML, and a line ---");
    return undefined;
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0) {
    tell(1, "its frontmatter has no closing ---");
    return undefined;
  }
  const front = parseFront(lines, end, tell);
  const body = front && bodyOf(lines, end + 1, tell);
  return body && { path, front, ...body };
}

function linesOf(path: string, tell: Tell): string[] | undefined {
  try {
    return readFileSync(path, "utf8")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    tell(1, code === "ENOENT" ? "there is no such file" : `can't be read: ${code}`);
    return undefined;
  }
}

/** A `##` heading outside a code block starts a section. Any other heading is text. */
function bodyOf(lines: string[], start: number, tell: Tell): Body | undefined {
  const headings = headingsIn(lines, start, tell);
  if (!headings) return undefined;
  const textOf = (from: number, to: number): Text => {
    let first = from;
    while (first < to && lines[first]!.trim() === "") first++;
    return {
      text: lines.slice(first, to).join("\n").trimEnd(),
      lineOf: (_, nth) => first + nth + 1,
    };
  };
  return {
    body: textOf(start, lines.length),
    bodyLine: start,
    introduction: textOf(start, headings[0]?.index ?? lines.length),
    sections: headings.map(({ title, index }, nth) => ({
      title,
      line: index + 1,
      ...textOf(index + 1, headings[nth + 1]?.index ?? lines.length),
    })),
  };
}

type Heading = { title: string; index: number };

/** The `##` headings outside code blocks; undefined when a block is never closed, which is told. */
function headingsIn(lines: string[], start: number, tell: Tell): Heading[] | undefined {
  const headings: Heading[] = [];
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = fenceOf(line);
    if (fence) {
      const end = lines.findIndex((each, later) => later > index && closes(each, fence));
      if (end >= 0) {
        index = end;
        continue;
      }
      if (!fence.indented) {
        // Every section below it would read as code.
        tell(index + 1, "this code block is never closed");
        return undefined;
      }
    }
    const title = /^##\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    if (title) headings.push({ title, index });
  }
  return headings;
}

type Fence = {
  marks: string;
  /** What follows the marks: a language, on the line that opens a block. */
  info: string;
  /** Four spaces in, it is a code block in a list, or only text when nothing closes it. */
  indented: boolean;
};

function fenceOf(line: string): Fence | undefined {
  const [, marks, info] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
  // ```inline``` on one line opens nothing.
  if (marks === undefined || (marks.startsWith("`") && info!.includes("`"))) return undefined;
  return { marks, info: info!.trim(), indented: /^(?: {4}|\t)/.test(line) };
}

function closes(line: string, opened: Fence): boolean {
  const fence = fenceOf(line);
  return (
    fence !== undefined &&
    fence.info === "" &&
    fence.indented === opened.indented &&
    fence.marks.startsWith(opened.marks)
  );
}
