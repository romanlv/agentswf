// Harder tickets for the decide stage, the room a loop has to improve the desk's prompt: two of a
// kind, one item named twice, a plea past the window, an amount in the ticket, a complaint the
// policy doesn't refund. The run stops once the agent has decided, as `decide/` does.

import { defineTarget } from "@agentswf/lab";
import { daysBetween } from "../../days";
import { readCase } from "../case-files";

export default defineTarget({
  version: "1.0.0",
  workflow: () => import("../../workflow"),
  // A loop runs code no person wrote: the whole trial runs in the lab's box.
  sandbox: { by: "lab", provider: "srt" },
  limits: { workflow: "5m" },
  params: { model: "claude-haiku-5-5" },

  async setup(trial) {
    const { ticket, order, today } = await readCase(trial);
    // A ticket about another order is the case's mistake, not a decision the desk got wrong.
    await trial.require("the ticket names the case's order", () => ticket.order === order.id);
    return {
      argv: [ticket.id, "--model", trial.params.model],
      stubStages: {
        read: () => ({ ticket, order, daysSinceDelivery: daysBetween(order.deliveredAt, today) }),
      },
      stopAfterStage: "decide",
    };
  },
});
