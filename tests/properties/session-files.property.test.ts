import { afterAll } from "bun:test";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { readActivity } from "../../packages/harness/src/activity/read";
import { createClaudeReceiptReducer } from "../../packages/harness/src/turns/claude";
import { createCodexTurnReducer } from "../../packages/harness/src/turns/codex";
import { prepareTurnRecord, type TurnReducer } from "../../packages/harness/src/turns/record";
import { property } from "./property";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());
const root = dirs.tempRunDir();
const file = join(root, "session.jsonl");

const AT = "2026-10-11T09:00:00.000Z";
const foreign = fc.constantFrom("", "null", "{", "7");
const text = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 10 }),
  fc.constantFrom("né\n", "✅"),
);
const line = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.array(text, { maxLength: 3 }).map((blocks) =>
      JSON.stringify({
        type: "assistant",
        timestamp: AT,
        message: { content: blocks.map((each) => ({ type: "text", text: each })) },
      }),
    ),
  },
  { weight: 1, arbitrary: foreign },
);
/** How many bytes a file grows by at a time. */
const growth = fc.array(fc.integer({ min: 1, max: 250 }), { maxLength: 8 });

/** Appends `bytes` to `path` a part at a time, the last taking what is left; false once it is whole. */
function growing(path: string, bytes: Buffer, parts: readonly number[]): () => boolean {
  let written = 0;
  let part = 0;
  return () => {
    if (written >= bytes.length) return false;
    const end = part < parts.length ? written + parts[part++]! : bytes.length;
    appendFileSync(path, bytes.subarray(written, end));
    written = end;
    return true;
  };
}

property(
  "a session's activity read as its file grows, or a few lines or bytes at a time, is what a read of it whole gives",
  fc.record({
    lines: fc.array(line, { maxLength: 8 }),
    growth,
    limit: fc.record(
      { lines: fc.integer({ min: 1, max: 3 }), bytes: fc.integer({ min: 1, max: 300 }) },
      { requiredKeys: [] },
    ),
    tail: fc.integer({ min: 1, max: 600 }),
  }),
  async ({ lines, growth, limit, tail }) => {
    const bytes = Buffer.from(lines.map((each) => `${each}\n`).join(""));
    writeFileSync(file, "");
    const grow = growing(file, bytes, growth);
    const parts: unknown[] = [];
    let offset = 0;
    while (grow()) {
      for (let more = true; more; ) {
        const read = await readActivity("claude", file, offset, { full: true, ...limit });
        parts.push(...read.rows);
        offset = read.offset;
        more = read.more === true;
      }
    }
    const whole = await readActivity("claude", file, 0, { full: true });
    if (!Bun.deepEquals(parts, whole.rows) || offset !== whole.offset)
      throw new Error(`in parts ${JSON.stringify(parts)}, whole ${JSON.stringify(whole.rows)}`);
    for (const row of whole.rows) {
      const { rows } = await readActivity("claude", file, row.offset, { full: true, lines: 1 });
      if (!rows.some((each) => Bun.deepEquals(each, row)))
        throw new Error(`nothing at ${row.offset} is ${JSON.stringify(row)}`);
    }
    // The lines whose every byte is among the last `tail`.
    const last = await readActivity("claude", file, 0, { full: true, tail });
    const within = whole.rows.filter((row) => row.offset >= bytes.length - tail);
    if (!Bun.deepEquals(last.rows, within) || (last.cut ?? false) !== bytes.length > tail)
      throw new Error(`tail ${JSON.stringify(last)}, not ${JSON.stringify(within)}`);
  },
  { runs: 300 },
);

const MARKER = "[awf-delivery:op-1]";
const uuid = fc.constantFrom("a", "b", "c", "d");
const prompt = fc.constantFrom(`${MARKER} né?`, `quotes ${MARKER}`, "another prompt");
const claudeRow = fc.oneof(
  fc.record({
    type: fc.constant("user"),
    uuid,
    message: prompt.map((content) => ({ role: "user", content })),
  }),
  fc.record({
    type: fc.constant("assistant"),
    uuid,
    parentUuid: uuid,
    isSidechain: fc.boolean(),
    message: fc.record({
      role: fc.constant("assistant"),
      model: fc.constantFrom("claude", "<synthetic>"),
      content: prompt,
    }),
  }),
  fc.record({
    type: fc.constant("queue-operation"),
    operation: fc.constant("enqueue"),
    content: prompt,
  }),
  fc.record({
    type: fc.constant("system"),
    subtype: fc.constantFrom("turn_duration", "compact_boundary"),
  }),
  fc.constant({ type: "user", message: { content: "[Request interrupted by user]" } }),
);
const turn = fc.constantFrom("t1", "t2");
const codexRow = fc.oneof(
  fc.tuple(prompt, turn).map(([message, turn_id]) => ({
    type: "event_msg",
    payload: { type: "user_message", message, turn_id },
  })),
  fc.constant({ type: "response_item", payload: { type: "message", role: "assistant" } }),
  fc
    .tuple(fc.constantFrom("task_complete", "turn_aborted", "task_started"), turn)
    .map(([type, turn_id]) => ({ type: "event_msg", payload: { type, turn_id } })),
);
const watched = (row: fc.Arbitrary<object>) =>
  fc.array(
    fc.oneof(
      { weight: 9, arbitrary: row.map((each) => JSON.stringify(each)) },
      { weight: 1, arbitrary: foreign },
    ),
    { maxLength: 10 },
  );

const turns = fc.oneof(
  watched(claudeRow).map((lines) => ({ lines, reducer: () => createClaudeReceiptReducer(MARKER) })),
  watched(codexRow).map((lines) => ({ lines, reducer: () => createCodexTurnReducer(MARKER) })),
);

/** What the lines say of the turn, each thing as it is first said. */
function told(lines: readonly string[], reducer: TurnReducer): string[] {
  const seen: string[] = [];
  for (const each of lines) {
    let row: unknown;
    try {
      row = JSON.parse(each);
    } catch {
      continue;
    }
    const { accepted, received, ended } = reducer.push(row);
    if (accepted && !seen.includes("accepted")) seen.push("accepted");
    if (received && !seen.includes("received")) seen.push("received");
    if (ended) return [...seen, ended];
  }
  return seen;
}

property(
  "a turn watched as its session file grows is told as its lines read whole say",
  fc.record({ turn: turns, before: watched(claudeRow), growth, known: fc.boolean() }),
  async ({ turn: { lines, reducer }, before, growth, known }) => {
    rmSync(file, { force: true });
    if (known) writeFileSync(file, before.map((each) => `${each}\n`).join(""));
    const place = { root, directories: [""], ...(known ? { known: "session.jsonl" } : {}) };
    const watch = await prepareTurnRecord(place, MARKER, reducer);
    const grow = growing(file, Buffer.from(lines.map((each) => `${each}\n`).join("")), growth);
    // A file named by no one is found by looking, so it is there to find when the watch begins.
    if (!known) grow();
    const heard: string[] = [];
    await watch.watch(
      new AbortController().signal,
      {
        accepted: () => heard.push("accepted"),
        received: () => heard.push("received"),
        ended: (how) => heard.push(how),
      },
      async () => grow(),
    );
    const expected = told(lines, reducer());
    if (!Bun.deepEquals(heard, expected)) throw new Error(`heard ${heard}, not ${expected}`);
  },
  { runs: 150 },
);
