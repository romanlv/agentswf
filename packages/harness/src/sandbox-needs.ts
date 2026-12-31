import { existsSync, realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HarnessSandboxNeeds } from "@agentswf/sandbox";
import { CLAUDE_SESSION_SETTINGS } from "./harnesses/claude-settings";
import { harnessSpec } from "./spec";
import { AGY_STATE, harnessState, homeEnv } from "./state";
import { type Absent, type Harness, isAbsent } from "./types";

type Environment = Readonly<Record<string, string | undefined>>;

/** What a harness needs to run in a sandbox, beyond what every agent gets. */
type SandboxedHarness = {
  /**
   * Credential files copied from the operator's state into the home, each with the fields a
   * refresh rewrites: nothing else of it may change for the copy to be written back. `to` is its
   * place in the home where the home is not laid out as the state is.
   */
  seed: readonly { file: string; to?: string; refreshes: readonly string[] }[];
  /** A credential the operator's environment holds for a login no copied file carries. */
  token?: { env: string; from: string };
  domains(model: string | undefined): readonly string[];
  /** Config written fresh into the home: `defaults` in the seam. */
  defaults?(cwd: string): readonly { name: string; contents: string }[];
  /**
   * Inserted into each turn's arguments where they swallow nothing, as `webSearch` is: what the
   * harness needs inside, and what it would reach past the sandbox with that no spec can grant.
   */
  args: readonly string[];
  /**
   * What a person's resume in a sandbox adds before `args`, where the harness's own sandbox would
   * nest in awf's (story 042).
   */
  operatorArgs?: readonly string[];
  /** What an agent's turns add after `args` and a person's resume never does. */
  agentArgs?: readonly string[];
  /** What turns off its model-side web tools, which reach past `network` (X15), unless a spec keeps them. */
  webSearch: readonly string[] | Absent;
  /** Whether an agent on the host may have a home of its own, which skills can need. */
  hostHome: true | Absent;
  /** What points it at `home`; absent, its state variable alone. */
  env?(home: string): Record<string, string>;
  /** The variable the provider sets to a short directory of the agent's own; see the seam. */
  shortDirectory?: string;
  /** Host directories it writes outside its home, shared; see the seam. */
  sharedWrites?(): string[];
  /** It starts only where it can open a local port, and its shell only with a terminal; see the seam. */
  localPorts?: true;
  /** Why a whole run's box does not carry its login; absent, it does. */
  box?: Absent;
  /** What its executable needs beside itself, where `installReads` cannot tell. */
  reads?(executable: string): string[] | undefined;
};

/**
 * Where a ChatGPT login's requests go, and where its token refreshes. The refresh host was not
 * measured: no turn in Task 0 needed one (X13).
 */
const CHATGPT = ["chatgpt.com", "*.chatgpt.com", "auth.openai.com"] as const;

/** Where cursor's requests go, its login and model calls both. */
const CURSOR = ["*.cursor.sh"] as const;

/**
 * pi's model domains by provider. Only `openai-codex` was measured (X5, X20); the others follow
 * pi's own endpoints and refresh hosts, unmeasured.
 */
const PI_PROVIDER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  "openai-codex": CHATGPT,
  anthropic: ["api.anthropic.com", "console.anthropic.com", "platform.claude.com"],
  openai: ["api.openai.com"],
};

/** Where agy's requests go, its model calls and its token's refresh (agy 1.6.7). */
const GOOGLE = [
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "oauth2.googleapis.com",
  // Each start reads the account there, and fails without it.
  "www.googleapis.com",
] as const;

const AGY_LOGIN = "antigravity-oauth-token";

/** agy's default agent less its web tools, and less subagents, which would have them. */
const AGY_NO_WEB = "awf-no-web";
const AGY_NO_WEB_AGENT = `---
name: ${AGY_NO_WEB}
description: The default agent without web tools.
tools:
  - read_file
  - edit_file
  - write_file
  - run_command
  - manage_task
mainAgent: true
subagent: false
---
`;

