import { defineTarget } from "../index";

export default defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./app/located"),
  setup: () => ({}),
});
