import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

const Seen = typed(
  Type.Object({ ticket: Type.String(), mode: Type.String() }, { additionalProperties: false }),
);
const Closed = typed(Type.Object({ by: Type.String() }));
const Text = typed(Type.String());

/** Reads its subject from its run id and its start event, as a workflow an event starts does. */
export default defineWorkflow({
  meta: { name: "case-fixture-events", description: "A workflow an event starts." },
  events: { "ticket.seen": Seen, "ticket.closed": Closed },
  starts: ["ticket.seen"],
  file: import.meta.path,
  async run(wf) {
    const started = wf.started;
    if (started?.name !== "ticket.seen") throw new Error("started by no ticket.seen");
    const [first] = await wf.receive();
    const plan = await wf.stage(
      `plan-${started.id}`,
      { result: Text },
      async () => `plan for ${wf.runId}`,
    );
    const mode = started.data.mode;
    if (mode === "signal") await wf.race("closed", { closed: wf.signal("ticket.closed") });
    if (mode === "receive") await wf.receive();
    if (mode === "timer") {
      wf.timer("soon", "0.05s");
      await wf.receive();
    }
    const act = await wf.stage(
      "act",
      { result: Text },
      async () => `acted on ${started.data.ticket}`,
    );
    return {
      runId: wf.runId,
      started: { name: started.name, data: started.data, from: started.from },
      firstReceived: first?.id === started.id,
      plan,
      act,
    };
  },
});