const SANDBOXED: Readonly<Record<Harness, SandboxedHarness | Absent>> = {
  claude: {
    // claude keeps its login in the keychain, where no copy reaches; a setup token stands in, and
    // lasts a year, so nothing refreshes.
    seed: [],
    token: { env: "CLAUDE_CODE_OAUTH_TOKEN", from: "from `claude setup-token`" },
    domains: () => ["api.anthropic.com"],
    args: [],
    // This home's settings bypass every prompt; a person's resume asks, as on the host (Q2).
    operatorArgs: ["--permission-mode", "manual"],
    // A built-in safety check still asks in bypass mode (a dangerous rm, a command it can't
    // parse), and the pane blocks on its dialog; denied at once, the agent rewrites the command.
    // Not in the home's settings, which a person's resume reads too: any source's true wins.
    agentArgs: ["--settings", JSON.stringify({ permissions: { denyInsteadOfPrompting: true } })],
    // One argument for the list, and never last: the flag takes every argument up to the next.
    // WebFetch was not measured past the allowlist; it goes with search until it is.
    webSearch: ["--disallowed-tools", "WebSearch,WebFetch"],
    hostHome: {
      absent:
        "claude on the host keeps the operator's home: its login is in the keychain, and its home's settings turn off the prompts only a sandbox stands in for",
    },
    // A pane's claude asks for onboarding, the folder's trust and the bypass before its first
    // prompt, and loses that prompt otherwise (H3, H6). Headless asks for none; one home's files
    // serve both placements, and a trusted folder's project settings stay inside the sandbox.
    // A CLAUDE.md importing a file outside the folder asks too, once the sandbox reads that file,
    // and the typed prompt answers no: the spec's reads already decided what it may import.
    // Its permission prompts are off, as the sandbox answers what they would ask (permissions.md),
    // in this home's user settings, which only a sandboxed claude reads. The `--settings` a launch
    // gives is here too, for a launch that misses the flag. Its commits and
    // pull requests carry no Claude attribution: the host's home, where the operator sets it, is absent.
    defaults: (cwd) => [
      {
        name: ".claude.json",
        contents: `${JSON.stringify({
          hasCompletedOnboarding: true,
          lastOnboardingVersion: "2.1.226",
          projects: {
            [cwd]: {
              hasTrustDialogAccepted: true,
              projectOnboardingSeenCount: 1,
              hasClaudeMdExternalIncludesApproved: true,
              hasClaudeMdExternalIncludesWarningShown: true,
            },
          },
        })}\n`,
      },
      {
        name: "settings.json",
        contents: `${JSON.stringify({
          skipDangerousModePermissionPrompt: true,
          permissions: { defaultMode: "bypassPermissions" },
          ...CLAUDE_SESSION_SETTINGS,
          attribution: { commit: "", pr: "", sessionUrl: false },
        })}\n`,
      },
    ],
  },
  codex: {
    // `tokens.account_id` is not among them: a login to another account is not a refresh.
    seed: [
      {
        file: "auth.json",
        refreshes: [
          "tokens.id_token",
          "tokens.access_token",
          "tokens.refresh_token",
          "last_refresh",
        ],
      },
    ],
    // A ChatGPT login: the only one the operator's runtime accepts.
    domains: () => CHATGPT,
    // A pane's codex loses its first prompt to the folder-trust question without this (H3).
    // Headless, it also reads the repository's `.codex/config.toml`, which runs confined like the
    // rest, and whose settings the `-c` flags below override.
    defaults: (cwd) => [
      {
        name: "config.toml",
        contents: `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`,
      },
    ],
    // Apps and plugins act through the login on the operator's ChatGPT account, past any sandbox
    // (Task 4 found them listed).
    // Its own sandbox does not nest in awf's: off, as on an agent's turns; it still asks on request.
    operatorArgs: ["-c", 'sandbox_mode="danger-full-access"', "--ask-for-approval", "on-request"],
    args: [
      "-c",
      "features.apps=false",
      "-c",
      "features.plugins=false",
      "-c",
      "features.remote_plugin=false",
    ],
    // `tools.web_search=false` leaves the tool in place (X15).
    webSearch: ["-c", 'web_search="disabled"'],
    hostHome: true,
  },
  pi: {
    // One entry per provider logged in; an OAuth one's `accountId`, where it has one, stays.
    // anthropic's names no account, so its tokens are all a refresh changes, another login's too.
    seed: [{ file: "auth.json", refreshes: ["*.access", "*.refresh", "*.expires"] }],
    domains: (model) => {
      // A fresh home has no settings, so pi picks a bare model's provider from its catalogue:
      // only a named provider says which domains it will reach.
      const provider = model?.includes("/") ? model.slice(0, model.indexOf("/")) : undefined;
      if (provider === undefined) {
        throw new Error("a sandboxed pi needs its model as provider/model, such as openai-codex/…");
      }
      if (!Object.hasOwn(PI_PROVIDER_DOMAINS, provider)) {
        throw new Error(`no model domains are known for pi's provider ${provider}`);
      }
      return PI_PROVIDER_DOMAINS[provider]!;
    },
    // pi's own installer keeps its launcher and releases in its state, `~/.pi/agent/{bin,install}`:
    // those two, not the logins beside them. An npm install reads as any node package does.
    reads: (executable) => {
      const bin = dirname(realpathSync(executable));
      const install = join(dirname(bin), "install");
      return basename(bin) === "bin" && existsSync(install) ? [bin, install] : undefined;
    },
    // pi's core has no web search (X15); an extension, the operator's or the project's, could.
    args: ["--no-extensions"],
    webSearch: { absent: "pi's core has no web tools" },
    hostHome: true,
    // pi runs `/bin/bash` unless told otherwise, and macOS's bash 3.2 writes every heredoc,
    // `wfa result`'s included, where a sandbox denies it (X22); zsh writes it under `TMPPREFIX`.
    // The docker image carries zsh too.
    defaults: () => [
      { name: "settings.json", contents: `${JSON.stringify({ shellPath: "/bin/zsh" })}\n` },
    ],
  },
  cursor: {
    // Its login is in the keychain, which a home of its own does not reach; an API key stands in.
    seed: [],
    token: { env: "CURSOR_API_KEY", from: "a Cursor API key, from its dashboard" },
    domains: () => CURSOR,
    // Its config directory holds its chats and settings; skills, rules, MCP servers and hooks it
    // reads under `HOME/.cursor` whatever moves them, so `HOME` moves too.
    // Its key is kept in memory: it would otherwise try to save it to the keychain, and warn.
    env: (home) => ({ HOME: home, CURSOR_CONFIG_DIR: home, AGENT_CLI_CREDENTIAL_STORE: "memory" }),
    // Its data directory holds its worker's socket, its transcripts and its trust, none of which
    // outlives the agent: where its path passes 84 characters, as a sandbox home's does, the socket
    // falls back to the shared `/tmp/.cursor` (cursor-agent 2026.10.01).
    shortDirectory: "CURSOR_DATA_DIR",
    // A resume takes a lock under `/tmp/cursor-agent-persist-{uid}`, which nothing moves, and makes
    // that directory first, which srt denies though it exists. The operator's own cursor and every
    // sandboxed one share it: its locks, and the bindings `agent persist` writes.
    sharedWrites: () => [
      join("/private/tmp", `cursor-agent-persist-${process.getuid?.() ?? "user"}`),
    ],
    // Its own sandbox, inside ours, is off.
    args: ["--sandbox", "disabled"],
    // Its web tools stay whatever the spec says, as the operator chose (story 019): its search runs
    // on cursor's servers, and a fetch reaches only the sandbox's domains.
    webSearch: { absent: "cursor keeps its web tools in a sandbox (story 019)" },
    // A release directory: a wrapper script, the node it runs and its bundle beside it.
    reads: (executable) => [dirname(executable)],
    hostHome: {
      absent:
        "cursor reads skills under HOME, which on the host is git's and every tool's home too, and its login does not follow a moved one",
    },
  },
  agy: {
    // Its login is in the keychain and, since 1.6, in this file too, which it reads where a moved
    // `HOME` hides the keychain (agy 1.6.7, A19).
    seed: [
      {
        file: AGY_LOGIN,
        to: join(AGY_STATE, AGY_LOGIN),
        refreshes: [
          "token.access_token",
          "token.refresh_token",
          "token.expiry",
          "token.expires_in",
        ],
      },
    ],
    domains: () => GOOGLE,
    env: (home) => ({ HOME: home }),
    // A pane asks whether it may trust the folder; its own sandbox would nest in awf's, and `auto`
    // mode turns that on for a person's resume.
    defaults: (cwd) => [
      {
        name: join(AGY_STATE, "settings.json"),
        contents: `${JSON.stringify({ trustedWorkspaces: [cwd], enableTerminalSandbox: false, agentMode: "" })}\n`,
      },
      // Without it a pane opens on a first-run setup, and takes no prompt.
      {
        name: join(AGY_STATE, "cache", "onboarding.json"),
        contents: `${JSON.stringify({ consumerOnboardingComplete: true, onboardingComplete: true })}\n`,
      },
      { name: join(".gemini", "config", "agents", `${AGY_NO_WEB}.md`), contents: AGY_NO_WEB_AGENT },
    ],
    args: [],
    // No flag or permission rule turns its search off: a denied `search_web` still ran. An agent
    // whose tools leave it out has none (A20).
    webSearch: ["--agent", AGY_NO_WEB],
    localPorts: true,
    box: {
      absent:
        "agy needs local ports, which a box would open to everything in it; run it in a sandbox the workflow opens",
    },
    reads: () => [],
    hostHome: {
      absent: "agy's home is HOME, which on the host is git's and every tool's home too",
    },
  },
};

