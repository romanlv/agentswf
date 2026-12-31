import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { antigravityActivity } from "../activity/rows";
import { jsonLines, parseRow } from "../json";
import { HARNESSES } from "../spec";
import { antigravityAllowance } from "../usage/allowance";
import {
  antigravityHomeSessions,
  antigravityRecords,
  antigravitySessionFiles,
  antigravityTranscript,
  findAntigravityConversation,
  readAntigravityCompactSummary,
  readAntigravityUsage,
} from "../usage/antigravity";
import { antigravityBilling } from "../usage/billing";

const spec = HARNESSES.agy;
const fixtures = join(import.meta.dir, "../usage/fixtures/antigravity-1.5.32");
const fixture = (name: string) => readFile(join(fixtures, name), "utf8");

const homes: string[] = [];
afterAll(() => Promise.all(homes.map((home) => rm(home, { recursive: true, force: true }))));

/** The operator's agy state holding each conversation's transcript, and a database beside it. */
async function homeWith(conversations: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "awf-antigravity-"));
  homes.push(root);
  const home = join(root, ".gemini", "antigravity-cli");
  await mkdir(join(home, "conversations"), { recursive: true });
  for (const [id, transcript] of Object.entries(conversations)) {
    const file = join(home, antigravityTranscript(id));
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, transcript);
    await writeFile(join(home, "conversations", `${id}.db`), "");
  }
  return home;
}

describe("agy's turns", () => {
  test("the prompt goes on stdin as a stream-json user event, settings as flags", () => {
    const plan = spec.headlessTurn("say hi", {
      sessionHint: "x",
      model: "gemini-4-neon",
      effort: "high",
    });
    expect(plan.argv).toEqual([
      "agy",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
      "--model",
      "gemini-4-neon",
      "--effort",
      "high",
    ]);
    expect(parseRow(plan.stdin!)).toEqual({ event: "user", message: { content: "say hi" } });
    expect(spec.resumeTurn!("again", "c1", { sessionHint: "x" }).argv.slice(0, 3)).toEqual([
      "agy",
      "--conversation",
      "c1",
    ]);
  });

  test("a turn's conversation and answer are its result's", async () => {
    const stdout = await fixture("tool-stream.jsonl");
    expect(spec.readSessionId!(stdout)).toBe("e7960808-64cf-4494-aa7d-8f44400c13ce");
    expect(spec.readTranscript!(stdout)).toBe("hi awf-probe\n");
  });

  test("a pane resumes with --conversation; a person's resume runs its tools only when asked", () => {
    expect(spec.interactiveResume!("c1", { model: "m" }).argv).toEqual([
      "agy",
      "--conversation",
      "c1",
      "--dangerously-skip-permissions",
      "--model",
      "m",
    ]);
    expect(spec.operatorResume!("c1").argv).toEqual(["agy", "--conversation", "c1"]);
  });
});

describe("agy's compaction", () => {
  test("headless, /compact with its focus on one line, read from its checkpoint step", async () => {
    const plan = spec.compactHeadless!("keep the color\nand nothing else", "c1", {
      sessionHint: "x",
    });
    expect(parseRow(plan.stdin!)).toEqual({
      event: "user",
      message: { content: "/compact keep the color and nothing else" },
    });
    expect(plan.read(await fixture("compact-stream.jsonl"))).toEqual({ summary: "" });
    expect(plan.read(await fixture("tool-stream.jsonl"))).toEqual({
      error: "agy did not compact",
    });
  });

  test("in a pane, the rule it draws after the command", () => {
    const pane = spec.compactPane!;
    const before = "> /compact keep it\n";
    expect(pane.compacted(before, "keep it", "")).toBe(false);
    expect(
      pane.compacted(`${before}─── Conversation compacted ───\n 7 steps summarized\n`, "", ""),
    ).toBe(true);
    const echoed = "> /compact say ─── Conversation compacted ─── when done\n";
    expect(pane.compacted(echoed, "", "")).toBe(false);
  });

  test("its summary is the last checkpoint's", async () => {
    const home = await homeWith({ c1: await fixture("compacted.jsonl") });
    const summary = await readAntigravityCompactSummary("c1", home);
    expect(summary).toStartWith("# Resuming from a compaction");
    expect(await readAntigravityCompactSummary("../c1", home)).toBeUndefined();
  });
});

