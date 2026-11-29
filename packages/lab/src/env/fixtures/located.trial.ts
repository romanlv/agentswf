import { defineTrial } from "../index";

export default defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./app/located"),
  setup: () => ({ observe: (result) => ({ located: result.located }) }),
});
