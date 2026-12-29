import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TickResultJson } from "@agentswf/contract/records";
import type { RunProcess } from "@agentswf/harness";
import { runOperatorCli } from "./operator-cli";
import { projectRunRoot } from "./projects";
import { dueTime } from "./run-policy/schedule-times";
import { listRuns } from "./run-state";
import { readAttempts } from "./runs";
import { scheduleCommand } from "./schedule-command";
import { fireRecord } from "./schedules/fire";
import { fireOnItsEngine } from "./schedules/fire-process";
import { reconcile } from "./schedules/record";
import type { ScheduleContext } from "./schedules/runs";
import { listRecords, readRecord, recordFile } from "./schedules/store";
import { turnOn } from "./schedules/turn-on";
import { tickCommand } from "./tick-command";
import { loadWorkflowFile } from "./workflow-loader";

const MINUTE = 60_000;
const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

/** A home and a project with one workflow, whose `run` is `body`, on `schedules`. */
async function project(body: string, options: { events?: boolean; schedules?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "awf-schedules-")));
  temporary.push(root);
  const home = join(root, "home");
  const dir = join(root, "shop");
  mkdirSync(join(dir, ".awf"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const file = write(dir, "nightly", body, options);
  const environment = { HOME: home, PATH: process.env.PATH ?? "" };
  let now = Date.parse("2026-12-21T10:00:00.000Z");
  const context: ScheduleContext = { home, environment, now: () => now };
  const add = async (from = file) => {
    const loaded = await loadWorkflowFile(from, dir, home);
    return turnOn(loaded, dir, context);
  };
  return {
    root,
    home,
    dir,
    file,
    environment,
    context,
    add,
    at: (minutes: number) => {
      now = Date.parse("2026-12-21T10:00:00.000Z") + minutes * MINUTE;
    },
    record: () => recordFile(home, dir, "nightly"),
    fire: () => fireRecord(recordFile(home, dir, "nightly"), context),
    runs: () => listRuns(projectRunRoot(dir)),
  };
}

function write(
  dir: string,
  name: string,
  body: string,
  options: { events?: boolean; schedules?: string; file?: string } = {},
): string {
  const file = join(dir, options.file ?? `${name}.ts`);
  writeFileSync(
    file,
    `import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";
export default defineWorkflow({
  meta: { name: "${name}", description: "a scheduled run" },
  file: import.meta.path,
  ${options.events ? 'events: { "nightly.stop": Type.Object({ reason: Type.String() }) },' : ""}
  schedules: ${options.schedules ?? '{ hourly: { every: "1h" } }'},
  async run(wf) {
    ${body}
  },
});
`,
  );
  return file;
}

/** Waits for a run's latest attempt to end. */
async function ended(run: Awaited<ReturnType<typeof listRuns>>[number]): Promise<string> {
  for (let tries = 0; tries < 400; tries += 1) {
    const last = (await readAttempts(run)).at(-1);
    if (last?.outcome) return last.outcome;
    await Bun.sleep(50);
  }
  throw new Error(`${run.record.id} did not end`);
}

describe("a tick of a workflow turned on", () => {
  test("starts nothing early, then one run at the time, once", async () => {
    const p = await project("return wf.scheduled ?? null;");
    const { record } = await p.add();
    expect(record.path).toBe(p.environment.PATH);
    p.at(59);
    expect((await p.fire()).started).toEqual([]);
    p.at(60);
    const fired = await p.fire();
    expect(fired).toEqual({ started: ["nightly/hourly.20261221-1100z"], failed: [], errors: [] });
    expect((await p.fire()).started).toEqual([]);
    const [run] = await p.runs();
    expect(run?.record.scheduled).toEqual({
      name: "hourly",
      at: "2026-12-21T11:00:00.000Z",
      since: "2026-12-21T10:00:00.000Z",
      by: "tick",
    });
    expect(run?.record.env?.PATH).toBe(p.environment.PATH);
    expect(await ended(run!)).toBe("completed");
    expect(JSON.parse(readFileSync(join(run!.dir, "out.json"), "utf8")).value).toEqual({
      name: "hourly",
      at: "2026-12-21T11:00:00.000Z",
      since: "2026-12-21T10:00:00.000Z",
    });
  }, 30_000);

  test("several missed start one, the latest, since the one before", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    await p.fire();
    await ended((await p.runs())[0]!);
    p.at(5 * 60 + 30);
    expect((await p.fire()).started).toEqual(["nightly/hourly.20261221-1500z"]);
    const runs = await p.runs();
    expect(runs.map((run) => run.record.scheduled?.since)).toContain("2026-12-21T11:00:00.000Z");
    expect(runs).toHaveLength(2);
  }, 30_000);

  test("two ticks at once start one run, as does one that died before recording it", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    const both = await Promise.all([p.fire(), p.fire()]);
    expect(both.flatMap((each) => each.started)).toHaveLength(1);
    await ended((await p.runs())[0]!);
    // The record as it was before the tick wrote that it started it.
    const record = (await readRecord(p.record()))!;
    delete record.names.hourly!.last;
    writeFileSync(p.record(), JSON.stringify(record));
    expect(await p.fire()).toEqual({ started: [], failed: [], errors: [] });
    expect(await p.runs()).toHaveLength(1);
    expect((await readRecord(p.record()))!.names.hourly!.last).toBe("2026-12-21T11:00:00.000Z");
  }, 30_000);

  test("a run still going holds the next, and the next starts once it ends", async () => {
    const p = await project(`
      while (!(await Bun.file("go").exists())) await Bun.sleep(50);
      return null;`);
    await p.add();
    p.at(60);
    await p.fire();
    p.at(3 * 60);
    expect((await p.fire()).started).toEqual([]);
    writeFileSync(join(p.dir, "go"), "");
    await ended((await p.runs())[0]!);
    expect((await p.fire()).started).toEqual(["nightly/hourly.20261221-1300z"]);
    await Promise.all((await p.runs()).map(ended));
  }, 30_000);

  test("a parked run doesn't hold the next", async () => {
    const p = await project("for (;;) await wf.receive();", { events: true });
    await p.add();
    p.at(60);
    await p.fire();
    expect(await ended((await p.runs())[0]!)).toBe("parked");
    p.at(2 * 60);
    expect((await p.fire()).started).toEqual(["nightly/hourly.20261221-1200z"]);
    await Promise.all((await p.runs()).map(ended));
  }, 30_000);

  test("a failed run without events is reported and not retried; the next still starts", async () => {
    const p = await project('throw new Error("broken");');
    await p.add();
    p.at(60);
    await p.fire();
    await ended((await p.runs())[0]!);
    const again = await p.fire();
    expect(again).toEqual({ started: [], failed: ["nightly/hourly.20261221-1100z"], errors: [] });
    expect(await readAttempts((await p.runs())[0]!)).toHaveLength(1);
    p.at(2 * 60);
    expect(await p.fire()).toEqual({
      started: ["nightly/hourly.20261221-1200z"],
      failed: [],
      errors: [],
    });
    await Promise.all((await p.runs()).map(ended));
  }, 30_000);

  test("a failed run with events holds the next, as awf tick retries it", async () => {
    const p = await project('throw new Error("broken");', { events: true });
    await p.add();
    p.at(60);
    await p.fire();
    await ended((await p.runs())[0]!);
    p.at(2 * 60);
    expect((await p.fire()).started).toEqual([]);
  }, 30_000);

  test("a workflow that no longer loads is told, and nothing starts", async () => {
    const p = await project("return null;");
    await p.add();
    rmSync(p.file);
    p.at(60);
    const fired = await p.fire();
    expect(fired.errors.join()).toContain("is gone");
    expect(await p.runs()).toEqual([]);
  });
});

