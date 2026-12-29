import type { TickResultJson } from "@agentswf/contract/records";
import type { RunProcess } from "@agentswf/harness";
import { type Out, parsePlace } from "./command-line";
import { exists, realPath } from "./files";
import { ENGINE_VARIABLE, type InstalledEngine } from "./hand-over";
import help from "./help/tick.txt" with { type: "text" };
import {
  chooseEngine,
  ENGINE_VERSION,
  type EngineChoice,
  EngineRefused,
  hasOtherEngine,
} from "./project-engine";
import { listProjects, projectOfRunRoot, projectRunRoot } from "./projects";
import { asksJson, printRefusal } from "./refusals";
import { type Run, readAttempts } from "./runs";
import type { Fired } from "./schedules/fire";
import { fireOnItsEngine } from "./schedules/fire-process";
import type { ScheduleRecord } from "./schedules/record";
import type { ScheduleContext } from "./schedules/runs";
import { type ListedRecord, listRecords } from "./schedules/store";
import { TICK_V, TickReport } from "./tick-report";
import { type ReadWakeable, wakeableReader, wakeRuns } from "./tick-wakes";

export const tickUsage = help.trimEnd();

type Fire = (file: string, record: ScheduleRecord) => Promise<Fired>;

type TickContext = ScheduleContext & {
  /** What the check of a woken run's harnesses and session runs; absent, the commands themselves. */
  run?: RunProcess;
  /** One tick of one workflow turned on; absent, in a process of its own in its project. */
  fire?: Fire;
};

/** A run root to tick, and the project it is of; none for one of the operator's own. */
type Place = { root: string; project?: string };

/** A project whose runs are another engine's to tick. */
type Elsewhere = { root: string; project: string; engine: InstalledEngine };

export async function tickCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  context: TickContext,
): Promise<number> {
  let asked: ReturnType<typeof parse>;
  try {
    asked = parse(argv, shellCwd);
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: TICK_V }, error, "usage", tickUsage);
    return 2;
  }
  const { json, only } = asked;
  const report = new TickReport(out);
  const wakeable = wakeableReader();

  const places = only ? [only] : await placesToTick(context.home, wakeable, report);
  const { here, elsewhere } = await byEngine(places, wakeable, report);
  for (const each of elsewhere) await tickElsewhere(each, context.environment, report);
  await wakeRuns(here, wakeable, context, report);

  // After the wakes, so a run started now is not also woken by this tick.
  const listed = await readableRecords(context.home, report);
  const tickedElsewhere = new Set(elsewhere.map(({ project }) => realPath(project)));
  // A record's project is its real path, which `--cwd` may reach by a link.
  const project = only?.project === undefined ? undefined : realPath(only.project);
  await fireAll(
    listed.filter(
      ({ record }) => (!only || record.project === project) && !tickedElsewhere.has(record.project),
    ),
    context.fire ?? ((file, record) => fireOnItsEngine(file, record, context)),
    report,
  );
  return report.print(json);
}

/** `only`: the one run root to tick; absent for `--all`. */
function parse(argv: readonly string[], shellCwd: string): { json: boolean; only?: Place } {
  const { place, json, rest } = parsePlace(argv, shellCwd);
  const unknown = rest.find((word) => word !== "--all");
  if (unknown !== undefined) throw new Error(`tick takes no ${unknown}`);
  if (!rest.includes("--all")) {
    const project = projectOfRunRoot(place.runRoot);
    return { json, only: { root: place.runRoot, ...(project === undefined ? {} : { project }) } };
  }
  if (place.repeat.length > 0)
    throw new Error("--all wakes every project's runs; it takes no --cwd or --run-root");
  return { json };
}

