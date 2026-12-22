// What an agent's file has to hold to, one rule at a time, against itself and against the code.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { positiveDurationMilliseconds } from "@agentswf/contract/workflow";
import { type AgentFile, type CodeSide, folderOf, textOf } from "./agent-file";
import { meantAs, nearest, sameEvents, unknownName } from "./names";
import type { Tell } from "./problems";
import { checkText } from "./text-checks";
import { checkTimetable } from "./timetable";

export function checkAgent(agent: AgentFile, code: CodeSide, tell: Tell): void {
  checkEvents(agent, code, tell);
  checkSections(agent, tell);
  checkPlaceholders(agent, code, tell);
  checkTimeouts(agent, tell);
  checkRepeats(agent, code, tell);
  checkSkills(agent, tell);
}

/** Each event is in both the file and the code, once. */
function checkEvents({ entries, onLine }: AgentFile, { events }: CodeSide, tell: Tell): void {
  sameEvents(
    entries.map(({ event }) => event),
    [...events.keys()],
    tell,
    { line: onLine, says: (event) => `the code also sends "${event}"; add it under on` },
  );
}

/** Each event has one text to tell, and each section is told at some event. */
function checkSections({ entries, sections }: AgentFile, tell: Tell): void {
  const titles = sections.map(({ title }) => title);
  for (const { line, section, prompt } of entries) {
    if ((section === undefined) === (prompt === undefined))
      tell(line, "an event has do, a ## section of this file, or prompt");
    if (section && !titles.includes(section.value))
      tell(section.line, unknownName("section", section.value, titles));
  }
  const told = entries.map(({ section }) => section && nearest(section.value, titles));
  for (const [nth, { title, line, text }] of sections.entries()) {
    const first = titles.indexOf(title);
    if (first < nth) tell(line, `"${title}" is here twice; first at line ${sections[first]!.line}`);
    else if (!told.includes(title)) tell(line, `no event does "${title}"`);
    else if (text === "") tell(line, `"${title}" says nothing`);
  }
}

/** The introduction may use the file's own fields; what is told at an event, its input too. */
function checkPlaceholders(agent: AgentFile, { events, fields }: CodeSide, tell: Tell): void {
  const settings = { schema: fields, values: agent.fields };
  const later = [...events.values()].map(({ input }) => input);
  checkText(agent.introduction, { settings, later }, tell);
  const names = agent.entries.map(({ event }) => event.value);
  for (const entry of agent.entries) {
    // A misspelt event is checked as the one it was meant as, so that its text's own mistakes are told now,
    // and not once it is put right. `textOf` does the same for a section.
    const event = events.get(meantAs(entry.event.value, names, [...events.keys()]) ?? "");
    const text = textOf(entry, agent.sections);
    if (event && text) checkText(text, { input: event.input, settings }, tell);
  }
}

function checkTimeouts({ entries }: AgentFile, tell: Tell): void {
  for (const { timeout } of entries) {
    if (!timeout) continue;
    try {
      positiveDurationMilliseconds(timeout.value, "a turn's timeout");
    } catch (error) {
      tell(timeout.line, (error as Error).message);
    }
  }
}

/** A repeat is a timetable, on an event the code takes a `Tick` with. */
function checkRepeats({ entries }: AgentFile, { events }: CodeSide, tell: Tell): void {
  for (const { event, repeat } of entries) {
    if (!repeat || !checkTimetable(repeat.value, repeat.line, tell)) continue;
    if (events.get(event.value)?.tick === false)
      tell(
        repeat.line,
        `"${event.value}" has repeat, so the code declares it with input: Tick, which the prompt gets`,
      );
  }
}

function checkSkills({ path, skills = [] }: AgentFile, tell: Tell): void {
  for (const { value: skill, line } of skills)
    if ("path" in skill && !existsSync(join(folderOf(skill.path, path), "SKILL.md")))
      tell(line, `there is no SKILL.md in ${skill.path}`);
}
