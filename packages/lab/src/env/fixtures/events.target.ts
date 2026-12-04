import { defineTarget, type StartEvent } from "../index";

type Input = {
  /** Runs the plain fixture workflow instead. */
  plain?: boolean;
  event?: StartEvent;
  argv?: string[];
  stopAfter?: string;
  stubs?: Record<string, unknown>;
  /** Puts a Date in the event's data, which JSON can't carry as itself. */
  notJson?: boolean;
};

export default defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  // The plain one, cast: a case that gives it an event is refused before it runs.
  workflow: (trial) =>
    ((trial.input as Input).plain ? import("./app/workflow") : import("./app/events")) as Promise<
      typeof import("./app/events")
    >,
  setup: (trial) => {
    const input: Input = trial.input;
    // Both at once, as a wrong setup would: the lab refuses it.
    return {
      ...(input.event
        ? {
            event: input.notJson
              ? { ...input.event, data: { ticket: new Date(), mode: "plain" } }
              : input.event,
          }
        : {}),
      ...(input.argv ? { argv: input.argv } : {}),
      ...(input.stopAfter ? { stopAfterStage: input.stopAfter } : {}),
      ...(input.stubs ? { stubStages: input.stubs } : {}),
    } as { event: StartEvent };
  },
});
