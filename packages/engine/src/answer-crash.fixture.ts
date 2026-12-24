// One attempt of a run whose agent answers its messages, for `participant-answers.test.ts`:
// `bun answer-crash.fixture.ts {runRoot} {attempt} {before|after|never}`. The process kills itself
// before or after it writes an `answered` line. Each turn adds a line to {runRoot}/turns.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { defineWorkflow, ParticipantReply } from "@agentswf/contract/workflow";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { OPERATOR_ALIASES } from "./operator-aliases";
import type { RunLines } from "./run-lines";
import { openRun } from "./runs";
import { claimLines, future, submit } from "./testing";
import { runWorkflow } from "./workflow-runner";

const [runRoot, attempt, killed] = process.argv.slice(2) as [string, string, string];

const workflow = defineWorkflow({
  meta: { name: "chat", description: "Answers its engineer." },
  file: import.meta.path,
  events: { "engineer:reply": ParticipantReply },
  async run(wf) {
    const engineer = await wf.participants.connect({ key: "engineer", answers: true });
    const agent = await wf.agents.open({ key: "agent", runtime: "codex" });
    for (;;) {
      await wf.receive({ label: "listening" });
      await engineer.answerWith(agent, (messages) => ({ prompt: messages }));
    }
  },
});

const run = await openRun(runRoot, "chat", "k");
const { lines, ops } = await claimLines(run.dir, Number(attempt));
const append = lines.append.bind(lines);
const dying: RunLines = Object.assign(lines, {
  append: async (line: Parameters<RunLines["append"]>[0]) => {
    if (line.kind === "answered" && killed === "before") process.kill(process.pid, "SIGKILL");
    await append(line);
    if (line.kind === "answered" && killed === "after") process.kill(process.pid, "SIGKILL");
  },
});
const adapter = createFakeAdapter({
  harnesses: ["codex"],
  continues: true,
  script: ({ binding }) => ({
    act: async () => {
      appendFileSync(join(runRoot, "turns"), "turn\n");
      await submit(binding!, { answer: "Yes, the same." });
    },
  }),
});
await runWorkflow(workflow, null, {
  runRoot,
  run: { dir: run.dir, id: "k", lines: dying, ops, events: true, park: async () => undefined },
  runtime: { aliases: OPERATOR_ALIASES, host: createSingleSessionHostFactory(adapter) },
  deadline: future(),
}).catch((error: unknown) => {
  if (!String(error).includes("parked")) throw error;
});
