import { readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow, Tick } from "agentswf/workflow";
import Type from "typebox";

const Ready = typed(Type.Object({ url: Type.String() }));
const Closed = typed(Type.Object({ merged: Type.Boolean() }));

// #region agent
export const tester = readAgent(
  new URL("./schedules/tester.md", import.meta.url),
  {
    events: { progress: { input: Tick } },
  },
);
// #endregion agent

/** One run per pull request, which writes a note on its testing until it closes. */
export default defineWorkflow({
  meta: {
    name: "pr-notes",
    description: "Note how the testing of a pull request is going.",
  },
  file: import.meta.path,
  events: { "pr.ready": Ready, "pr.closed": Closed },
  starts: ["pr.ready"],
  async run(wf) {
    const team = await wf.participants.connect({ key: "team" });
    const agent = await wf.agents.open({ key: "tester", ...tester.open });

    // #region repeat
    for await (const next of wf.select({
      progress: wf.every(tester.repeat("progress")),
      closed: wf.signal("pr.closed"),
    })) {
      if (next.closed) break;
      await wf.stage(`progress-${next.progress.id}`, async () => {
        const { outcome } = await agent.run(
          tester.turn("progress", next.progress),
        );
        // A failed turn closes the agent: fail the attempt, and `awf tick` retries this firing.
        if (!outcome.answered) throw new Error(outcome.reason);
        await team.post(outcome.value);
      });
    }
    // #endregion repeat
    return null;
  },
});
