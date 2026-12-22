// The workflows turned on to start runs, one record each in `~/.awf/schedules/`, and what one tick
// does with a record. The record holds no timetable to run by: the file is read each time.
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RefusalCode } from "@agentswf/contract/records";
import { isEventWorkflow, type Schedule, type Schedules } from "@agentswf/contract/workflow";
import { dueAt } from "./cron";
import { messageOf } from "./errors";
import { exists, isCode, realPath, writeJson } from "./files";
import { projectRunRoot, recordProject } from "./projects";
import { claimNow, releaseClaim, runLockFile, withRunLock } from "./run-lock";
import { scheduleKey } from "./run-policy/schedule-times";
import { runStanding } from "./run-state";
import { createRun, entries, openRun, type Run, RunTaken, readAttempts } from "./runs";
import { type Launch, wake } from "./wake";
import { type LoadedWorkflow, loadWorkflowFile } from "./workflow-loader";

const SCHEDULE_FORMAT = 1;

/** What one schedule's name has done. */
export type ScheduleEntry = {
  /** As last read from the file, by `add` or a tick; an edit is told by comparing with it. */
  timetable: Schedule;
  /** When it was first read as it is. */
  read: string;
  /** When the name was first read, whatever it said. */
  first: string;
  /** The time the last run was started for. */
  last?: string;
  /** The id of the last run a tick started. */
  run?: string;
  /** The ids of its runs not seen finished, each written before its run is made. */
  open?: string[];
  /** The file no longer has it: kept, so a line put back goes on from its last run. */
  off?: true;
};

export type ScheduleRecord = {
  v: typeof SCHEDULE_FORMAT;
  workflow: string;
  project: string;
  file: string;
  /** The `PATH` of the shell that turned it on, which its runs are started with. */
  path: string;
  names: Record<string, ScheduleEntry>;
};

/** Why a run a schedule started is still in the way of the next. */
export type Held = "running" | "retrying" | "stuck";

export class ScheduleRefused extends Error {
  constructor(
    message: string,
    readonly code: RefusalCode,
  ) {
    super(message);
    this.name = "ScheduleRefused";
  }
}

export type ScheduleContext = {
  home: string;
  environment: Readonly<Record<string, string | undefined>>;
  launch?: Launch;
  now?: () => number;
};

export const nowOf = (context: ScheduleContext) => context.now?.() ?? Date.now();

const directory = (home: string) => join(home, ".awf", "schedules");

export function recordFile(home: string, project: string, workflow: string): string {
  const hash = createHash("sha256").update(project).digest("hex").slice(0, 12);
  return join(directory(home), `${workflow}.${hash}.json`);
}

/** Runs `work` holding the record's claim, waiting for a tick that has it. */
const withRecord = <T>(file: string, work: () => Promise<T>) => withRunLock(`${file}.lock`, work);

export async function readRecord(file: string): Promise<ScheduleRecord | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const record = JSON.parse(text) as ScheduleRecord;
  if (record.v !== SCHEDULE_FORMAT)
    throw new Error(
      `${file} is a schedule record of format ${record.v}, which this awf can't read`,
    );
  return record;
}

async function writeRecord(file: string, record: ScheduleRecord): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeJson(file, record);
}

export type Listed = { file: string; record: ScheduleRecord } | { file: string; error: string };

/** Every record there is, in name order; one that can't be read is named, not skipped. */
export async function listRecords(home: string): Promise<Listed[]> {
  const listed: Listed[] = [];
  for (const name of (await entries(directory(home))).filter((each) => each.endsWith(".json"))) {
    const file = join(directory(home), name);
    try {
      const record = await readRecord(file);
      if (record) listed.push({ file, record });
    } catch (error) {
      listed.push({ file, error: messageOf(error) });
    }
  }
  return listed;
}

