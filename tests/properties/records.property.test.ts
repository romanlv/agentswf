import { afterAll } from "bun:test";
import { appendFileSync, mkdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import type { EventLine, RunLine } from "../../packages/contract/src/records";
import { appendIn, inFile, readIn } from "../../packages/engine/src/in-lines";
import { claimRunLines, readRunLines, runLinesFile } from "../../packages/engine/src/run-lines";
import {
  type Cursor,
  decodeCursor,
  decodeHandle,
  encodeCursor,
  encodeHandle,
  type Handle,
} from "../../packages/engine/src/run-read";
import { logFile, readEventsFrom } from "../../packages/engine/src/runs";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { property } from "./property";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());
const root = dirs.tempRunDir();

function emptyRun(): string {
  const dir = join(root, "run");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  return dir;
}

const AT = "2026-10-11T09:00:00.000Z";
/** With characters of several bytes, which a crash can cut inside, and line ends. */
const said = fc.oneof(fc.string({ unit: "grapheme", maxLength: 8 }), fc.constantFrom("\n", "\r\n"));

/** Writers one after another: what each appends, and how much of its last line its crash lost. */
const writers = fc.array(
  fc.record({ texts: fc.array(said, { minLength: 1, maxLength: 4 }), lost: fc.nat({ max: 120 }) }),
  { minLength: 1, maxLength: 4 },
);

/** Cuts up to `lost` bytes off the line that starts at `before`; what is left of it. */
function tear(path: string, before: number, lost: number): "whole" | "no newline" | "torn" {
  const { size } = statSync(path);
  const cut = Math.min(lost, size - before);
  truncateSync(path, size - cut);
  return cut === 0 ? "whole" : cut === 1 ? "no newline" : "torn";
}

property(
  "a crash at any byte of run.jsonl costs the line it tore and no other",
  writers,
  async (attempts) => {
    const dir = emptyRun();
    const path = runLinesFile(dir);
    const expected: RunLine[] = [];
    for (const [index, { texts, lost }] of attempts.entries()) {
      const attempt = index + 1;
      const lines = await claimRunLines(dir, attempt, AT);
      expected.push({ kind: "claimed", attempt, at: AT });
      let before = 0;
      for (const text of texts) {
        const line: RunLine = {
          kind: "stage",
          attempt,
          at: AT,
          name: "plan",
          outcome: "failed",
          started: AT,
          reason: text,
        };
        before = statSync(path).size;
        await lines.append(line);
        expected.push(line);
      }
      if (tear(path, before, lost) !== "whole") expected.pop();
      const { lines: read } = await readRunLines(dir);
      if (!Bun.deepEquals(read, expected)) throw new Error(`read ${JSON.stringify(read)}`);
    }
  },
  { runs: 150 },
);

property(
  "a crash at any byte of in.jsonl costs the event it tore and no other",
  writers,
  async (senders) => {
    const dir = emptyRun();
    const path = inFile(dir);
    const expected: EventLine[] = [];
    for (const { texts, lost } of senders) {
      let before = 0;
      for (const text of texts) {
        const line = { at: AT, id: `m${expected.length}`, name: "said", data: text, from: "me" };
        before = Bun.file(path).size;
        await appendIn(dir, line);
        expected.push(line);
      }
      if (tear(path, before, lost) === "torn") expected.pop();
      const read = await readIn(dir);
      if (!Bun.deepEquals(read, expected)) throw new Error(`read ${JSON.stringify(read)}`);
    }
  },
  { runs: 150 },
);

property(
  "an event log read as it grows gives the lines, and their numbers, a read at once does",
  fc.record({
    lines: fc.array(
      fc.oneof(
        said.map((text) => JSON.stringify({ version: 1, attempt: 1, at: AT, kind: "log", text })),
        fc.constantFrom("", "{", "null", "7", '{"kind":"of a later awf","version":1,"attempt":1}'),
      ),
      { maxLength: 8 },
    ),
    chunks: fc.array(fc.integer({ min: 1, max: 150 }), { maxLength: 12 }),
  }),
  async ({ lines, chunks }) => {
    const dir = emptyRun();
    const bytes = Buffer.from(lines.map((line) => `${line}\n`).join(""));
    writeFileSync(logFile(dir), "");
    let mark = { offset: 0, count: 0 };
    const inParts: unknown[] = [];
    let written = 0;
    for (const size of [...chunks, bytes.length]) {
      appendFileSync(logFile(dir), bytes.subarray(written, written + size));
      written += size;
      const read = await readEventsFrom(dir, mark);
      inParts.push(...read.lines);
      mark = read.mark;
    }
    const whole = await readEventsFrom(dir, { offset: 0, count: 0 });
    if (!Bun.deepEquals(inParts, whole.lines) || !Bun.deepEquals(mark, whole.mark))
      throw new Error(`in parts ${JSON.stringify(inParts)}, whole ${JSON.stringify(whole.lines)}`);
    if (
      whole.lines.some(({ number, line }) => !Bun.deepEquals(JSON.parse(lines[number - 1]!), line))
    )
      throw new Error("a line's number is not its place in the file");
  },
  { runs: 300 },
);

const line = fc.integer({ min: 1, max: 2 ** 40 });
const file = fc
  .tuple(fc.integer({ min: 1, max: 99 }), fc.option(fc.stringMatching(/^[0-9a-f]{12}$/)))
  .map(([n, key]) => (key === null ? `a${n}` : `a${n}-${key}`));
const handles: fc.Arbitrary<Handle> = fc.oneof(
  fc.record({ kind: fc.constantFrom("event" as const, "run" as const, "in" as const), line }),
  fc.record({
    kind: fc.constant("activity" as const),
    file,
    offset: fc.nat({ max: 2 ** 40 }),
    index: fc.nat({ max: 50 }),
  }),
);
const cursors: fc.Arbitrary<Cursor> = fc.record({
  log: fc.nat(),
  run: fc.nat(),
  in: fc.nat(),
  files: fc.dictionary(file, fc.nat({ max: 2 ** 40 }), { noNullPrototype: true }),
});

property("a handle and a cursor read back as they were", fc.tuple(handles, cursors), (given) => {
  const [handle, cursor] = given;
  const read = [decodeHandle(`@${encodeHandle(handle)}`), decodeCursor(encodeCursor(cursor))];
  if (!Bun.deepEquals(read, given)) throw new Error(`read ${JSON.stringify(read)}`);
});
