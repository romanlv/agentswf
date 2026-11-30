import { defineTarget } from "../index";

export default defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  // @ts-expect-error A path that doesn't exist, as a template string tsc can't check would be.
  workflow: () => import("./app/not-there") as Promise<typeof import("./app/early")>,
  setup: () => ({}),
});
