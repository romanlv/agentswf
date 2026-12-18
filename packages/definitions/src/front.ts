// The YAML at the top of a definition's file: its values, the line each is on, and what YAML would quietly
// make of a text that was meant as it stands.
import {
  type Document,
  isScalar,
  LineCounter,
  type Node,
  type Pair,
  parseDocument,
  visit,
} from "yaml";
import type { Tell } from "./problems";

/** A value, and the line of the file it is on. */
export type At<T> = { value: T; line: number };

/** A text an agent or a model is told. */
export type Text = {
  text: string;
  /** The line of the file that `written`, on the `nth` line of the text, is on. */
  lineOf(written: string, nth: number): number;
};

export type Front = {
  value: unknown;
  /** The line a value starts on, or its nearest parent's. */
  lineOf(...path: Path): number;
  keyLineOf(...path: Path): number;
  /** The text at `path`, which `called` names when there is none, or when YAML cuts it short. */
  textAt(called: string, ...path: Path): Text;
};

type Path = (string | number)[];

/** Parses the frontmatter, from the file's second line to before `end`; undefined when it isn't sound YAML. */
export function parseFront(lines: readonly string[], end: number, tell: Tell): Front | undefined {
  const counter = new LineCounter();
  // A blank first line, so the parser's lines are the file's.
  const yaml = parseDocument(`\n${lines.slice(1, end).join("\n")}`, {
    lineCounter: counter,
    // Its warnings are told as problems, and not to the process too.
    logLevel: "error",
  });
  const wrong = [...yaml.errors, ...yaml.warnings];
  for (const error of wrong) {
    const line = error.linePos?.[0].line ?? 1;
    const quote = /:\s+[{[!*&]/.test(lines[line - 1] ?? "") ? `; ${QUOTE}` : "";
    tell(line, `${error.message.split("\n")[0]!.replace(/ at line .*$/, "")}${quote}`);
  }
  if (wrong.length > 0) return undefined;

  const lineOfNode = (node: unknown) => {
    const range = (node as Node | undefined)?.range;
    return range ? counter.linePos(range[0]).line : undefined;
  };
  if (!marksHold(yaml, (node, problem) => tell(lineOfNode(node) ?? 1, problem))) return undefined;

  const lineOf = (...path: Path): number => {
    for (let depth = path.length; depth > 0; depth--) {
      const line = lineOfNode(yaml.getIn(path.slice(0, depth), true));
      if (line !== undefined) return line;
    }
    return 1;
  };
  return {
    value: yaml.toJS(),
    lineOf,
    keyLineOf(...path) {
      const holder = path.length > 1 ? yaml.getIn(path.slice(0, -1), true) : yaml.contents;
      const pairs = (holder as { items?: Pair<{ value?: unknown }>[] } | null)?.items ?? [];
      const pair = pairs.find((each) => each.key?.value === path.at(-1));
      return lineOfNode(pair?.key) ?? lineOf(...path);
    },
    textAt(called, ...path) {
      const node = yaml.getIn(path, true);
      const line = lineOf(...path);
      const text = String(yaml.getIn(path)).trim();
      if (text === "") tell(line, `the ${called} says nothing`);
      if (isScalar(node) && node.type === "PLAIN" && node.comment) tell(line, CUT_SHORT);
      return {
        text,
        // YAML may fold a text's lines, so what is looked for is found rather than counted to.
        lineOf(written) {
          const at = lines.findIndex((each, index) => index >= line - 1 && each.includes(written));
          return at < 0 ? line : at + 1;
        },
      };
    },
  };
}

const CUT_SHORT =
  "a # after a space starts a comment, so the rest is never said; put the text in quotes, or in a block after |";

/** For a value YAML reads as something other than the text it was meant as. */
export const QUOTE = "a text that starts with a YAML mark, such as { [ * & or !, goes in quotes";

/** A text that starts with `*`, `&` or `!` reads as an alias, an anchor or a tag, and loses its start. */
function marksHold(yaml: Document, tell: (node: Node, problem: string) => void): boolean {
  const anchors = new Map<string, Node>();
  const used = new Set<string>();
  let hold = true;
  const wrong = (node: Node, problem: string) => {
    tell(node, `${problem}; ${QUOTE}`);
    hold = false;
  };
  visit(yaml, {
    Value(_, node) {
      if (node.tag && !node.tag.startsWith("tag:yaml.org"))
        wrong(node, `${node.tag} is a YAML tag`);
      if (node.anchor) anchors.set(node.anchor, node);
    },
    Alias(_, node) {
      used.add(node.source);
      if (!anchors.has(node.source)) wrong(node, `*${node.source} is a YAML alias of nothing`);
    },
  });
  for (const [anchor, node] of anchors)
    if (!used.has(anchor)) wrong(node, `&${anchor} is a YAML anchor nothing uses`);
  return hold;
}
