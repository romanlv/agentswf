import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRunBox } from "../resolve";
import type { SandboxProvider } from "../seam";
import { createSrtProvider, findSrt } from ".";

// A local test: a whole run's box under real srt on this machine, with `sh` for the run. Skipped
// without srt.
const home = realpathSync(homedir());
const harnessState = [join(home, ".claude"), join(home, ".codex"), join(home, ".pi", "agent")];
const found = await findSrt(process.env, harnessState).catch(() => undefined);
const provider = found && (createSrtProvider(found) as SandboxProvider<unknown>);

describe.skipIf(!provider)("a whole run's box under srt", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wf-srt-box-")));
  const canary = join(home, `.awf-srt-box-canary-${crypto.randomUUID()}`);
  afterAll(() => Promise.all([root, canary].map((path) => rm(path, { recursive: true }))));

  test("reads its reach, writes the run root and its own, and nothing hidden, of ~ or elsewhere", async () => {
    const code = join(root, "code");
    const scratch = join(root, "scratch");
    const runRoot = join(root, "runs");
    const directory = join(root, "box");
    const controlRoot = realpathSync(mkdtempSync("/private/tmp/awf-box-test-"));
    const tool = join(root, "tool");
    for (const dir of [join(code, "cases"), scratch, runRoot, directory, join(tool, "bin")]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(code, "w.ts"), "code\n");
    await writeFile(join(code, "cases", "key.md"), "the key\n");
    await writeFile(join(code, ".env"), "SECRET=1\n");
    await writeFile(join(tool, "bin", "tool"), "#!/bin/sh\necho tool ran\n", { mode: 0o755 });
    // A harness reached through a link, as an installer leaves one: run through the box's own.
    await mkdir(join(directory, "bin"));
    await symlink(join(tool, "bin", "tool"), join(directory, "bin", "tool"));
    await writeFile(canary, "home\n");
    const { sandbox } = await resolveRunBox(
      {
        srt: {},
        write: ["."],
        read: [code],
        hide: [join(code, "cases", "key.md"), join(code, ".env")],
      },
      {
        cwd: scratch,
        runRoot,
        machineRoot: join(home, ".awf"),
        harnessState,
        providers: { installed: { srt: provider! } },
      },
    );
    const prefix = await provider!.box!(sandbox, {
      directory,
      runRoot,
      controlRoot,
      toolchain: [],
      harnesses: [{ domains: [], executable: join(tool, "bin", "tool"), reads: [tool] }],
      deadline: { unixMilliseconds: Date.now() + 60_000 },
    });
    const sh = (script: string) => {
      const ran = Bun.spawnSync([...prefix, "/bin/sh", "-c", script], {
        cwd: scratch,
        env: { PATH: `${join(directory, "bin")}:/usr/bin:/bin`, HOME: directory },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { ok: ran.exitCode === 0, out: ran.stdout.toString() };
    };
    try {
      expect(sh(`cat '${join(code, "w.ts")}'`).ok).toBe(true);
      expect(sh(`cat '${join(code, "cases", "key.md")}'`).ok).toBe(false);
      expect(sh(`cat '${join(code, ".env")}'`).ok).toBe(false);
      expect(sh(`cat '${canary}'`).ok).toBe(false);
      expect(sh(`echo x > '${join(scratch, "out.txt")}'`).ok).toBe(true);
      expect(sh(`mkdir -p '${join(runRoot, "w", "r")}'`).ok).toBe(true);
      expect(sh(`echo x > '${join(code, "planted.ts")}'`).ok).toBe(false);
      expect(sh(`echo x > '${join(controlRoot, "sock")}'`).ok).toBe(true);
      expect(sh("echo x > /tmp/awf-srt-box-planted").ok).toBe(false);
      expect(sh("tool").out).toBe("tool ran\n");
    } finally {
      await rm(controlRoot, { recursive: true, force: true });
    }
  }, 120_000);
});
