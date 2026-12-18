// What the code gives each agent, and what it answers. When it acts, and what it is told, is in its .md.
import { readAgent, readRouter } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import Type from "typebox";

const Case = Type.Object({
  id: Type.String(),
  title: Type.String(),
  steps: Type.Array(Type.String()),
});
export type Case = Type.Static<typeof Case>;

export const PLAN = typed(Type.Object({ cases: Type.Array(Case) }));
export const RESULT = typed(Type.Object({ passed: Type.Boolean(), notes: Type.String() }));

const Tested = Type.Object({
  case: Type.String(),
  verdict: Type.Enum(["passed", "flaky", "failed", "not tested"]),
  notes: Type.String(),
});
export type Tested = Type.Static<typeof Tested>;
export const TESTED = typed(Type.Array(Tested));

export function linesOf(results: Tested[]): string {
  return results.map((each) => `- ${each.verdict}: ${each.case}`).join("\n");
}

/** The most cases a plan may have. */
export const MOST = 8;

export const planner = readAgent(new URL("./planner.md", import.meta.url), {
  events: {
    "pr.ready": {
      input: typed(
        Type.Object({ pr: Type.Integer(), ticket: Type.String(), most: Type.Integer() }),
      ),
      schema: PLAN,
    },
    "plan.rejected": {
      input: typed(Type.Object({ problems: Type.Array(Type.String()) })),
      schema: PLAN,
    },
  },
});

const ToTest = { input: typed(Type.Object({ url: Type.String(), case: Case })), schema: RESULT };
// #region tester
export const tester = readAgent(new URL("./tester.md", import.meta.url), {
  fields: typed(Type.Object({ account: Type.String(), concurrency: Type.Integer({ minimum: 1 }) })),
  events: { "plan.accepted": ToTest, "team.retest": ToTest, "case.failed": ToTest },
});
// #endregion tester

export const reporter = readAgent(new URL("./reporter.md", import.meta.url), {
  events: {
    "cases.tested": { input: typed(Type.Object({ results: Type.Array(Tested) })) },
    "team.question": {
      input: typed(
        Type.Object({ author: Type.String(), text: Type.String(), progress: Type.String() }),
      ),
    },
  },
});

// #region message
export const message = readRouter(new URL("./message-router.md", import.meta.url), {
  on: "team:reply",
  input: typed(Type.Object({ text: Type.String(), ticket: Type.String() })),
  emits: ["team.question", "team.retest"],
});
// #endregion message
