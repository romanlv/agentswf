// The whole workflow on one ticket: the helpdesk answers from the case's ticket, the shop from its
// order and day. The agent is real; no money moves and no reply is sent.

import { defineTrial } from "@agentswf/lab";
import * as shop from "../../shop";
import { readCase } from "../case-files";

export default defineTrial({
  version: "1.0.0",
  workflow: () => import("../../workflow"),
  sandbox: "workflow",
  agentReach: { network: [] },
  timeout: "5m",

  async setup(trial) {
    const { ticket, order, today } = await readCase(trial);

    // #region fakes
    trial.mockFetch({
      "GET https://helpdesk.example/api/tickets/:id": () => Response.json(ticket),
      "POST https://helpdesk.example/api/tickets/:id/replies": () =>
        new Response(null, { status: 201 }),
    });
    trial.mock("shop", shop, {
      findOrder: async () => order,
      refund: async () => {},
      today: () => today,
    });
    // #endregion fakes

    return { argv: [ticket.id] };
  },
});
