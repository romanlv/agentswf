import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  boxNeeds,
  HARNESSES,
  type Harness,
  HOME_ENV,
  harnessState,
  isAbsent,
} from "@agentswf/harness";
import { type HarnessSandboxNeeds, resolveRunBox, type SandboxProviders } from "@agentswf/sandbox";
import { CONTROL_PLANE_ROOT } from "./control-plane";
import { messageOf } from "./errors";
import { coordinatorDir, machinePaths } from "./machine";
import type { RunCommand } from "./run-command";
import { type CredentialLocks, type SeededHome, seedHome } from "./sandbox-homes";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What marks an `awf run` as one `awf run --in` started inside its box: JSON, `{ "webSearch": true }`
 * where the box keeps the agents' web tools, and `unlogged`, why each harness's login stayed out.
 * Not the operator's to set.
 */
export const BOX_ENV = "AWF_BOX";

type Box = { webSearch: boolean; unlogged: Record<string, string> };

/** The box a process with `environment` runs in, as `--in` marked it; absent outside one. */
export function boxOf(environment: Environment): Box | undefined {
  const marked = environment[BOX_ENV];
  if (marked === undefined) return undefined;
  try {
    const { webSearch, unlogged } = JSON.parse(marked) as {
      webSearch?: unknown;
      unlogged?: unknown;
    };
    return {
      webSearch: webSearch === true,
      unlogged:
        typeof unlogged === "object" && unlogged !== null
          ? Object.fromEntries(
              Object.entries(unlogged).filter(
                (e): e is [string, string] => typeof e[1] === "string",
              ),
            )
          : {},
    };
  } catch {
    return { webSearch: false, unlogged: {} };
  }
}

export type BoxOptions = {
  providers: SandboxProviders;
  environment: Environment;
  /** The operator's home. */
  home: string;
  /** The command that runs this awf, which the box runs again with the run's options. */
  self: readonly string[];
};

/** A box made ready: the command to run, and what undoes it once that has ended. */
export type PreparedBox = {
  argv: string[];
  /** Where it starts: a folder of the box's own, not the run's working directory. */
  cwd: string;
  env: Record<string, string>;
  /** The harnesses whose logins went in. */
  logins: Harness[];
  /** Writes refreshed credentials back, then removes the box's folders. Each failure is said. */
  finish(): Promise<string[]>;
};

/**
 * Makes the box `command.in` names ready: its folder in `~/.awf/boxes`, with a home holding each
 * harness login the operator has, copied in as a sandboxed agent's is; a control root of its own;
 * and the provider's command around this awf, run again with the same run.
 */
