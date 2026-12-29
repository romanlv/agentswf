import { typed } from "agentswf/typebox";
import {
  type Duration,
  defineWorkflow,
  ParticipantReply,
} from "agentswf/workflow";
import Type from "typebox";
import { Ledger } from "./ledger";

/**
 * A question for the engineer, how long to wait before each nudge, how long a "later" puts the
 * next one off, and how many nudges before giving up: `"4h"`, `"1d"` and 3 in earnest.
 */
export const Asked = typed(
  Type.Object({
    question: Type.String(),
    nudgeAfter: Type.String(),
    putOff: Type.String(),
    maxNudges: Type.Number(),
  }),
);

export const Nudge = typed(Type.Object({ text: Type.String() }));

/**
 * A question waits for the engineer's answer, nudging while it
 * waits. The next nudge's time lives in the run's ledger, and the select's `nudge` branch reads it
 * at each wait: a nudge sets the next one, a reply of "later" moves it, and an answer clears it. No
 * timer per nudge, no name per move, no stale nudge to ignore. The ledger is a file,
 * `.nudges/{run id}.json` under the run's cwd, so a parked run reads it again when it wakes.
 */
export default defineWorkflow({
  meta: {
    name: "nudges",
    description: "Asks the engineer a question, nudging until it is answered.",
  },
  file: import.meta.path,
  events: { "question.asked": Asked, "engineer:reply": ParticipantReply },
  starts: ["question.asked"],
  async run(wf) {
    const asked = wf.started;
    if (asked?.name !== "question.asked")
      return wf.stop("started by hand: send question.asked");
    const { question, nudgeAfter, putOff, maxNudges } = asked.data;
    const ledger = await Ledger.open(`${wf.cwd}/.nudges/${wf.runId}.json`, () =>
      wf.after(nudgeAfter as Duration),
    );
    const engineer = await wf.participants.connect({ key: "engineer" });
    await wf.stage("ask", () => engineer.post(question));
    const writer = await wf.agents.open({
      key: "writer",
      runtime: {
        harness: "codex",
        model: "gpt-6-luna",
        effort: "low",
        placement: "headless",
      },
    });
    // #region select
    for await (const next of wf.select(
      {
        reply: wf.signal("engineer:reply"),
        nudge: wf.at(() => ledger.nextNudge()),
      },
      { label: () => `awaiting an answer, ${ledger.nudges} nudged` },
    )) {
      if (next.reply) {
        // A stand-in for reading a reply: one that starts "later" asks for time.
        if (/^later\b/i.test(next.reply.data.text.trim())) {
          await ledger.putOff(wf.after(putOff as Duration));
          continue;
        }
        await ledger.answered();
        return { answer: next.reply.data.text, nudges: ledger.nudges };
      }
      if (next.nudge) {
        const n = ledger.nudges + 1;
        await wf.stage(`nudge-${n}`, async () => {
          const drafted = await writer.run({
            prompt: `Write one short, friendly sentence nudging an engineer to answer this question: "${question}". This is nudge ${n} of ${maxNudges}.`,
            schema: Nudge,
          });
          const text = drafted.outcome.answered
            ? drafted.outcome.value.text
            : `Nudge: ${question}`;
          await engineer.post(text);
        });
        if (n >= maxNudges) {
          await ledger.nudged(null);
          return { answer: null, nudges: n };
        }
        await ledger.nudged(wf.after(nudgeAfter as Duration));
      }
    }
    // #endregion select
    return { answer: null, nudges: ledger.nudges };
  },
});
