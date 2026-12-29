import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputRecord } from "../packages/contract/src/records";
import {
  resultCommand,
  SCRIPTED_MODELS,
  type ScriptedModel,
  type ScriptedRequest,
  scriptedHomes,
  startScriptedModel,
} from "../packages/harness/src/testing/scripted-model";

// A harness test: schedules end to end on pi and a scripted model. `awf schedule add` and `awf run`
// as an operator types them, then `awf tick` from an environment with only HOME in it, as cron gives,
// until a scheduled start and a `wf.every` have both come. A minute of real time, which is the
// shortest timetable.
const AWF = join(import.meta.dir, "../packages/agentswf/src/awf.ts");

const RUNTIME = `{ harness: pi, model: ${SCRIPTED_MODELS.pi}, placement: headless }`;

const FILES = {
  "reporter.md": `---
runtime: ${RUNTIME}
on:
  - event: report
    do: report
---

## report

Report the number 17. The last report was at {since}.
`,
  "standup.ts": `import { readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow, Tick } from "agentswf/workflow";
import Type from "typebox";

const ANSWER = typed(Type.Object({ answer: Type.Integer() }));
const reporter = readAgent(new URL("./reporter.md", import.meta.url), {
  events: { report: { input: Tick, output: ANSWER } },
});

export default defineWorkflow({
  meta: { name: "standup", description: "Report a number on a schedule." },
  schedules: { soon: { every: "1m" } },
  file: import.meta.path,
  async run(wf) {
    const due = wf.scheduled;
    if (!due) return wf.stop("started by hand");
    const agent = await wf.agents.open({ key: "reporter", ...reporter.open });
    const { outcome } = await agent.run(reporter.turn("report", due));
    return { name: due.name, answer: outcome.answered ? outcome.value.answer : outcome.reason };
  },
});
`,
  "watcher.md": `---
runtime: ${RUNTIME}
on:
  - event: add
    repeat: { every: 1m }
    do: add
---

## add

Add 9 to the number you reported. The time before this was {since}.
`,
  "watch.ts": `import { readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow, Tick } from "agentswf/workflow";
import Type from "typebox";

const ANSWER = typed(Type.Object({ answer: Type.Integer() }));
const watcher = readAgent(new URL("./watcher.md", import.meta.url), {
  events: { add: { input: Tick, output: ANSWER } },
});

export default defineWorkflow({
  meta: { name: "watch", description: "Answers once, then again when its repeat comes." },
  file: import.meta.path,
  events: { "watch.stop": Type.Object({ reason: Type.String() }) },
  async run(wf) {
    const agent = await wf.agents.open({ key: "watcher", ...watcher.open });
    const first = await wf.stage("first", { result: ANSWER }, async () => {
      const { outcome } = await agent.run({ prompt: "Report the number 17.", schema: ANSWER });
      return outcome.answered ? outcome.value : wf.stop(outcome.reason);
    });
    for await (const next of wf.select({
      add: wf.every(watcher.repeat("add")),
      stop: wf.signal("watch.stop"),
    })) {
      if (next.stop) break;
      const { outcome } = await agent.run(watcher.turn("add", next.add));
      return { answers: [first.answer, outcome.answered ? outcome.value.answer : outcome.reason] };
    }
    return null;
  },
});
`,
};

/** The number asked for, and 9 more on the turn that asks for the sum, from the session's history. */
function script(request: ScriptedRequest) {
  if (request.afterToolResult) return { text: "Reported." };
  const prompt = request.userTexts.at(-1) ?? "";
  const reported = /Report the number (\d+)/.exec(request.userTexts.join("\n"))?.[1];
  const adds = /Add 9 to the number/.test(prompt);
  const command = reported && resultCommand(request, { answer: Number(reported) + (adds ? 9 : 0) });
  return command ? { shell: command } : { text: "I was told to report the number 17, and did." };
}

describe("schedules end to end, on pi and a scripted model", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "awf-scheduled-")));
  const project = join(root, "project");
  // A socket's path is short by the system's rule, which a macOS temporary directory is not.
  const sockets = mkdtempSync("/tmp/awf-sockets-");
  let model: ScriptedModel;
  let homes: Record<string, string>;

  beforeAll(async () => {
    model = startScriptedModel(script);
    homes = await scriptedHomes(join(root, "state"), model);
    await mkdir(join(project, ".awf"), { recursive: true });
    for (const [name, text] of Object.entries(FILES)) await writeFile(join(project, name), text);
    // A woken run gets little of its waker's environment: what pi needs is in the project's .env.
    await writeFile(join(project, ".env"), `PI_CODING_AGENT_DIR=${homes.PI_CODING_AGENT_DIR}\n`);
  });

  afterAll(async () => {
    await model.stop();
    await rm(root, { recursive: true, force: true });
    await rm(sockets, { recursive: true, force: true });
  });

  async function awf(argv: string[], env: Record<string, string | undefined>) {
    const child = Bun.spawn([process.execPath, "--no-env-file", AWF, ...argv], {
      cwd: project,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  }

  /** The completed record of each run of `workflow`, newest last. */
  function records(workflow: string) {
    const folder = join(project, ".awf", "runs", workflow);
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .sort()
      .map((id) => join(folder, id, "out.json"))
      .filter(existsSync)
      .map((file) => JSON.parse(readFileSync(file, "utf8")) as OutputRecord)
      .flatMap((record) => (record.outcome === "completed" ? [record] : []));
  }

  test("a scheduled start and a repeat both come, each woken by awf tick", async () => {
    expect(Bun.which("pi")).not.toBeNull();
    const operator = { ...process.env, ...homes, AWF_COORDINATOR_DIR: sockets };

    const added = await awf(["schedule", "add", "standup.ts"], operator);
    expect(added.stderr).toBe("");
    expect(added.stdout).toContain("standup is on");

    const started = await awf(["run", "watch.ts", "--id", "main"], operator);
    expect(started.code).toBe(0);

    const cron = { HOME: homes.HOME, AWF_COORDINATOR_DIR: sockets };
    const ticked: string[] = [];
    const until = Date.now() + 150_000;
    while (records("standup").length === 0 || records("watch").length === 0) {
      if (Date.now() > until) throw new Error(`not done; ticks said:\n${ticked.join("")}`);
      await Bun.sleep(5_000);
      const tick = await awf(["tick", "--all"], cron);
      expect(tick.stderr).toBe("");
      ticked.push(tick.stdout);
    }

    const said = ticked.join("");
    expect(said).toContain("started standup/soon.");
    expect(said).toContain("continued watch/main: timer");

    const [standup] = records("standup");
    expect(standup?.value).toEqual({ name: "soon", answer: 17 });
    // 26 only from the session the first turn made: the woken run resumed it.
    const [watch] = records("watch");
    expect(watch?.value).toEqual({ answers: [17, 26] });
    // The prompts were filled with the time before.
    const prompts = model.requests.flatMap((request) => request.userTexts.slice(-1));
    expect(prompts.some((each) => /The last report was at \d{4}-\d\d-\d\dT/.test(each))).toBe(true);
    expect(prompts.some((each) => /The time before this was \d{4}-\d\d-\d\dT/.test(each))).toBe(
      true,
    );
  }, 200_000);
});
