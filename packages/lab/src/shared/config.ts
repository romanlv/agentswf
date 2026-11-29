import Type from "typebox";

const Text = Type.String({ minLength: 1 });

/** An agent the lab starts itself, such as the criteria judge: its harness and model. */
export const AgentSchema = Type.Object(
  {
    harness: Text,
    model: Text,
    /** The criteria judge's voters per criterion, odd: 3 when absent. */
    voters: Type.Optional(Type.Integer({ minimum: 1, maximum: 9, multipleOf: 1 })),
  },
  { additionalProperties: false },
);
export type Agent = Type.Static<typeof AgentSchema>;
