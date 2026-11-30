import { defineGrading } from "@agentswf/lab";
import type { Ruling } from "../../workflow";
import type target from "./target";

// Each case's key grades it: its expect checks the ruling, read off the decide stage.
export default defineGrading<typeof target>({
  facts: (record) => {
    const ruling = record.stages.decide as Ruling;
    return { action: ruling.action, amount: ruling.amount };
  },
});