/** The record's entries for the timetables the file has now: an edited one counts from `now`. */
export function reconcile(
  names: ScheduleRecord["names"],
  schedules: Schedules,
  now: number,
): ScheduleRecord["names"] {
  const read = new Date(now).toISOString();
  const gone = Object.entries(names)
    .filter(([name]) => !Object.hasOwn(schedules, name))
    .map(([name, entry]) => [name, { ...entry, off: true as const }] as const);
  const here = Object.entries(schedules).map(([name, timetable]) => {
    const known = names[name];
    if (known && !known.off && scheduleKey(known.timetable) === scheduleKey(timetable))
      return [name, known] as const;
    const { off: _, ...kept } = known ?? { first: read };
    return [name, { ...kept, timetable, read }] as const;
  });
  return Object.fromEntries([...gone, ...here]);
}

/** The entries the file has. */
export function entriesOn(record: ScheduleRecord): [string, ScheduleEntry][] {
  return Object.entries(record.names).filter(([, entry]) => !entry.off);
}

/** The time `entry` is at: passed and to be started, or the next to come. */
export function entryDue(entry: ScheduleEntry, now: number): number {
  const from = Math.max(Date.parse(entry.read), entry.last ? Date.parse(entry.last) : 0);
  return dueAt(entry.timetable, from, now);
}

/** A scheduled run as the next start and a tick see it. */
export type Standing =
  | { kind: "unstarted" }
  | { kind: "held"; why: Held }
  | { kind: "parked" }
  /** A run without `events` that didn't complete, which nothing retries. */
  | { kind: "failed" }
  | { kind: "done" };

async function standingOf(run: Run, now: number): Promise<Standing> {
  const { state, attempts } = await runStanding(run, undefined, now);
  // Made and not started yet, its launches not failed for good.
  if (attempts.length === 0 && state !== "stuck") return { kind: "unstarted" };
  if (state === "running") return { kind: "held", why: "running" };
  if (state === "parked") return { kind: "parked" };
  const unfinished = state === "failed" || state === "interrupted" || state === "timed-out";
  if (run.record.events) {
    if (state === "stuck") return { kind: "held", why: "stuck" };
    return unfinished ? { kind: "held", why: "retrying" } : { kind: "done" };
  }
  return unfinished || state === "stuck" ? { kind: "failed" } : { kind: "done" };
}

/** Run `id` of the record's workflow; undefined when it was never made, or is deleted. */
export async function runOf(record: ScheduleRecord, id: string): Promise<Run | undefined> {
  const root = projectRunRoot(record.project);
  if (!(await exists(join(root, record.workflow, id, "run.json")))) return undefined;
  return openRun(root, record.workflow, id);
}

/** The runs of `entry` still to finish, with how each stands; the finished are dropped. */
export async function openRuns(
  record: ScheduleRecord,
  entry: ScheduleEntry,
  now: number,
): Promise<{ run: Run; standing: Standing }[]> {
  const found: { run: Run; standing: Standing }[] = [];
  for (const id of entry.open ?? []) {
    const run = await runOf(record, id);
    if (!run) continue;
    const standing = await standingOf(run, now);
    if (standing.kind !== "done" && standing.kind !== "failed") found.push({ run, standing });
  }
  return found;
}

/** Why the next start waits on one of `runs`, if it does. */
export function heldBy(runs: readonly { standing: Standing }[]): Held | undefined {
  for (const { standing } of runs) {
    if (standing.kind === "held") return standing.why;
    if (standing.kind === "unstarted") return "running";
  }
  return undefined;
}

const two = (value: number) => String(value).padStart(2, "0");

/**
 * A scheduled run's id: the schedule's name and the UTC minute it is for, so two ticks name one
 * run. One started by hand has the seconds too, and never takes a timed one's place.
 */
function scheduledId(name: string, at: number, by: "tick" | "hand"): string {
  const time = new Date(at);
  const date = `${time.getUTCFullYear()}${two(time.getUTCMonth() + 1)}${two(time.getUTCDate())}`;
  const minute = `${two(time.getUTCHours())}${two(time.getUTCMinutes())}`;
  return `${name}.${date}-${minute}${by === "hand" ? two(time.getUTCSeconds()) : ""}z`;
}

type Start = {
  project: string;
  file: string;
  path: string;
  loaded: LoadedWorkflow;
  name: string;
  at: number;
  since: string;
  by: "tick" | "hand";
};

