import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

const Asked = typed(Type.Object({ by: Type.String() }));
const Closed = typed(Type.Object({ merged: Type.Boolean() }));

/** Runs a pull request's checks each time someone asks, until it closes. */
export default defineWorkflow({
  meta: {
    name: "checks",
    description: "Runs a pull request's checks when asked.",
  },
  file: import.meta.path,
  events: {
    "checks.asked": Asked,
    "pr.closed": Closed,
  },
  starts: ["checks.asked"],
  async run(wf) {
    const checker = await wf.agents.open({
      key: "checker",
      runtime: {
        harness: "codex",
        model: "gpt-6-luna",
        effort: "low",
        placement: "headless",
      },
    });
    // #region commit
    const checks = wf.state("checks", { round: 0, wanted: false });

    /** Does what the state says is left to do. */
    async function work() {
      if (!checks.value.wanted) return;
      const round = checks.value.round + 1;
      await wf.stage(`checks-${round}`, async () => {
        const { outcome } = await checker.run({
          prompt: `Run the project's checks, round ${round}.`,
        });
        if (!outcome.answered) wf.stop(outcome.reason); // still wanted: a continue runs it again
      });
      checks.set((s) => {
        s.round = round;
        s.wanted = false;
      });
    }

    await work(); // a round a crash cut short
    for await (const next of wf.select({
      asked: wf.signal("checks.asked"),
      closed: wf.signal("pr.closed"),
    })) {
      if (next.closed) return { rounds: checks.value.round };
      checks.set((s) => {
        s.wanted = true;
      });
      await wf.commitState(); // the request is in the state now: done with the event
      await work();
    }
    // #endregion commit
    return { rounds: checks.value.round };
  },
});