/** `harness`'s sandbox needs, or why it has none. */
function sandboxed(harness: string): SandboxedHarness | Absent {
  return Object.hasOwn(SANDBOXED, harness)
    ? SANDBOXED[harness as Harness]
    : { absent: `${harness} is not a harness awf knows` };
}

/**
 * A home of `harness`'s own at `home`, for an agent on the host that needs one to be given skills:
 * the credential and first-run answers a sandboxed agent's gets, and nothing else of the operator's.
 */
export function hostHome(
  harness: string,
  home: string,
  environment: Environment = process.env,
): Pick<HarnessSandboxNeeds, "env" | "seed" | "defaults"> {
  return ownHome(harness as Harness, hostHomed(harness), home, environment);
}

function hostHomed(harness: string): SandboxedHarness {
  const needs = sandboxed(harness);
  if (isAbsent(needs)) throw new Error(`${harness} cannot have a home of its own: ${needs.absent}`);
  if (isAbsent(needs.hostHome)) throw new Error(needs.hostHome.absent);
  return needs;
}

function ownHome(
  harness: Harness,
  sandboxed: SandboxedHarness,
  home: string,
  environment: Environment,
): Pick<HarnessSandboxNeeds, "env" | "seed" | "defaults"> {
  const state = harnessState(environment)[harness];
  return {
    env: sandboxed.env?.(home) ?? homeEnv(harness, home),
    seed: sandboxed.seed.map(({ file, to, refreshes }) => ({
      from: join(state, file),
      to: join(home, to ?? file),
      refreshes,
    })),
    defaults: (cwd) =>
      (sandboxed.defaults?.(cwd) ?? []).map(({ name, contents }) => ({
        path: join(home, name),
        contents,
      })),
  };
}

