import type { HostCheckJson, RunLogLine } from "@agentswf/contract/records";
import { placementOf } from "@agentswf/contract/workflow";
import {
  type Absent,
  HARNESSES,
  type Harness,
  isAbsent,
  type RunProcess,
  readAntigravityBilling,
  readClaudeBilling,
  readCodexBilling,
  readCursorLogin,
} from "@agentswf/harness";
import { messageOf } from "./errors";
import { checkRunSession } from "./herdr-run-session";

/** What a run needs of this machine: the harnesses its agents log in to, and a Herdr session. */
export type HostNeeds = { harnesses: readonly Harness[]; session: boolean };

export const METERED_CREDENTIAL_ENVIRONMENT = [
  ...new Set(Object.values(HARNESSES).flatMap((spec) => spec.meteredCredentials)),
];

export function refuseMeteredCredentials(
  environment: Readonly<Record<string, string | undefined>>,
): void {
  const configured = METERED_CREDENTIAL_ENVIRONMENT.filter((name) => environment[name]?.trim());
  if (configured.length > 0) {
    throw new Error(
      `subscription runtime refused metered credential environment: ${configured.join(", ")}`,
    );
  }
}

/** Throws why `harness`'s agents can't log in through `run`; resolves when they can, or none is checked. */
export async function checkLogin(harness: string, run: RunProcess): Promise<void> {
  const login = Object.hasOwn(LOGINS, harness) ? LOGINS[harness as Harness] : undefined;
  if (login && !isAbsent(login)) await login(run);
}

/**
 * Everything a run with `needs` would be refused for at its start or its agents' opening, checked
 * in the environment it would get, which `run` runs in: no metered key, each harness's login, with
 * `note` said beside a failed one, and its Herdr session. Starts nothing.
 */
export async function checkHost(
  needs: HostNeeds,
  environment: Readonly<Record<string, string | undefined>>,
  run: RunProcess,
  note?: (harness: Harness) => string,
): Promise<HostCheckJson[]> {
  return [
    checkMeteredKey(environment),
    ...(await Promise.all(needs.harnesses.map((harness) => checkHarness(harness, run, note)))),
    ...(needs.session ? [await checkSession(environment, run)] : []),
  ];
}

export function checkMeteredKey(
  environment: Readonly<Record<string, string | undefined>>,
): HostCheckJson {
  try {
    refuseMeteredCredentials(environment);
    return { check: "metered-key", result: "ready" };
  } catch (error) {
    return { check: "metered-key", result: "not-ready", reason: messageOf(error) };
  }
}

export async function checkHarness(
  harness: Harness,
  run: RunProcess,
  note?: (harness: Harness) => string,
): Promise<HostCheckJson> {
  const login = LOGINS[harness];
  if (isAbsent(login)) return { check: "login", harness, result: "skipped", reason: login.absent };
  try {
    await login(run);
    return { check: "login", harness, result: "ready" };
  } catch (error) {
    const reason = note ? `${messageOf(error)}. ${note(harness)}` : messageOf(error);
    return { check: "login", harness, result: "not-ready", reason };
  }
}

export async function checkSession(
  environment: Readonly<Record<string, string | undefined>>,
  run: RunProcess,
): Promise<HostCheckJson> {
  try {
    const skipped = await checkRunSession(environment, run);
    return skipped === undefined
      ? { check: "session", result: "ready" }
      : { check: "session", result: "skipped", reason: skipped };
  } catch (error) {
    return { check: "session", result: "not-ready", reason: messageOf(error) };
  }
}

/**
 * What a run's event log says its agents used: the harness of each it opened or ran an operation
 * on, and whether any was a TUI's. The calling session is not one: awf did not start it. A harness
 * whose first agent never opened is not in it.
 */
export function recordedNeeds(lines: readonly RunLogLine[]): HostNeeds {
  const harnesses = new Set<Harness>();
  let session = false;
  for (const line of lines) {
    if (line.kind === "agent-opened") {
      if (line.caller) continue;
      if (Object.hasOwn(HARNESSES, line.harness)) harnesses.add(line.harness as Harness);
      if (line.pane) session = true;
    } else if (line.kind === "operation-started" || line.kind === "operation-failed") {
      const { execution } = line;
      if (execution.caller) continue;
      if (Object.hasOwn(HARNESSES, execution.harness)) harnesses.add(execution.harness as Harness);
      if (placementOf(execution) === "tui") session = true;
    }
  }
  return { harnesses: [...harnesses], session };
}

/** A line for each check: what it is, then ready, not ready and why, or skipped and why. */
export function describeChecks(checks: readonly HostCheckJson[]): string {
  const width = Math.max(...checks.map((each) => checkName(each).length)) + 2;
  return checks.map((each) => `${checkName(each).padEnd(width)}${checkSaid(each)}`).join("\n");
}

export function checkName(check: HostCheckJson): string {
  if (check.check === "login") return `${check.harness} login`;
  if (check.check === "metered-key") return "no metered key";
  return check.check === "session" ? "herdr session" : "environment";
}

function checkSaid(check: HostCheckJson): string {
  if (check.result === "ready") return "ready";
  return `${check.result === "skipped" ? "skipped" : "not ready"}: ${check.reason}`;
}

/** The subscription login each harness's agents need, or why none is checked. */
const LOGINS: Readonly<Record<Harness, ((run: RunProcess) => Promise<void>) | Absent>> = {
  async claude(run) {
    const claude = await readClaudeBilling(run);
    if (claude !== "subscription") {
      throw new Error(
        `Claude subscription authentication is required (claude.ai login or \`claude setup-token\`); \`claude auth status\` reads as ${claude}`,
      );
    }
  },
  async codex(run) {
    const codex = await readCodexBilling(run);
    if (codex !== "subscription") {
      throw new Error(
        `Codex subscription authentication is required (ChatGPT login); \`codex login status\` reads as ${codex}`,
      );
    }
  },
  pi: { absent: "pi's login is per provider, and each agent's model names its own" },
  async cursor(run) {
    if (!(await readCursorLogin(run))) {
      throw new Error(
        "Cursor authentication is required (`cursor-agent login`, or a key in CURSOR_API_KEY); `cursor-agent status` reads as logged out and `cursor-agent --list-models` refuses",
      );
    }
  },
  async agy(run) {
    const agy = await readAntigravityBilling(run);
    if (agy !== "subscription") {
      throw new Error(
        `Antigravity subscription authentication is required (a Google login: run \`agy login\`); \`agy login --status\` reads as ${agy}`,
      );
    }
  },
};