/** Makes the run a schedule starts and launches it, detached; one made already is only launched. */
export async function startScheduled(
  given: Start,
  context: ScheduleContext,
): Promise<{ ref: string; created: boolean; error?: string }> {
  const { workflow } = given.loaded;
  const root = projectRunRoot(given.project);
  const id = scheduledId(given.name, given.at, given.by);
  const ref = `${workflow.meta.name}/${id}`;
  let run: Run;
  let created = true;
  try {
    run = await createRun(
      root,
      {
        id,
        workflow: workflow.meta.name,
        argv: [],
        cwd: given.project,
        sandbox: null,
        env: { PATH: given.path },
        file: given.file,
        scheduled: {
          name: given.name,
          at: new Date(given.at).toISOString(),
          since: given.since,
          by: given.by,
        },
        ...(isEventWorkflow(workflow) ? { events: true as const } : {}),
      },
      new Date(nowOf(context)),
    );
  } catch (error) {
    if (!(error instanceof RunTaken)) throw error;
    run = await openRun(root, workflow.meta.name, id);
    created = false;
  }
  await recordProject(context.home, given.project);
  const error = await launchRun(run, context);
  return { ref, created, ...(error ? { error } : {}) };
}

/** Starts a run that has no attempt yet; what went wrong when it couldn't. */
async function launchRun(run: Run, context: ScheduleContext): Promise<string | undefined> {
  return withRunLock(runLockFile(run.root, run.record.workflow, run.record.id), async () => {
    if ((await readAttempts(run)).length > 0) return undefined;
    const woken = await wake(run, { ...context, nudgeLive: false });
    if (woken.why === "launch-failed") return woken.error ?? "launch failed";
    return woken.why === "stuck" ? "its launch failed three times" : undefined;
  });
}

/** Loads a workflow turned on, and holds it to its record. */
async function loadScheduled(record: ScheduleRecord, home: string): Promise<LoadedWorkflow> {
  const loaded = await loadWorkflowFile(record.file, record.project, home);
  const { name } = loaded.workflow.meta;
  if (name !== record.workflow)
    throw new ScheduleRefused(
      `${record.file} is ${name} now, turned on as ${record.workflow}: awf schedule remove ${record.workflow}, then add it again`,
      "file",
    );
  return loaded;
}

/** What one tick did with one record. */
export type Fired = {
  started: string[];
  /** Runs without `events`, each its schedule's latest, that didn't complete. */
  failed: string[];
  errors: string[];
};

/**
 * One tick of one workflow turned on: reads its file, starts what is due and not held, and launches
 * what was made and never started. A record another tick has is left to it.
 */
export async function fireRecord(file: string, context: ScheduleContext): Promise<Fired> {
  const fired: Fired = { started: [], failed: [], errors: [] };
  const claim = await claimNow(`${file}.lock`);
  if (!("held" in claim)) return fired;
  try {
    const record = await readRecord(file);
    if (!record) return fired;
    if (!(await exists(record.file)))
      throw new Error(`${record.file}, turned on as ${record.workflow}, is gone`);
    const loaded = await loadScheduled(record, context.home);
    const now = nowOf(context);
    const next = {
      ...record,
      names: reconcile(record.names, loaded.workflow.schedules ?? {}, now),
    };
    // Written only when it changed: a tick with nothing to do writes nothing.
    let written = JSON.stringify(record);
    const save = async () => {
      const text = JSON.stringify(next);
      if (text === written) return;
      await writeRecord(file, next);
      written = text;
    };
    await save();
    for (const [name, entry] of entriesOn(next)) {
      try {
        await fireName(next, name, entry, loaded, context, fired, save);
        await save();
      } catch (error) {
        fired.errors.push(`${record.workflow} ${name}: ${messageOf(error)}`);
      }
    }
  } catch (error) {
    fired.errors.push(`${basename(file)}: ${messageOf(error)}`);
  } finally {
    await releaseClaim(`${file}.lock`, claim.held);
  }
  return fired;
}

