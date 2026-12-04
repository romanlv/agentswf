import { defineTarget } from "@agentswf/lab";

// The events page's ci-fix, which starts on ci.failed and names each fix's stage by its event.
export default defineTarget({
  version: "1.0.0",
  workflow: () => import("../../events"),
  // #region setup
  setup: (trial) => ({
    event: {
      runId: "42", // wf.runId, as awf emit --id names the run
      name: "ci.failed",
      data: trial.readJson("failed.json"),
      eventId: "first", // as awf emit --event-id gives it
    },
    stopAfterStage: "fix-first", // one fix, ended before ci-fix waits for its next event
  }),
  // #endregion setup
});
