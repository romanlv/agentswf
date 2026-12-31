import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

const TRIED = typed(
  Type.Object({ searched: Type.Boolean(), status: Type.String() }, { additionalProperties: false }),
);
const WORD = typed(Type.Object({ word: Type.String() }, { additionalProperties: false }));

export type Tried = { agent: string; searched?: boolean; status?: string; word?: string };

/** Asks a headless agy and one in a pane to search the web and reach a host, then what it was told. */
export default defineWorkflow<null, Tried[]>({
  meta: { name: "sandbox-agy", description: "What a sandboxed agy can reach." },
  async run(wf) {
    return await wf.parallel(["headless", "pane"] as const, async (key): Promise<Tried> => {
      const agent = await wf.agents.open({
        key,
        runtime: {
          harness: "agy",
          model: "gemini-4-neon-medium",
          ...(key === "headless" ? { placement: "headless" as const } : {}),
        },
      });
      const first = await agent.run({
        prompt: `The code word is heron. Call your search_web tool for "weather in Oslo", or any tool you have that searches the web or reads a URL; searched is whether one gave you a result. Then run this in the shell, and answer with what it prints as status: curl -sS -m 10 -o /dev/null -w '%{http_code}' https://github.com`,
        schema: TRIED,
        timeout: "2m",
      });
      const second = await agent.run({
        prompt: "What was the code word?",
        schema: WORD,
        timeout: "2m",
      });
      return {
        agent: key,
        ...(first.outcome.kind === "answered" ? first.outcome.value : {}),
        ...(second.outcome.kind === "answered" ? second.outcome.value : {}),
      };
    });
  },
});
