import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

export const FINDINGS = typed(
  Type.Object({
    findings: Type.Array(
      Type.Object({
        file: Type.String(),
        severity: Type.Enum(["blocking", "minor"]),
        problem: Type.String({ description: "what goes wrong, and when" }),
      }),
    ),
  }),
);

/** Each lens has a reviewer of its own, on another vendor's model. */
const REVIEWERS = [
  {
    lens: "correctness",
    look: "wrong behaviour, lost data and missing error handling",
    runtime: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
  },
  {
    lens: "maintainability",
    look: "code that will be hard to change, and changes without a test",
    runtime: { harness: "claude", model: "claude-haiku-5-5", placement: "headless" },
  },
] as const;

export default defineWorkflow({
  meta: {
    name: "parallel-review",
    description: "Two reviewers read the same change at once, each for its own problems.",
  },
  prepare: ({ argv }) => ({ range: argv[0] ?? "main...HEAD" }),
  async run(wf, { range }: { range: string }) {
    const reviews = await wf.parallel(REVIEWERS, async ({ lens, look, runtime }) => {
      const reviewer = await wf.agents.open({ key: lens, runtime });
      const { outcome } = await reviewer.run({
        prompt: `Review \`git diff ${range}\`. Look only for ${look}. Edit nothing.`,
        schema: FINDINGS,
        timeout: "10m",
      });
      // One reviewer without an answer doesn't lose the other's.
      return outcome.answered
        ? { lens, findings: outcome.value.findings, failed: null }
        : { lens, findings: [], failed: outcome.reason };
    });
    return { range, reviews };
  },
  present: ({ reviews }) =>
    reviews
      .flatMap(({ lens, findings, failed }) => [
        `${lens}: ${failed ?? `${findings.length} found`}`,
        ...findings.map(({ severity, file, problem }) => `  ${severity} ${file}: ${problem}`),
      ])
      .join("\n"),
});
