import { resolve } from "node:path";
import type { DoctorResultJson, HostCheckJson } from "@agentswf/contract/records";
import { HARNESS_NAMES, HARNESSES, type Harness, type RunProcess } from "@agentswf/harness";
import type { Out } from "./command-line";
import { messageOf } from "./errors";
import help from "./help/doctor.txt" with { type: "text" };
import { checkHost, describeChecks } from "./host-readiness";
import { wokenLoginNote } from "./login-environment";
import { inEnvironment } from "./operator-runtime";
import { asksJson, printRefusal } from "./refusals";
import { wakerLogins, wokenEnvironment } from "./wake";

/** `awf doctor --json`'s `"v"`, which its refusals carry too. */
export const DOCTOR_V = 1 satisfies DoctorResultJson["v"];

export const doctorUsage = help.trimEnd();

export async function doctorCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  context: { environment: Readonly<Record<string, string | undefined>>; run?: RunProcess },
): Promise<number> {
  let parsed: DoctorCommand;
  try {
    parsed = parseDoctor(argv, shellCwd);
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: DOCTOR_V }, error, "usage", doctorUsage);
    return 2;
  }
  const { cwd, named, json } = parsed;
  const checks = await doctorChecks(cwd, named, context);
  if (json) out.stdout(JSON.stringify({ v: DOCTOR_V, checks } satisfies DoctorResultJson));
  else out.stdout(describeChecks(checks));
  return checks.some((each) => each.result === "not-ready") ? 1 : 0;
}

/**
 * Each check, in order: the environment, the metered key, each harness's login, the session. One
 * whose command is not on the woken PATH is skipped, or not ready when it was named.
 */
async function doctorChecks(
  cwd: string,
  named: readonly Harness[],
  context: { environment: Readonly<Record<string, string | undefined>>; run?: RunProcess },
): Promise<HostCheckJson[]> {
  let woken: Awaited<ReturnType<typeof wokenEnvironment>>;
  try {
    woken = await wokenEnvironment(context.environment, cwd, undefined);
  } catch (error) {
    return [{ check: "environment", result: "not-ready", reason: messageOf(error) }];
  }
  const { environment, envFile } = woken;
  const command = (harness: Harness) => HARNESSES[harness].interactive().argv[0]!;
  const harnesses = named.length > 0 ? named : HARNESS_NAMES;
  const found = harnesses.filter((each) => Bun.which(command(each), { PATH: environment.PATH }));
  const launched = {
    envFile,
    cwd,
    wakerLogins: wakerLogins(context.environment).split(",").filter(Boolean),
  };
  const [meteredKey, ...rest] = await checkHost(
    { harnesses: found, session: true },
    environment,
    inEnvironment(environment, cwd, context.run),
    (harness) => wokenLoginNote(harness, launched, environment),
  );
  return [
    meteredKey!,
    ...harnesses.map(
      (harness): HostCheckJson =>
        rest.find((each) => each.harness === harness) ?? {
          check: "login",
          harness,
          result: named.length > 0 ? "not-ready" : "skipped",
          reason: `${command(harness)} is not on the PATH a woken run gets`,
        },
    ),
    ...rest.filter((each) => each.check === "session"),
  ];
}

type DoctorCommand = { cwd: string; named: Harness[]; json: boolean };

function parseDoctor(argv: readonly string[], shellCwd: string): DoctorCommand {
  const parsed: DoctorCommand = { cwd: shellCwd, named: [], json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!;
    if (word === "--json") parsed.json = true;
    else if (word === "--cwd") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--cwd needs a directory");
      parsed.cwd = resolve(shellCwd, value);
      index += 1;
    } else if ((HARNESS_NAMES as readonly string[]).includes(word)) {
      if (!parsed.named.includes(word as Harness)) parsed.named.push(word as Harness);
    } else throw new Error(`unknown harness or option: ${word}`);
  }
  return parsed;
}
