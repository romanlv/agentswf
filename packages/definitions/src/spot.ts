// The YAML at the top of a definition's file, as values that know their line, and what YAML would quietly
// make of a text that was meant as it stands.
import {
  type Document,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  type Pair,
  parseDocument,
  visit,
} from "yaml";
import type { Text } from "./markdown";
import type { OperatorName } from "./problems";
import type { Report } from "./report";

type Key = string | number;

type Front = {
  yaml: Document;
  lines: readonly string[];
  report: Report;
  /** The line a node starts on; undefined for what isn't in the file. */
  lineOf(node: unknown): number | undefined;
};

/** A name in the file, which can say what is wrong with it. */
export type Named = { readonly value: string; readonly line: number; tell(problem: string): void };

/** The value under a key: a `Spot`, or undefined where the key may be left out and is. */
type Under<T> = undefined extends T ? Spot<Exclude<T, undefined>> | undefined : Spot<T>;

/** A value of the frontmatter, whatever its type. */
export interface AnySpot {
  readonly value: unknown;
  /** Its key in a map, or its place in a list; none for the whole frontmatter. */
  readonly name?: Key;
  readonly key: Named;
  readonly called: string;
  tell(problem: string): void;
  children(): AnySpot[];
}

/** What a list or a map has in it. */
type Inside<T> = T extends readonly (infer Item)[] ? Item : T[keyof T];

/** A value of the frontmatter, and the place it is written. */
export class Spot<T = unknown> implements AnySpot {
  constructor(
    private readonly front: Front,
    readonly value: T,
    private readonly parent?: Spot,
    readonly name?: Key,
  ) {}

  /** The line the value starts on, or its nearest parent's. */
  get line(): number {
    if (!this.parent) return 1;
    return this.front.lineOf(this.#node) ?? this.parent.line;
  }

  /** The key it is under, told at the key's own line. */
  get key(): Named {
    const line = this.front.lineOf(this.#pair?.key) ?? this.line;
    return {
      value: String(this.name),
      line,
      tell: (problem) => this.front.report.tell(line, problem),
    };
  }

  /** As a problem names it: `"runtime"`, or `entry 2 of "skills"`. */
  get called(): string {
    if (this.name === undefined) return "the frontmatter";
    return typeof this.name === "number"
      ? `entry ${this.name + 1} of ${this.parent!.called}`
      : `"${this.name}"`;
  }

  tell(problem: string): void {
    this.front.report.tell(this.line, problem);
  }

  askEngine(name: OperatorName): void {
    this.front.report.askEngine(this.line, name);
  }

  at<K extends keyof T & string>(key: K): Under<T[K]> {
    return this.children().find(({ name }) => name === key) as Under<T[K]>;
  }

  /** What a list or a map has in it; nothing for any other value. */
  children(): Spot<Inside<T>>[] {
    const { value } = this;
    if (typeof value !== "object" || value === null) return [];
    const entries: [Key, unknown][] = Array.isArray(value)
      ? [...value.entries()]
      : Object.entries(value);
    return entries.map(([key, each]) => new Spot(this.front, each as Inside<T>, this as Spot, key));
  }

  /** The value as a text, which `called` names when there is none, or when YAML cuts it short. */
  text(called: string): Text {
    const { report, lines } = this.front;
    const start = this.line;
    const text = String(this.value).trim();
    if (text === "") this.tell(`the ${called} says nothing`);
    const node = this.#node;
    if (isScalar(node) && node.type === "PLAIN" && node.comment) this.tell(CUT_SHORT);
    return {
      text,
      tell(problem, written) {
        // YAML may fold a text's lines, so what is wrong is looked for rather than counted to.
        const at = lines.findIndex(
          (each, index) =>
            index >= start - 1 && each.replaceAll(`\\${written}`, "").includes(written),
        );
        report.tell(at < 0 ? start : at + 1, problem);
      },
    };
  }

  /** As YAML has it; undefined for what is written elsewhere, under an anchor. */
  get #node(): unknown {
    if (!this.parent) return this.front.yaml.contents;
    const inside = this.parent.#node;
    return isSeq(inside) ? inside.get(this.name, true) : this.#pair?.value;
  }

  /** Found by its key as text, as `value` has it: YAML reads `404` as a number and `true` as a boolean. */
  get #pair(): Pair<Node> | undefined {
    const map = this.parent ? this.parent.#node : undefined;
    const pairs = isMap(map) ? (map.items as Pair<Node>[]) : [];
    return pairs.find(({ key }) => isScalar(key) && String(key.value) === this.name);
  }
}

/** Parses the frontmatter, from the file's second line to before `end`. */
export function parseFront(lines: readonly string[], end: number, report: Report): Spot {
  const counter = new LineCounter();
  // A blank first line, so the parser's lines are the file's.
  const yaml = parseDocument(`\n${lines.slice(1, end).join("\n")}`, {
    lineCounter: counter,
    // Its warnings are told as problems, and not to the process too.
    logLevel: "error",
  });
  for (const error of [...yaml.errors, ...yaml.warnings]) {
    const line = error.linePos?.[0].line ?? 1;
    const quote = /:\s+[{[!*&]/.test(lines[line - 1] ?? "") ? `; ${QUOTE}` : "";
    report.tell(line, `${error.message.split("\n")[0]!.replace(/ at line .*$/, "")}${quote}`);
  }
  report.throwIfWrong();
  const lineOf = (node: unknown) => {
    const range = (node as Node | undefined)?.range;
    return range ? counter.linePos(range[0]).line : undefined;
  };
  checkMarks(yaml, (node, problem) => report.tell(lineOf(node) ?? 1, `${problem}; ${QUOTE}`));
  report.throwIfWrong();
  return new Spot({ yaml, lines, report, lineOf }, yaml.toJS());
}

const CUT_SHORT =
  "a # after a space starts a comment, so the rest is never said; put the text in quotes, or in a block after |";

/** For a value YAML reads as something other than the text it was meant as. */
export const QUOTE = "a text that starts with a YAML mark, such as { [ * & or !, goes in quotes";

/** A text that starts with `*`, `&` or `!` reads as an alias, an anchor or a tag, and loses its start. */
function checkMarks(yaml: Document, tell: (node: Node, problem: string) => void): void {
  const anchors = new Map<string, Node>();
  const used = new Set<string>();
  visit(yaml, {
    Value(_, node) {
      if (node.tag && !node.tag.startsWith("tag:yaml.org")) tell(node, `${node.tag} is a YAML tag`);
      if (node.anchor) anchors.set(node.anchor, node);
    },
    Alias(_, node) {
      used.add(node.source);
      if (!anchors.has(node.source)) tell(node, `*${node.source} is a YAML alias of nothing`);
    },
  });
  for (const [anchor, node] of anchors)
    if (!used.has(anchor)) tell(node, `&${anchor} is a YAML anchor nothing uses`);
}
