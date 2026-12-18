// Holds a file's frontmatter to a schema, and says each way it doesn't fit in words, at its line.
import { type JsonSchema, parseJsonSchema, validate } from "@agentswf/contract/schema";
import type { JsonObject } from "@agentswf/contract/workflow";
import Type from "typebox";
import { Settings } from "typebox/system";
import { Errors } from "typebox/value";
import { type Front, QUOTE } from "./front";
import { unknownName } from "./names";
import { valueAt } from "./placeholders";
import type { Tell } from "./problems";

type SchemaError = ReturnType<typeof Errors>[number];

/** An object's schema. */
export type Fields = Extract<JsonSchema, { type: "object" }>;

export const closed = { additionalProperties: false };
export const NonEmpty = Type.String({ minLength: 1 });

/** The schema with every object in it closed: a typo in a nested field is one too. */
export function closedThrough<Schema extends JsonSchema>(schema: Schema): Schema {
  if ("anyOf" in schema) return { ...schema, anyOf: schema.anyOf.map(closedThrough) };
  if (!("type" in schema)) return schema;
  if (schema.type === "array") return { ...schema, items: closedThrough(schema.items) };
  if (schema.type !== "object") return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, field]) => [key, closedThrough(field)]),
  );
  return { ...closed, ...schema, properties };
}

/** An author's object schema, checked as an answer's is; no schema is an object with no fields. */
export function objectSchema(schema: unknown, what: string): Fields {
  if (schema === undefined) return { type: "object", properties: {} };
  let parsed: JsonSchema;
  try {
    parsed = parseJsonSchema(schema);
  } catch (error) {
    throw new Error(`${what}: ${(error as Error).message}`);
  }
  if (!("type" in parsed) || parsed.type !== "object")
    throw new Error(`${what} must be an object's schema`);
  return parsed;
}

/** What comes with an event, as JSON, where a field that is undefined is absent; `called` names it if it is wrong. */
export function checkedInput(schema: Fields, given: unknown, called: string): JsonObject {
  const input = JSON.parse(JSON.stringify(given ?? {})) as JsonObject;
  const [wrong] = validate(schema, input);
  if (wrong) throw new Error(`${called}: ${wrong.path}: ${wrong.message}`);
  return input;
}

/**
 * Whether the frontmatter fits; each way it doesn't is told. `elsewhere` says where a field that isn't the
 * file's belongs.
 */
export function fits(
  schema: Fields,
  front: Front,
  tell: Tell,
  elsewhere: Readonly<Record<string, string>> = {},
): boolean {
  const found = allErrors(schema, front.value);
  const errors = nearestShapes(found.filter(({ keyword }) => keyword !== "boolean"));
  const unknownIn = new Set(
    errors
      .filter(({ keyword }) => keyword === "additionalProperties")
      .map((each) => each.instancePath),
  );
  for (const error of errors) {
    const path = keysOf(error);
    if (error.keyword === "additionalProperties") {
      for (const key of listed(error, "additionalProperties")) {
        const place = path.length === 0 && Object.hasOwn(elsewhere, key) && elsewhere[key];
        const problem = place
          ? `"${key}" ${place}`
          : unknownName("field", key, fieldsAt(schema, path));
        tell(front.keyLineOf(...path, key), problem);
      }
    } else if (error.keyword === "required") {
      // Told as a typo of the field's name, if there is one.
      if (unknownIn.has(error.instancePath)) continue;
      tell(
        front.lineOf(...path),
        `${called(path)} needs ${listed(error, "requiredProperties").join(" and ")}`,
      );
    } else if (valueAt(front.value, path) === null) {
      tell(
        front.keyLineOf(...path),
        `${called(path)} has no value; a text that starts with # goes in quotes`,
      );
    } else tell(front.lineOf(...path), `${called(path)} ${wrongValue(error, schema, front)}`);
  }
  return found.length === 0;
}

/** What is wrong with a value, after its name. */
function wrongValue(error: SchemaError, schema: Fields, front: Front): string {
  const path = keysOf(error);
  const may = () => shapesAt(schema, path).join(" or ");
  switch (error.keyword) {
    case "enum":
      return `is ${listed(error, "allowedValues").join(" or ")}`;
    case "const":
      return `is ${may()}`;
    case "anyOf":
      return `has a value it can't have; it may be ${may()}`;
    case "type": {
      // `prompt: {text}` is a YAML map.
      const { type } = error.params as { type?: unknown };
      const map = type === "string" && typeof valueAt(front.value, path) === "object";
      return `${error.message}${map ? `; ${QUOTE}` : ""}`;
    }
    default:
      return error.message;
  }
}

