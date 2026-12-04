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
    const mode = started.data.mode;
    // Made before any wait, as a workflow may hoist it: only a wait on it is past the trial.
    const closed = wf.signal("ticket.closed");
    if (mode === "keep-alive")
      await wf.agents.open({ key: "helper", runtime: "claude", keepAlive: {} });
    let first: { id: string } | undefined;
    if (mode === "select") {
      for await (const next of wf.select({ seen: wf.signal("ticket.seen"), closed })) {
        first = next.seen;
        break;
      }
    } else if (mode === "receive-in-stage") {
      await wf.stage("early", async () => {
        await wf.receive();
      });
    } else [first] = await wf.receive();
    const plan = await wf.stage(
      `plan-${started.id}`,
      { result: Text },
      async () => `plan for ${wf.runId}`,
    );
    if (mode === "signal" || mode === "select") await wf.race("closed", { closed });
    if (mode === "timer") wf.timer("soon", "0.05s");
    if (mode === "receive" || mode === "timer") await wf.receive();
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
