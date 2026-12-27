import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Activity, EventLine, RunLine, RunLogLine } from "@agentswf/contract/records";
import type { AgentKey, HarnessKind } from "@agentswf/contract/workflow";
import { findHarness, harnessState, readActivity } from "@agentswf/harness";
import { messageOf } from "./errors";
import { readIn } from "./in-lines";
import { readRunLines } from "./run-lines";
import { unfenced } from "./run-policy/waits";
import { readNumberedEvents } from "./runs";

/** An agent's native session, as `run.jsonl` records it. */
export type SessionLine = Extract<RunLine, { kind: "session" }>;

/**
 * A native session `run.jsonl` names, numbered by the line that first named it, so a session named
 * later never renumbers the others. Its files are found under its agent's home and working
 * directory: a sandbox's, for an agent in one.
 */
type NativeSession = {
  n: number;
  harness: HarnessKind;
  id: string;
  agent?: AgentKey;
  /** The home its line names, for an agent whose opening the log lost. */
  home?: string;
};

/** A span of time, open while it has no end. */
type Span = { from: number; to?: number };

/** What the log says of an agent: where its files are, and the spans its activity is the run's. */
type RunAgent = {
  key: AgentKey;
  cwd?: string;
  home?: string;
  caller: boolean;
  operations: (Span & { id: string })[];
  /**
   * Each time the run held it: from its opening, its fork, or, in a log an earlier awf wrote, its
   * first delivery, to its stop or its attempt's last line.
   */
  windows: Span[];
};

export type RunLog = {
  lines: { number: number; line: RunLogLine }[];
  /** `run.jsonl`'s lines that first name a session, each with its line number there, from 1. */
  named: { number: number; line: SessionLine }[];
  /** How many complete lines `run.jsonl` has: where a read of it stopped. */
  runLines: number;
  sessions: NativeSession[];
  agents: Map<AgentKey, RunAgent>;
  /**
   * Why each stage that did not succeed ended so, by `stageKey`, in the order they ended:
   * `run.jsonl`'s reason, which the log's line lacks. An event run enters a stage once an event.
   */
  stageReasons: Map<string, (string | undefined)[]>;
  /** Why `run.jsonl` could not be read, so no session is known. */
  unreadSessions?: string;
};

/** A stage's key in `RunLog.stageReasons`: its attempt and name. */
export function stageKey(attempt: number, stage: string): string {
  return `${attempt}/${stage}`;
}