describe("launches, records and links", () => {
  test("launches that fail three times stop holding a workflow without events", async () => {
    // It loads for the tick and throws in the attempt, before the attempt claims its number.
    const p = await project("return null;");
    await p.add();
    const failing: ScheduleContext = {
      ...p.context,
      launch: async () => {
        throw new Error("no start");
      },
    };
    p.at(60);
    for (let tries = 0; tries < 3; tries += 1) {
      const fired = await fireRecord(p.record(), failing);
      expect(fired.errors.join()).toContain("hourly.20261221-1100z");
    }
    expect(await fireRecord(p.record(), failing)).toEqual({
      started: [],
      failed: ["nightly/hourly.20261221-1100z"],
      errors: [],
    });
    p.at(2 * 60);
    expect((await p.fire()).started).toEqual(["nightly/hourly.20261221-1200z"]);
    await Promise.all((await p.runs()).slice(0, 1).map(ended));
  }, 30_000);

  test("a run made is told, though its record can't be saved after", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    const fired = await fireRecord(p.record(), {
      ...p.context,
      launch: async () => {
        // A directory in its place, which no file can be written over.
        rmSync(p.record());
        mkdirSync(p.record());
      },
    });
    expect(fired.started).toEqual(["nightly/hourly.20261221-1100z"]);
    expect(fired.errors).toHaveLength(1);
  });

  test("three failed attempts of a run with events are stuck, held and listed so", async () => {
    const p = await project('throw new Error("broken");', { events: true });
    await p.add();
    p.at(60);
    await p.fire();
    const [run] = await p.runs();
    await ended(run!);
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      await runOperatorCli(["run", p.file, "--id", run!.record.id, "--continue"], {
        home: p.home,
        environment: p.environment,
        cwd: p.dir,
        stdout: () => undefined,
        stderr: () => undefined,
      });
    }
    const out: string[] = [];
    await runOperatorCli(["schedule", "--json"], {
      home: p.home,
      environment: p.environment,
      cwd: p.dir,
      stdout: (text) => out.push(text),
    });
    expect(JSON.parse(out.join())).toMatchObject({
      schedules: [{ held: "stuck", last: { state: "stuck" } }],
    });
    p.at(5 * 60);
    expect((await p.fire()).started).toEqual([]);
  }, 30_000);

  test("a failed run whose agent's login is gone waits, holding its schedule, until it is back", async () => {
    const p = await project('throw new Error("broken");', { events: true });
    await p.add();
    p.at(60);
    await p.fire();
    const [run] = await p.runs();
    await ended(run!);
    const opened = {
      version: 1,
      attempt: 1,
      at: new Date().toISOString(),
      kind: "agent-opened",
      agent: "a",
      callPath: [],
      harness: "codex",
      cwd: p.dir,
    };
    await appendFile(join(run!.dir, "log.jsonl"), `${JSON.stringify(opened)}\n`);
    let login = "Not logged in";
    const codex: RunProcess = async () => ({
      stdout: login,
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });
    const launched: string[] = [];
    const tick = async () => {
      const out: string[] = [];
      const code = await tickCommand(
        ["--json"],
        p.dir,
        { stdout: (text) => out.push(text), stderr: () => undefined },
        {
          ...p.context,
          run: codex,
          launch: async (each) => void launched.push(each.record.id),
          fire: (file) => fireRecord(file, p.context),
        },
      );
      return { code, result: JSON.parse(out.join("")) as TickResultJson };
    };
    p.at(5 * 60);
    const ref = `nightly/${run!.record.id}`;
    for (let tries = 0; tries < 4; tries += 1) {
      const { code, result } = await tick();
      expect(code).toBe(1);
      expect(result).toMatchObject({ woke: [], notReady: [{ ref }] });
      expect(result.stuck).toBeUndefined();
    }
    expect(await readAttempts(run!)).toHaveLength(1);
    expect(launched).toEqual([]);
    login = "Logged in using ChatGPT";
    expect((await tick()).result.woke).toEqual([{ ref, did: "continued", why: "failed" }]);
    expect(launched).toEqual([run!.record.id]);
  }, 30_000);

  test("a run made and never launched is launched by the next tick", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    const never: ScheduleContext = { ...p.context, launch: async () => undefined };
    await fireRecord(p.record(), never);
    const [run] = await p.runs();
    expect(await readAttempts(run!)).toHaveLength(0);
    expect((await p.fire()).started).toEqual(["nightly/hourly.20261221-1100z"]);
    expect(await ended(run!)).toBe("completed");
  }, 30_000);

  test("a run made by hand before the first tick is since the schedule was turned on", async () => {
    const p = await project("return wf.scheduled ?? null;");
    await p.add();
    p.at(30);
    const out: string[] = [];
    await scheduleCommand(
      ["run", "nightly.ts", "hourly"],
      p.dir,
      { stdout: (text) => out.push(text), stderr: (text) => out.push(text) },
      p.context,
    );
    const [run] = await p.runs();
    expect(run?.record.scheduled?.since).toBe("2026-12-21T10:00:00.000Z");
    await ended(run!);
  }, 30_000);

  test("a run that finished is no longer looked at, and a parked one still is", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    await p.fire();
    await ended((await p.runs())[0]!);
    p.at(2 * 60);
    await p.fire();
    const entry = (await readRecord(p.record()))!.names.hourly!;
    expect(entry.open).toEqual(["hourly.20261221-1200z"]);
    expect(entry.run).toBe("hourly.20261221-1200z");
    await Promise.all((await p.runs()).map(ended));

    const parked = await project("for (;;) await wf.receive();", { events: true });
    await parked.add();
    parked.at(60);
    await parked.fire();
    await ended((await parked.runs())[0]!);
    parked.at(2 * 60);
    await parked.fire();
    expect((await readRecord(parked.record()))!.names.hourly!.open).toEqual([
      "hourly.20261221-1100z",
      "hourly.20261221-1200z",
    ]);
    await Promise.all((await parked.runs()).map(ended));
  }, 60_000);

  test("a launch that fails counts once a tick for a run with events", async () => {
    const p = await project("return null;", { events: true });
    await p.add();
    let launches = 0;
    const failing = {
      ...p.context,
      launch: async () => {
        launches += 1;
        throw new Error("no start");
      },
    };
    p.at(60);
    await fireRecord(p.record(), failing);
    expect(launches).toBe(1);
    // The tick's wake loop launches it from here; the schedule's part does not as well.
    await fireRecord(p.record(), failing);
    expect(launches).toBe(1);
  });

  test("a file keeps one record when its project changes, and a moved one is pointed at", async () => {
    const p = await project("return null;");
    await p.add();
    // An .awf above makes another project of the same file.
    const loaded = await loadWorkflowFile(p.file, p.dir, p.home);
    await turnOn(loaded, p.root, p.context);
    expect((await listRecords(p.home)).length).toBe(1);

    const moved = join(p.root, "moved");
    mkdirSync(join(moved, ".awf"), { recursive: true });
    const file = write(moved, "nightly", "return null;");
    rmSync(p.file);
    const { left } = await turnOn(await loadWorkflowFile(file, moved, p.home), moved, p.context);
    expect(left.map((each) => each.project)).toEqual([p.root]);
  });

  test("a link to the file and the file are one, however it was added", async () => {
    const p = await project("return null;");
    const link = join(p.root, "link");
    symlinkSync(p.dir, link);
    await p.add(join(link, "nightly.ts"));
    await p.add();
    expect(await listRecords(p.home)).toHaveLength(1);
    expect((await readRecord(p.record()))!.file).toBe(realpathSync(p.file));
  });

  test("a tick through a link to the project starts it, and --cwd names only its own", async () => {
    const p = await project("return null;");
    await p.add();
    const link = join(p.root, "link");
    symlinkSync(p.dir, link);
    const elsewhere = join(p.root, "elsewhere");
    mkdirSync(elsewhere);
    const fired: string[] = [];
    const context = {
      home: p.home,
      environment: p.environment,
      fire: async (file: string) => {
        fired.push(file);
        return { started: [], failed: [], errors: [] };
      },
    };
    const quiet = { stdout: () => undefined, stderr: () => undefined };
    await tickCommand(["--cwd", link], p.root, quiet, context);
    expect(fired).toEqual([p.record()]);
    await tickCommand(["--cwd", elsewhere], p.root, quiet, context);
    expect(fired).toHaveLength(1);

    const err: string[] = [];
    const code = await runOperatorCli(["schedule", "remove", "nightly", "--cwd", elsewhere], {
      home: p.home,
      environment: p.environment,
      cwd: p.root,
      stdout: () => undefined,
      stderr: (text) => err.push(text),
    });
    expect(code).toBe(1);
    expect(err.join()).toContain("is not on in");
    expect(existsSync(p.record())).toBe(true);
  });

  test("awf tick --all from a bare environment starts a project's first run, with add's PATH", async () => {
    const p = await project("return null;");
    const path = `${p.root}/tools:${p.environment.PATH}`;
    await turnOn(await loadWorkflowFile(p.file, p.dir, p.home), p.dir, {
      ...p.context,
      environment: { HOME: p.home, PATH: path },
    });
    const record = (await readRecord(p.record()))!;
    const anHourAgo = new Date(Date.now() - 61 * MINUTE).toISOString();
    record.names.hourly = { ...record.names.hourly!, read: anHourAgo, first: anHourAgo };
    writeFileSync(p.record(), JSON.stringify(record));
    const out: string[] = [];
    const code = await runOperatorCli(["tick", "--all"], {
      home: p.home,
      environment: { HOME: p.home },
      cwd: p.root,
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
    });
    expect(out.join()).toContain("started nightly/hourly.");
    expect(code).toBe(0);
    const [run] = await p.runs();
    expect(run?.record.env?.PATH).toBe(path);
    await ended(run!);
  }, 60_000);

  test("a workflow that prints as it loads is still heard", async () => {
    const p = await project("return null;");
    writeFileSync(p.file, `process.stdout.write("loading... ");\n${readFileSync(p.file, "utf8")}`);
    await p.add();
    const record = (await readRecord(p.record()))!;
    const past = new Date(Date.now() - 61 * MINUTE).toISOString();
    record.names.hourly = { ...record.names.hourly!, read: past };
    writeFileSync(p.record(), JSON.stringify(record));
    const ticked = await fireOnItsEngine(p.record(), record, {
      home: p.home,
      environment: p.environment,
    });
    expect(ticked.errors).toEqual([]);
    expect(ticked.started).toHaveLength(1);
    await ended((await p.runs())[0]!);
  }, 60_000);

  test("awf tick wakes a run parked on wf.every once it is due", async () => {
    const p = await project(
      `for await (const next of wf.select({ tick: wf.every({ every: "1h" }) })) return next.tick.at;
      return null;`,
      { events: true, schedules: "{}" },
    );
    await runOperatorCli(["run", p.file, "--id", "watch"], {
      home: p.home,
      environment: p.environment,
      cwd: p.dir,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    const [run] = await p.runs();
    expect(await ended(run!)).toBe("parked");
    const launched: string[] = [];
    const context = {
      home: p.home,
      environment: p.environment,
      launch: async (woken: { record: { id: string } }) => {
        launched.push(woken.record.id);
      },
    };
    const quiet = { stdout: () => undefined, stderr: () => undefined };
    await tickCommand([], p.dir, quiet, context);
    expect(launched).toEqual([]);
    await tickCommand([], p.dir, quiet, { ...context, now: () => Date.now() + 61 * MINUTE });
    expect(launched).toEqual(["watch"]);
  }, 30_000);
});

