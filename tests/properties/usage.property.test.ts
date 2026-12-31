import { afterAll } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { AGY_STATE } from "../../packages/harness/src/state";
import {
  antigravityTranscript,
  readAntigravityUsage,
} from "../../packages/harness/src/usage/antigravity";
import { readClaudeUsage } from "../../packages/harness/src/usage/claude";
import { readCodexUsage } from "../../packages/harness/src/usage/codex";
import { readCursorUsage } from "../../packages/harness/src/usage/cursor";
import { readPiUsage } from "../../packages/harness/src/usage/pi";
import type { SessionRead } from "../../packages/harness/src/usage/records";
import { property } from "./property";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());
const root = dirs.tempRunDir();

type Request = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Spent by a subagent. */
  delegated: boolean;
  /** How many rows log it. */
  rows: number;
};

type Harness = {
  /** Its session files, by path, a request logged as this harness logs one. */
  files(requests: readonly Request[]): Record<string, object[]>;
  read(): Promise<SessionRead | undefined>;
  /** What of a request it logs. */
  logs(request: Request): Partial<Request>;
};

const SESSION = "5f0c2a9e-3b7d-4e1a-9c6b-2d8e4f7a1b3c";
const OTHER = "11111111-2222-4222-8222-222222222222";
const at = "2026-10-11T09:00:00.000Z";
const rollout = (id: string) => `sessions/2026/10/11/rollout-2026-10-11T09-00-00-${id}.jsonl`;
const repeated = <T>(times: number, row: (nth: number) => T) =>
  Array.from({ length: times }, (_, nth) => row(nth));

/** A codex rollout of a session begun on a CLI that logged totals and gone on with on one that logs each response. */
function codexRows(id: string, parent: string | undefined, requests: readonly Request[]) {
  let total = 1_000;
  return [
    {
      type: "session_meta",
      payload: { id, ...(parent ? { parent_thread_id: parent } : { source: "cli" }) },
    },
    ...requests.flatMap(({ input, cacheRead, cacheWrite, output, rows }, n) => {
      const usage = {
        input_tokens: input + cacheRead,
        cached_input_tokens: cacheRead,
        cache_write_input_tokens: cacheWrite,
        output_tokens: output,
      };
      total += input + cacheRead + output;
      const response = {
        timestamp: at,
        type: "token_usage_record",
        payload: { thread_id: id, response_id: `${id}-${n}`, usage },
      };
      const counted = {
        timestamp: at,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { total_tokens: total }, last_token_usage: usage },
        },
      };
      const newer = n >= requests.length / 2;
      return [
        ...(newer
          ? [
              { ...response, payload: { ...response.payload, thread_id: "another-thread" } },
              response,
            ]
          : []),
        ...repeated(rows, () => counted),
      ];
    }),
  ];
}

