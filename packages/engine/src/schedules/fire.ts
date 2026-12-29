import { basename } from "node:path";
import { messageOf } from "../errors";
import { exists } from "../files";
import { type AnyWorkflow, loadWorkflowFile } from "../workflow-loader";
import {
  entriesOn,
  entryDue,
  leftOpen,
  reconcile,
  runStarted,
  runStarting,
  type ScheduleEntry,
  type ScheduleRecord,
  sinceOf,
  withEntry,
} from "./record";
import { ScheduleRefused } from "./refused";
import {
  heldBy,
  latestRun,
  launchRun,
  nowOf,
  type OpenRun,
  openRuns,
  refOf,
  type ScheduleContext,
  scheduledId,
  standingOf,
  startScheduled,
} from "./runs";
import { type HeldRecord, readHeld, whenFree } from "./store";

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
  // Added to as each thing is done, so what goes wrong later loses none of it.
  const fired: Fired = { started: [], failed: [], errors: [] };
  await whenFree(file, () =>
    fireHeld(file, context, fired).catch((error) => {
      fired.errors.push(`${basename(file)}: ${messageOf(error)}`);
    }),
  );
  return fired;
}

async function fireHeld(file: string, context: ScheduleContext, fired: Fired): Promise<void> {
  const held = await readHeld(file);
  if (!held) return;
  const { current } = held;
  const workflow = await loadScheduled(current, context.home);
  const names = reconcile(current.names, workflow.schedules ?? {}, nowOf(context));
  await held.save({ ...current, names });
  for (const [name, entry] of entriesOn(held.current)) {
    try {
      await fireSchedule({ held, workflow, name, entry }, context, fired);
    } catch (error) {
      fired.errors.push(`${current.workflow} ${name}: ${messageOf(error)}`);
    }
  }
}

/** Loads a workflow turned on, and holds it to its record. */
async function loadScheduled(record: ScheduleRecord, home: string): Promise<AnyWorkflow> {
  if (!(await exists(record.file)))
    throw new Error(`${record.file}, turned on as ${record.workflow}, is gone`);
  const { workflow } = await loadWorkflowFile(record.file, record.project, home);
  const { name } = workflow.meta;
  if (name !== record.workflow)
    throw new ScheduleRefused(
      `${record.file} is ${name} now, turned on as ${record.workflow}: awf schedule remove ${record.workflow}, then add it again`,
      "file",
    );
  return workflow;
}

type Firing = { held: HeldRecord; workflow: AnyWorkflow; name: string; entry: ScheduleEntry };

async function fireSchedule(firing: Firing, context: ScheduleContext, fired: Fired): Promise<void> {
  const { held, name, entry } = firing;
  const record = held.current;
  const now = nowOf(context);
  const latest = await latestRun(record, entry);
  const failed = latest && (await standingOf(latest, now)).kind === "failed" && refOf(latest);
  if (failed) fired.failed.push(failed);
  const runs = await openRuns(record, entry, now);
  const watched = leftOpen(
    entry,
    runs.map(({ run }) => run.record.id),
  );
  await launchUnstarted(runs, context, fired);
  // Held first: working out a long-missed cron time walks every time since.
  const due = heldBy(runs) ? undefined : entryDue(entry, now);
  if (due === undefined || due > now) return held.save(withEntry(record, name, watched));
  await startDue({ ...firing, entry: watched }, due, context, fired);
  // The new run is the latest now: the one that failed is not told again.
  if (failed) fired.failed = fired.failed.filter((ref) => ref !== failed);
}

async function launchUnstarted(
  runs: readonly OpenRun[],
  context: ScheduleContext,
  fired: Fired,
): Promise<void> {
  for (const { run, standing } of runs) {
    // One with events is the tick's to wake, as every such run is: launched here too, a launch
    // that fails would count twice.
    if (standing.kind !== "unstarted" || run.record.events) continue;
    const error = await launchRun(run, context);
    if (error) fired.errors.push(`${refOf(run)}: ${error}`);
    else fired.started.push(refOf(run));
  }
}

async function startDue(
  { held, workflow, name, entry }: Firing,
  due: number,
  context: ScheduleContext,
  fired: Fired,
): Promise<void> {
  const { project, file, path } = held.current;
  const id = scheduledId(name, due, "tick");
  // Written before the run is made: a tick that dies in between leaves nothing unwatched.
  const starting = runStarting(entry, id);
  await held.save(withEntry(held.current, name, starting));
  const { ref, created, error } = await startScheduled(
    { project, file, path, workflow, name, at: due, since: sinceOf(entry), by: "tick" },
    context,
  );
  if (error) fired.errors.push(`${ref}: ${error}`);
  else if (created) fired.started.push(ref);
  await held.save(withEntry(held.current, name, runStarted(starting, id, due)));
}
