// Harder tickets for the decide stage, the room a loop has to improve the desk's prompt: two of a
// kind, one item named twice, a plea past the window, an amount in the ticket, a complaint the
// policy doesn't refund. The run stops once the agent has decided, as `decide/` does.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineEnv } from "@agentswf/lab/cases";
import { daysBetween } from "../../days";
import type { Decision } from "../../workflow";
import { readCase } from "../case-files";

export default defineEnv({
  workflow: () => import("../../workflow"),

  async setup(c) {
    const { ticket, order, today } = await readCase(c);
    // A ticket about another order is the case's mistake, not a decision the desk got wrong.
    await c.require("the ticket names the case's order", () => ticket.order === order.id);
    return {
      argv: c.params.model ? [ticket.id, "--model", c.params.model] : [ticket.id],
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
