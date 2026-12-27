import { afterAll } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import type { LogsJson } from "../../packages/contract/src/records";
import { inFile } from "../../packages/engine/src/in-lines";
import { logsCommand } from "../../packages/engine/src/logs-command";
import { runLinesFile } from "../../packages/engine/src/run-lines";
import { encodeCursor, START } from "../../packages/engine/src/run-read";
import { createRun, logFile } from "../../packages/engine/src/runs";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { property } from "./property";

const dirs = createTempRunDirs();
const cleanup = () => dirs.cleanup();
const cwd = dirs.tempRunDir();
const home = join(cwd, "home");
const project = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));

const at = (second: number) => new Date(Date.UTC(2026, 9, 11, 9, 0, second)).toISOString();
const jsonl = (rows: readonly object[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");

type LoggedRun = {
  /** Seconds into the run of each line of its log, as they are written. */
  logged: number[];
  /** Of each event it was sent. */
  sent: number[];
  /** Two agents' native rows: when, and how many things the agent did in one. */
  sessions: { time: number; items: number }[][];
};

const time = fc.integer({ min: 1, max: 30 });
const row = fc.record({ time, items: fc.nat({ max: 3 }) });

const runs: fc.Arbitrary<LoggedRun> = fc.record({
  logged: fc.array(time, { maxLength: 12 }),
  sent: fc.array(time, { maxLength: 12 }),
  sessions: fc.array(fc.array(row, { maxLength: 12 }), { maxLength: 2 }),
});

/** The same run, each file's lines written in the order of their times. */
const inOrder = ({ logged, sent, sessions }: LoggedRun): LoggedRun => ({
  logged: logged.toSorted((a, b) => a - b),
  sent: sent.toSorted((a, b) => a - b),
  sessions: sessions.map((rows) => rows.toSorted((a, b) => a.time - b.time)),
});

/** A run that ended, its log, its events and two agents' claude sessions as given. */
async function write({ logged, sent, sessions }: LoggedRun) {
  rmSync(join(cwd, ".awf"), { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  const run = await createRun(join(cwd, ".awf", "runs"), {
    id: "r1",
    workflow: "review",
    argv: [],
    cwd,
    sandbox: null,
  });
  mkdirSync(join(run.dir, "attempts"), { recursive: true });
  const attempt = {
    kind: "attempt",
    attempt: 1,
    file: join(cwd, "review.ts"),
    flags: { timeout: "1h" },
    started: at(0),
    outcome: "completed",
    ended: at(60),
  };
  writeFileSync(join(run.dir, "attempts", "1.json"), JSON.stringify(attempt));
  const agents = sessions.map((rows, index) => ({ agent: `agent-${index}`, rows, index }));
  const session = (index: number) => `5f0c2a9e-3b7d-4e1a-9c6b-2d8e4f7a1b3${index}`;
  const event = { version: 1, attempt: 1 };
  writeFileSync(
    logFile(run.dir),
    jsonl([
      ...agents.map(({ agent }) => ({
        ...event,
        kind: "agent-opened",
        at: at(0),
        agent,
        callPath: [],
        harness: "claude",
        cwd,
        home,
      })),
      ...logged.map((time) => ({ ...event, kind: "log", at: at(time), text: "said" })),
    ]),
  );
  writeFileSync(
    runLinesFile(run.dir),
    jsonl(
      agents.map(({ agent, index }) => ({
        kind: "session",
        attempt: 1,
        at: at(1),
        agent,
        harness: "claude",
        session: session(index),
      })),
    ),
  );
  writeFileSync(
    inFile(run.dir),
    jsonl(
      sent.map((time, n) => ({ at: at(time), id: `m${n}`, name: "said", data: null, from: "me" })),
    ),
  );
  for (const { rows, index } of agents) {
    const block = { type: "text", text: "did" };
    const native = rows.map(({ time, items }) => ({
      type: "assistant",
      timestamp: at(time),
      message: { content: Array.from({ length: items }, () => block) },
    }));
    writeFileSync(join(project, `${session(index)}.jsonl`), jsonl(native));
  }
}

async function page(after: string, limit: number): Promise<LogsJson> {
  let out = "";
  let err = "";
  const code = await logsCommand(
    ["--json", "--after", after, "--limit", String(limit)],
    cwd,
    { stdout: (text) => (out += text), stderr: (text) => (err += text) },
    { now: () => Date.parse(at(60)), sleep: async () => {} },
    cwd,
  );
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as LogsJson;
}

const handlesOf = ({ events }: LogsJson) => events.map(({ handle }) => handle);

/** The handles `awf logs --json` shows of a run, all on one page, and `limit` at a time. */
async function pagesOf(
  run: LoggedRun,
  limit: number,
): Promise<{ whole: string[]; paged: string[] }> {
  await write(run);
  const whole = handlesOf(await page(encodeCursor(START), 1_000));
  const paged: string[] = [];
  let cursor: string | undefined = encodeCursor(START);
  // A page that shows something again could go on for ever.
  while (cursor !== undefined && paged.length <= whole.length) {
    const read: LogsJson = await page(cursor, limit);
    paged.push(...handlesOf(read));
    cursor = read.more?.newer ? read.cursor : undefined;
  }
  return { whole, paged };
}

afterAll(cleanup);

property(
  "a run read a page at a time shows what one page of it all does, in its order",
  fc.tuple(runs.map(inOrder), fc.integer({ min: 1, max: 7 })),
  async ([run, limit]) => {
    const { whole, paged } = await pagesOf(run, limit);
    if (!Bun.deepEquals(paged, whole)) throw new Error(`paged ${paged}, whole ${whole}`);
  },
  { runs: 60 },
);

property(
  "a page shows nothing an earlier page did, whatever order the lines were written in",
  fc.tuple(runs, fc.integer({ min: 1, max: 7 })),
  async ([run, limit]) => {
    const { whole, paged } = await pagesOf(run, limit);
    if (!Bun.deepEquals(paged.toSorted(), whole.toSorted()))
      throw new Error(`paged ${paged}, whole ${whole}`);
  },
  { runs: 60 },
);
