// The runs schedules start: how one is named, made and launched, and how it stands after.
import { join } from "node:path";
import { isEventWorkflow } from "@agentswf/contract/workflow";
import { exists } from "../files";
import { projectRunRoot, recordProject } from "../projects";
import { runLockFile, withRunLock } from "../run-lock";
import { runStanding } from "../run-state";
import { createRun, openRun, type Run, RunTaken, readAttempts } from "../runs";
import { type Launch, wake } from "../wake";
import type { AnyWorkflow } from "../workflow-loader";
import type { ScheduleEntry, ScheduleRecord } from "./record";

export type ScheduleContext = {
  home: string;
  environment: Readonly<Record<string, string | undefined>>;
  launch?: Launch;
  now?: () => number;
};

export const nowOf = (context: ScheduleContext) => context.now?.() ?? Date.now();

export const refOf = (run: Run) => `${run.record.workflow}/${run.record.id}`;

/** Why a run a schedule started is still in the way of the next. */
type Held = "running" | "retrying" | "stuck";

/** A scheduled run as the next start and a tick see it. */
type Standing =
  | { kind: "unstarted" }
  | { kind: "held"; why: Held }
  | { kind: "parked" }
  /** A run without `events` that didn't complete, which nothing retries. */
  | { kind: "failed" }
  | { kind: "done" };

export type OpenRun = { run: Run; standing: Standing };

export async function standingOf(run: Run, now: number): Promise<Standing> {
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
async function runOf(record: ScheduleRecord, id: string): Promise<Run | undefined> {
  const root = projectRunRoot(record.project);
  if (!(await exists(join(root, record.workflow, id, "run.json")))) return undefined;
  return openRun(root, record.workflow, id);
}

/** The last run a tick started for `entry`. */
export async function latestRun(
  record: ScheduleRecord,
  entry: ScheduleEntry,
): Promise<Run | undefined> {
  return entry.run === undefined ? undefined : runOf(record, entry.run);
}

/** The runs of `entry` still to finish, with how each stands; the finished are dropped. */
export async function openRuns(
  record: ScheduleRecord,
  entry: ScheduleEntry,
  now: number,
): Promise<OpenRun[]> {
  const found: OpenRun[] = [];
  for (const id of entry.open ?? []) {
    const run = await runOf(record, id);
    if (!run) continue;
    const standing = await standingOf(run, now);
    if (standing.kind !== "done" && standing.kind !== "failed") found.push({ run, standing });
  }
  return found;
}

/** Why the next start waits on one of `runs`, if it does. */
export function heldBy(runs: readonly OpenRun[]): Held | undefined {
  for (const { standing } of runs) {
    if (standing.kind === "held") return standing.why;
    if (standing.kind === "unstarted") return "running";
  }
  return undefined;
}

type StartedBy = "tick" | "hand";

/**
 * A scheduled run's id: the schedule's name and the UTC minute it is for, so two ticks name one
 * run. One started by hand has the seconds too, and never takes a timed one's place.
 */
export function scheduledId(name: string, at: number, by: StartedBy): string {
  const digits = new Date(at).toISOString().replace(/[-:]/g, "");
  return `${name}.${digits.slice(0, 8)}-${digits.slice(9, by === "hand" ? 15 : 13)}z`;
}

/** Makes the run a schedule starts and launches it, detached; one made already is only launched. */
export async function startScheduled(
  start: Pick<ScheduleRecord, "project" | "file" | "path"> & {
    workflow: AnyWorkflow;
    name: string;
    at: number;
    since: string;
    by: StartedBy;
  },
  context: ScheduleContext,
): Promise<{ ref: string; created: boolean; error?: string }> {
  const { project, workflow, name, at, since, by } = start;
  const id = scheduledId(name, at, by);
  const root = projectRunRoot(project);
  let run: Run;
  let created = true;
  try {
    run = await createRun(
      root,
      {
        id,
        workflow: workflow.meta.name,
        argv: [],
        cwd: project,
        sandbox: null,
        env: { PATH: start.path },
        file: start.file,
        scheduled: { name, at: new Date(at).toISOString(), since, by },
        ...(isEventWorkflow(workflow) ? { events: true as const } : {}),
      },
      new Date(nowOf(context)),
    );
  } catch (error) {
    if (!(error instanceof RunTaken)) throw error;
    run = await openRun(root, workflow.meta.name, id);
    created = false;
  }
  await recordProject(context.home, project);
  const error = await launchRun(run, context);
  return { ref: refOf(run), created, ...(error ? { error } : {}) };
}

/** Starts a run that has no attempt yet; what went wrong when it couldn't. */
export async function launchRun(run: Run, context: ScheduleContext): Promise<string | undefined> {
  return withRunLock(runLockFile(run.root, run.record.workflow, run.record.id), async () => {
    if ((await readAttempts(run)).length > 0) return undefined;
    const woken = await wake(run, { ...context, nudgeLive: false });
    if (woken.why === "launch-failed") return woken.error ?? "launch failed";
    return woken.why === "stuck" ? "its launch failed three times" : undefined;
  });
}