/** The registered projects a tick may have something to wake in. */
async function placesToTick(
  home: string,
  wakeable: ReadWakeable,
  report: TickReport,
): Promise<Place[]> {
  const places: Place[] = [];
  for (const project of await listProjects(home)) {
    if (!(await exists(project))) {
      report.problem(`${project}, in ~/.awf/projects, is gone; its runs are not woken`);
      continue;
    }
    // A project a plain run registered (ADR 0016) has nothing for a tick to wake; one on another
    // engine is that engine's to judge, whose records this one may not read.
    const root = projectRunRoot(project);
    const { runs, unreadable } = await wakeable(root);
    if (runs.length > 0 || unreadable.length > 0 || hasOtherEngine(project))
      places.push({ root, project });
  }
  return places;
}

/**
 * Whose each place is to tick: a project's runs are its own engine's (ADR 0015), this one or
 * another; a run root of the operator's own is this one's.
 */
async function byEngine(
  places: readonly Place[],
  wakeable: ReadWakeable,
  report: TickReport,
): Promise<{ here: string[]; elsewhere: Elsewhere[] }> {
  const here: string[] = [];
  const elsewhere: Elsewhere[] = [];
  for (const { root, project } of places) {
    if (project === undefined) {
      here.push(root);
      continue;
    }
    let choice: EngineChoice;
    try {
      choice = chooseEngine(project, await runFiles((await wakeable(root)).runs));
    } catch (error) {
      if (!(error instanceof EngineRefused)) throw error;
      report.problem(`${error.message}; its runs are not woken`);
      continue;
    }
    if (choice.use === "this") here.push(root);
    else if (choice.use === "other") elsewhere.push({ root, project, engine: choice.engine });
    else
      report.problem(
        `${
          choice.use === "not-installed"
            ? `${project} declares agentswf in ${choice.manifest} and has none installed`
            : `${project}'s agentswf is ${choice.version} and its engine ${ENGINE_VERSION}`
        }, so its runs are not woken: run bun install there`,
      );
  }
  return { here, elsewhere };
}

/** The files those runs last ran, by which a project with no engine finds one. */
async function runFiles(runs: readonly Run[]): Promise<string[]> {
  const files: string[] = [];
  for (const run of runs) {
    const file = (await readAttempts(run).catch(() => [])).at(-1)?.file ?? run.record.file;
    if (file !== undefined) files.push(file);
  }
  return files;
}

/**
 * `awf tick` of one project's runs on its own engine, as the hand-over runs it: in the project,
 * with `AWF_ENGINE` naming it, so it never hands over by its directory.
 */
async function tickElsewhere(
  { project, root, engine }: Elsewhere,
  environment: ScheduleContext["environment"],
  report: TickReport,
): Promise<void> {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", engine.bin, "tick", "--run-root", root, "--json"],
    cwd: project,
    env: { ...environment, [ENGINE_VARIABLE]: engine.dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  report.child(stderr, code);
  try {
    const result = JSON.parse(stdout) as Partial<TickResultJson>;
    if (!Array.isArray(result.woke)) throw new Error("no woke");
    report.add(result);
  } catch {
    report.problem(
      `${project}'s agentswf ${engine.version} did not say what it woke (exit ${code})`,
    );
  }
}

async function readableRecords(home: string, report: TickReport): Promise<ListedRecord[]> {
  const readable: ListedRecord[] = [];
  for (const each of await listRecords(home)) {
    if ("record" in each) readable.push(each);
    else report.problem(`${each.file}: ${each.error}`);
  }
  return readable;
}

const FIRES_AT_ONCE = 4;

/** A few at a time: each is a process of its own, and one stuck holds up only its own batch. */
async function fireAll(
  records: readonly ListedRecord[],
  fire: Fire,
  report: TickReport,
): Promise<void> {
  for (let from = 0; from < records.length; from += FIRES_AT_ONCE) {
    const batch = records.slice(from, from + FIRES_AT_ONCE);
    for (const fired of await Promise.all(batch.map(({ file, record }) => fire(file, record)))) {
      report.add({
        woke: fired.started.map((ref) => ({ ref, did: "started", why: "schedule" })),
        failed: fired.failed,
      });
      for (const error of fired.errors) report.problem(error);
    }
  }
}