describe("turning a workflow on", () => {
  test("refuses a second file of the same name, and follows one that moved", async () => {
    const p = await project("return null;");
    await p.add();
    const other = write(p.dir, "nightly", "return null;", { file: "other.ts" });
    await expect(p.add(other)).rejects.toThrow("is on already");
    rmSync(p.file);
    await p.add(other);
    const records = await listRecords(p.home);
    expect(records).toHaveLength(1);
    expect((await readRecord(p.record()))!.file).toBe(other);
  });

  test("keeps when it first saw a schedule and what it last started, when added again", async () => {
    const p = await project("return null;");
    await p.add();
    p.at(60);
    await p.fire();
    await Promise.all((await p.runs()).map(ended));
    const { record } = await p.add();
    expect(record.names.hourly?.first).toBe("2026-12-21T10:00:00.000Z");
    expect(record.names.hourly?.last).toBe("2026-12-21T11:00:00.000Z");
  }, 30_000);

  test("an edited timetable counts from when it is read, so it starts nothing past", () => {
    const read = Date.parse("2026-12-21T10:00:00.000Z");
    const at = new Date(read).toISOString();
    const before = { daily: { timetable: { every: "1d" as const }, read: at, first: at } };
    const later = read + 20 * 60 * MINUTE;
    const next = reconcile(before, { daily: { every: "30m" } }, later);
    expect(next.daily?.read).toBe(new Date(later).toISOString());
    expect(reconcile(before, { daily: { every: "1d" } }, later).daily).toEqual(before.daily);
    // A line removed and put back goes on from its last run, and counts from when it is back.
    const ran = { daily: { ...before.daily, last: new Date(read + 60 * MINUTE).toISOString() } };
    const gone = reconcile(ran, {}, later);
    expect(gone.daily?.off).toBe(true);
    const back = reconcile(gone, { daily: { every: "1d" } }, later + MINUTE);
    expect(back.daily).toEqual({ ...ran.daily, read: new Date(later + MINUTE).toISOString() });
  });
});

