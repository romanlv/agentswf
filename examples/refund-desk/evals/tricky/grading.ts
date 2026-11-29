import { better, defineGrading } from "@agentswf/lab";
import type { Decision } from "../../workflow";
import type trial from "./trial";

// The facts are the decision; better is more cases decided right, paired by case, and cost may not
// rise by more than a cent a trial.
export default defineGrading<typeof trial>({
  facts: (record) => {
    const decision = record.stages.decide as Decision;
    return { action: decision.action, amount: decision.amount };
  },
  compare: better.paired({
    version: "1.0.0",
    primary: "passed",
    guards: [{ metric: "cost", margin: 0.01 }],
  }),
});
