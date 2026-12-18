import { typed } from "agentswf/typebox";
import { defineWorkflow, ParticipantReply } from "agentswf/workflow";
import Type from "typebox";
import { PLAN, reporter, TESTED } from "./agents";
import { inTurn } from "./in-turn";
import { plan } from "./plan";
import { answer, meaningOf, report } from "./team";
import { testCases } from "./testing";

const Ready = typed(Type.Object({ pr: Type.Integer(), ticket: Type.String(), url: Type.String() }));
const Closed = typed(Type.Object({ pr: Type.Integer() }));

/**
 * QA of one pull request: plan the cases, test them, and report to the team. The team can talk to it all the
 * while: ask how it is going, or to test again. With nothing to do, it waits with no process.
 */
export default defineWorkflow({
  meta: { name: "qa", description: "Plan, run and report the tests of a pull request." },
  file: import.meta.path,
  events: { "pr.ready": Ready, "pr.closed": Closed, "team:reply": ParticipantReply },
  starts: ["pr.ready"],

  async run(wf) {
    const ready = wf.started;
    if (ready?.name !== "pr.ready") return wf.stop("started by hand: send pr.ready");
    const { pr, ticket, url } = ready.data;
    const team = await wf.participants.connect({ key: "team" });
    const reporterAgent = await wf.agents.open({ key: "reporter", ...reporter.open });

    const rounds = inTurn();
    let progress = "No test is running.";
    const progressed = (now: string) => {
      progress = now;
    };

    async function testAndReport(event: "plan.accepted" | "team.retest", round: string) {
      const { cases } = await wf.stage("plan", { result: PLAN }, () => {
        progressed("The test cases are being planned.");
        return plan(wf, pr, ticket);
      });
      const results = await wf.stage(`test-${round}`, { result: TESTED }, () =>
        testCases(wf, { event, round, cases, url }, progressed),
      );
      progressed("No test is running.");
      await wf.stage(`report-${round}`, async () => {
        await team.post(await report(reporterAgent, results));
      });
    }

    /** Until the pull request is closed. */
    async function talkWithTeam() {
      for await (const next of wf.select(
        { said: wf.signal("team:reply"), closed: wf.signal("pr.closed") },
        { label: "what the team says" },
      )) {
        if (next.closed) return;
        const { id, data: said } = next.said;

        const meaning = await meaningOf(wf, said.text, ticket);
        if (meaning.includes("team.question"))
          await team.post(await answer(reporterAgent, said, progress));
        if (meaning.includes("team.retest")) {
          await team.post("I'll test it again.");
          // Lost if the process dies before the round is done, as the message is taken: they ask again.
          rounds.add(() => testAndReport("team.retest", id));
        }
      }
    }

    // Side by side, so a question is answered while the testers work.
    rounds.add(() => testAndReport("plan.accepted", "first"));
    await Promise.race([talkWithTeam(), rounds.failure]);
    return { pr };
  },
});