/** `ended`: no attempt is running, so a span still open on the calling session ended with it. */
export async function readRunLog(
  runDir: string,
  options: { ended?: boolean } = {},
): Promise<RunLog> {
  const [lines, recorded] = await Promise.all([
    readNumberedEvents(runDir),
    readRunLines(runDir).then(
      ({ lines }) => {
        const kept = new Set(unfenced(lines));
        const sessions = lines.flatMap((line, index) =>
          line.kind === "session" && kept.has(line) ? [{ number: index + 1, line }] : [],
        );
        const stageReasons = new Map<string, (string | undefined)[]>();
        for (const line of kept) {
          if (line.kind !== "stage" || line.outcome === "succeeded") continue;
          const key = stageKey(line.attempt, line.name);
          stageReasons.set(key, [...(stageReasons.get(key) ?? []), line.reason]);
        }
        return { sessions, count: lines.length, stageReasons };
      },
      (error: unknown) => ({
        sessions: [] as { number: number; line: SessionLine }[],
        count: 0,
        stageReasons: new Map<string, (string | undefined)[]>(),
        unread: messageOf(error),
      }),
    ),
  ]);
  const named: RunLog["named"] = [];
  const sessions: NativeSession[] = [];
  const agents = new Map<AgentKey, RunAgent>();
  const agent = (key: AgentKey) => {
    const found = agents.get(key) ?? { key, caller: false, operations: [], windows: [] };
    agents.set(key, found);
    return found;
  };
  const open = (held: RunAgent, from: number) => {
    if (held.windows.at(-1)?.to === undefined && held.windows.length > 0) return;
    held.windows.push({ from });
  };
  // Each session's agent is on its line; which of its activity is the run's, its agent's operations
  // and windows below say.
  for (const { number, line } of recorded.sessions) {
    if (sessions.some((each) => each.harness === line.harness && each.id === line.session)) {
      continue;
    }
    named.push({ number, line });
    sessions.push({
      n: sessions.length + 1,
      harness: line.harness,
      id: line.session,
      agent: line.agent,
      ...(line.home === undefined ? {} : { home: line.home }),
    });
  }
  // An attempt that died left its spans open. An agent's end where the next attempt begins; the
  // calling session's at the dead attempt's last line, past which its file is the operator's.
  let attempt: number | undefined;
  let lastAt: number | undefined;
  const closeAll = (at: number, callerAt = at) => {
    for (const held of agents.values()) {
      const end = held.caller ? callerAt : at;
      for (const span of [...held.windows, ...held.operations]) span.to ??= end;
    }
  };
  for (const { line } of lines) {
    const at = Date.parse(timeOf(line));
    if (attempt !== undefined && line.attempt !== attempt && lastAt !== undefined) {
      closeAll(at, lastAt);
    }
    attempt = line.attempt;
    if (!Number.isNaN(at)) lastAt = at;
    switch (line.kind) {
      case "agent-opened": {
        const opened = agent(line.agent);
        opened.cwd = line.cwd;
        if (line.home !== undefined) opened.home = line.home;
        if (line.caller) opened.caller = true;
        else open(opened, at);
        break;
      }
      case "agent-forked":
        open(agent(line.agent), at);
        break;
      case "agent-stopped": {
        const window = agent(line.agent).windows.at(-1);
        if (window && window.to === undefined) window.to = at;
        break;
      }
      case "operation-started": {
        const started = agent(line.agent);
        // Its own operations say so too, should its opening line be lost.
        if (line.execution.caller) started.caller = true;
        const from = Date.parse(line.deliveredAt ?? line.at);
        if (!started.caller) open(started, from);
        started.operations.push({ id: line.operationId, from });
        break;
      }
      case "turn":
      case "compact": {
        const settled = agent(line.agent);
        if (line.execution.caller) settled.caller = true;
        const to = line.settledAt ? Date.parse(line.settledAt) : undefined;
        const started = settled.operations.find((each) => each.id === line.operationId);
        // A line an earlier awf wrote has no start before it: its span is its own times.
        if (started) started.to = to ?? at;
        else if (line.deliveredAt) {
          const from = Date.parse(line.deliveredAt);
          if (!settled.caller) open(settled, from);
          settled.operations.push({ id: line.operationId, from, to: to ?? at });
        }
        break;
      }
      case "operation-failed": {
        const failed = agents
          .get(line.agent)
          ?.operations.find((each) => each.id === line.operationId);
        if (failed) failed.to = at;
        break;
      }
      case "attempt-ended":
        closeAll(at);
        break;
    }
  }
  if (options.ended && lastAt !== undefined) closeAll(Number.POSITIVE_INFINITY, lastAt);
  return {
    lines,
    named,
    runLines: recorded.count,
    sessions,
    agents,
    stageReasons: recorded.stageReasons,
    ...("unread" in recorded ? { unreadSessions: recorded.unread } : {}),
  };
}

const within = (span: Span, at: number) =>
  span.from <= at && (span.to === undefined || at <= span.to);

/** The operation an agent's activity at `at` belongs to: null between them, undefined outside the run. */
function operationAt(agent: RunAgent, at: number): string | null | undefined {
  const inside = agent.operations.find((each) => within(each, at));
  if (inside) return inside.id;
  // The calling session's file is the operator's own conversation outside the run's operations.
  if (agent.caller) return undefined;
  return agent.windows.some((each) => within(each, at)) ? null : undefined;
}

/**
 * A session's files as found, kept between the reads of one command: finding them can list a
 * harness's whole session store. Found again soon when none were, as a session's file can come
 * after its name, and now and then after, for the files a session adds as it runs.
 */
export type FileCache = Map<number, { files: SessionFile[]; at: number }>;

const REFIND_MS = 30_000;
const REFIND_NONE_MS = 5_000;

/** Without a cursor, a native file is read from this far before its end: a read shows its last events. */
const TAIL_BYTES = 4 * 1024 * 1024;

/** With a cursor, how far one read goes on in a native file: a page needs little of it. */
const READ_BYTES = 4 * 1024 * 1024;

