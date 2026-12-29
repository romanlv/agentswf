// A tick's wakes: which runs with `events` it may wake, and what waking them came to.
import type { RunProcess } from "@agentswf/harness";
import { messageOf } from "./errors";
import { runLockFile, withRunLock } from "./run-lock";
import { listRunEntries } from "./run-state";
import { claimedOf, type Run, RunUnreadable, readAttemptFiles } from "./runs";
import type { TickReport } from "./tick-report";
import { type WakeContext, wake } from "./wake";
import { NotReady, readiness } from "./wake-readiness";

/** A run root's runs with `events` that haven't returned, and the refs of those it can't read. */
type Wakeable = { runs: Run[]; unreadable: string[] };

export type ReadWakeable = (root: string) => Promise<Wakeable>;

/** Reads each run root once, whoever asks. */
export function wakeableReader(): ReadWakeable {
  const read = new Map<string, Promise<Wakeable>>();
  return (root) => {
    const reading = read.get(root) ?? readWakeable(root);
    read.set(root, reading);
    return reading;
  };
}

/** How many runs' attempts are read at once. */
const READS_AT_ONCE = 64;

/**
 * A returned run stays so, but for an operator's `--continue`, so a tick neither locks nor wakes
 * it: finished runs build up, and a lock is written to disk.
 */
async function readWakeable(root: string): Promise<Wakeable> {
  const unreadable: string[] = [];
  const events: Run[] = [];
  for (const run of await listRunEntries(root)) {
    // One with events is one a tick would have woken: it is named, not an error.
    if (run instanceof RunUnreadable) {
      if (run.events) unreadable.push(run.ref);
    } else if (run.record.events) events.push(run);
  }
  const runs: Run[] = [];
  for (let from = 0; from < events.length; from += READS_AT_ONCE) {
    const batch = events.slice(from, from + READS_AT_ONCE);
    const done = await Promise.all(batch.map(returned));
    runs.push(...batch.filter((_, each) => !done[each]));
  }
  return { runs, unreadable };
}

/** Whether the run's last attempt returned; one whose attempts can't be read is left to `wake`. */
async function returned(run: Run): Promise<boolean> {
  const files = await readAttemptFiles(run).catch(() => []);
  return claimedOf(files).at(-1)?.outcome === "completed";
}

/** Wakes the runs of `roots` that something is due for, each checked first against this machine. */
export async function wakeRuns(
  roots: readonly string[],
  wakeable: ReadWakeable,
  context: Pick<WakeContext, "home" | "environment" | "launch" | "now"> & { run?: RunProcess },
  report: TickReport,
): Promise<void> {
  const waking = {
    ...context,
    nudgeLive: false,
    ready: readiness(context.environment, context.run),
  };
  for (const root of roots) {
    const { runs, unreadable } = await wakeable(root);
    report.add({ unreadable });
    for (const run of runs) await wakeRun(run, waking, report);
  }
}

async function wakeRun(run: Run, context: WakeContext, report: TickReport): Promise<void> {
  const { workflow, id } = run.record;
  const ref = `${workflow}/${id}`;
  try {
    const { did, why, cause, error } = await withRunLock(runLockFile(run.root, workflow, id), () =>
      wake(run, context),
    );
    if (why === "launch-failed") report.problem(`${ref}: ${error ?? "launch failed"}`);
    if (why === "stuck") report.add({ stuck: [ref] });
    if ((did === "started" || did === "continued") && cause)
      report.add({ woke: [{ ref, did, why: cause }] });
  } catch (error) {
    if (error instanceof NotReady) report.add({ notReady: [{ ref, checks: error.checks }] });
    else report.problem(`${ref}: ${messageOf(error)}`);
  }
}
