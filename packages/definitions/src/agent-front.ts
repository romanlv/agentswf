// The shape of an agent's frontmatter.
import type { JsonSchema } from "@agentswf/contract/schema";
import type { JsonObject } from "@agentswf/contract/workflow";
import Type, { type Static } from "typebox";
import type { Fields } from "./code";
import { closed, type Elsewhere, NonEmpty } from "./shape";

const Target = {
  effort: Type.Optional(NonEmpty),
  placement: Type.Optional(Type.Enum(["tui", "headless"])),
};
const Skill = Type.Union([
  Type.Object({ path: NonEmpty }, closed),
  Type.Object({ repo: NonEmpty, skill: NonEmpty, ref: Type.Optional(NonEmpty) }, closed),
]);
const Entry = Type.Object(
  {
    event: NonEmpty,
    do: Type.Optional(NonEmpty),
    prompt: Type.Optional(NonEmpty),
    timeout: Type.Optional(NonEmpty),
    // Whether it is a timetable is `scheduleProblem`'s to say.
    repeat: Type.Optional(
      Type.Object(
        {
          every: Type.Optional(NonEmpty),
          cron: Type.Optional(NonEmpty),
          timezone: Type.Optional(NonEmpty),
        },
        closed,
      ),
    ),
  },
  closed,
);

/** What awf knows of it. */
const AGENT = Type.Object(
  {
    runtime: Type.Union([
      NonEmpty,
      Type.Object({ harness: NonEmpty, model: NonEmpty, ...Target }, closed),
      Type.Object(
        {
          alias: NonEmpty,
          harness: Type.Optional(NonEmpty),
          model: Type.Optional(NonEmpty),
          ...Target,
        },
        closed,
      ),
    ]),
    skills: Type.Optional(Type.Array(Skill)),
    on: Type.Array(Entry),
  },
  closed,
);

export type AgentFront = Static<typeof AGENT> & { fields?: JsonObject };

/** The shape of the frontmatter, `fields` having the schema the workflow gives it. */
export function shapeWith(fields: Fields): JsonSchema {
  const { properties, required = [] } = AGENT as unknown as Fields;
  return {
    type: "object",
    ...closed,
    properties: { ...properties, fields },
    required: fields.required?.length ? [...required, "fields"] : required,
  };
}

/** Where a field belongs that isn't one of the frontmatter's own: what awf has elsewhere, and the workflow's. */
export function elsewhere(fields: Fields): Elsewhere {
  const places: [says: string, names: string[]][] = [
    [
      "goes in runtime: { harness: claude, model: sonnet }",
      ["alias", "harness", "model", "effort", "placement"],
    ],
    ["goes with an event, under on", ["event", "do", "prompt", "timeout", "repeat"]],
    ["is the text before the first ## section", ["instructions"]],
    ["is given in code, to agents.open", ["key", "cwd", "sandbox", "pane", "tools", "keepAlive"]],
    ["is given in code, as an event's output", ["schema", "output"]],
    ["is given in code, to agent.run", ["label", "nudge"]],
    ["goes under fields", Object.keys(fields.properties)],
  ];
  return Object.fromEntries(places.flatMap(([says, names]) => names.map((name) => [name, says])));
}

/** One of the file's `on`, and one of its `skills`. */
export type Entry = Static<typeof Entry>;
export type Skill = Static<typeof Skill>;
