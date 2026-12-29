// What the code says of a file: the events it sends, what comes with each, and its own settings. A mistake
// here is the code's, and throws as it is.
import { type JsonSchema, parseJsonSchema, validate } from "@agentswf/contract/schema";
import {
  type JsonObject,
  type JsonValue,
  type OutputSchema,
  TICK_ID,
} from "@agentswf/contract/workflow";

/** An object's schema. */
export type Fields = Extract<JsonSchema, { type: "object" }>;

export type CodeEvent = {
  input: Fields;
  output?: OutputSchema<JsonValue>;
  /** Its input is a `Tick`, which a repeat comes with. */
  tick: boolean;
};

export type AgentCode = { events: ReadonlyMap<string, CodeEvent>; fields: Fields };

export function agentCode(options: {
  events: Readonly<Record<string, { input?: unknown; output?: OutputSchema<JsonValue> }>>;
  fields?: unknown;
}): AgentCode {
  const fields = closedThrough(objectSchema(options.fields, "fields"));
  const events = new Map<string, CodeEvent>();
  for (const [event, spec] of Object.entries(options.events)) {
    // `awf run` doesn't run tsc: a misspelt `output` would quietly mean an answer in text.
    const unknown = Object.keys(spec).find((key) => key !== "input" && key !== "output");
    if (unknown !== undefined)
      throw new Error(`readAgent: "${event}" has "${unknown}"; an event has input and output`);
    const { input: given, output } = spec;
    if (output !== undefined) parseJsonSchema(output);
    const input = objectSchema(given, `the input of "${event}"`);
    const both = Object.keys(input.properties).find((name) =>
      Object.hasOwn(fields.properties, name),
    );
    if (both !== undefined)
      throw new Error(`readAgent: "${both}" is in fields and in the input of "${event}"`);
    const tick = (given as { $id?: unknown } | undefined)?.$id === TICK_ID;
    events.set(event, { input, output, tick });
  }
  return { events, fields };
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

/** The schema with every object in it closed: a typo in a nested field is one too. */
function closedThrough<Schema extends JsonSchema>(schema: Schema): Schema {
  if ("anyOf" in schema) return { ...schema, anyOf: schema.anyOf.map(closedThrough) };
  if (!("type" in schema)) return schema;
  if (schema.type === "array") return { ...schema, items: closedThrough(schema.items) };
  if (schema.type !== "object") return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, field]) => [key, closedThrough(field)]),
  );
  return { additionalProperties: false, ...schema, properties };
}
