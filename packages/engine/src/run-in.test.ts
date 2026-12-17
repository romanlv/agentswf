import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { RunBoxContext, SandboxProvider, SandboxProviders } from "@agentswf/sandbox";
import { runOperatorCli } from "./operator-cli";
import { parseCommand } from "./run-command";
import { awfReads, boxOf, prepareBox, workflowReads } from "./run-in";
import { openRun } from "./runs";
import { createTempRunDirs, eventProject } from "./testing";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());

const CLI = join(import.meta.dir, "operator-cli.ts");

const LOGIN = {
  tokens: { id_token: "i1", access_token: "a1", refresh_token: "r1", account_id: "acc" },
  last_refresh: "t0",
};

/** An operator: a home with codex logged in, a codex on `PATH`, and a provider that boxes nothing. */
function operator() {
  const home = realpathSync(dirs.tempRunDir());
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify(LOGIN));
  const release = join(home, ".codex", "packages", "standalone", "releases", "1", "bin");
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "codex"), "#!/bin/sh\n");
  chmodSync(join(release, "codex"), 0o755);
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(release, "codex"), join(bin, "codex"));
  const boxed: { box?: unknown; context?: RunBoxContext }[] = [];
  const provider: SandboxProvider<unknown> = {
    environment: () => ({}),
    open: () => Promise.reject(new Error("no sandbox opens here")),
    box: async (box, context) => {
      boxed.push({ box, context });
      return [];
    },
  };
  const providers: SandboxProviders = { installed: { srt: provider } };
  const environment = {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    CODEX_HOME: join(home, ".codex"),
    HERDR_SOCKET_PATH: "/tmp/herdr.sock",
  };
  return { home, providers, environment, boxed, release };
}

async function prepared(spec: object = { srt: {}, write: ["."] }) {
  const op = operator();
  const project = realpathSync(dirs.tempRunDir());
  writeFileSync(join(project, "w.ts"), "export default {};\n");
  const command = parseCommand(["run", "w.ts", "--in", "srt", "--json", "--", "x"], project);
  const box = await prepareBox(
    { ...command, in: spec },
    { ...op, self: [process.execPath, "--no-env-file", CLI] },
  );
  return { ...op, project, box };
}

