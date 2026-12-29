import { resolve } from "node:path";
import type {
  ScheduleAddJson,
  ScheduleJson,
  ScheduleListJson,
  ScheduleRemoveJson,
  ScheduleRunJson,
} from "@agentswf/contract/records";
import { type Out, parsePlace, shellLine } from "./command-line";
import { messageOf } from "./errors";
import { realPath } from "./files";
import help from "./help/schedule.txt" with { type: "text" };
import { projectOf } from "./projects";
import { asksJson, printRefusal } from "./refusals";
import { prepareArgs } from "./run-prepare";
import { fireRecord } from "./schedules/fire";
import { firedLine } from "./schedules/fire-process";
import { sinceOf } from "./schedules/record";
import { ScheduleRefused } from "./schedules/refused";
import { nowOf, type ScheduleContext, startScheduled } from "./schedules/runs";
import { scheduleLine, shownSchedules } from "./schedules/shown";
import {
  type ListedRecord,
  listRecords,
  readRecord,
  recordFile,
  removeRecord,
} from "./schedules/store";
import { turnOn } from "./schedules/turn-on";
import { CLI } from "./wake";
import { type LoadedWorkflow, loadWorkflowFile } from "./workflow-loader";

/** Each `awf schedule --json` document's `"v"`, which its refusals carry too. */
export const SCHEDULE_V = 1 satisfies ScheduleListJson["v"];

export const scheduleUsage = help.trimEnd();

type Asked =
  /** `project`: the one whose schedules are listed; absent, every project's. */
  | { verb: "list"; project?: string }
  | { verb: "add"; file: string }
  | { verb: "run"; file: string; schedule: string }
  /** `placed`: `--cwd` named the project, so another's is never taken for it. */
  | { verb: "remove"; workflow: string; project: string; placed: boolean }
  /** A tick's own child. */
  | { verb: "fire"; record: string };

/** What a verb prints: the document with `--json`, else the lines. */
type Answer = { document: object; lines: readonly string[]; code?: number };

export async function scheduleCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  context: ScheduleContext,
): Promise<number> {
  let asked: Asked;
  let json: boolean;
  try {
    ({ asked, json } = parse(argv, shellCwd));
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: SCHEDULE_V }, error, "usage", scheduleUsage);
    return 2;
  }
  try {
    if (asked.verb === "fire") {
      out.stdout(firedLine(await fireRecord(asked.record, context)));
      return 0;
    }
    const { document, lines, code = 0 } = await answer(asked, shellCwd, out, context);
    if (json) out.stdout(JSON.stringify(document));
    else for (const line of lines) out.stdout(line);
    return code;
  } catch (error) {
    printRefusal(out, { json, v: SCHEDULE_V }, error, "internal-error");
    return 1;
  }
}

function answer(
  asked: Exclude<Asked, { verb: "fire" }>,
  shellCwd: string,
  out: Out,
  context: ScheduleContext,
): Promise<Answer> {
  if (asked.verb === "add") return add(asked.file, shellCwd, context);
  if (asked.verb === "run") return runNow(asked.file, asked.schedule, shellCwd, context);
  if (asked.verb === "remove") return remove(asked, context);
  return list(asked.project, out, context);
}

function parse(argv: readonly string[], shellCwd: string): { asked: Asked; json: boolean } {
  const { place, json, rest } = parsePlace(argv, shellCwd);
  const all = rest.includes("--all");
  const words = rest.filter((word) => word !== "--all");
  const option = words.find((word) => word.startsWith("-"));
  if (option !== undefined) throw new Error(`schedule takes no ${option}`);
  if (place.repeat.includes("--run-root")) throw new Error("schedule takes no --run-root");
  // The project `--cwd`, or this directory, is: what the other commands read runs of.
  const project = realPath(resolve(place.runRoot, "..", ".."));
  const placed = place.repeat.length > 0;
  const asked = parseVerb(words, project, placed);
  if (asked.verb === "list") return { asked: all ? { verb: "list" } : asked, json };
  if (all) throw new Error("--all goes with the list alone");
  if (placed && asked.verb !== "remove") throw new Error("--cwd goes with the list and remove");
  return { asked, json };
}

function parseVerb(words: readonly string[], project: string, placed: boolean): Asked {
  const [verb, first, second, ...more] = words;
  const one = (what: string): string => {
    if (first === undefined || second !== undefined) throw new Error(what);
    return first;
  };
  switch (verb) {
    case undefined:
      return { verb: "list", project };
    case "add":
      return { verb, file: one("add takes the workflow's file") };
    case "remove":
      return { verb, workflow: one("remove takes the workflow's name"), project, placed };
    case "fire":
      return { verb, record: one("fire takes a record") };
    case "run":
      if (first === undefined || second === undefined || more.length > 0)
        throw new Error("run takes the workflow's file and a schedule's name");
      return { verb, file: first, schedule: second };
    default:
      throw new Error(`schedule has no ${verb}: add, run and remove`);
  }
}

