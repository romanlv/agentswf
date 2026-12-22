// `repeat` in an agent's file: what is read, and what is told.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Tick } from "@agentswf/contract/workflow";
import Type from "typebox";
import { DefinitionError, readAgent } from "./index";

const folder = mkdtempSync(join(tmpdir(), "timetables-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let written = 0;
function write(text: string): URL {
  const path = join(folder, `${written++}.md`);
  writeFileSync(path, text);
  return pathToFileURL(path);
}

function problems(read: () => unknown): string[] {
  try {
    read();
    return [];
  } catch (error) {
    if (!(error instanceof DefinitionError)) throw error;
    return error.problems.map(({ line, problem }) => `${line}: ${problem}`);
  }
}

const agent = (entry: string) => `---
runtime: codex
on:
  - event: progress
    do: progress
${entry}
---

## progress

Since {since}, at {at}.
`;

const read = (text: string) => readAgent(write(text), { events: { progress: { input: Tick } } });

describe("repeat in an agent's file", () => {
  test("is the timetable wf.every takes, and its Tick fills the prompt", () => {
    const reader = read(agent("    repeat: { every: 30m }"));
    expect(reader.repeat("progress")).toEqual({ every: "30m" });
    const turn = reader.turn("progress", { at: "10:30", since: "10:00" });
    expect(turn.prompt).toBe("Since 10:00, at 10:30.");
    const cron = read(agent('    repeat: { cron: "0 9 * * *", timezone: Europe/London }'));
    expect(cron.repeat("progress")).toEqual({ cron: "0 9 * * *", timezone: "Europe/London" });
  });

  test("is undefined with none, so the task is paused", () => {
    expect(read(agent("")).repeat("progress")).toBeUndefined();
  });

  test("tells what is wrong at its line", () => {
    expect(problems(() => read(agent("    repeat: { every: 30s }")))).toEqual([
      "6: every is minutes, hours or days, at least 1m, as a tick comes once a minute; not 30s",
    ]);
    expect(problems(() => read(agent("    repeat: { every: 1h, cron: '0 * * * *' }")))).toEqual([
      "6: a schedule has every or cron, one of them",
    ]);
    expect(problems(() => read(agent("    repeat: { evry: 1h }")))[0]).toContain(
      'unknown field "evry"',
    );
  });

  test("needs the code to take a Tick with the event", () => {
    const text = agent("    repeat: { every: 30m }").replace("Since {since}, at {at}.", "Go.");
    expect(
      problems(() =>
        readAgent(write(text), {
          events: { progress: { input: Type.Object({ url: Type.String() }) } },
        }),
      ),
    ).toEqual([
      '6: "progress" has repeat, so the code declares it with input: Tick, which the prompt gets',
    ]);
  });
});
