import { describe, expect, test } from "bun:test";
import type { ResolvedSandbox, RunBoxContext } from "../seam";
import type { SrtOptions } from ".";
import { boxProfile, checkBoxProfile } from "./profile";

const home = "/Users/op";
const host: SrtOptions = {
  command: ["/opt/node/bin/node", "/opt/srt/cli.js"],
  path: ["/Users/op/.bun/bin"],
  home,
  harnessState: ["/Users/op/.claude", "/Users/op/.codex", "/Users/op/.cursor"],
  toolchain: ["/Users/op/.bun", "/Users/op/.local/bin"],
  probe: false,
};
const box: ResolvedSandbox<unknown> = {
  key: "box",
  cwd: "/Users/op/trial/scratch",
  read: ["/Users/op/repo", "/Users/op/trial/scratch/evals"],
  write: ["/Users/op/trial/scratch"],
  network: ["shop.example"],
  sockets: [],
  webSearch: false,
  hidden: ["/Users/op/repo/.git", "/Users/op/repo/cases/a/key.md"],
  gitdirs: [{ path: "/Users/op/repo/.git", writable: false }],
  environment: {},
};
const context: RunBoxContext = {
  directory: "/Users/op/.awf/boxes/b1",
  runRoot: "/Users/op/trial/runs",
  controlRoot: "/private/tmp/awf-box-x1",
  toolchain: ["/Users/op/.bun", "/Users/op/awf/packages"],
  harnesses: [
    {
      domains: ["chatgpt.com", "*.chatgpt.com"],
      executable: "/Users/op/.codex/packages/standalone/releases/1/bin/codex",
      reads: ["/Users/op/.codex/packages/standalone/releases/1"],
    },
    {
      domains: ["*.cursor.sh"],
      executable: "/Users/op/.local/share/cursor-agent/versions/1/cursor-agent",
      reads: ["/Users/op/.local/share/cursor-agent/versions/1"],
      sharedWrites: ["/private/tmp/cursor-agent-persist-501"],
    },
  ],
  deadline: { unixMilliseconds: Date.now() + 60_000 },
};

describe("a whole run's srt box", () => {
  const profile = boxProfile(box, context, host, ["/Users/op/repo/.git/hooks"]);
  const { denyRead, allowRead, allowWrite, denyWrite } = profile.filesystem;

  test("denies ~ and every hidden path, for reads and writes, and lets no gitdir past them", () => {
    expect(denyRead).toEqual(expect.arrayContaining([home, "/tmp", ...box.hidden]));
    expect(denyWrite).toEqual(expect.arrayContaining(box.hidden));
    expect(allowRead).not.toContain("/Users/op/repo/.git");
    expect(() => checkBoxProfile(profile, host, box)).not.toThrow();
  });

  test("writes its own folder, the run root, the control root and its harnesses' shared folders", () => {
    expect(allowWrite).toEqual([
      "/Users/op/trial/scratch",
      context.directory,
      context.runRoot,
      context.controlRoot,
      "/private/tmp/cursor-agent-persist-501",
    ]);
    // A read path inside a written one stays read-only.
    expect(denyWrite).toContain("/Users/op/trial/scratch/evals");
  });

  test("reads the toolchain, srt's own and each harness's install, and `/tmp` as the link alone", () => {
    expect(allowRead).toEqual(
      expect.arrayContaining([
        ...context.toolchain,
        ...host.toolchain,
        "/Users/op/.codex/packages/standalone/releases/1/bin/codex",
        "/Users/op/.codex/packages/standalone/releases/1",
        "/tmp",
      ]),
    );
  });

  test("reaches the spec's domains and each harness's, and the engine's sockets only", () => {
    expect(profile.network).toEqual({
      allowedDomains: ["shop.example", "chatgpt.com", "*.chatgpt.com", "*.cursor.sh"],
      deniedDomains: [],
      allowUnixSockets: [context.controlRoot],
    });
  });

  test("refused: a path exposing ~, harness state or a key directory, or writing harness state", () => {
    const widened = (field: "allowRead" | "allowWrite", path: string) => () =>
      checkBoxProfile(
        {
          ...profile,
          filesystem: { ...profile.filesystem, [field]: [...profile.filesystem[field], path] },
        },
        host,
        box,
      );
    expect(widened("allowRead", "/Users")).toThrow("would expose ~");
    expect(widened("allowRead", "/Users/op/.codex")).toThrow("harness state");
    expect(widened("allowRead", "/Users/op/.ssh/config")).toThrow(".ssh");
    expect(widened("allowWrite", "/Users/op/.codex/packages")).toThrow("be written");
  });
});