async function add(given: string, shellCwd: string, context: ScheduleContext): Promise<Answer> {
  const loaded = await loadWorkflowFile(given, shellCwd, context.home);
  const { name } = loaded.workflow.meta;
  if (Object.keys(loaded.workflow.schedules ?? {}).length === 0)
    throw new ScheduleRefused(`${name} declares no schedules`, "file");
  const project = await projectToStartIn(loaded, context.home);
  const { record, left } = await turnOn(loaded, project, context);
  const schedules = await shownSchedules(record, context);
  const tick = [process.execPath, Bun.which("awf") ?? CLI, "tick", "--all"];
  return {
    document: { v: SCHEDULE_V, workflow: name, project, schedules } satisfies ScheduleAddJson,
    lines: [
      `${name} is on, in ${project}`,
      ...schedules.map((each) => scheduleLine(each, context)),
      "",
      "Something has to run awf tick --all for these; how often is how late a run can be. With cron:",
      `  * * * * * ${shellLine(tick)}`,
      ...left.flatMap((old) => [
        "",
        `${name} is on in ${old.project} too, from a file that is gone; if this is it, moved:`,
        `  ${shellLine(["awf", "schedule", "remove", name, "--cwd", old.project])}`,
      ]),
    ],
  };
}

async function runNow(
  given: string,
  name: string,
  shellCwd: string,
  context: ScheduleContext,
): Promise<Answer> {
  const loaded = await loadWorkflowFile(given, shellCwd, context.home);
  const { workflow, file } = loaded;
  if (!workflow.schedules?.[name]) {
    const names = Object.keys(workflow.schedules ?? {});
    throw new ScheduleRefused(
      `${workflow.meta.name} has no schedule ${name}${names.length ? `; it has ${names.join(", ")}` : ""}`,
      "usage",
    );
  }
  const project = await projectToStartIn(loaded, context.home);
  const record = await readRecord(recordFile(context.home, project, workflow.meta.name));
  const path = record?.path ?? context.environment.PATH;
  if (!path) throw new ScheduleRefused("PATH is empty: the run would find no agent", "usage");
  const at = nowOf(context);
  const entry = record?.names[name];
  const since = entry ? sinceOf(entry) : new Date(at).toISOString();
  const { ref, error } = await startScheduled(
    { project, file, path, workflow, name, at, since, by: "hand" },
    context,
  );
  if (error) throw new ScheduleRefused(`${ref}: ${error}`, "not-started");
  return {
    document: { v: SCHEDULE_V, ref } satisfies ScheduleRunJson,
    lines: [`started ${ref}`],
  };
}

async function remove(
  { workflow, project, placed }: Extract<Asked, { verb: "remove" }>,
  context: ScheduleContext,
): Promise<Answer> {
  const named = (await listRecords(context.home)).filter(
    (each) => "record" in each && each.record.workflow === workflow,
  ) as ListedRecord[];
  const here = named.filter(({ record }) => record.project === project);
  const found = here.length > 0 || placed ? here : named;
  const [only, ...more] = found;
  if (!only)
    throw new ScheduleRefused(`${workflow} is not on${placed ? ` in ${project}` : ""}`, "usage");
  if (more.length > 0)
    throw new ScheduleRefused(
      `${workflow} is on in ${found.map(({ record }) => record.project).join(" and ")}; --cwd names one`,
      "ambiguous",
    );
  await removeRecord(only.file);
  const from = only.record.project;
  return {
    document: { v: SCHEDULE_V, workflow, project: from } satisfies ScheduleRemoveJson,
    lines: [`${workflow} is off, in ${from}`],
  };
}

async function list(
  project: string | undefined,
  out: Out,
  context: ScheduleContext,
): Promise<Answer> {
  const schedules: ScheduleJson[] = [];
  const unreadable: string[] = [];
  const lines: string[] = [];
  for (const each of await listRecords(context.home)) {
    if (!("record" in each)) {
      unreadable.push(each.file);
      out.stderr(`awf: ${each.file}: ${each.error}`);
      continue;
    }
    const { record } = each;
    if (project !== undefined && record.project !== project) continue;
    const shown = await shownSchedules(record, context);
    schedules.push(...shown);
    lines.push(`${record.workflow}  ${record.project}`);
    lines.push(...shown.map((one) => scheduleLine(one, context)));
  }
  if (lines.length === 0 && project !== undefined)
    lines.push(`nothing is on in ${project}; awf schedule --all lists every project`);
  return {
    document: {
      v: SCHEDULE_V,
      schedules,
      ...(unreadable.length ? { unreadable } : {}),
    } satisfies ScheduleListJson,
    lines,
    code: unreadable.length > 0 ? 1 : 0,
  };
}

/** The project a workflow's scheduled runs are in, once it is known to start with no arguments. */
async function projectToStartIn({ workflow, file }: LoadedWorkflow, home: string): Promise<string> {
  const project = await projectOf(file, home).catch((error: unknown) => {
    throw new ScheduleRefused(messageOf(error), "project");
  });
  try {
    prepareArgs(workflow, [], project);
  } catch (error) {
    throw new ScheduleRefused(
      `${workflow.meta.name}: a scheduled run has no arguments, which its prepare refuses: ${messageOf(error)}`,
      "prepare",
    );
  }
  return project;
}
