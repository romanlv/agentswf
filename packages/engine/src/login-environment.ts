import type { Harness } from "@agentswf/harness";

/** The variables that carry a harness's login or where it keeps it. */
export const LOGIN_ENVIRONMENT: Readonly<Record<Harness, readonly string[]>> = {
  claude: ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"],
  codex: ["CODEX_HOME"],
  cursor: ["CURSOR_API_KEY"],
  pi: [],
  agy: [],
};

/** A woken attempt's, from `AWF_WAKER_LOGINS`: what its waker had, by name. */
export type Launched = {
  /** The project's `.env` Bun read at the attempt's start, if there was one. */
  envFile: string | undefined;
  cwd: string;
  wakerLogins: readonly string[];
};

/** Why a woken attempt may lack a login its waker had: said beside its login check's failure. */
export function launchedLoginNote(
  harness: Harness,
  launched: Launched,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const note = `This attempt was launched by a wake, which passes on none of the waker's tokens or settings: ${envSaid(launched)}`;
  const missing = missingLogins(harness, launched, environment);
  return missing.length === 0
    ? note
    : `${note}. The waker had ${missing.join(", ")}, which this attempt did not get`;
}

/**
 * Why a run woken in a project may lack a login its waker has, before any is: said beside a login
 * check `awf doctor` or `awf tick` made in the environment that run would get.
 */
export function wokenLoginNote(
  harness: Harness,
  launched: Launched,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const note = `A woken run gets none of the waker's tokens or settings: ${envSaid(launched)}`;
  const missing = missingLogins(harness, launched, environment);
  return missing.length === 0
    ? note
    : `${note}. The waker has ${missing.join(", ")}, which a woken run does not get`;
}

function envSaid(launched: Launched): string {
  return `logins come from the project's .env, ${launched.envFile ?? `and ${launched.cwd} has none`}`;
}

function missingLogins(
  harness: Harness,
  launched: Launched,
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  return launched.wakerLogins.filter(
    (name) => LOGIN_ENVIRONMENT[harness].includes(name) && !environment[name]?.trim(),
  );
}
