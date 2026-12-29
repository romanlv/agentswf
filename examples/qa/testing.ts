import type { WorkflowContext } from "agentswf/workflow";
import { type Case, linesOf, type Tested, tester } from "./agents";

type ToTest = { url: string; case: Case };
type Reason = "plan.accepted" | "team.retest" | "case.failed";

/**
 * Tests every case, a few at a time, and says how far it is after each. `round` is in each tester's key, so a
 * new round has new testers.
 */
export function testCases(
  wf: WorkflowContext,
  { event, round, cases, url }: { event: Reason; round: string; cases: Case[]; url: string },
  progressed: (now: string) => void,
): Promise<Tested[]> {
  const tested: Tested[] = [];
  const tellProgress = () =>
    progressed(`${tested.length} of ${cases.length} cases are tested so far.\n${linesOf(tested)}`);
  tellProgress();
  return wf.parallel(
    cases,
    async (each, index) => {
      const key = `tester-${round}-${index + 1}`;
      const result = await testCase(wf, key, event, { url, case: each });
      tested.push(result);
      tellProgress();
      return result;
    },
    { concurrency: tester.fields.concurrency },
  );
}

/** A case that doesn't pass gets a second try, by a new tester who isn't led by the first. */
async function testCase(
  wf: WorkflowContext,
  key: string,
  event: Reason,
  input: ToTest,
): Promise<Tested> {
  const { title } = input.case;
  const first = await tryCase(wf, key, event, input);
  if (first?.passed) return { case: title, verdict: "passed", notes: first.notes };

  const second = await tryCase(wf, `${key}-again`, "case.failed", input);
  if (!second) return { case: title, verdict: "not tested", notes: first?.notes ?? "" };
  return { case: title, verdict: second.passed ? "flaky" : "failed", notes: second.notes };
}

/** What one tester found; undefined when it couldn't say. */
async function tryCase(wf: WorkflowContext, key: string, event: Reason, input: ToTest) {
  const agent = await wf.agents.open({ key, ...tester.open });
  const { outcome } = await agent.run(tester.turn(event, input));
  return outcome.answered ? outcome.value : undefined;
}
