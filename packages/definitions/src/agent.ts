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
import { type AgentFile, readAgentFile, type Task } from "./agent-file";
import { type AgentCode, agentCode, checkedInput } from "./code";
import { unknownName } from "./names";
import { fill } from "./placeholders";
import { DefinitionError } from "./problems";
import { readDefinition } from "./source";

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
  const code = agentCode(options);
  const agent = readDefinition(file, (source) => readAgentFile(source, code));
  return agent instanceof DefinitionError ? unusable(agent) : defineAgent<Events, Own>(agent, code);
}

function defineAgent<Events, Own>(agent: AgentFile, code: AgentCode): AgentDefinition<Events, Own> {
  const { path, runtime, skills, fields, introduction, tasks } = agent;
  const taskOf = (event: string): Task => {
    const task = tasks.get(event);
    if (!task) throw new Error(`${path}: ${unknownName("event", event, [...code.events.keys()])}`);
    return task;
  };
  return {
    open: {
      runtime,
      ...(introduction ? { instructions: fill(introduction, fields) } : {}),
      ...(skills ? { skills } : {}),
    },
    fields: fields as Own,
    repeat: (event) => taskOf(event).repeat,
    turn(event, ...given: [input?: unknown]) {
      const { input: schema, output, text, timeout } = taskOf(event);
      const input = checkedInput(schema, given[0], `${path}: "${event}"`);
      return {
        // The file's own fields last: an input may have more in it than its schema says.
        prompt: fill(text, { ...input, ...fields }),
        ...(output ? { schema: output } : {}),
        ...(timeout ? { timeout } : {}),
      } as EventTurn<Events[typeof event]>;
    },
  };
}

/** In place of an agent whose file is wrong, while the engine gathers what is wrong in the others. */
function unusable(error: DefinitionError): AgentDefinition<never, never> {
  const fail = (): never => {
    throw error;
  };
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
