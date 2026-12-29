// An agent's .md file, held to its shape and matched to the code.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Duration,
  type JsonObject,
  positiveDurationMilliseconds,
  type RuntimeSelection,
  type Schedule,
  type SkillSource,
  scheduleProblem,
} from "@agentswf/contract/workflow";
import { type AgentFront, type Entry, elsewhere, type Skill, shapeWith } from "./agent-front";
import type { AgentCode, CodeEvent } from "./code";
import type { Section, Text } from "./markdown";
import { matchEvents, nearest, unknownName } from "./names";
import { checkPlaceholders } from "./placeholders";
import { holdTo } from "./shape";
import type { Source } from "./source";
import type { Spot } from "./spot";

/** What the agent does at an event. */
export type Task = CodeEvent & { text: string; timeout?: Duration; repeat?: Schedule };

export type AgentFile = {
  path: string;
  runtime: RuntimeSelection;
  skills?: SkillSource[];
  /** The workflow's own settings. */
  fields: JsonObject;
  introduction: string;
  tasks: ReadonlyMap<string, Task>;
};

/** Tells what is wrong with the file, against itself and against the code; sound only when nothing was told. */
export function readAgentFile(source: Source, code: AgentCode): AgentFile {
  const { path, report, introduction } = source;
  holdTo(shapeWith(code.fields), source.front, elsewhere(code.fields));
  report.throwIfWrong();
  const front = source.front as Spot<AgentFront>;
  const runtime = front.at("runtime");
  runtime.askEngine({ kind: "runtime", runtime: runtime.value });
  const fields = front.at("fields")?.value ?? {};
  checkPlaceholders(introduction, {
    settings: { schema: code.fields, values: fields },
    later: [...code.events.values()].map(({ input }) => input),
  });
  return {
    path,
    runtime: runtime.value,
    skills: front
      .at("skills")
      ?.children()
      .map((skill) => skillOf(skill, path)),
    fields,
    introduction: introduction.text,
    tasks: tasksOf(front, source, code),
  };
}

/** What is told at each event, the file's events and sections held to the code's and to each other. */
function tasksOf(front: Spot<AgentFront>, source: Source, code: AgentCode): Map<string, Task> {
  const on = front.at("on");
  const entries = on.children();
  const events = matchEvents(
    entries.map((entry) => entry.at("event")),
    [...code.events.keys()],
    (event) => on.key.tell(`the code also sends "${event}"; add it under on`),
  );
  const done = entries.map((entry) => sectionOf(entry, source.sections));
  checkSections(source, done);

  const settings = { schema: code.fields, values: front.at("fields")?.value ?? {} };
  const tasks = new Map<string, Task>();
  for (const [nth, entry] of entries.entries()) {
    const text = textOf(entry, done[nth]);
    const timeout = timeoutOf(entry);
    const repeat = repeatOf(entry, code);
    // A misspelt event or section is taken as the one it was meant as, so that the text's own mistakes are
    // told now, and not once it is put right.
    const name = events[nth];
    const event = name === undefined ? undefined : code.events.get(name);
    if (name === undefined || !event || !text) continue;
    checkPlaceholders(text, { input: event.input, settings });
    tasks.set(name, { ...event, text: text.text, timeout, repeat });
  }
  return tasks;
}

/** The section an entry does. */
function sectionOf(entry: Spot<Entry>, sections: readonly Section[]): Section | undefined {
  const named = entry.at("do");
  if (!named) return undefined;
  const titles = sections.map(({ title }) => title);
  const title = nearest(named.value, titles);
  if (title !== named.value) named.tell(unknownName("section", named.value, titles, title));
  return sections.find((each) => each.title === title);
}

/** What is told at an entry: its prompt or its section. */
function textOf(entry: Spot<Entry>, section: Section | undefined): Text | undefined {
  const prompt = entry.at("prompt")?.text("prompt");
  if ((prompt === undefined) !== (entry.at("do") === undefined)) return prompt ?? section;
  entry.tell("an event has do, a ## section of this file, or prompt");
  return undefined;
}

function timeoutOf(entry: Spot<Entry>): Duration | undefined {
  const timeout = entry.at("timeout");
  if (!timeout) return undefined;
  try {
    positiveDurationMilliseconds(timeout.value, "a turn's timeout");
  } catch (error) {
    timeout.tell((error as Error).message);
  }
  return timeout.value as Duration;
}

/** A repeat is a timetable, on an event the code takes a `Tick` with. */
function repeatOf(entry: Spot<Entry>, { events }: AgentCode): Schedule | undefined {
  const repeat = entry.at("repeat");
  if (!repeat) return undefined;
  const timetable = repeat.value as Schedule;
  const problem = scheduleProblem(timetable);
  if (problem) repeat.tell(problem);
  else {
    repeat.askEngine({ kind: "timetable", timetable });
    const { value: event } = entry.at("event");
    if (events.get(event)?.tick === false)
      repeat.tell(
        `"${event}" has repeat, so the code declares it with input: Tick, which the prompt gets`,
      );
  }
  return timetable;
}

/** Each section has a text of its own, and is one of the `done`. */
function checkSections({ report, sections }: Source, done: (Section | undefined)[]): void {
  const seen = new Map<string, number>();
  for (const { title, line, text } of sections) {
    const first = seen.get(title);
    if (first !== undefined) report.tell(line, `"${title}" is here twice; first at line ${first}`);
    else if (!done.some((each) => each?.title === title))
      report.tell(line, `no event does "${title}"`);
    else if (text === "") report.tell(line, `"${title}" says nothing`);
    seen.set(title, first ?? line);
  }
}

/** A skill as awf takes it, its folder found beside the file that names it. */
function skillOf(spot: Spot<Skill>, file: string): SkillSource {
  const { value: skill } = spot;
  if ("repo" in skill) {
    spot.askEngine({ kind: "skill", skill });
    return skill;
  }
  const path = resolve(dirname(file), skill.path);
  if (!existsSync(join(path, "SKILL.md"))) spot.tell(`there is no SKILL.md in ${skill.path}`);
  return { path };
}
