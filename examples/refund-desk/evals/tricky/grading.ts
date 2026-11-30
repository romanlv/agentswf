import { better, defineGrading } from "@agentswf/lab";
import type { Ruling } from "../../workflow";
import type target from "./target";

// The facts are the ruling; better is more cases decided right, paired by case, and cost may not
// rise by more than a cent a trial.
export default defineGrading<typeof target>({
  facts: (record) => {
    const ruling = record.stages.decide as Ruling;
    return { action: ruling.action, amount: ruling.amount };
  },
  compare: better.paired({
    primary: "passed",
    guards: [{ metric: "cost", margin: 0.01 }],
  }),
});