const auth = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("awf run --in: the box made ready", () => {
  test("runs this awf again inside, with the same run's options and its paths absolute", async () => {
    const { project, box, boxed } = await prepared();
    expect(box.argv).toEqual([
      process.execPath,
      "--no-env-file",
      CLI,
      "run",
      "--json",
      "--run-root",
      join(project, ".awf", "runs"),
      "--cwd",
      project,
      join(project, "w.ts"),
      "--",
      "x",
    ]);
    expect(box.cwd).toBe(join(boxed[0]!.context!.directory, "start"));
    expect(boxed[0]!.context!.runRoot).toBe(join(project, ".awf", "runs"));
    expect(boxed[0]!.context!.toolchain).toContain(project);
    await box.finish();
  });

  test("carries codex's login in a home of the box's own, and no login the operator lacks", async () => {
    const { home, box, boxed, release } = await prepared();
    const boxHome = box.env.HOME!;
    expect(boxHome.startsWith(join(home, ".awf", "boxes"))).toBe(true);
    expect(box.logins).toEqual(["codex"]);
    expect(auth(join(boxHome, ".codex", "auth.json"))).toEqual(LOGIN);
    expect(box.env).toMatchObject({
      CODEX_HOME: join(boxHome, ".codex"),
      CLAUDE_CONFIG_DIR: join(boxHome, ".claude"),
    });
    // What a login check inside says of a login the box did not carry.
    expect(boxOf(box.env)?.unlogged.claude).toStartWith("CLAUDE_CODE_OAUTH_TOKEN (from");
    expect(boxOf(box.env)?.unlogged.codex).toBeUndefined();
    expect(box.env.HERDR_SOCKET_PATH).toBeUndefined();
    expect(box.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    // codex by its name, through one link straight to its executable.
    const bin = box.env.PATH!.split(":")[0]!;
    expect(readlinkSync(join(bin, "codex"))).toBe(join(release, "codex"));
    expect(boxed[0]!.context!.harnesses.map((h) => h.executable)).toEqual([join(release, "codex")]);
    expect(existsSync(box.env.AWF_CONTROL_ROOT!)).toBe(true);
    await box.finish();
    expect(existsSync(boxHome)).toBe(false);
    expect(existsSync(box.env.AWF_CONTROL_ROOT!)).toBe(false);
  });

  test("a token refreshed inside goes back to the operator; a second box's refresh after it does not", async () => {
    const first = await prepared();
    const second = await prepareBox(
      {
        ...parseCommand(["run", "w.ts", "--in", "srt"], first.project),
        in: { srt: {} },
      },
      { ...first, self: [process.execPath, CLI] },
    );
    const refreshed = (box: { env: Record<string, string> }, token: string) => {
      const copy = join(box.env.HOME!, ".codex", "auth.json");
      writeFileSync(
        copy,
        JSON.stringify({
          ...LOGIN,
          tokens: { ...LOGIN.tokens, access_token: token, refresh_token: token },
        }),
      );
    };
    refreshed(first.box, "a2");
    refreshed(second, "a3");
    const operatorFile = join(first.home, ".codex", "auth.json");
    expect(await first.box.finish()).toEqual([]);
    expect(auth(operatorFile).tokens.refresh_token).toBe("a2");
    // The operator's is no longer what the second box copied: its refresh is dropped.
    expect(await second.finish()).toEqual([]);
    expect(auth(operatorFile).tokens.refresh_token).toBe("a2");
  });

  test("a copy changed past a refresh is not written back, and says so", async () => {
    const { home, box } = await prepared();
    writeFileSync(
      join(box.env.HOME!, ".codex", "auth.json"),
      JSON.stringify({ ...LOGIN, tokens: { ...LOGIN.tokens, account_id: "other" } }),
    );
    const failures = await box.finish();
    expect(failures.join("\n")).toContain("changed at tokens.account_id");
    expect(auth(join(home, ".codex", "auth.json"))).toEqual(LOGIN);
  });

  test("the box reads the awf it runs, never its checkout's root, and a workflow's linked packages", () => {
    const reads = awfReads([process.execPath, "--no-env-file", CLI]);
    const checkout = join(import.meta.dir, "..", "..", "..");
    expect(reads).toContain(join(checkout, "packages"));
    expect(reads).not.toContain(checkout);
    expect(reads).not.toContain(join(checkout, "examples"));
    const project = realpathSync(dirs.tempRunDir());
    const elsewhere = realpathSync(dirs.tempRunDir());
    mkdirSync(join(project, "node_modules", "@scope"), { recursive: true });
    symlinkSync(elsewhere, join(project, "node_modules", "@scope", "linked"));
    mkdirSync(join(project, "flows"));
    writeFileSync(join(project, "flows", "w.ts"), "\n");
    expect(workflowReads(join(project, "flows", "w.ts"))).toEqual([
      join(project, "flows"),
      elsewhere,
    ]);
  });
});

describe("awf run --in, end to end with a provider that boxes nothing", () => {
  const WORKFLOW = `import { defineWorkflow } from "agentswf/workflow";
export default defineWorkflow({
  meta: { name: "inbox", description: "Says where it ran." },
  file: import.meta.path,
  async run() {
    return process.env.AWF_BOX === undefined ? "outside" : "inside";
  },
});
`;

  test("the run inside is marked boxed, and the box is gone after", async () => {
    const op = operator();
    const { root, file } = eventProject(dirs, "inbox.ts", WORKFLOW);
    const runRoot = join(root, ".awf", "runs");
    const awf = (argv: string[], extra: Record<string, string> = {}) =>
      runOperatorCli(argv, {
        home: op.home,
        environment: { ...process.env, ...op.environment, ...extra },
        self: [process.execPath, "--no-env-file", CLI],
        boxProviders: async () => op.providers,
        boxOutput: "ignore",
        stdout: () => undefined,
        stderr: () => undefined,
      });
    expect(
      await awf(["run", "--in", "srt", "--quiet", file, "--id", "r", "--run-root", runRoot]),
    ).toBe(0);
    const run = await openRun(runRoot, "inbox", "r");
    expect(run.record.boxed).toBe(true);
    expect(JSON.parse(readFileSync(join(run.dir, "out.json"), "utf8")).value).toBe("inside");
    expect(existsSync(join(op.home, ".awf", "boxes"))).toBe(true);
    expect(readdirSync(join(op.home, ".awf", "boxes"))).toEqual([]);
    // Inside a box, --in is refused: boxes do not nest.
    expect(await awf(["run", "--in", "srt", file], { AWF_BOX: "{}" })).toBe(2);
  }, 60_000);
});
