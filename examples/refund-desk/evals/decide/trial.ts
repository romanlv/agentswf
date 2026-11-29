// The decide stage alone: the case gives the read stage's value, so no helpdesk or shop is
// needed, and the run stops once the agent has decided. A prompt change is checked here, on
// many tickets, for the cost of one agent turn each.

import { defineTrial } from "@agentswf/lab";
import { daysBetween } from "../../days";
import type { Decision } from "../../workflow";
import { readCase } from "../case-files";

export default defineTrial({
  version: "1.0.0",
  workflow: () => import("../../workflow"),
  // The desk's agents run in the sandboxes the workflow opens: it works on no repository.
  sandbox: "workflow",
  agentReach: { network: [] },
  timeout: "5m",
  // `--vary model=…` compares the desk's model on the same tickets.
  params: { model: "claude-haiku-5-5" },

  async setup(trial) {
    const { ticket, order, today } = await readCase(trial);
    const daysSinceDelivery = daysBetween(order.deliveredAt, today);

    return {
      argv: [ticket.id, "--model", trial.params.model],
      stages: { read: () => ({ ticket, order, daysSinceDelivery }) },
      until: "decide",
      observe: (_result, { stages }) => {
        const decision = stages.decide as Decision;
        return { action: decision.action, amount: decision.amount };
      },
    };
  },
});
