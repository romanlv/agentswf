import { readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow, ParticipantReply } from "agentswf/workflow";
import Type from "typebox";

const Push = typed(Type.Object({ base: Type.String(), head: Type.String() }));
const Merged = typed(Type.Object({ head: Type.String() }));

export const REVIEW = typed(
  Type.Object({
    findings: Type.Array(
      Type.Object({
        id: Type.String({ description: "a short name of its own, such as retry-loses-order" }),
        severity: Type.Enum(["blocker", "minor"]),
        file: Type.String(),
        text: Type.String(),
      }),
    ),
    fixed: Type.Array(Type.String()),
  }),
);

// #region reviewer
/** What it is told, and at which event, is in `reviewer.md`. */
export const reviewer = readAgent(new URL("./reviewer.md", import.meta.url), {
  events: {
    "branch.pushed": { input: Push, output: REVIEW },
    "author.commented": {
      input: typed(Type.Object({ author: Type.String(), text: Type.String() })),
    },
  },
});
// #endregion reviewer

/**
 * One run per branch, which waits between pushes with no process. The reviewer keeps its session, so
 * it knows what it found before.
 */
export default defineWorkflow({
  meta: {
    name: "branch-review",
    description: "Review a branch at every push, until it is merged.",
  },
  file: import.meta.path,
  events: { "branch.pushed": Push, "branch.merged": Merged, "author:reply": ParticipantReply },
  starts: ["branch.pushed"],
  async run(wf) {
    const author = await wf.participants.connect({ key: "author" });
    // #region run
    const agent = await wf.agents.open({ key: "reviewer", ...reviewer.open });

    for (;;) {
      for (const event of await wf.receive({ label: "the next push or comment" })) {
        if (event.name === "branch.merged") return { merged: event.data.head };
        if (event.name === "branch.pushed")
          await wf.stage(`review-${event.id}`, async () => {
            const { outcome } = await agent.run(reviewer.turn("branch.pushed", event.data));
            await author.post(
              outcome.answered ? reviewText(event.data.head, outcome.value) : outcome.reason,
            );
          });
        // #endregion run
        if (event.name === "author:reply")
          await wf.stage(`answer-${event.id}`, async () => {
            const { text, author: name = "The author" } = event.data;
            const { outcome } = await agent.run(
              reviewer.turn("author.commented", { author: name, text }),
            );
            await author.post(outcome.answered ? outcome.value : outcome.reason);
          });
      }
    }
  },
});

function reviewText(head: string, { findings, fixed }: Type.Static<typeof REVIEW>): string {
  const lines = [
    ...findings.map(({ severity, id, file, text }) => `- ${severity} ${id}, ${file}: ${text}`),
    ...fixed.map((id) => `- fixed: ${id}`),
  ];
  const blocked = findings.some(({ severity }) => severity === "blocker");
  return [`${head}: ${blocked ? "not ready" : "no new blocker"}`, ...lines].join("\n");
}
