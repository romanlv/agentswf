// Harder tickets for the decide stage, the room a loop has to improve the desk's prompt: two of a
// kind, one item named twice, a plea past the window, an amount in the ticket, a complaint the
// policy doesn't refund. The run stops once the agent has decided, as `decide/` does.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineEnv } from "@agentswf/lab";
import { daysBetween } from "../../days";
import type { Decision } from "../../workflow";
import { readCase } from "../case-files";

export default defineEnv({
  workflow: () => import("../../workflow"),

  async setup(trial) {
    const { ticket, order, today } = await readCase(trial);
    // A ticket about another order is the case's mistake, not a decision the desk got wrong.
    await trial.require("the ticket names the case's order", () => ticket.order === order.id);
    return {
      argv: trial.params.model ? [ticket.id, "--model", trial.params.model] : [ticket.id],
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
