import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_STATES,
  type AttemptRecord,
  type RunJson,
  type RunsJson,
} from "@agentswf/contract/records";
import type { SessionAccounting } from "@agentswf/harness";
import { writeJson } from "./files";
import { runLinesFile } from "./run-lines";
import { createRun, processStart, type Run } from "./runs";
import { runsCommand } from "./runs-command";
import { createTempRunDirs } from "./testing";

const runDirs = createTempRunDirs();
afterAll(() => runDirs.cleanup());

const T = (minute: number) => `2026-10-11T09:${String(minute).padStart(2, "0")}:00.000Z`;
const ALIVE = { pid: process.pid, processStart: processStart(process.pid)! };
// A process that has exited: `ps` knows nothing of it.
const GONE = { pid: Bun.spawnSync(["true"]).pid, processStart: "2026-10-11T09:00:00Z" };

async function makeRun(
  cwd: string,
  workflow: string,
  id: string,
  attempts: Partial<AttemptRecord>[],
  lines: object[] = [],
): Promise<Run> {
  const run = await createRun(join(cwd, ".awf", "runs"), {
    id,
    workflow,
    argv: [],
    cwd,
    sandbox: null,
  });
  run.record = { ...run.record, created: attempts[0]?.started ?? T(0) };
  await writeJson(join(run.dir, "run.json"), run.record);
  mkdirSync(join(run.dir, "attempts"), { recursive: true });
  for (const [index, fields] of attempts.entries()) {
    await writeJson(join(run.dir, "attempts", `${index + 1}.json`), {
      kind: "attempt",
      attempt: index + 1,
      file: join(cwd, "review.ts"),
      flags: { timeout: "1h" },
      ...GONE,
      started: T(0),
      ...fields,
    });
  }
  writeFileSync(
    join(run.dir, "log.jsonl"),
    lines.map((line) => `${JSON.stringify({ version: 1, attempt: 1, ...line })}\n`).join(""),
  );
  return run;
}

