import * as fc from "fast-check";
import type { JsonSchema } from "../../packages/contract/src/schema";
import type { JsonValue } from "../../packages/contract/src/workflow";

/** A schema, and a value it accepts: made together, so that no schema is one nothing fits. */
export type Sample = { schema: JsonSchema; value: JsonValue };

const texts = fc.string({ maxLength: 8 });
const slack = fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined });

const key = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[a-z][a-z0-9_]{0,5}$/) },
  { weight: 1, arbitrary: texts },
);

const strings = fc.tuple(texts, slack).map(
  ([value, less]): Sample => ({
    schema: {
      type: "string",
      ...(less === undefined ? {} : { minLength: Math.max(0, value.length - less) }),
    },
    value,
  }),
);

const enums = fc
  .uniqueArray(texts, { minLength: 1, maxLength: 4 })
  .chain((all) =>
    fc
      .constantFrom(...all)
      .map((value): Sample => ({ schema: { type: "string", enum: all }, value })),
  );

const numbers = fc
  .record({
    type: fc.constantFrom("integer" as const, "number" as const),
    whole: fc.integer({ min: -1000, max: 1000 }),
    part: fc.constantFrom(0, 0.25, 0.5),
    below: slack,
    above: slack,
  })
  .map(({ type, whole, part, below, above }): Sample => {
    const value = type === "integer" ? whole : whole + part;
    return {
      schema: {
        type,
        // An integer's bound may be a fraction, as 1.5 is.
        ...(below === undefined ? {} : { minimum: value - below - part }),
        ...(above === undefined ? {} : { maximum: value + above + part }),
      },
      value,
    };
  });

const { any } = fc.letrec<{ any: Sample }>((tie) => ({
  any: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.constant<Sample>({ schema: { type: "null" }, value: null }),
    fc.boolean().map((value): Sample => ({ schema: { type: "boolean" }, value })),
    strings,
    enums,
    numbers,
    fc.tuple(tie("any"), fc.nat(3)).map(
      ([item, count]): Sample => ({
        schema: { type: "array", items: item.schema, minItems: count },
        value: Array.from({ length: count }, () => item.value),
      }),
    ),
    fc.tuple(fc.array(tie("any"), { minLength: 1, maxLength: 3 }), fc.nat()).map(
      ([branches, pick]): Sample => ({
        schema: { anyOf: branches.map(({ schema }) => schema) },
        value: branches[pick % branches.length]!.value,
      }),
    ),
    fc
      .uniqueArray(
        fc.record({
          name: key,
          field: tie("any"),
          presence: fc.constantFrom("required", "given", "absent"),
        }),
        { selector: ({ name }) => name, maxLength: 4 },
      )
      .map(
        (fields): Sample => ({
          schema: {
            type: "object",
            properties: Object.fromEntries(fields.map(({ name, field }) => [name, field.schema])),
            required: fields.filter((f) => f.presence === "required").map(({ name }) => name),
            additionalProperties: false,
          },
          value: Object.fromEntries(
            fields
              .filter((f) => f.presence !== "absent")
              .map(({ name, field }) => [name, field.value]),
          ),
        }),
      ),
  ),
}));

export const samples = any;

/** A flat object of what a flag can say, and a value it accepts. */
export const flagSamples = fc
  .uniqueArray(
    fc.record({
      name: fc.stringMatching(/^[a-z][a-z0-9_]{0,5}$/),
      field: fc.oneof(
        strings,
        // What the shell or the parser could take for a flag.
        fc
          .constantFrom("--", "--name", "--a=b", "=", "[x]")
          .map((value): Sample => ({ schema: { type: "string" }, value })),
        numbers,
        fc.boolean().map((value): Sample => ({ schema: { type: "boolean" }, value })),
      ),
      given: fc.boolean(),
    }),
    { selector: ({ name }) => name, minLength: 1, maxLength: 6 },
  )
  .map(
    (fields): Sample => ({
      schema: {
        type: "object",
        properties: Object.fromEntries(fields.map(({ name, field }) => [name, field.schema])),
        required: fields.filter(({ given }) => given).map(({ name }) => name),
      },
      value: Object.fromEntries(
        fields.filter(({ given }) => given).map(({ name, field }) => [name, field.value]),
      ),
    }),
  );
