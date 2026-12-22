import { resolve } from "node:path";
import type { HostCheckJson, TickResultJson } from "@agentswf/contract/records";
import type { Harness, RunProcess } from "@agentswf/harness";
import { type Out, parsePlace } from "./command-line";
import { messageOf } from "./errors";
import { exists, realPath } from "./files";
import { ENGINE_VARIABLE, type InstalledEngine } from "./hand-over";
import help from "./help/tick.txt" with { type: "text" };
import {
  checkHarness,
  checkMeteredKey,
  checkName,
  checkSession,
  recordedNeeds,
} from "./host-readiness";
import { wokenLoginNote } from "./login-environment";
import { inEnvironment } from "./operator-runtime";
import {
  chooseEngine,
  ENGINE_VERSION,
  type EngineChoice,
  EngineRefused,
  engineOf,
} from "./project-engine";
import { listProjects, projectOfRunRoot, projectRunRoot } from "./projects";
import { asksJson, printRefusal } from "./refusals";
import { runLockFile, withRunLock } from "./run-lock";
import { listRunEntries, STUCK_AFTER } from "./run-state";
import {
  claimedOf,
  type Run,
  RunUnreadable,
  readAttemptFiles,
  readAttempts,
  readEvents,
} from "./runs";
import { fireOnItsEngine } from "./schedule-fire";
import { type Fired, type Listed, listRecords, type ScheduleRecord } from "./schedules";
import { type Launch, wake, wakerLogins, wokenEnvironment } from "./wake";

/** `awf tick --json`'s `"v"`, which its refusals carry too. */
export const TICK_V = 1 satisfies TickResultJson["v"];

const FIRES_AT_ONCE = 4;

export const tickUsage = help.trimEnd();

