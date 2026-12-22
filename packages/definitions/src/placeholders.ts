// `{placeholder}`s: which a text has, whether a schema has each, and the text with them filled.
import type { JsonSchema } from "@agentswf/contract/schema";

/**
 * Wider than a name can be, as `{items[0]}`, `{ url }`, `{$url}` or `{case title}` sent as it is would be a
 * silent mistake. Code and JSON, with a colon, a comma, a semicolon or quotes, is text, and so is `{4}`, which
 * has no letter. Never across lines. A backslash before the brace keeps anything as text.
 */
const PLACEHOLDER =
  /(\\?)\{((?=[^{}\r\n]*\p{L})[^\S\r\n]*[-$#*]?[\p{L}\p{N}_][^{}:;,="'`<>\r\n]*)\}/gu;

export type Placeholder = {
  name: string;
  /** As it is written, braces and all. */
  written: string;
  /** In two braces, as other templates have it. */
  doubled: boolean;
  /** How many lines into the text it is. */
  line: number;
};

export function placeholdersIn(text: string): Placeholder[] {
  return text.split("\n").flatMap((each, line) =>
    [...each.matchAll(PLACEHOLDER)].flatMap(({ 0: written, 1: escaped, 2: name, index }) => {
      if (escaped) return [];
      const doubled = each[index - 1] === "{" && each[index + written.length] === "}";
      return [{ name: name!.trim(), written, doubled, line }];
    }),
  );
}

/** Whether a value of the schema always has something at the path, may have, or never does. */
export type Presence = "always" | "maybe" | "never";

export function presenceOf(schema: JsonSchema, path: readonly string[]): Presence {
  if ("anyOf" in schema) {
    const each = new Set(schema.anyOf.map((one) => presenceOf(one, path)));
    return each.size === 1 ? [...each][0]! : "maybe";
  }
  const [key, ...rest] = path;
  if (key === undefined) {
    const none = "type" in schema ? schema.type === "null" : schema.enum.includes(null);
    return none ? "maybe" : "always";
  }
  if (!("type" in schema) || schema.type !== "object") return "never";
  if (!Object.hasOwn(schema.properties, key)) return "never";
  const inner = presenceOf(schema.properties[key]!, rest);
  return inner === "always" && !schema.required?.includes(key) ? "maybe" : inner;
}

/** Every name a placeholder can have: each field, and the fields in it. */
export function namesIn(schema: JsonSchema, prefix = ""): string[] {
  if ("anyOf" in schema) return [...new Set(schema.anyOf.flatMap((one) => namesIn(one, prefix)))];
  if (!("type" in schema) || schema.type !== "object") return [];
  return Object.entries(schema.properties).flatMap(([key, field]) =>
    key.includes(".") ? [] : [`${prefix}${key}`, ...namesIn(field, `${prefix}${key}.`)],
  );
}

/**
 * Fills each placeholder: a list as lines, an object as JSON. In one pass, so a value that has braces of its
 * own, such as a pull request's text, is never read for placeholders.
 */
export function fill(text: string, values: Readonly<Record<string, unknown>>): string {
  return text.replace(PLACEHOLDER, (written, escaped: string, name: string) =>
    escaped ? written.slice(1) : shown(valueAt(values, name.trim().split("."))),
  );
}

/** What is at the path; undefined when nothing is. */
export function valueAt(values: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (at, key) =>
      typeof at === "object" && at !== null && Object.hasOwn(at, key)
        ? (at as Record<string, unknown>)[key]
        : undefined,
    values,
  );
}

function shown(value: unknown): string {
  if (Array.isArray(value)) return value.map((each) => `- ${shown(each)}`).join("\n");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
