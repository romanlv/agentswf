import type { HostCheckJson } from "@agentswf/contract/records";
import type { Harness, RunProcess } from "@agentswf/harness";
import { messageOf } from "./errors";
import {
  checkHarness,
  checkMeteredKey,
  checkName,
  checkSession,
  recordedNeeds,
} from "./host-readiness";
import { wokenLoginNote } from "./login-environment";
import { inEnvironment } from "./operator-runtime";
import { type Run, readEvents } from "./runs";
import { wakerLogins, wokenEnvironment } from "./wake";

/** What a run about to be woken lacks of this machine: the checks that failed. */
export class NotReady extends Error {
  constructor(readonly checks: HostCheckJson[]) {
    super(checks.map((check) => `${checkName(check)}: ${check.reason}`).join("; "));
  }
}

/**
 * Before a run is woken, what its agents used checked in the environment its attempt would get:
 * each check once a tick for each such environment, which is a project's, so a project's second
 * run asks nothing again. Throws `NotReady`, before anything is launched or written.
 */
export function readiness(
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