export async function prepareBox(command: RunCommand, options: BoxOptions): Promise<PreparedBox> {
  const { environment, home, providers } = options;
  await mkdir(command.runRoot, { recursive: true });
  const runRoot = await realpath(command.runRoot);
  const machine = machinePaths(home);
  const { provider, sandbox } = await resolveRunBox(command.in, {
    cwd: command.cwd,
    runRoot,
    machineRoot: machine.root,
    machineOwn: [
      machine.callers,
      machine.sandboxes,
      machine.skills,
      machine.herdr,
      machine.coordinator,
      machine.boxes,
    ],
    providers,
    home,
    harnessState: Object.values(harnessState(environment)),
    controlRoot: CONTROL_PLANE_ROOT,
    coordinatorRoot: coordinatorDir(home, environment),
  });
  const box = providers.installed[provider]?.box;
  if (!box) throw new Error(`the ${provider} provider cannot hold a whole run`);

  await mkdir(machine.boxes, { recursive: true, mode: 0o700 });
  const directory = join(await realpath(machine.boxes), randomUUID());
  const boxHome = join(directory, "home");
  const bin = join(directory, "bin");
  // Where the provider starts, empty: srt guards `.git/hooks` and the like beneath its own working
  // directory, and the folders above them, so a run started in its `--cwd` could never `git init`
  // there. The run inside works in `--cwd` all the same.
  const start = join(directory, "start");
  // Short, as the engine's sockets need, and the box's own: the operator's runs keep their doors
  // in `/tmp`. Its temp folder too, where srt binds its own socket.
  const controlRoot = await mkdtemp(
    join(existsSync("/private/tmp") ? "/private/tmp" : "/tmp", "awf-box-"),
  );
  const temp = join(controlRoot, "tmp");
  for (const dir of [boxHome, bin, start, join(temp, "npm")]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const seeded: SeededHome[] = [];
  const locks: CredentialLocks = new Map();
  const finish = async (): Promise<string[]> => {
    const failures: string[] = [];
    for (const home of seeded) await home.writeBack().catch((e) => failures.push(messageOf(e)));
    await rm(directory, { recursive: true, force: true });
    await rm(controlRoot, { recursive: true, force: true });
    return failures;
  };
  try {
    const env: Record<string, string> = {};
    const harnesses: HarnessSandboxNeeds[] = [];
    const logins: Harness[] = [];
    const unlogged: Record<string, string> = {};
    for (const harness of Object.keys(HARNESSES) as Harness[]) {
      const needs = await boxNeeds(harness, boxHome, environment);
      const state = harnessState({ HOME: boxHome })[harness];
      // Where the operator's environment moved a harness's state, the box moves it back.
      Object.assign(env, { [HOME_ENV[harness]]: state });
      if (isAbsent(needs)) {
        unlogged[harness] = needs.absent;
        continue;
      }
      await mkdir(dirname(state), { recursive: true, mode: 0o700 });
      seeded.push(
        await seedHome(state, join(directory, `staging-${harness}`), needs, sandbox.cwd, locks),
      );
      if (needs.shortDirectory) {
        const short = join(controlRoot, harness);
        await mkdir(short, { mode: 0o700 });
        env[needs.shortDirectory] = short;
      }
      // By its name, as the engine inside finds it: one link straight to the executable, where
      // the operator's `PATH` may reach it through links the box does not read.
      await symlink(needs.executable, join(bin, needs.command));
      Object.assign(env, needs.env, needs.secrets);
      harnesses.push(needs);
      logins.push(harness);
    }
    const workflowFile = await realpath(resolve(command.shellCwd, command.workflowFile));
    const toolchain = unique([
      ...awfReads(options.self),
      ...workflowReads(workflowFile),
      ...(command.values ? [await realpath(command.values.file)] : []),
    ]);
    const prefix = await box(sandbox, {
      directory,
      runRoot,
      controlRoot,
      toolchain,
      harnesses,
      deadline: { unixMilliseconds: Date.now() + PROBE_MS },
    });
    return {
      argv: [...prefix, ...options.self, ...innerArgv(command, runRoot, workflowFile)],
      cwd: start,
      env: {
        ...passed(environment),
        ...env,
        HOME: boxHome,
        PATH: [bin, environment.PATH].filter(Boolean).join(":"),
        TMPDIR: temp,
        CLAUDE_CODE_TMPDIR: temp,
        // zsh writes a here-document's file under `TMPPREFIX`, `/tmp/zsh` unless told; macOS's
        // bash 3.2 writes it in `/var/tmp` whatever `TMPDIR` says. Both are denied (X22).
        SHELL: "/bin/zsh",
        TMPPREFIX: join(temp, "zsh"),
        npm_config_cache: join(temp, "npm"),
        AWF_CONTROL_ROOT: controlRoot,
        [BOX_ENV]: JSON.stringify({
          ...(sandbox.webSearch ? { webSearch: true } : {}),
          ...(Object.keys(unlogged).length > 0 ? { unlogged } : {}),
        }),
      },
      logins,
      finish,
    };
  } catch (error) {
    await finish();
    throw error;
  }
}

/** How long the provider's first check of itself may take. */
const PROBE_MS = 60_000;

/**
 * The operator's environment, less what points at the operator's own places outside the box: the
 * Herdr session and coordinator sockets, the config `HOME` would otherwise give, and a launch's id.
 */
function passed(environment: Environment): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !NOT_PASSED.has(entry[0]) && !entry[0].startsWith("XDG_"),
    ),
  );
}

const NOT_PASSED = new Set([
  "AWF_COORDINATOR_DIR",
  "AWF_HERDR_SESSION",
  "AWF_LAUNCH",
  "AWF_WAKER_LOGINS",
  "HERDR_SOCKET_PATH",
  "HERDR_PANE_ID",
  "HERDR_ENV",
  "HERDR_CONFIG_PATH",
  "GIT_CONFIG_GLOBAL",
]);

/** The `awf run` inside: the same run, its paths absolute, with nothing a box cannot hold. */
function innerArgv(command: RunCommand, runRoot: string, workflowFile: string): string[] {
  return [
    "run",
    ...(command.json ? ["--json"] : []),
    ...(command.quiet ? ["--quiet"] : []),
    ...(command.timeout === undefined ? [] : ["--timeout", command.timeout]),
    "--run-root",
    runRoot,
    "--cwd",
    command.cwd,
    ...(command.id === undefined ? [] : ["--id", command.id]),
    ...(command.continueId === undefined ? [] : ["--id", command.continueId, "--continue"]),
    ...(command.fromStage === undefined ? [] : ["--from-stage", command.fromStage]),
    ...(command.values ? ["--values", command.values.file] : []),
    workflowFile,
    "--",
    ...command.workflowArgs,
  ];
}

