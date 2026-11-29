import { defineTrial } from "../index";

export default defineTrial({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./app/located"),
  setup: () => ({}),
});