/** Whether a harness can run in a sandbox at all. */
export function sandboxable(harness: string): boolean {
  return !isAbsent(sandboxed(harness));
}

function sandboxedOrThrow(harness: string): SandboxedHarness {
  const needs = sandboxed(harness);
  if (isAbsent(needs)) throw new Error(`${harness} cannot run in a sandbox: ${needs.absent}`);
  return needs;
}

/**
 * The arguments a sandboxed turn adds: what the harness needs inside, and what turns off what it
 * would reach past the sandbox, its web tools unless its spec keeps them.
 */
export function sandboxedArgs(harness: string, webSearch: boolean): readonly string[] {
  const needs = sandboxed(harness);
  if (isAbsent(needs)) return [];
  return [...sharedArgs(needs, webSearch), ...(needs.agentArgs ?? [])];
}

/** What a person's resume in a sandbox adds: the harness's own sandbox off where it would nest. */
export function sandboxedOperatorArgs(harness: string, webSearch: boolean): readonly string[] {
  const needs = sandboxed(harness);
  if (isAbsent(needs)) return [];
  return [...(needs.operatorArgs ?? []), ...sharedArgs(needs, webSearch)];
}

function sharedArgs(needs: SandboxedHarness, webSearch: boolean): readonly string[] {
  return webSearch || isAbsent(needs.webSearch) ? needs.args : [...needs.webSearch, ...needs.args];
}

