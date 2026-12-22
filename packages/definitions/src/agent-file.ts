// An agent's .md file as plain data, each part with the line it is on, once its frontmatter fits its schema.
import { dirname, resolve } from "node:path";
import { parseJsonSchema } from "@agentswf/contract/schema";
import type {
  JsonObject,
  JsonValue,
  OutputSchema,
  RuntimeSelection,
} from "@agentswf/contract/workflow";
import { TICK_ID } from "@agentswf/contract/workflow";
import Type, { type Static } from "typebox";
import type { DefinitionFile, Section } from "./file";
import type { At, Text } from "./front";
import { nearest } from "./names";
import type { Tell } from "./problems";
import { closed, closedThrough, type Fields, fits, NonEmpty, objectSchema } from "./schema";
import { Timetable } from "./timetable";

const Target = {
  effort: Type.Optional(NonEmpty),
  placement: Type.Optional(Type.Enum(["tui", "headless"])),
};

/** The frontmatter awf knows. `fields` has the schema the workflow gives it. */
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
    skills: Type.Optional(
      Type.Array(
        Type.Union([
          Type.Object({ path: NonEmpty }, closed),
          Type.Object({ repo: NonEmpty, skill: NonEmpty, ref: Type.Optional(NonEmpty) }, closed),
        ]),
      ),
    ),
    on: Type.Array(
      Type.Object(
        {
          event: NonEmpty,
          do: Type.Optional(NonEmpty),
          prompt: Type.Optional(NonEmpty),
          timeout: Type.Optional(NonEmpty),
          repeat: Type.Optional(Timetable),
        },
        closed,
      ),
    ),
  },
  closed,
);

function schemaFor(fields: Fields): Fields {
  const awf = AGENT as unknown as Fields;
  return {
    ...awf,
    properties: { ...awf.properties, fields },
    required: [...(awf.required ?? []), ...(fields.required?.length ? ["fields"] : [])],
  };
}

/** Where a field belongs that isn't one of the frontmatter's own: what awf has elsewhere, and the workflow's. */
function misplaced(fields: Fields): Record<string, string> {
  const each = (names: string[], says: string) =>
    Object.fromEntries(names.map((name) => [name, says]));
  return {
    ...each(
      ["alias", "harness", "model", "effort", "placement"],
      "goes in runtime: { harness: claude, model: sonnet }",
    ),
    ...each(["event", "do", "prompt", "timeout", "repeat"], "goes with an event, under on"),
    ...each(["instructions"], "is the text before the first ## section"),
    ...each(
      ["key", "cwd", "sandbox", "pane", "tools", "keepAlive"],
      "is given in code, to agents.open",
    ),
    ...each(["schema", "output"], "is given in code, as an event's output"),
    ...each(["label", "nudge"], "is given in code, to agent.run"),
    ...each(Object.keys(fields.properties), "goes under fields"),
  };
}

export type Skill = { path: string } | { repo: string; skill: string; ref?: string };

/** One of the file's `on`: an event, and the section or the prompt that answers it. */
export type Entry = {
  line: number;
  event: At<string>;
  section?: At<string>;
  prompt?: Text;
  timeout?: At<string>;
  repeat?: At<unknown>;
};

/** An agent's file as plain data, each part with its line. */
export type AgentFile = {
  path: string;
  runtime: At<RuntimeSelection>;
  skills?: At<Skill>[];
  onLine: number;
  entries: Entry[];
  /** The workflow's own. */
  fields: JsonObject;
  introduction: Text;
  sections: Section[];
};

/** What the code says of its events, by name, and of its own fields, their schemas checked. */
export type CodeSide = { events: ReadonlyMap<string, CodeEvent>; fields: Fields };
type CodeEvent = { input: Fields; output?: OutputSchema<JsonValue>; tick: boolean };

/** Checks the code's own side, whose mistakes are the code's and throw as they are. */
export function codeSide(options: {
  events: Readonly<Record<string, { input?: unknown; output?: OutputSchema<JsonValue> }>>;
  fields?: unknown;
}): CodeSide {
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

export function parseAgent(
  { path, front, introduction, sections }: DefinitionFile,
  code: CodeSide,
  tell: Tell,
): AgentFile | undefined {
  if (!fits(schemaFor(code.fields), front, tell, misplaced(code.fields))) return undefined;

  const given = front.value as Static<typeof AGENT> & { fields?: JsonObject };
  type Where = (string | number)[];
  const at = <T>(value: T, ...where: Where): At<T> => ({ value, line: front.lineOf(...where) });
  const maybeAt = <T>(value: T | undefined, ...where: Where) =>
    value === undefined ? undefined : at(value, ...where);
  return {
    path,
    runtime: at(given.runtime, "runtime"),
    skills: given.skills?.map((skill, nth) => at<Skill>(skill, "skills", nth)),
    onLine: front.keyLineOf("on"),
    entries: given.on.map((entry, nth) => ({
      line: front.lineOf("on", nth),
      event: at(entry.event, "on", nth, "event"),
      section: maybeAt(entry.do, "on", nth, "do"),
      prompt: entry.prompt === undefined ? undefined : front.textAt("prompt", "on", nth, "prompt"),
      timeout: maybeAt(entry.timeout, "on", nth, "timeout"),
      repeat: maybeAt(entry.repeat, "on", nth, "repeat"),
    })),
    fields: given.fields ?? {},
    introduction,
    sections,
  };
}

/** What is told at an event: its prompt, or the section it was meant to name; given both, neither is. */
export function textOf({ prompt, section }: Entry, sections: readonly Section[]): Text | undefined {
  if (!section) return prompt;
  if (prompt) return undefined;
  const title = nearest(
    section.value,
    sections.map((each) => each.title),
  );
  return sections.find((each) => each.title === title);
}

/** A skill's folder, beside the file that names it. */
export function folderOf(skill: string, file: string): string {
  return resolve(dirname(file), skill);
}
