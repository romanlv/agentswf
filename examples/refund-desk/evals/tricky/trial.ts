// Harder tickets for the decide stage, the room a loop has to improve the desk's prompt: two of a
// kind, one item named twice, a plea past the window, an amount in the ticket, a complaint the
// policy doesn't refund. The run stops once the agent has decided, as `decide/` does.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineTrial } from "@agentswf/lab";
import { daysBetween } from "../../days";
import type { Decision } from "../../workflow";
import { readCase } from "../case-files";

export default defineTrial({
  version: "1.0.0",
  workflow: () => import("../../workflow"),
  // A loop runs code no person wrote: the whole trial runs in the lab's box.
  sandbox: { lab: "srt" },
  agentReach: { network: [] },
  timeout: "5m",
  params: { model: "claude-haiku-5-5" },

  async setup(trial) {
    const { ticket, order, today } = await readCase(trial);
    // A ticket about another order is the case's mistake, not a decision the desk got wrong.
    await trial.require("the ticket names the case's order", () => ticket.order === order.id);
    return {
      argv: [ticket.id, "--model", trial.params.model],
      stages: {
        read: () => ({ ticket, order, daysSinceDelivery: daysBetween(order.deliveredAt, today) }),
      },
      until: "decide",
      observe: (_result, { stages }) => {
        const decision = stages.decide as Decision;
        return { action: decision.action, amount: decision.amount };
      },
      // The decision a right desk makes, from `key/answer/`: `run --answer` checks the key with it.
      answer: (known) => ({
        result: null,
        stages: {
          decide: JSON.parse(readFileSync(join(known.dir, "decision.json"), "utf8")) as Decision,
        },
      }),
    };
  },
});