/** One native file of a session, by a key its name gives, so a late file renumbers nothing. */
type SessionFile = { session: NativeSession; key: string; path: string };

/** A session's files, the first its own and keyed `""`; none where they cannot be found. */
async function sessionFiles(
  session: NativeSession,
  agent: RunAgent | undefined,
  runCwd: string,
): Promise<SessionFile[]> {
  const spec = findHarness(session.harness);
  if (!spec?.sessionFiles || !spec.activityRow) return [];
  const home =
    agent?.home ??
    session.home ??
    harnessState()[session.harness as keyof ReturnType<typeof harnessState>];
  if (!home) return [];
  const found = await spec
    .sessionFiles(home, session.id, agent?.cwd ?? runCwd)
    .catch(() => undefined);
  // A codex fork's files name the sessions it was forked from after its own, whose rows are
  // theirs; a session's own files, a claude subagent's too, carry its id in their path.
  const own = (found ?? []).filter(
    (relative, index) => index === 0 || relative.includes(session.id),
  );
  return own.map((relative, index) => ({
    session,
    key: index === 0 ? "" : createHash("sha256").update(relative).digest("hex").slice(0, 12),
    path: join(home, relative),
  }));
}

/**
 * Where a read stopped: the event log's last line number, `run.jsonl`'s, and each native file's
 * byte offset. Opaque to its holder, who copies it back; versioned, so a later awf can refuse an
 * old one.
 */
/** Where a read stopped: the log's line, `run.jsonl`'s, each native file's offset, and `in.jsonl`'s line. */
export type Cursor = { log: number; run: number; files: Record<string, number>; in: number };

/** A read from the start. */
export const START: Cursor = Object.freeze({ log: 0, run: 0, files: Object.freeze({}), in: 0 });

export function encodeCursor(cursor: Cursor): string {
  const fields = [cursor.log, cursor.run, cursor.files, cursor.in];
  return `c2.${Buffer.from(JSON.stringify(fields)).toString("base64url")}`;
}

export function decodeCursor(text: string): Cursor | undefined {
  if (!text.startsWith("c2.")) return undefined;
  try {
    // A cursor from before `in.jsonl` was read has no fourth field: its events read from the start.
    const [log, run, files, inbound = 0] = JSON.parse(
      Buffer.from(text.slice(3), "base64url").toString("utf8"),
    );
    const line = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
    if (!line(log) || !line(run) || !line(inbound) || typeof files !== "object" || files === null) {
      return undefined;
    }
    const offsets = Object.entries(files as Record<string, unknown>);
    if (!offsets.every(([, offset]) => Number.isSafeInteger(offset) && (offset as number) >= 0)) {
      return undefined;
    }
    return {
      log,
      run,
      files: Object.fromEntries(offsets) as Record<string, number>,
      in: inbound,
    };
  } catch {
    return undefined;
  }
}

/** A file's name in cursors and handles: its session's number, and its key when not the first. */
function fileName(file: Pick<SessionFile, "session" | "key">): string {
  return `a${file.session.n}${file.key ? `-${file.key}` : ""}`;
}

/** An event's handle: its line in the log or in `run.jsonl`, or its file and its place in that file. */
export type Handle =
  | { kind: "event"; line: number }
  | { kind: "run"; line: number }
  | { kind: "in"; line: number }
  | { kind: "activity"; file: string; offset: number; index: number };

export function encodeHandle(handle: Handle): string {
  if (handle.kind === "event") return `e${handle.line}`;
  if (handle.kind === "run") return `r${handle.line}`;
  if (handle.kind === "in") return `i${handle.line}`;
  const index = handle.index > 0 ? `.${handle.index}` : "";
  return `${handle.file}.${handle.offset.toString(16)}${index}`;
}