describe("agy's fork", () => {
  test("ACP's session/fork, its answer naming the new conversation", async () => {
    const plan = await spec.forkSession!("c1", "unused", { sessionHint: "x" });
    expect(plan.argv).toEqual(["agy", "acp"]);
    const [, fork] = jsonLines(plan.stdin!);
    expect(fork).toMatchObject({ id: 2, method: "session/fork", params: { sessionId: "c1" } });
    const answered = '{"jsonrpc":"2.0","result":{"sessionId":"c2"},"id":2}';
    expect(plan.holdStdinUntil!(answered)).toBe(true);
    expect(plan.read(`{"id":1,"result":{}}\n${answered}\n`)).toEqual({ sessionId: "c2" });
    expect(plan.read('{"id":2,"error":{"message":"no such session"}}\n')).toEqual({
      error: "agy wrote no fork: no such session",
    });
  });
});

describe("agy's usage", () => {
  test("a request per response and checkpoint, the checkpoint at the model before it", async () => {
    const rows = jsonLines(await fixture("compacted.jsonl"));
    const records = antigravityRecords("c1", rows);
    expect(records.map((r) => [r.key, r.model])).toEqual([
      ["c1:1", "gemini-4-neon-low"],
      ["c1:4", "gemini-4-neon-medium"],
      ["c1:7", "gemini-4-neon-medium"],
      ["c1:8", "gemini-4-neon-high"],
      ["c1:11", "gemini-4-neon-low"],
    ]);
    expect(records[2]!.tokens).toEqual({ input: 11115, cacheRead: 0, cacheWrite: 0, output: 308 });
  });

  test("read from each conversation's transcript, unknown where none is found", async () => {
    const home = await homeWith({
      c1: await fixture("compacted.jsonl"),
      c2: await fixture("tool.jsonl"),
    });
    const read = await readAntigravityUsage(["c1", "c2", "c1"], home);
    expect(read?.records).toHaveLength(7);
    expect(read?.open).toBe(false);
    expect(await readAntigravityUsage(["missing", "../c1"], home)).toBeUndefined();
  });

  test("a conversation's files are its transcript", async () => {
    const home = await homeWith({
      newer: await fixture("tool.jsonl"),
      older: await fixture("compacted.jsonl"),
    });
    expect(await antigravitySessionFiles(home, "older")).toEqual([antigravityTranscript("older")]);
    expect(await antigravitySessionFiles(home, "absent")).toBeUndefined();
  });

  test("a pane's conversation, found by the marker its prompt carried", async () => {
    const home = await homeWith({
      c1: await fixture("compacted.jsonl"),
      c2: await fixture("tool.jsonl"),
    });
    expect(await findAntigravityConversation("echo awf-probe", 0, home)).toBe("c2");
    expect(await findAntigravityConversation("never said", 0, home)).toBeUndefined();
    const old = new Date(Date.now() - 3_600_000);
    await utimes(join(home, antigravityTranscript("c2")), old, old);
    expect(
      await findAntigravityConversation("echo awf-probe", Date.now() - 60_000, home),
    ).toBeUndefined();
  });
});

test("a subagent quoting the prompt later is not the pane's conversation", async () => {
  const prompt = (source: string, at: string) =>
    `${JSON.stringify({ step_index: 0, source, type: "USER_INPUT", created_at: at, content: "do op-7" })}\n`;
  const home = await homeWith({
    a: prompt("USER_EXPLICIT", "2026-12-17T04:00:05Z"),
    b: prompt("USER_EXPLICIT", "2026-12-17T04:00:01Z"),
    c: prompt("SYSTEM", "2026-12-17T04:00:00Z"),
  });
  expect(await findAntigravityConversation("op-7", 0, home)).toBe("b");
});

