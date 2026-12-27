import * as fc from "fast-check";
import { parseKey } from "../../packages/lab/src/format/key";
import type { Expected, Key } from "../../packages/lab/src/format/settings";
import { property } from "./property";

const text = fc.string({ unit: "grapheme", minLength: 1, maxLength: 10 });
const criteria = fc.uniqueArray(text, { minLength: 1, maxLength: 3 });
const number = fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0));
const bound = fc
  .tuple(number, number)
  .chain(([a, b]) =>
    fc.constantFrom({ min: a }, { max: a }, { min: Math.min(a, b), max: Math.max(a, b) }),
  );
const expected: fc.Arbitrary<Expected> = fc.oneof(
  text,
  number,
  fc.boolean(),
  fc.constant(null),
  bound,
);
const fact = fc.stringMatching(/^[a-z]{1,6}$/).map((name) => `is_${name}`);

const keys: fc.Arbitrary<Key> = fc
  .record(
    {
      expect: fc.dictionary(fact, expected, { maxKeys: 4, noNullPrototype: true }),
      must: criteria,
      "must-not": criteria,
      tags: fc.uniqueArray(fc.stringMatching(/^[a-z]{1,5}$/), { minLength: 1, maxLength: 3 }),
      pass: fc.constantFrom("all", "2/3", "1/1"),
      draft: fc.constant(true as const),
    },
    { requiredKeys: [] },
  )
  .map((key) => ({ marker: "lantern-copper-walrus", ...key }));

/** A value as YAML, a list or a map on lines of its own, a string in quotes. */
function yaml(value: unknown): string {
  if (typeof value !== "object" || value === null) return ` ${JSON.stringify(value)}`;
  const lines = Array.isArray(value)
    ? value.map((each) => `  - ${JSON.stringify(each)}`)
    : Object.entries(value).map(([name, each]) => `  ${name}: ${JSON.stringify(each)}`);
  return lines.length === 0 ? " {}" : `\n${lines.join("\n")}`;
}

property(
  "a case's key reads back as it was written, its note apart",
  fc.tuple(
    keys,
    fc.constantFrom("", "Why it matters.", "---\nmust: none"),
    fc.constantFrom("\n", "\r\n"),
  ),
  ([key, note, end]) => {
    const fields = Object.entries(key).map(([name, value]) => `${name}:${yaml(value)}`);
    const read = parseKey(["---", ...fields, "---", note].join("\n").replaceAll("\n", end));
    const written = { key, note: note.replaceAll("\n", end) };
    if (!read.ok || !Bun.deepEquals(read.value, written)) throw new Error(JSON.stringify(read));
  },
);

const word = fc.constantFrom("important", "a", "says it");
const plain = fc
  .tuple(fc.constantFrom("", "*", "**", "_", "`", "&", "!", "> ", "# ", "[", "{", "- ", '"'), word)
  .chain(([mark, said]) => fc.constantFrom(`${mark}${said}`, `${mark}${said}${mark.trim()}`));

property(
  "a key with any plain text for a criterion is read, or refused with its problems",
  fc.array(plain, { minLength: 1, maxLength: 3 }),
  (criteria) => {
    const list = criteria.map((each) => `  - ${each}`).join("\n");
    const read = parseKey(`---\nmarker: lantern-copper-walrus\nmust:\n${list}\n---\n`);
    if (!read.ok && read.problems.length === 0) throw new Error("refused without a problem");
  },
);
