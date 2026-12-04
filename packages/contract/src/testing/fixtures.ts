import type { JsonSchema } from "../schema";

export const COUNT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    count: { type: "integer", minimum: 0 },
    even: { type: "boolean" },
  },
  required: ["count", "even"],
  additionalProperties: false,
};

/** Run ids `awf run --id` and `awf emit --id` take, and ids they refuse: one table for each copy of the rule. */
export const RUN_IDS = {
  valid: ["a", "PROJ-7", "42", "mr.12_b@c-d", "Z".repeat(128)],
  invalid: ["", "-x", ".x", "_x", "@x", "a b", "a/b", "a:b", "é", "Z".repeat(129)],
} as const;