async function fireName(
  record: ScheduleRecord,
  name: string,
  entry: ScheduleEntry,
  loaded: LoadedWorkflow,
  context: ScheduleContext,
  fired: Fired,
  save: () => Promise<void>,
): Promise<void> {
  const now = nowOf(context);
  const latest = entry.run === undefined ? undefined : await runOf(record, entry.run);
  if (latest && (await standingOf(latest, now)).kind === "failed") fired.failed.push(refOf(latest));
  const runs = await openRuns(record, entry, now);
  entry.open = runs.map(({ run }) => run.record.id);
  for (const { run, standing } of runs) {
    // One with events is the tick's to wake, as every such run is: launched here too, a launch
    // that fails would count twice.
    if (standing.kind !== "unstarted" || run.record.events) continue;
    const error = await launchRun(run, context);
    if (error) fired.errors.push(`${refOf(run)}: ${error}`);
    else fired.started.push(refOf(run));
  }
  // Held first: working out a long-missed cron time walks every time since.
  if (heldBy(runs)) return;
  const due = entryDue(entry, now);
  if (due > now) return;
  const id = scheduledId(name, due, "tick");
  // Written before the run is made: a tick that dies in between leaves nothing unwatched.
  entry.open = [...new Set([...(entry.open ?? []), id])];
  await save();
  const since = entry.last ?? entry.first;
  const started = await startScheduled(
    { ...record, loaded, name, at: due, since, by: "tick" },
    context,
  );
  entry.last = new Date(due).toISOString();
  entry.run = id;
  // A new start is the latest now: the one that failed is not reported again.
  if (latest) fired.failed = fired.failed.filter((each) => each !== refOf(latest));
  if (started.error) fired.errors.push(`${started.ref}: ${started.error}`);
  else if (started.created) fired.started.push(started.ref);
}

const refOf = (run: Run) => `${run.record.workflow}/${run.record.id}`;

/**
 * Turns a loaded workflow on, or on again where it was already. A file has one record, whichever
 * project it was in before. `left` are records of its name whose file is gone, which may be where
 * it was moved from.
 */
export async function addRecord(
  loaded: LoadedWorkflow,
  project: string,
  context: ScheduleContext,
): Promise<{ record: ScheduleRecord; left: ScheduleRecord[] }> {
  const { name: workflow } = loaded.workflow.meta;
  const schedules = loaded.workflow.schedules ?? {};
  const path = context.environment.PATH;
  if (!path) throw new ScheduleRefused("PATH is empty: its runs would find no agent", "usage");
  // By its real path, so a link to it and itself are one file.
  const source = realPath(loaded.file);
  const file = recordFile(context.home, project, workflow);
  let before: ScheduleRecord | undefined;
  const left: ScheduleRecord[] = [];
  for (const other of await listRecords(context.home)) {
    if (!("record" in other)) continue;
    const { record } = other;
    const here = record.project === project;
    const sameName = record.workflow.toLowerCase() === workflow.toLowerCase();
    if (record.file === source) {
      // The same file under another name or project: its history goes on in the one record.
      if (record.workflow === workflow) before = record;
      if (other.file !== file) await removeRecord(other.file);
      continue;
    }
    if (!sameName) continue;
    if (await exists(record.file)) {
      if (!here) continue;
      throw new ScheduleRefused(
        `${record.workflow} is on already in ${project}, from ${record.file}: give one another meta.name`,
        "usage",
      );
    }
    if (!here) {
      left.push(record);
      continue;
    }
    // Moved within its project.
    before = record;
    if (other.file !== file) await removeRecord(other.file);
  }
  return withRecord(file, async () => {
    const known = (await readRecord(file)) ?? before;
    const record: ScheduleRecord = {
      v: SCHEDULE_FORMAT,
      workflow,
      project,
      file: source,
      path,
      // Its runs are kept by project: ones made elsewhere are that project's.
      names: reconcile(
        known?.project === project ? known.names : withoutRuns(known?.names ?? {}),
        schedules,
        nowOf(context),
      ),
    };
    await writeRecord(file, record);
    await recordProject(context.home, project);
    return { record, left };
  });
}

function withoutRuns(names: ScheduleRecord["names"]): ScheduleRecord["names"] {
  return Object.fromEntries(
    Object.entries(names).map(([name, { run: _, open: __, ...entry }]) => [name, entry]),
  );
}

export async function removeRecord(file: string): Promise<void> {
  await withRecord(file, () => unlink(file));
}
