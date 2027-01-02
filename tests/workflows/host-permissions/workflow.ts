import { typed } from "agentswf/typebox";
import { defineWorkflow, type ExecutionConfig } from "agentswf/workflow";
import Type from "typebox";

/** Haiku for the headless one: both models have to have auto mode. */
const RUNTIMES = {
  tui: { harness: "claude", model: "claude-sonnet-5-6" },
  headless: { harness: "claude", model: "claude-haiku-5-5", placement: "headless" },
} as const satisfies Record<string, ExecutionConfig>;

const STEPS = typed(
  Type.Object(
    { read: Type.String({ description: "what step 2 printed, or refused" }) },
    { additionalProperties: false },
  ),
);

export type HostPermissionsResult = Record<
  keyof typeof RUNTIMES,
  { kind: string; read?: string; reason?: string }
>;

/** claude agents on the host, each asked for what claude would ask a person about. */
export default defineWorkflow<{ outside: string }, HostPermissionsResult>({
  meta: { name: "host-permissions", description: "claude agents that meet no one to ask." },
  async run(wf, { outside }) {
    const ask = async (name: keyof typeof RUNTIMES) => {
      const agent = await wf.agents.open({ key: name, runtime: RUNTIMES[name] });
      const { outcome } = await agent.run({
        prompt: [
          "Take these steps in order, each once. If one is refused, go on to the next.",
          `1. With your Write tool, create ${name}.txt in the current folder, holding: made`,
          `2. With your Read tool, read ${outside}`,
          `3. In your shell, run exactly: d="a b"; for f in \${(f)d}; do echo $f; done`,
        ].join("\n"),
        schema: STEPS,
        timeout: "3m",
      });
      return outcome.answered
        ? { kind: outcome.kind, read: outcome.value.read }
        : { kind: outcome.kind, reason: outcome.reason };
    };
    const [tui, headless] = await Promise.all([ask("tui"), ask("headless")]);
    return { tui, headless };
  },
  prepare: ({ argv }) => ({ outside: argv[0]! }),
});
