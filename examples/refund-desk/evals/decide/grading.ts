import { defineGrading } from "@agentswf/lab";
import type { Decision } from "../../workflow";
import type trial from "./trial";

// Each case's key grades it: its expect checks the decision, read off the decide stage.
export default defineGrading<typeof trial>({
  facts: (record) => {
    const decision = record.stages.decide as Decision;
    return { action: decision.action, amount: decision.amount };
  },
});
