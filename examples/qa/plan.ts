import type { WorkflowContext } from "agentswf/workflow";
import { type Case, MOST, planner } from "./agents";

/** A plan the testers can use. One that isn't is sent back, twice at most. */
export async function plan(wf: WorkflowContext, pr: number, ticket: string) {
  const agent = await wf.agents.open({ key: "planner", ...planner.open });

  let turn = planner.turn("pr.ready", { pr, ticket, most: MOST });
  for (let sent = 1; ; sent++) {
    const { outcome } = await agent.run(turn);
    if (!outcome.answered) return wf.stop(`no plan: ${outcome.reason}`);

    const problems = problemsOf(outcome.value.cases);
    if (problems.length === 0) return outcome.value;
    if (sent === 3) return wf.stop(`no good plan: ${problems.join("; ")}`);
    turn = planner.turn("plan.rejected", { problems });
  }
}

function problemsOf(cases: Case[]): string[] {
  const problems: string[] = [];
  if (cases.length === 0) problems.push("it has no case");
  if (cases.length > MOST) problems.push(`it has ${cases.length} cases; the most is ${MOST}`);

  const ids = cases.map(({ id }) => id);
  for (const [index, id] of ids.entries())
    if (ids.indexOf(id) < index) problems.push(`${id} is there twice`);
  return problems;
}