export function decodeHandle(text: string): Handle | undefined {
  const plain = text.startsWith("@") ? text.slice(1) : text;
  const event = /^e([1-9]\d*)$/.exec(plain);
  if (event) return { kind: "event", line: Number(event[1]) };
  const run = /^r([1-9]\d*)$/.exec(plain);
  if (run) return { kind: "run", line: Number(run[1]) };
  const inbound = /^i([1-9]\d*)$/.exec(plain);
  if (inbound) return { kind: "in", line: Number(inbound[1]) };
  const activity = /^(a[1-9]\d*(?:-[0-9a-f]{12})?)\.([0-9a-f]+)(?:\.([1-9]\d*))?$/.exec(plain);
  if (!activity) return undefined;
  return {
    kind: "activity",
    file: activity[1]!,
    offset: Number.parseInt(activity[2]!, 16),
    index: activity[3] ? Number(activity[3]) : 0,
  };
}

/**
 * One event of a read: a line of the log, a line of `run.jsonl` that first names a session, or an
 * agent's activity, with its handle.
 */
export type ReadEvent = {
  handle: string;
  at: string;
  /** Sorts by time, then by where it was read. */
  time: number;
} & (
  | { source: "log"; line: RunLogLine }
  | { source: "run"; line: SessionLine }
  /** An event a sender gave the run, its `in.jsonl` line. */
  | { source: "in"; line: EventLine }
  | {
      source: "activity";
      agent?: AgentKey;
      operation: string | null;
      activity: Activity;
      text?: string;
    }
);

/**
 * Everything after `cursor`: the log's lines, the sessions `run.jsonl` names, and each session's
 * activity that is the run's, merged by time. The cursor returned is where this read stopped, past
 * nothing torn.
 */
