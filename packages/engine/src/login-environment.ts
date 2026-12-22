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
  const env = launched.envFile ?? `and ${launched.cwd} has none`;
  const note = `This attempt was launched by a wake, which passes on none of the waker's tokens or settings: logins come from the project's .env, ${env}`;
  const missing = launched.wakerLogins.filter(
    (name) => LOGIN_ENVIRONMENT[harness].includes(name) && !environment[name]?.trim(),
  );
  return missing.length === 0
    ? note
    : `${note}. The waker had ${missing.join(", ")}, which this attempt did not get`;
}
