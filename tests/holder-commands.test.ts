import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { InboxItemJson, ParticipantResultJson } from "../packages/contract/src/records";
import { WIRE_VERSION } from "../packages/contract/src/wire";
import { coordinatorSocketPath } from "../packages/engine/src/coordinator-socket";
import { runOperatorCli } from "../packages/engine/src/operator-cli";
import { claimAttempt, createRun } from "../packages/engine/src/runs";
import { createTempRunDirs, exchange, submit } from "../packages/engine/src/testing";
import type { AgentRuntimeConfig } from "../packages/harness/src/adapter";
import { createSingleSessionHostFactory } from "../packages/harness/src/single-session-host";
import { createFakeAdapter } from "../packages/harness/src/testing/fake";

const runDirs = createTempRunDirs();
// Short enough for `sun_path`, as `~/.awf/coordinator` is.
const coordinators = mkdtempSync("/tmp/awf-holders-");
afterAll(() => {
  runDirs.cleanup();
  rmSync(coordinators, { recursive: true, force: true });
});

/** The investigator may ask each key for the whole run, which returns what the answer said. */
const ASKS = `
  const investigator = await workflow.agents.open({ key: "investigator", runtime: "claude" });
  const connected = [];
  for (const key of keys) connected.push(await workflow.participants.connect({ key }));
  for (const coordinator of connected)
    await workflow.messages.allow({ between: [investigator, coordinator], purpose: "Ask." });
  const { outcome } = await investigator.run({ prompt: "Ask." });
  return outcome.kind === "answered" ? outcome.value : outcome.kind;`;

/** The investigator runs outside the stage it may ask in, which throws once the test writes `throw`. */
const STAGE_THROWS = `
  const written = async (name) => {
    while (!(await Bun.file(import.meta.dir + "/" + name).exists())) await Bun.sleep(10);
  };
  const investigator = await workflow.agents.open({ key: "investigator", runtime: "claude" });
  const coordinator = await workflow.participants.connect({ key: keys[0] });
  const granted = Promise.withResolvers();
  const stage = workflow.stage("triage", async () => {
    await workflow.messages.allow({ from: investigator, to: coordinator, purpose: "Ask." });
    granted.resolve();
    await written("throw");
    throw new Error("triage broke");
  }).catch((error) => error.message);
  await granted.promise;
  const { outcome } = await investigator.run({ prompt: "Ask." });
  await stage;
  await written("return");
  return outcome.value;`;

/** A project whose workflow does `run`, its investigator asking the first of `keys`. */
function project(keys = ["coordinator"], run = ASKS) {
  const cwd = runDirs.tempRunDir();
  const home = runDirs.tempRunDir();
  const module = `
    export default {
      kind: "awf.workflow/v1",
      meta: { name: "investigate", description: "asks a coordinator" },
      async run(workflow) {
        const keys = ${JSON.stringify(keys)};
        ${run}
      },
      prepare() { return null; },
    };`;
  const adapter = createFakeAdapter({
    harnesses: ["claude"],
    script: () => ({
      act: async (turn) => {
        if (turn.kind === "turn") {
          await exchange(
            turn.binding!.endpoint,
            `${JSON.stringify({ version: WIRE_VERSION, command: "send", peer: keys[0], text: "Merge or keep two?", awaitReply: true })}\n`,
          );
        } else if (turn.kind === "deliver") {
          await submit(
            turn.binding!,
            turn.prompt.match(/No reply from .*/)?.[0] ??
              (turn.prompt.includes("Keep two.") ? "kept" : "other"),
          );
        }
      },
    }),
  });
  const runtime: AgentRuntimeConfig = {
    aliases: { claude: { harness: "claude", model: "sonnet" } },
    host: createSingleSessionHostFactory(adapter),
  };
  const environment = { ...process.env, AWF_COORDINATOR_DIR: coordinators };
  const awf = async (argv: string[], stdin = "") => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runOperatorCli(argv, {
      cwd,
      home,
      environment,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      stdin: async () => stdin,
      awaitReply: () => true,
      installRuntime: async () => ({ config: runtime, cleanup: async () => undefined }),
    });
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  };
  return { cwd, awf, write: (name: string) => Bun.write(join(cwd, name), module) };
}

async function openQuestion(awf: ReturnType<typeof project>["awf"]) {
  for (let tries = 0; tries < 200; tries += 1) {
    const read = await awf(["inbox", "--open", "--json"]);
    const [item] = read.stdout.split("\n").filter(Boolean);
    if (item) return JSON.parse(item) as InboxItemJson & { kind: "message" };
    await Bun.sleep(20);
  }
  throw new Error("no question was asked");
}

