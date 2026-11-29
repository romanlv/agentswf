import { defineTrial } from "../index";

export default defineTrial({
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./app/located"),
  setup: () => ({ observe: (result) => ({ located: result.located }) }),
});
