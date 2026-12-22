import { resolve } from "node:path";
import type {
  ScheduleAddJson,
  ScheduleJson,
  ScheduleListJson,
  ScheduleRemoveJson,
  ScheduleRunJson,
} from "@agentswf/contract/records";
import type { Out } from "./command-line";
import { parsePlace, shellLine } from "./command-line";
import { messageOf } from "./errors";
import { realPath } from "./files";
import help from "./help/schedule.txt" with { type: "text" };
import { projectOf } from "./projects";
import { asksJson, printRefusal } from "./refusals";
import { shownState } from "./run-commands";
import { scheduleText } from "./run-policy/schedule-times";
import { prepareArgs } from "./run-prepare";
import { runStatus } from "./run-state";
import { firedLine } from "./schedule-fire";
import {
  addRecord,
  entriesOn,
  entryDue,
  fireRecord,
  heldBy,
  listRecords,
  nowOf,
  openRuns,
  readRecord,
  recordFile,
  removeRecord,
  runOf,
  type ScheduleContext,
  type ScheduleRecord,
  ScheduleRefused,
  startScheduled,
} from "./schedules";
import { CLI } from "./wake";
import { type LoadedWorkflow, loadWorkflowFile } from "./workflow-loader";

/** Each `awf schedule --json` document's `"v"`, which its refusals carry too. */
export const SCHEDULE_V = 1 satisfies ScheduleListJson["v"];

export const scheduleUsage = help.trimEnd();

export async function scheduleCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  context: ScheduleContext,
): Promise<number> {
  let parsed: ReturnType<typeof parsePlace>;
  let words: string[];
  let all: boolean;
  try {
    parsed = parsePlace(argv, shellCwd);
    all = parsed.rest.includes("--all");
    words = parsed.rest.filter((word) => word !== "--all");
    const option = words.find((word) => word.startsWith("-"));
    if (option !== undefined) throw new Error(`schedule takes no ${option}`);
    if (parsed.place.repeat.includes("--run-root")) throw new Error("schedule takes no --run-root");
    arity(words, all, parsed.place.repeat.length > 0);
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: SCHEDULE_V }, error, "usage", scheduleUsage);
    return 2;
  }
  const { json, place } = parsed;
  // The project `--cwd`, or this directory, is: what the other commands read runs of.
  const cwd = realPath(resolve(place.runRoot, "..", ".."));
  const print = (document: object, text: readonly string[]) => {
    if (json) out.stdout(JSON.stringify(document));
    else for (const line of text) out.stdout(line);
  };
  const [verb, ...rest] = words;
  try {
    if (verb === "fire") {
      // A tick's own child.
      out.stdout(firedLine(await fireRecord(rest[0]!, context)));
      return 0;
    }
    if (verb === "add") return await add(rest[0]!, shellCwd, context, print);
    if (verb === "run") return await runNow(rest[0]!, rest[1]!, shellCwd, context, print);
    const placed = place.repeat.length > 0;
    if (verb === "remove") return await remove(rest[0]!, cwd, placed, context, print);
    return await list(all ? undefined : cwd, context, print, out);
  } catch (error) {
    printRefusal(out, { json, v: SCHEDULE_V }, error, "internal-error");
    return 1;
  }
}

function arity(words: readonly string[], all: boolean, placed: boolean): void {
  const [verb, ...rest] = words;
  const takes: Record<string, [count: number, what: string]> = {
    add: [1, "add takes the workflow's file"],
    run: [2, "run takes the workflow's file and a schedule's name"],
    remove: [1, "remove takes the workflow's name"],
    fire: [1, "fire takes a record"],
  };
  if (verb === undefined) return;
  const known = takes[verb];
  if (!known) throw new Error(`schedule has no ${verb}: add, run and remove`);
  if (rest.length !== known[0]) throw new Error(known[1]);
  if (all) throw new Error("--all goes with the list alone");
  if (placed && verb !== "remove") throw new Error("--cwd goes with the list and remove");
}

type Print = (document: object, text: readonly string[]) => void;

async function add(
  given: string,
  shellCwd: string,
  context: ScheduleContext,
  print: Print,
): Promise<number> {
  const loaded = await loadWorkflowFile(given, shellCwd, context.home);
  const { workflow, file } = loaded;
  const { name } = workflow.meta;
  if (Object.keys(workflow.schedules ?? {}).length === 0)
    throw new ScheduleRefused(`${name} declares no schedules`, "file");
  const project = await projectFor(file, context.home);
  requireNoArguments(loaded, project);
  const { record, left } = await addRecord(loaded, project, context);
  const schedules = await describe(record, context);
  const tick = [process.execPath, Bun.which("awf") ?? CLI, "tick", "--all"];
  print({ v: SCHEDULE_V, workflow: name, project, schedules } satisfies ScheduleAddJson, [
    `${name} is on, in ${project}`,
    ...schedules.map((each) => line(each, context)),
    "",
    "Something has to run awf tick --all for these; how often is how late a run can be. With cron:",
    `  * * * * * ${shellLine(tick)}`,
    ...left.flatMap((old) => [
      "",
      `${name} is on in ${old.project} too, from a file that is gone; if this is it, moved:`,
      `  ${shellLine(["awf", "schedule", "remove", name, "--cwd", old.project])}`,
    ]),
  ]);
  return 0;
}