/** Every error: TypeBox stops at 8 unless told otherwise, and only for the whole process. */
function allErrors(schema: Fields, value: unknown): SchemaError[] {
  const { maxErrors } = Settings.Get();
  Settings.Set({ maxErrors: Number.MAX_SAFE_INTEGER });
  try {
    return Errors(schema, value);
  } finally {
    Settings.Set({ maxErrors });
  }
}

/** `"runtime"`, or `entry 2 of "skills"`. */
function called(path: readonly string[]): string {
  const [last, before] = [path.at(-1), path.at(-2)];
  if (last === undefined) return "the frontmatter";
  return before !== undefined && /^\d+$/.test(last)
    ? `entry ${Number(last) + 1} of "${before}"`
    : `"${last}"`;
}

function keysOf({ instancePath }: SchemaError): string[] {
  return instancePath
    .split("/")
    .slice(1)
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function listed(error: SchemaError, param: string): string[] {
  return (error.params as Record<string, string[] | undefined>)[param] ?? [];
}

/**
 * Of a value that may have several shapes, only the errors of the one it is nearest to; the error that it has
 * none when it is nothing like any of them.
 */
function nearestShapes(errors: SchemaError[]): SchemaError[] {
  let kept = errors;
  for (const none of errors.filter(({ keyword }) => keyword === "anyOf")) {
    const union = `${none.schemaPath}/anyOf/`;
    const ofUnion = ({ schemaPath, instancePath }: SchemaError) =>
      schemaPath.startsWith(union) && `${instancePath}/`.startsWith(`${none.instancePath}/`);
    const shapeOf = ({ schemaPath }: SchemaError) => schemaPath.slice(union.length).split("/")[0]!;

    const distances = new Map<string, number>();
    for (const error of kept.filter(ofUnion)) {
      const shape = shapeOf(error);
      const whole = error.schemaPath === `${union}${shape}`;
      distances.set(shape, (distances.get(shape) ?? 0) + distanceOf(error, whole));
    }
    const [nearest] = [...distances].sort(([, a], [, b]) => a - b);
    const shape = nearest && nearest[1] < Number.POSITIVE_INFINITY ? nearest[0] : undefined;
    kept = kept.filter((each) => {
      if (each === none) return shape === undefined;
      return !ofUnion(each) || shapeOf(each) === shape;
    });
  }
  return kept;
}

/** How far an error puts a value from a shape; `whole`, it is about the value itself. */
function distanceOf(error: SchemaError, whole: boolean): number {
  if (whole && ["type", "const", "enum"].includes(error.keyword)) return Number.POSITIVE_INFINITY;
  const names = [...listed(error, "additionalProperties"), ...listed(error, "requiredProperties")];
  return names.length || 1;
}

type Node = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Node>;
  items?: Node;
  anyOf?: Node[];
  patternProperties?: Record<string, Node>;
};

/** The shapes a value at a path may have. */
function nodesAt(schema: JsonSchema, path: readonly string[]): Node[] {
  const shapes = (node: Node): Node[] => node.anyOf?.flatMap(shapes) ?? [node];
  return path
    .reduce(
      (nodes, key) =>
        nodes
          .flatMap(shapes)
          .flatMap(
            (node) =>
              node.properties?.[key] ?? node.items ?? Object.values(node.patternProperties ?? {}),
          ),
      [schema as Node],
    )
    .flatMap(shapes);
}

/** The fields the schema has at a path, for a "did you mean". */
function fieldsAt(schema: JsonSchema, path: readonly string[]): string[] {
  return [...new Set(nodesAt(schema, path).flatMap((node) => Object.keys(node.properties ?? {})))];
}

/** Each shape in a few words: `text`, `"staging"`, `{ harness, model }`. */
function shapesAt(schema: JsonSchema, path: readonly string[]): string[] {
  return nodesAt(schema, path).map((node) => {
    if (node.const !== undefined) return JSON.stringify(node.const);
    if (node.enum) return node.enum.map((each) => JSON.stringify(each)).join(" or ");
    if (node.properties) return `{ ${(node.required ?? []).join(", ")} }`;
    return node.type === "string" ? "text" : (node.type ?? "something else");
  });
}