export async function readRun(
  runDir: string,
  runCwd: string,
  cursor: Cursor = START,
  options: {
    full?: boolean;
    ended?: boolean;
    files?: FileCache;
    /** Reads only this native file's first line from the cursor, by its name in handles; `""` reads none. */
    only?: string;
    /** A read of the newest: each file not in the cursor from its tail, `cut` where it had more. */
    tail?: boolean;
    /** The command's clock, for when to look for files again. */
    now?: number;
    /** With a cursor, at most this many lines of each native file: a page needs few. */
    lines?: number;
  } = {},
): Promise<{ events: ReadEvent[]; cursor: Cursor; log: RunLog; cut: boolean; more: boolean }> {
  const log = await readRunLog(runDir, options);
  const cache = options.files ?? new Map();
  const now = options.now ?? Date.now();
  let cut = false;
  // Where the files that stopped short stopped: what comes after it is left for the next read.
  let horizon = Number.POSITIVE_INFINITY;
  const events: ReadEvent[] = [];
  let last = cursor.log;
  // The log's lines keep their order among the activity: a turn line's time is its settling,
  // which can come before the line written ahead of it.
  let after = Number.NEGATIVE_INFINITY;
  for (const { number, line } of log.lines) {
    if (number <= cursor.log) continue;
    last = number;
    const at = timeOf(line);
    after = Math.max(after, Date.parse(at) || after);
    events.push({
      handle: encodeHandle({ kind: "event", line: number }),
      at,
      time: after,
      source: "log",
      line,
    });
  }
  // As the log's, `run.jsonl`'s lines keep their order.
  let since = Number.NEGATIVE_INFINITY;
  for (const { number, line } of log.named) {
    if (number <= cursor.run) continue;
    since = Math.max(since, Date.parse(line.at) || since);
    events.push({
      handle: encodeHandle({ kind: "run", line: number }),
      at: line.at,
      time: since,
      source: "run",
      line,
    });
  }
  const run = Math.max(cursor.run, log.runLines);
  // A sender's events, among the rest by time; read whole, as a run is sent few.
  const inbound = cursor.in < Number.MAX_SAFE_INTEGER ? await readIn(runDir) : [];
  // Its lines keep their order too: of two senders, the later to stamp its event may write first.
  let sent = Number.NEGATIVE_INFINITY;
  for (const [index, line] of inbound.entries()) {
    if (index + 1 <= cursor.in) continue;
    sent = Math.max(sent, Date.parse(line.at) || sent);
    events.push({
      handle: encodeHandle({ kind: "in", line: index + 1 }),
      at: line.at,
      time: sent,
      source: "in",
      line,
    });
  }
  const inRead = Math.max(cursor.in, inbound.length);
  const files = { ...cursor.files };
  // A pane's pi names its session twice, by id and by path: one file, read once.
  const seen = new Set<string>();
  for (const session of log.sessions) {
    const agent = session.agent ? log.agents.get(session.agent) : undefined;
    const only = options.only;
    if (only !== undefined && only !== `a${session.n}` && !only.startsWith(`a${session.n}-`)) {
      continue;
    }
    let found = cache.get(session.n);
    const stale = found && now - found.at >= (found.files.length ? REFIND_MS : REFIND_NONE_MS);
    if (!found || stale) {
      found = { files: await sessionFiles(session, agent, runCwd), at: now };
      cache.set(session.n, found);
    }
    for (const file of found.files) {
      const name = fileName(file);
      if (options.only !== undefined && name !== options.only) continue;
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      const bounded = options.only === undefined && !(options.tail && files[name] === undefined);
      const readFrom = (from: number) =>
        readActivity(session.harness, file.path, from, {
          ...(options.full ? { full: true } : {}),
          ...(options.tail && files[name] === undefined ? { tail: TAIL_BYTES } : {}),
          // One file read for one handle: its line is the first.
          ...(options.only !== undefined ? { lines: 1 } : {}),
          ...(bounded
            ? { bytes: READ_BYTES, ...(options.lines ? { lines: options.lines } : {}) }
            : {}),
        });
      let read = await readFrom(files[name] ?? 0);
      // A stretch with no row of the run's, untimed or outside its windows, as the operator's own
      // conversation in a calling session's file, shows nothing: read on past it.
      const ours = (row: { at: string }) => {
        const time = Date.parse(row.at);
        return !Number.isNaN(time) && agent !== undefined && operationAt(agent, time) !== undefined;
      };
      while (bounded && read.more && !read.rows.some(ours)) read = await readFrom(read.offset);
      if (read.cut) cut = true;
      if (bounded && read.more) {
        let reached = Number.NEGATIVE_INFINITY;
        for (const row of read.rows) reached = Math.max(reached, Date.parse(row.at) || reached);
        horizon = Math.min(horizon, reached);
      }
      files[name] = read.offset;
      // A harness may write a row after a later one: the file's rows keep its order.
      let written = Number.NEGATIVE_INFINITY;
      for (const row of read.rows) {
        const time = Date.parse(row.at);
        const operation = agent ? operationAt(agent, time) : undefined;
        if (operation === undefined) continue;
        written = Math.max(written, time);
        events.push({
          handle: encodeHandle({
            kind: "activity",
            file: name,
            offset: row.offset,
            index: row.index,
          }),
          at: row.at,
          time: written,
          source: "activity",
          ...(session.agent ? { agent: session.agent } : {}),
          operation,
          activity: row.activity,
          ...(row.text === undefined ? {} : { text: row.text }),
        });
      }
    }
  }
  events.sort((a, b) => a.time - b.time);
  const more = horizon < Number.POSITIVE_INFINITY;
  const beyond = events.findIndex((event) => event.time > horizon);
  const end: Cursor = { log: last, run, files, in: inRead };
  if (beyond < 0) return { events, cursor: end, log, cut, more };
  const next = cutCursor(events, beyond, end);
  return { events: events.slice(0, beyond), cursor: next, log, cut, more };
}

/**
 * Where a page cut before `cut` leaves off: before every event it did not show. Events are in
 * time order and each file's in its own order among them, so nothing shown is read again.
 */
export function cutCursor(all: readonly ReadEvent[], cut: number, end: Cursor): Cursor {
  const next: Cursor = { log: end.log, run: end.run, files: { ...end.files }, in: end.in };
  for (const event of all.slice(cut)) {
    const handle = decodeHandle(event.handle)!;
    if (handle.kind === "event") next.log = Math.min(next.log, handle.line - 1);
    else if (handle.kind === "run") next.run = Math.min(next.run, handle.line - 1);
    else if (handle.kind === "in") next.in = Math.min(next.in, handle.line - 1);
    else
      next.files[handle.file] = Math.min(next.files[handle.file] ?? handle.offset, handle.offset);
  }
  return next;
}

/** When a line happened: an event's time, or a turn's settling. */
export function timeOf(line: RunLogLine): string {
  if ("at" in line && typeof line.at === "string") return line.at;
  return (
    ("settledAt" in line && line.settledAt) || ("deliveredAt" in line && line.deliveredAt) || ""
  );
}