/**
 * The arguments an agent's harness is launched with: its sandbox's, where it has one or runs in its
 * run's box, then its skills'.
 */
export function launchArgs(
  harness: string,
  agent: { occupant?: unknown; boxed?: boolean; webSearch?: boolean },
  skills?: { args: readonly string[] },
): string[] {
  return [
    ...(agent.occupant || agent.boxed ? sandboxedArgs(harness, agent.webSearch === true) : []),
    ...(skills?.args ?? []),
  ];
}

/**
 * What `harness` needs to run in a sandbox with `home` as its home, for `model`, found on
 * `environment`'s `PATH`: the provider gives an agent that same `PATH`. Rejects a harness no
 * sandbox can run, one not on `PATH` or behind a version manager's shim, and a claude without its
 * setup token.
 */
export async function sandboxNeeds(
  harness: string,
  home: string,
  model: string | undefined,
  environment: Environment = process.env,
): Promise<HarnessSandboxNeeds> {
  const needs = sandboxedOrThrow(harness);
  const tokenValue = needs.token ? environment[needs.token.env]?.trim() : undefined;
  if (needs.token && !tokenValue) {
    throw new Error(
      `a sandboxed ${harness} needs ${needs.token.env} (${needs.token.from}): its login lives in the keychain`,
    );
  }
  const domains = needs.domains(model);
  const command = harnessSpec(harness as Harness).interactive().argv[0]!;
  const executable = await findExecutable(command, environment);
  return {
    ...ownHome(harness as Harness, needs, home, environment),
    secrets: needs.token && tokenValue ? { [needs.token.env]: tokenValue } : {},
    domains,
    ...(needs.shortDirectory ? { shortDirectory: needs.shortDirectory } : {}),
    ...(needs.sharedWrites ? { sharedWrites: needs.sharedWrites() } : {}),
    ...(needs.localPorts ? { localPorts: true as const } : {}),
    command,
    executable,
    reads: needs.reads?.(executable) ?? (await installReads(executable, environment)),
  };
}

/**
 * What `harness` needs in a whole run's box (`awf run --in`), whose `HOME` is `home`: its state in
 * its default place there, pointed at whatever the operator's environment says, holding its
 * credentials copied in as a sandboxed agent's are; its domains for any model it may run. Absent
 * where the operator has no login for it to carry, or it is not installed: its agents then fail the
 * login check inside, as they would on a machine without it.
 */
export async function boxNeeds(
  harness: Harness,
  home: string,
  environment: Environment = process.env,
): Promise<HarnessSandboxNeeds | Absent> {
  const needs = sandboxed(harness);
  if (isAbsent(needs)) return needs;
  if (needs.box) return needs.box;
  const tokenValue = needs.token ? environment[needs.token.env]?.trim() : undefined;
  if (needs.token && !tokenValue) {
    return {
      absent: `${needs.token.env} (${needs.token.from}) is not set where awf run started: set it there, or in the project's .env`,
    };
  }
  const operator = harnessState(environment)[harness];
  for (const { file } of needs.seed) {
    if (!(await Bun.file(join(operator, file)).exists())) {
      return { absent: `${join(operator, file)} is missing` };
    }
  }
  const command = harnessSpec(harness).interactive().argv[0]!;
  const executable = await findExecutable(command, environment).catch((error: Error) => error);
  if (executable instanceof Error) return { absent: executable.message };
  const reads = needs.reads?.(executable) ?? (await installReads(executable, environment));
  // A read that holds the harness's whole state would bare its login: pi's `bin/` sits in it.
  const real = await realpath(operator).catch(() => operator);
  const whole = reads.find((path) => holds(path, operator) || holds(path, real));
  if (whole) return { absent: `its install, ${whole}, holds its state, which a box does not read` };
  const state = harnessState({ HOME: home })[harness];
  const own = ownHome(harness, needs, state, environment);
  // The box's `HOME` is its own already; a harness that moves it moves it for every process.
  const { HOME: _, ...env } = own.env;
  return {
    ...own,
    env: { ...env, ...homeEnv(harness, state) },
    secrets: needs.token && tokenValue ? { [needs.token.env]: tokenValue } : {},
    domains:
      harness === "pi"
        ? [...new Set(Object.values(PI_PROVIDER_DOMAINS).flat())]
        : needs.domains(undefined),
    ...(needs.shortDirectory ? { shortDirectory: needs.shortDirectory } : {}),
    ...(needs.sharedWrites ? { sharedWrites: needs.sharedWrites() } : {}),
    command,
    executable,
    reads,
  };
}

