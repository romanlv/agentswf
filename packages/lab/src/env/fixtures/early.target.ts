import { defineTarget } from "../index";
import early from "./app/early";

// Imports its workflow statically, as a target.ts must not: the mocks would miss what it took.
export default defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./app/early"),
  setup: () => ({ evidence: () => ({ values: { loaded: early !== undefined } }) }),
});