/**
 * The command that runs this awf: its interpreter, the options it was started with, a preload's
 * path made absolute, and its file.
 */
export function selfCommand(): string[] {
  const options: string[] = [];
  const given = process.execArgv;
  for (let index = 0; index < given.length; index++) {
    const option = given[index]!;
    options.push(option);
    if ((option === "--preload" || option === "-r") && given[index + 1] !== undefined) {
      options.push(resolve(given[++index]!));
    }
  }
  if (!options.includes("--no-env-file")) options.unshift("--no-env-file");
  return [process.execPath, ...options, process.argv[1]!];
}

/**
 * What the box reads of the awf it runs: bun's install; for each file of `self`, its awf checkout's
 * packages and installs when it is one, never that checkout's root, which holds `.env`, nor its
 * `examples/`, which hold datasets; else the `node_modules` it is installed in, else its folder.
 */
export function awfReads(self: readonly string[], engine: string = import.meta.dir): string[] {
  const reads = [dirname(dirname(realpathSync(self[0]!)))];
  const files = [...self.slice(1).filter((arg) => isAbsolute(arg) && existsSync(arg)), engine];
  for (const file of files) {
    let at = realpathSync(file);
    if (!lstatSync(at).isDirectory()) at = dirname(at);
    const checkout = above(
      at,
      (dir) => existsSync(join(dir, "packages")) && existsSync(join(dir, "package.json")),
    );
    if (checkout) {
      for (const entry of CHECKOUT_READS) {
        if (existsSync(join(checkout, entry))) reads.push(join(checkout, entry));
      }
      continue;
    }
    const modules = above(at, (dir) => dir.endsWith("/node_modules"));
    reads.push(modules ?? at);
  }
  return unique(reads);
}

const CHECKOUT_READS = [
  "packages",
  "node_modules",
  // The examples' install, which a project under examples/ links; not their datasets.
  "examples/node_modules",
  "package.json",
  "tsconfig.json",
  "bunfig.toml",
];

/**
 * What the workflow's imports need beside its folder: each installed package a `node_modules` at
 * or above it links elsewhere, by its real path, as a workspace's packages are, and a linked
 * `node_modules` whole.
 */
export function workflowReads(workflowFile: string): string[] {
  const found = [dirname(workflowFile)];
  for (let at = dirname(workflowFile); ; at = dirname(at)) {
    const modules = join(at, "node_modules");
    if (existsSync(modules)) {
      if (lstatSync(modules).isSymbolicLink()) found.push(realpathSync(modules));
      const look = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const entry = join(dir, name);
          if (name.startsWith("@")) look(entry);
          else if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) {
            found.push(realpathSync(entry));
          }
        }
      };
      try {
        look(modules);
      } catch {
        // A broken link in an install is the install's to report, at import.
      }
    }
    if (dirname(at) === at) break;
  }
  return unique(found);
}

function above(from: string, matches: (dir: string) => boolean): string | undefined {
  for (let at = from; ; at = dirname(at)) {
    if (matches(at)) return at;
    if (dirname(at) === at) return undefined;
  }
}

/**
 * `awf run --in`: the box made ready, this awf run again inside it with the run's options, its
 * output passed through as it comes, and on its exit, refreshed credentials written back and the
 * box removed. Exits as the run inside did.
 */
export async function runIn(
  command: RunCommand,
  options: BoxOptions & {
    stderr: (text: string) => void;
    signal?: AbortSignal;
    /** Where the run inside writes: this process's own output, unless a test drops it. */
    output?: "inherit" | "ignore";
  },
): Promise<number> {
  const box = await prepareBox(command, options);
  let exitCode: number;
  try {
    const child = Bun.spawn(box.argv, {
      cwd: box.cwd,
      env: box.env,
      stdio: ["inherit", options.output ?? "inherit", options.output ?? "inherit"],
    });
    // A signal this process takes goes on to the run inside, which ends as it would on its own.
    const forward = () => {
      const reason = options.signal?.reason;
      child.kill(typeof reason === "string" ? (reason as NodeJS.Signals) : "SIGTERM");
    };
    options.signal?.addEventListener("abort", forward, { once: true });
    try {
      exitCode = await child.exited;
    } finally {
      options.signal?.removeEventListener("abort", forward);
    }
  } finally {
    for (const failure of await box.finish()) options.stderr(`awf: ${failure}`);
  }
  return exitCode;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
