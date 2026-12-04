import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { HostCheckJson, TickResultJson } from "@agentswf/contract/records";
import type { Harness, RunProcess } from "@agentswf/harness";
import { type Out, parsePlace } from "./command-line";
import { messageOf } from "./errors";
import { exists } from "./files";
import { ENGINE_VARIABLE, type InstalledEngine, type ProjectEngine } from "./hand-over";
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
import { ENGINE_VERSION, EngineRefused, engineOf } from "./project-engine";
import { listProjects, projectRunRoot } from "./projects";
import { asksJson, printRefusal } from "./refusals";
import { runLockFile, withRunLock } from "./run-lock";
import { listRunEntries, listRuns, STUCK_AFTER } from "./run-state";
import { type Run, RunUnreadable, readAttempts, readEvents } from "./runs";
import { type Launch, wake, wakerLogins, wokenEnvironment } from "./wake";

/** `awf tick --json`'s `"v"`, which its refusals carry too. */
export const TICK_V = 1 satisfies TickResultJson["v"];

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
  let failed = false;
  const roots: string[] = [];
  /** Each project's runs on its own engine (ADR 0015): this one, or its own in a child. */
  const onItsEngine = async (project: string, root: string) => {
    let engine: ProjectEngine;
    try {
      engine = engineOf(project, await runFiles(root));
    } catch (error) {
      if (!(error instanceof EngineRefused)) throw error;
      failed = true;
      out.stderr(`awf: ${error.message}; its runs are not woken`);
      return;
    }
    if (engine.kind === "declared") {
      failed = true;
      out.stderr(
        `awf: ${project} declares agentswf in ${engine.manifest} and has none installed, so its runs are not woken: run bun install there`,
      );
    } else if (engine.kind === "installed" && engine.version !== ENGINE_VERSION) {
      // This is the engine the project's agentswf runs, and they disagree: another child would find
      // the same, without end.
      if (isOwnEngine(engine)) {
        failed = true;
        out.stderr(
          `awf: ${project}'s agentswf is ${engine.version} and its engine ${ENGINE_VERSION}, so its runs are not woken: run bun install there`,
        );
        return;
      }
      const ticked = await tickElsewhere(project, root, engine, context.environment, out);
      woke.push(...ticked.woke);
      stuck.push(...ticked.stuck);
      unreadable.push(...ticked.unreadable);
      notReady.push(...ticked.notReady);
      if (!ticked.ok) failed = true;
    } else roots.push(root);
  };
  if (!parsed.rest.includes("--all")) {
    // A project's own run root is its engine's to tick; any other, the operator's, this one's.
    const root = resolve(place.runRoot);
    if (basename(root) === "runs" && basename(dirname(root)) === ".awf")
      await onItsEngine(dirname(dirname(root)), root);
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
      if (!(await listRuns(root)).some((run) => run.record.events) && onThisEngine(project))
        continue;
      await onItsEngine(project, root);
    }
  for (const root of roots) {
    for (const run of await listRunEntries(root)) {
      if (run instanceof RunUnreadable) {
        // One with events is one a tick would have woken: it is named, not an error.
        if (run.events) unreadable.push(run.ref);
        continue;
      }
      if (!run.record.events) continue;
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
  // Neither wakes again until someone acts, so a scheduled tick fails for them.
  if (unreadable.length > 0 || stuck.length > 0) failed = true;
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

/** The files the event runs under `root` last ran, by which a project with no engine finds one. */
async function runFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const run of await listRuns(root)) {
    if (!run.record.events) continue;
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
      stuck: result.stuck ?? [],
      unreadable: result.unreadable ?? [],
      notReady: result.notReady ?? [],
    };
  } catch {
    out.stderr(
      `awf: ${project}'s agentswf ${engine.version} did not say what it woke (exit ${code})`,
    );
    return { ok: false, woke: [], stuck: [], unreadable: [], notReady: [] };
  }
}

/** Whether `engine`'s agentswf runs on this very engine package. */
function isOwnEngine(engine: InstalledEngine): boolean {
  try {
    const theirs = Bun.resolveSync("@agentswf/engine/package.json", engine.dir);
    return realpathSync(theirs) === realpathSync(join(import.meta.dir, "..", "package.json"));
  } catch {
    return false;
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
