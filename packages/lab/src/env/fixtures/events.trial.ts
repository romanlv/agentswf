import { defineTrial } from "../index";

export default defineTrial({
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./app/events"),
  setup: () => ({ observe: () => ({}) }),
});
