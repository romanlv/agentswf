import { typed } from "agentswf/typebox";
import { defineWorkflow, ParticipantReply } from "agentswf/workflow";
import Type from "typebox";
import { PLAN, TESTED } from "./agents";
import { inTurn } from "./in-turn";
import { plan } from "./plan";
import { answer, meaningOf, report, reporterOf } from "./team";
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
    const askReporter = reporterOf(wf);

    /** The rounds of testing to do, the first one first: saved with the message that asked for it. */
    const todo = wf.state("todo", { rounds: ["first"] });
    const testing = inTurn();
    let progress = "No test is running.";
    const progressed = (now: string) => {
      progress = now;
    };

    async function testAndReport(round: string) {
      const event = round === "first" ? "plan.accepted" : "team.retest";
      const { cases } = await wf.stage("plan", { result: PLAN }, () => {
        progressed("The test cases are being planned.");
        return plan(wf, pr, ticket);
      });
      const results = await wf.stage(`test-${round}`, { result: TESTED }, () =>
        testCases(wf, { event, round, cases, url }, progressed),
      );
      progressed("No test is running.");
      await wf.stage(`report-${round}`, async () => {
        await team.post(await report(askReporter, results));
      });
      todo.set(({ rounds }) => rounds.shift());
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
          await team.post(await answer(askReporter, said, progress));
        if (meaning.includes("team.retest")) {
          await team.post("I'll test it again.");
          todo.set(({ rounds }) => rounds.push(id));
          testing.add(() => testAndReport(id));
        }
      }
    }

    // Side by side, so a question is answered while the testers work.
    for (const round of todo.value.rounds) testing.add(() => testAndReport(round));
    await Promise.race([talkWithTeam(), testing.failure]);
    return { pr };
  },
});