export async function tickCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  context: {
    home: string;
    environment: Readonly<Record<string, string | undefined>>;
    launch?: Launch;
    now?: () => number;
    /** What the check of a woken run's harnesses and session runs; absent, the commands themselves. */
    run?: RunProcess;
    /** One tick of one workflow turned on; absent, in a process of its own in its project. */
    fire?: (file: string, record: ScheduleRecord) => Promise<Fired>;
  },
): Promise<number> {
  let parsed: ReturnType<typeof parsePlace>;
  try {
    parsed = parsePlace(argv, shellCwd);
    const unknown = parsed.rest.find((word) => word !== "--all");
    if (unknown !== undefined) throw new Error(`tick takes no ${unknown}`);
    if (parsed.rest.includes("--all") && parsed.place.repeat.length > 0)
      throw new Error("--all wakes every project's runs; it takes no --cwd or --run-root");
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: TICK_V }, error, "usage", tickUsage);
    return 2;
  }
  const { place, json } = parsed;
  const woke: TickResultJson["woke"] = [];
  const unreadable: string[] = [];
  const stuck: string[] = [];
  const notReady: NonNullable<TickResultJson["notReady"]> = [];
  const ready = readiness(context.environment, context.run);
  const failedRuns: string[] = [];
  let failed = false;
  const roots: string[] = [];
  const tickedElsewhere = new Set<string>();
  /** Each run root's runs with `events` that a tick may yet wake, and those it can't read, once. */
  const read = new Map<string, ReturnType<typeof wakeable>>();
  const wakeableUnder = (root: string) => {
    const known = read.get(root) ?? wakeable(root);
    read.set(root, known);
    return known;
  };
  /** Each project's runs on its own engine (ADR 0015): this one, or its own in a child. */
  const onItsEngine = async (project: string, root: string) => {
    let choice: EngineChoice;
    try {
      choice = chooseEngine(project, await runFiles((await wakeableUnder(root)).runs));
    } catch (error) {
      if (!(error instanceof EngineRefused)) throw error;
      failed = true;
      out.stderr(`awf: ${error.message}; its runs are not woken`);
      return;
    }
    if (choice.use === "this") roots.push(root);
    else if (choice.use === "none") {
      failed = true;
      out.stderr(
        "declared" in choice
          ? `awf: ${project} declares agentswf in ${choice.declared} and has none installed, so its runs are not woken: run bun install there`
          : `awf: ${project}'s agentswf is ${choice.mismatched} and its engine ${ENGINE_VERSION}, so its runs are not woken: run bun install there`,
      );
    } else {
      const ticked = await tickElsewhere(project, root, choice.engine, context.environment, out);
      tickedElsewhere.add(realPath(project));
      woke.push(...ticked.woke);
      failedRuns.push(...ticked.failed);
      stuck.push(...ticked.stuck);
      unreadable.push(...ticked.unreadable);
      notReady.push(...ticked.notReady);
      if (!ticked.ok) failed = true;
    }
  };
  const all = parsed.rest.includes("--all");
  if (!all) {
    // A project's own run root is its engine's to tick; any other, the operator's, this one's.
    const root = resolve(place.runRoot);
    const project = projectOfRunRoot(root);
    if (project !== undefined) await onItsEngine(project, root);
    else roots.push(root);
  } else
    for (const project of await listProjects(context.home)) {
      if (!(await exists(project))) {
        failed = true;
        out.stderr(`awf: ${project}, in ~/.awf/projects, is gone; its runs are not woken`);
        continue;
      }
      // A project a plain run registered (ADR 0016) has nothing for a tick to wake; one on another
      // engine is that engine's to judge, whose records this one may not read.
      const root = projectRunRoot(project);
      const { runs, unreadable } = await wakeableUnder(root);
      if (runs.length === 0 && unreadable.length === 0 && onThisEngine(project)) continue;
      await onItsEngine(project, root);
    }
  for (const root of roots) {
    const { runs, unreadable: unread } = await wakeableUnder(root);
    unreadable.push(...unread);
    for (const run of runs) {
      const ref = `${run.record.workflow}/${run.record.id}`;
      try {
        const { workflow, id } = run.record;
        const why = await withRunLock(runLockFile(root, workflow, id), async () => {
          const woken = await wake(run, { ...context, nudgeLive: false, ready });
          if (woken.why === "launch-failed") throw new Error(woken.error ?? "launch failed");
          if (woken.why === "stuck") stuck.push(ref);
          if ((woken.did !== "started" && woken.did !== "continued") || !woken.cause)
            return undefined;
          return { did: woken.did, why: woken.cause };
        });
        if (why) woke.push({ ref, ...why });
      } catch (error) {
        failed = true;
        if (error instanceof NotReady) notReady.push({ ref, checks: error.checks });
        else out.stderr(`awf: ${ref}: ${messageOf(error)}`);
      }
    }
  }
  // After the wakes, so a run started now is not also woken by this tick. `--run-root` of the
  // operator's own holds no schedules: a record's runs are in its project.
  const fire =
    context.fire ??
    ((file: string, record: ScheduleRecord) => fireOnItsEngine(file, record, context));
  // A record's project is its real path, which `--cwd` may reach by a link.
  const placed = projectOfRunRoot(place.runRoot);
  const here = placed === undefined ? undefined : realPath(placed);
  const due: Extract<Listed, { record: ScheduleRecord }>[] = [];
  for (const each of await listRecords(context.home)) {
    if (!("record" in each)) {
      failed = true;
      out.stderr(`awf: ${each.file}: ${each.error}`);
      continue;
    }
    if (!all && each.record.project !== here) continue;
    // A project another engine ticked above had its schedules started there.
    if (!tickedElsewhere.has(each.record.project)) due.push(each);
  }
  // A few at a time: each is a process of its own, and one stuck holds up only its own batch.
  for (let from = 0; from < due.length; from += FIRES_AT_ONCE) {
    const batch = due.slice(from, from + FIRES_AT_ONCE);
    for (const fired of await Promise.all(batch.map((each) => fire(each.file, each.record)))) {
      woke.push(
        ...fired.started.map((ref) => ({ ref, did: "started" as const, why: "schedule" as const })),
      );
      failedRuns.push(...fired.failed);
      for (const error of fired.errors) out.stderr(`awf: ${error}`);
      if (fired.errors.length > 0) failed = true;
    }
  }
  // Neither wakes again until someone acts, so a scheduled tick fails for them.
  if (unreadable.length > 0 || stuck.length > 0 || failedRuns.length > 0) failed = true;
  if (!json)
    for (const ref of failedRuns)
      out.stderr(
        `awf: ${ref}, the last its schedule started, did not complete and is not retried; awf runs ${ref} says why`,
      );
  if (!json)
    for (const ref of stuck)
      out.stderr(
        `awf: ${ref} failed ${STUCK_AFTER} times in a row and is not woken; awf runs ${ref} says what to run next`,
      );
  if (!json)
    for (const { ref, checks } of notReady)
      for (const check of checks)
        out.stderr(`awf: ${ref} is not woken, its ${checkName(check)} not ready: ${check.reason}`);
  if (unreadable.length > 0 && !json) {
    const runs = unreadable.length === 1 ? "1 run" : `${unreadable.length} runs`;
    out.stderr(
      `awf: ${runs} with events can't be read and ${unreadable.length === 1 ? "is" : "are"} not woken; awf runs says why`,
    );
  }
  if (json) {
    const result: TickResultJson = {
      v: TICK_V,
      woke,
      ...(failedRuns.length ? { failed: failedRuns } : {}),
      ...(stuck.length ? { stuck } : {}),
      ...(unreadable.length ? { unreadable } : {}),
      ...(notReady.length ? { notReady } : {}),
    };
    out.stdout(JSON.stringify(result));
  } else for (const each of woke) out.stdout(`${each.did} ${each.ref}: ${each.why}`);
  return failed ? 1 : 0;
}