describe("the commands", () => {
  /** `awf {argv}` as the operator would type it in the project. */
  async function awf(p: Awaited<ReturnType<typeof project>>, ...argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runOperatorCli(argv, {
      home: p.home,
      environment: p.environment,
      cwd: p.dir,
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  test("add, list, run, tick and remove", async () => {
    const p = await project("return wf.scheduled?.name ?? null;");
    const added = await awf(p, "schedule", "add", "nightly.ts");
    expect(added.err).toBe("");
    expect(added.out).toContain("nightly is on");
    expect(added.out).toContain("tick --all");

    const listed = await awf(p, "schedule", "--json");
    expect(JSON.parse(listed.out)).toMatchObject({
      v: 1,
      schedules: [{ workflow: "nightly", name: "hourly", timetable: { every: "1h" } }],
    });

    const byHand = await awf(p, "schedule", "run", "nightly.ts", "hourly", "--json");
    const { ref } = JSON.parse(byHand.out) as { ref: string };
    expect(ref).toMatch(/^nightly\/hourly\.\d{8}-\d{6}z$/);
    await Promise.all((await p.runs()).map(ended));

    // An hour ago, as far as the record knows: the real tick, its own child, starts one.
    const record = (await readRecord(p.record()))!;
    record.names.hourly!.read = new Date(Date.now() - 61 * MINUTE).toISOString();
    writeFileSync(p.record(), JSON.stringify(record));
    const ticked = await awf(p, "tick", "--json");
    expect(ticked.err).toBe("");
    expect(JSON.parse(ticked.out)).toMatchObject({ woke: [{ did: "started", why: "schedule" }] });
    await Promise.all((await p.runs()).map(ended));
    expect(await p.runs()).toHaveLength(2);

    expect((await awf(p, "schedule", "remove", "nightly")).out).toContain("nightly is off");
    expect((await awf(p, "schedule", "--json")).out).toContain('"schedules":[]');
    expect(existsSync(p.record())).toBe(false);
  }, 60_000);

  test("refuses, with a code, what it can't do", async () => {
    const p = await project("return null;", { schedules: '{ bad: { cron: "61 * * * *" } }' });
    const wrong = await awf(p, "schedule", "add", "nightly.ts", "--json");
    expect(wrong.code).toBe(1);
    expect(JSON.parse(wrong.out)).toMatchObject({ code: "file" });
    expect(wrong.err).toContain("schedules: bad: cron");

    const none = write(p.dir, "empty", "return null;", { schedules: "{}" });
    expect((await awf(p, "schedule", "add", none)).err).toContain("declares no schedules");
    expect((await awf(p, "schedule", "remove", "nothing", "--json")).out).toContain('"usage"');
    const usage = await awf(p, "schedule", "add", "--json");
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.out)).toMatchObject({ v: 1, code: "usage" });
  });
});

test("a cron's latest passed time, or its next", () => {
  const minute = (after: number) => (Math.floor(after / MINUTE) + 1) * MINUTE;
  const cron = { cron: "* * * * *" };
  expect(dueTime(cron, 0, 10 * MINUTE + 5, minute)).toBe(10 * MINUTE);
  expect(dueTime(cron, 0, 0, minute)).toBe(MINUTE);
  expect(dueTime({ every: "10m" }, 0, 35 * MINUTE, minute)).toBe(30 * MINUTE);
  expect(dueTime({ every: "10m" }, 0, 5 * MINUTE, minute)).toBe(10 * MINUTE);
});
