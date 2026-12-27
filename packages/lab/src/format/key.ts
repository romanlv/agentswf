import { isMap, isScalar, parseDocument, visit } from "yaml";
import { type Checked, checkSchema, explainProblems, type Problem } from "../shared/validate";
import {
  BoundSchema,
  type Expected,
  type Key,
  KeySchema,
  passProblem,
  runFactNameProblem,
  SETTINGS_PATTERNS,
} from "./settings";

/** A `key.md`: its frontmatter, checked, and the note below it. */
export type ReadKey = { key: Key; note: string };

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

/** A fact name a key may not give: `error` is checked on every trial. `_` names are run facts. */
const RESERVED = (name: string) => name === "error";

/** Why an `expect` value is no bound or run fact's value, or undefined. */
function expectedProblem(name: string, value: Expected): string | undefined {
  // The schema's pattern leaves a `_` name's value unchecked.
  if (name.startsWith("_") && !checkSchema(BoundSchema, value).ok && typeof value !== "number") {
    return `is a run fact, a number: give a number or a bound, such as { max: 3 }, not ${JSON.stringify(value)}`;
  }
  if (value !== null && typeof value === "object") {
    const { min, max } = value;
    if (min === undefined && max === undefined) {
      return "is a bound with neither min nor max: give one, such as { max: 3 }";
    }
    if (min !== undefined && max !== undefined && min > max) {
      return `is a bound whose min ${min} is past its max ${max}`;
    }
    return undefined;
  }
  return undefined;
}

/** Why a `shared` entry names no path inside `shared/`, or names one again; undefined when fine. */
function sharedPathProblem(path: string, seen: ReadonlySet<string>): string | undefined {
  if (path === "") return "is empty: name a file or folder in shared/";
  if (path.startsWith("/")) return `${path} is absolute: name it relative to shared/`;
  if (path.split("/").includes("..")) return `${path} leaves shared/: name a path inside it`;
  if (seen.has(path)) return `${path} is given twice`;
  return undefined;
}

/** A key field written as the wrong kind of value, in a line. */
const KINDS: Record<string, (value: unknown) => string> = {
  must: () => 'must is a list: write each criterion on its own line, starting "- "',
  "must-not": () => 'must-not is a list: write each criterion on its own line, starting "- "',
  tags: () => "tags is a list, such as tags: [forms]",
  shared: () => "shared is a list of paths in shared/, such as shared: [policy.md, history]",
  expect: () => "expect maps fact names to values, such as expect: { answer: 42 }",
  "known-failing": (value) => `known-failing is true or left out, not ${JSON.stringify(value)}`,
  draft: (value) => `draft is true or left out, not ${JSON.stringify(value)}`,
};

/**
 * Reads a key strictly: YAML 1.2's core schema, where only `true` and `false` are booleans, so an
 * unquoted `no` is refused rather than read as a string or false; an unknown field is refused.
 */
export function parseKey(text: string): Checked<ReadKey> {
  const match = FRONTMATTER.exec(text);
  if (!match) return fail("/", "a key starts with frontmatter between --- lines");
  const document = parseDocument(match[1]!, {
    schema: "core",
    strict: true,
    uniqueKeys: true,
    prettyErrors: false,
  });
  const yamlProblems = [...document.errors, ...document.warnings].map(({ pos, message }) => ({
    at: pos[0],
    message,
  }));
  // The parser leaves an alias of nothing, as `*important*` reads, for `toJS` to throw on.
  visit(document, {
    Alias(_, node) {
      if (node.resolve(document)) return;
      yamlProblems.push({
        at: node.range?.[0] ?? 0,
        message: `*${node.source} is a YAML alias of nothing: put text that starts with * in quotes`,
      });
    },
  });
  if (yamlProblems.length > 0) {
    // The frontmatter starts on the file's second line.
    const lineOf = (offset: number) => {
      const before = match[1]!.slice(0, offset);
      return `line ${before.split("\n").length + 1}:${offset - before.lastIndexOf("\n")}`;
    };
    return {
      ok: false,
      problems: yamlProblems.map((e) => ({
        path: "",
        message: `${lineOf(e.at)}: ${e.message}`,
      })),
    };
  }
  const raw: unknown = document.toJS();
  const checked = checkSchema(KeySchema, raw);
  if (!checked.ok) {
    return {
      ok: false,
      problems: explainProblems(checked.problems, {
        schema: KeySchema,
        value: raw,
        noun: "a key",
        patterns: SETTINGS_PATTERNS,
        hints: { marker: "case new writes one; copy one from another key, or remake the case" },
        kinds: KINDS,
      }).map((problem) => {
        const index = /^\/shared\/(\d+)$/.exec(problem.path)?.[1];
        if (index === undefined || problem.raw?.keyword !== "type") return problem;
        const value = (raw as { shared: unknown[] }).shared[Number(index)];
        return {
          path: problem.path,
          message: `is ${JSON.stringify(value)}: a path in shared/ is a string, such as policy.md`,
        };
      }),
    };
  }
  const key = checked.value;
  const problems: Problem[] = [];
  const pass = passProblem(key.pass);
  if (pass) problems.push({ path: "", message: pass });
  for (const [name, value] of Object.entries(key.expect ?? {})) {
    const problem = RESERVED(name)
      ? "is reserved"
      : ((name.startsWith("_") ? runFactNameProblem(name) : undefined) ??
        expectedProblem(name, value));
    if (problem) problems.push({ path: `/expect/${name}`, message: problem });
  }
  // Core schema reads `no` as a string; written unquoted it was almost surely meant as something
  // else, so every string in `expect` is quoted, and an unquoted one is refused.
  const expect = document.get("expect", true);
  if (isMap(expect)) {
    for (const item of expect.items) {
      if (
        isScalar(item.value) &&
        typeof item.value.value === "string" &&
        item.value.type === "PLAIN"
      ) {
        problems.push({
          path: `/expect/${String((item.key as { value?: unknown })?.value)}`,
          message: `quote "${item.value.value}": a string in expect is quoted`,
        });
      }
    }
  }
  for (const field of ["must", "must-not"] as const) {
    const list = key[field] ?? [];
    const seen = new Set<string>();
    list.forEach((criterion, index) => {
      if (seen.has(criterion)) {
        problems.push({ path: `/${field}/${index}`, message: "is given twice" });
      }
      seen.add(criterion);
    });
  }
  const seenShared = new Set<string>();
  (key.shared ?? []).forEach((path, index) => {
    const problem = sharedPathProblem(path, seenShared);
    if (problem) problems.push({ path: `/shared/${index}`, message: problem });
    seenShared.add(path);
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, value: { key, note: match[2]!.trim() } };
}

/** The criteria in the report's numbering: `must 1`, `must-not 2`. */
export function criteriaOf(key: Key): { name: string; field: "must" | "must-not"; text: string }[] {
  return (["must", "must-not"] as const).flatMap((field) =>
    (key[field] ?? []).map((text, index) => ({ name: `${field} ${index + 1}`, field, text })),
  );
}

function fail(path: string, message: string): Checked<never> {
  return { ok: false, problems: [{ path, message }] };
}