/** What a run about to be woken lacks of this machine: the checks that failed. */
class NotReady extends Error {
  constructor(readonly checks: HostCheckJson[]) {
    super(checks.map((check) => `${checkName(check)}: ${check.reason}`).join("; "));
  }
}

/**
 * Before a run is woken, what its agents used checked in the environment its attempt would get:
 * each check once a tick for each such environment, which is a project's, so a project's second
 * run asks nothing again. Throws `NotReady`, before anything is launched or written.
 */
function readiness(
  waker: Readonly<Record<string, string | undefined>>,
  runner?: RunProcess,
): (run: Run) => Promise<void> {
  const checked = new Map<string, Promise<HostCheckJson>>();
  const read = new Map<string, ReturnType<typeof wokenEnvironment>>();
  return async (run) => {
    const needs = recordedNeeds(await readEvents(run.dir));
    const { cwd } = run.record;
    const path = run.record.env?.PATH;
    const reading = read.get(`${cwd}\0${path}`) ?? wokenEnvironment(waker, cwd, path);
    read.set(`${cwd}\0${path}`, reading);
    let woken: Awaited<typeof reading>;
    try {
      woken = await reading;
    } catch (error) {
      throw new NotReady([{ check: "environment", result: "not-ready", reason: messageOf(error) }]);
    }
    const { environment, envFile } = woken;
    const exact = inEnvironment(environment, cwd, runner);
    const launched = { envFile, cwd, wakerLogins: wakerLogins(waker).split(",").filter(Boolean) };
    const note = (harness: Harness) => wokenLoginNote(harness, launched, environment);
    const once = (part: string, check: () => HostCheckJson | Promise<HostCheckJson>) => {
      const key = `${cwd}\0${JSON.stringify(environment)}\0${part}`;
      let checking = checked.get(key);
      if (!checking) {
        checking = Promise.resolve().then(check);
        checked.set(key, checking);
      }
      return checking;
    };
    const checks = await Promise.all([
      once("metered-key", () => checkMeteredKey(environment)),
      ...needs.harnesses.map((harness) => once(harness, () => checkHarness(harness, exact, note))),
      ...(needs.session ? [once("session", () => checkSession(environment, exact))] : []),
    ]);
    const failed = checks.filter((check) => check.result === "not-ready");
    if (failed.length > 0) throw new NotReady(failed);
  };
}

/** How many runs' attempts are read at once. */
const READS_AT_ONCE = 64;

/**
 * The runs with `events` under `root` that haven't returned, and the refs of those that can't be
 * read. A returned run stays so, but for an operator's `--continue`, so a tick neither locks nor
 * wakes it: finished runs build up, and a lock is written to disk.
 */
async function wakeable(root: string): Promise<{ runs: Run[]; unreadable: string[] }> {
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
  project: string,
  root: string,
  engine: InstalledEngine,
  environment: Readonly<Record<string, string | undefined>>,
  out: Out,
): Promise<{
  ok: boolean;
  woke: TickResultJson["woke"];
  failed: string[];
  stuck: string[];
  unreadable: string[];
  notReady: NonNullable<TickResultJson["notReady"]>;
}> {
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
  for (const line of stderr.trimEnd().split("\n")) if (line) out.stderr(line);
  try {
    const result = JSON.parse(stdout) as Partial<TickResultJson>;
    if (!Array.isArray(result.woke)) throw new Error("no woke");
    return {
      ok: code === 0,
      woke: result.woke,
      failed: result.failed ?? [],
      stuck: result.stuck ?? [],
      unreadable: result.unreadable ?? [],
      notReady: result.notReady ?? [],
    };
  } catch {
    out.stderr(
      `awf: ${project}'s agentswf ${engine.version} did not say what it woke (exit ${code})`,
    );
    return { ok: false, woke: [], failed: [], stuck: [], unreadable: [], notReady: [] };
  }
}

/** Whether a project's runs would run on this engine, or none is installed there to run them. */
function onThisEngine(project: string): boolean {
  try {
    const engine = engineOf(project);
    return engine.kind !== "installed" || engine.version === ENGINE_VERSION;
  } catch {
    return false;
  }
}
