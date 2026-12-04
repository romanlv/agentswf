import { resolve } from "node:path";
import type { DoctorResultJson, HostCheckJson } from "@agentswf/contract/records";
import { HARNESS_NAMES, HARNESSES, type Harness, type RunProcess } from "@agentswf/harness";
import type { Out } from "./command-line";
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
  const { environment, envFile } = wokenEnvironment(context.environment, cwd, undefined);
  const command = (harness: Harness) => HARNESSES[harness].interactive().argv[0]!;
  const harnesses = named.length > 0 ? named : HARNESS_NAMES;
  const found =
    named.length > 0
      ? named
      : HARNESS_NAMES.filter((each) => Bun.which(command(each), { PATH: environment.PATH }));
  const launched = {
    envFile,
    cwd,
    wakerLogins: wakerLogins(context.environment).split(",").filter(Boolean),
  };
  const [credentials, ...rest] = await checkHost(
    { harnesses: found, session: true },
    environment,
    inEnvironment(environment, context.run),
    (harness) => wokenLoginNote(harness, launched, environment),
  );
  const checks: HostCheckJson[] = [
    credentials!,
    ...harnesses.map(
      (harness): HostCheckJson =>
        rest.find((each) => each.harness === harness) ?? {
          check: "login",
          harness,
          result: "skipped",
          reason: `${command(harness)} is not on the PATH a woken run gets`,
        },
    ),
    ...rest.filter((each) => each.check === "session"),
  ];
  if (json) out.stdout(JSON.stringify({ v: DOCTOR_V, checks } satisfies DoctorResultJson));
  else out.stdout(describeChecks(checks));
  return checks.some((each) => each.result === "not-ready") ? 1 : 0;
}

type DoctorCommand = { cwd: string; named: Harness[]; json: boolean };

function parseDoctor(argv: readonly string[], shellCwd: string): DoctorCommand {
  const parsed: DoctorCommand = { cwd: shellCwd, named: [], json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!;
    if (word === "--json") {
      parsed.json = true;
      continue;
    }
    if (word !== "--harness" && word !== "--cwd") throw new Error(`doctor takes no ${word}`);
    const value = argv[index + 1];
    index += 1;
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${word} needs ${word === "--cwd" ? "a directory" : "a name"}`);
    }
    if (word === "--cwd") parsed.cwd = resolve(shellCwd, value);
    else if (!(HARNESS_NAMES as readonly string[]).includes(value)) {
      throw new Error(`unknown harness ${value}: one of ${HARNESS_NAMES.join(", ")}`);
    } else if (!parsed.named.includes(value as Harness)) parsed.named.push(value as Harness);
  }
  return parsed;
}
