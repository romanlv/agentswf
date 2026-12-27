import { expect } from "bun:test";
import * as fc from "fast-check";
import { parseJsonSchema, describe as said, validate } from "../../packages/contract/src/schema";
import { readFlags } from "../../packages/engine/src/simple-input";
import { placeholderOf, schemaLines } from "../../packages/engine/src/stage-schema";
import { property } from "./property";
import { flagSamples, samples } from "./schemas";

property("a value made for a schema is accepted", samples, ({ schema, value }) => {
  expect(validate(parseJsonSchema(schema), value)).toEqual([]);
});

property("a stand-in fits its schema", samples, ({ schema }) => {
  expect(validate(schema, placeholderOf(schema))).toEqual([]);
});

property(
  "whatever an agent sends gets errors, never a throw",
  fc.tuple(samples, fc.jsonValue()),
  ([{ schema }, sent]) => {
    validate(schema, sent);
    said(schema);
    schemaLines(schema);
  },
);

property(
  "a schema may require a property it doesn't describe, whatever its name",
  fc.array(fc.string()),
  (required) => {
    const schema = parseJsonSchema({ type: "object", properties: {}, required });
    expect(validate(schema, {})).toHaveLength(required.length);
    expect(validate(schema, placeholderOf(schema))).toEqual([]);
  },
);

property(
  "flags give back the value they were written from, as --name value and --name=value",
  fc.tuple(flagSamples, fc.boolean()),
  ([{ schema, value }, joined]) => {
    const args = Object.entries(value as object).flatMap(([name, each]) =>
      joined ? [`--${name}=${each}`] : [`--${name}`, String(each)],
    );
    expect(readFlags(schema, args)).toEqual({ ok: true, value: value as never });
  },
);
