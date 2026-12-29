import { defineCatalogueReview, type Lens } from "./workflow";

/** A small catalogue to start from. Yours can be read from the pages your team keeps. */
const LENSES: Lens[] = [
  {
    id: "errors",
    page: "errors",
    rules: "- An error is handled or passed on, never swallowed.\n- A retry has a limit.",
  },
  {
    id: "tests",
    page: "tests",
    rules: "- A change in behaviour has a test that fails without it.",
  },
  {
    id: "compatibility",
    page: "compatibility",
    rules: "- Data written by the last release can still be read.",
  },
];

export default defineCatalogueReview({
  name: "catalogue-review",
  description: "Review a diff through a small catalogue of lenses, and verify each finding.",
  lenses: LENSES,
  runtime: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
});