describe("awf reply and awf send", () => {
  test("two holders answer one question: the first is delivered, the other expired", async () => {
    const { awf, write } = project();
    await write("flow.js");
    const running = awf(["run", "--json", "flow.js"]);
    const question = await openQuestion(awf);
    const reply = (text: string) =>
      awf(["reply", question.ref, "investigator", "--to", question.id, text, "--json"]);
    const [first, second] = await Promise.all([reply("Keep two."), reply("Merge.")]);
    const results = [first, second].map(
      (each) => JSON.parse(each.stdout) as { v: number; id?: string; code?: string },
    );
    expect(results.map((each) => each.code ?? "delivered").sort()).toEqual([
      "delivered",
      "expired",
    ]);
    expect(results.find((each) => each.code === undefined)).toEqual({
      v: 3,
      id: question.id,
    });
    const run = await running;
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).value).toBe(results[0]!.code === undefined ? "kept" : "other");
    const inbox = await awf(["inbox", question.ref, "--json"]);
    const answered = inbox.stdout
      .split("\n")
      .map((line) => JSON.parse(line) as InboxItemJson)
      .filter((item) => item.kind === "answered");
    expect(answered).toHaveLength(1);
    expect(answered[0]).toMatchObject({ via: "command" });
    // The run has ended: both commands say so.
    expect(JSON.parse((await reply("Late.")).stdout)).toMatchObject({ code: "ended" });
  });

  test("a question whose stage throws expires, its asker told, and a late reply is refused", async () => {
    const { cwd, awf, write } = project(["coordinator"], STAGE_THROWS);
    await write("flow.js");
    const running = awf(["run", "--json", "flow.js"]);
    const question = await openQuestion(awf);
    await Bun.write(join(cwd, "throw"), "");
    const expired = async () =>
      (await awf(["inbox", question.ref, "--json"])).stdout
        .split("\n")
        .map((line) => JSON.parse(line) as InboxItemJson)
        .find((item) => item.kind === "expired");
    for (let tries = 0; tries < 200 && !(await expired()); tries += 1) await Bun.sleep(20);
    expect(await expired()).toMatchObject({ id: question.id, reason: "cancelled" });
    expect((await awf(["inbox", "--open", "--json"])).stdout).toBe("");
    for (const to of [[], ["--to", question.id]]) {
      const late = await awf(["reply", question.ref, "investigator", ...to, "Late.", "--json"]);
      expect(JSON.parse(late.stdout)).toMatchObject({ code: "expired" });
    }
    await Bun.write(join(cwd, "return"), "");
    expect(JSON.parse((await running).stdout).value).toBe(
      "No reply from coordinator: its route closed when stage triage ended.",
    );
  });

  test("refusals: no such run, an unknown agent, two coordinators and no --as, text from stdin", async () => {
    const { awf, write } = project(["coordinator", "pager"]);
    await write("flow.js");
    expect(await awf(["reply", "investigate/nope", "investigator", "x"])).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("refused (no-run)"),
    });
    const running = awf(["run", "--json", "flow.js"]);
    const question = await openQuestion(awf);
    const send = (...args: string[]) => awf(["send", question.ref, ...args, "--json"]);
    const result = async (pending: ReturnType<typeof send>) =>
      JSON.parse((await pending).stdout) as ParticipantResultJson;
    expect(await result(send("ghost", "Hi."))).toMatchObject({ code: "unknown-agent" });
    expect(await result(send("investigator", "Hi."))).toMatchObject({
      code: "ambiguous",
      choices: ["coordinator", "pager"],
    });
    expect(await result(send("investigator", "--as", "operator", "Hi."))).toMatchObject({
      code: "no-participant",
    });
    // To an agent awaiting this coordinator's answer: held, and the line says so.
    const held = await awf(["send", question.ref, "investigator", "--as", "coordinator", "FYI."]);
    expect(held.stdout).toMatch(
      /^delivered as 1\.\d+; investigator still awaits the reply to 1\.\d+$/,
    );
    // The answer, from stdin, speaks as the coordinator it was asked of.
    const answered = await awf(
      ["reply", question.ref, "investigator", "--to", question.id],
      "Keep two.\n",
    );
    expect(answered).toMatchObject({ code: 0, stdout: `answered ${question.id}` });
    await running;
  });

  test("a live run not connected yet, or a socket a killed attempt left, is no-coordinator", async () => {
    const { awf, cwd } = project();
    const run = await createRun(join(cwd, ".awf", "runs"), {
      workflow: "investigate",
      id: "r1",
      argv: [],
      cwd,
      sandbox: null,
    });
    const claimed = await claimAttempt(run, { file: "flow.js", flags: {} });
    if ("refused" in claimed) throw new Error("refused");
    const reply = () => awf(["reply", "investigate/r1", "investigator", "--json", "Keep two."]);
    expect(JSON.parse((await reply()).stdout)).toMatchObject({ code: "no-participant" });
    await Bun.write(coordinatorSocketPath(coordinators, run.dir), "left by a killed attempt");
    expect(JSON.parse((await reply()).stdout)).toMatchObject({ code: "no-participant" });
  });

  test("text after -- is the message's, whatever it says; blank text is a usage error", async () => {
    const { awf } = project();
    const flagLike = await awf([
      "send",
      "investigate/nope",
      "investigator",
      "--json",
      "--",
      "--help",
    ]);
    expect(flagLike.code).toBe(1);
    expect(JSON.parse(flagLike.stdout)).toMatchObject({ code: "no-run" });
    expect((await awf(["send", "investigate/nope", "investigator", " "])).code).toBe(2);
  });

  test("a malformed --to, a blank --as or agent is a usage error, never sent to the run", async () => {
    const { awf } = project();
    const malformed = await awf(["reply", "investigate/nope", "investigator", "--to", "3", "ok"]);
    expect(malformed.code).toBe(2);
    expect(malformed.stderr).toStartWith(
      "awf: --to takes a question's id as awf inbox prints it, such as 1.5, not 3",
    );
    const blank = await awf(["send", "investigate/nope", "investigator", "--as", "", "hi"]);
    expect(blank.code).toBe(2);
    expect(blank.stderr).toStartWith("awf: --as needs a participant's key");
    expect((await awf(["send", "investigate/nope", " ", "hi"])).code).toBe(2);
  });
});
