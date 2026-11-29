import { better, defineGrading } from "@agentswf/lab";

// Better is more cases decided right, paired by case; cost may not rise by more than a cent a
// trial.
export default defineGrading({
  compare: better.paired({
    version: "1.0.0",
    primary: "passed",
    guards: [{ metric: "cost", margin: 0.01 }],
  }),
});