test("a sandboxed agy's own home is its HOME: its state is read under it, its first conversation first", async () => {
  const own = await mkdtemp(join(tmpdir(), "awf-antigravity-own-"));
  const state = join(own, ".gemini", "antigravity-cli");
  for (const [id, at] of [
    ["sub", "2026-12-16T10:00:09Z"],
    ["main", "2026-12-16T10:00:01Z"],
  ] as const) {
    const file = join(state, antigravityTranscript(id));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      `${JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: `op-${id}`, created_at: at })}\n`,
    );
  }
  expect(await antigravityHomeSessions(own)).toEqual(["main", "sub"]);
  expect(await findAntigravityConversation("op-main", 0, own)).toBe("main");
  expect(await antigravitySessionFiles(own, "main")).toEqual([
    join(".gemini", "antigravity-cli", antigravityTranscript("main")),
  ]);
  // The operator's home is the state directory itself.
  expect(await antigravitySessionFiles(state, "main")).toEqual([antigravityTranscript("main")]);
  await rm(own, { recursive: true, force: true });
});

test("agy's activity: the prompt unwrapped, calls by what they act on, results, compaction", async () => {
  const lines = jsonLines(await fixture("tool.jsonl")).map(antigravityActivity);
  expect(lines.flatMap((line) => line.items.map((item) => item.activity))).toEqual([
    { type: "message", from: "user", chars: expect.any(Number) },
    { type: "tool", tool: "read_file", input: "/tmp/awf-agy/agy2/note.txt" },
    { type: "tool", tool: "run_command", input: "echo awf-probe" },
    { type: "tool-result" },
    { type: "tool-result", exit: 0 },
    { type: "message", from: "agent", chars: 12 },
  ]);
  expect(lines[0]!.items[0]!.text).toStartWith("Read note.txt, then run");
  const compacted = jsonLines(await fixture("compacted.jsonl")).map(antigravityActivity);
  expect(compacted.some((line) => line.items[0]?.activity.type === "compaction")).toBe(true);
});

test("agy's allowance: each group's windows, used as a share of what remains", async () => {
  const read = antigravityAllowance(await fixture("usage.json"));
  expect(read.read).toBe("plan");
  if (read.read !== "plan") return;
  expect(read.windows.map((w) => w.id)).toEqual([
    "gemini-models-weekly",
    "gemini-models-5h",
    "claude-and-gpt-models-weekly",
    "claude-and-gpt-models-5h",
  ]);
  for (const window of read.windows) {
    expect(window.usedPercent).toBeGreaterThanOrEqual(0);
    expect(window.usedPercent).toBeLessThanOrEqual(100);
  }
  expect(read.windows[0]!.models).toContain("Gemini 4 Neon");
  const odd = JSON.parse(await fixture("usage.json"));
  odd.command.data.groups[0].buckets[0].reset_time = "soon";
  const read2 = antigravityAllowance(JSON.stringify(odd));
  expect(read2.read === "plan" && read2.windows[0]!.resetsAt).toBeUndefined();
  expect(antigravityAllowance('{"status":"ERROR","error":"not signed in"}')).toEqual({
    read: "none",
    reason: "agy: not signed in",
  });
});

test("agy's billing: a Google login is its plan's; anything else is not known", () => {
  expect(antigravityBilling(0, "Signed in as someone@example.com (Google OAuth).\n")).toBe(
    "subscription",
  );
  expect(antigravityBilling(1, "Error: not signed in; run 'agy login' to sign in\n")).toBe(
    "unknown",
  );
  expect(antigravityBilling(0, "Signed in with a Gemini API key.\n")).toBe("unknown");
});