const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(`${outer}/`);

/**
 * What the executable needs besides itself: a node package's root and node's own install; the
 * release a `bin/` directory sits in; nothing for a single binary.
 */
async function installReads(executable: string, environment: Environment): Promise<string[]> {
  const packageRoot = await above(executable, "package.json");
  if (packageRoot) {
    const node = await findExecutable("node", environment);
    return [packageRoot, dirname(dirname(node))];
  }
  return basename(dirname(executable)) === "bin" ? [dirname(dirname(executable))] : [];
}

/** Version managers whose shim resolves to the manager, which cannot run under srt's reach. */
const SHIMS = new Set(["mise", "asdf", "volta", "rtx"]);

/** The real path of `command` on `environment`'s `PATH`, as a shell would find it. */
async function findExecutable(command: string, environment: Environment): Promise<string> {
  for (const directory of (environment.PATH ?? "").split(":")) {
    if (!directory) continue;
    const found = await stat(join(directory, command)).catch(() => undefined);
    // A regular file with an execute bit: `access` would pass a directory too.
    if (!found?.isFile() || (found.mode & 0o111) === 0) continue;
    const real = await realpath(join(directory, command));
    if (SHIMS.has(basename(real))) {
      throw new Error(`${command} on PATH is a ${basename(real)} shim; put its install on PATH`);
    }
    return real;
  }
  throw new Error(`${command} is not on PATH`);
}

/** The nearest directory above `file` holding `name`. */
async function above(file: string, name: string): Promise<string | undefined> {
  for (let at = dirname(file); dirname(at) !== at; at = dirname(at)) {
    if (await Bun.file(join(at, name)).exists()) return at;
  }
  return undefined;
}

/**
 * Where an agent's own home and its sandbox needs come from: the operator's installs and logins,
 * or, for an agent a workflow's test scripts, which never launches, none of them.
 */
export type HarnessHomes = {
  sandboxed: typeof sandboxNeeds;
  host: typeof hostHome;
};

export const OPERATOR_HOMES: HarnessHomes = { sandboxed: sandboxNeeds, host: hostHome };

/**
 * A scripted agent's: the home, domains and first-run answers a real one gets, refused where a
 * real one is, but no login copied or required and no executable looked up.
 */
export const SCRIPTED_HOMES: HarnessHomes = {
  sandboxed: async (harness, home, model) => {
    const needs = sandboxedOrThrow(harness);
    const command = harnessSpec(harness as Harness).interactive().argv[0]!;
    return {
      ...ownHome(harness as Harness, needs, home, {}),
      seed: [],
      secrets: {},
      domains: needs.domains(model),
      ...(needs.shortDirectory ? { shortDirectory: needs.shortDirectory } : {}),
      ...(needs.sharedWrites ? { sharedWrites: needs.sharedWrites() } : {}),
      ...(needs.localPorts ? { localPorts: true as const } : {}),
      command,
      executable: join("/scripted", command),
      reads: [],
    };
  },
  host: (harness, home) => ({
    ...ownHome(harness as Harness, hostHomed(harness), home, {}),
    seed: [],
  }),
};