async function awfRuns(cwd: string, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await runsCommand(
    argv,
    cwd,
    { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
    Date.parse(T(14)),
    cwd,
  );
  return { exitCode, stdout: out.join("\n"), stderr: err.join("\n") };
}

const turnFields = (agent: string, id: string, stage: string, from: number, to?: number) => ({
  agent,
  operationId: id,
  execution: { harness: "codex", model: "m" },
  stage,
  deliveredAt: T(from),
  ...(to === undefined ? {} : { settledAt: T(to) }),
  callPath: [],
});

describe("awf runs", () => {
  test("one running run: its stages, each agent's state, and what to run next", async () => {
    const cwd = runDirs.tempRunDir();
    await makeRun(
      cwd,
      "review",
      "r1",
      [{ ...ALIVE }],
      [
        { kind: "stage-started", at: T(0), stage: "review" },
        {
          kind: "operation-started",
          at: T(0),
          of: "turn",
          ...turnFields("review:codex", "o1", "review", 0),
        },
        { kind: "turn", outcome: "answered", ...turnFields("review:codex", "o1", "review", 0, 6) },
        { kind: "stage-ended", at: T(6), stage: "review", outcome: "succeeded" },
        { kind: "stage-started", at: T(7), stage: "fix" },
        {
          kind: "operation-started",
          at: T(12),
          of: "turn",
          ...turnFields("fixer", "o2", "fix", 12),
        },
        {
          kind: "decision-asked",
          at: T(13),
          decision: 1,
          key: "merge?",
          alias: "jev",
          provider: "p",
          model: "m",
          stage: "fix",
        },
      ],
    );
    const { exitCode, stdout } = await awfRuns(cwd, "review/r1");
    expect(exitCode).toBe(0);
    const lines = stdout.split("\n");
    expect(lines[0]).toBe("review/r1  running  stage fix  14m 00s");
    expect(lines).toContain("  stage review   succeeded  6m 00s");
    expect(lines.some((line) => /^ {4}review:codex +answered +1 turn$/.test(line))).toBe(true);
    expect(lines.some((line) => /^ {4}fixer +working +turn 1 +2m 00s$/.test(line))).toBe(true);
    expect(lines).toContain(
      '    decision "merge?"  asked 09:13, open'.replace(
        "09:13",
        new Date(T(13)).toTimeString().slice(0, 5),
      ),
    );
    expect(lines.at(-1)).toMatch(/^next: awf logs review\/r1 --after c2\.\S+ --wait 90s$/);
  });

  test("a failed run says why, where its records are, and where to look", async () => {
    const cwd = runDirs.tempRunDir();
    await makeRun(
      cwd,
      "implement-ticket",
      "r2",
      [
        {
          ended: T(9),
          outcome: "failed",
          stage: "review",
          reason: "turn deadline exceeded (worker, turn 6)",
        },
      ],
      [
        {
          kind: "operation-started",
          at: T(1),
          of: "turn",
          ...turnFields("worker", "o1", "review", 1),
        },
        { kind: "turn", outcome: "timed-out", ...turnFields("worker", "o1", "review", 1, 8) },
      ],
    );
    const { stdout } = await awfRuns(cwd, "r2");
    const lines = stdout.split("\n");
    expect(lines[0]).toBe("implement-ticket/r2  failed  stage review  9m 00s");
    expect(lines).toContain("reason: turn deadline exceeded (worker, turn 6)");
    expect(
      lines.some(
        (line) =>
          line.startsWith("records: ") &&
          line.endsWith("(run.jsonl, log.jsonl, ops/, out.json, report.md)"),
      ),
    ).toBe(true);
    expect(lines.at(-2)).toBe("see: awf logs implement-ticket/r2 --agent worker --limit 30");
    expect(lines.at(-1)).toBe("continue: awf run review.ts --id r2 --continue");
  });

  test("a run whose process is gone is interrupted, and says how to go on", async () => {
    const cwd = runDirs.tempRunDir();
    await makeRun(
      cwd,
      "review",
      "r3",
      [{}],
      [
        { kind: "stage-started", at: T(1), stage: "fix" },
        { kind: "operation-started", at: T(2), of: "turn", ...turnFields("fixer", "o1", "fix", 2) },
      ],
    );
    const { stdout } = await awfRuns(cwd, "review/r3");
    const lines = stdout.split("\n");
    expect(lines[0]).toMatch(
      /^review\/r3 {2}interrupted {2}stage fix {2}last event \d\d:\d\d:\d\d$/,
    );
    expect(lines.some((line) => /fixer +interrupted +turn 1/.test(line))).toBe(true);
    expect(lines.at(-1)).toBe("continue: awf run review.ts --id r3 --continue");
    const json = JSON.parse((await awfRuns(cwd, "review/r3", "--json")).stdout) as RunJson;
    expect(json.agents.map((agent) => agent.state)).toEqual(["interrupted"]);
    expect(AGENT_STATES).toContain(json.agents[0]!.state);
  });

  test("--json keeps durable fields apart from best-effort ones, and names next", async () => {
    const cwd = runDirs.tempRunDir();
    await makeRun(
      cwd,
      "review",
      "r4",
      [{ ...ALIVE }],
      [
        { kind: "agent-opened", at: T(0), agent: "fixer", callPath: [], harness: "codex", cwd },
        { kind: "operation-started", at: T(1), of: "turn", ...turnFields("fixer", "o1", "fix", 1) },
      ],
    );
    const json = JSON.parse((await awfRuns(cwd, "review/r4", "--json")).stdout);
    expect(json).toMatchObject({
      v: 2,
      run: { ref: "review/r4", state: "running", checked: true },
      agents: [
        {
          key: "fixer",
          harness: "codex",
          state: "working",
          turns: 0,
          live: { observedAt: T(14) },
        },
      ],
    });
    expect(json.next.slice(0, 4)).toEqual(["awf", "logs", "review/r4", "--after"]);
  });

  test("lists the runs here, newest first, and says when there are none or no such run", async () => {
    const cwd = runDirs.tempRunDir();
    expect(await awfRuns(cwd)).toMatchObject({
      exitCode: 0,
      stdout: `no runs under ${join(cwd, ".awf", "runs")}; started elsewhere? awf runs --cwd {dir}`,
    });
    const old = await makeRun(cwd, "review", "old", [
      { started: T(0), ended: T(5), outcome: "completed" },
    ]);
    // Priced as it is read, from what its operation measured: 3.05M input tokens at $2/M.
    spent(old, "fixer.1", 1, 3_050_000);
    const running = await makeRun(cwd, "review", "new", [{ started: T(10), ...ALIVE }]);
    // A running attempt's operation has no spend.json until it ends: its figure is a floor.
    spent(running, "fixer.1", 1, 1_000_000);
    mkdirSync(join(running.dir, "ops", "fixer.2"), { recursive: true });
    writeFileSync(
      join(running.dir, "ops", "fixer.2", "op.json"),
      readFileSync(join(running.dir, "ops", "fixer.1", "op.json"), "utf8"),
    );
    const listed = (await awfRuns(cwd)).stdout.split("\n");
    expect(listed[0]).toMatch(/^review\/new {2}running {6}\d\d-\d\d \d\d:\d\d {2}\S+/);
    expect(listed[0]).toMatch(/\$2\.00\?$/);
    expect(listed[1]).toMatch(
      /^review\/old {2}completed {4}\d\d-\d\d \d\d:\d\d {2}5m 00s {3}\$6\.10$/,
    );
    // An operation whose usage isn't known makes the estimate a floor, marked so.
    mkdirSync(join(old.dir, "ops", "fixer.2"), { recursive: true });
    writeFileSync(
      join(old.dir, "ops", "fixer.2", "op.json"),
      readFileSync(join(old.dir, "ops", "fixer.1", "op.json"), "utf8").replace(
        "fixer.1",
        "fixer.2",
      ),
    );
    expect((await awfRuns(cwd)).stdout.split("\n")[1]).toMatch(/ {3}\$6\.10\?$/);
    expect((await awfRuns(cwd, "review/old")).stdout.split("\n")[0]).toContain("$6.10?");
    // Nothing known: no figure, and no bare mark.
    rmSync(join(old.dir, "ops", "fixer.1", "spend.json"));
    expect((await awfRuns(cwd)).stdout.split("\n")[1]).toMatch(/ 5m 00s$/);
    const missing = await awfRuns(cwd, "nope");
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toBe(
      `no run nope under ${join(cwd, ".awf", "runs")}, or in a project awf knows; runs here: awf runs`,
    );
    expect((await awfRuns(cwd, "--bogus")).exitCode).toBe(2);
  });

  test("an agent waiting within its operation says why, and when it checks in", async () => {
    const cwd = runDirs.tempRunDir();
    const run = await makeRun(
      cwd,
      "review",
      "w1",
      [{ ...ALIVE }],
      [{ kind: "operation-started", at: T(2), of: "turn", ...turnFields("fixer", "o1", "fix", 2) }],
    );
    mkdirSync(join(run.dir, "ops", "o1"), { recursive: true });
    const until = Date.parse(T(20));
    writeFileSync(
      join(run.dir, "ops", "o1", "live.jsonl"),
      `${JSON.stringify({ version: 1, operationId: "o1", kind: "waiting", at: Date.parse(T(3)), sequence: 1, reason: "CI runs", until })}\n`,
    );
    const due = new Date(until).toTimeString().slice(0, 5);
    const { stdout } = await awfRuns(cwd, "review/w1");
    expect(stdout.split("\n")[1]).toMatch(
      new RegExp(`^ {4}fixer +waiting +turn 1 {2}"CI runs" \\(check-in due ${due}\\)`),
    );
    const json = JSON.parse((await awfRuns(cwd, "review/w1", "--json")).stdout);
    expect(json.agents[0].state).toBe("waiting");
    expect(json.agents[0].live).toEqual({
      phase: "waiting",
      reason: "CI runs",
      until: T(20),
      observedAt: T(14),
    });
  });

  test("an agent awaiting a reply names its peer, and until when", async () => {
    const cwd = runDirs.tempRunDir();
    const run = await makeRun(
      cwd,
      "review",
      "a1",
      [{ ...ALIVE }],
      [{ kind: "operation-started", at: T(2), of: "turn", ...turnFields("fixer", "o1", "fix", 2) }],
    );
    mkdirSync(join(run.dir, "ops", "o1"), { recursive: true });
    const until = Date.parse(T(20));
    writeFileSync(
      join(run.dir, "ops", "o1", "live.jsonl"),
      `${JSON.stringify({ version: 1, operationId: "o1", kind: "awaiting-reply", at: Date.parse(T(3)), sequence: 0, until, peer: "reviewer" })}\n`,
    );
    const due = new Date(until).toTimeString().slice(0, 5);
    const { stdout } = await awfRuns(cwd, "review/a1");
    expect(stdout.split("\n")[1]).toMatch(
      new RegExp(`^ {4}fixer +awaiting-reply +turn 1 {2}from reviewer \\(until ${due}\\)`),
    );
    const json = JSON.parse((await awfRuns(cwd, "review/a1", "--json")).stdout);
    expect(json.agents[0].state).toBe("awaiting-reply");
    expect(json.agents[0].live).toEqual({
      phase: "awaiting-reply",
      peer: "reviewer",
      until: T(20),
      observedAt: T(14),
    });
  });

  test("a continued run shows its earlier attempts, and many agents of one kind on one line", async () => {
    const cwd = runDirs.tempRunDir();
    const second = (line: object) => ({ ...line, attempt: 2 });
    const lenses = Array.from({ length: 8 }, (_, index) => `fix:lens-${index + 1}`);
    await makeRun(
      cwd,
      "review",
      "c1",
      [{ started: T(0) }, { started: T(11), flags: { timeout: "1h", fromStage: "fix" }, ...ALIVE }],
      [
        { kind: "stage-started", at: T(1), stage: "review" },
        second({
          kind: "stage-ended",
          at: T(11),
          stage: "review",
          outcome: "succeeded",
          source: "reused",
        }),
        second({ kind: "stage-started", at: T(11), stage: "fix" }),
        ...lenses.flatMap((key, index) => [
          second({
            kind: "operation-started",
            at: T(11),
            of: "turn",
            ...turnFields(key, `l${index}`, "fix", 11),
          }),
          ...(index < 6
            ? [
                second({
                  kind: "turn",
                  outcome: "answered",
                  ...turnFields(key, `l${index}`, "fix", 11, 12),
                }),
              ]
            : []),
        ]),
        second({
          kind: "operation-started",
          at: T(13),
          of: "turn",
          ...turnFields("fixer", "f", "fix", 13),
        }),
      ],
    );
    const lines = (await awfRuns(cwd, "review/c1")).stdout.split("\n");
    expect(lines[0]).toBe("review/c1  running  attempt 2 (from stage fix)  stage fix  14m 00s");
    expect(lines[1]).toBe("  attempt 1  interrupted");
    expect(lines[2]).toBe("  attempt 2");
    expect(lines[3]).toBe("    stage review   reused");
    expect(lines[4]).toMatch(/^ {4}stage fix +running +3m 00s$/);
    expect(lines[5]).toBe("      fix:lens-1 … fix:lens-8   8 agents: 6 answered, 2 working");
    expect(lines[6]).toMatch(/^ {6}fixer +working +turn 1/);
  });

  test("a stage entered twice in an attempt shows twice, each with its own line's outcome and value", async () => {
    const cwd = runDirs.tempRunDir();
    const second = (line: object) => ({ ...line, attempt: 2 });
    const run = await makeRun(
      cwd,
      "review",
      "e1",
      [
        { started: T(0), ended: T(0), outcome: "parked" },
        { started: T(1), ended: T(5), outcome: "parked" },
      ],
      [
        second({
          kind: "stage-ended",
          at: T(1),
          stage: "plan",
          outcome: "succeeded",
          source: "reused",
        }),
        second({ kind: "stage-started", at: T(1), stage: "notify" }),
        second({ kind: "stage-ended", at: T(2), stage: "notify", outcome: "failed" }),
        second({ kind: "stage-started", at: T(3), stage: "notify" }),
        second({ kind: "stage-ended", at: T(4), stage: "notify", outcome: "succeeded" }),
      ],
    );
    const stage = (attempt: number, name: string, started: number, fields: object) => ({
      kind: "stage",
      attempt,
      at: T(started + 1),
      name,
      started: T(started),
      ...fields,
    });
    writeFileSync(
      join(run.dir, "run.jsonl"),
      [
        { kind: "claimed", attempt: 1, at: T(0) },
        stage(1, "plan", 0, { outcome: "succeeded", value: { steps: 3 } }),
        { kind: "claimed", attempt: 2, at: T(1) },
        stage(2, "notify", 1, { outcome: "failed", reason: "slack down", value: "partial" }),
        stage(2, "notify", 3, { outcome: "succeeded", value: { sent: true } }),
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(""),
    );
    const json = JSON.parse((await awfRuns(cwd, "review/e1", "--json")).stdout) as RunJson;
    expect(json.stages).toEqual([
      { stage: "plan", state: "reused", started: T(1), ended: T(1), value: { steps: 3 } },
      { stage: "notify", state: "failed", started: T(1), ended: T(2), value: "partial" },
      { stage: "notify", state: "succeeded", started: T(3), ended: T(4), value: { sent: true } },
    ]);
  });

  test("entries of one stage that began at once take its lines in order; a provided one keeps its state; values are masked", async () => {
    const cwd = runDirs.tempRunDir();
    const run = await makeRun(
      cwd,
      "review",
      "e2",
      [{ started: T(1), ended: T(5), outcome: "parked" }],
      [
        { kind: "stage-ended", at: T(1), stage: "plan", outcome: "succeeded", source: "provided" },
        { kind: "stage-started", at: T(2), stage: "notify" },
        { kind: "stage-ended", at: T(2), stage: "notify", outcome: "failed" },
        { kind: "stage-started", at: T(2), stage: "notify" },
        // Its end never reached the log: the line's says when.
      ],
    );
    writeFileSync(
      join(run.dir, "run.jsonl"),
      [
        { kind: "claimed", attempt: 1, at: T(1) },
        {
          kind: "stage",
          attempt: 1,
          at: T(1),
          name: "plan",
          outcome: "succeeded",
          started: T(1),
          value: { token: "abc", path: "a.md" },
          provided: true,
        },
        {
          kind: "stage",
          attempt: 1,
          at: T(2),
          name: "notify",
          outcome: "failed",
          started: T(2),
          value: 1,
        },
        {
          kind: "stage",
          attempt: 1,
          at: T(3),
          name: "notify",
          outcome: "succeeded",
          started: T(2),
          value: 2,
        },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(""),
    );
    const json = JSON.parse((await awfRuns(cwd, "review/e2", "--json")).stdout) as RunJson;
    expect(json.stages).toEqual([
      {
        stage: "plan",
        state: "provided",
        started: T(1),
        ended: T(1),
        value: { token: "***", path: "a.md" },
      },
      { stage: "notify", state: "failed", started: T(2), ended: T(2), value: 1 },
      { stage: "notify", state: "succeeded", started: T(2), ended: T(3), value: 2 },
    ]);
  });

  test("a run whose run.jsonl can't be read shows its stages from the log, and says values are omitted", async () => {
    const cwd = runDirs.tempRunDir();
    const run = await makeRun(
      cwd,
      "review",
      "e3",
      [{ started: T(1), ended: T(5), outcome: "completed" }],
      [
        { kind: "stage-started", at: T(1), stage: "plan" },
        { kind: "stage-ended", at: T(2), stage: "plan", outcome: "succeeded" },
      ],
    );
    writeFileSync(join(run.dir, "run.jsonl"), "not json\n");
    const { stdout } = await awfRuns(cwd, "review/e3");
    expect(stdout).toContain("stage plan     succeeded");
    expect(stdout).toContain(
      "awf: run.jsonl could not be read, so stages show no values: run.jsonl line 1: not JSON",
    );
    const json = JSON.parse((await awfRuns(cwd, "review/e3", "--json")).stdout) as RunJson;
    expect(json.stages).toEqual([
      { stage: "plan", state: "succeeded", started: T(1), ended: T(2) },
    ]);
  });

  test("lists twenty runs, says how many are older, and --limit lists more", async () => {
    const cwd = runDirs.tempRunDir();
    for (let minute = 0; minute < 22; minute += 1) {
      await makeRun(cwd, "review", `r${minute}`, [
        { started: T(minute), ended: T(minute), outcome: "completed" },
      ]);
    }
    // One still starting, with no attempt yet: its state is wider than the column. One that
    // never got an attempt in its first minute was stopped before it claimed one.
    const starting = await makeRun(cwd, "review", "starting", []);
    await writeJson(join(starting.dir, "run.json"), { ...starting.record, created: T(14) });
    await makeRun(cwd, "review", "abandoned", []);
    const listed = (await awfRuns(cwd)).stdout.split("\n");
    expect(listed).toHaveLength(21);
    expect(listed.at(-1)).toBe("… 4 older (--limit 24)");
    expect((await awfRuns(cwd, "--limit", "24")).stdout.split("\n")).toHaveLength(24);
    expect(JSON.parse((await awfRuns(cwd, "--json")).stdout).more).toEqual({ older: true });
    const all = (await awfRuns(cwd, "--limit", "24")).stdout.split("\n");
    expect(all.find((line) => line.startsWith("review/starting"))).toMatch(
      /^review\/starting +running \(unchecked\) {2}\d\d-\d\d \d\d:\d\d {2}/,
    );
    expect(all.find((line) => line.startsWith("review/abandoned"))).toMatch(
      /^review\/abandoned +interrupted /,
    );
  });

  test("a run that is running is listed past the limit, after the newest", async () => {
    const cwd = runDirs.tempRunDir();
    for (let minute = 0; minute < 22; minute += 1) {
      await makeRun(cwd, "review", `r${minute}`, [
        { started: T(minute), ended: T(minute), outcome: "completed" },
      ]);
    }
    const old = await makeRun(cwd, "review", "old", [{ started: T(0), ...ALIVE }]);
    await writeJson(join(old.dir, "run.json"), { ...old.record, created: T(0) });
    const listed = (await awfRuns(cwd)).stdout.split("\n");
    expect(listed).toHaveLength(22);
    expect(listed.at(-2)).toMatch(/^review\/old +running /);
    expect(listed.at(-1)).toBe("… 2 older (--limit 23)");
    const json = JSON.parse((await awfRuns(cwd, "--json")).stdout);
    expect(json.runs.map((run: { ref: string }) => run.ref).at(-1)).toBe("review/old");
    expect(json.more).toEqual({ older: true });
  });

  test("a sandboxed agent's native files are found under its sandbox's home", async () => {
    const cwd = runDirs.tempRunDir();
    const home = runDirs.tempRunDir();
    const file = join(home, "projects", "-box", "s-1.jsonl");
    mkdirSync(join(home, "projects", "-box"), { recursive: true });
    writeFileSync(file, "");
    await makeRun(
      cwd,
      "review",
      "s1",
      [{ ...ALIVE }],
      [
        {
          kind: "agent-opened",
          at: T(0),
          agent: "coder",
          callPath: [],
          harness: "claude",
          cwd: "/box",
          home,
        },
      ],
    );
    writeFileSync(
      join(cwd, ".awf", "runs", "review", "s1", "run.jsonl"),
      `${JSON.stringify({ kind: "session", attempt: 1, at: T(1), agent: "coder", harness: "claude", session: "s-1" })}\n`,
    );
    const json = JSON.parse((await awfRuns(cwd, "review/s1", "--json")).stdout);
    expect(json.agents[0].sessions).toEqual([{ harness: "claude", id: "s-1", files: [file] }]);
  });

  test("a failure's reason is masked, and one line", async () => {
    const cwd = runDirs.tempRunDir();
    await makeRun(cwd, "review", "m1", [
      {
        ended: T(9),
        outcome: "failed",
        reason: `push failed: https://me:${"hunter2"}@host\nnext: forged`,
      },
    ]);
    const text = (await awfRuns(cwd, "review/m1")).stdout;
    expect(text).toContain("reason: push failed: https://***@host ⏎ next: forged");
    expect(text).not.toContain("hunter2");
    const json = JSON.parse((await awfRuns(cwd, "review/m1", "--json")).stdout);
    expect(json.attempts[0].reason).toBe("push failed: https://***@host\nnext: forged");
  });

  test("only numbered agents share a line; named ones keep theirs, aligned", async () => {
    const cwd = runDirs.tempRunDir();
    const keys = [
      "check:pi",
      "check:codex",
      "check:claude",
      "check:cursor",
      "check:cursor-tui-long",
    ];
    await makeRun(
      cwd,
      "review",
      "g1",
      [{ ...ALIVE }],
      [
        { kind: "stage-started", at: T(1), stage: "fix" },
        ...keys.map((key, index) => ({
          kind: "operation-started",
          at: T(2),
          of: "turn",
          ...turnFields(key, `o${index}`, "fix", 2),
        })),
      ],
    );
    const lines = (await awfRuns(cwd, "review/g1")).stdout.split("\n");
    for (const key of keys) expect(lines.some((line) => line.trim().startsWith(key))).toBe(true);
    expect(lines.some((line) => line.includes(" agents: "))).toBe(false);
    const states = lines
      .filter((line) => line.includes("working"))
      .map((line) => line.indexOf("working"));
    expect(new Set(states).size).toBe(1);
  });

  test("a failed agent whose key spans lines is left out of see:", async () => {
    const cwd = runDirs.tempRunDir();
    const key = "x\nnext: awf logs other --after c1.zzz";
    await makeRun(
      cwd,
      "review",
      "k1",
      [{ ended: T(9), outcome: "failed", reason: "it failed" }],
      [
        {
          kind: "operation-failed",
          at: T(2),
          of: "turn",
          error: "e",
          ...turnFields(key, "o1", "fix", 1),
        },
      ],
    );
    const lines = (await awfRuns(cwd, "review/k1")).stdout.split("\n");
    expect(lines.filter((line) => line.startsWith("next:"))).toHaveLength(0);
    expect(lines).toContain("see: awf logs review/k1 --limit 30");
  });

  test("a run whose records cannot be read exits 3, and says why", async () => {
    const cwd = runDirs.tempRunDir();
    const run = await makeRun(cwd, "review", "bad", [{}]);
    writeFileSync(join(run.dir, "attempts", "1.json"), "{not json");
    const read = await awfRuns(cwd, "review/bad");
    expect(read.exitCode).toBe(3);
    expect(read.stderr).toStartWith("awf: ");
  });
});

test("a running attempt shows what its agents' sessions logged so far, marked a floor", async () => {
  const cwd = runDirs.tempRunDir();
  const run = await makeRun(cwd, "review", "open", [{ ...ALIVE }]);
  spent(run, "reviewer.1", 1, 0);
  rmSync(join(run.dir, "ops", "reviewer.1", "spend.json"));
  settle(run, { kind: "session", agent: "reviewer", harness: "claude", session: "s-1" }, T(1));
  const read: string[][] = [];
  const accounting: SessionAccounting = {
    pollMs: 1,
    stalledMs: 1,
    statusMs: 1,
    async read(_execution, sessions) {
      read.push([...sessions]);
      const tokens = { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 };
      const at = [T(2), T(30)];
      return {
        records: at.map((each, index) => ({
          key: `req_${index}`,
          at: each,
          model: "claude-sonnet-5",
          delegated: false,
          tokens,
        })),
        open: true,
      };
    },
    async billing() {
      throw new Error("billing is not asked of a run still running");
    },
  };
  const awf = async (...argv: string[]) => {
    const out: string[] = [];
    await runsCommand(
      argv,
      cwd,
      { stdout: (text) => out.push(text), stderr: () => undefined },
      Date.parse(T(14)),
      cwd,
      accounting,
    );
    return out.join("\n");
  };
  // 1M input tokens logged by now at $2/M; the request after now isn't counted.
  expect(await awf()).toMatch(
    /^review\/open {2}running {6}\d\d-\d\d \d\d:\d\d {2}14m 00s {2}\$2\.00\?$/,
  );
  expect((await awf("review/open")).split("\n")[0]).toBe("review/open  running  14m 00s  $2.00?");
  expect(JSON.parse(await awf("--json")).runs[0]).toMatchObject({ estimate: 2 });
  expect(read).toEqual([["s-1"], ["s-1"], ["s-1"]]);
  // Nothing written: its spend.json is the attempt's to keep as it ends.
  expect(await Bun.file(join(run.dir, "ops", "reviewer.1", "spend.json")).exists()).toBe(false);
  // Without a reader, as before: no figure.
  expect((await awfRuns(cwd)).stdout).toMatch(/ 14m 00s$/);
});

/** An agent operation of `run` that measured `input` tokens of claude-sonnet-5, settled. */
function spent(run: Run, id: string, attempt: number, input: number): void {
  mkdirSync(join(run.dir, "ops", id), { recursive: true });
  const op = {
    version: 1,
    id,
    attempt,
    at: T(1),
    kind: "turn",
    agent: id.split(".")[0],
    question: "Fix it.",
    execution: { harness: "claude", model: "claude-sonnet-5" },
    cwd: run.record.cwd,
  };
  writeFileSync(join(run.dir, "ops", id, "op.json"), JSON.stringify(op));
  const tokens = { input, cacheRead: 0, cacheWrite: 0, output: 0 };
  writeFileSync(
    join(run.dir, "ops", id, "spend.json"),
    JSON.stringify({
      version: 1,
      billing: "subscription",
      spend: [{ model: "claude-sonnet-5", delegated: false, tokens }],
    }),
  );
}

/** A line attempt 1 of `run` settled, appended to its `run.jsonl`. */
function settle(run: Run, line: Record<string, unknown>, at = T(3)): void {
  appendFileSync(runLinesFile(run.dir), `${JSON.stringify({ attempt: 1, at, ...line })}\n`);
}

test("an event run at its wait shows the wait's label and next timer, live or parked", async () => {
  const cwd = runDirs.tempRunDir();
  const live = await makeRun(cwd, "dd-case", "kombo", [{ ...ALIVE, started: T(10) }]);
  const parked = await makeRun(cwd, "dd-case", "other", [
    { started: T(2), ended: T(3), outcome: "parked" },
  ]);
  for (const [run, label, until] of [
    [live, "investigating", undefined],
    [parked, "30 unseen", T(40)],
  ] as const) {
    await writeJson(join(run.dir, "run.json"), { ...run.record, events: true });
    if (until) settle(run, { kind: "timer", name: "retry", due: until, when: until });
    settle(run, { kind: "wait", label });
  }
  const json = JSON.parse((await awfRuns(cwd, "--json")).stdout) as RunsJson;
  expect(json.runs).toMatchObject([
    { ref: "dd-case/kombo", state: "running", waiting: { label: "investigating" } },
    {
      ref: "dd-case/other",
      state: "parked",
      waiting: { label: "30 unseen", until: T(40) },
    },
  ]);
  const text = (await awfRuns(cwd)).stdout;
  // A wait an earlier attempt died in is not shown while a later one works.
  const later = await makeRun(cwd, "dd-case", "later", [
    { started: T(1) },
    { ...ALIVE, started: T(11) },
  ]);
  await writeJson(join(later.dir, "run.json"), { ...later.record, events: true });
  settle(later, { kind: "wait", label: "stale" }, T(1));
  const again = JSON.parse((await awfRuns(cwd, "--json")).stdout) as RunsJson;
  expect(again.runs.find((r) => r.ref === "dd-case/later")).not.toHaveProperty("waiting");
  expect(text).toContain("investigating");
  expect(text).toMatch(/30 unseen · until /);
});

test("a run whose process holds only warm agents at its wait shows parked, and until when", async () => {
  const cwd = runDirs.tempRunDir();
  const execution = { harness: "claude", model: "m" };
  // Ahead of the list's clock and the real one, which the one run's view reads.
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const turn = { callPath: [], agent: "reviewer", operationId: "op-1", execution };
  const warm = await makeRun(
    cwd,
    "dd-case",
    "warm",
    [{ ...ALIVE, started: T(10) }],
    [
      { kind: "operation-started", at: T(10), of: "turn", ...turn },
      { kind: "turn", outcome: "answered", ...turn },
      { kind: "agent-warm", at: T(12), agent: "reviewer", until },
    ],
  );
  // A turn started since: the run is working, whatever its warm line said.
  const working = await makeRun(
    cwd,
    "dd-case",
    "working",
    [{ ...ALIVE, started: T(11) }],
    [
      { kind: "agent-warm", at: T(12), agent: "reviewer", until: T(40) },
      { kind: "operation-started", at: T(13), of: "turn", ...turn, operationId: "op-2" },
    ],
  );
  // Its agent stopped since its warm line: nothing holds it warm.
  const stopped = await makeRun(
    cwd,
    "dd-case",
    "stopped",
    [{ ...ALIVE, started: T(9) }],
    [
      { kind: "agent-warm", at: T(12), agent: "reviewer", until },
      { kind: "agent-stopped", at: T(13), agent: "reviewer", callPath: [], harness: "claude" },
    ],
  );
  for (const run of [warm, working, stopped]) {
    await writeJson(join(run.dir, "run.json"), { ...run.record, events: true });
    settle(run, { kind: "wait", label: "next" });
  }
  const json = JSON.parse((await awfRuns(cwd, "--json")).stdout) as RunsJson;
  expect(json.runs).toMatchObject([
    { ref: "dd-case/working", state: "running", waiting: { label: "next" } },
    { ref: "dd-case/warm", state: "parked", warm: [{ agent: "reviewer", until }] },
    { ref: "dd-case/stopped", state: "running" },
  ]);
  expect(json.runs[2]).not.toHaveProperty("warm");
  expect(json.runs[0]).not.toHaveProperty("warm");
  const text = (await awfRuns(cwd)).stdout.split("\n");
  expect(text.find((line) => line.startsWith("dd-case/warm"))).toMatch(
    /^dd-case\/warm +parked .*next · reviewer warm until \d\d:\d\d$/,
  );
  const one = JSON.parse((await awfRuns(cwd, "dd-case/warm", "--json")).stdout);
  expect(one.run).toMatchObject({ state: "parked", warm: [{ agent: "reviewer" }] });
});

test("an event run that returned says how many events no wait took, from its lines", async () => {
  const cwd = runDirs.tempRunDir();
  const run = await makeRun(cwd, "dd-case", "done", [
    { started: T(2), ended: T(3), outcome: "completed" },
  ]);
  await writeJson(join(run.dir, "run.json"), { ...run.record, events: true });
  // The starting event, which the run's start takes, and two none took.
  const event = (id: string, at: string, starts = false) =>
    `${JSON.stringify({ at, id, name: "ping", data: null, from: "test", ...(starts ? { starts: true } : {}) })}\n`;
  writeFileSync(
    join(run.dir, "in.jsonl"),
    event("e0", T(2), true) + event("e1", T(2)) + event("e2", T(2)),
  );
  settle(run, { kind: "claimed" }, T(2));
  expect((await awfRuns(cwd)).stdout).toContain("2 events never taken");
});

test("an event run that returned says how many messages it took and never answered", async () => {
  const cwd = runDirs.tempRunDir();
  const run = await makeRun(cwd, "dd-case", "done", [
    { started: T(2), ended: T(3), outcome: "completed" },
  ]);
  await writeJson(join(run.dir, "run.json"), { ...run.record, events: true });
  const ids = ["m1", "m2", "m3"];
  const messages = ids.map((id) =>
    JSON.stringify({
      at: T(2),
      id,
      name: "participant:reply",
      data: { text: id },
      from: "engineer",
    }),
  );
  writeFileSync(join(run.dir, "in.jsonl"), `${messages.join("\n")}\n`);
  settle(run, { kind: "claimed" }, T(2));
  settle(run, { kind: "answering", participant: "engineer" }, T(2));
  settle(run, { kind: "took", took: ids.map((id) => ({ id })) }, T(2));
  const failed = { kind: "answer-failed", participant: "engineer", reason: "a usage limit" };
  settle(run, { ...failed, events: ["m1"], retry: T(3) }, T(2));
  settle(
    run,
    { kind: "answered", participant: "engineer", events: ["m3"], by: "agent", text: null },
    T(2),
  );
  const { stdout } = await awfRuns(cwd);
  expect(stdout).toContain("2 messages never answered");
  expect(stdout).not.toContain("never taken");
});

test("a run is found by its ref from anywhere: here first, then in each project awf knows", async () => {
  const project = runDirs.tempRunDir();
  const elsewhere = runDirs.tempRunDir();
  await makeRun(project, "dd-case", "kombo", [{ started: T(2), ended: T(3), outcome: "parked" }]);
  mkdirSync(join(elsewhere, ".awf"), { recursive: true });
  writeFileSync(join(elsewhere, ".awf", "projects"), `${project}\n`);
  const out: string[] = [];
  const found = (ref: string) =>
    runsCommand(
      [ref, "--json"],
      elsewhere,
      { stdout: (text) => out.push(text), stderr: () => undefined },
      Date.parse(T(14)),
      elsewhere,
    );
  expect(await found("dd-case/kombo")).toBe(0);
  expect(await found("kombo")).toBe(0);
  expect(out.map((text) => (JSON.parse(text) as RunJson).run.ref)).toEqual([
    "dd-case/kombo",
    "dd-case/kombo",
  ]);
});

test("--json gives each state the run saved, its credentials masked", async () => {
  const cwd = runDirs.tempRunDir();
  const run = await makeRun(cwd, "dd-case", "kept", [
    { started: T(2), ended: T(3), outcome: "parked" },
  ]);
  await writeJson(join(run.dir, "run.json"), { ...run.record, events: true });
  settle(run, { kind: "state", state: [{ name: "qa", value: { round: 1, apiKey: "k-1234" } }] });
  settle(run, { kind: "wait", state: [{ name: "qa", value: { round: 2, apiKey: "k-1234" } }] });
  const json = JSON.parse((await awfRuns(cwd, "dd-case/kept", "--json")).stdout) as RunJson;
  expect(json.saved).toEqual({ qa: { round: 2, apiKey: "***" } });
});
