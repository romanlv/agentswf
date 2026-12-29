import { expect, test } from "bun:test";
import review from "./review";

test("the small catalogue reviews the range it is given, headless", () => {
  const args = review.prepare({ argv: ["--range", "HEAD~1..HEAD"], cwd: "/repo" });
  expect(args).toMatchObject({ range: "HEAD~1..HEAD", runtime: { placement: "headless" } });
});
