import { readAgent } from "agentswf/definitions";
import { defineWorkflow, Tick } from "agentswf/workflow";

// #region read
/** What the agent is told is in `reporter.md`. */
export const reporter = readAgent(new URL("./reporter.md", import.meta.url), {
  events: { report: { input: Tick } },
});
// #endregion read

/**
 * Turned on once, with `awf schedule add examples/standup/workflow.ts`, then `awf tick` starts a run
 * each weekday morning. Its report is posted, and read with `awf inbox`.
 */
// #region workflow
export default defineWorkflow({
  meta: { name: "standup", description: "Say what changed in the repository." },
  schedules: { "team-morning": { cron: "0 9 * * MON-FRI" } },
  file: import.meta.path,
  async run(wf) {
    const due = wf.scheduled;
    if (!due) return wf.stop("try it: awf schedule run examples/standup/workflow.ts team-morning");

    const team = await wf.participants.connect({ key: "team" });
    await wf.stage("report", async () => {
      const agent = await wf.agents.open({ key: "reporter", ...reporter.open });
      const { outcome } = await agent.run(reporter.turn("report", due));
      await team.post(outcome.answered ? outcome.value : outcome.reason);
    });
    return { since: due.since };
  },
});
// #endregion workflow
