// The text under a definition's frontmatter, cut into `##` sections.
import type { Report } from "./report";

/** A text an agent or a model is told. */
export type Text = {
  text: string;
  /** Tells what is wrong with `written`, on the `nth` line of the text. */
  tell(problem: string, written: string, nth: number): void;
};

/** A `##` heading, and the text under it. */
export type Section = Text & { title: string; line: number };

export type Body = {
  /** All of it. */
  body: Text;
  /** The line of the --- above it. */
  bodyLine: number;
  /** The text before the first section. */
  introduction: Text;
  sections: Section[];
};

/** A `##` heading outside a code block starts a section. Any other heading is text. */
export function bodyOf(lines: readonly string[], start: number, report: Report): Body {
  const headings = headingsIn(lines, start, report);
  const textOf = (from: number, to = lines.length): Text => {
    let first = from;
    while (first < to && lines[first]!.trim() === "") first++;
    return {
      text: lines.slice(first, to).join("\n").trimEnd(),
      tell: (problem, _, nth) => report.tell(first + nth + 1, problem),
    };
  };
  return {
    body: textOf(start),
    bodyLine: start,
    introduction: textOf(start, headings[0]?.index),
    sections: headings.map(({ title, index }, nth) => ({
      title,
      line: index + 1,
      ...textOf(index + 1, headings[nth + 1]?.index),
    })),
  };
}

type Heading = { title: string; index: number };

function headingsIn(lines: readonly string[], start: number, report: Report): Heading[] {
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
        report.tell(index + 1, "this code block is never closed");
        report.throwIfWrong();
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
