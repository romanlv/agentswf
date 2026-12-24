import { typed } from "agentswf/typebox";
import { defineWorkflow, ParticipantReply, tool } from "agentswf/workflow";
import Type from "typebox";
import { CaseFile } from "./case-file";

export const Opened = typed(Type.Object({ symptom: Type.String() }));
export const CloseInput = typed(Type.Object({ why: Type.String({ minLength: 1 }) }));

/**
 * Story 051's loop: an agent looks into an outage and answers the engineers who write to the run
 * about it, one thread at a time. When they say it is over, the agent calls `close_case`, which only
 * saves the request; the loop closes the case once the agent has answered. The request is a file,
 * `.cases/{run id}.json` under the run's cwd, so a crash keeps it.
 */
export default defineWorkflow({
  meta: {
    name: "case-chat",
    description: "Looks into an outage, and answers the people who write about it.",
  },
  file: import.meta.path,
  events: { "case.opened": Opened, "engineer:reply": ParticipantReply },
  starts: ["case.opened"],
  async run(wf) {
    const opened = wf.started;
    if (opened?.name !== "case.opened") return wf.stop("started by hand: send case.opened");
    const theCase = await CaseFile.open(`${wf.cwd}/.cases/${wf.runId}.json`);
    // #region tool
    const investigator = await wf.agents.open({
      key: "investigator",
      runtime: { harness: "codex", model: "gpt-6-luna", effort: "low", placement: "headless" },
      tools: {
        close_case: tool({
          description: "Close the case, when an engineer says the outage is over.",
          input: CloseInput,
          handler: async ({ why }) => {
            if (theCase.closeRequest) return "It is being closed already.";
            await theCase.requestClose(why);
            return "It will be closed. Say so in your answer.";
          },
        }),
      },
    });
    // #endregion tool
    // #region loop
    const engineer = await wf.participants.connect({ key: "engineer", answers: true });
    await wf.stage("look", async () => {
      const { outcome } = await investigator.run({
        prompt: `Find the likely cause, from this repository: ${opened.data.symptom}`,
      });
      await engineer.post(outcome.answered ? outcome.value : `No cause yet: ${outcome.reason}`);
    });

    for (;;) {
      await wf.receive({ label: "the engineers" });
      await engineer.answerWith(investigator, (messages) => ({
        prompt: `Answer the engineers, who wrote about the outage:\n\n${messages}`,
      }));
      // Before anything else, whatever came of the turn: it may call the tool and then fail.
      const why = theCase.closeRequest;
      if (why) {
        // A question still waiting for its retry is dropped here: the outage it asked about is over.
        await wf.stage("close", () => engineer.post(`Closed: ${why}`));
        return { closed: why };
      }
    }
    // #endregion loop
  },
});
