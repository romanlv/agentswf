// `readAgent`: an agent defined in a .md file. The workflow says which events it sends, and what comes with
// each; the file says how the agent runs, and which prompt answers an event.
import type {
  AgentOpenSpec,
  Duration,
  JsonObject,
  JsonValue,
  OutputOf,
  OutputSchema,
  Schedule,
} from "@agentswf/contract/workflow";
import { checkAgent } from "./agent-checks";
import {
  type AgentFile,
  type CodeSide,
  codeSide,
  folderOf,
  parseAgent,
  textOf,
} from "./agent-file";
import { unknownName } from "./names";
import { fill } from "./placeholders";
import { noteName } from "./problems";
import { readChecked } from "./read";
import { checkedInput } from "./schema";

/** What the code says of an event it sends an agent. */
export type EventSpec = {
  /** What comes with it, an object the prompt may use: `{url}`, `{case.title}`. Absent, nothing does. */
  input?: OutputSchema<JsonValue>;
  /** The form of the answer, as `agent.run` takes it. Absent, the agent answers in text. */
  output?: OutputSchema<JsonValue>;
};

type InputOf<Spec> = Spec extends { input: infer Input } ? [input: OutputOf<Input>] : [];

/** What `agent.run` and `agent.start` take. */
export type EventTurn<Spec> = { prompt: string; timeout?: Duration } & (Spec extends {
  output: infer Output;
}
  ? { schema: OutputSchema<OutputOf<Output>> }
  : { schema?: undefined });

export type AgentDefinition<Events, Own> = {
  /** What `wf.agents.open` takes beside the key. */
  readonly open: Pick<AgentOpenSpec, "runtime" | "instructions" | "skills">;
  /** The workflow's own settings, as the file has them under `fields`. */
  readonly fields: Own;
  /** The event's `repeat`, which `wf.every` takes; undefined without one, and then it never comes. */
  repeat(event: keyof Events & string): Schedule | undefined;
  /** The turn an event asks for, its prompt filled with what came with it. */
  turn<Name extends keyof Events & string>(
    event: Name,
    ...input: InputOf<Events[Name]>
  ): EventTurn<Events[Name]>;
};

/**
 * Reads an agent's file, beside the workflow: `new URL("./agents/tester.md", import.meta.url)`. Throws a
 * `DefinitionError`, with every problem and its line, when the file is wrong or doesn't fit the code.
 */
export function readAgent<
  const Events extends Readonly<Record<string, EventSpec>>,
  Own extends JsonObject = Record<never, never>,
>(
  file: URL,
  options: {
    /** The events the code sends this agent, by name. The file has each of them, and no other. */
    events: Events;
    /** The workflow's own settings: what the file has under `fields`, and its prompts may use. */
    fields?: OutputSchema<Own>;
  },
): AgentDefinition<Events, Own> {
  const code = codeSide(options);
  const read = readChecked(file, (source, tell) => {
    const agent = parseAgent(source, code, tell);
    if (!agent) return undefined;
    checkAgent(agent, code, tell);
    noteForEngine(agent);
    return agent;
  });
  if (read.fail) return unusable(read.fail);
  return defineAgent<Events, Own>(read.value, code);
}

function noteForEngine({ path: file, runtime, skills = [], entries }: AgentFile): void {
  noteName({ file, line: runtime.line, runtime: runtime.value });
  for (const { repeat } of entries)
    if (repeat) noteName({ file, line: repeat.line, timetable: repeat.value as Schedule });
  for (const { value: skill, line } of skills) if ("repo" in skill) noteName({ file, line, skill });
}

function defineAgent<Events, Own>(agent: AgentFile, code: CodeSide): AgentDefinition<Events, Own> {
  const { path, runtime, skills, entries, fields, introduction, sections } = agent;
  return {
    open: {
      runtime: runtime.value,
      ...(introduction.text ? { instructions: fill(introduction.text, fields) } : {}),
      ...(skills
        ? {
            skills: skills.map(({ value: skill }) =>
              "path" in skill ? { path: folderOf(skill.path, path) } : skill,
            ),
          }
        : {}),
    },
    fields: fields as Own,
    repeat(name) {
      if (!code.events.has(name))
        throw new Error(`${path}: ${unknownName("event", name, [...code.events.keys()])}`);
      return entries.find((each) => each.event.value === name)?.repeat?.value as
        | Schedule
        | undefined;
    },
    turn(name, ...given: [input?: unknown]) {
      const event = code.events.get(name);
      const entry = entries.find((each) => each.event.value === name);
      if (!event || !entry)
        throw new Error(`${path}: ${unknownName("event", name, [...code.events.keys()])}`);
      const input = checkedInput(event.input, given[0], `${path}: "${name}"`);
      return {
        // The file's own fields last: an input may have more in it than its schema says.
        prompt: fill(textOf(entry, sections)!.text, { ...input, ...fields }),
        ...(event.output ? { schema: event.output } : {}),
        ...(entry.timeout ? { timeout: entry.timeout.value as Duration } : {}),
      } as EventTurn<Events[typeof name]>;
    },
  };
}

/** In place of an agent whose file is wrong, while the engine gathers what is wrong in the others. */
function unusable(fail: () => never): AgentDefinition<never, never> {
  return {
    get open() {
      return fail();
    },
    get fields() {
      return fail();
    },
    repeat: fail,
    turn: fail,
  };
}