const harnesses: Record<string, Harness> = {
  claude: {
    files(requests) {
      const row = (request: Request, n: number, output: number, delegated: boolean) => ({
        timestamp: at,
        requestId: `req-${n}`,
        isSidechain: delegated,
        message: {
          model: "claude",
          usage: {
            input_tokens: request.input,
            cache_read_input_tokens: request.cacheRead,
            cache_creation_input_tokens: request.cacheWrite,
            output_tokens: output,
          },
        },
      });
      // A row a block, the last with the whole output.
      const logged = (delegated: boolean) =>
        requests.flatMap((request, n) =>
          request.delegated === delegated
            ? repeated(request.rows, (nth) =>
                row(request, n, Math.floor((request.output * (nth + 1)) / request.rows), delegated),
              )
            : [],
        );
      // A subagent forked from the session holds its requests again, cut short.
      const copied = requests.flatMap((request, n) =>
        request.delegated ? [] : [row({ ...request, input: 0 }, n, request.output >> 1, true)],
      );
      return {
        [`projects/-repo/${SESSION}.jsonl`]: logged(false),
        [`projects/-repo/${SESSION}/subagents/a.jsonl`]: [...copied, ...logged(true)],
      };
    },
    read: () => readClaudeUsage([SESSION, SESSION], "/repo", join(root, "projects")),
    logs: (request) => request,
  },
  codex: {
    files: (requests) => ({
      [rollout(SESSION)]: codexRows(
        SESSION,
        undefined,
        requests.filter((each) => !each.delegated),
      ),
      [rollout(OTHER)]: codexRows(
        OTHER,
        SESSION,
        requests.filter((each) => each.delegated),
      ),
    }),
    read: () => readCodexUsage([SESSION, SESSION], join(root, "sessions")),
    logs: (request) => request,
  },
  pi: {
    files: (requests) => ({
      [`sessions/--repo--/2026_${SESSION}.jsonl`]: requests.flatMap((request, n) =>
        repeated(request.rows, () => ({
          type: "message",
          id: `m${n}`,
          timestamp: at,
          message: { role: "assistant", usage: request },
        })),
      ),
    }),
    read: () => readPiUsage([SESSION, join(root, `sessions/--repo--/2026_${SESSION}.jsonl`)], root),
    logs: (request) => ({ ...request, delegated: false }),
  },
  agy: {
    files: (requests) => ({
      [join(AGY_STATE, antigravityTranscript(SESSION))]: requests.map((request, n) => ({
        step_index: n,
        created_at: at,
        ...(n % 2 === 0 ? { model: "gemini" } : {}),
        input_tokens: request.input,
        cache_read_tokens: request.cacheRead,
        output_tokens: request.output,
      })),
    }),
    read: () => readAntigravityUsage([SESSION, SESSION], root),
    logs: (request) => ({ ...request, cacheWrite: 0, delegated: false }),
  },
  cursor: {
    files: (requests) => ({
      [`chats/repo/${SESSION}/awf-usage.jsonl`]: requests.map((request, n) => ({
        key: `req-${n}`,
        at,
        model: "auto",
        tokens: request,
      })),
    }),
    read: () => readCursorUsage([SESSION, SESSION], root),
    logs: (request) => ({ ...request, delegated: false }),
  },
};

const tokens = fc.integer({ min: 1, max: 9_999 });
const requests = fc.array(
  fc.record({
    input: tokens,
    cacheRead: tokens,
    cacheWrite: tokens,
    output: tokens,
    delegated: fc.boolean(),
    rows: fc.integer({ min: 1, max: 3 }),
  }),
  { minLength: 1, maxLength: 5 },
);
/** A line that is no row, before the row it is numbered by: never the first, which names a codex thread. */
const foreign = fc.record({
  before: fc.integer({ min: 1, max: 12 }),
  line: fc.constantFrom("", "null", "7", '["a"]', '{"type":"message","mess', "\u0000\u0000"),
});

const figures = ({ input, cacheRead, cacheWrite, output, delegated }: Partial<Request>) =>
  JSON.stringify([input, cacheRead, cacheWrite, output, delegated]);

property(
  "each request a session logged is counted once, whole, past lines that are no rows and a torn last one",
  fc.record({
    harness: fc.constantFrom(...Object.keys(harnesses)),
    requests,
    foreign: fc.array(foreign, { maxLength: 3 }),
    torn: fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
  }),
  async ({ harness: name, requests, foreign, torn }) => {
    const harness = harnesses[name]!;
    const next = { input: 1, cacheRead: 1, cacheWrite: 1, output: 1, delegated: false, rows: 1 };
    const more = harness.files([...requests, next]);
    rmSync(root, { recursive: true, force: true });
    for (const [path, rows] of Object.entries(harness.files(requests))) {
      const lines = rows.map((row, n) =>
        [...foreign.filter(({ before }) => before === n).map(({ line }) => line), row]
          .map((line) => (typeof line === "string" ? line : JSON.stringify(line)))
          .join("\n"),
      );
      const last = JSON.stringify(more[path]!.at(-1) ?? {});
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(
        join(root, path),
        [...lines, last.slice(0, Math.floor(last.length * torn))].join("\n"),
      );
    }
    const read = (await harness.read())?.records.map((record) =>
      figures({ ...record.tokens, delegated: record.delegated }),
    );
    const logged = requests.map((request) => figures(harness.logs(request)));
    if (!Bun.deepEquals(read?.toSorted(), logged.toSorted()))
      throw new Error(`read ${read?.join(" ")}, logged ${logged.join(" ")}`);
  },
  { runs: 400 },
);