async function runNow(
  given: string,
  name: string,
  shellCwd: string,
  context: ScheduleContext,
  print: Print,
): Promise<number> {
  const loaded = await loadWorkflowFile(given, shellCwd, context.home);
  const { workflow, file } = loaded;
  if (!workflow.schedules?.[name]) {
    const names = Object.keys(workflow.schedules ?? {});
    throw new ScheduleRefused(
      `${workflow.meta.name} has no schedule ${name}${names.length ? `; it has ${names.join(", ")}` : ""}`,
      "usage",
    );
  }
  const project = await projectFor(file, context.home);
  requireNoArguments(loaded, project);
  const record = await readRecord(recordFile(context.home, project, workflow.meta.name));
  const path = record?.path ?? context.environment.PATH;
  if (!path) throw new ScheduleRefused("PATH is empty: the run would find no agent", "usage");
  const now = nowOf(context);
  const started = await startScheduled(
    {
      project,
      file,
      path,
      loaded,
      name,
      at: now,
      since: record?.names[name]?.last ?? record?.names[name]?.first ?? new Date(now).toISOString(),
      by: "hand",
    },
    context,
  );
  if (started.error) throw new ScheduleRefused(`${started.ref}: ${started.error}`, "not-started");
  print({ v: SCHEDULE_V, ref: started.ref } satisfies ScheduleRunJson, [`started ${started.ref}`]);
  return 0;
}

async function remove(
  workflow: string,
  cwd: string,
  placed: boolean,
  context: ScheduleContext,
  print: Print,
): Promise<number> {
  const named = (await listRecords(context.home)).flatMap((each) =>
    "record" in each && each.record.workflow === workflow ? [each] : [],
  );
  const here = named.filter(({ record }) => record.project === cwd);
  // `--cwd` names a project, so another's is never taken for it.
  const found = here.length > 0 || placed ? here : named;
  if (found.length === 0)
    throw new ScheduleRefused(`${workflow} is not on${placed ? ` in ${cwd}` : ""}`, "usage");
  if (found.length > 1)
    throw new ScheduleRefused(
      `${workflow} is on in ${found.map(({ record }) => record.project).join(" and ")}; --cwd names one`,
      "ambiguous",
    );
  const [{ file, record }] = found as [(typeof found)[number]];
  await removeRecord(file);
  print({ v: SCHEDULE_V, workflow, project: record.project } satisfies ScheduleRemoveJson, [
    `${workflow} is off, in ${record.project}`,
  ]);
  return 0;
}

async function list(
  project: string | undefined,
  context: ScheduleContext,
  print: Print,
  out: Out,
): Promise<number> {
  const schedules: ScheduleJson[] = [];
  const unreadable: string[] = [];
  const text: string[] = [];
  for (const each of await listRecords(context.home)) {
    if (!("record" in each)) {
      unreadable.push(each.file);
      out.stderr(`awf: ${each.file}: ${each.error}`);
      continue;
    }
    if (project !== undefined && each.record.project !== project) continue;
    const described = await describe(each.record, context);
    schedules.push(...described);
    text.push(`${each.record.workflow}  ${each.record.project}`);
    text.push(...described.map((one) => line(one, context)));
  }
  print(
    {
      v: SCHEDULE_V,
      schedules,
      ...(unreadable.length ? { unreadable } : {}),
    } satisfies ScheduleListJson,
    text.length > 0 || project === undefined
      ? text
      : [`nothing is on in ${project}; awf schedule --all lists every project`],
  );
  return unreadable.length > 0 ? 1 : 0;
}

/** Each schedule of a record as the last tick, or `add`, read it. */
async function describe(record: ScheduleRecord, context: ScheduleContext): Promise<ScheduleJson[]> {
  const now = nowOf(context);
  const described: ScheduleJson[] = [];
  for (const [name, entry] of entriesOn(record)) {
    const last = entry.run === undefined ? undefined : await runOf(record, entry.run);
    // A copy: listing writes nothing.
    const runs = await openRuns(record, { ...entry }, now);
    const parked = runs.filter(({ standing }) => standing.kind === "parked").length;
    const held = heldBy(runs);
    described.push({
      workflow: record.workflow,
      project: record.project,
      name,
      timetable: entry.timetable,
      next: new Date(entryDue(entry, now)).toISOString(),
      ...(last
        ? {
            last: {
              ref: `${record.workflow}/${last.record.id}`,
              state: shownState(await runStatus(last, undefined, now)),
            },
          }
        : {}),
      ...(held ? { held } : {}),
      ...(parked ? { parked } : {}),
    });
  }
  return described;
}

/** `  team-morning  0 9 * * MON-FRI  next 2026-12-21 09:00`, the time in this machine's clock. */
function line(each: ScheduleJson, context: ScheduleContext): string {
  const due = Date.parse(each.next) <= nowOf(context);
  const next = due ? "due now" : `next ${new Date(each.next).toLocaleString("sv-SE").slice(0, 16)}`;
  const held = each.held ? `  held: the last is ${each.held}` : "";
  const last = each.last ? `  last ${each.last.ref} ${each.last.state}` : "";
  const parked = each.parked ? `  ${each.parked} parked` : "";
  return `  ${each.name}  ${scheduleText(each.timetable)}  ${next}${held}${last}${parked}`;
}

async function projectFor(file: string, home: string): Promise<string> {
  return projectOf(file, home).catch((error: unknown) => {
    throw new ScheduleRefused(messageOf(error), "project");
  });
}

/** A scheduled run has no argv, as a run an event starts has none. */
function requireNoArguments(loaded: LoadedWorkflow, project: string): void {
  try {
    prepareArgs(loaded.workflow, [], project);
  } catch (error) {
    throw new ScheduleRefused(
      `${loaded.workflow.meta.name}: a scheduled run has no arguments, which its prepare refuses: ${messageOf(error)}`,
      "prepare",
    );
  }
}
