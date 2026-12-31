import { homedir } from "node:os";
import { join, sep } from "node:path";
import { type Absent, type Harness, isAbsent } from "./types";

type Environment = Readonly<Record<string, string | undefined>>;

/** The variable that moves each harness's state, as the harness reads it, where one does. */
export const HOME_ENV = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  pi: "PI_CODING_AGENT_DIR",
  cursor: "CURSOR_CONFIG_DIR",
  // `ANTIGRAVITY_APP_DATA_DIR` is what it tells its agent's shell, and moves nothing (agy 1.5.32).
  agy: {
    absent: "agy keeps its state under HOME/.gemini, which no variable of its own moves",
  },
} as const satisfies Record<Harness, string | Absent>;

/** Where agy keeps its state, from `HOME`. */
export const AGY_STATE = join(".gemini", "antigravity-cli");

/**
 * Where each harness keeps its state when its variable is unset. cursor's is its config directory,
 * which holds its chats; much else of it stays under `HOME/.cursor` whatever moves this.
 */
const DEFAULT_STATE: Record<Harness, (home: string, environment: Environment) => string> = {
  claude: (home) => join(home, ".claude"),
  codex: (home) => join(home, ".codex"),
  pi: (home) => join(home, ".pi", "agent"),
  cursor: (home, environment) =>
    environment.XDG_CONFIG_HOME?.trim()
      ? join(environment.XDG_CONFIG_HOME, "cursor")
      : join(home, ".cursor"),
  agy: (home) => join(home, AGY_STATE),
};

/**
 * agy's state in `home`: the operator's is its state directory itself, as `harnessState` has it,
 * while an agent's own is its whole `HOME`, the only thing that moves agy's state.
 */
export function agyState(home: string): string {
  return home.endsWith(`${sep}${AGY_STATE}`) ? home : join(home, AGY_STATE);
}

/** The operator's own state directory for each harness, where its environment moved it or not. */
export function harnessState(
  environment: Environment = process.env,
): Readonly<Record<Harness, string>> {
  const home = environment.HOME ?? homedir();
  const state = (harness: Harness) => {
    const variable: string | Absent = HOME_ENV[harness];
    const moved = isAbsent(variable) ? undefined : environment[variable]?.trim();
    return moved || DEFAULT_STATE[harness](home, environment);
  };
  return {
    claude: state("claude"),
    codex: state("codex"),
    pi: state("pi"),
    cursor: state("cursor"),
    agy: state("agy"),
  };
}

/**
 * The skills root several harnesses share, which codex reads through `HOME` whatever its own home
 * is (findings/agent-skills.md, K7). Absent when nothing names a home.
 */
export function sharedSkillsRoot(environment: Environment = process.env): string | undefined {
  return environment.HOME ? join(environment.HOME, ".agents", "skills") : undefined;
}

/** The variable that moves `harness`'s state to `state`, or nothing where none does. */
export function homeEnv(harness: Harness, state: string): Record<string, string> {
  const variable: string | Absent = HOME_ENV[harness];
  return isAbsent(variable) ? {} : { [variable]: state };
}
